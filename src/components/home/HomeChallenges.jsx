import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Flag, Plus } from 'lucide-react'
import Avatar from '../Avatar'
import KindMark from '../challenges/KindMark'
import ChallengeStartFlow from '../challenges/ChallengeStartFlow'
import { showToast } from '../Toast'
import { APP_RESUMED_EVENT } from '../../hooks/useAppResume'
import { useAuth } from '../../contexts/AuthContext'
import { getProfile } from '../../services/profileService'
import { coverSizeForDisplay, coverUrl } from '../../services/igdbImage'
import { addGameToBacklog, getGameStatus } from '../../services/libraryService'
import {
  CIRCLE_CHALLENGES_UPDATED_EVENT,
  challengeErrorText,
  challengesMine,
  formatDate,
  kindLabel,
  libraryGameFrom,
  ordinal,
  respondToChallenge,
} from '../../services/circleChallengeService'
import {
  byRank,
  clockFor,
  clubCredits,
  clubProgress,
  headlineFor,
  lanePct,
  sublineFor,
  unitFor,
  viewerLeads,
} from '../challenges/challengeStanding'
import { useTimeToBeat } from '../challenges/useTimeToBeat'
import './HomeChallenges.css'

function whoName(user) {
  return user?.username || user?.displayName || 'Someone'
}

function scoreOf(row) {
  const n = Number(row?.score)
  return Number.isFinite(n) ? n : 0
}

function Face({ user, size, me }) {
  return (
    <span className={`hc-face hc-face--${size}${me ? ' hc-face--me' : ''}`}>
      <Avatar user={user} size={size === 'lg' ? 'md' : 'xs'} ring={false} />
    </span>
  )
}

/** Overlapping faces, the way the app shows who is in something. */
function FaceStack({ rows, max = 4 }) {
  const list = (rows || []).filter((row) => row?.user)
  if (!list.length) return null
  const shown = list.slice(0, max)
  const extra = list.length - shown.length
  return (
    <span className="hc-stack" aria-hidden="true">
      {shown.map((row, index) => (
        <Face key={row.user.id || index} user={row.user} size="sm" me={row.isMe} />
      ))}
      {extra > 0 ? <span className="hc-stack__more">+{extra}</span> : null}
    </span>
  )
}

function Eyebrow({ item, right }) {
  return (
    <span className="hc-eyebrow">
      <span className="hc-eyebrow__k">
        <KindMark kind={item.kind} size={13} />
        {kindLabel(item.kind)}
      </span>
      {right || null}
    </span>
  )
}

function leftCopy(item) {
  const clock = clockFor(item)
  if (clock.left <= 0) return 'Last day'
  return `${clock.left}d left`
}

function Foot({ children, right, soon }) {
  return (
    <span className="hc-foot">
      <span className="hc-foot__l">{children}</span>
      {right ? <span className={`hc-foot__r${soon ? ' hc-foot__r--soon' : ''}`}>{right}</span> : null}
    </span>
  )
}

function raceTarget(item) {
  const t = Number(item?.target)
  const counts = item?.kind === 'clear_out' || item?.kind === 'house_rules'
  return counts && Number.isFinite(t) && t > 0 ? t : null
}

/** Up to three runners for the road: the leaders, and always the viewer. */
function runnersFor(rows) {
  const top = rows.slice(0, 3)
  const me = rows.find((row) => row.isMe)
  if (me && !top.includes(me)) top[top.length - 1] = me
  return top
}

