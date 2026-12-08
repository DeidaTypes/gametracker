import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Plus } from 'lucide-react'
import CenteredModal from './CenteredModal'
import AchievementCollectionModal, { useCollectionList } from './AchievementCollectionModal'
import InlineErrorBanner from './InlineErrorBanner'
import Skeleton from './Skeleton'
import { AchButton, AchTextAction } from './AchUi'
import { showToast } from './Toast'
import {
  addToCollection,
  getPlatformCollectionItemsCached,
  peekPlatformCollectionItems,
  removeFromCollection,
} from '../services/platformService'
import { hapticImpact } from '../utils/haptics'
import { itemKey } from '../utils/platformDisplay'
import '../pages/qa/qaComposerModal.css'
import '../pages/AchievementsPage.css'
import './AchievementCollectPickerModal.css'

const SAVE_ERROR = "Couldn't save. Try again."
const FULL_ERROR = 'That collection is full (100)'
const LOAD_ERROR = "Couldn't load. Tap to retry."
const EMPTY = new Map()

/** { provider, gameId, achievementId } of an achievement, as the services take them. */
function itemRef({ provider, gameId, achievementId }) {
  return { provider, gameId, achievementId }
}

/** collection id -> whether the item is in it, for every collection whose items are cached. */
function seedMembership(collections, key) {
  const map = new Map()
  if (!key) return map
  for (const collection of collections) {
    const items = peekPlatformCollectionItems(collection.id)
    if (items) map.set(collection.id, items.some((entry) => itemKey(entry) === key))
  }
  return map
}

/**
 * The signed-in player's collections and which of them hold one achievement.
 * Both reads start from their peeks (a remount paints at once) and are then
 * refreshed by the cached readers. `toggle` is optimistic: the check changes
 * at once and goes back, with a toast, when the write fails.
 *
 * There is no "which collections hold this item" read, so each collection's
 * cached item list is read (and only while `enabled`).
 *
 * @param {string|null} userId the owner (always the signed-in player here)
 * @param {object|null} item an achievement row (provider, gameId, achievementId)
 * @param {boolean} enabled read only while the popup or tile needs it
 */
export function useCollectionMembership(userId, item, enabled) {
  const list = useCollectionList(userId, enabled)
  const key = item ? itemKey(item) : ''
  const ref = useMemo(() => (item ? itemRef(item) : null), [item])
  const ids = useMemo(() => list.items.map((c) => c.id), [list.items])
  const idsKey = ids.join('|')

  const [reads, setReads] = useState({ key: '', map: EMPTY })
  const current = reads.key === key ? reads.map : null
  const member = useMemo(() => {
    if (!enabled || !key) return EMPTY
    const seeded = seedMembership(list.items, key)
    if (!current) return seeded
    for (const [id, value] of current) seeded.set(id, value)
    return seeded
  }, [enabled, key, list.items, current])

  const setOne = useCallback(
    (id, value) => {
      setReads((prev) => {
        const base = prev.key === key ? prev.map : seedMembership(list.items, key)
        if (base.get(id) === value) return prev.key === key ? prev : { key, map: base }
        const next = new Map(base)
        next.set(id, value)
        return { key, map: next }
      })
    },
    [key, list.items],
  )

  // Refresh each collection's cached items (a cache hit costs nothing).
  const writing = useRef(0)
  useEffect(() => {
    if (!enabled || !key || !idsKey) return undefined
    let alive = true
    // Keyed by the ids (not the list), so a count change does not read again.
    idsKey.split('|').forEach((id) => {
      getPlatformCollectionItemsCached(id)
        .then((items) => {
          if (!alive || writing.current > 0) return
          setReads((prev) => {
            const value = items.some((entry) => itemKey(entry) === key)
            const base = prev.key === key ? prev.map : new Map()
            if (base.get(id) === value) return prev.key === key ? prev : { key, map: base }
            const next = new Map(base)
            next.set(id, value)
            return { key, map: next }
          })
        })
        .catch((err) => console.error('[achievements] collection items failed:', err))
    })
    return () => {
      alive = false
    }
  }, [enabled, key, idsKey])

  const busy = useRef(new Set())
  const bump = useCallback(
    (id, delta) => {
      list.mutate((items) =>
        items.map((c) =>
          c.id === id ? { ...c, itemCount: Math.max(0, c.itemCount + delta), updatedAt: new Date().toISOString() } : c,
        ),
      )
    },
    [list],
  )

  const toggle = useCallback(
    async (id) => {
      if (!ref || busy.current.has(id)) return
      busy.current.add(id)
      writing.current += 1
      const was = member.get(id) === true
      hapticImpact('Light')
      setOne(id, !was)
      try {
        if (was) await removeFromCollection(id, ref)
        else await addToCollection(id, ref)
        bump(id, was ? -1 : 1)
      } catch (err) {
        console.error('[achievements] collect failed:', err)
        setOne(id, was)
        showToast(err?.message === 'collection_full' ? FULL_ERROR : SAVE_ERROR, 'error')
      } finally {
        writing.current -= 1
        busy.current.delete(id)
      }
    },
    [ref, member, setOne, bump],
  )

  // A collection that was just made, with the item already in it.
  const addToCreated = useCallback(
    async (created) => {
      if (!ref) return
      list.mutate((items) => [{ ...created, itemCount: 1 }, ...items.filter((c) => c.id !== created.id)])
      writing.current += 1
      setOne(created.id, true)
      try {
        await addToCollection(created.id, ref)
      } catch (err) {
        console.error('[achievements] collect failed:', err)
        setOne(created.id, false)
        list.mutate((items) => items.map((c) => (c.id === created.id ? { ...c, itemCount: 0 } : c)))
        showToast(err?.message === 'collection_full' ? FULL_ERROR : SAVE_ERROR, 'error')
      } finally {
        writing.current -= 1
      }
    },
    [ref, list, setOne],
  )

  let inAny = false
  for (const value of member.values()) if (value) inAny = true

  return useMemo(
    () => ({ list, member, inAny, toggle, addToCreated }),
    [list, member, inAny, toggle, addToCreated],
  )
}

