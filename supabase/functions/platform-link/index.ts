// @ts-nocheck
// supabase/functions/platform-link/index.ts
//
// Supabase Edge Function — platform-link
//
// Links a gaming platform account to the caller's Checkpoint account and
// kicks off its first sync. Steam only for now (OpenID 2.0 sign-in).
//
// Deployed with --no-verify-jwt; each action checks its own auth:
//
//   POST { action: 'start', provider: 'steam' }
//     Authorization: Bearer <user-jwt>. Requires flag_enabled('platforms') for
//     that user. Stores a one-use 10-minute state and returns { url } (Steam's
//     sign-in page).
//
//   POST { action: 'complete', provider: 'steam', query: '<raw query string>' }
//     No user token: called by getcheckpoint.app/link/steam (web/api/link.js)
//     with what Steam sent back. The user comes only from the stored state the
//     nonce points at, and the SteamID only from a return Steam itself confirms
//     via check_authentication. Returns { ok: true } or { error: code }.
//
//   POST { action: 'refresh', provider }
//     Authorization: Bearer <user-jwt>. Queues a sync now unless the last one
//     finished under 10 minutes ago ({ ok: true, throttled: true }).
//
// Error codes from 'complete': invalid, expired, already_linked, error.
//
// PlayStation (provider 'psn') proves ownership of an online ID instead:
//
//   POST { action: 'psn_start', provider: 'psn', onlineId }
//     Authorization: Bearer <user-jwt>, flag 'platforms'. Looks the online ID
//     up with Checkpoint's PSN session, replaces this user's earlier psn
//     state with a 30-minute one holding { onlineId, accountId, code } and
//     returns { code, expiresAt }. The user puts the code in their About me.
//
//   POST { action: 'psn_complete', provider: 'psn' }
//     Authorization: Bearer <user-jwt>, flag 'platforms'. Re-reads that PSN
//     profile (at most once per 5 s) and links the account only if its
//     About me holds the code. Returns { ok: true } or { error: code }.
//
// Error codes: bad_online_id, psn_unavailable, psn_not_found, already_linked,
// expired, too_soon, code_not_found, not_enabled, error.
//
// Xbox (provider 'xbox') works the same way with a code in the Xbox profile bio,
// read through OpenXBL (_shared/xblClient.ts):
//
//   POST { action: 'xbox_start', provider: 'xbox', gamertag }
//     Authorization: Bearer <user-jwt>, flag 'platforms'. Looks the gamertag up
//     (exact lookup, never the fuzzy people search), replaces this user's
//     earlier xbox state with a 30-minute one holding { gamertag, xuid, code }
//     and returns { code, expiresAt }.
//
//   POST { action: 'xbox_complete', provider: 'xbox' }
//     Authorization: Bearer <user-jwt>, flag 'platforms'. Re-reads that account
//     (at most once per 5 s) and links it only if its Bio holds the code.
//     Returns { ok: true } or { error: code }. The bio is never stored, and
//     neither are RealName or Location.
//
// Error codes: bad_gamertag, xbox_unavailable, xbox_not_found, already_linked,
// expired, too_soon, code_not_found, not_enabled, error. These two actions
// spend a few OpenXBL calls of the app's 150 an hour; they never touch
// platform-sync's per-run budget (a separate function and counter).
//
// Secrets: STEAM_WEB_API_KEY (Steam Web API), ENGINE_SECRET (to call
// platform-sync), PSN_NPSSO (via _shared/psnAuth.ts), XBL_API_KEY (via
// _shared/xblClient.ts). Never log the Steam key or a Steam URL: Deno's fetch
// errors embed the request URL, which carries the key. Never log a PSN token or
// the NPSSO, or anything from OpenXBL (URLs carry xuids and gamertags).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  checkAuthBody,
  isValidCheckAuth,
  newNonce,
  openIdLoginUrl,
  readOpenIdReturn,
  STEAM_OPENID_ENDPOINT,
} from '../_shared/steam.js'
import {
  aboutMeHasCode,
  accountIdFromSearch,
  isLinkCode,
  newLinkCode,
  pickAvatar,
  profileRequest,
  universalSearchRequest,
  validAccountId,
  validOnlineId,
} from '../_shared/psn.js'
import { getPsnAuth, psnFetch } from '../_shared/psnAuth.ts'
import { xblFetch } from '../_shared/xblClient.ts'
import {
  accountPath,
  bioHasCode,
  lookupPath,
  profileXuid,
  settingsMap,
  validGamertag,
  validXuid,
  xuidFromLookup,
} from '../_shared/xbox.js'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
const ENGINE_SECRET = Deno.env.get('ENGINE_SECRET') || ''
const STEAM_KEY = Deno.env.get('STEAM_WEB_API_KEY') || ''
const SYNC_URL = `${SUPABASE_URL}/functions/v1/platform-sync`

