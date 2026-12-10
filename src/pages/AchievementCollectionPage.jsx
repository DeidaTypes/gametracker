import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { Reorder, useDragControls } from 'motion/react'
import { LuChevronLeft } from 'react-icons/lu'
import { ArrowUpDown, Equal, Globe, Lock, MoreVertical, Pencil, Share, Trash2, X } from 'lucide-react'
import { runAfterSlide } from '../motion/xMotion'
import { useMotionPreference } from '../hooks/useMotionPreference'
import {
  deleteCollection,
  getPlatformCollectionItemsCached,
  getPlatformCollectionsCached,
  peekPlatformCollectionItems,
  peekPlatformCollections,
  peekPlatformCovers,
  removeFromCollection,
  reorderCollection,
} from '../services/platformService'
import { PLATFORM_NAMES, achievementNoun, itemKey } from '../utils/platformDisplay'
import { hapticImpact } from '../utils/haptics'
import { buildAttachment } from '../utils/dmAttachment'
import { AchButton, AchIconButton } from '../components/AchUi'
import AchievementRow from '../components/AchievementRow'
import AchievementDetailModal, {
  AchievementIcon,
  useAchievementMarks,
  useShowcaseState,
} from '../components/AchievementDetailModal'
import AchievementShowcaseModal from '../components/AchievementShowcaseModal'
import AchievementCollectionModal, { useCollectionList } from '../components/AchievementCollectionModal'
import MenuSheet from '../components/MenuSheet'
import ShareMenu from '../components/ShareMenu'
import { useConfirmSheet } from '../components/ConfirmSheet'
import { showToast } from '../components/Toast'
import InlineErrorBanner from '../components/InlineErrorBanner'
import Skeleton from '../components/Skeleton'
import { Arrive } from '../components/motion/ContentSwap'
import { sameData, useRouteUserWithCache } from './AchievementsPage'
import './AchievementsPage.css'
import './AchievementCollectionPage.css'

const LOAD_ERROR = "Couldn't load. Tap to retry."
const SAVE_ERROR = "Couldn't save. Try again."
const LAST_ERROR = 'A collection needs at least one'
const SKELETON_ROWS_MAX = 6
const NONE = []

function decode(value) {
  try {
    return decodeURIComponent(value || '')
  } catch {
    return ''
  }
}

/** { provider, gameId, achievementId } of an achievement, as the services take them. */
function itemRef({ provider, gameId, achievementId }) {
  return { provider, gameId, achievementId }
}

function countLabel(n, provider) {
  return `${n} ${achievementNoun(provider, n)}`
}

/**
 * The games a collection spans, in order, each once: [{ id, title, igdbId }].
 * Rows without a game title are skipped.
 */
function collectionGames(items) {
  const seen = new Set()
  const games = []
  for (const item of items) {
    if (!item?.gameTitle) continue
    const id = `${item.provider}:${item.gameId}`
    if (seen.has(id)) continue
    seen.add(id)
    games.push({ id, title: item.gameTitle, igdbId: item.igdbGameId ?? null })
  }
  return games
}

/** "Hades", "Hades and Celeste", "Hades, Celeste and 3 more". '' for no games. */
function gamesLine(games) {
  const names = games.slice(0, 2).map((game) => game.title)
  if (names.length === 0) return ''
  const more = games.length - names.length
  if (more > 0) return `${names.join(', ')} and ${more} more`
  return names.join(' and ')
}

function RowSkeletons({ count }) {
  return (
    <div className="ach-page__box" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="ach-page__row ach-page__row--sk">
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

function PageSkeleton() {
  return (
    <div className="ach-cpage" aria-busy="true">
      <div className="ach-cpage__head">
        <Skeleton width={140} height={13} />
        <Skeleton width="70%" height={26} />
      </div>
      <RowSkeletons count={3} />
    </div>
  )
}

/**
 * One row while reordering. The grip is the only drag start (dragListener is
 * off); arrow keys on it move the row too. The X takes the achievement out.
 */
function ReorderRow({ item, index, onRemove, onMove }) {
  const controls = useDragControls()
  const { reduced } = useMotionPreference()
  const icon = <AchievementIcon iconUrl={item.iconUrl} size={40} radius={10} trophySize={20} />
  return (
    <Reorder.Item
      as="div"
      value={item}
      className="ach-cpage__rrow"
      dragListener={false}
      dragControls={controls}
      whileDrag={reduced ? { zIndex: 10 } : { scale: 1.02, zIndex: 10 }}
      transition={reduced ? { duration: 0 } : undefined}
    >
      <AchIconButton
        label={`Reorder ${item.name}`}
        icon={<Equal />}
        className="ach-cpage__grip"
        data-grip={itemKey(item)}
        onPointerDown={(e) => controls.start(e)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            onMove(index, e.key === 'ArrowUp' ? -1 : 1)
          }
        }}
      />
      {item.unlocked ? icon : <span className="ach-page__row-icon--locked">{icon}</span>}
      <span className="ach-page__row-text">
        <span className="ach-page__row-name">{item.name}</span>
        {item.gameTitle ? <span className="ach-page__row-sub">{item.gameTitle}</span> : null}
      </span>
      <AchIconButton label="Remove" icon={<X />} onClick={() => onRemove(item)} />
    </Reorder.Item>
  )
}

