// IGDB API Service
// Every request goes through the igdb-proxy Supabase Edge Function, which
// holds the Twitch credentials as Supabase secrets. The client never sees them.

import {
  Handshake,
  Ghost,
  BookOpen,
  Star,
  Globe,
  Puzzle,
  Gem,
  Swords,
  Zap,
  Sofa,
} from 'lucide-react'
import { normalizeGame, normalizeGames } from './normalizeGame'
import { fetchWithTimeout } from '../utils/fetchWithTimeout'
import { buildWhyLine } from './swipeService'
import { coverUrl, IGDB_COVER_TOKENS, rewriteCoverToken } from './igdbImage'
import { buildNameMatchClause, cleanTerm, looserTokens } from './searchNormalize'
import { primeStoreLinks } from './storeLinks'

// IGDB documents a soft cap of ~4 requests/second per Twitch app token with
// bursts of up to 8 in-flight. We sit well under that with the per-batch
// `getDiscoveryDeck` pattern (one multiquery + occasional taste-seed lookup),
// but a lightweight throttle is cheap insurance for refill bursts.
const RATE_WINDOW_MS = 1000
const RATE_MAX_REQUESTS = 4
const rateWindow = []
async function throttleIgdb() {
  while (true) {
    const now = Date.now()
    while (rateWindow.length && now - rateWindow[0] >= RATE_WINDOW_MS) {
      rateWindow.shift()
    }
    if (rateWindow.length < RATE_MAX_REQUESTS) {
      rateWindow.push(now)
      return
    }
    const wait = RATE_WINDOW_MS - (now - rateWindow[0]) + 5
    await new Promise((r) => setTimeout(r, wait))
  }
}

/**
 * Run a timeout-wrapped fetch, retrying ONCE on a transient connection
 * failure (timeout / network drop / aborted socket). This is the
 * "fail fast and retry" half of the resume-recovery story: the very first
 * IGDB request after the app returns from background can ride a socket the
 * OS tore down while the WebView was suspended. fetchWithTimeout guarantees
 * that stale request rejects quickly (instead of spinning forever); this
 * wrapper then transparently retries on a brand-new connection so the user
 * sees games load rather than an error banner.
 *
 * Only rejections (timeout/network) are retried — an HTTP response that
 * arrives with a non-2xx status resolves normally and is handled by the
 * caller, so we never retry a genuine 400/401.
 */
async function fetchIgdbWithRetry(input, init, retries = 1) {
  try {
    return await fetchWithTimeout(input, init)
  } catch (err) {
    if (retries > 0) {
      return fetchIgdbWithRetry(input, init, retries - 1)
    }
    throw err
  }
}

// Deployed Supabase Edge Function that owns the Twitch OAuth flow and forwards
// queries to IGDB. The only route to IGDB: works from anywhere (including a
// physical iPhone running the Capacitor build) and keeps credentials server-side.
const PROXY_URL = (import.meta.env.VITE_IGDB_PROXY_URL || '').replace(/\/$/, '')

// Supabase anon key — required by the Edge Function gateway as an Authorization
// bearer token. Without it the platform rejects the request with 401 before it
// ever reaches the igdb-proxy function.
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || ''

// ── Response cache — deduplicates concurrent identical IGDB queries ──────────

// Bumped whenever a query's shape or filtering semantics change (new fields,
// changed where-clause, changed post-filter logic) so a tab that's been open
// across a deploy — the in-memory Map survives until the page actually
// reloads — can't keep serving cache entries keyed off the previous
// version's query string / filtering behavior. v2: added `game_type` to
// SEARCH_FIELDS and switched filterOutDLC from a title regex to IGDB's
// `game_type` field (see filterOutDLC below).
const RESPONSE_CACHE_VERSION = 'v2'
const responseCache = new Map()
const CACHE_TTL = 5 * 60 * 1000 // 5 minutes
const inflightRequests = new Map()

// Exported (in addition to the internal callers below) so
// rateFromMemoryService.js can build cover URLs from raw IGDB
// `cover.image_id` fields without duplicating IGDB's URL scheme.
export function coverUrlFromImageId(imageId, size = 'cover_big') {
  return coverUrl(imageId, size)
}

function extractCoverUrl(game) {
  if (game.cover?.image_id) return coverUrlFromImageId(game.cover.image_id)
  if (game.cover?.url) {
    const url = `https:${game.cover.url}`
    for (const known of IGDB_COVER_TOKENS) {
      if (url.includes(known)) return rewriteCoverToken(url, 'cover_big')
    }
    return url
  }
  return null
}

/** True while no IGDB request is in the air (gameWarm.js reads ahead only then). */
export function isIgdbIdle() {
  return inflightRequests.size === 0
}

export async function igdbRequest(endpoint, query) {
  const cacheKey = `${RESPONSE_CACHE_VERSION}::${endpoint}::${query}`

  const cached = responseCache.get(cacheKey)
  if (cached && Date.now() < cached.expiresAt) {
    if (import.meta.env.DEV) console.log(`[⏱ igdb] cache HIT (${cacheKey.slice(0,60)})`)
    return cached.data
  }

  if (inflightRequests.has(cacheKey)) {
    return inflightRequests.get(cacheKey)
  }

  const request = executeIgdbRequest(endpoint, query, cacheKey)
  inflightRequests.set(cacheKey, request)
  request.finally(() => inflightRequests.delete(cacheKey))

  return request
}

// POST { endpoint, query } to the deployed igdb-proxy and return the IGDB JSON.
// Twitch auth happens server-side inside the function. With no proxy URL there
// is no other route: the request fails and the screen shows its error state.
async function executeIgdbRequest(endpoint, query, cacheKey) {
  if (!PROXY_URL) {
    throw new Error('IGDB proxy is not configured')
  }
  await throttleIgdb()
  const _t0 = Date.now()
  const response = await fetchIgdbWithRetry(PROXY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(SUPABASE_ANON_KEY
        ? {
            Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
            apikey: SUPABASE_ANON_KEY,
          }
        : {}),
    },
    body: JSON.stringify({ endpoint, query }),
  })

  if (import.meta.env.DEV) console.log(`[⏱ igdb] EdgeProxy TTFB (${endpoint}): ${Date.now() - _t0}ms`)
  if (!response.ok) {
    const errorText = await response.text()
    if (response.status === 401) {
      throw new Error('Unauthorized. The IGDB proxy rejected the request — check the igdb-proxy Edge Function secrets.')
    } else if (response.status === 400) {
      throw new Error(`Invalid API request: ${errorText}`)
    }
    throw new Error(`IGDB API error: ${response.status} - ${errorText}`)
  }

  const data = await response.json()
  if (import.meta.env.DEV) console.log(`[⏱ igdb] EdgeProxy total (${endpoint}, query=${query.slice(0,40).replace(/\n/g,' ')}…): ${Date.now() - _t0}ms, rows=${Array.isArray(data)?data.length:'?'}`)

  responseCache.set(cacheKey, { data, expiresAt: Date.now() + CACHE_TTL })

  return data
}

export async function getPopularGames(limit = 50) {
  const fiveYearsAgo = Math.floor(Date.now() / 1000) - (5 * 31536000)

  const query = `fields name, cover.image_id, genres.name, rating, rating_count, summary, first_release_date;
where cover != null & rating != null & rating_count != null & first_release_date >= ${fiveYearsAgo} & rating_count > 10;
sort rating_count desc;
limit ${limit};`

  try {
    const games = await igdbRequest('games', query)

    if (games.length < limit) {
      const relaxedQuery = `fields name, cover.image_id, genres.name, rating, rating_count, summary, first_release_date;
where cover != null & rating != null & first_release_date >= ${fiveYearsAgo};
sort rating_count desc;
limit ${limit};`
      return formatGames(await igdbRequest('games', relaxedQuery))
    }

    return formatGames(games)
  } catch (error) {
    console.error('Error in getPopularGames:', error)
    try {
      const fallbackQuery = `fields name, cover.image_id, genres.name, rating, rating_count, summary, first_release_date;
where cover != null & rating != null & first_release_date >= ${fiveYearsAgo};
sort rating desc;
limit ${limit};`
      return formatGames(await igdbRequest('games', fallbackQuery))
    } catch (fallbackError) {
      console.error('Fallback query also failed:', fallbackError)
      throw error
    }
  }
}

/**
 * Upcoming releases — games whose first_release_date falls within the
 * next 30 days. Sorted ascending so the soonest releases appear first.
 */
export async function getUpcomingReleases(limit = 30) {
  const now = Math.floor(Date.now() / 1000)
  const thirtyDaysFromNow = now + (30 * 24 * 60 * 60)

  // Explore's NewReleaseCard only needs name + cover + release date.
  // Removed: genres.name, rating, rating_count, summary, involved_companies.company.name
  // (each extra field adds IGDB query cost; involved_companies requires a subquery join).
  const query = `fields name, cover.image_id, first_release_date;
where first_release_date > ${now} & first_release_date < ${thirtyDaysFromNow} & cover != null;
sort first_release_date asc;
limit ${limit};`

  try {
    const games = await igdbRequest('games', query)
    return formatUpcomingGames(games)
  } catch (error) {
    console.error('Error in getUpcomingReleases:', error)
    return []
  }
}

// Upcoming-release formatter: keeps IGDB asc release order (don't re-sort by rating).
function formatUpcomingGames(games) {
  return normalizeGames(
    games
      .filter((game) => game.name)
      .map((game) => {
        const coverUrl = extractCoverUrl(game)

        let releaseDate = null
        let year = null
        if (game.first_release_date) {
          releaseDate = new Date(game.first_release_date * 1000)
          year = releaseDate.getFullYear()
        }

        return {
          id: game.id,
          title: game.name,
          developer: game.involved_companies?.[0]?.company?.name || 'Unknown',
          genre: game.genres?.map((g) => g.name).join(', ') || 'Unknown',
          rating: game.rating ? (game.rating / 20).toFixed(1) : null,
          year,
          image: coverUrl,
          description: game.summary || '',
          releaseDate,
        }
      }),
    'igdb'
  )
}

// NOTE: getRecentReleasesForDiscover / getRecentReleasesPage (the old
// date-only "New & Notable" queries) were removed — that section is now
// served entirely from the new_notable_pool cache table, gated by the
// release check + two-lane notability check in
// supabase/functions/new-notable/lanes.ts.
// See src/services/newNotableService.js. Live IGDB is touched only by the
// daily new-notable Edge Function, never on an Explore view.

export async function getRecentlyReleasedGames(limit = 30) {
  const oneYearAgo = Math.floor(Date.now() / 1000) - (365 * 24 * 60 * 60)
  const now = Math.floor(Date.now() / 1000)

  const query = `fields name, cover.image_id, genres.name, rating, rating_count, first_release_date;
where first_release_date >= ${oneYearAgo} & first_release_date <= ${now} & cover != null & rating != null;
sort first_release_date desc;
limit ${limit};`

  try {
    return formatGames(await igdbRequest('games', query))
  } catch (error) {
    console.error('Error in getRecentlyReleasedGames:', error)
    throw error
  }
}

export async function getTopGamesOfTheWeek(limit = 20) {
  const twoWeeksAgo = Math.floor(Date.now() / 1000) - (14 * 24 * 60 * 60)
  const now = Math.floor(Date.now() / 1000)

  const query = `fields name, cover.image_id, genres.name, rating, rating_count, first_release_date;
where first_release_date >= ${twoWeeksAgo} & first_release_date <= ${now} & cover != null & rating != null & rating_count != null;
sort rating_count desc;
limit ${limit * 2};`

  try {
    let games = await igdbRequest('games', query)

    if (games.length < limit) {
      const threeMonthsAgo = Math.floor(Date.now() / 1000) - (90 * 24 * 60 * 60)
      const fallbackQuery = `fields name, cover.image_id, genres.name, rating, rating_count, first_release_date;
where first_release_date >= ${threeMonthsAgo} & first_release_date <= ${now} & cover != null & rating != null;
sort rating_count desc;
limit ${limit * 2};`
      games = await igdbRequest('games', fallbackQuery)
    }

    return formatGames(games)
  } catch (error) {
    console.error('Error in getTopGamesOfTheWeek:', error)
    return getPopularGames(limit)
  }
}

/**
 * Sprint 5 P5: lightweight feed of popular games trending this week.
 * Used by the Home → Popular/New section ("Popular" tab). Returns the
 * compact { id, name, coverUrl, rating } shape — no DLC filtering, no
 * normalizeGame pass — because the caller renders covers in a 120px row,
 * not in the full library grid.
 *
 * Filter rationale:
 *   - rating_count > 5            → enough player ratings to be meaningful
 *   - cover != null               → no broken art in the row
 *   - first_release_date != null  → known release date (not a placeholder)
 *   - updated_at >= sevenDaysAgo  → recently active in IGDB (people are
 *                                   still talking about / patching it)
 */
