import React, { useCallback, useEffect, useId, useMemo, useState } from 'react'
import CenteredModal from './CenteredModal'
import IOSSwitch from './IOSSwitch'
import { AchButton, AchTextAction } from './AchUi'
import { useConfirmSheet } from './ConfirmSheet'
import { showToast } from './Toast'
import { runAfterSlide } from '../motion/xMotion'
import {
  createCollection,
  deleteCollection,
  getPlatformCollectionsCached,
  peekPlatformCollections,
  updateCollection,
} from '../services/platformService'
import '../pages/qa/qaComposerModal.css'
import './AchievementCollectionModal.css'

const TITLE_MAX = 60
const DESCRIPTION_MAX = 280
const SAVE_ERROR = "Couldn't save. Try again."
const FULL_ERROR = 'You can keep 30 collections. Delete one first.'
const CHANGED_EVENT = 'platforms:changed'
const NONE = []

/** True when two read results hold the same data. */
function sameValue(a, b) {
  if (a === b) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

/**
 * A player's collections, newest change first. Everyone reads them (the server
 * hands a visitor the public ones only). The first render paints from the
 * peek, so a remount (back navigation) has no placeholder; the cached reader
 * then refreshes it, and again whenever any platform write announces itself.
 *
 * @param {string|null} userId
 * @param {boolean} [enabled]
 * @returns {{
 *   items: Array,         the collections ([] until loaded)
 *   loaded: boolean,      there is something to paint (a peek or a read)
 *   fresh: boolean,       a read has answered since this mount
 *   error: boolean,       nothing to paint and the read failed
 *   retry: () => void,
 *   mutate: (fn: (items: Array) => Array) => void   change the painted list at once
 * }}
 */
export function useCollectionList(userId, enabled = true) {
  const on = Boolean(userId) && enabled
  const [state, setState] = useState(() => {
    const warm = on ? peekPlatformCollections(userId) : undefined
    return warm
      ? { userId, items: warm, fresh: false, error: false }
      : { userId: null, items: NONE, fresh: false, error: false }
  })
  const [retry, setRetry] = useState(0)

  // Turned on after the first render (a popup that opens later): the peek is
  // on screen at once, not after the read.
  if (on && state.userId !== userId) {
    const warm = peekPlatformCollections(userId)
    if (warm) setState({ userId, items: warm, fresh: false, error: false })
  }

  useEffect(() => {
    if (!on) return undefined
    let alive = true
    const load = (force) => {
      const painted = peekPlatformCollections(userId) !== undefined
      getPlatformCollectionsCached(userId, { force })
        .then((items) => {
          if (!alive) return
          runAfterSlide(
            () => {
              if (!alive) return
              setState((prev) =>
                prev.userId === userId && prev.fresh && !prev.error && sameValue(prev.items, items)
                  ? prev
                  : { userId, items, fresh: true, error: false },
              )
            },
            { placeholder: !painted },
          )
        })
        .catch((err) => {
          console.error('[achievements] collections failed:', err)
          // A list already on screen stays (and is not "fresh"); the error is
          // only for an empty page.
          if (!alive) return
          setState((prev) =>
            prev.userId === userId ? prev : { userId, items: NONE, fresh: true, error: true },
          )
        })
    }
    load(retry > 0)
    const onChanged = () => load(false)
    window.addEventListener(CHANGED_EVENT, onChanged)
    return () => {
      alive = false
      window.removeEventListener(CHANGED_EVENT, onChanged)
    }
  }, [on, userId, retry])

  const mutate = useCallback(
    (fn) => {
      setState((prev) => (prev.userId === userId ? { ...prev, items: fn(prev.items) } : prev))
    },
    [userId],
  )
  const again = useCallback(() => setRetry((n) => n + 1), [])

  const mine = on && state.userId === userId
  return useMemo(
    () => ({
      items: mine ? state.items : NONE,
      loaded: mine,
      fresh: mine && state.fresh,
      error: mine && state.error,
      retry: again,
      mutate,
    }),
    [mine, state, again, mutate],
  )
}

/**
 * The collection popup: create (no `collection`) or edit. Cancel (or the
 * backdrop) discards; Done and the primary button both save and close. A failed
 * save keeps the popup open and says so; a full account (30) says it inline.
 *
 * Props:
 *   isOpen, onClose
 *   collection  the collection being edited, or null/undefined to create
 *   onSaved     (collection) => void, after a create (the new one) or an edit
 *   onDeleted   (collection) => void, after Delete collection was confirmed
 */
function AchievementCollectionModal({ isOpen, onClose, collection, onSaved, onDeleted }) {
  const editing = Boolean(collection)
  const [title, setTitle] = useState(collection?.title ?? '')
  const [description, setDescription] = useState(collection?.description ?? '')
  const [isPublic, setIsPublic] = useState(collection?.isPublic === true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [confirm, confirmSheet] = useConfirmSheet()
  const ids = useId()

  // Each time the popup opens it starts from what is saved (or empty).
  const [wasOpen, setWasOpen] = useState(isOpen)
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) {
      setTitle(collection?.title ?? '')
      setDescription(collection?.description ?? '')
      setIsPublic(collection?.isPublic === true)
      setSaving(false)
      setError('')
    }
  }

  const heading = editing ? 'Edit collection' : 'New collection'
  const cleanTitle = title.trim()
  const canSave = cleanTitle.length > 0 && !saving

  const submit = async () => {
    if (!canSave) return
    const cleanDescription = description.trim()
    setSaving(true)
    setError('')
    try {
      if (editing) {
        const unchanged =
          cleanTitle === collection.title &&
          cleanDescription === (collection.description || '') &&
          isPublic === (collection.isPublic === true)
        if (!unchanged) {
          await updateCollection(collection.id, {
            title: cleanTitle,
            description: cleanDescription,
            isPublic,
          })
          onSaved?.({ ...collection, title: cleanTitle, description: cleanDescription, isPublic })
        }
      } else {
        const created = await createCollection({ title: cleanTitle, description: cleanDescription, isPublic })
        onSaved?.(created)
      }
    } catch (err) {
      if (err?.message === 'collections_full') {
        setError(FULL_ERROR)
      } else {
        console.error('[achievements] collection save failed:', err)
        showToast(SAVE_ERROR, 'error')
      }
      setSaving(false)
      return
    }
    setSaving(false)
    onClose()
  }

  const remove = async () => {
    if (saving || !editing) return
    const ok = await confirm({
      title: 'Delete this collection?',
      message: 'The achievements themselves are not affected.',
      confirmLabel: 'Delete',
    })
    if (!ok) return
    setSaving(true)
    try {
      await deleteCollection(collection.id)
    } catch (err) {
      console.error('[achievements] collection delete failed:', err)
      showToast(SAVE_ERROR, 'error')
      setSaving(false)
      return
    }
    setSaving(false)
    onClose()
    onDeleted?.(collection)
  }

  return (
    <>
      <CenteredModal isOpen={isOpen} onClose={onClose} ariaLabel={heading} maxWidth={360} grab={false}>
        <div className="qa-cmp-topbar">
          <span className="ach-coll__slot">
            <AchTextAction onClick={onClose}>Cancel</AchTextAction>
          </span>
          <span className="qa-cmp-topbar-title">{heading}</span>
          <span className="ach-coll__slot ach-coll__slot--end">
            <AchTextAction disabled={!canSave} onClick={submit}>
              Done
            </AchTextAction>
          </span>
        </div>

        <div className="cm-scroll ach-coll">
          <div className="ach-coll__head">
            <label className="ach-coll__label" htmlFor={`${ids}-title`}>
              Title
            </label>
            <span className="ach-coll__count" aria-live="polite">
              {Array.from(title).length} / {TITLE_MAX}
            </span>
          </div>
          <input
            id={`${ids}-title`}
            className="ach-coll__input"
            type="text"
            value={title}
            maxLength={TITLE_MAX}
            autoComplete="off"
            required
            onChange={(e) => setTitle(e.target.value)}
          />

          <div className="ach-coll__head ach-coll__head--gap">
            <label className="ach-coll__label" htmlFor={`${ids}-description`}>
              Description
            </label>
            <span className="ach-coll__count" aria-live="polite">
              {Array.from(description).length} / {DESCRIPTION_MAX}
            </span>
          </div>
          <textarea
            id={`${ids}-description`}
            className="qa-cmp-textarea ach-coll__textarea"
            rows={3}
            value={description}
            maxLength={DESCRIPTION_MAX}
            onChange={(e) => setDescription(e.target.value)}
          />

          <div className="ach-coll__switch">
            <span className="ach-coll__switch-name">Show on my profile</span>
            <IOSSwitch checked={isPublic} onChange={setIsPublic} label="Show on my profile" />
          </div>
          <p className="ach-coll__hint">Private collections are only visible to you.</p>

          {error ? (
            <p className="ach-coll__error" role="alert">
              {error}
            </p>
          ) : null}

          <AchButton variant="primary" fullWidth disabled={!canSave} onClick={submit}>
            {editing ? 'Save' : 'Create'}
          </AchButton>

          {editing ? (
            <AchTextAction className="ach-coll__delete" disabled={saving} onClick={remove}>
              Delete collection
            </AchTextAction>
          ) : null}
        </div>
      </CenteredModal>
      {editing ? confirmSheet : null}
    </>
  )
}

export default AchievementCollectionModal