function RaceCard({ item, onOpen }) {
  const clock = clockFor(item)
  const head = headlineFor(item)
  const rows = byRank(item.standings)
  const me = rows.find((row) => row.isMe) || null
  const lead = rows.reduce((max, row) => Math.max(max, scoreOf(row)), 0)
  const target = raceTarget(item)
  const runners = runnersFor(rows)
  const wash = viewerLeads(item)
  const sub = sublineFor(item)
  const seen = {}
  // The viewer is drawn last so their face sits on top of a tie.
  const drawn = runners
    .map((row) => {
      const pct = lanePct(item, row.score, lead)
      const key = String(Math.round(pct))
      const nudge = seen[key] || 0
      seen[key] = nudge + 1
      return { row, pct, nudge }
    })
    .sort((a, b) => Number(a.row.isMe) - Number(b.row.isMe))
  const mePct = me ? lanePct(item, me.score, lead) : 0
  return (
    <button
      type="button"
      className={`hc-card${wash ? ' hc-card--lead' : ''}`}
      onClick={() => onOpen(item.id)}
    >
      <Eyebrow
        item={item}
        right={me && rows.length > 1 ? (
          <span className="hc-score">
            <b>{scoreOf(me)}</b>
            {target ? <small>/{target}</small> : null}
          </span>
        ) : null}
      />
      <span className="hc-headl">
        {head.strong ? <b>{head.strong}</b> : null}
        {head.rest ? ` ${head.rest}` : ''}
      </span>
      <span className={`hc-road${target ? ' hc-road--flag' : ''}`} aria-hidden="true">
        <span className="hc-road__line">
          <i style={{ '--hc-p': String(mePct / 100) }} />
        </span>
        {target ? (
          <span className="hc-road__flag">
            <Flag size={12} />
          </span>
        ) : null}
        {drawn.map(({ row, pct, nudge }) => (
          <span
            key={row.user?.id || row.rank}
            className="hc-runner"
            style={{
              '--hc-x': String(pct / 100),
              '--hc-n': String(pct > 50 ? -nudge : nudge),
            }}
          >
            <Face user={row.user} size="sm" me={row.isMe} />
          </span>
        ))}
      </span>
      <Foot right={leftCopy(item)} soon={clock.left < 4}>
        <span className="hc-foot__t">{sub || `${rows.length} racing`}</span>
      </Foot>
    </button>
  )
}

const CLUB_STATUS = {
  playing: 'Currently Playing',
  want_to_play: 'In your Backlog',
  dropped: 'Dropped',
}

function clubMine(me, prog) {
  if (!me) return null
  if (prog.finished) return prog.text ? `You finished it · ${prog.text}` : 'You finished it'
  if (prog.text) return `You: ${prog.text}`
  return CLUB_STATUS[me.status] || 'Not started yet'
}

function ClubCard({ item, onOpen }) {
  const beatSeconds = useTimeToBeat(item.game?.igdbGameId)
  const clock = clockFor(item)
  const cover = item.game?.coverImageId
    ? coverUrl(item.game.coverImageId, coverSizeForDisplay(72))
    : null
  const rows = byRank(item.standings)
  const me = rows.find((row) => row.isMe) || null
  const prog = clubProgress(me, beatSeconds)
  const { n, m } = clubCredits(item)
  const mine = clubMine(me, prog)
  return (
    <button type="button" className="hc-card hc-card--club" onClick={() => onOpen(item.id)}>
      <span className="hc-club">
        <span className={`hc-cover${cover ? '' : ' hc-cover--empty'}`}>
          {cover ? <img src={cover} alt="" /> : null}
        </span>
        <span className="hc-club__col">
          <Eyebrow item={item} />
          {item.game?.title ? <span className="hc-headl hc-headl--game">{item.game.title}</span> : null}
          {/* The slot keeps its height when there is nothing real to
              measure, so the card never jumps once hours load. */}
          <span
            className={`hc-prog${me && prog.percent != null ? '' : ' hc-prog--none'}${prog.finished ? ' hc-prog--done' : ''}`}
            aria-hidden="true"
          >
            <i style={{ '--hc-p': String((prog.percent || 0) / 100) }} />
          </span>
          {mine ? <span className="hc-sub">{mine}</span> : null}
        </span>
      </span>
      <Foot right={leftCopy(item)} soon={clock.left < 4}>
        <FaceStack rows={rows} max={3} />
        <span className="hc-foot__t">{m > 1 ? `${n} of ${m} finished` : 'Just you so far'}</span>
      </Foot>
    </button>
  )
}

