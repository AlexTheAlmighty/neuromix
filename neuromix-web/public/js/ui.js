// Small DOM toolkit: element helper, sortable table, drawer, toasts, exports.

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue
    if (key === 'class') node.className = value
    else if (key === 'html') node.innerHTML = value
    else if (key === 'text') node.textContent = value
    else if (key === 'dataset') Object.assign(node.dataset, value)
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value)
    else if (key in node && key !== 'list' && key !== 'size') node[key] = value
    else node.setAttribute(key, value === true ? '' : value)
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

/** A link to another website, which opens in its own tab. */
export const siteLink = (href, text) => el('a', { href, target: '_blank', rel: 'noopener noreferrer', text })

export const clear = (node) => { while (node.firstChild) node.firstChild.remove() }
export const fmt = (n) => Number(n).toLocaleString('en-US')
export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
export const truncate = (s, n) => (String(s ?? '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s ?? ''))
export const pct = (n, digits = 1) => `${(n * 100).toFixed(digits)}%`

export function sci(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return ''
  if (n === 0) return '0'
  return Math.abs(n) < 0.001 || Math.abs(n) >= 1e5 ? Number(n).toExponential(2) : Number(n).toPrecision(3)
}

export function debounce(fn, wait = 180) {
  let timer
  return (...args) => {
    clearTimeout(timer)
    timer = setTimeout(() => fn(...args), wait)
  }
}

export function toast(message, { error = false, ms = 4200 } = {}) {
  const host = document.getElementById('toasts')
  const node = el('div', { class: `toast${error ? ' error' : ''}`, text: message })
  host.append(node)
  setTimeout(() => node.remove(), ms)
}

/* ---------- hover card ---------- */

// A single shared panel, reused by every anchor. Native title tooltips cannot wrap,
// cannot be styled and arrive after a delay, which is no use for a paragraph of text.
let card = null

export function hideHoverCard() {
  if (card) card.hidden = true
}

export function hoverCard(anchor, build) {
  const show = () => {
    if (!card) {
      card = el('div', { class: 'hovercard' })
      document.body.append(card)
    }
    clear(card)
    build(card)
    card.hidden = false
    place(anchor)
  }
  anchor.addEventListener('mouseenter', show)
  anchor.addEventListener('focus', show)
  anchor.addEventListener('mouseleave', hideHoverCard)
  anchor.addEventListener('blur', hideHoverCard)
  return anchor
}

// Prefer the right of the anchor, fall back to the left, then clamp into view.
function place(anchor) {
  const a = anchor.getBoundingClientRect()
  const width = Math.min(400, window.innerWidth - 24)
  card.style.width = `${width}px`

  let left = a.right + 12
  if (left + width > window.innerWidth - 12) left = a.left - width - 12
  if (left < 12) left = Math.max(12, Math.min(a.left, window.innerWidth - width - 12))

  const height = card.offsetHeight
  const top = Math.max(12, Math.min(a.top - 6, window.innerHeight - height - 12))
  card.style.left = `${left}px`
  card.style.top = `${top}px`
}

window.addEventListener('scroll', hideHoverCard, { passive: true })

/* ---------- drawer ---------- */

const drawer = () => document.getElementById('drawer')
const scrim = () => document.getElementById('drawer-scrim')

export function openDrawer(title, build) {
  const body = document.getElementById('drawer-body')
  document.getElementById('drawer-title').textContent = title
  clear(body)
  build(body)
  drawer().hidden = false
  scrim().hidden = false
  body.scrollTop = 0
  document.body.style.overflow = 'hidden'
  document.getElementById('drawer-close').focus()
}

export function closeDrawer() {
  drawer().hidden = true
  scrim().hidden = true
  document.body.style.overflow = ''
}

export function initDrawer() {
  document.getElementById('drawer-close').addEventListener('click', closeDrawer)
  scrim().addEventListener('click', closeDrawer)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !drawer().hidden) closeDrawer()
  })
}

/* ---------- exports ---------- */

