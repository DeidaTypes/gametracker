import React, { useEffect, useRef, useState } from 'react'
import { Reorder, useDragControls } from 'motion/react'
import { Equal } from 'lucide-react'
import CenteredModal from './CenteredModal'
import IOSSwitch from './IOSSwitch'
import { AchButton, AchIconButton, AchSegment, AchTextAction } from './AchUi'
import { showToast } from './Toast'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { saveAchievementPagePrefs } from '../services/platformService'
import '../pages/qa/qaComposerModal.css'
import './AchievementCustomizeModal.css'

const SECTION_NAMES = {
  showcase: 'Showcase',
  insights: 'Insights',
  hunting: 'Hunting',
  collections: 'Collections',
  rarest: 'Rarest',
  games: 'Games',
}

const SHOWCASE_MODES = [
  { id: 'picks', label: 'My picks' },
  { id: 'rarest', label: 'Rarest, automatic' },
]

const SAVE_ERROR = "Couldn't save. Try again."

/**
 * One row of the list. The grip is the only thing that starts a drag
 * (dragListener is off on the item), so the switch and a scroll of the popup
 * never move a row. Arrow keys on the grip reorder it too.
 */
function SectionRow({ id, on, onToggle, onMove, reduced }) {
  const controls = useDragControls()
  const name = SECTION_NAMES[id] || id
  return (
    <Reorder.Item
      value={id}
      className="ach-cust__row"
      dragListener={false}
      dragControls={controls}
      whileDrag={reduced ? { zIndex: 10 } : { scale: 1.02, zIndex: 10 }}
      transition={reduced ? { duration: 0 } : undefined}
    >
      <AchIconButton
        label={`Reorder ${name}`}
        icon={<Equal />}
        className="ach-cust__grip"
        data-grip={id}
        onPointerDown={(e) => controls.start(e)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            onMove(id, e.key === 'ArrowUp' ? -1 : 1)
          }
        }}
      />
      <span className="ach-cust__name">{name}</span>
      {id === 'games' ? (
        <span className="ach-cust__always">Always on</span>
      ) : (
        <IOSSwitch checked={on} onChange={(next) => onToggle(id, next)} label={`Show ${name}`} />
      )}
    </Reorder.Item>
  )
}

/**
 * The Customize popup: which sections the page shows, in what order, and what
 * the Showcase shows. Cancel (or the backdrop) discards; Save and Done both
 * save and close. A failed save keeps the popup open and says so.
 *
 * Props:
 *   isOpen, onClose
 *   sections      [{ id, on }] as applied now (already normalized)
 *   showcaseMode  'picks' | 'rarest' as applied now
 *   onSaved       ({ prefs: { sections, showcaseMode } }) => void
 */
function AchievementCustomizeModal({ isOpen, onClose, sections, showcaseMode, onSaved }) {
  const { reduced } = useMotionPreference()
  const [order, setOrder] = useState(() => sections.map((s) => s.id))
  const [enabled, setEnabled] = useState(() => Object.fromEntries(sections.map((s) => [s.id, s.on])))
  const [mode, setMode] = useState(showcaseMode)
  const [saving, setSaving] = useState(false)
  const listRef = useRef(null)
  const refocus = useRef(null)

  // Each time the popup opens it starts from what is applied now.
  const [wasOpen, setWasOpen] = useState(isOpen)
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) {
      setOrder(sections.map((s) => s.id))
      setEnabled(Object.fromEntries(sections.map((s) => [s.id, s.on])))
      setMode(showcaseMode)
      setSaving(false)
    }
  }

  // After a keyboard move the row is re-inserted; put focus back on its grip.
  useEffect(() => {
    if (!refocus.current) return
    listRef.current?.querySelector(`[data-grip="${refocus.current}"]`)?.focus()
    refocus.current = null
  }, [order])

  const toggle = (id, next) => setEnabled((prev) => ({ ...prev, [id]: next }))

  const move = (id, delta) => {
    setOrder((prev) => {
      const from = prev.indexOf(id)
      const to = from + delta
      if (from < 0 || to < 0 || to >= prev.length) return prev
      const next = [...prev]
      next.splice(from, 1)
      next.splice(to, 0, id)
      refocus.current = id
      return next
    })
  }

  const save = async () => {
    if (saving) return
    setSaving(true)
    const next = {
      sections: order.map((id) => ({ id, on: id === 'games' ? true : enabled[id] === true })),
      showcaseMode: mode,
    }
    try {
      await saveAchievementPagePrefs(next)
    } catch (err) {
      console.error('[achievements] customize save failed:', err)
      showToast(SAVE_ERROR, 'error')
      setSaving(false)
      return
    }
    onSaved({ prefs: next })
    setSaving(false)
    onClose()
  }

  return (
    <CenteredModal isOpen={isOpen} onClose={onClose} ariaLabel="Customize" maxWidth={360} grab={false}>
      <div className="qa-cmp-topbar">
        <span className="ach-cust__slot">
          <AchTextAction onClick={onClose}>Cancel</AchTextAction>
        </span>
        <span className="qa-cmp-topbar-title">Customize</span>
        <span className="ach-cust__slot ach-cust__slot--end">
          <AchTextAction disabled={saving} onClick={save}>
            Done
          </AchTextAction>
        </span>
      </div>

      <div className="cm-scroll ach-cust">
        <p className="ach-cust__label" id="ach-cust-sections">
          Sections · drag to reorder
        </p>
        <Reorder.Group
          ref={listRef}
          axis="y"
          values={order}
          onReorder={setOrder}
          className="ach-cust__list"
          aria-labelledby="ach-cust-sections"
        >
          {order.map((id) => (
            <SectionRow
              key={id}
              id={id}
              on={enabled[id] === true}
              onToggle={toggle}
              onMove={move}
              reduced={reduced}
            />
          ))}
        </Reorder.Group>

        <p className="ach-cust__label" id="ach-cust-mode">
          Showcase shows
        </p>
        <AchSegment
          options={SHOWCASE_MODES}
          value={mode}
          onChange={setMode}
          ariaLabel="Showcase shows"
        />

        <AchButton variant="primary" fullWidth disabled={saving} onClick={save}>
          Save
        </AchButton>
      </div>
    </CenteredModal>
  )
}

export default AchievementCustomizeModal
