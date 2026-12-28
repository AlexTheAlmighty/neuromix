// Gene Analysis: search the database for one or more genes, or find the genes that
// co-occur with them across the lists that contain them.
import {
  store, parseGeneQuery, searchGenes, summariseHits, coOccurringGenes, suggestGenes, geneProfile,
  currentSymbol, genesFound, geneNamed, matchSymbols, longerNames, namesContaining,
} from '../store.js'
import { el, clear, fmt, pct, sci, escapeHtml, DataTable, debounce, siteLink } from '../ui.js'
import { on } from '../bus.js'
import { geneSummary, interactions, stringInteractions, genesCalled } from '../api.js'
import { openStudy, studyLinkButton, articleLink, directionChip } from './shared.js'

const EXAMPLES = [
  { label: 'HTT', hint: 'Huntingtin, mutated in Huntington disease' },
  { label: 'ATG101, ATG12, ATG13, ATG14, ATG16L1, ATG2A, ATG5, ATP13A2, ATP6V0A1', hint: 'Autophagy genes' },
  { label: 'KIF1A, KIF1B, KIF1C, KIF21A, KIF3A, KIF3B, KIF4A, KIF5A, KIF5B, KIF5C', hint: 'Axonal transport genes' },
]

let input
let exactBox
let results
let interactionBox
let searchNote
let mounted = false

export function mount(root) {
  if (mounted) return
  mounted = true

  input = el('input', {
    type: 'text', id: 'gene-input', placeholder: 'HTT, SNCA, MAPT', autocomplete: 'off',
    list: 'gene-suggestions', spellcheck: 'false',
  })
  const suggestions = el('datalist', { id: 'gene-suggestions' })
  input.addEventListener('input', debounce(() => {
    const last = input.value.split(',').pop().trim()
    clear(suggestions)
    for (const gene of suggestGenes(last)) suggestions.append(el('option', { value: gene }))
  }, 140))
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch() })
  // A one-line box may drop line breaks when a spreadsheet column is pasted, which would run
  // the genes together, so they are turned into commas first.
  input.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text') ?? ''
    if (!/[\r\n]/.test(text.trim())) return
    e.preventDefault()
    input.setRangeText(parseGeneQuery(text).join(', '), input.selectionStart, input.selectionEnd, 'end')
  })

  exactBox = el('input', { type: 'checkbox', id: 'exact-match' })

  const controls = el('div', { class: 'panel sticky-side' }, [
    el('div', { class: 'panel-body' }, [
      el('div', { class: 'section-title' }, [el('h2', { text: 'Search' })]),
      el('p', { class: 'hint', style: 'margin-bottom:12px' }, [
        'Search every ranked gene list in NeurOmix. Separate multiple genes with commas, spaces, '
        + 'semicolons or line breaks.',
      ]),
      el('label', { class: 'field', for: 'gene-input' }, [el('span', { text: 'Genes' }), input, suggestions]),
      searchNote = el('p', { class: 'form-error', role: 'alert', hidden: true }),
      el('div', { class: 'btn-row', style: 'justify-content:space-between; margin-bottom:12px' }, [
        el('label', { class: 'check', for: 'exact-match', style: 'margin:0' }, [
          exactBox, 'Exact match only',
        ]),
        el('button', {
          class: 'btn btn-sm btn-ghost', type: 'button',
          onclick: () => {
            input.value = ''
            clear(suggestions)
            searchNote.hidden = true
            input.focus()
          },
        }, ['Clear']),
      ]),
      el('div', { class: 'btn-row' }, [
        el('button', { class: 'btn btn-primary', type: 'button', onclick: () => runSearch() }, ['Search database']),
        el('button', { class: 'btn', type: 'button', onclick: () => runCoOccurrence() }, ['Co-occurring genes']),
      ]),
      el('hr', { class: 'divider' }),
      el('div', { class: 'section-title' }, [el('h2', { text: 'Protein interactions' })]),
      el('p', { class: 'hint', style: 'margin-bottom:10px' }, [
        'Proteins that interact with a single gene: experimental evidence from ',
        siteLink('https://thebiogrid.org', 'BioGRID'),
        ', or scored associations from ',
        siteLink('https://string-db.org', 'STRING'),
        '.',
      ]),
      el('div', { class: 'btn-row' }, [
        el('button', { class: 'btn', type: 'button', onclick: () => fetchInteractions('biogrid') }, ['Fetch from BioGRID']),
        el('button', { class: 'btn', type: 'button', onclick: () => fetchInteractions('string') }, ['Fetch from STRING']),
      ]),
      interactionBox = el('div', { style: 'margin-top:12px', role: 'status' }),
      el('details', { style: 'margin-top:12px' }, [
        el('summary', { class: 'hint', style: 'cursor:pointer', text: 'How the two sources differ' }),
        el('p', { class: 'hint', style: 'margin-top:8px' }, [
          'BioGRID lists interactions reported in published experiments. "Physical" is the number of '
          + 'experiments that found the two proteins interacting, and "Publications" is the number of '
          + 'papers. STRING also uses other evidence, such as co-expression and text mining, and gives '
          + 'each association a confidence score from 0 to 1. It covers more proteins, but some of its '
          + 'associations are predictions.',
        ]),
      ]),
    ]),
  ])

  results = el('div')
  root.append(el('div', { class: 'layout' }, [controls, results]))
  showEmptyState()

  on('search-gene', ({ genes }) => {
    input.value = genes.join(', ')
    runSearch()
  })
}

