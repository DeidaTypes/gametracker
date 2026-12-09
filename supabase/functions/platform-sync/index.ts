// @ts-nocheck
// supabase/functions/platform-sync/index.ts
//
// Supabase Edge Function — platform-sync
//
// Pulls linked platform accounts' games and achievements into
// platform_game_map / platform_achievement_defs / platform_titles /
// platform_unlocks. Steam, PlayStation ('psn') and Xbox ('xbox').
//
// Auth: deployed with verify_jwt=false and requires the shared
// `x-engine-secret` header matching ENGINE_SECRET (same gate as
// taste-engine). Called every 10 minutes by the scheduler and once right
// after a link or refresh by platform-link.
//
// Request  : POST { trigger, userId?, provider? }
//   userId  — run that user's queue row for `provider` (default 'steam') now,
//             whatever its next_run_at.
//   (none)  — run up to 10 due rows (next_run_at <= now), oldest first, of
//             `provider` if given, else of every provider.
// Response : 200 { ok, processed, results }
//
// Work is resumable: platform_sync_queue.state holds
//   seen    — Steam: appid -> rtime_last_played as of the last achievements read
//             PSN:   npCommunicationId -> lastUpdatedDateTime as of the last read
//             Xbox:  titleId -> "lastPlayedAt|currentGamerscore" as of the last read
//   pending — appids / npCommunicationIds / titleIds still to read, newest first
//   meta, playtime — Xbox only: what the title list said about each pending
//             title, and its minutes played, so a resumed run needs no list call
//   accountAt, accountGamerscore, titleSumAtAccount — Xbox only: when the
//             account was last read (at most weekly), its Gamerscore then, and
//             the title list's total then; Gamerscore in between is
//             accountGamerscore + (total now - titleSumAtAccount)
// so a large library spreads across runs. No new row starts after 45 s.
//
// Xbox goes through OpenXBL, which allows 150 requests an hour for the whole
// app, so one run sends at most XBOX_CALLS_PER_RUN (20) of them: the count is
// kept by _shared/xblClient.ts (reset and capped at the top of the handler).
// A daily refresh starts with the title list alone, so one where nothing
// changed costs exactly 1 call.
//
// Never writes activity_events (Pulse 'achieved' is Sprint 2).
//
// Secrets: STEAM_WEB_API_KEY, PSN_NPSSO (via _shared/psnAuth.ts), XBL_API_KEY
// (via _shared/xblClient.ts). Never log the Steam key or a Steam URL: Deno's
// fetch errors embed the request URL, which carries the key. Never log a PSN
// token or the NPSSO, or anything from OpenXBL (URLs carry xuids).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  appsToGiveUp,
  changedApps,
  orderPendingByFails,
  pickIgdbMatches,
  steamAchievementOutcome,
  steamErrorIsRateLimit,
  steamLevelFrom,
} from '../_shared/steam.js'
import {
  changedTitles,
  gradeFromType,
  igdbSearchTerm,
  isPrivacyError,
  matchPlaytime,
  pickIgdbByName,
  playedGamesRequest,
  rateToPercent,
  serviceNameFor,
  summaryToStats,
  titleTrophiesRequest,
  trophySummaryRequest,
  trophyTotals,
  userTitlesRequest,
  userTrophiesEarnedRequest,
} from '../_shared/psn.js'
import { getPsnAuth, psnFetch } from '../_shared/psnAuth.ts'
import {
  callsUsed,
  recordXblError,
  resetCalls,
  setCallLimit,
  XblBudgetExhausted,
  XblRateLimited,
  XblUnavailable,
  xblFetch,
} from '../_shared/xblClient.ts'
import {
  accountDue,
  accountPath,
  achievementsFrom,
  changedXboxTitles,
  gamerscoreFromDelta,
  legacyAchievementsPath,
  minutesFrom,
  modernAchievementsPath,
  pickIgdbForXbox,
  playtimeBatches,
  playtimeRequest,
  settingsMap,
  titleGamerscoreSum,
  titlesFrom,
  titlesPath,
  x360AchievementsPath,
  xboxSignature,
  xboxTitleCounts,
} from '../_shared/xbox.js'

// ── Config ──────────────────────────────────────────────────────────────────
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
const ENGINE_SECRET = Deno.env.get('ENGINE_SECRET') || ''
const STEAM_KEY = Deno.env.get('STEAM_WEB_API_KEY') || ''
const PROXY_URL = `${SUPABASE_URL}/functions/v1/igdb-proxy`

const STEAM_API = 'https://api.steampowered.com'
const STEAM_TIMEOUT_MS = 8000
const STEAM_RETRY_DELAY_MS = 1000
const RUN_BUDGET_MS = 45 * 1000
const DUE_BATCH = 10
const DEFS_TTL_MS = 7 * 24 * 60 * 60 * 1000
const IGDB_BATCH = 10
const UPSERT_CHUNK = 500
const SYNC_PROVIDERS = ['steam', 'psn', 'xbox']
// OpenXBL allows 150 requests an hour for the whole app. At most six
// 10-minute runs an hour x 20 calls = 120, which leaves room for the link
// actions. One run never sends more than this, whatever else happens.
const XBOX_CALLS_PER_RUN = 20

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const OK_INTERVAL_MS = 24 * HOUR
const PRIVATE_INTERVAL_MS = 24 * HOUR
const PRIVATE_FIRST_INTERVAL_MS = 1 * HOUR
const STEAM_RETRY_RUN_MS = 10 * MINUTE
const STEAM_APP_GIVE_UP = 3 // failed runs before one app is written empty and skipped
const ERROR_BACKOFF_MS = 30 * MINUTE
const ERROR_BACKOFF_MAX_MS = 6 * HOUR
const ERROR_AFTER_ATTEMPTS = 5

// IGDB rate limiting — same throttle as taste-engine (≤4 req/s).
const RATE_WINDOW_MS = 1000
const RATE_MAX = 4

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, authorization, apikey, x-engine-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const jsonHeaders = { ...corsHeaders, 'Content-Type': 'application/json' }

const iso = (ms: number) => new Date(ms).toISOString()

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

// ── IGDB throttle (copied from taste-engine) ────────────────────────────────
const rateWindow: number[] = []
async function throttle() {
  while (true) {
    const now = Date.now()
    while (rateWindow.length && now - rateWindow[0] >= RATE_WINDOW_MS) rateWindow.shift()
    if (rateWindow.length < RATE_MAX) { rateWindow.push(now); return }
    await new Promise((r) => setTimeout(r, RATE_WINDOW_MS - (now - rateWindow[0]) + 5))
  }
}