export async function fetchPopularThisWeek() {
  const sevenDaysAgo = Math.floor(Date.now() / 1000) - 7 * 24 * 60 * 60

  const query = `fields name, cover.image_id, rating;
where rating_count > 5 & cover != null & first_release_date != null & updated_at >= ${sevenDaysAgo};
sort rating_count desc;
limit 8;`

  try {
    const games = await igdbRequest('games', query)
    return shapeForCoverRow(games)
  } catch (err) {
    console.error('[igdb] fetchPopularThisWeek failed:', err)
    return []
  }
}

/**
 * Sprint 5 P5: brand-new releases from the last 7 days, ordered by hype.
 * Used by the Home → Popular/New section ("New" tab).
 */
export async function fetchNewThisWeek() {
  const now = Math.floor(Date.now() / 1000)
  const sevenDaysAgo = now - 7 * 24 * 60 * 60

  const query = `fields name, cover.image_id, rating, hypes;
where first_release_date >= ${sevenDaysAgo} & first_release_date <= ${now} & cover != null;
sort hypes desc;
limit 8;`

  try {
    const games = await igdbRequest('games', query)
    return shapeForCoverRow(games)
  } catch (err) {
    console.error('[igdb] fetchNewThisWeek failed:', err)
    return []
  }
}

// Map raw IGDB rows into the compact shape the Home cover row expects.
// Rating is converted from IGDB's 0–100 scale to a 0–5 number (or null
// if absent) so the row can show "4.3" without each call site doing math.
function shapeForCoverRow(games) {
  return (games || [])
    .filter((g) => g && g.name && g.cover?.image_id)
    .map((g) => ({
      id: g.id,
      name: g.name,
      coverUrl: coverUrlFromImageId(g.cover.image_id),
      rating: typeof g.rating === 'number' ? g.rating / 20 : null,
    }))
}

// Genre/theme name -> IGDB id never changes, so once resolved it's cached
// for the life of the tab. Browse-category fetching calls getGamesByGenre
// for the same handful of genre names repeatedly (initial browse fetch,
// Search's genre cards, category-detail pages), and each call used to
// pay for a full "look up the id" round-trip before the actual games
// query could even start. Caching the id collapses that back down to a
// single hop after the first lookup.
//
// The per-NAME lookup that used to back this cache cost one `/genres`
// request per distinct name, so a cold browse-category fan-out spent five
// round-trips just resolving ids before any games query could start. Both
// resolvers now read the whole catalog once (localStorage, 7-day TTL — the
// same list the discovery deck already relies on) and answer every
// subsequent name from memory.
const genreIdCache = new Map()
const themeIdCache = new Map()

function indexByLowerName(rows, cache) {
  for (const row of rows || []) {
    if (row && row.id && row.name) cache.set(row.name.toLowerCase(), row.id)
  }
}

async function resolveGenreId(genreName) {
  const key = String(genreName || '').toLowerCase()
  if (genreIdCache.has(key)) return genreIdCache.get(key)
  const catalog = await fetchIgdbGenres()
  indexByLowerName(catalog.length ? catalog : FALLBACK_GENRES, genreIdCache)
  return genreIdCache.has(key) ? genreIdCache.get(key) : null
}

async function resolveThemeId(themeName) {
  const key = String(themeName || '').toLowerCase()
  if (themeIdCache.has(key)) return themeIdCache.get(key)
  indexByLowerName(await fetchIgdbThemes(), themeIdCache)
  return themeIdCache.has(key) ? themeIdCache.get(key) : null
}

/**
 * Fetch top games tagged with an IGDB *theme* (e.g. "Horror", "Sci-fi").
 * Themes are distinct from genres in IGDB — Horror is a theme, not a genre.
 */
export async function getGamesByTheme(themeName, limit = 30) {
  try {
    const themeId = await resolveThemeId(themeName)

    if (themeId == null) {
      console.warn(`Theme "${themeName}" not found`)
      return []
    }

    const sevenYearsAgo = Math.floor(Date.now() / 1000) - (7 * 31536000)

    const query = `fields name, cover.image_id, rating, rating_count, first_release_date;
where themes = ${themeId} & cover != null & rating != null & first_release_date >= ${sevenYearsAgo};
sort rating_count desc;
limit ${limit};`

    return formatGames(await igdbRequest('games', query))
  } catch (error) {
    console.error(`Error fetching games for theme ${themeName}:`, error)
    return []
  }
}

export async function getGamesByGenre(genreName, limit = 30) {
  try {
    const genreId = await resolveGenreId(genreName)

    if (genreId == null) {
      console.warn(`Genre "${genreName}" not found`)
      return []
    }

    const sevenYearsAgo = Math.floor(Date.now() / 1000) - (7 * 31536000)

    const query = `fields name, cover.image_id, rating, rating_count, first_release_date;
where genres = ${genreId} & cover != null & rating != null & first_release_date >= ${sevenYearsAgo};
sort rating_count desc;
limit ${limit};`

    return formatGames(await igdbRequest('games', query))
  } catch (error) {
    console.error(`Error fetching games for genre ${genreName}:`, error)
    return []
  }
}

/**
 * The IGDB name of one genre id (what Game Detail's genre chips carry), for a
 * screen title when the caller was not handed the name. Reads the cached genre
 * catalog, falling back to FALLBACK_GENRES; null when nobody knows the id.
 */
export async function getGenreName(genreId) {
  const id = Number(genreId)
  if (!Number.isInteger(id) || id <= 0) return null
  const catalog = await fetchIgdbGenres().catch(() => [])
  const known = [...catalog, ...FALLBACK_GENRES].find((g) => g.id === id)
  return known?.name ?? null
}

const gameModeIdCache = new Map()

async function resolveGameModeId(modeName) {
  const key = String(modeName || '').toLowerCase()
  if (gameModeIdCache.has(key)) return gameModeIdCache.get(key)
  indexByLowerName(await igdbRequest('game_modes', 'fields id, name; limit 50;'), gameModeIdCache)
  return gameModeIdCache.has(key) ? gameModeIdCache.get(key) : null
}

/**
 * Fetch top games tagged with an IGDB *game mode* (e.g. "Multiplayer").
 * Game modes are neither genres nor themes in IGDB. Same shape as
 * getGamesByTheme.
 */
export async function getGamesByGameMode(modeName, limit = 30) {
  try {
    const modeId = await resolveGameModeId(modeName)

    if (modeId == null) {
      console.warn(`Game mode "${modeName}" not found`)
      return []
    }

    const sevenYearsAgo = Math.floor(Date.now() / 1000) - (7 * 31536000)

    const query = `fields name, cover.image_id, rating, rating_count, first_release_date;
where game_modes = ${modeId} & cover != null & rating != null & first_release_date >= ${sevenYearsAgo};
sort rating_count desc;
limit ${limit};`

    return formatGames(await igdbRequest('games', query))
  } catch (error) {
    console.error(`Error fetching games for game mode ${modeName}:`, error)
    return []
  }
}

// ---------------------------------------------------------------------------
// Browse pages (genre / theme / game-mode screens)
//
// One query builder behind every view of every browse category. Every view
// shares the same floor: a cover, no edition of another game (version_parent),
// and only game types a person tracks on their own: Main game (0), Standalone
// expansion (4), Remake (8), Remaster (9), Expanded game (10). That leaves out
// DLC, Expansion, Bundle, Mod, Episode, Season, Fork, Port, Pack and Update.
// An Expanded game that names a parent_game is a re-release of it (Switch 2
// Editions, Enhanced Editions), so it is left out too.
//
// The views answer different questions:
//   popular  released in the last 24 months, most rated first
//   top      all time, well known (100+ ratings), best score first
//   new      released in the last 6 months, newest first; a hype / rating
//            gate keeps out asset flips; widens to 12 months when thin
//   gems     score 80+ from a small crowd (30 to 100 ratings), best first
//
// IGDB's `rating_count` is only IGDB's own users; `total_rating(_count)`
// folds in critics and is what every threshold here reads.
// ---------------------------------------------------------------------------
export const BROWSE_PAGE_SIZE = 30
export const BROWSE_VIEWS = ['popular', 'top', 'new', 'gems']

const BROWSE_FILTER_FIELDS = new Set(['genres', 'themes', 'game_modes'])
const BROWSE_GAME_TYPES = '0,4,8,9,10'
const BROWSE_FIELDS =
  'fields name, cover.image_id, first_release_date, rating, total_rating, total_rating_count, game_type, parent_game, genres.name;'
const BROWSE_MONTH_SECONDS = Math.round(30.44 * 86400)
const BROWSE_POPULAR_MONTHS = 24
const BROWSE_POPULAR_MIN_RATINGS = 10
const BROWSE_TOP_MIN_RATINGS = 100
const BROWSE_NEW_MONTHS = 6
const BROWSE_NEW_WIDE_MONTHS = 12
const BROWSE_NEW_MIN_ROWS = 12
const BROWSE_NEW_MIN_HYPES = 7
const BROWSE_NEW_MIN_RATINGS = 3
const BROWSE_GEM_MIN_SCORE = 80
const BROWSE_GEM_MIN_RATINGS = 30
const BROWSE_GEM_MAX_RATINGS = 100

function buildBrowseQuery({ filter, view, offset, months }) {
  // Rounded to the hour so the request text, and with it the response cache
  // and the in-flight dedupe, holds still instead of changing every second.
  const now = Math.floor(Date.now() / 3600000) * 3600
  const monthsAgo = (m) => now - m * BROWSE_MONTH_SECONDS

  const where = [
    'cover != null',
    'version_parent = null',
    `game_type = (${BROWSE_GAME_TYPES})`,
    '(game_type != 10 | parent_game = null)',
  ]
  if (filter) {
    const ids = (filter.ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0)
    if (!BROWSE_FILTER_FIELDS.has(filter.field) || ids.length === 0) {
      throw new Error('Invalid browse filter')
    }
    where.push(`${filter.field} = (${ids.join(',')})`)
  }

  let sort
  if (view === 'top') {
    where.push(`total_rating_count >= ${BROWSE_TOP_MIN_RATINGS}`, 'total_rating != null')
    sort = 'total_rating desc'
  } else if (view === 'new') {
    where.push(
      `first_release_date >= ${monthsAgo(months)}`,
      `first_release_date <= ${now}`,
      `(hypes >= ${BROWSE_NEW_MIN_HYPES} | total_rating_count >= ${BROWSE_NEW_MIN_RATINGS})`,
    )
    sort = 'first_release_date desc'
  } else if (view === 'gems') {
    where.push(
      `total_rating >= ${BROWSE_GEM_MIN_SCORE}`,
      `total_rating_count >= ${BROWSE_GEM_MIN_RATINGS}`,
      `total_rating_count <= ${BROWSE_GEM_MAX_RATINGS}`,
    )
    sort = 'total_rating desc'
  } else {
    where.push(
      `first_release_date >= ${monthsAgo(BROWSE_POPULAR_MONTHS)}`,
      `first_release_date <= ${now}`,
      `total_rating_count >= ${BROWSE_POPULAR_MIN_RATINGS}`,
    )
    sort = 'total_rating_count desc'
  }

  return `${BROWSE_FIELDS}
where ${where.join(' & ')};
sort ${sort};
limit ${BROWSE_PAGE_SIZE};
offset ${offset};`
}

/**
 * One page (30) of one view of one browse category.
 *
 * @param {object}  opts
 * @param {{field: 'genres'|'themes'|'game_modes', ids: number[]}|null} opts.filter
 *   The category filter; null browses every game.
 * @param {'popular'|'top'|'new'|'gems'} [opts.view]
 * @param {number}  [opts.offset]  30 x page.
 * @param {boolean} [opts.widened] The New view widened to 12 months on its
 *   first page; pass that back for later pages so they stay in the same window.
 * @returns {Promise<{games: Array, rawCount: number, widened: boolean}>}
 *   `games` keep IGDB's order (formatGames would re-sort them by score);
 *   `rawCount` is the rows IGDB returned, so a page of fewer than
 *   BROWSE_PAGE_SIZE is the last one. A failed request throws.
 */
export async function getBrowsePage({ filter = null, view = 'popular', offset = 0, widened = false } = {}) {
  let isWide = view === 'new' && widened
  const run = (months) =>
    igdbRequest('games', buildBrowseQuery({ filter, view, offset, months }))

  let rows = await run(isWide ? BROWSE_NEW_WIDE_MONTHS : BROWSE_NEW_MONTHS)
  if (view === 'new' && offset === 0 && !isWide && rows.length < BROWSE_NEW_MIN_ROWS) {
    rows = await run(BROWSE_NEW_WIDE_MONTHS)
    isWide = true
  }

  return { games: formatGamesRaw(rows), rawCount: rows.length, widened: isWide }
}

/**
 * Every bucket the browse grid needs, in ONE IGDB request.
 *
 * The browse fan-out used to be `popular + recent + one query per genre`
 * issued in parallel, each genre paying an extra id-resolution round-trip
 * first — thirteen requests against a ~1s proxy before Search could paint
 * its category tiles. Genre ids now come from the cached catalog and the
 * remaining reads ride a single /multiquery.
 *
 * Falls back to the original per-bucket functions if the proxy rejects
 * multiquery (older deployments do), so the worst case is what we had
 * before rather than an empty grid.
 *
 * @param {Array<{name: string, limit: number}>} genreSpecs
 * @returns {Promise<{popular: Array, recent: Array, byGenre: Record<string, Array>}>}
 */
