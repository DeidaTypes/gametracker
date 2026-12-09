import { Capacitor } from '@capacitor/core'
import { WebAuth } from 'capacitor-web-auth'
import { supabase } from './supabase'
import { igdbRequest, coverUrlFromImageId } from './igdb'
import { parseLinkCallback, normalizeFriendCode } from '../utils/platformLink'
import { itemKey } from '../utils/platformDisplay'
import { applyBlockFilter } from './blockService'
import { getSWR, invalidateSWRPrefix, isSWRFresh, peekSWR, peekSWRInFlight } from './swrCache'

/**
 * Linked gaming platforms (Steam first).
 *
 * Reads go straight to the tables (RLS decides what each viewer sees).
 * platform_accounts is never written from here: linking and syncing happen in
 * the platform-link / platform-sync Edge Functions, and display, friend code
 * and disconnect go through RPCs. platform_settings is the one table the
 * owner writes directly.
 *
 * Every change dispatches window event 'platforms:changed' { provider } so
 * screens refetch. Nothing here navigates.
 */

const CHANGED_EVENT = 'platforms:changed'
const CALLBACK_SCHEME = 'checkpoint'

const POLL_INTERVAL_MS = 2000
const POLL_MAX_MS = 60000
const FINAL_STATUSES = new Set(['ok', 'private', 'error'])

const ACCOUNT_COLUMNS =
  'provider, handle, avatar_url, show_on_profile, sort_order, sync_status, last_synced_at, profile_main'
const SETTINGS_COLUMNS = 'show_achievements, post_rare_unlocks'
const SETTINGS_DEFAULTS = { show_achievements: true, post_rare_unlocks: true }

// Cached achievement reads (see "Cached reads" below). Everything account-
// shaped is marked stale on any change; covers are IGDB data and are kept.
const STALE_ON_CHANGE_PREFIXES = [
  'plat:summary:',
  'plat:unlocks:',
  'plat:games:',
  'plat:game-ach:',
  'plat:page-prefs:',
  'plat:showcase:',
  'plat:insights:',
  'plat:game-prefs:',
  'plat:views:',
  'plat:notes:',
  'plat:tracked:',
  'plat:collections:',
  'plat:collection:',
  'plat:circle:',
  'plat:sessions:',
]

function emitChanged(provider = null) {
  STALE_ON_CHANGE_PREFIXES.forEach((prefix) => invalidateSWRPrefix(prefix))
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: { provider } }))
}

async function currentUserId() {
  const {
    data: { session },
  } = await supabase.auth.getSession()
  return session?.user?.id ?? null
}

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * Linked platforms for a user, in their chosen order.
 *
 * @param {string} userId
 * @returns {Promise<Array<{ provider: string, handle: string|null, avatar_url: string|null,
 *   show_on_profile: boolean, sort_order: number, sync_status: string,
 *   last_synced_at: string|null, profile_main: boolean }>>}
 */
export async function getPlatformAccounts(userId) {
  if (!userId) return []
  const { data, error } = await supabase
    .from('platform_accounts')
    .select(ACCOUNT_COLUMNS)
    .eq('user_id', userId)
    .order('sort_order', { ascending: true })
    .order('linked_at', { ascending: true })
  if (error) throw error
  return data || []
}

// ── Achievement reads ────────────────────────────────────────────────────────
// Each goes through a security-invoker function, so RLS still decides what a
// visitor sees.

const PROFILE_PROVIDERS = new Set(['steam', 'xbox', 'psn'])
const COVER_BATCH_SIZE = 50

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function httpsOrNull(url) {
  return typeof url === 'string' && url.startsWith('https://') ? url : null
}

/**
 * One row per linked platform the viewer may see, main first.
 *
 * @param {string} userId
 */
export async function getPlatformSummary(userId) {
  if (!userId) return []
  const { data, error } = await supabase.rpc('get_platform_summary', { p_user: userId })
  if (error) throw error
  return (data || []).map((row) => ({
    provider: row.provider,
    handle: row.handle ?? null,
    avatarUrl: row.avatar_url ?? null,
    isMain: row.profile_main === true,
    sortOrder: row.sort_order,
    syncStatus: row.sync_status,
    lastSyncedAt: row.last_synced_at ?? null,
    achievementsVisible: row.achievements_visible === true,
    stats: row.stats && typeof row.stats === 'object' ? row.stats : {},
    games: row.games,
    unlocked: row.unlocked,
    perfect: row.perfect,
    minutes: row.minutes,
  }))
}

/** One unlock row from get_platform_unlocks / get_platform_showcase. */
function mapUnlockRow(row) {
  return {
    provider: row.provider,
    gameId: row.external_game_id,
    achievementId: row.achievement_id,
    name: row.name,
    description: row.description ?? null,
    iconUrl: httpsOrNull(row.icon_url),
    grade: row.grade ?? null,
    percent: numberOrNull(row.global_percent),
    unlockedAt: row.unlocked_at,
    gameTitle: row.game_title ?? null,
    igdbGameId: numberOrNull(row.igdb_game_id),
  }
}

/**
 * A page of unlocked achievements.
 *
 * @param {string} userId
 * @param {{ provider?: string|null, sort?: 'rarest'|'recent'|'game', limit?: number, offset?: number }} [options]
 */
export async function getPlatformUnlocks(
  userId,
  { provider = null, sort = 'rarest', limit = 50, offset = 0 } = {},
) {
  if (!userId) return []
  const { data, error } = await supabase.rpc('get_platform_unlocks', {
    p_user: userId,
    p_provider: provider,
    p_sort: sort,
    p_limit: limit,
    p_offset: offset,
  })
  if (error) throw error
  return (data || []).map(mapUnlockRow)
}

/**
 * A platform's games, newest played first.
 *
 * @param {string} userId
 * @param {string} provider
 */
export async function getPlatformGames(userId, provider) {
  if (!userId || !provider) return []
  const { data, error } = await supabase.rpc('get_platform_games', {
    p_user: userId,
    p_provider: provider,
  })
  if (error) throw error
  return (data || []).map((row) => ({
    gameId: row.external_game_id,
    title: row.title,
    igdbGameId: numberOrNull(row.igdb_game_id),
    unlocked: row.unlocked,
    total: row.total,
    minutes: numberOrNull(row.playtime_minutes),
    lastPlayedAt: row.last_played_at ?? null,
  }))
}

/**
 * One game's achievements for one player: unlocked first (newest first), then
 * locked (most common first). Empty when the viewer may not see them.
 *
 * @param {string} userId
 * @param {string} provider
 * @param {string} gameId the platform's own game id
 */
export async function getPlatformGameAchievements(userId, provider, gameId) {
  if (!userId || !provider || !gameId) return []
  const { data, error } = await supabase.rpc('get_platform_game_achievements', {
    p_user: userId,
    p_provider: provider,
    p_game: gameId,
  })
  if (error) throw error
  return (data || []).map((row) => ({
    achievementId: row.achievement_id,
    name: row.name,
    description: row.description ?? null,
    iconUrl: httpsOrNull(row.icon_url),
    grade: row.grade ?? null,
    percent: numberOrNull(row.global_percent),
    unlockedAt: row.unlocked_at ?? null,
    unlocked: row.is_unlocked === true,
  }))
}

/**
 * Choose which platform leads the profile. null = All platforms.
 *
 * @param {'steam'|'xbox'|'psn'|null} provider
 */
export async function setProfilePlatform(provider) {
  if (provider !== null && !PROFILE_PROVIDERS.has(provider)) {
    throw new Error('bad_provider')
  }
  const { error } = await supabase.rpc('set_profile_platform', { p_provider: provider })
  if (error) throw error
  emitChanged(provider)
}

/**
 * Small cover URLs for IGDB game ids. A failed batch is skipped.
 *
 * @param {Array<number|string>} ids
 * @returns {Promise<Map<string, string>>} String(id) -> url
 */
export async function getCoversByIgdbIds(ids) {
  const { covers } = await fetchCovers(ids)
  return covers
}

function uniqueIgdbIds(ids) {
  return [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]
}

