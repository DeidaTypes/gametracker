import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Flag } from 'lucide-react'
import { LuChevronRight } from 'react-icons/lu'
import { APP_RESUMED_EVENT } from '../../hooks/useAppResume'
import { getUserById } from '../../services/userService'
import {
  CIRCLE_CHALLENGES_UPDATED_EVENT,
  challengesYear,
} from '../../services/circleChallengeService'
import './ProfileChallengesRow.css'

function count(n, one, many) {
  return `${n} ${n === 1 ? one : many}`
}

const RING = 44
const STROKE = 4
const R = (RING - STROKE) / 2
const CIRC = 2 * Math.PI * R
const SLOTS = 8

function resultTone(item) {
  if (item?.kind === 'game_club') return 'club'
  // A solo run is a record, not a win: it never takes the winner's color.
  if (!(Number(item?.players) > 1)) return 'rest'
  const place = Number(item?.place)
  if (place === 1) return 'win'
  if (place === 2 || place === 3) return 'top'
  return 'rest'
}

/**
 * The record as a ring, the same size and weight as the goal ring above it:
 * one segment per recent challenge, newest first from the top, filled for a
 * win and half-filled for a top-three finish. Wins sit in the middle.
 */
function RecordRing({ finished, wins, played }) {
  const list = (finished || []).slice(0, SLOTS)
  const gap = list.length > 1 ? 5 : 0
  const seg = list.length > 0 ? CIRC / list.length - gap : 0
  return (
    <span className="pcr-ring" aria-hidden="true">
      <svg width={RING} height={RING} viewBox={`0 0 ${RING} ${RING}`}>
        <circle className="pcr-ring__track" cx={RING / 2} cy={RING / 2} r={R} fill="none" strokeWidth={STROKE} />
        {list.map((item, index) => (
          <circle
            key={item.id || index}
            className={`pcr-ring__seg pcr-ring__seg--${resultTone(item)}`}
            cx={RING / 2}
            cy={RING / 2}
            r={R}
            fill="none"
            strokeWidth={STROKE}
            strokeLinecap={list.length > 1 ? 'round' : 'butt'}
            strokeDasharray={`${Math.max(0.1, seg)} ${CIRC}`}
            strokeDashoffset={-(index * (CIRC / list.length) + gap / 2)}
            transform={`rotate(-90 ${RING / 2} ${RING / 2})`}
          />
        ))}
      </svg>
      <span className="pcr-ring__mid">
        {wins > 0 ? wins : played > 0 ? played : <Flag size={16} />}
      </span>
    </span>
  )
}

function ProfileChallengesRow({ userId, isOwnProfile = false, hairline = true }) {
  const navigate = useNavigate()
  const [status, setStatus] = useState('loading')
  const [data, setData] = useState(null)
  const [username, setUsername] = useState(null)

  const load = useCallback(async () => {
    if (!userId) {
      setData(null)
      setStatus('ready')
      return
    }
    const [yearRes, userRes] = await Promise.all([
      challengesYear(userId, new Date().getFullYear()),
      getUserById(userId),
    ])
    if (yearRes.data) setData(yearRes.data)
    if (userRes?.username) setUsername(userRes.username)
    setStatus('ready')
  }, [userId])

  useEffect(() => {
    let alive = true
    setStatus('loading')
    load().then(() => {
      if (!alive) return
    })
    return () => { alive = false }
  }, [load])

  useEffect(() => {
    const onRefresh = () => { load() }
    window.addEventListener(CIRCLE_CHALLENGES_UPDATED_EVENT, onRefresh)
    window.addEventListener(APP_RESUMED_EVENT, onRefresh)
    window.addEventListener('activityUpdated', onRefresh)
    return () => {
      window.removeEventListener(CIRCLE_CHALLENGES_UPDATED_EVENT, onRefresh)
      window.removeEventListener(APP_RESUMED_EVENT, onRefresh)
      window.removeEventListener('activityUpdated', onRefresh)
    }
  }, [load])

  if (!userId) return null

  const played = Number(data?.record?.played) || 0
  const wins = Number(data?.record?.wins) || 0
  const running = Array.isArray(data?.running) ? data.running.length : 0
  const finished = Array.isArray(data?.finished) ? data.finished : []
  const empty = played === 0 && running === 0

  if (!isOwnProfile && (status !== 'ready' || empty)) return null

  const open = () => {
    if (username) navigate(`/user/${encodeURIComponent(username)}/challenges`)
    else navigate(`/user/id/${encodeURIComponent(userId)}/challenges`)
  }

  const top3 = Number(data?.record?.top3) || 0
  let headline = 'Challenges'
  let sub = isOwnProfile ? 'Race your circle' : ''
  if (!empty) {
    const bits = []
    if (wins > 0) {
      headline = `Challenges · ${count(wins, 'win', 'wins')}`
      bits.push(`${played} played`)
    } else if (played > 0) {
      headline = `Challenges · ${played} played`
      if (top3 > 0) bits.push(count(top3, 'top-three finish', 'top-three finishes'))
    } else {
      headline = `Challenges · ${running} running`
    }
    if (running > 0 && played > 0) bits.push(`${running} running now`)
    sub = bits.join(' · ') || (played > 0 ? 'This year' : 'Nothing finished yet this year')
  }

  return (
    <>
      {hairline ? <hr className="profile-home__hairline" aria-hidden="true" /> : null}
      <button
        type="button"
        className="profile-challenge profile-challenge--tappable pcr"
        onClick={open}
        aria-label={`${headline}. ${sub}`}
      >
        <RecordRing finished={empty ? [] : finished} wins={empty ? 0 : wins} played={empty ? 0 : played} />
        <span className="profile-challenge__info">
          <span className="profile-challenge__headline">{headline}</span>
          {status === 'loading' && !data ? (
            <span className="profile-challenge__sub pcr-hold" aria-hidden="true">&nbsp;</span>
          ) : (
            sub ? <span className="profile-challenge__sub">{sub}</span> : null
          )}
        </span>
        <LuChevronRight size={18} className="profile-challenge__chevron" aria-hidden="true" />
      </button>
    </>
  )
}

export default ProfileChallengesRow
