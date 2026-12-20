import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Flag, LockOpen, RotateCcw, SlidersHorizontal, Trophy, Users } from 'lucide-react'
import Avatar from '../Avatar'
import StarRatingDisplay from '../StarRatingDisplay'
import { coverSizeForDisplay, coverUrl } from '../../services/igdbImage'
import { durationBetween, formatDate, kindLabel } from '../../services/circleChallengeService'
import './ChallengeResult.css'

const DAY = 86400000
const CHART = { w: 320, h: 128, l: 26, r: 8, t: 8, b: 22 }

const RACE_LINE = {
  clear_out: 'cleared it first',
  achievement_hunt: 'won the hunt',
  house_rules: 'got there first',
}

const PLAYER_TITLE = {
  clear_out: 'What everyone finished',
  achievement_hunt: 'Where they came from',
  house_rules: 'Every +1',
}

const KIND_ICON = {
  clear_out: Flag,
  game_club: Users,
  achievement_hunt: Trophy,
  house_rules: SlidersHorizontal,
}

/** The small line that says which kind of challenge this was. */
function KindLine({ kind }) {
  const Icon = KIND_ICON[kind] || Flag
  return (
    <p className="cr-kind">
      <Icon size={14} aria-hidden="true" />
      {kindLabel(kind)}
    </p>
  )
}

// A race needs two people. With one player there is no podium, no chart
// and no "group" numbers: the page says what they did and shows it.
function soloLine(kind, score) {
  if (!(score > 0)) return 'Nothing on the board this time'
  if (kind === 'clear_out') return `cleared ${score} ${score === 1 ? 'game' : 'games'}`
  if (kind === 'achievement_hunt') return `unlocked ${score}`
  return `did it ${score} ${score === 1 ? 'time' : 'times'}`
}

const PLACE = [
  { place: 2, label: '2nd' },
  { place: 1, label: '1st' },
  { place: 3, label: '3rd' },
]

