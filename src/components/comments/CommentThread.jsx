import React, { useLayoutEffect, useRef, useState } from 'react'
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
 * (one level). More than one reply shows the oldest and a
 * "View N more replies" control that expands in place and stays open.
 */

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
  return n === 1 ? 'View 1 more reply' : `View ${n} more replies`
}

function Fold({ children }) {
  const { reduced } = useMotionPreference()
  const [clip, setClip] = useState(!reduced)
  if (reduced) return children
  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      transition={{ duration: MOTION.popIn / 1000, ease: EASE.move }}
      style={{ overflow: clip ? 'hidden' : 'visible' }}
      onAnimationComplete={() => setClip(false)}
    >
      {children}
    </motion.div>
  )
}

/**
 * The dashed "+" lives inside Reactions. This parks that control on the
 * line smiley (same picker, no second trigger) and hides the circle.
 */
function useSmileAnchor(enabled) {
  const rxRef = useRef(null)
  const smileRef = useRef(null)

  useLayoutEffect(() => {
    if (!enabled) return undefined
    const host = rxRef.current
    const smile = smileRef.current
    if (!host || !smile) return undefined

    const sync = () => {
      const wrap = host.querySelector('.reactions__add-wrap')
      const btn = host.querySelector('.reactions__add-btn')
      if (!wrap || !btn) return
      if (btn.tabIndex !== -1) btn.tabIndex = -1
      if (btn.getAttribute('aria-hidden') !== 'true') btn.setAttribute('aria-hidden', 'true')
      const s = smile.getBoundingClientRect()
      const h = host.getBoundingClientRect()
      const x = `${s.left - h.left}px`
      const y = `${s.top - h.top}px`
      if (host.style.getPropertyValue('--cm-add-x') !== x) host.style.setProperty('--cm-add-x', x)
      if (host.style.getPropertyValue('--cm-add-y') !== y) host.style.setProperty('--cm-add-y', y)
    }

    sync()
    const mo = new MutationObserver(sync)
    mo.observe(host, { childList: true, subtree: true })
    const ro = new ResizeObserver(sync)
    ro.observe(host)
    window.addEventListener('resize', sync)
    return () => {
      mo.disconnect()
      ro.disconnect()
      window.removeEventListener('resize', sync)
    }
  }, [enabled])

  return { rxRef, smileRef }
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
  const { rxRef, smileRef } = useSmileAnchor(showReact)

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

        {renderReactions ? (
          <div className="cm__rx" ref={rxRef}>
            {renderReactions(comment)}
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
                onClick={() => rxRef.current?.querySelector('.reactions__add-btn')?.click()}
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
  const [openIds, setOpenIds] = useState(() => new Set())

  const expand = (id) => {
    setOpenIds((prev) => {
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add(id)
      return next
    })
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
      <div className="cm-thread">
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
    <section className="cm-thread" aria-label="Comments">
      <h2 className="cm-sec">
        Comments
        <span>{count}</span>
      </h2>
      <div className="cm-thread__list">
        {threaded.map((c) => {
          const replies = c.replies || []
          const extra = replies.slice(1)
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
          return (
            <div key={c.id} className="cm-top">
              <CommentRow
                comment={c}
                isReply={false}
                likeState={likeStates?.get(c.id)}
                {...rowProps}
              />
              {replies[0] && (
                <CommentRow
                  comment={replies[0]}
                  isReply
                  likeState={likeStates?.get(replies[0].id)}
                  {...rowProps}
                />
              )}
              {extra.length > 0 && !open && (
                <button
                  type="button"
                  className="cm-more"
                  onClick={() => expand(c.id)}
                >
                  {moreLabel(extra.length)}
                </button>
              )}
              {extra.length > 0 && open && (
                <Fold>
                  {extra.map((r) => (
                    <CommentRow
                      key={r.id}
                      comment={r}
                      isReply
                      likeState={likeStates?.get(r.id)}
                      {...rowProps}
                    />
                  ))}
                </Fold>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

export default CommentThread
