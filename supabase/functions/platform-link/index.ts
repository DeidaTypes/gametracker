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
// Secrets: STEAM_WEB_API_KEY (Steam Web API), ENGINE_SECRET (to call
// platform-sync). Never log the Steam key or a Steam URL: Deno's fetch errors
// embed the request URL, which carries the key.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  checkAuthBody,
  isValidCheckAuth,
  newNonce,
  openIdLoginUrl,
  readOpenIdReturn,
  STEAM_OPENID_ENDPOINT,
} from '../_shared/steam.js'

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
const SUPPORTED = new Set(['steam'])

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