export function onShow() {
  const params = new URLSearchParams(location.hash.split('?')[1] ?? '')
  const q = params.get('q')
  if (q && q !== input.value) {
    input.value = q
    exactBox.checked = params.get('exact') === '1'
    runSearch()
  }
}

function syncHash() {
  const params = new URLSearchParams()
  if (input.value.trim()) params.set('q', input.value.trim())
  if (exactBox.checked) params.set('exact', '1')
  const next = `#/genes${params.toString() ? `?${params}` : ''}`
  if (location.hash !== next) history.replaceState(null, '', next)
}

function showEmptyState() {
  clear(results)
  results.append(el('div', { class: 'stats' }, [
    stat('Ranked gene lists', fmt(store.stats.lists)),
    stat('Articles', fmt(store.stats.articles)),
    stat('Gene entries', fmt(store.stats.geneEntries)),
    stat('Unique genes', fmt(store.stats.uniqueGenes)),
  ]))
  results.append(el('div', { class: 'empty' }, [
    el('h3', { text: 'Search a gene to begin' }),
    el('p', { text: 'Search NeurOmix to find experiments that identified your gene(s) of interest.' }),
    el('p', { class: 'hint', style: 'margin-bottom:4px', text: 'Try one of these:' }),
    ...EXAMPLES.map((ex) => el('div', { style: 'margin-bottom:8px' }, [
      el('button', {
        class: 'cell-link example', type: 'button',
        onclick: () => { input.value = ex.label; runSearch() },
      }, [ex.label]),
      el('span', { class: 'hint', text: ex.hint }),
    ])),
  ]))
}

// The NCBI summary is fetched per gene and held for the session, so it arrives after
// the local results rather than holding them up.
const summaryCache = new Map()

async function fillGeneSummary(symbol, host) {
  const paint = (data) => {
    clear(host)
    if (!data || !data.found) {
      host.append(el('p', { class: 'hint', style: 'margin:0' }, [
        `No reference entry found for ${symbol}. It may be a retired symbol, a clone identifier, `
        + 'or a non-human gene.',
      ]))
      return
    }
    if (data.name) host.append(el('div', { class: 'gene-fullname', text: data.name }))
    if (data.summary) {
      host.append(el('p', { class: 'gene-summary', text: data.summary }))
    } else {
      host.append(el('p', { class: 'hint', text: 'No curated function summary is available for this gene.' }))
    }
    const facts = el('div', { class: 'btn-row', style: 'margin-top:8px' })
    if (data.location) facts.append(el('span', { class: 'chip chip-plain', text: data.location }))
    if (data.aliases?.length) {
      facts.append(el('span', {
        class: 'chip chip-plain',
        title: data.aliases.join(', '),
        text: `also called ${data.aliases.slice(0, 4).join(', ')}${data.aliases.length > 4 ? ` and ${data.aliases.length - 4} more` : ''}`,
      }))
    }
    if (data.url) {
      facts.append(el('a', {
        class: 'chip chip-plain', href: data.url, target: '_blank', rel: 'noopener noreferrer',
        text: `${data.source} entry`,
      }))
    }
    host.append(facts)
  }

  if (summaryCache.has(symbol)) return paint(summaryCache.get(symbol))
  try {
    const data = await geneSummary(symbol)
    summaryCache.set(symbol, data)
    paint(data)
  } catch (err) {
    clear(host)
    host.append(el('p', { class: 'hint', style: 'margin:0' }, [
      `Could not reach the gene reference service (${err.message}). Everything below comes from `
      + 'NeurOmix itself and is unaffected.',
    ]))
  }
}

