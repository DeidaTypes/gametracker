import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import {
  LuChevronLeft,
  LuCopy,
  LuEllipsis,
  LuFlag,
  LuPencil,
  LuPin,
  LuPinOff,
  LuQuote,
  LuTrash2,
} from 'react-icons/lu'
import Reactions from '../components/Reactions'
import ReportSheet from '../components/ReportSheet'
import { deleteConfirm, useConfirmSheet } from '../components/ConfirmSheet'
import ActionSheet from '../components/ActionSheet'
import MenuSheet from '../components/MenuSheet'
import CommentThread from '../components/comments/CommentThread'
import CommentComposer from '../components/comments/CommentComposer'
import PulsePost from '../components/home/PulsePosts'
import { showToast } from '../components/Toast'
import { supabase } from '../services/supabase'
import { shouldShowCount } from '../utils/formatSocialCount'
import { extractQuote } from '../utils/extractQuote'
import { deleteReview } from '../services/reviewService'
import { loadCommentThread } from '../services/commentThread'
import {
  homeFeedItemFromReviewRow,
  shapePulseFeedEntries,
} from '../services/communityService'
import {
  postComment,
  updateComment,
  deleteComment,
  likeComment,
  unlikeComment,
  getCommentLikeStates,
} from '../services/commentService'
import { deleteActivityEvent } from '../services/activityEventsService'
import { shareCard } from '../services/share'
import { hapticImpact, hapticSuccess } from '../utils/haptics'
import { useCachedResource } from '../hooks/useCachedResource'
import { getPulseTalk, latestTalk, pulseTalkKey, setPulseTalk } from '../services/pulseTalk'
import {
  MAX_PINS,
  getPinnedReviewIds,
  pinReview,
  unpinReview,
} from '../services/pinService'
import { useAuth } from '../contexts/AuthContext'
import { bumpCommentsCount, bumpSharesCount } from '../hooks/useUserStats'
import { APP_RESUMED_EVENT, isLongAbsence } from '../hooks/useAppResume'
import { subscribeWithRecovery } from '../services/realtimeRecovery'
import { whenKeyboardSettled } from '../services/keyboardInset'
import { scrollAboveComposer } from '../utils/scrollAboveComposer'
import { dropMention, swapMention, threadParentId } from '../utils/replyMention'
import { runAfterSlide } from '../motion/xMotion'
import { removePulseFeedItem } from '../hooks/useHomeFeed'
import { useHideNav } from '../hooks/useHideNav'
import { useComposerLift } from '../hooks/useComposerLift'
import { useAutoGrowTextarea } from '../hooks/useAutoGrowTextarea'
import { ugcErrorMessage } from '../services/moderationService'
import '../components/forms/forms.css'
import './ReviewComments.css'

// Comments already scrolled to once. Route state survives a trip to a profile
// and back; the scroll should not happen again.
const revealedIds = new Set()

// Each thread's hearts as last seen, by viewer and thread. They load after the
// comments, so a thread opened again drew every heart empty and filled them in
// halfway through the slide, pushing "Reply" along.
const likesSeen = new Map()

/* ============================================================
   Helpers
   ============================================================ */

function displayNameFor(user) {
  if (!user) return 'Anonymous'
  return user.display_name || user.username || 'Anonymous'
}

