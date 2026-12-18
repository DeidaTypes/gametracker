import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ChevronLeft, Lock, MoreHorizontal, Trophy } from 'lucide-react'
import Avatar from '../components/Avatar'
import EmptyState from '../components/EmptyState'
import MenuSheet from '../components/MenuSheet'
import PullToRefresh from '../components/PullToRefresh'
import StarRatingDisplay from '../components/StarRatingDisplay'
import { useConfirmSheet } from '../components/ConfirmSheet'
import { showToast } from '../components/Toast'
import ChallengeStartFlow, { ChallengeInviteBox } from '../components/challenges/ChallengeStartFlow'
import { APP_RESUMED_EVENT } from '../hooks/useAppResume'
import { coverUrl } from '../services/igdbImage'
import { addGameToBacklog, getGameStatus } from '../services/libraryService'
import {
  CIRCLE_CHALLENGES_UPDATED_EVENT,
  challengeErrorText,
  formatDate,
  getChallenge,
  kindLabel,
  leaveChallenge,
  libraryGameFrom,
  markChallenge,
  replayPreset,
  respondToChallenge,
} from '../services/circleChallengeService'
import './CircleChallenge.css'

const STATUS_LABEL = {
  want_to_play: 'Backlog (Want to Play)',
  playing: 'Currently Playing',
  played: 'Played',
  dropped: 'Dropped',
}

function whoName(user, mine) {
  if (mine) return 'You'
  return user?.username || user?.displayName || 'Player'
}

function hoursLabel(n) {
  if (!(Number(n) > 0)) return null
  const v = Math.round(Number(n) * 10) / 10
  return `${v}h logged`
}

function ago(iso) {
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return ''
  const diff = Date.now() - t
  if (diff < 60000) return 'Just now'
  const m = Math.round(diff / 60000)
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 24) return h === 1 ? '1h ago' : `${h}h ago`
  const d = Math.round(h / 24)
  if (d === 1) return 'Yesterday'
  if (d < 7) return `${d}d ago`
  return formatDate(iso, { weekday: false })
}

function bumpStandings(item, delta) {
  const standings = item.standings.map((row) => (
    row.isMe ? { ...row, score: Math.max(0, row.score + delta) } : { ...row }
  ))
  standings.sort((a, b) => b.score - a.score || a.rank - b.rank)
  const ranked = standings.map((row, index) => ({ ...row, rank: index + 1 }))
  const me = ranked.find((row) => row.isMe)
  let next = { ...item, standings: ranked }
  if (
    delta > 0 &&
    item.status === 'active' &&
    item.target &&
    me &&
    me.score >= item.target &&
    (item.kind === 'house_rules' || item.kind === 'clear_out')
  ) {
    next = {
      ...next,
      status: 'finished',
      finishedAt: new Date().toISOString(),
      winner: me.user,
    }
  }
  return next
}

function countedCopy(item, entry, row) {
  const name = whoName(row?.user, row?.isMe)
  const when = ago(entry.at)
  if ((item.kind === 'clear_out' || item.kind === 'game_club') && entry.title) {
    return { title: `${name} finished ${entry.title}`, sub: when }
  }
  if (item.kind === 'achievement_hunt' && entry.title) {
    return {
      title: `${name} unlocked ${entry.title}`,
      sub: [entry.gameTitle, when].filter(Boolean).join(' · '),
    }
  }
  return { title: name, sub: when }
}

