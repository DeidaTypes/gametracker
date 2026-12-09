import React, { useEffect, useMemo, useState } from 'react'
import { LuChevronRight } from 'react-icons/lu'
import AchievementDetailModal, { AchievementIcon, rarityClass } from './AchievementDetailModal'
import { PLATFORM_ICONS } from './platformIcons'
import { runAfterSlide } from '../motion/xMotion'
import { getPlatformShowcaseCached, peekPlatformShowcase } from '../services/platformService'
import {
  ACHIEVEMENT_PROVIDERS,
  PLATFORM_NAMES,
  cardLine,
  formatCount,
  formatPercent,
  headline,
  profilePins,
} from '../utils/platformDisplay'
import './ProfileAchievementsCard.css'

/** True when two read results hold the same data. */
function sameValue(a, b) {
  if (a === b) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function unlockedOf(row) {
  const n = Number(row?.unlocked)
  return Number.isFinite(n) ? n : 0
}

/**
 * The split bar and its legend: one segment per platform with unlocks, wide
 * in proportion. Each legend item is a 44pt button. Shared by the profile
 * card (All mode) and the Achievements page (All tab).
 */
export function AchievementSplit({ rows, onSelect }) {
  const parts = (rows || []).filter((row) => unlockedOf(row) > 0)
  if (parts.length === 0) return null

  return (
    <>
      <div className="ach-card__bar" aria-hidden="true">
        {parts.map((row) => (
          <span
            key={row.provider}
            className={`ach-card__seg ach-card__seg--${row.provider}`}
            style={{ flex: unlockedOf(row) }}
          />
        ))}
      </div>
      <div className="ach-card__legend">
        {parts.map((row) => (
          <button
            key={row.provider}
            type="button"
            className="ach-card__legend-item"
            onClick={() => onSelect?.(row.provider)}
          >
            <span className={`ach-card__dot ach-card__dot--${row.provider}`} aria-hidden="true" />
            <span>
              {PLATFORM_NAMES[row.provider]} <b>{formatCount(unlockedOf(row))}</b>
            </span>
          </button>
        ))}
      </div>
    </>
  )
}

/**
 * Profile Home: the Achievements card. All platforms shows the split bar;
 * a chosen platform shows its headline and details. Either way, up to three
 * of the player's pins sit underneath (never an automatic pick). The whole
 * card opens Achievements; buttons inside keep their own action.
 *
 * Renders nothing when no platform is readable or nothing has unlocked.
 *
 * @param {{
 *   userId: string|null,
 *   rows: object[],
 *   onOpen: (tab: string) => void,
 *   isOwnProfile?: boolean,
 * }} props
 */
function ProfileAchievementsCard({ userId, rows, onOpen, isOwnProfile = false }) {
  const visible = useMemo(
    () =>
      (rows || []).filter(
        (row) => ACHIEVEMENT_PROVIDERS.includes(row.provider) && row.achievementsVisible,
      ),
    [rows],
  )
  const total = visible.reduce((sum, row) => sum + unlockedOf(row), 0)
  const main = visible.find((row) => row.isMain) || null
  const mainProvider = main ? main.provider : null
  const providerKey = visible.map((row) => row.provider).join(',')
  const providers = useMemo(() => (providerKey ? providerKey.split(',') : []), [providerKey])
  const shown = visible.length > 0 && total > 0

  // First paint comes from the cache when it is warm; the cached reader then refreshes it.
  const [showcase, setShowcase] = useState(() => {
    const warm = userId ? peekPlatformShowcase(userId) : undefined
    return warm ? { userId, picks: warm } : { userId: null, picks: null }
  })
  const [selected, setSelected] = useState(null)

  useEffect(() => {
    if (!shown || !userId) return undefined
    let alive = true
    const load = () => {
      const painted = peekPlatformShowcase(userId) !== undefined
      getPlatformShowcaseCached(userId)
        .then((picks) => {
          if (!alive) return
          runAfterSlide(
            () => {
              if (!alive) return
              setShowcase((prev) =>
                prev.userId === userId && sameValue(prev.picks, picks) ? prev : { userId, picks },
              )
            },
            { placeholder: !painted },
          )
        })
        .catch((err) => {
          console.error('[achievements] pins failed:', err)
        })
    }
    load()
    // Pinning or unpinning anywhere refreshes the tiles.
    window.addEventListener('platforms:changed', load)
    return () => {
      alive = false
      window.removeEventListener('platforms:changed', load)
    }
  }, [shown, userId])

  if (!shown) return null

  // Pins of another user never show under this one. Warm cache wins over nothing.
  const warmPicks = showcase.userId === userId ? showcase.picks : peekPlatformShowcase(userId)
  const loaded = Array.isArray(warmPicks)
  const tiles = loaded ? profilePins(warmPicks, mainProvider, providers) : []

  const open = (tab) => onOpen?.(tab)
  // Tapping the card itself opens Achievements; a tap that began on a button or
  // link (tiles, legend, footer, header) keeps that control's own action.
  const openFromCard = (event) => {
    if (event.target instanceof Element && event.target.closest('button, a')) return
    open(main ? main.provider : 'all')
  }
  const others = main ? visible.filter((row) => row.provider !== main.provider) : []

  let countText
  if (main) {
    countText = `${formatCount(unlockedOf(main))} ${main.provider === 'psn' ? 'trophies' : 'achievements'}`
  } else {
    countText = formatCount(total)
  }

  let body = null
  if (main) {
    const Icon = PLATFORM_ICONS[main.provider]
    const head = headline(main)
    const line = cardLine(main)
    const progressNum = Number(head.progress)
    const hasProgress = head.progress !== undefined && Number.isFinite(progressNum)
    const detail = head.progressText || main.handle

    body = (
      <>
        <button type="button" className="ach-card__main" onClick={() => open(main.provider)}>
          <span className="ach-card__well" aria-hidden="true">
            {Icon ? <Icon size={22} strokeWidth={1.75} /> : null}
          </span>
          <span className="ach-card__main-text">
            <span className="ach-card__main-top">
              <span className="ach-card__headline">
                {head.label} {head.value}
              </span>
              {head.sub ? <span className="ach-card__sub">{head.sub}</span> : null}
            </span>
            {hasProgress ? (
              <span className="ach-card__progress" aria-hidden="true">
                <span
                  className="ach-card__progress-fill"
                  style={{ width: `${Math.max(0, Math.min(100, progressNum))}%` }}
                />
              </span>
            ) : null}
            <span className="ach-card__main-line">
              {[PLATFORM_NAMES[main.provider], detail].filter(Boolean).join(' · ')}
            </span>
          </span>
        </button>
        <div className="ach-card__line">
          {line.map(([value, label]) => (
            <span key={label}>
              <b>{value}</b> {label}
            </span>
          ))}
        </div>
      </>
    )
  } else {
    body = <AchievementSplit rows={visible} onSelect={open} />
  }

  // The other platforms close the card, bled to its bottom edge.
  const footer =
    others.length > 0 ? (
      <div className="ach-card__footer">
        {others.map((row) => (
          <button
            key={row.provider}
            type="button"
            className="ach-card__footer-btn"
            onClick={() => open(row.provider)}
          >
            <span>
              {PLATFORM_NAMES[row.provider]} <b>{formatCount(unlockedOf(row))}</b>
            </span>
            <LuChevronRight size={12} aria-hidden="true" />
          </button>
        ))}
      </div>
    ) : null

  return (
    <>
      <section
        className="profile-home__section profile-home__section--card ach-card"
        aria-label="Achievements"
        onClick={openFromCard}
      >
        <div className="ach-card__header">
          <h2 className="ach-card__title">Achievements</h2>
          <button
            type="button"
            className="ach-card__count"
            onClick={() => open(main ? main.provider : 'all')}
          >
            <span>{countText}</span>
            <LuChevronRight size={16} aria-hidden="true" />
          </button>
        </div>

        {body}

        {tiles.length > 0 ? (
          <div className="ach-card__pins">
            <div className="ach-card__grid">
              {tiles.map((item) => (
                <button
                  key={`${item.provider}:${item.gameId}:${item.achievementId}`}
                  type="button"
                  className="ach-card__tile"
                  onClick={() => setSelected(item)}
                >
                  <AchievementIcon iconUrl={item.iconUrl} size={28} radius={8} trophySize={16} />
                  <span className="ach-card__tile-name">{item.name}</span>
                  {item.percent !== null ? (
                    <span className={`ach-card__tile-pct ${rarityClass(item.percent)}`}>
                      {formatPercent(item.percent)}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          </div>
        ) : loaded && isOwnProfile ? (
          <p className="ach-card__hint">Pin achievements to show them here</p>
        ) : null}

        {footer}
      </section>

      <AchievementDetailModal
        item={selected}
        isOpen={!!selected}
        onClose={() => setSelected(null)}
      />
    </>
  )
}

export default ProfileAchievementsCard
