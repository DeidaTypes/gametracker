import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useNavigate, useParams, useLocation, useNavigationType } from 'react-router-dom'
import { LuArrowUp, LuChevronLeft, LuEllipsis, LuX } from 'react-icons/lu'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../services/supabase'
import {
  getThread,
  getReadReceipts,
  sendMessage,
  markThreadAsRead,
  getPartnerHighlights,
  MESSAGE_NOT_ACCEPTED,
  REPLY_UNAVAILABLE,
} from '../services/messageService'
import { getUserByUsername, getUserById } from '../services/userService'
import {
  loadBlockedIds,
  isMutuallyBlocked,
  blockUser,
  unblockUser,
} from '../services/blockService'
import { shouldShowCount } from '../utils/formatSocialCount'
import { APP_RESUMED_EVENT } from '../hooks/useAppResume'
import { subscribeWithRecovery } from '../services/realtimeRecovery'
import { showToast } from '../components/Toast'
import { useReactions, prefetchReactionsBatch } from '../hooks/useReactions'
import { useDmPresence } from '../hooks/useDmPresence'
import ReportSheet from '../components/ReportSheet'
import ActionSheet from '../components/ActionSheet'
import KeyboardAwareView from '../components/KeyboardAwareView'
import Avatar from '../components/Avatar'
import { useAutoGrowTextarea } from '../hooks/useAutoGrowTextarea'
import { useHideNav } from '../hooks/useHideNav'
import { useComposerLift } from '../hooks/useComposerLift'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { hapticImpact, hapticSuccess } from '../utils/haptics'
import { ugcErrorMessage } from '../services/moderationService'
import '../components/forms/forms.css'
import DmAttachmentCard from '../components/DmAttachmentCard'
import {
  attachmentKindLabel,
  normalizeAttachment,
  UNKNOWN_KIND_LABEL,
} from '../utils/dmAttachment'
import './MessagesThread.css'

/* ============================================================
   Helpers
   ============================================================ */

function bubbleTime(timestamp) {
  if (!timestamp) return ''
  const d = new Date(timestamp)
  if (Number.isNaN(d.getTime())) return ''
  const sameDay = (() => {
    const now = new Date()
    return (
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    )
  })()
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  }
  // Older than today — include the date so the bubble timestamp
  // doesn't read just "9:42 AM" with no calendar context.
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

function partnerLabel(partner) {
  if (!partner) return 'Unknown user'
  return partner.display_name || partner.username || 'Unknown user'
}

/**
 * The one line a quoted message shows: its text, or "<Kind>: <title>" when it
 * is a shared card with no text. Whitespace is collapsed so a multi-line
 * message still reads as one line.
 */
function quoteText(message) {
  const body = (message?.body || '').replace(/\s+/g, ' ').trim()
  if (body) return body
  if (!message?.attachment) return ''
  const att = normalizeAttachment(message.attachment)
  if (!att) return UNKNOWN_KIND_LABEL
  return `${attachmentKindLabel(att.type, att.provider)}: ${att.title}`
}

/**
 * Centered time line shown at a real gap: "Today 3:52 PM", "Yesterday 9:14 PM",
 * then "Jul 12, 3:52 PM" (with the year once it is not the current one).
 */
