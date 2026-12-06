// supabase/functions/_shared/psn.js
//
// Pure PlayStation helpers shared by platform-link and platform-sync. No Deno,
// network or database APIs, so node:test can import it directly
// (psn.test.js next to it).
//
// Linking: the user puts a one-time code (newLinkCode) in their PSN "About me";
// platform-link reads that profile with Checkpoint's own PSN session and links
// only when aboutMeHasCode() finds it.
//
// The request builders below reproduce psn-api 2.18.0 exactly (base URLs,
// paths, query parameters and their order), so the edge functions can call
// PSN with their own timeout, throttle and retry. psn-api's `call` hides the
// HTTP status and has no timeout.

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_SHAPE = /^CP-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/i
const ONLINE_ID = /^[A-Za-z][A-Za-z0-9_-]{2,15}$/
const ACCOUNT_ID = /^\d{1,20}$/
const NP_COMMUNICATION_ID = /^[A-Za-z0-9_]{1,32}$/
const GRADES = new Set(['bronze', 'silver', 'gold', 'platinum'])

// IGDB platform ids: PS3, PS Vita, PS4, PS VR, PS5.
export const PLAYSTATION_PLATFORMS = new Set([9, 46, 48, 165, 167])

/** "CP-" + 4 characters; 32 divides 256, so byte % 32 is unbiased. */
export function newLinkCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(4))
  let code = 'CP-'
  for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length]
  return code
}

export function isLinkCode(code) {
  return typeof code === 'string' && CODE_SHAPE.test(code)
}

/** PSN online ID: 3-16 letters, digits, - and _, starting with a letter. */
export function validOnlineId(s) {
  return typeof s === 'string' && ONLINE_ID.test(s)
}

export function validAccountId(s) {
  return typeof s === 'string' && ACCOUNT_ID.test(s)
}

/**
 * True when `code` appears in the About me as a whole token, any case.
 * Letters, digits, - and _ on either side make it a different token, so
 * "CP-7Q4KX" or "XCP-7Q4K" never count as "CP-7Q4K".
 */
export function aboutMeHasCode(aboutMe, code) {
  if (typeof aboutMe !== 'string' || !isLinkCode(code)) return false
  const token = /[A-Za-z0-9_-]/
  const text = aboutMe.toUpperCase()
  const needle = code.toUpperCase()
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + 1)) {
    const before = i > 0 ? text[i - 1] : ''
    const after = text[i + needle.length] ?? ''
    if (!token.test(before) && !token.test(after)) return true
  }
  return false
}

function count(v) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/** { total, unlocked } summed over bronze/silver/gold/platinum. */
export function trophyTotals(defined, earned) {
  const sum = (counts) => {
    const c = counts && typeof counts === 'object' ? counts : {}
    return count(c.bronze) + count(c.silver) + count(c.gold) + count(c.platinum)
  }
  return { total: sum(defined), unlocked: sum(earned) }
}

export function gradeFromType(t) {
  if (typeof t !== 'string') return null
  const grade = t.trim().toLowerCase()
  return GRADES.has(grade) ? grade : null
}

/** PSN's trophyEarnedRate ('12.3') as a 0-100 number, else null. */
export function rateToPercent(rate) {
  if (typeof rate === 'string' && rate.trim() === '') return null
  if (typeof rate !== 'string' && typeof rate !== 'number') return null
  const value = Number(rate)
  if (!Number.isFinite(value) || value < 0 || value > 100) return null
  return Math.round(value * 100) / 100
}

/**
 * Lowercase, drop ™ ® © and (TM) (R) (C), drop the words "trophies" and
 * "trophy set", punctuation to spaces, collapse spaces.
 */
