import { computeProgress } from '../../services/progressHelper'
import { ordinal } from '../../services/circleChallengeService'

const DAY = 86400000

const UNITS = {
  clear_out: ['game', 'games'],
  achievement_hunt: ['achievement', 'achievements'],
  house_rules: ['time', 'times'],
}

export function personName(user, isMe) {
  if (isMe) return 'You'
  return user?.username || user?.displayName || 'Player'
}

export function userHandle(user) {
  return user?.username || user?.displayName || 'Player'
}

export function unitFor(kind, n) {
  const pair = UNITS[kind] || UNITS.house_rules
  return Number(n) === 1 ? pair[0] : pair[1]
}

export function byRank(standings) {
  return [...(standings || [])].sort((a, b) => {
    const ar = a.rank > 0 ? a.rank : Number.MAX_SAFE_INTEGER
    const br = b.rank > 0 ? b.rank : Number.MAX_SAFE_INTEGER
    if (ar !== br) return ar - br
    return (Number(b.score) || 0) - (Number(a.score) || 0)
  })
}

function scoreOf(row) {
  const n = Number(row?.score)
  return Number.isFinite(n) ? n : 0
}

function joinedRows(item) {
  return byRank(item?.standings)
}

function viewerRow(item) {
  return (item?.standings || []).find((row) => row.isMe) || null
}

function isJoinedViewer(item) {
  return item?.myState === 'joined' || !!viewerRow(item)
}

function hasTarget(item) {
  const t = Number(item?.target)
  return Number.isFinite(t) && t > 0 && (item.kind === 'clear_out' || item.kind === 'house_rules')
}

function topScore(rows) {
  return rows.reduce((max, row) => Math.max(max, scoreOf(row)), 0)
}

/** Headline for the viewer. Home cards and the live page share this. */
export function headlineFor(item) {
  if (!item || item.kind === 'game_club') return { strong: '', rest: '' }
  const rows = joinedRows(item)
  const me = viewerRow(item)

  if (!isJoinedViewer(item)) {
    if (!rows.length || rows.every((row) => scoreOf(row) <= 0)) {
      return { strong: 'Nobody', rest: 'has scored yet' }
    }
    return { strong: userHandle(rows[0].user), rest: 'leads' }
  }

  if (rows.length < 2) {
    const score = scoreOf(me)
    if (score > 0) return { strong: String(score), rest: `${unitFor(item.kind, score)} so far` }
    return { strong: 'Your move', rest: '' }
  }

  const mine = scoreOf(me)
  const target = Number(item.target)
  if (hasTarget(item) && mine >= target) {
    return { strong: 'You', rest: 'got there first' }
  }

  const lead = topScore(rows)
  const leaders = rows.filter((row) => scoreOf(row) === lead)
  const second = rows.find((row) => scoreOf(row) < lead)
  if (me && mine === lead && leaders.length === 1 && second) {
    const gap = mine - scoreOf(second)
    return { strong: 'You lead', rest: `by ${gap}` }
  }
  if (me && mine === lead) {
    const other = leaders.find((row) => !row.isMe) || rows.find((row) => !row.isMe)
    return { strong: 'Tied', rest: other ? `with ${userHandle(other.user)}` : '' }
  }

  const gap = Math.max(0, lead - mine)
  const leader = rows.find((row) => scoreOf(row) === lead)
  return { strong: `${gap} behind`, rest: userHandle(leader?.user) }
}

export function clubCredits(item) {
  const rows = item?.standings || []
  const n = rows.filter((row) => scoreOf(row) === 1).length
  const m = Number(item?.memberCount) > 0 ? Number(item.memberCount) : rows.length
  return { n, m, text: `${n} of ${m} ${n === 1 ? 'has' : 'have'} seen the credits` }
}