/** Like getCoversByIgdbIds, but also says which ids sat in a batch that failed. */
async function fetchCovers(ids) {
  const covers = new Map()
  const failed = new Set()
  const unique = uniqueIgdbIds(ids)
  for (let i = 0; i < unique.length; i += COVER_BATCH_SIZE) {
    const batch = unique.slice(i, i + COVER_BATCH_SIZE)
    try {
      const rows = await igdbRequest(
        'games',
        `fields cover.image_id; where id = (${batch.join(',')}); limit ${batch.length};`,
      )
      for (const row of rows || []) {
        const url = coverUrlFromImageId(row?.cover?.image_id, 'cover_small')
        if (url) covers.set(String(row.id), url)
      }
    } catch {
      console.error('[platformService] cover batch failed')
      batch.forEach((id) => failed.add(id))
    }
  }
  return { covers, failed }
}

// ── Cached reads ─────────────────────────────────────────────────────────────
// The same reads, through the shared SWR cache, so a screen that remounts on a
// back navigation can paint the last result on its first render (peek*) and
// then revalidate. Keys carry the viewed user's id, so a visitor's data is
// cached per profile; the whole cache is cleared on sign-out and account
// switch (clearAllLocalUserData -> clearSWRCache).
//
// A cached reader resolves with the freshest data it can get: when a stale
// entry is served, it waits for the background revalidation and resolves with
// that instead, falling back to the cached value if the revalidation fails.
// `force: true` always refetches (retry taps) and rejects on failure.

const PLAT_TTL_MS = 5 * 60 * 1000
const COVER_TTL_MS = 24 * 60 * 60 * 1000

const summaryKey = (userId) => `plat:summary:${userId}`
const unlocksKey = (userId, { provider = null, sort = 'rarest', limit = 50, offset = 0 } = {}) =>
  `plat:unlocks:${userId}:${provider || 'all'}:${sort}:${limit}:${offset}`
const gamesKey = (userId, provider) => `plat:games:${userId}:${provider}`
const gameAchKey = (userId, provider, gameId) => `plat:game-ach:${userId}:${provider}:${gameId}`
const coverKey = (igdbId) => `plat:cover:${igdbId}`

async function readThrough(key, fetcher, { force = false } = {}) {
  const first = await getSWR(key, fetcher, { ttlMs: PLAT_TTL_MS, force })
  const revalidating = force ? null : peekSWRInFlight(key)
  if (!revalidating) return first
  try {
    return await revalidating
  } catch {
    return first
  }
}

function peekIf(ready, key) {
  return ready ? peekSWR(key) : undefined
}

/** @returns {Promise<Awaited<ReturnType<typeof getPlatformSummary>>>} */
export function getPlatformSummaryCached(userId, { force = false } = {}) {
  if (!userId) return Promise.resolve([])
  return readThrough(summaryKey(userId), () => getPlatformSummary(userId), { force })
}

/** Last summary for this user, or undefined when none has loaded this session. */
export function peekPlatformSummary(userId) {
  return peekIf(userId, summaryKey(userId))
}

export function getPlatformUnlocksCached(userId, options = {}, { force = false } = {}) {
  if (!userId) return Promise.resolve([])
  return readThrough(unlocksKey(userId, options), () => getPlatformUnlocks(userId, options), { force })
}

export function peekPlatformUnlocks(userId, options = {}) {
  return peekIf(userId, unlocksKey(userId, options))
}

export function getPlatformGamesCached(userId, provider, { force = false } = {}) {
  if (!userId || !provider) return Promise.resolve([])
  return readThrough(gamesKey(userId, provider), () => getPlatformGames(userId, provider), { force })
}

export function peekPlatformGames(userId, provider) {
  return peekIf(userId && provider, gamesKey(userId, provider))
}

export function getPlatformGameAchievementsCached(userId, provider, gameId, { force = false } = {}) {
  if (!userId || !provider || !gameId) return Promise.resolve([])
  return readThrough(
    gameAchKey(userId, provider, gameId),
    () => getPlatformGameAchievements(userId, provider, gameId),
    { force },
  )
}

export function peekPlatformGameAchievements(userId, provider, gameId) {
  return peekIf(userId && provider && gameId, gameAchKey(userId, provider, gameId))
}

/**
 * One cached value per IGDB id: the cover URL, or null when IGDB has no cover
 * for it. A failed batch is never cached, so those ids are asked for again.
 */
function loadCovers(ids, { force = false } = {}) {
  // Ids already being fetched by an earlier call share that fetch.
  const owned = force ? ids : ids.filter((id) => !peekSWRInFlight(coverKey(id)))
  const batch = owned.length > 0 ? fetchCovers(owned) : null
  return Promise.allSettled(
    ids.map((id) =>
      getSWR(
        coverKey(id),
        async () => {
          if (!batch) throw new Error('cover_batch_missing')
          const { covers, failed } = await batch
          if (failed.has(id)) throw new Error('cover_batch_failed')
          return covers.get(String(id)) ?? null
        },
        { ttlMs: COVER_TTL_MS, force },
      ),
    ),
  )
}

/**
 * Cover URLs for IGDB ids, String(id) -> url, from the cache where possible.
 * Only ids never seen this session wait on IGDB (one batched call); ids past
 * their 24 hours are refreshed in one background batch.
 *
 * @param {Array<number|string>} ids
 * @returns {Promise<Map<string, string>>}
 */
export async function getCoversByIgdbIdsCached(ids) {
  const unique = uniqueIgdbIds(ids)
  const cold = unique.filter((id) => peekSWR(coverKey(id)) === undefined)
  const stale = unique.filter((id) => peekSWR(coverKey(id)) !== undefined && !isSWRFresh(coverKey(id)))
  if (stale.length > 0) loadCovers(stale, { force: true })
  if (cold.length > 0) await loadCovers(cold)
  return peekPlatformCovers(unique)
}

/** Cached cover URLs for these ids (String(id) -> url). Ids with no cover are left out. */
export function peekPlatformCovers(ids) {
  const covers = new Map()
  for (const id of uniqueIgdbIds(ids)) {
    const url = peekSWR(coverKey(id))
    if (typeof url === 'string') covers.set(String(id), url)
  }
  return covers
}

/**
 * One cover: the URL, null (IGDB has none), or undefined (never loaded this
 * session).
 */
export function peekPlatformCover(igdbId) {
  const [id] = uniqueIgdbIds([igdbId])
  return id ? peekSWR(coverKey(id)) : undefined
}

/**
 * The signed-in user's platform switches. Both default on when no row exists.
 *
 * @returns {Promise<{ show_achievements: boolean, post_rare_unlocks: boolean }>}
 */
export async function getMyPlatformSettings() {
  const userId = await currentUserId()
  if (!userId) return { ...SETTINGS_DEFAULTS }
  const { data, error } = await supabase
    .from('platform_settings')
    .select(SETTINGS_COLUMNS)
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw error
  return {
    show_achievements: data?.show_achievements ?? SETTINGS_DEFAULTS.show_achievements,
    post_rare_unlocks: data?.post_rare_unlocks ?? SETTINGS_DEFAULTS.post_rare_unlocks,
  }
}

// ── Writes ───────────────────────────────────────────────────────────────────

/**
 * Upsert the signed-in user's own settings row. Only the two booleans are sent.
 *
 * @param {{ show_achievements?: boolean, post_rare_unlocks?: boolean }} patch
 */
export async function setMyPlatformSettings(patch) {
  const userId = await currentUserId()
  if (!userId) throw new Error('No active session. Please sign in first.')

  const row = { user_id: userId }
  for (const key of ['show_achievements', 'post_rare_unlocks']) {
    if (typeof patch?.[key] === 'boolean') row[key] = patch[key]
  }
  if (Object.keys(row).length === 1) return getMyPlatformSettings()

  const { data, error } = await supabase
    .from('platform_settings')
    .upsert(row, { onConflict: 'user_id' })
    .select(SETTINGS_COLUMNS)
    .single()
  if (error) throw error
  emitChanged(null)
  return data
}

/**
 * Show or hide a linked platform on the profile and set its position.
 * Both values are always sent, so the caller passes the row's current value
 * for whichever one it is not changing.
 *
 * @param {string} provider
 * @param {{ show: boolean, sort: number }} display
 */
export async function setPlatformDisplay(provider, { show, sort } = {}) {
  if (typeof show !== 'boolean' || !Number.isInteger(sort)) {
    throw new Error('setPlatformDisplay needs show (boolean) and sort (integer).')
  }
  const { error } = await supabase.rpc('set_platform_display', {
    p_provider: provider,
    p_show: show,
    p_sort: sort,
  })
  if (error) throw error
  emitChanged(provider)
}

/**
 * Save or remove (empty string) the Nintendo friend code.
 * Throws Error('bad_friend_code') when it is not 12 digits.
 *
 * @param {string} code
 */
