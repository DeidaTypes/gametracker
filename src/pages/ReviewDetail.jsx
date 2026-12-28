import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { LuChevronLeft, LuCopy, LuFlag, LuPencil, LuShare2, LuTrash2 } from 'react-icons/lu'
import ReviewCard from '../components/ReviewCard'
import Reactions from '../components/Reactions'
import ReportSheet from '../components/ReportSheet'
import ActionSheet from '../components/ActionSheet'
import MenuSheet from '../components/MenuSheet'
import CommentThread from '../components/comments/CommentThread'
import CommentComposer from '../components/comments/CommentComposer'
import { deleteConfirm, useConfirmSheet } from '../components/ConfirmSheet'
import { showToast } from '../components/Toast'
import { supabase } from '../services/supabase'
import { hapticImpact, hapticSuccess } from '../utils/haptics'
import { getReviewById } from '../services/reviewService'
import { getSWR, peekSWR } from '../services/swrCache'
import { runAfterSlide } from '../motion/xMotion'
import {
  getCommentsForReview,
  postComment,
  updateComment,
  deleteComment,
  likeComment,
  unlikeComment,
  getCommentLikeStates,
} from '../services/commentService'
import { useAuth } from '../contexts/AuthContext'
import { useLikeState } from '../hooks/useLikeState'
import { useLikedBy } from '../components/LikedBy'
import { bumpCommentsCount, bumpSharesCount } from '../hooks/useUserStats'
import ShareMenu from '../components/ShareMenu'
import { APP_RESUMED_EVENT, isLongAbsence } from '../hooks/useAppResume'
import { subscribeWithRecovery } from '../services/realtimeRecovery'
import { whenKeyboardSettled } from '../services/keyboardInset'
import { scrollAboveComposer } from '../utils/scrollAboveComposer'
import { dropMention, swapMention, threadParentId } from '../utils/replyMention'
import { useHideNav } from '../hooks/useHideNav'
import { useComposerLift } from '../hooks/useComposerLift'
import { useAutoGrowTextarea } from '../hooks/useAutoGrowTextarea'
import { ugcErrorMessage } from '../services/moderationService'
import '../components/forms/forms.css'
import './ReviewDetail.css'

/* ============================================================
   Constants
   ============================================================ */

const MAX_COMMENT_LEN = 2000

/* ============================================================
   Helpers
   ============================================================ */

function displayNameFor(user) {
  if (!user) return 'Anonymous'
  return user.display_name || user.username || 'Anonymous'
}

/**
 * Adapt a raw Supabase review row into the canonical ReviewCard prop shape.
 */
function toReviewCardShape(row, commentCount) {
  if (!row) return null
  return {
    id: row.id,
    userId: row.user_id,
    game: {
      id: String(row.igdb_game_id || ''),
      name: row.game_title || 'Unknown Game',
      coverUrl: row.game_image || '',
      developer: '',
    },
    author: {
      userId: row.user_id,
      username: row.users?.username || row.users?.display_name || 'Anonymous',
      displayName: row.users?.display_name || row.users?.username || '',
      avatarUrl: row.users?.avatar_url || '',
      highestStreakMilestone: row.users?.highest_streak_milestone ?? null,
      plusActive: row.users?.plus_active === true,
    },
    title: null,
    body: row.body || '',
    rating: Number(row.rating) || 0,
    hoursPlayed: Number(row.hours_played) || 0,
    vibeStamp: row.vibe_stamp || null,
    lifeContext: row.life_context || null,
    likeCount: 0,
    commentCount,
    createdAt: row.created_at,
  }
}

/* ── Spoiler parsing ─────────────────────────────────────────────────── */

/**
 * Split comment text into plain-text and [spoiler]…[/spoiler] segments.
 * Unmatched brackets are returned as literal text.
 */
