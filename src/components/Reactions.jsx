import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { useReactions } from '../hooks/useReactions'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { shouldShowCount } from '../utils/formatSocialCount'
import './Reactions.css'

/**
 * Reactions — cross-surface emoji reaction control.
 *
 * Renders existing reactions as pill buttons (emoji + count).
 * Tapping a pill toggles that emoji. An "add reaction" trigger
 * opens a small picker with the full allowed set.
 *
 * Props:
 *   targetType  'review' | 'list' | 'activity' | 'comment'
 *   targetId    string (UUID)
 *   className   optional extra class
 *   hideAdd     hide the dashed "+" so another control can open the picker
 *
 * Ref (optional):
 *   open(anchorEl)   open the picker next to that element
 *   toggle(anchorEl) open or close it
 *   close()          close it
 *
 * Without hideAdd, the dashed "+" stays and opens the picker itself.
 */

const ALLOWED_EMOJIS = ['❤️', '🔥', '😂', '😮', '😢', '👏']
const PICKER_GAP = 8

function placePicker(anchor, picker) {
  if (!anchor?.isConnected || !picker) return null
  const r = anchor.getBoundingClientRect()
  const w = picker.offsetWidth
  const h = picker.offsetHeight
  let left = r.left
  let top = r.top - PICKER_GAP - h
  const maxLeft = window.innerWidth - PICKER_GAP - w
  if (left > maxLeft) left = Math.max(PICKER_GAP, maxLeft)
  if (left < PICKER_GAP) left = PICKER_GAP
  if (top < PICKER_GAP) top = r.bottom + PICKER_GAP
  return { left, top }
}

const Reactions = forwardRef(function Reactions(
  { targetType, targetId, className = '', hideAdd = false },
  ref,
) {
  const { reactions, toggle } = useReactions(targetType, targetId)
  const { reduced } = useMotionPreference()
  const [pickerOpen, setPickerOpen] = useState(false)
  const [burstEmoji, setBurstEmoji] = useState(null)
  const [anchorEl, setAnchorEl] = useState(null)
  const [pickerBox, setPickerBox] = useState(null)
  const addBtnRef = useRef(null)
  const pickerRef = useRef(null)

  const usedEmojis = new Set(reactions.filter((r) => r.reacted).map((r) => r.emoji))
  const pickerEmojis = ALLOWED_EMOJIS.filter((e) => !usedEmojis.has(e))
  const canAdd = pickerEmojis.length > 0

  const closePicker = () => {
    setPickerOpen(false)
  }

  useImperativeHandle(ref, () => ({
    open(nextAnchor) {
      if (!canAdd) return
      if (hideAdd) setAnchorEl(nextAnchor || null)
      setPickerOpen(true)
    },
    close: closePicker,
    toggle(nextAnchor) {
      if (!canAdd) {
        setPickerOpen(false)
        return
      }
      if (hideAdd && nextAnchor) setAnchorEl(nextAnchor)
      setPickerOpen((open) => !open)
    },
  }), [canAdd, hideAdd])

  const handleToggle = (emoji) => {
    toggle(emoji)
    if (!reduced) {
      setBurstEmoji(emoji)
      window.setTimeout(() => setBurstEmoji(null), 400)
    }
    setPickerOpen(false)
  }

  useLayoutEffect(() => {
    if (!pickerOpen || !hideAdd || !anchorEl) {
      setPickerBox(null)
      return undefined
    }
    const update = () => {
      setPickerBox(placePicker(anchorEl, pickerRef.current))
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [pickerOpen, hideAdd, anchorEl, pickerEmojis.length])

  useEffect(() => {
    if (!pickerOpen || !hideAdd) return undefined
    const onPointerDown = (e) => {
      if (pickerRef.current?.contains(e.target)) return
      if (anchorEl?.contains(e.target)) return
      setPickerOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [pickerOpen, hideAdd, anchorEl])

  const picker = canAdd && pickerOpen ? (
    <div
      ref={pickerRef}
      className={`reactions__picker${hideAdd ? ' reactions__picker--anchored' : ''}`}
      style={hideAdd ? {
        left: pickerBox ? `${pickerBox.left}px` : undefined,
        top: pickerBox ? `${pickerBox.top}px` : undefined,
        visibility: pickerBox ? 'visible' : 'hidden',
      } : undefined}
      role="listbox"
      aria-label="Choose a reaction"
      onMouseLeave={() => setPickerOpen(false)}
    >
      {pickerEmojis.map((emoji) => (
        <button
          key={emoji}
          type="button"
          className="reactions__picker-emoji"
          onClick={() => handleToggle(emoji)}
          aria-label={emoji}
          role="option"
        >
          {emoji}
        </button>
      ))}
    </div>
  ) : null

  return (
    <div
      className={`reactions${className ? ` ${className}` : ''}`}
      role="group"
      aria-label="Reactions"
      data-can-add={canAdd ? 'true' : 'false'}
    >
      {reactions.map(({ emoji, count, reacted }) => (
        <button
          key={emoji}
          type="button"
          className={`reactions__pill${reacted ? ' reactions__pill--active' : ''}${burstEmoji === emoji ? ' reactions__pill--burst' : ''}`}
          onClick={() => handleToggle(emoji)}
          aria-pressed={reacted}
          aria-label={
            shouldShowCount(count)
              ? `${emoji} ${count} reactions${reacted ? ', remove' : ', add'}`
              : `${emoji}${reacted ? ', remove' : ', add'}`
          }
        >
          <span className="reactions__emoji" aria-hidden="true">{emoji}</span>
          {shouldShowCount(count) && <span className="reactions__count">{count}</span>}
        </button>
      ))}

      {!hideAdd && canAdd && (
        <div className="reactions__add-wrap">
          <button
            ref={addBtnRef}
            type="button"
            className={`reactions__add-btn${pickerOpen ? ' reactions__add-btn--open' : ''}`}
            onClick={() => setPickerOpen((v) => !v)}
            aria-label="Add reaction"
            aria-expanded={pickerOpen}
          >
            <span aria-hidden="true">+</span>
          </button>
          {picker}
        </div>
      )}

      {hideAdd && picker ? createPortal(picker, document.body) : null}
    </div>
  )
})

export default Reactions