function InviteCard({ item, busy, onOpen, onJoin, onDecline }) {
  const who = whoName(item.invitedBy)
  const label = item.fromFollowed === false ? `Request from ${who}` : `${who} invited you`
  return (
    <div className="hc-card hc-card--invite">
      <button type="button" className="hc-invite__open" onClick={() => onOpen(item.id)}>
        <Eyebrow item={item} />
        <span className="hc-invite__who">
          {item.invitedBy ? <Face user={item.invitedBy} size="lg" /> : null}
          <span className="hc-headl hc-headl--game">{label}</span>
        </span>
      </button>
      <span className="hc-invite__actions">
        <button type="button" className="hc-btn" disabled={busy} onClick={() => onJoin(item)}>
          Join
        </button>
        <button type="button" className="hc-btn hc-btn--ghost" disabled={busy} onClick={() => onDecline(item)}>
          Decline
        </button>
      </span>
    </div>
  )
}

/** The big line and the small line of a wrapped-up card. */
function finishedCopy(item, rows, me) {
  const solo = rows.length < 2
  const top = rows[0] || null
  const topScore = scoreOf(top)
  if (item.kind === 'game_club') {
    const { n, m } = clubCredits(item)
    return {
      big: item.game?.title || kindLabel(item.kind),
      small: null,
      line: m > 1 ? `${n} of ${m} finished it` : (n === 1 ? 'You finished it' : 'Nobody finished it'),
      won: false,
    }
  }
  if (me && solo) {
    const score = scoreOf(me)
    return { big: String(score), small: unitFor(item.kind, score), line: 'Solo run', won: false }
  }
  if (me) {
    const place = me.rank > 0 ? me.rank : rows.indexOf(me) + 1
    const won = !!item.winner && item.winner.id === me.user?.id
    const mine = scoreOf(me)
    return {
      big: ordinal(place),
      small: `of ${rows.length}`,
      line: won
        ? `You won with ${mine} ${unitFor(item.kind, mine)}`
        : (item.winner ? `${whoName(item.winner)} won with ${topScore}` : 'Nobody won'),
      won,
    }
  }
  return {
    big: item.winner ? whoName(item.winner) : 'No winner',
    small: null,
    line: item.winner ? `won with ${topScore} ${unitFor(item.kind, topScore)}` : 'Nobody scored',
    won: false,
  }
}

function FinishedCard({ item, onOpen }) {
  const when = formatDate(item.finishedAt || item.endsAt, { weekday: false })
  const rows = byRank(item.standings)
  const me = rows.find((row) => row.isMe) || null
  const copy = finishedCopy(item, rows, me)
  const club = item.kind === 'game_club'
  const cover = club && item.game?.coverImageId
    ? coverUrl(item.game.coverImageId, coverSizeForDisplay(72))
    : null
  return (
    <button
      type="button"
      className={`hc-card hc-card--done${copy.won ? ' hc-card--lead' : ''}`}
      onClick={() => onOpen(item.id)}
    >
      <Eyebrow item={item} right={<span className="hc-tag">Wrapped up</span>} />
      {club ? (
        <span className="hc-club hc-club--done">
          <span className={`hc-cover hc-cover--sm${cover ? '' : ' hc-cover--empty'}`}>
            {cover ? <img src={cover} alt="" /> : null}
          </span>
          <span className="hc-club__col">
            <span className="hc-headl hc-headl--game">{copy.big}</span>
            <span className="hc-sub">{copy.line}</span>
          </span>
        </span>
      ) : (
        <span className="hc-result">
          <span className={`hc-place${copy.won ? ' hc-place--won' : ''}`}>
            {copy.big}
            {copy.small ? <small>{copy.small}</small> : null}
          </span>
          <span className="hc-sub">{copy.line}</span>
        </span>
      )}
      <Foot right={when || null}>
        <FaceStack rows={rows} />
      </Foot>
    </button>
  )
}

