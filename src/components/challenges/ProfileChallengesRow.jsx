import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Flag, Users } from 'lucide-react'
import { LuChevronRight } from 'react-icons/lu'
import { APP_RESUMED_EVENT } from '../../hooks/useAppResume'
import { getUserById } from '../../services/userService'
import {
  CIRCLE_CHALLENGES_UPDATED_EVENT,
  challengesYear,
} from '../../services/circleChallengeService'
import './ProfileChallengesRow.css'

function nOf(n, one, many) {
  const v = Number(n)
  if (!Number.isFinite(v) || v < 0) return null
  return `${v} ${v === 1 ? one : many}`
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

function PlacePip({ item }) {
  const tone = placeTone(item)
  if (tone === 'club') {
    return (
      <span className="pcr-pip pcr-pip--club" aria-hidden="true">
        <Users size={10} aria-hidden="true" />
      </span>
    )
  }
  const place = Number(item?.place)
  if (!(place > 0)) return null
  return <span className={`pcr-pip pcr-pip--${tone}`}>{place}</span>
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

  let sub = 'Race your circle'
  if (!empty) {
    const bits = [nOf(wins, 'win', 'wins'), `${played} played`].filter(Boolean)
    if (running > 0) bits.push(`${running} running`)
    sub = bits.join(' · ')
  } else if (!isOwnProfile) {
    sub = ''
  }

  const pips = empty ? [] : finished.slice(0, 4)

  return (
    <>
      {hairline ? <hr className="profile-home__hairline" aria-hidden="true" /> : null}
      <button
        type="button"
        className="pcr"
        onClick={open}
        aria-label={empty && isOwnProfile ? 'Challenges. Race your circle.' : `Challenges. ${sub}`}
      >
        <span className="pcr-icon">
          <Flag size={18} aria-hidden="true" />
        </span>
        <span className="pcr-text">
          <span className="pcr-title">Challenges</span>
          {status === 'loading' && !data ? (
            <span className="pcr-sub pcr-sub--hold" aria-hidden="true" />
          ) : (
            sub ? <span className="pcr-sub">{sub}</span> : null
          )}
        </span>
        {pips.length > 0 ? (
          <span className="pcr-pips">
            {pips.map((item) => (
              <PlacePip key={item.id} item={item} />
            ))}
          </span>
        ) : null}
        <LuChevronRight size={18} className="pcr-chev" aria-hidden="true" />
      </button>
    </>
  )
}

export default ProfileChallengesRow