function timeLineLabel(date) {
  if (!date || Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const clock = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((startOf(now) - startOf(date)) / 86400000)
  if (diffDays === 0) return `Today ${clock}`
  if (diffDays === 1) return `Yesterday ${clock}`
  const day = date.toLocaleDateString(
    [],
    date.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' },
  )
  return `${day}, ${clock}`
}

// Messages from the same person this close together form one group.
const GROUP_WINDOW_MS = 5 * 60 * 1000
// A centered time line appears once this much time has passed (or the day changes).
const TIME_LINE_GAP_MS = 60 * 60 * 1000

// Empty-state quick replies — tapping one sends it immediately (not just a
// prefill) so starting a conversation is a single tap.
const QUICK_REPLIES = ['Hey!', 'What are you playing?']

const TYPING_IDLE_MS = 3000

// Last thread shown, so reopening paints rows on the first frame. Keyed by
// the signed-in user plus the partner, so a different account never reads
// them. There is no sign-out hook in this file's imports; the user id in
// the key is what keeps accounts apart. The route only has a username, so
// the partner row is remembered under that name in order to find the key
// before the lookup returns. Memory only — nothing is written to disk.
const threadCache = new Map()

// history entry key -> was this thread left scrolled up from its newest message
const leftScrolledUp = new Map()
const partnerCache = new Map()

function threadCacheKey(userId, partnerId) {
  return `${userId}:${partnerId}`
}

function partnerCacheKey(userId, username) {
  return `${userId}:${String(username || '').trim().toLowerCase()}`
}

function recallThread(userId, username) {
  if (!userId || !username) return null
  const partner = partnerCache.get(partnerCacheKey(userId, username))
  if (!partner?.id) return null
  const key = threadCacheKey(userId, partner.id)
  if (!threadCache.has(key)) return null
  return { partner, rows: threadCache.get(key) }
}

function rememberPartner(userId, username, partner) {
  if (!userId || !partner?.id) return
  if (username) partnerCache.set(partnerCacheKey(userId, username), partner)
  if (partner.username) partnerCache.set(partnerCacheKey(userId, partner.username), partner)
}

// Pending bubbles live only in component state. Caching them would bring a
// failed send back the next time the thread opens.
function rememberThread(userId, partnerId, rows) {
  if (!userId || !partnerId) return
  threadCache.set(
    threadCacheKey(userId, partnerId),
    rows.filter((row) => !row.__pending),
  )
}

function stableString(value) {
  if (value == null) return ''
  if (typeof value !== 'object') return String(value)
  if (Array.isArray(value)) return `[${value.map(stableString).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((key) => `${key}:${stableString(value[key])}`).join(',')}}`
}

function sameOutgoingPayload(pending, server) {
  return (
    pending.sender_id === server.sender_id &&
    (pending.recipient_id || null) === (server.recipient_id || null) &&
    (pending.body || null) === (server.body || null) &&
    (pending.reply_to_id || null) === (server.reply_to_id || null) &&
    stableString(pending.attachment) === stableString(server.attachment)
  )
}

// Server rows replace what's on screen. A bubble still waiting on its insert
// stays put, unless this fetch already contains that insert — then the
// pending copy is dropped so the same message is not drawn twice.
function mergeThreadRows(prev, fetched) {
  const fetchedIds = new Set(fetched.map((row) => row.id))
  const prevIds = new Set(prev.map((row) => row.id))
  const fresh = fetched.filter((row) => !prevIds.has(row.id))
  const consumed = new Set()
  const pending = []
  for (const row of prev) {
    if (!row.__pending || fetchedIds.has(row.id)) continue
    const match = fresh.findIndex(
      (candidate, index) => !consumed.has(index) && sameOutgoingPayload(row, candidate),
    )
    if (match === -1) pending.push(row)
    else consumed.add(match)
  }
  return [...fetched, ...pending]
}

/* ============================================================
   Page
   ============================================================ */

function MessagesThread() {
  const { username } = useParams()
  const navigate = useNavigate()
  const { user } = useAuth()
  // The thread owns the bottom of the screen: the nav pill leaves and the
  // comment bar sits flush at the bottom. See src/hooks/useHideNav.js.
  useHideNav()
  const decodedUsername = decodeURIComponent(username || '')

  /* ── Resolve username -> partner row ──────────────────────── */

  // A conversation opened before has its partner and rows already. The
  // lookup still runs, but it must not flip `resolving` back on — that
  // branch is the same grey bars as the message skeleton.
  const [partner, setPartner] = useState(
    () => recallThread(user?.id, decodedUsername)?.partner ?? null,
  )
  const [resolveError, setResolveError] = useState(false)
  const [resolving, setResolving] = useState(
    () => !recallThread(user?.id, decodedUsername),
  )

  useEffect(() => {
    let cancelled = false
    if (!decodedUsername) {
      setResolveError(true)
      setResolving(false)
      return undefined
    }
    const cachedPartner = user?.id
      ? partnerCache.get(partnerCacheKey(user.id, decodedUsername))
      : null
    const current = partnerRef.current
    const samePerson = !!current && (
      current.id === decodedUsername ||
      (current.username || '').toLowerCase() === decodedUsername.toLowerCase()
    )
    if (cachedPartner?.id) {
      setPartner(cachedPartner)
      setResolving(false)
      setResolveError(false)
    } else if (user?.id && samePerson) {
      // The lookup already resolved this route before the user id was
      // known. Remember it and keep it on screen — do not flash the skeleton.
      rememberPartner(user.id, decodedUsername, current)
      setResolving(false)
      setResolveError(false)
    } else if (!samePerson) {
      setPartner(null)
      setResolving(true)
      setResolveError(false)
    }

    // Try username first. If that returns nothing AND the param looks
    // like a UUID (inbox/compose may navigate with partner.id when the
    // partner has no username set), fall back to getUserById so those
    // deep-links don't land on "User not found".
    const UUID_RE =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    getUserByUsername(decodedUsername)
      .then(async (row) => {
        if (cancelled) return
        if (row?.id) {
          setPartner(row)
          if (user?.id) rememberPartner(user.id, decodedUsername, row)
          return
        }
        if (UUID_RE.test(decodedUsername)) {
          const byId = await getUserById(decodedUsername)
          if (cancelled) return
          if (byId?.id) {
            setPartner(byId)
            if (user?.id) rememberPartner(user.id, decodedUsername, byId)
            return
          }
        }
        setResolveError(true)
        setPartner(null)
      })
      .catch(() => {
        // A lookup that fails while we already have this partner keeps
        // the thread on screen. The skeleton is only for a first open.
        if (cancelled || cachedPartner?.id) return
        setResolveError(true)
        setPartner(null)
      })
      .finally(() => {
        if (!cancelled) setResolving(false)
      })
    return () => {
      cancelled = true
    }
  }, [decodedUsername, user?.id])

  // Prevent the user from messaging themselves — RLS would reject
  // the insert anyway, but warning early is friendlier.
  const isSelf = !!user && partner?.id === user.id

  /* ── Thread state ─────────────────────────────────────────── */

  const { state: navState, key: threadLocationKey } = useLocation()

  const [messages, setMessages] = useState(
    () => recallThread(user?.id, decodedUsername)?.rows?.slice() ?? [],
  )
  const [loading, setLoading] = useState(
    () => !recallThread(user?.id, decodedUsername),
  )
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  // Synchronous send guard. `sending` updates on the next render, so the
  // touch-up path and the form submit can both enter handleSend in one tap.
  const sendLockRef = useRef(false)
  // Pending attachment injected by DmShareSheet via navigation state.
  // Cleared after the first send attempt.
  const [pendingAttachment, setPendingAttachment] = useState(
    navState?.dmAttachment || null
  )
  const composerRef = useRef(null)
  // The bar lifts only while its own field is focused (see useComposerLift).
  const composerLift = useComposerLift(composerRef)
  const scrollRef = useRef(null)

  // Report sheet — holds the message being reported (incoming only).
  const [reportTarget, setReportTarget] = useState(null)

  // Header overflow (⋯) sheet + the block-confirm / report-profile sheets
  // it opens into.
  const [overflowOpen, setOverflowOpen] = useState(false)
  const [blockConfirmOpen, setBlockConfirmOpen] = useState(false)
  const [blockPending, setBlockPending] = useState(false)
  const [reportProfileOpen, setReportProfileOpen] = useState(false)
  const [partnerBlocked, setPartnerBlocked] = useState(false)
  const [notAccepting, setNotAccepting] = useState(false)
  const [sendError, setSendError] = useState(null)
  const [discardOpen, setDiscardOpen] = useState(false)
  // The message the next send answers (null when not replying), and the one
  // message briefly highlighted after a quote is tapped.
  const [replyTo, setReplyTo] = useState(null)
  const [highlightId, setHighlightId] = useState(null)
  const { reduced: reduceMotion } = useMotionPreference()

  useEffect(() => {
    setNotAccepting(false)
  }, [decodedUsername])

  // Empty-state identity stats ("142 games · follows you") — both parts
  // are independently optional, see getPartnerHighlights.
  const [partnerStats, setPartnerStats] = useState({ gamesCount: null, followsYou: false })

  // Whether *we* are actively composing — re-tracked onto the presence
  // channel below so the partner's client can render a typing indicator.
  const [isTyping, setIsTyping] = useState(false)
  const typingTimeoutRef = useRef(null)

  // Bumped on app resume so the realtime effect below tears down the dead
  // (post-suspend) channel and re-subscribes onto a fresh socket — same
  // pattern as UnreadMessagesContext / NotificationsContext.
  const [resumeKey, setResumeKey] = useState(0)

  const partnerId = partner?.id || null
  const currentUserId = user?.id || null
  const partnerIdRef = useRef(partnerId)
  partnerIdRef.current = partnerId
  const partnerRef = useRef(partner)
  partnerRef.current = partner

  // The route param changes before `partner` state does. Swap in that
  // conversation's cached rows during render so the first frame is the
  // thread, not the previous person and not the skeleton.
  const routeKey = `${currentUserId || ''}:${decodedUsername}`
  const appliedRouteRef = useRef(routeKey)
  const appliedNameRef = useRef(decodedUsername)
  const appliedKeyRef = useRef(
    currentUserId && partnerId ? threadCacheKey(currentUserId, partnerId) : null,
  )
  let routeAdjusted = false
  if (appliedRouteRef.current !== routeKey) {
    const nameChanged = appliedNameRef.current !== decodedUsername
    appliedRouteRef.current = routeKey
    appliedNameRef.current = decodedUsername
    // The signed-in user arriving does not change which conversation this
    // is. Wiping here would flash the skeleton over a partner we already
    // resolved. Only a different username swaps the thread.
    if (!nameChanged) {
      if (currentUserId && partnerRef.current) {
        rememberPartner(currentUserId, decodedUsername, partnerRef.current)
      }
    } else {
      routeAdjusted = true
      const recalled = recallThread(currentUserId, decodedUsername)
      if (recalled) {
        // Point the in-flight guard at the thread we're showing now, so a
        // response for the previous person cannot overwrite these rows.
        partnerRef.current = recalled.partner
        partnerIdRef.current = recalled.partner.id
        setPartner(recalled.partner)
        setMessages(recalled.rows.slice())
        setLoading(false)
        setResolving(false)
        setResolveError(false)
        appliedKeyRef.current = threadCacheKey(currentUserId, recalled.partner.id)
      } else {
        partnerRef.current = null
        partnerIdRef.current = null
        setPartner(null)
        setMessages([])
        setResolveError(false)
        setLoading(true)
        setResolving(!!decodedUsername)
        appliedKeyRef.current = null
      }
    }
  }

  // Partner id arrived (first lookup, or the signed-in user became known).
  // Paint that thread's cache before the fetch, or start empty if it has none.
  // Skipped on the render that already applied a route change: `partnerId`
  // here is still the previous person until the setState above flushes.
  const memoryKey = currentUserId && partnerId ? threadCacheKey(currentUserId, partnerId) : null
  if (!routeAdjusted && appliedKeyRef.current !== memoryKey) {
    appliedKeyRef.current = memoryKey
    if (memoryKey && threadCache.has(memoryKey)) {
      setMessages(threadCache.get(memoryKey).slice())
      setLoading(false)
    } else if (memoryKey) {
      setMessages([])
      setLoading(true)
    }
  }

  // A reply belongs to one conversation: opening another one drops it. (Leaving
  // the screen unmounts this component, which drops it too.)
  useEffect(() => {
    setReplyTo(null)
    setHighlightId(null)
  }, [partnerId])

  /* ── F1: DM-thread presence (+ typing) ────────────────────── */

  const { partnerOnline, partnerTyping } = useDmPresence(partnerId, isTyping)

  /* ── Blocked-status + empty-state identity stats ──────────── */

  useEffect(() => {
    if (!partnerId || isSelf) {
      setPartnerBlocked(false)
      return
    }
    let cancelled = false
    loadBlockedIds().then(() => {
      if (!cancelled) setPartnerBlocked(isMutuallyBlocked(partnerId))
    })
    return () => {
      cancelled = true
    }
  }, [partnerId, isSelf])

  useEffect(() => {
    if (!partnerId || isSelf) {
      setPartnerStats({ gamesCount: null, followsYou: false })
      return
    }
    let cancelled = false
    getPartnerHighlights(partnerId)
      .then((stats) => {
        if (!cancelled) setPartnerStats(stats)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [partnerId, isSelf])

  const loadThread = useCallback(async (opts) => {
    if (!partnerId || !currentUserId) return
    const requestedId = partnerId
    const key = threadCacheKey(currentUserId, partnerId)
    // A thread we have already shown refreshes behind the rows on screen.
    // Resume passes { silent: true } even for a thread that has no cache yet.
    const silent = opts?.silent === true || threadCache.has(key)
    if (!silent) setLoading(true)
    try {
      const rows = await getThread(requestedId)
      if (partnerIdRef.current !== requestedId) return
      // Seed every bubble's reactions from one batched read. Without this
      // each Bubble's useReactions fires its own pair of queries, so a
      // thread cost two round-trips per message.
      //
      // Deliberately not awaited: the prefetch marks its ids in-flight on
      // the synchronous path, which is already enough to stop the
      // about-to-mount hooks from racing it, and awaiting would hold the
      // messages off screen for a round-trip they don't depend on.
      prefetchReactionsBatch('dm_message', rows.map((r) => r.id).filter(Boolean))
      setMessages((prev) => {
        const merged = mergeThreadRows(prev, rows)
        rememberThread(currentUserId, requestedId, merged)
        return merged
      })
      setLoading(false)
    } catch (err) {
      console.error('[MessagesThread] load failed:', err)
      if (partnerIdRef.current !== requestedId) return
      // A failed refresh keeps whatever is already on screen. Only a first
      // load that never produced a row falls through to the empty state.
      if (!silent) {
        setMessages((prev) => (prev.some((row) => !row.__pending) ? prev : []))
      }
    } finally {
      if (!silent && partnerIdRef.current === requestedId) setLoading(false)
    }
  }, [partnerId, currentUserId])

  useEffect(() => {
    loadThread()
  }, [loadThread])

  // Keep the memory copy in step with sends, realtime, and read receipts.
  // Skipped while a first load is in flight, and skipped for an empty list
  // we have never successfully loaded, so a failed first fetch cannot be
  // remembered as a blank conversation.
  useEffect(() => {
    if (!currentUserId || !partnerId || loading) return
    const key = threadCacheKey(currentUserId, partnerId)
    if (messages.length === 0 && !threadCache.has(key)) return
    const belongs = messages.every(
      (row) => row.sender_id === partnerId || row.recipient_id === partnerId,
    )
    if (!belongs) return
    rememberThread(currentUserId, partnerId, messages)
  }, [currentUserId, partnerId, messages, loading])

  /* ── Mark as read on open + when new incoming arrives ─────── */

  useEffect(() => {
    if (!partnerId || !currentUserId) return
    if (isSelf) return
    // Defer to next tick so the messages render before we flip the
    // read receipt — this avoids a jank where the dot disappears
    // before the user actually sees the message that cleared it.
    const id = window.setTimeout(() => {
      markThreadAsRead(partnerId).catch((err) => {
        console.error('[MessagesThread] mark-as-read failed:', err)
      })
    }, 100)
    return () => window.clearTimeout(id)
    // We intentionally rerun this whenever the messages array
    // changes — a realtime INSERT from the partner should mark
    // itself as read immediately since the user is looking at the
    // thread right now.
  }, [partnerId, currentUserId, isSelf, messages.length])

  /* ── Refetch on iOS resume ───────────────────────────────────
     sendMessage and markThreadAsRead emit MESSAGES_CHANGED_EVENT for the
     inbox and the unread badge. This screen does not listen. A send is
     already in the list (optimistic row, then the inserted one), and a
     read does not change any bubble — Seen is refreshed by
     refreshReadState. Incoming messages arrive on the realtime channel.
     Subscribing here used to call loadThread with the Event object, which
     is not { silent: true }, so every send and every read set loading and
     replaced the thread with the skeleton. */

  useEffect(() => {
    if (!partnerId) return undefined
    // Resume also bumps resumeKey (the realtime effect below depends on
    // it) so the dead post-suspend channel is torn down and rebuilt rather
    // than left relying on a naive re-subscribe of the same instance.
    const onResume = () => {
      setResumeKey((k) => k + 1)
      loadThread({ silent: true })
    }
    window.addEventListener(APP_RESUMED_EVENT, onResume)
    return () => {
      window.removeEventListener(APP_RESUMED_EVENT, onResume)
    }
  }, [partnerId, loadThread])

  /* ── Seen: refresh read_at on our own messages ───────────────
     The thread only hears about INSERTs, so a partner opening the thread
     never reaches us as an event. read_at is therefore re-read (a small
     query, merged by id, nothing else touched) when this screen regains
     focus and when a message arrives from the partner, which also means
     they are in the app. Both are existing events; there is no polling. */

  const awaitingReadRef = useRef(false)
  awaitingReadRef.current = messages.some(
    (m) => m.sender_id === currentUserId && !m.read_at && !m.__pending
  )

  const refreshReadState = useCallback(async () => {
    if (!partnerId || !currentUserId || !awaitingReadRef.current) return
    try {
      const receipts = await getReadReceipts(partnerId)
      setMessages((prev) => {
        let changed = false
        const next = prev.map((m) => {
          if (m.sender_id !== currentUserId || m.read_at) return m
          const readAt = receipts[m.id]
          if (!readAt) return m
          changed = true
          return { ...m, read_at: readAt }
        })
        return changed ? next : prev
      })
    } catch (err) {
      console.error('[MessagesThread] read refresh failed:', err)
    }
  }, [partnerId, currentUserId])

  useEffect(() => {
    if (!partnerId) return undefined
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshReadState()
    }
    window.addEventListener('focus', refreshReadState)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', refreshReadState)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [partnerId, refreshReadState])

  /* ── Realtime subscription ────────────────────────────────── */

  useEffect(() => {
    if (!partnerId || !currentUserId) return undefined

    const channel = supabase
      .channel(`thread:${currentUserId}:${partnerId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'direct_messages',
          // postgres_changes only supports a single eq filter, so we
          // subscribe to every direct_message INSERT touching this user
          // and then narrow client-side to the (me ↔ partner) pair.
          filter: `recipient_id=eq.${currentUserId}`,
        },
        async (payload) => {
          const row = payload?.new
          if (!row) return
          if (row.sender_id !== partnerId) return
          await appendRealtimeRow(row)
          // They just sent something, so they have the thread open: this is
          // the moment their read of our messages becomes visible.
          refreshReadState()
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'direct_messages',
          filter: `sender_id=eq.${currentUserId}`,
        },
        async (payload) => {
          const row = payload?.new
          if (!row) return
          if (row.recipient_id !== partnerId) return
          await appendRealtimeRow(row)
        }
      )

    const disposeSubscribe = subscribeWithRecovery(channel)

    async function appendRealtimeRow(row) {
      // The realtime payload doesn't include the joined sender row,
      // so fetch the author so the avatar + name on incoming bubbles
      // render properly. For our own bubbles we reuse the auth user.
      let sender = null
      if (row.sender_id === currentUserId) {
        sender = {
          id: currentUserId,
          username: user?.user_metadata?.username || '',
          display_name: user?.user_metadata?.display_name || '',
          avatar_url: user?.user_metadata?.avatar_url || null,
        }
      } else {
        try {
          const { data } = await supabase
            .from('users')
            .select('id, username, display_name, avatar_url')
            .eq('id', row.sender_id)
            .maybeSingle()
          sender = data || null
        } catch {
          sender = null
        }
      }
      setMessages((prev) => {
        if (prev.some((m) => m.id === row.id)) return prev
        return [...prev, { ...row, sender }]
      })
    }

    return () => {
      disposeSubscribe()
      supabase.removeChannel(channel)
    }
    // Narrowed to currentUserId (user?.id) rather than the whole `user`
    // object — `user` gets a new reference on every auth token refresh,
    // which used to tear down and rebuild this channel on every refresh
    // even though nothing about the subscription actually needs to
    // change. appendRealtimeRow reads `user?.user_metadata` from the
    // closure captured when the effect last ran (i.e. when currentUserId
    // last changed), which is fine since display name/avatar rarely
    // change mid-thread.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partnerId, currentUserId, resumeKey, refreshReadState])

  /* ── Auto-scroll to bottom when messages append ──────────── */

  // The page's scroller is the app's `.main-content`, not .dm-thread__scroll
  // (that box grows with its content and never scrolls itself), so writing
  // scrollTop on it did nothing and a thread opened at its oldest message.
  const stickToBottom = useCallback(() => {
    const el = scrollRef.current?.closest('.main-content')
    if (el) el.scrollTop = el.scrollHeight
  }, [])

  // Coming BACK to a thread you had scrolled up in (from a shared game, say)
  // keeps the spot the app restores. Every other open, and every new message,
  // lands on the newest.
  //
  // "POP" alone does not mean "came back": the router also reports POP for
  // the app's first load, so a thread opened from a notification, or restored
  // when iOS reloads the app, was treated as a return, skipped the jump, and
  // sat at its oldest message (measured on device: nav=POP, scrollTop 0 for
  // the whole open). So a return only counts when this exact history entry
  // was seen before in this session AND was left scrolled up.
  const navigationType = useNavigationType()
  const keepRestoredSpotRef = useRef(
    navigationType === 'POP' && leftScrolledUp.get(threadLocationKey) === true
  )

  useLayoutEffect(() => {
    if (keepRestoredSpotRef.current) {
      if (messages.length > 0) keepRestoredSpotRef.current = false
      return undefined
    }
    stickToBottom()
    // On a push the app resets the scroller to the top in its own layout
    // effect, which runs after this one. Both of these still run before the
    // first paint, so the thread is never drawn at the top.
    queueMicrotask(stickToBottom)
    const frame = requestAnimationFrame(stickToBottom)
    return () => cancelAnimationFrame(frame)
  }, [messages.length, notAccepting, stickToBottom])

  // Until the first touch, the thread holds the newest message through
  // anything that changes its height or moves the scroller after that first
  // write: rows that arrive late, a card that finishes loading, the page
  // slide ending. One write on open is not enough if any of those land later.
  const hasMessages = messages.length > 0
  useEffect(() => {
    if (keepRestoredSpotRef.current) return undefined
    const box = scrollRef.current
    const el = box?.closest('.main-content')
    if (!box || !el) return undefined
    let holding = true
    const release = () => { holding = false }
    const hold = () => { if (holding) stickToBottom() }
    el.addEventListener('touchstart', release, { passive: true })
    el.addEventListener('wheel', release, { passive: true })
    // Remember whether this visit was left scrolled up (see above).
    const note = () => {
      // The app resets the scroller as this page leaves; that is not the user.
      if (!box.isConnected || box.closest('.route-layer--exiting')) return
      const up = el.scrollHeight - el.scrollTop - el.clientHeight > 120
      leftScrolledUp.set(threadLocationKey, up)
      if (leftScrolledUp.size > 40) leftScrolledUp.delete(leftScrolledUp.keys().next().value)
    }
    el.addEventListener('scroll', note, { passive: true })
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(hold) : null
    observer?.observe(box)
    const timers = [120, 300, 600, 1000].map((ms) => window.setTimeout(hold, ms))
    return () => {
      holding = false
      el.removeEventListener('touchstart', release)
      el.removeEventListener('wheel', release)
      el.removeEventListener('scroll', note)
      observer?.disconnect()
      timers.forEach((t) => window.clearTimeout(t))
    }
  }, [partnerId, stickToBottom, threadLocationKey, hasMessages])

  // The keyboard adds its height under the page over its slide. If the thread
  // was at the newest message, keep it there while that space opens, so the
  // last bubble rides up with the field instead of ending behind the keyboard.
  useEffect(() => {
    if (!composerLift.active) return undefined
    const el = scrollRef.current?.closest('.main-content')
    if (!el) return undefined
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    if (!nearBottom) return undefined
    const until = performance.now() + 500
    let frame = 0
    const tick = () => {
      stickToBottom()
      if (performance.now() < until) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [composerLift.active, stickToBottom])

  useAutoGrowTextarea(composerRef, draft, 90)

  /* ── Typing indicator — broadcast onto the presence channel ──
     Flips `isTyping` true as soon as the composer has content, and
     back to false after a few seconds of inactivity, on send, or on
     unmount. useDmPresence re-tracks this without rejoining. ─── */

  const stopTyping = useCallback(() => {
    if (typingTimeoutRef.current) {
      window.clearTimeout(typingTimeoutRef.current)
      typingTimeoutRef.current = null
    }
    setIsTyping(false)
  }, [])

  const handleDraftChange = useCallback((value) => {
    setDraft(value)
    if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current)
    if (value.trim()) {
      setIsTyping(true)
      typingTimeoutRef.current = window.setTimeout(stopTyping, TYPING_IDLE_MS)
    } else {
      setIsTyping(false)
    }
  }, [stopTyping])

  useEffect(() => stopTyping, [stopTyping])

  /* ── Send ─────────────────────────────────────────────────── */

  const handleSend = useCallback(
    async (e, overrideText) => {
      e?.preventDefault?.()
      if (sendLockRef.current || sending) return
      if (!partnerId || partnerBlocked) return
      const trimmed = (overrideText ?? draft).trim()
      const attachment = overrideText ? null : pendingAttachment || null
      const replyTarget = overrideText ? null : replyTo
      if (!trimmed && !attachment) return
      if (isSelf) {
        showToast("You can't message yourself", 'error')
        return
      }
      sendLockRef.current = true
      stopTyping()
      setSending(true)
      setSendError(null)
      // Optimistic — append a temp row so the bubble shows up the
      // instant the user taps Send. Replaced with the real row once
      // sendMessage resolves; rolled back on failure.
      const tempId = `temp-${Date.now()}-${Math.random()}`
      const optimistic = {
        id: tempId,
        sender_id: currentUserId,
        recipient_id: partnerId,
        body: trimmed || null,
        attachment,
        read_at: null,
        created_at: new Date().toISOString(),
        reply_to_id: replyTarget?.id || null,
        sender: {
          id: currentUserId,
          username: '',
          display_name: '',
          avatar_url: null,
        },
        __pending: true,
      }
      setMessages((prev) => [...prev, optimistic])
      setDraft('')
      setPendingAttachment(null)
      if (replyTarget) setReplyTo(null)
      try {
        const inserted = await sendMessage({
          recipientId: partnerId,
          body: trimmed || undefined,
          attachment,
          replyToId: replyTarget?.id || null,
        })
        hapticSuccess()
        setNotAccepting(false)
        setMessages((prev) => {
          // Replace the optimistic row with the server one. If the
          // realtime echo beat us here, just drop the temp.
          const withoutTemp = prev.filter((m) => m.id !== tempId)
          if (withoutTemp.some((m) => m.id === inserted.id)) {
            return withoutTemp
          }
          return [...withoutTemp, inserted]
        })
      } catch (err) {
        console.error('[MessagesThread] sendMessage failed:', err)
        setMessages((prev) => prev.filter((m) => m.id !== tempId))
        setDraft(trimmed)
        setPendingAttachment(attachment)
        // The reply comes back too, unless the message it answered is gone:
        // then the typed text stays and the link is dropped.
        if (replyTarget && err?.code !== REPLY_UNAVAILABLE) {
          setReplyTo((cur) => cur ?? replyTarget)
        }
        if (err?.code === MESSAGE_NOT_ACCEPTED) {
          setNotAccepting(true)
          return
        }
        const blocked = ugcErrorMessage(err)
        if (blocked) {
          setSendError(blocked)
          return
        }
        showToast("Couldn't send your message", 'error', null, null, null, {
          sub: err?.message || 'Try again',
        })
      } finally {
        sendLockRef.current = false
        setSending(false)
      }
    },
    [partnerId, sending, partnerBlocked, draft, pendingAttachment, replyTo, isSelf, currentUserId, stopTyping]
  )

  /* ── Reply ────────────────────────────────────────────────── */

  // "Reply" in a message's press-and-hold menu: sets the chip above the field
  // and focuses it. Nothing is sent.
  const handleReply = useCallback((message) => {
    if (!message || message.__pending) return
    setReplyTo(message)
    composerRef.current?.focus()
  }, [])

  // Tapping a quote: scroll to the original if it is loaded and flash it.
  // Never navigates; a quote whose original is not on screen does nothing.
  const highlightFrameRef = useRef(null)
  useEffect(() => () => window.cancelAnimationFrame(highlightFrameRef.current), [])

  const handleJumpToQuote = useCallback(
    (id) => {
      const root = scrollRef.current
      if (!root || !id) return
      const target = Array.from(root.querySelectorAll('[data-message-id]')).find(
        (el) => el.getAttribute('data-message-id') === id
      )
      if (!target) return
      target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' })
      if (reduceMotion) return
      // Restart the flash if the same message is tapped twice.
      setHighlightId(null)
      window.cancelAnimationFrame(highlightFrameRef.current)
      highlightFrameRef.current = window.requestAnimationFrame(() => setHighlightId(id))
    },
    [reduceMotion]
  )

  /* ── Header click → partner profile ───────────────────────── */

  const openPartnerProfile = useCallback(() => {
    if (!partner) return
    const handle = partner.username || ''
    if (handle) navigate(`/user/${encodeURIComponent(handle)}`)
  }, [partner, navigate])

  /* ── Header overflow actions ──────────────────────────────── */

  const handleToggleBlock = useCallback(async () => {
    if (!partnerId || blockPending) return
    setBlockPending(true)
    try {
      if (partnerBlocked) {
        await unblockUser(partnerId)
        setPartnerBlocked(false)
        showToast('User unblocked', 'success', null, null, 'user-plus')
      } else {
        await blockUser(partnerId)
        hapticImpact('Medium')
        setPartnerBlocked(true)
        showToast('User blocked', 'success', null, null, 'ban')
        navigate(-1)
      }
    } catch (err) {
      console.error('[MessagesThread] toggle block failed:', err)
      showToast("Couldn't update block status", 'error', null, null, null, { sub: err?.message || 'Try again' })
    } finally {
      setBlockPending(false)
    }
  }, [partnerId, partnerBlocked, blockPending, navigate])

  /* ── Render ───────────────────────────────────────────────── */

  // Grey bars only when this thread has never been shown and there is
  // nothing to paint. A refetch, including a failed one, must not take
  // their place once rows (or a known-empty thread) are in memory.
  const threadKey = currentUserId && partnerId ? threadCacheKey(currentUserId, partnerId) : null
  const threadWarmed = !!(threadKey && threadCache.has(threadKey))
  const showSkeleton = !threadWarmed && messages.length === 0 && (resolving || loading)

  const headerLabel = partner ? partnerLabel(partner) : decodedUsername || 'Messages'
  const partnerAvatar = partner?.avatar_url || null
  const sendDisabled =
    (!draft.trim() && !pendingAttachment) || sending || isSelf || !partnerId || partnerBlocked

  // "Active now" is a real presence signal (Realtime channel); there is no
  // persisted last-seen timestamp anywhere in the schema, so we never
  // fabricate an "Active 2h ago" — the presence line is simply omitted
  // when the partner isn't currently online.
  const presenceLabel = partnerOnline ? 'Active now' : null

  // "142 games · follows you" — each half independently omitted when
  // that data isn't available (see getPartnerHighlights).
  const statLine = useMemo(() => {
    const parts = []
    if (partnerStats.gamesCount != null) {
      parts.push(`${partnerStats.gamesCount} game${partnerStats.gamesCount === 1 ? '' : 's'}`)
    }
    if (partnerStats.followsYou) parts.push('follows you')
    return parts.length ? parts.join(' · ') : null
  }, [partnerStats])

  // Turn the flat message list into render items: a centered time line at
  // every real gap, and for each message where it sits in its group. Computed
  // once per messages-array change rather than on every render.
  //   - A message continues the previous group when it has the same sender,
  //     arrives within GROUP_WINDOW_MS of it, and no time line sits between.
  //   - A time line precedes the first message, and any message more than
  //     TIME_LINE_GAP_MS after the previous one or on a different day.
  const threadItems = useMemo(() => {
    const meta = messages.map((m, i) => {
      const t = new Date(m.created_at).getTime()
      const prev = i > 0 ? messages[i - 1] : null
      const prevT = prev ? new Date(prev.created_at).getTime() : NaN
      const bothValid = Number.isFinite(t) && Number.isFinite(prevT)
      const showTimeLine =
        !prev ||
        (bothValid &&
          (t - prevT > TIME_LINE_GAP_MS ||
            new Date(t).toDateString() !== new Date(prevT).toDateString()))
      const continuesPrev =
        !!prev &&
        !showTimeLine &&
        prev.sender_id === m.sender_id &&
        (!bothValid || t - prevT <= GROUP_WINDOW_MS)
      return { showTimeLine, continuesPrev }
    })

    const items = []
    messages.forEach((m, i) => {
      const { showTimeLine, continuesPrev } = meta[i]
      const continuesNext = i + 1 < messages.length && meta[i + 1].continuesPrev
      if (showTimeLine) {
        const label = timeLineLabel(new Date(m.created_at))
        if (label) items.push({ kind: 'time', key: `time-${m.id}`, label })
      }
      let position = 'single'
      if (continuesPrev && continuesNext) position = 'mid'
      else if (continuesPrev) position = 'last'
      else if (continuesNext) position = 'first'
      items.push({
        kind: 'message',
        key: m.id,
        message: m,
        position,
        continuesPrev,
        // A time line directly above removes the group gap (it has its own margin).
        afterTime: showTimeLine && items[items.length - 1]?.kind === 'time',
        // One avatar per turn, beside the last bubble of the group.
        showAvatar: !continuesNext,
        isLast: i === messages.length - 1,
      })
    })
    return items
  }, [messages])

  // The quote a reply shows. The original is read from the messages already
  // loaded (so it is current and needs no query), falling back to the row the
  // thread read embedded. Neither means it is gone or removed.
  const messagesById = useMemo(() => {
    const map = new Map()
    for (const m of messages) if (m.id) map.set(m.id, m)
    return map
  }, [messages])

  const quoteFor = (message) => {
    if (!message.reply_to_id) return null
    const loaded = messagesById.get(message.reply_to_id)
    const original = loaded || message.reply_to
    if (!original) return { unavailable: true }
    return {
      id: original.id,
      name: original.sender_id === currentUserId ? 'You' : headerLabel,
      text: quoteText(original),
      jumpable: !!loaded,
    }
  }

  const requestLeave = () => {
    if (draft.trim() || pendingAttachment) {
      setDiscardOpen(true)
      return
    }
    navigate(-1)
  }

  return (
    <div className="dm-thread">
      <header className="dm-thread__header">
        <button
          type="button"
          className="dm-thread__back"
          onClick={requestLeave}
          aria-label="Go back"
        >
          <LuChevronLeft size={22} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="dm-thread__partner"
          onClick={openPartnerProfile}
          aria-label={`Open ${headerLabel}'s profile`}
        >
          <div className="dm-thread__avatar-wrap">
            <Avatar
              avatarUrl={partnerAvatar}
              name={headerLabel}
              seed={partner?.id}
              userId={partner?.id}
              size="sm"
              className="dm-thread__avatar"
            />
            {partnerOnline && (
              <span className="dm-thread__online-dot" aria-label="Online" />
            )}
          </div>
          <div className="dm-thread__partner-info">
            <span className="dm-thread__partner-name">{headerLabel}</span>
            <span className="dm-thread__presence-line">
              {presenceLabel || '\u00a0'}
            </span>
          </div>
        </button>
        <button
          type="button"
          className="dm-thread__overflow"
          onClick={() => setOverflowOpen(true)}
          aria-label="More options"
          disabled={!partner || isSelf}
        >
          <LuEllipsis size={20} aria-hidden="true" />
        </button>
      </header>

      <div className="dm-thread__scroll" ref={scrollRef}>
        {resolveError ? (
          <div className="dm-thread__empty">
            <p className="dm-thread__empty-h2">User not found</p>
            <p className="dm-thread__empty-sub">
              We couldn&rsquo;t find <strong>@{decodedUsername}</strong>.
            </p>
          </div>
        ) : isSelf ? (
          <div className="dm-thread__empty">
            <p className="dm-thread__empty-h2">That&rsquo;s you</p>
            <p className="dm-thread__empty-sub">
              You can&rsquo;t message yourself.
            </p>
          </div>
        ) : partnerBlocked ? (
          <div className="dm-thread__empty">
            <p className="dm-thread__empty-h2">You can&rsquo;t message this user</p>
            <p className="dm-thread__empty-sub">
              This conversation isn&rsquo;t available.
            </p>
          </div>
        ) : showSkeleton ? (
          <div className="dm-thread__loading" aria-hidden="true">
            <span className="skeleton dm-thread__loading-bubble dm-thread__loading-bubble--in" />
            <span className="skeleton dm-thread__loading-bubble dm-thread__loading-bubble--out" />
            <span className="skeleton dm-thread__loading-bubble dm-thread__loading-bubble--in" />
          </div>
        ) : messages.length === 0 ? (
          <div className="dm-empty">
            <Avatar
              avatarUrl={partnerAvatar}
              name={headerLabel}
              seed={partner?.id}
              userId={partner?.id}
              size="xl"
              className="dm-empty__avatar"
            />
            <h2 className="dm-empty__name">{headerLabel}</h2>
            <p className="dm-empty__stats">{statLine || '\u00a0'}</p>
            <p className="dm-empty__starter">
              This is the start of your conversation with {headerLabel}.
            </p>
            {notAccepting && (
              <p className="dm-thread__privacy-note text-caption" role="status">
                {headerLabel} isn&apos;t accepting messages right now.
              </p>
            )}
            <div className="dm-empty__chips" role="group" aria-label="Quick replies">
              {QUICK_REPLIES.map((reply) => (
                <button
                  key={reply}
                  type="button"
                  className="dm-empty__chip"
                  onClick={() => handleSend(null, reply)}
                  disabled={sending}
                >
                  {reply}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ul className="dm-thread__list" role="list">
            {threadItems.map((item) =>
              item.kind === 'time' ? (
                <li key={item.key} className="dm-time-line" role="presentation">
                  <span>{item.label}</span>
                </li>
              ) : (
                <React.Fragment key={item.key}>
                  <Bubble
                    message={item.message}
                    isOutgoing={item.message.sender_id === currentUserId}
                    position={item.position}
                    continuesPrev={item.continuesPrev}
                    afterTime={item.afterTime}
                    showAvatar={item.showAvatar}
                    partner={partner}
                    partnerName={headerLabel}
                    onReport={item.message.sender_id !== currentUserId ? setReportTarget : undefined}
                    onReply={handleReply}
                    quote={quoteFor(item.message)}
                    onJumpToQuote={handleJumpToQuote}
                    highlighted={highlightId === item.message.id}
                    onHighlightEnd={() => setHighlightId(null)}
                  />
                  {item.isLast && (
                    <li
                      className={`dm-last-time dm-last-time--${
                        item.message.sender_id === currentUserId ? 'out' : 'in'
                      }`}
                    >
                      {/* Once the other person has read your last message,
                          "Seen" takes the place of its time. */}
                      {item.message.sender_id === currentUserId &&
                      item.message.read_at &&
                      !item.message.__pending
                        ? 'Seen'
                        : bubbleTime(item.message.created_at)}
                    </li>
                  )}
                </React.Fragment>
              )
            )}
            {notAccepting && (
              <li className="dm-thread__privacy-note text-caption" role="status">
                {headerLabel} isn&apos;t accepting messages right now.
              </li>
            )}
            {partnerTyping && (
              <li
                className="dm-bubble-row dm-bubble-row--in"
                aria-live="polite"
                aria-label={`${headerLabel} is typing`}
              >
                <span className="dm-bubble-row__avatar" aria-hidden="true" />
                <div className="dm-bubble-row__inner">
                  <div className="dm-bubble dm-bubble--in dm-bubble--typing">
                    <span className="dm-typing-dot" />
                    <span className="dm-typing-dot" />
                    <span className="dm-typing-dot" />
                  </div>
                </div>
              </li>
            )}
          </ul>
        )}
      </div>

      <ReportSheet
        isOpen={!!reportTarget}
        onClose={() => setReportTarget(null)}
        contentType="message"
        contentId={reportTarget?.id}
      />

      <ReportSheet
        isOpen={reportProfileOpen}
        onClose={() => setReportProfileOpen(false)}
        contentType="profile"
        contentId={partnerId}
      />

      <ActionSheet
        isOpen={overflowOpen}
        onClose={() => setOverflowOpen(false)}
        items={[
          { label: 'View profile', onClick: openPartnerProfile },
          {
            label: partnerBlocked ? `Unblock ${headerLabel}` : `Block ${headerLabel}`,
            destructive: !partnerBlocked,
            onClick: () => (partnerBlocked ? handleToggleBlock() : setBlockConfirmOpen(true)),
          },
          { label: 'Report', onClick: () => setReportProfileOpen(true) },
        ]}
      />

      <ActionSheet
        isOpen={blockConfirmOpen}
        onClose={() => setBlockConfirmOpen(false)}
        title={`Block ${headerLabel}? They won't be able to see your profile, message you, or interact with your content.`}
        items={[
          {
            label: blockPending ? 'Blocking…' : `Block ${headerLabel}`,
            destructive: true,
            disabled: blockPending,
            onClick: handleToggleBlock,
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

      <KeyboardAwareView
        as="form"
        mode="composer"
        lift={composerLift.active}
        className="kb-composer-bar kb-composer-bar--seamless composer-bar dm-thread__composer"
        onSubmit={handleSend}
      >
        {replyTo && (
          <div className="dm-composer-reply">
            <span className="dm-composer-reply__bar" aria-hidden="true" />
            <div className="dm-composer-reply__text">
              <span className="dm-composer-reply__who">
                Replying to {replyTo.sender_id === currentUserId ? 'yourself' : headerLabel}
              </span>
              <span className="dm-composer-reply__quote">{quoteText(replyTo)}</span>
            </div>
            <button
              type="button"
              className="composer__chip-close"
              onClick={() => setReplyTo(null)}
              aria-label="Cancel reply"
            >
              <LuX size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {pendingAttachment && (
          <div className="dm-composer-attachment text-caption">
            {pendingAttachment.cover_url && (
              <img
                src={pendingAttachment.cover_url}
                alt=""
                className="dm-composer-attachment__thumb"
              />
            )}
            <div className="dm-composer-attachment__text">
              <span className="dm-composer-attachment__type">
                {pendingAttachment.type}
              </span>
              <span className="dm-composer-attachment__title">
                {pendingAttachment.title}
              </span>
            </div>
            <button
              type="button"
              className="composer__chip-close"
              onClick={() => setPendingAttachment(null)}
              aria-label="Remove attachment"
            >
              <LuX size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {sendError && (
          <p className="composer__error form-field__error" role="alert">{sendError}</p>
        )}
        <div className="composer__row">
          <div className="composer__shell">
            <textarea
              ref={composerRef}
              className="composer__input"
              value={draft}
              onChange={(e) => handleDraftChange(e.target.value)}
              placeholder={
                isSelf
                  ? "You can't message yourself"
                  : partnerBlocked
                  ? "You can't message this user"
                  : pendingAttachment
                  ? 'Add a caption (optional)'
                  : 'Message'
              }
              rows={1}
              maxLength={4000}
              disabled={isSelf || !partnerId || partnerBlocked}
              aria-label="Message body"
              onFocus={composerLift.onFocus}
              onBlur={composerLift.onBlur}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  handleSend(e)
                }
              }}
            />
            <button
              type="submit"
              className={`composer__send${sending ? ' composer__send--busy' : ''}`}
              disabled={sendDisabled}
              aria-label={sending ? 'Sending message' : 'Send message'}
              // A tap focuses this button and blurs the textarea, which is what
              // drops the keyboard. preventDefault on pointerdown/mousedown
              // cancels that focus move, so the field never blurs. If a
              // canceled touch also swallows the click, finger-up still
              // sends. The lock in handleSend collapses the two into one.
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => e.preventDefault()}
              onPointerUp={(e) => {
                if (e.pointerType === 'mouse') return
                handleSend(e)
              }}
            >
              {sending ? (
                <span className="dm-thread__send-spinner" aria-hidden="true" />
              ) : (
                <LuArrowUp size={16} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </KeyboardAwareView>
    </div>
  )
}

/* ============================================================
   Single bubble
   ============================================================ */

/**
 * The small quote at the top of a reply: who said it and one line of what
 * they said. When the original is gone or removed it reads "Message
 * unavailable". Tapping it scrolls to the original (only offered when the
 * original is loaded) and never navigates.
 */
function ReplyQuote({ quote, onJump, standalone = false }) {
  const cls = `dm-quote${standalone ? ' dm-quote--standalone' : ''}`
  if (quote.unavailable) {
    return (
      <div className={`${cls} dm-quote--gone`}>
        <span className="dm-quote__text">Message unavailable</span>
      </div>
    )
  }
  const inner = (
    <>
      <span className="dm-quote__name">{quote.name}</span>
      <span className="dm-quote__text">{quote.text}</span>
    </>
  )
  if (!quote.jumpable) return <div className={cls}>{inner}</div>
  return (
    <button
      type="button"
      className={`${cls} dm-quote--tap`}
      onClick={(e) => {
        e.stopPropagation()
        onJump?.(quote.id)
      }}
      aria-label={`Go to the message from ${quote.name}: ${quote.text}`}
    >
      {inner}
    </button>
  )
}

const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥']

function Bubble({
  message,
  isOutgoing,
  position,
  continuesPrev,
  afterTime,
  showAvatar,
  partner,
  partnerName,
  onReport,
  onReply,
  quote,
  onJumpToQuote,
  highlighted,
  onHighlightEnd,
}) {
  const isPending = !!message.__pending
  // Reactions — skipped for optimistic/pending bubbles that have no
  // server-side id yet. useReactions handles null gracefully.
  const messageId = isPending ? null : message.id
  const { reactions, toggle } = useReactions('dm_message', messageId)

  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const pressTimerRef = useRef(null)
  const pressOriginRef = useRef(null)
  // True from the moment a press-and-hold opens the menu until the click the
  // finger-lift produces has been swallowed (so holding a shared card does not
  // also open it).
  const heldRef = useRef(false)
  const lastTouchRef = useRef(0)
  const bubbleRef = useRef(null)

  // Close context menu on outside click/touch.
  useEffect(() => {
    if (!contextMenuOpen) return undefined
    function handleOutside(e) {
      if (bubbleRef.current && !bubbleRef.current.contains(e.target)) {
        setContextMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('touchstart', handleOutside)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('touchstart', handleOutside)
    }
  }, [contextMenuOpen])

  // Press-and-hold (500ms) opens the context menu for any non-pending
  // message. It is cancelled by lifting the finger (a quick tap), by moving
  // more than 8px, and by any scroll, so scrolling the thread never opens it.
  const cancelPress = useCallback(() => {
    if (pressTimerRef.current) {
      window.clearTimeout(pressTimerRef.current)
      pressTimerRef.current = null
    }
    pressOriginRef.current = null
    window.removeEventListener('scroll', cancelPress, true)
  }, [])

  useEffect(() => cancelPress, [cancelPress])

  const startPress = (e) => {
    if (isPending) return
    const isTouch = e.type === 'touchstart'
    if (isTouch) {
      lastTouchRef.current = Date.now()
    } else {
      // A finger also produces emulated mouse events after the touch ends;
      // only a real mouse press (primary button) counts here.
      if (e.button !== 0 || Date.now() - lastTouchRef.current < 800) return
    }
    const point = isTouch ? e.touches[0] : e
    heldRef.current = false
    cancelPress()
    pressOriginRef.current = { x: point.clientX, y: point.clientY }
    // Scroll events do not bubble, so listen in the capture phase to catch
    // the thread's scroller.
    window.addEventListener('scroll', cancelPress, true)
    pressTimerRef.current = window.setTimeout(() => {
      pressTimerRef.current = null
      window.removeEventListener('scroll', cancelPress, true)
      pressOriginRef.current = null
      heldRef.current = true
      setContextMenuOpen(true)
    }, 500)
  }

  const movePress = (e) => {
    const origin = pressOriginRef.current
    if (!origin) return
    const point = e.type === 'touchmove' ? e.touches[0] : e
    if (!point) return
    if (Math.hypot(point.clientX - origin.x, point.clientY - origin.y) > 8) cancelPress()
  }

  const swallowHeldClick = (e) => {
    if (!heldRef.current) return
    heldRef.current = false
    e.preventDefault()
    e.stopPropagation()
  }

  const hasAttachment = !!message.attachment
  const hasBody = !!(message.body && message.body.trim())

  const rowClass = [
    'dm-bubble-row',
    isOutgoing ? 'dm-bubble-row--out' : 'dm-bubble-row--in',
    `dm-bubble-row--${position}`,
    continuesPrev && 'dm-bubble-row--cont',
    afterTime && 'dm-bubble-row--after-time',
    reactions.length > 0 && 'dm-bubble-row--has-reactions',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <li className={rowClass}>
      {/* Their avatar shows once per group, beside the last bubble; every
          other incoming row keeps the empty slot so bubbles line up. */}
      {!isOutgoing && (
        <span className="dm-bubble-row__avatar">
          {showAvatar && (
            <Avatar
              avatarUrl={partner?.avatar_url || null}
              name={partnerName}
              seed={partner?.id}
              userId={partner?.id}
              size="xs"
              className="dm-bubble-row__avatar-img"
            />
          )}
        </span>
      )}
      <div className="dm-bubble-row__inner" ref={bubbleRef}>
        <div
          className={`dm-msg${isPending ? ' dm-msg--pending' : ''}${highlighted ? ' dm-msg--flash' : ''}`}
          data-message-id={message.id}
          onAnimationEnd={highlighted ? onHighlightEnd : undefined}
        >
          <div
            className="dm-msg__press"
            onMouseDown={startPress}
            onMouseMove={movePress}
            onMouseUp={cancelPress}
            onMouseLeave={cancelPress}
            onTouchStart={startPress}
            onTouchMove={movePress}
            onTouchEnd={cancelPress}
            onTouchCancel={cancelPress}
            onClickCapture={swallowHeldClick}
            onContextMenu={(e) => {
              if (!isPending) {
                e.preventDefault()
                setContextMenuOpen(true)
              }
            }}
          >
            {hasBody && (
              <div
                className={`dm-bubble ${isOutgoing ? 'dm-bubble--out' : 'dm-bubble--in'}`}
              >
                {quote && <ReplyQuote quote={quote} onJump={onJumpToQuote} />}
                <p className="dm-bubble__body">{message.body}</p>
              </div>
            )}
            {/* A card sent with no text has no bubble to hold the quote. */}
            {quote && !hasBody && <ReplyQuote quote={quote} onJump={onJumpToQuote} standalone />}
            {hasAttachment && <DmAttachmentCard attachment={message.attachment} />}
          </div>

          {/* F3: reaction chips overlapping the bubble's bottom corner */}
          {reactions.length > 0 && (
            <div
              className={`dm-bubble__reactions${isOutgoing ? ' dm-bubble__reactions--out' : ''}`}
            >
              {reactions.map((r) => (
                <button
                  key={r.emoji}
                  type="button"
                  className={`dm-bubble__reaction-pill${r.reacted ? ' dm-bubble__reaction-pill--reacted' : ''}`}
                  onClick={() => toggle(r.emoji)}
                  aria-label={shouldShowCount(r.count) ? `${r.emoji} ${r.count}` : r.emoji}
                >
                  {r.emoji}
                  {shouldShowCount(r.count) && <span className="dm-bubble__reaction-count">{r.count}</span>}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* F3: context menu (emoji picker + optional Report) */}
        {contextMenuOpen && (
          <div
            className={`dm-bubble__context-menu${
              isOutgoing ? '' : ' dm-bubble__context-menu--in'
            }`}
            role="menu"
          >
            <div className="dm-bubble__emoji-picker" role="group" aria-label="React with emoji">
              {REACTION_EMOJIS.map((emoji) => {
                const isReacted = reactions.some((r) => r.emoji === emoji && r.reacted)
                return (
                  <button
                    key={emoji}
                    type="button"
                    className={`dm-bubble__emoji-btn${isReacted ? ' dm-bubble__emoji-btn--active' : ''}`}
                    onClick={() => {
                      toggle(emoji)
                      setContextMenuOpen(false)
                    }}
                    aria-label={emoji}
                    aria-pressed={isReacted}
                  >
                    {emoji}
                  </button>
                )
              })}
            </div>
            {onReply && (
              <button
                type="button"
                role="menuitem"
                className="dm-bubble__context-btn"
                onClick={() => {
                  setContextMenuOpen(false)
                  onReply(message)
                }}
              >
                Reply
              </button>
            )}
            {onReport && (
              <button
                type="button"
                role="menuitem"
                className="dm-bubble__context-btn"
                onClick={() => {
                  setContextMenuOpen(false)
                  onReport(message)
                }}
              >
                Report
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="dm-bubble__context-btn"
              onClick={() => setContextMenuOpen(false)}
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </li>
  )
}

export default MessagesThread
