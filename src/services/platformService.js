import { Capacitor } from '@capacitor/core'
import { WebAuth } from 'capacitor-web-auth'
import { supabase } from './supabase'
import { igdbRequest, coverUrlFromImageId } from './igdb'
import { parseLinkCallback, normalizeFriendCode } from '../utils/platformLink'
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
const STALE_ON_CHANGE_PREFIXES = ['plat:summary:', 'plat:unlocks:', 'plat:games:', 'plat:game-ach:']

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
  return (data || []).map((row) => ({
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
  }))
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