function parseForSpoilers(text) {
  const parts = []
  const re = /\[spoiler\]([\s\S]*?)\[\/spoiler\]/gi
  let lastIdx = 0
  let m
  while ((m = re.exec(text)) !== null) {
    if (m.index > lastIdx) parts.push({ type: 'text', content: text.slice(lastIdx, m.index) })
    parts.push({ type: 'spoiler', content: m[1] })
    lastIdx = m.index + m[0].length
  }
  if (lastIdx < text.length) parts.push({ type: 'text', content: text.slice(lastIdx) })
  return parts
}

/** Inline spoiler segment — hidden until tapped. */
function SpoilerSegment({ text }) {
  const [revealed, setRevealed] = useState(false)
  return (
    <button
      type="button"
      className={`cm__spoiler${revealed ? ' cm__spoiler--revealed' : ''}`}
      onClick={() => {
        if (revealed) return
        hapticImpact('Light')
        setRevealed(true)
      }}
      aria-label={revealed ? undefined : 'Tap to reveal spoiler'}
    >
      {text}
    </button>
  )
}

/**
 * Render comment text with:
 *   - [spoiler]…[/spoiler] tags rendered as tap-to-reveal blobs
 *   - The leading @mention (if present) highlighted in brand color
 */
function CommentBody({ text }) {
  const segments = parseForSpoilers(text)
  const hasSpoilers = segments.some((s) => s.type === 'spoiler')

  if (!hasSpoilers) {
    const match = text.match(/^(@\S+)(\s[\s\S]*|$)/)
    if (!match) return <p className="cm__text">{text}</p>
    const [, mention, rest] = match
    return (
      <p className="cm__text">
        <span className="cm__mention">{mention}</span>
        {rest}
      </p>
    )
  }

  return (
    <p className="cm__text">
      {segments.map((seg, i) => {
        if (seg.type === 'spoiler') {
          return <SpoilerSegment key={i} text={seg.content} />
        }
        if (i === 0) {
          const m = seg.content.match(/^(@\S+)(\s[\s\S]*|$)/)
          if (m) {
            return (
              <React.Fragment key={i}>
                <span className="cm__mention">{m[1]}</span>
                {m[2]}
              </React.Fragment>
            )
          }
        }
        return <React.Fragment key={i}>{seg.content}</React.Fragment>
      })}
    </p>
  )
}

/* ============================================================
   Page
   ============================================================ */

