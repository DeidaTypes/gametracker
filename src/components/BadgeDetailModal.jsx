import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useParams } from 'react-router-dom'
import { LuShare2 } from 'react-icons/lu'
import { TIER_STYLES } from '../data/badges'
import { useAuth } from '../contexts/AuthContext'
import { buildAttachment } from '../utils/dmAttachment'
import BadgeMedallion, { BadgePips, badgeLevelLabel } from './BadgeMedallion'
import ShareMenu from './ShareMenu'
import './BadgeDetailModal.css'

/**
 * Sprint 5 P9 — Badge detail modal.
 *
 * Reuses the shared `.modal-overlay` / `.modal-content` shell defined
 * in CreateListModal.css so the chrome (backdrop blur, slide-in,
 * mobile bottom-sheet behavior) matches every other modal in the app.
 *
 * Render contract:
 *   - Large tier-bordered icon (the spec says "48px"; the bordered
 *     wrapper is 88px so the 48px lucide glyph centers cleanly with a
 *     3px tier border).
 *   - Badge name (serif display).
 *   - UPPERCASE tier label.
 *   - Description body copy.
 *   - Progress bar with `progress / target` text and width = (p/t)*100%.
 *   - Status line: 'Earned' | 'In progress' | 'Locked'.
 *
 * An earned badge has a Share button (top left) that opens the app's
 * ShareMenu: Send in Checkpoint sends a badge card that opens the owner's
 * badges page. The owner is the player whose page this popup is on, read from
 * the route (nothing is fetched); on the signed-in player's own Profile there
 * is no player in the route, so it is them.
 *
 * The same modal is mounted by BadgesRow (Profile Home tab) and
 * UserBadgesPage (full grid), so any change here flows to both.
 */
function BadgeDetailModal({ badge, stats, isOpen, onClose, rarityPct }) {
  const route = useParams()
  const { user: authUser } = useAuth()
  const [shareOpen, setShareOpen] = useState(false)
  // The friend picker the share menu opens (ShareMenu reports it).
  const [sendOpen, setSendOpen] = useState(false)

  useEffect(() => {
    if (!isOpen) return undefined
    const handleKey = (e) => {
      // The share menu and the friend picker handle their own Escape.
      if (e.key === 'Escape' && !shareOpen && !sendOpen) onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [isOpen, onClose, shareOpen, sendOpen])

  if (!isOpen || !badge) return null

  const Icon = badge.icon
  const isSingle = badge.kind === 'single'
  const tierStyle = TIER_STYLES[badge.tier] || TIER_STYLES.bronze
  const progress = badge.progress(stats)
  const target = badge.target
  const earned = badge.isEarned(stats)
  const status = earned ? 'Earned' : progress > 0 ? 'In progress' : 'Locked'
  const fillPercent = Math.max(0, Math.min(100, (progress / target) * 100))
  const progressRatio = target ? progress / target : 0

  // Platinum uses a metallic gradient — we set the border via
  // border-image so the gradient renders crisply at the 3px width
  // without compositing artifacts.
  const iconBorderStyle =
    !isSingle && badge.tier === 'platinum' && tierStyle.gradient
      ? {
          borderColor: 'transparent',
          borderImage: `${tierStyle.gradient} 1`,
        }
      : { borderColor: tierStyle.color }

  // Send in Checkpoint: an earned badge, as the popup shows it. A badge that
  // is not earned yet would draw as earned on the card, so it has no Share.
  const ownerBase = route.userId
    ? `/user/id/${encodeURIComponent(route.userId)}`
    : route.username
      ? `/user/${encodeURIComponent(route.username)}`
      : authUser?.id
        ? `/user/id/${encodeURIComponent(authUser.id)}`
        : null
  const tierName = String(badge.tier || '')
  const shareAttachment =
    earned && ownerBase
      ? buildAttachment('badge', {
          id: badge.id,
          title: badge.name,
          subtitle: isSingle
            ? badgeLevelLabel(badge.level)
            : tierName.charAt(0).toUpperCase() + tierName.slice(1),
          detail: badge.description || undefined,
          visual: 'badge',
          url_path: `${ownerBase}/badges`,
        })
      : null

  const progressFillClass = isSingle
    ? `badge-detail-modal__progress-fill--accent-${badge.accent || 'app'}`
    : `badge-detail-modal__progress-fill--${badge.tier}`

  return createPortal(
    <>
    <div
      className="modal-overlay badge-detail-overlay"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="badge-detail-title"
    >
      <div
        className="modal-content badge-detail-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="modal-close-button badge-detail-modal__close"
          onClick={onClose}
          aria-label="Close badge details"
        >
          ×
        </button>

        {shareAttachment ? (
          <button
            type="button"
            className="modal-close-button badge-detail-modal__share"
            onClick={() => setShareOpen(true)}
            aria-label="Share badge"
          >
            <LuShare2 size={18} aria-hidden="true" />
          </button>
        ) : null}

        {isSingle ? (
          <div className="badge-detail-modal__medallion-wrap">
            <BadgeMedallion
              badge={badge}
              earned={earned}
              progress={!earned ? progressRatio : null}
              size={88}
            />
          </div>
        ) : (
          <div
            className={`badge-detail-modal__icon-wrap badge-detail-modal__icon-wrap--${badge.tier}`}
            style={iconBorderStyle}
            aria-hidden="true"
          >
            <Icon size={48} strokeWidth={1.6} />
          </div>
        )}

        <h2 id="badge-detail-title" className="badge-detail-modal__name">
          {badge.name}
        </h2>

        {isSingle ? (
          <p className="badge-detail-modal__level">
            <BadgePips level={badge.level} size={6} />
            <span>{badgeLevelLabel(badge.level)}</span>
          </p>
        ) : (
          <p className={`badge-detail-modal__tier badge-detail-modal__tier--${badge.tier}`}>
            {badge.tier}
          </p>
        )}

        <p className="badge-detail-modal__desc">{badge.description}</p>

        {isSingle && badge.flavor && (
          <p className="badge-detail-modal__flavor">{badge.flavor}</p>
        )}

        <div className="badge-detail-modal__progress" aria-label="Progress">
          <div className="badge-detail-modal__progress-track">
            <div
              className={`badge-detail-modal__progress-fill ${progressFillClass}`}
              style={{ width: `${fillPercent}%` }}
            />
          </div>
          <div className="badge-detail-modal__progress-text">
            {isSingle ? Math.floor(progress) : progress} / {target}
          </div>
        </div>

        <p className={`badge-detail-modal__status badge-detail-modal__status--${earned ? 'earned' : progress > 0 ? 'in-progress' : 'locked'}`}>
          {status}
        </p>

        {rarityPct != null && (
          <p className="badge-detail-modal__rarity">
            {rarityPct > 0
              ? `${rarityPct}% of players have this`
              : 'Be the first to earn this!'}
          </p>
        )}
      </div>
    </div>
    {shareAttachment ? (
      <ShareMenu
        isOpen={shareOpen}
        onClose={() => setShareOpen(false)}
        menuTitle="Share badge"
        attachment={shareAttachment}
        onSendOpenChange={setSendOpen}
      />
    ) : null}
    </>,
    document.body
  )
}

export default BadgeDetailModal
