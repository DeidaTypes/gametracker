import React, { useEffect, useRef, useState } from 'react'
import { SearchGlyph } from './SearchField'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { LuCheck, LuX } from 'react-icons/lu'
import { getInbox, sendMessage } from '../services/messageService'
import { getFollowing } from '../services/followService'
import { ugcErrorMessage } from '../services/moderationService'
import { searchUsers } from '../services/userService'
import { useAuth } from '../contexts/AuthContext'
import { useDebounce } from '../hooks/useDebounce'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { useSheetDrag } from '../motion/useSheetDrag'
import { showToast } from './Toast'
import Avatar from './Avatar'
import DmAttachmentCard from './DmAttachmentCard'
import { hapticSuccess } from '../utils/haptics'
import './DmShareSheet.css'

function relativeTime(timestamp) {
  if (!timestamp) return ''
  const t = typeof timestamp === 'number' ? timestamp : new Date(timestamp).getTime()
  if (!Number.isFinite(t)) return ''
  const diff = Date.now() - t
  if (diff < 0) return 'now'
  const m = Math.round(diff / 60000)
  if (m < 1) return 'now'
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

function messagedSubline(createdAt) {
  const rt = relativeTime(createdAt)
  if (!rt || rt === 'now') return 'Messaged today'
  if (/^\d+d$/.test(rt)) return `Messaged ${rt} ago`
  if (/^\d+h$/.test(rt)) return `Messaged ${rt} ago`
  if (/^\d+m$/.test(rt)) return `Messaged ${rt} ago`
  return `Messaged ${rt} ago`
}

function rowSubline(user, { mode, lastMessageAt }) {
  if (user?.username) return `@${user.username}`
  if (mode === 'recent') return messagedSubline(lastMessageAt)
  return 'You follow'
}

function displayName(user) {
  return user?.display_name || user?.username || 'Unknown user'
}

function holdFocus(e) {
  e.preventDefault()
}

/**
 * DmShareSheet — tall bottom sheet: pick recipients and send an attachment card.
 * Pinned below the status bar; the keyboard only pads the scrollable list.
 */
export default function DmShareSheet({ isOpen, onClose, attachment, layer = 'base' }) {
  const { user } = useAuth()
  const currentUserId = user?.id || null
  const { reduced } = useMotionPreference()
  const sheetRef = useRef(null)
  const { slide, dim, dragProps, startDrag } = useSheetDrag(reduced, onClose)
  const top = layer === 'top'

  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [searchDoneFor, setSearchDoneFor] = useState('')
  const [rowSend, setRowSend] = useState(() => ({}))
  const [recent, setRecent] = useState([])
  const [following, setFollowing] = useState([])
  const [browseReady, setBrowseReady] = useState(false)

  const debounced = useDebounce(query, 250)
  const trimmedQuery = query.trim()
  const trimmedDebounced = debounced.trim()
  const isSearchMode = trimmedQuery.length > 0

  useEffect(() => {
    if (isOpen) {
      setQuery('')
      setResults([])
      setSearching(false)
      setSearchDoneFor('')
      setRowSend({})
      setRecent([])
      setFollowing([])
      setBrowseReady(false)
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen || !currentUserId) return undefined
    let cancelled = false
    setBrowseReady(false)
    ;(async () => {
      try {
        const [inbox, follows] = await Promise.all([
          getInbox(),
          getFollowing(currentUserId, 30),
        ])
        if (cancelled) return
        const recentPartners = inbox.slice(0, 8).map((row) => ({
          id: row.partnerId,
          user: row.partner,
          lastMessageAt: row.lastMessage?.created_at,
        }))
        const recentIds = new Set(recentPartners.map((r) => r.id))
        const followRows = (follows || [])
          .filter((row) => row.followee && !recentIds.has(row.followee.id))
          .map((row) => ({
            id: row.followee.id,
            user: row.followee,
          }))
        setRecent(recentPartners)
        setFollowing(followRows)
      } catch {
        if (!cancelled) {
          setRecent([])
          setFollowing([])
        }
      } finally {
        if (!cancelled) setBrowseReady(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isOpen, currentUserId])

  useEffect(() => {
    if (!isOpen) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const handleKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [isOpen, onClose])

  useEffect(() => {
    if (!isOpen) return
    const id = setTimeout(() => sheetRef.current?.focus(), 50)
    return () => clearTimeout(id)
  }, [isOpen])

  useEffect(() => {
    if (!trimmedDebounced) {
      setResults([])
      setSearching(false)
      setSearchDoneFor('')
      return undefined
    }
    let cancelled = false
    setSearching(true)
    const activeQuery = trimmedDebounced
    searchUsers(activeQuery, 20)
      .then((rows) => {
        if (cancelled) return
        setResults(rows.filter((r) => r.id !== currentUserId))
        setSearchDoneFor(activeQuery)
      })
      .catch(() => {
        if (!cancelled) {
          setResults([])
          setSearchDoneFor(activeQuery)
        }
      })
      .finally(() => {
        if (!cancelled) setSearching(false)
      })
    return () => {
      cancelled = true
    }
  }, [trimmedDebounced, currentUserId])

  const searchPending =
    isSearchMode && (trimmedQuery !== trimmedDebounced || searching)
  const showNoResults =
    isSearchMode &&
    !searchPending &&
    searchDoneFor === trimmedDebounced &&
    results.length === 0

  const showBrowseEmpty =
    browseReady &&
    !isSearchMode &&
    recent.length === 0 &&
    following.length === 0

  const handleSend = async (recipient) => {
    const id = recipient.id
    const state = rowSend[id]
    if (state === 'sending' || state === 'sent' || !attachment) return
    setRowSend((prev) => ({ ...prev, [id]: 'sending' }))
    try {
      await sendMessage({ recipientId: id, attachment })
      hapticSuccess()
      setRowSend((prev) => ({ ...prev, [id]: 'sent' }))
    } catch (err) {
      console.error('[DmShareSheet] send failed:', err)
      showToast("Couldn't send", 'error', null, null, null, {
        sub: ugcErrorMessage(err) || err?.message || 'Try again',
      })
      setRowSend((prev) => ({ ...prev, [id]: 'idle' }))
    }
  }

  const renderRow = (recipientUser, meta) => {
    const id = recipientUser.id
    const sendState = rowSend[id] || 'idle'
    const sub = rowSubline(recipientUser, meta)
    return (
      <li key={id} className="dm-share-sheet__row">
        <Avatar user={recipientUser} size="md" className="dm-share-sheet__avatar" />
        <div className="dm-share-sheet__row-text">
          <span className="dm-share-sheet__row-name">{displayName(recipientUser)}</span>
          <span className="dm-share-sheet__row-sub">{sub}</span>
        </div>
        <button
          type="button"
          className={[
            'dm-share-sheet__send',
            sendState === 'sending' ? 'dm-share-sheet__send--sending' : '',
            sendState === 'sent' ? 'dm-share-sheet__send--sent' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onPointerDown={holdFocus}
          onMouseDown={holdFocus}
          onClick={() => handleSend(recipientUser)}
          disabled={sendState === 'sending' || sendState === 'sent'}
          aria-label={
            sendState === 'sent'
              ? `Sent to ${displayName(recipientUser)}`
              : `Send to ${displayName(recipientUser)}`
          }
        >
          {sendState === 'sent' ? (
            <>
              <LuCheck size={15} aria-hidden="true" />
              Sent
            </>
          ) : sendState === 'sending' ? (
            'Sending…'
          ) : (
            'Send'
          )}
        </button>
      </li>
    )
  }

  const skeletonRows = (
    <>
      <li className="dm-share-sheet__row dm-share-sheet__row--sk" aria-hidden="true">
        <span className="dm-share-sheet__avatar dm-share-sheet__avatar--sk" />
        <span className="dm-share-sheet__row-text">
          <span className="dm-share-sheet__sk dm-share-sheet__sk--name" />
          <span className="dm-share-sheet__sk dm-share-sheet__sk--sub" />
        </span>
      </li>
      <li className="dm-share-sheet__row dm-share-sheet__row--sk" aria-hidden="true">
        <span className="dm-share-sheet__avatar dm-share-sheet__avatar--sk" />
        <span className="dm-share-sheet__row-text">
          <span className="dm-share-sheet__sk dm-share-sheet__sk--name" />
          <span className="dm-share-sheet__sk dm-share-sheet__sk--sub" />
        </span>
      </li>
    </>
  )

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <div
          className={`dm-share-sheet-root${top ? ' dm-share-sheet-root--top' : ''}`}
          key="dm-share-sheet"
        >
          <motion.div
            className="dm-share-sheet-backdrop"
            aria-hidden="true"
            onClick={onClose}
            {...dim}
          />
          <motion.div className="dm-share-sheet-slide" {...slide}>
            <motion.div
              ref={sheetRef}
              className="dm-share-sheet-panel"
              role="dialog"
              aria-modal="true"
              aria-label="Send to"
              tabIndex={-1}
              onClick={(e) => e.stopPropagation()}
              {...dragProps}
            >
              <div
                className="dm-share-sheet__drag-zone"
                onPointerDown={startDrag}
              >
                <div className="dm-share-sheet__handle" aria-hidden="true" />
              </div>

              <header className="dm-share-sheet__header">
                <button
                  type="button"
                  className="dm-share-sheet__icon-btn"
                  onClick={onClose}
                  aria-label="Close"
                >
                  <LuX size={20} aria-hidden="true" />
                </button>
                <h2 className="dm-share-sheet__title">Send to</h2>
                <button
                  type="button"
                  className="dm-share-sheet__done"
                  onClick={onClose}
                >
                  Done
                </button>
              </header>

              {attachment ? (
                <div className="dm-share-sheet__preview">
                  <DmAttachmentCard attachment={attachment} interactive={false} />
                </div>
              ) : null}

              <div className="dm-share-sheet__search">
                <SearchGlyph busy={searchPending} size={17} className="dm-share-sheet__search-icon" />
                <input
                  type="search"
                  className="dm-share-sheet__input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search people"
                  aria-label="Search people"
                  autoComplete="off"
                  enterKeyHint="search"
                />
              </div>

              <div className="dm-share-sheet__list cm-scroll">
                {isSearchMode ? (
                  <>
                    <p className="dm-share-sheet__section text-label">People</p>
                    <ul role="list" className="dm-share-sheet__rows">
                      {searchPending
                        ? skeletonRows
                        : results.map((u) =>
                            renderRow(u, { mode: 'search' }),
                          )}
                    </ul>
                    {showNoResults ? (
                      <p className="dm-share-sheet__empty">
                        {`No one found for "${trimmedDebounced}"`}
                      </p>
                    ) : null}
                  </>
                ) : (
                  <>
                    {showBrowseEmpty ? (
                      <p className="dm-share-sheet__empty dm-share-sheet__empty--browse">
                        Search for someone to send this to.
                      </p>
                    ) : null}
                    {recent.length > 0 ? (
                      <>
                        <p className="dm-share-sheet__section text-label">Recent</p>
                        <ul role="list" className="dm-share-sheet__rows">
                          {recent.map((row) =>
                            renderRow(row.user, {
                              mode: 'recent',
                              lastMessageAt: row.lastMessageAt,
                            }),
                          )}
                        </ul>
                      </>
                    ) : null}
                    {following.length > 0 ? (
                      <>
                        <p className="dm-share-sheet__section text-label">People you follow</p>
                        <ul role="list" className="dm-share-sheet__rows">
                          {following.map((row) =>
                            renderRow(row.user, { mode: 'follow' }),
                          )}
                        </ul>
                      </>
                    ) : null}
                  </>
                )}
              </div>
            </motion.div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  )
}