export async function fetchBrowseBuckets(genreSpecs = []) {
  const fiveYearsAgo = Math.floor(Date.now() / 1000) - (5 * 31536000)
  const sevenYearsAgo = Math.floor(Date.now() / 1000) - (7 * 31536000)
  const oneYearAgo = Math.floor(Date.now() / 1000) - (365 * 24 * 60 * 60)
  const now = Math.floor(Date.now() / 1000)

  const runFallback = async () => {
    const [popularResult, recentResult, ...genreResults] = await Promise.allSettled([
      getPopularGames(30),
      getRecentlyReleasedGames(10),
      ...genreSpecs.map((g) => getGamesByGenre(g.name, g.limit)),
    ])
    const byGenre = {}
    genreSpecs.forEach((g, i) => {
      byGenre[g.name] = genreResults[i]?.status === 'fulfilled' ? genreResults[i].value : []
    })
    return {
      popular: popularResult.status === 'fulfilled' ? popularResult.value : [],
      recent: recentResult.status === 'fulfilled' ? recentResult.value : [],
      byGenre,
    }
  }

  if (!isMultiQuerySupported()) return runFallback()

  try {
    const genreIds = await Promise.all(genreSpecs.map((g) => resolveGenreId(g.name)))

    const blocks = [
      {
        endpoint: 'games',
        name: 'popular',
        body: `fields name, cover.image_id, genres.name, rating, rating_count, summary, first_release_date;
where cover != null & rating != null & rating_count != null & first_release_date >= ${fiveYearsAgo} & rating_count > 10;
sort rating_count desc;
limit 30;`,
      },
      {
        endpoint: 'games',
        name: 'recent',
        body: `fields name, cover.image_id, genres.name, rating, rating_count, first_release_date;
where first_release_date >= ${oneYearAgo} & first_release_date <= ${now} & cover != null & rating != null;
sort first_release_date desc;
limit 10;`,
      },
    ]

    genreSpecs.forEach((spec, i) => {
      if (genreIds[i] == null) return
      blocks.push({
        endpoint: 'games',
        name: `genre_${i}`,
        body: `fields name, cover.image_id, rating, rating_count, first_release_date;
where genres = ${genreIds[i]} & cover != null & rating != null & first_release_date >= ${sevenYearsAgo};
sort rating_count desc;
limit ${spec.limit};`,
      })
    })

    const results = await igdbMultiQuery(blocks)
    const byName = new Map(results.map((r) => [r.name, r.result || []]))

    const byGenre = {}
    genreSpecs.forEach((spec, i) => {
      byGenre[spec.name] = formatGames(byName.get(`genre_${i}`) || [])
    })

    return {
      popular: formatGames(byName.get('popular') || []),
      recent: formatGames(byName.get('recent') || []),
      byGenre,
    }
  } catch (err) {
    if (import.meta.env.DEV) console.warn('[igdb] fetchBrowseBuckets multiquery failed, falling back', err)
    return runFallback()
  }
}


// IGDB's `category` field (Category enum, 0=main_game/1=dlc_addon/etc. — see
// https://api-docs.igdb.com/#game-enums) is what this filter was designed to
// use, but it is DEPRECATED in the current schema and confirmed LIVE to come
// back completely empty: `fields name, category; where id = 306149;` (The
// Legend of Zelda: Echoes of Wisdom) returns `{"id":306149,"name":"..."}` —
// no `category` key at all, and `where category = 0` / `where category = 1`
// both return `[]` for the whole games table. Requesting it would make every
// row look "uncategorized" and filterOutDLC would do nothing.
//
// IGDB's replacement is `game_type`, a reference to the `/game_types` lookup
// table. Confirmed LIVE that it uses the *same* numeric ids as the old
// Category enum and is actually populated:
//   0  Main Game             4  Standalone Expansion   8  Remake
//   9  Remaster             10  Expanded Game          11 Port
//   1  DLC                   2  Expansion              3  Bundle
//   5  Mod                   6  Episode                7  Season
//   12 Fork                 13  Pack / Addon           14 Update
// e.g. "Baldur's Gate III" → 0, "The Witcher 3: Wild Hunt - Hearts of Stone"
// → 2, "Elden Ring: Shadow of the Erdtree" → 2. `game_type` is what's
// actually used below; SEARCH_FIELDS requests `game_type`, not `category`.
//
// This filter USED to be a client-side title regex ("does the name contain
// a word like 'echoes' or 'shadow' after a colon?"). That is a guess about
// naming convention, not a fact about the game, and it deleted real main
// games whose subtitles happened to match the pattern — "The Legend of
// Zelda: Echoes of Wisdom", "God of War Ragnarok: Valhalla", "Middle-earth:
// Shadow of Mordor", "Elden Ring: Shadow of the Erdtree" were all silently
// dropped from search results with no error. game_type is the actual fact
// IGDB stores about what kind of release a row is, so use that instead.
//
// Kept: Main Game, Standalone Expansion, Remake, Remaster, Expanded Game,
// Port — these are all things a user legitimately searches for and tracks
// as their own entry in a library.
// Dropped: DLC, Expansion, Bundle, Mod, Episode, Season, Fork.
const SEARCHABLE_GAME_TYPES = new Set([0, 4, 8, 9, 10, 11])

// Filter out DLC, expansions, and other non-trackable release types using
// IGDB's `game_type` field (requires `game_type` in the query's `fields`).
function filterOutDLC(games) {
  if (!games || games.length === 0) {
    return []
  }

  return games.filter((game) => {
    // A missing/undefined game_type (older or sparsely-tagged IGDB rows) is
    // NOT treated as DLC — we would rather show an unclassified game than
    // silently delete a real title IGDB simply didn't tag with a type.
    if (game.game_type == null) return true
    return SEARCHABLE_GAME_TYPES.has(game.game_type)
  })
}

/**
 * Apply filterOutDLC with one safety net: never let the category filter turn
 * an otherwise non-empty result into zero rows.
 *
 * IGDB's `game_type` tagging of "DLC" (1) is inconsistent in scope — it
 * covers both genuinely disposable content (The Witcher 3's free one-quest
 * add-ons) AND substantial, separately-tracked releases (God of War
 * Ragnarök: Valhalla, a full free roguelike mode, is also tagged DLC=1).
 * A flat exclusion of type 1 correctly hides the former from a broad
 * "witcher 3" search — the base game still matches, so the result stays
 * non-empty — but would fully empty a search for "god of war valhalla",
 * whose only matching row IS the DLC-tagged entry.
 *
 * Same principle as queryTargetsDLC below: returning nothing is worse than
 * returning DLC the user's own query resolves to. So: if every row for this
 * exact query happens to fall in an excluded game_type, treat that as proof
 * the DLC IS the answer, and fall back to the unfiltered set.
 */
function applyDlcFilter(games) {
  if (!games || games.length === 0) return []
  const filtered = filterOutDLC(games)
  return filtered.length > 0 ? filtered : games
}

// ─── Game search — the single query every entry point ultimately runs ────────
//
// IGDB's `search "…"` operator looks like the obvious tool here, and it was
// what this function used. It is not: `search` matches whole indexed tokens,
// so partial terms silently miss the game the user is typing towards.
// Measured against the live API:
//
//   search "cyber"  → 199 rows, Cyberpunk 2077 NOT among them
//   search "zeld"   → 0 rows
//
// `where name ~ *"…"*` is a case-insensitive infix match, which is what
// as-you-type search actually needs. It also accepts `sort`, which `search`
// does not — IGDB rejects the combination outright with a 406 ("Your query
// has both search and sort"), so `search` can never be popularity-ordered and
// its relevance order puts shovelware above the obvious answer. Sorting the
// infix match by total_rating_count means the well-known game is already at
// the top before rankGames() ever sees it.
//
// The `alternative_names` half is what makes abbreviations work: IGDB stores
// "FF7", "BOTW" and "GTA" as alternative names, none of which are substrings
// of the real title.
//
// A near miss ("hero's", "heros") retries once with shortened tokens.
// Never a third request. `search` is still not a fallback: it has no typo
// tolerance either (search "cyberpnk" → 0 rows).

const SEARCH_FIELDS =
  'fields name, cover.image_id, genres.name, rating, rating_count, ' +
  'total_rating_count, summary, involved_companies.company.name, ' +
  'first_release_date, alternative_names.name, game_type;'

// searchGames only. No caller reads summary/description off a search row,
// and the summary text is most of the payload.
const SEARCH_FIELDS_SLIM =
  'fields name, cover.image_id, genres.name, rating, rating_count, ' +
  'total_rating_count, involved_companies.company.name, ' +
  'first_release_date, alternative_names.name, game_type;'

function searchFetchLimit(limit) {
  return Math.min(Math.max(limit * 2, 40), 80)
}

/**
 * Order cover-art results ahead of art-less ones without dropping the latter.
 *
 * A missing cover is a gap in IGDB's art, not a signal that the game is not
 * what the user asked for, so excluding those rows outright (which this used
 * to do) can make a legitimately-searched game unfindable. Every search
 * surface renders a placeholder for a null image already.
 */
function coversFirst(games) {
  const withCover = []
  const withoutCover = []
  for (const game of games) {
    if (game.cover && (game.cover.image_id || game.cover.url)) withCover.push(game)
    else withoutCover.push(game)
  }
  return [...withCover, ...withoutCover]
}

/**
 * Whether the user's own query is asking for the kind of title filterOutDLC
 * strips. Someone typing "phantom liberty" or "expansion pass" means it, and
 * returning nothing would be worse than returning an expansion.
 */
function queryTargetsDLC(term) {
  return /\b(dlc|expansion|edition|season pass|battle pass|pack|bundle|episode|chapter)\b/i.test(term)
}

// Search games — returns games in popularity order.
// Relevance ranking is handled entirely by searchService.rankGames().
function searchGamesQuery(term, fetchLimit) {
  return `${SEARCH_FIELDS_SLIM}
where ${buildNameMatchClause(term)} & version_parent = null;
sort total_rating_count desc;
limit ${fetchLimit};`
}

export async function searchGames(searchTerm, limit = 30) {
  if (!searchTerm || !searchTerm.trim()) {
    return []
  }

  const term = searchTerm.trim()

  // Over-fetch so rankGames() has enough material to promote the right title;
  // IGDB returns these popularity-ordered, so the tail we cut is the obscure end.
  const fetchLimit = searchFetchLimit(limit)

  try {
    let games = await igdbRequest('games', searchGamesQuery(term, fetchLimit))
    const tokens = cleanTerm(term).toLowerCase().split(/\s+/).filter(Boolean)
    const loose = looserTokens(tokens)
    const looseTerm = loose.join(' ')
    const looseIds = new Set()

    // One retry, and only when the strict clause came back thin.
    if ((games?.length || 0) < 3 && tokens.some((t) => t.length >= 5) && looseTerm !== tokens.join(' ')) {
      try {
        const more = await igdbRequest('games', searchGamesQuery(looseTerm, fetchLimit))
        const seen = new Set((games || []).map((g) => g.id))
        // Copy first: `games` is the cached response for the strict query,
        // shared with every other caller of that query.
        games = [...(games || [])]
        for (const game of more || []) {
          if (seen.has(game.id)) continue
          seen.add(game.id)
          games.push(game)
          looseIds.add(game.id)
        }
      } catch (retryErr) {
        console.warn('[igdb] searchGames loose retry failed:', retryErr)
      }
    }

    const baseGames = queryTargetsDLC(term) ? games : applyDlcFilter(games)
    const formatted = formatGamesRaw(coversFirst(baseGames))
    if (looseIds.size) {
      for (const game of formatted) {
        if (looseIds.has(game.id)) game.looseMatch = true
      }
    }
    return formatted
  } catch (error) {
    console.error('❌ Error in searchGames:', error)
    throw error
  }
}

/**
 * Search games combining an optional free-text term with IGDB where-clause
 * fragments produced by parseNaturalQuery.
 *
 * Uses the same infix name matching as searchGames() — see the note there for
 * why IGDB's `search` operator is unusable here — with the caller's fragments
 * ANDed on top. When `term` is empty the query is a pure filter.
 *
 * Note there is no rating / rating_count floor. This used to require
 * `rating != null & rating_count > 3`, which is a notability gate borrowed
 * from the curated rails: it silently hid any game the user searched by name
 * that happened to be niche, brand new, or simply under-rated on IGDB.
 * Popularity belongs in the sort, not in the filter.
 *
 * Falls back to plain searchGames(term) on any API error so the caller
 * never has to handle a structured-search failure itself.
 *
 * @param {string}   term            Free-text portion (may be empty string)
 * @param {string[]} whereFragments  IGDB where conditions to AND together
 * @param {number}   limit
 * @returns {Promise<Array>}
 */
