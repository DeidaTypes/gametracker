import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { LuArrowUp } from 'react-icons/lu'
import { hideKeyboard } from '../../services/keyboardInset'
import { keepAboveKeyboard, keyboardDown } from '../../utils/keepAboveKeyboard'
import { hapticSuccess } from '../../utils/haptics'

const MAX_LENGTH = 2000
const MAX_HEIGHT = 100
// The next page has covered this card by then (see xMotion's slide).
const RESET_AFTER_MS = 700

// Unsent text, by post. A card far off screen is unmounted; its draft is not lost.
const drafts = new Map()

/**
 * PulseReply — the reply bar on a Pulse card.
 *
 * At rest it is a button showing the post's question. A tap turns that same
 * box into the field, in place: same surface, same text position, the
 * question still there as the placeholder. The keyboard comes up and the page
 * rides with it so the box sits right above the keys. Sending puts the
 * keyboard away while the comment is saved, then `onSend` opens the comments.
 *
 * `onSend(text)` resolves to nothing when it has moved on, or to { error }
 * (a message, or true when it already said something) to keep the text here.
 * Without `onSend` the bar just opens the page (`onOpen`), for posts that are
 * answered elsewhere.
 */
export default function PulseReply({ id, prompt, count = 0, showCount, onOpen, onWarm, onSend }) {
  const [draft, setDraft] = useState(() => drafts.get(id) || '')
  const [focused, setFocused] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState(null)
  const inputRef = useRef(null)
  const boxRef = useRef(null)
  const followRef = useRef(null)
  const sendingRef = useRef(false)
  const resetTimerRef = useRef(0)

  const open = focused || sending || draft.length > 0
  const canSend = draft.trim().length > 0 && !sending

  const write = (text) => {
    setDraft(text)
    if (text) drafts.set(id, text)
    else drafts.delete(id)
  }

  const letGo = () => {
    followRef.current?.stop()
    followRef.current = null
  }
  useEffect(
    () => () => {
      letGo()
      window.clearTimeout(resetTimerRef.current)
    },
    []
  )

  // Grows with the text, up to four lines, and stays put above the keys while
  // it does: both happen before the frame is painted.
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    if (!draft) {
      // Empty is always one line (CSS): measured here, the question could wrap
      // while the box is still widening and give it a second one.
      el.style.height = ''
      el.style.overflowY = ''
    } else {
      el.style.height = 'auto'
      const full = el.scrollHeight
      el.style.height = `${Math.min(full, MAX_HEIGHT)}px`
      el.style.overflowY = full > MAX_HEIGHT ? 'auto' : 'hidden'
    }
    followRef.current?.pin()
  }, [draft, open, error])

  const start = (e) => {
    e.stopPropagation()
    if (!onSend) {
      onOpen(e)
      return
    }
    // iOS only raises the keyboard for a focus made inside the tap itself, so
    // the field has to exist before this handler returns.
    flushSync(() => setFocused(true))
    // preventScroll: the browser's own reveal is a jump. keepAboveKeyboard rides.
    inputRef.current?.focus({ preventScroll: true })
  }

  const onFocus = () => {
    setFocused(true)
    letGo()
    followRef.current = keepAboveKeyboard(boxRef.current)
  }

  const onBlur = () => {
    setFocused(false)
    letGo()
  }

  const send = async (e) => {
    e.preventDefault()
    e.stopPropagation()
    const text = draft.trim()
    if (!text || sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    setError(null)
    // The keyboard goes down while the comment saves, so the page that opens
    // next never has to slide in over a closing keyboard.
    hideKeyboard()
    const down = keyboardDown()
    try {
      const result = await onSend(text, {
        beforeOpen: async () => {
          await down
          hapticSuccess()
        },
      })
      if (result?.error) {
        if (typeof result.error === 'string') setError(result.error)
        sendingRef.current = false
        setSending(false)
        return
      }
      // Sent, and the comments are sliding in. The box goes back to a button
      // out of sight, not under the page while it is still moving.
      drafts.delete(id)
      resetTimerRef.current = window.setTimeout(() => {
        sendingRef.current = false
        setDraft('')
        setSending(false)
      }, RESET_AFTER_MS)
    } catch {
      sendingRef.current = false
      setSending(false)
    }
  }

  return (
    <form className="pulse-reply" data-open={open || undefined} onSubmit={send}>
      <div ref={boxRef} className="pulse-reply__box" data-focus={focused || undefined} data-kb-keep="">
        {open ? (
          <textarea
            ref={inputRef}
            className="pulse-reply__input"
            rows={1}
            value={draft}
            maxLength={MAX_LENGTH}
            placeholder={prompt}
            readOnly={sending}
            aria-label={prompt}
            onChange={(e) => {
              write(e.target.value)
              if (error) setError(null)
            }}
            onFocus={onFocus}
            onBlur={onBlur}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') send(e)
            }}
          />
        ) : (
          <button
            type="button"
            className="pulse-reply__ask"
            data-kb-field=""
            onPointerDown={onWarm}
            onClick={start}
          >
            <span>{prompt}</span>
          </button>
        )}
        {!open && showCount && count > 0 && (
          <button
            type="button"
            className="pulse-reply__count"
            onPointerDown={onWarm}
            onClick={onOpen}
            aria-label={`See ${count} comment${count === 1 ? '' : 's'}`}
          >
            {count}
          </button>
        )}
        {open && (
          <button
            type="submit"
            className={`pulse-reply__send${sending ? ' pulse-reply__send--busy' : ''}`}
            disabled={!canSend}
            aria-label="Post comment"
          >
            <LuArrowUp size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {error && (
        <p className="pulse-reply__error form-field__error" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
