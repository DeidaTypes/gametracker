import { countEarnedBadgeFamilies, getShelfVisibleFamilies } from '../data/badges'
import { dispatchBadgeEarned } from '../components/BadgeReveal'
import { showToast } from '../components/Toast'
import { acknowledgeBadgeCelebration } from './badgeService'

let holdCount = 0
const shownFamilies = new Set()

/**
 * Pause single-badge moments (onboarding holds them until Let's play).
 * release() drops one hold and, once none remain, tells the unlock
 * watcher to look again. The event is deferred one microtask so a
 * Strict Mode remount can re-acquire the hold first.
 */
export function holdBadgeMoments() {
  holdCount += 1
  let released = false
  return function release() {
    if (released) return
    released = true
    holdCount = Math.max(0, holdCount - 1)
    queueMicrotask(() => {
      if (holdCount > 0) return
      try {
        window.dispatchEvent(new Event('badgeMomentsReleased'))
      } catch {
        // no window
      }
    })
  }
}

export function isBadgeMomentsHeld() {
  return holdCount > 0
}

let activeMomentKey = null

/**
 * One full-screen moment at a time: a badge celebration, a summary card,
 * a level-up, or the one-time level card. beginMoment refuses while one
 * is already up. endMoment releases it and tells the queues to look again.
 */
export function beginMoment(key) {
  if (key == null || activeMomentKey != null) return false
  activeMomentKey = key
  return true
}

export function endMoment(key) {
  if (activeMomentKey == null || activeMomentKey !== key) return false
  activeMomentKey = null
  try {
    window.dispatchEvent(new Event('momentEnded'))
  } catch {
    // no window
  }
  return true
}

export function isMomentShowing() {
  return activeMomentKey != null
}

/**
 * Badges whose family has not already been shown this session.
 * Claiming them up front stops a second surface from showing the
 * same family before acknowledge_my_badge lands.
 */
export function claimBadgeMoments(badges) {
  const claimed = []
  for (const badge of badges || []) {
    const family = badge?.family
    if (!family || shownFamilies.has(family)) continue
    shownFamilies.add(family)
    claimed.push(badge)
  }
  return claimed
}

