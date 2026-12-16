import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ChartNoAxesColumn, ChevronRight, EyeOff, Gamepad2, Lock, X } from 'lucide-react'
import CenteredModal from '../CenteredModal'
import GamePickerSheet from '../GamePickerSheet'
import IOSSwitch from '../IOSSwitch'
import { discardConfirm, useConfirmSheet } from '../ConfirmSheet'
import { showToast } from '../Toast'
import { useAuth } from '../../contexts/AuthContext'
import { coverUrl } from '../../services/igdbImage'
import { CONTENT_BLOCKED_MESSAGE, accountSuspendedMessage } from '../../services/moderationService'
import {
  POLL_OPTION_MAX,
  POLL_OPTIONS_MAX,
  POLL_OPTIONS_MIN,
  POST_BODY_MAX,
  POST_TITLE_MAX,
  POST_TITLE_MIN,
  createPost,
  editPost as savePostEdit,
} from '../../services/postService'
import { hapticImpact, hapticSuccess } from '../../utils/haptics'
import './PostComposer.css'

const DURATIONS = [
  { days: 1, label: '1 day' },
  { days: 3, label: '3 days' },
  { days: 7, label: '1 week' },
]

const NEW_ACCOUNT_MS = 7 * 24 * 60 * 60 * 1000

// [title, second line]
const TOASTS = {
  flag_off: ["Posts aren't available right now", null],
  offline: ["You're offline", 'Check your connection and try again'],
  not_visible: ["This post isn't available anymore", null],
  not_allowed: ["You can't edit this post", null],
  unknown: ["Couldn't post", 'Try again'],
}
const EDIT_UNKNOWN = ["Couldn't save your changes", 'Try again']

function toastError(code, editing) {
  const [title, sub] = TOASTS[code] || (editing ? EDIT_UNKNOWN : TOASTS.unknown)
  showToast(title, 'error', null, null, null, sub ? { sub } : null)
}

/** Same caps as private.post_within_limit: 3 a day under 7 days old, else 10. */
function limitMessage(createdAt) {
  const created = createdAt ? new Date(createdAt).getTime() : NaN
  const isNew = Number.isFinite(created) && Date.now() - created < NEW_ACCOUNT_MS
  const cap = isNew ? 3 : 10
  const who = isNew ? ' for new accounts' : ''
  return `You've written ${cap} posts today, the daily limit${who}. You can post again tomorrow.`
}

function gameCover(game) {
  if (!game) return null
  return game.image || game.coverUrl || coverUrl(game.coverImageId ?? game.cover?.image_id, 'cover_big')
}

function blankOptions() {
  return [{ key: 1, text: '' }, { key: 2, text: '' }]
}

// Taps on the switches, "Add an option" and the duration buttons must not
// take focus from the field being typed in, or the keyboard drops.
function keepFieldFocus(event) {
  if (event.target.closest('input:not([type="checkbox"]), textarea')) return
  event.preventDefault()
}

function isTextField(el) {
  return !!el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && el.type !== 'checkbox'))
}

/** A post being edited keeps its game only when one was attached. */
function gameFromEdit(post) {
  if (!post?.gameTitle || post.igdbGameId == null) return null
  return { title: post.gameTitle, coverUrl: post.coverUrl || null, id: post.igdbGameId }
}

/**
 * The post box. Opened by ComposerHost (openPostComposer) over whatever page
 * is current; never navigates.
 *
 * Props:
 *   game     the game the post is about, optional. Without one, compose opens
 *            on "Add a game"; "Change" reopens the picker.
 *   editPost a post (postService toPost shape, full body) to edit: the box
 *            opens on its title, text and spoiler switch. A game attached at
 *            posting stays locked and cannot be removed; a post made with no
 *            game shows no game row. A poll stays locked too. The post page
 *            mounts it directly with this.
 *   onSaved  (post) => void, called once the post exists (or the edit is saved)
 *   onClose  () => void, called after the last box has faded out. It is the
 *            only exit.
 */

