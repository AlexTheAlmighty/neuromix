// Converts the wide "NeurOmics Database.csv" into the compact JSON the site loads.
// Source layout: column 0 holds row labels, every other column is one ranked gene list.
// Rows 0-7 are study metadata, rows 8+ are the ranked genes.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadHgnc, resolveSymbol, isAccession } from './symbols.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const CSV = process.argv[2] ?? resolve(here, '../../NeurOmics Database.csv')
const OUT = process.argv[3] ?? resolve(here, '../public/data/neuromix.json')

function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ } else quoted = false
      } else field += c
      continue
    }
    if (c === '"') quoted = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\r') { /* swallowed by the \n branch */ }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = '' }
    else field += c
  }
  if (field.length || row.length) { row.push(field); rows.push(row) }
  return rows
}

const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim()

// "scRNA-seq" / "scRNA Seq" / "scRNA seq" are the same method typed four ways.
const methodKey = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

// The explicit words win; the wider lexicon then rescues descriptions that say the
// same thing with different words (enriched, depleted, positively correlated).
const UP_STRICT = /upregulat|up-regulat/i
const DOWN_STRICT = /downregulat|down-regulat/i
const UP_WIDE = /increased|higher|elevated|induced|enriched|positively correlat|accumulat|more abundant/i
const DOWN_WIDE = /decreased|lower|reduced|depleted|negatively correlat|loss of|less abundant|suppress/i

function direction(description) {
  if (UP_STRICT.test(description)) return 'up'
  if (DOWN_STRICT.test(description)) return 'down'
  const up = UP_WIDE.test(description)
  const down = DOWN_WIDE.test(description)
  if (up && !down) return 'up'
  if (down && !up) return 'down'
  return ''
}

// Everything below is written into the descriptions in a consistent house style, so
// it can be lifted out into real fields instead of living in prose.
const RANK_STATS = [
  [/fold[- ]change|fold difference|log ?fc|fold enrichment/i, 'Fold change'],
  [/\bp[- ]?value|\bfdr\b/i, 'P value'],
  [/correlat/i, 'Correlation'],
  [/rank sum/i, 'Rank sum'],
  [/enrichment/i, 'Enrichment'],
  [/abundance|intensity|ibaq/i, 'Abundance'],
  [/\bscore\b/i, 'Score'],
  [/not ranked|no ranking|alphabetical/i, 'Not ranked'],
]

const TOPICS = [
  ['Alzheimer', /alzheimer|amyloid|tauopath|\bapp\b|presenilin/i],
  ['Parkinson', /parkinson|synuclein|lewy|\blrrk2\b/i],
  ['Huntington', /huntingt|polyglutamine|poly ?q|R6\/2|R6\/1|Q1\d\d/i],
  ['ALS and FTD', /\bals\b|amyotrophic|frontotemporal|\bftd\b|tdp[- ]?43|c9orf72/i],
  ['Prion', /prion/i],
  ['Ageing and senescence', /aging|ageing|senescen/i],
  ['Neurodevelopment', /autism|\basd\b|neurodevelop|intellectual disability/i],
  ['Psychiatric', /schizophren|bipolar|depressi/i],
  ['Epilepsy', /epilep|seizure/i],
  ['Multiple sclerosis', /multiple sclerosis|demyelinat/i],
  ['Vascular and stroke', /stroke|ischemi|blood[- ]brain barrier|angiogen|vascular/i],
  ['Cancer', /glioma|glioblastoma|tumou?r|cancer/i],
  ['Synapse', /synap|dendrit|postsynap/i],
  ['Mitochondria', /mitochondri|oxidative phosphorylation|oxphos/i],
  ['Proteostasis', /autophag|proteostas|lysosom|ubiquitin|proteasom|chaperone|aggregat|inclusion/i],
  ['Axon and transport', /axon|kinesin|dynein|\btransport\b|myelin|oligodendrocyte/i],
  ['Glia and immune', /microglia|inflammat|immune|astrocyt|cytokine/i],
  ['RNA processing', /splic|rna[- ]binding|stress granule|translat|m6a|ribosom/i],
  ['DNA repair', /dna repair|mismatch repair|repeat expansion|double[- ]strand/i],
]

