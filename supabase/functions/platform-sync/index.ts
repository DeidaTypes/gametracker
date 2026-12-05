// @ts-nocheck
// supabase/functions/platform-sync/index.ts
//
// Supabase Edge Function — platform-sync
//
// Pulls linked platform accounts' games and achievements into
// platform_game_map / platform_achievement_defs / platform_titles /
// platform_unlocks. Steam only for now.
//
// Auth: deployed with verify_jwt=false and requires the shared
// `x-engine-secret` header matching ENGINE_SECRET (same gate as
// taste-engine). Called every 10 minutes by the scheduler and once right
// after a link or refresh by platform-link.
//
// Request  : POST { trigger, userId?, provider? }
//   userId  — run that user's queue row now, whatever its next_run_at.
//   (none)  — run up to 10 due rows (next_run_at <= now), oldest first.
// Response : 200 { ok, processed, results }
//
// Work is resumable: platform_sync_queue.state holds
//   seen    — appid -> rtime_last_played as of the last achievements read
//   pending — appids still to read, newest first
// so a large library spreads across runs. No new row starts after 45 s.
//
// Never writes activity_events (Pulse 'achieved' is Sprint 2).
//
// Secrets: STEAM_WEB_API_KEY. Never log it or a Steam URL: Deno's fetch
// errors embed the request URL, which carries the key.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { changedApps, pickIgdbMatches } from '../_shared/steam.js'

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

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const OK_INTERVAL_MS = 24 * HOUR
const PRIVATE_INTERVAL_MS = 24 * HOUR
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
async function setAccount(db: any, userId: string, fields: Record<string, unknown>) {
  const { error } = await db.from('platform_accounts').update(fields)
    .eq('user_id', userId).eq('provider', 'steam')
  if (error) console.error('[platform-sync] account update failed:', error.message)
}

async function setQueue(db: any, userId: string, fields: Record<string, unknown>) {
  const { error } = await db.from('platform_sync_queue').update(fields)
    .eq('user_id', userId).eq('provider', 'steam')
  if (error) console.error('[platform-sync] queue update failed:', error.message)
}

// The account can be disconnected (or relinked to another SteamID) while a
// run is in flight; stop writing the moment that happens.
async function stillLinked(db: any, userId: string, steamId: string) {
  const { data, error } = await db.from('platform_credentials').select('external_id')
    .eq('user_id', userId).eq('provider', 'steam').maybeSingle()
  if (error) throw new Error(`credential check: ${error.message}`)
  return data?.external_id === steamId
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
async function markPrivate(db: any, userId: string, state: any) {
  await setAccount(db, userId, { sync_status: 'private' })
  await setQueue(db, userId, { state, next_run_at: iso(Date.now() + PRIVATE_INTERVAL_MS), attempts: 0 })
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
    }

    // Apps already processed have seen[appid] updated, so this is exactly
    // what is left of the stored pending list plus anything played since.
    const pending = changedApps(games, seen)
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
    while (state.pending.length && Date.now() < deadline) {
      const appid = state.pending[0]
      const game = byApp.get(appid)
      if (!(await stillLinked(db, userId, steamId))) return 'unlinked'

      const ach = await steam('ISteamUserStats/GetPlayerAchievements/v1', { steamid: steamId, appid, l: 'english' })
      if (ach.status === 403) return await markPrivate(db, userId, state)
      const list = ach.status === 200 && Array.isArray(ach.data?.playerstats?.achievements)
        ? ach.data.playerstats.achievements
        : []
      if (ach.status !== 200 && !/no stats/i.test(String(ach.data?.playerstats?.error || ''))) {
        console.error('[platform-sync] GetPlayerAchievements status', ach.status, 'app', appid)
      }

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
      state.pending.shift()
      processed.push(appid)
    }

    if (processed.length && (await stillLinked(db, userId, steamId))) {
      await mapToIgdb(db, userId, processed.filter((id) => !igdbByApp.has(String(id))))
    }

    if (state.pending.length === 0) {
      const now = Date.now()
      await setAccount(db, userId, { sync_status: 'ok', last_synced_at: iso(now) })
      await setQueue(db, userId, { state, next_run_at: iso(now + OK_INTERVAL_MS), attempts: 0 })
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
  const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } })

  try {
    const { error: statesErr } = await db.from('platform_link_states').delete().lt('expires_at', new Date().toISOString())
    if (statesErr) console.error('[platform-sync] link state cleanup failed:', statesErr.message)

    const provider = body?.provider ?? 'steam'
    if (provider !== 'steam') {
      return new Response(JSON.stringify({ ok: true, processed: 0, results: [] }), { status: 200, headers: jsonHeaders })
    }
    if (!STEAM_KEY) {
      console.error('[platform-sync] STEAM_WEB_API_KEY is not set')
      return new Response(JSON.stringify({ ok: false, error: 'Missing Steam configuration' }), { status: 500, headers: jsonHeaders })
    }

    let query = db.from('platform_sync_queue').select('user_id, provider, state, next_run_at, attempts').eq('provider', 'steam')
    query = typeof body?.userId === 'string' && body.userId
      ? query.eq('user_id', body.userId).limit(1)
      : query.lte('next_run_at', new Date().toISOString()).order('next_run_at', { ascending: true }).limit(DUE_BATCH)
    const { data: rows, error } = await query
    if (error) throw new Error(`queue read: ${error.message}`)

    const results: { result: string }[] = []
    for (const row of rows || []) {
      if (Date.now() >= deadline) break
      results.push({ result: await syncSteamUser(db, row, deadline) })
    }
    return new Response(JSON.stringify({ ok: true, processed: results.length, results }), { status: 200, headers: jsonHeaders })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[platform-sync] run failed:', message.replace(/https?:\/\/\S+/g, '[url]'))
    return new Response(JSON.stringify({ ok: false, error: 'sync failed' }), { status: 500, headers: jsonHeaders })
  }
})