export async function searchGamesWithFilters(term, whereFragments, limit = 30) {
  const trimmed = (term || '').trim()
  const hasTerm = Boolean(trimmed)
  const hasWhere = whereFragments && whereFragments.length > 0

  if (!hasTerm && !hasWhere) return []

  const combinedWhere = [
    ...(hasWhere ? whereFragments : []),
    ...(hasTerm ? [buildNameMatchClause(trimmed)] : []),
    'version_parent = null',
  ].join(' & ')

  const fetchLimit = searchFetchLimit(limit)

  const query = `${SEARCH_FIELDS}
where ${combinedWhere};
sort total_rating_count desc;
limit ${fetchLimit};`

  try {
    const games = await igdbRequest('games', query)
    const baseGames = hasTerm && queryTargetsDLC(trimmed) ? games : applyDlcFilter(games)
    return formatGamesRaw(coversFirst(baseGames))
  } catch (err) {
    console.warn('[igdb] searchGamesWithFilters failed, falling back to plain search:', err)
    if (hasTerm) return searchGames(trimmed, limit)
    return []
  }
}

/**
 * Fetch IDs of short games via the game_time_to_beats endpoint.
 * Used by the natural-query "short"/"quick" filter path in useSearch.
 *
 * @param {number} maxSecs  Upper bound for "normally" completion time (default 2700 = 45 min)
 * @param {number} maxIds   How many IDs to return (default 200)
 * @returns {Promise<number[]>}
 */
export async function fetchShortGameIds(maxSecs = 2700, maxIds = 200) {
  const ttbQuery =
    `fields game; where normally <= ${maxSecs} & normally != null; ` +
    `sort normally asc; limit ${maxIds};`
  try {
    const rows = await igdbRequest('game_time_to_beats', ttbQuery)
    return (rows || []).map((r) => Number(r.game)).filter(Boolean)
  } catch (err) {
    console.warn('[igdb] fetchShortGameIds failed:', err)
    return []
  }
}

// Get similar games by style (themes, player perspectives, game modes, keywords)
export async function getSimilarGamesByStyle(gameData, excludeGameId, limit = 20) {
  if (!gameData) {
    return []
  }

  try {
    const styleCriteria = []
    
    // Get theme IDs - use more themes for better matching
    if (gameData.themes && gameData.themes.length > 0) {
      for (const themeName of gameData.themes.slice(0, 5)) {
        try {
          const themeQuery = `fields id;
where name = "${themeName}";`
          const themes = await igdbRequest('themes', themeQuery)
          if (themes.length > 0) {
            styleCriteria.push({ type: 'theme', id: themes[0].id, name: themeName })
          }
        } catch (err) {
          console.warn(`Failed to get theme ID for "${themeName}":`, err)
        }
      }
    }
    
    // Get player perspective IDs
    if (gameData.playerPerspectives && gameData.playerPerspectives.length > 0) {
      for (const ppName of gameData.playerPerspectives.slice(0, 3)) {
        try {
          const ppQuery = `fields id;
where name = "${ppName}";`
          const perspectives = await igdbRequest('player_perspectives', ppQuery)
          if (perspectives.length > 0) {
            styleCriteria.push({ type: 'perspective', id: perspectives[0].id, name: ppName })
          }
        } catch (err) {
          console.warn(`Failed to get perspective ID for "${ppName}":`, err)
        }
      }
    }
    
    // Get game mode IDs
    if (gameData.gameModes && gameData.gameModes.length > 0) {
      for (const gmName of gameData.gameModes.slice(0, 3)) {
        try {
          const gmQuery = `fields id;
where name = "${gmName}";`
          const modes = await igdbRequest('game_modes', gmQuery)
          if (modes.length > 0) {
            styleCriteria.push({ type: 'mode', id: modes[0].id, name: gmName })
          }
        } catch (err) {
          console.warn(`Failed to get mode ID for "${gmName}":`, err)
        }
      }
    }
    
    // Get keyword IDs - keywords are very specific to gameplay style
    if (gameData.keywords && gameData.keywords.length > 0) {
      for (const keywordName of gameData.keywords.slice(0, 5)) {
        try {
          const keywordQuery = `fields id;
where name = "${keywordName}";`
          const keywords = await igdbRequest('keywords', keywordQuery)
          if (keywords.length > 0) {
            styleCriteria.push({ type: 'keyword', id: keywords[0].id, name: keywordName })
          }
        } catch (err) {
          console.warn(`Failed to get keyword ID for "${keywordName}":`, err)
        }
      }
    }

    if (styleCriteria.length === 0) {
      // Fallback to genres if no style data available
      if (gameData.genres && gameData.genres.length > 0) {
        return getSimilarGames(gameData.genres, excludeGameId, limit)
      }
      return []
    }

    // Build query with style criteria - prioritize games that match multiple style elements
    const sevenYearsAgo = Math.floor(Date.now() / 1000) - (7 * 31536000)
    
    // Get IDs by type
    const themeIds = styleCriteria.filter(c => c.type === 'theme').map(c => c.id)
    const perspectiveIds = styleCriteria.filter(c => c.type === 'perspective').map(c => c.id)
    const modeIds = styleCriteria.filter(c => c.type === 'mode').map(c => c.id)
    const keywordIds = styleCriteria.filter(c => c.type === 'keyword').map(c => c.id)
    
    // Build where clause - require games to match multiple style elements for better accuracy
    // Use AND logic within each category, OR between categories, but prioritize multi-match
    const whereConditions = []
    if (themeIds.length > 0) {
      whereConditions.push(`themes = [${themeIds.join(',')}]`)
    }
    if (perspectiveIds.length > 0) {
      whereConditions.push(`player_perspectives = [${perspectiveIds.join(',')}]`)
    }
    if (modeIds.length > 0) {
      whereConditions.push(`game_modes = [${modeIds.join(',')}]`)
    }
    if (keywordIds.length > 0) {
      whereConditions.push(`keywords = [${keywordIds.join(',')}]`)
    }
    
    if (whereConditions.length === 0) {
      return []
    }
    
    // Use OR logic to find games matching any style criteria, then filter by match count
    const whereClause = whereConditions.join(' | ')
    
    const query = `fields name, cover.image_id, genres.name, rating, rating_count, first_release_date, themes.id, themes.name, player_perspectives.id, player_perspectives.name, game_modes.id, game_modes.name, keywords.id, keywords.name;
where (${whereClause}) & cover != null & id != ${excludeGameId};
limit ${limit * 5};`

    const games = await igdbRequest('games', query)

    if (games.length === 0) {
      return []
    }
    
    // Score games by how many style elements they match - require multiple matches
    const gamesWithStyleScores = games.map(game => {
      let styleScore = 0
      let matchCount = 0 // Count how many different style categories match
      
      // Check theme matches
      if (themeIds.length > 0 && game.themes) {
        const gameThemeIds = game.themes.map(t => {
          if (typeof t === 'object' && t.id) return t.id
          if (typeof t === 'number') return t
          return null
        }).filter(Boolean)
        const matchingThemes = themeIds.filter(id => gameThemeIds.includes(id)).length
        if (matchingThemes > 0) {
          styleScore += matchingThemes * 5 // Themes weighted much higher
          matchCount++
        }
      }
      
      // Check perspective matches
      if (perspectiveIds.length > 0 && game.player_perspectives) {
        const gamePPIds = game.player_perspectives.map(pp => {
          if (typeof pp === 'object' && pp.id) return pp.id
          if (typeof pp === 'number') return pp
          return null
        }).filter(Boolean)
        const matchingPP = perspectiveIds.filter(id => gamePPIds.includes(id)).length
        if (matchingPP > 0) {
          styleScore += matchingPP * 4 // Perspectives weighted high
          matchCount++
        }
      }
      
      // Check mode matches
      if (modeIds.length > 0 && game.game_modes) {
        const gameModeIds = game.game_modes.map(gm => {
          if (typeof gm === 'object' && gm.id) return gm.id
          if (typeof gm === 'number') return gm
          return null
        }).filter(Boolean)
        const matchingModes = modeIds.filter(id => gameModeIds.includes(id)).length
        if (matchingModes > 0) {
          styleScore += matchingModes * 3
          matchCount++
        }
      }
      
      // Check keyword matches - keywords are very specific to gameplay style
      if (keywordIds.length > 0 && game.keywords) {
        const gameKeywordIds = game.keywords.map(k => {
          if (typeof k === 'object' && k.id) return k.id
          if (typeof k === 'number') return k
          return null
        }).filter(Boolean)
        const matchingKeywords = keywordIds.filter(id => gameKeywordIds.includes(id)).length
        if (matchingKeywords > 0) {
          styleScore += matchingKeywords * 6 // Keywords weighted highest - most specific to style
          matchCount++
        }
      }
      
      // Bonus for matching multiple categories
      if (matchCount >= 2) {
        styleScore += 10 // Bonus for multi-category matches
      }
      if (matchCount >= 3) {
        styleScore += 20 // Bigger bonus for triple matches
      }
      
      return { ...game, styleScore, matchCount }
    })
    
    // Filter out games with very low style scores (require at least 2 matches or high keyword match)
    const qualityMatches = gamesWithStyleScores.filter(game => {
      return game.styleScore >= 5 || game.matchCount >= 2
    })
    
    // Sort by style score first (highest first), then by match count, then rating
    const sortedGames = qualityMatches
      .sort((a, b) => {
        // First sort by style score
        const styleDiff = b.styleScore - a.styleScore
        if (styleDiff !== 0) return styleDiff
        
        // Then by match count (more categories matched = better)
        const matchDiff = b.matchCount - a.matchCount
        if (matchDiff !== 0) return matchDiff
        
        // Then by rating
        if (a.rating && b.rating) {
          return b.rating - a.rating
        }
        if (a.rating_count && b.rating_count) {
          return b.rating_count - a.rating_count
        }
        return 0
      })
      .slice(0, limit)
    
    // Remove styleScore and matchCount before formatting
    const gamesToFormat = sortedGames.map(({ styleScore, matchCount, ...game }) => game)
    
    if (gamesToFormat.length === 0) {
      // Don't fallback to generic games - return empty rather than showing irrelevant games
      return []
    }
    
    return formatGames(gamesToFormat)
  } catch (error) {
    console.error('❌ Error fetching similar games by style:', error)
    return []
  }
}

// Get similar games based on genres (excluding the current game)
export async function getSimilarGames(gameGenres, excludeGameId, limit = 20) {
  if (!gameGenres || gameGenres.length === 0) {
    // Fallback: get popular games if no genres
    try {
      const popular = await getPopularGames(limit)
      return popular.filter(game => game.id !== excludeGameId).slice(0, limit)
    } catch (err) {
      console.error('Error fetching fallback popular games:', err)
      return []
    }
  }

  try {
    // Get genre IDs for all genres
    const genreIds = []
    for (const genreName of gameGenres.slice(0, 3)) { // Use up to 3 genres
      try {
        const genreQuery = `fields id;
where name = "${genreName}";`
        const genres = await igdbRequest('genres', genreQuery)
        if (genres.length > 0) {
          genreIds.push(genres[0].id)
        }
      } catch (err) {
        console.warn(`Failed to get genre ID for "${genreName}":`, err)
      }
    }

    if (genreIds.length === 0) {
      // Fallback: get popular games
      console.log('No genre IDs found, falling back to popular games')
      const popular = await getPopularGames(limit)
      return popular.filter(game => game.id !== excludeGameId).slice(0, limit)
    }

    // Get games that share at least one genre, excluding the current game
    // More lenient - don't require first_release_date filter
    const tenYearsAgo = Math.floor(Date.now() / 1000) - (10 * 31536000)
    
    const query = `fields name, cover.image_id, genres.name, rating, rating_count, first_release_date;
where genres = [${genreIds.join(',')}] & cover != null & id != ${excludeGameId};
sort rating desc;
limit ${limit * 3};`

    const games = await igdbRequest('games', query)
    
    if (games.length === 0) {
      // Fallback: get popular games
      console.log('No games found with genres, falling back to popular games')
      const popular = await getPopularGames(limit)
      return popular.filter(game => game.id !== excludeGameId).slice(0, limit)
    }
    
    // Format and sort by rating (highest to lowest)
    const formattedGames = formatGames(games)
      .filter(game => game.id !== excludeGameId) // Double-check exclusion
      .slice(0, limit) // Limit results
    
    return formattedGames.length > 0 ? formattedGames : []
  } catch (error) {
    console.error('Error fetching similar games:', error)
    // Fallback: get popular games
    try {
      const popular = await getPopularGames(limit)
      return popular.filter(game => game.id !== excludeGameId).slice(0, limit)
    } catch (fallbackErr) {
      console.error('Fallback also failed:', fallbackErr)
      return []
    }
  }
}

