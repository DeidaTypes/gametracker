// supabase/functions/_shared/xbox.js
//
// Pure Xbox helpers shared by platform-link and platform-sync. No Deno,
// network or database APIs, so node:test can import it directly
// (xbox.test.js next to it).
//
// Linking: "Sign in with Xbox" through OpenXBL's app sign-in (docs tag "app",
// read Dec 8 2026). The person signs in with Microsoft; OpenXBL sends the
// browser to getcheckpoint.app/link/xbox?code=<one-time code>; platform-link
// POSTs { code, app_key } to /app/claim and gets { xuid, gamertag, avatar, ... }.
// claimFrom() keeps only xuid, gamertag and avatar: the per-user app_key and
// the email never leave it.
//
// Every shape below is what the OpenXBL probe of Dec 6 2026 returned:
//   GET  /account/{xuid}                 content.profileUsers[0].settings
//   GET  /achievements/player/{xuid}     content.titles[] (every title, one call)
//   GET  /achievements/player/{xuid}/{titleId}          modern title
//   GET  /achievements/player/{xuid}/title/{titleId}    legacy title, then
//   GET  /achievements/x360/{xuid}/title/{titleId}      legacy fallback
//   POST /player/stats                   MinutesPlayed per titleId

import { igdbSearchTerm, normalizeTitle } from './psn.js'

export { igdbSearchTerm }

export const XBL_BASE = 'https://api.xbl.io/v2'

/** OpenXBL's app sign-in endpoints: /auth/{publicKey} and POST /claim. */
export const XBL_APP_BASE = 'https://api.xbl.io/app'

// IGDB platform ids: Xbox One, Xbox Series X|S, Xbox 360, PC.
export const XBOX_PLATFORMS = new Set([49, 169, 12, 6])

/** Most titles one /player/stats call asks about, and most such calls in one pass. */
export const PLAYTIME_POST_TITLES = 25
export const PLAYTIME_POSTS_MAX = 4

/** The account profile (handle, avatar, Gamerscore baseline) is re-read at most this often. */
export const ACCOUNT_REFRESH_MS = 7 * 24 * 60 * 60 * 1000

const DIGITS = /^\d{1,20}$/
const CLAIM_CODE_MAX = 2048
const GAMERTAG_MAX = 64
// Whitespace or an ASCII / C1 control character anywhere in a claim code.
const CLAIM_CODE_BAD = /[\s\u0000-\u001f\u007f-\u009f]/
// Xbox 360 launched in 2005: anything earlier is the 0001-01-01 placeholder
// or a fake date on a locked 360 item.
const MIN_UNLOCK_YEAR = 2005
const LEGACY_MEDIA_TYPES = new Set(['Xbox360Game', 'XboxArcadeGame'])

// Account settings this app ever reads. RealName, RealNameOverride, Location
// and the rest never leave settingsMap.
const SETTINGS_READ = new Set([
  'Gamertag',
  'ModernGamertag',
  'UniqueModernGamertag',
  'GameDisplayPicRaw',
  'Gamerscore',
  'Bio',
])

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

