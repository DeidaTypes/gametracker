import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, Reorder, motion, useDragControls } from 'motion/react'
import { Equal, X } from 'lucide-react'
import CenteredModal from './CenteredModal'
import AchievementRow from './AchievementRow'
import InlineErrorBanner from './InlineErrorBanner'
import { AchievementIcon } from './AchievementDetailModal'
import { AchButton, AchIconButton, AchSegment, AchTextAction } from './AchUi'
import { showToast } from './Toast'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { contentSwap } from '../motion/xMotion'
import {
  getPlatformUnlocksCached,
  peekPlatformUnlocks,
  saveAchievementPagePrefs,
  setPlatformShowcase,
} from '../services/platformService'
import '../pages/qa/qaComposerModal.css'
import './AchievementShowcaseModal.css'

const SHOWCASE_MAX = 3
const PAGE = 30
// The owner's unlocks across every platform (no provider), rarest first.
const FIRST_PAGE = { sort: 'rarest', limit: PAGE, offset: 0 }
const SAVE_ERROR = "Couldn't save. Try again."
const LOAD_ERROR = "Couldn't load. Tap to retry."

const SHOWCASE_MODES = [
  { id: 'picks', label: 'My picks' },
  { id: 'rarest', label: 'Rarest, automatic' },
]

const noop = () => {}

function pickKey(item) {
  return `${item.provider}:${item.gameId}:${item.achievementId}`
}

function sameOrder(a, b) {
  return a.length === b.length && a.every((item, i) => pickKey(item) === pickKey(b[i]))
}

/** A filled slot. The grip is the only drag start (dragListener is off). */
function FilledSlot({ item, index, onChange, onRemove, onMove, reduced }) {
  const controls = useDragControls()
  return (
    <Reorder.Item
      value={item}
      className="ach-show__slot"
      dragListener={false}
      dragControls={controls}
      whileDrag={reduced ? { zIndex: 10 } : { scale: 1.02, zIndex: 10 }}
      transition={reduced ? { duration: 0 } : undefined}
    >
      <AchIconButton
        label={`Reorder ${item.name}`}
        icon={<Equal />}
        className="ach-show__grip"
        data-grip={pickKey(item)}
        onPointerDown={(e) => controls.start(e)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            onMove(index, e.key === 'ArrowUp' ? -1 : 1)
          }
        }}
      />
      <AchievementIcon iconUrl={item.iconUrl} size={36} radius={10} trophySize={18} />
      <span className="ach-show__text">
        <span className="ach-show__name">{item.name}</span>
        {item.gameTitle ? <span className="ach-show__game">{item.gameTitle}</span> : null}
      </span>
      <AchTextAction onClick={() => onChange(index)}>Change</AchTextAction>
      <AchIconButton label="Remove" icon={<X />} onClick={() => onRemove(index)} />
    </Reorder.Item>
  )
}

/**
 * Step 2: the owner's unlocks, rarest first, 30 at a time, across every
 * platform. Already picked ones are dimmed and cannot be tapped. The first
 * page starts from its peek, so it is on screen at once when it is cached.
 */