/**
 * One collection: its title, description and achievements in order. The owner
 * edits it, reorders and removes here; a visitor reads a public one.
 */
function AchievementCollectionPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const params = useParams()

  const collectionId = decode(params.collectionId)

  // The collection that was tapped: gives the header at once.
  const stateCollection = useMemo(() => {
    const entry = location.state?.collection
    return entry && entry.id === collectionId ? entry : null
  }, [location.state, collectionId])

  const { userId, isOwnProfile, resolving } = useRouteUserWithCache(
    (id) =>
      Boolean(collectionId) &&
      (Boolean(stateCollection) ||
        (peekPlatformCollections(id) || []).some((entry) => entry.id === collectionId)),
  )

  // The owner's notes, tracked achievements and Showcase picks drive the
  // popup's action tiles (nothing is read for a visitor).
  const marks = useAchievementMarks(userId, isOwnProfile)
  const showcaseState = useShowcaseState(userId, isOwnProfile)
  // The Showcase popup edits one platform; the platform is kept while it fades out.
  const [showcaseOpen, setShowcaseOpen] = useState(false)
  const [showcaseProvider, setShowcaseProvider] = useState(null)
  const showcaseCtx = useMemo(
    () => ({
      ...showcaseState,
      onEdit: (provider) => {
        setShowcaseProvider(provider)
        setShowcaseOpen(true)
      },
    }),
    [showcaseState],
  )

  // ── The collection itself (title, description, visibility) ──
  const list = useCollectionList(userId)
  const [edited, setEdited] = useState(null)
  const fromList = list.items.find((entry) => entry.id === collectionId) || null
  const authoritative = list.fresh && !list.error
  const resolved = authoritative ? fromList : (edited ?? fromList ?? stateCollection)
  // After a delete the page keeps showing the collection until Back lands.
  const [leaving, setLeaving] = useState(false)
  const lastCollection = useRef(null)
  const collection = resolved ?? (leaving ? lastCollection.current : null)
  if (collection) lastCollection.current = collection

  // ── Its achievements, in order ──
  const [retry, setRetry] = useState(0)
  const [itemsState, setItemsState] = useState(() => {
    const warm = collectionId ? peekPlatformCollectionItems(collectionId) : undefined
    return warm
      ? { id: collectionId, items: warm, error: false }
      : { id: '', items: NONE, error: false }
  })
  const itemsReady = itemsState.id === collectionId
  const items = itemsReady && !itemsState.error ? itemsState.items : NONE
  const itemsRef = useRef(items)
  itemsRef.current = items

  const [reordering, setReordering] = useState(false)
  const reorderingRef = useRef(false)
  reorderingRef.current = reordering
  // Writes run one after another (a remove never races the order save).
  const writes = useRef(0)
  const queue = useRef(Promise.resolve())
  const startKeys = useRef([])
  const startItems = useRef([])
  const refocus = useRef(null)
  const groupRef = useRef(null)

  const known = Boolean(collection)
  useEffect(() => {
    if (!userId || !known || !collectionId) return undefined
    let alive = true
    const busy = () => reorderingRef.current || writes.current > 0
    const load = (force) => {
      const painted = peekPlatformCollectionItems(collectionId) !== undefined
      getPlatformCollectionItemsCached(collectionId, { force })
        .then((next) => {
          if (!alive || busy()) return
          runAfterSlide(
            () => {
              if (!alive || busy()) return
              // Same data as on screen: nothing changes, nothing re-renders.
              setItemsState((prev) =>
                prev.id === collectionId && !prev.error && sameData(prev.items, next)
                  ? prev
                  : { id: collectionId, items: next, error: false },
              )
            },
            { placeholder: !painted },
          )
        })
        .catch((err) => {
          console.error('[achievements] collection items failed:', err)
          // Rows already on screen stay; the error banner is only for an empty page.
          if (alive) {
            setItemsState((prev) =>
              prev.id === collectionId && !prev.error ? prev : { id: collectionId, items: NONE, error: true },
            )
          }
        })
    }
    load(retry > 0)
    const onChanged = () => load(false)
    window.addEventListener('platforms:changed', onChanged)
    return () => {
      alive = false
      window.removeEventListener('platforms:changed', onChanged)
    }
  }, [userId, known, collectionId, retry])

  // After a keyboard move the row is re-inserted; put focus back on its grip.
  useEffect(() => {
    if (!refocus.current) return
    groupRef.current?.querySelector(`[data-grip="${refocus.current}"]`)?.focus()
    refocus.current = null
  }, [itemsState])

  const enqueue = useCallback((task) => {
    writes.current += 1
    queue.current = queue.current
      .then(task)
      .catch(() => {})
      .finally(() => {
        writes.current -= 1
      })
    return queue.current
  }, [])

  const setItems = useCallback(
    (update) => {
      setItemsState((prev) => ({
        id: collectionId,
        items: update(prev.id === collectionId ? prev.items : NONE),
        error: false,
      }))
    },
    [collectionId],
  )

  const changeCount = useCallback(
    (delta) => {
      list.mutate((entries) =>
        entries.map((entry) =>
          entry.id === collectionId
            ? { ...entry, itemCount: Math.max(0, entry.itemCount + delta) }
            : entry,
        ),
      )
    },
    [list, collectionId],
  )

  const startReorder = () => {
    if (itemsRef.current.length === 0) return
    startItems.current = itemsRef.current
    startKeys.current = itemsRef.current.map(itemKey)
    setReordering(true)
  }

  // Leaving reorder mode saves the order (when it changed).
  const finishReorder = () => {
    setReordering(false)
    const now = itemsRef.current
    const nowKeys = now.map(itemKey)
    const kept = new Set(nowKeys)
    const before = startKeys.current.filter((key) => kept.has(key))
    if (before.join('|') === nowKeys.join('|')) return
    const snapshot = startItems.current
    enqueue(async () => {
      try {
        await reorderCollection(collectionId, now.map(itemRef))
      } catch (err) {
        console.error('[achievements] reorder failed:', err)
        // The order goes back to what it was; what was removed stays removed.
        setItems((current) => {
          const present = new Set(current.map(itemKey))
          return snapshot.filter((entry) => present.has(itemKey(entry)))
        })
        showToast(SAVE_ERROR, 'error')
      }
    })
  }

  // Leaving the page mid-reorder keeps the order that was made.
  const finishRef = useRef(finishReorder)
  finishRef.current = finishReorder
  useEffect(
    () => () => {
      if (reorderingRef.current) finishRef.current()
    },
    [],
  )

  const moveItem = (index, delta) => {
    const to = index + delta
    if (to < 0 || to >= itemsRef.current.length) return
    const next = [...itemsRef.current]
    const [moved] = next.splice(index, 1)
    next.splice(to, 0, moved)
    refocus.current = itemKey(moved)
    setItems(() => next)
  }

  const removeItem = (item) => {
    const index = itemsRef.current.findIndex((entry) => itemKey(entry) === itemKey(item))
    if (index < 0) return
    // A collection is never left empty: the last achievement stays, and the
    // server is not asked. (Delete collection is how to get rid of it.)
    if (itemsRef.current.length <= 1) {
      showToast(LAST_ERROR, 'info')
      return
    }
    hapticImpact('Light')
    // Counted at once, so two quick taps cannot both pass the check above.
    itemsRef.current = itemsRef.current.filter((entry) => itemKey(entry) !== itemKey(item))
    setItems((current) => current.filter((entry) => itemKey(entry) !== itemKey(item)))
    enqueue(async () => {
      try {
        await removeFromCollection(collectionId, itemRef(item))
        changeCount(-1)
      } catch (err) {
        console.error('[achievements] remove failed:', err)
        setItems((current) => {
          const next = [...current]
          next.splice(Math.min(index, next.length), 0, item)
          return next
        })
        if (err?.message === 'collection_last_item') showToast(LAST_ERROR, 'info')
        else showToast(SAVE_ERROR, 'error')
      }
    })
  }

  // ── The owner's menu, edit popup and delete ──
  const [menuOpen, setMenuOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [selected, setSelected] = useState(null)
  const [confirm, confirmSheet] = useConfirmSheet()

  // The cached list is refreshed before going back, so the page behind
  // paints without the collection that is gone.
  const leaveDeleted = useCallback(async () => {
    setLeaving(true)
    try {
      await getPlatformCollectionsCached(userId, { force: true })
    } catch {
      // The page behind refreshes on its own.
    }
    navigate(-1)
  }, [userId, navigate])

  const removeCollection = async () => {
    const ok = await confirm({
      title: 'Delete this collection?',
      message: 'The achievements themselves are not affected.',
      confirmLabel: 'Delete',
    })
    if (!ok) return
    setLeaving(true)
    try {
      await deleteCollection(collectionId)
    } catch (err) {
      console.error('[achievements] collection delete failed:', err)
      setLeaving(false)
      showToast(SAVE_ERROR, 'error')
      return
    }
    leaveDeleted()
  }

  // ── What is on screen ──
  const unavailable = !collectionId || (!resolving && !userId)
  const missing = unavailable || (authoritative && !collection)
  const failed = !missing && !collection && list.error
  const loading = !missing && !failed && !collection

  const total = itemsReady && !itemsState.error ? items.length : collection?.itemCount || 0
  const base = location.pathname.replace(/\/collection\/[^/]+\/?$/, '')
  const gamePath =
    selected?.provider && selected.gameId
      ? `${base}/${selected.provider}/${encodeURIComponent(selected.gameId)}`
      : undefined

  const canManage = isOwnProfile && Boolean(collection) && !missing && !failed

  // Send in Checkpoint: only a public collection. The card carries its title,
  // its count, the first two games and, when their covers are already in the
  // cache, those covers (nothing is fetched). Opening it goes to this
  // collection's page on THIS player's profile.
  let shareAttachment = null
  if (collection && collection.isPublic === true && userId && !missing && !failed) {
    const games = itemsReady && !itemsState.error ? collectionGames(items) : []
    const found = peekPlatformCovers(games.slice(0, 2).map((game) => game.igdbId))
    const covers = games
      .slice(0, 2)
      .map((game) => found.get(String(game.igdbId)))
      .filter(Boolean)
    shareAttachment = buildAttachment('collection', {
      id: collectionId,
      title: collection.title,
      subtitle: total > 0 ? countLabel(total, collection.provider) : undefined,
      detail: gamesLine(games) || undefined,
      visual: covers.length > 0 ? 'covers' : 'medal',
      covers: covers.length > 0 ? covers : undefined,
      provider: collection.provider || undefined,
      url_path: `/user/id/${encodeURIComponent(userId)}/achievements/collection/${encodeURIComponent(collectionId)}`,
    })
  }

  const menuItems = [
    ...(shareAttachment
      ? [
          { icon: <Share aria-hidden="true" />, label: 'Share', onClick: () => setShareOpen(true) },
          { divider: true },
        ]
      : []),
    { icon: <Pencil aria-hidden="true" />, label: 'Edit', onClick: () => setEditOpen(true) },
    {
      icon: <ArrowUpDown aria-hidden="true" />,
      label: 'Reorder',
      disabled: items.length === 0,
      onClick: startReorder,
    },
    {
      icon: <Trash2 aria-hidden="true" />,
      label: 'Delete collection',
      destructive: true,
      onClick: removeCollection,
    },
  ]

  let visibility = 'Public'
  if (isOwnProfile) visibility = collection?.isPublic ? 'On your profile' : 'Private'
  const VisIcon = isOwnProfile && !collection?.isPublic ? Lock : Globe

  const platformName = collection ? PLATFORM_NAMES[collection.provider] || '' : ''

  const skeletonRows = Math.min(Math.max(collection?.itemCount || 1, 1), SKELETON_ROWS_MAX)

  let listBlock = null
  if (collection) {
    if (itemsState.id === collectionId && itemsState.error) {
      listBlock = (
        <InlineErrorBanner message={LOAD_ERROR} onRetry={() => setRetry((n) => n + 1)} />
      )
    } else if (reordering) {
      listBlock = (
        <Reorder.Group
          as="div"
          ref={groupRef}
          axis="y"
          values={items}
          onReorder={(next) => setItems(() => next)}
          className="ach-page__box ach-cpage__reorder"
        >
          {items.map((item, index) => (
            <ReorderRow
              key={itemKey(item)}
              item={item}
              index={index}
              onRemove={removeItem}
              onMove={moveItem}
            />
          ))}
        </Reorder.Group>
      )
    } else {
      listBlock = (
        <Arrive ready={itemsReady} placeholder={<RowSkeletons count={skeletonRows} />}>
          {items.length > 0 ? (
            <div className="ach-page__box">
              {items.map((item) => (
                <AchievementRow
                  key={itemKey(item)}
                  item={item}
                  onOpen={setSelected}
                  sub={item.gameTitle ?? ''}
                  locked={!item.unlocked}
                />
              ))}
            </div>
          ) : null}
        </Arrive>
      )
    }
  }

  let content = null
  if (missing) {
    content = <p className="ach-page__private">Nothing to show here</p>
  } else if (failed) {
    content = (
      <div className="ach-cpage">
        <InlineErrorBanner message={LOAD_ERROR} onRetry={list.retry} />
      </div>
    )
  } else if (collection) {
    content = (
      <div className="ach-cpage">
        <div className="ach-cpage__head">
          <p className="ach-cpage__vis">
            <VisIcon size={14} aria-hidden="true" />
            <span>{`${visibility} · ${countLabel(total, collection.provider)}`}</span>
          </p>
          <h2 className="ach-cpage__title">{collection.title}</h2>
          {collection.description ? <p className="ach-cpage__desc">{collection.description}</p> : null}
        </div>

        {isOwnProfile && itemsReady && (items.length > 0 || reordering) ? (
          <AchButton fullWidth onClick={reordering ? finishReorder : startReorder}>
            {reordering ? 'Done' : 'Reorder'}
          </AchButton>
        ) : null}

        {listBlock}
      </div>
    )
  }

  return (
    <div className="ach-page">
      <header className="ach-page__header">
        <AchIconButton
          label="Go back"
          icon={<LuChevronLeft aria-hidden="true" />}
          onClick={() => navigate(-1)}
        />
        <div className="ach-page__header-center">
          <h1 className="ach-page__title text-title">Collection</h1>
          {platformName ? <p className="ach-page__subtitle text-caption">{platformName}</p> : null}
        </div>
        {canManage ? (
          <AchIconButton
            label="More"
            icon={<MoreVertical aria-hidden="true" />}
            onClick={() => setMenuOpen(true)}
          />
        ) : shareAttachment ? (
          <AchIconButton
            label="Share"
            icon={<Share aria-hidden="true" />}
            onClick={() => setShareOpen(true)}
          />
        ) : (
          <span className="ach-page__spacer" aria-hidden="true" />
        )}
      </header>

      <div className="ach-page__body">
        <Arrive ready={!loading} placeholder={<PageSkeleton />}>
          {content}
        </Arrive>
      </div>

      <AchievementDetailModal
        item={selected}
        isOpen={!!selected}
        onClose={() => setSelected(null)}
        gamePath={gamePath}
        canAct={isOwnProfile}
        marks={marks}
        showcase={showcaseCtx}
      />

      {shareAttachment ? (
        <ShareMenu
          isOpen={shareOpen}
          onClose={() => setShareOpen(false)}
          menuTitle="Share collection"
          attachment={shareAttachment}
        />
      ) : null}

      {isOwnProfile ? (
        <AchievementShowcaseModal
          isOpen={showcaseOpen}
          onClose={() => setShowcaseOpen(false)}
          userId={userId}
          provider={showcaseProvider}
          picks={showcaseState.picks}
          onSaved={showcaseState.onSaved}
        />
      ) : null}

      {canManage ? (
        <>
          <MenuSheet
            isOpen={menuOpen}
            onClose={() => setMenuOpen(false)}
            title={collection.title}
            items={menuItems}
          />
          <AchievementCollectionModal
            isOpen={editOpen}
            onClose={() => setEditOpen(false)}
            collection={collection}
            onSaved={(next) => {
              setEdited(next)
              list.mutate((entries) =>
                entries.map((entry) => (entry.id === next.id ? { ...entry, ...next } : entry)),
              )
            }}
            onDeleted={leaveDeleted}
          />
          {confirmSheet}
        </>
      ) : null}
    </div>
  )
}

export default AchievementCollectionPage
