import React, { useState, useEffect } from 'react'
import { submitReport } from '../services/reportService'
import { showToast } from './Toast'
import CenteredModal from './CenteredModal'
import { hapticImpact } from '../utils/haptics'
import './ReportSheet.css'

const REASONS = [
  { value: 'spam',            label: 'Spam' },
  { value: 'harassment',      label: 'Harassment or bullying' },
  { value: 'hate_speech',     label: 'Hate speech' },
  { value: 'sexual_content',  label: 'Sexual content' },
  { value: 'violence',        label: 'Violence or threats' },
  { value: 'self_harm',       label: 'Self-harm or suicide' },
  { value: 'misinformation',  label: 'Misinformation' },
  { value: 'other',           label: 'Something else' },
]

const SPOILER_REASON = { value: 'unmarked_spoiler', label: 'Unmarked spoiler' }

function reasonsFor(contentType) {
  if (contentType === 'question' || contentType === 'answer') {
    return [SPOILER_REASON, ...REASONS]
  }
  return REASONS
}

const DETAILS_MAX = 280

// What the dialog calls each kind of content. A type not listed here gets its
// own name capitalised, with underscores read as spaces.
const CONTENT_LABELS = {
  post: 'Post',
  post_reply: 'Post reply',
}

function contentLabel(contentType) {
  if (!contentType) return 'Content'
  if (CONTENT_LABELS[contentType]) return CONTENT_LABELS[contentType]
  const spaced = String(contentType).replace(/_/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

/**
 * Shared report dialog — presented as a centered popup (CenteredModal).
 *
 * Props:
 *   isOpen      – boolean
 *   onClose     – () => void
 *   contentType – 'review' | 'comment' | 'message' | 'profile' | 'list' | 'question' | 'answer'
 *                 | 'post' | 'post_reply'
 *   contentId   – uuid string of the content being reported
 */
function ReportSheet({ isOpen, onClose, contentType, contentId, onSubmitted }) {
  const [selectedReason, setSelectedReason] = useState('')
  const [details, setDetails] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // Reset form state each time the dialog opens so stale reason/details
  // from a previous report don't bleed into the next one.
  useEffect(() => {
    if (isOpen) {
      setSelectedReason('')
      setDetails('')
      setSubmitting(false)
    }
  }, [isOpen])

  const handleSubmit = async () => {
    if (!selectedReason || submitting) return
    setSubmitting(true)
    try {
      const result = await submitReport({
        contentType,
        contentId,
        reason: selectedReason,
        details,
      })
      // One Medium tap for a report sent; callers (Q&A) must not add their own.
      hapticImpact('Medium')
      if (onSubmitted) {
        onSubmitted(result)
      } else if (result.alreadyReported) {
        showToast('Already reported', 'info', null, null, 'flag', { sub: "We're reviewing it" })
      } else {
        showToast('Report submitted', 'success', null, null, 'flag', { sub: "We'll review it within 24 hours" })
      }
      onClose()
    } catch (err) {
      console.error('[ReportSheet] submit failed:', err)
      showToast("Couldn't submit your report", 'error', null, null, null, { sub: 'Try again' })
    } finally {
      setSubmitting(false)
    }
  }

  const reasons = reasonsFor(contentType)

  const displayType = contentLabel(contentType)

  return (
    <CenteredModal
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel={`Report ${displayType}`}
      maxWidth={420}
      className="report-sheet"
    >
      <div className="report-sheet__header">
        <h2 className="report-sheet__title">Report {displayType.toLowerCase()}</h2>
        <p className="report-sheet__subtitle">
          Help us keep Checkpoint safe. Reports are private.
        </p>
      </div>

      <div className="report-sheet__scroll cm-scroll">
        <div className="report-sheet__reasons" role="radiogroup" aria-label="Reason for report">
          {reasons.map(({ value, label }) => (
            <label key={value} className="report-sheet__reason-row">
              <input
                type="radio"
                name="report-reason"
                value={value}
                checked={selectedReason === value}
                onChange={() => setSelectedReason(value)}
                className="report-sheet__radio"
              />
              <span className="report-sheet__reason-label">{label}</span>
            </label>
          ))}
        </div>

        <div className="report-sheet__details-wrap">
          <label className="report-sheet__details-label" htmlFor="report-details">
            Tell us more <span className="report-sheet__details-optional">(optional)</span>
          </label>
          <textarea
            id="report-details"
            className="report-sheet__details-input"
            value={details}
            onChange={(e) => setDetails(e.target.value.slice(0, DETAILS_MAX))}
            placeholder="Add any additional context…"
            rows={3}
            maxLength={DETAILS_MAX}
          />
          <span className="report-sheet__char-count" aria-live="polite">
            {details.length}/{DETAILS_MAX}
          </span>
        </div>
      </div>

      <div className="report-sheet__actions">
        <button
          type="button"
          className="report-sheet__btn report-sheet__btn--cancel"
          onClick={onClose}
          disabled={submitting}
        >
          Cancel
        </button>
        <button
          type="button"
          className="report-sheet__btn report-sheet__btn--submit"
          onClick={handleSubmit}
          disabled={!selectedReason || submitting}
        >
          {submitting ? 'Submitting…' : 'Submit Report'}
        </button>
      </div>
    </CenteredModal>
  )
}

export default ReportSheet