// Get games by developer name — searches IGDB companies, then fetches their games
export async function getGamesByDeveloper(developerName, limit = 50) {
  if (!developerName || !developerName.trim()) return { company: null, games: [] }

  const escaped = developerName.trim().replace(/\\/g, '\\\\').replace(/"/g, '\\"')

  try {
    const companyQuery = `fields id, name, description, logo.url;
where name ~ "${escaped}"*;
limit 1;`
    const companies = await igdbRequest('companies', companyQuery)

    if (companies.length === 0) {
      const fuzzyQuery = `fields id, name, description, logo.url;
search "${escaped}";
limit 1;`
      const fuzzyResult = await igdbRequest('companies', fuzzyQuery)
      if (fuzzyResult.length === 0) return { company: null, games: [] }
      companies.push(fuzzyResult[0])
    }

    const company = companies[0]
    let logoUrl = null
    if (company.logo?.url) {
      logoUrl = `https:${company.logo.url.replace('t_thumb', 't_logo_med')}`
    }

    const icQuery = `fields game.name, game.cover.image_id, game.genres.name, game.rating, game.rating_count, game.summary, game.first_release_date, game.involved_companies.company.name;
where company = ${company.id} & developer = true;
limit ${limit};`
    const involvedCompanies = await igdbRequest('involved_companies', icQuery)

    const games = involvedCompanies
      .filter(ic => ic.game && ic.game.name && ic.game.cover?.image_id)
      .map(ic => {
        const g = ic.game
        const coverUrl = coverUrlFromImageId(g.cover?.image_id)
        const year = g.first_release_date ? new Date(g.first_release_date * 1000).getFullYear() : null
        const genres = g.genres?.map(gr => gr.name).join(', ') || 'Unknown'
        const developer = g.involved_companies?.[0]?.company?.name || company.name
        const rating = g.rating ? (g.rating / 20).toFixed(1) : null

        return {
          id: g.id,
          title: g.name,
          developer,
          genre: genres,
          rating,
          year,
          image: coverUrl,
          description: g.summary || '',
        }
      })
      .sort((a, b) => {
        const rA = parseFloat(a.rating) || 0
        const rB = parseFloat(b.rating) || 0
        if (rB !== rA) return rB - rA
        return (b.year || 0) - (a.year || 0)
      })

    return {
      company: { id: company.id, name: company.name, description: company.description || null, logo: logoUrl },
      games: normalizeGames(games, 'igdb'),
    }
  } catch (error) {
    console.error('Error in getGamesByDeveloper:', error)
    throw error
  }
}

const GAME_DETAIL_FIELDS = 'fields name, cover.image_id, genres.name, rating, summary, involved_companies.company.name, involved_companies.developer, involved_companies.publisher, platforms.name, screenshots.url, first_release_date, websites.url, websites.type, external_games.uid, external_games.external_game_source, external_games.url, videos.video_id, themes.name, player_perspectives.name, game_modes.name, keywords.name, similar_games;'

const detailFlights = new Map()

/** Settles when a game-page request already in the air for this id is done. */
export function whenGameDetail(gameId) {
  return detailFlights.get(Number(gameId)) || Promise.resolve()
}

export function getGameById(gameId) {
  const flight = fetchGameById(gameId)
  const id = Number(gameId)
  const settled = flight.then(() => {}, () => {}).finally(() => {
    if (detailFlights.get(id) === settled) detailFlights.delete(id)
  })
  detailFlights.set(id, settled)
  return flight
}

async function fetchGameById(gameId) {
  const query = `${GAME_DETAIL_FIELDS}
where id = ${gameId};`

  try {
    const games = await igdbRequest('games', query)
    if (games.length === 0) {
      throw new Error('Game not found')
    }
    // Where to buy reads the same row: no second request for it.
    primeStoreLinks(games[0])
    return formatGameDetails(games[0])
  } catch (error) {
    console.error('Error in getGameById:', error)
    throw error
  }
}

/**
 * Full game-page records for several games in one request (gameWarm.js).
 * Returns a Map of id → the same shape getGameById gives. Rejects if the
 * request fails; the caller reads ahead and has nothing to fall back to.
 */
export async function getGameDetailsByIds(ids) {
  const wanted = [...new Set((ids || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))]
  if (!wanted.length) return new Map()
  const query = `${GAME_DETAIL_FIELDS}
where id = (${wanted.join(',')});
limit ${wanted.length};`
  const games = await igdbRequest('games', query)
  games.forEach(primeStoreLinks)
  return new Map(games.map((game) => [game.id, formatGameDetails(game)]))
}

/**
 * Batch-fetch lightweight game records by a list of numeric IGDB IDs.
 * Used to resolve the `similar_games` IDs returned by getGameById.
 */
export async function getGamesByIds(ids) {
  if (!ids || ids.length === 0) return []
  const limited = ids.slice(0, 12)
  const query = `fields name, cover.image_id, genres.name, rating, first_release_date, involved_companies.company.name, involved_companies.developer;
where id = (${limited.join(',')});
limit ${limited.length};`
  try {
    const games = await igdbRequest('games', query)
    return formatGames(games)
  } catch (err) {
    console.error('Error in getGamesByIds:', err)
    return []
  }
}

// Format detailed game data
function formatGameDetails(game) {
  const coverUrl = extractCoverUrl(game)

  const releaseDate = game.first_release_date
    ? new Date(game.first_release_date * 1000)
    : null
  const year = releaseDate ? releaseDate.getFullYear() : null

  const genres = game.genres?.map((g) => g.name) || []
  const platforms = game.platforms?.map((p) => p.name) || []
  const themes = game.themes?.map((t) => t.name) || []
  const playerPerspectives = game.player_perspectives?.map((pp) => pp.name) || []
  const gameModes = game.game_modes?.map((gm) => gm.name) || []
  const keywords = game.keywords?.map((k) => k.name) || []

  // Get developers and publishers
  const developers = game.involved_companies
    ?.filter((ic) => ic.developer)
    .map((ic) => ic.company?.name)
    .filter(Boolean) || []
  
  const publishers = game.involved_companies
    ?.filter((ic) => ic.publisher)
    .map((ic) => ic.company?.name)
    .filter(Boolean) || []

  const screenshots = game.screenshots?.map((s) => 
    `https:${s.url.replace('t_thumb', 't_screenshot_big')}`
  ) || []

  const rating = game.rating ? (game.rating / 20).toFixed(1) : null

  // similar_games is returned as an array of numeric IDs (not expanded objects)
  const similarGameIds = Array.isArray(game.similar_games)
    ? game.similar_games.map(g => (typeof g === 'object' ? g.id : g)).filter(Boolean)
    : []

  const genreIds = game.genres?.map((g) => g.id).filter(Boolean) || []
  const themeIds = game.themes?.map((t) => t.id).filter(Boolean) || []

  const normalized = normalizeGame({
    id: game.id,
    title: game.name,
    description: game.summary || 'No description available.',
    developer: developers[0] || 'Unknown',
    developers: developers,
    publisher: publishers[0] || 'Unknown',
    publishers: publishers,
    genre: genres.join(', ') || 'Unknown',
    genres: genres,
    rating: rating,
    year: year,
    releaseDate: releaseDate,
    image: coverUrl,
    platforms: platforms,
    screenshots: screenshots,
    websites: game.websites?.map((w) => w.url) || [],
    themes: themes,
    playerPerspectives: playerPerspectives,
    gameModes: gameModes,
    keywords: keywords,
  }, 'igdb')

  normalized.similarGameIds = similarGameIds
  normalized.genreIds = genreIds
  normalized.themeIds = themeIds
  return normalized
}

// Below this many real, cover-having games resolved from a game's own
// `similar_games` relation, the row reads as broken (a 1-2-card "More Like
// This" next to the usual 8) rather than "this game genuinely has few IGDB
// similar_games entries" — sparse/empty similar_games is common in real
// IGDB data, so this is the line where we fall back to the genre/theme
// query below instead of showing a thin row.
const SIMILAR_GAMES_MIN_FROM_RELATION = 4

/**
 * Fetch up to 8 similar games for the SimilarGamesRow component.
 *
 * Primary source: IGDB's OWN `similar_games` relation — the ids getGameById
 * already fetched for this game (passed in as `similarGameIds`, computed
 * once by getGameById and never re-fetched here). This is IGDB's own
 * curated "similar to this" judgment, not an approximation built from
 * shared genres/themes.
 *
 * Fallback (unchanged from before): when `similarGameIds` is empty, or
 * resolves to fewer than SIMILAR_GAMES_MIN_FROM_RELATION real, cover-having
 * games, falls back to the genre/theme query — filters by shared genres
 * (and themes if available), rating > 70 (IGDB scale), and cover presence.
 * Falls back gracefully to an empty array on any error.
 */
export async function fetchSimilarGamesForRow(gameId, genreIds = [], themeIds = [], similarGameIds = []) {
  if (!gameId) return []

  // Primary: resolve IGDB's own similar_games ids into displayable cards.
  if (similarGameIds.length > 0) {
    try {
      const resolved = await getGamesByIds(similarGameIds)
      const fromRelation = resolved
        .filter((g) => g.image)
        .slice(0, 8)
        .map((g) => ({ id: g.id, title: g.title, image: g.image }))
      if (fromRelation.length >= SIMILAR_GAMES_MIN_FROM_RELATION) {
        return fromRelation
      }
    } catch (err) {
      console.error('[fetchSimilarGamesForRow] similar_games resolution failed:', err)
    }
  }

  // Fallback: similar_games was empty/sparse/failed — build the row from
  // shared genres/themes instead, exactly as before.
  const numericGameId = Number(gameId)
  const hasGenres = genreIds.length > 0
  const hasThemes = themeIds.length > 0

  let whereClause = `id != ${numericGameId} & cover != null & rating > 70`
  if (hasGenres) {
    whereClause += ` & genres = (${genreIds.slice(0, 3).join(',')})`
  }
  if (hasThemes) {
    whereClause += ` & themes = (${themeIds.slice(0, 3).join(',')})`
  }

  const query = `fields name, cover.image_id, rating;
where ${whereClause};
sort rating desc;
limit 8;`

  try {
    const games = await igdbRequest('games', query)

    if (!games || games.length === 0) {
      // Retry without themes constraint if we had one
      if (hasThemes && hasGenres) {
        const fallbackWhere = `id != ${numericGameId} & cover != null & rating > 70 & genres = (${genreIds.slice(0, 3).join(',')})`
        const fallbackQuery = `fields name, cover.image_id, rating;
where ${fallbackWhere};
sort rating desc;
limit 8;`
        const fallbackGames = await igdbRequest('games', fallbackQuery)
        return (fallbackGames || []).map(g => ({
          id: g.id,
          title: g.name,
          image: coverUrlFromImageId(g.cover?.image_id),
        })).filter(g => g.image)
      }
      return []
    }

    return games.map(g => ({
      id: g.id,
      title: g.name,
      image: coverUrlFromImageId(g.cover?.image_id),
    })).filter(g => g.image)
  } catch (err) {
    console.error('[fetchSimilarGamesForRow] error:', err)
    return []
  }
}

/**
 * fetchSwipeDeckPool — legacy popularity-sorted pool (kept for reference).
 * New code uses getDiscoveryDeck() for varied, randomized discovery.
 * @deprecated Use getDiscoveryDeck() instead.
 */
export async function fetchSwipeDeckPool(limit = 40) {
  const fiveYearsAgo = Math.floor(Date.now() / 1000) - 5 * 365 * 24 * 60 * 60

  const query = `fields name, cover.image_id, rating, rating_count, first_release_date, involved_companies.company.name, involved_companies.developer;
where cover != null & rating > 72 & rating_count > 30 & first_release_date >= ${fiveYearsAgo};
sort rating_count desc;
limit ${limit};`

  try {
    const games = await igdbRequest('games', query)
    return formatGames(games)
  } catch (err) {
    console.error('[igdb] fetchSwipeDeckPool failed:', err)
    return []
  }
}

// ─── Multiquery — bundle up to 10 sub-queries into a single IGDB request ─────
//
// IGDB's /multiquery endpoint accepts a body of `query <endpoint> "<name>" { ... };`
// blocks (semicolon-separated, max 10) and returns `[{ name, result }, ...]`.
// One HTTP request, multiple result sets — keeps us under the 4 req/s ceiling
// when the discovery deck fans out across 3 randomised axes.
//
// Block params:
//   endpoint — IGDB endpoint name (almost always 'games' for our use)
//   name     — caller-supplied label; appears verbatim in the response
//   body     — `fields ...; where ...; sort ...; limit ...;` (apicalypse)
//
// `multiquery` was added to the Supabase Edge Function proxy in
// supabase/functions/igdb-proxy/index.ts; older proxy deployments will
// reject the endpoint with a 400. We trip a session-scoped flag on the
// first such rejection so callers can fall back to parallel queries
// without re-paying the 400 on every refill.
let multiQueryUnsupported = false
export function isMultiQuerySupported() {
  return !multiQueryUnsupported
}

export async function igdbMultiQuery(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0) return []
  if (multiQueryUnsupported) {
    throw new Error('multiquery endpoint marked unsupported this session')
  }
  const limited = blocks.slice(0, 10)
  const compose = limited
    .map(({ endpoint, name, body }) => {
      const safeName = String(name || `q_${Math.random().toString(36).slice(2, 8)}`)
        .replace(/[^a-zA-Z0-9_-]/g, '_')
      return `query ${endpoint} "${safeName}" {\n${body.trim()}\n};`
    })
    .join('\n')

  try {
    const data = await igdbRequest('multiquery', compose)
    return Array.isArray(data) ? data : []
  } catch (err) {
    // If the proxy rejects multiquery as an unsupported endpoint, stop
    // retrying it for the rest of the session — callers will fall back to
    // parallel `games` queries which are always allowed.
    const msg = err instanceof Error ? err.message : String(err)
    if (/Unsupported or missing endpoint|multiquery/i.test(msg)) {
      multiQueryUnsupported = true
    }
    throw err
  }
}