export async function setNintendoFriendCode(code) {
  const normalized = normalizeFriendCode(code)
  if (normalized === null) throw new Error('bad_friend_code')
  const { error } = await supabase.rpc('set_nintendo_friend_code', { p_code: normalized })
  if (error) {
    if (/bad_friend_code/.test(error.message || '')) throw new Error('bad_friend_code')
    throw error
  }
  emitChanged('nintendo')
  return normalized
}

/**
 * Remove a platform's rows and its Pulse events.
 *
 * @param {string} provider
 */
export async function disconnectPlatform(provider) {
  const { error } = await supabase.rpc('disconnect_platform', { p_provider: provider })
  if (error) throw error
  emitChanged(provider)
}

// ── Achievements page: layout, showcase, insights, game choices, views ───────
// Readers have a cached version and a peek (same rules as "Cached reads"
// above). Every writer marks the keys it changes stale and calls emitChanged.

const SHOWCASE_MAX = 3
const SHOWCASE_PROVIDERS = new Set(['steam', 'psn', 'xbox'])
const VIEW_NAME_MAX = 40
const VIEWS_MAX = 10
const GAME_PREFS_COLUMNS = 'provider, external_game_id, goal, goal_date, pinned, hidden'
const GAME_PREF_DEFAULTS = { goal: false, goalDate: null, pinned: false, hidden: false }
const GOAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const pagePrefsKey = (userId) => `plat:page-prefs:${userId}`
const showcaseKey = (userId) => `plat:showcase:${userId}`
const insightsKey = (userId, { provider = null, year = null } = {}) =>
  `plat:insights:${userId}:${provider || 'all'}:${year ?? 'all'}`
const gamePrefsKey = (userId) => `plat:game-prefs:${userId}`
const viewsKey = (userId) => `plat:views:${userId}`

async function requireUserId() {
  const userId = await currentUserId()
  if (!userId) throw new Error('No active session. Please sign in first.')
  return userId
}

function intOr(value, fallback) {
  const n = Number(value)
  return Number.isInteger(n) ? n : fallback
}

function cleanSections(sections) {
  if (!Array.isArray(sections)) return []
  return sections
    .filter((item) => item && typeof item.id === 'string' && item.id && typeof item.on === 'boolean')
    .map((item) => ({ id: item.id, on: item.on }))
}

/**
 * A player's page layout. No row = no saved layout (sections []). The old
 * showcase mode column still exists on the server; the app no longer reads it.
 *
 * @param {string} userId
 * @returns {Promise<{ sections: Array<{ id: string, on: boolean }> }>}
 */
export async function getAchievementPagePrefs(userId) {
  if (!userId) return { sections: [] }
  const { data, error } = await supabase
    .from('platform_page_prefs')
    .select('sections')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw error
  return { sections: cleanSections(data?.sections) }
}

/**
 * Save the signed-in user's page layout (their own row only). The showcase
 * mode column is always written as 'picks': nothing on the page is automatic.
 * Throws Error('bad_sections') on bad input.
 *
 * @param {{ sections: Array<{ id: string, on: boolean }> }} prefs
 */
export async function saveAchievementPagePrefs({ sections } = {}) {
  if (!Array.isArray(sections) || cleanSections(sections).length !== sections.length) {
    throw new Error('bad_sections')
  }
  const userId = await requireUserId()

  const { error } = await supabase.from('platform_page_prefs').upsert(
    { user_id: userId, sections: cleanSections(sections), showcase_mode: 'picks' },
    { onConflict: 'user_id' },
  )
  if (error) throw error
  invalidateSWRPrefix(pagePrefsKey(userId))
  emitChanged(null)
  return { sections: cleanSections(sections) }
}

/**
 * The picked showcase: every platform's pins, ordered by provider and then
 * slot. Same shape as getPlatformUnlocks plus slot. Never an automatic pick.
 *
 * @param {string} userId
 */
export async function getPlatformShowcase(userId) {
  if (!userId) return []
  const { data, error } = await supabase.rpc('get_platform_showcase', { p_user: userId })
  if (error) throw error
  return (data || []).map((row) => ({ ...mapUnlockRow(row), slot: row.slot }))
}

/**
 * Replace ONE platform's showcase with up to 3 of the caller's own unlocks on
 * it, in slot order. [] clears that platform; the others are not touched. The
 * server refuses anything that is not the caller's unlock and keeps the old
 * pins in that case (the error is thrown).
 * Throws Error('bad_showcase') for a provider other than steam, psn or xbox,
 * an item that is not on that provider, more than 3 items or malformed input.
 *
 * @param {'steam'|'psn'|'xbox'} provider
 * @param {Array<{ provider: string, gameId: string, achievementId: string }>} items
 * @returns {Promise<number>} how many are saved
 */
export async function setPlatformShowcase(provider, items) {
  if (!SHOWCASE_PROVIDERS.has(provider)) throw new Error('bad_showcase')
  if (!Array.isArray(items) || items.length > SHOWCASE_MAX) throw new Error('bad_showcase')
  const clean = items.map((item) => {
    const gameId = item?.gameId
    const achievementId = item?.achievementId
    const idOk = (v) => (typeof v === 'string' && v !== '') || Number.isFinite(v)
    if (item?.provider !== provider || !idOk(gameId) || !idOk(achievementId)) {
      throw new Error('bad_showcase')
    }
    return { gameId: String(gameId), achievementId: String(achievementId) }
  })
  const userId = await requireUserId()

  const { data, error } = await supabase.rpc('set_platform_showcase', {
    p_provider: provider,
    p_items: clean,
  })
  if (error) throw error
  invalidateSWRPrefix(showcaseKey(userId))
  emitChanged(null)
  return typeof data === 'number' ? data : clean.length
}

/**
 * Unlock counts for the insights card. With a year: byMonth (12 counts);
 * without: byYear. Exactly one of the two is set, the other is null.
 *
 * @param {string} userId
 * @param {{ provider?: string|null, year?: number|null }} [options]
 * @returns {Promise<{ total: number, years: number[], byMonth: number[]|null,
 *   byYear: Array<{ year: number, count: number }>|null,
 *   rarity: { ultra: number, very: number, rare: number, common: number, unknown: number } }>}
 */
export async function getPlatformInsights(userId, { provider = null, year = null } = {}) {
  if (!userId) return emptyInsights()
  const { data, error } = await supabase.rpc('get_platform_insights', {
    p_user: userId,
    p_provider: provider || null,
    p_year: Number.isInteger(year) ? year : null,
  })
  if (error) throw error
  const raw = data && typeof data === 'object' ? data : {}
  const rarity = raw.rarity && typeof raw.rarity === 'object' ? raw.rarity : {}
  return {
    total: intOr(raw.total, 0),
    years: Array.isArray(raw.years) ? raw.years.map(Number).filter(Number.isInteger) : [],
    byMonth: Array.isArray(raw.by_month) ? raw.by_month.map((n) => intOr(n, 0)) : null,
    byYear: Array.isArray(raw.by_year)
      ? raw.by_year.map((row) => ({ year: intOr(row?.year, 0), count: intOr(row?.count, 0) }))
      : null,
    rarity: {
      ultra: intOr(rarity.ultra, 0),
      very: intOr(rarity.very, 0),
      rare: intOr(rarity.rare, 0),
      common: intOr(rarity.common, 0),
      unknown: intOr(rarity.unknown, 0),
    },
  }
}

function emptyInsights() {
  return {
    total: 0,
    years: [],
    byMonth: null,
    byYear: null,
    rarity: { ultra: 0, very: 0, rare: 0, common: 0, unknown: 0 },
  }
}

const gamePrefId = (provider, gameId) => `${provider}:${gameId}`

function mapGamePref(row) {
  return {
    goal: row?.goal === true,
    goalDate: typeof row?.goal_date === 'string' && GOAL_DATE_RE.test(row.goal_date.slice(0, 10))
      ? row.goal_date.slice(0, 10)
      : null,
    pinned: row?.pinned === true,
    hidden: row?.hidden === true,
  }
}

/**
 * A player's per-game choices. Others only get the non-hidden rows (RLS).
 * Games with no row are not in the map.
 *
 * @param {string} userId
 * @returns {Promise<Map<string, { goal: boolean, goalDate: string|null, pinned: boolean, hidden: boolean }>>}
 */
