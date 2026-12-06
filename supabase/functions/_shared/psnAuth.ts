// @ts-nocheck
// supabase/functions/_shared/psnAuth.ts
//
// Checkpoint's own PlayStation session, shared by platform-link and
// platform-sync, plus the one way both talk to PSN (psnFetch).
//
// getPsnAuth(db) returns { accessToken } or null. Tokens live in the
// server-only platform_service_tokens row for provider 'psn':
//   access token valid for 60+ s   -> use it
//   else refresh token still valid -> exchangeRefreshTokenForAuthTokens
//   else secret PSN_NPSSO          -> exchangeNpssoForAccessCode
//                                     -> exchangeAccessCodeForAuthTokens
// New tokens are stored and last_error cleared; any failure records the reason
// in last_error and returns null.
//
// Never log a token or the NPSSO, or a PSN error message (they can echo
// request details); logs here are fixed strings only.

import {
  exchangeAccessCodeForAuthTokens,
  exchangeNpssoForAccessCode,
  exchangeRefreshTokenForAuthTokens,
} from 'npm:psn-api@2.18.0'

const PROVIDER = 'psn'
const ACCESS_MARGIN_MS = 60 * 1000
const PSN_TIMEOUT_MS = 8000
const PSN_MIN_GAP_MS = 1000
const PSN_RETRY_DELAY_MS = 1000

export type PsnAuth = { accessToken: string }

async function recordError(db: any, reason: string) {
  const { error } = await db.from('platform_service_tokens').upsert({
    provider: PROVIDER,
    last_error: reason,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'provider' })
  if (error) console.error('[psn-auth] could not record last_error')
}

function validTokens(t: any) {
  return t && typeof t.accessToken === 'string' && t.accessToken &&
    Number.isFinite(Number(t.expiresIn)) && Number(t.expiresIn) > 0
}

async function storeTokens(db: any, t: any): Promise<boolean> {
  const now = Date.now()
  const refreshIn = Number(t.refreshTokenExpiresIn)
  const hasRefresh = typeof t.refreshToken === 'string' && t.refreshToken && Number.isFinite(refreshIn) && refreshIn > 0
  const { error } = await db.from('platform_service_tokens').upsert({
    provider: PROVIDER,
    access_token: t.accessToken,
    access_expires_at: new Date(now + Number(t.expiresIn) * 1000).toISOString(),
    refresh_token: hasRefresh ? t.refreshToken : null,
    refresh_expires_at: hasRefresh ? new Date(now + refreshIn * 1000).toISOString() : null,
    last_error: null,
    updated_at: new Date(now).toISOString(),
  }, { onConflict: 'provider' })
  if (error) console.error('[psn-auth] token store failed')
  return !error
}

// psn-api's auth calls have no timeout of their own.
async function authCall<T>(fn: () => Promise<T>): Promise<T> {
  await psnSlot()
  let timer: number | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PsnError('auth timeout')), PSN_TIMEOUT_MS)
  })
  try {
    return await Promise.race([fn(), timeout])
  } finally {
    clearTimeout(timer)
  }
}

export async function getPsnAuth(db: any): Promise<PsnAuth | null> {
  const { data: row, error } = await db.from('platform_service_tokens')
    .select('access_token, access_expires_at, refresh_token, refresh_expires_at')
    .eq('provider', PROVIDER)
    .maybeSingle()
  if (error) {
    console.error('[psn-auth] token read failed')
    return null
  }

  const now = Date.now()
  if (row?.access_token && Date.parse(row.access_expires_at) - now >= ACCESS_MARGIN_MS) {
    return { accessToken: row.access_token }
  }

  if (row?.refresh_token && Date.parse(row.refresh_expires_at) > now) {
    try {
      const tokens = await authCall(() => exchangeRefreshTokenForAuthTokens(row.refresh_token))
      if (validTokens(tokens)) {
        await storeTokens(db, tokens)
        return { accessToken: tokens.accessToken }
      }
    } catch {
      // Fall through to the NPSSO.
    }
    console.error('[psn-auth] refresh failed, trying NPSSO')
  }

  // A pasted secret often carries stray whitespace or one pair of quotes.
  const npsso = (Deno.env.get('PSN_NPSSO') || '').trim().replace(/^(["'])(.*)\1$/s, '$2').trim()
  if (!npsso) {
    console.error('[psn-auth] PSN_NPSSO is not set')
    await recordError(db, 'npsso_missing')
    return null
  }

  let accessCode = ''
  try {
    accessCode = await authCall(() => exchangeNpssoForAccessCode(npsso))
  } catch {
    // Handled below.
  }
  if (typeof accessCode !== 'string' || !accessCode) {
    console.error('[psn-auth] NPSSO exchange failed')
    await recordError(db, 'npsso_expired')
    return null
  }

  try {
    const tokens = await authCall(() => exchangeAccessCodeForAuthTokens(accessCode))
    if (validTokens(tokens)) {
      await storeTokens(db, tokens)
      return { accessToken: tokens.accessToken }
    }
  } catch {
    // Handled below.
  }
  console.error('[psn-auth] access code exchange failed')
  await recordError(db, 'token_exchange_failed')
  return null
}

// ── PSN requests ─────────────────────────────────────────────────────────────
export class PsnError extends Error {}

// At most one PSN request per second per isolate, retries included.
let nextSlot = 0
async function psnSlot() {
  const now = Date.now()
  const wait = Math.max(0, nextSlot - now)
  nextSlot = Math.max(now, nextSlot) + PSN_MIN_GAP_MS
  if (wait) await new Promise((r) => setTimeout(r, wait))
}

/**
 * Send a request built by _shared/psn.js with the headers psn-api 2.18.0's
 * utils/call.ts sends (Authorization: Bearer, Content-Type: application/json).
 * Returns { status, data } for any answer below 500 except 429; retries once
 * on 429/5xx, then throws. Errors never carry the URL or token.
 */
export async function psnFetch(auth: PsnAuth, req: { method: string, url: string, body?: unknown } | null) {
  if (!req) throw new PsnError('invalid request')
  for (let attempt = 0; attempt < 2; attempt++) {
    await psnSlot()
    let res: Response
    try {
      res = await fetch(req.url, {
        method: req.method,
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: req.body === undefined ? undefined : JSON.stringify(req.body),
        signal: AbortSignal.timeout(PSN_TIMEOUT_MS),
      })
    } catch {
      throw new PsnError('request failed')
    }
    if (res.status === 429 || res.status >= 500) {
      await res.body?.cancel()
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, PSN_RETRY_DELAY_MS))
        continue
      }
      throw new PsnError(`status ${res.status}`)
    }
    let data: any = null
    try { data = await res.json() } catch { /* non-JSON body */ }
    return { status: res.status, data }
  }
  throw new PsnError('no response')
}
