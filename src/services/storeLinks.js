// Store links for Where to buy.
//
// One IGDB `games` query per game. A URL is kept only when it is https and
// its host is a store host below, or a subdomain of one. Lookalikes such as
// store.playstation.com.evil.io do not match. IGDB website type numbers are
// never used. Prices stay null until the affiliate sprint.

const STORES = [
  {
    store: 'playstation',
    name: 'PlayStation Store',
    hosts: ['store.playstation.com'],
    platforms: [
      [167, 'PS5'],
      [48, 'PS4'],
    ],
  },
  {
    store: 'xbox',
    name: 'Xbox Store',
    hosts: ['xbox.com', 'microsoft.com'],
    platforms: [
      [169, 'Xbox Series X|S'],
      [49, 'Xbox One'],
    ],
  },
  {
    store: 'nintendo',
    name: 'Nintendo eShop',
    hosts: ['nintendo.com', 'nintendo.co.uk'],
    platforms: [
      [508, 'Switch 2'],
      [130, 'Switch'],
    ],
  },
  {
    store: 'steam',
    name: 'Steam',
    hosts: ['store.steampowered.com'],
    platforms: [[6, 'PC']],
  },
  {
    store: 'epic',
    name: 'Epic Games Store',
    hosts: ['store.epicgames.com', 'epicgames.com'],
    platforms: [[6, 'PC']],
  },
  {
    store: 'gog',
    name: 'GOG',
    hosts: ['gog.com'],
    platforms: [[6, 'PC']],
  },
]

const BASE_ORDER = STORES.map((store) => store.store)

// Viewer onboarding ids that pull stores forward. mobile and retro match none.
const VIEWER_STORES = {
  playstation: ['playstation'],
  xbox: ['xbox'],
  nintendo: ['nintendo'],
  pc: ['steam', 'epic', 'gog'],
}

const FIELDS =
  'websites.url, websites.type, platforms.id, ' +
  'external_games.uid, external_games.external_game_source, external_games.url'

/** @type {Map<number, Array>} */
const linkCache = new Map()

/** @type {Map<number, Promise<Array>>} */
const linkFlight = new Map()

/** @type {string[]|null} */
let myPlatformsCache = null

/** @type {Promise<string[]>|null} */
let myPlatformsFlight = null

function hostMatches(hostname, allowed) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '')
  const base = allowed.toLowerCase()
  return host === base || host.endsWith(`.${base}`)
}

