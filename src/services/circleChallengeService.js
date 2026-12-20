import { supabase } from './supabase'
import { coverUrl, imageIdFromCoverUrl } from './igdbImage'

/**
 * Circle challenges (supabase/migrations/20261217120000_challenges.sql).
 *
 * Every read and write goes through an RPC. Each RPC returns one jsonb
 * value. Writes return { data } or { error: { code, hint } } and never
 * throw. challenge_mark_fast is a real refusal with no toast.
 *
 * 'circleChallengesUpdated' fires on window after every successful write.
 */

export const CIRCLE_CHALLENGES_UPDATED_EVENT = 'circleChallengesUpdated'

export const KIND_LABEL = Object.freeze({
  clear_out: 'Clear-Out',
  game_club: 'Game Club',
  achievement_hunt: 'Achievement Hunt',
  house_rules: 'House Rules',
})

const UNIT_MAX = Object.freeze({ days: 365, weeks: 52, months: 12 })

const KNOWN_ERRORS = [
  'challenge_mark_fast',
  'challenge_active_limit',
  'challenge_limit',
  'challenge_full',
  'challenge_over',
  'link_required',
  'account_suspended',
  'content_blocked',
]

const ERROR_TEXT = Object.freeze({
  challenge_limit: "You have reached today's limit for new challenges.",
  challenge_active_limit: 'You are already in 10 challenges. Finish or leave one first.',
  challenge_full: 'This challenge already has 20 players.',
  challenge_over: 'This challenge has already ended.',
  link_required: 'Link Steam, Xbox or PlayStation to start/join an Achievement Hunt.',
  account_suspended: 'This account cannot start a challenge right now.',
  content_blocked: "That can't be posted.",
})

export function kindLabel(kind) {
  return KIND_LABEL[kind] || 'challenge'
}

/** "a Clear-Out" / "an Achievement Hunt". Unknown kinds read "a challenge". */
export function kindWithArticle(kind) {
  const label = kindLabel(kind)
  const article = kind === 'achievement_hunt' ? 'an' : 'a'
  return `${article} ${label}`
}

export function ordinal(n) {
  const v = Math.abs(Number(n)) || 0
  const mod100 = v % 100
  if (mod100 >= 11 && mod100 <= 13) return `${v}th`
  switch (v % 10) {
    case 1: return `${v}st`
    case 2: return `${v}nd`
    case 3: return `${v}rd`
    default: return `${v}th`
  }
}

/** "Thu, Jan 14". Pass weekday:false for "Jan 14". */
export function formatDate(iso, { weekday = true } = {}) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', weekday
    ? { weekday: 'short', month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric' })
}

/** "12 days left" / "3 hours left". Empty when the date is missing. */
export function timeLeft(endsAt) {
  const ms = new Date(endsAt).getTime() - Date.now()
  if (!Number.isFinite(ms)) return ''
  if (ms <= 0) return 'Ending'
  const hour = 60 * 60 * 1000
  const day = 24 * hour
  if (ms < day) {
    const hours = Math.max(1, Math.round(ms / hour))
    return hours === 1 ? '1 hour left' : `${hours} hours left`
  }
  const days = Math.max(1, Math.round(ms / day))
  return days === 1 ? '1 day left' : `${days} days left`
}

/**
 * Local end of day (23:59:59) of today + count days, weeks, or months.
 * Count is clamped: days 1–365, weeks 1–52, months 1–12.
 */
export function endsAtFor(count, unit) {
  const max = UNIT_MAX[unit] || UNIT_MAX.days
  const n = Math.min(max, Math.max(1, Math.trunc(Number(count)) || 1))
  const d = new Date()
  if (unit === 'weeks') d.setDate(d.getDate() + n * 7)
  else if (unit === 'months') d.setMonth(d.getMonth() + n)
  else d.setDate(d.getDate() + n)
  d.setHours(23, 59, 59, 0)
  return d
}

export function unitMax(unit) {
  return UNIT_MAX[unit] || UNIT_MAX.days
}

