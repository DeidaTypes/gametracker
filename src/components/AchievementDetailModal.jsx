import React, { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { LuChevronRight, LuTrophy } from 'react-icons/lu'
import CenteredModal from './CenteredModal'
import { AchTextAction } from './AchUi'
import { PLATFORM_NAMES, RARITY_LABEL, formatPercent, rarityTier } from '../utils/platformDisplay'
import '../pages/qa/qaComposerModal.css'
import './AchievementDetailModal.css'

/** The rarity class for a percent ('' when the percent is unknown). */
export function rarityClass(percent) {
  const tier = rarityTier(percent)
  return tier ? `ach-rarity--${tier}` : ''
}

function capitalize(word) {
  return word ? word.charAt(0).toUpperCase() + word.slice(1) : ''
}

/**
 * An achievement's icon: the image when there is one, else a trophy in a
 * well. `size` is the box in px, `radius` the image corner in px.
 */
export function AchievementIcon({ iconUrl, size = 28, radius = 8, trophySize = 16 }) {
  const [failed, setFailed] = useState(false)
  const box = { width: size, height: size }

  if (iconUrl && !failed) {
    return (
      <img
        className="ach-icon ach-icon--img"
        src={iconUrl}
        alt=""
        loading="lazy"
        decoding="async"
        style={{ ...box, borderRadius: radius }}
        onError={() => setFailed(true)}
      />
    )
  }
  return (
    <span className="ach-icon ach-icon--well" style={{ ...box, borderRadius: radius }} aria-hidden="true">
      <LuTrophy size={trophySize} />
    </span>
  )
}

function formatUnlocked(iso) {
  if (!iso) return null
  const when = new Date(iso)
  if (Number.isNaN(when.getTime())) return null
  return when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * One achievement, in a popup. `item` is a row from getPlatformUnlocks or one
 * game's list. The title is "Trophy" for PlayStation, else "Achievement". A
 * locked item (item.unlocked === false) has no Unlocked row. Done closes it.
 * `gamePath` (optional): when set, the Game row closes the popup and goes
 * there (that game's achievements); without it the Game row is plain text.
 */
function AchievementDetailModal({ item, isOpen, onClose, gamePath }) {
  const navigate = useNavigate()
  // Keep the last item so the popup keeps its content while it fades out.
  const lastItem = useRef(null)
  const lastPath = useRef(undefined)
  if (item) {
    lastItem.current = item
    lastPath.current = gamePath
  }
  const shown = item || lastItem.current
  const path = item ? gamePath : lastPath.current

  const percent = shown?.percent ?? null
  const tier = rarityTier(percent)
  const unlocked = shown ? formatUnlocked(shown.unlockedAt) : null
  const platformName = shown ? PLATFORM_NAMES[shown.provider] || shown.provider : ''
  const platformValue =
    shown?.provider === 'psn' && shown.grade
      ? `${platformName} · ${capitalize(shown.grade)}`
      : platformName

  const title = shown?.provider === 'psn' ? 'Trophy' : 'Achievement'
  const locked = shown?.unlocked === false

  const openGame = () => {
    onClose()
    navigate(path)
  }

  return (
    <CenteredModal isOpen={isOpen} onClose={onClose} ariaLabel={title} maxWidth={360} grab={false}>
      <div className="qa-cmp-topbar">
        <span className="ach-detail__slot" aria-hidden="true" />
        <span className="qa-cmp-topbar-title">{title}</span>
        <span className="ach-detail__slot ach-detail__slot--end">
          <AchTextAction onClick={onClose}>Done</AchTextAction>
        </span>
      </div>

      {shown && (
        <div className="cm-scroll ach-detail">
          <div className="ach-detail__hero">
            <AchievementIcon iconUrl={shown.iconUrl} size={64} radius={14} trophySize={28} />
            <h2 className="ach-detail__name">{shown.name}</h2>
            {shown.description ? <p className="ach-detail__desc">{shown.description}</p> : null}
            {tier ? (
              <div className={`ach-detail__rarity ${rarityClass(percent)}`}>
                <p className="ach-detail__rarity-line">
                  {RARITY_LABEL[tier]} · {formatPercent(percent)} of players
                </p>
                <span className="ach-detail__bar" aria-hidden="true">
                  <span
                    className="ach-detail__bar-fill"
                    style={{ width: `${Math.max(2, Math.min(100, Number(percent)))}%` }}
                  />
                </span>
              </div>
            ) : null}
          </div>

          <div className="ach-detail__rows">
            {shown.gameTitle ? (
              path ? (
                <button type="button" className="ach-detail__row ach-detail__row--tap" onClick={openGame}>
                  <span className="ach-detail__label">Game</span>
                  <span className="ach-detail__value">{shown.gameTitle}</span>
                  <LuChevronRight className="ach-detail__chevron" size={16} aria-hidden="true" />
                </button>
              ) : (
                <div className="ach-detail__row">
                  <span className="ach-detail__label">Game</span>
                  <span className="ach-detail__value">{shown.gameTitle}</span>
                </div>
              )
            ) : null}
            <div className="ach-detail__row">
              <span className="ach-detail__label">Platform</span>
              <span className="ach-detail__value">{platformValue}</span>
            </div>
            {unlocked && !locked ? (
              <div className="ach-detail__row">
                <span className="ach-detail__label">Unlocked</span>
                <span className="ach-detail__value">{unlocked}</span>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </CenteredModal>
  )
}

export default AchievementDetailModal
