import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LuChevronDown, LuPin } from 'react-icons/lu'
import { useAuth } from '../../contexts/AuthContext'
import { useLongPressMenu } from '../../hooks/useLongPressMenu'
import { useMotionPreference } from '../../hooks/useMotionPreference'
import { useSeenOnce } from '../../hooks/useSeenOnce'
import { hapticImpact } from '../../utils/haptics'
import { resolveCover } from '../../utils/listCover'
import { LIST_COVER_SAVED_EVENT } from '../CoverEditor'
import ListArt, { artCoverSrc } from '../ListArt'
import MenuSheet from '../MenuSheet'
import InlineErrorBanner from '../InlineErrorBanner'
import ListCardActionHost, { listCardMenuKind } from './ListCardActionHost'
import { Arrive } from '../motion/ContentSwap'
import { EASE_CSS } from '../../motion/xMotion'

/** Tiles that start in view: lead covers load eagerly. */
const EAGER_TILES = 4
/** Stagger cap, so a long grid's last tiles don't wait seconds. */
const MAX_STAGGER = 8
/** A saved cover settles once: scale .94 -> 1.02 -> 1. */
const SETTLE_MS = 520
const SETTLE_KEYFRAMES = [
  { transform: 'scale(0.94)' },
  { transform: 'scale(1.02)', offset: 0.6 },
  { transform: 'scale(1)' },
]

/**
 * Plays the settle on a tile's art when `token` changes to a new non-zero
 * value (the cover editor just saved this list). Reduce Motion: nothing plays.
 * Transform only, on the compositor.
 */
function useSettle(ref, token, reduced) {
  useEffect(() => {
    if (!token || reduced) return
    const art = ref.current?.querySelector('.list-art')
    if (!art || typeof art.animate !== 'function') return
    art.animate(SETTLE_KEYFRAMES, { duration: SETTLE_MS, easing: EASE_CSS.move })
  }, [ref, token, reduced])
}

const LIST_SORTS = [
  { key: 'recent', label: 'Recent' },
  { key: 'name', label: 'Name' },
  { key: 'games', label: 'Most games' },
]
const LIST_SORT_STORAGE_KEY = 'cp.lists.sort'

function readListSort() {
  try {
    const stored = localStorage.getItem(LIST_SORT_STORAGE_KEY)
    return LIST_SORTS.some((s) => s.key === stored) ? stored : 'recent'
  } catch {
    return 'recent'
  }
}

function writeListSort(key) {
  try {
    localStorage.setItem(LIST_SORT_STORAGE_KEY, key)
  } catch {
    // best-effort: the choice still applies for this session
  }
}

/** 'recent' keeps the order lists arrive in (updated_at, newest first). */
function sortLists(lists, key) {
  if (key === 'name') {
    return [...lists].sort((a, b) =>
      (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true })
    )
  }
  if (key === 'games') {
    return [...lists].sort((a, b) => (b.gameCount || 0) - (a.gameCount || 0))
  }
  return lists
}

export function formatListMeta(list, saveCounts) {
  const games = `${list.gameCount} ${list.gameCount === 1 ? 'game' : 'games'}`
  const saves = saveCounts?.get(list.id) || 0
  return saves > 0 ? `${games} · ${saves} ${saves === 1 ? 'save' : 'saves'}` : games
}

const PIN_ART_PX = 136

export function LibraryPinnedHero({ list, meta, onOpen, onClick, pressBind, settle = 0, reduced = false }) {
  const heroRef = useRef(null)
  useSettle(heroRef, settle, reduced)
  const lead = useMemo(() => resolveCover(list).lead, [list])
  const leadSrc = lead ? artCoverSrc(lead.image, PIN_ART_PX) : null
  return (
    <button
      ref={heroRef}
      type="button"
      className={`lib-pin-hero${leadSrc ? '' : ' lib-pin-hero--plain'}`}
      onClick={onClick || (() => onOpen(list))}
      aria-label={`Open pinned list ${list.name} (${meta})`}
      {...(pressBind || {})}
    >
      {leadSrc ? (
        <span className="lib-pin-hero-bg" aria-hidden="true">
          <img src={leadSrc} alt="" decoding="async" draggable={false} />
        </span>
      ) : null}
      <ListArt list={list} size={PIN_ART_PX} eager className="lib-pin-hero-art" />
      <span className="lib-pin-hero-body">
        <span className="lib-pin-hero-tag">
          <LuPin size={13} aria-hidden="true" />
          Pinned
        </span>
        <span className="lib-pin-hero-name">{list.name}</span>
        <span className="lib-pin-hero-meta">{meta}</span>
      </span>
    </button>
  )
}

export function LibraryListCard({ list, meta, onOpen, onClick, pressBind, index = 0, reduced = false, settle = 0 }) {
  const { ref, arrive, shown } = useSeenOnce(`lib-list:${list.id}`, reduced)
  useSettle(ref, settle, reduced)
  // A tile scrolled into view staggers with its row-mate only.
  const stagger = Math.min(arrive === 'rise' ? index % 2 : index, MAX_STAGGER)
  return (
    <button
      ref={ref}
      type="button"
      className="lib-list-tile"
      data-arrive={arrive}
      data-shown={shown}
      style={{ '--i': stagger }}
      onClick={onClick || (() => onOpen(list))}
      aria-label={`Open list ${list.name} (${meta})`}
      {...(pressBind || {})}
    >
      <ListArt list={list} eager={index < EAGER_TILES} />
      <span className="lib-list-tile-name">{list.name}</span>
      <span className="lib-list-tile-meta">{meta}</span>
    </button>
  )
}