/** Length of a finished or running challenge, in the unit that divides it. */
export function durationBetween(startsAt, endsAt) {
  const ms = new Date(endsAt).getTime() - new Date(startsAt).getTime()
  if (!Number.isFinite(ms) || ms <= 0) return { count: 4, unit: 'weeks' }
  const days = Math.max(1, Math.round(ms / 86400000))
  if (days % 7 === 0 && days / 7 <= UNIT_MAX.weeks) return { count: days / 7, unit: 'weeks' }
  if (days <= UNIT_MAX.days) return { count: days, unit: 'days' }
  return { count: UNIT_MAX.months, unit: 'months' }
}

/** True when the server will accept this end (1 hour through 366 days). */
export function endIsAllowed(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return false
  const ms = date.getTime() - Date.now()
  const hour = 60 * 60 * 1000
  const day = 24 * hour
  return ms >= hour && ms <= 366 * day
}

function announce() {
  try { window.dispatchEvent(new Event(CIRCLE_CHALLENGES_UPDATED_EVENT)) } catch { /* no window */ }
}

function classify(error) {
  const blob = `${error?.message || ''} ${error?.details || ''} ${error?.hint || ''}`
  const code = KNOWN_ERRORS.find((c) => blob.includes(c)) || 'unknown'
  return { code, hint: typeof error?.hint === 'string' && error.hint.trim() ? error.hint.trim() : null }
}

/** The sentence to toast, or null when the error should be ignored. */
export function challengeErrorText(error) {
  if (!error || error.code === 'challenge_mark_fast') return null
  if (error.hint) return error.hint
  return ERROR_TEXT[error.code] || null
}

function toUser(row) {
  if (!row || !row.id) return null
  return {
    id: row.id,
    username: row.username || null,
    displayName: row.display_name || null,
    avatarUrl: row.avatar_url || null,
    level: row.level ?? null,
  }
}

function toStanding(row) {
  if (!row) return null
  return {
    user: toUser(row.user),
    isMe: !!row.is_me,
    score: Number(row.score) || 0,
    rank: Number(row.rank) || 0,
    lastAt: row.last_at || null,
    status: row.status || null,
    hoursPlayed: row.hours_played == null ? null : Number(row.hours_played),
    progressOverride: row.progress_override == null ? null : Number(row.progress_override),
    hasRating: row.has_rating === true,
    rating: row.rating == null ? null : Number(row.rating),
  }
}

function toCounted(row) {
  if (!row) return null
  return {
    userId: row.user_id || null,
    at: row.at || null,
    igdbGameId: row.igdb_game_id == null ? null : Number(row.igdb_game_id),
    title: row.title || null,
    image: row.image || null,
    gameTitle: row.game_title || null,
  }
}

/** RPC jsonb → the shape the screens read. Null items stay null. */
export function toChallenge(item) {
  if (!item || typeof item !== 'object' || !item.id) return null
  if (item.deleted === true) return { id: item.id, deleted: true }
  if (!item.kind) {
    return { id: item.id, myState: item.my_state || 'none' }
  }
  const game = item.game && item.game.igdb_game_id != null
    ? {
        igdbGameId: Number(item.game.igdb_game_id),
        title: item.game.title || '',
        coverImageId: item.game.cover_image_id || null,
      }
    : null
  return {
    id: item.id,
    kind: item.kind,
    rule: item.rule || null,
    target: item.target == null ? null : Number(item.target),
    game,
    startsAt: item.starts_at || null,
    endsAt: item.ends_at || null,
    finishedAt: item.finished_at || null,
    status: item.status === 'finished' ? 'finished' : 'active',
    creator: toUser(item.creator),
    isCreator: !!item.is_creator,
    myState: item.my_state || 'none',
    canJoin: !!item.can_join,
    memberCount: Number(item.member_count) || 0,
    winner: toUser(item.winner),
    standings: Array.isArray(item.standings) ? item.standings.map(toStanding).filter(Boolean) : [],
    invited: Array.isArray(item.invited) ? item.invited.map(toUser).filter(Boolean) : [],
    counted: Array.isArray(item.counted) ? item.counted.map(toCounted).filter(Boolean) : [],
    myBacklogCount: item.my_backlog_count == null ? null : Number(item.my_backlog_count),
    invitedBy: toUser(item.invited_by),
    fromFollowed: item.from_followed !== false,
    events: Array.isArray(item.events) ? item.events : [],
  }
}

