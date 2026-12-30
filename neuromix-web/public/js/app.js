import { loadDatabase, databaseChanged } from './store.js'
import { el, clear, initDrawer, toast } from './ui.js'
import * as genes from './views/genes.js'
import * as lists from './views/lists.js'
import * as about from './views/about.js'

const VIEWS = { genes, lists, about }
const ROUTES = Object.keys(VIEWS)

const routeName = () => {
  const name = location.hash.replace(/^#\/?/, '').split('?')[0]
  return ROUTES.includes(name) ? name : 'genes'
}

function show(name) {
  for (const route of ROUTES) {
    const section = document.getElementById(`view-${route}`)
    section.hidden = route !== name
  }
  for (const link of document.querySelectorAll('#tabs a')) {
    if (link.dataset.route === name) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  VIEWS[name].onShow?.()
  document.title = `NeurOmix ${{ genes: 'gene analysis', lists: 'gene list analysis', about: 'about' }[name]}`
}

window.addEventListener('hashchange', () => show(routeName()))

const UPDATE_CHECK_MS = 5 * 60 * 1000

function watchForUpdates() {
  let lastCheck = Date.now()
  let offered = false
  const check = async () => {
    if (offered || document.hidden || Date.now() - lastCheck < UPDATE_CHECK_MS) return
    lastCheck = Date.now()
    if (!(await databaseChanged())) return
    offered = true
    document.getElementById('main').prepend(el('div', { class: 'update-banner', role: 'status' }, [
      el('span', { text: 'The database has been updated since this page was opened.' }),
      el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: 'Reload', onclick: () => location.reload() }),
    ]))
  }
  document.addEventListener('visibilitychange', check)
  setInterval(check, UPDATE_CHECK_MS)
}

initDrawer()

loadDatabase()
  .then(() => {
    document.getElementById('boot').remove()
    if (!location.hash) location.hash = '#/genes'
    for (const route of ROUTES) VIEWS[route].mount(document.getElementById(`view-${route}`))
    show(routeName())
    watchForUpdates()
  })
  .catch((err) => {
    const boot = document.getElementById('boot')
    clear(boot)
    boot.append(el('div', { class: 'empty' }, [
      el('h3', { text: 'The database could not be loaded' }),
      el('p', { text: err.message }),
      el('p', { class: 'hint', text: 'Run "npm run build:data" to regenerate public/data/neuromix.json, then reload.' }),
    ]))
    toast(err.message, { error: true })
  })