function CircleChallenge() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [confirm, confirmSheet] = useConfirmSheet()
  const [status, setStatus] = useState('loading')
  const [problem, setProblem] = useState(null)
  const [item, setItem] = useState(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [replayOpen, setReplayOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const seq = useRef(0)
  const view = useRef(0)
  const itemRef = useRef(null)
  const chain = useRef(Promise.resolve())
  itemRef.current = item

  const apply = useCallback((res, token) => {
    if (token !== seq.current) return
    if (res.error) {
      if (!itemRef.current) setProblem('error')
      return
    }
    if (!res.data) {
      setItem(null)
      setProblem('missing')
      return
    }
    setItem(res.data)
    itemRef.current = res.data
    setProblem(null)
  }, [])

  const refresh = useCallback(async () => {
    const token = ++seq.current
    const res = await getChallenge(id)
    apply(res, token)
    setStatus('ready')
  }, [id, apply])

  useEffect(() => {
    const mine = ++view.current
    setStatus('loading')
    setItem(null)
    setProblem(null)
    itemRef.current = null
    const token = ++seq.current
    getChallenge(id).then((res) => {
      if (view.current !== mine) return
      apply(res, token)
      setStatus('ready')
    })
    return () => { view.current += 1 }
  }, [id, apply])

  useEffect(() => {
    const onRefresh = () => { refresh() }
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
  }, [refresh])

  const openUser = (user) => {
    if (!user?.id) return
    if (user.username) navigate(`/user/${user.username}`)
    else navigate(`/user/id/${encodeURIComponent(user.id)}`)
  }

  const respond = async (accept) => {
    const current = itemRef.current
    const mine = view.current
    if (busy || !current) return
    setBusy(true)
    const res = await respondToChallenge(current.id, accept)
    if (view.current !== mine) return
    if (res.error || !res.data) {
      setBusy(false)
      showToast(challengeErrorText(res.error) || (accept ? "Couldn't join the challenge" : "Couldn't decline the challenge"), 'error')
      return
    }
    if (accept && current.kind === 'game_club') {
      const game = libraryGameFrom(current)
      if (game && !getGameStatus(game.id)) await addGameToBacklog(game)
      if (view.current !== mine) return
    }
    if (res.data.kind) {
      setItem(res.data)
      itemRef.current = res.data
    } else {
      await refresh()
    }
    if (view.current === mine) setBusy(false)
  }

  const mark = (delta) => {
    const mine = view.current
    chain.current = chain.current.then(async () => {
      if (view.current !== mine) return
      const current = itemRef.current
      if (!current || current.kind !== 'house_rules' || current.status !== 'active') return
      if (delta < 0) {
        const me = current.standings.find((row) => row.isMe)
        if (!me || me.score <= 0) return
      }
      const snapshot = current
      const optimistic = bumpStandings(current, delta)
      seq.current += 1
      itemRef.current = optimistic
      setItem(optimistic)
      const res = await markChallenge(current.id, delta)
      if (view.current !== mine) return
      if (res.error?.code === 'challenge_mark_fast') {
        itemRef.current = snapshot
        setItem(snapshot)
        return
      }
      if (res.error || !res.data?.kind) {
        itemRef.current = snapshot
        setItem(snapshot)
        showToast(challengeErrorText(res.error) || "Couldn't update the score", 'error')
        return
      }
      seq.current += 1
      itemRef.current = res.data
      setItem(res.data)
    }).catch(() => {})
  }

  const leaveOrEnd = async (ending) => {
    const ok = await confirm(ending
      ? {
          title: 'End challenge for everyone?',
          message: 'This removes it for every player.',
          confirmLabel: 'End challenge',
          cancelLabel: 'Cancel',
          destructive: true,
        }
      : {
          title: 'Leave challenge?',
          message: 'You will drop out of the standings.',
          confirmLabel: 'Leave challenge',
          cancelLabel: 'Cancel',
          destructive: true,
        })
    if (!ok || !itemRef.current) return
    const res = await leaveChallenge(itemRef.current.id)
    if (res.error) {
      showToast(challengeErrorText(res.error) || (ending ? "Couldn't end the challenge" : "Couldn't leave the challenge"), 'error')
      return
    }
    navigate(-1)
  }

  const me = item?.standings?.find((row) => row.isMe)
  const finished = item?.status === 'finished'
  const showJoin = !!item && item.canJoin && item.myState !== 'joined'
  const showDecline = item?.myState === 'invited'
  const showMark = !!item && item.kind === 'house_rules' && item.myState === 'joined' && !finished
  const showInvite = !!item && item.isCreator && !finished
  const menuItems = []
  if (item && !finished && item.isCreator) {
    menuItems.push({
      label: 'End challenge for everyone',
      destructive: true,
      onClick: () => leaveOrEnd(true),
    })
  } else if (item && !finished && item.myState === 'joined') {
    menuItems.push({
      label: 'Leave challenge',
      destructive: true,
      onClick: () => leaveOrEnd(false),
    })
  }

  const cover = item?.game?.coverImageId ? coverUrl(item.game.coverImageId, 'cover_big') : null
  const when = item
    ? (finished
      ? `Wrapped up ${formatDate(item.finishedAt || item.endsAt)}`
      : `Ends ${formatDate(item.endsAt)}`)
    : ''
  const players = item
    ? `${item.memberCount} ${item.memberCount === 1 ? 'player' : 'players'}`
    : ''
  const winnerIsMe = !!item?.winner && item.standings.some((row) => row.isMe && row.user?.id === item.winner.id)
  const winnerRow = item?.winner
    ? item.standings.find((row) => row.user?.id === item.winner.id)
    : null
  let winnerSub = ''
  if (item?.target && winnerRow) {
    const on = winnerRow.lastAt ? formatDate(winnerRow.lastAt, { weekday: false }) : ''
    winnerSub = on ? `First to ${item.target}, on ${on}` : `First to ${item.target}`
  }
  const users = new Map()
  for (const row of item?.standings || []) {
    if (row.user?.id) users.set(row.user.id, row)
  }

  let fine = ''
  if (item && !finished) {
    if (item.kind === 'clear_out') {
      fine = "A finish counts when the game was in that player's Backlog at any point during the challenge."
    } else if (item.kind === 'game_club') {
      fine = `Ratings stay sealed until ${formatDate(item.endsAt, { weekday: false })}.`
    } else if (item.kind === 'achievement_hunt') {
      fine = 'Counts achievements unlocked after the start.'
    } else if (item.kind === 'house_rules') {
      fine = 'Every +1 shows in What counted with a time.'
    }
  }

  return (
    <PullToRefresh onRefresh={refresh}>
      <div className="cc-page">
        <header className="cc-top">
          <button type="button" className="cc-iconbtn" aria-label="Back" onClick={() => navigate(-1)}>
            <ChevronLeft size={22} />
          </button>
          {menuItems.length > 0 ? (
            <button type="button" className="cc-iconbtn" aria-label="More" onClick={() => setMenuOpen(true)}>
              <MoreHorizontal size={20} />
            </button>
          ) : <span className="cc-iconbtn cc-iconbtn--spacer" aria-hidden="true" />}
        </header>

        {status === 'loading' && !item && <div className="cc-reserve" aria-hidden="true" />}

        {status !== 'loading' && !item && (
          <EmptyState
            icon={problem === 'error' ? undefined : Trophy}
            title={problem === 'error' ? "Couldn't load this challenge" : "This challenge isn't available"}
            cta={problem === 'error' ? 'Try again' : 'Back'}
            ctaVariant="secondary"
            onCta={problem === 'error' ? refresh : () => navigate(-1)}
          />
        )}

        {item && (
          <div className="cc-body">
            <div className="cc-hero">
              <h1 className="text-heading cc-title">{kindLabel(item.kind)}</h1>
              {item.rule && <p className="cc-rule">{item.rule}</p>}
              {item.game && (
                <div className="cc-game">
                  {cover ? <img className="cc-cover" src={cover} alt="" /> : <span className="cc-cover cc-cover--empty" />}
                  <span className="cc-game__title">{item.game.title}</span>
                </div>
              )}
              <p className="text-caption cc-meta">{when} · {players}</p>
            </div>

            {finished && item.kind !== 'game_club' && item.winner && (
              <div className="cc-win">
                <span className="cc-disc"><Trophy size={18} /></span>
                <span className="cc-win__text">
                  <span className="cc-win__name">{winnerIsMe ? 'You won' : `${whoName(item.winner)} won`}</span>
                  {winnerSub && <span className="text-caption">{winnerSub}</span>}
                </span>
                <Avatar user={item.winner} size="sm" />
              </div>
            )}

            {(showJoin || showDecline) && (
              <div className="cc-actions">
                {showJoin && (
                  <button type="button" className="cc-btn" disabled={busy} onClick={() => respond(true)}>
                    Join
                  </button>
                )}
                {showDecline && (
                  <button type="button" className="cc-btn cc-btn--ghost" disabled={busy} onClick={() => respond(false)}>
                    Decline
                  </button>
                )}
              </div>
            )}

            {item.standings.length > 0 && (
              <div className="cc-group">
                {item.standings.map((row) => {
                  const club = item.kind === 'game_club'
                  const fill = item.target ? Math.max(0, Math.min(1, row.score / item.target)) : 0
                  return (
                    <button
                      key={row.user?.id || row.rank}
                      type="button"
                      className={`cc-rank${row.isMe ? ' cc-rank--me' : ''}`}
                      onClick={() => openUser(row.user)}
                    >
                      <span className="cc-rank__n">{row.rank}</span>
                      <Avatar user={row.user} size="sm" />
                      <span className="cc-rank__main">
                        <span className="cc-rank__name">{whoName(row.user, row.isMe)}</span>
                        {club ? (
                          <span className="text-caption">{[STATUS_LABEL[row.status] || "Hasn't started", hoursLabel(row.hoursPlayed)].filter(Boolean).join(' · ')}</span>
                        ) : item.target ? (
                          <span className="cc-track" aria-hidden="true">
                            <span className="cc-fill" style={{ '--cc-p': String(fill) }} />
                          </span>
                        ) : null}
                      </span>
                      {club ? (
                        <span className="cc-rank__end">
                          {row.rating != null && <StarRatingDisplay rating={row.rating} size="sm" />}
                          {row.rating == null && row.hasRating && (
                            <span className="cc-sealed"><Lock size={13} aria-hidden="true" /> Rated</span>
                          )}
                        </span>
                      ) : (
                        <span className="cc-rank__score">{row.score}</span>
                      )}
                    </button>
                  )
                })}
              </div>
            )}

            {showMark && (
              <div className="cc-actions">
                <button type="button" className="cc-btn" onClick={() => mark(1)}>+1</button>
                <button
                  type="button"
                  className="cc-btn cc-btn--ghost"
                  disabled={!me || me.score <= 0}
                  onClick={() => mark(-1)}
                >
                  Undo
                </button>
              </div>
            )}

            {showInvite && item.invited.length > 0 && (
              <div className="cc-block">
                <p className="text-label">Waiting on</p>
                <div className="cc-group">
                  {item.invited.map((person) => (
                    <button
                      key={person.id}
                      type="button"
                      className="cc-rank"
                      onClick={() => openUser(person)}
                    >
                      <Avatar user={person} size="sm" />
                      <span className="cc-rank__name">{person.username || person.displayName || 'Player'}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {showInvite && (
              <div className="cc-actions">
                <button type="button" className="cc-btn cc-btn--ghost" onClick={() => setInviteOpen(true)}>
                  Invite more
                </button>
              </div>
            )}

            {item.counted.length > 0 && (
              <div className="cc-block">
                <p className="text-label">What counted</p>
                <div className="cc-group">
                  {item.counted.map((entry, index) => {
                    const row = users.get(entry.userId)
                    const copy = countedCopy(item, entry, row)
                    const art = typeof entry.image === 'string' && /^https?:/i.test(entry.image)
                      ? entry.image
                      : null
                    return (
                      <div key={`${entry.userId || 'x'}-${entry.at || index}`} className="cc-count">
                        {art ? (
                          <img className="cc-count__img" src={art} alt="" />
                        ) : (
                          <Avatar user={row?.user} size="sm" />
                        )}
                        <span className="cc-count__text">
                          <span className="cc-count__title">{copy.title}</span>
                          {copy.sub && <span className="text-caption">{copy.sub}</span>}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {fine && <p className="text-caption cc-fine">{fine}</p>}

            {finished && (
              <div className="cc-actions">
                <button type="button" className="cc-btn" onClick={() => setReplayOpen(true)}>
                  Run it back
                </button>
              </div>
            )}
          </div>
        )}

        <MenuSheet
          isOpen={menuOpen}
          onClose={() => setMenuOpen(false)}
          ariaLabel="Challenge actions"
          items={menuItems}
        />
        {confirmSheet}
        {item && (
          <ChallengeInviteBox
            isOpen={inviteOpen}
            challengeId={item.id}
            onClose={() => setInviteOpen(false)}
            onInvited={(next) => {
              if (next?.kind) {
                setItem(next)
                itemRef.current = next
              }
            }}
          />
        )}
        <ChallengeStartFlow
          isOpen={replayOpen}
          preset={item ? replayPreset(item) : null}
          onClose={() => setReplayOpen(false)}
          onStarted={(nextId) => navigate(`/challenge/${nextId}`)}
        />
      </div>
    </PullToRefresh>
  )
}

export default CircleChallenge
