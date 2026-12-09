import React, { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { LuChevronLeft } from 'react-icons/lu'
import { Gamepad2, Pin, Plus, SlidersHorizontal } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { useProfileRouteUser } from '../hooks/useProfileRouteUser'
import { getProfile } from '../services/profileService'
import { peekSWR } from '../services/swrCache'
import { runAfterSlide } from '../motion/xMotion'
import {
  getAchievementPagePrefsCached,
  getCoversByIgdbIdsCached,
  getPlatformGamePrefsCached,
  getPlatformGamesCached,
  getPlatformInsightsCached,
  getPlatformShowcaseCached,
  getPlatformSummaryCached,
  getPlatformUnlocksCached,
  peekAchievementPagePrefs,
  peekPlatformCovers,
  peekPlatformGamePrefs,
  peekPlatformGames,
  peekPlatformInsights,
  peekPlatformShowcase,
  peekPlatformSummary,
  peekPlatformUnlocks,
} from '../services/platformService'
import {
  ACHIEVEMENT_PROVIDERS,
  PLATFORM_NAMES,
  RARITY_LABEL,
  achievementNoun,
  collectionsFor,
  formatCount,
  formatHours,
  formatLastPlayed,
  formatPercent,
  filterGames,
  formatSyncedAgo,
  groupGames,
  headline,
  insightBars,
  itemKey,
  normalizeSections,
  pageGrid,
  rarityParts,
  rarityTier,
  showcaseFor,
  sortGames,
  withGamePrefs,
} from '../utils/platformDisplay'
import { PLATFORM_ICONS } from '../components/platformIcons'
import MenuSheet from '../components/MenuSheet'
import AchievementViewModal, { GAME_GROUPS, GAME_SORTS } from '../components/AchievementViewModal'
import { AchChip, AchIconButton, AchTextAction } from '../components/AchUi'
import AchievementCustomizeModal from '../components/AchievementCustomizeModal'
import AchievementCollectionModal, { useCollectionList } from '../components/AchievementCollectionModal'
import AchievementShowcaseModal from '../components/AchievementShowcaseModal'
import useAchievementsViewState from '../hooks/useAchievementsViewState'
import Skeleton from '../components/Skeleton'
import InlineErrorBanner from '../components/InlineErrorBanner'
import ContentSwap, { Arrive } from '../components/motion/ContentSwap'
import { AchievementSplit } from '../components/ProfileAchievementsCard'
import AchievementRow from '../components/AchievementRow'
import AchievementDetailModal, {
  AchievementIcon,
  rarityClass,
  useAchievementMarks,
} from '../components/AchievementDetailModal'
import '../components/ProfileAchievementsCard.css'
import './AchievementsPage.css'

const UNLOCKS_PAGE = 50
export const GAMES_PAGE = 60
const RARE_COUNT = 5
const SHOWCASE_COUNT = 3
const HUNTING_COUNT = 5
const INSIGHT_YEARS = 3
const YEAR_BARS = 12
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
const MONTH_LETTERS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D']
export const LOAD_ERROR = "Couldn't load. Tap to retry."

const UNLOCK_SORTS = [
  { id: 'rarest', label: 'Rarest first' },
  { id: 'recent', label: 'Most recent' },
  { id: 'game', label: 'By game' },
]

export const NO_FLAGS = { inProgress: false, complete: false, thisYear: false, goal: false, hidden: false }

/** Saved filter flags as a full { inProgress, complete, thisYear, goal, hidden } object. */
export function validFlags(saved) {
  const out = { ...NO_FLAGS }
  Object.keys(NO_FLAGS).forEach((id) => {
    out[id] = saved?.[id] === true
  })
  return out
}

function unlockedOf(row) {
  const n = Number(row?.unlocked)
  return Number.isFinite(n) ? n : 0
}

function httpsOrNull(url) {
  return typeof url === 'string' && url.startsWith('https://') ? url : null
}

/** The app's one scroller (see App.jsx). */
export function mainScrollTop() {
  return document.querySelector('.main-content')?.scrollTop ?? 0
}

/** A saved sort id, or the default when it is missing or no longer offered. */
export function validSort(list, id, fallback) {
  return list.some((s) => s.id === id) ? id : fallback
}

/**
 * The Games list as it is drawn: grouped (one unlabeled group when grouping is
 * off), cut to the first `count` games across the groups.
 */
export function displayGroups(sorted, group, count) {
  const out = []
  let left = count
  for (const part of groupGames(sorted, group)) {
    if (left <= 0) break
    out.push({ label: part.label, items: part.items.slice(0, left) })
    left -= part.items.length
  }
  return out
}

/** True when two fetched values hold the same data (so a revalidation changes nothing). */
export function sameData(a, b) {
  if (a === b) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value || '')
  } catch {
    return ''
  }
}

/**
 * useProfileRouteUser, plus the user id on the very first render when this
 * screen already has cached data for them.
 *
 * The route hook answers `userId: null, resolving: true` on a fresh mount for
 * an id route and for the signed-in user's own username (it settles in an
 * effect), which would put the skeleton back on screen on every back
 * navigation even with a warm cache. The id is already in the route (id
 * routes), the handle cache (other users' username routes) or the signed-in
 * user (own routes), so it is read from there, and only when `hasCache(id)`
 * says there is something to paint. Otherwise this is the plain hook.
 *
 * @param {(userId: string) => boolean} hasCache
 */
export function useRouteUserWithCache(hasCache) {
  const route = useProfileRouteUser()
  const { username, userId: paramUserId } = useParams()
  const { user: authUser } = useAuth()
  if (route.userId || route.notFound) return route

  const routeId = safeDecode(paramUserId)
  const routeName = safeDecode(username)
  const ownId = authUser?.id || null
  let seedId = null
  if (routeId) {
    seedId = routeId
  } else if (!routeName) {
    seedId = ownId
  } else {
    const local = getProfile()
    const localName = local?.username || local?.displayName || ''
    if (ownId && localName && routeName.toLowerCase() === localName.toLowerCase()) seedId = ownId
    else seedId = peekSWR(`profile:handle:${routeName.trim().toLowerCase()}`)?.id || null
  }

  if (!seedId || !hasCache(seedId)) return route
  return { ...route, userId: seedId, resolving: false, isOwnProfile: seedId === ownId }
}