function HomeChallenges() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const [status, setStatus] = useState('loading')
  const [data, setData] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [startOpen, setStartOpen] = useState(false)

  const load = useCallback(async () => {
    const res = await challengesMine()
    if (res.data) setData(res.data)
    setStatus('ready')
  }, [])

  useEffect(() => {
    let alive = true
    challengesMine().then((res) => {
      if (!alive) return
      if (res.data) setData(res.data)
      setStatus('ready')
    })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const onRefresh = () => { load() }
    window.addEventListener(CIRCLE_CHALLENGES_UPDATED_EVENT, onRefresh)
    window.addEventListener(APP_RESUMED_EVENT, onRefresh)
    // Fired once a finish (or any library change) is saved, so the count
    // here moves right after the game does, not on the next app resume.
    window.addEventListener('activityUpdated', onRefresh)
    return () => {
      window.removeEventListener(CIRCLE_CHALLENGES_UPDATED_EVENT, onRefresh)
      window.removeEventListener(APP_RESUMED_EVENT, onRefresh)
      window.removeEventListener('activityUpdated', onRefresh)
    }
  }, [load])

  const open = (id) => navigate(`/challenge/${id}`)

  const openAll = () => {
    const username = getProfile()?.username
    if (username) navigate(`/user/${encodeURIComponent(username)}/challenges`)
    else if (user?.id) navigate(`/user/id/${encodeURIComponent(user.id)}/challenges`)
  }

  const join = async (item) => {
    if (busyId) return
    setBusyId(item.id)
    const res = await respondToChallenge(item.id, true)
    if (res.error) {
      setBusyId(null)
      showToast(challengeErrorText(res.error) || "Couldn't join the challenge", 'error')
      return
    }
    if (item.kind === 'game_club') {
      const game = libraryGameFrom(item)
      if (game && !getGameStatus(game.id)) await addGameToBacklog(game)
    }
    setBusyId(null)
    await load()
  }

  const decline = async (item) => {
    if (busyId) return
    setBusyId(item.id)
    const res = await respondToChallenge(item.id, false)
    setBusyId(null)
    if (res.error) {
      showToast(challengeErrorText(res.error) || "Couldn't decline the challenge", 'error')
      return
    }
    await load()
  }

  const invites = data?.invites || []
  const active = [...(data?.active || [])].sort((a, b) => {
    const ae = new Date(a.endsAt).getTime()
    const be = new Date(b.endsAt).getTime()
    return (Number.isFinite(ae) ? ae : 0) - (Number.isFinite(be) ? be : 0)
  })
  const finished = data?.finished || []
  const empty = invites.length + active.length + finished.length === 0

  if (status === 'loading' && !data) {
    return <section className="home-section hc hc-reserve" aria-hidden="true" />
  }
  if (empty) return null

  return (
    <section className="home-section hc" aria-label="Challenges">
      <div className="hc-title">
        <h2 className="home-section-title">Challenges</h2>
        <button type="button" className="hc-see" onClick={openAll}>See all</button>
      </div>
      <div className="hc-rail">
        {invites.map((item) => (
          <InviteCard
            key={item.id}
            item={item}
            busy={busyId === item.id}
            onOpen={open}
            onJoin={join}
            onDecline={decline}
          />
        ))}
        {active.map((item) => (
          item.kind === 'game_club'
            ? <ClubCard key={item.id} item={item} onOpen={open} />
            : <RaceCard key={item.id} item={item} onOpen={open} />
        ))}
        {finished.map((item) => (
          <FinishedCard key={item.id} item={item} onOpen={open} />
        ))}
        <button type="button" className="hc-card hc-card--new" onClick={() => setStartOpen(true)}>
          <span className="hc-new__plus"><Plus size={22} aria-hidden="true" /></span>
          <span className="hc-new__t">Start a challenge</span>
          <span className="hc-new__s">Race your circle</span>
        </button>
      </div>
      <ChallengeStartFlow
        isOpen={startOpen}
        onClose={() => setStartOpen(false)}
        onStarted={(id) => navigate(`/challenge/${id}`)}
      />
    </section>
  )
}

export default HomeChallenges
