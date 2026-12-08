import React from 'react'
import { Pencil } from 'lucide-react'
import { PLATFORM_NAMES, formatPercent } from '../utils/platformDisplay'
import { AchievementIcon, rarityClass } from './AchievementDetailModal'
import '../pages/AchievementsPage.css'

/**
 * One achievement in a list box (Achievements page, one game's screen).
 *
 * `sub` is the text under the name; by default "<game> · <platform>".
 * `locked` draws the icon dimmed (an achievement not yet unlocked).
 * `hasNote` (the owner's own list only) replaces the text under the name with
 * a "Your note" line.
 * A row is a list row, so it keeps the .ach-page__row classes.
 */
function AchievementRow({ item, onOpen, sub, locked = false, hasNote = false }) {
  const platform = PLATFORM_NAMES[item.provider] || item.provider
  const subText =
    sub !== undefined ? sub : [item.gameTitle, platform].filter(Boolean).join(' · ')
  const icon = <AchievementIcon iconUrl={item.iconUrl} size={40} radius={10} trophySize={20} />
  return (
    <button type="button" className="ach-page__row" onClick={() => onOpen(item)}>
      {locked ? <span className="ach-page__row-icon--locked">{icon}</span> : icon}
      <span className="ach-page__row-text">
        <span className="ach-page__row-name">{item.name}</span>
        {hasNote ? (
          <span className="ach-page__row-sub ach-page__row-note">
            <Pencil size={13} aria-hidden="true" />
            Your note
          </span>
        ) : subText ? (
          <span className="ach-page__row-sub">{subText}</span>
        ) : null}
      </span>
      {item.percent !== null ? (
        <span className="ach-page__row-pct">
          <span className={`ach-page__row-pct-value ${rarityClass(item.percent)}`}>
            {formatPercent(item.percent)}
          </span>
          <span className="ach-page__row-pct-label">of players</span>
        </span>
      ) : null}
    </button>
  )
}

export default AchievementRow