function PostComposer({ game: gameProp = null, editPost: editing = null, onSaved, onClose }) {
  const { profile } = useAuth()
  const [game, setGame] = useState(() => (editing ? gameFromEdit(editing) : gameProp))
  const [stage, setStage] = useState('compose')
  const [closing, setClosing] = useState(false)

  const [title, setTitle] = useState(editing?.title ?? '')
  const [body, setBody] = useState(editing?.body ?? '')
  const [pollOn, setPollOn] = useState(false)
  const [options, setOptions] = useState(blankOptions)
  const [pollDays, setPollDays] = useState(3)
  const [isSpoiler, setIsSpoiler] = useState(!!editing?.isSpoiler)
  const [submitting, setSubmitting] = useState(false)
  // { message, holds } — holds: Post stays disabled (limit, suspended).
  const [notice, setNotice] = useState(null)
  const [confirm, confirmSheet] = useConfirmSheet()

  const postingRef = useRef(false)
  const closingRef = useRef(false)
  const nextKeyRef = useRef(3)
  const bodyRef = useRef(null)
  const scrollRef = useRef(null)
  const pollBoxRef = useRef(null)
  const optionRefs = useRef(new Map())

  // ── Validity ──────────────────────────────────────────────────────────
  const titleText = title.trim()
  const titleOk = titleText.length >= POST_TITLE_MIN && titleText.length <= POST_TITLE_MAX
  const hasText = body.trim().length > 0
  const filled = options.map((o) => o.text.trim()).filter(Boolean)
  const distinct = new Set(filled.map((label) => label.toLowerCase())).size === filled.length
  const pollReady = pollOn && filled.length >= POLL_OPTIONS_MIN && distinct
  // A poll that is on but half filled (one option, or two the same) blocks
  // Post even with text; an untouched poll is simply left off.
  const pollBlocks = pollOn && filled.length > 0 && !pollReady
  const contentOk = editing
    ? hasText || !!editing.poll
    : !pollBlocks && (hasText || pollReady)
  // An edit is only worth saving once something differs from the post.
  const changed =
    !!editing &&
    (titleText !== (editing.title ?? '').trim() ||
      body.trim() !== (editing.body ?? '').trim() ||
      isSpoiler !== !!editing.isSpoiler)
  const canPost =
    titleOk && contentOk && (!editing || changed) && !submitting && !notice?.holds

  const dirty = editing
    ? changed
    : titleText.length > 0 ||
      hasText ||
      options.some((o) => o.text.trim().length > 0)

  // ── Open / close ──────────────────────────────────────────────────────
  const close = useCallback(() => {
    closingRef.current = true
    setClosing(true)
  }, [])

  // Both boxes fade out on a swap (compose ⇄ pick); only a real close ends
  // the session.
  const handleExited = useCallback(() => {
    if (closingRef.current) onClose?.()
  }, [onClose])

  const handleCancel = useCallback(async () => {
    if (closingRef.current) return
    if (dirty && !(await confirm(discardConfirm('post', { editing: !!editing })))) return
    close()
  }, [dirty, confirm, close])

  const handlePicked = useCallback((picked) => {
    setGame(picked)
    setStage('compose')
  }, [])

  const handlePickCancel = useCallback(() => {
    setStage('compose')
  }, [])

  const openChange = () => {
    if (postingRef.current || editing) return
    setStage('pick')
  }

  const clearGame = () => {
    if (postingRef.current || editing) return
    setGame(null)
  }

  // ── Text area grows with its text; the popup's body scrolls ──────────
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
  }, [body, stage])

  // ── Poll ──────────────────────────────────────────────────────────────
  const handlePollSwitch = (next) => {
    // The option fields unmount; keep the keyboard on the text instead.
    if (!next && pollBoxRef.current?.contains(document.activeElement)) {
      bodyRef.current?.focus({ preventScroll: true })
    }
    setPollOn(next)
  }

  const setOptionText = (key, text) => {
    setOptions((prev) => prev.map((o) => (o.key === key ? { ...o, text: text.slice(0, POLL_OPTION_MAX) } : o)))
  }

  const addOption = () => {
    if (options.length >= POLL_OPTIONS_MAX) return
    const key = nextKeyRef.current
    nextKeyRef.current += 1
    const typing = isTextField(document.activeElement)
    flushSync(() => setOptions((prev) => [...prev, { key, text: '' }]))
    // Only follow the keyboard if it is already up; never raise it.
    if (typing) optionRefs.current.get(key)?.focus({ preventScroll: true })
  }

  const removeOption = (key) => {
    const index = options.findIndex((o) => o.key === key)
    if (index < POLL_OPTIONS_MIN) return
    if (optionRefs.current.get(key) === document.activeElement) {
      optionRefs.current.get(options[index - 1].key)?.focus({ preventScroll: true })
    }
    setOptions((prev) => prev.filter((o) => o.key !== key))
  }

  const chooseDays = (days) => {
    if (days === pollDays) return
    hapticImpact('Light')
    setPollDays(days)
  }

  // ── Post ──────────────────────────────────────────────────────────────
  const showNotice = (next) => {
    setNotice(next)
    scrollRef.current?.scrollTo({ top: 0 })
  }

  const reportError = (code) => {
    if (code === 'content_blocked') showNotice({ message: CONTENT_BLOCKED_MESSAGE, holds: false })
    else if (code === 'account_suspended') showNotice({ message: accountSuspendedMessage(), holds: true })
    else if (code === 'limit_reached') showNotice({ message: limitMessage(profile?.created_at), holds: true })
    else toastError(code, !!editing)
  }

  const handlePost = async () => {
    // The ref, not `submitting`, stops a double tap: the second tap can land
    // before React re-renders the disabled button.
    if (!canPost || postingRef.current || closingRef.current) return
    postingRef.current = true
    setSubmitting(true)
    setNotice(null)

    if (editing) {
      const saved = await savePostEdit(editing.id, { title: titleText, body, isSpoiler })
      if (saved.error) {
        postingRef.current = false
        setSubmitting(false)
        reportError(saved.error.code)
        return
      }
      hapticSuccess()
      showToast('Post updated', 'success', null, null, null, { tone: 'list' })
      onSaved?.(saved.data)
      close()
      return
    }

    const result = await createPost({
      game,
      title: titleText,
      body,
      isSpoiler,
      pollOptions: pollReady ? filled : null,
      pollDays: pollReady ? pollDays : null,
    })

    if (result.error) {
      postingRef.current = false
      setSubmitting(false)
      reportError(result.error.code)
      return
    }

    // postingRef stays set: this box is done, nothing posts from it again.
    hapticSuccess()
    showToast('Posted', 'success', null, null, null, {
      image: gameCover(game),
      sub: game?.title || null,
      tone: 'list',
      xp: [{ source: 'post', ref: String(result.data.id) }],
    })
    onSaved?.(result.data)
    close()
  }

  // ── Render ────────────────────────────────────────────────────────────
  const cover = gameCover(game)
  const developer = game?.developers?.[0] ?? game?.developer ?? null
  const gameMeta = [game?.year, developer].filter(Boolean).join(' · ')
  // No poll to show or switch: an edited post without one can't gain one.
  const showPollRow = !editing || !!editing.poll
  const disabled = !canPost

  return (
    <>
      <GamePickerSheet
        isOpen={stage === 'pick' && !closing}
        title="Add a game"
        onSelect={handlePicked}
        onCancel={handlePickCancel}
        onExited={handleExited}
      />

      <CenteredModal
        isOpen={stage === 'compose' && !closing}
        onClose={handleCancel}
        onExited={handleExited}
        ariaLabel={editing ? 'Edit post' : 'New post'}
        maxWidth={360}
        steady="fill"
      >
        <div className="pc-topbar">
          <button className="pc-topbar-cancel" onClick={handleCancel} type="button">
            Cancel
          </button>
          <span className="pc-topbar-title">{editing ? 'Edit post' : 'New post'}</span>
          <button
            className={`pc-topbar-post${disabled ? ' pc-topbar-post--disabled' : ''}`}
            onClick={handlePost}
            disabled={disabled}
            aria-disabled={disabled}
            type="button"
          >
            {submitting ? (
              <span className="pc-post-spinner" aria-label={editing ? 'Saving…' : 'Posting…'} />
            ) : editing ? 'Save' : 'Post'}
          </button>
        </div>

        <div ref={scrollRef} className="pc-scroll cm-scroll" aria-busy={submitting || undefined}>
          {notice ? (
            <div className="pc-notice text-caption" role="alert">
              {notice.message}
            </div>
          ) : null}

          {game ? (
            <div className="pc-game-header">
              {cover ? (
                <img src={cover} alt="" className="pc-game-cover" />
              ) : (
                <span className="pc-game-cover pc-game-cover--placeholder" aria-hidden="true" />
              )}
              <div className="pc-game-info">
                <p className="pc-game-title">{game.title}</p>
                {gameMeta ? <p className="pc-game-meta text-caption">{gameMeta}</p> : null}
              </div>
              {editing ? null : (
                <>
                  <button type="button" className="pc-change" onClick={openChange}>
                    Change
                  </button>
                  <button
                    type="button"
                    className="pc-game-remove"
                    aria-label="Remove game"
                    onClick={clearGame}
                  >
                    <span className="pc-option-remove-dot" aria-hidden="true">
                      <X size={14} strokeWidth={2.4} />
                    </span>
                  </button>
                </>
              )}
            </div>
          ) : editing ? null : (
            <button type="button" className="pc-game-header pc-add-game" onClick={openChange}>
              <span className="pc-game-cover pc-game-cover--placeholder" aria-hidden="true">
                <Gamepad2 size={20} strokeWidth={1.75} />
              </span>
              <span className="pc-game-info">
                <span className="pc-game-title">Add a game</span>
                <span className="pc-game-meta text-caption">Optional</span>
              </span>
              <ChevronRight className="pc-add-game__chev" size={18} aria-hidden="true" />
            </button>
          )}

          <input
            className="pc-title-input"
            value={title}
            maxLength={POST_TITLE_MAX}
            placeholder="Title"
            aria-label="Title"
            autoComplete="off"
            enterKeyHint="done"
            onChange={(event) => setTitle(event.target.value.slice(0, POST_TITLE_MAX))}
          />

          <div className="pc-textarea-wrap">
            <textarea
              ref={bodyRef}
              className="pc-textarea"
              value={body}
              maxLength={POST_BODY_MAX}
              rows={1}
              placeholder="Say what you think. Take your time."
              aria-label="Post text"
              onChange={(event) => setBody(event.target.value.slice(0, POST_BODY_MAX))}
            />
            <span
              className={`pc-count${body.length >= POST_BODY_MAX ? ' pc-count--limit' : ''}`}
              aria-live="polite"
            >
              {body.length.toLocaleString('en-US')} / {POST_BODY_MAX.toLocaleString('en-US')}
            </span>
          </div>

          <div className="pc-group" role="group" aria-label="Post options" onMouseDown={keepFieldFocus}>
            {editing ? (
              editing.poll ? (
                <>
                  <div className="pc-group-row">
                    <ChartNoAxesColumn size={20} className="pc-group-icon" aria-hidden="true" />
                    <span className="pc-group-label">Poll</span>
                    <Lock size={16} className="pc-group-icon" aria-hidden="true" />
                  </div>
                  <div className="pc-poll" role="group" aria-label="Poll options, locked">
                    {editing.poll.options.map((option) => (
                      <div key={option.id} className="pc-option-input" aria-disabled="true">
                        {option.label}
                      </div>
                    ))}
                  </div>
                </>
              ) : null
            ) : (
              <>
                <div className="pc-group-row">
                  <ChartNoAxesColumn size={20} className="pc-group-icon" aria-hidden="true" />
                  <span className="pc-group-label">Add a poll</span>
                  <IOSSwitch checked={pollOn} onChange={handlePollSwitch} label="Add a poll" />
                </div>

                {pollOn ? (
                  <div ref={pollBoxRef} className="pc-poll">
                    {options.map((option, index) => (
                      <div key={option.key} className="pc-option">
                        <input
                          ref={(el) => {
                            if (el) optionRefs.current.set(option.key, el)
                            else optionRefs.current.delete(option.key)
                          }}
                          className="pc-option-input"
                          value={option.text}
                          maxLength={POLL_OPTION_MAX}
                          placeholder={`Option ${index + 1}`}
                          aria-label={`Option ${index + 1}`}
                          autoComplete="off"
                          enterKeyHint="done"
                          onChange={(event) => setOptionText(option.key, event.target.value)}
                        />
                        {index >= POLL_OPTIONS_MIN ? (
                          <button
                            type="button"
                            className="pc-option-remove"
                            aria-label={`Remove option ${index + 1}`}
                            onClick={() => removeOption(option.key)}
                          >
                            <span className="pc-option-remove-dot" aria-hidden="true">
                              <X size={14} strokeWidth={2.4} />
                            </span>
                          </button>
                        ) : null}
                      </div>
                    ))}

                    {options.length < POLL_OPTIONS_MAX ? (
                      <button type="button" className="pc-add-option" onClick={addOption}>
                        Add an option
                      </button>
                    ) : null}

                    <p className="pc-poll-label text-label">Poll runs for</p>
                    <div className="pc-seg" role="radiogroup" aria-label="Poll runs for">
                      {DURATIONS.map(({ days, label }) => {
                        const on = days === pollDays
                        return (
                          <button
                            key={days}
                            type="button"
                            role="radio"
                            aria-checked={on}
                            className="pc-seg-btn"
                            onClick={() => chooseDays(days)}
                          >
                            <span className={`pc-seg-pill${on ? ' pc-seg-pill--on' : ''}`}>{label}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : null}
              </>
            )}

            <div className={`pc-group-row${showPollRow ? ' pc-group-row--divided' : ''}`}>
              <EyeOff size={20} className="pc-group-icon" aria-hidden="true" />
              <span className="pc-group-label">Contains spoilers</span>
              <IOSSwitch checked={isSpoiler} onChange={setIsSpoiler} label="Contains spoilers" />
            </div>
          </div>

          <p className="pc-hint text-caption">
            {editing
              ? "You can change the title, the text and the spoiler switch. The game and the poll can't change after posting."
              : 'A title is required. Add text, a poll, or both.'}
          </p>
        </div>
      </CenteredModal>

      {confirmSheet}
    </>
  )
}

export default PostComposer
