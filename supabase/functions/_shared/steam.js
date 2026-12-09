// supabase/functions/_shared/steam.js
//
// Pure Steam helpers shared by platform-link and platform-sync. No Deno,
// network or database APIs, so node:test can import it directly
// (steam.test.js next to it).
//
// Sign-in is Steam's OpenID 2.0 provider. Steam is the only party that can
// say which SteamID signed in, so readOpenIdReturn() only shape-checks the
// return; the caller must still POST checkAuthBody() back to Steam and accept
// the link only when isValidCheckAuth() is true.

export const STEAM_OPENID_ENDPOINT = 'https://steamcommunity.com/openid/login'
export const RETURN_TO_BASE = 'https://getcheckpoint.app/link/steam?s='
const REALM = 'https://getcheckpoint.app'
const OPENID_NS = 'http://specs.openid.net/auth/2.0'
const IDENTIFIER_SELECT = 'http://specs.openid.net/auth/2.0/identifier_select'
const CLAIMED_ID = /^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/
const NONCE_OK = /^[A-Za-z0-9_-]{1,128}$/

// Steam's check_authentication only vouches for the fields listed in
// openid.signed. Anything we act on has to be among them, or a forger could
// swap an unsigned field and still get is_valid:true.
const MUST_BE_SIGNED = ['op_endpoint', 'claimed_id', 'identity', 'return_to', 'response_nonce']

export function openIdLoginUrl(nonce) {
  const params = new URLSearchParams({
    'openid.ns': OPENID_NS,
    'openid.mode': 'checkid_setup',
    'openid.return_to': RETURN_TO_BASE + nonce,
    'openid.realm': REALM,
    'openid.identity': IDENTIFIER_SELECT,
    'openid.claimed_id': IDENTIFIER_SELECT,
  })
  return `${STEAM_OPENID_ENDPOINT}?${params.toString()}`
}

function toParams(input) {
  if (input instanceof URLSearchParams) return input
  if (typeof input === 'string') return new URLSearchParams(input.replace(/^\?/, ''))
  if (input && typeof input === 'object') {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(input)) {
      for (const v of Array.isArray(value) ? value : [value]) params.append(key, String(v))
    }
    return params
  }
  return new URLSearchParams()
}

// A repeated key lets our check read one value while Steam verifies another.
function hasDuplicateKeys(params) {
  const keys = new Set()
  for (const key of params.keys()) {
    if (keys.has(key)) return true
    keys.add(key)
  }
  return false
}

/**
 * Shape-check the query Steam sends back to the return page.
 * Accepts a raw query string, URLSearchParams or a plain object.
 * Returns { nonce, steamId } or { error: 'invalid' }.
 */
export function readOpenIdReturn(input) {
  const invalid = { error: 'invalid' }
  const params = toParams(input)
  if (hasDuplicateKeys(params)) return invalid

  if (params.get('openid.ns') !== OPENID_NS) return invalid
  if (params.get('openid.mode') !== 'id_res') return invalid
  if (params.get('openid.op_endpoint') !== STEAM_OPENID_ENDPOINT) return invalid

  const nonce = params.get('s')
  if (!nonce || !NONCE_OK.test(nonce)) return invalid
  const returnTo = params.get('openid.return_to') || ''
  if (!returnTo.startsWith(RETURN_TO_BASE)) return invalid
  if (returnTo !== RETURN_TO_BASE + nonce) return invalid

  const claimedId = params.get('openid.claimed_id')
  if (!claimedId || claimedId !== params.get('openid.identity')) return invalid
  const match = CLAIMED_ID.exec(claimedId)
  if (!match) return invalid

  const signed = new Set((params.get('openid.signed') || '').split(','))
  if (!MUST_BE_SIGNED.every((field) => signed.has(field))) return invalid
  if (!params.get('openid.sig') || !params.get('openid.assoc_handle')) return invalid

  return { nonce, steamId: match[1] }
}

/** Form body for Steam's check_authentication POST: the same openid.* fields, mode swapped. */
export function checkAuthBody(input) {
  const params = toParams(input)
  const body = new URLSearchParams()
  for (const [key, value] of params) {
    if (key.startsWith('openid.') && !body.has(key)) body.set(key, value)
  }
  body.set('openid.mode', 'check_authentication')
  return body.toString()
}

/** Steam answers in key:value lines; only an exact is_valid:true line counts. */
export function isValidCheckAuth(text) {
  if (typeof text !== 'string') return false
  return text.split('\n').some((line) => line.replace(/\r$/, '') === 'is_valid:true')
}

/**
 * Appids worth re-reading achievements for: played at all, and last played
 * more recently than the time recorded in `seen` (appid -> rtime_last_played)
 * on the previous pass. Never-seen apps always count. Newest first.
 */
