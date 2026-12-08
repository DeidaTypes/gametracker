import { useCallback, useRef } from 'react'

/**
 * Where you were on the Achievements page, kept per history entry so a back
 * navigation from a game puts you in the same place: the platform tab, the
 * sorts, how many rows were loaded and the scroll offset.
 *
 * Stored in sessionStorage under `ach:view:${location.key}`. Every history
 * entry has its own key, so a fresh visit (new key) finds nothing and starts
 * exactly as before. At most MAX_KEYS entries are kept; the oldest go first.
 *
 * Usage:
 *   const { saved, save } = useAchievementsViewState(location.key)
 *   // saved: the value read once on first render, or null. Never changes.
 *   // save({ tab }): merge a patch into the stored value.
 */

const PREFIX = 'ach:view:'
const INDEX_KEY = 'ach:view-index'
const MAX_KEYS = 20

function readJson(storageKey) {
  try {
    const raw = window.sessionStorage.getItem(storageKey)
    if (!raw) return null
    const value = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

function readIndex() {
  try {
    const list = JSON.parse(window.sessionStorage.getItem(INDEX_KEY) || '[]')
    return Array.isArray(list) ? list.filter((k) => typeof k === 'string') : []
  } catch {
    return []
  }
}

function writeValue(storageKey, value) {
  try {
    const storage = window.sessionStorage
    storage.setItem(storageKey, JSON.stringify(value))
    const index = readIndex().filter((k) => k !== storageKey)
    index.push(storageKey)
    while (index.length > MAX_KEYS) storage.removeItem(index.shift())
    storage.setItem(INDEX_KEY, JSON.stringify(index))
  } catch {
    // Private mode or a full quota: the page simply starts fresh next time.
  }
}

export default function useAchievementsViewState(locationKey) {
  const storageKey = `${PREFIX}${locationKey}`
  const initial = useRef(undefined)
  if (initial.current === undefined) initial.current = readJson(storageKey)
  const latest = useRef(initial.current)

  const save = useCallback(
    (patch) => {
      latest.current = { ...latest.current, ...patch }
      writeValue(storageKey, latest.current)
    },
    [storageKey],
  )

  return { saved: initial.current, save }
}
