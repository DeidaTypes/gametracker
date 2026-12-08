/*
 * Platform sign-in return page.
 *
 * vercel.json sends /link/steam and /link/xbox here (p = provider, plus the
 * provider's query).
 *
 * Steam: hands the query to the platform-link Edge Function, which re-checks
 * everything with Steam, then sends the browser back into the app at
 * checkpoint://link/steam?result=<code>.
 *
 * Xbox: OpenXBL redirects here with ?code=<one-time code> and passes no state
 * through, so nothing here can finish the link: only the signed-in app can.
 * This page does not call platform-link; it hands the code to the app at
 * checkpoint://link/xbox?code=<code> (or ?result=error when the code is not
 * usable). The code is never logged or stored.
 *
 * It never redirects anywhere else and holds no secrets.
 */
const FUNCTION_URL = 'https://kxypykesyicetabrksfs.supabase.co/functions/v1/platform-link'
const APP_RETURN = 'checkpoint://link'
const PROVIDERS = new Set(['steam'])
const RESULTS = new Set(['ok', 'invalid', 'expired', 'already_linked', 'error'])
const TIMEOUT_MS = 10000
const MAX_QUERY = 4096
const MAX_CODE = 2048
// Whitespace or an ASCII / C1 control character anywhere in a code.
const CODE_BAD = /[\s\u0000-\u001f\u007f-\u009f]/

function first(value) {
  return Array.isArray(value) ? value[0] : value
}

// Rebuild Steam's query from everything except the rewrite's own `p`.
function steamQuery(query) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query || {})) {
    if (key === 'p') continue
    for (const v of Array.isArray(value) ? value : [value]) params.append(key, String(v))
  }
  return params.toString()
}

async function complete(req) {
  const provider = first(req.query?.p)
  if (!PROVIDERS.has(provider)) return 'error'
  const query = steamQuery(req.query)
  if (!query || query.length > MAX_QUERY) return 'invalid'

  try {
    const res = await fetch(FUNCTION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'complete', provider, query }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const data = await res.json().catch(() => null)
    if (data?.ok === true) return 'ok'
    return RESULTS.has(data?.error) ? data.error : 'error'
  } catch {
    return 'error'
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Robots-Tag', 'noindex')

  if (req.method !== 'GET') {
    res.statusCode = 405
    res.setHeader('Allow', 'GET')
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.end('Method not allowed')
    return
  }

  let location
  if (first(req.query?.p) === 'xbox') {
    // Same check as platform-link's validClaimCode (web/ shares no module with supabase/).
    const code = first(req.query?.code)
    const usable = typeof code === 'string' && code.length >= 1 && code.length <= MAX_CODE && !CODE_BAD.test(code)
    location = usable
      ? `${APP_RETURN}/xbox?code=${encodeURIComponent(code)}`
      : `${APP_RETURN}/xbox?result=error`
  } else {
    location = `${APP_RETURN}/steam?result=${await complete(req)}`
  }
  res.statusCode = 302
  res.setHeader('Location', location)
  res.end()
}