// What kind of experiment produced the list. Order matters: an interactome study of
// proteins is an interactome first and a proteomics study second.
const ASSAYS = [
  ['Interactome', /interact|immunoprecipitat|proximity|apex|coip|ip-ms|pulldown|binding partner/i],
  ['Splicing', /splic|exon inclusion|exon exclusion/i],
  ['Screen', /crispr|shrna|\bscreen\b|knockout screen/i],
  ['Modification', /m6a|methylat|sumoylat|phosphorylat|ubiquitinat|acetylat|adp-ribos/i],
  ['Aggregate', /insoluble|inclusion bod|aggregat/i],
  ['Proteomics', /protein|proteom|mass spec|ms\/ms|\btmt\b/i],
  ['Transcriptomics', /rna|transcript|expressed|expression|gene list/i],
]

function assayType(description, method) {
  const blob = `${description} ${method}`
  const hit = ASSAYS.find(([, re_]) => re_.test(blob))
  return hit ? hit[0] : ''
}

// Comparing a human list with a mouse list silently misses every ortholog whose
// symbol differs, so the species has to be visible.
function species(description, tissue) {
  const blob = `${description} ${tissue}`
  if (/\bmouse\b|\bmice\b|murine|R6\/[12]|zQ175|Q111|Q140|Q175|C57BL|knockout mice/i.test(blob)) return 'Mouse'
  if (/\brat\b|rattus/i.test(blob)) return 'Rat'
  if (/human|patient|post ?mortem|ipsc|hesc|HEK293|HeLa|U2-?OS|K562|SH-SY5Y|MCF7|SH SY5Y/i.test(blob)) return 'Human'
  return ''
}

// Most lists in the database sit in a narrow band just around 100 genes, which means
// they are published top-N cut offs. Absence from such a list means very little.
const ROUND_CUTOFFS = new Set([25, 50, 150, 200, 250, 300, 400, 500])
const isTruncated = (size) => (size >= 95 && size <= 110) || ROUND_CUTOFFS.has(size)

function classify(description, title) {
  const blob = `${description} ${title}`
  return TOPICS.filter(([, re_]) => re_.test(blob)).map(([name]) => name)
}

function rankStat(description) {
  const hit = RANK_STATS.find(([re_]) => re_.test(description))
  return hit ? hit[1] : ''
}

// The statistics panels on the About tab. The method column holds hundreds of free-text
// spellings, so the chart groups them by what was actually done. Order matters: an "APEX
// proximity labeling MS" is an interactome first and mass spectrometry second.
const METHOD_FAMILIES = [
  ['GWAS, genetics', /\bgwas\b|\bpwas\b|\btwas\b|exome|wide association|mendelian|\be?qtl\b|coloc/i],
  ['Interactomics', /apex|bioid|turboid|proximity|biotinyl|immunoprecip|\bco-?ip\b|\bip[- ]?ms\b|\bap[- ]?ms\b|affinity[- ]purif|affinity[- ]capture|pull.?down|interactom|cross.?link|maple|\bmapit|\brip-?seq/i],
  ['CRISPR, RNAi screens', /crispr|shrna|sirna|\bscreen|perturb-?seq|chymera/i],
  ['Single-cell RNA-seq', /sc ?rna|sn ?rna|single[- ]?cell(?! ms)|single[- ]?nucle|multiome|drop-?seq|10x|smart-?seq/i],
  ['Spatial', /spatial|merfish|visium|slide-?seq/i],
  ['MS proteomics', /mass spec|\bms\b|\blc-|proteom|\btmt\b|\bdia\b|silac|spectrometry|peptidom|lysotag/i],
  ['Epigenomics', /atac|chip-?seq|cut&|methyl|m6a|clip|tobias|hme-seal/i],
  ['Bulk RNA-seq, arrays', /rna[- ]?seq|rna sequencing|microarray|\btrap\b|ribo[- ]?seq|transcriptom|array|qpcr|ncounter|end sequencing/i],
]

