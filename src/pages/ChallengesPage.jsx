import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ChevronDown, ChevronLeft, ChevronRight, Users } from 'lucide-react'
import Avatar from '../components/Avatar'
import KindMark from '../components/challenges/KindMark'
import ChallengeStartFlow from '../components/challenges/ChallengeStartFlow'
import MenuSheet from '../components/MenuSheet'
import { APP_RESUMED_EVENT } from '../hooks/useAppResume'
import { useAuth } from '../contexts/AuthContext'
import { coverSizeForDisplay, coverUrl, imageIdFromCoverUrl } from '../services/igdbImage'
import { getUserById, getUserByUsername } from '../services/userService'
import {
  CIRCLE_CHALLENGES_UPDATED_EVENT,
  KIND_LABEL,
  challengesYear,
  formatDate,
  kindLabel,
  timeLeft,
} from '../services/circleChallengeService'
import { barPct, byRank, headlineFor, unitFor } from '../components/challenges/challengeStanding'
import './ChallengesPage.css'

const KIND_ORDER = ['clear_out', 'game_club', 'achievement_hunt', 'house_rules']

function nOf(n, one, many) {
  const v = Number(n)
  if (!Number.isFinite(v)) return ''
  return `${v} ${v === 1 ? one : many}`
}

function ratingText(n) {
  if (n == null || n === '') return null
  const v = Number(n)
  if (!Number.isFinite(v)) return null
  const rounded = Math.round(v * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

function joinBits(parts) {
  return parts.filter(Boolean).join(' · ')
}

function handleOf(user) {
  return user?.username || user?.displayName || null
}

function monthName(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'long' })
}

function coverSrc(cover) {
  if (!cover) return null
  if (cover.image) {
    const id = imageIdFromCoverUrl(cover.image)
    if (id) return coverUrl(id, coverSizeForDisplay(32))
    return cover.image
  }
  return null
}

function placeTone(item) {
  if (item?.kind === 'game_club') return 'club'
  // A solo run is a record, not a win: it never takes the winner's color.
  if (!(Number(item?.players) > 1)) return 'rest'
  const place = Number(item?.place)
  if (place === 1) return 'p1'
  if (place === 2 || place === 3) return 'p2'
  return 'rest'
}

function Face({ user }) {
  return (
    <span className="chp-face">
      <Avatar user={user} size="xs" ring={false} />
    </span>
  )
}

function PlacePip({ item }) {
  const tone = placeTone(item)
  if (tone === 'club') {
    return (
      <span className="chp-pip chp-pip--club" aria-label="Game Club">
        <Users size={12} aria-hidden="true" />
      </span>
    )
  }
  const place = Number(item?.place)
  if (!(place > 0)) return <span className="chp-pip chp-pip--rest" />
  return <span className={`chp-pip chp-pip--${tone}`}>{place}</span>
}

function PlaceTile({ item }) {
  const tone = placeTone(item)
  const players = Number(item?.players)
  if (tone === 'club') {
    return (
      <span className="chp-place chp-place--club" aria-hidden="true">
        <Users size={18} aria-hidden="true" />
      </span>
    )
  }
  const place = Number(item?.place)
  return (
    <span className={`chp-place chp-place--${tone}`}>
      {players > 1 ? (place > 0 ? place : '') : '–'}
      {players > 1 ? <small>{`of ${players}`}</small> : <small>solo</small>}
    </span>
  )
}

function finishedTitle(item) {
  if (!item) return ''
  if (item.kind === 'clear_out') {
    const t = Number(item.target)
    return t > 0 ? `First to ${t}` : 'Clear-Out'
  }
  if (item.kind === 'house_rules') return item.rule || 'House Rules'
  if (item.kind === 'achievement_hunt') return item.game?.title || 'Any game'
  if (item.kind === 'game_club') return item.game?.title || 'Game Club'
  return kindLabel(item.kind)
}