/** Calls onNear whenever the node scrolls into (or near) view. */
export function useNearView(node, onNear) {
  useEffect(() => {
    if (!node || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onNear()
      },
      { rootMargin: '400px 0px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [node, onNear])
}

// ── All tab ─────────────────────────────────────────────────────────────────

function UnlockRowSkeletons({ count = 6 }) {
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

/**
 * The unlock pages already in the cache for this sort, rebuilt in order up to
 * `target` rows (a back navigation shows the rows that were loaded, so the
 * restored scroll offset fits). null when the first page has never loaded.
 */
function cachedUnlocks(userId, sort, target) {
  const first = peekPlatformUnlocks(userId, { sort, limit: UNLOCKS_PAGE, offset: 0 })
  if (!first) return null
  let items = first
  let done = first.length < UNLOCKS_PAGE
  while (!done && items.length < target) {
    const page = peekPlatformUnlocks(userId, { sort, limit: UNLOCKS_PAGE, offset: items.length })
    if (!page) break
    items = [...items, ...page]
    done = page.length < UNLOCKS_PAGE
  }
  return { items, done }
}

function AllTab({
  rows,
  userId,
  notes,
  showcase,
  showcaseOn,
  collections,
  collectionsOn,
  onNewCollection,
  isOwnProfile,
  onRetryShowcase,
  onSelectTab,
  onOpenItem,
  initialSort,
  initialCount,
  onViewChange,
}) {
  const openCollection = useOpenCollection(onViewChange)
  const [sort, setSort] = useState(() => validSort(UNLOCK_SORTS, initialSort, 'rarest'))
  const [sortOpen, setSortOpen] = useState(false)
  const [retry, setRetry] = useState(0)
  const key = `${userId}:${sort}:${retry}`
  // A remount (back navigation) starts from the cached rows, not a skeleton.
  const [list, setList] = useState(() => {
    const target =
      Number.isFinite(initialCount) && initialCount > UNLOCKS_PAGE ? Math.floor(initialCount) : UNLOCKS_PAGE
    const warm = cachedUnlocks(userId, sort, target)
    return warm
      ? { key, ...warm, error: false }
      : { key: '', items: [], done: false, error: false }
  })
  const [sentinel, setSentinel] = useState(null)
  const busy = useRef(false)
  const listRef = useRef(list)
  listRef.current = list

  const total = rows.reduce((sum, row) => sum + unlockedOf(row), 0)

  // Every pin on a linked platform, platform by platform; none are added for the player.
  const picks = showcase.userId === userId ? showcase : null
  const pins = useMemo(() => {
    const providers = rows.map((row) => row.provider)
    const linked = (picks && !picks.error ? picks.items : []).filter((pick) =>
      providers.includes(pick.provider),
    )
    return showcaseFor(linked, 'all', providers)
  }, [rows, picks])

  useEffect(() => {
    onViewChange({ allSort: sort })
  }, [sort, onViewChange])

  useEffect(() => {
    if (list.key === key && !list.error && list.items.length > 0) {
      onViewChange({ allCount: list.items.length })
    }
  }, [list, key, onViewChange])

  useEffect(() => {
    let alive = true
    const first = { sort, limit: UNLOCKS_PAGE, offset: 0 }
    const warm = peekPlatformUnlocks(userId, first) !== undefined
    // With rows already on screen the next page may load while this revalidates.
    busy.current = !warm
    getPlatformUnlocksCached(userId, first, { force: retry > 0 })
      .then((items) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setList((prev) =>
              prev.key === key && !prev.error && sameData(prev.items.slice(0, UNLOCKS_PAGE), items)
                ? prev
                : { key, items, done: items.length < UNLOCKS_PAGE, error: false },
            )
          },
          { placeholder: listRef.current.key !== key },
        )
      })
      .catch((err) => {
        console.error('[achievements] list failed:', err)
        // Rows already on screen stay; the error banner is only for an empty page.
        if (alive) {
          setList((prev) =>
            prev.key === key && !prev.error ? prev : { key, items: [], done: true, error: true },
          )
        }
      })
      .finally(() => {
        if (alive && !warm) busy.current = false
      })
    return () => {
      alive = false
    }
  }, [userId, sort, key, retry])

  const loadMore = useCallback(() => {
    if (busy.current || list.key !== key || list.done || list.error) return
    busy.current = true
    const offset = list.items.length
    getPlatformUnlocksCached(userId, { sort, limit: UNLOCKS_PAGE, offset })
      .then((items) => {
        setList((prev) =>
          prev.key !== key || prev.items.length !== offset
            ? prev
            : { ...prev, items: [...prev.items, ...items], done: items.length < UNLOCKS_PAGE },
        )
      })
      .catch((err) => {
        console.error('[achievements] next page failed:', err)
        setList((prev) => (prev.key !== key ? prev : { ...prev, done: true }))
      })
      .finally(() => {
        busy.current = false
      })
  }, [userId, sort, key, list])

  useNearView(sentinel, loadMore)

  const ready = list.key === key
  const sortLabel = UNLOCK_SORTS.find((s) => s.id === sort)?.label

  return (
    <>
      {showcaseOn ? (
        <ShowcaseSection
          picks={picks}
          pins={pins}
          labeled
          provider="all"
          isOwnProfile={isOwnProfile}
          onRetry={onRetryShowcase}
          onOpenItem={onOpenItem}
        />
      ) : null}

      {collectionsOn ? (
        <CollectionsSection
          collections={collections}
          provider="all"
          isOwnProfile={isOwnProfile}
          labeled
          onNew={onNewCollection}
          onOpen={openCollection}
        />
      ) : null}

      <div className="ach-page__summary">
        <p className="ach-page__summary-total">
          <b>{formatCount(total)}</b>
          <span> across {rows.length} platforms</span>
        </p>
        <AchievementSplit rows={rows} onSelect={onSelectTab} />
      </div>

      <div className="ach-page__section">
        <h2 className="ach-page__section-title">Every achievement</h2>
        <AchTextAction onClick={() => setSortOpen(true)}>{sortLabel}</AchTextAction>
      </div>

      {ready && list.error ? (
        <div className="ach-page__inline">
          <InlineErrorBanner message={LOAD_ERROR} onRetry={() => setRetry((n) => n + 1)} />
        </div>
      ) : (
        <Arrive ready={ready} placeholder={<UnlockRowSkeletons />}>
          {list.items.length > 0 ? (
            <div className="ach-page__box">
              {list.items.map((item, i) => (
                <AchievementRow
                  key={`${item.provider}:${item.gameId}:${item.achievementId}:${i}`}
                  item={item}
                  onOpen={onOpenItem}
                  hasNote={Boolean(notes?.has(itemKey(item)))}
                />
              ))}
              {!list.done ? <div ref={setSentinel} className="ach-page__sentinel" aria-hidden="true" /> : null}
            </div>
          ) : null}
        </Arrive>
      )}

      <MenuSheet
        isOpen={sortOpen}
        onClose={() => setSortOpen(false)}
        title="Sort"
        items={UNLOCK_SORTS.map((s) => ({
          label: s.label,
          selected: s.id === sort,
          onClick: () => setSort(s.id),
        }))}
      />
    </>
  )
}

// ── Showcase (the owner's pins; nothing here is ever picked automatically) ──

/** Per-platform wording: "trophies" on PlayStation, "achievements" elsewhere. */
function pinNoun(provider) {
  return provider === 'psn' ? 'trophies' : 'achievements'
}

/**
 * The Showcase section of a tab. `pins` are the cards to show; `labeled` puts
 * the platform under each card (the All tab). `picks` is the page's showcase
 * state ({ userId, items, error }) or null before it is read.
 *
 *   pins, no error   header (+ Edit for the owner when `onEdit` is given) and cards
 *   no pins, owner   one dashed row; `onEdit` makes it the tap target that opens
 *                    the popup, without it the row is quiet text (All tab)
 *   no pins, visitor nothing at all
 */
function ShowcaseSection({
  picks,
  pins,
  labeled,
  provider,
  isOwnProfile,
  canEdit,
  onEdit,
  onRetry,
  onOpenItem,
}) {
  const loaded = picks !== null && !picks.error
  const header = (
    <div className="ach-page__section">
      <h2 className="ach-page__section-title">Showcase</h2>
      {isOwnProfile && pins.length > 0 && onEdit ? (
        <AchTextAction disabled={!canEdit} onClick={onEdit}>
          Edit
        </AchTextAction>
      ) : null}
    </div>
  )
  if (picks && picks.error) {
    return (
      <>
        {header}
        <div className="ach-page__inline">
          <InlineErrorBanner message={LOAD_ERROR} onRetry={onRetry} />
        </div>
      </>
    )
  }
  if (loaded && pins.length === 0) {
    if (!isOwnProfile) return null
    const name = PLATFORM_NAMES[provider] || provider
    const text = onEdit
      ? `Pin up to ${SHOWCASE_COUNT} ${name} ${pinNoun(provider)}. Only you see this row.`
      : 'Pin from any platform tab.'
    const body = (
      <>
        <span className="ach-page__pin-empty-icon" aria-hidden="true">
          <Pin size={18} />
        </span>
        <span className="ach-page__pin-empty-text">
          <b>Nothing pinned yet</b>
          <span>{text}</span>
        </span>
        {onEdit ? <span className="ach-page__pin-empty-add">Add</span> : null}
      </>
    )
    return (
      <>
        <div className="ach-page__section">
          <h2 className="ach-page__section-title">Showcase</h2>
        </div>
        {onEdit ? (
          <button type="button" className="ach-page__pin-empty" disabled={!canEdit} onClick={onEdit}>
            {body}
          </button>
        ) : (
          <div className="ach-page__pin-empty ach-page__pin-empty--quiet">{body}</div>
        )}
      </>
    )
  }
  return (
    <>
      {header}
      <Arrive ready={loaded} placeholder={<RareSkeletons count={SHOWCASE_COUNT} />}>
        <div className="ach-page__rare">
          {pins.map((item) => (
            <RareCard
              key={`${item.provider}:${item.gameId}:${item.achievementId}`}
              item={item}
              onOpen={onOpenItem}
              platform={labeled ? PLATFORM_NAMES[item.provider] || item.provider : undefined}
            />
          ))}
        </div>
      </Arrive>
    </>
  )
}

// ── Platform tab ────────────────────────────────────────────────────────────

function statusLine(row) {
  const name = PLATFORM_NAMES[row.provider] || row.provider
  switch (row.syncStatus) {
    case 'ok':
      return { dot: true, text: `${name} · ${formatSyncedAgo(row.lastSyncedAt)}` }
    case 'private':
      return {
        dot: false,
        text: row.provider === 'psn' ? 'Trophies are private' : 'Achievements are private',
      }
    case 'pending':
    case 'syncing':
      return { dot: false, text: 'Syncing...' }
    case 'error':
      return { dot: false, text: "Couldn't sync" }
    default:
      return { dot: false, text: name }
  }
}

function Identity({ row }) {
  const Icon = PLATFORM_ICONS[row.provider]
  const avatar = httpsOrNull(row.avatarUrl)
  const status = statusLine(row)
  return (
    <div className="ach-page__identity">
      {avatar ? (
        <img className="ach-page__avatar" src={avatar} alt="" loading="lazy" decoding="async" />
      ) : (
        <span className="ach-page__avatar ach-page__avatar--well" aria-hidden="true">
          {Icon ? <Icon size={22} strokeWidth={1.75} /> : null}
        </span>
      )}
      <span className="ach-page__identity-text">
        <b className="ach-page__handle">{row.handle || PLATFORM_NAMES[row.provider]}</b>
        <span className="ach-page__status">
          {status.dot ? <span className="ach-page__status-dot" aria-hidden="true" /> : null}
          {status.text}
        </span>
      </span>
    </div>
  )
}

function HeadlineBox({ row }) {
  const head = headline(row)
  const grid = pageGrid(row)
  const progressNum = Number(head.progress)
  const hasProgress = head.progress !== undefined && Number.isFinite(progressNum)
  return (
    <div className="ach-page__box ach-page__headline">
      <p className="ach-page__headline-label">{head.label}</p>
      <p className="ach-page__headline-value">
        <b>{head.value}</b>
        {head.sub ? <span>{head.sub}</span> : null}
      </p>
      {hasProgress ? (
        <>
          <span className="ach-page__progress" aria-hidden="true">
            <span
              className="ach-page__progress-fill"
              style={{ width: `${Math.max(0, Math.min(100, progressNum))}%` }}
            />
          </span>
          {head.progressText ? <p className="ach-page__progress-text">{head.progressText}</p> : null}
        </>
      ) : null}
      <div className="ach-page__grid">
        {grid.map(([value, label]) => (
          <span key={label} className="ach-page__grid-cell">
            <b>{value}</b>
            <span>{label}</span>
          </span>
        ))}
      </div>
    </div>
  )
}

function RareSkeletons({ count = RARE_COUNT }) {
  return (
    <div className="ach-page__rare" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className="ach-page__rcard-sk" />
      ))}
    </div>
  )
}