// Share of all gene lists containing the gene. Cut points follow the database's own
// spread: about 2% of genes reach 2% of lists, and half appear in only one or two lists.
function commonness(share) {
  if (share >= 0.02) return 'very common'
  if (share >= 0.005) return 'common'
  if (share >= 0.002) return 'uncommon'
  return 'very uncommon'
}

function profileCard(p) {
  if (!p) return el('div')
  const total = p.lists
  const bar = el('div', { class: 'dirbar', 'aria-hidden': 'true' }, [
    p.up && el('span', { class: 'seg up', style: `width:${(p.up / total) * 100}%` }),
    p.neutral && el('span', { class: 'seg flat', style: `width:${(p.neutral / total) * 100}%` }),
    p.down && el('span', { class: 'seg down', style: `width:${(p.down / total) * 100}%` }),
  ])

  const summaryHost = el('div', { class: 'gene-function' }, [
    el('div', { class: 'loading-row', style: 'padding:0' }, [
      el('div', { class: 'spinner' }),
      el('span', { class: 'hint', text: 'Looking up the gene description' }),
    ]),
  ])
  fillGeneSummary(p.gene, summaryHost)

  return el('div', { class: 'panel profile' }, [
    el('div', { class: 'panel-body' }, [
      el('div', { class: 'profile-head' }, [
        el('h2', { class: 'gene-title', text: p.gene }),
        el('span', { class: 'hint' }, [
          `appears in ${fmt(p.lists)} gene lists from ${fmt(p.articles)} articles across ${fmt(p.journals)} journals`,
        ]),
      ]),
      summaryHost,
      el('div', { class: 'profile-grid' }, [
        el('div', {}, [
          el('div', { class: 'k', text: 'Direction across studies' }),
          bar,
          el('div', { class: 'btn-row', style: 'margin-top:7px' }, [
            el('span', { class: 'chip chip-up', text: `${fmt(p.up)} up` }),
            el('span', { class: 'chip', text: `${fmt(p.neutral)} not directional` }),
            el('span', { class: 'chip chip-down', text: `${fmt(p.down)} down` }),
          ]),
        ]),
        el('div', {}, [
          el('div', { class: 'k', text: 'Ranking' }),
          el('div', { class: 'v', text: `Best rank #${fmt(p.bestRank)}` }),
          el('div', { class: 'hint', text: `Typically in the top ${pct(p.medianPercentile, 0)} of the lists it appears in` }),
          el('div', { class: 'k', style: 'margin-top:10px', text: 'How common' }),
          el('div', { class: 'hint', text: `Found in ${pct(p.ubiquity, 1)} of all gene lists (${commonness(p.ubiquity)})` }),
        ]),
        el('div', {}, [
          el('div', { class: 'k', text: 'Topics' }),
          el('div', { class: 'btn-row', style: 'margin-top:5px' },
            p.topics.slice(0, 8).map(([name, n]) => el('span', {
              class: 'chip chip-plain',
              title: `${n} of this gene's lists come from ${name} studies`,
            }, [`${name} (${n})`]))),
        ]),
      ]),
    ]),
  ])
}

const stat = (label, value, sub) => el('div', { class: 'stat' }, [
  el('div', { class: 'label', text: label }),
  el('div', { class: `value${String(value).length > 9 ? ' sm' : ''}`, text: value }),
  sub && el('div', { class: 'sub', text: sub }),
])

function readQuery() {
  const genes = parseGeneQuery(input.value)
  searchNote.hidden = genes.length > 0
  if (!genes.length) {
    searchNote.textContent = 'Enter at least one gene.'
    input.focus()
    return null
  }
  // A message about an earlier interaction lookup is out of date once the search changes.
  if (interactionBox.querySelector('.form-error')) clear(interactionBox)
  return genes
}

function runSearch() {
  const genes = readQuery()
  if (!genes) return
  renderSearch(genes)
}

