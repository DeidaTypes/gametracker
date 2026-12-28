import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { LuCopy, LuFlag, LuTrash2 } from 'react-icons/lu'
import {
  getListComments,
  postListComment,
  deleteListComment,
  likeListComment,
  unlikeListComment,
  getListCommentLikeStates,
} from '../services/listInteractionService'
import { whenKeyboardSettled } from '../services/keyboardInset'
import { scrollAboveComposer } from '../utils/scrollAboveComposer'
import { dropMention, swapMention } from '../utils/replyMention'
import { getSWR, mutateSWR, peekSWR, subscribeSWR } from '../services/swrCache'
import { useComposerLift } from '../hooks/useComposerLift'
import { showToast } from './Toast'
import { hapticImpact, hapticSuccess } from '../utils/haptics'
import { useAutoGrowTextarea } from '../hooks/useAutoGrowTextarea'
import { useAuth } from '../contexts/AuthContext'
import { deleteConfirm, useConfirmSheet } from './ConfirmSheet'
import MenuSheet from './MenuSheet'
import ReportSheet from './ReportSheet'
import CommentThread from './comments/CommentThread'
import CommentComposer from './comments/CommentComposer'
import { ugcErrorMessage } from '../services/moderationService'
import './forms/forms.css'
import './ListComments.css'

const COMMENTS_TTL_MS = 60 * 1000

function commentsCacheKey(listId) {
  return listId ? `list-comments:${listId}` : null
}

function cacheComments(listId, updater) {
  const key = commentsCacheKey(listId)
  if (key) mutateSWR(key, updater)
}

function displayNameFor(user) {
  if (!user) return 'Anonymous'
  return user.display_name || user.username || 'Anonymous'
}

function isTempId(id) {
  return typeof id === 'string' && id.startsWith('__temp_')
}

/**
 * Comments on a custom list. The thread and bar are the shared comment
 * components. Reply and Like are on when signed in. Reactions and Edit
 * stay off. Delete is your own comment. Report uses the existing
 * comment report path, which already resolves a list comment when no
 * review comment has that id.
 *
 * A reply is stored on a top-level comment. Replying to a reply attaches
 * to that reply's parent, so the thread stays one level deep.
 *
 * The list owner id comes from the list page's cache (`list:${listId}`),
 * which is warm before this mounts. That id is the Author tag.
 *
 * The count in the thread is the length of this flat list, replies included.
 */