export async function getPlatformGamePrefs(userId) {
  const prefs = new Map()
  if (!userId) return prefs
  const { data, error } = await supabase
    .from('platform_game_prefs')
    .select(GAME_PREFS_COLUMNS)
    .eq('user_id', userId)
  if (error) throw error
  for (const row of data || []) {
    prefs.set(gamePrefId(row.provider, row.external_game_id), mapGamePref(row))
  }
  return prefs
}

/**
 * Change the caller's choices for one game. The patch (goal, goalDate,
 * pinned, hidden - any of them) is merged into the existing row; when the
 * result is all defaults the row is deleted. Hiding changes what the other
 * reads return, so those are marked stale too.
 * Throws Error('bad_goal_date') for a date that is not YYYY-MM-DD.
 *
 * @param {string} provider
 * @param {string} gameId
 * @param {{ goal?: boolean, goalDate?: string|null, pinned?: boolean, hidden?: boolean }} patch
 * @returns {Promise<{ goal: boolean, goalDate: string|null, pinned: boolean, hidden: boolean }>}
 */
export async function setPlatformGamePref(provider, gameId, patch = {}) {
  if (!provider || gameId === null || gameId === undefined || gameId === '') {
    throw new Error('bad_game')
  }
  const game = String(gameId)
  const change = {}
  for (const key of ['goal', 'pinned', 'hidden']) {
    if (typeof patch?.[key] === 'boolean') change[key] = patch[key]
  }
  if (patch && 'goalDate' in patch) {
    const date = patch.goalDate
    if (date === null || date === undefined || date === '') change.goalDate = null
    else if (typeof date === 'string' && GOAL_DATE_RE.test(date)) change.goalDate = date
    else throw new Error('bad_goal_date')
  }
  const userId = await requireUserId()

  const { data: current, error: readError } = await supabase
    .from('platform_game_prefs')
    .select(GAME_PREFS_COLUMNS)
    .eq('user_id', userId)
    .eq('provider', provider)
    .eq('external_game_id', game)
    .maybeSingle()
  if (readError) throw readError

  const next = { ...GAME_PREF_DEFAULTS, ...(current ? mapGamePref(current) : {}), ...change }
  const isDefault =
    !next.goal && next.goalDate === null && !next.pinned && !next.hidden

  if (isDefault) {
    const { error } = await supabase
      .from('platform_game_prefs')
      .delete()
      .eq('user_id', userId)
      .eq('provider', provider)
      .eq('external_game_id', game)
    if (error) throw error
  } else {
    const { error } = await supabase.from('platform_game_prefs').upsert(
      {
        user_id: userId,
        provider,
        external_game_id: game,
        goal: next.goal,
        goal_date: next.goalDate,
        pinned: next.pinned,
        hidden: next.hidden,
      },
      { onConflict: 'user_id,provider,external_game_id' },
    )
    if (error) throw error
  }

  // Hiding a game changes what these return, so they go stale with the prefs.
  for (const prefix of [
    gamePrefsKey(userId),
    'plat:games:',
    'plat:unlocks:',
    'plat:summary:',
    'plat:showcase:',
    'plat:insights:',
  ]) {
    invalidateSWRPrefix(prefix)
  }
  emitChanged(provider)
  return next
}

function mapView(row) {
  return {
    id: row.id,
    name: row.name,
    config: row.config && typeof row.config === 'object' ? row.config : {},
    createdAt: row.created_at ?? null,
  }
}

async function fetchSavedViews(userId) {
  const { data, error } = await supabase
    .from('platform_saved_views')
    .select('id, name, config, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data || []).map(mapView)
}

/**
 * The signed-in user's saved views, newest first.
 *
 * @returns {Promise<Array<{ id: string, name: string, config: object, createdAt: string|null }>>}
 */
export async function listSavedViews() {
  const userId = await currentUserId()
  if (!userId) return []
  return fetchSavedViews(userId)
}

/**
 * Save a view under a name (trimmed, 1-40 characters). Saving an existing
 * name replaces its config. Throws Error('bad_view_name'), Error('bad_view_config')
 * or Error('views_full') (10 views already and the name is new).
 *
 * @param {string} name
 * @param {object} config
 */
export async function saveView(name, config) {
  const trimmed = typeof name === 'string' ? name.trim() : ''
  if (trimmed.length < 1 || trimmed.length > VIEW_NAME_MAX) throw new Error('bad_view_name')
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('bad_view_config')
  }
  const userId = await requireUserId()

  const { data: existing, error: listError } = await supabase
    .from('platform_saved_views')
    .select('name')
    .eq('user_id', userId)
  if (listError) throw listError
  const rows = existing || []
  if (rows.length >= VIEWS_MAX && !rows.some((row) => row.name === trimmed)) {
    throw new Error('views_full')
  }

  const { data, error } = await supabase
    .from('platform_saved_views')
    .upsert({ user_id: userId, name: trimmed, config }, { onConflict: 'user_id,name' })
    .select('id, name, config, created_at')
    .single()
  if (error) throw error
  invalidateSWRPrefix(viewsKey(userId))
  emitChanged(null)
  return mapView(data)
}

/** Delete one of the caller's saved views. */
export async function deleteSavedView(id) {
  if (!id) throw new Error('bad_view')
  const userId = await requireUserId()
  const { error } = await supabase
    .from('platform_saved_views')
    .delete()
    .eq('id', id)
    .eq('user_id', userId)
  if (error) throw error
  invalidateSWRPrefix(viewsKey(userId))
  emitChanged(null)
}

export function getAchievementPagePrefsCached(userId, { force = false } = {}) {
  if (!userId) return Promise.resolve({ sections: [] })
  return readThrough(pagePrefsKey(userId), () => getAchievementPagePrefs(userId), { force })
}

export function peekAchievementPagePrefs(userId) {
  return peekIf(userId, pagePrefsKey(userId))
}

export function getPlatformShowcaseCached(userId, { force = false } = {}) {
  if (!userId) return Promise.resolve([])
  return readThrough(showcaseKey(userId), () => getPlatformShowcase(userId), { force })
}

export function peekPlatformShowcase(userId) {
  return peekIf(userId, showcaseKey(userId))
}

export function getPlatformInsightsCached(userId, options = {}, { force = false } = {}) {
  if (!userId) return Promise.resolve(emptyInsights())
  return readThrough(insightsKey(userId, options), () => getPlatformInsights(userId, options), { force })
}

export function peekPlatformInsights(userId, options = {}) {
  return peekIf(userId, insightsKey(userId, options))
}

export function getPlatformGamePrefsCached(userId, { force = false } = {}) {
  if (!userId) return Promise.resolve(new Map())
  return readThrough(gamePrefsKey(userId), () => getPlatformGamePrefs(userId), { force })
}

export function peekPlatformGamePrefs(userId) {
  return peekIf(userId, gamePrefsKey(userId))
}

export function listSavedViewsCached(userId, { force = false } = {}) {
  if (!userId) return Promise.resolve([])
  return readThrough(viewsKey(userId), () => fetchSavedViews(userId), { force })
}

export function peekSavedViews(userId) {
  return peekIf(userId, viewsKey(userId))
}

// ── Notes, hunting, collections, circle and timeline ─────────────────────────
// Notes, tracked achievements and collections are the caller's own rows (RLS);
// a collection can also be read by others when it is public. Each read has a
// cached version and a peek; every writer marks its keys stale and calls
// emitChanged. Collection items come back from the server in order, in the
// unlock shape plus unlocked and position.

const NOTE_MAX = 500
const TRACKED_MAX = 50
export const COLLECTION_ITEMS_MAX = 100
const COLLECTION_TITLE_MAX = 60
const COLLECTION_DESCRIPTION_MAX = 280
const COLLECTION_PREVIEW_MAX = 3
const CIRCLE_MAX = 20
const CIRCLE_CHUNK = 100
const SESSIONS_MAX = 200
// A collection row's columns. Reads come from get_platform_collections, which
// returns these names plus item_count and preview.
export const COLLECTION_COLUMNS = 'id, provider, title, description, is_public, created_at, updated_at'
const COLLECTION_PROVIDERS = new Set(['steam', 'psn', 'xbox'])
const ITEM_CONFLICT = 'collection_id,provider,external_game_id,achievement_id'

const notesKey = (userId) => `plat:notes:${userId}`
const trackedKey = (userId) => `plat:tracked:${userId}`
const collectionsKey = (userId) => `plat:collections:${userId}`
const collectionKey = (id) => `plat:collection:${id}`
const circleKey = (userId, provider, gameId) => `plat:circle:${userId}:${provider}:${gameId}`
const sessionsKey = (userId, igdbGameId) => `plat:sessions:${userId}:${igdbGameId}`

