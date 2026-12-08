import React, { useState } from 'react'
import CenteredModal from './CenteredModal'
import { AchButton, AchTextAction } from './AchUi'
import '../pages/qa/qaComposerModal.css'
import './AchievementGoalModal.css'

/** Today as 'YYYY-MM-DD' in the device's time zone (same helper as LogSessionModal). */
function todayLocalDate() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * The goal popup for one game: when you want to finish it by.
 *
 * Cancel (or the backdrop) discards the date; Done and the primary Save both
 * hand the date to the page and close. The page writes it (optimistically).
 *
 * Props:
 *   isOpen, onClose
 *   goalDate  'YYYY-MM-DD' | null, as applied now
 *   onSave    (goalDate: string | null) => void
 */
function AchievementGoalModal({ isOpen, onClose, goalDate, onSave }) {
  const [date, setDate] = useState(goalDate || '')

  // Each time the popup opens it starts from what is applied now.
  const [wasOpen, setWasOpen] = useState(isOpen)
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) setDate(goalDate || '')
  }

  const save = () => {
    onSave(date || null)
    onClose()
  }

  return (
    <CenteredModal isOpen={isOpen} onClose={onClose} ariaLabel="Goal" maxWidth={360} grab={false}>
      <div className="qa-cmp-topbar">
        <span className="ach-goal__slot">
          <AchTextAction onClick={onClose}>Cancel</AchTextAction>
        </span>
        <span className="qa-cmp-topbar-title">Goal</span>
        <span className="ach-goal__slot ach-goal__slot--end">
          <AchTextAction onClick={save}>Done</AchTextAction>
        </span>
      </div>

      <div className="cm-scroll ach-goal">
        <label className="ach-goal__label" htmlFor="ach-goal-date">
          Finish by
        </label>
        <input
          id="ach-goal-date"
          className="ach-goal__date"
          type="date"
          value={date}
          min={todayLocalDate()}
          onChange={(e) => setDate(e.target.value)}
        />
        <div className="ach-goal__clear">
          <AchTextAction disabled={!date} onClick={() => setDate('')}>
            Clear date
          </AchTextAction>
        </div>

        <AchButton variant="primary" fullWidth onClick={save}>
          Save
        </AchButton>
      </div>
    </CenteredModal>
  )
}

export default AchievementGoalModal