export default function ListComments({ listId, currentUserId, isOwner, onUnsentChange }) {
  const navigate = useNavigate()
  const { user: authUser, profile } = useAuth()
  const [confirm, confirmSheet] = useConfirmSheet()
  const commentsKey = commentsCacheKey(listId)
  const cachedComments = commentsKey ? peekSWR(commentsKey) : undefined
  const [comments, setComments] = useState(() => (Array.isArray(cachedComments) ? cachedComments : []))
  const [loading, setLoading] = useState(() => commentsKey != null && cachedComments === undefined)
  const [draft, setDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [composerError, setComposerError] = useState(null)
  const [moreComment, setMoreComment] = useState(null)
  const [reportTarget, setReportTarget] = useState(null)
  const [replyTo, setReplyTo] = useState(null)
  const [likeStates, setLikeStates] = useState(() => new Map())
  const [ownerId, setOwnerId] = useState(() => peekSWR(`list:${listId}`)?.userId || null)
  const textareaRef = useRef(null)
  const likeFlightRef = useRef(new Set())
  // Read inside whenKeyboardSettled, which fires after the reply setState
  // has committed. A plain focus (no reply) leaves this null and scrolls nothing.
  const replyToRef = useRef(null)

  const composerLift = useComposerLift(textareaRef)
  const { onFocus: liftOnFocus } = composerLift

  const handleComposerFocus = useCallback(() => {
    liftOnFocus()
    whenKeyboardSettled(() => {
      const reply = replyToRef.current
      if (!reply?.id) return
      const el = document.querySelector(`[data-comment-id="${CSS.escape(String(reply.id))}"]`)
      if (el) scrollAboveComposer(el)
    })
  }, [liftOnFocus])

  useEffect(() => {
    const key = `list:${listId}`
    setOwnerId(peekSWR(key)?.userId || null)
    return subscribeSWR(key, (data) => {
      setOwnerId(data?.userId || null)
    })
  }, [listId])

  const load = useCallback(async () => {
    if (!listId) return
    const key = commentsCacheKey(listId)
    if (peekSWR(key) === undefined) setLoading(true)
    const data = await getSWR(key, () => getListComments(listId), { ttlMs: COMMENTS_TTL_MS })
    setComments(Array.isArray(data) ? data : [])
    setLoading(false)
  }, [listId])

  useEffect(() => {
    setReplyTo(null)
    load()
  }, [load])

  const commentIdsKey = comments
    .map((c) => c.id)
    .filter((id) => id && !isTempId(id))
    .join('|')

  useEffect(() => {
    const ids = commentIdsKey ? commentIdsKey.split('|') : []
    if (!ids.length) {
      setLikeStates(new Map())
      return undefined
    }
    let cancelled = false
    getListCommentLikeStates(ids, currentUserId || null).then((states) => {
      if (cancelled) return
      setLikeStates((prev) => {
        const next = new Map(states)
        for (const id of likeFlightRef.current) {
          if (prev.has(id)) next.set(id, prev.get(id))
        }
        return next
      })
    })
    return () => {
      cancelled = true
    }
  }, [commentIdsKey, currentUserId])

  useAutoGrowTextarea(textareaRef, draft, 90)

  useEffect(() => {
    onUnsentChange?.(draft.trim().length > 0)
  }, [draft, onUnsentChange])

  useEffect(() => () => onUnsentChange?.(false), [onUnsentChange])

  const viewer = useMemo(() => ({
    userId: currentUserId,
    name: profile?.displayName || profile?.display_name || profile?.username || authUser?.user_metadata?.username || '',
    avatarUrl: profile?.avatarUrl || profile?.avatar_url || authUser?.user_metadata?.avatar_url || '',
  }), [currentUserId, profile, authUser])

  const capabilities = useMemo(() => ({
    reply: !!currentUserId,
    like: !!currentUserId,
    react: false,
    edit: false,
    report: !!currentUserId,
  }), [currentUserId])

  useEffect(() => {
    replyToRef.current = replyTo
  }, [replyTo])

  const handleReply = useCallback((comment) => {
    if (!comment?.id || isTempId(comment.id)) return
    setComposerError(null)
    const from = replyToRef.current
    const fromName = from?.parent_comment_id ? displayNameFor(from.users) : null
    replyToRef.current = comment
    setReplyTo(comment)
    // Answering a reply names the person: in the thread it sits under the
    // comment, so without the name nobody can tell who it is for.
    if (comment.parent_comment_id) {
      const name = displayNameFor(comment.users)
      setDraft((prev) => swapMention(prev, fromName, name))
    } else if (fromName) {
      setDraft((prev) => dropMention(prev, fromName))
    }
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true })
    })
  }, [])

  const handleCancelReply = useCallback(() => {
    const from = replyToRef.current
    replyToRef.current = null
    setReplyTo(null)
    if (from?.parent_comment_id) {
      const name = displayNameFor(from.users)
      setDraft((prev) => dropMention(prev, name))
    }
  }, [])

  const handleLike = useCallback(async (comment) => {
    const commentId = comment?.id
    if (!commentId || isTempId(commentId) || likeFlightRef.current.has(commentId)) return
    const prev = likeStates.get(commentId) || { liked: false, count: 0 }
    const wasLiked = prev.liked
    const next = {
      liked: !wasLiked,
      count: wasLiked ? Math.max(0, prev.count - 1) : prev.count + 1,
    }
    likeFlightRef.current.add(commentId)
    setLikeStates((map) => {
      const updated = new Map(map)
      updated.set(commentId, next)
      return updated
    })
    hapticImpact('Light')
    try {
      if (wasLiked) await unlikeListComment(commentId)
      else await likeListComment(commentId)
    } catch (err) {
      setLikeStates((map) => {
        const updated = new Map(map)
        updated.set(commentId, prev)
        return updated
      })
      showToast(wasLiked ? "Couldn't unlike" : "Couldn't like", 'error', null, null, null, { sub: err?.message || 'Try again' })
    } finally {
      likeFlightRef.current.delete(commentId)
    }
  }, [likeStates])

  const handleSubmit = async (e) => {
    e?.preventDefault?.()
    const trimmed = draft.trim()
    if (!trimmed || submitting || !currentUserId) return

    const replyTarget = replyTo
    // One level: a reply to a reply hangs off that reply's parent.
    const parentCommentId = replyTarget
      ? (replyTarget.parent_comment_id || replyTarget.id)
      : null
    if (parentCommentId && isTempId(parentCommentId)) return

    hapticSuccess()
    setSubmitting(true)
    setComposerError(null)

    const tempId = `__temp_${Date.now()}`
    const optimistic = {
      id: tempId,
      list_id: listId,
      user_id: currentUserId,
      parent_comment_id: parentCommentId,
      body: trimmed,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      users: {
        username: profile?.username || authUser?.user_metadata?.username || '',
        display_name: viewer.name,
        avatar_url: viewer.avatarUrl,
      },
      __optimistic: true,
    }
    setComments((prev) => [...prev, optimistic])
    cacheComments(listId, (prev) => [...(prev || []), optimistic])
    setDraft('')
    replyToRef.current = null
    setReplyTo(null)
    // The new row mounts on this commit. Scroll it once it has a box,
    // so its bottom sits just above the bar. A plain focus never does this.
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const el = document.querySelector(`[data-comment-id="${CSS.escape(tempId)}"]`)
        if (el) scrollAboveComposer(el)
      })
    })

    try {
      const confirmed = await postListComment(listId, currentUserId, trimmed, parentCommentId)
      setComments((prev) =>
        prev.map((c) => (c.id === tempId ? confirmed : c))
      )
      cacheComments(listId, (prev) =>
        (prev || []).map((c) => (c.id === tempId ? confirmed : c))
      )
      const confirmedId = confirmed?.id
      if (confirmedId) {
        window.requestAnimationFrame(() => {
          const el = document.querySelector(`[data-comment-id="${CSS.escape(String(confirmedId))}"]`)
          if (el) scrollAboveComposer(el)
        })
      }
    } catch (err) {
      setComments((prev) => prev.filter((c) => c.id !== tempId))
      cacheComments(listId, (prev) => (prev || []).filter((c) => c.id !== tempId))
      const blocked = ugcErrorMessage(err)
      if (blocked) {
        setDraft((current) => current || trimmed)
        setReplyTo((current) => current ?? replyTarget)
        setComposerError(blocked)
      } else {
        showToast("Couldn't post comment", 'error', null, null, null, { sub: err?.message || 'Try again' })
      }
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = useCallback(async (comment) => {
    if (!(await confirm(deleteConfirm('comment')))) return
    // The database cascade-deletes replies. Drop them on screen too.
    setComments((prev) => prev.filter(
      (c) => c.id !== comment.id && c.parent_comment_id !== comment.id
    ))
    cacheComments(listId, (prev) => (prev || []).filter(
      (c) => c.id !== comment.id && c.parent_comment_id !== comment.id
    ))
    setReplyTo((current) => {
      if (!current) return current
      if (current.id === comment.id || current.parent_comment_id === comment.id) return null
      return current
    })
    if (comment.__optimistic) return
    try {
      await deleteListComment(comment.id)
    } catch (err) {
      load()
      showToast("Couldn't delete comment", 'error', null, null, null, { sub: err?.message || 'Try again' })
    }
  }, [confirm, load, listId])

  const openProfile = useCallback((comment) => {
    const username = comment?.users?.username || ''
    const id = comment?.user_id || ''
    if (username) navigate(`/user/${encodeURIComponent(username)}`)
    else if (id) navigate(`/user/id/${encodeURIComponent(id)}`)
  }, [navigate])

  const commentMenuItems = useMemo(() => {
    if (!moreComment) return []
    const own = !!currentUserId && moreComment.user_id === currentUserId
    const items = []
    if (own) {
      items.push({
        label: 'Delete',
        icon: <LuTrash2 size={18} aria-hidden="true" />,
        destructive: true,
        onClick: () => handleDelete(moreComment),
      })
    } else if (capabilities.report) {
      items.push({
        label: 'Report',
        icon: <LuFlag size={18} aria-hidden="true" />,
        onClick: () => setReportTarget(moreComment),
      })
    }
    items.push({
      label: 'Copy text',
      icon: <LuCopy size={18} aria-hidden="true" />,
      onClick: () => {
        const text = moreComment.body || ''
        const write = navigator.clipboard?.writeText(text)
        if (!write) {
          showToast("Couldn't copy", 'error')
          return
        }
        write.then(
          () => showToast('Copied', 'success'),
          () => showToast("Couldn't copy", 'error'),
        )
      },
    })
    return items
  }, [moreComment, currentUserId, capabilities.report, handleDelete])

  const composer = currentUserId ? (
    <CommentComposer
      liftActive={composerLift.active}
      inputRef={textareaRef}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onSubmit={handleSubmit}
      onFocus={handleComposerFocus}
      onBlur={composerLift.onBlur}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          handleSubmit(e)
        }
      }}
      placeholder="Add a comment…"
      posting={submitting}
      replyName={replyTo ? displayNameFor(replyTo.users) : null}
      onCancelReply={handleCancelReply}
      error={composerError}
      viewer={viewer}
    />
  ) : null

  return (
    <div className="lc-section">
      <CommentThread
        comments={comments}
        authorId={ownerId || (isOwner ? currentUserId : null)}
        viewerId={currentUserId || null}
        likeStates={likeStates}
        capabilities={capabilities}
        loading={loading}
        onLike={handleLike}
        onReply={handleReply}
        onMore={setMoreComment}
        onProfile={openProfile}
        renderBody={(comment) => (
          <p className="cm__text">{comment.body}</p>
        )}
      />

      {composer && createPortal(composer, document.body)}

      <MenuSheet
        isOpen={!!moreComment}
        onClose={() => setMoreComment(null)}
        ariaLabel="Comment actions"
        items={commentMenuItems}
      />

      <ReportSheet
        isOpen={!!reportTarget}
        onClose={() => setReportTarget(null)}
        contentType="comment"
        contentId={reportTarget?.id}
      />

      {confirmSheet}
    </div>
  )
}
