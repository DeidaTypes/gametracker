import React from 'react'
import CenteredModal from './CenteredModal'
import { isPlausibleTimeToBeat } from '../services/timeToBeatService'
import './TimeToBeatSheet.css'

// Weekend line — derived from IGDB `normally` (main-story) seconds.
// Returns null when there is no main-story time so the line is omitted.
function weekendLine(ttb) {
  if (!ttb?.normallySeconds) return null
  const h = ttb.normallySeconds / 3600
  if (h <= 15) return 'Fits a weekend'
  if (h <= 25) return 'A long weekend'
  return 'Longer than a weekend'
}

function formatTtbHours(seconds) {
  return seconds != null ? `${Math.round(seconds / 3600)}h` : '\u2014'
}

/**
 * Time to beat in a centered popup: Rushed / Main story / Completionist from
 * IGDB game_time_to_beats, plus the weekend line. Renders no numbers unless
 * isPlausibleTimeToBeat accepts them.
 */
export default function TimeToBeatSheet({ isOpen, onClose, ttb }) {
  const hasTtb = isPlausibleTimeToBeat(ttb)
  const weekendText = hasTtb ? weekendLine(ttb) : null

  return (
    <CenteredModal
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="Time to beat"
      maxWidth={400}
      className="tbs-card"
    >
      <header className="tbs-top">
        <span aria-hidden="true" />
        <h2 className="tbs-top__title text-title">Time to beat</h2>
        <button type="button" className="tbs-top__done" onClick={onClose}>
          Done
        </button>
      </header>

      {hasTtb ? (
        <div className="cm-scroll tbs-body">
          <div className="tbs-cols">
            {[
              ['Rushed', ttb.hastilySeconds],
              ['Main story', ttb.normallySeconds],
              ['Completionist', ttb.completelySeconds],
            ].map(([label, seconds]) => (
              <div className="tbs-col" key={label}>
                <span className={`tbs-num${label === 'Main story' ? ' tbs-num--main' : ''}`}>
                  {formatTtbHours(seconds)}
                </span>
                <span className="tbs-label">{label}</span>
              </div>
            ))}
          </div>
          {weekendText && (
            <p className="tbs-fit">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
              <span>{weekendText}</span>
            </p>
          )}
        </div>
      ) : null}
    </CenteredModal>
  )
}