export function changedApps(ownedGames, seen) {
  const lastSeen = seen && typeof seen === 'object' ? seen : {}
  return (Array.isArray(ownedGames) ? ownedGames : [])
    .filter((g) => Number(g?.appid) > 0 && Number(g?.playtime_forever) > 0)
    .map((g) => ({ appid: Number(g.appid), played: Number(g.rtime_last_played) || 0 }))
    .filter(({ appid, played }) => {
      const prior = lastSeen[appid]
      return prior == null || played > Number(prior)
    })
    .sort((a, b) => b.played - a.played || a.appid - b.appid)
    .map(({ appid }) => appid)
}

/**
 * appid -> IGDB game id, only where an IGDB external_games entry is a Steam
 * one (external_game_source 1) whose uid is exactly that appid. The first
 * IGDB game listed wins when several claim the same appid.
 */
export function pickIgdbMatches(steamAppIds, igdbGames) {
  const wanted = new Set((Array.isArray(steamAppIds) ? steamAppIds : []).map(String))
  const out = {}
  for (const game of Array.isArray(igdbGames) ? igdbGames : []) {
    const igdbId = Number(game?.id)
    if (!Number.isInteger(igdbId) || igdbId <= 0) continue
    for (const ext of Array.isArray(game.external_games) ? game.external_games : []) {
      if (ext?.external_game_source !== 1) continue
      const uid = String(ext.uid ?? '')
      if (wanted.has(uid) && out[uid] == null) out[uid] = igdbId
    }
  }
  return out
}

/** 32 random bytes, base64url without padding. */
export function newNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** GetSteamLevel's player_level as an integer >= 0, else null. */
export function steamLevelFrom(data) {
  const raw = data?.response?.player_level
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null
  const level = Number(raw)
  return Number.isInteger(level) && level >= 0 ? level : null
}

/**
 * What one GetPlayerAchievements answer means for that one app:
 *   'ok'      200 with an achievements array
 *   'none'    nothing to read for this app (no stats, no achievements, or the
 *             app was refused); write it empty and move on
 *   'private' Steam says the PROFILE is not public (401/403 whose
 *             playerstats.error says so)
 *   'retry'   429, 5xx or no usable response; try again later
 * A 403 alone is not "private": only Steam's own error text says that.
 */
export function steamAchievementOutcome(status, body) {
  const code = Number(status)
  if (status == null || !Number.isInteger(code)) return 'retry'
  if (code === 429 || code >= 500) return 'retry'

  const stats = body && typeof body === 'object' ? body.playerstats : null
  const error = stats && typeof stats.error === 'string' ? stats.error : ''

  if (code === 200) return Array.isArray(stats?.achievements) ? 'ok' : 'none'
  if (code === 400 && /no stats/i.test(error)) return 'none'
  if ((code === 401 || code === 403) && /not public|private/i.test(error)) return 'private'
  if (code >= 400) return 'none'
  return 'retry'
}

/**
 * True only for a SteamError message that says Steam rate limited us
 * ("<method>: status 429"). Timeouts, network errors and 5xx are not.
 */
export function steamErrorIsRateLimit(message) {
  return typeof message === 'string' && /status 429/.test(message)
}

/**
 * Reorders pending appids so games Steam never failed on come first, in their
 * existing order, then failing games by fail count ascending (ties keep their
 * order). appFails is appid -> count. Never drops or adds an appid.
 */
export function orderPendingByFails(pending, appFails) {
  const list = Array.isArray(pending) ? pending : []
  const counts = appFails && typeof appFails === 'object' ? appFails : {}
  const failsOf = (appid) => {
    const n = Number(counts[appid])
    return n > 0 ? n : 0
  }
  return list
    .map((appid, index) => ({ appid, index, fails: failsOf(appid) }))
    .sort((a, b) => a.fails - b.fails || a.index - b.index)
    .map(({ appid }) => appid)
}

/**
 * Appids to stop retrying: those in failedThisRun whose failure count in
 * appFails (appid -> count) has reached `limit`. Only when Steam has answered
 * for this account, either in this run (savedThisRun > 0) or in an earlier one
 * (savedBefore > 0), because then the problem is that one game and not Steam.
 * Otherwise [].
 */
export function appsToGiveUp(failedThisRun, appFails, savedThisRun, savedBefore, limit = 3) {
  if (!(Number(savedThisRun) > 0) && !(Number(savedBefore) > 0)) return []
  const counts = appFails && typeof appFails === 'object' ? appFails : {}
  return (Array.isArray(failedThisRun) ? failedThisRun : [])
    .filter((appid) => Number(counts[appid]) >= limit)
}
