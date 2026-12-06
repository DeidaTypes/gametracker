import React, { useEffect, useMemo, useState } from 'react'
import { LuChevronRight } from 'react-icons/lu'
import { Arrive } from './motion/ContentSwap'
import Skeleton from './Skeleton'
import AchievementDetailModal, { AchievementIcon, rarityClass } from './AchievementDetailModal'
import { PLATFORM_ICONS } from './platformIcons'
import { getPlatformUnlocks } from '../services/platformService'
import {
  ACHIEVEMENT_PROVIDERS,
  PLATFORM_NAMES,
  cardLine,
  formatCount,
  formatPercent,
  headline,
} from '../utils/platformDisplay'
import './ProfileAchievementsCard.css'

const RAREST_COUNT = 3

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

function RarestSkeleton() {
  return (
    <div className="ach-card__grid" aria-hidden="true">
      {Array.from({ length: RAREST_COUNT }, (_, i) => (
        <Skeleton key={i} className="ach-card__tile-sk" />
      ))}
    </div>
  )
}

/**
 * Profile Home: the Achievements card. All platforms shows the split bar;
 * a chosen platform shows its headline and details. Either way, the three
 * rarest unlocks sit underneath.
 *
 * Renders nothing when no platform is readable or nothing has unlocked.
 *
 * @param {{ userId: string|null, rows: object[], onOpen: (tab: string) => void }} props
 */
function ProfileAchievementsCard({ userId, rows, onOpen }) {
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
  const shown = visible.length > 0 && total > 0

  const [rarest, setRarest] = useState({ key: '', items: [], loading: true })
  const [selected, setSelected] = useState(null)

  const fetchKey = `${userId || ''}:${mainProvider || 'all'}:${total}`

  useEffect(() => {
    if (!shown || !userId) return undefined
    let alive = true
    getPlatformUnlocks(userId, { provider: mainProvider, sort: 'rarest', limit: RAREST_COUNT })
      .then((items) => {
        if (alive) setRarest({ key: fetchKey, items, loading: false })
      })
      .catch((err) => {
        console.error('[achievements] rarest failed:', err)
        if (alive) setRarest({ key: fetchKey, items: [], loading: false })
      })
    return () => {
      alive = false
    }
  }, [shown, userId, mainProvider, fetchKey])

  if (!shown) return null

  // Results for another user / platform never show under this one.
  const loading = rarest.key !== fetchKey || rarest.loading
  const tiles = loading ? [] : rarest.items

  const open = (tab) => onOpen?.(tab)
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
    <section
      className="profile-home__section profile-home__section--card ach-card"
      aria-label="Achievements"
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

      {loading || tiles.length > 0 ? (
        <Arrive
          ready={!loading}
          placeholder={<RarestSkeleton />}
          className="ach-card__rarest"
        >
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
        </Arrive>
      ) : null}

      {footer}

      <AchievementDetailModal
        item={selected}
        isOpen={!!selected}
        onClose={() => setSelected(null)}
      />
    </section>
  )
}

export default ProfileAchievementsCard