const STATE_TTL_MS = 10 * 60 * 1000
const REFRESH_THROTTLE_MS = 10 * 60 * 1000
const STEAM_TIMEOUT_MS = 8000
const MAX_QUERY_LENGTH = 4096
const SUPPORTED = new Set(['steam', 'psn', 'xbox'])
const PSN_STATE_TTL_MS = 30 * 60 * 1000
const XBOX_STATE_TTL_MS = 30 * 60 * 1000
const PSN_CHECK_GAP_MS = 5 * 1000

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function adminClient() {
  return createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } })
}

// Same JWT check as delete-account: a user-scoped client, then getUser().
async function authedUser(req: Request) {
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return { response: json(401, { error: 'Missing Authorization header' }) }
  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  })
  const { data: { user }, error } = await userClient.auth.getUser()
  if (error || !user) return { response: json(401, { error: 'Invalid or expired token' }) }
  return { user, userClient }
}

function startSync(userId: string, provider: string, trigger: string) {
  const run = fetch(SYNC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-engine-secret': ENGINE_SECRET },
    body: JSON.stringify({ trigger, userId, provider }),
  })
    .then((res) => res.body?.cancel())
    .catch(() => console.error('[platform-link] background sync request failed'))
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(run)
}

// ── start ────────────────────────────────────────────────────────────────────
async function start(req: Request, provider: string) {
  const auth = await authedUser(req)
  if (auth.response) return auth.response
  const { user, userClient } = auth

  const { data: enabled, error: flagErr } = await userClient.rpc('flag_enabled', { p_key: 'platforms' })
  if (flagErr || enabled !== true) return json(403, { error: 'not_enabled' })

  const admin = adminClient()
  const now = new Date()
  const { error: cleanErr } = await admin
    .from('platform_link_states')
    .delete()
    .eq('user_id', user.id)
    .lt('expires_at', now.toISOString())
  if (cleanErr) console.error('[platform-link] state cleanup failed:', cleanErr.message)

  const nonce = newNonce()
  const { error: insertErr } = await admin.from('platform_link_states').insert({
    nonce,
    user_id: user.id,
    provider,
    expires_at: new Date(now.getTime() + STATE_TTL_MS).toISOString(),
  })
  if (insertErr) {
    console.error('[platform-link] state insert failed:', insertErr.message)
    return json(500, { error: 'error' })
  }

  return json(200, { url: openIdLoginUrl(nonce) })
}

// ── complete ─────────────────────────────────────────────────────────────────
async function steamPlayer(steamId: string) {
  const url = new URL('https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/')
  url.searchParams.set('key', STEAM_KEY)
  url.searchParams.set('steamids', steamId)
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(STEAM_TIMEOUT_MS) })
    if (!res.ok) {
      console.error('[platform-link] GetPlayerSummaries status', res.status)
      return null
    }
    const data = await res.json()
    return data?.response?.players?.[0] ?? null
  } catch {
    console.error('[platform-link] GetPlayerSummaries request failed')
    return null
  }
}

