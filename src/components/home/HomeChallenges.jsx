import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import KindMark from '../challenges/KindMark'
import { showToast } from '../Toast'
import { APP_RESUMED_EVENT } from '../../hooks/useAppResume'
import { coverUrl } from '../../services/igdbImage'
import { addGameToBacklog, getGameStatus } from '../../services/libraryService'
import {
  CIRCLE_CHALLENGES_UPDATED_EVENT,
  challengeErrorText,
  challengesMine,
  kindLabel,
  libraryGameFrom,
  ordinal,
  respondToChallenge,
  timeLeft,
} from '../../services/circleChallengeService'
import './HomeChallenges.css'

function whoName(user) {
  return user?.username || user?.displayName || 'Someone'
}

function cardTitle(item) {
  const name = kindLabel(item.kind)
  if (item.game?.title && item.kind !== 'clear_out') return `${name}: ${item.game.title}`
  return name
}

function placeLine(item) {
  const me = (item.standings || []).find((row) => row.isMe)
  const left = timeLeft(item.endsAt)
  if (!me) return left
  const score = item.target != null ? `${me.score} of ${item.target}` : String(me.score)
  return [`${ordinal(me.rank)} · ${score}`, left].filter(Boolean).join(' · ')
}

function finishedLine(item) {
  const name = kindLabel(item.kind)
  if (item.kind === 'game_club' || !item.winner) return `${name} wrapped up`
  return `${name} wrapped up · ${whoName(item.winner)} won`
}

function fillFor(item) {
  const me = (item.standings || []).find((row) => row.isMe)
  if (!item.target || !me) return 0
  return Math.max(0, Math.min(1, me.score / item.target))
}

function HomeChallenges() {
  const navigate = useNavigate()
  const [status, setStatus] = useState('loading')
  const [data, setData] = useState(null)
  const [busyId, setBusyId] = useState(null)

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
  const active = data?.active || []
  const finished = data?.finished || []
  const empty = invites.length + active.length + finished.length === 0

  if (status === 'loading' && !data) {
    return <section className="home-section home-section-padded hc-reserve" aria-hidden="true" />
  }
  if (empty) return null

  return (
    <section className="home-section home-section-padded" aria-label="Challenges">
      <h2 className="home-section-title">Challenges</h2>
      <div className="hc-list">
        {invites.map((item) => {
          const who = whoName(item.invitedBy)
          const label = item.fromFollowed === false ? `Request from ${who}` : `${who} invited you`
          return (
            <div key={item.id} className="hc-invite">
              <button type="button" className="hc-invite__open" onClick={() => open(item.id)}>
                <span className="hc-invite__label">{label}</span>
                <span className="text-caption">{kindLabel(item.kind)}</span>
              </button>
              <div className="hc-invite__actions">
                <button
                  type="button"
                  className="hc-btn"
                  disabled={busyId === item.id}
                  onClick={() => join(item)}
                >
                  Join
                </button>
                <button
                  type="button"
                  className="hc-btn hc-btn--ghost"
                  disabled={busyId === item.id}
                  onClick={() => decline(item)}
                >
                  Decline
                </button>
              </div>
            </div>
          )
        })}

        {active.map((item) => {
          const cover = item.game?.coverImageId ? coverUrl(item.game.coverImageId, 'cover_small') : null
          const fill = fillFor(item)
          return (
            <button key={item.id} type="button" className="hc-card" onClick={() => open(item.id)}>
              {cover ? (
                <img className="hc-cover" src={cover} alt="" />
              ) : (
                <span className="hc-disc"><KindMark kind={item.kind} /></span>
              )}
              <span className="hc-card__main">
                <span className="hc-card__title">{cardTitle(item)}</span>
                <span className="text-caption hc-card__sub">{placeLine(item)}</span>
                {item.target != null && (
                  <span className="hc-track" aria-hidden="true">
                    <span className="hc-fill" style={{ '--cc-p': String(fill) }} />
                  </span>
                )}
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          )
        })}

        {finished.map((item) => (
          <button key={item.id} type="button" className="hc-done" onClick={() => open(item.id)}>
            <KindMark kind={item.kind} size={16} />
            <span className="hc-done__label">{finishedLine(item)}</span>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        ))}
      </div>
    </section>
  )
}

export default HomeChallenges
