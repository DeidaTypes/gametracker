import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { LuCopy, LuFlag, LuTrash2 } from 'react-icons/lu'
import {
  getListComments,
  postListComment,
  deleteListComment,
} from '../services/listInteractionService'
import { whenKeyboardSettled } from '../services/keyboardInset'
import { peekSWR, subscribeSWR } from '../services/swrCache'
import { useComposerLift } from '../hooks/useComposerLift'
import { showToast } from './Toast'
import { hapticSuccess } from '../utils/haptics'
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

function scrollBehavior() {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    || document.body?.dataset?.reduceMotion === 'true'
  return reduced ? 'auto' : 'smooth'
}

/**
 * Comments on a custom list. The thread and bar are the shared comment
 * components. list_comments stores a body only, so Like, Reply, reactions
 * and Edit are off. Delete is your own comment. Report uses the existing
 * comment report path, which already resolves a list comment when no
 * review comment has that id.
 *
 * The list owner id comes from the list page's cache (`list:${listId}`),
 * which is warm before this mounts. That id is the Author tag.
 */
export default function ListComments({ listId, currentUserId, isOwner, onUnsentChange }) {
  const navigate = useNavigate()
  const { user: authUser, profile } = useAuth()
  const [confirm, confirmSheet] = useConfirmSheet()
  const [comments, setComments] = useState([])
  const [loading, setLoading] = useState(true)
  const [draft, setDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [composerError, setComposerError] = useState(null)
  const [moreComment, setMoreComment] = useState(null)
  const [reportTarget, setReportTarget] = useState(null)
  const [ownerId, setOwnerId] = useState(() => peekSWR(`list:${listId}`)?.userId || null)
  const textareaRef = useRef(null)
  const listBottomRef = useRef(null)

  const scrollListIntoView = useCallback(() => {
    listBottomRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: 'end' })
  }, [])

  const composerLift = useComposerLift(textareaRef)
  const { onFocus: liftOnFocus } = composerLift

  const handleComposerFocus = useCallback(() => {
    liftOnFocus()
    whenKeyboardSettled(scrollListIntoView)
  }, [scrollListIntoView, liftOnFocus])

  useEffect(() => {
    const key = `list:${listId}`
    setOwnerId(peekSWR(key)?.userId || null)
    return subscribeSWR(key, (data) => {
      setOwnerId(data?.userId || null)
    })
  }, [listId])

  const load = useCallback(async () => {
    if (!listId) return
    setLoading(true)
    const data = await getListComments(listId)
    setComments(data)
    setLoading(false)
  }, [listId])

  useEffect(() => {
    load()
  }, [load])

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
    reply: false,
    like: false,
    react: false,
    edit: false,
    report: !!currentUserId,
  }), [currentUserId])

  const handleSubmit = async (e) => {
    e?.preventDefault?.()
    const trimmed = draft.trim()
    if (!trimmed || submitting || !currentUserId) return

    hapticSuccess()
    setSubmitting(true)
    setComposerError(null)

    const tempId = `__temp_${Date.now()}`
    const optimistic = {
      id: tempId,
      list_id: listId,
      user_id: currentUserId,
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
    setDraft('')
    requestAnimationFrame(scrollListIntoView)

    try {
      const confirmed = await postListComment({ listId, body: trimmed })
      setComments((prev) =>
        prev.map((c) => (c.id === tempId ? confirmed : c))
      )
    } catch (err) {
      setComments((prev) => prev.filter((c) => c.id !== tempId))
      const blocked = ugcErrorMessage(err)
      if (blocked) {
        setDraft((current) => current || trimmed)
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
    setComments((prev) => prev.filter((c) => c.id !== comment.id))
    if (comment.__optimistic) return
    try {
      await deleteListComment(comment.id)
    } catch (err) {
      load()
      showToast("Couldn't delete comment", 'error', null, null, null, { sub: err?.message || 'Try again' })
    }
  }, [confirm, load])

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
      error={composerError}
      viewer={viewer}
    />
  ) : null

  return (
    <div className="lc-section">
      <CommentThread
        comments={comments}
        authorId={ownerId || (isOwner ? currentUserId : null)}
        capabilities={capabilities}
        loading={loading}
        onMore={setMoreComment}
        onProfile={openProfile}
        renderBody={(comment) => (
          <p className="cm__text">{comment.body}</p>
        )}
      />
      <div ref={listBottomRef} aria-hidden="true" />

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
