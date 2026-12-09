import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Search } from 'lucide-react'
import CenteredModal from './CenteredModal'
import IOSSwitch from './IOSSwitch'
import InlineErrorBanner from './InlineErrorBanner'
import Skeleton from './Skeleton'
import { AchievementIcon } from './AchievementDetailModal'
import { AchButton, AchSegment, AchTextAction } from './AchUi'
import { useConfirmSheet } from './ConfirmSheet'
import { showToast } from './Toast'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { contentSwap, runAfterSlide } from '../motion/xMotion'
import {
  COLLECTION_ITEMS_MAX,
  createCollection,
  deleteCollection,
  getPlatformCollectionsCached,
  getPlatformUnlocksCached,
  peekPlatformCollections,
  peekPlatformUnlocks,
  updateCollection,
} from '../services/platformService'
import { hapticImpact } from '../utils/haptics'
import {
  PLATFORM_NAMES,
  RARITY_LABEL,
  achievementNoun,
  formatPercent,
  itemKey,
  rarityTier,
} from '../utils/platformDisplay'
import '../pages/qa/qaComposerModal.css'
import '../pages/AchievementsPage.css'
import './AchievementCollectionModal.css'

const TITLE_MAX = 60
const DESCRIPTION_MAX = 280
const PAGE = 30
const SAVE_ERROR = "Couldn't save. Try again."
const FULL_ERROR = 'You can keep 30 collections. Delete one first.'
const LOAD_ERROR = "Couldn't load. Tap to retry."
const CAP_MESSAGE = `A collection holds up to ${COLLECTION_ITEMS_MAX}`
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

// ── Step 1: pick the achievements ────────────────────────────────────────────

/** A platform's unlocks grouped by game, so a game's rows sit together. */
const pageOptions = (provider, offset) => ({ provider, sort: 'game', limit: PAGE, offset })

/**
 * Every page of this platform's unlocks the cache already holds, in order
 * (null when the first page has never loaded). A remount paints them at once.
 */
function warmPages(userId, provider) {
  const first = peekPlatformUnlocks(userId, pageOptions(provider, 0))
  if (!first) return null
  let items = first
  let done = first.length < PAGE
  while (!done) {
    const next = peekPlatformUnlocks(userId, pageOptions(provider, items.length))
    if (!next) break
    items = [...items, ...next]
    done = next.length < PAGE
  }
  return { items, done }
}

function PickSkeletons() {
  return (
    <div className="ach-coll__pickbox" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="ach-page__row ach-coll__pick ach-page__row--sk">
          <Skeleton width={40} height={40} style={{ borderRadius: 10 }} />
          <span className="ach-page__row-text">
            <Skeleton width="55%" height={15} />
            <Skeleton width="40%" height={13} />
          </span>
        </div>
      ))}
    </div>
  )
}

/** "Rare · 4.2%" under a pick, nothing when the percent is not known. */
function rarityLine(percent) {
  const tier = rarityTier(percent)
  if (!tier) return ''
  const text = formatPercent(percent)
  return text ? `${RARITY_LABEL[tier]} · ${text}` : RARITY_LABEL[tier]
}

/**
 * The player's unlocks on one platform, grouped under game names, with a check
 * circle per row. The first pages start from their peeks (on screen at once
 * when cached), then the cached reader refreshes them; more load as the end
 * comes into view. `query` filters what is loaded, on the device.
 */