function numeric(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** A non-negative whole number from a number or numeric string, else 0. */
function whole(v) {
  const n = numeric(v)
  return n !== null && n >= 0 ? Math.floor(n) : 0
}

/** An ISO string for a parseable date from 2005 on, else null. */
function isoOrNull(v) {
  if (typeof v !== 'string') return null
  const ms = Date.parse(v)
  if (!Number.isFinite(ms)) return null
  if (new Date(ms).getUTCFullYear() < MIN_UNLOCK_YEAR) return null
  return new Date(ms).toISOString()
}

const httpsOrNull = (v) => (typeof v === 'string' && v.startsWith('https://') ? v : null)

/** An Xbox user id (xuid) or title id: digits only. */
export function validXuid(s) {
  return typeof s === 'string' && DIGITS.test(s)
}

/**
 * OpenXBL answers either a plain body or an envelope { content, code } where
 * code is the upstream status (usually inside an HTTP 200). Either way:
 * { code, content }.
 */
export function unwrap(httpStatus, body) {
  if (isObject(body) && 'content' in body && 'code' in body) {
    const code = numeric(body.code)
    if (code !== null) return { code, content: body.content }
  }
  return { code: httpStatus, content: body }
}

/** content.profileUsers[0] (lookup and account share this shape), or null. */
function firstProfile(content) {
  const user = Array.isArray(content?.profileUsers) ? content.profileUsers[0] : null
  return isObject(user) ? user : null
}

/** The profile's xuid when it is digits, else null. */
export function profileXuid(content) {
  const id = firstProfile(content)?.id
  const text = typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : id
  return validXuid(text) ? text : null
}

/**
 * id -> value for the settings this app reads (see SETTINGS_READ), from
 * content.profileUsers[0].settings[{ id, value }].
 */
export function settingsMap(accountContent) {
  const out = {}
  const settings = firstProfile(accountContent)?.settings
  for (const s of Array.isArray(settings) ? settings : []) {
    if (typeof s?.id === 'string' && SETTINGS_READ.has(s.id) && typeof s.value === 'string') {
      out[s.id] = s.value
    }
  }
  return out
}

/** GET target of the Microsoft sign-in (Checkpoint's Azure app). Null without a key. */
export function xboxAuthUrl(publicKey) {
  if (typeof publicKey !== 'string' || publicKey.trim() === '') return null
  return `${XBL_APP_BASE}/auth/${encodeURIComponent(publicKey.trim())}`
}

/** A one-time sign-in code: 1-2048 characters, no whitespace or control characters. */
export function validClaimCode(s) {
  return typeof s === 'string' && s.length >= 1 && s.length <= CLAIM_CODE_MAX && !CLAIM_CODE_BAD.test(s)
}

/**
 * { xuid, gamertag, avatarUrl } from POST /app/claim's content, or null.
 * xuid must be digits; the gamertag is trimmed to 1-64 characters; avatarUrl
 * only when https. The answer's app_key (a per-user key) and email are never
 * copied into the result.
 */
export function claimFrom(content) {
  if (!isObject(content)) return null
  const xuid = typeof content.xuid === 'number' && Number.isSafeInteger(content.xuid)
    ? String(content.xuid)
    : content.xuid
  if (!validXuid(xuid)) return null
  const gamertag = typeof content.gamertag === 'string' ? content.gamertag.trim() : ''
  if (gamertag.length < 1 || gamertag.length > GAMERTAG_MAX) return null
  return { xuid, gamertag, avatarUrl: httpsOrNull(content.avatar) }
}

function isLegacy(t) {
  if (LEGACY_MEDIA_TYPES.has(t?.mediaItemType)) return true
  return Array.isArray(t?.devices) && t.devices.length === 1 && t.devices[0] === 'Xbox360'
}

/**
 * The title list as [{ id, name, lastPlayedAt, currentGamerscore,
 * totalGamerscore, currentAchievements, totalAchievements, legacy }]. Titles
 * with totalGamerscore 0 (no achievements) are skipped. mediaItemType
 * 'Application' includes real games, so it is never used to drop a title.
 */
export function titlesFrom(content) {
  const list = Array.isArray(content?.titles) ? content.titles : Array.isArray(content) ? content : []
  const out = []
  const seen = new Set()
  for (const t of list) {
    const id = typeof t?.titleId === 'number' && Number.isSafeInteger(t.titleId) ? String(t.titleId) : t?.titleId
    if (!validXuid(id) || seen.has(id)) continue
    const name = typeof t.name === 'string' ? t.name.trim() : ''
    const a = isObject(t.achievement) ? t.achievement : {}
    const totalGamerscore = whole(a.totalGamerscore)
    if (!name || totalGamerscore === 0) continue
    seen.add(id)
    out.push({
      id,
      name,
      lastPlayedAt: isoOrNull(t.titleHistory?.lastTimePlayed),
      currentGamerscore: whole(a.currentGamerscore),
      totalGamerscore,
      currentAchievements: whole(a.currentAchievements),
      totalAchievements: whole(a.totalAchievements),
      legacy: isLegacy(t),
    })
  }
  return out
}

/** Sum of currentGamerscore over a title list. */
export function titleGamerscoreSum(titles) {
  let sum = 0
  for (const t of Array.isArray(titles) ? titles : []) sum += whole(t?.currentGamerscore)
  return sum
}

/**
 * True when the account profile should be read again: never read (accountAt
 * missing or not a date), 7 days or more ago, or dated in the future.
 */
export function accountDue(accountAt, now = Date.now()) {
  const at = typeof accountAt === 'string' ? Date.parse(accountAt) : NaN
  if (!Number.isFinite(at)) return true
  return at > now || now - at >= ACCOUNT_REFRESH_MS
}

/**
 * Gamerscore without calling /account: the account's Gamerscore when it was
 * last read, plus how much the title list's total has grown since
 *   accountGamerscore + (sum of currentGamerscore now - titleSumAtAccount).
 * Never below 0. Null when the stored baseline is not usable.
 */
export function gamerscoreFromDelta(accountGamerscore, titleSumAtAccount, titles) {
  const base = numeric(accountGamerscore)
  const then = numeric(titleSumAtAccount)
  if (base === null || then === null || base < 0 || then < 0) return null
  return Math.max(0, Math.round(base + (titleGamerscoreSum(titles) - then)))
}

/** What a title looked like the last time its achievements were read. */
export function xboxSignature(t) {
  return `${t.lastPlayedAt || ''}|${t.currentGamerscore}`
}

/**
 * Ids of titles whose signature differs from `seen` (id -> signature),
 * most recently played first; never-played titles last, ties by id.
 */
export function changedXboxTitles(titles, seen) {
  const last = isObject(seen) ? seen : {}
  const when = (t) => Date.parse(t.lastPlayedAt) || 0
  return (Array.isArray(titles) ? titles : [])
    .filter((t) => last[t.id] !== xboxSignature(t))
    .sort((a, b) => when(b) - when(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((t) => t.id)
}

/**
 * One title's achievements as [{ achievementId, name, description, iconUrl,
 * percent, unlocked, unlockedAt, gamerscore }].
 *   modern (legacy false): progressState 'Achieved', mediaAssets Icon url,
 *     rewards Gamerscore value (string).
 *   legacy: the Xbox 360 shape: unlocked boolean, gamerscore, no icon url
 *     (imageId is not a URL and is not turned into one).
 * unlockedAt only for an unlocked item dated 2005 or later.
 */
export function achievementsFrom(content, legacy) {
  const list = Array.isArray(content?.achievements) ? content.achievements : Array.isArray(content) ? content : []
  const out = []
  const seen = new Set()
  for (const a of list) {
    const rawId = typeof a?.id === 'number' ? String(a.id) : a?.id
    const name = typeof a?.name === 'string' ? a.name.trim() : ''
    if (typeof rawId !== 'string' || !rawId.trim() || !name || seen.has(rawId)) continue
    seen.add(rawId)

    const unlocked = legacy ? a.unlocked === true : a.progressState === 'Achieved'
    const percent = numeric(a.rarity?.currentPercentage)
    const reward = (Array.isArray(a.rewards) ? a.rewards : []).find((r) => r?.type === 'Gamerscore')
    const score = numeric(legacy ? a.gamerscore : reward?.value)
    const icon = legacy
      ? null
      : (Array.isArray(a.mediaAssets) ? a.mediaAssets : []).find((m) => m?.type === 'Icon' && httpsOrNull(m.url))

    out.push({
      achievementId: rawId.trim(),
      name,
      description: typeof a.description === 'string' && a.description.trim() ? a.description.trim() : null,
      iconUrl: icon ? icon.url : null,
      percent: percent !== null && percent >= 0 && percent <= 100 ? Math.round(percent * 100) / 100 : null,
      unlocked,
      unlockedAt: unlocked ? isoOrNull(a.progression?.timeUnlocked ?? a.timeUnlocked) : null,
      gamerscore: score !== null && score >= 0 ? Math.round(score) : null,
    })
  }
  return out
}

/**
 * The achievement counts for one title row.
 *   rows = what achievementsFrom returned for the title (may be empty).
 *   listUnlocked / listTotal = currentAchievements / totalAchievements from
 *   the title list. Xbox reports totalAchievements 0 for Xbox One and Series
 *   titles, so the list total cannot be trusted on its own.
 * rows not empty: total = max(rows.length, listTotal), unlocked = how many
 *   rows are unlocked, capped at total.
 * rows empty: the list's own numbers. A total of 0 with unlocked above 0 means
 *   "total unknown"; it is never raised to match unlocked.
 * Whole, never negative; unlocked never above total once total is known (> 0).
 */
export function xboxTitleCounts(rows, listUnlocked, listTotal) {
  const list = Array.isArray(rows) ? rows : []
  if (list.length === 0) {
    const unlocked = whole(listUnlocked)
    const total = whole(listTotal)
    return { unlocked: total > 0 ? Math.min(unlocked, total) : unlocked, total }
  }
  const total = Math.max(list.length, whole(listTotal))
  const done = list.filter((r) => r?.unlocked === true).length
  return { unlocked: Math.min(total, done), total }
}

/**
 * titleId (string) -> whole minutes of MinutesPlayed from a /player/stats
 * answer: statlistscollection[].stats[] { name, titleid, value } (top level,
 * or inside groups[]). Empty Map when the shape is unknown.
 */
export function minutesFrom(content) {
  const minutes = new Map()
  const collections = []
  if (Array.isArray(content?.statlistscollection)) collections.push(...content.statlistscollection)
  for (const g of Array.isArray(content?.groups) ? content.groups : []) {
    if (Array.isArray(g?.statlistscollection)) collections.push(...g.statlistscollection)
  }
  for (const c of collections) {
    for (const s of Array.isArray(c?.stats) ? c.stats : []) {
      if (s?.name !== 'MinutesPlayed') continue
      const rawId = s.titleid ?? s.titleId
      const id = typeof rawId === 'number' && Number.isSafeInteger(rawId) ? String(rawId) : rawId
      const value = numeric(s.value)
      if (!validXuid(id) || value === null || value < 0) continue
      minutes.set(id, Math.max(minutes.get(id) ?? 0, Math.round(value)))
    }
  }
  return minutes
}

function platformIds(game) {
  return (Array.isArray(game?.platforms) ? game.platforms : [])
    .map((p) => Number(p && typeof p === 'object' ? p.id : p))
}

/**
 * The single IGDB game whose name or an alternative name normalizes equal to
 * the Xbox title and that is on an Xbox One / Series / 360 or PC platform.
 * None or more than one -> null: a wrong match is worse than no match.
 */
export function pickIgdbForXbox(name, igdbGames) {
  const target = normalizeTitle(name)
  if (!target) return null
  const ids = new Set()
  for (const game of Array.isArray(igdbGames) ? igdbGames : []) {
    const id = Number(game?.id)
    if (!Number.isInteger(id) || id <= 0) continue
    if (!platformIds(game).some((p) => XBOX_PLATFORMS.has(p))) continue
    const names = [game.name, ...(Array.isArray(game.alternative_names) ? game.alternative_names.map((a) => a?.name) : [])]
    if (names.some((n) => normalizeTitle(n) === target)) ids.add(id)
  }
  return ids.size === 1 ? [...ids][0] : null
}

// ── Request paths (relative to XBL_BASE) ─────────────────────────────────────

/** GET /account/{xuid}. */
export function accountPath(xuid) {
  return validXuid(xuid) ? `/account/${xuid}` : null
}

/** GET /achievements/player/{xuid}: the whole title list. */
export function titlesPath(xuid) {
  return validXuid(xuid) ? `/achievements/player/${xuid}` : null
}

/** GET /achievements/player/{xuid}/{titleId}: a modern title's achievements. */
export function modernAchievementsPath(xuid, titleId) {
  return validXuid(xuid) && validXuid(titleId) ? `/achievements/player/${xuid}/${titleId}` : null
}

/** GET /achievements/player/{xuid}/title/{titleId}: a legacy title's achievements. */
export function legacyAchievementsPath(xuid, titleId) {
  return validXuid(xuid) && validXuid(titleId) ? `/achievements/player/${xuid}/title/${titleId}` : null
}

/** GET /achievements/x360/{xuid}/title/{titleId}: the Xbox 360 fallback (earned only). */
export function x360AchievementsPath(xuid, titleId) {
  return validXuid(xuid) && validXuid(titleId) ? `/achievements/x360/${xuid}/title/${titleId}` : null
}

/**
 * Title ids split into the /player/stats calls one pass sends: batches of
 * PLAYTIME_POST_TITLES, at most PLAYTIME_POSTS_MAX of them (the first ids win,
 * so pass them most recently played first).
 */
export function playtimeBatches(titleIds) {
  const ids = (Array.isArray(titleIds) ? titleIds : []).filter(validXuid)
  const batches = []
  for (let i = 0; i < ids.length && batches.length < PLAYTIME_POSTS_MAX; i += PLAYTIME_POST_TITLES) {
    batches.push(ids.slice(i, i + PLAYTIME_POST_TITLES))
  }
  return batches
}

/**
 * POST /player/stats for MinutesPlayed, one stats entry per title (at most
 * PLAYTIME_POST_TITLES). Null without a valid xuid or any valid title id.
 */
export function playtimeRequest(xuid, titleIds) {
  if (!validXuid(xuid)) return null
  const ids = (Array.isArray(titleIds) ? titleIds : []).filter(validXuid).slice(0, PLAYTIME_POST_TITLES)
  if (ids.length === 0) return null
  return {
    method: 'POST',
    path: '/player/stats',
    body: { xuids: [xuid], stats: ids.map((titleId) => ({ name: 'MinutesPlayed', titleId })) },
  }
}
