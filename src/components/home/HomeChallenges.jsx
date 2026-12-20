import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Clock, Plus } from 'lucide-react'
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
  respondToChallenge,
} from '../../services/circleChallengeService'
import {
  barPct,
  byRank,
  clockFor,
  clubCredits,
  clubProgress,
  headlineFor,
  viewerLeads,
} from '../challenges/challengeStanding'
import { useTimeToBeat } from '../challenges/useTimeToBeat'
import './HomeChallenges.css'

function whoName(user) {
  return user?.username || user?.displayName || 'Someone'
}

function Face({ user, size }) {
  return (
    <span className={`hc-face hc-face--${size}`}>
      <Avatar user={user} size={size === 'lg' ? 'md' : 'xs'} ring={false} />
    </span>
  )
}

function timeCopy(item, club) {
  const clock = clockFor(item)
  if (club) return `${clock.left}d`
  return `${clock.left}d left`
}

function finishedCopy(item) {
  const kind = kindLabel(item.kind)
  if (item.kind === 'game_club' || !item.winner) return `${kind} wrapped up`
  const meWon = (item.standings || []).some((row) => row.isMe && row.user?.id === item.winner.id)
  if (meWon) return `You won a ${kind}`
  return `${whoName(item.winner)} won a ${kind}`
}

function clubLine(item, beatSeconds) {
  const { n, m } = clubCredits(item)
  const me = (item.standings || []).find((row) => row.isMe)
  const head = `${n} of ${m} finished`
  if (!me) return head
  const prog = clubProgress(me, beatSeconds)
  if (prog.finished) return `${head} · you finished it`
  return prog.text ? `${head} · you: ${prog.text}` : head
}

function RaceCard({ item, onOpen }) {
  const clock = clockFor(item)
  const head = headlineFor(item)
  const rows = byRank(item.standings).slice(0, 3)
  const lead = rows.reduce((max, row) => Math.max(max, Number(row.score) || 0), 0)
  const soon = clock.left < 4
  const wash = viewerLeads(item)
  return (
    <button
      type="button"
      className={`hc-card${wash ? ' hc-card--lead' : ''}`}
      onClick={() => onOpen(item.id)}
    >
      <span className="hc-card__top">
        <span className="hc-kind">
          <KindMark kind={item.kind} size={14} />
          {kindLabel(item.kind)}
        </span>
        <span className={`hc-time${soon ? ' hc-time--soon' : ''}`}>
          <Clock size={13} aria-hidden="true" />
          {timeCopy(item, false)}
        </span>
      </span>
      <span className="hc-headl">
        {head.strong ? <b>{head.strong}</b> : null}
        {head.rest ? ` ${head.rest}` : ''}
      </span>
      {rows.length > 0 && (
        <span className="hc-mini">
          {rows.map((row) => {
            const pct = barPct(item, row.score, lead)
            return (
              <span key={row.user?.id || row.rank} className={`hc-mini__l${row.isMe ? ' hc-mini__l--me' : ''}`}>
                <Face user={row.user} size="xs" />
                <span className="hc-bar" aria-hidden="true">
                  <i style={{ '--hc-p': String(pct / 100) }} />
                </span>
                <span className="hc-mini__s">{Number.isFinite(Number(row.score)) ? row.score : 0}</span>
              </span>
            )
          })}
        </span>
      )}
    </button>
  )
}

function ClubCard({ item, onOpen }) {
  const beatSeconds = useTimeToBeat(item.game?.igdbGameId)
  const clock = clockFor(item)
  const soon = clock.left < 4
  const cover = item.game?.coverImageId
    ? coverUrl(item.game.coverImageId, coverSizeForDisplay(60))
    : null
  const faces = byRank(item.standings)
  return (
    <button type="button" className="hc-card hc-card--club" onClick={() => onOpen(item.id)}>
      {cover ? (
        <span className="hc-cover">
          <img src={cover} alt="" />
        </span>
      ) : (
        <span className="hc-cover hc-cover--empty" />
      )}
      <span className="hc-card__col">
        <span className="hc-card__top">
          <span className="hc-kind">
            <KindMark kind={item.kind} size={14} />
            {kindLabel(item.kind)}
          </span>
          <span className={`hc-time${soon ? ' hc-time--soon' : ''}`}>
            <Clock size={13} aria-hidden="true" />
            {timeCopy(item, true)}
          </span>
        </span>
        {item.game?.title ? <span className="hc-headl hc-headl--club">{item.game.title}</span> : null}
        <span className="hc-sub">{clubLine(item, beatSeconds)}</span>
        {faces.length > 0 && (
          <span className="hc-faces">
            {faces.map((row) => (
              <span
                key={row.user?.id || row.rank}
                className={`hc-faces__i${row.score === 1 ? ' hc-faces__i--done' : ''}`}
              >
                <Face user={row.user} size="sm" />
              </span>
            ))}
          </span>
        )}
      </span>
    </button>
  )
}

function InviteCard({ item, busy, onOpen, onJoin, onDecline }) {
  const who = whoName(item.invitedBy)
  const label = item.fromFollowed === false ? `Request from ${who}` : `${who} invited you`
  return (
    <div className="hc-card hc-card--invite">
      <button type="button" className="hc-invite__open" onClick={() => onOpen(item.id)}>
        <span className="hc-headl hc-headl--club">{label}</span>
        <span className="hc-kind">
          <KindMark kind={item.kind} size={14} />
          {kindLabel(item.kind)}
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

function FinishedCard({ item, onOpen }) {
  const when = formatDate(item.finishedAt || item.endsAt, { weekday: false })
  return (
    <button type="button" className="hc-card hc-card--done" onClick={() => onOpen(item.id)}>
      {item.winner ? <Face user={item.winner} size="lg" /> : <KindMark kind={item.kind} size={18} />}
      <span className="hc-headl hc-headl--club">{finishedCopy(item)}</span>
      {when ? <span className="hc-sub">{when}</span> : null}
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
          Start a challenge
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