function PickList({ userId, provider, picked, query, onToggle }) {
  const [list, setList] = useState(() => {
    const warm = warmPages(userId, provider)
    return warm
      ? { ...warm, loaded: true, error: false }
      : { items: NONE, done: false, loaded: false, error: false }
  })
  const [retry, setRetry] = useState(0)
  const [sentinel, setSentinel] = useState(null)
  const loadingMore = useRef(false)
  const countRef = useRef(list.items.length)
  countRef.current = list.items.length

  useEffect(() => {
    let alive = true
    getPlatformUnlocksCached(userId, pageOptions(provider, 0), { force: retry > 0 })
      .then((items) => {
        if (!alive) return
        // Pages already scrolled in stay; only the first page is replaced, and
        // only when it changed.
        setList((prev) => {
          if (prev.loaded && prev.items.length > PAGE) return prev
          if (prev.loaded && !prev.error && sameValue(prev.items, items)) return prev
          return { items, done: items.length < PAGE, loaded: true, error: false }
        })
      })
      .catch((err) => {
        console.error('[achievements] collection picker failed:', err)
        if (alive) setList((prev) => (prev.loaded ? prev : { ...prev, error: true }))
      })
    return () => {
      alive = false
    }
  }, [userId, provider, retry])

  const more = useCallback(() => {
    if (loadingMore.current || list.done || !list.loaded) return
    loadingMore.current = true
    const offset = countRef.current
    getPlatformUnlocksCached(userId, pageOptions(provider, offset))
      .then((page) => {
        setList((prev) =>
          prev.items.length !== offset
            ? prev
            : { ...prev, items: [...prev.items, ...page], done: page.length < PAGE },
        )
      })
      .catch((err) => {
        console.error('[achievements] collection picker page failed:', err)
        // Stop asking; what is loaded stays usable.
        setList((prev) => (prev.items.length !== offset ? prev : { ...prev, done: true }))
      })
      .finally(() => {
        loadingMore.current = false
      })
  }, [userId, provider, list.done, list.loaded])

  // The popup body scrolls, so it is the observer's root. A new observer per
  // page fires once, which keeps loading while the end is still in view (a
  // search that matches little pulls pages until it fills the view).
  useEffect(() => {
    if (!sentinel || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) more()
      },
      { root: sentinel.closest('.cm-scroll'), rootMargin: '200px 0px' },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [sentinel, more, list.items.length])

  if (list.error && !list.loaded) {
    return <InlineErrorBanner message={LOAD_ERROR} onRetry={() => setRetry((n) => n + 1)} />
  }
  if (!list.loaded) return <PickSkeletons />

  const needle = query.trim().toLowerCase()
  const rows = needle
    ? list.items.filter((item) =>
        `${item.name || ''} ${item.gameTitle || ''}`.toLowerCase().includes(needle),
      )
    : list.items

  if (rows.length === 0 && list.done) {
    return <p className="ach-coll__note">{needle ? 'No matches' : 'Nothing to pick yet'}</p>
  }

  const nodes = []
  let lastGame = null
  rows.forEach((item) => {
    if (item.gameId !== lastGame) {
      lastGame = item.gameId
      if (item.gameTitle) {
        nodes.push(
          <p key={`game:${item.gameId}:${nodes.length}`} className="ach-coll__group">
            {item.gameTitle}
          </p>,
        )
      }
    }
    const key = itemKey(item)
    const on = picked.has(key)
    const line = rarityLine(item.percent)
    nodes.push(
      <button
        key={key}
        type="button"
        className="ach-page__row ach-coll__pick"
        aria-pressed={on}
        onClick={() => onToggle(item)}
      >
        <AchievementIcon iconUrl={item.iconUrl} size={40} radius={10} trophySize={20} />
        <span className="ach-page__row-text">
          <span className="ach-page__row-name">{item.name}</span>
          {line ? <span className="ach-page__row-sub">{line}</span> : null}
        </span>
        <span className={`ach-coll__check${on ? ' ach-coll__check--on' : ''}`} aria-hidden="true">
          {on ? <Check size={14} strokeWidth={3} /> : null}
        </span>
      </button>,
    )
  })

  return (
    <div className="ach-coll__pickbox">
      {nodes}
      {!list.done ? <div ref={setSentinel} className="ach-coll__sentinel" aria-hidden="true" /> : null}
    </div>
  )
}

// ── New collection (two steps) ───────────────────────────────────────────────

/** The unlock fields a pick keeps (enough for the card's preview). */
function pickOf(item) {
  return {
    provider: item.provider,
    gameId: item.gameId,
    achievementId: item.achievementId,
    name: item.name,
    iconUrl: item.iconUrl ?? null,
    percent: item.percent ?? null,
    gameTitle: item.gameTitle ?? null,
  }
}

/**
 * Make a collection: pick achievements (step 1), then name it (step 2).
 * Nothing is written until Create collection; Cancel, Back from step 1 or a
 * tap outside discards every pick. One server call makes the collection with
 * its picks, so a collection is never saved empty.
 *
 * Props:
 *   isOpen, onClose
 *   userId     whose unlocks are picked from (the signed-in player)
 *   provider   the platform tab it was opened from; null/'all' from All, which
 *              shows a platform switch over `providers`
 *   providers  the linked platforms, in tab order (All only)
 *   seed       one achievement to start with: opens on step 2 with it as the
 *              only pick and no way back (the achievement popup's Collect)
 *   onSaved    (collection) => void, with the new collection
 */
