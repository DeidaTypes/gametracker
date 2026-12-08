import React, { useEffect, useMemo, useState } from 'react'
import { Plus, X } from 'lucide-react'
import CenteredModal from './CenteredModal'
import { AchButton, AchChip, AchIconButton, AchTextAction } from './AchUi'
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

  const toggle = (id) => setFlags((prev) => ({ ...prev, [id]: !prev[id] }))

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

        <p className="ach-view__label" id="ach-view-group">
          Group by
        </p>
        <div className="ach-view__chips" role="group" aria-labelledby="ach-view-group">
          {GAME_GROUPS.map((option) => (
            <AchChip
              key={option.id}
              selected={group === option.id}
              onClick={() => setGroup(option.id)}
            >
              {option.label}
            </AchChip>
          ))}
        </div>

        <p className="ach-view__label" id="ach-view-show">
          Show only
        </p>
        <div className="ach-view__chips" role="group" aria-labelledby="ach-view-show">
          {filters.map((option) => (
            <AchChip
              key={option.id}
              selected={flags[option.id]}
              onClick={() => toggle(option.id)}
            >
              {option.label}
            </AchChip>
          ))}
        </div>

        {isOwnProfile ? (
          <>
            <p className="ach-view__label" id="ach-view-saved">
              Saved views
            </p>
            {views.length > 0 ? (
              <ul className="ach-view__views" aria-labelledby="ach-view-saved">
                {views.map((view) => (
                  <li key={view.id} className="ach-view__view">
                    <span className="ach-view__view-name">{view.name}</span>
                    <AchTextAction
                      disabled={!validViewConfig(view.config)}
                      onClick={() => applyView(view)}
                    >
                      Apply
                    </AchTextAction>
                    <AchIconButton
                      label="Delete view"
                      icon={<X aria-hidden="true" />}
                      onClick={() => removeView(view)}
                    />
                  </li>
                ))}
              </ul>
            ) : null}

            {adding ? (
              <div className="ach-view__add">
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
                <AchButton
                  variant="primary"
                  disabled={saving || trimmed.length < 1}
                  onClick={submitView}
                >
                  Save
                </AchButton>
              </div>
            ) : (
              <AchButton
                fullWidth
                icon={<Plus />}
                onClick={() => {
                  setAdding(true)
                  setFull(false)
                }}
              >
                Save this view
              </AchButton>
            )}
            {full ? <p className="ach-view__error">{VIEWS_FULL}</p> : null}
          </>
        ) : null}

        <AchButton
          variant="primary"
          fullWidth
          className="ach-view__apply"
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
