import React, { useEffect } from 'react'
import { Check } from 'lucide-react'
import { getPost, setPostState, votePoll } from '../../services/postService'
import { accountSuspendedMessage } from '../../services/moderationService'
import { showToast } from '../Toast'
import { hapticImpact } from '../../utils/haptics'
import './PostPoll.css'

/**
 * The poll on a post: one component for the Home feed card and the post page
 * (checkpoint_posts_and_polls.html, screens 1 and 3).
 *
 * The poll it draws is whatever `poll` says; every vote goes through
 * setPostState, so both places read the same live state (see
 * getPostState in postService.js) and a vote cast on one is on the other the
 * moment it lands.
 */

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

// One vote at a time per post, even if a card remounts mid-write or the post
// is open in the feed and on its page at once.
const votingNow = new Set()

// [title, second line]
const WRITE_TOASTS = {
  poll_closed: ['This poll has closed', null],
  flag_off: ["Posts aren't available right now", null],
  offline: ["You're offline", 'Check your connection and try again'],
  not_visible: ["This post isn't available anymore", null],
}
const VOTE_FAILED = ["Couldn't save your vote", 'Try again']

/**
 * A write on a post (vote, heart, reply) failed: the toast for its code,
 * else `fallback` ([title, second line]).
 */
export function toastPostWriteError(code, fallback) {
  if (code === 'account_suspended') {
    showToast(accountSuspendedMessage(), 'error')
    return
  }
  const [title, sub] = WRITE_TOASTS[code] || fallback
  showToast(title, 'error', null, null, null, sub ? { sub } : null)
}

/** "2 days left", "5 hours left", "30 min left". Null once the poll has closed. */
function timeLeftLabel(closesAt) {
  const ms = new Date(closesAt).getTime() - Date.now()
  if (!Number.isFinite(ms) || ms <= 0) return null
  if (ms >= DAY_MS) {
    const days = Math.floor(ms / DAY_MS)
    return `${days} day${days === 1 ? '' : 's'} left`
  }
  if (ms >= HOUR_MS) {
    const hours = Math.floor(ms / HOUR_MS)
    return `${hours} hour${hours === 1 ? '' : 's'} left`
  }
  return `${Math.max(1, Math.floor(ms / MINUTE_MS))} min left`
}

function pollIsClosed(poll) {
  if (poll.closed) return true
  const ms = new Date(poll.closesAt).getTime()
  return Number.isFinite(ms) && ms <= Date.now()
}

/** The line under the options. */
function pollMetaLabel(poll, closed) {
  const votes = `${poll.totalVotes} ${poll.totalVotes === 1 ? 'vote' : 'votes'}`
  if (closed) return `${votes} \u00b7 Final results`
  const parts = [votes]
  const left = timeLeftLabel(poll.closesAt)
  if (left) parts.push(left)
  if (!poll.showResults) parts.push('Vote to see results')
  else if (poll.myOptionId) parts.push('Tap another to change')
  return parts.join(' \u00b7 ')
}

/**
 * The poll as it will look once the vote lands: the pick moves, the total
 * and the counts shift by one. Counts the viewer has not been shown yet
 * stay unknown (the bars arrive with the server's reply). `optionId` null
 * is taking the vote back.
 */
function pollAfterVote(poll, optionId, isOwn) {
  const prevId = poll.myOptionId
  const totalVotes = Math.max(
    0,
    poll.totalVotes + (optionId && !prevId ? 1 : 0) - (!optionId && prevId ? 1 : 0)
  )
  const showResults = optionId ? true : poll.closed || isOwn
  const options = poll.options.map((o) => {
    if (!showResults || o.votes == null) return { ...o, votes: showResults ? o.votes : null }
    let votes = o.votes
    if (o.id === prevId) votes -= 1
    if (o.id === optionId) votes += 1
    return { ...o, votes: Math.max(0, votes) }
  })
  return { ...poll, myOptionId: optionId, totalVotes, showResults, options }
}

/** Re-read one post (after poll_closed, or when its poll runs out while on screen). */
async function reloadPostState(id) {
  try {
    const full = await getPost(id)
    if (!full?.post) return
    setPostState(id, {
      poll: full.post.poll,
      liked: full.post.liked,
      likeCount: full.post.likeCount,
      replyCount: full.post.replyCount,
    })
  } catch {
    // The poll keeps what it has.
  }
}

function PollOption({ option, poll, closed, onVote }) {
  const picked = poll.myOptionId === option.id
  const counted = poll.showResults && option.votes != null
  const pct = counted && poll.totalVotes > 0 ? Math.round((option.votes / poll.totalVotes) * 100) : 0
  const showPick = poll.showResults && picked
  const className = [
    'post-poll__opt',
    showPick ? 'post-poll__opt--mine' : '',
    closed ? 'post-poll__opt--closed' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      type="button"
      className={className}
      aria-pressed={picked}
      aria-disabled={closed || undefined}
      onClick={(e) => onVote(e, option)}
    >
      <span
        className={`post-poll__bar${counted ? ' post-poll__bar--on' : ''}`}
        style={{ width: `${pct}%` }}
        aria-hidden="true"
      />
      {showPick && <Check className="post-poll__ck" size={16} strokeWidth={2} aria-hidden="true" />}
      <span className="post-poll__label">{option.label}</span>
      <span className={`post-poll__pc${counted ? ' post-poll__pc--on' : ''}`}>
        {counted ? `${pct}%` : ''}
      </span>
    </button>
  )
}

/**
 * @param {{ postId: string, poll: object, isOwn?: boolean }} props
 *   `poll` is the live poll (toPoll shape). `isOwn` lets an author who
 *   takes a vote back keep seeing the results.
 */
export default function PostPoll({ postId, poll, isOwn = false }) {
  const closed = pollIsClosed(poll)

  // A poll that runs out while it is on screen: read it again so the final
  // results show up.
  useEffect(() => {
    if (poll.closed) return undefined
    const ms = new Date(poll.closesAt).getTime() - Date.now()
    if (!Number.isFinite(ms)) return undefined
    if (ms <= 0) {
      reloadPostState(postId)
      return undefined
    }
    const timer = window.setTimeout(() => reloadPostState(postId), ms + 1000)
    return () => window.clearTimeout(timer)
  }, [postId, poll.closed, poll.closesAt])

  const onVote = async (e, option) => {
    // On the feed the poll is a sibling of the box body, so this tap never
    // reaches the body's open-the-post handler; stopping it here keeps that
    // true if the markup is ever nested.
    e.stopPropagation()
    if (closed || votingNow.has(postId)) return
    votingNow.add(postId)
    hapticImpact('Light')

    const before = poll
    const optionId = option.id === poll.myOptionId ? null : option.id
    setPostState(postId, { poll: pollAfterVote(poll, optionId, isOwn) })

    const result = await votePoll(postId, optionId)
    votingNow.delete(postId)
    if (result.error) {
      const code = result.error.code
      setPostState(postId, { poll: before })
      if (code === 'poll_closed') reloadPostState(postId)
      toastPostWriteError(code, VOTE_FAILED)
      return
    }
    if (result.data) setPostState(postId, { poll: result.data })
  }

  return (
    <div className="post-poll">
      <div className="post-poll__opts" role="group" aria-label="Poll options">
        {poll.options.map((option) => (
          <PollOption key={option.id} option={option} poll={poll} closed={closed} onVote={onVote} />
        ))}
      </div>
      <p className="post-poll__meta">{pollMetaLabel(poll, closed)}</p>
    </div>
  )
}