function ReviewDetail() {
  const { id: reviewId } = useParams()
  const navigate = useNavigate()
  const [confirm, confirmSheet] = useConfirmSheet()
  const { user, profile } = useAuth()

  // This screen always has a comment composer pinned to the bottom — hide
  // the nav for the whole lifetime of the screen and restore it on
  // unmount. See src/hooks/useHideNav.js.
  useHideNav()

  // ── Review ─────────────────────────────────────────────────
  const reviewCacheKey = reviewId ? `review:${reviewId}` : null
  const cachedReview = reviewCacheKey ? peekSWR(reviewCacheKey) : undefined
  const [review, setReview] = useState(() => (cachedReview === undefined ? null : cachedReview))
  const [reviewLoading, setReviewLoading] = useState(() => cachedReview === undefined)
  const [reviewMissing, setReviewMissing] = useState(() => cachedReview === null)

  // ── Comments ────────────────────────────────────────────────
  const commentsCacheKey = reviewId ? `review-comments:${reviewId}` : null
  const cachedComments = commentsCacheKey ? peekSWR(commentsCacheKey) : undefined
  const [comments, setComments] = useState(() => (Array.isArray(cachedComments) ? cachedComments : []))
  const [commentsLoading, setCommentsLoading] = useState(() => !Array.isArray(cachedComments))

  // ── Comment likes ───────────────────────────────────────────
  const [likeStates, setLikeStates] = useState(new Map())

  // ── Composer state ──────────────────────────────────────────
  const [replyTo, setReplyTo] = useState(null)
  const [editingComment, setEditingComment] = useState(null)
  const [draft, setDraft] = useState('')
  const [composerError, setComposerError] = useState(null)
  const [posting, setPosting] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)

  // ── Refs ────────────────────────────────────────────────────
  /** The textarea inside the inline composer. */
  const inputRef = useRef(null)
  const draftRef = useRef('')
  const editingCommentRef = useRef(null)
  // Read inside whenKeyboardSettled. Null on a plain new-comment focus,
  // which must not move the page.
  const replyToRef = useRef(null)
  /** Draft in the bar before edit mode started — restored on cancel. */
  const composerDraftBeforeEditRef = useRef('')
  // The bar lifts only while its own field is focused (see useComposerLift).
  const composerLift = useComposerLift(inputRef)
  const { onFocus: liftOnFocus } = composerLift
  const likeFlightRef = useRef(new Set())

  // ── Report sheet + comment ⋯ menu ───────────────────────────
  const [reportTarget, setReportTarget] = useState(null)
  const [moreComment, setMoreComment] = useState(null)
  const [reportReview, setReportReview] = useState(false)
  const [dmShareOpen, setDmShareOpen] = useState(false)

  // Bumped on app resume so the realtime effect below tears down the dead
  // (post-suspend) channel and re-subscribes onto a fresh socket — same
  // pattern as UnreadMessagesContext / NotificationsContext.
  const [resumeKey, setResumeKey] = useState(0)

  const isAuthed = !!user
  const capabilities = useMemo(() => ({
    reply: isAuthed,
    like: isAuthed,
    react: isAuthed,
    edit: isAuthed,
    report: isAuthed,
  }), [isAuthed])
  const viewer = useMemo(() => ({
    userId: user?.id || null,
    name: profile?.displayName || profile?.display_name || profile?.username || user?.user_metadata?.username || '',
    avatarUrl: profile?.avatarUrl || profile?.avatar_url || user?.user_metadata?.avatar_url || '',
  }), [user, profile])
  const reviewLikeState = useLikeState(reviewId)
  const likedByViewer = useMemo(
    () =>
      user
        ? {
            id: user.id,
            username: profile?.username || user.user_metadata?.username || null,
            avatarUrl: profile?.avatarUrl || user.user_metadata?.avatar_url || null,
          }
        : null,
    [user, profile]
  )
  const likedBy = useLikedBy(
    'review',
    reviewId,
    `${reviewLikeState.liked}:${reviewLikeState.count}`,
    likedByViewer
  )

  /* ── Load ─────────────────────────────────────────────────── */

  /** Discards responses from a load that a newer one has superseded. */
  const loadGenerationRef = useRef(0)

  /**
   * @param {{ silent?: boolean }} [opts] `silent` leaves the loading flags
   *   alone, so a resume revalidation swaps the thread in underneath the user
   *   instead of flashing skeletons over content already on screen.
   */
  const loadThread = useCallback(
    ({ silent = false } = {}) => {
      if (!reviewId) return
      const generation = ++loadGenerationRef.current
      const isStale = () => generation !== loadGenerationRef.current

      const reviewPainted = peekSWR(reviewCacheKey) !== undefined
      const commentsPainted = Array.isArray(peekSWR(commentsCacheKey))
      // A warm review is already on screen. Don't cover it with the skeleton,
      // and don't swap a revalidate in while the page is still sliding.
      if (!silent && !reviewPainted) {
        setReviewLoading(true)
        setReviewMissing(false)
      }
      getSWR(reviewCacheKey, () => getReviewById(reviewId), { ttlMs: 60 * 1000 })
        .then((row) => {
          if (isStale()) return
          runAfterSlide(() => {
            if (isStale()) return
            if (!row) {
              if (!silent) {
                setReviewMissing(true)
                setReview(null)
              }
            } else {
              setReview(row)
              setReviewMissing(false)
            }
            setReviewLoading(false)
          }, { placeholder: !reviewPainted && !silent })
        })
        .catch(() => {
          if (isStale() || silent) return
          runAfterSlide(() => {
            if (isStale()) return
            setReviewMissing(true)
            setReviewLoading(false)
          }, { placeholder: !reviewPainted })
        })

      if (!silent && !commentsPainted) setCommentsLoading(true)
      getSWR(commentsCacheKey, () => getCommentsForReview(reviewId), { ttlMs: 30 * 1000 })
        .then((rows) => {
          if (isStale()) return
          const list = Array.isArray(rows) ? rows : []
          runAfterSlide(() => {
            if (isStale()) return
            setComments(list)
            setCommentsLoading(false)
            const ids = list.map((c) => c.id)
            getCommentLikeStates(ids, user?.id || null).then((states) => {
              if (!isStale()) setLikeStates(states)
            })
          }, { placeholder: !commentsPainted && !silent })
        })
        .catch((err) => {
          console.error('[ReviewDetail] load failed:', err)
          if (isStale() || silent) return
          runAfterSlide(() => {
            if (isStale()) return
            if (!commentsPainted) setComments([])
            setCommentsLoading(false)
          }, { placeholder: !commentsPainted })
        })
    },
    [reviewId, reviewCacheKey, commentsCacheKey, user?.id]
  )

  useEffect(() => {
    loadThread()
  }, [loadThread])

  /* ── Resume revalidation ──────────────────────────────────────
     The realtime subscription below only carries INSERTs, and it was dead
     while the app was suspended anyway — so edits, deletes, and likes that
     happened in the meantime are only picked up by refetching here. */
  useEffect(() => {
    // Realtime resubscribe on every return. The thread itself reloads only
    // after a long absence, and that reload stays silent.
    const onRealtime = () => setResumeKey((k) => k + 1)
    const onResume = (e) => {
      if (!isLongAbsence(e)) return
      loadThread({ silent: true })
    }
    window.addEventListener(APP_RESUMED_EVENT, onRealtime)
    window.addEventListener(APP_RESUMED_EVENT, onResume)
    return () => {
      window.removeEventListener(APP_RESUMED_EVENT, onRealtime)
      window.removeEventListener(APP_RESUMED_EVENT, onResume)
    }
  }, [loadThread])

  /* ── Realtime subscription ────────────────────────────────────
     INSERTs on review_comments filtered by review_id so that comments
     from other users appear without a refresh. Own optimistic inserts
     are deduped by id. */
  useEffect(() => {
    if (!reviewId) return undefined

    const channel = supabase
      .channel(`rd-comments:${reviewId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'review_comments',
          filter: `review_id=eq.${reviewId}`,
        },
        async (payload) => {
          const row = payload?.new
          if (!row || !row.id) return
          let userRow = null
          try {
            const { data } = await supabase
              .from('users')
              .select('username, display_name, avatar_url')
              .eq('id', row.user_id)
              .maybeSingle()
            userRow = data || null
          } catch { /* soft-fail */ }
          setComments((prev) => {
            if (prev.some((c) => c.id === row.id)) return prev
            return [...prev, { ...row, users: userRow }]
          })
          setLikeStates((prev) => {
            if (prev.has(row.id)) return prev
            const next = new Map(prev)
            next.set(row.id, { liked: false, count: 0 })
            return next
          })
        }
      )

    const disposeSubscribe = subscribeWithRecovery(channel)

    return () => {
      disposeSubscribe()
      supabase.removeChannel(channel)
    }
  }, [reviewId, resumeKey])

  /* ── Auto-grow textarea ───────────────────────────────────── */
  // Shared with List Comments / Review Comments (see
  // src/hooks/useAutoGrowTextarea.js) so the grow-then-cap behavior can
  // never drift between composers. Cap matches .composer__input's
  // max-height in styles/keyboard.css.
  useAutoGrowTextarea(inputRef, draft, 90)

  useEffect(() => {
    draftRef.current = draft
  }, [draft])

  useEffect(() => {
    editingCommentRef.current = editingComment
  }, [editingComment])

  useEffect(() => {
    replyToRef.current = replyTo
  }, [replyTo])

  /* ── Composer focus / blur ────────────────────────────────── */

  const focusComposer = useCallback(() => {
    const el = inputRef.current
    if (!el) return
    // preventScroll: the browser's own scroll-into-view on a fixed field
    // walks .main-content and yanks a long page to the top.
    el.focus({ preventScroll: true })
    const len = el.value.length
    try {
      el.setSelectionRange(len, len)
    } catch {
      // Some browsers throw on non-text inputs; ignore.
    }
  }, [])

  // Plain focus scrolls nothing. Reply and edit, after the keyboard has
  // settled, bring that one comment up so it clears the bar. The old
  // scrollIntoView({ block: 'end' }) on a bottom sentinel ignored the
  // keyboard and jumped the page to the top of the review.
  const handleComposerFocus = useCallback(() => {
    liftOnFocus()
    whenKeyboardSettled(() => {
      const editing = editingCommentRef.current
      const reply = replyToRef.current
      const target = editing?.id ? editing : reply
      if (!target?.id) return
      const el = document.querySelector(`[data-comment-id="${CSS.escape(String(target.id))}"]`)
      if (el) scrollAboveComposer(el)
    })
  }, [liftOnFocus])

  /* ── Derived ──────────────────────────────────────────────── */

  const commentCount = comments.length

  const reviewCardShape = useMemo(
    () => toReviewCardShape(review, commentCount),
    [review, commentCount]
  )

  /* ── Composer handlers ────────────────────────────────────── */

  /**
   * Focus the inline composer, optionally pre-filled for a reply.
   * Replaces the old "open modal" flow.
   */
  const openComposer = useCallback((parentComment = null) => {
    if (!isAuthed) {
      showToast('Sign in to leave a comment', 'error')
      return
    }
    editingCommentRef.current = null
    const fromName = replyToRef.current ? displayNameFor(replyToRef.current.users) : null
    replyToRef.current = parentComment
    setEditingComment(null)
    setComposerError(null)
    setReplyTo(parentComment)
    if (parentComment) {
      const name = displayNameFor(parentComment.users)
      setDraft((prev) => swapMention(prev, fromName, name))
    } else {
      setDraft((prev) => dropMention(prev, fromName))
    }
    window.requestAnimationFrame(focusComposer)
  }, [isAuthed, focusComposer])

  const handleEditStart = useCallback(
    (comment) => {
      replyToRef.current = null
      editingCommentRef.current = comment
      setReplyTo(null)
      setComposerError(null)
      composerDraftBeforeEditRef.current = draftRef.current
      setEditingComment(comment)
      setDraft(comment.body)
      window.requestAnimationFrame(focusComposer)
    },
    [focusComposer]
  )

  const handleCancelEdit = useCallback(() => {
    editingCommentRef.current = null
    setEditingComment(null)
    setDraft(composerDraftBeforeEditRef.current)
    setComposerError(null)
  }, [])

  /** Cancel reply — clears the @mention prefix and the replyTo state. */
  const cancelReply = useCallback(() => {
    const name = replyToRef.current ? displayNameFor(replyToRef.current.users) : null
    replyToRef.current = null
    setReplyTo(null)
    setDraft((prev) => dropMention(prev, name))
  }, [])

  const handleEdit = useCallback(async (commentId, body) => {
    try {
      const updated = await updateComment(commentId, body)
      setComments((prev) =>
        prev.map((c) =>
          c.id === commentId
            ? { ...c, ...updated, users: updated.users || c.users }
            : c
        )
      )
    } catch (err) {
      console.error('[ReviewDetail] updateComment failed:', err)
      if (!ugcErrorMessage(err)) {
        showToast("Couldn't update your comment", 'error', null, null, null, { sub: err?.message || 'Try again' })
      }
      throw err
    }
  }, [])

  const handlePost = useCallback(async (e) => {
    e?.preventDefault?.()
    const trimmed = draft.trim()
    if (!trimmed || posting) return
    setComposerError(null)

    if (editingComment) {
      if (trimmed === editingComment.body) {
        setEditingComment(null)
        setDraft(composerDraftBeforeEditRef.current)
        return
      }
      setPosting(true)
      try {
        await handleEdit(editingComment.id, trimmed)
        hapticSuccess()
        setEditingComment(null)
        setDraft('')
      } catch (err) {
        const blocked = ugcErrorMessage(err)
        if (blocked) setComposerError(blocked)
      } finally {
        setPosting(false)
      }
      return
    }

    hapticSuccess()
    setPosting(true)
    const replyTarget = replyTo

    const optimisticId = `opt-${Date.now()}`
    const optimistic = {
      id: optimisticId,
      review_id: reviewId,
      user_id: user?.id,
      parent_comment_id: threadParentId(replyTo),
      body: trimmed,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      users: {
        username: user?.user_metadata?.username || '',
        display_name: user?.user_metadata?.display_name || '',
        avatar_url: user?.user_metadata?.avatar_url || '',
      },
    }

    // Optimistic append
    setComments((prev) => [...prev, optimistic])
    setLikeStates((prev) => {
      const next = new Map(prev)
      next.set(optimisticId, { liked: false, count: 0 })
      return next
    })

    // Clear input immediately; keep focus for continued typing
    setDraft('')
    replyToRef.current = null
    setReplyTo(null)
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const el = document.querySelector(`[data-comment-id="${CSS.escape(optimisticId)}"]`)
        if (el) scrollAboveComposer(el)
      })
    })

    // Restore focus after the React state flush. preventScroll so this
    // second focus does not walk the page back to the top.
    window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true })
    })

    try {
      const inserted = await postComment({
        reviewId,
        body: trimmed,
        parentCommentId: threadParentId(replyTo),
      })
      // Swap optimistic row for the real one
      setComments((prev) =>
        prev.map((c) => (c.id === optimisticId ? inserted : c))
      )
      setLikeStates((prev) => {
        const next = new Map(prev)
        next.delete(optimisticId)
        next.set(inserted.id, { liked: false, count: 0 })
        return next
      })
      const insertedId = inserted?.id
      if (insertedId) {
        window.requestAnimationFrame(() => {
          const el = document.querySelector(`[data-comment-id="${CSS.escape(String(insertedId))}"]`)
          if (el) scrollAboveComposer(el)
        })
      }
      // Increment local Conversationalist badge counter on successful post.
      bumpCommentsCount(1)
    } catch (err) {
      console.error('[ReviewDetail] postComment failed:', err)
      // Roll back optimistic row
      setComments((prev) => prev.filter((c) => c.id !== optimisticId))
      setLikeStates((prev) => {
        const next = new Map(prev)
        next.delete(optimisticId)
        return next
      })
      const blocked = ugcErrorMessage(err)
      if (blocked) {
        setDraft((current) => current || trimmed)
        setReplyTo((current) => current ?? replyTarget)
        setComposerError(blocked)
      } else {
        showToast("Couldn't post your comment", 'error', null, null, null, { sub: err?.message || 'Try again' })
      }
    } finally {
      setPosting(false)
    }
  }, [draft, posting, reviewId, replyTo, editingComment, handleEdit, user])

  /** Enter sends; Shift+Enter inserts a newline. */
  const handleComposerKeyDown = useCallback((e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handlePost()
    }
  }, [handlePost])

  /* ── Comment like handler ─────────────────────────────────── */

  const handleCommentLike = useCallback(async (comment) => {
    const commentId = comment?.id
    if (!commentId || likeFlightRef.current.has(commentId)) return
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
      if (wasLiked) await unlikeComment(commentId)
      else await likeComment(commentId)
    } catch (err) {
      setLikeStates((map) => {
        const updated = new Map(map)
        updated.set(commentId, prev)
        return updated
      })
      showToast(wasLiked ? "Couldn't unlike" : "Couldn't like", 'error', null, null, null, { sub: 'Try again' })
      console.error('[ReviewDetail] comment like failed:', err)
    } finally {
      likeFlightRef.current.delete(commentId)
    }
  }, [likeStates])

  /* ── Delete / report handlers ─────────────────────────────── */

  const handleDelete = useCallback(async (comment) => {
    if (!(await confirm(deleteConfirm('comment')))) return
    const removeIds = new Set([comment.id])
    for (const c of comments) {
      if (c.parent_comment_id === comment.id) removeIds.add(c.id)
    }
    const prevComments = comments
    setComments((prev) => prev.filter((c) => !removeIds.has(c.id)))
    try {
      await deleteComment(comment.id)
    } catch (err) {
      console.error('[ReviewDetail] deleteComment failed:', err)
      setComments(prevComments)
      showToast("Couldn't delete your comment", 'error', null, null, null, { sub: err?.message || 'Try again' })
    }
  }, [comments, confirm])

  const handleReport = useCallback((comment) => {
    setReportTarget(comment)
  }, [])

  const openCommentProfile = useCallback((comment) => {
    const username = comment?.users?.username || ''
    const id = comment?.user_id || comment?.users?.id || ''
    if (username) navigate(`/user/${encodeURIComponent(username)}`)
    else if (id) navigate(`/user/id/${encodeURIComponent(id)}`)
  }, [navigate])

  const commentMenuItems = useMemo(() => {
    if (!moreComment) return []
    const own = !!user && moreComment.user_id === user.id
    const items = []
    if (own && capabilities.edit) {
      items.push({
        label: 'Edit',
        icon: <LuPencil size={18} aria-hidden="true" />,
        onClick: () => handleEditStart(moreComment),
      })
      items.push({
        label: 'Delete',
        icon: <LuTrash2 size={18} aria-hidden="true" />,
        destructive: true,
        onClick: () => handleDelete(moreComment),
      })
    } else if (!own && capabilities.report) {
      items.push({
        label: 'Report',
        icon: <LuFlag size={18} aria-hidden="true" />,
        onClick: () => handleReport(moreComment),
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
  }, [moreComment, user, capabilities.edit, capabilities.report, handleEditStart, handleDelete, handleReport])

  // Share opens the one Share menu (Share…, Copy link, Send in Checkpoint).
  // Share-quote is removed, not repaired.
  const handleShare = useCallback(() => {
    if (!reviewCardShape) return
    setDmShareOpen(true)
    bumpSharesCount(1)
  }, [reviewCardShape])

  const shareGameName = reviewCardShape?.game?.name || ''
  const shareAuthor = reviewCardShape?.author?.username || ''
  const shareText = shareGameName
    ? `${shareGameName}, reviewed by ${shareAuthor} on Checkpoint`
    : `Review by ${shareAuthor} on Checkpoint`

  const shareRating = reviewCardShape?.rating || 0
  const shareSubtitle = [
    review?.users?.username ? `Review by @${review.users.username}` : '',
    shareRating > 0 ? `${shareRating} ${shareRating === 1 ? 'star' : 'stars'}` : '',
  ]
    .filter(Boolean)
    .join(' \u00b7 ')

  const dmShareAttachment = reviewCardShape
    ? {
        type: 'review',
        id: reviewCardShape.id,
        title:
          reviewCardShape.title ||
          `${reviewCardShape.author?.username || 'Someone'}\u2019s review of ${reviewCardShape.game?.name || 'a game'}`,
        cover_url: reviewCardShape.game?.coverUrl || null,
        subtitle: reviewCardShape.game?.name || null,
        url_path: `/reviews/${reviewCardShape.id}`,
      }
    : null

  /* ── Render ───────────────────────────────────────────────── */

  return (
    <div className="rd-page">
      {/* ── Fixed header ─────────────────────────── */}
      <header className="rd-header">
        <button
          type="button"
          className="rd-back"
          onClick={() => {
            if (draft.trim()) {
              setDiscardOpen(true)
              return
            }
            navigate(-1)
          }}
          aria-label="Go back"
        >
          <LuChevronLeft size={22} aria-hidden="true" />
        </button>
        <h1 className="rd-header__title">Review</h1>
        <div className="rd-header__actions">
          <button
            type="button"
            className="rd-header__icon"
            onClick={handleShare}
            disabled={!reviewCardShape}
            aria-label="Share"
          >
            <LuShare2 size={20} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="rd-header__icon"
            onClick={() => setReportReview(true)}
            disabled={!reviewCardShape}
            aria-label="Report review"
          >
            <LuFlag size={20} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* ── Thread body ──────────────────────────── */}
      <div className="rd-scroll">
        {/* Review block */}
        <div className="rd-review-wrap">
          {reviewLoading ? (
            <div className="rd-review-skel" aria-hidden="true">
              <div className="rd-review-skel__cover-row">
                <div className="skeleton rd-review-skel__cover" />
                <div className="rd-review-skel__lines">
                  <div className="skeleton rd-review-skel__line" style={{ width: '60%' }} />
                  <div className="skeleton rd-review-skel__line" style={{ width: '40%' }} />
                </div>
              </div>
              <div className="skeleton rd-review-skel__line" style={{ width: '90%' }} />
              <div className="skeleton rd-review-skel__line" style={{ width: '80%' }} />
              <div className="skeleton rd-review-skel__line" style={{ width: '70%' }} />
            </div>
          ) : reviewMissing || !reviewCardShape ? (
            <div className="rd-review-missing">
              This review is no longer available.
            </div>
          ) : (
            <ReviewCard
              review={reviewCardShape}
              variant="detail"
              isOwn={!!user && review?.user_id === user.id}
              onCommentClick={openComposer}
              likedBy={likedBy}
            />
          )}
        </div>

        <CommentThread
          comments={comments}
          authorId={review?.user_id || null}
          viewerId={user?.id || null}
          likeStates={likeStates}
          capabilities={capabilities}
          loading={commentsLoading}
          onLike={handleCommentLike}
          onReply={openComposer}
          onMore={setMoreComment}
          onProfile={openCommentProfile}
          renderBody={(comment) => <CommentBody text={comment.body} />}
          renderReactions={(comment) => (
            <Reactions targetType="comment" targetId={comment.id} />
          )}
        />
      </div>

      <CommentComposer
        liftActive={composerLift.active}
        inputRef={inputRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onSubmit={handlePost}
        onFocus={handleComposerFocus}
        onBlur={composerLift.onBlur}
        onKeyDown={handleComposerKeyDown}
        placeholder={
          editingComment
            ? undefined
            : replyTo
              ? `Reply to ${displayNameFor(replyTo.users)}…`
              : isAuthed
                ? 'Add a comment…'
                : 'Sign in to leave a comment'
        }
        disabled={!isAuthed}
        posting={posting}
        editing={!!editingComment}
        replyName={replyTo && !editingComment ? displayNameFor(replyTo.users) : null}
        onCancelReply={cancelReply}
        onCancelEdit={handleCancelEdit}
        error={composerError}
        viewer={viewer}
        maxLength={MAX_COMMENT_LEN}
      />

      <MenuSheet
        isOpen={!!moreComment}
        onClose={() => setMoreComment(null)}
        ariaLabel="Comment actions"
        items={commentMenuItems}
      />

      {/* ── Report: comment ──────────────────────────── */}
      <ReportSheet
        isOpen={!!reportTarget}
        onClose={() => setReportTarget(null)}
        contentType="comment"
        contentId={reportTarget?.id}
      />

      {/* ── Report: review ───────────────────────────── */}
      <ReportSheet
        isOpen={reportReview}
        onClose={() => setReportReview(false)}
        contentType="review"
        contentId={reviewId}
      />

      <ShareMenu
        isOpen={dmShareOpen}
        onClose={() => setDmShareOpen(false)}
        kind="review"
        id={reviewCardShape?.id}
        title={shareGameName || undefined}
        subtitle={shareSubtitle}
        covers={[reviewCardShape?.game?.coverUrl]}
        text={shareText}
        canLink
        attachment={dmShareAttachment}
      />

      {confirmSheet}

      <ActionSheet
        isOpen={discardOpen}
        onClose={() => setDiscardOpen(false)}
        title="Discard message?"
        cancelLabel="Keep editing"
        items={[
          {
            label: 'Discard',
            destructive: true,
            onClick: () => navigate(-1),
          },
        ]}
      />
    </div>
  )
}

export default ReviewDetail