function PickList({ userId, taken, onPick }) {
  const [list, setList] = useState(() => {
    const warm = peekPlatformUnlocks(userId, FIRST_PAGE)
    return warm
      ? { items: warm, done: warm.length < PAGE, loaded: true, error: false }
      : { items: [], done: false, loaded: false, error: false }
  })
  const [retry, setRetry] = useState(0)
  const [sentinel, setSentinel] = useState(null)
  const loadingMore = useRef(false)
  const countRef = useRef(list.items.length)
  countRef.current = list.items.length

  useEffect(() => {
    let alive = true
    getPlatformUnlocksCached(userId, FIRST_PAGE, { force: retry > 0 })
      .then((items) => {
        if (!alive) return
        // Pages already scrolled in stay; only the first page is replaced.
        setList((prev) =>
          prev.loaded && prev.items.length > PAGE
            ? prev
            : { items, done: items.length < PAGE, loaded: true, error: false },
        )
      })
      .catch((err) => {
        console.error('[achievements] showcase picker failed:', err)
        if (alive) setList((prev) => (prev.loaded ? prev : { ...prev, error: true }))
      })
    return () => {
      alive = false
    }
  }, [userId, retry])

  const more = useCallback(() => {
    if (loadingMore.current || list.done || !list.loaded) return
    loadingMore.current = true
    const offset = countRef.current
    getPlatformUnlocksCached(userId, { ...FIRST_PAGE, offset })
      .then((page) => {
        setList((prev) =>
          prev.items.length !== offset
            ? prev
            : { ...prev, items: [...prev.items, ...page], done: page.length < PAGE },
        )
      })
      .catch((err) => console.error('[achievements] showcase picker page failed:', err))
      .finally(() => {
        loadingMore.current = false
      })
  }, [userId, list.done, list.loaded])

  // The popup body scrolls, so it is the observer's root. A new observer per
  // page fires once, which keeps loading while the end is still in view.
  useEffect(() => {
    if (!sentinel || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) more()
      },
      { root: sentinel.closest('.cm-scroll'), rootMargin: '200px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [sentinel, more, list.items.length])

  if (list.error && !list.loaded) {
    return <InlineErrorBanner message={LOAD_ERROR} onRetry={() => setRetry((n) => n + 1)} />
  }
  if (list.loaded && list.items.length === 0) {
    return <p className="ach-show__note">Nothing to pick yet</p>
  }
  return (
    <div className="ach-show__list" aria-busy={!list.loaded}>
      {list.items.map((item) => {
        const key = pickKey(item)
        const isTaken = taken.has(key)
        return (
          <div
            key={key}
            className={`ach-show__pick${isTaken ? ' ach-show__pick--taken' : ''}`}
            aria-disabled={isTaken ? true : undefined}
            inert={isTaken ? '' : undefined}
          >
            <AchievementRow
              item={item}
              sub={item.gameTitle ?? ''}
              onOpen={isTaken ? noop : onPick}
            />
          </div>
        )
      })}
      {!list.done && list.loaded ? (
        <div ref={setSentinel} className="ach-show__sentinel" aria-hidden="true" />
      ) : null}
    </div>
  )
}

/**
 * The Showcase popup. Step 1: what the Showcase shows, and (for My picks) up
 * to three slots to reorder, change or remove. Step 2 (after Add or Change,
 * in-page state): the owner's unlocks to pick from; the top bar's left button
 * becomes Back. Cancel (or the backdrop) discards; Save and Done save.
 *
 * Props:
 *   isOpen, onClose
 *   userId        the owner
 *   picks         the saved picks, in slot order
 *   sections      [{ id, on }] as applied now (the prefs save needs them)
 *   showcaseMode  'picks' | 'rarest' as applied now
 *   onSaved       ({ picks?, prefs? }) => void, once for what has been saved
 */
function AchievementShowcaseModal({ isOpen, onClose, userId, picks, sections, showcaseMode, onSaved }) {
  const { reduced } = useMotionPreference()
  const [mode, setMode] = useState(showcaseMode)
  const [slots, setSlots] = useState(picks)
  const [step, setStep] = useState('slots')
  const [target, setTarget] = useState(0)
  const [saving, setSaving] = useState(false)
  const listRef = useRef(null)
  const refocus = useRef(null)

  // Each time the popup opens it starts from what is saved now.
  const [wasOpen, setWasOpen] = useState(isOpen)
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) {
      setMode(showcaseMode)
      setSlots(picks)
      setStep('slots')
      setTarget(0)
      setSaving(false)
    }
  }

  // After a keyboard move the row is re-inserted; put focus back on its grip.
  useEffect(() => {
    if (!refocus.current) return
    listRef.current?.querySelector(`[data-grip="${refocus.current}"]`)?.focus()
    refocus.current = null
  }, [slots])

  const startPick = (index) => {
    setTarget(index)
    setStep('pick')
  }

  const choose = (item) => {
    setSlots((prev) =>
      target < prev.length ? prev.map((p, i) => (i === target ? item : p)) : [...prev, item],
    )
    setStep('slots')
  }

  const remove = (index) => setSlots((prev) => prev.filter((_, i) => i !== index))

  const move = (index, delta) => {
    setSlots((prev) => {
      const to = index + delta
      if (to < 0 || to >= prev.length) return prev
      const next = [...prev]
      const [item] = next.splice(index, 1)
      next.splice(to, 0, item)
      refocus.current = pickKey(item)
      return next
    })
  }

  const save = async () => {
    if (saving) return
    setSaving(true)
    const picksChanged = mode === 'picks' && !sameOrder(slots, picks)
    const modeChanged = mode !== showcaseMode
    try {
      if (picksChanged) {
        await setPlatformShowcase(
          slots.map(({ provider, gameId, achievementId }) => ({ provider, gameId, achievementId })),
        )
        onSaved({ picks: slots })
      }
      if (modeChanged) {
        const prefs = {
          sections: sections.map(({ id, on }) => ({ id, on })),
          showcaseMode: mode,
        }
        await saveAchievementPagePrefs(prefs)
        onSaved({ prefs })
      }
    } catch (err) {
      console.error('[achievements] showcase save failed:', err)
      showToast(SAVE_ERROR, 'error')
      setSaving(false)
      return
    }
    setSaving(false)
    onClose()
  }

  const taken = new Set(slots.map(pickKey))
  const empties = Math.max(0, SHOWCASE_MAX - slots.length)

  return (
    <CenteredModal isOpen={isOpen} onClose={onClose} ariaLabel="Showcase" maxWidth={400} grab={false}>
      <div className="qa-cmp-topbar">
        <span className="ach-show__bar-slot">
          {step === 'pick' ? (
            <AchTextAction onClick={() => setStep('slots')}>Back</AchTextAction>
          ) : (
            <AchTextAction onClick={onClose}>Cancel</AchTextAction>
          )}
        </span>
        <span className="qa-cmp-topbar-title">Showcase</span>
        <span className="ach-show__bar-slot ach-show__bar-slot--end">
          <AchTextAction disabled={saving} onClick={save}>
            Done
          </AchTextAction>
        </span>
      </div>

      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={step} className="cm-scroll ach-show" {...contentSwap(reduced)}>
          {step === 'pick' ? (
            <PickList userId={userId} taken={taken} onPick={choose} />
          ) : (
            <>
              <AchSegment
                options={SHOWCASE_MODES}
                value={mode}
                onChange={setMode}
                ariaLabel="Showcase shows"
              />

              {mode === 'picks' ? (
                <>
                  <p className="ach-show__label" id="ach-show-slots">
                    {slots.length > 1 ? 'Slots · drag to reorder' : 'Slots'}
                  </p>
                  <Reorder.Group
                    ref={listRef}
                    axis="y"
                    values={slots}
                    onReorder={setSlots}
                    className="ach-show__slots"
                    aria-labelledby="ach-show-slots"
                  >
                    {slots.map((item, index) => (
                      <FilledSlot
                        key={pickKey(item)}
                        item={item}
                        index={index}
                        onChange={startPick}
                        onRemove={remove}
                        onMove={move}
                        reduced={reduced}
                      />
                    ))}
                  </Reorder.Group>
                  {Array.from({ length: empties }, (_, i) => (
                    <div key={`empty-${i}`} className="ach-show__empty">
                      <AchButton
                        fullWidth
                        aria-label={`Add to slot ${slots.length + i + 1}`}
                        onClick={() => startPick(slots.length)}
                      >
                        Add
                      </AchButton>
                    </div>
                  ))}
                </>
              ) : (
                <p className="ach-show__note">Your three rarest, kept up to date</p>
              )}

              <AchButton variant="primary" fullWidth disabled={saving} onClick={save}>
                Save
              </AchButton>
            </>
          )}
        </motion.div>
      </AnimatePresence>
    </CenteredModal>
  )
}

export default AchievementShowcaseModal