// ─── Discovery deck — randomized multi-axis discovery engine ─────────────────
//
// Every session a fresh mix: 3 axis queries bundled into a single IGDB
// multiquery, with independently randomised genre, era window, and offset.
// Quality-gated (not popularity-sorted), so a classic 1998 JRPG and a 2023
// indie can both surface. When a taste signal is supplied, one axis pins
// itself to a top liked genre so the deck feels personally relevant.

const IGDB_GENRES_CACHE_KEY = 'gt:igdb-genres:v1'
const IGDB_GENRES_CACHE_TTL = 7 * 24 * 60 * 60 * 1000 // 7 days

/** Fetch all IGDB genres and cache them in localStorage for 7 days. */
async function fetchIgdbGenres() {
  try {
    const raw = localStorage.getItem(IGDB_GENRES_CACHE_KEY)
    if (raw) {
      const cached = JSON.parse(raw)
      if (Date.now() < cached.expiresAt && Array.isArray(cached.genres) && cached.genres.length > 0) {
        return cached.genres
      }
    }
  } catch { /* ignore */ }

  const query = `fields id, name; limit 50;`
  const genres = await igdbRequest('genres', query)

  if (Array.isArray(genres) && genres.length > 0) {
    const toCache = genres
      .filter((g) => g && g.id && g.name)
      .map((g) => ({ id: g.id, name: g.name }))
    try {
      localStorage.setItem(
        IGDB_GENRES_CACHE_KEY,
        JSON.stringify({ genres: toCache, expiresAt: Date.now() + IGDB_GENRES_CACHE_TTL })
      )
    } catch { /* storage full — ignore */ }
    return toCache
  }
  return []
}

const IGDB_THEMES_CACHE_KEY = 'gt:igdb-themes:v1'

/**
 * Themes counterpart to `fetchIgdbGenres`. Same 7-day localStorage cache —
 * the theme list is static reference data, and resolving a theme name one
 * request at a time was costing a round-trip per browse category that
 * happens to be theme-backed (Horror, Sci-fi).
 */
async function fetchIgdbThemes() {
  try {
    const raw = localStorage.getItem(IGDB_THEMES_CACHE_KEY)
    if (raw) {
      const cached = JSON.parse(raw)
      if (Date.now() < cached.expiresAt && Array.isArray(cached.themes) && cached.themes.length > 0) {
        return cached.themes
      }
    }
  } catch { /* ignore */ }

  try {
    const themes = await igdbRequest('themes', `fields id, name; limit 50;`)
    if (Array.isArray(themes) && themes.length > 0) {
      const toCache = themes
        .filter((t) => t && t.id && t.name)
        .map((t) => ({ id: t.id, name: t.name }))
      try {
        localStorage.setItem(
          IGDB_THEMES_CACHE_KEY,
          JSON.stringify({ themes: toCache, expiresAt: Date.now() + IGDB_GENRES_CACHE_TTL })
        )
      } catch { /* storage full — ignore */ }
      return toCache
    }
  } catch { /* network/proxy failure — caller falls back to no theme filter */ }
  return []
}

// Fallback genre set when the IGDB genres endpoint is unavailable.
const FALLBACK_GENRES = [
  { id: 12, name: 'Role-playing (RPG)' },
  { id: 31, name: 'Adventure' },
  { id: 5,  name: 'Shooter' },
  { id: 8,  name: 'Platform' },
  { id: 9,  name: 'Puzzle' },
  { id: 11, name: 'Real Time Strategy (RTS)' },
  { id: 14, name: 'Sport' },
  { id: 15, name: 'Strategy' },
  { id: 25, name: 'Hack and slash/Beat \'em up' },
  { id: 32, name: 'Indie' },
]

// Era windows for the randomized discovery axis.
const DISCOVERY_ERAS = [
  { label: 'classic', start: 0,          end: 946684800  }, // before 2000
  { label: '2000s',   start: 946684800,  end: 1262304000 }, // 2000–2010
  { label: '2010s',   start: 1262304000, end: 1514764800 }, // 2010–2018
  { label: 'modern',  start: 1514764800, end: null        }, // 2018–now
]

function randomPick(arr) {
  return arr[Math.floor(Math.random() * arr.length)]
}

/**
 * Fetch games from IGDB similar_games lists of the user's top-rated titles,
 * filtered to quality-gate and not already in excludeIds/seenInBatch.
 * Used as a minority taste seed — keeps the deck feeling personally relevant.
 */
async function fetchDiscoveryTasteSeed(tasteIgdbIds, excludeIds, seenInBatch) {
  if (!tasteIgdbIds || tasteIgdbIds.length === 0) return []
  try {
    const simQuery = `fields similar_games;
where id = (${tasteIgdbIds.join(',')});
limit ${tasteIgdbIds.length};`
    const results = await igdbRequest('games', simQuery)

    const seedIds = []
    const localSeen = new Set()
    for (const g of results || []) {
      for (const sid of g.similar_games || []) {
        const id = typeof sid === 'object' ? sid.id : sid
        const key = String(id)
        if (!localSeen.has(key) && !excludeIds.has(key) && !seenInBatch.has(key)) {
          localSeen.add(key)
          seedIds.push(id)
        }
      }
    }
    if (!seedIds.length) return []

    const limited = seedIds.slice(0, 20)
    const gameQuery = `fields name, cover.image_id, first_release_date, rating, rating_count, genres.name, themes.id, themes.name;
where id = (${limited.join(',')}) & cover != null;
limit ${limited.length};`

    const games = await igdbRequest('games', gameQuery)
    return (games || []).filter((g) => g.id && g.name && g.cover?.image_id)
  } catch (err) {
    console.warn('[igdb] fetchDiscoveryTasteSeed failed:', err)
    return []
  }
}

/**
 * getDiscoveryDeck — randomized, varied discovery pool for "Swipe to Discover".
 *
 * Fires ONE IGDB multiquery carrying 3 axis sub-queries, each with
 * independently randomised:
 *   • genre  — from the cached /genres list, biased toward the user's top
 *              liked genres when a tasteSignal is supplied
 *   • era    — pre-2000 / 2000s / 2010s / 2018+ (equal probability per slot)
 *   • offset — 0–99, so repeated calls rarely return the same page
 *
 * Quality gate:
 *   cover != null               always has artwork
 *   rating ≥ 70 & rating_count ≥ 10   keeps good, recognisable games
 *
 * Explicit fields requested per axis: name, cover.image_id, first_release_date,
 * rating, rating_count, genres.name, themes.id, themes.name. Themes are
 * required so we can match against the taste signal and render a "why" line.
 *
 * Each returned card is annotated with `whyLine` — a one-line reason it
 * surfaced based on the taste signal — when one can honestly be generated.
 *
 * On any failure (e.g. proxy missing the `multiquery` allow-list entry until
 * redeploy), falls through to the legacy 3-parallel-`games` path.
 *
 * @param {Object}      opts
 * @param {Set<string>} opts.excludeIds   – IGDB IDs to exclude (library + seen)
 * @param {number[]}    opts.tasteGameIds – IGDB IDs of user's top-rated games
 * @param {object|null} opts.tasteSignal  – output of swipeService.getTasteSignal
 * @param {number}      opts.limit        – max cards to return (default 30)
 * @returns {Promise<Array>} formatted game objects with optional whyLine
 */
export async function getDiscoveryDeck({
  excludeIds = new Set(),
  tasteGameIds = [],
  tasteSignal = null,
  limit = 30,
} = {}) {
  const now = Math.floor(Date.now() / 1000)

  // Resolve genre list — cached; falls back to a hardcoded set if IGDB is down.
  let allGenres = FALLBACK_GENRES
  try {
    const fetched = await fetchIgdbGenres()
    if (fetched.length > 0) allGenres = fetched
  } catch { /* use fallback */ }

  // Build the genre pool. When a taste signal exists, pin one axis to a
  // top-liked genre so the deck actively reflects the user's taste; the
  // other two stay fully random so we never tunnel-vision.
  const tastePinned = pickTastePinnedGenre(allGenres, tasteSignal)
  const eras = DISCOVERY_ERAS.map((e) => ({ ...e, end: e.end ?? now }))

  const axes = Array.from({ length: 3 }, (_, i) => {
    const genre  = (i === 0 && tastePinned) ? tastePinned : randomPick(allGenres)
    const era    = randomPick(eras)
    const offset = Math.floor(Math.random() * 100)
    const body =
      `fields name, cover.image_id, first_release_date, rating, rating_count, ` +
      `genres.name, themes.id, themes.name; ` +
      `where cover != null & rating != null & rating_count != null` +
      ` & rating >= 70 & rating_count >= 10` +
      ` & genres = (${genre.id})` +
      ` & first_release_date >= ${era.start} & first_release_date < ${era.end}; ` +
      `sort rating desc; limit 25; offset ${offset};`
    return { name: `axis_${i}`, endpoint: 'games', body, genre, era, offset }
  })

  if (import.meta.env.DEV) {
    axes.forEach(({ genre, era, offset }, i) =>
      console.log(
        `[discovery] axis ${i} → genre="${genre.name}"${tastePinned && i === 0 ? ' (taste-pinned)' : ''}` +
          ` era="${era.label}" offset=${offset}`
      )
    )
  }

  // Run one multiquery; fall back to 3 parallel games queries if the proxy
  // hasn't been redeployed with the multiquery endpoint allow-list entry yet.
  let axisResults = []
  try {
    const multi = await igdbMultiQuery(axes)
    const byName = new Map(multi.map((r) => [r.name, r.result || []]))
    axisResults = axes.map((a) => byName.get(a.name) || [])
  } catch (err) {
    if (import.meta.env.DEV) console.warn('[discovery] multiquery failed, falling back to parallel games', err)
    const settled = await Promise.allSettled(
      axes.map(({ body }) => igdbRequest('games', body))
    )
    axisResults = settled.map((r) => (r.status === 'fulfilled' && Array.isArray(r.value) ? r.value : []))
  }

  // Combine, de-dupe, exclude library/seen IDs.
  const seenInBatch = new Set()
  const combined = []
  for (const result of axisResults) {
    for (const g of result) {
      if (!g?.id || !g?.name || !g?.cover?.image_id) continue
      const key = String(g.id)
      if (seenInBatch.has(key) || excludeIds.has(key)) continue
      seenInBatch.add(key)
      combined.push(g)
    }
  }

  // Tier-1 fallback: drop era constraint, keep genre + rating floor.
  if (combined.length === 0) {
    try {
      const safeGenre = tastePinned || randomPick(allGenres)
      const safeQuery =
        `fields name, cover.image_id, first_release_date, rating, rating_count, genres.name, themes.id, themes.name; ` +
        `where cover != null & rating != null & rating_count != null` +
        ` & rating >= 70 & rating_count >= 30 & genres = (${safeGenre.id}); ` +
        `sort rating_count desc; limit 25; offset ${Math.floor(Math.random() * 50)};`
      const fallback1 = await igdbRequest('games', safeQuery)
      for (const g of fallback1 || []) {
        if (!g?.id || !g?.name || !g?.cover?.image_id) continue
        const key = String(g.id)
        if (!seenInBatch.has(key) && !excludeIds.has(key)) {
          seenInBatch.add(key)
          combined.push(g)
        }
      }
    } catch { /* non-fatal */ }
  }

  // Tier-2 fallback: legacy popularity pool — proven to always return.
  if (combined.length === 0) {
    try {
      const pool = await fetchSwipeDeckPool(40)
      const filtered = pool.filter((g) => !excludeIds.has(String(g.id)))
      // Already formatted — shuffle and return, no whyLine (no theme data).
      for (let i = filtered.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[filtered[i], filtered[j]] = [filtered[j], filtered[i]]
      }
      return filtered.slice(0, limit)
    } catch { return [] }
  }

  // Optional taste seed — minority (≤ ¼ of limit) from similar_games of the
  // user's top-rated played titles. Same fields requested so cards from the
  // seed path also carry themes for the whyLine annotator.
  if (tasteGameIds.length > 0) {
    const seedGames = await fetchDiscoveryTasteSeed(tasteGameIds.slice(0, 3), excludeIds, seenInBatch)
    const seedLimit = Math.ceil(limit / 4)
    for (const g of seedGames.slice(0, seedLimit)) {
      const key = String(g.id)
      if (!seenInBatch.has(key)) {
        seenInBatch.add(key)
        combined.push(g)
      }
    }
  }

  // Negative bias: drop a candidate when its only genre is one the user has
  // strongly disliked. We allow at most 1 disliked candidate per refill so
  // a single bad mood doesn't permanently kill an entire genre.
  const filtered = applyTasteNegativeBias(combined, tasteSignal)

  // Fisher-Yates shuffle so genre/era mix is interleaved, not grouped.
  for (let i = filtered.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[filtered[i], filtered[j]] = [filtered[j], filtered[i]]
  }

  // Format → annotate with whyLine. The annotator is pure, side-effect-free,
  // and returns null when there isn't a real reason to surface — we never
  // fake one (acceptance criterion: "why lines are real").
  const formatted = formatGamesWithThemes(filtered.slice(0, limit))
  if (tasteSignal && tasteSignal.totalSignals > 0) {
    for (const card of formatted) {
      const line = buildWhyLine(card, tasteSignal)
      if (line) card.whyLine = line
    }
  }
  return formatted
}