/**
 * One achievement card in a horizontal row (Showcase and Rarest share it).
 * `platform` (the All tab's Showcase) adds a small platform label under it.
 */
function RareCard({ item, onOpen, platform }) {
  return (
    <button type="button" className="ach-page__rcard" onClick={() => onOpen(item)}>
      <AchievementIcon iconUrl={item.iconUrl} size={28} radius={8} trophySize={16} />
      <span className="ach-page__rcard-name">{item.name}</span>
      {item.gameTitle ? <span className="ach-page__rcard-game">{item.gameTitle}</span> : null}
      {item.percent !== null ? (
        <span className={`ach-page__rcard-pct ${rarityClass(item.percent)}`}>
          {RARITY_LABEL[rarityTier(item.percent)]} · {formatPercent(item.percent)}
        </span>
      ) : null}
      {platform ? <span className="ach-page__rcard-platform">{platform}</span> : null}
    </button>
  )
}

/**
 * One collection in the Collections row: up to three overlapping icons, title,
 * count ("trophies" on PlayStation). `platform` puts the small platform label
 * under it (the All tab), like the pins.
 */
function CollectionCard({ collection, own, platform, onOpen }) {
  const count = collection.itemCount
  const sub = `${count} ${achievementNoun(collection.provider, count)}`
  return (
    <button type="button" className="ach-page__ccard" onClick={() => onOpen(collection)}>
      <span className="ach-page__ccard-icons" aria-hidden="true">
        {collection.preview.map((entry, i) => (
          <span key={i} className="ach-page__ccard-icon">
            <AchievementIcon iconUrl={entry.iconUrl} size={34} radius={10} trophySize={16} />
          </span>
        ))}
      </span>
      <span className="ach-page__ccard-title">{collection.title}</span>
      <span className="ach-page__ccard-sub">
        {sub}
        {own && !collection.isPublic ? ' · private' : ''}
      </span>
      {platform ? <span className="ach-page__rcard-platform">{platform}</span> : null}
    </button>
  )
}

/**
 * Opens a collection's page. Records where the list is first, so Back lands
 * here. Both tabs use it.
 */
function useOpenCollection(onViewChange) {
  const navigate = useNavigate()
  const location = useLocation()
  return useCallback(
    (collection) => {
      onViewChange({ scrollTop: mainScrollTop() })
      navigate(
        `${location.pathname.replace(/\/+$/, '')}/collection/${encodeURIComponent(collection.id)}`,
        { state: { collection } },
      )
    },
    [navigate, location.pathname, onViewChange],
  )
}

/**
 * The Collections section of a tab. A platform tab shows that platform's
 * collections only; All shows every one, each with its platform label
 * (`labeled`). The owner always gets the section, with the New card at the end;
 * a visitor gets it only when there is a public one to show.
 */
function CollectionsSection({ collections, provider, isOwnProfile, labeled, onNew, onOpen }) {
  const shown = collectionsFor(collections.items, provider).filter(
    (collection) => isOwnProfile || collection.isPublic,
  )
  if (!isOwnProfile && !(collections.loaded && shown.length > 0)) return null
  return (
    <>
      <div className="ach-page__section">
        <h2 className="ach-page__section-title">Collections</h2>
      </div>
      {collections.error ? (
        <div className="ach-page__inline">
          <InlineErrorBanner message={LOAD_ERROR} onRetry={collections.retry} />
        </div>
      ) : (
        <Arrive ready={collections.loaded} placeholder={<CollectionSkeletons />}>
          <div className="ach-page__rare">
            {shown.map((collection) => (
              <CollectionCard
                key={collection.id}
                collection={collection}
                own={isOwnProfile}
                platform={labeled ? PLATFORM_NAMES[collection.provider] || collection.provider : undefined}
                onOpen={onOpen}
              />
            ))}
            {isOwnProfile ? (
              <button type="button" className="ach-page__ccard ach-page__ccard--new" onClick={onNew}>
                <Plus size={20} aria-hidden="true" />
                <span>New</span>
              </button>
            ) : null}
          </div>
        </Arrive>
      )}
    </>
  )
}

