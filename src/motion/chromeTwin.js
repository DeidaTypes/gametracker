/**
 * chromeTwin — the tab bar and the + button travel with their page.
 *
 * Both are fixed above everything, so while a page slid in over Home they hung
 * on top of it, fading, and on the way back they only came up after Home had
 * landed. On an iPhone they belong to a screen: a page that hides the tab bar
 * covers it on the way in, and a page that shows it brings it along.
 *
 * They cannot be moved into the page (they outlive it), so for the length of a
 * slide a still copy sits in the moving page and the live ones are hidden. The
 * swap is one frame, copy and original in the same place, no transition.
 *
 *   push  App.jsx puts the copy in the layer that owns it, and drops it on landing
 *   back  backTransition.js puts it in the reveal or the page leaving
 */

const holders = new Map()
let snapGen = 0

// From state, not computed style: this runs on the tap, and asking the browser
// for a style there makes it lay out the page before the slide can start.
function navShown(nav) {
  const { classList } = document.body
  return !!nav &&
    !nav.matches('.bottom-nav--hidden, .bottom-nav--scroll-hidden') &&
    !['nav-pill-away', 'nav-dimmed', 'keyboard-open'].some((c) => classList.contains(c))
}

function still(el) {
  const copy = el.cloneNode(true)
  copy.removeAttribute('id')
  copy.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'))
  return copy
}

/** Copies of what is on screen right now. Call before the route changes it. */
export function copyChrome() {
  const nav = document.querySelector('.app > .bottom-nav')
  const fab = document.querySelector('body > .home-fab-root')
  const copy = { nav: null, fab: null }
  if (navShown(nav)) copy.nav = still(nav)
  if (fab && document.body.dataset.tabShown === 'home' && !fab.classList.contains('home-fab-root--open')) {
    copy.fab = still(fab)
    copy.fab.querySelectorAll('.home-fab-menu, .home-fab-backdrop').forEach((n) => n.remove())
  }
  return copy
}

/** The tab bar as it stands at rest, for a page that is about to show it. */
export function liveNavCopy() {
  const nav = document.querySelector('.app > .bottom-nav')
  return nav && !nav.matches('.bottom-nav--hidden') ? still(nav) : null
}

/**
 * The element to put in the moving page, or null. The tab bar belongs to the
 * page that shows it, so it travels only when the other page hides it
 * (`nav`); when both show it, the live one stays up over both.
 */
export function buildTwin(copy, { nav: withNav = true } = {}) {
  const nav = withNav ? copy?.nav : null
  const fab = copy?.fab
  if (!nav && !fab) return null
  const twin = document.createElement('div')
  twin.className = 'chrome-twin'
  twin.setAttribute('aria-hidden', 'true')
  twin.inert = true
  if (nav) twin.appendChild(nav.cloneNode(true))
  if (fab) twin.appendChild(fab.cloneNode(true))
  return twin
}

function sync() {
  const all = [...holders.values()].flat()
  const { classList } = document.body
  classList.toggle('chrome-held-nav', all.some((t) => t.querySelector('.bottom-nav')))
  classList.toggle('chrome-held-fab', all.some((t) => t.querySelector('.home-fab-root')))
}

/** Hide the live ones for as long as `twin` stands in for them. */
export function holdChrome(owner, twin) {
  if (!twin) return
  holders.set(owner, [...(holders.get(owner) || []), twin])
  sync()
}

/** Take the copy away and show the live ones, in the same frame. */
export function releaseChrome(owner) {
  const twins = holders.get(owner)
  if (!twins) return
  holders.delete(owner)
  twins.forEach((twin) => twin.remove())
  const { classList } = document.body
  const gen = ++snapGen
  classList.add('chrome-snap')
  sync()
  // Drawn at rest before their own transitions come back on.
  let done = false
  const unsnap = () => {
    if (done) return
    done = true
    if (gen === snapGen) classList.remove('chrome-snap')
  }
  requestAnimationFrame(() => requestAnimationFrame(unsnap))
  setTimeout(unsnap, 100)
}
