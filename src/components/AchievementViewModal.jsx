import React, { useMemo, useState } from 'react'
import CenteredModal from './CenteredModal'
import { AchButton, AchChip, AchTextAction } from './AchUi'
import { filterGames } from '../utils/platformDisplay'
import '../pages/qa/qaComposerModal.css'
import './AchievementViewModal.css'

export const GAME_SORTS = [
  { id: 'recent', label: 'Recently played' },
  { id: 'played', label: 'Most played' },
  { id: 'completion', label: 'Completion' },
  { id: 'title', label: 'A to Z' },
]

export const GAME_FILTERS = [
  { id: 'inProgress', label: 'In progress' },
  { id: 'complete', label: '100% complete' },
  { id: 'thisYear', label: 'Played this year' },
]

/** The flags that are on, as a plain { inProgress, complete, thisYear } object. */
function cleanFlags(flags) {
  const out = {}
  GAME_FILTERS.forEach((f) => {
    out[f.id] = Boolean(flags?.[f.id])
  })
  return out
}

function gamesLabel(n) {
  return n === 1 ? 'Show 1 game' : `Show ${n} games`
}

/**
 * The Games list's View popup: how it is sorted and which games show.
 *
 * Cancel (or the backdrop) discards the choice; Done and the primary button
 * apply it and close. The button counts the games the current choice leaves.
 *
 * Props:
 *   isOpen, onClose
 *   games    every game on the tab, unfiltered
 *   value    { sort, flags } as applied now
 *   onApply  ({ sort, flags }) => void
 */
function AchievementViewModal({ isOpen, onClose, games, value, onApply }) {
  const [sort, setSort] = useState(value.sort)
  const [flags, setFlags] = useState(() => cleanFlags(value.flags))

  // Each time the popup opens it starts from what is applied now.
  const [wasOpen, setWasOpen] = useState(isOpen)
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) {
      setSort(value.sort)
      setFlags(cleanFlags(value.flags))
    }
  }

  const count = useMemo(() => filterGames(games, flags).length, [games, flags])

  const toggle = (id) => setFlags((prev) => ({ ...prev, [id]: !prev[id] }))

  const apply = () => {
    onApply({ sort, flags })
    onClose()
  }

  return (
    <CenteredModal isOpen={isOpen} onClose={onClose} ariaLabel="View" maxWidth={360} grab={false}>
      <div className="qa-cmp-topbar">
        <span className="ach-view__slot">
          <AchTextAction onClick={onClose}>Cancel</AchTextAction>
        </span>
        <span className="qa-cmp-topbar-title">View</span>
        <span className="ach-view__slot ach-view__slot--end">
          <AchTextAction onClick={apply}>Done</AchTextAction>
        </span>
      </div>

      <div className="cm-scroll ach-view">
        <p className="ach-view__label" id="ach-view-sort">
          Sort
        </p>
        <div className="ach-view__chips" role="group" aria-labelledby="ach-view-sort">
          {GAME_SORTS.map((option) => (
            <AchChip
              key={option.id}
              selected={sort === option.id}
              onClick={() => setSort(option.id)}
            >
              {option.label}
            </AchChip>
          ))}
        </div>

        <p className="ach-view__label" id="ach-view-show">
          Show only
        </p>
        <div className="ach-view__chips" role="group" aria-labelledby="ach-view-show">
          {GAME_FILTERS.map((option) => (
            <AchChip
              key={option.id}
              selected={flags[option.id]}
              onClick={() => toggle(option.id)}
            >
              {option.label}
            </AchChip>
          ))}
        </div>

        <AchButton variant="primary" fullWidth disabled={count === 0} onClick={apply}>
          {count === 0 ? 'No games match' : gamesLabel(count)}
        </AchButton>
      </div>
    </CenteredModal>
  )
}

export default AchievementViewModal