const DISEASE_TOPICS = ['Alzheimer', 'Huntington', 'ALS and FTD', 'Parkinson', 'Multiple sclerosis',
  'Neurodevelopment', 'Prion', 'Psychiatric', 'Epilepsy']

// Counted across article titles and abstracts. ALS and FTD are matched case sensitively,
// since "als" and "ftd" turn up inside ordinary words and identifiers.
const KEY_TERMS = [
  ['Brain', /\bbrains?\b/i],
  ['Neuron', /neuron/i],
  ['Neurodegeneration', /neurodegenerat/i],
  ['Alzheimer\'s', /alzheimer/i],
  ['Synapse', /synap/i],
  ['Cortex', /cortex|cortical/i],
  ['Mitochondria', /mitochondri/i],
  ['Aging', /\bag(e)?ing\b|\baged\b/i],
  ['Microglia', /microglia/i],
  ['Astrocyte', /astrocyt/i],
  ['Lysosome', /lysosom/i],
  ['Inflammation', /inflammat/i],
  ['Aggregation', /aggregat/i],
  ['Splicing', /splic/i],
  ['Tau', /\btau\b/i],
  ['ALS', /\bALS\b|amyotrophic lateral sclerosis/],
  ['Autophagy', /autophag/i],
  ['Huntington\'s', /huntington/i],
  ['Amyloid', /amyloid/i],
  ['Parkinson\'s', /parkinson/i],
  ['Oligodendrocyte', /oligodendrocyt/i],
  ['FTD', /\bFTD\b|frontotemporal/],
  ['TDP-43', /tdp-?\s?43/i],
  ['Hippocampus', /hippocamp/i],
  ['Alpha-synuclein', /synuclein/i],
  ['Multiple sclerosis', /multiple sclerosis/i],
]

const isJournal = (name) => Boolean(name) && !/^preprint$/i.test(name)

function buildOverview(studies, articles) {
  const count = (items) => {
    const tally = new Map()
    for (const item of items) tally.set(item, (tally.get(item) ?? 0) + 1)
    return tally
  }
  const byCount = (a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))
  const familyOf = (s) => METHOD_FAMILIES.find(([, re_]) => re_.test(s.mc || s.m))?.[0] ?? 'Other'

  const ranked = [...count(studies.map(familyOf))].sort(byCount)
  const families = ranked.filter(([name]) => name !== 'Other')
  const methods = [...families, ...ranked.filter(([name]) => name === 'Other')]

  const methodSpecies = families.map(([name]) => {
    const lists = studies.filter((s) => familyOf(s) === name)
    return [name, ...['Human', 'Mouse', 'Rat'].map((sp) => lists.filter((s) => s.sp === sp).length)]
  })

  const diseases = DISEASE_TOPICS.map((topic) => {
    const lists = studies.filter((s) => s.tg.includes(topic))
    return [topic, lists.length, new Set(lists.map((s) => s.ar)).size]
  }).sort(byCount)
  // About half the lists are not about a disease named above. Leaving them out made the
  // chart, and so the database, look as if it covered nothing else.
  const rest = studies.filter((s) => !s.tg.some((topic) => DISEASE_TOPICS.includes(topic)))
  diseases.push(['Other or non-disease', rest.length, new Set(rest.map((s) => s.ar)).size])

  const keyTerms = KEY_TERMS
    .map(([term, re_]) => [term, articles.filter((a) => re_.test(`${a.t} ${a.a}`)).length])
    .sort(byCount)

  const geneArticles = new Map()
  const geneLists = new Map()
  for (const s of studies) {
    for (const gene of s.g.split('|')) {
      geneLists.set(gene, (geneLists.get(gene) ?? 0) + 1)
      if (!geneArticles.has(gene)) geneArticles.set(gene, new Set())
      geneArticles.get(gene).add(s.ar)
    }
  }
  const genes = [...geneArticles]
    .map(([gene, ids]) => [gene, ids.size, geneLists.get(gene)])
    .sort(byCount)
    .slice(0, 10)

  return {
    years: [...count(studies.map((s) => s.y).filter(Boolean))].sort((a, b) => a[0] - b[0]),
    methods,
    methodSpecies,
    diseases,
    keyTerms,
    genes,
    journals: [...count(articles.map((a) => a.j).filter(isJournal))].sort(byCount).slice(0, 8),
  }
}