function renderSearch(genes) {
  syncHash()

  const exact = exactBox.checked
  const hits = searchGenes(genes, { exact })
  const { found, missing } = genesFound(genes, { exact })
  clear(results)

  if (!hits.length) {
    results.append(nothingFound(genes, exact))
    return
  }

  // Say so when a search was redirected, rather than quietly answering a different question.
  const redirects = genes.map((g) => [g, currentSymbol(g)]).filter(([, to]) => to)
  if (redirects.length) {
    results.append(el('div', { class: 'callout', style: 'margin-bottom:14px' }, [
      redirects.map(([from, to]) => `${from} is now ${to}`).join(', '),
      '. HGNC has retired ',
      redirects.length > 1 ? 'those names' : 'that name',
      ', so the results below are for the current name. Papers that used the old name are still included.',
    ]))
  }

  if (missing.length) results.append(notFound(missing))

  // One gene means we can lead with the profile rather than raw rows.
  const only = found.length === 1 ? found[0] : null
  if (only) results.append(profileCard(geneProfile(only.gene, only.forms)))

  const s = summariseHits(hits)
  results.append(el('div', { class: 'stats' }, [
    stat('Gene lists', fmt(s.studies), `${fmt(s.hits)} ranked entries`),
    stat('Articles', fmt(s.articles)),
    stat('Genes found', fmt(found.length), foundFrom(genes, found)),
    // For several genes these would not say which gene they describe. The table below does.
    only && stat('Best rank', `#${fmt(s.bestRank)}`),
    only && stat('Direction', `${fmt(s.up)} up / ${fmt(s.down)} down`, `${fmt(s.studies - s.up - s.down)} not directional`),
  ]))

  const longer = only?.whole && !exact ? longerNames(only.gene) : []
  if (longer.length) results.append(alsoStartingWith(only.gene, longer))
  if (!only) results.append(searchSummary(found))

  const table = new DataTable({
    rows: hits,
    exportName: `neuromix_${genes.join('_').slice(0, 40)}`,
    searchPlaceholder: 'Filter these results',
    searchText: (h) => `${h.gene} ${h.study.description} ${h.study.title} ${h.study.journal}`,
    rowClass: (h) => (h.study.direction ? `dir-${h.study.direction}` : ''),
    caption: `<strong>${fmt(hits.length)} ranked entries</strong> across ${fmt(s.studies)} gene lists, sorted by rank. `
      + 'Select an experiment to see its abstract and full ranked list.',
    initialSort: { key: 'rank', dir: 'asc' },
    columns: [
      {
        key: 'article', label: 'Article', className: 'link-cell', sortValue: (h) => h.study.title,
        render: (h) => articleLink(h.study), csv: (h) => h.study.title,
      },
      {
        key: 'experiment', label: 'Experiment', className: 'desc-cell', sortValue: (h) => h.study.description,
        render: (h) => el('div', {}, [
          studyLinkButton(h.study, { onOpen: (study) => openStudy(study, { highlight: new Set(hits.map((x) => x.gene)) }) }),
          el('div', { style: 'margin-top:5px' }, [directionChip(h.study)]),
        ]),
        csv: (h) => h.study.description,
      },
      { key: 'gene', label: 'Gene', className: 'gene', sortValue: (h) => h.gene, render: (h) => h.gene, csv: (h) => h.gene },
      { key: 'rank', label: 'Rank', className: 'num', sortValue: (h) => h.rank, render: (h) => `#${fmt(h.rank)}`, csv: (h) => h.rank },
    ],
  })
  results.append(table.node)
}

// What the number of genes found is out of.
function foundFrom(genes, found) {
  if (found.every((f) => f.whole)) return `of ${fmt(genes.length)} entered`
  return genes.length === 1 ? `starting with ${genes[0].replace(/\*+$/, '')}` : `from ${fmt(genes.length)} entered`
}

// Search one gene on its own. A name with a space in it cannot be typed as one gene.
const geneButton = (gene, onclick = () => { input.value = gene; runSearch() }) => (/[\s,;]/.test(gene)
  ? el('span', { text: gene })
  : el('button', { class: 'cell-link', type: 'button', onclick }, [gene]))

const separated = (nodes) => nodes.flatMap((node, i) => (i ? [', ', node] : [node]))

