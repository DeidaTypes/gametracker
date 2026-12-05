import { Capacitor } from '@capacitor/core'
import { WebAuth } from 'capacitor-web-auth'
import { supabase } from './supabase'
import { parseLinkCallback, normalizeFriendCode } from '../utils/platformLink'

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
  'provider, handle, avatar_url, show_on_profile, sort_order, sync_status, last_synced_at'
const SETTINGS_COLUMNS = 'show_achievements, post_rare_unlocks'
const SETTINGS_DEFAULTS = { show_achievements: true, post_rare_unlocks: true }

function emitChanged(provider = null) {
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
 *   last_synced_at: string|null }>>}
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

  // The account row exists now (pending); screens can show it right away.
  emitChanged('steam')
  report(onProgress, 'syncing')

  const status = await waitForSync(userId, 'steam')
  emitChanged('steam')
  report(onProgress, 'done')
  return { ok: true, status }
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