function CollectionSkeletons() {
  return (
    <div className="ach-page__rare" aria-hidden="true">
      {[0, 1].map((i) => (
        <Skeleton key={i} className="ach-page__ccard-sk" />
      ))}
    </div>
  )
}

/** Stands in for the whole section stack until the page's layout is known. */
function SectionsSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="ach-page__section">
        <Skeleton width={72} height={20} />
      </div>
      <GameRowSkeletons />
    </div>
  )
}

// ── Insights ────────────────────────────────────────────────────────────────

/** The newest INSIGHT_YEARS years, newest first. */
function newestYears(years) {
  const list = Array.isArray(years) ? years.filter((y) => Number.isInteger(y)) : []
  return [...new Set(list)].sort((a, b) => b - a).slice(0, INSIGHT_YEARS)
}

/**
 * One cached insights read, seeded from its peek so a remount paints the data
 * on the first render. When the key changes the last data stays up until the
 * new data arrives (no height change); `year` says which year that data is for.
 */
function useInsightsRead(userId, provider, year, enabled) {
  const key = `${userId}:${provider}:${year ?? 'all'}`
  const [state, setState] = useState(() => {
    const warm = enabled ? peekPlatformInsights(userId, { provider, year }) : undefined
    return warm
      ? { key, year, data: warm, error: false }
      : { key: '', year, data: null, error: false }
  })
  const [retry, setRetry] = useState(0)
  const shown = useRef(state)
  shown.current = state

  useEffect(() => {
    if (!enabled) return undefined
    let alive = true
    getPlatformInsightsCached(userId, { provider, year }, { force: retry > 0 })
      .then((data) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setState((prev) =>
              prev.key === key && !prev.error && sameData(prev.data, data)
                ? prev
                : { key, year, data, error: false },
            )
          },
          { placeholder: shown.current.data === null },
        )
      })
      .catch((err) => {
        console.error('[achievements] insights failed:', err)
        // Data already on screen stays; the banner is only for nothing to show.
        if (alive) {
          setState((prev) =>
            prev.key === key || prev.data ? prev : { key, year, data: null, error: true },
          )
        }
      })
    return () => {
      alive = false
    }
  }, [userId, provider, year, key, enabled, retry])

  return {
    data: state.data,
    year: state.year,
    error: state.error && state.data === null,
    retry: () => setRetry((n) => n + 1),
  }
}

function insightsSummary(data, year, best) {
  const parts = []
  parts.push(
    year === null
      ? `${formatCount(data.total)} unlocked`
      : `${formatCount(data.total)} unlocked in ${year}`,
  )
  if (best) parts.push(year === null ? `Best year: ${best}` : `Best month: ${best}`)
  const rarity = rarityParts(data.rarity)
  if (rarity.length > 0) {
    parts.push(`By rarity: ${rarity.map((p) => `${formatCount(p.count)} ${p.label.toLowerCase()}`).join(', ')}`)
  }
  return `${parts.join('. ')}.`
}

function InsightsBox({ data, year }) {
  const isYear = year !== null && Array.isArray(data.byMonth)
  let bars = []
  let labels = []
  let best = ''
  let bestLabel = ''
  if (isYear) {
    bars = insightBars(data.byMonth)
    labels = MONTH_LETTERS
    const peak = bars.findIndex((b) => b.peak)
    if (peak >= 0) {
      best = MONTH_NAMES[peak].slice(0, 3)
      bestLabel = MONTH_NAMES[peak]
    }
  } else if (Array.isArray(data.byYear)) {
    const rows = [...data.byYear].sort((a, b) => a.year - b.year)
    const all = insightBars(rows.map((r) => r.count))
    const peak = all.findIndex((b) => b.peak)
    if (peak >= 0) {
      best = String(rows[peak].year)
      bestLabel = best
    }
    bars = all.slice(-YEAR_BARS)
    labels = rows.slice(-YEAR_BARS).map((r) => String(r.year).slice(-2))
  }
  const start = YEAR_BARS - bars.length + 1
  const parts = rarityParts(data.rarity)
  const n = data.total

  return (
    <div
      className="ach-page__box ach-page__ins"
      role="group"
      aria-label={insightsSummary(data, isYear ? year : null, bestLabel)}
    >
      <p className="ach-page__ins-row">
        <b>{isYear ? `${formatCount(n)} unlocked in ${year}` : `${formatCount(n)} unlocked`}</b>
        {n > 0 && best ? <span>{isYear ? `Best month: ${best}` : `Best year: ${best}`}</span> : null}
      </p>

      {bars.length > 0 ? (
        <>
          <div className="ach-page__ins-bars" aria-hidden="true">
            {bars.map((bar, i) => (
              <i
                key={i}
                className={`ach-page__ins-bar${bar.peak ? ' ach-page__ins-bar--peak' : ''}`}
                style={{ height: `${bar.ratio * 100}%`, gridColumnStart: start + i }}
              />
            ))}
          </div>
          <div className="ach-page__ins-labels" aria-hidden="true">
            {labels.map((label, i) => (
              <span key={i} style={{ gridColumnStart: start + i }}>
                {label}
              </span>
            ))}
          </div>
        </>
      ) : null}

      {parts.length > 0 ? (
        <>
          <div className="ach-page__ins-rule" />
          <p className="ach-page__ins-row">
            <b>By rarity</b>
          </p>
          <div className="ach-page__ins-stack" aria-hidden="true">
            {parts.map((part) => (
              <i
                key={part.tier}
                className={`ach-page__ins-seg ach-page__ins-seg--${part.tier} ach-rarity--${part.tier}`}
                style={{ flexGrow: part.count }}
              />
            ))}
          </div>
          <div className="ach-page__ins-legend" aria-hidden="true">
            {parts.map((part) => (
              <span key={part.tier}>
                <i
                  className={`ach-page__ins-dot ach-page__ins-dot--${part.tier} ach-rarity--${part.tier}`}
                />
                <b>{formatCount(part.count)}</b>
                {part.label}
              </span>
            ))}
          </div>
        </>
      ) : null}
    </div>
  )
}

/**
 * The Insights section for one platform tab. The all-time read always runs
 * (it carries the list of years); the year read runs once the year is known.
 * Both start from their peeks, so a back navigation paints the full box.
 * Hidden when the all-time total is 0.
 */
function InsightsSection({ userId, provider, initialYear, onViewChange }) {
  const [picked, setPicked] = useState(() => {
    if (initialYear === 'all') return 'all'
    return Number.isInteger(initialYear) ? initialYear : undefined
  })
  const all = useInsightsRead(userId, provider, null, true)
  const years = useMemo(() => newestYears(all.data?.years), [all.data])

  let year = null
  if (picked !== 'all' && years.length > 0) year = years.includes(picked) ? picked : years[0]
  const yearRead = useInsightsRead(userId, provider, year, year !== null)
  const view = year === null ? all : yearRead

  if (all.data && all.data.total === 0) return null

  const choose = (next) => {
    setPicked(next)
    onViewChange({ insightsYear: next })
  }
  const chips = [...years].reverse()
  const ready = view.data !== null
  const failed = !ready && (view.error || (year !== null && all.error))

  return (
    <>
      <div className="ach-page__section">
        <h2 className="ach-page__section-title">Insights</h2>
        {chips.length > 0 ? (
          <div className="ach-page__ins-chips" role="group" aria-label="Insights period">
            <AchChip selected={year === null} onClick={() => choose('all')}>
              All time
            </AchChip>
            {chips.map((y) => (
              <AchChip key={y} selected={year === y} onClick={() => choose(y)}>
                {y}
              </AchChip>
            ))}
          </div>
        ) : null}
      </div>
      {failed ? (
        <div className="ach-page__inline">
          <InlineErrorBanner
            message={LOAD_ERROR}
            onRetry={() => {
              all.retry()
              yearRead.retry()
            }}
          />
        </div>
      ) : (
        <Arrive ready={ready} placeholder={<Skeleton className="ach-page__ins-sk" />}>
          {ready ? <InsightsBox data={view.data} year={view.year} /> : null}
        </Arrive>
      )}
    </>
  )
}

