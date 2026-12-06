// @ts-nocheck
// supabase/functions/_shared/xblClient.ts
//
// The one way platform-link and platform-sync talk to OpenXBL (api.xbl.io).
// OpenXBL's free plan allows 150 requests an hour for the whole app, so every
// request this module sends is counted (callsUsed / resetCalls) and
// platform-sync can cap a run with setCallLimit: past the limit no request is
// sent, retries included.
//
// Secret XBL_API_KEY. Never log the key, a request URL (it carries xuids and
// gamertags) or a response body: logs here are fixed strings only, and the
// errors thrown carry no URL.

import { unwrap, XBL_BASE } from './xbox.js'

const XBL_TIMEOUT_MS = 10 * 1000
const XBL_RETRY_DELAY_MS = 1000
const ERROR_PROVIDER = 'xbox'

/** The key is missing or OpenXBL rejected it: not any user's fault. */
export class XblUnavailable extends Error {
  reason: string
  constructor(reason: string) {
    super(reason)
    this.name = 'XblUnavailable'
    this.reason = reason
  }
}

/** HTTP 429, or an envelope whose upstream code is 429. */
export class XblRateLimited extends Error {
  constructor() {
    super('rate_limited')
    this.name = 'XblRateLimited'
  }
}

/** setCallLimit's limit was reached; nothing was sent. */
export class XblBudgetExhausted extends Error {
  constructor() {
    super('budget_exhausted')
    this.name = 'XblBudgetExhausted'
  }
}

let calls = 0
let callLimit = Infinity

export const callsUsed = () => calls
export const resetCalls = () => { calls = 0 }
/** At most `n` requests until the next setCallLimit (default: no limit). */
export const setCallLimit = (n: number) => { callLimit = n }

/**
 * Sends one OpenXBL request. Returns { status, code, content }: the HTTP
 * status, the upstream code (the envelope's, else the HTTP status) and the
 * unwrapped content. Throws XblUnavailable, XblRateLimited, XblBudgetExhausted,
 * or a plain Error (network failure, HTTP 5xx after one retry).
 */
export async function xblFetch(path: string, { method = 'GET', body }: { method?: string, body?: unknown } = {}) {
  const key = (Deno.env.get('XBL_API_KEY') || '').trim()
  if (!key) throw new XblUnavailable('key_missing')

  const headers: Record<string, string> = {
    'X-Authorization': key,
    Accept: 'application/json',
    'Accept-Language': 'en-US',
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json'

  for (let attempt = 0; attempt < 2; attempt++) {
    if (calls >= callLimit) throw new XblBudgetExhausted()
    calls++

    let res: Response
    try {
      res = await fetch(`${XBL_BASE}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(XBL_TIMEOUT_MS),
      })
    } catch {
      throw new Error('xbl: request failed')
    }

    if (res.status >= 500) {
      await res.body?.cancel()
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, XBL_RETRY_DELAY_MS))
        continue
      }
      throw new Error(`xbl: status ${res.status}`)
    }
    if (res.status === 429) {
      await res.body?.cancel()
      throw new XblRateLimited()
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel()
      throw new XblUnavailable('key_rejected')
    }

    let data: unknown = null
    try { data = await res.json() } catch { /* non-JSON body */ }
    const { code, content } = unwrap(res.status, data)
    if (code === 429) throw new XblRateLimited()
    if (code === 401) throw new XblUnavailable('key_rejected')
    return { status: res.status, code, content }
  }
  throw new Error('xbl: no response')
}

/**
 * Records why Xbox is down in platform_service_tokens (row 'xbox', the token
 * columns stay unused), or clears it with null. Writes only when the value
 * changes, so a healthy run costs one read.
 */
export async function recordXblError(db: any, reason: string | null) {
  const { data, error } = await db.from('platform_service_tokens')
    .select('last_error')
    .eq('provider', ERROR_PROVIDER)
    .maybeSingle()
  if (error) {
    console.error('[xbl] could not read last_error')
    return
  }
  if ((data?.last_error ?? null) === reason) return
  const { error: upErr } = await db.from('platform_service_tokens').upsert({
    provider: ERROR_PROVIDER,
    last_error: reason,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'provider' })
  if (upErr) console.error('[xbl] could not record last_error')
}