// Postgres counts characters, not UTF-16 units, so the limits do too.
function charLength(text) {
  return Array.from(text).length
}

/** { provider, gameId, achievementId } as strings, or Error('bad_item'). */
function cleanItemRef(item) {
  const idOk = (v) => (typeof v === 'string' && v !== '') || Number.isFinite(v)
  if (
    !item ||
    typeof item.provider !== 'string' ||
    !item.provider ||
    !idOk(item.gameId) ||
    !idOk(item.achievementId)
  ) {
    throw new Error('bad_item')
  }
  return {
    provider: item.provider,
    gameId: String(item.gameId),
    achievementId: String(item.achievementId),
  }
}

// ── Notes ────────────────────────────────────────────────────────────────────

/**
 * The caller's notes: Map of `${provider}:${gameId}:${achievementId}` -> body.
 * Empty when signed out.
 *
 * @returns {Promise<Map<string, string>>}
 */
export async function getPlatformNotes() {
  const notes = new Map()
  const userId = await currentUserId()
  if (!userId) return notes
  return fetchNotes(userId)
}

async function fetchNotes(userId) {
  const notes = new Map()
  const { data, error } = await supabase
    .from('platform_notes')
    .select('provider, external_game_id, achievement_id, body')
    .eq('user_id', userId)
  if (error) throw error
  for (const row of data || []) {
    notes.set(
      itemKey({
        provider: row.provider,
        gameId: row.external_game_id,
        achievementId: row.achievement_id,
      }),
      row.body,
    )
  }
  return notes
}

/**
 * Save the caller's note on one achievement (trimmed). An empty note deletes
 * the row. Throws Error('note_too_long') over 500 characters, Error('bad_item')
 * for a malformed item.
 *
 * @param {{ provider: string, gameId: string, achievementId: string }} item
 * @param {string} body
 * @returns {Promise<string>} the saved note ('' when it was removed)
 */
export async function savePlatformNote(item, body) {
  const ref = cleanItemRef(item)
  const text = typeof body === 'string' ? body.trim() : ''
  if (charLength(text) > NOTE_MAX) throw new Error('note_too_long')
  const userId = await requireUserId()

  if (text === '') {
    const { error } = await supabase
      .from('platform_notes')
      .delete()
      .eq('user_id', userId)
      .eq('provider', ref.provider)
      .eq('external_game_id', ref.gameId)
      .eq('achievement_id', ref.achievementId)
    if (error) throw error
  } else {
    const { error } = await supabase.from('platform_notes').upsert(
      {
        user_id: userId,
        provider: ref.provider,
        external_game_id: ref.gameId,
        achievement_id: ref.achievementId,
        body: text,
      },
      { onConflict: 'user_id,provider,external_game_id,achievement_id' },
    )
    if (error) throw error
  }
  invalidateSWRPrefix(notesKey(userId))
  emitChanged(ref.provider)
  return text
}

// ── Hunting (tracked locked achievements) ────────────────────────────────────

/**
 * The caller's tracked achievements that are still locked, newest tracked
 * first. Unlock shape with unlocked: false and createdAt.
 */
export async function getPlatformTracked() {
  const userId = await currentUserId()
  if (!userId) return []
  return fetchTracked()
}

async function fetchTracked() {
  const { data, error } = await supabase.rpc('get_platform_tracked')
  if (error) throw error
  return (data || []).map((row) => ({
    ...mapUnlockRow(row),
    unlockedAt: null,
    unlocked: false,
    createdAt: row.created_at ?? null,
  }))
}

/**
 * Track a locked achievement. Tracking one already tracked changes nothing.
 * Throws Error('tracked_full') when 50 are tracked, Error('bad_item') for a
 * malformed item. The cap counts every tracked row, including ones that have
 * since unlocked and so no longer show in the list.
 *
 * @param {{ provider: string, gameId: string, achievementId: string }} item
 */
export async function trackAchievement(item) {
  const ref = cleanItemRef(item)
  const userId = await requireUserId()

  const { data: existing, error: existingError } = await supabase
    .from('platform_tracked')
    .select('achievement_id')
    .eq('user_id', userId)
    .eq('provider', ref.provider)
    .eq('external_game_id', ref.gameId)
    .eq('achievement_id', ref.achievementId)
    .maybeSingle()
  if (existingError) throw existingError
  if (existing) return

  const { count, error: countError } = await supabase
    .from('platform_tracked')
    .select('achievement_id', { count: 'exact', head: true })
    .eq('user_id', userId)
  if (countError) throw countError
  if ((count || 0) >= TRACKED_MAX) throw new Error('tracked_full')

  const { error } = await supabase.from('platform_tracked').insert({
    user_id: userId,
    provider: ref.provider,
    external_game_id: ref.gameId,
    achievement_id: ref.achievementId,
  })
  // Two quick taps: the second insert hits the key, which is the same no-op.
  if (error && error.code !== '23505') throw error
  invalidateSWRPrefix(trackedKey(userId))
  emitChanged(ref.provider)
}

/** Stop tracking an achievement. Nothing tracked is not an error. */
export async function untrackAchievement(item) {
  const ref = cleanItemRef(item)
  const userId = await requireUserId()
  const { error } = await supabase
    .from('platform_tracked')
    .delete()
    .eq('user_id', userId)
    .eq('provider', ref.provider)
    .eq('external_game_id', ref.gameId)
    .eq('achievement_id', ref.achievementId)
  if (error) throw error
  invalidateSWRPrefix(trackedKey(userId))
  emitChanged(ref.provider)
}

// ── Collections ──────────────────────────────────────────────────────────────

function mapCollectionRow(row) {
  return {
    id: row.id,
    provider: row.provider ?? null,
    title: row.title,
    description: row.description ?? '',
    isPublic: row.is_public === true,
    updatedAt: row.updated_at ?? null,
    itemCount: Number(row.item_count) || 0,
    preview: (Array.isArray(row.preview) ? row.preview : [])
      .filter((entry) => entry && typeof entry === 'object')
      .slice(0, COLLECTION_PREVIEW_MAX)
      .map((entry) => ({ iconUrl: httpsOrNull(entry.iconUrl), percent: numberOrNull(entry.percent) })),
  }
}

/**
 * A player's collections, newest change first as the server returns them.
 * Others only get the public ones, and only when they may see that player's
 * achievements.
 *
 * @param {string} userId
 * @returns {Promise<Array<{ id: string, provider: 'steam'|'psn'|'xbox', title: string, description: string,
 *   isPublic: boolean, updatedAt: string|null, itemCount: number,
 *   preview: Array<{ iconUrl: string|null, percent: number|null }> }>>}
 */
export async function getPlatformCollections(userId) {
  if (!userId) return []
  const { data, error } = await supabase.rpc('get_platform_collections', { p_user: userId })
  if (error) throw error
  return (data || []).map(mapCollectionRow)
}

/**
 * One collection's achievements in order. Unlock shape plus unlocked and
 * position.
 *
 * @param {string} collectionId
 */
export async function getPlatformCollectionItems(collectionId) {
  if (!collectionId) return []
  const { data, error } = await supabase.rpc('get_platform_collection_items', { p_id: collectionId })
  if (error) throw error
  return (data || []).map((row) => ({
    ...mapUnlockRow(row),
    unlockedAt: row.unlocked_at ?? null,
    unlocked: row.is_unlocked === true,
    position: Number(row.position) || 0,
  }))
}

/** Trimmed title (1-60), or Error('bad_title'). */
function cleanTitle(title) {
  const text = typeof title === 'string' ? title.trim() : ''
  if (charLength(text) < 1 || charLength(text) > COLLECTION_TITLE_MAX) throw new Error('bad_title')
  return text
}

/** Trimmed description (up to 280, '' for none), or Error('bad_description'). */
function cleanDescription(description) {
  if (description === null || description === undefined) return ''
  if (typeof description !== 'string') throw new Error('bad_description')
  const text = description.trim()
  if (charLength(text) > COLLECTION_DESCRIPTION_MAX) throw new Error('bad_description')
  return text
}

function invalidateCollections(userId, collectionId) {
  invalidateSWRPrefix(collectionsKey(userId))
  if (collectionId) invalidateSWRPrefix(collectionKey(collectionId))
}