async function complete(query: unknown) {
  if (typeof query !== 'string' || !query || query.length > MAX_QUERY_LENGTH) {
    return json(400, { error: 'invalid' })
  }
  const parsed = readOpenIdReturn(query)
  if (parsed.error) return json(400, { error: 'invalid' })
  const { nonce, steamId } = parsed

  if (!STEAM_KEY) {
    console.error('[platform-link] STEAM_WEB_API_KEY is not set')
    return json(500, { error: 'error' })
  }

  const admin = adminClient()

  // Delete-and-return makes the state single use even if the return page is
  // hit twice at once.
  const { data: state, error: stateErr } = await admin
    .from('platform_link_states')
    .delete()
    .eq('nonce', nonce)
    .select('user_id, provider, expires_at')
    .maybeSingle()
  if (stateErr) {
    console.error('[platform-link] state lookup failed:', stateErr.message)
    return json(500, { error: 'error' })
  }
  if (!state) return json(400, { error: 'expired' })
  if (state.provider !== 'steam') return json(400, { error: 'invalid' })
  if (Date.parse(state.expires_at) <= Date.now()) return json(400, { error: 'expired' })
  const userId = state.user_id

  let verified = false
  try {
    const res = await fetch(STEAM_OPENID_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: checkAuthBody(query),
      signal: AbortSignal.timeout(STEAM_TIMEOUT_MS),
    })
    verified = res.ok && isValidCheckAuth(await res.text())
  } catch {
    console.error('[platform-link] check_authentication request failed')
    return json(502, { error: 'error' })
  }
  if (!verified) return json(400, { error: 'invalid' })

  const player = await steamPlayer(steamId)
  const handle = typeof player?.personaname === 'string' && player.personaname.trim()
    ? player.personaname.trim().slice(0, 64)
    : null
  const avatarUrl = typeof player?.avatarfull === 'string' && player.avatarfull.startsWith('https://')
    ? player.avatarfull
    : null

  const { data: prior, error: priorErr } = await admin
    .from('platform_credentials')
    .select('external_id')
    .eq('user_id', userId)
    .eq('provider', 'steam')
    .maybeSingle()
  if (priorErr) {
    console.error('[platform-link] credential lookup failed:', priorErr.message)
    return json(500, { error: 'error' })
  }

  const { error: credErr } = await admin.from('platform_credentials').upsert({
    user_id: userId,
    provider: 'steam',
    external_id: steamId,
    secret: null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,provider' })
  if (credErr) {
    if (credErr.code === '23505') return json(409, { error: 'already_linked' })
    console.error('[platform-link] credential upsert failed:', credErr.message)
    return json(500, { error: 'error' })
  }

  // Switching to a different Steam account: the old account's games and
  // unlocks are not this one's.
  if (prior && prior.external_id !== steamId) {
    for (const table of ['platform_unlocks', 'platform_titles']) {
      const { error } = await admin.from(table).delete().eq('user_id', userId).eq('provider', 'steam')
      if (error) console.error(`[platform-link] ${table} reset failed:`, error.message)
    }
  }

  const { error: accountErr } = await admin.from('platform_accounts').upsert({
    user_id: userId,
    provider: 'steam',
    handle,
    avatar_url: avatarUrl,
    sync_status: 'pending',
  }, { onConflict: 'user_id,provider' })
  if (accountErr) {
    console.error('[platform-link] account upsert failed:', accountErr.message)
    return json(500, { error: 'error' })
  }

  const { error: queueErr } = await admin.from('platform_sync_queue').upsert({
    user_id: userId,
    provider: 'steam',
    state: {},
    next_run_at: new Date().toISOString(),
    attempts: 0,
  }, { onConflict: 'user_id,provider' })
  if (queueErr) console.error('[platform-link] queue upsert failed:', queueErr.message)

  startSync(userId, 'steam', 'link')
  return json(200, { ok: true })
}

// ── PlayStation ──────────────────────────────────────────────────────────────
async function platformsEnabled(userClient: any) {
  const { data: enabled, error } = await userClient.rpc('flag_enabled', { p_key: 'platforms' })
  return !error && enabled === true
}

/**
 * { onlineId, accountId, aboutMe, avatarUrl } for an online ID, or null when
 * PSN has no such (visible) profile. Throws PsnError when PSN is unreachable.
 */
async function psnProfile(psn: any, onlineId: string) {
  const res = await psnFetch(psn, profileRequest(onlineId))
  const profile = res.status === 200 && !res.data?.error ? res.data?.profile : null
  if (!profile || typeof profile !== 'object') return null
  const canonical = validOnlineId(profile.onlineId) ? profile.onlineId : onlineId
  let accountId = validAccountId(profile.accountId) ? profile.accountId : null
  if (!accountId) {
    const search = await psnFetch(psn, universalSearchRequest(canonical))
    if (search.status === 200) accountId = accountIdFromSearch(search.data, canonical)
  }
  if (!accountId) return null
  return {
    onlineId: canonical,
    accountId,
    aboutMe: typeof profile.aboutMe === 'string' ? profile.aboutMe : '',
    avatarUrl: pickAvatar(profile.avatarUrls),
  }
}

async function psnStart(req: Request, onlineIdInput: unknown) {
  const auth = await authedUser(req)
  if (auth.response) return auth.response
  const { user, userClient } = auth
  if (!(await platformsEnabled(userClient))) return json(403, { error: 'not_enabled' })

  const onlineId = typeof onlineIdInput === 'string' ? onlineIdInput.trim() : ''
  if (!validOnlineId(onlineId)) return json(400, { error: 'bad_online_id' })

  const admin = adminClient()
  const psn = await getPsnAuth(admin)
  if (!psn) return json(503, { error: 'psn_unavailable' })

  let found
  try {
    found = await psnProfile(psn, onlineId)
  } catch {
    console.error('[platform-link] PSN profile lookup failed')
    return json(503, { error: 'psn_unavailable' })
  }
  if (!found) return json(404, { error: 'psn_not_found' })

  const { data: owner, error: ownerErr } = await admin
    .from('platform_credentials')
    .select('user_id')
    .eq('provider', 'psn')
    .eq('external_id', found.accountId)
    .maybeSingle()
  if (ownerErr) {
    console.error('[platform-link] credential lookup failed:', ownerErr.message)
    return json(500, { error: 'error' })
  }
  if (owner && owner.user_id !== user.id) return json(409, { error: 'already_linked' })

  const { error: cleanErr } = await admin
    .from('platform_link_states')
    .delete()
    .eq('user_id', user.id)
    .eq('provider', 'psn')
  if (cleanErr) {
    console.error('[platform-link] state cleanup failed:', cleanErr.message)
    return json(500, { error: 'error' })
  }

  const code = newLinkCode()
  const expiresAt = new Date(Date.now() + PSN_STATE_TTL_MS).toISOString()
  const { error: insertErr } = await admin.from('platform_link_states').insert({
    nonce: newNonce(),
    user_id: user.id,
    provider: 'psn',
    expires_at: expiresAt,
    payload: { onlineId: found.onlineId, accountId: found.accountId, code },
  })
  if (insertErr) {
    console.error('[platform-link] state insert failed:', insertErr.message)
    return json(500, { error: 'error' })
  }

  return json(200, { code, expiresAt })
}

async function psnComplete(req: Request) {
  const auth = await authedUser(req)
  if (auth.response) return auth.response
  const { user, userClient } = auth
  if (!(await platformsEnabled(userClient))) return json(403, { error: 'not_enabled' })

  const admin = adminClient()
  const { data: state, error: stateErr } = await admin
    .from('platform_link_states')
    .select('nonce, expires_at, payload')
    .eq('user_id', user.id)
    .eq('provider', 'psn')
    .order('expires_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (stateErr) {
    console.error('[platform-link] state lookup failed:', stateErr.message)
    return json(500, { error: 'error' })
  }
  if (!state || Date.parse(state.expires_at) <= Date.now()) return json(400, { error: 'expired' })
  const payload = state.payload && typeof state.payload === 'object' ? state.payload : {}
  const { onlineId, accountId, code } = payload
  if (!validOnlineId(onlineId) || !validAccountId(accountId) || !isLinkCode(code)) {
    return json(400, { error: 'expired' })
  }

  // One check per 5 s. The update only lands if lastCheckAt is still what we
  // read, so two simultaneous taps cannot both pass.
  const prevCheck = typeof payload.lastCheckAt === 'string' ? payload.lastCheckAt : null
  if (prevCheck && Date.now() - Date.parse(prevCheck) < PSN_CHECK_GAP_MS) {
    return json(429, { error: 'too_soon' })
  }
  let claim = admin
    .from('platform_link_states')
    .update({ payload: { ...payload, lastCheckAt: new Date().toISOString() } })
    .eq('nonce', state.nonce)
  claim = prevCheck ? claim.eq('payload->>lastCheckAt', prevCheck) : claim.is('payload->>lastCheckAt', null)
  const { data: claimed, error: claimErr } = await claim.select('nonce')
  if (claimErr) {
    console.error('[platform-link] state update failed:', claimErr.message)
    return json(500, { error: 'error' })
  }
  if (!claimed?.length) return json(429, { error: 'too_soon' })

  const psn = await getPsnAuth(admin)
  if (!psn) return json(503, { error: 'psn_unavailable' })

  let profile
  try {
    profile = await psnProfile(psn, onlineId)
  } catch {
    console.error('[platform-link] PSN profile lookup failed')
    return json(503, { error: 'psn_unavailable' })
  }
  // The online ID must still belong to the account the code was issued for.
  if (!profile || profile.accountId !== accountId) return json(404, { error: 'psn_not_found' })
  if (!aboutMeHasCode(profile.aboutMe, code)) return json(400, { error: 'code_not_found' })

  // Delete-and-return makes the state single use.
  const { data: used, error: useErr } = await admin
    .from('platform_link_states')
    .delete()
    .eq('nonce', state.nonce)
    .eq('user_id', user.id)
    .select('nonce')
    .maybeSingle()
  if (useErr) {
    console.error('[platform-link] state delete failed:', useErr.message)
    return json(500, { error: 'error' })
  }
  if (!used) return json(400, { error: 'expired' })

  const userId = user.id
  const { data: prior, error: priorErr } = await admin
    .from('platform_credentials')
    .select('external_id')
    .eq('user_id', userId)
    .eq('provider', 'psn')
    .maybeSingle()
  if (priorErr) {
    console.error('[platform-link] credential lookup failed:', priorErr.message)
    return json(500, { error: 'error' })
  }

  const { error: credErr } = await admin.from('platform_credentials').upsert({
    user_id: userId,
    provider: 'psn',
    external_id: accountId,
    secret: null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,provider' })
  if (credErr) {
    if (credErr.code === '23505') return json(409, { error: 'already_linked' })
    console.error('[platform-link] credential upsert failed:', credErr.message)
    return json(500, { error: 'error' })
  }

  // Switching to a different PSN account: the old account's titles and
  // trophies are not this one's.
  if (prior && prior.external_id !== accountId) {
    for (const table of ['platform_unlocks', 'platform_titles']) {
      const { error } = await admin.from(table).delete().eq('user_id', userId).eq('provider', 'psn')
      if (error) console.error(`[platform-link] ${table} reset failed:`, error.message)
    }
  }

  const { error: accountErr } = await admin.from('platform_accounts').upsert({
    user_id: userId,
    provider: 'psn',
    handle: profile.onlineId.slice(0, 64),
    avatar_url: profile.avatarUrl,
    sync_status: 'pending',
  }, { onConflict: 'user_id,provider' })
  if (accountErr) {
    console.error('[platform-link] account upsert failed:', accountErr.message)
    return json(500, { error: 'error' })
  }

  const { error: queueErr } = await admin.from('platform_sync_queue').upsert({
    user_id: userId,
    provider: 'psn',
    state: {},
    next_run_at: new Date().toISOString(),
    attempts: 0,
  }, { onConflict: 'user_id,provider' })
  if (queueErr) console.error('[platform-link] queue upsert failed:', queueErr.message)

  startSync(userId, 'psn', 'link')
  return json(200, { ok: true })
}

// ── Xbox ─────────────────────────────────────────────────────────────────────
/** One OpenXBL GET, or null when OpenXBL is unreachable, rate limited or rejects the key. */
async function xblGet(path: string) {
  try {
    return await xblFetch(path)
  } catch {
    console.error('[platform-link] OpenXBL request failed')
    return null
  }
}

async function xboxStart(req: Request, gamertagInput: unknown) {
  const auth = await authedUser(req)
  if (auth.response) return auth.response
  const { user, userClient } = auth
  if (!(await platformsEnabled(userClient))) return json(403, { error: 'not_enabled' })

  const gamertag = typeof gamertagInput === 'string' ? gamertagInput.trim() : ''
  if (!validGamertag(gamertag)) return json(400, { error: 'bad_gamertag' })

  const lookup = await xblGet(lookupPath(gamertag))
  if (!lookup || lookup.code >= 500) return json(503, { error: 'xbox_unavailable' })
  const xuid = xuidFromLookup(lookup.content, gamertag)
  if (!xuid) return json(404, { error: 'xbox_not_found' })

  const admin = adminClient()
  const { data: owner, error: ownerErr } = await admin
    .from('platform_credentials')
    .select('user_id')
    .eq('provider', 'xbox')
    .eq('external_id', xuid)
    .maybeSingle()
  if (ownerErr) {
    console.error('[platform-link] credential lookup failed:', ownerErr.message)
    return json(500, { error: 'error' })
  }
  if (owner && owner.user_id !== user.id) return json(409, { error: 'already_linked' })

  const { error: cleanErr } = await admin
    .from('platform_link_states')
    .delete()
    .eq('user_id', user.id)
    .eq('provider', 'xbox')
  if (cleanErr) {
    console.error('[platform-link] state cleanup failed:', cleanErr.message)
    return json(500, { error: 'error' })
  }

  const code = newLinkCode()
  const expiresAt = new Date(Date.now() + XBOX_STATE_TTL_MS).toISOString()
  const { error: insertErr } = await admin.from('platform_link_states').insert({
    nonce: newNonce(),
    user_id: user.id,
    provider: 'xbox',
    expires_at: expiresAt,
    payload: { gamertag: settingsMap(lookup.content).Gamertag?.trim() || gamertag, xuid, code },
  })
  if (insertErr) {
    console.error('[platform-link] state insert failed:', insertErr.message)
    return json(500, { error: 'error' })
  }

  return json(200, { code, expiresAt })
}

async function xboxComplete(req: Request) {
  const auth = await authedUser(req)
  if (auth.response) return auth.response
  const { user, userClient } = auth
  if (!(await platformsEnabled(userClient))) return json(403, { error: 'not_enabled' })

  const admin = adminClient()
  const { data: state, error: stateErr } = await admin
    .from('platform_link_states')
    .select('nonce, expires_at, payload')
    .eq('user_id', user.id)
    .eq('provider', 'xbox')
    .order('expires_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (stateErr) {
    console.error('[platform-link] state lookup failed:', stateErr.message)
    return json(500, { error: 'error' })
  }
  if (!state || Date.parse(state.expires_at) <= Date.now()) return json(400, { error: 'expired' })
  const payload = state.payload && typeof state.payload === 'object' ? state.payload : {}
  const { gamertag, xuid, code } = payload
  if (typeof gamertag !== 'string' || !validXuid(xuid) || !isLinkCode(code)) {
    return json(400, { error: 'expired' })
  }

  // One check per 5 s. The update only lands if lastCheckAt is still what we
  // read, so two simultaneous taps cannot both pass.
  const prevCheck = typeof payload.lastCheckAt === 'string' ? payload.lastCheckAt : null
  if (prevCheck && Date.now() - Date.parse(prevCheck) < PSN_CHECK_GAP_MS) {
    return json(429, { error: 'too_soon' })
  }
  let claim = admin
    .from('platform_link_states')
    .update({ payload: { ...payload, lastCheckAt: new Date().toISOString() } })
    .eq('nonce', state.nonce)
  claim = prevCheck ? claim.eq('payload->>lastCheckAt', prevCheck) : claim.is('payload->>lastCheckAt', null)
  const { data: claimed, error: claimErr } = await claim.select('nonce')
  if (claimErr) {
    console.error('[platform-link] state update failed:', claimErr.message)
    return json(500, { error: 'error' })
  }
  if (!claimed?.length) return json(429, { error: 'too_soon' })

  // Always read the profile fresh: the bio changed after xbox_start.
  const account = await xblGet(accountPath(xuid))
  if (!account || account.code >= 500) return json(503, { error: 'xbox_unavailable' })
  // The profile must still be the account the code was issued for.
  if (profileXuid(account.content) !== xuid) return json(404, { error: 'xbox_not_found' })
  const settings = settingsMap(account.content)
  if (!bioHasCode(settings.Bio, code)) return json(400, { error: 'code_not_found' })

  // Delete-and-return makes the state single use.
  const { data: used, error: useErr } = await admin
    .from('platform_link_states')
    .delete()
    .eq('nonce', state.nonce)
    .eq('user_id', user.id)
    .select('nonce')
    .maybeSingle()
  if (useErr) {
    console.error('[platform-link] state delete failed:', useErr.message)
    return json(500, { error: 'error' })
  }
  if (!used) return json(400, { error: 'expired' })

  const userId = user.id
  const { data: prior, error: priorErr } = await admin
    .from('platform_credentials')
    .select('external_id')
    .eq('user_id', userId)
    .eq('provider', 'xbox')
    .maybeSingle()
  if (priorErr) {
    console.error('[platform-link] credential lookup failed:', priorErr.message)
    return json(500, { error: 'error' })
  }

  const { error: credErr } = await admin.from('platform_credentials').upsert({
    user_id: userId,
    provider: 'xbox',
    external_id: xuid,
    secret: null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,provider' })
  if (credErr) {
    if (credErr.code === '23505') return json(409, { error: 'already_linked' })
    console.error('[platform-link] credential upsert failed:', credErr.message)
    return json(500, { error: 'error' })
  }

  // Switching to a different Xbox account: the old account's titles and
  // achievements are not this one's.
  if (prior && prior.external_id !== xuid) {
    for (const table of ['platform_unlocks', 'platform_titles']) {
      const { error } = await admin.from(table).delete().eq('user_id', userId).eq('provider', 'xbox')
      if (error) console.error(`[platform-link] ${table} reset failed:`, error.message)
    }
  }

  const { error: accountErr } = await admin.from('platform_accounts').upsert({
    user_id: userId,
    provider: 'xbox',
    handle: (settings.Gamertag?.trim() || gamertag).slice(0, 64),
    avatar_url: typeof settings.GameDisplayPicRaw === 'string' && settings.GameDisplayPicRaw.startsWith('https://')
      ? settings.GameDisplayPicRaw
      : null,
    sync_status: 'pending',
  }, { onConflict: 'user_id,provider' })
  if (accountErr) {
    console.error('[platform-link] account upsert failed:', accountErr.message)
    return json(500, { error: 'error' })
  }

  const { error: queueErr } = await admin.from('platform_sync_queue').upsert({
    user_id: userId,
    provider: 'xbox',
    state: {},
    next_run_at: new Date().toISOString(),
    attempts: 0,
  }, { onConflict: 'user_id,provider' })
  if (queueErr) console.error('[platform-link] queue upsert failed:', queueErr.message)

  startSync(userId, 'xbox', 'link')
  return json(200, { ok: true })
}

// ── refresh ──────────────────────────────────────────────────────────────────
async function refresh(req: Request, provider: string) {
  const auth = await authedUser(req)
  if (auth.response) return auth.response
  const { user } = auth
  const admin = adminClient()

  const { data: account, error: accountErr } = await admin
    .from('platform_accounts')
    .select('last_synced_at')
    .eq('user_id', user.id)
    .eq('provider', provider)
    .maybeSingle()
  if (accountErr) {
    console.error('[platform-link] account lookup failed:', accountErr.message)
    return json(500, { error: 'error' })
  }
  if (!account) return json(404, { error: 'not_linked' })

  const last = account.last_synced_at ? Date.parse(account.last_synced_at) : NaN
  if (Number.isFinite(last) && Date.now() - last < REFRESH_THROTTLE_MS) {
    return json(200, { ok: true, throttled: true })
  }

  const { error: queueErr } = await admin.from('platform_sync_queue').upsert({
    user_id: user.id,
    provider,
    next_run_at: new Date().toISOString(),
  }, { onConflict: 'user_id,provider' })
  if (queueErr) {
    console.error('[platform-link] queue upsert failed:', queueErr.message)
    return json(500, { error: 'error' })
  }

  startSync(user.id, provider, 'refresh')
  return json(200, { ok: true })
}

// ── HTTP entrypoint ──────────────────────────────────────────────────────────
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' })

  let body: any = null
  try { body = await req.json() } catch { /* handled below */ }
  const action = body?.action
  const provider = body?.provider
  if (typeof provider !== 'string' || !SUPPORTED.has(provider)) {
    return json(400, { error: 'unsupported_provider' })
  }

  try {
    if (provider === 'psn') {
      if (action === 'psn_start') return await psnStart(req, body?.onlineId)
      if (action === 'psn_complete') return await psnComplete(req)
      if (action === 'refresh') return await refresh(req, provider)
      return json(400, { error: 'unknown_action' })
    }
    if (provider === 'xbox') {
      if (action === 'xbox_start') return await xboxStart(req, body?.gamertag)
      if (action === 'xbox_complete') return await xboxComplete(req)
      if (action === 'refresh') return await refresh(req, provider)
      return json(400, { error: 'unknown_action' })
    }
    if (action === 'start') return await start(req, provider)
    if (action === 'complete') return await complete(body?.query)
    if (action === 'refresh') return await refresh(req, provider)
    return json(400, { error: 'unknown_action' })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[platform-link] error:', message.replace(/https?:\/\/\S+/g, '[url]'))
    return json(500, { error: 'error' })
  }
})