function motionOff() {
  if (typeof window === 'undefined') return true
  try {
    if (document.body?.getAttribute('data-reduce-motion') === 'true') return true
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function personName(user, isMe) {
  if (isMe) return 'You'
  return user?.username || user?.displayName || 'Player'
}

function byPlace(rows) {
  return [...(rows || [])].sort((a, b) => {
    const ar = a.rank > 0 ? a.rank : Number.MAX_SAFE_INTEGER
    const br = b.rank > 0 ? b.rank : Number.MAX_SAFE_INTEGER
    if (ar !== br) return ar - br
    return (b.score || 0) - (a.score || 0)
  })
}

function timeOf(iso) {
  const t = new Date(iso).getTime()
  return Number.isFinite(t) ? t : 0
}

function trimNum(n) {
  const v = Math.round(Number(n) * 10) / 10
  if (!Number.isFinite(v)) return null
  return Number.isInteger(v) ? String(v) : v.toFixed(1)
}

function dayIndex(at, startsAt) {
  const t = typeof at === 'number' ? at : new Date(at).getTime()
  const s = new Date(startsAt).getTime()
  if (!Number.isFinite(t) || !Number.isFinite(s)) return null
  return Math.max(1, Math.floor((t - s) / DAY) + 1)
}

function rangeMs(item) {
  const start = new Date(item?.startsAt).getTime()
  const end = new Date(item?.finishedAt || item?.endsAt).getTime()
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null
  return { start, end }
}

function durationText(startsAt, endsAt) {
  const start = new Date(startsAt).getTime()
  const end = new Date(endsAt).getTime()
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return ''
  const span = durationBetween(startsAt, endsAt)
  const word = span.count === 1 ? span.unit.replace(/s$/, '') : span.unit
  return `${span.count} ${word}`
}

function dateSpan(startsAt, endsAt) {
  const a = formatDate(startsAt, { weekday: false })
  const b = formatDate(endsAt, { weekday: false })
  if (a && b) return a === b ? a : `${a} to ${b}`
  return a || b || ''
}

function scoreUnit(kind, score) {
  const one = score === 1
  if (kind === 'clear_out') return one ? 'Backlog game' : 'Backlog games'
  if (kind === 'achievement_hunt') return one ? 'achievement' : 'achievements'
  return one ? 'time' : 'times'
}

function raceSub(item, score) {
  const end = item.finishedAt || item.endsAt
  const dur = durationText(item.startsAt, end)
  const dates = dateSpan(item.startsAt, end)
  const head = Number.isFinite(score) ? `${score} ${scoreUnit(item.kind, score)}` : ''
  const lead = head && dur ? `${head} in ${dur}` : (head || dur)
  return [lead, dates].filter(Boolean).join(' · ')
}

function artUrl(image) {
  return typeof image === 'string' && /^https?:/i.test(image) ? image : null
}

function groupCounted(counted) {
  const map = new Map()
  if (!Array.isArray(counted)) return map
  for (const entry of counted) {
    if (!entry?.userId) continue
    const list = map.get(entry.userId)
    if (list) list.push(entry)
    else map.set(entry.userId, [entry])
  }
  return map
}

function chronological(entries) {
  return [...entries].sort((a, b) => timeOf(a.at) - timeOf(b.at))
}

function axisTicks(max) {
  if (max <= 0) return [0]
  const count = Math.min(4, max + 1)
  if (count === max + 1) {
    const ticks = []
    for (let i = 0; i <= max; i += 1) ticks.push(i)
    return ticks
  }
  const step = Math.ceil(max / (count - 1))
  const ticks = []
  for (let v = 0; v < max && ticks.length < count - 1; v += step) ticks.push(v)
  if (ticks[ticks.length - 1] !== max) ticks.push(max)
  return ticks
}

function round1(n) {
  return Math.round(n * 10) / 10
}

/**
 * Step chart of the top 4. Hidden when counted is missing (a visitor),
 * empty, or shorter than the scores (the 300-row cap cut the race off).
 */
function buildChart(item, standings) {
  const counted = item.counted
  if (!Array.isArray(counted) || counted.length === 0) return null
  const grouped = groupCounted(counted)
  let assigned = 0
  for (const row of standings) {
    const n = grouped.get(row.user?.id)?.length || 0
    if (n !== row.score) return null
    assigned += n
  }
  if (assigned !== counted.length) return null
  const range = rangeMs(item)
  if (!range) return null
  const top = standings.slice(0, 4)
  // One line is not a race. Two players must have scored.
  if (top.filter((row) => (row.score || 0) > 0).length < 2) return null

  const max = Math.max(1, ...top.map((row) => row.score || 0))
  const days = Math.max(1, Math.round((range.end - range.start) / DAY))
  const { w, h, l, r, t, b } = CHART
  const span = range.end - range.start
  const xOf = (ms) => l + (w - l - r) * Math.min(1, Math.max(0, (ms - range.start) / span))
  const yOf = (v) => t + (h - t - b) * (1 - v / max)
  const winnerId = item.winner?.id || null

  const lines = top.map((row) => {
    const events = chronological(grouped.get(row.user?.id) || [])
    const win = !!(winnerId && row.user?.id === winnerId)
    let d = `M${round1(xOf(range.start))} ${round1(yOf(0))}`
    let v = 0
    let last = range.start
    for (const entry of events) {
      const clamped = Math.min(range.end, Math.max(range.start, timeOf(entry.at) || range.start))
      v += 1
      d += ` H${round1(xOf(clamped))} V${round1(yOf(v))}`
      last = clamped
    }
    const endMs = win && events.length ? last : range.end
    return {
      id: row.user?.id || `rank-${row.rank}`,
      name: personName(row.user, row.isMe),
      win,
      me: !!row.isMe && !win,
      d,
      cx: round1(xOf(endMs)),
      cy: round1(yOf(v)),
    }
  })

  return {
    days,
    w,
    h,
    ticks: axisTicks(max).map((value) => ({ value, y: round1(yOf(value)) })),
    lines,
  }
}

function gapBetween(standings) {
  if (standings.length < 2) return null
  return Math.max(0, (standings[0].score || 0) - (standings[1].score || 0))
}

function sumScores(standings) {
  return standings.reduce((sum, row) => sum + (Number(row.score) || 0), 0)
}

function daysLeft(item) {
  const end = new Date(item.endsAt).getTime()
  const fin = new Date(item.finishedAt).getTime()
  if (!Number.isFinite(end) || !Number.isFinite(fin)) return null
  return Math.max(0, Math.round((end - fin) / DAY))
}

function firstCountedDay(counted, startsAt) {
  if (!Array.isArray(counted) || counted.length === 0) return null
  let best = null
  for (const entry of counted) {
    const t = timeOf(entry.at)
    if (!t) continue
    if (best == null || t < best) best = t
  }
  if (best == null) return null
  return dayIndex(best, startsAt)
}

function distinctGames(counted) {
  if (!Array.isArray(counted) || counted.length === 0) return null
  const names = new Set()
  for (const entry of counted) {
    const name = typeof entry.gameTitle === 'string' ? entry.gameTitle.trim() : ''
    if (name) names.add(name)
  }
  return names.size > 0 ? names.size : null
}

function raceTiles(item, standings) {
  const total = sumScores(standings)
  const gap = gapBetween(standings)
  const tiles = []
  const group = standings.length > 1
  if (item.kind === 'clear_out') {
    if (group) {
      tiles.push({
        value: String(total),
        label: total === 1 ? 'game cleared by the group' : 'games cleared by the group',
      })
    }
    if (gap != null && gap > 0) {
      tiles.push({
        value: String(gap),
        label: gap === 1 ? 'game between 1st and 2nd' : 'games between 1st and 2nd',
      })
    }
    const left = daysLeft(item)
    if (left != null && left > 0) {
      tiles.push({
        value: String(left),
        label: left === 1 ? 'day left on the clock' : 'days left on the clock',
      })
    }
  } else if (item.kind === 'achievement_hunt') {
    if (group) tiles.push({ value: String(total), label: 'unlocked by the group' })
    if (gap != null && gap > 0) tiles.push({ value: String(gap), label: 'ahead of 2nd' })
    const games = distinctGames(item.counted)
    if (games != null) {
      tiles.push({
        value: String(games),
        label: games === 1 ? 'game they came from' : 'games they came from',
      })
    }
  } else {
    if (group) {
      tiles.push({
        value: String(total),
        label: total === 1 ? 'time it was done' : 'times it was done',
      })
    }
    if (gap != null && gap > 0) tiles.push({ value: String(gap), label: 'between 1st and 2nd' })
    const day = firstCountedDay(item.counted, item.startsAt)
    if (day != null) tiles.push({ value: `Day ${day}`, label: 'first one landed' })
  }
  return tiles
}

function clubHours(standings) {
  let sum = 0
  let any = false
  for (const row of standings) {
    if (row.hoursPlayed == null || !Number.isFinite(Number(row.hoursPlayed))) continue
    sum += Number(row.hoursPlayed)
    any = true
  }
  return any ? sum : null
}

function firstFinishDay(standings, startsAt) {
  let best = null
  for (const row of standings) {
    if (row.score !== 1 || !row.lastAt) continue
    const t = timeOf(row.lastAt)
    if (!t) continue
    if (best == null || t < best) best = t
  }
  if (best == null) return null
  return dayIndex(best, startsAt)
}

function clubRating(standings) {
  const bins = [0, 0, 0, 0, 0]
  let n = 0
  let sum = 0
  for (const row of standings) {
    if (row.rating == null || !Number.isFinite(Number(row.rating))) continue
    const value = Number(row.rating)
    n += 1
    sum += value
    if (value > 0) {
      const star = Math.min(5, Math.max(1, Math.round(value)))
      bins[star - 1] += 1
    }
  }
  if (!n) return null
  const avg = Math.round((sum / n) * 10) / 10
  return { avg, text: avg.toFixed(1), bins }
}

function huntChips(entries) {
  const map = new Map()
  for (const entry of entries) {
    const name = typeof entry.gameTitle === 'string' ? entry.gameTitle.trim() : ''
    if (!name) continue
    map.set(name, (map.get(name) || 0) + 1)
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

function winnerScore(item, standings) {
  if (!item.winner) return 0
  const row = standings.find((entry) => entry.user?.id && entry.user.id === item.winner.id)
  return row ? row.score : 0
}

function viewerWon(item) {
  if (!item.winner?.id) return false
  return (item.standings || []).some((row) => row.isMe && row.user?.id === item.winner.id)
}

function ProfileButton({ user, className, onOpen, children }) {
  if (!user?.id) return <div className={className}>{children}</div>
  return (
    <button type="button" className={className} onClick={() => onOpen(user)}>
      {children}
    </button>
  )
}

function Stats({ tiles }) {
  if (!tiles.length) return null
  const cols = Math.min(3, tiles.length)
  return (
    <div className={`cr-stats cr-stats--${cols}`}>
      {tiles.map((tile) => (
        <div key={tile.label} className="cr-stat">
          <b className="text-heading">{tile.value}</b>
          <span>{tile.label}</span>
        </div>
      ))}
    </div>
  )
}

function RaceChart({ chart }) {
  const { w, h, l, r } = CHART
  const draw = [
    ...chart.lines.filter((line) => !line.win && !line.me),
    ...chart.lines.filter((line) => line.me),
    ...chart.lines.filter((line) => line.win),
  ]
  const label = `Progress over time for ${chart.lines.map((line) => line.name).join(', ')}`
  return (
    <div className="cr-card">
      <svg className="cr-chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
        {chart.ticks.map((tick) => (
          <g key={tick.value}>
            <line className="cr-chart__grid" x1={l} x2={w - r} y1={tick.y} y2={tick.y} />
            <text x="0" y={tick.y + 3}>{tick.value}</text>
          </g>
        ))}
        {draw.map((line) => (
          <path
            key={line.id}
            className={`cr-chart__line${line.win ? ' cr-chart__line--win' : ''}${line.me ? ' cr-chart__line--me' : ''}`}
            d={line.d}
          />
        ))}
        {draw.map((line) => (
          <circle
            key={`${line.id}-dot`}
            className={`cr-chart__dot${line.win ? ' cr-chart__dot--win' : ''}${line.me ? ' cr-chart__dot--me' : ''}`}
            cx={line.cx}
            cy={line.cy}
            r={line.win ? 4.5 : 3}
          />
        ))}
        <text x={l} y={h - 4}>Day 1</text>
        <text x={w - r} y={h - 4} textAnchor="end">{`Day ${chart.days}`}</text>
      </svg>
      <div className="cr-legend">
        {chart.lines.map((line) => (
          <span
            key={line.id}
            className={`cr-legend__i${line.win ? ' cr-legend__i--win' : ''}${line.me ? ' cr-legend__i--me' : ''}`}
          >
            <i />
            {line.name}
          </span>
        ))}
      </div>
    </div>
  )
}

function PlayerExtra({ item, row, entries, hasFeed, onOpenGame }) {
  if (!hasFeed) return null
  if (entries.length === 0) {
    if (row.score > 0) return null
    return <p className="text-caption cr-none">Nothing finished this time</p>
  }
  if (item.kind === 'achievement_hunt') {
    const chips = huntChips(entries)
    if (!chips.length) return null
    return (
      <div className="cr-strip">
        {chips.map(([name, count]) => (
          <span key={name} className="cr-chip">{`${name} · ${count}`}</span>
        ))}
      </div>
    )
  }
  if (item.kind === 'house_rules') {
    const chips = chronological(entries)
      .map((entry) => dayIndex(entry.at, item.startsAt))
      .filter((day) => day != null)
    if (!chips.length) return null
    return (
      <div className="cr-strip">
        {chips.map((day, index) => (
          <span key={`${day}-${index}`} className="cr-chip">{`Day ${day}`}</span>
        ))}
      </div>
    )
  }
  const covers = chronological(entries).filter((entry) => artUrl(entry.image) || entry.igdbGameId)
  if (!covers.length) return null
  return (
    <div className="cr-strip">
      {covers.map((entry, index) => {
        const src = artUrl(entry.image)
        const label = entry.title || 'Open game'
        if (!entry.igdbGameId) {
          return (
            <span key={`${entry.at || 'cover'}-${index}`} className="cr-cover">
              {src && <img src={src} alt="" />}
            </span>
          )
        }
        return (
          <button
            key={`${entry.igdbGameId}-${entry.at || 'cover'}-${index}`}
            type="button"
            className="cr-cover"
            aria-label={label}
            onClick={() => onOpenGame(entry.igdbGameId)}
          >
            {src && <img src={src} alt="" />}
          </button>
        )
      })}
    </div>
  )
}

function RaceResult({ item, standings, onOpenUser, onOpenGame }) {
  const won = viewerWon(item)
  const name = item.winner
    ? (won ? 'You' : (item.winner.username || item.winner.displayName || 'Player'))
    : null
  const places = byPlace(standings)
  const solo = places.length < 2
  const soloRow = solo ? places[0] : null
  const soloName = soloRow ? personName(soloRow.user, soloRow.isMe) : null
  const face = item.winner || (soloRow && soloRow.score > 0 ? soloRow.user : null)
  const end = item.finishedAt || item.endsAt
  let headName = name
  let rest = item.winner ? (RACE_LINE[item.kind] || 'finished first') : 'Nobody got on the board'
  let sub = raceSub(item, winnerScore(item, standings))
  if (solo) {
    const score = soloRow?.score || 0
    headName = score > 0 ? soloName : null
    rest = soloLine(item.kind, score)
    const sameDay = formatDate(item.startsAt, { weekday: false }) === formatDate(end, { weekday: false })
    sub = ['Solo run', sameDay ? '' : durationText(item.startsAt, end), dateSpan(item.startsAt, end)]
      .filter(Boolean).join(' · ')
  }
  const chart = buildChart(item, places)
  // A solo run has no numbers worth a tile: the headline already says it.
  const tiles = solo ? [] : raceTiles(item, places)
  const grouped = groupCounted(item.counted)
  const hasFeed = Array.isArray(item.counted) && item.counted.length > 0
  const title = PLAYER_TITLE[item.kind] || 'How everyone did'
  return (
    <>
      <header className="cr-hero">
        <KindLine kind={item.kind} />
        {face && (
          <div className="cr-ring">
            <svg viewBox="0 0 104 104" aria-hidden="true">
              <circle className="cr-ring__track" cx="52" cy="52" r="49" />
              <circle className="cr-ring__arc" cx="52" cy="52" r="49" strokeDasharray="308" strokeDashoffset="0" />
            </svg>
            <span className="cr-ring__face"><Avatar user={face} size="xl" ring={false} /></span>
            <span className="cr-flag" aria-hidden="true"><Flag size={14} /></span>
          </div>
        )}
        <h1 className="text-display-l cr-title">
          {headName ? <><b>{headName}</b> {rest}</> : rest}
        </h1>
        {item.kind === 'house_rules' && item.rule && (
          <p className="cr-quote">{`“${item.rule}”`}</p>
        )}
        {sub && <p className="text-caption cr-sub">{sub}</p>}
        {!solo && (
          <div className={`cr-podium cr-podium--${Math.min(3, places.length)}`}>
            {PLACE.map((slot) => {
              const row = places[slot.place - 1]
              if (!row) return null
              const mine = !!row.isMe
              return (
                <ProfileButton
                  key={row.user?.id || slot.place}
                  user={row.user}
                  className={`cr-pod cr-pod--${slot.place}${mine ? ' cr-pod--me' : ''}`}
                  onOpen={onOpenUser}
                >
                  <Avatar user={row.user} size="md" ring={false} />
                  <span className="cr-pod__name">{personName(row.user, mine)}</span>
                  <span className="cr-pod__b">
                    <span className="cr-pod__s">{row.score}</span>
                    <span className="cr-pod__p">{slot.label}</span>
                  </span>
                </ProfileButton>
              )
            })}
          </div>
        )}
      </header>

      {chart && (
        <section className="cr-section">
          <h2 className="text-title cr-h">How it went</h2>
          <RaceChart chart={chart} />
        </section>
      )}

      <Stats tiles={tiles} />

      {solo && soloRow && soloRow.score > 0 && hasFeed && (
        <section className="cr-section">
          <h2 className="text-title cr-h">
            {item.kind === 'clear_out'
              ? (soloRow.isMe ? 'What you finished' : `What ${soloName} finished`)
              : title}
          </h2>
          <div className="cr-card cr-solo">
            <PlayerExtra
              item={item}
              row={soloRow}
              entries={grouped.get(soloRow.user?.id) || []}
              hasFeed={hasFeed}
              onOpenGame={onOpenGame}
            />
          </div>
        </section>
      )}

      {!solo && (
        <section className="cr-section">
          <h2 className="text-title cr-h">{title}</h2>
          <div className="cr-group">
            {places.map((row, index) => (
              <div key={row.user?.id || index} className="cr-pl">
                <ProfileButton user={row.user} className="cr-pl__h" onOpen={onOpenUser}>
                  <span className="cr-rank">{row.rank > 0 ? row.rank : index + 1}</span>
                  <Avatar user={row.user} size="sm" ring={false} />
                  <span className="cr-name">{personName(row.user, row.isMe)}</span>
                  <span className="cr-score">{row.score}</span>
                </ProfileButton>
                <PlayerExtra
                  item={item}
                  row={row}
                  entries={grouped.get(row.user?.id) || []}
                  hasFeed={hasFeed}
                  onOpenGame={onOpenGame}
                />
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  )
}

function clubMeta(row, startsAt) {
  const hours = row.hoursPlayed == null ? null : trimNum(row.hoursPlayed)
  const hoursBit = hours == null ? null : `${hours}h played`
  if (row.score === 1) {
    const day = row.lastAt ? dayIndex(row.lastAt, startsAt) : null
    const done = day ? `finished Day ${day}` : 'finished'
    return [hoursBit, done].filter(Boolean).join(' · ')
  }
  return [hoursBit, 'still playing'].filter(Boolean).join(' · ')
}

function ClubResult({ item, standings, onOpenUser }) {
  const title = item.game?.title || ''
  const end = item.finishedAt || item.endsAt
  const finished = standings.filter((row) => row.score === 1).length
  const members = item.memberCount > 0 ? item.memberCount : standings.length
  const sub = [
    members > 0 ? `${finished} of ${members} saw the credits` : '',
    durationText(item.startsAt, end),
    dateSpan(item.startsAt, end),
  ].filter(Boolean).join(' · ')
  const cover = item.game?.coverImageId
    ? coverUrl(item.game.coverImageId, coverSizeForDisplay(84))
    : null
  const rating = clubRating(standings)
  const hours = clubHours(standings)
  const first = firstFinishDay(standings, item.startsAt)
  const tiles = []
  if (hours != null) tiles.push({ value: `${trimNum(hours)}h`, label: 'played by the club' })
  if (first != null) tiles.push({ value: `Day ${first}`, label: 'first to the credits' })
  if (rating) tiles.push({ value: rating.text, label: 'club average' })
  const maxBin = rating ? Math.max(...rating.bins, 1) : 1

  return (
    <>
      <header className="cr-hero cr-club">
        <KindLine kind={item.kind} />
        {cover && <img className="cr-club__cover" src={cover} alt="" />}
        <h1 className="text-display-l cr-title">
          The club finished{title ? <> <b>{title}</b></> : null}
        </h1>
        {sub && <p className="text-caption cr-sub">{sub}</p>}
      </header>

      {rating && (
        <section className="cr-section">
          <h2 className="text-title cr-h">The verdict</h2>
          <div className="cr-card">
            <div className="cr-verdict">
              <div className="cr-verdict__n">
                <div className="text-display-xl cr-avg">{rating.text}</div>
                <StarRatingDisplay rating={rating.avg} size="sm" />
              </div>
              <div className="cr-hist" aria-hidden="true">
                {[5, 4, 3, 2, 1].map((star) => {
                  const count = rating.bins[star - 1]
                  return (
                    <div key={star} className="cr-hist__row">
                      <span>{star}</span>
                      <span
                        className={count ? 'cr-hist__bar' : 'cr-hist__bar cr-hist__bar--empty'}
                        style={count ? { '--cr-w': `${(count / maxBin) * 100}%` } : undefined}
                      />
                    </div>
                  )
                })}
              </div>
            </div>
            <p className="cr-seal">
              <LockOpen size={14} aria-hidden="true" />
              Ratings were sealed until today
            </p>
          </div>
        </section>
      )}

      {standings.length > 0 && (
        <section className="cr-section">
          <h2 className="text-title cr-h">What each player thought</h2>
          <div className="cr-group">
            {standings.map((row, index) => {
              const meta = clubMeta(row, item.startsAt)
              return (
                <div key={row.user?.id || index} className="cr-pl">
                  <ProfileButton user={row.user} className="cr-thought" onOpen={onOpenUser}>
                    <Avatar user={row.user} size="sm" ring={false} />
                    <span className="cr-thought__text">
                      <span className="cr-name">{personName(row.user, row.isMe)}</span>
                      {meta && <span className="text-caption cr-meta">{meta}</span>}
                    </span>
                    {row.rating != null ? (
                      <span className="cr-stars" style={{ '--cr-i': String(index) }}>
                        <StarRatingDisplay rating={row.rating} size="sm" />
                      </span>
                    ) : (
                      <span className="cr-chip">No rating yet</span>
                    )}
                  </ProfileButton>
                </div>
              )
            })}
          </div>
        </section>
      )}

      <Stats tiles={tiles} />
    </>
  )
}

function ChallengeResult({ item, onRunItBack }) {
  const navigate = useNavigate()
  const [animate] = useState(() => !motionOff())
  if (!item) return null
  const standings = byPlace(item.standings)

  const openUser = (user) => {
    if (!user?.id) return
    if (user.username) navigate(`/user/${user.username}`)
    else navigate(`/user/id/${encodeURIComponent(user.id)}`)
  }
  const openGame = (id) => {
    if (!id) return
    navigate(`/game/${id}`)
  }

  return (
    <div className={animate ? 'cr-result cr-in' : 'cr-result'}>
      {item.kind === 'game_club' ? (
        <ClubResult item={item} standings={standings} onOpenUser={openUser} />
      ) : (
        <RaceResult item={item} standings={standings} onOpenUser={openUser} onOpenGame={openGame} />
      )}
      <div className="cr-actions">
        <button type="button" className="cr-go" onClick={onRunItBack}>
          <RotateCcw size={18} aria-hidden="true" />
          Run it back
        </button>
      </div>
    </div>
  )
}

export default ChallengeResult