function finishedLine(item, isSelf) {
  const date = formatDate(item.finishedAt, { weekday: false })
  if (item.kind === 'game_club') {
    const mine = ratingText(item.myRating)
    const club = ratingText(item.clubAvg)
    const rated = mine
      ? (isSelf ? `You rated it ${mine}` : `Rated it ${mine}`)
      : null
    const avg = item.clubAvg == null || !Number.isFinite(Number(item.clubAvg)) ? null : Number(item.clubAvg).toFixed(1)
    return joinBits([rated, avg ? `club average ${avg}` : null, date])
  }
  const score = Number(item.score)
  const scoreBit = Number.isFinite(score) ? `${score} ${unitFor(item.kind, score)}` : null
  const players = Number(item.players) || 0
  if (players === 1) return joinBits([scoreBit, 'solo', date])
  if (item.won && players > 1) {
    const vsName = handleOf(item.versus)
    const vsScore = Number(item.versusScore)
    const gap = Number.isFinite(score) && Number.isFinite(vsScore) ? score - vsScore : null
    const ahead = gap != null && vsName ? `${gap} ahead of ${vsName}` : null
    return joinBits([scoreBit, ahead, date])
  }
  const winner = handleOf(item.winner)
  if (winner) return joinBits([scoreBit, `${winner} won`, date])
  return joinBits([scoreBit, date])
}

function kindSummary(kind, stats, isSelf) {
  if (!stats) return null
  const yours = isSelf ? 'Your' : 'Their'
  const count = Number(stats.count) || 0
  const wins = Number(stats.wins) || 0
  const total = Number(stats.total) || 0
  const best = Number(stats.best)
  if (kind === 'clear_out') {
    const head = `${total} Backlog ${total === 1 ? 'game' : 'games'} cleared`
    const from = `${nOf(wins, 'win', 'wins')} from ${nOf(count, 'Clear-Out', 'Clear-Outs')}.`
    const longest = best > 0 ? ` ${yours} longest: first to ${best}.` : ''
    return { head, sub: `${from}${longest}` }
  }
  if (kind === 'game_club') {
    const mine = ratingText(stats.myAvg)
    const club = ratingText(stats.clubAvg)
    const avgBits = []
    if (mine) avgBits.push(`${yours} average ${mine}`)
    if (club) avgBits.push(`the clubs averaged ${club}`)
    return {
      head: nOf(count, 'club', 'clubs'),
      sub: avgBits.length ? `${avgBits.join(' · ')}.` : '',
    }
  }
  if (kind === 'achievement_hunt') {
    const head = `${total} ${total === 1 ? 'achievement' : 'achievements'} hunted`
    const from = `${nOf(wins, 'win', 'wins')} from ${nOf(count, 'hunt', 'hunts')}.`
    const bestBit = best > 0 ? ` Best run: ${best}.` : ''
    return { head, sub: `${from}${bestBit}` }
  }
  if (kind === 'house_rules') {
    return {
      head: nOf(count, 'house rule', 'house rules'),
      sub: `${nOf(wins, 'win', 'wins')}.`,
    }
  }
  return null
}

function ownerScore(item, ownerId) {
  const rows = item?.standings || []
  const mine = rows.find((row) => row.user?.id === ownerId) || rows.find((row) => row.isMe)
  const n = Number(mine?.score)
  return Number.isFinite(n) ? n : 0
}

function leadScore(item) {
  return byRank(item?.standings).reduce((max, row) => Math.max(max, Number(row.score) || 0), 0)
}

function asOwnerView(item, ownerId, isSelf) {
  if (!item || isSelf) return item
  const standings = (item.standings || []).map((row) => ({
    ...row,
    isMe: row.user?.id === ownerId,
  }))
  const joined = standings.some((row) => row.isMe)
  return { ...item, standings, myState: joined ? 'joined' : item.myState }
}

function RunningCard({ item, ownerId, isSelf, onOpen }) {
  const view = asOwnerView(item, ownerId, isSelf)
  const club = item.kind === 'game_club'
  const head = club
    ? { strong: item.game?.title || '', rest: '' }
    : headlineFor(view)
  const left = timeLeft(item.endsAt)
  const target = Number(item.target)
  const showBar = Number.isFinite(target) && target > 0
  const pct = showBar ? barPct(view, ownerScore(view, ownerId), leadScore(view)) : 0
  return (
    <button type="button" className="chp-card chp-run" onClick={() => onOpen(item.id)}>
      <span className="chp-tile">
        <KindMark kind={item.kind} size={20} />
      </span>
      <span className="chp-run__t">
        <span className="chp-live">{kindLabel(item.kind)}</span>
        <b>
          {[head.strong, head.rest].filter(Boolean).join(' ') || kindLabel(item.kind)}
        </b>
        {left ? <span className="chp-sub">{left}</span> : null}
        {showBar ? (
          <span className="chp-bar" aria-hidden="true">
            <i style={{ '--chp-p': String(pct / 100) }} />
          </span>
        ) : null}
      </span>
      <ChevronRight className="chp-chev" size={18} aria-hidden="true" />
    </button>
  )
}

