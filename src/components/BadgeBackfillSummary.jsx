import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion, AnimatePresence } from 'motion/react'
import { useBadgeBackfill } from '../hooks/useBadgeBackfill'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { popCard, popDim } from '../motion/xMotion'
import { hapticSuccess } from '../utils/haptics'
import { beginMoment, endMoment, isMomentShowing } from '../services/badgeMoments'
import { acknowledgeLevel } from '../services/xpService'
import { MAX_LEVEL, xpForLevel } from '../data/levels'
import BadgeMedallion, { BadgePips, badgeLevelLabel } from './BadgeMedallion'
import LevelRing from './level/LevelRing'
import './BadgeBackfillSummary.css'

const TIER_WORDS = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold', platinum: 'Platinum' }

function badgeGrade(badge) {
  if (badge.kind === 'single') return badgeLevelLabel(badge.level)
  return TIER_WORDS[badge.tier] || ''
}

function tileTone(badge) {
  if (badge.kind === 'single') return `bbs-tile--${badge.accent || 'app'}`
  return `bbs-tile--${badge.tier}`
}

function LevelRow({ level }) {
  const { level: n, fromLevel, xpTotal } = level
  const isMax = n >= MAX_LEVEL
  const start = xpForLevel(n)
  const next = isMax ? null : xpForLevel(n + 1)
  const toNext = isMax ? 0 : Math.max(0, next - xpTotal)
  const fraction = isMax ? null : Math.min(1, Math.max(0, (xpTotal - start) / (next - start)))
  const sub = isMax
    ? `Up from Level ${fromLevel}`
    : `Up from Level ${fromLevel} \u00b7 ${toNext.toLocaleString()} XP to Level ${n + 1}`
  return (
    <div className="bbs-level">
      <span className="bbs-level-ring" aria-hidden="true">
        <LevelRing level={n} photoSize={30} progress={fraction} />
      </span>
      <span className="bbs-level-text">
        <span className="bbs-level-title">Level {n}</span>
        <span className="bbs-level-sub">{sub}</span>
      </span>
    </div>
  )
}

const BACKFILL_KEY = 'badge-backfill-summary'

/**
 * One-time summary of historical badge grants. Shown exactly once,
 * the first time backfill_my_badges() returns a non-empty grant list.
 * Brand-new users (zero earned tiers) never see this.
 *
 * Also the card for a `badgeSummary` event (onboarding, one collected
 * moment of several badges and/or a level, or the one-time level card).
 * Same shell. One card at a time, and never while another moment is
 * open. An empty badges array hides the tile grid and detail box. Tiles
 * only pick which badge the detail box shows. A `level` on the detail
 * adds the level row and is acknowledged when the card shows.
 */
function backfillCard(grants) {
  const count = grants.length
  const title = `You've already earned ${count} ${count === 1 ? 'badge' : 'badges'}`
  return {
    key: BACKFILL_KEY,
    eyebrow: 'Already earned',
    title,
    lede: 'These were waiting for you from your existing play history.',
    cta: 'Got it',
    badges: grants,
    ariaLabel: title,
  }
}