/** Bump a collection's updated_at after a write to it or its items. */
async function touchCollection(userId, collectionId) {
  const { error } = await supabase
    .from('platform_collections')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', collectionId)
    .eq('user_id', userId)
  if (error) throw error
}

/**
 * Make a collection together with its first achievements, in one server call:
 * it is created with its items or not at all (nothing is ever saved empty).
 * Items keep the order given; a repeat of one already listed is dropped.
 *
 * Throws, before the call: Error('bad_provider'), Error('bad_title') (1-60
 * characters), Error('bad_description') (up to 280), Error('bad_items') for no
 * items, more than 100, a malformed one, or one on another platform. After it:
 * Error('collections_full') at 30; Error('bad_items') when the server refuses
 * the items.
 *
 * @param {{ provider: 'steam'|'psn'|'xbox', title: string, description?: string,
 *   isPublic?: boolean,
 *   items: Array<{ provider: string, gameId: string, achievementId: string,
 *     iconUrl?: string|null, percent?: number|null }> }} input
 * @returns {Promise<{ id: string, provider: string, title: string, description: string,
 *   isPublic: boolean, updatedAt: string, itemCount: number,
 *   preview: Array<{ iconUrl: string|null, percent: number|null }> }>}
 */
export async function createCollection({ provider, title, description = '', isPublic = false, items } = {}) {
  if (!COLLECTION_PROVIDERS.has(provider)) throw new Error('bad_provider')
  const cleanedTitle = cleanTitle(title)
  const cleanedDescription = cleanDescription(description)

  if (!Array.isArray(items)) throw new Error('bad_items')
  const picked = []
  const seen = new Set()
  for (const item of items) {
    let ref
    try {
      ref = cleanItemRef(item)
    } catch {
      throw new Error('bad_items')
    }
    if (ref.provider !== provider) throw new Error('bad_items')
    const key = itemKey(ref)
    if (seen.has(key)) continue
    seen.add(key)
    picked.push({ ref, item })
  }
  if (picked.length < 1 || picked.length > COLLECTION_ITEMS_MAX) throw new Error('bad_items')
  const userId = await requireUserId()

  const { data, error } = await supabase.rpc('create_platform_collection', {
    p_provider: provider,
    p_title: cleanedTitle,
    p_description: cleanedDescription,
    p_is_public: isPublic === true,
    p_items: picked.map(({ ref }) => ({ gameId: ref.gameId, achievementId: ref.achievementId })),
  })
  if (error) {
    const message = String(error.message || '')
    if (message.includes('collection limit reached')) throw new Error('collections_full')
    if (
      message.includes('a collection takes 1 to 100 achievements') ||
      message.includes('collection item is not on this platform')
    ) {
      throw new Error('bad_items')
    }
    throw error
  }
  const id = typeof data === 'string' ? data : data?.id
  if (!id) throw new Error('create_failed')

  invalidateCollections(userId, id)
  emitChanged(null)
  return {
    id,
    provider,
    title: cleanedTitle,
    description: cleanedDescription,
    isPublic: isPublic === true,
    updatedAt: new Date().toISOString(),
    itemCount: picked.length,
    preview: picked.slice(0, COLLECTION_PREVIEW_MAX).map(({ item }) => ({
      iconUrl: httpsOrNull(item.iconUrl),
      percent: numberOrNull(item.percent),
    })),
  }
}

/**
 * Change a collection's title, description or visibility (any of them). Same
 * errors as createCollection, plus Error('bad_patch') when nothing is given.
 *
 * @param {string} id
 * @param {{ title?: string, description?: string, isPublic?: boolean }} patch
 */
export async function updateCollection(id, patch = {}) {
  if (!id) throw new Error('bad_collection')
  const change = {}
  if (patch && 'title' in patch) change.title = cleanTitle(patch.title)
  if (patch && 'description' in patch) change.description = cleanDescription(patch.description)
  if (patch && typeof patch.isPublic === 'boolean') change.is_public = patch.isPublic
  if (Object.keys(change).length === 0) throw new Error('bad_patch')
  const userId = await requireUserId()

  const { error } = await supabase
    .from('platform_collections')
    .update({ ...change, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', userId)
  if (error) throw error
  invalidateCollections(userId, id)
  emitChanged(null)
}

/** Delete one of the caller's collections (its items go with it). */
export async function deleteCollection(id) {
  if (!id) throw new Error('bad_collection')
  const userId = await requireUserId()
  const { error } = await supabase
    .from('platform_collections')
    .delete()
    .eq('id', id)
    .eq('user_id', userId)
  if (error) throw error
  invalidateCollections(userId, id)
  emitChanged(null)
}

/**
 * Add an achievement to the end of a collection (position = current highest
 * + 1). Adding one already in it changes nothing and resolves false.
 * Throws Error('collection_full') at 100, Error('wrong_platform') for an
 * achievement on another platform than the collection's, Error('bad_item') for
 * a malformed item.
 *
 * @param {string} id
 * @param {{ provider: string, gameId: string, achievementId: string }} item
 * @returns {Promise<boolean>} true when added
 */
export async function addToCollection(id, item) {
  if (!id) throw new Error('bad_collection')
  const ref = cleanItemRef(item)
  const userId = await requireUserId()

  const { data: rows, error: readError } = await supabase
    .from('platform_collection_items')
    .select('provider, external_game_id, achievement_id, position')
    .eq('collection_id', id)
  if (readError) throw readError
  const current = rows || []
  const wanted = itemKey(ref)
  const duplicate = current.some(
    (row) =>
      itemKey({
        provider: row.provider,
        gameId: row.external_game_id,
        achievementId: row.achievement_id,
      }) === wanted,
  )
  if (duplicate) return false
  if (current.length >= COLLECTION_ITEMS_MAX) throw new Error('collection_full')
  const position = current.reduce((max, row) => Math.max(max, Number(row.position) || 0), -1) + 1

  const { error } = await supabase.from('platform_collection_items').insert({
    collection_id: id,
    provider: ref.provider,
    external_game_id: ref.gameId,
    achievement_id: ref.achievementId,
    position,
  })
  if (error) {
    if (error.code === '23505') return false
    // RLS: the item is not on this collection's platform.
    if (error.code === '42501') throw new Error('wrong_platform')
    throw error
  }
  await touchCollection(userId, id)
  invalidateCollections(userId, id)
  emitChanged(ref.provider)
  return true
}

/**
 * Take an achievement out of a collection. Not being in it is not an error.
 * Throws Error('collection_last_item') when it is the last one: a collection
 * is never left empty (delete the collection instead).
 */
export async function removeFromCollection(id, item) {
  if (!id) throw new Error('bad_collection')
  const ref = cleanItemRef(item)
  const userId = await requireUserId()

  const { error } = await supabase
    .from('platform_collection_items')
    .delete()
    .eq('collection_id', id)
    .eq('provider', ref.provider)
    .eq('external_game_id', ref.gameId)
    .eq('achievement_id', ref.achievementId)
  if (error) {
    if (error.code === '23514') throw new Error('collection_last_item')
    throw error
  }
  await touchCollection(userId, id)
  invalidateCollections(userId, id)
  emitChanged(ref.provider)
}

/**
 * Save a collection's order: positions 0..n-1 in the order given. Items that
 * are no longer in the collection are skipped; items in the collection but
 * missing from the list follow in their old order, so positions never clash.
 * Throws Error('bad_items') when the list is not an array of items.
 *
 * @param {string} id
 * @param {Array<{ provider: string, gameId: string, achievementId: string }>} itemsInOrder
 */
export async function reorderCollection(id, itemsInOrder) {
  if (!id) throw new Error('bad_collection')
  if (!Array.isArray(itemsInOrder)) throw new Error('bad_items')
  let wantedRefs
  try {
    wantedRefs = itemsInOrder.map(cleanItemRef)
  } catch {
    throw new Error('bad_items')
  }
  const userId = await requireUserId()

  const { data: rows, error: readError } = await supabase
    .from('platform_collection_items')
    .select('provider, external_game_id, achievement_id, position')
    .eq('collection_id', id)
  if (readError) throw readError
  const existing = new Map()
  for (const row of [...(rows || [])].sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0))) {
    const ref = { provider: row.provider, gameId: row.external_game_id, achievementId: row.achievement_id }
    existing.set(itemKey(ref), ref)
  }

  const ordered = []
  const placed = new Set()
  for (const ref of wantedRefs) {
    const key = itemKey(ref)
    if (!existing.has(key) || placed.has(key)) continue
    placed.add(key)
    ordered.push(existing.get(key))
  }
  for (const [key, ref] of existing) {
    if (!placed.has(key)) ordered.push(ref)
  }

  if (ordered.length > 0) {
    const { error } = await supabase.from('platform_collection_items').upsert(
      ordered.map((ref, index) => ({
        collection_id: id,
        provider: ref.provider,
        external_game_id: ref.gameId,
        achievement_id: ref.achievementId,
        position: index,
      })),
      { onConflict: ITEM_CONFLICT },
    )
    if (error) throw error
  }
  await touchCollection(userId, id)
  invalidateCollections(userId, id)
  emitChanged(null)
}