/**
 * The Hunting section (owner only): the locked achievements the player tracks
 * on this platform, newest first, five at a time. "See all" lists the rest in
 * place. Hidden when nothing is tracked here (and until the read has landed).
 */
function HuntingSection({ tracked, provider, onOpenItem }) {
  const [expanded, setExpanded] = useState(false)
  const items = useMemo(
    () => (tracked || []).filter((entry) => entry.provider === provider),
    [tracked, provider],
  )
  if (items.length === 0) return null

  const shownItems = expanded ? items : items.slice(0, HUNTING_COUNT)
  return (
    <>
      <div className="ach-page__section">
        <h2 className="ach-page__section-title">Hunting</h2>
        <span className="ach-page__section-note">{items.length} tracked</span>
      </div>
      <div className="ach-page__box">
        {shownItems.map((item) => (
          <AchievementRow
            key={itemKey(item)}
            item={item}
            onOpen={onOpenItem}
            sub={item.gameTitle ?? ''}
            locked
          />
        ))}
      </div>
      {!expanded && items.length > HUNTING_COUNT ? (
        <div className="ach-page__more">
          <AchTextAction onClick={() => setExpanded(true)}>See all</AchTextAction>
        </div>
      ) : null}
    </>
  )
}

export function GameRowSkeletons() {
  return (
    <div className="ach-page__box" aria-hidden="true">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="ach-page__game ach-page__game--sk">
          <Skeleton className="ach-page__cover-sk" />
          <span className="ach-page__game-text">
            <Skeleton width="60%" height={15} />
            <Skeleton width="45%" height={13} />
          </span>
        </div>
      ))}
    </div>
  )
}

export function GameRow({ game, cover, onOpen }) {
  const total = Number(game.total) || 0
  const unlocked = Number(game.unlocked) || 0
  const hasAchievements = total > 0
  // An unknown total (0) with unlocks still reads as a count, never a percent.
  const unknownTotal = !hasAchievements && unlocked > 0
  const complete = hasAchievements && unlocked === total
  const pct = hasAchievements ? Math.min(100, Math.floor((unlocked / total) * 100)) : 0
  const hours = formatHours(game.minutes)
  const last = formatLastPlayed(game.lastPlayedAt)

  return (
    <button
      type="button"
      className={`ach-page__game ach-page__game--tap${game.hidden ? ' ach-page__game--hidden' : ''}`}
      onClick={() => onOpen(game)}
    >
      {cover ? (
        <img className="ach-page__cover" src={cover} alt="" loading="lazy" decoding="async" />
      ) : (
        <span className="ach-page__cover ach-page__cover--empty" aria-hidden="true">
          <Gamepad2 size={18} />
        </span>
      )}
      <span className="ach-page__game-text">
        <span className="ach-page__game-title">
          {game.pinned ? (
            <Pin className="ach-page__pin" size={14} role="img" aria-label="Pinned" />
          ) : null}
          {game.title}
        </span>
        <span className="ach-page__game-sub">
          {hasAchievements ? (
            <>
              {formatCount(unlocked)} of {formatCount(total)} · {pct}%
              {complete ? <b className="ach-page__done"> · Completed</b> : null}
            </>
          ) : unknownTotal ? (
            `${formatCount(unlocked)} unlocked`
          ) : (
            'No achievements'
          )}
          {game.goal ? <span className="ach-page__goal-tag">Going for 100%</span> : null}
          {game.hidden ? <span className="ach-page__game-hidden"> · Hidden</span> : null}
        </span>
        {hasAchievements ? (
          <span className="ach-page__game-bar" aria-hidden="true">
            <span
              className={`ach-page__game-bar-fill${complete ? ' ach-page__game-bar-fill--done' : ''}`}
              style={{ width: `${pct}%` }}
            />
          </span>
        ) : null}
      </span>
      {hours || last ? (
        <span className="ach-page__game-side">
          {hours ? <b className="ach-page__game-hours">{hours}</b> : null}
          {last ? <span className="ach-page__game-last">{last}</span> : null}
        </span>
      ) : null}
    </button>
  )
}

