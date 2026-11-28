// In-memory place for the Search page. Keyed by the history entry
// (useLocation().key) so Back returns to the same text, tab and scroll,
// and a new visit — a new history entry — starts empty.
// No localStorage, no URL writes.

const MAX_ENTRIES = 20

/** @type {Map<string, { query: string, activeTab: string, scrollTop: number }>} */
const sessions = new Map()

function blank() {
  return { query: '', activeTab: 'all', scrollTop: 0 }
}

export function readSearchSession(key) {
  if (!key) return null
  return sessions.get(key) || null
}

export function writeSearchSession(key, patch) {
  if (!key || !patch) return
  const next = { ...(sessions.get(key) || blank()), ...patch }
  // Re-insert so the updated entry is the newest.
  sessions.delete(key)
  sessions.set(key, next)
  while (sessions.size > MAX_ENTRIES) {
    const oldest = sessions.keys().next().value
    sessions.delete(oldest)
  }
}

export function clearSearchSession(key) {
  if (!key) return
  sessions.delete(key)
}