export function LibraryListsSkeleton() {
  return (
    <div className="lib-lists-grid" aria-hidden="true">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="lib-list-tile lib-list-tile--skeleton">
          <div className="skeleton lib-sk-art" />
          <span className="skeleton lib-sk-name" />
          <span className="skeleton lib-sk-meta" />
        </div>
      ))}
    </div>
  )
}

/**
 * Lists tab body: optional pinned hero + all-lists grid.
 * Empty / error / loading are passed in so own-Library can offer a
 * create CTA and the other-user screen can stay read-only.
 */
function LibraryListsPanelBody({
  lists,
  pinnedLists,
  saveCounts,
  isLoading,
  error,
  onRetry,
  onOpenList,
  empty,
  errorMessage = "Couldn't load your lists. Tap to retry.",
}) {
  const { user } = useAuth()
  const { reduced } = useMotionPreference()
  const currentUserId = user?.id || null
  const [menuList, setMenuList] = useState(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [sortKey, setSortKey] = useState(readListSort)
  const [sortOpen, setSortOpen] = useState(false)
  // Which list's cover was just saved (n counts saves so each one settles).
  const [settled, setSettled] = useState({ id: null, n: 0 })

  useEffect(() => {
    const onSaved = (e) => {
      const id = e.detail?.listId
      if (id) setSettled((prev) => ({ id, n: prev.n + 1 }))
    }
    window.addEventListener(LIST_COVER_SAVED_EVENT, onSaved)
    return () => window.removeEventListener(LIST_COVER_SAVED_EVENT, onSaved)
  }, [])

  const { bind, suppressClickRef } = useLongPressMenu({
    shouldOpen: (list) => listCardMenuKind(list, currentUserId) != null,
    onOpen: (list) => {
      setMenuList(list)
      setSheetOpen(true)
    },
  })

  const handleCardClick = (list) => (e) => {
    if (suppressClickRef.current) {
      e.preventDefault()
      return
    }
    onOpenList(list)
  }

  const heroList = pinnedLists?.[0] || null
  const restLists = useMemo(() => {
    const rest = heroList ? (lists || []).filter((l) => l.id !== heroList.id) : lists || []
    return sortLists(rest, sortKey)
  }, [lists, heroList, sortKey])

  const closeSort = useCallback(() => setSortOpen(false), [])
  const sortLabel = LIST_SORTS.find((s) => s.key === sortKey)?.label || 'Recent'
  const sortItems = LIST_SORTS.map((s) => ({
    label: s.label,
    selected: sortKey === s.key,
    onClick: () => {
      if (sortKey === s.key) return
      hapticImpact('Light')
      setSortKey(s.key)
      writeListSort(s.key)
    },
  }))

  if (error) {
    return (
      <div className="lib-lists-error">
        <InlineErrorBanner message={errorMessage} onRetry={onRetry} />
      </div>
    )
  }

  if (!lists?.length) {
    return <div className="lib-lists-empty">{empty}</div>
  }

  return (
    <>
      {heroList && (
        <>
          <p className="lib-sec-label">Pinned</p>
          <LibraryPinnedHero
            list={heroList}
            meta={formatListMeta(heroList, saveCounts)}
            onOpen={onOpenList}
            onClick={handleCardClick(heroList)}
            pressBind={bind(heroList)}
            reduced={reduced}
            settle={settled.id === heroList.id ? settled.n : 0}
          />
        </>
      )}

      {restLists.length > 0 && (
        <>
          <div className="lib-sec-label lib-sec-label--row">
            <span>All lists</span>
            <button
              type="button"
              className="lib-lists-sort"
              onClick={() => setSortOpen(true)}
              aria-haspopup="dialog"
              aria-label={`Sort lists, ${sortLabel}`}
            >
              {sortLabel}
              <LuChevronDown size={15} aria-hidden="true" />
            </button>
          </div>
          <div className="lib-lists-grid">
            {restLists.map((list, index) => (
              <LibraryListCard
                key={list.id}
                list={list}
                index={index}
                reduced={reduced}
                meta={formatListMeta(list, saveCounts)}
                onOpen={onOpenList}
                onClick={handleCardClick(list)}
                pressBind={bind(list)}
                settle={settled.id === list.id ? settled.n : 0}
              />
            ))}
          </div>
        </>
      )}

      <MenuSheet
        isOpen={sortOpen}
        onClose={closeSort}
        ariaLabel="Sort lists"
        title="Sort by"
        items={sortItems}
      />

      <ListCardActionHost
        list={menuList}
        currentUserId={currentUserId}
        sheetOpen={sheetOpen}
        onCloseSheet={() => setSheetOpen(false)}
      />
    </>
  )
}

/**
 * The skeleton holds the grid's place, then the lists crossfade in over it.
 * Lists seeded from the device never show the skeleton at all.
 */
export default function LibraryListsPanel(props) {
  const loading = !!props.isLoading && !(props.lists?.length)
  return (
    <Arrive ready={!loading} placeholder={<LibraryListsSkeleton />}>
      {loading ? null : <LibraryListsPanelBody {...props} />}
    </Arrive>
  )
}
