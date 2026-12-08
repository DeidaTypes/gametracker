import React, { useState } from 'react'
import CenteredModal from './CenteredModal'
import { AchButton, AchTextAction } from './AchUi'
import { showToast } from './Toast'
import '../pages/qa/qaComposerModal.css'
import './AchievementNoteModal.css'

const NOTE_MAX = 500
const SAVE_ERROR = "Couldn't save. Try again."

/**
 * The Note popup: the player's private note on one achievement. Cancel (or the
 * backdrop) discards; Done and Save both save and close; empty text deletes
 * the note, and so does Delete note (only shown when a note exists). A failed
 * save keeps the popup open and says so.
 *
 * Props:
 *   isOpen, onClose
 *   note     the saved note ('' when there is none)
 *   onSave   (text: string) => Promise; rejects when the save fails
 */
function AchievementNoteModal({ isOpen, onClose, note, onSave }) {
  const [text, setText] = useState(note || '')
  const [saving, setSaving] = useState(false)

  // Each time the popup opens it starts from the saved note.
  const [wasOpen, setWasOpen] = useState(isOpen)
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) {
      setText(note || '')
      setSaving(false)
    }
  }

  const commit = async (value) => {
    if (saving) return
    // Nothing changed: nothing to send.
    if (value.trim() === (note || '').trim()) {
      onClose()
      return
    }
    setSaving(true)
    try {
      await onSave(value)
    } catch (err) {
      console.error('[achievements] note save failed:', err)
      showToast(SAVE_ERROR, 'error')
      setSaving(false)
      return
    }
    setSaving(false)
    onClose()
  }

  return (
    <CenteredModal isOpen={isOpen} onClose={onClose} ariaLabel="Note" maxWidth={360} grab={false}>
      <div className="qa-cmp-topbar">
        <span className="ach-note__slot">
          <AchTextAction onClick={onClose}>Cancel</AchTextAction>
        </span>
        <span className="qa-cmp-topbar-title">Note</span>
        <span className="ach-note__slot ach-note__slot--end">
          <AchTextAction disabled={saving} onClick={() => commit(text)}>
            Done
          </AchTextAction>
        </span>
      </div>

      <div className="cm-scroll ach-note">
        <textarea
          className="qa-cmp-textarea"
          rows={4}
          value={text}
          maxLength={NOTE_MAX}
          onChange={(e) => setText(e.target.value)}
          aria-label="Note"
        />
        <div className="ach-note__meta">
          <p className="ach-note__hint">Only you can see this.</p>
          <span className="ach-note__count" aria-live="polite">
            {Array.from(text).length} / {NOTE_MAX}
          </span>
        </div>

        {note ? (
          <AchTextAction
            className="ach-note__delete"
            disabled={saving}
            onClick={() => commit('')}
          >
            Delete note
          </AchTextAction>
        ) : null}

        <AchButton variant="primary" fullWidth disabled={saving} onClick={() => commit(text)}>
          Save
        </AchButton>
      </div>
    </CenteredModal>
  )
}

export default AchievementNoteModal