function PlatformTab({
  row,
  userId,
  layout,
  showcase,
  isOwnProfile,
  tracked,
  collections,
  onNewCollection,
  canEditShowcase,
  onEditShowcase,
  onRetryShowcase,
  onOpenItem,
  initialSort,
  initialGroup,
  initialFlags,
  initialCount,
  initialInsightsYear,
  onViewChange,
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const openCollection = useOpenCollection(onViewChange)
  const provider = row.provider
  const [retry, setRetry] = useState(0)
  const [gamesSort, setGamesSort] = useState(() => validSort(GAME_SORTS, initialSort, 'recent'))
  const [gamesGroup, setGamesGroup] = useState(() => validSort(GAME_GROUPS, initialGroup, 'none'))
  const [gameFlags, setGameFlags] = useState(() => validFlags(initialFlags))
  const [viewOpen, setViewOpen] = useState(false)
  const [count, setCount] = useState(() =>
    Number.isFinite(initialCount) && initialCount > GAMES_PAGE ? Math.floor(initialCount) : GAMES_PAGE,
  )
  const key = `${userId}:${provider}:${retry}`

  // Everything the cache already holds is on the first render, so a remount
  // (back navigation) paints the full list at its restored size, no skeleton.
  const rareOptions = { provider, sort: 'rarest', limit: RARE_COUNT }
  const [rare, setRare] = useState(() => {
    const warm = peekPlatformUnlocks(userId, rareOptions)
    return warm ? { key, items: warm } : { key: '', items: [] }
  })
  const [games, setGames] = useState(() => {
    const warm = peekPlatformGames(userId, provider)
    return warm ? { key, items: warm, error: false } : { key: '', items: [], error: false }
  })
  // The player's per-game choices (goal, pin, hide): seeded from the peek, then
  // the cached reader. undefined = not read yet.
  const [prefsMap, setPrefsMap] = useState(() => peekPlatformGamePrefs(userId))
  const [covers, setCovers] = useState(() => {
    const warm = peekPlatformGames(userId, provider)
    if (!warm) return new Map()
    const merged = withGamePrefs(warm, peekPlatformGamePrefs(userId), provider)
    const ids = displayGroups(sortGames(filterGames(merged, gameFlags), gamesSort), gamesGroup, count)
      .flatMap((part) => part.items)
      .map((g) => g.igdbGameId)
    return peekPlatformCovers(ids)
  })
  const [sentinel, setSentinel] = useState(null)
  const requested = useRef(new Set())
  const mounted = useRef(true)
  const shown = useRef({ rare, games })
  shown.current = { rare, games }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let alive = true
    const force = retry > 0
    getPlatformUnlocksCached(userId, rareOptions, { force })
      .then((items) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setRare((prev) => (prev.key === key && sameData(prev.items, items) ? prev : { key, items }))
          },
          { placeholder: shown.current.rare.key !== key },
        )
      })
      .catch((err) => {
        console.error('[achievements] rarest failed:', err)
        // A shelf already on screen stays as it is.
        if (alive) setRare((prev) => (prev.key === key ? prev : { key, items: [] }))
      })
    getPlatformGamesCached(userId, provider, { force })
      .then((items) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setGames((prev) =>
              prev.key === key && !prev.error && sameData(prev.items, items)
                ? prev
                : { key, items, error: false },
            )
          },
          { placeholder: shown.current.games.key !== key },
        )
      })
      .catch((err) => {
        console.error('[achievements] games failed:', err)
        // Games already on screen stay; the error banner is only for an empty list.
        if (alive) {
          setGames((prev) => (prev.key === key && !prev.error ? prev : { key, items: [], error: true }))
        }
      })
    return () => {
      alive = false
    }
  }, [userId, provider, key, retry])

  useEffect(() => {
    let alive = true
    const painted = peekPlatformGamePrefs(userId) !== undefined
    getPlatformGamePrefsCached(userId, { force: retry > 0 })
      .then((map) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setPrefsMap((prev) =>
              prev && sameData([...prev], [...map]) ? prev : map,
            )
          },
          { placeholder: !painted },
        )
      })
      .catch((err) => {
        console.error('[achievements] game prefs failed:', err)
        // Without them the list simply shows no goals, pins or hidden games.
        if (alive) setPrefsMap((prev) => prev || new Map())
      })
    return () => {
      alive = false
    }
  }, [userId, retry])

  const merged = useMemo(
    () => (games.key === key ? withGamePrefs(games.items, prefsMap, provider) : []),
    [games, key, prefsMap, provider],
  )
  const sorted = useMemo(
    () => sortGames(filterGames(merged, gameFlags), gamesSort),
    [merged, gameFlags, gamesSort],
  )
  const groups = useMemo(
    () => displayGroups(sorted, gamesGroup, count),
    [sorted, gamesGroup, count],
  )
  const visibleGames = useMemo(() => groups.flatMap((part) => part.items), [groups])

  // Covers only for the rows on screen, so a long library is not 20 IGDB calls.
  useEffect(() => {
    const ids = visibleGames
      .map((g) => g.igdbGameId)
      .filter((id) => id && !requested.current.has(id))
    if (ids.length === 0) return
    ids.forEach((id) => requested.current.add(id))
    getCoversByIgdbIdsCached(ids).then((found) => {
      if (!mounted.current || found.size === 0) return
      setCovers((prev) => {
        for (const [id, url] of found) {
          if (prev.get(id) !== url) return new Map([...prev, ...found])
        }
        return prev
      })
    })
  }, [visibleGames])

  useEffect(() => {
    onViewChange({ gamesSort, gamesGroup, gameFlags, count })
  }, [gamesSort, gamesGroup, gameFlags, count, onViewChange])

  const showMore = useCallback(() => {
    setCount((n) => n + GAMES_PAGE)
  }, [])
  useNearView(sentinel, showMore)

  const rareReady = rare.key === key
  const gamesReady = games.key === key && prefsMap !== undefined
  const hasGames = gamesReady && !games.error && games.items.length > 0
  const filterCount = Object.values(gameFlags).filter(Boolean).length
  const gameViewLabel = `${GAME_SORTS.find((s) => s.id === gamesSort)?.label}${
    filterCount > 0 ? ` · ${filterCount} ${filterCount === 1 ? 'filter' : 'filters'}` : ''
  }`

  // ── The sections below Identity and the headline, in the owner's order ──

  // Showcase: only what the owner pinned on THIS platform; never an automatic pick.
  const picks = showcase.userId === userId ? showcase : null
  const showcaseBlock = (
    <ShowcaseSection
      picks={picks}
      pins={picks && !picks.error ? showcaseFor(picks.items, provider) : []}
      provider={provider}
      isOwnProfile={isOwnProfile}
      canEdit={canEditShowcase}
      onEdit={() => onEditShowcase(provider)}
      onRetry={onRetryShowcase}
      onOpenItem={onOpenItem}
    />
  )

  const insightsBlock = (
    <InsightsSection
      userId={userId}
      provider={provider}
      initialYear={initialInsightsYear}
      onViewChange={onViewChange}
    />
  )

  // Collections: only this platform's. The owner's include private ones and
  // end with a New card; a visitor gets the public ones, or nothing at all.
  const collectionsBlock = (
    <CollectionsSection
      collections={collections}
      provider={provider}
      isOwnProfile={isOwnProfile}
      labeled={false}
      onNew={onNewCollection}
      onOpen={openCollection}
    />
  )

  const rarestBlock =
    !rareReady || rare.items.length > 0 ? (
      <>
        <div className="ach-page__section">
          <h2 className="ach-page__section-title">Rarest</h2>
        </div>
        <Arrive ready={rareReady} placeholder={<RareSkeletons />}>
          <div className="ach-page__rare">
            {rare.items.map((item) => (
              <RareCard key={`${item.gameId}:${item.achievementId}`} item={item} onOpen={onOpenItem} />
            ))}
          </div>
        </Arrive>
      </>
    ) : null

  const gamesBlock =
      gamesReady && !games.error && games.items.length === 0 ? null : (
        <>
          <div className="ach-page__section">
            <h2 className="ach-page__section-title">Games</h2>
            {gamesReady && !games.error ? (
              <AchTextAction onClick={() => setViewOpen(true)}>{gameViewLabel}</AchTextAction>
            ) : null}
          </div>
          {gamesReady && games.error ? (
            <div className="ach-page__inline">
              <InlineErrorBanner message={LOAD_ERROR} onRetry={() => setRetry((n) => n + 1)} />
            </div>
          ) : (
            <Arrive ready={gamesReady} placeholder={<GameRowSkeletons />}>
              <div className="ach-page__box">
                {hasGames && sorted.length === 0 ? (
                  <div className="ach-page__nomatch">
                    <p className="ach-page__nomatch-text">No games match this view</p>
                    <AchTextAction
                      onClick={() => {
                        setGameFlags(NO_FLAGS)
                        setCount(GAMES_PAGE)
                      }}
                    >
                      Clear
                    </AchTextAction>
                  </div>
                ) : null}
                {groups.map((part) => (
                  <Fragment key={part.label ?? 'all'}>
                    {part.label ? <p className="ach-page__group">{part.label}</p> : null}
                    {part.items.map((game) => (
                      <GameRow
                        key={game.gameId}
                        game={game}
                        cover={game.igdbGameId ? covers.get(String(game.igdbGameId)) : null}
                        onOpen={(opened) => {
                          // Record where the list is before leaving, so Back lands here.
                          onViewChange({ scrollTop: mainScrollTop() })
                          navigate(
                            `${location.pathname.replace(/\/+$/, '')}/${provider}/${encodeURIComponent(opened.gameId)}`,
                            { state: { game: opened } },
                          )
                        }}
                      />
                    ))}
                  </Fragment>
                ))}
                {count < sorted.length ? (
                  <div ref={setSentinel} className="ach-page__sentinel" aria-hidden="true" />
                ) : null}
              </div>
            </Arrive>
          )}
        </>
      )

  // Hunting is the owner's own list: a visitor never sees it.
  const huntingBlock = isOwnProfile ? (
    <HuntingSection tracked={tracked} provider={provider} onOpenItem={onOpenItem} />
  ) : null

  const blocks = {
    showcase: showcaseBlock,
    insights: insightsBlock,
    hunting: huntingBlock,
    collections: collectionsBlock,
    rarest: rarestBlock,
    games: gamesBlock,
  }

  return (
    <>
      <Identity row={row} />
      <HeadlineBox row={row} />

      <Arrive ready={layout.ready} placeholder={<SectionsSkeleton />}>
        {layout.sections
          .filter((section) => section.on)
          .map((section) => (
            <Fragment key={section.id}>{blocks[section.id]}</Fragment>
          ))}
      </Arrive>

      <AchievementViewModal
        isOpen={viewOpen}
        onClose={() => setViewOpen(false)}
        games={merged}
        value={{ sort: gamesSort, group: gamesGroup, flags: gameFlags }}
        userId={userId}
        isOwnProfile={isOwnProfile}
        onApply={({ sort, group, flags }) => {
          setGamesSort(sort)
          setGamesGroup(validSort(GAME_GROUPS, group, 'none'))
          setGameFlags(validFlags(flags))
          setCount(GAMES_PAGE)
        }}
      />
    </>
  )
}