function FinishedRow({ item, isSelf, onOpen }) {
  const others = (item.others || []).slice(0, 3)
  const line = finishedLine(item, isSelf)
  return (
    <button type="button" className="chp-row" onClick={() => onOpen(item.id)}>
      <PlaceTile item={item} />
      <span className="chp-row__t">
        <span className="chp-kind">
          <KindMark kind={item.kind} size={14} />
          {kindLabel(item.kind)}
        </span>
        <b>{finishedTitle(item)}</b>
        {line ? <span className="chp-sub">{line}</span> : null}
      </span>
      {others.length > 0 ? (
        <span className="chp-stack">
          {others.map((user) => (
            <Face key={user.id} user={user} />
          ))}
        </span>
      ) : null}
      <ChevronRight className="chp-chev" size={18} aria-hidden="true" />
    </button>
  )
}

// What this page last showed for each owner, kept for the session. Opening a
// challenge unmounts the page; coming back repaints from here on the first
// frame (no skeleton, no entrance) and then checks for changes quietly.
const pageCache = new Map()

function ChallengesPage() {
  const navigate = useNavigate()
  const { username, userId: paramUserId } = useParams()
  const { user: authUser } = useAuth()
  const thisYear = new Date().getFullYear()

  const decodedUsername = decodeURIComponent(username || '')
  const decodedUserId = decodeURIComponent(paramUserId || '')
  // Keyed by the viewer too, so one account never sees another's copy.
  const cacheKey = `${authUser?.id || ''}|${decodedUserId}|${decodedUsername}`
  const [seed] = useState(() => pageCache.get(cacheKey) || null)
  const seedData = seed?.byYear?.[seed.year] || null

  const [routeUser, setRouteUser] = useState(seed?.routeUser || null)
  const [resolving, setResolving] = useState(!seed?.routeUser)
  const [year, setYear] = useState(seed?.year || thisYear)
  const [kind, setKind] = useState(seed?.kind || 'all')
  const [status, setStatus] = useState(seedData ? 'ready' : 'loading')
  const [data, setData] = useState(seedData)
  const [yearOpen, setYearOpen] = useState(false)
  const [startOpen, setStartOpen] = useState(false)
  const entered = useRef(!!seedData)
  const seq = useRef(0)
  const lastOwner = useRef(seed?.routeUser?.id ?? null)
  const keyRef = useRef(cacheKey)

  const remember = useCallback((patch) => {
    const prev = pageCache.get(keyRef.current) || { byYear: {} }
    pageCache.set(keyRef.current, { ...prev, ...patch })
  }, [])

  useEffect(() => {
    let alive = true
    const known = keyRef.current === cacheKey ? pageCache.get(cacheKey)?.routeUser : null
    keyRef.current = cacheKey
    // Already know who this is: keep what is on screen.
    if (known) return undefined
    setResolving(true)
    setRouteUser(null)
    async function resolve() {
      try {
        if (decodedUserId) {
          const row = await getUserById(decodedUserId)
          if (!alive) return
          setRouteUser(row)
          setResolving(false)
          return
        }
        if (!decodedUsername) {
          if (!alive) return
          setRouteUser(null)
          setResolving(false)
          return
        }
        const row = await getUserByUsername(decodedUsername)
        if (!alive) return
        setRouteUser(row)
        setResolving(false)
      } catch {
        if (!alive) return
        setRouteUser(null)
        setResolving(false)
      }
    }
    resolve()
    return () => { alive = false }
  }, [decodedUsername, decodedUserId, cacheKey])

  useEffect(() => {
    if (routeUser?.id) remember({ routeUser })
  }, [routeUser, remember])

  useEffect(() => {
    remember({ year, kind })
  }, [year, kind, remember])

  const load = useCallback(async (userId, nextYear) => {
    const blank = {
      year: nextYear,
      years: [nextYear],
      isSelf: false,
      user: null,
      record: { played: 0, wins: 0, top3: 0 },
      kinds: {},
      running: [],
      finished: [],
      covers: [],
    }
    if (!userId) {
      setData(blank)
      setStatus('ready')
      return
    }
    const token = ++seq.current
    const res = await challengesYear(userId, nextYear)
    if (token !== seq.current) return
    if (res.data) {
      setData(res.data)
      const prev = pageCache.get(keyRef.current) || { byYear: {} }
      pageCache.set(keyRef.current, {
        ...prev,
        byYear: { ...(prev.byYear || {}), [nextYear]: res.data },
      })
    } else setData((prev) => prev || blank)
    setStatus('ready')
  }, [])

  useEffect(() => {
    // Only a real change of owner clears the page. On a return visit the
    // owner is already known, so the remembered page stays up.
    const id = routeUser?.id ?? null
    if (lastOwner.current === id) return
    lastOwner.current = id
    setData(null)
    setStatus('loading')
    setKind('all')
    setYear(thisYear)
    entered.current = false
  }, [routeUser?.id, thisYear])

  useEffect(() => {
    if (resolving) return
    load(routeUser?.id || null, year)
  }, [resolving, routeUser?.id, year, load])

  useEffect(() => {
    const onRefresh = () => {
      if (routeUser?.id) load(routeUser.id, year)
    }
    window.addEventListener(CIRCLE_CHALLENGES_UPDATED_EVENT, onRefresh)
    window.addEventListener(APP_RESUMED_EVENT, onRefresh)
    window.addEventListener('activityUpdated', onRefresh)
    return () => {
      window.removeEventListener(CIRCLE_CHALLENGES_UPDATED_EVENT, onRefresh)
      window.removeEventListener(APP_RESUMED_EVENT, onRefresh)
      window.removeEventListener('activityUpdated', onRefresh)
    }
  }, [load, routeUser?.id, year])

  const isSelf = !!(authUser?.id && routeUser?.id && authUser.id === routeUser.id)
    || data?.isSelf === true
  const ownerId = routeUser?.id || data?.user?.id || null
  const pageUsername = routeUser?.username || data?.user?.username || decodedUsername
  const title = isSelf ? 'Challenges' : (pageUsername ? `${pageUsername}'s challenges` : 'Challenges')

  const years = data?.years?.length ? data.years : [year]
  const yearLocked = years.length <= 1
  const running = data?.running || []
  const finished = data?.finished || []
  const covers = data?.covers || []
  const record = data?.record || { played: 0, wins: 0, top3: 0 }

  const kindCounts = useMemo(() => {
    const counts = { all: running.length + finished.length }
    for (const k of KIND_ORDER) counts[k] = 0
    for (const item of running) {
      if (item.kind && counts[item.kind] != null) counts[item.kind] += 1
    }
    for (const item of finished) {
      if (item.kind && counts[item.kind] != null) counts[item.kind] += 1
    }
    return counts
  }, [running, finished])

  useEffect(() => {
    if (kind !== 'all' && !(kindCounts[kind] > 0)) setKind('all')
  }, [kind, kindCounts])

  const filteredRunning = kind === 'all' ? running : running.filter((item) => item.kind === kind)
  const filteredFinished = kind === 'all' ? finished : finished.filter((item) => item.kind === kind)

  const months = useMemo(() => {
    const groups = []
    for (const item of filteredFinished) {
      const label = monthName(item.finishedAt) || 'Earlier'
      const last = groups[groups.length - 1]
      if (!last || last.label !== label) groups.push({ label, items: [item] })
      else last.items.push(item)
    }
    return groups
  }, [filteredFinished])

  const pageEmpty = status === 'ready' && running.length === 0 && finished.length === 0
  const loading = resolving || (status === 'loading' && !data)
  const showEnter = !loading && !entered.current
  if (!loading) entered.current = true

  const lastTen = finished.slice(0, 10)
  const summary = kind !== 'all' ? kindSummary(kind, data?.kinds?.[kind], isSelf) : null
  const summaryCovers = kind === 'clear_out' ? covers.slice(0, 8) : []

  const openChallenge = (id) => {
    if (id) navigate(`/challenge/${id}`)
  }

  const yearItems = years.map((y) => ({
    label: String(y),
    selected: y === year,
    onClick: () => setYear(y),
  }))

  return (
    <div className={`chp${showEnter ? ' chp--in' : ''}`}>
      <header className="chp-top">
        <button
          type="button"
          className="chp-back"
          onClick={() => navigate(-1)}
          aria-label="Go back"
        >
          <ChevronLeft size={20} aria-hidden="true" />
        </button>
        <h1 className="chp-title">{title}</h1>
        <button
          type="button"
          className={`chp-year${yearLocked ? ' chp-year--locked' : ''}`}
          onClick={() => { if (!yearLocked) setYearOpen(true) }}
          disabled={yearLocked}
          aria-label={yearLocked ? `Year ${year}` : `Year ${year}. Choose a year.`}
        >
          {year}
          {yearLocked ? null : <ChevronDown size={14} aria-hidden="true" />}
        </button>
      </header>

      <div className="chp-body">
        {loading ? (
          <>
            <div className="chp-card chp-rec chp-rec--hold" aria-hidden="true" />
            <div className="chp-card chp-hold" aria-hidden="true" />
          </>
        ) : pageEmpty ? (
          <div className="chp-empty">
            <p className="chp-sub">
              {isSelf ? 'No challenges this year.' : 'No challenges to show.'}
            </p>
            {isSelf ? (
              <button
                type="button"
                className="chp-start"
                onClick={() => setStartOpen(true)}
              >
                Start a challenge
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <section className="chp-card chp-rec" aria-label="Record">
              <div className="chp-rec__n">
                <div className="chp-rec__w">
                  <b>{record.wins}</b>
                  <span>wins</span>
                </div>
                <div>
                  <b>{record.top3}</b>
                  <span>top-three finishes</span>
                </div>
                <div>
                  <b>{record.played}</b>
                  <span>challenges played</span>
                </div>
              </div>
              {lastTen.length > 0 ? (
                <div className="chp-form">
                  <div className="chp-form__l">
                    <span>Last 10, newest first</span>
                    <span>place</span>
                  </div>
                  <div className="chp-form__r">
                    {lastTen.map((item) => (
                      <PlacePip key={item.id} item={item} />
                    ))}
                  </div>
                </div>
              ) : null}
            </section>

            <div className="chp-chips" role="group" aria-label="Kind">
              <button
                type="button"
                className="chp-chip"
                aria-pressed={kind === 'all'}
                onClick={() => setKind('all')}
              >
                All
                <span>{kindCounts.all}</span>
              </button>
              {KIND_ORDER.filter((k) => kindCounts[k] > 0).map((k) => (
                <button
                  key={k}
                  type="button"
                  className="chp-chip"
                  aria-pressed={kind === k}
                  onClick={() => setKind(k)}
                >
                  <KindMark kind={k} size={14} />
                  {KIND_LABEL[k]}
                  <span>{kindCounts[k]}</span>
                </button>
              ))}
            </div>

            {summary ? (
              <section className="chp-card chp-sum">
                <span className="chp-tile">
                  <KindMark kind={kind} size={20} />
                </span>
                <span className="chp-sum__t">
                  <b>{summary.head}</b>
                  {summary.sub ? <span className="chp-sub">{summary.sub}</span> : null}
                  {summaryCovers.length > 0 ? (
                    <span className="chp-covers">
                      {summaryCovers.map((cover) => {
                        const src = coverSrc(cover)
                        return src ? (
                          <span key={cover.igdbGameId} className="chp-cover">
                            <img src={src} alt="" />
                          </span>
                        ) : (
                          <span key={cover.igdbGameId} className="chp-cover chp-cover--empty" />
                        )
                      })}
                    </span>
                  ) : null}
                </span>
              </section>
            ) : null}

            {filteredRunning.length > 0 ? (
              <section>
                <h2 className="chp-h">
                  Running now
                  <small>{filteredRunning.length}</small>
                </h2>
                <div className="chp-runs">
                  {filteredRunning.map((item) => (
                    <RunningCard
                      key={item.id}
                      item={item}
                      ownerId={ownerId}
                      isSelf={isSelf}
                      onOpen={openChallenge}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            <section>
              <h2 className="chp-h">
                Finished
                <small>{`${filteredFinished.length} this year`}</small>
              </h2>
              {filteredFinished.length === 0 ? (
                <div className="chp-card chp-quiet">
                  <span className="chp-sub">Nothing finished here yet.</span>
                </div>
              ) : (
                months.map((group) => (
                  <div key={group.label}>
                    <p className="chp-month">{group.label}</p>
                    <div className="chp-card">
                      {group.items.map((item) => (
                        <FinishedRow
                          key={item.id}
                          item={item}
                          isSelf={isSelf}
                          onOpen={openChallenge}
                        />
                      ))}
                    </div>
                  </div>
                ))
              )}
            </section>
          </>
        )}
      </div>

      <MenuSheet
        isOpen={yearOpen}
        onClose={() => setYearOpen(false)}
        title="Year"
        ariaLabel="Choose a year"
        items={yearItems}
      />
      {isSelf ? (
        <ChallengeStartFlow
          isOpen={startOpen}
          onClose={() => setStartOpen(false)}
          onStarted={(id) => navigate(`/challenge/${id}`)}
        />
      ) : null}
    </div>
  )
}

export default ChallengesPage