// ── Circle ───────────────────────────────────────────────────────────────────

/**
 * People the caller follows who have this game, most unlocked first, at most
 * 20. Only rows the caller may see come back (RLS on platform_titles), and
 * blocked people are left out like the followers list does.
 *
 * @param {string} provider
 * @param {string} gameId the platform's own game id
 * @returns {Promise<Array<{ userId: string, unlocked: number, total: number,
 *   profile: { id: string, username: string|null, displayName: string, avatarUrl: string|null } }>>}
 */
export async function getGameCircle(provider, gameId) {
  if (!provider || gameId === null || gameId === undefined || gameId === '') return []
  const userId = await currentUserId()
  if (!userId) return []
  return fetchCircle(userId, provider, String(gameId))
}

async function fetchCircle(userId, provider, gameId) {
  let followsQuery = supabase.from('follows').select('followee_id').eq('follower_id', userId)
  followsQuery = await applyBlockFilter(followsQuery, 'followee_id')
  const { data: followRows, error: followError } = await followsQuery
  if (followError) throw followError
  const followeeIds = [...new Set((followRows || []).map((row) => row.followee_id).filter(Boolean))]
  if (followeeIds.length === 0) return []

  const chunks = []
  for (let i = 0; i < followeeIds.length; i += CIRCLE_CHUNK) {
    chunks.push(followeeIds.slice(i, i + CIRCLE_CHUNK))
  }
  const results = await Promise.all(
    chunks.map((ids) =>
      supabase
        .from('platform_titles')
        .select('user_id, unlocked, total')
        .eq('provider', provider)
        .eq('external_game_id', gameId)
        .in('user_id', ids),
    ),
  )
  const titles = []
  for (const { data, error } of results) {
    if (error) throw error
    titles.push(...(data || []))
  }
  if (titles.length === 0) return []

  const top = titles
    .map((row) => ({
      userId: row.user_id,
      unlocked: Number(row.unlocked) || 0,
      total: Number(row.total) || 0,
    }))
    .sort((a, b) => b.unlocked - a.unlocked || b.total - a.total)
    .slice(0, CIRCLE_MAX)

  const { data: users, error: usersError } = await supabase
    .from('users')
    .select('id, username, display_name, avatar_url')
    .in('id', top.map((row) => row.userId))
  if (usersError) throw usersError
  const profiles = new Map((users || []).map((row) => [row.id, row]))

  return top
    .filter((row) => profiles.has(row.userId))
    .map((row) => {
      const profile = profiles.get(row.userId)
      return {
        ...row,
        profile: {
          id: profile.id,
          username: profile.username || null,
          displayName: profile.display_name || profile.username || 'Player',
          avatarUrl: httpsOrNull(profile.avatar_url),
        },
      }
    })
}

// ── Timeline ─────────────────────────────────────────────────────────────────

async function fetchGameSessions(userId, igdbGameId) {
  const { data, error } = await supabase
    .from('play_sessions')
    .select('id, hours, note, played_on, started_at')
    .eq('user_id', userId)
    .eq('igdb_game_id', igdbGameId)
    .not('ended_at', 'is', null)
    .order('started_at', { ascending: false })
    .limit(SESSIONS_MAX)
  if (error) throw error
  return (data || []).map((row) => ({
    id: row.id,
    hours: Number(row.hours) || 0,
    note: row.note || null,
    playedOn: row.played_on || (row.started_at ? row.started_at.slice(0, 10) : null),
  }))
}

/**
 * A player's ended play sessions for one game, newest first, at most 200.
 * [] on any error (the viewer may simply not be allowed to see them).
 *
 * @param {string} userId
 * @param {number} igdbGameId
 * @returns {Promise<Array<{ id: string, hours: number, note: string|null, playedOn: string|null }>>}
 */
export async function getGameSessions(userId, igdbGameId) {
  const id = Number(igdbGameId)
  if (!userId || !Number.isFinite(id)) return []
  try {
    return await fetchGameSessions(userId, id)
  } catch (err) {
    console.error('[platform] getGameSessions failed:', err?.message || err)
    return []
  }
}

// ── Cached versions ──────────────────────────────────────────────────────────

export function getPlatformNotesCached(userId, { force = false } = {}) {
  if (!userId) return Promise.resolve(new Map())
  return readThrough(notesKey(userId), () => fetchNotes(userId), { force })
}

export function peekPlatformNotes(userId) {
  return peekIf(userId, notesKey(userId))
}

export function getPlatformTrackedCached(userId, { force = false } = {}) {
  if (!userId) return Promise.resolve([])
  return readThrough(trackedKey(userId), fetchTracked, { force })
}

export function peekPlatformTracked(userId) {
  return peekIf(userId, trackedKey(userId))
}

export function getPlatformCollectionsCached(userId, { force = false } = {}) {
  if (!userId) return Promise.resolve([])
  return readThrough(collectionsKey(userId), () => getPlatformCollections(userId), { force })
}

export function peekPlatformCollections(userId) {
  return peekIf(userId, collectionsKey(userId))
}

export function getPlatformCollectionItemsCached(collectionId, { force = false } = {}) {
  if (!collectionId) return Promise.resolve([])
  return readThrough(collectionKey(collectionId), () => getPlatformCollectionItems(collectionId), { force })
}

export function peekPlatformCollectionItems(collectionId) {
  return peekIf(collectionId, collectionKey(collectionId))
}

/** @param {string} userId the signed-in user (the key carries who is asking) */
export function getGameCircleCached(userId, provider, gameId, { force = false } = {}) {
  if (!userId || !provider || gameId === null || gameId === undefined || gameId === '') {
    return Promise.resolve([])
  }
  const game = String(gameId)
  return readThrough(circleKey(userId, provider, game), () => fetchCircle(userId, provider, game), { force })
}

export function peekGameCircle(userId, provider, gameId) {
  const ready = userId && provider && gameId !== null && gameId !== undefined && gameId !== ''
  return peekIf(ready, circleKey(userId, provider, String(gameId)))
}

/** A failed read resolves [] and is not cached, so the next call asks again. */
export async function getGameSessionsCached(userId, igdbGameId, { force = false } = {}) {
  const id = Number(igdbGameId)
  if (!userId || !Number.isFinite(id)) return []
  try {
    return await readThrough(sessionsKey(userId, id), () => fetchGameSessions(userId, id), { force })
  } catch (err) {
    if (force) throw err
    console.error('[platform] getGameSessions failed:', err?.message || err)
    return []
  }
}

export function peekGameSessions(userId, igdbGameId) {
  const id = Number(igdbGameId)
  return peekIf(userId && Number.isFinite(id), sessionsKey(userId, id))
}

// ── Linking ──────────────────────────────────────────────────────────────────

/** True only inside the iOS app, where the sign-in sheet plugin exists. */
export function canConnect() {
  try {
    return Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('WebAuth')
  } catch {
    return false
  }
}

/**
 * POST to the platform-link Edge Function with the user's access token
 * (same call shape as deleteAccountService).
 */
async function callPlatformLink(body) {
  const {
    data: { session },
  } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('No active session. Please sign in first.')
  }

  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
  if (!supabaseUrl) throw new Error('VITE_SUPABASE_URL is not set.')

  const res = await fetch(`${supabaseUrl}/functions/v1/platform-link`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY || '',
    },
    body: JSON.stringify(body),
  })

  let payload = null
  try {
    payload = await res.json()
  } catch {
    // no body
  }
  if (!res.ok) throw new Error(payload?.error || `Server error ${res.status}`)
  return payload || {}
}

