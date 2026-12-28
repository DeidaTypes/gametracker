import React, { cloneElement, isValidElement, useEffect, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { Heart, MessageCircle, Smile } from 'lucide-react'
import { LuChevronDown, LuEllipsis } from 'react-icons/lu'
import Avatar from '../Avatar'
import { useMotionPreference } from '../../hooks/useMotionPreference'
import { EASE, MOTION } from '../../motion/xMotion'
import './CommentThread.css'

/**
 * One comment thread. Display and callbacks only — the page owns
 * fetching, likes, the ⋯ sheet, and where a profile tap goes.
 *
 * Every comment sits on one raised panel. A line ties a comment to its replies;
 * tapping the line (or the empty part of the comment's header) folds that
 * conversation down to its header, and tapping what is left opens it again.
 *
 * `comments` is a flat list. A row with `parent_comment_id` is a reply
 * (one level). Up to three replies show as they are. Past that the first
 * three show and "See N more replies" unfolds the rest in place.
 *
 * The reply the viewer has just sent never lands inside the fold: the first two
 * show, then the control, then that reply (`viewerId`). Only the newest one, so
 * several in a row still fold. It opens a folded conversation too.
 *
 * `onReply` gets the row that was tapped, which can itself be a reply. Threads
 * are one level deep, so the page posts under `parent_comment_id || id`.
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

/** The viewer's newest reply, if it was sent on this visit. */
function justSentIndex(replies, viewerId, since) {
  if (!viewerId) return -1
  for (let i = replies.length - 1; i >= 0; i -= 1) {
    const r = replies[i]
    if (r.user_id === viewerId && new Date(r.created_at).getTime() >= since) return i
  }
  return -1
}

/** First replies, the folded ones, and the live end of the conversation. */
function splitReplies(replies, sentIndex, opened) {
  // Opened: the cut stays where it was, so no row changes place under it.
  let start = REPLIES_SHOWN
  let end = replies.length
  if (opened) {
    start = opened.start
    end = opened.end
  } else if (sentIndex >= REPLIES_SHOWN) {
    start = REPLIES_SHOWN - 1
    end = sentIndex
  }
  return {
    shown: replies.slice(0, start),
    folded: replies.slice(start, end),
    live: replies.slice(Math.max(start, end)),
  }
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

/** The part of a conversation that folds away. Kept mounted; it is clipped only
 *  while it moves or is shut, so a reaction picker can open past its edge. */
function Shutter({ shut, moving, children }) {
  return (
    <div
      className={`cm-shutter${shut ? ' cm-shutter--shut' : ''}${shut || moving ? ' cm-shutter--clip' : ''}`}
      inert={shut ? '' : undefined}
    >
      <div className="cm-shutter__in">{children}</div>
    </div>
  )
}

function CommentRow({
  comment,
  isReply,
  fold,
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
  const showReply = !!capabilities?.reply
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

  const body = (
    <>
      {renderBody ? renderBody(comment) : null}

      {reactions ? <div className="cm__rx">{reactions}</div> : null}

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
              <Heart size={18} aria-hidden="true" fill={liked ? 'currentColor' : 'none'} />
              {likeCount > 0 && <span>{likeCount}</span>}
            </button>
          )}
          {showReply && (
            <button type="button" className="cm__act" onClick={() => onReply?.(comment)}>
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
    </>
  )

  return (
    <article
      className={`cm${isReply ? ' cm--reply' : ''}${fold?.shut ? ' cm--shut' : ''}`}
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
          <button type="button" className="cm__name" onClick={openProfile} disabled={!canOpen}>
            {name}
          </button>
          {isAuthor && <span className="cm__au">Author</span>}
          <time className="cm__time" dateTime={comment.created_at || undefined}>
            {timeAgo(comment.created_at)}
          </time>
          {fold && (
            // Same as the thread line, which is the labelled control.
            <button
              type="button"
              className="cm__hfold"
              onClick={fold.onToggle}
              tabIndex={-1}
              aria-hidden="true"
            >
              <span className="cm__count">
                {fold.count} {fold.count === 1 ? 'reply' : 'replies'}
              </span>
            </button>
          )}
          <button
            type="button"
            className="cm__mo"
            onClick={() => onMore?.(comment)}
            aria-label="More options"
            inert={fold?.shut ? '' : undefined}
          >
            <LuEllipsis size={20} aria-hidden="true" />
          </button>
          {fold && <LuChevronDown className="cm__chev" size={20} aria-hidden="true" />}
        </header>

        {fold ? (
          <Shutter shut={fold.shut} moving={fold.moving}>
            {body}
          </Shutter>
        ) : (
          body
        )}
      </div>
    </article>
  )
}

/** Folded from far down a long conversation: bring its header back on screen,
 *  or the page is left looking at whatever came after it. */
function keepHeaderInView(el, reduced) {
  const scroller = el?.closest('.main-content')
  if (!scroller) return
  const edge =
    scroller.getBoundingClientRect().top + parseFloat(getComputedStyle(el).scrollMarginTop)
  const delta = el.getBoundingClientRect().top - edge
  if (delta >= 0) return
  scroller.scrollTo({
    top: Math.max(0, scroller.scrollTop + delta),
    behavior: reduced ? 'auto' : 'smooth',
  })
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
  const { reduced } = useMotionPreference()
  const threaded = groupComments(comments)
  // Comment id → the control's height when it was tapped, and the replies it held.
  const [openIds, setOpenIds] = useState(() => new Map())
  const [since] = useState(() => Date.now() - JUST_SENT_SLACK_MS)
  // Only a thread that had its skeleton on screen fades in over it.
  const hadSkeletonRef = useRef(false)
  if (loading) hadSkeletonRef.current = true
  const threadClass = hadSkeletonRef.current ? 'cm-thread cm-thread--in' : 'cm-thread'

  // Folded conversations: comment id → the viewer's just-sent reply at the time.
  const [shutIds, setShutIds] = useState(() => new Map())
  const [movingId, setMovingId] = useState(null)
  const movingTimerRef = useRef(0)
  useEffect(() => () => clearTimeout(movingTimerRef.current), [])

  const toggleFold = (id, shut, sentId, el) => {
    clearTimeout(movingTimerRef.current)
    setMovingId(id)
    movingTimerRef.current = setTimeout(() => setMovingId(null), MOTION.popIn + 80)
    setShutIds((prev) => {
      const next = new Map(prev)
      if (shut) next.delete(id)
      else next.set(id, sentId)
      return next
    })
    if (!shut) keepHeaderInView(el, reduced)
  }

  const expand = (id, opened) => {
    setOpenIds((prev) => (prev.has(id) ? prev : new Map(prev).set(id, opened)))
  }

  if (loading) {
    return (
      <div className="cm-thread" aria-hidden="true">
        <div className="cm-panel cm-skel">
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
        <div className="cm-panel cm-empty">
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
      <div className="cm-panel">
        <h2 className="cm-sec">
          Comments
          <span>{count}</span>
        </h2>
        <div className="cm-thread__list">
          {threaded.map((c) => {
            const replies = c.replies || []
            const opened = openIds.get(c.id)
            const open = !!opened
            const sentIndex = justSentIndex(replies, viewerId, since)
            const sentId = replies[sentIndex]?.id || null
            const { shown, folded, live } = splitReplies(replies, sentIndex, opened)
            const replyCount = replies.length
            const shut = replyCount > 0 && shutIds.has(c.id) && shutIds.get(c.id) === sentId
            const moving = movingId === c.id
            const onToggle = (e) =>
              toggleFold(c.id, shut, sentId, e.currentTarget.closest('.cm-top'))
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
                  fold={replyCount > 0 ? { shut, moving, count: replyCount, onToggle } : null}
                  likeState={likeStates?.get(c.id)}
                  {...rowProps}
                />
                {replyCount > 0 && (
                  <>
                    <Shutter shut={shut} moving={moving}>
                      {shown.map(renderReply)}
                      {folded.length > 0 && !open && (
                        <button
                          type="button"
                          className="cm-more"
                          onClick={(e) =>
                            expand(c.id, {
                              from: e.currentTarget.offsetHeight,
                              start: shown.length,
                              end: shown.length + folded.length,
                            })
                          }
                        >
                          {moreLabel(folded.length)}
                        </button>
                      )}
                      {folded.length > 0 && open && (
                        <Fold from={opened.from}>{folded.map(renderReply)}</Fold>
                      )}
                      {live.map(renderReply)}
                    </Shutter>
                    <button
                      type="button"
                      className={shut ? 'cm-open' : 'cm-rail'}
                      onClick={onToggle}
                      aria-expanded={!shut}
                      aria-label={shut ? 'Show this conversation' : 'Fold this conversation'}
                    />
                  </>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}

export default CommentThread