function mapList(rows) {
  return Array.isArray(rows) ? rows.map(toChallenge).filter(Boolean) : []
}

async function rpcWrite(fn, args) {
  try {
    const { data, error } = await supabase.rpc(fn, args)
    if (error) return { error: classify(error) }
    announce()
    return { data: toChallenge(data) || (data && typeof data === 'object' ? data : null) }
  } catch {
    return { error: { code: 'unknown', hint: null } }
  }
}

function coverIdOf(game) {
  if (!game) return null
  if (game.coverImageId) return String(game.coverImageId)
  return imageIdFromCoverUrl(game.image || game.coverUrl || null)
}

function gameIdOf(game) {
  const n = Number(game?.id ?? game?.igdbGameId)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/**
 * @param {{ kind: string, endsAt: Date|string, target?: number|null,
 *   game?: { id?: number, title?: string, image?: string, coverImageId?: string }|null,
 *   rule?: string|null, invitees?: string[] }} input
 */
export async function createChallenge({ kind, endsAt, target = null, game = null, rule = null, invitees = [] }) {
  const when = endsAt instanceof Date ? endsAt.toISOString() : endsAt
  return rpcWrite('challenge_create', {
    p_kind: kind,
    p_ends_at: when,
    p_target: target == null ? null : Number(target),
    p_igdb_game_id: game ? gameIdOf(game) : null,
    p_game_title: game?.title || null,
    p_game_cover_image_id: game ? coverIdOf(game) : null,
    p_rule: rule || null,
    p_invitees: Array.isArray(invitees) ? invitees : [],
  })
}

export async function inviteToChallenge(id, userIds) {
  return rpcWrite('challenge_invite', {
    p_id: id,
    p_user_ids: Array.isArray(userIds) ? userIds : [],
  })
}

export async function respondToChallenge(id, accept) {
  return rpcWrite('challenge_respond', { p_id: id, p_accept: !!accept })
}

export async function leaveChallenge(id) {
  return rpcWrite('challenge_leave', { p_id: id })
}

export async function markChallenge(id, delta) {
  return rpcWrite('challenge_mark', { p_id: id, p_delta: delta })
}

export async function getChallenge(id) {
  try {
    const { data, error } = await supabase.rpc('challenge_get', { p_id: id })
    if (error) return { error: classify(error) }
    return { data: data ? toChallenge(data) : null }
  } catch {
    return { error: { code: 'unknown', hint: null } }
  }
}

export async function challengesMine() {
  try {
    const { data, error } = await supabase.rpc('challenges_mine')
    if (error) return { error: classify(error) }
    const box = data && typeof data === 'object' ? data : {}
    return {
      data: {
        active: mapList(box.active),
        invites: mapList(box.invites),
        finished: mapList(box.finished),
      },
    }
  } catch {
    return { error: { code: 'unknown', hint: null } }
  }
}

function finiteOrNull(value) {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function toKindStats(row) {
  if (!row || typeof row !== 'object') return null
  return {
    count: Number(row.count) || 0,
    wins: Number(row.wins) || 0,
    total: Number(row.total) || 0,
    best: finiteOrNull(row.best),
    myAvg: finiteOrNull(row.my_avg),
    clubAvg: finiteOrNull(row.club_avg),
  }
}

function toYearGame(game) {
  if (!game || game.igdb_game_id == null) return null
  return {
    igdbGameId: Number(game.igdb_game_id),
    title: game.title || '',
    coverImageId: game.cover_image_id || null,
  }
}

/** Finished-year row. Null fields stay omitted on the wire; guard every read. */
function toYearFinished(row) {
  if (!row || typeof row !== 'object' || !row.id) return null
  return {
    id: row.id,
    kind: row.kind || null,
    rule: row.rule || null,
    target: finiteOrNull(row.target),
    game: toYearGame(row.game),
    startsAt: row.starts_at || null,
    finishedAt: row.finished_at || null,
    players: Number(row.players) || 0,
    place: finiteOrNull(row.place),
    score: Number(row.score) || 0,
    won: row.won === true,
    winner: toUser(row.winner),
    topScore: finiteOrNull(row.top_score),
    secondScore: finiteOrNull(row.second_score),
    versus: toUser(row.versus),
    versusScore: finiteOrNull(row.versus_score),
    others: Array.isArray(row.others) ? row.others.map(toUser).filter(Boolean) : [],
    myRating: finiteOrNull(row.my_rating),
    clubAvg: finiteOrNull(row.club_avg),
  }
}

function toYearCover(row) {
  if (!row || typeof row !== 'object') return null
  const id = Number(row.igdb_game_id)
  if (!Number.isSafeInteger(id) || id <= 0) return null
  return {
    igdbGameId: id,
    title: row.title || null,
    image: row.image || null,
  }
}

function emptyYear(year) {
  const y = Number(year) || new Date().getFullYear()
  return {
    year: y,
    years: [y],
    isSelf: false,
    user: null,
    record: { played: 0, wins: 0, top3: 0 },
    kinds: {},
    running: [],
    finished: [],
    covers: [],
  }
}

function mapYear(box, fallbackYear) {
  const src = box && typeof box === 'object' ? box : {}
  const year = Number(src.year) || Number(fallbackYear) || new Date().getFullYear()
  const years = Array.isArray(src.years)
    ? src.years.map((y) => Number(y)).filter((y) => Number.isFinite(y) && y > 0)
    : []
  const kinds = {}
  if (src.kinds && typeof src.kinds === 'object') {
    for (const [kind, row] of Object.entries(src.kinds)) {
      const mapped = toKindStats(row)
      if (mapped) kinds[kind] = mapped
    }
  }
  const record = src.record && typeof src.record === 'object' ? src.record : {}
  return {
    year,
    years: years.length ? years : [year],
    isSelf: src.is_self === true,
    user: toUser(src.user),
    record: {
      played: Number(record.played) || 0,
      wins: Number(record.wins) || 0,
      top3: Number(record.top3) || 0,
    },
    kinds,
    running: mapList(src.running),
    finished: Array.isArray(src.finished) ? src.finished.map(toYearFinished).filter(Boolean) : [],
    covers: Array.isArray(src.covers) ? src.covers.map(toYearCover).filter(Boolean) : [],
  }
}

/**
 * One player's year of challenges. A viewer who may not see that player
 * gets zeros and empty arrays — never treat that as an error.
 */
export async function challengesYear(userId, year) {
  if (!userId) return { data: emptyYear(year) }
  try {
    const args = { p_user_id: userId }
    if (year != null && Number.isFinite(Number(year))) args.p_year = Number(year)
    const { data, error } = await supabase.rpc('challenges_year', args)
    if (error) return { error: classify(error) }
    return { data: mapYear(data, year) }
  } catch {
    return { error: { code: 'unknown', hint: null } }
  }
}

/** The game shape addGameToBacklog and the picker already share. */
export function libraryGameFrom(challenge) {
  const game = challenge?.game
  if (!game?.igdbGameId || !game.title) return null
  return {
    id: game.igdbGameId,
    title: game.title,
    image: coverUrl(game.coverImageId, 'cover_big'),
    coverImageId: game.coverImageId || null,
  }
}

/** Run-it-back seed: same kind, target, game, and the other players. */
export function replayPreset(item) {
  if (!item) return null
  const span = durationBetween(item.startsAt, item.finishedAt || item.endsAt)
  const game = item.kind === 'clear_out' ? null : libraryGameFrom(item)
  return {
    kind: item.kind,
    target: item.target,
    rule: item.rule || '',
    game,
    scope: item.kind === 'achievement_hunt' && game ? 'one' : 'any',
    people: (item.standings || [])
      .filter((row) => row.user && !row.isMe)
      .map((row) => ({
        id: row.user.id,
        username: row.user.username,
        display_name: row.user.displayName,
        avatar_url: row.user.avatarUrl,
      })),
    runCount: span.count,
    runUnit: span.unit,
  }
}
