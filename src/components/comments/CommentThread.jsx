import React, { cloneElement, isValidElement, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { Heart, MessageCircle, Smile } from 'lucide-react'
import { LuEllipsis } from 'react-icons/lu'
import Avatar from '../Avatar'
import { useMotionPreference } from '../../hooks/useMotionPreference'
import { EASE, MOTION } from '../../motion/xMotion'
import './CommentThread.css'

/**
 * One comment thread. Display and callbacks only — the page owns
 * fetching, likes, the ⋯ sheet, and where a profile tap goes.
 *
 * `comments` is a flat list. A row with `parent_comment_id` is a reply
 * (one level). Up to three replies show as they are. Past that the first
 * three show and "See N more replies" unfolds the rest in place.
 *
 * A reply the viewer has just sent never lands inside the fold: it, and
 * whatever is said after it, shows below the control (`viewerId`).
 */

const REPLIES_SHOWN = 3
// Slack for a server clock that is a little behind the phone's.
const JUST_SENT_SLACK_MS = 60000

function timeAgo(timestamp) {
  if (!timestamp) return ''
  const t = typeof timestamp === 'number' ? timestamp : new Date(timestamp).getTime()
  if (!Number.isFinite(t)) return ''
  const diff = Date.now() - t
  if (diff < 0) return 'just now'
  const m = Math.round(diff / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h`
  const d = Math.round(h / 24)
  if (d < 7) return `${d}d`
  const w = Math.round(d / 7)
  if (w < 5) return `${w}w`
  const months = Math.round(d / 30)
  if (months < 12) return `${months}mo`
  return `${Math.round(d / 365)}y`
}

function displayNameFor(user) {
  if (!user) return 'Anonymous'
  return user.display_name || user.username || 'Anonymous'
}

function groupComments(rows) {
  const top = []
  const replies = new Map()
  for (const row of rows || []) {
    if (row.parent_comment_id) {
      const bucket = replies.get(row.parent_comment_id)
      if (bucket) bucket.push(row)
      else replies.set(row.parent_comment_id, [row])
    } else {
      top.push(row)
    }
  }
  const topIds = new Set(top.map((c) => c.id))
  for (const [parentId, bucket] of replies) {
    if (topIds.has(parentId)) continue
    for (const row of bucket) top.push(row)
    replies.delete(parentId)
  }
  return top.map((c) => ({
    ...c,
    replies: (replies.get(c.id) || [])
      .slice()
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at)),
  }))
}

function moreLabel(n) {
  return n === 1 ? 'See 1 more reply' : `See ${n} more replies`
}

/** First replies, the folded ones, and the live end of the conversation. */
function splitReplies(replies, viewerId, since) {
  const shown = replies.slice(0, REPLIES_SHOWN)
  const rest = replies.slice(REPLIES_SHOWN)
  const mine = viewerId
    ? rest.findIndex((r) => r.user_id === viewerId && new Date(r.created_at).getTime() >= since)
    : -1
  if (mine < 0) return { shown, folded: rest, live: [] }
  return { shown, folded: rest.slice(0, mine), live: rest.slice(mine) }
}

/** Opens from the height of the control it replaces, so nothing below it jumps. */
function Fold({ from, children }) {
  const { reduced } = useMotionPreference()
  const [clip, setClip] = useState(!reduced)
  if (reduced) return children
  return (
    <motion.div
      className="cm-fold"
      initial={{ height: from, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      transition={{ duration: MOTION.popIn / 1000, ease: EASE.move }}
      style={{ overflow: clip ? 'hidden' : 'visible' }}
      onAnimationComplete={() => setClip(false)}
    >
      {children}
    </motion.div>
  )
}

function CommentRow({
  comment,
  isReply,
  authorId,
  likeState,
  capabilities,
  onLike,
  onReply,
  onMore,
  onProfile,
  renderBody,
  renderReactions,
}) {
  const name = displayNameFor(comment.users)
  const userId = comment.user_id || comment.users?.id || ''
  const canOpen = !!(comment.users?.username || userId)
  const isAuthor = !!authorId && comment.user_id === authorId
  const liked = !!likeState?.liked
  const likeCount = likeState?.count || 0
  const showReply = !!capabilities?.reply && !isReply
  const showLike = !!capabilities?.like
  const showReact = !!capabilities?.react
  const rxRef = useRef(null)
  const smileRef = useRef(null)
  const reactionNode = renderReactions ? renderReactions(comment) : null
  const reactions = isValidElement(reactionNode)
    ? cloneElement(reactionNode, { ref: rxRef, hideAdd: true })
    : reactionNode

  const openProfile = () => {
    if (canOpen) onProfile?.(comment)
  }

  return (
    <article
      className={`cm${isReply ? ' cm--reply' : ''}`}
      data-comment-id={comment.id}
    >
      <button
        type="button"
        className="cm__avatar"
        onClick={openProfile}
        disabled={!canOpen}
        aria-label={canOpen ? `View ${name}'s profile` : undefined}
      >
        <Avatar
          avatarUrl={comment.users?.avatar_url || ''}
          name={name}
          seed={comment.users?.id || userId}
          userId={userId || comment.users?.id}
          size="sm"
          className="cm__photo"
        />
      </button>

      <div className="cm__b">
        <header className="cm__h">
          <button
            type="button"
            className="cm__name"
            onClick={openProfile}
            disabled={!canOpen}
          >
            {name}
          </button>
          {isAuthor && <span className="cm__au">Author</span>}
          <time className="cm__time" dateTime={comment.created_at || undefined}>
            {timeAgo(comment.created_at)}
          </time>
          <button
            type="button"
            className="cm__mo"
            onClick={() => onMore?.(comment)}
            aria-label="More options"
          >
            <LuEllipsis size={20} aria-hidden="true" />
          </button>
        </header>

        {renderBody ? renderBody(comment) : null}

        {reactions ? (
          <div className="cm__rx">
            {reactions}
          </div>
        ) : null}

        {(showLike || showReply || showReact) && (
          <div className="cm__a">
            {showLike && (
              <button
                type="button"
                className={`cm__act${liked ? ' cm__act--on' : ''}`}
                onClick={() => onLike?.(comment)}
                aria-pressed={liked}
                aria-label={liked ? 'Unlike comment' : 'Like comment'}
              >
                <Heart
                  size={18}
                  aria-hidden="true"
                  fill={liked ? 'currentColor' : 'none'}
                />
                {likeCount > 0 && <span>{likeCount}</span>}
              </button>
            )}
            {showReply && (
              <button
                type="button"
                className="cm__act"
                onClick={() => onReply?.(comment)}
              >
                Reply
              </button>
            )}
            {showReact && (
              <button
                type="button"
                className="cm__smile"
                ref={smileRef}
                aria-label="Add reaction"
                onClick={() => rxRef.current?.toggle(smileRef.current)}
              >
                <Smile size={18} />
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  )
}

function CommentThread({
  comments,
  authorId,
  viewerId,
  likeStates,
  capabilities,
  loading,
  onLike,
  onReply,
  onMore,
  onProfile,
  renderBody,
  renderReactions,
}) {
  const threaded = groupComments(comments)
  // Comment id → height of the control that was tapped to open it.
  const [openIds, setOpenIds] = useState(() => new Map())
  const [since] = useState(() => Date.now() - JUST_SENT_SLACK_MS)
  // Only a thread that had its skeleton on screen fades in over it.
  const hadSkeletonRef = useRef(false)
  if (loading) hadSkeletonRef.current = true
  const threadClass = hadSkeletonRef.current ? 'cm-thread cm-thread--in' : 'cm-thread'

  const expand = (id, height) => {
    setOpenIds((prev) => (prev.has(id) ? prev : new Map(prev).set(id, height)))
  }

  if (loading) {
    return (
      <div className="cm-thread" aria-hidden="true">
        <div className="cm-skel">
          <div className="skeleton cm-skel__line" style={{ width: '70%' }} />
          <div className="skeleton cm-skel__line" style={{ width: '85%' }} />
          <div className="skeleton cm-skel__line" style={{ width: '60%' }} />
        </div>
      </div>
    )
  }

  if (threaded.length === 0) {
    return (
      <div className={threadClass}>
        <div className="cm-empty">
          <MessageCircle size={30} aria-hidden="true" />
          <b>No comments yet</b>
          Be the first to say something.
        </div>
      </div>
    )
  }

  const count = (comments || []).length

  return (
    <section className={threadClass} aria-label="Comments">
      <h2 className="cm-sec">
        Comments
        <span>{count}</span>
      </h2>
      <div className="cm-thread__list">
        {threaded.map((c) => {
          const { shown, folded, live } = splitReplies(c.replies || [], viewerId, since)
          const open = openIds.has(c.id)
          const rowProps = {
            authorId,
            capabilities,
            onLike,
            onReply,
            onMore,
            onProfile,
            renderBody,
            renderReactions,
          }
          const renderReply = (r) => (
            <CommentRow
              key={r.id}
              comment={r}
              isReply
              likeState={likeStates?.get(r.id)}
              {...rowProps}
            />
          )
          return (
            <div key={c.id} className="cm-top">
              <CommentRow
                comment={c}
                isReply={false}
                likeState={likeStates?.get(c.id)}
                {...rowProps}
              />
              {shown.map(renderReply)}
              {folded.length > 0 && !open && (
                <button
                  type="button"
                  className="cm-more"
                  onClick={(e) => expand(c.id, e.currentTarget.offsetHeight)}
                >
                  {moreLabel(folded.length)}
                </button>
              )}
              {folded.length > 0 && open && (
                <Fold from={openIds.get(c.id)}>{folded.map(renderReply)}</Fold>
              )}
              {live.map(renderReply)}
            </div>
          )
        })}
      </div>
    </section>
  )
}

export default CommentThread