function RowSkeletons() {
  return (
    <div className="ach-collect__list" aria-hidden="true">
      {[0, 1].map((i) => (
        <div key={i} className="ach-collect__row ach-collect__row--sk">
          <Skeleton width="55%" height={15} />
        </div>
      ))}
    </div>
  )
}

/**
 * The "Add to collection" popup (opened from the achievement popup's Collect
 * tile). One row per collection with a check when the achievement is in it;
 * a tap adds or removes at once. "New collection" opens the create popup and
 * puts the achievement in what it makes. Done closes.
 *
 * Props:
 *   isOpen, onClose
 *   collect   useCollectionMembership(...) of the achievement being shown
 */
function AchievementCollectPickerModal({ isOpen, onClose, collect }) {
  const { list, member, toggle, addToCreated } = collect
  const [createOpen, setCreateOpen] = useState(false)

  // The create popup sits over this one: Escape closes only the top one.
  const createOpenRef = useRef(false)
  createOpenRef.current = createOpen
  const closePicker = useCallback(() => {
    if (!createOpenRef.current) onClose()
  }, [onClose])

  return (
    <>
      <CenteredModal isOpen={isOpen} onClose={closePicker} ariaLabel="Add to collection" maxWidth={360} grab={false}>
        <div className="qa-cmp-topbar">
          <span className="ach-collect__slot" aria-hidden="true" />
          <span className="qa-cmp-topbar-title">Add to collection</span>
          <span className="ach-collect__slot ach-collect__slot--end">
            <AchTextAction onClick={onClose}>Done</AchTextAction>
          </span>
        </div>

        <div className="cm-scroll ach-collect">
          {list.error ? (
            <InlineErrorBanner message={LOAD_ERROR} onRetry={list.retry} />
          ) : !list.loaded ? (
            <RowSkeletons />
          ) : list.items.length > 0 ? (
            <div className="ach-collect__list">
              {list.items.map((collection) => {
                const on = member.get(collection.id) === true
                const n = collection.itemCount
                return (
                  <button
                    key={collection.id}
                    type="button"
                    className="ach-page__row ach-collect__row"
                    aria-pressed={on}
                    onClick={() => toggle(collection.id)}
                  >
                    <span className="ach-page__row-text">
                      <span className="ach-page__row-name">{collection.title}</span>
                      <span className="ach-page__row-sub">
                        {n} {n === 1 ? 'achievement' : 'achievements'}
                      </span>
                    </span>
                    <span className="ach-collect__check" aria-hidden="true">
                      {on ? <Check size={20} /> : null}
                    </span>
                  </button>
                )
              })}
            </div>
          ) : (
            <p className="ach-collect__note">No collections yet</p>
          )}

          <AchButton fullWidth icon={<Plus />} onClick={() => setCreateOpen(true)}>
            New collection
          </AchButton>
        </div>
      </CenteredModal>

      <AchievementCollectionModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        onSaved={addToCreated}
      />
    </>
  )
}

export default AchievementCollectPickerModal