function formatBadgeNames(badges) {
  const names = (badges || []).map((badge) => badge.name).filter(Boolean)
  if (names.length <= 1) return names.join('')
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`
  const rest = names.length - 3
  return `${names[0]}, ${names[1]}, ${names[2]} and ${rest} more`
}

function buildLede(badges, stats) {
  const names = formatBadgeNames(badges)
  const left = getShelfVisibleFamilies().length - countEarnedBadgeFamilies(stats || {})
  if (left > 0) return `${names}. ${left} more to find.`
  return `${names}.`
}

function dispatchSummary(detail) {
  try {
    window.dispatchEvent(new CustomEvent('badgeSummary', { detail }))
  } catch {
    // no window
  }
}

function showSummary(badges, stats, context) {
  const count = badges.length
  const onboarding = context === 'onboarding'
  dispatchSummary({
    badges,
    eyebrow: onboarding ? 'You\u2019re all set' : 'Badges unlocked',
    title: onboarding
      ? `${count} ${count === 1 ? 'badge' : 'badges'} already`
      : `${count} new badges`,
    lede: buildLede(badges, stats),
    cta: onboarding ? 'Let\u2019s play' : 'Got it',
  })
}

/**
 * One moment for this arrival.
 * Onboarding (any count) and two or more at once share one card.
 * A single Easy badge is the notice capsule. A single Medium or Hard
 * badge is the full celebration. Every badge actually shown is acknowledged.
 */
export function showBadgeMoments(badges, { context, stats, userId, navigate } = {}) {
  const list = (badges || []).filter(Boolean)
  if (list.length === 0) return

  let shown = []
  if (context === 'onboarding' || list.length >= 2) {
    showSummary(list, stats, context)
    shown = list
  } else if (list.length === 1 && list[0].level === 1) {
    const badge = list[0]
    showToast(
      `Badge unlocked \u00b7 ${badge.name}`,
      'badge',
      4000,
      null,
      badge.icon,
      {
        sub: badge.notice,
        onTap: () => navigate(`/user/id/${userId}/badges`, { state: { openBadge: badge.family } }),
      }
    )
    shown = list
  } else if (list.length === 1 && (list[0].level === 2 || list[0].level === 3)) {
    dispatchBadgeEarned(list[0])
    shown = list
  }

  for (const badge of shown) {
    acknowledgeBadgeCelebration(badge.family)
  }
}

// Badges and the level-up from one action land within a few hundred ms of
// each other (both watchers re-read after the same badgesUpdated). Each
// arrival restarts the settle timer; a batch never waits longer than the cap.
const SETTLE_MS = 700
const SETTLE_CAP_MS = 1500

let batch = null
let settleTimer = null

function emptyBatch(userId) {
  return { userId, singles: [], tiered: [], level: null, context: 'app', stats: {}, navigate: null, openedAt: Date.now() }
}

function mergeLevel(current, next) {
  if (!current) return next
  return {
    level: Math.max(current.level, next.level),
    fromLevel: Math.min(current.fromLevel, next.fromLevel),
    xpTotal: Math.max(current.xpTotal, next.xpTotal),
  }
}

function dispatchLevelUp(level) {
  try {
    window.dispatchEvent(new CustomEvent('levelUp', { detail: level }))
  } catch {
    // no window
  }
}

function canFlush() {
  return batch != null && settleTimer == null && !isMomentShowing() && !isBadgeMomentsHeld()
}

function flushMoment() {
  if (!canFlush()) return
  const { singles, tiered, level, context, stats, userId, navigate } = batch
  batch = null

  const claimed = claimBadgeMoments(singles)
  const seenTiered = new Set()
  const tieredList = tiered.filter((badge) => {
    if (seenTiered.has(badge.id)) return false
    seenTiered.add(badge.id)
    return true
  })
  const badges = [...claimed, ...tieredList]

  if (badges.length === 0) {
    if (level) dispatchLevelUp(level)
    return
  }

  if (!level && context !== 'onboarding' && badges.length === 1) {
    if (claimed.length === 1) {
      showBadgeMoments(claimed, { context, stats, userId, navigate })
    } else {
      dispatchBadgeEarned(tieredList[0])
      if (tieredList[0].category === 'sprint16') acknowledgeBadgeCelebration(tieredList[0].family)
    }
    return
  }

  const count = badges.length
  if (context === 'onboarding') {
    dispatchSummary({
      badges,
      level,
      eyebrow: 'You\u2019re all set',
      title: `${count} ${count === 1 ? 'badge' : 'badges'} already`,
      lede: buildLede(badges, stats),
      cta: 'Let\u2019s play',
    })
  } else {
    dispatchSummary({
      badges,
      level,
      eyebrow: 'Badges unlocked',
      title: count === 1 ? 'New badge' : `${count} new badges`,
      cta: 'Done',
    })
  }
  const families = new Set(
    badges
      .filter((badge) => badge.kind === 'single' || badge.category === 'sprint16')
      .map((badge) => badge.family)
      .filter(Boolean)
  )
  for (const family of families) acknowledgeBadgeCelebration(family)
}

function armSettle() {
  if (settleTimer != null) clearTimeout(settleTimer)
  const waited = Date.now() - batch.openedAt
  const delay = Math.max(0, Math.min(SETTLE_MS, SETTLE_CAP_MS - waited))
  settleTimer = setTimeout(() => {
    settleTimer = null
    flushMoment()
  }, delay)
}

/**
 * Hand one arrival to the moment collector. Everything that arrives
 * inside the settle window becomes one moment: a single badge keeps its
 * own surface, a lone level-up keeps the level celebration, anything
 * else is one summary card. A moment already on screen (or an onboarding
 * hold) keeps the batch until it ends.
 * Seen state (shownFamilies, acknowledge_my_badge) is written at flush,
 * for exactly what is shown. A level inside the card is acknowledged by
 * the card when it shows, as BadgeReveal does.
 */
export function collectMoment({ badges = [], level = null, context, stats, userId, navigate } = {}) {
  const singles = []
  const tiered = []
  for (const badge of badges || []) {
    if (!badge) continue
    if (badge.kind === 'single') {
      if (badge.family && !shownFamilies.has(badge.family)) singles.push(badge)
    } else {
      tiered.push(badge)
    }
  }
  const levelNumber = Number(level?.level)
  const nextLevel = Number.isFinite(levelNumber)
    ? {
        level: levelNumber,
        fromLevel: Number.isFinite(Number(level.fromLevel)) ? Number(level.fromLevel) : levelNumber - 1,
        xpTotal: Number(level.xpTotal) || 0,
      }
    : null
  if (singles.length === 0 && tiered.length === 0 && !nextLevel) return

  if (!batch || (userId && batch.userId && batch.userId !== userId)) {
    batch = emptyBatch(userId || null)
  }
  batch.singles.push(...singles)
  batch.tiered.push(...tiered)
  if (nextLevel) batch.level = mergeLevel(batch.level, nextLevel)
  if (context === 'onboarding') batch.context = 'onboarding'
  if (stats) batch.stats = stats
  if (userId) batch.userId = userId
  if (navigate) batch.navigate = navigate
  armSettle()
}

// Deferred so a moment already queued in BadgeReveal or the summary card
// takes the freed slot first.
function flushSoon() {
  queueMicrotask(flushMoment)
}

if (typeof window !== 'undefined') {
  window.addEventListener('momentEnded', flushSoon)
  window.addEventListener('badgeMomentsReleased', flushSoon)
}