// ─── Broad discovery pool — full-catalog swipe deck (ALL genres, always) ─────
//
// Scoping candidates to the user's own top genres/themes would mean an
// entire genre the user has never engaged with — Sports, Puzzle, Simulation,
// Racing, Fighting, etc. — could NEVER appear in the pool, no matter how
// good the game is.
//
// This is the fix: query IGDB directly across EVERY major genre, gated only
// by quality (total_rating + total_rating_count), never by genre affinity.
// A taste vector may be supplied to nudge ORDER only (see applyTasteOrderBias)
// — it must never exclude a genre. Coverage first, personalization second.

// Every major IGDB genre — deliberately NOT curated down to "genres this app
// cares about". Sports/Puzzle/Simulation/Racing/Fighting are exactly the
// genres a taste-restricted pool would starve out, so they're included here
// on equal footing with RPG/Adventure/Shooter.
export const BROAD_DISCOVERY_GENRES = [
  { id: 2,  name: 'Point-and-click' },
  { id: 4,  name: 'Fighting' },
  { id: 5,  name: 'Shooter' },
  { id: 7,  name: 'Music' },
  { id: 8,  name: 'Platform' },
  { id: 9,  name: 'Puzzle' },
  { id: 10, name: 'Racing' },
  { id: 11, name: 'Real Time Strategy (RTS)' },
  { id: 12, name: 'Role-playing (RPG)' },
  { id: 13, name: 'Simulator' },
  { id: 14, name: 'Sport' },
  { id: 15, name: 'Strategy' },
  { id: 16, name: 'Turn-based strategy (TBS)' },
  { id: 24, name: 'Tactical' },
  { id: 25, name: 'Hack and slash/Beat \'em up' },
  { id: 26, name: 'Quiz/Trivia' },
  { id: 30, name: 'Pinball' },
  { id: 31, name: 'Adventure' },
  { id: 32, name: 'Indie' },
  { id: 33, name: 'Arcade' },
  { id: 34, name: 'Visual Novel' },
  { id: 35, name: 'Card & Board Game' },
  { id: 36, name: 'MOBA' },
]

// Quality bar — the ONLY filter besides "not already excluded". Deliberately
// symmetric across every genre above: no genre gets a stricter or looser
// bar than any other.
const BROAD_MIN_RATING = 68
const BROAD_MIN_RATING_COUNT = 12
const BROAD_FIELDS =
  'fields name, cover.image_id, first_release_date, total_rating, total_rating_count, genres.name'
const BROAD_QUALITY_WHERE =
  `total_rating != null & total_rating_count != null & total_rating >= ${BROAD_MIN_RATING}` +
  ` & total_rating_count >= ${BROAD_MIN_RATING_COUNT} & cover != null & version_parent = null`

// Every genre is always sorted `total_rating_count desc`, so offset 0 is
// always the SAME highest-rating-count games in that genre — that was the
// "same games every fresh session" bug (cursors start at {} every session,
// so every genre's first page was always offset 0). This caps how deep a
// genre's *first* page of a session is allowed to start from — deep enough
// for real variety across sessions, shallow enough that even genres with
// thinner quality-gated catalogs (Pinball, Quiz/Trivia, Music, ...) still
// reliably have SOME rows left past the offset.
const BROAD_INITIAL_OFFSET_MAX = 30

function randomInitialOffset() {
  return Math.floor(Math.random() * (BROAD_INITIAL_OFFSET_MAX + 1))
}

function formatBroadGame(g) {
  if (!g?.id || !g?.name || !g?.cover?.image_id) return null
  const year = g.first_release_date
    ? new Date(g.first_release_date * 1000).getFullYear()
    : null
  const genres = (g.genres || []).map((x) => x.name).filter(Boolean)
  return {
    id: g.id,
    title: g.name,
    image: coverUrlFromImageId(g.cover.image_id),
    coverImageId: g.cover.image_id,
    year,
    genres,
    genre: genres.join(', ') || null,
    totalRating: g.total_rating != null ? Number(g.total_rating) : null,
    totalRatingCount: g.total_rating_count != null ? Number(g.total_rating_count) : null,
  }
}

/**
 * Light, SECONDARY personalization: nudges cards whose genres the user tends
 * to like slightly earlier in the batch. The random jitter is intentionally
 * large relative to the taste boost so it can never collapse the batch back
 * into a narrow, taste-only feed — the round-robin genre interleave always
 * dominates the overall mix. Never removes a card, never re-groups by genre.
 */
function applyTasteOrderBias(cards, genreWeights) {
  if (!genreWeights) return cards
  return cards
    .map((card) => {
      const boost = (card.genres || []).reduce(
        (max, g) => Math.max(max, genreWeights[g] || 0),
        0
      )
      return { card, key: Math.random() - boost * 0.35 }
    })
    .sort((a, b) => a.key - b.key)
    .map((x) => x.card)
}

// One /multiquery holds at most 10 sub-queries. 23 genres are folded into
// that many OR-groups so a cold deck or a refill is a single HTTP call.
const BROAD_GROUP_COUNT = 10
const BROAD_PER_GROUP_LIMIT = 4
// Below this, one widened games query (no genre filter) runs. 9 is just
// above the deck refill threshold (8), so a usable multiquery page does
// not immediately start a second batch.
const BROAD_MIN_BATCH = 9
const BROAD_WIDE_LIMIT = 24
// Hard ceiling for one batch: the grouped multiquery, one widen, and one
// spare. There is no per-genre fallback.
const BROAD_IGDB_REQUEST_CAP = 3
const BROAD_WIDE_CURSOR = 'wide'

function broadGenreGroups() {
  const groups = Array.from({ length: BROAD_GROUP_COUNT }, () => [])
  BROAD_DISCOVERY_GENRES.forEach((genre, i) => {
    groups[i % BROAD_GROUP_COUNT].push(genre)
  })
  return groups
}

function buildBroadGroupBlock(group, groupIndex, offset, limit) {
  const ids = group.map((genre) => genre.id).join(',')
  const body =
    `${BROAD_FIELDS}; ` +
    `where ${BROAD_QUALITY_WHERE} & genres = [${ids}]; ` +
    `sort total_rating_count desc; limit ${limit}; offset ${offset};`
  return { groupIndex, offset, endpoint: 'games', name: `g${groupIndex}`, body }
}

function buildBroadWideBody(offset, limit) {
  return (
    `${BROAD_FIELDS}; ` +
    `where ${BROAD_QUALITY_WHERE}; ` +
    `sort total_rating_count desc; limit ${limit}; offset ${offset};`
  )
}

function takeBroadCards(rows, seen, excludeIds) {
  const cards = []
  for (const row of rows || []) {
    const card = formatBroadGame(row)
    if (!card) continue
    const key = String(card.id)
    if (seen.has(key) || excludeIds.has(key)) continue
    seen.add(key)
    cards.push(card)
  }
  return cards
}

function interleaveBroadBuckets(buckets) {
  const interleaved = []
  let more = true
  while (more) {
    more = false
    for (const rows of buckets) {
      const card = rows.shift()
      if (card) {
        interleaved.push(card)
        more = true
      }
    }
  }
  return interleaved
}

/**
 * fetchBroadDiscoveryBatch — one page of the full-genre-catalog swipe pool.
 *
 * ONE IGDB /multiquery. All BROAD_DISCOVERY_GENRES are OR-grouped into
 * ≤10 sub-queries (`genres = [id, id, …]`), quality-gated only. No genre
 * is dropped because the user hasn't shown affinity for it.
 *
 * If that call throws, or the filtered page is shorter than BROAD_MIN_BATCH,
 * ONE widened `games` query runs (same quality bar, genre filter dropped).
 * The per-genre fallback loop is gone. A batch never issues more than
 * BROAD_IGDB_REQUEST_CAP IGDB requests.
 *
 * Results are interleaved round-robin across groups before the widened
 * rows are appended, so one deep genre cannot occupy the whole page.
 * `genreWeights` only nudges order (applyTasteOrderBias).
 *
 * Pagination: pass `cursors` back. Keys are `g0`…`g9` plus `wide`. An
 * offset advances only when that sub-query returned a full page. A key
 * with no cursor yet (fresh session) starts at a random offset so the
 * first page is not always the same highest-count games.
 *
 * @param {Object}                 opts
 * @param {Set<string>}            [opts.excludeIds]    already-tracked/seen IGDB ids
 * @param {Record<string,number>}  [opts.cursors]       group/wide offsets from a previous call
 * @param {Record<string,number>|null} [opts.genreWeights] taste vector genre
 *        weights (0–1), used ONLY to nudge order — never to exclude a genre.
 * @returns {Promise<{ cards: Array, cursors: Record<string,number>, igdbRequests: number }>}
 */
export async function fetchBroadDiscoveryBatch({
  excludeIds = new Set(),
  cursors = {},
  genreWeights = null,
} = {}) {
  const nextCursors = { ...cursors }
  const groups = broadGenreGroups()
  let igdbRequests = 0
  let lastError = null

  const blocks = groups.map((group, groupIndex) => {
    const cursorKey = `g${groupIndex}`
    const hasCursor = Object.prototype.hasOwnProperty.call(cursors, cursorKey)
    const offset = hasCursor ? nextCursors[cursorKey] : randomInitialOffset()
    return buildBroadGroupBlock(group, groupIndex, offset, BROAD_PER_GROUP_LIMIT)
  })

  const buckets = groups.map(() => [])
  const seen = new Set()

  if (isMultiQuerySupported() && igdbRequests < BROAD_IGDB_REQUEST_CAP) {
    igdbRequests += 1
    try {
      const multi = await igdbMultiQuery(blocks)
      const byName = new Map(multi.map((r) => [r.name, r.result || []]))
      for (const block of blocks) {
        const rows = byName.get(block.name) || []
        buckets[block.groupIndex].push(...takeBroadCards(rows, seen, excludeIds))
        if (Array.isArray(rows) && rows.length >= BROAD_PER_GROUP_LIMIT) {
          nextCursors[`g${block.groupIndex}`] = block.offset + BROAD_PER_GROUP_LIMIT
        }
      }
    } catch (err) {
      lastError = err
      if (import.meta.env.DEV) console.warn('[broadDiscovery] multiquery failed', err)
    }
  }

  let cards = interleaveBroadBuckets(buckets)

  if (cards.length < BROAD_MIN_BATCH && igdbRequests < BROAD_IGDB_REQUEST_CAP) {
    const hasWide = Object.prototype.hasOwnProperty.call(cursors, BROAD_WIDE_CURSOR)
    const offset = hasWide ? nextCursors[BROAD_WIDE_CURSOR] : randomInitialOffset()
    igdbRequests += 1
    try {
      const rows = await igdbRequest('games', buildBroadWideBody(offset, BROAD_WIDE_LIMIT))
      const wideCards = takeBroadCards(rows, seen, excludeIds)
      if (Array.isArray(rows) && rows.length >= BROAD_WIDE_LIMIT) {
        nextCursors[BROAD_WIDE_CURSOR] = offset + BROAD_WIDE_LIMIT
      }
      cards = cards.concat(wideCards)
      lastError = null
    } catch (err) {
      lastError = err
      if (import.meta.env.DEV) console.warn('[broadDiscovery] widened query failed', err)
    }
  }

  if (cards.length === 0 && lastError) {
    lastError.igdbRequests = igdbRequests
    throw lastError
  }

  return {
    cards: applyTasteOrderBias(cards, genreWeights),
    cursors: nextCursors,
    igdbRequests,
  }
}

// ─── Mood decks — entry chips that seed the swipe stack ──────────────────────
//
// Each mood maps to EXPLICIT IGDB filter criteria. No fabricated groupings —
// every field/ID below is a real IGDB entity ID.
//
// Reliable IGDB attributes used (all densely populated):
//   game_modes:  3  = Co-operative
//   themes:     19  = Horror
//              38  = Open world
//   genres:      9  = Puzzle
//             12  = Role-playing (RPG)
//             31  = Adventure  ← broadest "story-driven" proxy
//
// DROPPED chips and why:
//   "30 min" (ttb strategy) — game_time_to_beats is crowd-sourced and
//      extremely sparse; virtually always fell through to the Puzzle fallback,
//      producing off-theme results. Replaced by Story-driven.
//
//   "I want to cry" (themes = 31, Drama) — Drama is an editorial IGDB tag
//      applied to very few games; reliably returned < 5 results before the
//      rating gate. Replaced by Highly rated.
//
//   "just vibes" (themes = 33,38) — BUG: Apicalypse `= (33,38)` means the
//      game must carry BOTH Sandbox AND Open World simultaneously. Almost no
//      game has both. Replaced by single Open world theme (38 only).
//
// Chip shape:
//   where         – Apicalypse filter fragment prepended to the quality gates;
//                   null means no extra filter (quality gates do all the work).
//   minRating     – minimum IGDB community rating (default 70)
//   minRatingCount – minimum number of IGDB ratings (default 10)
//   maxRatingCount – optional upper-bound on rating_count (Hidden gems only)
//   sortBy        – Apicalypse sort clause (default "rating_count desc")

