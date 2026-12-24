import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { ChevronRight, FileText } from 'lucide-react'
import {
  LuArrowUp,
  LuBan,
  LuCheck,
  LuChevronLeft,
  LuEllipsis,
  LuFlag,
  LuHeart,
  LuMessageCircle,
  LuPencil,
  LuShare2,
  LuTrash2,
  LuX,
} from 'react-icons/lu'
import Avatar from '../components/Avatar'
import EmptyState from '../components/EmptyState'
import InlineErrorBanner from '../components/InlineErrorBanner'
import KeyboardAwareView from '../components/KeyboardAwareView'
import MenuSheet from '../components/MenuSheet'
import ReportSheet from '../components/ReportSheet'
import ShareMenu from '../components/ShareMenu'
import SpoilerOverlay from '../components/SpoilerOverlay'
import PostComposer from '../components/composer/PostComposer'
import PostPoll, { toastPostWriteError } from '../components/posts/PostPoll'
import { deleteConfirm, discardConfirm, useConfirmSheet } from '../components/ConfirmSheet'
import { showToast } from '../components/Toast'
import { useAuth } from '../contexts/AuthContext'
import { useAutoGrowTextarea } from '../hooks/useAutoGrowTextarea'
import { useComposerLift } from '../hooks/useComposerLift'
import { useHideNav } from '../hooks/useHideNav'
import { removePulseFeedItem } from '../hooks/useHomeFeed'
import { useLongPressMenu } from '../hooks/useLongPressMenu'
import { bumpSharesCount } from '../hooks/useUserStats'
import { BLOCK_CHANGED_EVENT, blockUser } from '../services/blockService'
import { whenKeyboardSettled } from '../services/keyboardInset'
import { setPulseTalk } from '../services/pulseTalk'
import { talkPreview } from '../utils/pulsePrompt'
import { runAfterSlide } from '../motion/xMotion'
import { scrollAboveComposer } from '../utils/scrollAboveComposer'
import {
  CONTENT_BLOCKED_MESSAGE,
  accountSuspendedMessage,
} from '../services/moderationService'
import {
  POSTS_UPDATED_EVENT,
  addReply,
  deletePost,
  deleteReply,
  editReply,
  getPost,
  getPostState,
  seedPostStates,
  setPostLiked,
  setPostState,
  subscribePostStates,
} from '../services/postService'
import { formatActivityDate } from '../utils/formatActivityDate'
import { getGameNavStub } from '../utils/gameNavStub'
import { hapticImpact, hapticSuccess } from '../utils/haptics'
import { useOnline } from './qa/useOnline'
import '../components/forms/forms.css'
import './PostDetail.css'

const REPLY_MAX = 2000

const REPLY_FAILED = ["Couldn't send your reply", 'Try again']
const REPLY_EDIT_FAILED = ["Couldn't save your reply", 'Try again']

/** "2h ago", "3d ago"; an older date stays "Aug 7". */
function agoLabel(iso) {
  const when = formatActivityDate(iso)
  return /^\d+[mhd]$/.test(when) ? `${when} ago` : when
}

