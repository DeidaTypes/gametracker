// Time-to-beat service — fetches IGDB `game_time_to_beats` data via the proxy.
//
// IGDB game_time_to_beats fields (all in SECONDS, all nullable):
//   hastily    — rush playthrough (main story only, minimal extras)
//   normally   — balanced playthrough (some side quests, not completionist)
//   completely — 100% completion
//   count      — number of submissions backing these averages
//   game_id    — IGDB game ID FK
//
// NOTE: the igdb-proxy edge function must be redeployed after adding
// 'game_time_to_beats' to ALLOWED_ENDPOINTS. Run:
//   supabase functions deploy igdb-proxy
// or deploy from the Supabase dashboard.

// ── Dual-layer cache: in-memory (fast) + localStorage (survives reload) ─────

// v2: invalidates caches that may have stored null when game_time_to_beats
// was not yet allowed by the igdb-proxy Edge Function.
const LS_KEY = 'gt:ttb:v2'
const MEM_TTL_MS = 5 * 60 * 1000 // 5 minutes
const LS_TTL_MS = 24 * 60 * 60 * 1000 // 24 hours — IGDB TTB data rarely changes

/** @type {Map<number, { data: object|null, expiresAt: number }>} */
const memCache = new Map()

/** @type {Map<number, Promise<object|null>>} */
const inflight = new Map()

function readLsCache() {
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (!raw) return {}
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

function writeLsCache(store) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(store))
  } catch {
    // Quota exceeded — continue without caching.
  }
}

function lsGet(igdbGameId) {
  const store = readLsCache()
  const entry = store[igdbGameId]
  if (!entry) return undefined
  if (Date.now() > entry.expiresAt) return undefined
  return entry.data // may be null (confirmed no-entry)
}

function lsSet(igdbGameId, data) {
  const store = readLsCache()
  store[igdbGameId] = { data, expiresAt: Date.now() + LS_TTL_MS }
  writeLsCache(store)
}

// ── Core fetch ────────────────────────────────────────────────────────────────

function toTimeToBeat(row) {
  return {
    hastilySeconds: typeof row.hastily === 'number' ? row.hastily : null,
    normallySeconds: typeof row.normally === 'number' ? row.normally : null,
    completelySeconds: typeof row.completely === 'number' ? row.completely : null,
    count: typeof row.count === 'number' ? row.count : 0,
  }
}

/** One request for any number of games. Map of game id → entry; a game IGDB
 *  has no entry for is simply absent. */
async function fetchFromIgdb(ids) {
  const query = `fields game_id, hastily, normally, completely, count;
where game_id = (${ids.join(',')});
limit ${ids.length};`

  // Loaded lazily so isPlausibleTimeToBeat stays importable under plain
  // `node --test` (igdb.js pulls in browser-only modules).
  const { igdbRequest } = await import('./igdb')
  const rows = await igdbRequest('game_time_to_beats', query)
  const found = new Map()
  if (Array.isArray(rows)) rows.forEach((row) => found.set(Number(row.game_id), toTimeToBeat(row)))
  return found
}

/** Caches the result for `id` and shares the request while it is running. */
function track(id, request) {
  const promise = request
    .then((data) => {
      if (data === null && import.meta.env.DEV) {
        console.warn(`[timeToBeat] no IGDB entry for game ${id} (null result)`)
      }
      memCache.set(id, { data, expiresAt: Date.now() + MEM_TTL_MS })
      lsSet(id, data)
      return data
    })
    .catch((err) => {
      console.error(`[timeToBeat] fetch failed for game ${id}:`, err.message ?? err)
      return null
    })
    .finally(() => {
      inflight.delete(id)
    })

  inflight.set(id, promise)
  return promise
}

// ── Public API ────────────────────────────────────────────────────────────────

const MAX_PLAUSIBLE_HOURS = 1000
const MIN_SUBMISSIONS = 3

