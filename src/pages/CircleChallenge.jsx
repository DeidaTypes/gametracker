import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ChevronLeft, Flag, MoreHorizontal, Trophy } from 'lucide-react'
import EmptyState from '../components/EmptyState'
import MenuSheet from '../components/MenuSheet'
import PullToRefresh from '../components/PullToRefresh'
import ReportSheet from '../components/ReportSheet'
import { useConfirmSheet } from '../components/ConfirmSheet'
import { showToast } from '../components/Toast'
import ChallengeLive from '../components/challenges/ChallengeLive'
import ChallengeResult from '../components/challenges/ChallengeResult'
import ChallengeStartFlow, { ChallengeInviteBox } from '../components/challenges/ChallengeStartFlow'
import { APP_RESUMED_EVENT } from '../hooks/useAppResume'
import { hapticLight } from '../utils/haptics'
import { addGameToBacklog, getGameStatus } from '../services/libraryService'
import {
  CIRCLE_CHALLENGES_UPDATED_EVENT,
  challengeErrorText,
  getChallenge,
  leaveChallenge,
  libraryGameFrom,
  markChallenge,
  replayPreset,
  respondToChallenge,
} from '../services/circleChallengeService'
import './CircleChallenge.css'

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

function CircleChallenge() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [confirm, confirmSheet] = useConfirmSheet()
  const [status, setStatus] = useState('loading')
  const [problem, setProblem] = useState(null)
  const [item, setItem] = useState(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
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

  const openGame = (gameId) => {
    if (!gameId) return
    navigate(`/game/${gameId}`)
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
    if (delta > 0) void hapticLight()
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

  const finished = item?.status === 'finished'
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
  // Anyone who can see a challenge can report it, running or finished, as
  // with every other kind of content. Its creator cannot report their own.
  // Three reports hide it from everyone but the creator until it is reviewed
  // (private.challenge_can_see / challenge_can_view).
  if (item && !item.isCreator) {
    if (menuItems.length > 0) menuItems.push({ divider: true })
    menuItems.push({
      icon: <Flag size={18} />,
      label: 'Report challenge',
      onClick: () => setReportOpen(true),
    })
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

        {item && finished && (
          <ChallengeResult item={item} onRunItBack={() => setReplayOpen(true)} />
        )}

        {item && !finished && (
          <ChallengeLive
            item={item}
            busy={busy}
            onJoin={respond}
            onDecline={respond}
            onMark={mark}
            onInvite={() => setInviteOpen(true)}
            onOpenUser={openUser}
            onOpenGame={openGame}
          />
        )}

        <MenuSheet
          isOpen={menuOpen}
          onClose={() => setMenuOpen(false)}
          ariaLabel="Challenge actions"
          items={menuItems}
        />
        {confirmSheet}
        {item && (
          <ReportSheet
            isOpen={reportOpen}
            onClose={() => setReportOpen(false)}
            contentType="challenge"
            contentId={item.id}
          />
        )}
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