/** Paragraphs split on blank lines. Plain text: links are not turned into links. */
function paragraphsOf(text) {
  return String(text || '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
}

function authorName(author) {
  if (!author) return '[deleted user]'
  return author.displayName || author.username || 'Player'
}

function openProfile(navigate, author) {
  if (!author) return
  if (author.username) navigate(`/user/${encodeURIComponent(author.username)}`)
  else if (author.id) navigate(`/user/id/${encodeURIComponent(author.id)}`)
}

/** Glass circle: the 44px button is the tap area, the 40px disc is what you see. */
function GlassButton({ label, onClick, children }) {
  return (
    <button type="button" className="pd-glass" onClick={onClick} aria-label={label}>
      <span className="pd-glass__disc">{children}</span>
    </button>
  )
}

function HeroSkeleton() {
  return (
    <div className="pd-hero__skel" aria-hidden="true">
      <span className="skeleton pd-skel pd-skel--chip" />
      <span className="skeleton pd-skel pd-skel--title" />
      <span className="skeleton pd-skel pd-skel--title pd-skel--short" />
      <span className="pd-hero__skel-by">
        <span className="skeleton pd-skel pd-skel--avatar" />
        <span className="pd-hero__skel-lines">
          <span className="skeleton pd-skel pd-skel--line" />
          <span className="skeleton pd-skel pd-skel--line pd-skel--short" />
        </span>
      </span>
    </div>
  )
}

function BodySkeleton() {
  return (
    <div className="pd-body-skel" aria-hidden="true">
      <span className="skeleton pd-skel pd-skel--gcard" />
      <span className="skeleton pd-skel pd-skel--line" />
      <span className="skeleton pd-skel pd-skel--line" />
      <span className="skeleton pd-skel pd-skel--line pd-skel--short" />
    </div>
  )
}

function ReplyRow({ reply, onReply, onMore, bindPress, navigate }) {
  const name = authorName(reply.author)
  const mention = reply.replyTo ? reply.replyTo.username || reply.replyTo.displayName : null
  const canReply = !reply.isOwn && !!reply.author?.id

  return (
    <article className="pd-rep" data-reply-id={reply.id}>
      <button
        type="button"
        className="pd-rep__avatar"
        onClick={() => openProfile(navigate, reply.author)}
        disabled={!reply.author}
        aria-label={reply.author ? `View ${name}'s profile` : undefined}
      >
        <Avatar user={reply.author} name={name} size="sm" ring={!!reply.author} />
      </button>

      <div className="pd-rep__main">
        <button
          type="button"
          className="pd-rep__name"
          onClick={() => openProfile(navigate, reply.author)}
          disabled={!reply.author}
        >
          {name}
        </button>
        <div className="pd-rep__text" {...bindPress(reply)}>
          <p className="pd-rep__p">
            {mention ? <span className="pd-rep__mention">@{mention} </span> : null}
            {reply.body}
          </p>
        </div>
        <div className="pd-rep__meta">
          <span>
            {formatActivityDate(reply.createdAt)}
            {reply.editedAt ? ' \u00b7 edited' : ''}
          </span>
          {canReply ? (
            <>
              <span aria-hidden="true">{'\u00b7'}</span>
              <button type="button" className="pd-rep__reply" onClick={() => onReply(reply)}>
                Reply
              </button>
            </>
          ) : null}
        </div>
      </div>

      <button
        type="button"
        className="pd-rep__more"
        onClick={() => onMore(reply)}
        aria-label="Reply options"
      >
        <LuEllipsis size={18} aria-hidden="true" />
      </button>
    </article>
  )
}

// Replies already scrolled to once (route state survives going away and back).
const revealedIds = new Set()

export default function PostDetail() {
  const { id: postId } = useParams()
  const navigate = useNavigate()
  const { user, profile } = useAuth()
  const online = useOnline()
  const [confirm, confirmSheet] = useConfirmSheet()

  // The bar owns the bottom of the screen for the whole life of the page.
  useHideNav()

  /* ── Load ──────────────────────────────────────────────────── */

  // Opened from a Pulse card: the post it already had is the first frame here.
  // Not when the card only held the start of a long one; that would grow.
  const { state: routeState } = useLocation()
  // A reply written on the card itself comes with the thread it landed in.
  const postedId = routeState?.postedId ?? null
  const carriedReplies = Array.isArray(routeState?.replies) ? routeState.replies : null
  const carriedPrompt = !postedId && typeof routeState?.prompt === 'string' ? routeState.prompt : null
  const carriedRef = useRef(null)
  const carriedPost = routeState?.post
  carriedRef.current =
    carriedPost && String(carriedPost.id) === String(postId) && carriedPost.bodyLength <= (carriedPost.body || '').length
      ? carriedPost
      : null
  const firstView = () =>
    carriedRef.current
      ? { status: 'ready', post: carriedRef.current, replies: carriedReplies || [], code: null }
      : { status: 'loading', post: null, replies: [], code: null }

  // status: 'loading' | 'ready' | 'missing' | 'error'
  const [view, setView] = useState(firstView)
  const reqRef = useRef(0)
  const repliesReadRef = useRef(!!carriedReplies)
  // A deleted post is on its way out: nothing reloads it into "isn't available".
  const leavingRef = useRef(false)

  const load = useCallback(
    async ({ quiet = false } = {}) => {
      if (!postId) return
      const token = reqRef.current + 1
      reqRef.current = token
      if (!quiet) setView((v) => (v.status === 'ready' ? v : { ...v, status: 'loading', code: null }))
      try {
        const data = await getPost(postId)
        if (token !== reqRef.current || leavingRef.current) return
        if (!data?.post || data.post.removed) {
          setView({ status: 'missing', post: null, replies: [], code: null })
          return
        }
        // A fresh read: the feed card shows this vote and heart on the way back.
        // Held until the page has finished sliding in when there is already a
        // post on screen; applied at once when there is only a skeleton.
        runAfterSlide(
          () => {
            if (token !== reqRef.current || leavingRef.current) return
            seedPostStates([data.post])
            setView({ status: 'ready', post: data.post, replies: data.replies, code: null })
            repliesReadRef.current = true
          },
          { placeholder: !carriedRef.current }
        )
      } catch (err) {
        if (token !== reqRef.current || leavingRef.current) return
        // A quiet reload that fails keeps what is on screen.
        if (quiet) return
        setView((v) => ({ ...v, status: 'error', code: err?.code || 'unknown' }))
      }
    },
    [postId]
  )

  useEffect(() => {
    leavingRef.current = false
    repliesReadRef.current = !!(carriedRef.current && carriedReplies)
    setView(firstView())
    load({ quiet: !!carriedRef.current })
    return () => {
      reqRef.current += 1
    }
  }, [load])

  // After an edit, a block, and when the connection comes back.
  useEffect(() => {
    const reload = () => load({ quiet: true })
    window.addEventListener(POSTS_UPDATED_EVENT, reload)
    window.addEventListener(BLOCK_CHANGED_EVENT, reload)
    return () => {
      window.removeEventListener(POSTS_UPDATED_EVENT, reload)
      window.removeEventListener(BLOCK_CHANGED_EVENT, reload)
    }
  }, [load])

  const wasOnline = useRef(online)
  useEffect(() => {
    if (online && !wasOnline.current && view.status === 'error') load()
    wasOnline.current = online
  }, [online, view.status, load])

  const { status, post, replies } = view

  // The Pulse card shows the newest reply: tell it what this page has, once the
  // replies have really been read (a carried post starts with none).
  useEffect(() => {
    if (!postId || !repliesReadRef.current) return
    const newest = [...replies].reverse().find((r) => r.author && talkPreview(r.body))
    const latest = newest
      ? {
          id: newest.id,
          userId: newest.author.id,
          name: newest.author.displayName || newest.author.username || 'Player',
          avatarUrl: newest.author.avatarUrl,
          text: talkPreview(newest.body),
        }
      : null
    runAfterSlide(() => setPulseTalk([[`post:${postId}`, { count: replies.length, latest }]]))
  }, [replies, postId])

  // The poll, heart and reply count live in postService's shared state, so
  // the feed card and this page can never disagree.
  const live = useSyncExternalStore(subscribePostStates, () => getPostState(postId))
  const poll = post ? ('poll' in live ? live.poll : post.poll) : null
  const liked = post ? ('liked' in live ? live.liked : post.liked) : false
  const likeCount = post ? ('likeCount' in live ? live.likeCount : post.likeCount) : 0
  const replyCount = post ? ('replyCount' in live ? live.replyCount : post.replyCount) : 0

  /* ── Leaving ───────────────────────────────────────────────── */

  const [draft, setDraft] = useState('')
  const [composerError, setComposerError] = useState(null)
  const [replyTo, setReplyTo] = useState(null)
  const [editingReply, setEditingReply] = useState(null)
  const [posting, setPosting] = useState(false)
  const postingRef = useRef(false)
  const composerInputRef = useRef(null)
  // Read inside whenKeyboardSettled. A plain focus leaves both null and
  // does not scroll — scrollIntoView on a bottom sentinel jumped the page.
  const replyToRef = useRef(null)
  const editingReplyRef = useRef(null)
  const composerLift = useComposerLift(composerInputRef)
  const { onFocus: liftOnFocus } = composerLift
  useAutoGrowTextarea(composerInputRef, draft, 90)

  // Back goes back. A cold start (a shared link) has nothing behind it: Home.
  const leave = useCallback(() => {
    if (window.history.length > 1) navigate(-1)
    else navigate('/home')
  }, [navigate])

  const goBack = useCallback(async () => {
    if (draft.trim() && !(await confirm(discardConfirm('reply')))) return
    leave()
  }, [draft, confirm, leave])

  /* ── Heart ─────────────────────────────────────────────────── */

  const likingRef = useRef(false)
  const onHeart = async () => {
    if (!post || likingRef.current) return
    likingRef.current = true
    if (!liked) hapticImpact('Light')
    const result = await setPostLiked(
      { id: post.id, liked, likeCount },
      !liked,
      (next) => setPostState(post.id, next)
    )
    likingRef.current = false
    if (result.error) {
      toastPostWriteError(result.error.code, [
        liked ? "Couldn't unreact" : "Couldn't react",
        'Try again',
      ])
    }
  }

  /* ── Composer ──────────────────────────────────────────────── */

  useEffect(() => {
    replyToRef.current = replyTo
  }, [replyTo])

  useEffect(() => {
    editingReplyRef.current = editingReply
  }, [editingReply])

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
      // Not every field type takes a selection.
    }
  }, [])

  const handleComposerFocus = useCallback(() => {
    liftOnFocus()
    whenKeyboardSettled(() => {
      const editing = editingReplyRef.current
      const reply = replyToRef.current
      const id = editing?.id || reply?.replyId
      if (!id) return
      const el = document.querySelector(`[data-reply-id="${CSS.escape(String(id))}"]`)
      if (el) scrollAboveComposer(el)
    })
  }, [liftOnFocus])

  const onReplyTo = useCallback(
    (reply) => {
      if (!reply?.author?.id) return
      editingReplyRef.current = null
      replyToRef.current = {
        replyId: reply.id,
        userId: reply.author.id,
        name: authorName(reply.author),
        author: reply.author,
      }
      setEditingReply(null)
      setComposerError(null)
      setReplyTo(replyToRef.current)
      window.requestAnimationFrame(focusComposer)
    },
    [focusComposer]
  )

  const onEditReply = useCallback(
    (reply) => {
      replyToRef.current = null
      editingReplyRef.current = reply
      setReplyTo(null)
      setComposerError(null)
      setEditingReply(reply)
      setDraft(reply.body)
      window.requestAnimationFrame(focusComposer)
    },
    [focusComposer]
  )

  const cancelChip = () => {
    if (editingReply) setDraft('')
    editingReplyRef.current = null
    replyToRef.current = null
    setEditingReply(null)
    setReplyTo(null)
    setComposerError(null)
  }

  // The reply that was just sent: scrolled to once it has rendered.
  const [scrollToId, setScrollToId] = useState(null)
  const postedShown = !!postedId && replies.some((reply) => reply.id === postedId)
  useEffect(() => {
    if (!postedShown || revealedIds.has(postedId)) return
    revealedIds.add(postedId)
    runAfterSlide(() => setScrollToId(postedId))
  }, [postedShown, postedId])
  useEffect(() => {
    if (!scrollToId) return undefined
    const frame = window.requestAnimationFrame(() => {
      const el = document.querySelector(`[data-reply-id="${CSS.escape(scrollToId)}"]`)
      if (el) scrollAboveComposer(el)
      setScrollToId(null)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [scrollToId])

  const showReplyError = (code) => {
    if (code === 'content_blocked') setComposerError(CONTENT_BLOCKED_MESSAGE)
    else if (code === 'account_suspended') setComposerError(accountSuspendedMessage())
    else if (code === 'limit_reached') {
      showToast("You've reached today's reply limit", 'error', null, null, null, {
        sub: 'You can reply again tomorrow',
      })
    } else {
      toastPostWriteError(code, editingReply ? REPLY_EDIT_FAILED : REPLY_FAILED)
      // The post (or the person replied to) may be gone: read it again.
      if (code === 'invalid' || code === 'not_visible') load({ quiet: true })
    }
  }

  const handleSubmit = async (e) => {
    e?.preventDefault?.()
    const text = draft.trim()
    // The ref, not `posting`: a second tap can land before React re-renders.
    if (!text || !post || postingRef.current) return
    postingRef.current = true
    setPosting(true)
    setComposerError(null)

    try {
      if (editingReply) {
        if (text === editingReply.body) {
          setEditingReply(null)
          setDraft('')
          return
        }
        const result = await editReply(editingReply.id, text)
        if (result.error) {
          showReplyError(result.error.code)
          return
        }
        const { id, body, editedAt } = result.data
        setView((v) => ({
          ...v,
          replies: v.replies.map((r) => (r.id === id ? { ...r, body, editedAt } : r)),
        }))
        hapticSuccess()
        setEditingReply(null)
        setDraft('')
        return
      }

      const result = await addReply({
        postId: post.id,
        body: text,
        replyToUserId: replyTo?.userId || null,
      })
      if (result.error) {
        showReplyError(result.error.code)
        return
      }

      const mine = {
        id: result.data.id,
        body: text,
        createdAt: result.data.createdAt,
        editedAt: null,
        isOwn: true,
        author: {
          id: user?.id ?? null,
          username: profile?.username ?? null,
          displayName: profile?.displayName ?? profile?.display_name ?? null,
          avatarUrl: profile?.avatarUrl ?? profile?.avatar_url ?? null,
          level: null,
        },
        replyTo: replyTo?.author ?? null,
      }
      setView((v) =>
        v.replies.some((r) => r.id === mine.id) ? v : { ...v, replies: [...v.replies, mine] }
      )
      setPostState(post.id, { replyCount: replyCount + 1 })
      hapticSuccess()
      setDraft('')
      replyToRef.current = null
      setReplyTo(null)
      setScrollToId(mine.id)
    } finally {
      postingRef.current = false
      setPosting(false)
    }
  }

  /* ── Menus ─────────────────────────────────────────────────── */

  const [menu, setMenu] = useState(null) // { kind: 'post' } | { kind: 'reply', reply }
  const [report, setReport] = useState(null) // { type: 'post' | 'post_reply', id }
  const [shareOpen, setShareOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)

  const { bind: bindPress } = useLongPressMenu({
    onOpen: (reply) => setMenu({ kind: 'reply', reply }),
  })

  const onDeletePost = async () => {
    if (!post) return
    if (!(await confirm(deleteConfirm('post')))) return
    const result = await deletePost(post.id)
    if (result.error) {
      toastPostWriteError(result.error.code, ["Couldn't delete your post", 'Try again'])
      return
    }
    leavingRef.current = true
    removePulseFeedItem(user?.id, post.id)
    hapticImpact('Medium')
    showToast('Post deleted', 'success', null, null, 'trash')
    leave()
  }

  const onDeleteReply = async (reply) => {
    if (!reply || !(await confirm(deleteConfirm('reply')))) return
    const before = view
    const beforeCount = replyCount
    // Gone at once; back if the delete fails.
    setView((v) => ({ ...v, replies: v.replies.filter((r) => r.id !== reply.id) }))
    setPostState(postId, { replyCount: Math.max(0, replyCount - 1) })
    if (editingReply?.id === reply.id) cancelChip()
    const result = await deleteReply(reply.id)
    if (result.error) {
      setView(before)
      setPostState(postId, { replyCount: beforeCount })
      toastPostWriteError(result.error.code, ["Couldn't delete your reply", 'Try again'])
      return
    }
    hapticImpact('Medium')
    showToast('Reply deleted', 'success', null, null, 'trash')
  }

  const onBlockAuthor = async () => {
    const author = post?.author
    if (!author?.id) return
    const name = authorName(author)
    const ok = await confirm({
      title: `Block ${name}?`,
      message: "They won't see your posts, and you won't see theirs.",
      confirmLabel: 'Block',
      cancelLabel: 'Cancel',
      destructive: true,
    })
    if (!ok) return
    try {
      await blockUser(author.id)
      hapticImpact('Medium')
      showToast('User blocked', 'success', null, null, 'ban', { sub: name })
      // BLOCK_CHANGED_EVENT reloads the post: it is no longer visible.
      load({ quiet: true })
    } catch (err) {
      console.error('[post] block failed:', err)
      showToast("Couldn't block them", 'error', null, null, null, { sub: 'Try again' })
    }
  }

  const postItems = (() => {
    if (!post) return []
    if (post.isOwn) {
      return [
        {
          label: 'Edit post',
          icon: <LuPencil size={18} />,
          onClick: () => setEditOpen(true),
        },
        { divider: true },
        {
          label: 'Delete post',
          icon: <LuTrash2 size={18} />,
          destructive: true,
          onClick: () => onDeletePost(),
        },
      ]
    }
    return [
      {
        label: 'Report post',
        icon: <LuFlag size={18} />,
        destructive: true,
        onClick: () => setReport({ type: 'post', id: post.id }),
      },
      ...(post.author?.id
        ? [
            {
              label: `Block ${authorName(post.author)}`,
              icon: <LuBan size={18} />,
              destructive: true,
              onClick: () => onBlockAuthor(),
            },
          ]
        : []),
    ]
  })()

  const menuReply = menu?.kind === 'reply' ? menu.reply : null
  const replyItems = menuReply
    ? menuReply.isOwn
      ? [
          {
            label: 'Edit',
            icon: <LuPencil size={18} />,
            onClick: () => onEditReply(menuReply),
          },
          { divider: true },
          {
            label: 'Delete',
            icon: <LuTrash2 size={18} />,
            destructive: true,
            onClick: () => onDeleteReply(menuReply),
          },
        ]
      : [
          {
            label: 'Report reply',
            icon: <LuFlag size={18} />,
            destructive: true,
            onClick: () => setReport({ type: 'post_reply', id: menuReply.id }),
          },
        ]
    : []

  /* ── Share ─────────────────────────────────────────────────── */

  const onShare = () => {
    if (!post) return
    setShareOpen(true)
    bumpSharesCount(1)
  }

  const handle = post?.author?.username
  const gameTitle = post?.gameTitle || null
  const shareSubtitle = post
    ? [gameTitle ? `Post about ${gameTitle}` : 'Post', handle ? `by @${handle}` : '']
        .filter(Boolean)
        .join(' \u00b7 ')
    : ''
  const shareAttachment = post
    ? {
        type: 'post',
        id: post.id,
        title: post.title,
        cover_url: post.coverUrl || null,
        subtitle: gameTitle,
        url_path: `/post/${post.id}`,
      }
    : null

  /* ── Render ────────────────────────────────────────────────── */

  const openGame = () => {
    if (post?.igdbGameId == null) return
    navigate(`/game/${post.igdbGameId}`, {
      state: getGameNavStub({ title: post.gameTitle, image: post.coverUrl }),
    })
  }

  if (status === 'missing') {
    return (
      <div className="pd-page pd-page--empty">
        <div className="pd-bar pd-bar--plain">
          <GlassButton label="Go back" onClick={leave}>
            <LuChevronLeft size={22} aria-hidden="true" />
          </GlassButton>
        </div>
        <EmptyState
          icon={FileText}
          title="This post isn't available"
          cta="Back"
          onCta={leave}
          ctaVariant="secondary"
        />
      </div>
    )
  }

  const ready = status === 'ready' && !!post
  const hasText = ready && post.body.trim().length > 0
  const blurred = ready && post.isSpoiler && !post.isOwn && hasText
  const paragraphs = hasText ? paragraphsOf(post.body) : []
  const text = paragraphs.length ? (
    <div className="pd-text">
      {paragraphs.map((p, i) => (
        <p key={i} className="pd-text__p">
          {p}
        </p>
      ))}
    </div>
  ) : null

  const errorMessage =
    view.code === 'offline'
      ? "You're offline. Check your connection and try again."
      : "Couldn't load this post."

  return (
    <div className="pd-page" aria-busy={status === 'loading' || undefined}>
      <header className="pd-hero">
        {ready && gameTitle && post.coverUrl ? (
          <div
            className="pd-hero__bg"
            style={{ backgroundImage: `url("${post.coverUrl}")` }}
            aria-hidden="true"
          />
        ) : null}

        <div className="pd-bar">
          <GlassButton label="Go back" onClick={goBack}>
            <LuChevronLeft size={22} aria-hidden="true" />
          </GlassButton>
          {ready ? (
            <GlassButton label="More options" onClick={() => setMenu({ kind: 'post' })}>
              <LuEllipsis size={20} aria-hidden="true" />
            </GlassButton>
          ) : null}
        </div>

        {ready ? (
          <div className="pd-arrive">
            <span className="pd-chip">
              <FileText size={13} strokeWidth={2} aria-hidden="true" />
              Post
            </span>
            <h1 className="pd-title">{post.title}</h1>
            <div className="pd-by">
              <button
                type="button"
                className="pd-by__who"
                onClick={() => openProfile(navigate, post.author)}
                disabled={!post.author}
              >
                <Avatar
                  user={post.author}
                  name={authorName(post.author)}
                  size="sm"
                  ring={!!post.author}
                />
                <span className="pd-by__text">
                  <span className="pd-by__name">{authorName(post.author)}</span>
                  <span className="pd-by__sub">
                    {[
                      agoLabel(post.createdAt),
                      `${post.readMinutes} min read`,
                      post.editedAt ? 'Edited' : '',
                    ]
                      .filter(Boolean)
                      .join(' \u00b7 ')}
                  </span>
                </span>
              </button>
            </div>
          </div>
        ) : status === 'loading' ? (
          <HeroSkeleton />
        ) : null}
      </header>

      <div className="pd-scroll">
        {status === 'error' ? (
          <div className="pd-notice">
            <InlineErrorBanner message={errorMessage} onRetry={() => load()} />
          </div>
        ) : null}

        {status === 'loading' ? <BodySkeleton /> : null}

        {ready ? (
          <div className="pd-arrive">
            {gameTitle && post.igdbGameId != null ? (
              <button type="button" className="pd-gcard" onClick={openGame}>
                {post.coverUrl ? (
                  <img className="pd-gcard__cover" src={post.coverUrl} alt="" />
                ) : (
                  <span className="pd-gcard__cover pd-gcard__cover--blank" aria-hidden="true" />
                )}
                <span className="pd-gcard__text">
                  <span className="pd-gcard__label">About</span>
                  <span className="pd-gcard__title">{gameTitle}</span>
                </span>
                <ChevronRight className="pd-gcard__chev" size={18} aria-hidden="true" />
              </button>
            ) : null}

            {text ? (
              <div className="pd-body">
                {blurred ? <SpoilerOverlay label="Show spoilers">{text}</SpoilerOverlay> : text}
              </div>
            ) : null}

            {poll ? (
              <div className="pd-poll">
                <PostPoll postId={post.id} poll={poll} isOwn={post.isOwn} />
              </div>
            ) : null}

            <div className="pd-acts">
              <button
                type="button"
                className={`pd-pill${liked ? ' pd-pill--on' : ''}`}
                aria-pressed={liked}
                aria-label={liked ? 'Remove like' : 'Like'}
                onClick={onHeart}
              >
                <span className="pd-pill__shape">
                  <LuHeart size={16} aria-hidden="true" />
                  {likeCount > 0 ? <span>{likeCount}</span> : null}
                </span>
              </button>
              <button
                type="button"
                className="pd-pill"
                aria-label="Reply"
                onClick={focusComposer}
              >
                <span className="pd-pill__shape">
                  <LuMessageCircle size={16} aria-hidden="true" />
                  {replyCount > 0 ? <span>{replyCount}</span> : null}
                </span>
              </button>
              <button type="button" className="pd-pill pd-pill--end" onClick={onShare}>
                <span className="pd-pill__shape">
                  <LuShare2 size={16} aria-hidden="true" />
                  <span>Share</span>
                </span>
              </button>
            </div>

            {replies.length > 0 ? (
              <section className="pd-replies" aria-label="Replies">
                <h2 className="pd-replies__label">
                  {replies.length} {replies.length === 1 ? 'reply' : 'replies'}
                </h2>
                {replies.map((reply) => (
                  <ReplyRow
                    key={reply.id}
                    reply={reply}
                    onReply={onReplyTo}
                    onMore={(r) => setMenu({ kind: 'reply', reply: r })}
                    bindPress={bindPress}
                    navigate={navigate}
                  />
                ))}
              </section>
            ) : null}
          </div>
        ) : null}
      </div>

      {ready ? (
        <KeyboardAwareView
          as="form"
          mode="composer"
          lift={composerLift.active}
          className="kb-composer-bar kb-composer-bar--seamless composer-bar pd-composer"
          onSubmit={handleSubmit}
        >
          {editingReply ? (
            <div className="composer__chip text-caption">
              <span className="composer__chip-text">Editing reply</span>
              <button
                type="button"
                className="composer__chip-close"
                onClick={cancelChip}
                aria-label="Cancel editing"
              >
                <LuX size={16} aria-hidden="true" />
              </button>
            </div>
          ) : replyTo ? (
            <div className="composer__chip text-caption">
              <span className="composer__chip-text">
                Replying to <strong>{replyTo.name}</strong>
              </span>
              <button
                type="button"
                className="composer__chip-close"
                onClick={cancelChip}
                aria-label="Cancel reply"
              >
                <LuX size={16} aria-hidden="true" />
              </button>
            </div>
          ) : null}
          {composerError ? (
            <p className="composer__error form-field__error" role="alert">
              {composerError}
            </p>
          ) : null}
          <div className="composer__row">
            <div className="composer__shell">
              <textarea
                ref={composerInputRef}
                className="composer__input"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={carriedPrompt || 'Add a reply'}
                rows={1}
                maxLength={REPLY_MAX}
                readOnly={posting}
                aria-label={editingReply ? 'Edit reply text' : 'Reply text'}
                onFocus={handleComposerFocus}
                onBlur={composerLift.onBlur}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') handleSubmit(e)
                }}
              />
              <button
                type="submit"
                className="composer__send"
                disabled={posting || !draft.trim()}
                aria-label={editingReply ? 'Save edit' : 'Send reply'}
              >
                {editingReply ? (
                  <LuCheck size={16} aria-hidden="true" />
                ) : (
                  <LuArrowUp size={16} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        </KeyboardAwareView>
      ) : null}

      <MenuSheet
        isOpen={menu?.kind === 'post'}
        onClose={() => setMenu(null)}
        title={post?.isOwn ? 'Your post' : `${authorName(post?.author)}'s post`}
        subtitle={post?.title}
        items={postItems}
      />
      <MenuSheet
        isOpen={!!menuReply}
        onClose={() => setMenu(null)}
        title={menuReply?.isOwn ? 'Your reply' : `${authorName(menuReply?.author)}'s reply`}
        items={replyItems}
      />
      <ReportSheet
        isOpen={!!report}
        onClose={() => setReport(null)}
        contentType={report?.type}
        contentId={report?.id}
      />
      <ShareMenu
        isOpen={shareOpen}
        onClose={() => setShareOpen(false)}
        kind="post"
        id={post?.id}
        title={post?.title}
        subtitle={shareSubtitle}
        covers={[post?.gameCoverImageId]}
        text={post ? `${post.title}, a post on Checkpoint` : undefined}
        canLink
        attachment={shareAttachment}
      />
      {editOpen && post ? <PostComposer editPost={post} onClose={() => setEditOpen(false)} /> : null}

      {confirmSheet}
    </div>
  )
}