export default function BadgeBackfillSummary() {
  const { reduced } = useMotionPreference()
  const { settled, grants } = useBadgeBackfill()
  const [dismissed, setDismissed] = useState(false)
  const [active, setActive] = useState(null)
  const summaryKey = useRef(0)
  const queueRef = useRef([])
  const momentKeyRef = useRef(null)
  const closingKeyRef = useRef(null)
  const releaseTimerRef = useRef(null)
  const dismissedRef = useRef(false)
  const activeRef = useRef(null)
  const grantsRef = useRef(grants)
  const backfillReadyRef = useRef(false)

  const backfillReady = settled && grants.length > 0 && !dismissed
  grantsRef.current = grants
  backfillReadyRef.current = backfillReady && !dismissedRef.current
  activeRef.current = active

  const [picked, setPicked] = useState({ key: null, index: 0 })

  const show = useCallback((item) => {
    activeRef.current = item
    if (item.level) acknowledgeLevel(item.level.level)
    setActive(item)
  }, [])

  const pump = useCallback(() => {
    if (momentKeyRef.current || closingKeyRef.current) return
    if (isMomentShowing()) return
    const next = backfillReadyRef.current
      ? backfillCard(grantsRef.current)
      : queueRef.current.shift()
    if (!next) return
    if (!beginMoment(next.key)) {
      if (next.key !== BACKFILL_KEY) queueRef.current.unshift(next)
      return
    }
    momentKeyRef.current = next.key
    show(next)
  }, [show])

  const pumpRef = useRef(pump)
  pumpRef.current = pump

  useEffect(() => {
    const onSummary = (event) => {
      const detail = event?.detail
      if (!detail || !Array.isArray(detail.badges)) return
      summaryKey.current += 1
      queueRef.current = [
        ...queueRef.current,
        {
          key: `badge-summary-${summaryKey.current}`,
          eyebrow: detail.eyebrow,
          title: detail.title,
          lede: detail.lede,
          cta: detail.cta,
          badges: detail.badges,
          level: detail.level && Number.isFinite(Number(detail.level.level))
            ? {
                level: Number(detail.level.level),
                fromLevel: Number(detail.level.fromLevel) || 1,
                xpTotal: Number(detail.level.xpTotal) || 0,
              }
            : null,
          ariaLabel: detail.title,
        },
      ]
      pumpRef.current()
    }
    const onEnded = () => pumpRef.current()
    window.addEventListener('badgeSummary', onSummary)
    window.addEventListener('momentEnded', onEnded)
    return () => {
      window.removeEventListener('badgeSummary', onSummary)
      window.removeEventListener('momentEnded', onEnded)
      if (releaseTimerRef.current) {
        clearTimeout(releaseTimerRef.current)
        releaseTimerRef.current = null
      }
      const key = momentKeyRef.current || closingKeyRef.current
      momentKeyRef.current = null
      closingKeyRef.current = null
      if (key) endMoment(key)
    }
  }, [])

  useEffect(() => {
    if (
      backfillReady
      && momentKeyRef.current
      && activeRef.current
      && activeRef.current.key !== BACKFILL_KEY
    ) {
      queueRef.current = [activeRef.current, ...queueRef.current]
      show(backfillCard(grantsRef.current))
      return
    }
    pumpRef.current()
  }, [backfillReady, show])

  const activeKey = active?.key ?? null
  const badgeCount = active?.badges.length ?? 0
  const pickedIndex = picked.key === activeKey && picked.index < badgeCount ? picked.index : 0

  useEffect(() => {
    if (activeKey) hapticSuccess()
  }, [activeKey])

  const releaseMoment = useCallback(() => {
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current)
      releaseTimerRef.current = null
    }
    if (momentKeyRef.current) return
    const key = closingKeyRef.current
    if (!key) return
    closingKeyRef.current = null
    endMoment(key)
  }, [])

  const dismiss = useCallback(() => {
    if (!momentKeyRef.current) return
    if (activeRef.current?.key === BACKFILL_KEY) {
      dismissedRef.current = true
      backfillReadyRef.current = false
      setDismissed(true)
    }
    const next = queueRef.current.shift() || (
      backfillReadyRef.current ? backfillCard(grantsRef.current) : null
    )
    if (next) {
      show(next)
      return
    }
    closingKeyRef.current = momentKeyRef.current
    momentKeyRef.current = null
    activeRef.current = null
    setActive(null)
    releaseTimerRef.current = setTimeout(() => releaseMoment(), 800)
  }, [show, releaseMoment])

  const overlayMotion = popDim(reduced)
  const cardMotion = popCard(reduced)

  const content = (
    <AnimatePresence onExitComplete={releaseMoment}>
      {active && (
        <motion.div
          key={active.key}
          className="bbs-overlay"
          role="alertdialog"
          aria-live="polite"
          aria-label={active.ariaLabel}
          onClick={dismiss}
          {...overlayMotion}
        >
          <motion.div
            className="bbs-card"
            onClick={(e) => e.stopPropagation()}
            {...cardMotion}
          >
            <div className="bbs-halo" aria-hidden="true" />

            <p className="bbs-eyebrow">{active.eyebrow}</p>
            <h2 className="bbs-title text-heading">{active.title}</h2>
            {active.lede && <p className="bbs-lede text-body">{active.lede}</p>}

            {active.badges.length > 0 && (
              <div className="bbs-grid">
                {active.badges.map((badge, index) => {
                  const Icon = badge.icon
                  const isSingle = badge.kind === 'single'
                  const isPicked = index === pickedIndex
                  return (
                    <button
                      key={badge.id}
                      type="button"
                      className={`bbs-tile ${tileTone(badge)}${isPicked ? ' bbs-tile--picked' : ''}`}
                      aria-pressed={isPicked}
                      onClick={() => setPicked({ key: active.key, index })}
                    >
                      {isSingle ? (
                        <BadgeMedallion badge={badge} earned size={48} />
                      ) : (
                        <span className={`bbs-icon bbs-icon--${badge.tier}`} aria-hidden="true">
                          <Icon size={22} strokeWidth={1.6} />
                        </span>
                      )}
                      <span className="bbs-name">{badge.name}</span>
                      {isSingle ? (
                        <BadgePips level={badge.level} />
                      ) : (
                        <span className={`bbs-tier bbs-tier--${badge.tier}`}>{badge.tier}</span>
                      )}
                    </button>
                  )
                })}
              </div>
            )}

            {active.badges.length > 0 && (
              <div className="bbs-detail" aria-live="polite">
                {active.badges.map((badge, index) => {
                  const isPicked = index === pickedIndex
                  const grade = badgeGrade(badge)
                  return (
                    <div
                      key={badge.id}
                      className={`bbs-detail-layer${isPicked ? ' bbs-detail-layer--on' : ''}`}
                      aria-hidden={!isPicked}
                    >
                      <p className="bbs-detail-title">
                        {grade ? `${badge.name} \u00b7 ${grade}` : badge.name}
                      </p>
                      {badge.description && (
                        <p className="bbs-detail-desc">{badge.description}</p>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            {active.level && <LevelRow level={active.level} />}

            <button
              type="button"
              className="bbs-dismiss"
              onClick={dismiss}
              aria-label="Dismiss badge summary"
            >
              {active.cta}
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )

  return createPortal(content, document.body)
}
