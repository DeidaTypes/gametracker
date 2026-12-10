import React, { useEffect, useMemo, useState } from 'react'
import { Check, X } from 'lucide-react'
import CenteredModal from './CenteredModal'
import { AchButton, AchIconButton, AchTextAction } from './AchUi'
import { showToast } from './Toast'
import {
  deleteSavedView,
  listSavedViewsCached,
  peekSavedViews,
  saveView,
} from '../services/platformService'
import { filterGames, validViewConfig } from '../utils/platformDisplay'
import '../pages/qa/qaComposerModal.css'
import './AchievementViewModal.css'

export const GAME_SORTS = [
  { id: 'recent', label: 'Recently played' },
  { id: 'played', label: 'Most played' },
  { id: 'completion', label: 'Completion' },
  { id: 'title', label: 'A to Z' },
]

export const GAME_GROUPS = [
  { id: 'none', label: 'None' },
  { id: 'year', label: 'Year played' },
  { id: 'progress', label: 'Progress' },
]

export const GAME_FILTERS = [
  { id: 'inProgress', label: 'In progress' },
  { id: 'complete', label: '100% complete' },
  { id: 'thisYear', label: 'Played this year' },
  { id: 'goal', label: 'Going for 100%' },
  { id: 'hidden', label: 'Hidden', ownerOnly: true },
]

const VIEW_NAME_MAX = 40
const SAVE_ERROR = "Couldn't save. Try again."
const VIEWS_FULL = 'You can keep 10 views. Delete one first.'

/** The flags that are on, as a plain { inProgress, ..., hidden } object. */
function cleanFlags(flags) {
  const out = {}
  GAME_FILTERS.forEach((f) => {
    out[f.id] = Boolean(flags?.[f.id])
  })
  return out
}

/** Only the flags that are on, the shape a saved view stores. */
function onFlags(flags) {
  const out = {}
  GAME_FILTERS.forEach((f) => {
    if (flags?.[f.id]) out[f.id] = true
  })
  return out
}

function gamesLabel(n) {
  return n === 1 ? 'Show 1 game' : `Show ${n} games`
}

const DEFAULT_SORT = 'recent'
const DEFAULT_GROUP = 'none'

// Short labels so three segments fit on one line; the full label stays the
// accessible name.
const GROUP_SHORT = { none: 'None', year: 'Year', progress: 'Progress' }

const ARROW_STEP = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }

/** Arrow keys move the choice (and focus) through a radiogroup, wrapping. */
function moveChoice(e, ids, current, choose) {
  const step = ARROW_STEP[e.key]
  if (!step) return
  e.preventDefault()
  const at = Math.max(0, ids.indexOf(current))
  const to = (at + step + ids.length) % ids.length
  choose(ids[to])
  e.currentTarget.querySelectorAll('[role="radio"]')[to]?.focus()
}

/** "Completion · 2 filters" from a saved view's real settings. */
function viewSummary(view) {
  const config = validViewConfig(view.config)
  if (!config) return ''
  const sortLabel = GAME_SORTS.find((s) => s.id === config.sort)?.label || ''
  const n = GAME_FILTERS.filter((f) => config.flags[f.id]).length
  const filtersLabel = n === 0 ? '' : n === 1 ? '1 filter' : `${n} filters`
  return [sortLabel, filtersLabel].filter(Boolean).join(' \u00b7 ')
}

/**
 * The Games list's View popup: how it is sorted and grouped, which games
 * show, and (on your own page) your saved views.
 *
 * Cancel (or the backdrop) discards the choice; Done and the primary button
 * apply it and close. The button counts the games the current choice leaves.
 * Applying a saved view only fills in the choice (and the count); the popup
 * stays open.
 *
 * Props:
 *   isOpen, onClose
 *   games         every game on the tab, unfiltered, with their choices merged in
 *   value         { sort, group, flags } as applied now
 *   onApply       ({ sort, group, flags }) => void
 *   userId        whose page this is
 *   isOwnProfile  shows "Hidden" and "Saved views"
 */