/* ── Spoiler parsing ────────────────────────────────────────────────── */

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
          const mm = seg.content.match(/^(@\S+)(\s[\s\S]*|$)/)
          if (mm) {
            return (
              <React.Fragment key={i}>
                <span className="cm__mention">{mm[1]}</span>
                {mm[2]}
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

function ReviewComments() {
  const [confirm, confirmSheet] = useConfirmSheet()
  // This page also powers the Pulse-broadening activity thread at
  // /activity/:activityId/comments — same composer/thread UI, just
  // keyed to whichever target the route carries (never both). See
  // commentService.js's polymorphic review_comments contract.
  const { reviewId, activityId } = useParams()
  const targetType = reviewId ? 'review' : 'activity'
  const targetId = reviewId || activityId
  const navigate = useNavigate()
  const { user, profile } = useAuth()

  // Opened from a Pulse card: the card that was tapped and the question on its
  // reply bar come along, so the first frame here is that card, not a skeleton.
  const { state: routeState } = useLocation()
  const carried = String(routeState?.item?.id) === String(targetId) ? routeState.item : null
  const carriedRun = carried && String(routeState?.run?.items?.[0]?.id) === String(targetId) ? routeState.run : null
  // A comment written on the card itself: open on it. The question has been
  // answered, so the bar goes back to its plain wording.
  const postedId = routeState?.postedId ?? null
  const carriedPrompt = !postedId && typeof routeState?.prompt === 'string' ? routeState.prompt : null

  // This screen always has a comment composer (pinned or disabled while
  // signed out) — the bottom nav is hidden for the whole lifetime of the
  // screen, not just while the composer is focused, and restored on
  // unmount. See src/hooks/useHideNav.js.
  useHideNav()

  const threadKey = targetId ? `comments:${targetType}:${targetId}` : null
  const loadThreadResource = useCallback(
    () => loadCommentThread(targetType, targetId),
    [targetId, targetType]
  )
  const {
    data: thread,
    error: threadError,
    refresh: refreshThread,
    mutate: mutateThread,
  } = useCachedResource(threadKey, loadThreadResource, { enabled: !!targetId })
  const review = targetType === 'review' && thread && !thread.missing ? thread.header : null
  const activityItem = targetType === 'activity' && thread && !thread.missing ? thread.header : null
  const comments = thread?.comments ?? []
  const threadLoading = !!targetId && thread === undefined && !threadError
  const reviewLoading = threadLoading && !carried
  // The feed already said nobody has commented: go straight to the empty state.
  const commentsLoading = threadLoading && !(carried && !postedId && !(getPulseTalk(pulseTalkKey(carried))?.count > 0))
  const reviewMissing = !!thread?.missing || (!!threadError && thread === undefined)

  // Bumped on app resume so the realtime effect below tears down the dead
  // (post-suspend) channel and re-subscribes onto a fresh socket — same
  // pattern as UnreadMessagesContext / NotificationsContext.
  const [resumeKey, setResumeKey] = useState(0)

  // Composer state. `replyTo` holds the parent comment object (not just
  // the id) so we can prepend "@displayName " on focus AND pass the
  // parent's id to postComment without a second lookup.
  const [draft, setDraft] = useState('')
  const [composerError, setComposerError] = useState(null)
  const [replyTo, setReplyTo] = useState(null)
  // `editingComment` is the full comment object being edited via the
  // pinned composer, or null when in normal add-a-comment mode.
  const [editingComment, setEditingComment] = useState(null)
  const [posting, setPosting] = useState(false)
  const composerInputRef = useRef(null)
  // The bar lifts only while its own field is focused (see useComposerLift).
  const composerLift = useComposerLift(composerInputRef)
  const { onFocus: liftOnFocus } = composerLift
  // Auto-grow textarea — shared with List Comments / Review Detail (see
  // src/hooks/useAutoGrowTextarea.js) so the grow-then-cap behavior can
  // never drift between composers. Cap matches .composer__input's
  // max-height in styles/keyboard.css.
  useAutoGrowTextarea(composerInputRef, draft, 90)
  // Keep a ref in sync with editingComment so handleComposerFocus can
  // read the current value without being a stale closure.
  const editingCommentRef = useRef(null)
  // Read inside whenKeyboardSettled, after this setState has committed.
  // Null on a plain "add a comment" focus, which must not scroll.
  const replyToRef = useRef(null)

  // Report sheet — for individual comments, opened from the comment MenuSheet.
  const [reportTarget, setReportTarget] = useState(null)
  const [moreComment, setMoreComment] = useState(null)
  const likesKey = `${user?.id || ''}:${targetId || ''}`
  const [likeStates, setLikeStates] = useState(() => likesSeen.get(likesKey) || new Map())
  useEffect(() => {
    if (likeStates.size) likesSeen.set(likesKey, likeStates)
  }, [likesKey, likeStates])
  const likeFlightRef = useRef(new Set())
  const submitLockRef = useRef(false)

  // Screen-level report sheet — for the review/activity item itself,
  // opened from the header kebab (see `overflowItems` below). Kept
  // separate from `reportTarget` so a comment report and a
  // review/activity report can never collide on the same dialog state.
  const [screenReport, setScreenReport] = useState(null)

  // Header kebab (⋯) — restores the Share quote / Report / Pin
  // affordances the HomeReviewCard migration dropped from this screen's
  // card (see the overflowItems memo below for exactly which one shows
  // and why).
  const [overflowOpen, setOverflowOpen] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [deletingPost, setDeletingPost] = useState(false)
  const [sharingQuote, setSharingQuote] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  // Only populated for the review branch, and only once we know the
  // viewer owns this review — a visitor's own-pins list is meaningless
  // here and would just be a wasted read.
  const [pinnedReviewIds, setPinnedReviewIds] = useState(() => new Set())

  const isAuthed = !!user

  // Keep refs in sync so handleComposerFocus sees the latest value.
  useEffect(() => {
    editingCommentRef.current = editingComment
  }, [editingComment])

  useEffect(() => {
    replyToRef.current = replyTo
  }, [replyTo])

  /* ── Resume revalidation ──────────────────────────────────────
     The realtime subscription below only carries INSERTs, and it was dead
     while the app was suspended anyway — so edits, deletes, and comments
     posted in the meantime are only picked up by refetching here. The
     cache already painted the last thread; this refresh stays quiet. */
  useEffect(() => {
    // Realtime resubscribe on every return. The thread itself reloads only
    // after a long absence; refreshThread swaps through the cache.
    const onRealtime = () => setResumeKey((k) => k + 1)
    const onResume = (e) => {
      if (!isLongAbsence(e)) return
      refreshThread().catch(() => {})
    }
    window.addEventListener(APP_RESUMED_EVENT, onRealtime)
    window.addEventListener(APP_RESUMED_EVENT, onResume)
    return () => {
      window.removeEventListener(APP_RESUMED_EVENT, onRealtime)
      window.removeEventListener(APP_RESUMED_EVENT, onResume)
    }
  }, [refreshThread])

  /* ── Realtime subscription ──────────────────────────────────────
     INSERT events on review_comments, filtered by whichever target
     column this thread is keyed to, are pushed into local state so
     other users' comments appear without a refresh. We dedupe by id
     because the optimistic insert we did on our own submit may beat
     the realtime echo back. */
  useEffect(() => {
    if (!targetId) return undefined
    const filterColumn = targetType === 'review' ? 'review_id' : 'activity_event_id'

    const channel = supabase
      .channel(`review_comments:${targetType}:${targetId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'review_comments',
          filter: `${filterColumn}=eq.${targetId}`,
        },
        async (payload) => {
          const row = payload?.new
          if (!row || !row.id) return
          // The realtime payload doesn't include the joined users row,
          // so fetch the author so the avatar + name render properly.
          let userRow = null
          try {
            const { data } = await supabase
              .from('users')
              .select('username, display_name, avatar_url, plus_active')
              .eq('id', row.user_id)
              .maybeSingle()
            userRow = data || null
          } catch {
            // Soft-fail — author panel will show "Anonymous" until the
            // next full reload, which is a perfectly acceptable
            // degradation.
          }
          mutateThread((current) => {
            if (!current?.comments) return current
            if (current.comments.some((c) => c.id === row.id)) return current
            return { ...current, comments: [...current.comments, { ...row, users: userRow }] }
          })
        }
      )

    const disposeSubscribe = subscribeWithRecovery(channel)

    return () => {
      disposeSubscribe()
      supabase.removeChannel(channel)
    }
  }, [targetId, targetType, resumeKey, mutateThread])

  const postedShown = !!postedId && comments.some((c) => c.id === postedId)
  useEffect(() => {
    if (!postedShown || revealedIds.has(postedId)) return
    revealedIds.add(postedId)
    // After the slide, and only as far as it takes to see it.
    runAfterSlide(() => {
      const el = document.querySelector(`[data-comment-id="${CSS.escape(String(postedId))}"]`)
      if (el) scrollAboveComposer(el)
    })
  }, [postedShown, postedId])

  /* ── Tell the Pulse card ──────────────────────────────────────
     What this page shows is what the card shows on the way back: the count
     and the newest comment, including one just written, edited or deleted.
     A failed read arrives as an empty list, so an empty thread only counts
     once this page has shown at least one comment. */
  const hadCommentsRef = useRef(false)
  useEffect(() => {
    if (!thread || thread.missing || !targetId) return
    const rows = thread.comments || []
    if (rows.length) hadCommentsRef.current = true
    else if (!hadCommentsRef.current) return
    // Not while this page is still sliding over that card.
    const talk = { count: rows.length, latest: latestTalk(rows) }
    runAfterSlide(() => setPulseTalk([[`${targetType}:${targetId}`, talk]]))
  }, [thread, targetId, targetType])

  /* ── Threaded view model ────────────────────────────────────── */

  const commentCount = comments.length
  const commentIdsKey = comments.map((c) => c.id).filter(Boolean).join('|')

  useEffect(() => {
    const ids = commentIdsKey ? commentIdsKey.split('|') : []
    if (!ids.length) {
      // Nothing loaded yet is not the same as nothing liked.
      if (!threadLoading) setLikeStates(new Map())
      return undefined
    }
    let cancelled = false
    getCommentLikeStates(ids, user?.id || null).then((states) => {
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
  }, [commentIdsKey, user?.id, threadLoading])

  // Both thread targets render the same card component at the top —
  // reviews shape through homeFeedItemFromReviewRow, activity events
  // arrive pre-shaped from getActivityEventForCard — so the header
  // matches the card the viewer tapped in from, whichever surface that
  // was (Home pulse, Profile Reviews tab, Discover, …).
  const reviewFeedItem = useMemo(
    () =>
      homeFeedItemFromReviewRow(review, {
        commentCount,
        isOwn: !!user && review?.user_id === user.id,
      }),
    [review, commentCount, user]
  )

  // The activity item arrives pre-shaped (with its own `isOwn`) from
  // getActivityEventForCard; this just folds in the live comment count
  // the same way the render path already does below.
  const activityFeedItem = useMemo(
    () => (activityItem ? { ...activityItem, commentCount } : null),
    [activityItem, commentCount]
  )

  const headerItem =
    (targetType === 'review' ? reviewFeedItem : activityFeedItem) || (threadLoading ? carried : null)
  const pulseEntry = useMemo(() => {
    if (!headerItem) return null
    // Opened from a run: keep the run, with this post's live count on its lead.
    if (carriedRun) return { ...carriedRun, items: [headerItem, ...carriedRun.items.slice(1)] }
    return shapePulseFeedEntries([headerItem])[0] || null
  }, [headerItem, carriedRun])

  const postAuthorId = targetType === 'review'
    ? review?.user_id || null
    : activityFeedItem?.author?.id || null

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

  /* ── Header kebab (⋯) ──────────────────────────────────────────
     Restores Share quote / Report / Pin, which this screen lost when
     its review branch stopped rendering ReviewCard (variant="compact")
     in favor of the shared HomeReviewCard — see git history on this
     file for the migration. Those three affordances live in screen
     chrome now, not the card, per the locked decision: HomeReviewCard
     stays clean and identical everywhere it's used. */

  // Only the review branch ever pins — Profile's "Pinned" section is a
  // list of *reviews*, and review_pins.review_id has a NOT NULL FK to
  // reviews. Fetched once we know the viewer owns this specific review.
  useEffect(() => {
    if (targetType !== 'review' || !user || !review || review.user_id !== user.id) {
      return undefined
    }
    let cancelled = false
    getPinnedReviewIds(user.id).then((ids) => {
      if (!cancelled) setPinnedReviewIds(new Set(ids))
    })
    return () => {
      cancelled = true
    }
  }, [targetType, user, review])

  const handleShareQuote = useCallback(async () => {
    if (sharingQuote || !reviewFeedItem) return
    const quote = extractQuote(reviewFeedItem.body)
    if (!quote) {
      showToast('No quotable text in this review', 'error')
      return
    }
    setSharingQuote(true)
    showToast('Building share card\u2026', 'info', null, null, 'share')
    try {
      await shareCard({
        variant: 'quotable-review',
        data: {
          quote,
          game: {
            title: reviewFeedItem.game?.title || '',
            coverUrl: reviewFeedItem.game?.image || null,
          },
          rating: reviewFeedItem.rating,
          username: reviewFeedItem.author?.username || reviewFeedItem.author?.displayName || '',
        },
        target: { type: 'review', id: reviewFeedItem.id },
        title: `Review of ${reviewFeedItem.game?.title || 'a game'} on Checkpoint`,
      })
      bumpSharesCount(1)
    } catch (err) {
      console.error('[ReviewComments] shareQuote error:', err)
      showToast("Couldn't create the share card", 'error', null, null, null, { sub: 'Try again' })
    } finally {
      setSharingQuote(false)
    }
  }, [sharingQuote, reviewFeedItem])

  // Mirrors Profile.jsx's handlePinReview/handleUnpinReview (optimistic
  // toggle + rollback + the same PINS_FULL messaging) against the same
  // pinService this screen doesn't otherwise touch — Profile's versions
  // are local closures over its own `pinnedRows` list state and can't be
  // imported directly.
  const handleTogglePin = useCallback(async () => {
    if (!user || targetType !== 'review' || !targetId) return
    const currentlyPinned = pinnedReviewIds.has(targetId)

    if (currentlyPinned) {
      setPinnedReviewIds((prev) => {
        const next = new Set(prev)
        next.delete(targetId)
        return next
      })
      try {
        await unpinReview(targetId)
        showToast('Removed from pinned', 'success', null, null, 'pin-off')
      } catch (err) {
        console.error('[ReviewComments] unpinReview failed:', err)
        setPinnedReviewIds((prev) => new Set(prev).add(targetId))
        showToast("Couldn't unpin that review", 'error', null, null, null, { sub: 'Try again' })
      }
      return
    }

    if (pinnedReviewIds.size >= MAX_PINS) {
      showToast(`You can only pin ${MAX_PINS} reviews`, 'error', null, null, null, { sub: 'Unpin one first' })
      return
    }
    setPinnedReviewIds((prev) => new Set(prev).add(targetId))
    try {
      await pinReview({ reviewId: targetId })
      showToast('Pinned to profile', 'success', null, null, 'pin', { tone: 'list' })
    } catch (err) {
      console.error('[ReviewComments] pinReview failed:', err)
      setPinnedReviewIds((prev) => {
        const next = new Set(prev)
        next.delete(targetId)
        return next
      })
      if (err?.code === 'PINS_FULL') {
        showToast(`You can only pin ${MAX_PINS} reviews`, 'error', null, null, null, { sub: 'Unpin one first' })
      } else {
        showToast("Couldn't pin that review", 'error', null, null, null, { sub: 'Try again' })
      }
    }
  }, [user, targetType, targetId, pinnedReviewIds])

  const handleDeletePost = useCallback(async () => {
    if (!targetId || deletingPost) return
    setDeletingPost(true)
    try {
      if (targetType === 'review') {
        await deleteReview(targetId)
      } else {
        await deleteActivityEvent(targetId)
      }
      removePulseFeedItem(user?.id, targetId)
      hapticImpact('Medium')
      showToast(targetType === 'review' ? 'Review deleted' : 'Removed from the pulse', 'success', null, null, 'trash')
      navigate('/')
    } catch (err) {
      console.error('[ReviewComments] delete post failed:', err)
      showToast("Couldn't delete this post", 'error', null, null, null, { sub: err?.message || 'Try again' })
      setDeletingPost(false)
    }
  }, [targetId, targetType, deletingPost, user?.id, navigate])

  /**
   * Context-appropriate action set for the header kebab. The kebab is
   * always rendered on BOTH route branches once the target has loaded —
   * both are UGC surfaces (App Store Guideline 1.2), so the overflow
   * must be reachable consistently rather than only showing up when a
   * "report" action happens to apply:
   *   - Review branch, not own: Share quote + Report review.
   *   - Review branch, own: Share quote + Pin/Unpin (never Report — you
   *     can't report yourself; matches ReviewCard's old kebab).
   *   - Activity branch, not own: Share + Report user. Share quote and
   *     Pin never applied here even before the migration (the activity
   *     branch has always rendered HomeReviewCard, never ReviewCard —
   *     see git blame), and the `reports` table's content_type CHECK
   *     constraint has no 'activity' value, so there is no content_id
   *     we can attach a review/activity-scoped report to. Reporting the
   *     author's profile is the closest *existing*, already-wired report
   *     path (ReportSheet + submitReport already support
   *     contentType="profile" — see Profile.jsx) that still makes
   *     reporting reachable on this UGC surface without inventing new
   *     backend support.
   *   - Activity branch, own: used to return [] and hide the kebab
   *     entirely (nothing to report on your own content) — that's what
   *     made the header inconsistent between the two branches. Now
   *     falls back to Share so the kebab is never empty here either.
   */
  const overflowItems = useMemo(() => {
    if (targetType === 'review') {
      if (!reviewFeedItem) return []
      const items = [
        {
          label: sharingQuote ? 'Creating card\u2026' : 'Share quote',
          icon: <LuQuote size={18} aria-hidden="true" />,
          tone: 'cobalt',
          disabled: sharingQuote,
          onClick: handleShareQuote,
        },
      ]
      if (reviewFeedItem.isOwn) {
        const isPinned = pinnedReviewIds.has(targetId)
        items.push({
          label: isPinned ? 'Unpin from profile' : 'Pin to profile',
          icon: isPinned ? (
            <LuPinOff size={18} aria-hidden="true" />
          ) : (
            <LuPin size={18} aria-hidden="true" />
          ),
          tone: 'cobalt',
          onClick: handleTogglePin,
        })
        items.push({
          label: 'Delete',
          icon: <LuTrash2 size={18} aria-hidden="true" />,
          destructive: true,
          onClick: () => setConfirmDeleteOpen(true),
        })
      } else {
        items.push({
          label: 'Report review',
          icon: <LuFlag size={18} aria-hidden="true" />,
          tone: 'neutral',
          onClick: () => setScreenReport({ contentType: 'review', contentId: targetId }),
        })
      }
      return items
    }

    // Activity branch
    if (!activityFeedItem) return []
    // No Share row here. Activity events have no landing page (shared links
    // cover reviews, lists, questions and profiles only), and the old
    // origin-based thread link was dead inside the native app.
    const items = []
    if (activityFeedItem.isOwn) {
      items.push({
        label: 'Delete',
        icon: <LuTrash2 size={18} aria-hidden="true" />,
        destructive: true,
        onClick: () => setConfirmDeleteOpen(true),
      })
    } else if (activityFeedItem.author?.id) {
      items.push({
        label: 'Report user',
        icon: <LuFlag size={18} aria-hidden="true" />,
        tone: 'neutral',
        onClick: () =>
          setScreenReport({ contentType: 'profile', contentId: activityFeedItem.author.id }),
      })
    }
    return items
  }, [
    targetType,
    reviewFeedItem,
    activityFeedItem,
    pinnedReviewIds,
    targetId,
    sharingQuote,
    handleShareQuote,
    handleTogglePin,
  ])

  /* ── Composer ───────────────────────────────────────────────── */

  const focusComposer = useCallback(() => {
    const el = composerInputRef.current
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

  const handleReplyClick = useCallback(
    (parent) => {
      // Exit edit mode if the user switches to a reply instead.
      editingCommentRef.current = null
      const fromName = replyToRef.current ? displayNameFor(replyToRef.current.users) : null
      replyToRef.current = parent
      setEditingComment(null)
      setReplyTo(parent)
      const name = displayNameFor(parent.users)
      setDraft((prev) => swapMention(prev, fromName, name))
      window.requestAnimationFrame(focusComposer)
    },
    [focusComposer]
  )

  const handleCancelReply = useCallback(() => {
    const name = replyToRef.current ? displayNameFor(replyToRef.current.users) : null
    replyToRef.current = null
    setReplyTo(null)
    setDraft((prev) => dropMention(prev, name))
  }, [])

  // Plain focus scrolls nothing: the comments are already on screen, and
  // aligning a bottom sentinel with scrollIntoView jumps the page up under
  // the keyboard. Reply and edit, once the keyboard has settled, bring that
  // one comment up so it sits just above the bar.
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

  // Enter edit mode: pre-fill the pinned composer and focus it.
  const handleEditStart = useCallback(
    (comment) => {
      replyToRef.current = null
      editingCommentRef.current = comment
      setReplyTo(null)
      setEditingComment(comment)
      setDraft(comment.body)
      window.requestAnimationFrame(focusComposer)
    },
    [focusComposer]
  )

  // Exit edit mode without saving.
  const handleCancelEdit = useCallback(() => {
    editingCommentRef.current = null
    setEditingComment(null)
    setDraft('')
    setComposerError(null)
  }, [])

  const handleSubmit = async (e) => {
    e?.preventDefault?.()
    if (!isAuthed) {
      showToast('Sign in to leave a comment', 'error')
      return
    }
    const trimmed = draft.trim()
    if (!trimmed) return
    if (posting || submitLockRef.current) return
    setComposerError(null)

    // ── Edit mode: update the existing comment in place ──────────
    if (editingComment) {
      if (trimmed === editingComment.body) {
        // No change — just exit edit mode.
        setEditingComment(null)
        setDraft('')
        return
      }
      submitLockRef.current = true
      setPosting(true)
      try {
        await updateComment(editingComment.id, trimmed)
        setEditingComment(null)
        setDraft('')
      } catch (err) {
        console.error('[ReviewComments] updateComment failed:', err)
        const blocked = ugcErrorMessage(err)
        if (blocked) setComposerError(blocked)
        else showToast("Couldn't update your comment", 'error', null, null, null, { sub: err?.message || 'Try again' })
      } finally {
        submitLockRef.current = false
        setPosting(false)
      }
      return
    }

    // ── Normal mode: post a new comment ──────────────────────────
    submitLockRef.current = true
    setPosting(true)
    try {
      const created = await postComment({
        reviewId: targetType === 'review' ? targetId : null,
        activityEventId: targetType === 'activity' ? targetId : null,
        body: trimmed,
        parentCommentId: threadParentId(replyTo),
      })
      hapticSuccess()
      setDraft('')
      replyToRef.current = null
      setReplyTo(null)
      const createdId = created?.id
      if (createdId) {
        // The new comment is drawn once the keyboard is down.
        whenKeyboardSettled(() => {
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              const el = document.querySelector(`[data-comment-id="${CSS.escape(String(createdId))}"]`)
              if (el) scrollAboveComposer(el)
            })
          })
        })
      }
      // Increment local Conversationalist badge counter on successful post.
      bumpCommentsCount(1)
    } catch (err) {
      console.error('[ReviewComments] postComment failed:', err)
      const blocked = ugcErrorMessage(err)
      if (blocked) setComposerError(blocked)
      else showToast("Couldn't post your comment", 'error', null, null, null, { sub: err?.message || 'Try again' })
    } finally {
      submitLockRef.current = false
      setPosting(false)
    }
  }

  const handleReport = useCallback((comment) => {
    setReportTarget(comment)
  }, [])

  const handleLike = useCallback(async (comment) => {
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
      console.error('[ReviewComments] comment like failed:', err)
    } finally {
      likeFlightRef.current.delete(commentId)
    }
  }, [likeStates])

  const openCommentProfile = useCallback((comment) => {
    const username = comment?.users?.username || ''
    const id = comment?.user_id || comment?.users?.id || ''
    if (username) navigate(`/user/${encodeURIComponent(username)}`)
    else if (id) navigate(`/user/id/${encodeURIComponent(id)}`)
  }, [navigate])

  const handleDelete = useCallback(async (comment) => {
    // The app's own ConfirmSheet, not the grey iOS system alert.
    if (!(await confirm(deleteConfirm('comment')))) return
    // Optimistic removal — drop the comment and any of its replies
    // (one level only).
    const removeIds = new Set([comment.id])
    for (const c of comments) {
      if (c.parent_comment_id === comment.id) removeIds.add(c.id)
    }
    const prevThread = thread
    mutateThread((current) => {
      if (!current?.comments) return current
      return { ...current, comments: current.comments.filter((c) => !removeIds.has(c.id)) }
    })
    try {
      await deleteComment(comment.id)
    } catch (err) {
      console.error('[ReviewComments] deleteComment failed:', err)
      if (prevThread) mutateThread(prevThread)
      showToast("Couldn't delete your comment", 'error', null, null, null, { sub: err?.message || 'Try again' })
    }
  }, [comments, thread, mutateThread, confirm])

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
          () => showToast("Couldn't copy", 'error')
        )
      },
    })
    return items
  }, [moreComment, user, capabilities.edit, capabilities.report, handleEditStart, handleDelete, handleReport])

  /* ── Render ─────────────────────────────────────────────────── */

  return (
    <div className="rc-page">
      <header className="rc-header">
        <button
          type="button"
          className="rc-back"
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
        <div className="rc-header__titles">
          <h1 className="rc-title">Comments</h1>
          <span className="rc-count" aria-live="polite">
            {commentsLoading ? '' : shouldShowCount(commentCount) ? commentCount : ''}
          </span>
        </div>
        {overflowItems.length > 0 ? (
          <button
            type="button"
            className="rc-header__kebab"
            onClick={() => setOverflowOpen(true)}
            aria-label="More options"
          >
            <LuEllipsis size={20} aria-hidden="true" />
          </button>
        ) : (
          <span className="rc-header__spacer" aria-hidden="true" />
        )}
      </header>

      <div className="rc-scroll">
        <div className="rc-review-wrap">
          {reviewLoading ? (
            <div className="rc-review-skel" aria-hidden="true">
              <div className="skeleton rc-review-skel__cover" />
              <div className="rc-review-skel__lines">
                <div className="skeleton rc-review-skel__line" style={{ width: '60%' }} />
                <div className="skeleton rc-review-skel__line" style={{ width: '90%' }} />
                <div className="skeleton rc-review-skel__line" style={{ width: '80%' }} />
              </div>
            </div>
          ) : pulseEntry ? (
            <PulsePost
              entry={pulseEntry}
              static
              onComment={focusComposer}
            />
          ) : (
            <div className="rc-review-missing">
              {targetType === 'review'
                ? 'This review is no longer available.'
                : 'This activity is no longer available.'}
            </div>
          )}
        </div>

        <CommentThread
          comments={comments}
          authorId={postAuthorId}
          viewerId={user?.id || null}
          likeStates={likeStates}
          capabilities={capabilities}
          loading={commentsLoading}
          onLike={handleLike}
          onReply={handleReplyClick}
          onMore={setMoreComment}
          onProfile={openCommentProfile}
          renderBody={(comment) => <CommentBody text={comment.body} />}
          renderReactions={(comment) => (
            <Reactions targetType="comment" targetId={comment.id} />
          )}
        />
      </div>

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

      <ActionSheet
        isOpen={overflowOpen}
        onClose={() => setOverflowOpen(false)}
        items={overflowItems}
      />

      <ActionSheet
        isOpen={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        title="This cannot be undone"
        items={[
          {
            label: deletingPost
              ? 'Deleting…'
              : targetType === 'review'
                ? 'Delete review'
                : 'Delete post',
            destructive: true,
            disabled: deletingPost,
            onClick: handleDeletePost,
          },
        ]}
      />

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

      <ReportSheet
        isOpen={!!screenReport}
        onClose={() => setScreenReport(null)}
        contentType={screenReport?.contentType}
        contentId={screenReport?.contentId}
      />

      <CommentComposer
        liftActive={composerLift.active}
        inputRef={composerInputRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onSubmit={handleSubmit}
        onFocus={handleComposerFocus}
        onBlur={composerLift.onBlur}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') handleSubmit(e)
        }}
        placeholder={isAuthed ? carriedPrompt || 'Add a comment…' : 'Sign in to leave a comment'}
        disabled={!isAuthed}
        posting={posting}
        editing={!!editingComment}
        replyName={replyTo && !editingComment ? displayNameFor(replyTo.users) : null}
        onCancelReply={handleCancelReply}
        onCancelEdit={handleCancelEdit}
        error={composerError}
        viewer={viewer}
      />

      {confirmSheet}
    </div>
  )
}

export default ReviewComments