function CreateModal({ isOpen, onClose, userId, provider, providers, seed, onSaved }) {
  const { reduced } = useMotionPreference()
  const ids = useId()
  const platforms = Array.isArray(providers) ? providers : NONE

  const start = () => {
    const fixed = seed?.provider || (provider && provider !== 'all' ? provider : null)
    return {
      plat: fixed || platforms[0] || null,
      step: seed ? 'name' : 'pick',
      picks: seed ? [pickOf(seed)] : [],
      query: '',
      title: '',
      description: '',
      isPublic: false,
      saving: false,
      error: '',
    }
  }
  const [state, setState] = useState(start)
  const set = useCallback((patch) => setState((prev) => ({ ...prev, ...patch })), [])
  const savingRef = useRef(false)

  // Each time the popup opens it starts empty (or from the seed).
  const [wasOpen, setWasOpen] = useState(isOpen)
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) {
      savingRef.current = false
      setState(start())
    }
  }

  const { plat, step, picks, query, title, description, isPublic, saving, error } = state
  const picker = !seed && !(provider && provider !== 'all')
  const noun = achievementNoun(plat, 2)
  const platformName = PLATFORM_NAMES[plat] || ''
  const picked = useMemo(() => new Set(picks.map(itemKey)), [picks])
  const cleanTitle = title.trim()
  const canCreate = cleanTitle.length > 0 && picks.length > 0 && !saving

  const toggle = useCallback(
    (item) => {
      const key = itemKey(item)
      if (!picked.has(key) && picks.length >= COLLECTION_ITEMS_MAX) {
        showToast(CAP_MESSAGE, 'info')
        return
      }
      hapticImpact('Light')
      setState((prev) => {
        const has = prev.picks.some((entry) => itemKey(entry) === key)
        if (!has && prev.picks.length >= COLLECTION_ITEMS_MAX) return prev
        return {
          ...prev,
          picks: has
            ? prev.picks.filter((entry) => itemKey(entry) !== key)
            : [...prev.picks, pickOf(item)],
        }
      })
    },
    [picked, picks.length],
  )

  // A different platform is a different list: the picks do not carry over.
  const changePlatform = (next) => {
    if (next === plat) return
    set({ plat: next, picks: [], query: '' })
  }

  const create = async () => {
    if (!canCreate || savingRef.current) return
    savingRef.current = true
    set({ saving: true, error: '' })
    try {
      const created = await createCollection({
        provider: plat,
        title: cleanTitle,
        description: description.trim(),
        isPublic,
        items: picks,
      })
      onSaved?.(created)
      showToast('Collection created', 'success')
    } catch (err) {
      savingRef.current = false
      if (err?.message === 'collections_full') {
        set({ saving: false, error: FULL_ERROR })
      } else {
        console.error('[achievements] collection create failed:', err)
        set({ saving: false })
        showToast(SAVE_ERROR, 'error')
      }
      return
    }
    savingRef.current = false
    set({ saving: false })
    onClose()
  }

  const canBack = step === 'name' && !seed
  const topLeft = canBack ? (
    <AchTextAction disabled={saving} onClick={() => set({ step: 'pick', error: '' })}>
      Back
    </AchTextAction>
  ) : (
    <AchTextAction disabled={saving} onClick={onClose}>
      Cancel
    </AchTextAction>
  )

  const summary = picks.slice(0, 3)

  return (
    <CenteredModal isOpen={isOpen} onClose={onClose} ariaLabel="New collection" maxWidth={400} grab={false}>
      <div className="qa-cmp-topbar">
        <span className="ach-coll__slot">{topLeft}</span>
        <span className="qa-cmp-topbar-title">New collection</span>
        <span className="ach-coll__slot ach-coll__slot--end" aria-hidden="true" />
      </div>

      <div className="ach-coll__stage">
        <AnimatePresence mode="wait" initial={false}>
          {step === 'pick' ? (
            <motion.div key="pick" className="ach-coll__pane" {...contentSwap(reduced)}>
              <div className="ach-coll__top">
                {picker && platforms.length > 1 ? (
                  <AchSegment
                    className="ach-coll__seg"
                    ariaLabel="Platform"
                    value={plat}
                    onChange={changePlatform}
                    options={platforms.map((id) => ({ id, label: PLATFORM_NAMES[id] || id }))}
                  />
                ) : null}
                <p className="ach-coll__step">
                  Step 1 of 2 · Pick {platformName} {noun}
                </p>
                <label className="ach-coll__search">
                  <Search size={16} aria-hidden="true" />
                  <input
                    type="search"
                    className="ach-coll__search-input"
                    value={query}
                    placeholder={`Search your ${noun}`}
                    aria-label="Search"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    enterKeyHint="search"
                    onChange={(e) => set({ query: e.target.value })}
                  />
                </label>
              </div>
              <div className="cm-scroll ach-coll__list">
                <PickList
                  key={plat}
                  userId={userId}
                  provider={plat}
                  picked={picked}
                  query={query}
                  onToggle={toggle}
                />
              </div>
            </motion.div>
          ) : (
            <motion.div key="name" className="cm-scroll ach-coll" {...contentSwap(reduced)}>
              {seed ? null : <p className="ach-coll__step ach-coll__step--first">Step 2 of 2 · Name it</p>}

              <div className="ach-coll__summary">
                <span className="ach-coll__summary-icons" aria-hidden="true">
                  {summary.map((entry) => (
                    <span key={itemKey(entry)} className="ach-coll__summary-icon">
                      <AchievementIcon iconUrl={entry.iconUrl} size={34} radius={10} trophySize={16} />
                    </span>
                  ))}
                </span>
                <span className="ach-coll__summary-text">
                  {picks.length} {achievementNoun(plat, picks.length)}
                </span>
                {canBack ? (
                  <AchTextAction disabled={saving} onClick={() => set({ step: 'pick', error: '' })}>
                    Change
                  </AchTextAction>
                ) : null}
              </div>

              <div className="ach-coll__head">
                <label className="ach-coll__label" htmlFor={`${ids}-name`}>
                  Name
                </label>
                <span className="ach-coll__count" aria-live="polite">
                  {Array.from(title).length} / {TITLE_MAX}
                </span>
              </div>
              <input
                id={`${ids}-name`}
                className="ach-coll__input"
                type="text"
                value={title}
                maxLength={TITLE_MAX}
                autoComplete="off"
                required
                onChange={(e) => set({ title: e.target.value })}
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
                onChange={(e) => set({ description: e.target.value })}
              />

              <div className="ach-coll__switch">
                <span className="ach-coll__switch-name">Show on my profile</span>
                <IOSSwitch checked={isPublic} onChange={(next) => set({ isPublic: next })} label="Show on my profile" />
              </div>
              <p className="ach-coll__hint">Private collections are only visible to you.</p>

              {error ? (
                <p className="ach-coll__error" role="alert">
                  {error}
                </p>
              ) : null}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <div className="ach-coll__foot">
        {step === 'pick' ? (
          <AchButton
            variant="primary"
            fullWidth
            disabled={picks.length === 0}
            onClick={() => set({ step: 'name' })}
          >
            {picks.length === 0 ? 'Pick at least one' : `Next · ${picks.length} picked`}
          </AchButton>
        ) : (
          <AchButton variant="primary" fullWidth disabled={!canCreate} onClick={create}>
            Create collection
          </AchButton>
        )}
      </div>
    </CenteredModal>
  )
}

// ── Edit ─────────────────────────────────────────────────────────────────────

/**
 * The edit popup for one collection: title, description, visibility, and
 * Delete collection. Cancel (or the backdrop) discards; Done and the primary
 * button both save and close. A failed save keeps the popup open and says so.
 */
function EditModal({ isOpen, onClose, collection, onSaved, onDeleted }) {
  const [title, setTitle] = useState(collection.title ?? '')
  const [description, setDescription] = useState(collection.description ?? '')
  const [isPublic, setIsPublic] = useState(collection.isPublic === true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [confirm, confirmSheet] = useConfirmSheet()
  const ids = useId()

  // Each time the popup opens it starts from what is saved.
  const [wasOpen, setWasOpen] = useState(isOpen)
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) {
      setTitle(collection.title ?? '')
      setDescription(collection.description ?? '')
      setIsPublic(collection.isPublic === true)
      setSaving(false)
      setError('')
    }
  }

  const cleanTitle = title.trim()
  const canSave = cleanTitle.length > 0 && !saving

  const submit = async () => {
    if (!canSave) return
    const cleanDescription = description.trim()
    setSaving(true)
    setError('')
    try {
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
    } catch (err) {
      console.error('[achievements] collection save failed:', err)
      showToast(SAVE_ERROR, 'error')
      setSaving(false)
      return
    }
    setSaving(false)
    onClose()
  }

  const remove = async () => {
    if (saving) return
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
      <CenteredModal isOpen={isOpen} onClose={onClose} ariaLabel="Edit collection" maxWidth={360} grab={false}>
        <div className="qa-cmp-topbar">
          <span className="ach-coll__slot">
            <AchTextAction onClick={onClose}>Cancel</AchTextAction>
          </span>
          <span className="qa-cmp-topbar-title">Edit collection</span>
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
            Save
          </AchButton>

          <AchTextAction className="ach-coll__delete" disabled={saving} onClick={remove}>
            Delete collection
          </AchTextAction>
        </div>
      </CenteredModal>
      {confirmSheet}
    </>
  )
}

/**
 * The collection popup. With a `collection` it edits that one; without, it is
 * the two-step New collection flow (see CreateModal for its props).
 *
 * Props:
 *   isOpen, onClose
 *   collection  the collection being edited, or null/undefined to create
 *   onSaved     (collection) => void, after a create (the new one) or an edit
 *   onDeleted   (collection) => void, after Delete collection was confirmed
 *   userId, provider, providers, seed   create only
 */
function AchievementCollectionModal({ collection, onDeleted, ...rest }) {
  if (collection) return <EditModal collection={collection} onDeleted={onDeleted} {...rest} />
  return <CreateModal {...rest} />
}

export default AchievementCollectionModal