function report(onProgress, step) {
  try {
    onProgress?.(step)
  } catch (err) {
    console.error('[platformService] onProgress failed:', err)
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Poll the signed-in user's own row until it reaches a final sync_status
 * (ok, private, error) or the time runs out. A failed read is skipped; the
 * next tick tries again. Returns the last status seen (or null).
 */
async function waitForSync(userId, provider) {
  const deadline = Date.now() + POLL_MAX_MS
  let status = null
  while (Date.now() < deadline) {
    const { data, error } = await supabase
      .from('platform_accounts')
      .select('sync_status')
      .eq('user_id', userId)
      .eq('provider', provider)
      .maybeSingle()
    if (!error && data?.sync_status) {
      status = data.sync_status
      if (FINAL_STATUSES.has(status)) return status
    }
    await sleep(POLL_INTERVAL_MS)
  }
  return status
}

/**
 * The account row exists (pending) once a link succeeds: tell screens, then
 * wait for the first sync. Shared by Steam and PlayStation.
 */
async function awaitFirstSync(userId, provider, onProgress) {
  emitChanged(provider)
  report(onProgress, 'syncing')

  const status = await waitForSync(userId, provider)
  emitChanged(provider)
  report(onProgress, 'done')
  return { ok: true, status }
}

let connecting = null

async function runConnectSteam(onProgress) {
  const userId = await currentUserId()
  if (!userId) throw new Error('No active session. Please sign in first.')

  report(onProgress, 'linking')

  const { url } = await callPlatformLink({ action: 'start', provider: 'steam' })
  if (typeof url !== 'string' || !url.startsWith('https://')) {
    throw new Error('Steam sign-in could not start.')
  }

  const result = await WebAuth.start({ url, callbackScheme: CALLBACK_SCHEME })
  if (result?.cancelled) return { cancelled: true }

  const parsed = parseLinkCallback(result?.url)
  if (!parsed || parsed.provider !== 'steam') return { error: 'error' }
  if (!parsed.ok) return { error: parsed.error }

  return awaitFirstSync(userId, 'steam', onProgress)
}

/**
 * Link Steam: Steam's sign-in opens in iOS's own sign-in sheet, the sheet
 * closes itself on the way back, then the first sync is awaited.
 *
 * Resolves
 *   { cancelled: true }       the person closed the sheet (nothing written)
 *   { error: <code> }         invalid | expired | already_linked | error
 *   { ok: true, status }      linked; status is the row's last sync_status
 *                             (ok | private | error, or what it was when the
 *                             60 s wait ended)
 * Rejects when the sheet or the start call itself fails (e.g. 'not_enabled').
 * A second call while one is running shares the same promise.
 *
 * @param {(step: 'linking' | 'syncing' | 'done') => void} [onProgress]
 */
export function connectSteam(onProgress) {
  if (connecting) return connecting
  connecting = runConnectSteam(onProgress).finally(() => {
    connecting = null
  })
  return connecting
}

// ── Xbox ─────────────────────────────────────────────────────────────────────

const XBOX_URL_PREFIX = 'https://api.xbl.io/app/auth/'

// Codes the server sends when xbox_claim fails. Each arrives as a non-2xx
// reply, so callPlatformLink throws; they come back as { error } instead.
const XBOX_CLAIM_ERRORS = new Set(['invalid', 'expired', 'already_linked', 'xbox_unavailable', 'not_enabled'])

let connectingXbox = null

async function runConnectXbox(onProgress) {
  const userId = await currentUserId()
  if (!userId) throw new Error('No active session. Please sign in first.')

  report(onProgress, 'linking')

  const { url } = await callPlatformLink({ action: 'start', provider: 'xbox' })
  if (typeof url !== 'string' || !url.startsWith(XBOX_URL_PREFIX)) {
    throw new Error('Xbox sign-in could not start.')
  }

  const result = await WebAuth.start({ url, callbackScheme: CALLBACK_SCHEME })
  if (result?.cancelled) return { cancelled: true }

  const parsed = parseLinkCallback(result?.url)
  if (!parsed || parsed.provider !== 'xbox') return { error: 'error' }
  if (!parsed.code) return { error: parsed?.error || 'error' }

  try {
    await callPlatformLink({ action: 'xbox_claim', provider: 'xbox', code: parsed.code })
  } catch (err) {
    return { error: XBOX_CLAIM_ERRORS.has(err?.message) ? err.message : 'error' }
  }

  return awaitFirstSync(userId, 'xbox', onProgress)
}

/**
 * Link Xbox: Microsoft's sign-in opens in iOS's own sign-in sheet, the sheet
 * closes itself on the way back with a one-time code, the server claims it,
 * then the first sync is awaited. The code is never logged.
 *
 * Resolves
 *   { cancelled: true }       the person closed the sheet (nothing written)
 *   { error: <code> }         invalid | expired | already_linked |
 *                             xbox_unavailable | not_enabled | error
 *   { ok: true, status }      linked; status is the row's last sync_status
 *                             (ok | private | error, or what it was when the
 *                             60 s wait ended)
 * Rejects when the sheet or the start call itself fails (e.g. 'not_enabled').
 * A second call while one is running shares the same promise.
 *
 * @param {(step: 'linking' | 'syncing' | 'done') => void} [onProgress]
 */
export function connectXbox(onProgress) {
  if (connectingXbox) return connectingXbox
  connectingXbox = runConnectXbox(onProgress).finally(() => {
    connectingXbox = null
  })
  return connectingXbox
}

/**
 * Ask for a fresh sync of a linked platform. The server skips it when the
 * last one finished under 10 minutes ago ({ ok: true, throttled: true }).
 *
 * @param {string} provider
 */
export async function refreshPlatform(provider) {
  const result = await callPlatformLink({ action: 'refresh', provider })
  emitChanged(provider)
  return result
}

// ── PlayStation ──────────────────────────────────────────────────────────────
// PSN has no sign-in sheet. The person proves the online ID is theirs by
// putting a short code in their About me, then taps Check.

// Codes the server sends for the two PSN steps. Each arrives as a non-2xx
// reply, so callPlatformLink throws; they come back as { error } instead.
const PSN_START_ERRORS = new Set(['bad_online_id', 'psn_not_found', 'already_linked', 'psn_unavailable'])
const PSN_COMPLETE_ERRORS = new Set(['expired', 'too_soon', 'code_not_found', 'already_linked', 'psn_not_found', 'psn_unavailable'])

async function callPsn(body, known) {
  try {
    return await callPlatformLink(body)
  } catch (err) {
    if (known.has(err?.message)) return { error: err.message }
    throw err
  }
}

/**
 * Step 1: ask for a code for this online ID.
 *
 * Resolves { code, expiresAt } or { error: 'bad_online_id' | 'psn_not_found' |
 * 'already_linked' | 'psn_unavailable' }. Rejects on anything else (network,
 * 'not_enabled', a server fault).
 *
 * @param {string} onlineId
 * @returns {Promise<{ code: string, expiresAt: string } | { error: string }>}
 */
export async function startPsnLink(onlineId) {
  const result = await callPsn(
    { action: 'psn_start', provider: 'psn', onlineId: String(onlineId ?? '').trim() },
    PSN_START_ERRORS,
  )
  if (result.error) return { error: result.error }
  if (typeof result.code !== 'string' || !result.code) throw new Error('PlayStation link could not start.')
  return { code: result.code, expiresAt: result.expiresAt }
}

let completingPsn = null

async function runCompletePsnLink(onProgress) {
  const userId = await currentUserId()
  if (!userId) throw new Error('No active session. Please sign in first.')

  report(onProgress, 'linking')
  const result = await callPsn({ action: 'psn_complete', provider: 'psn' }, PSN_COMPLETE_ERRORS)
  if (result.error) return { error: result.error }
  if (!result.ok) throw new Error('PlayStation link failed.')

  return awaitFirstSync(userId, 'psn', onProgress)
}

/**
 * Step 2: check the About me for the code. On success the account row exists,
 * so onProgress('syncing') fires right away (the popup can close) and the
 * first sync is awaited the same way Steam's is.
 *
 * Resolves
 *   { error: 'code_not_found' | 'too_soon' | 'expired' | 'already_linked' | ... }
 *   { ok: true, status }   linked; status is the row's last sync_status
 * Rejects on anything else. A second call while one is running shares the
 * same promise.
 *
 * @param {(step: 'linking' | 'syncing' | 'done') => void} [onProgress]
 */
export function completePsnLink(onProgress) {
  if (completingPsn) return completingPsn
  completingPsn = runCompletePsnLink(onProgress).finally(() => {
    completingPsn = null
  })
  return completingPsn
}