// ── Page ────────────────────────────────────────────────────────────────────

function PageSkeleton() {
  return (
    <div aria-busy="true">
      <div className="ach-page__tabs">
        <Skeleton width={40} height={16} className="ach-page__tab-sk" />
        <Skeleton width={56} height={16} className="ach-page__tab-sk" />
        <Skeleton width={72} height={16} className="ach-page__tab-sk" />
      </div>
      <Skeleton className="ach-page__box-sk" />
      <UnlockRowSkeletons count={4} />
    </div>
  )
}

/** A cached summary with something to show (own and visitor views alike). */
function hasVisibleAchievements(userId) {
  const rows = peekPlatformSummary(userId)
  return Array.isArray(rows)
    && rows.some((row) => row.achievementsVisible && ACHIEVEMENT_PROVIDERS.includes(row.provider))
}

function AchievementsPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { userId, user, isOwnProfile, resolving } = useRouteUserWithCache(hasVisibleAchievements)

  // Back navigation: the cached summary is on the first render, so the page is
  // full-height before App.jsx restores the scroll offset.
  const [fetched, setFetched] = useState(() => {
    const cached = userId ? peekPlatformSummary(userId) : undefined
    return cached ? { userId, rows: cached, error: false } : { userId: null, rows: [], error: false }
  })
  const [reload, setReload] = useState(0)
  // Back from a game returns to the same tab, sorts and loaded rows. The value
  // is per history entry; a fresh visit finds none and starts as it always did.
  const { saved, save } = useAchievementsViewState(location.key)
  const restoreRef = useRef(saved)
  const [picked, setPicked] = useState(() => (typeof saved?.tab === 'string' ? saved.tab : null))
  const [selected, setSelected] = useState(null)
  const [customizeOpen, setCustomizeOpen] = useState(false)
  // The Showcase popup edits one platform; it is kept while the popup fades out.
  const [showcaseOpen, setShowcaseOpen] = useState(false)
  const [showcaseProvider, setShowcaseProvider] = useState(null)
  // The owner's notes and tracked achievements (peek-seeded; nothing is read
  // for a visitor).
  const marks = useAchievementMarks(userId, isOwnProfile)

  // The collections on this page (the owner's all, a visitor's public ones),
  // peek-seeded. The create popup is the owner's only.
  const collections = useCollectionList(userId)
  const [collectionOpen, setCollectionOpen] = useState(false)

  // The owner's saved page layout: read once per page (not per tab) and seeded
  // from its peek, so a back navigation paints the saved order at once.
  const [prefsState, setPrefsState] = useState(() => {
    const warm = userId ? peekAchievementPagePrefs(userId) : undefined
    return warm ? { userId, value: warm, error: false } : { userId: null, value: null, error: false }
  })
  useEffect(() => {
    if (!userId) return undefined
    let alive = true
    const painted = peekAchievementPagePrefs(userId) !== undefined
    getAchievementPagePrefsCached(userId)
      .then((value) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setPrefsState((prev) =>
              prev.userId === userId && !prev.error && sameData(prev.value, value)
                ? prev
                : { userId, value, error: false },
            )
          },
          { placeholder: !painted },
        )
      })
      .catch((err) => {
        console.error('[achievements] page prefs failed:', err)
        // A saved layout already on screen stays; otherwise the defaults show.
        if (alive) {
          setPrefsState((prev) =>
            prev.userId === userId ? prev : { userId, value: null, error: true },
          )
        }
      })
    return () => {
      alive = false
    }
  }, [userId])

  const prefsKnown = prefsState.userId === userId
  const prefsLoaded = prefsKnown && !prefsState.error
  const layout = useMemo(
    () => ({
      ready: prefsKnown,
      sections: normalizeSections(prefsLoaded ? prefsState.value?.sections : []),
    }),
    [prefsKnown, prefsLoaded, prefsState.value],
  )
  // The Showcase section's switch in Customize also hides it on the All tab.
  const showcaseOn = layout.sections.find((section) => section.id === 'showcase')?.on !== false
  // Likewise the Collections section's switch hides it on the All tab.
  const collectionsOn = layout.sections.find((section) => section.id === 'collections')?.on !== false

  // Every platform's pins (each tab shows its own, All shows them all). The
  // owner and a visitor read the same thing: only what was pinned.
  const needShowcase = Boolean(userId)
  const [showcase, setShowcase] = useState(() => {
    const warm = userId ? peekPlatformShowcase(userId) : undefined
    return warm ? { userId, items: warm, error: false } : { userId: null, items: [], error: false }
  })
  const [showcaseRetry, setShowcaseRetry] = useState(0)
  useEffect(() => {
    if (!needShowcase) return undefined
    let alive = true
    const painted = peekPlatformShowcase(userId) !== undefined
    getPlatformShowcaseCached(userId, { force: showcaseRetry > 0 })
      .then((items) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setShowcase((prev) =>
              prev.userId === userId && !prev.error && sameData(prev.items, items)
                ? prev
                : { userId, items, error: false },
            )
          },
          { placeholder: !painted },
        )
      })
      .catch((err) => {
        console.error('[achievements] showcase failed:', err)
        if (alive) {
          setShowcase((prev) =>
            prev.userId === userId && !prev.error ? prev : { userId, items: [], error: true },
          )
        }
      })
    return () => {
      alive = false
    }
  }, [userId, needShowcase, showcaseRetry])

  const showcaseLoaded = showcase.userId === userId && !showcase.error

  // A save from either popup updates the page in place. The cached reads are
  // refetched so a later Back paints the saved values, not the old ones.
  const handleSaved = useCallback(
    ({ prefs, picks }) => {
      if (prefs) {
        setPrefsState({ userId, value: prefs, error: false })
        getAchievementPagePrefsCached(userId, { force: true }).catch(() => {})
      }
      if (picks) {
        setShowcase({ userId, items: picks, error: false })
        getPlatformShowcaseCached(userId, { force: true }).catch(() => {})
      }
    },
    [userId],
  )

  // What the popup's Pin tile needs, and how it opens a platform's Showcase popup.
  const showcaseCtx = useMemo(
    () => ({
      ready: showcaseLoaded,
      picks: showcase.userId === userId ? showcase.items : [],
      onSaved: handleSaved,
      onEdit: (provider) => {
        setShowcaseProvider(provider)
        setShowcaseOpen(true)
      },
    }),
    [showcaseLoaded, showcase, userId, handleSaved],
  )

  // Scroll offset: App.jsx already puts .main-content back on a back navigation
  // (it records the offset as the page is left), so it is only recorded here
  // for a reload. App resets the scroller to 0 before this page unmounts, so
  // an unmount that reads 0 does not overwrite the real offset.
  useEffect(() => {
    const saveScroll = () => save({ scrollTop: mainScrollTop() })
    window.addEventListener('pagehide', saveScroll)
    return () => {
      window.removeEventListener('pagehide', saveScroll)
      const top = mainScrollTop()
      if (top > 0) save({ scrollTop: top })
    }
  }, [save])

  useEffect(() => {
    if (!userId) return undefined
    let alive = true
    const painted = peekPlatformSummary(userId) !== undefined
    // A retry tap (reload > 0) always refetches.
    getPlatformSummaryCached(userId, { force: reload > 0 })
      .then((rows) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setFetched((prev) =>
              prev.userId === userId && !prev.error && sameData(prev.rows, rows)
                ? prev
                : { userId, rows, error: false },
            )
          },
          { placeholder: !painted },
        )
      })
      .catch((err) => {
        console.error('[achievements] summary failed:', err)
        // Cached numbers already on screen stay; no error banner swap.
        if (alive) {
          setFetched((prev) =>
            prev.userId === userId && !prev.error ? prev : { userId, rows: [], error: true },
          )
        }
      })
    return () => {
      alive = false
    }
  }, [userId, reload])

  const hasData = Boolean(userId) && fetched.userId === userId
  const loading = resolving || (Boolean(userId) && !hasData)
  const failed = hasData && fetched.error

  const rows = useMemo(
    () => (hasData ? fetched.rows : []).filter((row) => ACHIEVEMENT_PROVIDERS.includes(row.provider)),
    [hasData, fetched.rows],
  )
  const visibleRows = useMemo(() => rows.filter((row) => row.achievementsVisible), [rows])

  const hasAll = visibleRows.length >= 2
  const isTab = (tab) =>
    typeof tab === 'string' &&
    ((tab === 'all' && hasAll) || visibleRows.some((row) => row.provider === tab))

  let defaultTab = 'all'
  const mainRow = visibleRows.find((row) => row.isMain)
  if (isTab(location.state?.tab)) defaultTab = location.state.tab
  else if (mainRow) defaultTab = mainRow.provider
  else if (!hasAll && visibleRows[0]) defaultTab = visibleRows[0].provider
  const tab = isTab(picked) ? picked : defaultTab

  // The saved sorts and count belong to the saved tab only, and only until the
  // user picks another tab (the new tab then starts with its own defaults).
  const restored = restoreRef.current && restoreRef.current.tab === tab ? restoreRef.current : null

  const pick = (next) => {
    if (next === tab) return
    restoreRef.current = null
    setPicked(next)
    save({
      tab: next,
      allSort: 'rarest',
      allCount: UNLOCKS_PAGE,
      gamesSort: 'recent',
      gamesGroup: 'none',
      gameFlags: NO_FLAGS,
      insightsYear: null,
      count: GAMES_PAGE,
    })
  }

  const settled = !loading && !failed && visibleRows.length > 0
  useEffect(() => {
    if (settled) save({ tab })
  }, [settled, tab, save])

  const total = visibleRows.reduce((sum, row) => sum + unlockedOf(row), 0)
  let subtitle = null
  if (visibleRows.length >= 2) subtitle = `${formatCount(total)} across ${visibleRows.length} platforms`
  else if (visibleRows.length === 1) {
    subtitle = `${formatCount(total)} ${visibleRows[0].provider === 'psn' ? 'trophies' : 'achievements'}`
  }

  const name = user?.display_name || user?.username || 'This player'
  const activeRow = visibleRows.find((row) => row.provider === tab) || null
  // The slider button is the owner's only; a visitor keeps the spacer.
  const canCustomize = isOwnProfile && settled

  let content = null
  if (failed) {
    content = (
      <div className="ach-page__inline">
        <InlineErrorBanner
          message={LOAD_ERROR}
          onRetry={() => {
            setFetched({ userId: null, rows: [], error: false })
            setReload((n) => n + 1)
          }}
        />
      </div>
    )
  } else if (visibleRows.length === 0) {
    content = isOwnProfile ? null : (
      <p className="ach-page__private">{name} keeps achievements private.</p>
    )
  } else {
    content = (
      <>
        <div className="ach-page__tabs" role="tablist" aria-label="Platforms">
          {hasAll ? (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'all'}
              className={`ach-page__tab${tab === 'all' ? ' ach-page__tab--active' : ''}`}
              onClick={() => pick('all')}
            >
              All
            </button>
          ) : null}
          {visibleRows.map((row) => (
            <button
              key={row.provider}
              type="button"
              role="tab"
              aria-selected={tab === row.provider}
              className={`ach-page__tab${tab === row.provider ? ' ach-page__tab--active' : ''}`}
              onClick={() => pick(row.provider)}
            >
              {PLATFORM_NAMES[row.provider]}
            </button>
          ))}
        </div>
        <ContentSwap swapKey={`${userId}:${tab}`} className="ach-page__pane">
          {tab === 'all' ? (
            <AllTab
              rows={visibleRows}
              userId={userId}
              notes={marks.notes}
              showcase={showcase}
              showcaseOn={showcaseOn}
              collections={collections}
              collectionsOn={collectionsOn}
              onNewCollection={() => setCollectionOpen(true)}
              isOwnProfile={isOwnProfile}
              onRetryShowcase={() => setShowcaseRetry((n) => n + 1)}
              onSelectTab={pick}
              onOpenItem={setSelected}
              initialSort={restored?.allSort}
              initialCount={restored?.allCount}
              onViewChange={save}
            />
          ) : activeRow ? (
            <PlatformTab
              row={activeRow}
              userId={userId}
              layout={layout}
              showcase={showcase}
              isOwnProfile={isOwnProfile}
              tracked={marks.tracked}
              collections={collections}
              onNewCollection={() => setCollectionOpen(true)}
              canEditShowcase={showcaseLoaded}
              onEditShowcase={(provider) => {
                setShowcaseProvider(provider)
                setShowcaseOpen(true)
              }}
              onRetryShowcase={() => setShowcaseRetry((n) => n + 1)}
              onOpenItem={setSelected}
              initialSort={restored?.gamesSort}
              initialGroup={restored?.gamesGroup}
              initialFlags={restored?.gameFlags}
              initialCount={restored?.count}
              initialInsightsYear={restored?.insightsYear}
              onViewChange={save}
            />
          ) : null}
        </ContentSwap>
      </>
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
          <h1 className="ach-page__title text-title">Achievements</h1>
          {!loading && !failed && subtitle ? (
            <p className="ach-page__subtitle text-caption">{subtitle}</p>
          ) : null}
        </div>
        {canCustomize ? (
          <AchIconButton
            label="Customize"
            icon={<SlidersHorizontal aria-hidden="true" />}
            disabled={!prefsLoaded}
            onClick={() => setCustomizeOpen(true)}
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

      {isOwnProfile ? (
        <>
          <AchievementCustomizeModal
            isOpen={customizeOpen}
            onClose={() => setCustomizeOpen(false)}
            sections={layout.sections}
            onSaved={handleSaved}
          />
          <AchievementShowcaseModal
            isOpen={showcaseOpen}
            onClose={() => setShowcaseOpen(false)}
            userId={userId}
            provider={showcaseProvider}
            picks={showcase.userId === userId ? showcase.items : []}
            onSaved={handleSaved}
          />
          <AchievementCollectionModal
            isOpen={collectionOpen}
            onClose={() => setCollectionOpen(false)}
            userId={userId}
            provider={tab === 'all' ? null : tab}
            providers={visibleRows.map((row) => row.provider)}
            onSaved={(created) =>
              collections.mutate((items) => [created, ...items.filter((c) => c.id !== created.id)])
            }
          />
        </>
      ) : null}

      <AchievementDetailModal
        item={selected}
        isOpen={!!selected}
        onClose={() => setSelected(null)}
        gamePath={
          selected?.provider && selected.gameId
            ? `${location.pathname.replace(/\/+$/, '')}/${selected.provider}/${encodeURIComponent(selected.gameId)}`
            : undefined
        }
        canAct={isOwnProfile}
        marks={marks}
        showcase={showcaseCtx}
      />
    </div>
  )
}

export default AchievementsPage