const csvCell = (value) => {
  const s = String(value ?? '')
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')
}

export function downloadCsv(filename, header, rows) {
  const blob = new Blob([`﻿${toCsv(header, rows)}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = el('a', { href: url, download: filename.endsWith('.csv') ? filename : `${filename}.csv` })
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function copyText(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text)
    toast(label)
  } catch {
    toast('Clipboard blocked by the browser', { error: true })
  }
}

/* ---------- data table ---------- */

// Every row is on the page, so the scroll bar and the browser's own search cover the whole
// table. Rows go in a few at a time so a long table does not freeze the page while it is
// drawn. Beyond ROWS_AT_ONCE the rest waits for a button.
const CHUNK = 200
const ROWS_AT_ONCE = 5000

export class DataTable {
  /**
   * columns: { key, label, className?, sortable?, align?, sortValue?(row), render?(row), csv?(row), width? }
   * maxHeight: scroll the table in a box of this height instead of along the page
   */
  constructor(options) {
    this.opts = {
      searchable: true,
      exportable: true,
      searchPlaceholder: 'Filter results',
      exportName: 'neuromix',
      emptyMessage: 'No rows to show.',
      ...options,
    }
    this.rows = options.rows ?? []
    this.filtered = this.rows
    this.sort = options.initialSort ?? null
    this.query = ''
    this.node = el('div', { class: 'panel data-table' })
    this.render()
  }

  setRows(rows) {
    this.rows = rows
    this.render()
  }

  applyFilter() {
    const q = this.query.trim().toLowerCase()
    const search = this.opts.searchText
    this.filtered = !q || !search
      ? this.rows
      : this.rows.filter((row) => search(row).toLowerCase().includes(q))
    if (this.sort) {
      const col = this.opts.columns.find((c) => c.key === this.sort.key)
      if (col) {
        const value = col.sortValue ?? ((row) => row[col.key])
        const dir = this.sort.dir === 'asc' ? 1 : -1
        this.filtered = [...this.filtered].sort((a, b) => {
          const va = value(a)
          const vb = value(b)
          if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir
          return String(va).localeCompare(String(vb)) * dir
        })
      }
    }
  }

  exportRows() {
    const cols = this.opts.columns.filter((c) => c.csv !== false)
    return {
      header: cols.map((c) => c.label),
      rows: this.filtered.map((row) => cols.map((c) => (typeof c.csv === 'function' ? c.csv(row) : row[c.key] ?? ''))),
    }
  }

  // Built once. Replacing it with every redraw would take the focus out of the filter box
  // while someone is still typing in it.
  buildToolbar() {
    const { searchable, exportable, searchPlaceholder, caption, toolbarExtra } = this.opts
    const toolbar = el('div', { class: 'table-toolbar' })
    if (caption) toolbar.append(el('div', { class: 'grow', html: caption }))
    if (toolbarExtra) toolbar.append(toolbarExtra)
    if (searchable) {
      toolbar.append(el('input', {
        type: 'search',
        placeholder: searchPlaceholder,
        value: this.query,
        'aria-label': searchPlaceholder,
        oninput: debounce((e) => {
          this.query = e.target.value
          this.render()
        }, 200),
      }))
    }
    if (exportable) {
      toolbar.append(el('button', {
        class: 'btn btn-sm',
        type: 'button',
        title: 'Download the filtered rows as CSV',
        onclick: () => {
          const { header, rows } = this.exportRows()
          downloadCsv(this.opts.exportName, header, rows)
        },
      }, ['Export CSV']))
    }
    return toolbar
  }

  headRow() {
    return el('tr', {}, this.opts.columns.map((col) => {
      const sorted = this.sort?.key === col.key
      const th = el('th', {
        class: `${col.sortable === false ? '' : 'sortable'}${col.className === 'num' ? ' num' : ''}`,
        scope: 'col',
        style: col.width ? `width:${col.width}` : null,
      }, [col.label])
      if (sorted) th.setAttribute('aria-sort', this.sort.dir === 'asc' ? 'ascending' : 'descending')
      if (col.sortable !== false) {
        th.append(el('span', { class: 'arrow', text: sorted ? (this.sort.dir === 'asc' ? '↑' : '↓') : '↕' }))
        th.addEventListener('click', () => {
          const dir = sorted && this.sort.dir === 'asc' ? 'desc' : 'asc'
          this.sort = { key: col.key, dir }
          // Sorted from part way down the page: go to the new first row, not the middle.
          const down = this.node.getBoundingClientRect().top < 0
          this.render()
          if (down) this.node.scrollIntoView({ block: 'start' })
        })
      }
      return th
    }))
  }

  bodyRow(row) {
    const tr = el('tr', { class: this.opts.rowClass?.(row) ?? '' })
    for (const col of this.opts.columns) {
      const td = el('td', { class: col.className ?? '' })
      const content = col.render ? col.render(row) : row[col.key]
      if (content instanceof Node) td.append(content)
      else td.textContent = content ?? ''
      tr.append(td)
    }
    return tr
  }

  render() {
    if (!this.toolbar) {
      this.toolbar = this.buildToolbar()
      this.node.append(this.toolbar)
    }
    const across = this.wrap?.scrollLeft ?? 0
    while (this.toolbar.nextSibling) this.toolbar.nextSibling.remove()
    this.fitting?.disconnect()
    clearTimeout(this.filling)

    this.applyFilter()
    if (!this.filtered.length) {
      this.node.append(el('div', { class: 'panel-body' }, [el('p', { class: 'hint', text: this.opts.emptyMessage })]))
      return
    }

    const body = el('tbody')
    const table = el('table', { class: 'data' }, [el('thead', {}, [this.headRow()]), body])
    const wrap = el('div', { class: 'table-wrap' }, [table])
    const foot = el('div', { class: 'table-foot' })
    this.node.append(wrap)
    // The row count matters where there is a filter, or where some rows are held back.
    if (this.opts.searchable || this.filtered.length > ROWS_AT_ONCE) this.node.append(foot)
    if (this.opts.maxHeight) wrap.style.maxHeight = this.opts.maxHeight
    else this.fit(wrap, table)
    this.fill(body, foot, Math.min(this.filtered.length, ROWS_AT_ONCE))
    this.wrap = wrap
    wrap.scrollLeft = across
  }

  fill(body, foot, limit) {
    const rows = this.filtered
    const count = `${fmt(rows.length)} row${rows.length === 1 ? '' : 's'}`
      + (rows.length !== this.rows.length ? ` (filtered from ${fmt(this.rows.length)})` : '')
    clear(foot)
    if (limit < rows.length) {
      foot.append(
        el('span', { text: `First ${fmt(limit)} of ${count}` }),
        el('button', {
          class: 'btn btn-sm', type: 'button', onclick: () => this.fill(body, foot, rows.length),
        }, [`Show all ${fmt(rows.length)}`]),
      )
    } else foot.append(el('span', { text: count }))

    const step = () => {
      // The bigger the table, the bigger the step: each one makes the browser lay out all
      // the rows so far again.
      const at = body.childElementCount
      const upTo = Math.min(limit, at + Math.max(CHUNK, at))
      body.append(...rows.slice(at, upTo).map((row) => this.bodyRow(row)))
      if (upTo < limit) this.filling = setTimeout(() => { if (body.isConnected) step() })
    }
    step()
  }

  // The headings stay in view below the top bar while the page scrolls. That cannot work for
  // a table wider than its panel, which needs a sideways scroll bar of its own, so a wide
  // one scrolls in both directions inside a box as tall as the window.
  fit(wrap, table) {
    const bar = document.querySelector('.topbar')
    const measure = () => {
      wrap.classList.toggle('along-page', table.offsetWidth <= this.node.clientWidth)
      this.node.style.setProperty('--top-bar', `${bar?.offsetHeight ?? 0}px`)
    }
    this.fitting = new ResizeObserver(measure)
    this.fitting.observe(wrap)
    this.fitting.observe(table)
  }
}