// The results gene by gene, folded away until someone opens it.
function searchSummary(found) {
  const count = (key, label) => ({
    key, label, className: 'num', sortValue: (r) => r[key], render: (r) => fmt(r[key]),
  })
  const table = new DataTable({
    rows: found,
    searchable: false,
    exportable: false,
    maxHeight: '316px',
    caption: 'Results for each gene. Select a gene to search for it alone.',
    columns: [
      { key: 'gene', label: 'Gene', className: 'gene', sortValue: (r) => r.gene, render: (r) => geneButton(r.gene) },
      count('lists', 'Gene lists'),
      count('articles', 'Articles'),
      {
        key: 'bestRank', label: 'Best rank', className: 'num', sortValue: (r) => r.bestRank,
        render: (r) => `#${fmt(r.bestRank)}`,
      },
      count('up', 'Up'),
      count('down', 'Down'),
      count('neutral', 'Not directional'),
    ],
  })
  return el('details', { class: 'panel tool-group search-summary' }, [
    el('summary', {}, [
      el('h3', { text: 'Search summary' }),
      el('span', { class: 'tool-count', text: `${fmt(found.length)} genes` }),
    ]),
    table.node,
  ])
}

const LONGER_SHOWN = 8

function alsoStartingWith(gene, longer) {
  return el('p', { class: 'hint', style: 'margin:0 0 14px' }, [
    `Not included: ${fmt(longer.length)} other gene${longer.length === 1 ? '' : 's'} starting with ${gene} (`,
    ...separated(longer.slice(0, LONGER_SHOWN).map((name) => geneButton(name))),
    longer.length > LONGER_SHOWN ? ', …' : '',
    '). ',
    el('button', {
      class: 'cell-link', type: 'button', onclick: () => { input.value = `${gene}*`; runSearch() },
    }, ['Include them']),
  ])
}

function notFound(missing) {
  return el('div', { class: 'callout', style: 'margin-bottom:14px' }, [
    el('strong', { text: missing.length === 1 ? '1 gene not found: ' : `${fmt(missing.length)} genes not found: ` }),
    missing.join(', '),
    suggestions(missing),
  ])
}

function nothingFound(genes, exact) {
  return el('div', { class: 'empty' }, [
    el('h3', { text: genes.length === 1 ? `${genes[0]} was not found` : 'None of those genes were found' }),
    el('p', {
      text: exact
        ? 'No gene list contains it under exactly that name. Try turning exact match off, or check the spelling.'
        : 'No gene in NeurOmix has that name or starts with it. Check the spelling, or try another name for the gene.',
    }),
    suggestions(genes),
  ])
}

// Genes a term that found nothing may have meant: one it is another name for, or else ones
// with the term inside their name. Choosing one puts it in the search in the term's place.
function suggestions(missing) {
  const host = el('div')
  const swap = (term, gene) => geneButton(gene, () => {
    input.value = parseGeneQuery(input.value).map((g) => (g === term ? gene : g)).join(', ')
    runSearch()
  })
  const add = (term, says, genes) => host.append(el('div', { class: 'hint', style: 'margin-top:4px' }, [
    `${term} ${says} `, ...separated(genes.map((gene) => swap(term, gene))), '.',
  ]))
  Promise.all(missing.map(async (term) => {
    const known = (await genesCalled(term).catch(() => [])).filter((gene) => store.geneIndex.has(gene))
    return { term, known, inside: known.length ? [] : namesContaining(term) }
  })).then((terms) => {
    for (const { term, known, inside } of terms) {
      if (known.length) add(term, known.length === 1 ? 'is another name for' : 'is another name for several genes:', known)
      else if (inside.length) add(term, 'is part of the name of', inside)
    }
  })
  return host
}