export function sublineFor(item) {
  if (!item) return ''
  if (item.kind === 'game_club') return clubCredits(item).text
  const rows = joinedRows(item)
  const me = viewerRow(item)
  if (rows.length < 2) return 'Nobody else has joined yet'
  if (hasTarget(item)) {
    if (!me) return `first to ${item.target} wins`
    const left = Math.max(0, Number(item.target) - scoreOf(me))
    return `${left} to go · first to ${item.target} wins`
  }
  if (item.kind === 'achievement_hunt') {
    const place = me?.rank > 0 ? me.rank : rows.findIndex((row) => row.isMe) + 1
    const of = rows.length
    if (!(place > 0) || of < 2) return 'Most by the end wins'
    return `Most by the end wins · ${ordinal(place)} of ${of}`
  }
  return ''
}

export function clockFor(item) {
  const start = new Date(item?.startsAt).getTime()
  const end = new Date(item?.endsAt).getTime()
  const now = Date.now()
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { day: 1, days: 1, left: 0, pct: 0 }
  }
  const days = Math.max(1, Math.round((end - start) / DAY))
  const rawDay = Math.floor((now - start) / DAY) + 1
  const day = Math.max(1, Math.min(days, Number.isFinite(rawDay) ? rawDay : 1))
  const left = Math.max(0, days - day)
  let pct = 0
  if (now <= start) pct = 0
  else if (now >= end) pct = 100
  else pct = Math.round((100 * (now - start)) / (end - start))
  pct = Math.max(0, Math.min(100, pct))
  return { day, days, left, pct }
}

export function lanePct(item, score, leadScore) {
  const value = Number(score)
  const mine = Number.isFinite(value) ? Math.max(0, value) : 0
  if (hasTarget(item)) {
    return Math.max(0, Math.min(100, (100 * mine) / Number(item.target)))
  }
  const top = Number(leadScore)
  const max = Math.max(1, (Number.isFinite(top) ? top : 0) * 1.15)
  return Math.max(0, Math.min(100, (100 * mine) / max))
}

export function barPct(item, score, leadScore) {
  const value = Number(score)
  const mine = Number.isFinite(value) ? Math.max(0, value) : 0
  if (hasTarget(item)) {
    return Math.max(0, Math.min(100, (100 * mine) / Number(item.target)))
  }
  const top = Number(leadScore)
  const max = Math.max(1, Number.isFinite(top) ? top : 0)
  return Math.max(0, Math.min(100, (100 * mine) / max))
}

export function viewerLeads(item) {
  const head = headlineFor(item)
  return head.strong === 'You lead' || head.strong === 'You'
}

export function hoursText(n) {
  if (n == null || n === '') return null
  const v = Number(n)
  // No hours logged is not worth a line: "Played · 0h" reads like a bug.
  if (!Number.isFinite(v) || v <= 0) return null
  const rounded = Math.round(v * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

export function clubStep(row) {
  if (scoreOf(row) === 1 || row?.status === 'played') return 3
  if (row?.status === 'playing') return 2
  if (row?.status === 'want_to_play') return 1
  return 0
}

/**
 * Where a Game Club player really is with the game. Same measure as the
 * Library and the game page: hours logged against how long the game takes
 * to beat, or the progress the player set by hand. A bar is only shown when
 * there is something real to measure, and it never reads as full until the
 * game is finished.
 *
 * @returns {{ finished: boolean, percent: number|null, text: string|null }}
 */
export function clubProgress(row, normallySeconds) {
  const hrs = Number(row?.hoursPlayed) || 0
  const hoursBit = hoursText(hrs)
  if (scoreOf(row) === 1 || row?.status === 'played') {
    return { finished: true, percent: 100, text: hoursBit ? `${hoursBit}h` : null }
  }
  const p = computeProgress({
    hoursPlayed: hrs,
    progressOverride: row?.progressOverride ?? null,
    normallySeconds: normallySeconds ?? null,
  })
  if (p.showBar && Number.isFinite(p.percent)) {
    const text = p.mainHours != null
      ? `${Math.round(hrs)} / ~${p.mainHours} hrs`
      : (hoursBit ? `${hoursBit}h` : null)
    return { finished: false, percent: Math.min(95, Math.max(2, p.percent)), text }
  }
  return { finished: false, percent: null, text: hoursBit ? `${hoursBit}h` : null }
}