function classifyUrl(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  const hostname = parsed.hostname
  if (!hostname) return null
  for (const store of STORES) {
    if (store.hosts.some((allowed) => hostMatches(hostname, allowed))) {
      return { store: store.store, url: trimmed }
    }
  }
  return null
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function platformIdsOf(platforms) {
  const ids = new Set()
  for (const entry of asArray(platforms)) {
    const id = entry && typeof entry === 'object' ? entry.id : undefined
    if (typeof id === 'number' && Number.isInteger(id)) ids.add(id)
  }
  return ids
}

function steamAppId(uid) {
  if (typeof uid === 'number' && Number.isSafeInteger(uid) && uid >= 0) return String(uid)
  if (typeof uid === 'string' && /^[0-9]+$/.test(uid)) return uid
  return null
}

function isSteamSource(value) {
  return value === 1 || value === '1'
}

function remember(found, raw) {
  const hit = classifyUrl(raw)
  if (!hit || found.has(hit.store)) return
  found.set(hit.store, hit.url)
}

/**
 * Store rows for one IGDB games row, in the fixed store order.
 * The first valid URL for a store wins. websites, then external_games.url,
 * then a Steam app URL built from external_game_source 1 when its uid is
 * all digits and Steam does not already have a link.
 * @param {object|null|undefined} game
 * @returns {Array<{ store: string, name: string, url: string, platforms: string[], price: null, regularPrice: null, currency: null }>}
 */
export function storeLinksFromGame(game) {
  if (!game || typeof game !== 'object') return []

  const found = new Map()
  for (const site of asArray(game.websites)) {
    remember(found, site && typeof site === 'object' ? site.url : undefined)
  }
  const external = asArray(game.external_games)
  for (const entry of external) {
    remember(found, entry && typeof entry === 'object' ? entry.url : undefined)
  }
  if (!found.has('steam')) {
    for (const entry of external) {
      if (!entry || typeof entry !== 'object' || !isSteamSource(entry.external_game_source)) continue
      const uid = steamAppId(entry.uid)
      if (!uid) continue
      remember(found, `https://store.steampowered.com/app/${uid}`)
      if (found.has('steam')) break
    }
  }

  const onGame = platformIdsOf(game.platforms)
  const rows = []
  for (const store of STORES) {
    const url = found.get(store.store)
    if (!url) continue
    rows.push({
      store: store.store,
      name: store.name,
      url,
      platforms: store.platforms.filter(([id]) => onGame.has(id)).map(([, label]) => label),
      price: null,
      regularPrice: null,
      currency: null,
    })
  }
  return rows
}

function gameIdNumber(gameId) {
  if (typeof gameId === 'number' && Number.isSafeInteger(gameId) && gameId > 0) return gameId
  if (typeof gameId === 'string' && /^[0-9]+$/.test(gameId)) {
    const id = Number(gameId)
    if (Number.isSafeInteger(id) && id > 0) return id
  }
  return null
}

/**
 * Stores that sell this game. Cached per id. In-flight calls share one
 * request. Any error resolves to [].
 * @param {number|string} gameId
 * @returns {Promise<Array>}
 */
export async function getStoreLinks(gameId) {
  const id = gameIdNumber(gameId)
  if (id == null) return []
  if (linkCache.has(id)) return linkCache.get(id)
  const pending = linkFlight.get(id)
  if (pending) return pending

  const flight = (async () => {
    try {
      const { igdbRequest, whenGameDetail } = await import('./igdb')
      // The game page asks for the same row; use it when it is on its way.
      await whenGameDetail(id)
      if (linkCache.has(id)) return linkCache.get(id)
      const query = `fields ${FIELDS};\nwhere id = ${id};`
      const games = await igdbRequest('games', query)
      if (!Array.isArray(games)) return []
      const rows = storeLinksFromGame(games[0])
      linkCache.set(id, rows)
      return rows
    } catch {
      return []
    } finally {
      linkFlight.delete(id)
    }
  })()

  linkFlight.set(id, flight)
  return flight
}

/** A games row that carries the store fields (the game page's own request). */
export function primeStoreLinks(game) {
  const id = gameIdNumber(game?.id)
  if (id == null || linkCache.has(id)) return
  linkCache.set(id, storeLinksFromGame(game))
}

/** Ordered rows without a request, when both halves are already known. */
export function peekOrderedStoreLinks(gameId) {
  const id = gameIdNumber(gameId)
  if (id == null || !linkCache.has(id) || myPlatformsCache === null) return undefined
  return orderStoreLinks(linkCache.get(id), myPlatformsCache)
}

/**
 * Stores the viewer plays on first, each group in the fixed store order.
 * mobile and retro match nothing. An empty list leaves the fixed order.
 * @param {Array} rows
 * @param {string[]|null|undefined} viewerPlatforms
 */
export function orderStoreLinks(rows, viewerPlatforms) {
  const list = asArray(rows)
  const viewer = new Set(
    asArray(viewerPlatforms).filter((id) => typeof id === 'string' && id)
  )
  const preferred = new Set()
  for (const id of viewer) {
    for (const store of VIEWER_STORES[id] || []) preferred.add(store)
  }
  const byStore = new Map()
  for (const row of list) {
    if (!row || typeof row !== 'object' || !row.store || byStore.has(row.store)) continue
    byStore.set(row.store, row)
  }
  const ordered = []
  for (const store of BASE_ORDER) {
    if (preferred.has(store) && byStore.has(store)) ordered.push(byStore.get(store))
  }
  for (const store of BASE_ORDER) {
    if (!preferred.has(store) && byStore.has(store)) ordered.push(byStore.get(store))
  }
  return ordered
}

/**
 * Closed-card summary. Platform labels are unique and follow row order.
 * @param {Array} rows
 * @returns {{ count: number, platformLabels: string[] }}
 */
export function summarizeStoreLinks(rows) {
  const list = asArray(rows)
  const platformLabels = []
  const seen = new Set()
  for (const row of list) {
    for (const label of asArray(row && typeof row === 'object' ? row.platforms : null)) {
      if (typeof label !== 'string' || !label || seen.has(label)) continue
      seen.add(label)
      platformLabels.push(label)
    }
  }
  return { count: list.length, platformLabels }
}

/**
 * The signed-in user's onboarding platforms, once per session.
 * No user or any error resolves to [], which leaves store order fixed.
 * @returns {Promise<string[]>}
 */
export async function getMyPlatforms() {
  if (myPlatformsCache !== null) return myPlatformsCache
  if (myPlatformsFlight) return myPlatformsFlight

  const flight = (async () => {
    try {
      // Lazy so the pure helpers stay importable under node --test.
      const { supabase } = await import('./supabase')
      const { data: sessionData, error: sessionErr } = await supabase.auth.getSession()
      const userId = sessionData?.session?.user?.id
      if (sessionErr || !userId) {
        myPlatformsCache = []
        return myPlatformsCache
      }
      const { data, error } = await supabase
        .from('users')
        .select('platforms')
        .eq('id', userId)
        .maybeSingle()
      const platforms = data?.platforms
      if (error || !Array.isArray(platforms)) {
        myPlatformsCache = []
        return myPlatformsCache
      }
      myPlatformsCache = platforms.filter((id) => typeof id === 'string' && id)
      return myPlatformsCache
    } catch {
      myPlatformsCache = []
      return myPlatformsCache
    } finally {
      myPlatformsFlight = null
    }
  })()

  myPlatformsFlight = flight
  return flight
}