export const MOOD_CHIPS = [
  {
    id: 'coop',
    label: 'Co-op',
    icon: Handshake,
    strategy: 'where',
    where: 'game_modes = (3)', // game_mode: Co-operative — densely tagged
    minRating: 70,
    minRatingCount: 10,
  },
  {
    id: 'spooky',
    label: 'Spooky',
    icon: Ghost,
    strategy: 'where',
    where: 'themes = (19)',    // theme: Horror — one of the most-tagged IGDB themes
    minRating: 70,
    minRatingCount: 10,
  },
  {
    id: 'story',
    label: 'Story-driven',
    icon: BookOpen,
    strategy: 'where',
    where: 'genres = (31)',    // genre: Adventure — broadest narrative proxy, densely tagged
    minRating: 72,
    minRatingCount: 20,
  },
  {
    id: 'rated',
    label: 'Highly rated',
    icon: Star,
    strategy: 'where',
    where: null,               // no theme/genre filter — quality gates do all the work
    minRating: 85,
    minRatingCount: 50,
  },
  {
    id: 'openworld',
    label: 'Open world',
    icon: Globe,
    strategy: 'where',
    where: 'themes = (38)',    // theme: Open world — single reliable theme (not AND'd with Sandbox)
    minRating: 70,
    minRatingCount: 10,
  },
  {
    id: 'puzzle',
    label: 'Puzzle',
    icon: Puzzle,
    strategy: 'where',
    where: 'genres = (9)',     // genre: Puzzle
    minRating: 68,
    minRatingCount: 8,
  },
  {
    id: 'hidden',
    label: 'Hidden gems',
    icon: Gem,
    strategy: 'where',
    where: null,               // no theme/genre gate — niche pool via rating_count ceiling
    minRating: 78,
    minRatingCount: 10,
    maxRatingCount: 500,
    sortBy: 'rating desc',     // surface best-rated obscure games, not most-reviewed
  },
  {
    id: 'rpg',
    label: 'RPG',
    icon: Swords,
    strategy: 'where',
    where: 'genres = (12)',    // genre: Role-playing (RPG) — one of IGDB's largest genre pools
    minRating: 70,
    minRatingCount: 15,
  },
  {
    id: 'under2h',
    label: 'Under 2h',
    icon: Zap,
    strategy: 'where',
    where: 'genres = (33)',    // genre: Arcade — densely tagged; nearly all entries are sub-2h
    minRating: 65,
    minRatingCount: 8,
  },
  {
    id: 'weekend',
    label: 'Weekend',
    icon: Sofa,
    strategy: 'where',
    where: 'genres = (25)',    // genre: Hack and slash/Beat 'em up — reliably 8–15 h campaigns
    minRating: 70,
    minRatingCount: 15,
  },
]

/**
 * Fetch a discovery deck seeded by a mood chip.
 *
 * Mirrors the getDiscoveryDeck signature so SwipeDeck can call it transparently.
 *
 * @param {string}      moodId        – one of MOOD_CHIPS[*].id
 * @param {Object}      opts
 * @param {Set<string>} opts.excludeIds – IGDB IDs to skip (library + seen)
 * @param {number}      opts.limit      – max cards to return (default 30)
 * @returns {Promise<Array>} formatted game objects (same shape as getDiscoveryDeck)
 */
export async function getMoodDeck(moodId, { excludeIds = new Set(), limit = 30 } = {}) {
  const mood = MOOD_CHIPS.find((m) => m.id === moodId)
  if (!mood) return []
  return _moodDeckViaWhere(mood, { excludeIds, limit })
}

async function _moodDeckViaWhere(mood, { excludeIds, limit }) {
  const minRating  = mood.minRating ?? 70
  const minCount   = mood.minRatingCount ?? 10
  const sortBy     = mood.sortBy ?? 'rating_count desc'
  const offset     = Math.floor(Math.random() * 80)

  // Build the WHERE clause — mood.where is optional (null = quality gates only)
  const themeGenreFilter = mood.where ? `${mood.where} & ` : ''
  const maxCountFilter   = mood.maxRatingCount != null
    ? `& rating_count <= ${mood.maxRatingCount} `
    : ''

  const query =
    `fields name, cover.image_id, first_release_date, rating, rating_count, genres.name, themes.id, themes.name; ` +
    `where ${themeGenreFilter}cover != null & rating != null & rating_count != null ` +
    `& rating >= ${minRating} & rating_count >= ${minCount} ${maxCountFilter}; ` +
    `sort ${sortBy}; limit ${limit}; offset ${offset};`

  try {
    const games = await igdbRequest('games', query)
    const fresh = (games || []).filter(
      (g) => g.id && g.name && g.cover?.image_id && !excludeIds.has(String(g.id))
    )
    return formatGamesWithThemes(fresh.slice(0, limit))
  } catch (err) {
    console.error(`[mood] getMoodDeck "${mood.id}" where-strategy failed:`, err)
    return []
  }
}

// Pick a top-liked genre that exists in the IGDB genre catalog. Returns null
// when the taste signal hasn't accumulated anything actionable yet.
function pickTastePinnedGenre(allGenres, taste) {
  if (!taste || !Array.isArray(taste.topGenres) || taste.topGenres.length === 0) return null
  const byName = new Map(allGenres.map((g) => [g.name, g]))
  for (const name of taste.topGenres) {
    if (byName.has(name)) return byName.get(name)
  }
  // Try partial match — "RPG" vs "Role-playing (RPG)".
  for (const name of taste.topGenres) {
    for (const g of allGenres) {
      if (g.name.toLowerCase().includes(String(name).toLowerCase())) return g
    }
  }
  return null
}

// Soft-filter candidates whose only genre matches a strongly disliked one.
// Allows at most one such candidate through per batch — full filtering would
// risk an empty deck for users who skipped a lot early on.
function applyTasteNegativeBias(games, taste) {
  if (!taste || !taste.dislikedGenres) return games
  const heavyDislike = new Set(
    Object.entries(taste.dislikedGenres)
      .filter(([, w]) => w >= 4)
      .map(([name]) => name)
  )
  if (heavyDislike.size === 0) return games

  let allowedDisliked = 1
  const out = []
  for (const g of games) {
    const genres = (g.genres || [])
      .map((x) => (typeof x === 'object' ? x.name : x))
      .filter(Boolean)
    const allDisliked = genres.length > 0 && genres.every((n) => heavyDislike.has(n))
    if (allDisliked) {
      if (allowedDisliked > 0) {
        allowedDisliked--
        out.push(g)
      }
    } else {
      out.push(g)
    }
  }
  return out
}

// Variant of formatGames that preserves theme IDs/names alongside the card.
// We need this on the candidate side so the whyLine annotator and the swipe
// recorder can match cards against the taste signal.
function formatGamesWithThemes(games) {
  const sorted = games
    .filter((game) => game.name)
    .map((game) => {
      const coverUrl = extractCoverUrl(game)

      let releaseDate = null
      let year = null
      if (game.first_release_date) {
        releaseDate = new Date(game.first_release_date * 1000)
        year = releaseDate.getFullYear()
      }

      const genreNames = game.genres?.map((g) => g.name).filter(Boolean) || []
      const developer = game.involved_companies?.[0]?.company?.name || 'Unknown'
      const rating = game.rating ? (game.rating / 20).toFixed(1) : null

      const themeIds = []
      const themeNames = []
      for (const t of game.themes || []) {
        if (t && typeof t === 'object') {
          if (t.id != null) themeIds.push(Number(t.id))
          if (t.name) themeNames.push(String(t.name))
        }
      }

      return {
        id: game.id,
        title: game.name,
        developer,
        genre: genreNames.join(', ') || 'Unknown',
        genres: genreNames,
        themeIds,
        themeNames,
        rating,
        year,
        image: coverUrl,
        description: game.summary || '',
        releaseDate,
      }
    })
    .sort((a, b) => {
      if (a.rating && b.rating) {
        const ratingDiff = parseFloat(b.rating) - parseFloat(a.rating)
        if (ratingDiff !== 0) return ratingDiff
      }
      if (a.releaseDate && b.releaseDate) {
        return b.releaseDate.getTime() - a.releaseDate.getTime()
      }
      if (a.releaseDate && !b.releaseDate) return -1
      if (!a.releaseDate && b.releaseDate) return 1
      return 0
    })

  return normalizeGames(sorted, 'igdb')
}

/**
 * Batch-fetch mood-classification metadata for backlog games.
 *
 * Only fetches the IDs needed for shelf categorisation — no cover or rating
 * data is requested, keeping payloads small. Results are returned as a Map
 * keyed by string game ID.
 *
 * IGDB entity IDs used for shelves:
 *   themes:     19 = Horror, 31 = Drama, 33 = Sandbox, 38 = Open world
 *   game_modes:  3 = Co-operative
 *   genres:      9 = Puzzle
 *
 * @param {Array<string|number>} ids — up to 50 IGDB game IDs per call
 * @returns {Promise<Map<string,{themeIds:number[],gameModeIds:number[],genreIds:number[]}>>}
 */
export async function batchFetchGameMeta(ids) {
  if (!ids || ids.length === 0) return new Map()
  const limited = ids.slice(0, 50)
  const query =
    `fields themes.id, game_modes.id, genres.id; ` +
    `where id = (${limited.join(',')}); ` +
    `limit ${limited.length};`
  try {
    const rows = await igdbRequest('games', query)
    const meta = new Map()
    for (const row of rows || []) {
      meta.set(String(row.id), {
        themeIds:   (row.themes     || []).map((t) => Number(t.id)).filter(Boolean),
        gameModeIds:(row.game_modes || []).map((m) => Number(m.id)).filter(Boolean),
        genreIds:   (row.genres     || []).map((g) => Number(g.id)).filter(Boolean),
      })
    }
    return meta
  } catch (err) {
    console.error('[backlog] batchFetchGameMeta failed:', err)
    return new Map()
  }
}

// Format games without any sorting — preserves the caller-provided order.
// Used by searchGames() so that rankGames() in searchService has full control.
function formatGamesRaw(games) {
  return normalizeGames(
    games
      .filter(game => game.name)
      .map(game => {
        const coverUrl = extractCoverUrl(game)

        let releaseDate = null
        let year = null
        if (game.first_release_date) {
          releaseDate = new Date(game.first_release_date * 1000)
          year = releaseDate.getFullYear()
        }

        const genres = game.genres?.map(g => g.name).join(', ') || 'Unknown'
        const developer = game.involved_companies?.[0]?.company?.name || 'Unknown'
        const rating = game.rating ? (game.rating / 20).toFixed(1) : null

        return {
          id: game.id,
          title: game.name,
          developer,
          genre: genres,
          rating,
          year,
          image: coverUrl,
          description: game.summary || '',
          releaseDate,
          // Relevance inputs for searchService.rankGames(). popularity is
          // IGDB's total_rating_count — how many people rated it at all,
          // which tracks "well known" far better than the score itself.
          popularity: game.total_rating_count ?? null,
          altNames: game.alternative_names?.map((a) => a.name).filter(Boolean) || [],
        }
      }),
    'igdb'
  )
}

function formatGames(games) {
  const sorted = games
    .filter((game) => game.name)
    .map((game) => {
      const coverUrl = extractCoverUrl(game)

      let releaseDate = null
      let year = null
      if (game.first_release_date) {
        releaseDate = new Date(game.first_release_date * 1000)
        year = releaseDate.getFullYear()
      }

      const genres = game.genres?.map((g) => g.name).join(', ') || 'Unknown'
      const developer = game.involved_companies?.[0]?.company?.name || 'Unknown'
      const rating = game.rating ? (game.rating / 20).toFixed(1) : null

      return {
        id: game.id,
        title: game.name,
        developer,
        genre: genres,
        rating,
        year,
        image: coverUrl,
        description: game.summary || '',
        releaseDate,
      }
    })
    .sort((a, b) => {
      if (a.rating && b.rating) {
        const ratingDiff = parseFloat(b.rating) - parseFloat(a.rating)
        if (ratingDiff !== 0) return ratingDiff
      }
      if (a.releaseDate && b.releaseDate) {
        return b.releaseDate.getTime() - a.releaseDate.getTime()
      }
      if (a.releaseDate && !b.releaseDate) return -1
      if (!a.releaseDate && b.releaseDate) return 1
      return 0
    })

  return normalizeGames(sorted, 'igdb')
}