/**
 * Whether a time-to-beat entry is believable enough to show. False when any
 * value is over 1,000 hours, when the values present are out of order
 * (rushed > main, main > completionist), or when fewer than 3 people
 * submitted times.
 *
 * @param {{hastilySeconds?:number|null, normallySeconds?:number|null, completelySeconds?:number|null, count?:number|null}|null|undefined} ttb
 * @returns {boolean}
 */
export function isPlausibleTimeToBeat(ttb) {
  if (!ttb) return false
  const present = [ttb.hastilySeconds, ttb.normallySeconds, ttb.completelySeconds]
    .filter((s) => typeof s === 'number' && Number.isFinite(s) && s > 0)
  if (present.length === 0) return false
  if (present.some((s) => s / 3600 > MAX_PLAUSIBLE_HOURS)) return false
  for (let i = 1; i < present.length; i++) {
    if (present[i - 1] > present[i]) return false
  }
  // fetchFromIgdb stores a missing count as 0, so 0 means "unknown" here.
  const count = ttb.count
  if (typeof count === 'number' && count > 0 && count < MIN_SUBMISSIONS) return false
  return true
}

/**
 * Fetch time-to-beat data for an IGDB game ID.
 *
 * Returns { hastilySeconds, normallySeconds, completelySeconds, count } or
 * null when IGDB has no entry for the game. Never fabricates times.
 *
 * Results are cached in memory (5 min) and localStorage (24 h) so
 * game detail, Home, and Library never re-fetch the same game.
 *
 * @param {number|string} igdbGameId
 * @returns {Promise<{hastilySeconds:number|null, normallySeconds:number|null, completelySeconds:number|null, count:number}|null>}
 */
export async function getTimeToBeat(igdbGameId) {
  const id = Number(igdbGameId)
  if (!id) return null

  // 1. Memory cache
  const memEntry = memCache.get(id)
  if (memEntry && Date.now() < memEntry.expiresAt) {
    return memEntry.data
  }

  // 2. localStorage cache
  const lsData = lsGet(id)
  if (lsData !== undefined) {
    memCache.set(id, { data: lsData, expiresAt: Date.now() + MEM_TTL_MS })
    return lsData
  }

  // 3. Deduplicate concurrent fetches for the same game
  if (inflight.has(id)) {
    return inflight.get(id)
  }

  return track(id, fetchFromIgdb([id]).then((found) => found.get(id) ?? null))
}

/**
 * Reads time to beat for several games in one request, for games whose page
 * has not been opened yet (gameWarm.js). Games already cached are skipped.
 */
export function warmTimeToBeat(ids) {
  const need = [...new Set((ids || []).map(Number))].filter(
    (id) => id && getCachedTimeToBeatSync(id) === undefined && !inflight.has(id)
  )
  if (!need.length) return
  const batch = fetchFromIgdb(need)
  need.forEach((id) => track(id, batch.then((found) => found.get(id) ?? null)))
}

/**
 * Read cached time-to-beat data only — memory + localStorage, no network.
 * Returns `undefined` when nothing is cached yet (caller should omit the
 * segment). Returns `null` when a prior fetch confirmed IGDB has no entry.
 *
 * @param {number|string} igdbGameId
 * @returns {{ hastilySeconds:number|null, normallySeconds:number|null, completelySeconds:number|null, count:number }|null|undefined}
 */
export function getCachedTimeToBeatSync(igdbGameId) {
  const id = Number(igdbGameId)
  if (!id) return undefined

  const memEntry = memCache.get(id)
  if (memEntry && Date.now() < memEntry.expiresAt) {
    return memEntry.data
  }

  const lsData = lsGet(id)
  if (lsData !== undefined) {
    memCache.set(id, { data: lsData, expiresAt: Date.now() + MEM_TTL_MS })
    return lsData
  }

  return undefined
}

/**
 * Evict a single game from both caches (e.g. after a forced refresh).
 * @param {number|string} igdbGameId
 */
export function evictTimeToBeat(igdbGameId) {
  const id = Number(igdbGameId)
  memCache.delete(id)
  const store = readLsCache()
  delete store[id]
  writeLsCache(store)
}