function runCoOccurrence() {
  const genes = readQuery()
  if (!genes) return
  syncHash()

  const exact = exactBox.checked
  const { seedStudies, seedArticles, rows } = coOccurringGenes(genes, { exact })
  clear(results)

  if (!seedStudies) {
    results.append(nothingFound(genes, exact))
    return
  }
  const { missing } = genesFound(genes, { exact })
  if (missing.length) results.append(notFound(missing))
  if (!rows.length) {
    results.append(el('div', { class: 'empty' }, [
      el('h3', { text: 'No genes co-occur in two or more lists' }),
      el('p', { text: `${genes.join(', ')} was found in ${fmt(seedStudies)} gene list(s), but no other gene appears in two or more of them.` }),
    ]))
    return
  }

  // Raw specificity alone rewards a gene seen twice in two lists, which is noise.
  // The p value weighs rarity against how much evidence there actually is.
  const bySpecificity = [...rows].sort((a, b) => a.pValue - b.pValue || b.lists.length - a.lists.length)
  results.append(el('div', { class: 'stats' }, [
    stat('Seed gene lists', fmt(seedStudies), `from ${fmt(seedArticles)} articles`),
    stat('Co-occurring genes', fmt(rows.length), 'in 2 or more of those lists'),
    stat('Most frequent partner', rows[0].gene, `${fmt(rows[0].lists.length)} shared lists`),
    stat('Most specific partner', bySpecificity[0].gene,
      `${fmt(bySpecificity[0].lists.length)} of its ${fmt(bySpecificity[0].everywhere)} lists`),
  ]))

  results.append(el('div', { class: 'callout', style: 'margin-bottom:14px' }, [
    'Shared lists counts how often a gene turns up with your query. Specificity divides that by how often the gene '
    + 'appears anywhere in NeurOmix, so genes that are in everything (heat shock proteins, actin) do not crowd out '
    + 'partners that appear almost exclusively alongside your query. The default sort is by p value.',
  ]))

  const table = new DataTable({
    rows,
    exportName: `neuromix_cooccurrence_${genes.join('_').slice(0, 40)}`,
    searchPlaceholder: 'Filter co-occurring genes',
    searchText: (r) => `${r.gene} ${r.lists.map((s) => s.description).join(' ')}`,
    caption: `<strong>${fmt(rows.length)} genes</strong> co-occur with ${escapeHtml(genes.join(', '))} in at least two of the `
      + `${fmt(seedStudies)} gene lists that contain the query.`,
    initialSort: { key: 'pValue', dir: 'asc' },
    columns: [
      {
        key: 'gene', label: 'Gene', className: 'gene', sortValue: (r) => r.gene,
        render: (r) => el('button', {
          class: 'cell-link', type: 'button', title: `Search NeurOmix for ${r.gene}`,
          onclick: () => { input.value = r.gene; runSearch() },
        }, [r.gene]),
        csv: (r) => r.gene,
      },
      {
        key: 'lists', label: 'Shared lists', className: 'num', sortValue: (r) => r.lists.length,
        render: (r) => fmt(r.lists.length), csv: (r) => r.lists.length,
      },
      {
        key: 'articles', label: 'Articles', className: 'num', sortValue: (r) => r.articles,
        render: (r) => el('span', {
          title: r.articles === 1
            ? 'All of these lists come from a single paper, so this is one observation, not several'
            : `Independent support from ${r.articles} different articles`,
          text: fmt(r.articles),
        }),
        csv: (r) => r.articles,
      },
      {
        key: 'everywhere', label: 'Lists overall', className: 'num', sortValue: (r) => r.everywhere,
        render: (r) => fmt(r.everywhere), csv: (r) => r.everywhere,
      },
      {
        key: 'specificity', label: 'Specificity', className: 'num', sortValue: (r) => r.specificity,
        render: (r) => el('span', {
          title: `Co-occurs ${r.specificity.toFixed(1)} times more often than its database-wide rate predicts`,
          text: `${r.specificity.toFixed(1)}x`,
        }),
        csv: (r) => r.specificity.toFixed(2),
      },
      {
        key: 'pValue', label: 'P value', className: 'num', sortValue: (r) => r.pValue,
        render: (r) => sci(r.pValue), csv: (r) => r.pValue,
      },
      {
        key: 'bestRank', label: 'Best rank', className: 'num', sortValue: (r) => r.bestRank,
        render: (r) => `#${fmt(r.bestRank)}`, csv: (r) => r.bestRank,
      },
      {
        key: 'experiments', label: 'Experiments', className: 'desc-cell', sortable: false,
        render: (r) => el('details', { class: 'genes-toggle' }, [
          el('summary', { text: `${fmt(r.lists.length)} experiment${r.lists.length === 1 ? '' : 's'}` }),
          el('div', {}, r.lists.map((study, i) => el('div', { style: i ? 'margin-top:4px' : '' }, [studyLinkButton(study)]))),
        ]),
        csv: (r) => r.lists.map((s) => s.description).join(' | '),
      },
    ],
  })
  results.append(table.node)
}

