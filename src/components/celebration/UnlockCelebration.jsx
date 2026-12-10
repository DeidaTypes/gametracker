import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion, AnimatePresence, useReducedMotion } from 'motion/react'
import { Flame } from 'lucide-react'
import { shareContent } from '../../utils/share'
import { SITE_URL, siteLink } from '../../config/site'
import { getProfile } from '../../services/profileService'
import { useAuth } from '../../contexts/AuthContext'
import { hapticSuccess } from '../../utils/haptics'
import { buildAttachment } from '../../utils/dmAttachment'
import ShareMenu from '../ShareMenu'
import './UnlockCelebration.css'

/**
 * UnlockCelebration — shared full-screen celebration shell for streak
 * milestones (S16-1) and badge unlocks (S16-5).
 *
 * Parameterized overlay: icon, ring color, tier chip, eyebrow, title,
 * category, description, progress dots (3 or 5), Share + dismiss CTAs.
 * progressDots={null} hides the dots row. Omitting it keeps the default.
 *
 * `share` ({ kind: 'badge', id } or { kind: 'level', number }) makes the
 * primary button open the app's ShareMenu instead of sharing straight away:
 * Share… (the same share as before), Copy link (the player's profile link,
 * when there is one) and Send in Checkpoint, which sends a card built from
 * what this screen shows: the title, the tier label and the description.
 * Without `share` (the streak milestones) the button shares as it always did.
 */
export default function UnlockCelebration({
  open = false,
  onDismiss,
  onExitComplete,
  icon,
  ringColor = 'var(--accent)',
  tierLabel,
  eyebrow,
  title,
  category,
  description,
  progressDots = { total: 5, filled: 0 },
  primaryCta = 'Share it',
  dismissCta = 'Not now',
  shareTitle,
  shareText,
  shareUrl,
  share,
}) {
  const reducedMotion = useReducedMotion()
  const { user: authUser } = useAuth()
  const [shareOpen, setShareOpen] = useState(false)
  // The friend picker the share menu opens (ShareMenu reports it).
  const [sendOpen, setSendOpen] = useState(false)

  useEffect(() => {
    if (!open) return undefined
    hapticSuccess()
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    function onKey(e) {
      // The share menu and the friend picker handle their own Escape.
      if (e.key === 'Escape' && !shareOpen && !sendOpen) onDismiss?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onDismiss, shareOpen, sendOpen])

  const shareLabel = shareTitle || title
  let username = ''
  try {
    const name = getProfile()?.username
    username = typeof name === 'string' ? name.trim() : ''
  } catch {
    username = ''
  }

  // Send in Checkpoint. Both cards open the sender's own pages: a level goes
  // to their profile, a badge to their badges page.
  const senderBase = authUser?.id
    ? `/user/id/${encodeURIComponent(authUser.id)}`
    : username
      ? `/user/${encodeURIComponent(username)}`
      : null
  let shareAttachment = null
  if (open && senderBase && share?.kind === 'level') {
    shareAttachment = buildAttachment('level', {
      title,
      detail: tierLabel || undefined,
      visual: 'ring',
      number: share.number,
      url_path: senderBase,
    })
  } else if (open && senderBase && share?.kind === 'badge') {
    shareAttachment = buildAttachment('badge', {
      id: share.id,
      title,
      subtitle: tierLabel || undefined,
      detail: description || undefined,
      visual: 'badge',
      url_path: `${senderBase}/badges`,
    })
  }

  const handleShare = async () => {
    const profileUrl = username ? siteLink('profile', username, { title: shareLabel }) : ''
    await shareContent({
      title: shareLabel,
      text: shareText || description,
      // The viewer's profile when they have a username. The site root only
      // when they don't. A caller-supplied shareUrl still wins.
      url: shareUrl || profileUrl || SITE_URL,
      dialogTitle: 'Share',
    })
  }

  const showDots = progressDots != null
  const totalDots = showDots ? Math.max(1, progressDots.total ?? 5) : 0
  const filledDots = showDots
    ? Math.min(totalDots, Math.max(0, progressDots.filled ?? 0))
    : 0

  const overlayMotion = reducedMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.15 } }
    : { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.22 } }

  const cardMotion = reducedMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.15 } }
    : {
        initial: { opacity: 0, scale: 0.92, y: 20 },
        animate: { opacity: 1, scale: 1, y: 0 },
        exit: { opacity: 0, scale: 0.96, y: 8 },
        transition: { type: 'spring', stiffness: 340, damping: 28 },
      }

  const iconMotion = reducedMotion
    ? {}
    : {
        initial: { scale: 0.65, opacity: 0 },
        animate: { scale: 1, opacity: 1 },
        transition: { type: 'spring', stiffness: 420, damping: 24, delay: 0.08 },
      }

  const renderIcon = () => {
    if (icon === 'flame' || icon == null) {
      return <Flame size={44} strokeWidth={1.75} aria-hidden="true" />
    }
    if (typeof icon === 'string') return <span aria-hidden="true">{icon}</span>
    return icon
  }

  const content = (
    <AnimatePresence onExitComplete={onExitComplete}>
      {open && (
        <motion.div
          className="uc-overlay"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="uc-title"
          aria-live="assertive"
          onClick={onDismiss}
          {...overlayMotion}
        >
          <motion.div
            className="uc-card"
            style={{ '--uc-ring-color': ringColor }}
            onClick={(e) => e.stopPropagation()}
            {...cardMotion}
          >
            <div className="uc-halo" aria-hidden="true" />

            {eyebrow && (
              <p className="uc-eyebrow text-label">{eyebrow}</p>
            )}

            <motion.div
              className="uc-icon-ring"
              aria-hidden="true"
              {...iconMotion}
            >
              <div className="uc-icon-inner">
                {renderIcon()}
              </div>
            </motion.div>

            {tierLabel && (
              <span className="uc-tier-chip text-label">{tierLabel}</span>
            )}

            <h2 id="uc-title" className="uc-title text-display-l">{title}</h2>

            {category && (
              <p className="uc-category text-caption">{category}</p>
            )}

            {description && (
              <p className="uc-desc text-body">{description}</p>
            )}

            {showDots && (
              <div
                className="uc-dots"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={totalDots}
                aria-valuenow={filledDots}
                aria-label={`${filledDots} of ${totalDots} milestones`}
              >
                {Array.from({ length: totalDots }, (_, i) => (
                  <span
                    key={i}
                    className={[
                      'uc-dot',
                      i < filledDots ? 'uc-dot--filled' : '',
                    ].filter(Boolean).join(' ')}
                    aria-hidden="true"
                  />
                ))}
              </div>
            )}

            <div className="uc-actions">
              <button
                type="button"
                className="uc-primary"
                onClick={shareAttachment ? () => setShareOpen(true) : handleShare}
              >
                {primaryCta}
              </button>
              <button
                type="button"
                className="uc-dismiss"
                onClick={onDismiss}
              >
                {dismissCta}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )

  return (
    <>
      {createPortal(content, document.body)}
      {shareAttachment ? (
        <ShareMenu
          isOpen={shareOpen}
          onClose={() => setShareOpen(false)}
          kind="profile"
          id={username}
          title={shareLabel}
          canLink={!!username}
          menuTitle={share.kind === 'level' ? 'Share level' : 'Share badge'}
          attachment={shareAttachment}
          onShare={handleShare}
          onSendOpenChange={setSendOpen}
        />
      ) : null}
    </>
  )
}