function AchievementViewModal({ isOpen, onClose, games, value, onApply, userId, isOwnProfile }) {
  const [sort, setSort] = useState(value.sort)
  const [group, setGroup] = useState(value.group)
  const [flags, setFlags] = useState(() => cleanFlags(value.flags))

  const [views, setViews] = useState(() => (userId ? peekSavedViews(userId) : undefined) || [])
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [full, setFull] = useState(false)

  // Each time the popup opens it starts from what is applied now.
  const [wasOpen, setWasOpen] = useState(isOpen)
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) {
      setSort(value.sort)
      setGroup(value.group)
      setFlags(cleanFlags(value.flags))
      setAdding(false)
      setName('')
      setSaving(false)
      setFull(false)
    }
  }

  // Your saved views, read each time the popup opens (the peek is on screen first).
  useEffect(() => {
    if (!isOpen || !isOwnProfile || !userId) return undefined
    let alive = true
    const warm = peekSavedViews(userId)
    if (warm) setViews(warm)
    listSavedViewsCached(userId)
      .then((list) => {
        if (alive) setViews(list)
      })
      .catch((err) => {
        console.error('[achievements] saved views failed:', err)
      })
    return () => {
      alive = false
    }
  }, [isOpen, isOwnProfile, userId])

  const filters = GAME_FILTERS.filter((f) => !f.ownerOnly || isOwnProfile)
  const count = useMemo(() => filterGames(games, flags).length, [games, flags])
  // How many games each filter matches on its own, by the same logic as above.
  const filterCounts = useMemo(() => {
    const out = {}
    GAME_FILTERS.forEach((f) => {
      if (f.ownerOnly && !isOwnProfile) return
      out[f.id] = filterGames(games, { [f.id]: true }).length
    })
    return out
  }, [games, isOwnProfile])
  const dirty =
    sort !== DEFAULT_SORT || group !== DEFAULT_GROUP || GAME_FILTERS.some((f) => flags[f.id])

  const toggle = (id) => setFlags((prev) => ({ ...prev, [id]: !prev[id] }))

  const reset = () => {
    setSort(DEFAULT_SORT)
    setGroup(DEFAULT_GROUP)
    setFlags(cleanFlags({}))
  }

  const apply = () => {
    onApply({ sort, group, flags })
    onClose()
  }

  const applyView = (view) => {
    const config = validViewConfig(view.config)
    if (!config) return
    setSort(config.sort)
    setGroup(config.group)
    const next = cleanFlags(config.flags)
    // A visitor never has the Hidden flag.
    if (!isOwnProfile) next.hidden = false
    setFlags(next)
  }

  const removeView = async (view) => {
    const before = views
    setViews((prev) => prev.filter((v) => v.id !== view.id))
    setFull(false)
    try {
      await deleteSavedView(view.id)
    } catch (err) {
      console.error('[achievements] delete view failed:', err)
      setViews(before)
      showToast(SAVE_ERROR, 'error')
    }
  }

  const trimmed = name.trim()
  const submitView = async () => {
    if (saving || trimmed.length < 1) return
    setSaving(true)
    setFull(false)
    try {
      const saved = await saveView(trimmed, { sort, group, flags: onFlags(flags) })
      setViews((prev) => [saved, ...prev.filter((v) => v.id !== saved.id && v.name !== saved.name)])
      setAdding(false)
      setName('')
    } catch (err) {
      if (err?.message === 'views_full') {
        setFull(true)
      } else {
        console.error('[achievements] save view failed:', err)
        showToast(SAVE_ERROR, 'error')
      }
    }
    setSaving(false)
  }

  const sortIds = GAME_SORTS.map((o) => o.id)
  const groupIds = GAME_GROUPS.map((o) => o.id)
  const showViews = isOwnProfile && (views.length > 0 || adding)

  return (
    <CenteredModal isOpen={isOpen} onClose={onClose} ariaLabel="View" maxWidth={360} grab={false}>
      <div className="qa-cmp-topbar ach-view__bar">
        <span className="ach-view__slot">
          <AchTextAction className="ach-view__bar-btn" onClick={onClose}>
            Cancel
          </AchTextAction>
        </span>
        <span className="qa-cmp-topbar-title">View</span>
        <span className="ach-view__slot ach-view__slot--end">
          <AchTextAction className="ach-view__bar-btn ach-view__bar-btn--done" onClick={apply}>
            Done
          </AchTextAction>
        </span>
      </div>

      <div className="cm-scroll ach-view">
        <p className="ach-view__label" id="ach-view-sort">
          Sort by
        </p>
        <div
          className="ach-view__group"
          role="radiogroup"
          aria-labelledby="ach-view-sort"
          onKeyDown={(e) => moveChoice(e, sortIds, sort, setSort)}
        >
          {GAME_SORTS.map((option) => {
            const on = sort === option.id
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                className="ach-view__row"
                onClick={() => setSort(option.id)}
              >
                <span className="ach-view__row-text">{option.label}</span>
                <Check className="ach-view__tick" aria-hidden="true" strokeWidth={2.4} />
              </button>
            )
          })}
        </div>

        <p className="ach-view__label" id="ach-view-group">
          Group by
        </p>
        <div
          className="ach-view__seg"
          role="radiogroup"
          aria-labelledby="ach-view-group"
          onKeyDown={(e) => moveChoice(e, groupIds, group, setGroup)}
        >
          {GAME_GROUPS.map((option) => {
            const on = group === option.id
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={option.label}
                tabIndex={on ? 0 : -1}
                className="ach-view__seg-option"
                onClick={() => setGroup(option.id)}
              >
                {GROUP_SHORT[option.id] || option.label}
              </button>
            )
          })}
        </div>

        <p className="ach-view__label" id="ach-view-show">
          Show only
        </p>
        <div className="ach-view__group" role="group" aria-labelledby="ach-view-show">
          {filters.map((option) => {
            const n = filterCounts[option.id]
            return (
              <button
                key={option.id}
                type="button"
                role="checkbox"
                aria-checked={Boolean(flags[option.id])}
                aria-label={`${option.label}, ${n === 1 ? '1 game' : `${n} games`}`}
                className="ach-view__row"
                onClick={() => toggle(option.id)}
              >
                <span className="ach-view__row-text">{option.label}</span>
                <span className="ach-view__count" aria-hidden="true">
                  {n}
                </span>
                <span className="ach-view__box" aria-hidden="true">
                  <Check className="ach-view__box-tick" strokeWidth={2.4} />
                </span>
              </button>
            )
          })}
        </div>

        {isOwnProfile ? (
          <>
            <div className="ach-view__label ach-view__label--action">
              <span id="ach-view-saved">Saved views</span>
              <AchTextAction
                className="ach-view__head-action"
                disabled={adding}
                onClick={() => {
                  setAdding(true)
                  setFull(false)
                }}
              >
                Save current
              </AchTextAction>
            </div>
            {showViews ? (
              <ul className="ach-view__group ach-view__views" aria-labelledby="ach-view-saved">
                {adding ? (
                  <li className="ach-view__add">
                    <input
                      className="ach-view__name"
                      type="text"
                      value={name}
                      maxLength={VIEW_NAME_MAX}
                      placeholder="View name"
                      aria-label="View name"
                      autoFocus
                      onChange={(e) => setName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') submitView()
                      }}
                    />
                    <AchTextAction
                      className="ach-view__inline-action"
                      disabled={saving || trimmed.length < 1}
                      onClick={submitView}
                    >
                      Save
                    </AchTextAction>
                    <AchTextAction
                      className="ach-view__inline-action ach-view__inline-action--quiet"
                      onClick={() => {
                        setAdding(false)
                        setName('')
                        setFull(false)
                      }}
                    >
                      Cancel
                    </AchTextAction>
                  </li>
                ) : null}
                {views.map((view) => {
                  const valid = Boolean(validViewConfig(view.config))
                  const summary = viewSummary(view)
                  return (
                    <li key={view.id} className="ach-view__view">
                      <button
                        type="button"
                        className="ach-view__row ach-view__view-apply"
                        disabled={!valid}
                        onClick={() => applyView(view)}
                      >
                        <span className="ach-view__row-text">{view.name}</span>
                        {summary ? <span className="ach-view__count">{summary}</span> : null}
                      </button>
                      <AchIconButton
                        className="ach-view__delete"
                        label={`Delete view ${view.name}`}
                        icon={<X aria-hidden="true" />}
                        onClick={() => removeView(view)}
                      />
                    </li>
                  )
                })}
              </ul>
            ) : null}
            {full ? <p className="ach-view__error">{VIEWS_FULL}</p> : null}
          </>
        ) : null}
      </div>

      <div className="ach-view__foot">
        {dirty ? (
          <AchTextAction className="ach-view__reset" onClick={reset}>
            Reset
          </AchTextAction>
        ) : null}
        <AchButton
          variant="primary"
          className="ach-view__go"
          disabled={count === 0}
          onClick={apply}
        >
          {count === 0 ? 'No games match' : gamesLabel(count)}
        </AchButton>
      </div>
    </CenteredModal>
  )
}

export default AchievementViewModal