// The one gene a term stands for, or the genes to choose from when it stands for several.
// A lookup needs a whole name: STRING takes "KIF" for the hair protein TCHH.
async function geneToLookUp(term) {
  const gene = geneNamed(term)
  if (gene) return { gene, also: gene === term ? '' : term }
  // A human gene that no NeurOmix list contains can still have partners.
  if ((await interactions(term)).partners.length) return { gene: term }
  const starting = matchSymbols(term, false)
  if (starting.length) return { choices: starting, why: `${term} is the start of ${fmt(starting.length)} gene name${starting.length === 1 ? '' : 's'}, not a full name.` }
  const known = await genesCalled(term).catch(() => [])
  if (known.length > 1) return { choices: known, why: `${term} is another name for several genes.` }
  return known.length ? { gene: known[0], also: term } : { gene: term }
}

const CHOICES_SHOWN = 12

async function fetchInteractions(source, chosen) {
  const sourceName = source === 'string' ? 'STRING' : 'BioGRID'
  const say = (message) => {
    clear(interactionBox)
    interactionBox.append(el('p', { class: 'form-error' }, message))
  }
  // Choosing here looks one gene up without disturbing the search box.
  const choose = (why, choices) => say([
    `${why} Choose one: `,
    ...separated(choices.filter((g) => /^[A-Z0-9-]+$/.test(g)).slice(0, CHOICES_SHOWN)
      .map((g) => geneButton(g, () => fetchInteractions(source, g)))),
    choices.length > CHOICES_SHOWN ? ', …' : '',
  ])

  const genes = chosen ? [chosen] : parseGeneQuery(input.value)
  if (!genes.length) return say('Enter a gene in the search box first.')
  if (genes.length > 1) return choose(`${sourceName} looks up one gene at a time, and you entered ${fmt(genes.length)}.`, genes)

  clear(interactionBox)
  interactionBox.append(el('div', { class: 'loading-row' }, [
    el('div', { class: 'spinner' }), el('span', { text: `Looking up ${sourceName} partners for ${genes[0]}` }),
  ]))

  try {
    const { gene, also, choices, why } = await geneToLookUp(genes[0].replace(/\*+$/, ''))
    if (choices) return choose(why, choices)
    const body = source === 'string' ? await stringInteractions(gene) : await interactions(gene)
    const rows = body.partners
    if (source === 'string') rows.sort((a, b) => (b.score ?? 0) - (a.score ?? 0))

    clear(interactionBox)
    if (body.other) {
      return say(`STRING has no entry for ${gene}. Its closest match is ${body.other}, a different gene, so no partners are shown.`)
    }
    if (!rows.length) {
      interactionBox.append(el('p', { class: 'hint', text: `${sourceName} holds no interaction partners for ${gene}.` }))
      return
    }
    const inNeurOmix = (name) => store.geneIndex.has(currentSymbol(name) ?? name)
    const release = source === 'string' ? 'STRING' : `BioGRID ${body.release}`
    const older = body.stringName && body.stringName.toUpperCase() !== gene ? ` STRING calls this gene ${body.stringName}.` : ''
    interactionBox.append(el('p', { class: 'hint', style: 'margin-bottom:6px' }, [
      also ? `${also} is another name for ${gene}. ` : '',
      `${fmt(rows.length)} partners for ${gene} in ${release}.${older} Names in bold also appear somewhere in NeurOmix.`,
    ]))
    const numCols = source === 'string'
      ? [['Score', (r) => (r.score === null ? 'n/a' : r.score.toFixed(3))]]
      : [['Publications', (r) => fmt(r.pubs)], ['Physical', (r) => fmt(r.physical)]]
    const wrap = el('div', { class: 'table-wrap', style: 'max-height:320px; overflow-y:auto' })
    wrap.append(el('table', { class: 'data' }, [
      el('thead', {}, [el('tr', {}, [
        el('th', { text: 'Partner' }),
        ...numCols.map(([label]) => el('th', { text: label, class: 'num' })),
      ])]),
      el('tbody', {}, rows.map((r) => el('tr', {}, [
        el('td', { class: 'gene' }, [
          inNeurOmix(r.partner)
            ? el('strong', {}, [el('button', {
              class: 'cell-link', type: 'button',
              onclick: () => { input.value = r.partner; runSearch() },
            }, [r.partner])])
            : r.partner,
        ]),
        ...numCols.map(([, render]) => el('td', { class: 'num', text: render(r) })),
      ]))),
    ]))
    interactionBox.append(wrap)
  } catch (err) {
    say(err.message)
  }
}