export function normalizeTitle(s) {
  if (typeof s !== 'string') return ''
  return s
    .toLowerCase()
    .replace(/[™®©]/g, ' ')
    .replace(/\((?:tm|r|c)\)/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\btrophy set\b/g, ' ')
    .replace(/\btrophies\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The trophy title as an IGDB search term: no trademark marks, quotes or backslashes. */
export function igdbSearchTerm(s) {
  if (typeof s !== 'string') return ''
  return s
    .replace(/[™®©]/g, ' ')
    .replace(/\((?:tm|r|c)\)/gi, ' ')
    .replace(/["\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function platformIds(game) {
  return (Array.isArray(game?.platforms) ? game.platforms : [])
    .map((p) => Number(p && typeof p === 'object' ? p.id : p))
}

/**
 * The single IGDB game whose name or an alternative name normalizes equal to
 * the PSN title and that is on a PlayStation platform. None or more than one
 * -> null: a wrong match is worse than no match.
 */
export function pickIgdbByName(psnTitle, igdbGames) {
  const target = normalizeTitle(psnTitle)
  if (!target) return null
  const ids = new Set()
  for (const game of Array.isArray(igdbGames) ? igdbGames : []) {
    const id = Number(game?.id)
    if (!Number.isInteger(id) || id <= 0) continue
    if (!platformIds(game).some((p) => PLAYSTATION_PLATFORMS.has(p))) continue
    const names = [game.name, ...(Array.isArray(game.alternative_names) ? game.alternative_names.map((a) => a?.name) : [])]
    if (names.some((n) => normalizeTitle(n) === target)) ids.add(id)
  }
  return ids.size === 1 ? [...ids][0] : null
}

/**
 * npCommunicationIds worth re-reading: lastUpdatedDateTime newer than what
 * `seen` (npCommunicationId -> lastUpdatedDateTime) recorded on the previous
 * pass. Never-seen titles always count. Newest first.
 */
export function changedTitles(trophyTitles, seen) {
  const lastSeen = seen && typeof seen === 'object' ? seen : {}
  return (Array.isArray(trophyTitles) ? trophyTitles : [])
    .filter((t) => typeof t?.npCommunicationId === 'string' && NP_COMMUNICATION_ID.test(t.npCommunicationId))
    .map((t) => ({ id: t.npCommunicationId, updated: Date.parse(t.lastUpdatedDateTime) || 0 }))
    .filter(({ id, updated }) => {
      const prior = lastSeen[id]
      return prior == null || updated > (Date.parse(prior) || 0)
    })
    .sort((a, b) => b.updated - a.updated || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(({ id }) => id)
}

/** PSN's own value, which getTitleTrophies needs: 'trophy2' for PS5, 'trophy' for PS3/PS4/Vita. */
export function serviceNameFor(title) {
  return title?.npServiceName === 'trophy2' ? 'trophy2' : 'trophy'
}

/** A private trophy list: HTTP 403, or PSN's "Not permitted by access control". */
export function isPrivacyError(status, data) {
  if (status === 403) return true
  const message = data?.error?.message
  return typeof message === 'string' && /not permitted|access control/i.test(message)
}

// ── PSN requests, as psn-api 2.18.0 builds them ──────────────────────────────
// Base URLs: src/trophy/TROPHY_BASE_URL.ts, src/user/USER_BASE_URL.ts
// (USER_LEGACY_BASE_URL), src/search/SEARCH_BASE_URL.ts.
export const TROPHY_BASE_URL = 'https://m.np.playstation.com/api/trophy'
export const USER_LEGACY_BASE_URL = 'https://us-prof.np.community.playstation.net/userProfile/v1/users'
export const SEARCH_BASE_URL = 'https://m.np.playstation.com/api/search'

// src/user/getProfileFromUserName.ts
const PROFILE_FIELDS = [
  'npId,onlineId,accountId,avatarUrls,plus,aboutMe,languagesUsed',
  'trophySummary(@default,level,progress,earnedTrophies)',
  'isOfficiallyVerified,personalDetail(@default,profilePictureUrls),personalDetailSharing,personalDetailSharingRequestMessageFlag',
  'primaryOnlineStatus,presences(@default,@titleInfo,platform,lastOnlineDate,hasBroadcastData)',
  'requestMessageFlag,blocking,friendRelation,following,consoleAvailability',
].join(',')

function withQuery(url, params) {
  const query = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined) query.set(k, String(v))
  const qs = query.toString()
  return qs ? `${url}?${qs}` : url
}

/** GET; src/user/getProfileFromUserName.ts. Null for an invalid online ID. */
export function profileRequest(onlineId) {
  if (!validOnlineId(onlineId)) return null
  return { method: 'GET', url: withQuery(`${USER_LEGACY_BASE_URL}/${onlineId}/profile2`, { fields: PROFILE_FIELDS }) }
}

/** POST; src/search/makeUniversalSearch.ts with domain 'SocialAllAccounts'. */
export function universalSearchRequest(searchTerm) {
  if (typeof searchTerm !== 'string' || !searchTerm) return null
  return {
    method: 'POST',
    url: `${SEARCH_BASE_URL}/v1/universalSearch`,
    body: { searchTerm, domainRequests: [{ domain: 'SocialAllAccounts' }] },
  }
}

/** GET; src/trophy/user/getUserTitles.ts. */
export function userTitlesRequest(accountId, { limit, offset } = {}) {
  if (!validAccountId(accountId)) return null
  return { method: 'GET', url: withQuery(`${TROPHY_BASE_URL}/v1/users/${accountId}/trophyTitles`, { limit, offset }) }
}

/** GET; src/trophy/title/getTitleTrophies.ts, trophyGroupId 'all'. */
export function titleTrophiesRequest(npCommunicationId, { npServiceName, limit, offset } = {}) {
  if (typeof npCommunicationId !== 'string' || !NP_COMMUNICATION_ID.test(npCommunicationId)) return null
  return {
    method: 'GET',
    url: withQuery(
      `${TROPHY_BASE_URL}/v1/npCommunicationIds/${npCommunicationId}/trophyGroups/all/trophies`,
      { npServiceName, limit, offset },
    ),
  }
}

/** GET; src/trophy/user/getUserTrophiesEarnedForTitle.ts, trophyGroupId 'all'. */
export function userTrophiesEarnedRequest(accountId, npCommunicationId, { npServiceName, limit, offset } = {}) {
  if (!validAccountId(accountId)) return null
  if (typeof npCommunicationId !== 'string' || !NP_COMMUNICATION_ID.test(npCommunicationId)) return null
  return {
    method: 'GET',
    url: withQuery(
      `${TROPHY_BASE_URL}/v1/users/${accountId}/npCommunicationIds/${npCommunicationId}/trophyGroups/all/trophies`,
      { npServiceName, limit, offset },
    ),
  }
}

/** The accountId for an online ID from a SocialAllAccounts search: exact (case-insensitive) onlineId only. */
export function accountIdFromSearch(data, onlineId) {
  if (typeof onlineId !== 'string') return null
  const wanted = onlineId.toLowerCase()
  for (const domain of Array.isArray(data?.domainResponses) ? data.domainResponses : []) {
    for (const r of Array.isArray(domain?.results) ? domain.results : []) {
      const meta = r?.socialMetadata
      if (typeof meta?.onlineId === 'string' && meta.onlineId.toLowerCase() === wanted && validAccountId(meta.accountId)) {
        return meta.accountId
      }
    }
  }
  return null
}

/** Largest https avatar from a profile's avatarUrls, else null. */
export function pickAvatar(avatarUrls) {
  const order = ['xl', 'l', 'm', 's']
  const list = (Array.isArray(avatarUrls) ? avatarUrls : [])
    .filter((a) => typeof a?.avatarUrl === 'string' && a.avatarUrl.startsWith('https://'))
  list.sort((a, b) => {
    const ia = order.indexOf(String(a.size).toLowerCase())
    const ib = order.indexOf(String(b.size).toLowerCase())
    return (ia === -1 ? order.length : ia) - (ib === -1 ? order.length : ib)
  })
  return list[0]?.avatarUrl ?? null
}

// ── Headline numbers and playtime ────────────────────────────────────────────
// src/trophy/user/getUserTrophyProfileSummary.ts and src/user/getUserPlayedGames.ts
// (psn-api 2.18.0). Played games live on the gamelist host, not the trophy host.
export const USER_GAMES_BASE_URL = 'https://m.np.playstation.com/api/gamelist/v2/users'

/** GET; getUserTrophyProfileSummary. Null for an invalid account ID. */
export function trophySummaryRequest(accountId) {
  if (!validAccountId(accountId)) return null
  return { method: 'GET', url: `${TROPHY_BASE_URL}/v1/users/${accountId}/trophySummary` }
}

/** GET; getUserPlayedGames, PS4 and PS5 games only. Null for an invalid account ID. */
export function playedGamesRequest(accountId, { limit, offset } = {}) {
  if (!validAccountId(accountId)) return null
  return {
    method: 'GET',
    url: withQuery(`${USER_GAMES_BASE_URL}/${accountId}/titles`, {
      categories: 'ps4_game,ps5_native_game',
      limit,
      offset,
    }),
  }
}

const DURATION = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/

/**
 * An ISO 8601 duration "P[nD]T[nH][nM][nS]" as whole minutes (rounded).
 * "PT228H56M33S" -> 13737. Anything that is not such a string -> null.
 */
export function durationToMinutes(s) {
  if (typeof s !== 'string' || s === 'P' || s.endsWith('T')) return null
  const m = DURATION.exec(s)
  if (!m) return null
  const [, d, h, min, sec] = m
  const minutes = (Number(d) || 0) * 1440 + (Number(h) || 0) * 60 + (Number(min) || 0) + (Number(sec) || 0) / 60
  return Number.isFinite(minutes) ? Math.round(minutes) : null
}

/**
 * The trophy summary as the stats stored for the profile:
 * { trophy_level, tier, progress, earned }. Null when the level is not an
 * integer 1-999. tier (1-10) and progress (0-100) are left out when missing
 * or unusable rather than invented.
 */
export function summaryToStats(data) {
  const raw = data?.trophyLevel
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  const text = String(raw).trim()
  if (!/^\d{1,4}$/.test(text)) return null
  const level = Number(text)
  if (level < 1 || level > 999) return null

  const stats = { trophy_level: level }
  const tier = Number(data?.tier)
  if (Number.isInteger(tier) && tier >= 1 && tier <= 10) stats.tier = tier
  const progress = typeof data?.progress === 'number' || typeof data?.progress === 'string' ? Number(data.progress) : NaN
  if (Number.isFinite(progress)) stats.progress = Math.min(100, Math.max(0, Math.round(progress)))
  const earned = data?.earnedTrophies && typeof data.earnedTrophies === 'object' ? data.earnedTrophies : {}
  stats.earned = {
    bronze: count(earned.bronze),
    silver: count(earned.silver),
    gold: count(earned.gold),
    platinum: count(earned.platinum),
  }
  return stats
}

const PLAYED_CATEGORY_PLATFORM = { ps5_native_game: 'PS5', ps4_game: 'PS4' }

function platformList(title) {
  return typeof title?.trophyTitlePlatform === 'string'
    ? title.trophyTitlePlatform.split(',').map((p) => p.trim().toUpperCase())
    : []
}

/**
 * PlayStation playtime per trophy title: [{ id, minutes, last_played_at }].
 * A played PS5 / PS4 game matches only the single trophy title whose
 * normalized name equals its own and whose platform list includes the game's
 * platform; zero or several candidates -> skipped (a wrong match is worse than
 * none). Entries that land on one trophy title are summed, last_played_at =
 * the latest valid lastPlayedDateTime (ISO) or null.
 */
export function matchPlaytime(playedTitles, trophyTitles) {
  const trophies = (Array.isArray(trophyTitles) ? trophyTitles : [])
    .map((t) => ({ id: t?.npCommunicationId, name: normalizeTitle(t?.trophyTitleName), platforms: platformList(t) }))
    .filter((t) => t.name)

  const byId = new Map()
  for (const played of Array.isArray(playedTitles) ? playedTitles : []) {
    const platform = PLAYED_CATEGORY_PLATFORM[played?.category]
    if (!platform) continue
    const name = normalizeTitle(typeof played.name === 'string' && played.name.trim() ? played.name : played.localizedName)
    if (!name) continue
    const minutes = durationToMinutes(played.playDuration)
    if (minutes === null) continue

    const candidates = trophies.filter((t) => t.name === name && t.platforms.includes(platform))
    if (candidates.length !== 1 || typeof candidates[0].id !== 'string' || !candidates[0].id) continue
    const id = candidates[0].id

    const when = Date.parse(played.lastPlayedDateTime)
    const entry = byId.get(id) || { id, minutes: 0, last: null }
    entry.minutes += minutes
    if (Number.isFinite(when) && (entry.last === null || when > entry.last)) entry.last = when
    byId.set(id, entry)
  }
  return [...byId.values()].map((e) => ({
    id: e.id,
    minutes: e.minutes,
    last_played_at: e.last === null ? null : new Date(e.last).toISOString(),
  }))
}