async function igdb(endpoint: string, query: string): Promise<any[]> {
  await throttle()
  const res = await fetch(PROXY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ANON_KEY}`,
      apikey: ANON_KEY,
    },
    body: JSON.stringify({ endpoint, query }),
  })
  if (!res.ok) {
    const detail = await res.text()
    throw new Error(`IGDB ${endpoint} ${res.status}: ${detail.slice(0, 200)}`)
  }
  const data = await res.json()
  return Array.isArray(data) ? data : []
}

// ── Steam Web API ───────────────────────────────────────────────────────────
class SteamError extends Error {}

/**
 * GET a Steam Web API method. Returns { status, data } for any HTTP answer
 * below 500 except 429 (callers decide what a 4xx means); retries once on
 * 429/5xx, then throws. Errors never carry the URL.
 */
async function steam(method: string, params: Record<string, string | number>) {
  const url = new URL(`${STEAM_API}/${method}/`)
  url.searchParams.set('key', STEAM_KEY)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v))

  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(STEAM_TIMEOUT_MS) })
    } catch {
      throw new SteamError(`${method}: request failed`)
    }
    if (res.status === 429 || res.status >= 500) {
      await res.body?.cancel()
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, STEAM_RETRY_DELAY_MS))
        continue
      }
      throw new SteamError(`${method}: status ${res.status}`)
    }
    let data: any = null
    try { data = await res.json() } catch { /* non-JSON body */ }
    return { status: res.status, data }
  }
  throw new SteamError(`${method}: no response`)
}

const httpsOrNull = (v: unknown) => (typeof v === 'string' && v.startsWith('https://') ? v : null)

// ── Queue bookkeeping ───────────────────────────────────────────────────────
async function setAccount(db: any, userId: string, fields: Record<string, unknown>, provider = 'steam') {
  const { error } = await db.from('platform_accounts').update(fields)
    .eq('user_id', userId).eq('provider', provider)
  if (error) console.error('[platform-sync] account update failed:', error.message)
}

async function setQueue(db: any, userId: string, fields: Record<string, unknown>, provider = 'steam') {
  const { error } = await db.from('platform_sync_queue').update(fields)
    .eq('user_id', userId).eq('provider', provider)
  if (error) console.error('[platform-sync] queue update failed:', error.message)
}

/** Headline numbers for the profile. A failure is logged and never fails a sync. */
async function setStats(db: any, userId: string, provider: string, stats: Record<string, unknown>) {
  const { error } = await db.from('platform_stats')
    .upsert({ user_id: userId, provider, stats, updated_at: new Date().toISOString() }, { onConflict: 'user_id,provider' })
  if (error) console.error('[platform-sync] stats upsert failed')
}

// The account can be disconnected (or relinked to another SteamID / PSN
// account) while a run is in flight; stop writing the moment that happens.
async function stillLinked(db: any, userId: string, externalId: string, provider = 'steam') {
  const { data, error } = await db.from('platform_credentials').select('external_id')
    .eq('user_id', userId).eq('provider', provider).maybeSingle()
  if (error) throw new Error(`credential check: ${error.message}`)
  return data?.external_id === externalId
}

// ── Achievement definitions (shared) ────────────────────────────────────────
async function refreshDefsIfStale(db: any, appid: number, achievementCount: number) {
  const gameId = String(appid)
  const { data: defs, error } = await db.from('platform_achievement_defs')
    .select('updated_at')
    .eq('provider', 'steam').eq('external_game_id', gameId)
  if (error) throw new Error(`defs read: ${error.message}`)

  const cutoff = Date.now() - DEFS_TTL_MS
  const fresh = (defs || []).length >= achievementCount &&
    (defs || []).every((d: any) => Date.parse(d.updated_at) >= cutoff)
  if (fresh) return

  const schema = await steam('ISteamUserStats/GetSchemaForGame/v2', { appid, l: 'english' })
  const list = schema.data?.game?.availableGameStats?.achievements
  if (schema.status !== 200 || !Array.isArray(list) || list.length === 0) return

  const percents = await steam('ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2', { gameid: appid })
  const percentById = new Map<string, number>()
  for (const p of percents.data?.achievementpercentages?.achievements || []) {
    const value = Number(p?.percent)
    if (typeof p?.name === 'string' && Number.isFinite(value)) {
      percentById.set(p.name, Math.min(100, Math.max(0, Math.round(value * 100) / 100)))
    }
  }

  const now = new Date().toISOString()
  const rows = list
    .filter((a: any) => typeof a?.name === 'string' && a.name)
    .map((a: any) => ({
      provider: 'steam',
      external_game_id: gameId,
      achievement_id: a.name,
      name: (typeof a.displayName === 'string' && a.displayName.trim()) || a.name,
      description: typeof a.description === 'string' && a.description.trim() ? a.description.trim() : null,
      icon_url: httpsOrNull(a.icon),
      grade: null,
      global_percent: percentById.get(a.name) ?? null,
      updated_at: now,
    }))
  for (const part of chunk(rows, UPSERT_CHUNK)) {
    const { error: upErr } = await db.from('platform_achievement_defs')
      .upsert(part, { onConflict: 'provider,external_game_id,achievement_id' })
    if (upErr) throw new Error(`defs upsert: ${upErr.message}`)
  }
}

// ── IGDB mapping ────────────────────────────────────────────────────────────
async function mapToIgdb(db: any, userId: string, appids: number[]) {
  if (appids.length === 0) return
  const ids = appids.map(String)
  const { data: mapped, error } = await db.from('platform_game_map')
    .select('external_game_id, igdb_game_id')
    .eq('provider', 'steam').in('external_game_id', ids)
  if (error) throw new Error(`map read: ${error.message}`)

  const known = new Map<string, number>()
  for (const row of mapped || []) if (row.igdb_game_id != null) known.set(row.external_game_id, Number(row.igdb_game_id))
  const unmapped = ids.filter((id) => !known.has(id))

  for (const batch of chunk(unmapped, IGDB_BATCH)) {
    let games: any[] = []
    try {
      games = await igdb('games',
        'fields id, external_games.uid, external_games.external_game_source; ' +
        `where external_games.uid = (${batch.map((id) => `"${id}"`).join(',')}); limit 50;`)
    } catch (err) {
      console.error('[platform-sync] IGDB lookup failed:', String(err))
      continue
    }
    const matches = pickIgdbMatches(batch, games)
    for (const [appid, igdbId] of Object.entries(matches)) {
      known.set(appid, igdbId)
      const { error: mapErr } = await db.from('platform_game_map')
        .update({ igdb_game_id: igdbId, updated_at: new Date().toISOString() })
        .eq('provider', 'steam').eq('external_game_id', appid)
      if (mapErr) console.error('[platform-sync] map update failed:', mapErr.message)
    }
  }

  for (const [appid, igdbId] of known) {
    if (!ids.includes(appid)) continue
    const { error: titleErr } = await db.from('platform_titles')
      .update({ igdb_game_id: igdbId })
      .eq('user_id', userId).eq('provider', 'steam').eq('external_game_id', appid)
      .is('igdb_game_id', null)
    if (titleErr) console.error('[platform-sync] title igdb update failed:', titleErr.message)
  }
}

// ── One Steam user ──────────────────────────────────────────────────────────
async function markPrivate(db: any, userId: string, state: any, provider = 'steam') {
  // A never-synced account was probably just linked and may be about to go
  // public: look again in an hour. One that synced before waits a day.
  const { data: account, error } = await db.from('platform_accounts').select('last_synced_at')
    .eq('user_id', userId).eq('provider', provider).maybeSingle()
  const neverSynced = !error && !account?.last_synced_at
  const wait = neverSynced ? PRIVATE_FIRST_INTERVAL_MS : PRIVATE_INTERVAL_MS
  await setAccount(db, userId, { sync_status: 'private' }, provider)
  await setQueue(db, userId, { state, next_run_at: iso(Date.now() + wait), attempts: 0 }, provider)
  return 'private'
}

async function syncSteamUser(db: any, row: any, deadline: number): Promise<string> {
  const userId = row.user_id
  const state = row.state && typeof row.state === 'object' ? { ...row.state } : {}
  const seen: Record<string, number> = state.seen && typeof state.seen === 'object' ? { ...state.seen } : {}
  state.seen = seen

  const { data: cred, error: credErr } = await db.from('platform_credentials').select('external_id')
    .eq('user_id', userId).eq('provider', 'steam').maybeSingle()
  if (credErr) throw new Error(`credential read: ${credErr.message}`)
  if (!cred?.external_id) {
    // Disconnected: nothing left to sync for this row.
    await db.from('platform_sync_queue').delete().eq('user_id', userId).eq('provider', 'steam')
    return 'unlinked'
  }
  const steamId = cred.external_id

  try {
    const summary = await steam('ISteamUser/GetPlayerSummaries/v2', { steamids: steamId })
    const player = summary.data?.response?.players?.[0]
    if (summary.status !== 200 || !player) throw new Error(`player summary: status ${summary.status}`)

    const profile: Record<string, unknown> = {}
    if (typeof player.personaname === 'string' && player.personaname.trim()) {
      profile.handle = player.personaname.trim().slice(0, 64)
    }
    const avatar = httpsOrNull(player.avatarfull)
    if (avatar) profile.avatar_url = avatar
    if (Number(player.communityvisibilitystate) !== 3) {
      if (Object.keys(profile).length) await setAccount(db, userId, profile)
      return await markPrivate(db, userId, state)
    }
    await setAccount(db, userId, { ...profile, sync_status: 'syncing' })

    const owned = await steam('IPlayerService/GetOwnedGames/v1', {
      steamid: steamId,
      include_appinfo: 1,
      include_played_free_games: 1,
    })
    if (owned.status !== 200) throw new Error(`owned games: status ${owned.status}`)
    const games: any[] = Array.isArray(owned.data?.response?.games) ? owned.data.response.games : []
    if (games.length === 0) return await markPrivate(db, userId, state)
    const byApp = new Map<number, any>(games.map((g) => [Number(g.appid), g]))

    // A new pass (nothing pending from the last run) refreshes titles first.
    const resuming = Array.isArray(state.pending) && state.pending.length > 0
    if (!resuming) {
      const now = new Date().toISOString()
      const titleRows = games
        .filter((g) => Number(g.playtime_forever) > 0 && typeof g.name === 'string' && g.name.trim())
        .map((g) => ({ provider: 'steam', external_game_id: String(g.appid), title: g.name.trim(), updated_at: now }))
      for (const part of chunk(titleRows, UPSERT_CHUNK)) {
        const { error } = await db.from('platform_game_map').upsert(part, { onConflict: 'provider,external_game_id' })
        if (error) throw new Error(`map upsert: ${error.message}`)
      }

      // Headline numbers. The level is optional: any failure just omits it.
      const stats: Record<string, unknown> = { games_owned: games.length }
      try {
        const levelRes = await steam('IPlayerService/GetSteamLevel/v1', { steamid: steamId })
        const level = levelRes.status === 200 ? steamLevelFrom(levelRes.data) : null
        if (level !== null) stats.level = level
      } catch {
        // Level omitted.
      }
      await setStats(db, userId, 'steam', stats)
    }

    // Apps already processed have seen[appid] updated, so this is exactly
    // what is left of the stored pending list plus anything played since.
    // Games Steam never failed on go first, so a stuck game cannot keep
    // the front of the line.
    // appid -> runs Steam failed to answer for that one app (kept in state).
    const appFails: Record<string, number> = state.appFails && typeof state.appFails === 'object' ? { ...state.appFails } : {}
    state.appFails = appFails
    const pending = orderPendingByFails(changedApps(games, seen), appFails)
    state.pending = pending

    const igdbByApp = new Map<string, number>()
    if (pending.length) {
      for (const part of chunk(pending.map(String), UPSERT_CHUNK)) {
        const { data, error } = await db.from('platform_game_map').select('external_game_id, igdb_game_id')
          .eq('provider', 'steam').in('external_game_id', part)
        if (error) throw new Error(`map read: ${error.message}`)
        for (const r of data || []) if (r.igdb_game_id != null) igdbByApp.set(r.external_game_id, Number(r.igdb_game_id))
      }
    }

    const processed: number[] = []
    let retryLater = false
    const failedThisRun: number[] = []
    let failedInARow = 0
    while (state.pending.length && Date.now() < deadline) {
      const appid = state.pending[0]
      const game = byApp.get(appid)
      if (!(await stillLinked(db, userId, steamId))) return 'unlinked'

      // One app's answer never says more than that app, except Steam's own
      // "Profile is not public". No response at all counts as retry.
      let ach: { status: number; data: any } | null = null
      let thrown: SteamError | null = null
      try {
        ach = await steam('ISteamUserStats/GetPlayerAchievements/v1', { steamid: steamId, appid, l: 'english' })
      } catch (err) {
        if (!(err instanceof SteamError)) throw err
        thrown = err
      }
      if (thrown && !steamErrorIsRateLimit(thrown.message)) {
        // Steam would not answer for this one app (timeout, network, 5xx).
        // Set it aside for this run so it cannot block the others. Three in a
        // row with nothing saved this run mean Steam itself is probably down:
        // use the retry path, and do not hold those misses against the apps.
        if (failedInARow >= 2 && processed.length === 0) {
          console.error('[platform-sync] steam: 3 apps failed in a row, will retry')
          for (const failed of failedThisRun) {
            const left = (Number(appFails[String(failed)]) || 0) - 1
            if (left > 0) appFails[String(failed)] = left
            else delete appFails[String(failed)]
          }
          failedThisRun.length = 0
          retryLater = true
          break
        }
        failedInARow++
        const fails = (Number(appFails[String(appid)]) || 0) + 1
        appFails[String(appid)] = fails
        console.error(`[platform-sync] steam app ${appid} failed (${fails}/${STEAM_APP_GIVE_UP}): ${thrown.message}`)
        state.pending.shift()
        failedThisRun.push(appid)
        continue
      }
      failedInARow = 0
      let outcome = steamAchievementOutcome(ach?.status, ach?.data)
      if (outcome === 'retry') {
        console.error('[platform-sync] steam app', appid, 'will retry: status', ach?.status ?? 'none')
        retryLater = true
        break
      }
      if (outcome === 'private') {
        // GetOwnedGames already showed a public library, so this only stops
        // the sync when nothing has been saved yet and this is the first app.
        const { count, error: countErr } = await db.from('platform_titles')
          .select('external_game_id', { count: 'exact', head: true })
          .eq('user_id', userId).eq('provider', 'steam')
        if (countErr) throw new Error(`title count: ${countErr.message}`)
        if (processed.length === 0 && !count) return await markPrivate(db, userId, state)
        outcome = 'none'
      }
      if (outcome === 'none') {
        const errText = String(ach?.data?.playerstats?.error || '').slice(0, 200)
        console.log(`[platform-sync] steam app ${appid} skipped: status ${ach?.status} ${errText}`.trimEnd())
      }
      const list = outcome === 'ok' ? ach!.data.playerstats.achievements : []

      const unlocks = list
        .filter((a: any) => Number(a?.achieved) === 1 && Number(a?.unlocktime) > 0 && typeof a?.apiname === 'string')
        .map((a: any) => ({
          user_id: userId,
          provider: 'steam',
          external_game_id: String(appid),
          achievement_id: a.apiname,
          unlocked_at: iso(Number(a.unlocktime) * 1000),
        }))

      if (list.length > 0) await refreshDefsIfStale(db, appid, list.length)

      const lastPlayed = Number(game?.rtime_last_played) || 0
      const titleRow: Record<string, unknown> = {
        user_id: userId,
        provider: 'steam',
        external_game_id: String(appid),
        unlocked: unlocks.length,
        total: list.length,
        playtime_minutes: Math.max(0, Math.round(Number(game?.playtime_forever) || 0)),
        last_played_at: lastPlayed > 0 ? iso(lastPlayed * 1000) : null,
        updated_at: new Date().toISOString(),
      }
      const igdbId = igdbByApp.get(String(appid))
      if (igdbId != null) titleRow.igdb_game_id = igdbId
      const { error: titleErr } = await db.from('platform_titles')
        .upsert(titleRow, { onConflict: 'user_id,provider,external_game_id' })
      if (titleErr) throw new Error(`title upsert: ${titleErr.message}`)

      for (const part of chunk(unlocks, UPSERT_CHUNK)) {
        const { error } = await db.from('platform_unlocks')
          .upsert(part, { onConflict: 'user_id,provider,external_game_id,achievement_id' })
        if (error) throw new Error(`unlocks upsert: ${error.message}`)
      }

      seen[String(appid)] = lastPlayed
      delete appFails[String(appid)]
      state.pending.shift()
      processed.push(appid)
    }

    // An app that failed 3 runs while Steam has answered for this account
    // (in this run or before) is the problem, not Steam: write it empty and
    // move on. It comes back when it is next played, because its last played
    // time moves.
    let savedBefore = 0
    if (failedThisRun.length) {
      const { count, error: countErr } = await db.from('platform_titles')
        .select('external_game_id', { count: 'exact', head: true })
        .eq('user_id', userId).eq('provider', 'steam')
      if (countErr) throw new Error(`title count: ${countErr.message}`)
      savedBefore = count || 0
    }
    for (const appid of appsToGiveUp(failedThisRun, appFails, processed.length, savedBefore, STEAM_APP_GIVE_UP)) {
      const game = byApp.get(appid)
      const lastPlayed = Number(game?.rtime_last_played) || 0
      const titleRow: Record<string, unknown> = {
        user_id: userId,
        provider: 'steam',
        external_game_id: String(appid),
        unlocked: 0,
        total: 0,
        playtime_minutes: Math.max(0, Math.round(Number(game?.playtime_forever) || 0)),
        last_played_at: lastPlayed > 0 ? iso(lastPlayed * 1000) : null,
        updated_at: new Date().toISOString(),
      }
      const igdbId = igdbByApp.get(String(appid))
      if (igdbId != null) titleRow.igdb_game_id = igdbId
      const { error: titleErr } = await db.from('platform_titles')
        .upsert(titleRow, { onConflict: 'user_id,provider,external_game_id' })
      if (titleErr) throw new Error(`title upsert: ${titleErr.message}`)
      seen[String(appid)] = lastPlayed
      delete appFails[String(appid)]
      processed.push(appid)
      console.error(`[platform-sync] steam app ${appid} gave up after ${STEAM_APP_GIVE_UP} tries`)
    }

    if (processed.length && (await stillLinked(db, userId, steamId))) {
      await mapToIgdb(db, userId, processed.filter((id) => !igdbByApp.has(String(id))))
    }

    if (retryLater) {
      // Not an error unless it keeps happening: attempts counts runs in a row
      // that made no progress. Status goes back to what it was before this run.
      const attempts = processed.length ? 0 : (Number(row.attempts) || 0) + 1
      const { data: account } = await db.from('platform_accounts').select('last_synced_at')
        .eq('user_id', userId).eq('provider', 'steam').maybeSingle()
      const status = attempts >= ERROR_AFTER_ATTEMPTS ? 'error' : (account?.last_synced_at ? 'ok' : 'pending')
      await setAccount(db, userId, { sync_status: status })
      await setQueue(db, userId, { state, attempts, next_run_at: iso(Date.now() + STEAM_RETRY_RUN_MS) })
      return 'retry'
    }

    if (state.pending.length === 0) {
      const now = Date.now()
      await setAccount(db, userId, { sync_status: 'ok', last_synced_at: iso(now) })
      // An app Steam would not answer for is still unseen: look again soon
      // instead of waiting a day.
      const stillUnseen = failedThisRun.some((appid) => seen[String(appid)] == null)
      await setQueue(db, userId, {
        state,
        next_run_at: iso(now + (stillUnseen ? STEAM_RETRY_RUN_MS : OK_INTERVAL_MS)),
        attempts: 0,
      })
      return 'ok'
    }
    await setQueue(db, userId, { state, next_run_at: iso(Date.now()), attempts: 0 })
    return 'continuing'
  } catch (err) {
    const attempts = (Number(row.attempts) || 0) + 1
    const message = err instanceof Error ? err.message : String(err)
    console.error('[platform-sync] user sync failed:', message.replace(/https?:\/\/\S+/g, '[url]'))
    const { data: account } = await db.from('platform_accounts').select('last_synced_at')
      .eq('user_id', userId).eq('provider', 'steam').maybeSingle()
    const status = attempts >= ERROR_AFTER_ATTEMPTS ? 'error' : (account?.last_synced_at ? 'ok' : 'pending')
    await setAccount(db, userId, { sync_status: status })
    await setQueue(db, userId, {
      state,
      attempts,
      next_run_at: iso(Date.now() + Math.min(ERROR_BACKOFF_MS * attempts, ERROR_BACKOFF_MAX_MS)),
    })
    return 'error'
  }
}

// ── PlayStation ─────────────────────────────────────────────────────────────
const PSN_UNAVAILABLE_RETRY_MS = 6 * HOUR
const PSN_TITLES_PAGE = 800
const PSN_MAX_PAGES = 20
const PSN_PLAYED_LIMIT = 200
const PSN_PLAYED_PAGES = 10

/** Every trophy title on the account, all pages; null when the list is private. */
async function psnAllTitles(psn: any, accountId: string): Promise<any[] | null> {
  const titles: any[] = []
  let offset = 0
  for (let page = 0; page < PSN_MAX_PAGES; page++) {
    const res = await psnFetch(psn, userTitlesRequest(accountId, { limit: PSN_TITLES_PAGE, offset }))
    if (isPrivacyError(res.status, res.data)) return null
    const list = res.data?.trophyTitles
    if (res.status !== 200 || !Array.isArray(list)) throw new Error(`trophy titles: status ${res.status}`)
    titles.push(...list)
    const next = Number(res.data?.nextOffset)
    if (list.length === 0 || !Number.isInteger(next) || next <= offset) break
    offset = next
  }
  return titles
}

/**
 * Played PS4 / PS5 games, newest first, up to PSN_PLAYED_PAGES pages. Any
 * failure (non-200, privacy error, network) means no playtime: [] and never a
 * throw, never a privacy flag.
 */
async function psnPlayedGames(psn: any, accountId: string): Promise<any[]> {
  const played: any[] = []
  let offset = 0
  try {
    for (let page = 0; page < PSN_PLAYED_PAGES; page++) {
      const res = await psnFetch(psn, playedGamesRequest(accountId, { limit: PSN_PLAYED_LIMIT, offset }))
      const list = res.data?.titles
      if (isPrivacyError(res.status, res.data) || res.status !== 200 || !Array.isArray(list)) return []
      if (list.length === 0) break
      played.push(...list)
      const next = Number(res.data?.nextOffset)
      if (!Number.isInteger(next) || next <= offset) break
      offset = next
    }
  } catch {
    return []
  }
  return played
}

/**
 * Every trophy from a getTitleTrophies / getUserTrophiesEarnedForTitle style
 * request, all pages. 'private' for a privacy error, 'missing' for 404 (the
 * title is not on the account any more).
 */
async function psnTrophyList(psn: any, build: (offset?: number) => any) {
  const trophies: any[] = []
  let offset: number | undefined
  for (let page = 0; page < PSN_MAX_PAGES; page++) {
    const res = await psnFetch(psn, build(offset))
    if (isPrivacyError(res.status, res.data)) return { status: 'private', trophies }
    if (res.status === 404) return { status: 'missing', trophies }
    const list = res.data?.trophies
    if (res.status !== 200 || !Array.isArray(list)) throw new Error(`trophies: status ${res.status}`)
    trophies.push(...list)
    const next = Number(res.data?.nextOffset)
    if (list.length === 0 || !Number.isInteger(next) || next <= (offset ?? 0)) break
    offset = next
  }
  return { status: 'ok', trophies }
}

/**
 * The title's trophy definitions as full rows (achievement_id -> row),
 * re-read from PSN when missing, short of `total`, or older than 7 days.
 */
async function psnDefs(db: any, psn: any, gameId: string, npServiceName: string, total: number) {
  const { data: existing, error } = await db.from('platform_achievement_defs')
    .select('achievement_id, name, description, icon_url, grade, global_percent, updated_at')
    .eq('provider', 'psn').eq('external_game_id', gameId)
  if (error) throw new Error(`defs read: ${error.message}`)
  const defs = new Map<string, any>()
  for (const d of existing || []) defs.set(d.achievement_id, d)

  const cutoff = Date.now() - DEFS_TTL_MS
  const fresh = defs.size > 0 && defs.size >= total &&
    [...defs.values()].every((d) => Date.parse(d.updated_at) >= cutoff)
  if (fresh) return defs

  const list = await psnTrophyList(psn, (offset) => titleTrophiesRequest(gameId, { npServiceName, offset }))
  if (list.status !== 'ok' || list.trophies.length === 0) return defs

  const now = new Date().toISOString()
  const rows = list.trophies
    .filter((t: any) => Number.isInteger(Number(t?.trophyId)) && typeof t?.trophyName === 'string' && t.trophyName.trim())
    .map((t: any) => {
      const achievementId = String(t.trophyId)
      return {
        provider: 'psn',
        external_game_id: gameId,
        achievement_id: achievementId,
        name: t.trophyName.trim(),
        description: typeof t.trophyDetail === 'string' && t.trophyDetail.trim() ? t.trophyDetail.trim() : null,
        icon_url: httpsOrNull(t.trophyIconUrl),
        grade: gradeFromType(t.trophyType),
        global_percent: defs.get(achievementId)?.global_percent ?? null,
        updated_at: now,
      }
    })
  for (const part of chunk(rows, UPSERT_CHUNK)) {
    const { error: upErr } = await db.from('platform_achievement_defs')
      .upsert(part, { onConflict: 'provider,external_game_id,achievement_id' })
    if (upErr) throw new Error(`defs upsert: ${upErr.message}`)
  }
  for (const r of rows) defs.set(r.achievement_id, r)
  return defs
}

/** One IGDB search per title; only an unambiguous PlayStation match is kept. */
async function mapPsnToIgdb(db: any, userId: string, ids: string[], nameById: Map<string, string>) {
  for (const id of ids) {
    const name = nameById.get(id) || ''
    const term = igdbSearchTerm(name)
    if (!term) continue
    let games: any[] = []
    try {
      games = await igdb('games', `search "${term}"; fields id, name, alternative_names.name, platforms; limit 10;`)
    } catch (err) {
      console.error('[platform-sync] IGDB lookup failed:', String(err))
      continue
    }
    const igdbId = pickIgdbByName(name, games)
    if (igdbId == null) continue
    const { error: mapErr } = await db.from('platform_game_map')
      .update({ igdb_game_id: igdbId, updated_at: new Date().toISOString() })
      .eq('provider', 'psn').eq('external_game_id', id)
    if (mapErr) console.error('[platform-sync] map update failed:', mapErr.message)
    const { error: titleErr } = await db.from('platform_titles')
      .update({ igdb_game_id: igdbId })
      .eq('user_id', userId).eq('provider', 'psn').eq('external_game_id', id)
      .is('igdb_game_id', null)
    if (titleErr) console.error('[platform-sync] title igdb update failed:', titleErr.message)
  }
}

async function syncPsnUser(db: any, row: any, deadline: number): Promise<string> {
  const userId = row.user_id
  const state = row.state && typeof row.state === 'object' ? { ...row.state } : {}
  const seen: Record<string, string> = state.seen && typeof state.seen === 'object' ? { ...state.seen } : {}
  state.seen = seen

  const { data: cred, error: credErr } = await db.from('platform_credentials').select('external_id')
    .eq('user_id', userId).eq('provider', 'psn').maybeSingle()
  if (credErr) throw new Error(`credential read: ${credErr.message}`)
  if (!cred?.external_id) {
    await db.from('platform_sync_queue').delete().eq('user_id', userId).eq('provider', 'psn')
    return 'unlinked'
  }
  const accountId = cred.external_id

  // Checkpoint's own PSN session is down (e.g. the NPSSO expired): not this
  // user's fault, so leave sync_status alone and try again later.
  const psn = await getPsnAuth(db)
  if (!psn) {
    await setQueue(db, userId, { next_run_at: iso(Date.now() + PSN_UNAVAILABLE_RETRY_MS) }, 'psn')
    return 'psn_unavailable'
  }

  try {
    const titles = await psnAllTitles(psn, accountId)
    if (titles === null) return await markPrivate(db, userId, state, 'psn')
    await setAccount(db, userId, { sync_status: 'syncing' }, 'psn')

    const byId = new Map<string, any>()
    for (const t of titles) if (typeof t?.npCommunicationId === 'string') byId.set(t.npCommunicationId, t)

    // A new pass (nothing pending from the last run) also refreshes the
    // headline numbers and playtime; a resumed pass keeps state.playtime.
    const resuming = Array.isArray(state.pending) && state.pending.length > 0
    if (!resuming) {
      try {
        const summary = await psnFetch(psn, trophySummaryRequest(accountId))
        const stats = summary.status === 200 ? summaryToStats(summary.data) : null
        if (stats) await setStats(db, userId, 'psn', { ...stats, titles: titles.length })
      } catch {
        // Stats skipped.
      }

      const matches = matchPlaytime(await psnPlayedGames(psn, accountId), titles)
      const playtime: Record<string, [number, string | null]> = {}
      for (const m of matches) playtime[m.id] = [m.minutes, m.last_played_at]
      state.playtime = playtime
      if (matches.length) {
        const { error: playErr } = await db.rpc('platform_apply_playtime', { p_user: userId, p_provider: 'psn', p_rows: matches })
        if (playErr) console.error('[platform-sync] playtime apply failed')
      }
    }

    // Titles already processed have seen[id] updated, so this is exactly
    // what is left of the stored pending list plus anything updated since.
    state.pending = changedTitles(titles, seen)

    const igdbById = new Map<string, number>()
    for (const part of chunk(state.pending, UPSERT_CHUNK)) {
      const { data, error } = await db.from('platform_game_map').select('external_game_id, igdb_game_id')
        .eq('provider', 'psn').in('external_game_id', part)
      if (error) throw new Error(`map read: ${error.message}`)
      for (const r of data || []) if (r.igdb_game_id != null) igdbById.set(r.external_game_id, Number(r.igdb_game_id))
    }

    const processed: string[] = []
    const nameById = new Map<string, string>()
    while (state.pending.length && Date.now() < deadline) {
      const id = state.pending[0]
      const title = byId.get(id)
      if (!(await stillLinked(db, userId, accountId, 'psn'))) return 'unlinked'

      const npServiceName = serviceNameFor(title)
      const { total, unlocked } = trophyTotals(title?.definedTrophies, title?.earnedTrophies)
      const name = typeof title?.trophyTitleName === 'string' ? title.trophyTitleName.trim() : ''
      if (name) {
        nameById.set(id, name)
        const { error: mapErr } = await db.from('platform_game_map').upsert(
          { provider: 'psn', external_game_id: id, title: name, updated_at: new Date().toISOString() },
          { onConflict: 'provider,external_game_id' },
        )
        if (mapErr) throw new Error(`map upsert: ${mapErr.message}`)
      }

      const defs = await psnDefs(db, psn, id, npServiceName, total)

      const earned = await psnTrophyList(psn, (offset) => userTrophiesEarnedRequest(accountId, id, { npServiceName, offset }))
      if (earned.status === 'private') return await markPrivate(db, userId, state, 'psn')

      const rateChanged: any[] = []
      for (const t of earned.trophies) {
        const def = defs.get(String(t?.trophyId))
        const percent = rateToPercent(t?.trophyEarnedRate)
        if (!def || percent == null || Number(def.global_percent) === percent) continue
        def.global_percent = percent
        rateChanged.push({
          provider: 'psn',
          external_game_id: id,
          achievement_id: def.achievement_id,
          name: def.name,
          description: def.description,
          icon_url: def.icon_url,
          grade: def.grade,
          global_percent: percent,
          updated_at: def.updated_at,
        })
      }
      for (const part of chunk(rateChanged, UPSERT_CHUNK)) {
        const { error } = await db.from('platform_achievement_defs')
          .upsert(part, { onConflict: 'provider,external_game_id,achievement_id' })
        if (error) throw new Error(`defs rate upsert: ${error.message}`)
      }

      const unlocks = earned.trophies
        .filter((t: any) => t?.earned === true && Number.isInteger(Number(t?.trophyId)) && Number.isFinite(Date.parse(t?.earnedDateTime)))
        .map((t: any) => ({
          user_id: userId,
          provider: 'psn',
          external_game_id: id,
          achievement_id: String(t.trophyId),
          unlocked_at: iso(Date.parse(t.earnedDateTime)),
        }))

      const lastUpdated = Date.parse(title?.lastUpdatedDateTime)
      const p = state.playtime?.[id]
      const playedAt = p && typeof p[1] === 'string' && Number.isFinite(Date.parse(p[1])) ? p[1] : null
      const titleRow: Record<string, unknown> = {
        user_id: userId,
        provider: 'psn',
        external_game_id: id,
        unlocked,
        total,
        playtime_minutes: p ? p[0] : null,
        last_played_at: playedAt || (Number.isFinite(lastUpdated) ? iso(lastUpdated) : null),
        updated_at: new Date().toISOString(),
      }
      const igdbId = igdbById.get(id)
      if (igdbId != null) titleRow.igdb_game_id = igdbId
      const { error: titleErr } = await db.from('platform_titles')
        .upsert(titleRow, { onConflict: 'user_id,provider,external_game_id' })
      if (titleErr) throw new Error(`title upsert: ${titleErr.message}`)

      for (const part of chunk(unlocks, UPSERT_CHUNK)) {
        const { error } = await db.from('platform_unlocks')
          .upsert(part, { onConflict: 'user_id,provider,external_game_id,achievement_id' })
        if (error) throw new Error(`unlocks upsert: ${error.message}`)
      }

      seen[id] = typeof title?.lastUpdatedDateTime === 'string' ? title.lastUpdatedDateTime : ''
      state.pending.shift()
      processed.push(id)
    }

    if (processed.length && (await stillLinked(db, userId, accountId, 'psn'))) {
      await mapPsnToIgdb(db, userId, processed.filter((id) => !igdbById.has(id)), nameById)
    }

    if (state.pending.length === 0) {
      const now = Date.now()
      await setAccount(db, userId, { sync_status: 'ok', last_synced_at: iso(now) }, 'psn')
      await setQueue(db, userId, { state, next_run_at: iso(now + OK_INTERVAL_MS), attempts: 0 }, 'psn')
      return 'ok'
    }
    await setQueue(db, userId, { state, next_run_at: iso(Date.now()), attempts: 0 }, 'psn')
    return 'continuing'
  } catch (err) {
    const attempts = (Number(row.attempts) || 0) + 1
    const message = err instanceof Error ? err.message : String(err)
    console.error('[platform-sync] psn user sync failed:', message.replace(/https?:\/\/\S+/g, '[url]'))
    const { data: account } = await db.from('platform_accounts').select('last_synced_at')
      .eq('user_id', userId).eq('provider', 'psn').maybeSingle()
    const status = attempts >= ERROR_AFTER_ATTEMPTS ? 'error' : (account?.last_synced_at ? 'ok' : 'pending')
    await setAccount(db, userId, { sync_status: status }, 'psn')
    await setQueue(db, userId, {
      state,
      attempts,
      next_run_at: iso(Date.now() + Math.min(ERROR_BACKOFF_MS * attempts, ERROR_BACKOFF_MAX_MS)),
    }, 'psn')
    return 'error'
  }
}

// ── Xbox ────────────────────────────────────────────────────────────────────
const XBOX_UNAVAILABLE_RETRY_MS = 6 * HOUR
const XBOX_RATE_LIMITED_RETRY_MS = 15 * MINUTE
// Errors that must stop the whole Xbox run, not just one optional read.
const isXblStop = (err: unknown) =>
  err instanceof XblRateLimited || err instanceof XblUnavailable || err instanceof XblBudgetExhausted

/** One IGDB search per title; only an unambiguous Xbox / PC match is kept. */
async function mapXboxToIgdb(db: any, userId: string, ids: string[], nameById: Map<string, string>) {
  for (const id of ids) {
    const name = nameById.get(id) || ''
    const term = igdbSearchTerm(name)
    if (!term) continue
    let games: any[] = []
    try {
      games = await igdb('games', `search "${term}"; fields id, name, alternative_names.name, platforms; limit 10;`)
    } catch (err) {
      console.error('[platform-sync] IGDB lookup failed:', String(err))
      continue
    }
    const igdbId = pickIgdbForXbox(name, games)
    if (igdbId == null) continue
    const { error: mapErr } = await db.from('platform_game_map')
      .update({ igdb_game_id: igdbId, updated_at: new Date().toISOString() })
      .eq('provider', 'xbox').eq('external_game_id', id)
    if (mapErr) console.error('[platform-sync] map update failed:', mapErr.message)
    const { error: titleErr } = await db.from('platform_titles')
      .update({ igdb_game_id: igdbId })
      .eq('user_id', userId).eq('provider', 'xbox').eq('external_game_id', id)
      .is('igdb_game_id', null)
    if (titleErr) console.error('[platform-sync] title igdb update failed:', titleErr.message)
  }
}

/** An upstream code other than 200 (or 404: the title is gone) is an error. 403 is handled by the caller. */
function xboxReadOk(res: { code: number }, what: string) {
  if (res.code !== 200 && res.code !== 404) throw new Error(`${what}: status ${res.code}`)
}

async function syncXboxUser(db: any, row: any, deadline: number, run: { halted: boolean }): Promise<string> {
  const userId = row.user_id
  const state = row.state && typeof row.state === 'object' ? { ...row.state } : {}
  const seen: Record<string, string> = state.seen && typeof state.seen === 'object' ? { ...state.seen } : {}
  state.seen = seen

  const { data: cred, error: credErr } = await db.from('platform_credentials').select('external_id')
    .eq('user_id', userId).eq('provider', 'xbox').maybeSingle()
  if (credErr) throw new Error(`credential read: ${credErr.message}`)
  if (!cred?.external_id) {
    await db.from('platform_sync_queue').delete().eq('user_id', userId).eq('provider', 'xbox')
    return 'unlinked'
  }
  const xuid = cred.external_id

  // OpenXBL answered 429 earlier in this run: no more Xbox calls until later.
  if (run.halted) {
    await setQueue(db, userId, { next_run_at: iso(Date.now() + XBOX_RATE_LIMITED_RETRY_MS) }, 'xbox')
    return 'rate_limited'
  }
  // This run's OpenXBL budget is spent: pick up again on the next run.
  if (callsUsed() >= XBOX_CALLS_PER_RUN) {
    await setQueue(db, userId, { next_run_at: iso(Date.now()) }, 'xbox')
    return 'continuing'
  }

  try {
    // A new pass (nothing pending from the last run) starts with the title
    // list alone; a resumed pass keeps state.meta / playtime and makes no list
    // call. A pass where nothing changed costs exactly that one call.
    const resuming = Array.isArray(state.pending) && state.pending.length > 0
    if (!resuming) {
      const list = await xblFetch(titlesPath(xuid))
      if (list.code === 403) return await markPrivate(db, userId, state, 'xbox')
      if (list.code !== 200 || !Array.isArray(list.content?.titles)) throw new Error(`title list: status ${list.code}`)
      const titles = titlesFrom(list.content)

      // Only titles with something earned are read (one call each); the rest
      // have no achievements to show.
      const active = titles.filter((t: any) => t.currentAchievements > 0)
      const byId = new Map<string, any>(active.map((t: any) => [t.id, t]))
      const changed = changedXboxTitles(active, seen)

      // What else this pass will send, now that the list says what changed:
      // the account when it is due, and one /player/stats POST per 25 changed
      // modern titles (at most four POSTs).
      const baselineOk = gamerscoreFromDelta(state.accountGamerscore, state.titleSumAtAccount, titles) !== null
      const accountIsDue = accountDue(state.accountAt) || !baselineOk
      const batches = playtimeBatches(changed.filter((id: string) => !byId.get(id).legacy))
      if (XBOX_CALLS_PER_RUN - callsUsed() < (accountIsDue ? 1 : 0) + batches.length) {
        await setQueue(db, userId, { next_run_at: iso(Date.now()) }, 'xbox')
        return 'continuing'
      }

      // The profile and the Gamerscore baseline: at most weekly. Between reads,
      // Gamerscore = the account's Gamerscore + what the title list gained.
      const profile: Record<string, unknown> = {}
      if (accountIsDue) {
        const account = await xblFetch(accountPath(xuid))
        if (account.code !== 200) throw new Error(`account: status ${account.code}`)
        const settings = settingsMap(account.content)
        if (settings.Gamertag?.trim()) profile.handle = settings.Gamertag.trim().slice(0, 64)
        const avatar = httpsOrNull(settings.GameDisplayPicRaw)
        if (avatar) profile.avatar_url = avatar
        if (/^\d{1,9}$/.test(settings.Gamerscore || '')) {
          state.accountAt = new Date().toISOString()
          state.accountGamerscore = Number(settings.Gamerscore)
          state.titleSumAtAccount = titleGamerscoreSum(titles)
        }
      }
      const syncing = changed.length > 0 ? { sync_status: 'syncing' } : {}
      if (Object.keys(profile).length || changed.length) await setAccount(db, userId, { ...profile, ...syncing }, 'xbox')

      const now = new Date().toISOString()
      const mapRows = active.map((t: any) => ({ provider: 'xbox', external_game_id: t.id, title: t.name, updated_at: now }))
      for (const part of chunk(mapRows, UPSERT_CHUNK)) {
        const { error } = await db.from('platform_game_map').upsert(part, { onConflict: 'provider,external_game_id' })
        if (error) throw new Error(`map upsert: ${error.message}`)
      }

      // The Games count: the titles that are synced, so it matches the Games list.
      const stats: Record<string, unknown> = { titles: active.length }
      const gamerscore = gamerscoreFromDelta(state.accountGamerscore, state.titleSumAtAccount, titles)
      if (gamerscore !== null) stats.gamerscore = gamerscore
      await setStats(db, userId, 'xbox', stats)

      state.pending = changed
      const meta: Record<string, unknown[]> = {}
      for (const id of changed) {
        const t = byId.get(id)
        meta[id] = [t.lastPlayedAt, t.currentGamerscore, t.legacy ? 1 : 0, t.currentAchievements, t.totalAchievements]
      }
      state.meta = meta

      // Playtime for the changed modern titles. A failed POST just means no
      // playtime for its titles; only a stop-the-run error propagates.
      const playtime: Record<string, number> = {}
      for (const batch of batches) {
        const request = playtimeRequest(xuid, batch)
        if (!request) continue
        try {
          const res = await xblFetch(request.path, { method: request.method, body: request.body })
          if (res.code === 200) for (const [id, minutes] of minutesFrom(res.content)) playtime[id] = minutes
        } catch (err) {
          if (isXblStop(err)) throw err
        }
      }
      state.playtime = playtime
    }

    // Names and known IGDB ids for what is pending.
    const igdbById = new Map<string, number>()
    const nameById = new Map<string, string>()
    for (const part of chunk(state.pending.map(String), UPSERT_CHUNK)) {
      const { data, error } = await db.from('platform_game_map').select('external_game_id, title, igdb_game_id')
        .eq('provider', 'xbox').in('external_game_id', part)
      if (error) throw new Error(`map read: ${error.message}`)
      for (const r of data || []) {
        if (typeof r.title === 'string' && r.title) nameById.set(r.external_game_id, r.title)
        if (r.igdb_game_id != null) igdbById.set(r.external_game_id, Number(r.igdb_game_id))
      }
    }

    const processed: string[] = []
    while (state.pending.length && Date.now() < deadline) {
      const id = state.pending[0]
      const meta = state.meta?.[id]
      if (!Array.isArray(meta)) {
        // Nothing known about this title (damaged state): the next full pass re-adds it.
        state.pending.shift()
        continue
      }
      const legacy = meta[2] === 1
      // The per-run OpenXBL cap: a modern title costs one call, a legacy one up
      // to two (its own path, then the Xbox 360 one).
      if (callsUsed() + (legacy ? 2 : 1) > XBOX_CALLS_PER_RUN) break
      if (!(await stillLinked(db, userId, xuid, 'xbox'))) return 'unlinked'

      let rows: any[]
      const readCodes: number[] = []
      if (!legacy) {
        const res = await xblFetch(modernAchievementsPath(xuid, id))
        readCodes.push(res.code)
        if (res.code === 403) return await markPrivate(db, userId, state, 'xbox')
        xboxReadOk(res, 'achievements')
        rows = res.code === 200 ? achievementsFrom(res.content, false) : []
      } else {
        const first = await xblFetch(legacyAchievementsPath(xuid, id))
        readCodes.push(first.code)
        if (first.code === 403) return await markPrivate(db, userId, state, 'xbox')
        xboxReadOk(first, 'achievements')
        rows = first.code === 200 ? achievementsFrom(first.content, true) : []
        if (rows.length === 0) {
          const second = await xblFetch(x360AchievementsPath(xuid, id))
          readCodes.push(second.code)
          if (second.code === 403) return await markPrivate(db, userId, state, 'xbox')
          xboxReadOk(second, 'achievements')
          rows = second.code === 200 ? achievementsFrom(second.content, true) : []
        }
      }

      if (rows.length === 0 && Number(meta[3]) > 0) {
        console.warn(`[platform-sync] xbox title ${id}: empty achievement read, list says ${Number(meta[3])} unlocked; path=${legacy ? 'legacy' : 'modern'} codes=${readCodes.join(',')}`)
      }

      const now = new Date().toISOString()
      const defs = rows.map((a: any) => ({
        provider: 'xbox',
        external_game_id: id,
        achievement_id: a.achievementId,
        name: a.name,
        description: a.description,
        icon_url: a.iconUrl,
        grade: null,
        global_percent: a.percent,
        updated_at: now,
      }))
      for (const part of chunk(defs, UPSERT_CHUNK)) {
        const { error } = await db.from('platform_achievement_defs')
          .upsert(part, { onConflict: 'provider,external_game_id,achievement_id' })
        if (error) throw new Error(`defs upsert: ${error.message}`)
      }

      const unlocks = rows
        .filter((a: any) => a.unlocked && a.unlockedAt)
        .map((a: any) => ({
          user_id: userId,
          provider: 'xbox',
          external_game_id: id,
          achievement_id: a.achievementId,
          unlocked_at: a.unlockedAt,
        }))

      // The counts come from the achievements just read; the title list's own
      // numbers only fill in when the read was empty. Playtime is left out
      // (not nulled) when unknown, so an earlier value survives.
      const counts = xboxTitleCounts(rows, meta[3], meta[4])
      const titleRow: Record<string, unknown> = {
        user_id: userId,
        provider: 'xbox',
        external_game_id: id,
        unlocked: counts.unlocked,
        total: counts.total,
        last_played_at: typeof meta[0] === 'string' ? meta[0] : null,
        updated_at: now,
      }
      const minutes = state.playtime?.[id]
      if (Number.isInteger(minutes) && minutes >= 0) titleRow.playtime_minutes = minutes
      const igdbId = igdbById.get(id)
      if (igdbId != null) titleRow.igdb_game_id = igdbId
      const { error: titleErr } = await db.from('platform_titles')
        .upsert(titleRow, { onConflict: 'user_id,provider,external_game_id' })
      if (titleErr) throw new Error(`title upsert: ${titleErr.message}`)

      for (const part of chunk(unlocks, UPSERT_CHUNK)) {
        const { error } = await db.from('platform_unlocks')
          .upsert(part, { onConflict: 'user_id,provider,external_game_id,achievement_id' })
        if (error) throw new Error(`unlocks upsert: ${error.message}`)
      }

      seen[id] = xboxSignature({ lastPlayedAt: meta[0], currentGamerscore: meta[1] })
      state.pending.shift()
      if (state.meta) delete state.meta[id]
      processed.push(id)
    }

    if (processed.length && (await stillLinked(db, userId, xuid, 'xbox'))) {
      await mapXboxToIgdb(db, userId, processed.filter((id) => !igdbById.has(id)), nameById)
    }

    await recordXblError(db, null)
    if (state.pending.length === 0) {
      state.meta = {}
      state.playtime = {}
      const now = Date.now()
      await setAccount(db, userId, { sync_status: 'ok', last_synced_at: iso(now) }, 'xbox')
      await setQueue(db, userId, { state, next_run_at: iso(now + OK_INTERVAL_MS), attempts: 0 }, 'xbox')
      return 'ok'
    }
    await setQueue(db, userId, { state, next_run_at: iso(Date.now()), attempts: 0 }, 'xbox')
    return 'continuing'
  } catch (err) {
    // Progress so far (seen, pending, meta) is kept in every branch below.
    if (err instanceof XblRateLimited) {
      run.halted = true
      await recordXblError(db, 'rate_limited')
      await setQueue(db, userId, { state, next_run_at: iso(Date.now() + XBOX_RATE_LIMITED_RETRY_MS) }, 'xbox')
      return 'rate_limited'
    }
    if (err instanceof XblUnavailable) {
      await recordXblError(db, err.reason)
      await setQueue(db, userId, { state, next_run_at: iso(Date.now() + XBOX_UNAVAILABLE_RETRY_MS) }, 'xbox')
      return 'xbox_unavailable'
    }
    if (err instanceof XblBudgetExhausted) {
      await setQueue(db, userId, { state, next_run_at: iso(Date.now()) }, 'xbox')
      return 'continuing'
    }

    const attempts = (Number(row.attempts) || 0) + 1
    const message = err instanceof Error ? err.message : String(err)
    console.error('[platform-sync] xbox user sync failed:', message.replace(/https?:\/\/\S+/g, '[url]'))
    const { data: account } = await db.from('platform_accounts').select('last_synced_at')
      .eq('user_id', userId).eq('provider', 'xbox').maybeSingle()
    const status = attempts >= ERROR_AFTER_ATTEMPTS ? 'error' : (account?.last_synced_at ? 'ok' : 'pending')
    await setAccount(db, userId, { sync_status: status }, 'xbox')
    await setQueue(db, userId, {
      state,
      attempts,
      next_run_at: iso(Date.now() + Math.min(ERROR_BACKOFF_MS * attempts, ERROR_BACKOFF_MAX_MS)),
    }, 'xbox')
    return 'error'
  }
}

// ── HTTP entrypoint ─────────────────────────────────────────────────────────
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers: jsonHeaders })
  }

  // Shared-secret gate (verify_jwt is off for this function).
  const provided = req.headers.get('x-engine-secret') || ''
  if (!ENGINE_SECRET || provided !== ENGINE_SECRET) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: jsonHeaders })
  }
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return new Response(JSON.stringify({ error: 'Missing Supabase service configuration' }), { status: 500, headers: jsonHeaders })
  }

  let body: any = {}
  try { body = await req.json() } catch { /* empty body is fine */ }
  const deadline = Date.now() + RUN_BUDGET_MS
  // This invocation's OpenXBL budget starts empty and is capped.
  resetCalls()
  setCallLimit(XBOX_CALLS_PER_RUN)
  const xboxRun = { halted: false }
  const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } })

  try {
    const { error: statesErr } = await db.from('platform_link_states').delete().lt('expires_at', new Date().toISOString())
    if (statesErr) console.error('[platform-sync] link state cleanup failed:', statesErr.message)

    const forUser = typeof body?.userId === 'string' && body.userId ? body.userId : null
    // A single-user run defaults to Steam, as before; a batch run without a
    // provider takes due rows of every supported provider.
    const provider = body?.provider ?? (forUser ? 'steam' : null)
    if (provider !== null && !SYNC_PROVIDERS.includes(provider)) {
      return new Response(JSON.stringify({ ok: true, processed: 0, results: [] }), { status: 200, headers: jsonHeaders })
    }
    if (provider === 'steam' && !STEAM_KEY) {
      console.error('[platform-sync] STEAM_WEB_API_KEY is not set')
      return new Response(JSON.stringify({ ok: false, error: 'Missing Steam configuration' }), { status: 500, headers: jsonHeaders })
    }

    let query = db.from('platform_sync_queue').select('user_id, provider, state, next_run_at, attempts')
    query = provider ? query.eq('provider', provider) : query.in('provider', SYNC_PROVIDERS)
    query = forUser
      ? query.eq('user_id', forUser).limit(1)
      : query.lte('next_run_at', new Date().toISOString()).order('next_run_at', { ascending: true }).limit(DUE_BATCH)
    const { data: rows, error } = await query
    if (error) throw new Error(`queue read: ${error.message}`)

    const results: { result: string }[] = []
    for (const row of rows || []) {
      if (Date.now() >= deadline) break
      if (row.provider === 'psn') {
        results.push({ result: await syncPsnUser(db, row, deadline) })
      } else if (row.provider === 'xbox') {
        results.push({ result: await syncXboxUser(db, row, deadline, xboxRun) })
      } else if (!STEAM_KEY) {
        console.error('[platform-sync] STEAM_WEB_API_KEY is not set')
        results.push({ result: 'error' })
      } else {
        results.push({ result: await syncSteamUser(db, row, deadline) })
      }
    }
    return new Response(JSON.stringify({ ok: true, processed: results.length, results }), { status: 200, headers: jsonHeaders })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[platform-sync] run failed:', message.replace(/https?:\/\/\S+/g, '[url]'))
    return new Response(JSON.stringify({ ok: false, error: 'sync failed' }), { status: 500, headers: jsonHeaders })
  }
})