const raw = readFileSync(CSV, 'utf8').replace(/^﻿/, '')
const rows = parseCsv(raw)
const width = Math.max(...rows.slice(0, 8).map((r) => r.length))
const at = (r, c) => clean(rows[r]?.[c])

const articleIds = new Map()
const articles = []
const studies = []
const methodCounts = new Map()

// Symbol bookkeeping, so the build can report exactly what it changed and what it could not.
const hgnc = loadHgnc()
if (!hgnc) {
  console.warn('No tools/hgnc.json found, so gene symbols will not be checked.')
  console.warn('Run: node tools/update-hgnc.mjs')
}
const symbolLog = new Map()
const renamedInPlace = new Map()

function track(raw, description) {
  const result = resolveSymbol(raw, hgnc)
  const key = `${String(raw).trim().toUpperCase()}`
  const entry = symbolLog.get(key)
  if (entry) {
    entry.count++
    if (entry.lists.length < 5 && !entry.lists.includes(description)) entry.lists.push(description)
  } else {
    symbolLog.set(key, { raw: key, ...result, count: 1, lists: [description] })
  }
  return result
}

for (let c = 1; c < width; c++) {
  const description = at(0, c)
  const title = at(1, c)
  if (!description && !title) continue

  const url = at(7, c)
  const articleKey = `${title}||${url}`
  let articleIdx = articleIds.get(articleKey)
  if (articleIdx === undefined) {
    articleIdx = articles.length
    articleIds.set(articleKey, articleIdx)
    articles.push({ t: title, a: at(2, c), j: at(6, c), u: url })
  }

  // Some cells hold a protein group ("H3-3A; H3-3B"). The first symbol keeps the
  // rank slot; the rest are recorded alongside it so they stay searchable without
  // shifting anyone's rank.
  const genes = []
  const groups = []
  const seen = new Set()
  for (let r = 8; r < rows.length; r++) {
    const cell = clean(rows[r]?.[c]).toUpperCase()
    if (!cell) continue
    // A pipe separates members just as a semicolon does. Some studies file their genes
    // as "SYMBOL|ACCESSION", and since the pipe is also this file's own separator,
    // leaving it in place split one gene into two and shifted every rank below it.
    let members = cell.split(/[;,|]/).map((m) => m.trim()).filter(Boolean)
    if (!members.length) continue

    // "AKAP5|P24588" is one protein written two ways, not a two-protein group, so the
    // accession is dropped whenever a real symbol sits beside it.
    if (members.length > 1 && members.some((m) => !isAccession(m))) {
      members = members.filter((m) => !isAccession(m))
    }

    // Check every symbol against HGNC. Repairs that are safe are applied here, once,
    // so the site never has to reason about stale names.
    const resolved = members.map((m) => track(m, description))
    const kept = resolved.filter((r_) => r_.status !== 'dropped')
    if (!kept.length) continue
    if (seen.has(kept[0].symbol)) continue
    seen.add(kept[0].symbol)

    if (kept.length > 1) groups.push([genes.length, kept.map((k) => k.symbol).join('|')])
    genes.push(kept[0].symbol)
    if (kept[0].from) renamedInPlace.set(kept[0].from, kept[0].symbol)
  }
  if (!genes.length) continue

  const method = at(4, c)
  if (method) {
    const k = methodKey(method)
    const bucket = methodCounts.get(k) ?? new Map()
    bucket.set(method, (bucket.get(method) ?? 0) + 1)
    methodCounts.set(k, bucket)
  }

  const year = description.match(/\((\d{4})\)/)
  const author = description.match(/^([A-Z][A-Za-z'’-]+)\s+et\s+al/)

  studies.push({
    d: description,
    ar: articleIdx,
    ts: at(3, c),
    m: method,
    src: at(5, c),
    dir: direction(description),
    y: year ? Number(year[1]) : null,
    au: author ? author[1] : '',
    rs: rankStat(description),
    as: assayType(description, method),
    sp: species(description, at(3, c)),
    tr: isTruncated(genes.length) ? 1 : 0,
    tg: classify(description, title),
    g: genes.join('|'),
    gr: groups.length ? groups : undefined,
  })
}

// Collapse spelling variants onto the most frequently used spelling.
const canonicalMethod = new Map()
for (const [key, bucket] of methodCounts) {
  const best = [...bucket.entries()].sort((a, b) => b[1] - a[1])[0][0]
  canonicalMethod.set(key, best)
}
for (const s of studies) s.mc = s.m ? canonicalMethod.get(methodKey(s.m)) : ''

const uniqueGenes = new Set()
let geneEntries = 0
let groupMembers = 0
for (const s of studies) {
  const list = s.g.split('|')
  geneEntries += list.length
  for (const g of list) uniqueGenes.add(g)
  for (const [, members] of s.gr ?? []) {
    for (const m of members.split('|').slice(1)) {
      if (!uniqueGenes.has(m)) groupMembers++
      uniqueGenes.add(m)
    }
  }
}

// ---------- gene symbol report ----------
const byStatus = { approved: [], renamed: [], recovered: [], dropped: [], review: [] }
for (const entry of symbolLog.values()) byStatus[entry.status].push(entry)

const shapeCounts = new Map()
for (const entry of byStatus.review) {
  const shape = entry.shape ?? 'unrecognised'
  shapeCounts.set(shape, (shapeCounts.get(shape) ?? 0) + 1)
}

const entriesFor = (list) => list.reduce((n, e) => n + e.count, 0)
const distinct = symbolLog.size
const symbolReport = {
  generated: new Date().toISOString().slice(0, 10),
  hgncRetrieved: hgnc?.retrieved ?? null,
  hgncApprovedSymbols: hgnc?.counts?.approved ?? null,
  distinctSymbols: distinct,
  summary: Object.fromEntries(Object.entries(byStatus).map(([k, v]) =>
    [k, { symbols: v.length, entries: entriesFor(v), share: distinct ? Number((v.length / distinct * 100).toFixed(1)) : 0 }])),
  reviewByShape: Object.fromEntries([...shapeCounts].sort((a, b) => b[1] - a[1])),
  renamed: byStatus.renamed.map((e) => ({ from: e.raw, to: e.symbol, entries: e.count })).sort((a, b) => b.entries - a.entries),
  recovered: byStatus.recovered.map((e) => ({ from: e.raw, to: e.symbol, entries: e.count, note: e.note })),
  dropped: byStatus.dropped.map((e) => ({ symbol: e.raw, entries: e.count, note: e.note, lists: e.lists })),
  review: byStatus.review
    .map((e) => ({ symbol: e.raw, entries: e.count, shape: e.shape, note: e.note, suggestion: e.suggestion ?? null, lists: e.lists }))
    .sort((a, b) => b.entries - a.entries),
}

// Names HGNC does not approve that other names begin with, such as "RPL" or "HBA". A few
// papers list these as if they were genes. Typed into the search box they mean the family,
// so the site treats them as the start of a name rather than as one gene.
const sortedNames = [...uniqueGenes].sort()
const familyNames = hgnc
  ? sortedNames.filter((name, i) => !hgnc.approvedSet.has(name) && sortedNames[i + 1]?.startsWith(name))
  : []

const payload = {
  generated: new Date().toISOString().slice(0, 10),
  // Every symbol this build rewrote, so a search for the old name still finds the data.
  renamedSymbols: Object.fromEntries(renamedInPlace),
  familyNames,
  symbolCheck: {
    hgncRetrieved: symbolReport.hgncRetrieved,
    approved: symbolReport.summary.approved.symbols,
    renamed: symbolReport.summary.renamed.symbols,
    recovered: symbolReport.summary.recovered.symbols,
    dropped: symbolReport.summary.dropped.symbols,
    review: symbolReport.summary.review.symbols,
  },
  stats: {
    lists: studies.length,
    articles: articles.length,
    geneEntries,
    uniqueGenes: uniqueGenes.size,
    journals: new Set(articles.map((a) => a.j).filter(isJournal)).size,
  },
  overview: buildOverview(studies, articles),
  articles,
  studies,
}

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify(payload))
const mb = (Buffer.byteLength(JSON.stringify(payload)) / 1024 / 1024).toFixed(2)
const tagged = studies.filter((s) => s.tg.length).length
const directional = studies.filter((s) => s.dir).length
console.log(`wrote ${OUT}`)
console.log(`${studies.length} gene lists, ${articles.length} articles, ${geneEntries} gene entries, ${uniqueGenes.size} unique genes, ${mb} MB`)
console.log(`direction tagged ${directional}, topic tagged ${tagged}, year parsed ${studies.filter((s) => s.y).length}`)
console.log(`assay classified ${studies.filter((s) => s.as).length}, species inferred ${studies.filter((s) => s.sp).length}, likely truncated ${studies.filter((s) => s.tr).length}`)
console.log(`protein groups split out ${groupMembers} extra searchable symbols`)

const REPORT = resolve(dirname(OUT), 'symbol-report.json')
writeFileSync(REPORT, JSON.stringify(symbolReport, null, 1))

// Other names for each gene, from HGNC. The site fetches this only when it needs it: to
// suggest the gene behind a name that was not found (TAU is MAPT), and to tell whether the
// protein STRING answers with is the gene that was asked for.
if (hgnc) {
  const NAMES = resolve(dirname(OUT), 'gene-names.json')
  writeFileSync(NAMES, JSON.stringify({
    ...hgnc.aliasAmbiguous, ...hgnc.alias, ...hgnc.previousAmbiguous, ...hgnc.previous,
  }))
}

const s = symbolReport.summary
console.log('\n--- gene symbols against HGNC'
  + (symbolReport.hgncRetrieved ? ` (retrieved ${symbolReport.hgncRetrieved})` : ' (no HGNC file)') + ' ---')
console.log(`  approved as written  ${String(s.approved.symbols).padStart(6)}  ${s.approved.share}%`)
console.log(`  renamed to current   ${String(s.renamed.symbols).padStart(6)}  ${s.renamed.share}%`)
console.log(`  recovered from dates ${String(s.recovered.symbols).padStart(6)}  ${s.recovered.share}%`)
console.log(`  dropped, not genes   ${String(s.dropped.symbols).padStart(6)}  ${s.dropped.share}%`)
console.log(`  needs review         ${String(s.review.symbols).padStart(6)}  ${s.review.share}%`)
for (const [shape, n] of Object.entries(symbolReport.reviewByShape)) {
  console.log(`      ${shape.padEnd(30)} ${String(n).padStart(5)}`)
}
if (symbolReport.dropped.length) {
  console.log('  dropped values:', symbolReport.dropped.map((d) => `${d.symbol} (${d.entries})`).join(', '))
}
console.log(`  full report: ${REPORT}`)
