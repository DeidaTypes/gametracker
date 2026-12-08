import { formatActivityDate } from './formatActivityDate.js'

// Display helpers for linked-platform achievements. Pure: the same wording on
// the Achievements card, the page, the Platforms list and Settings.

export const PLATFORM_NAMES = {
  steam: 'Steam',
  psn: 'PlayStation',
  xbox: 'Xbox',
  nintendo: 'Nintendo',
}

export const ACHIEVEMENT_PROVIDERS = ['steam', 'xbox', 'psn']

export const RARITY_LABEL = {
  ultra: 'Ultra rare',
  very: 'Very rare',
  rare: 'Rare',
  common: 'Common',
}

const MS_PER_DAY = 24 * 60 * 60 * 1000

function isNum(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function capitalize(word) {
  return word.charAt(0).toUpperCase() + word.slice(1)
}

/** 'ultra' | 'very' | 'rare' | 'common', or null when there is no percent. */
export function rarityTier(percent) {
  if (percent === null || percent === undefined) return null
  const p = Number(percent)
  if (Number.isNaN(p)) return null
  if (p < 1) return 'ultra'
  if (p < 5) return 'very'
  if (p < 10) return 'rare'
  return 'common'
}

/** '0.8%', '2.7%', '21%'. Empty string when there is no percent. */
export function formatPercent(p) {
  if (p === null || p === undefined) return ''
  const n = Number(p)
  if (!Number.isFinite(n)) return ''
  if (n < 10) {
    const one = n.toFixed(1)
    if (one !== '10.0') return `${one}%`
  }
  return `${Math.round(n)}%`
}

export function psnTierName(tier) {
  if (!isNum(tier)) return null
  if (tier >= 1 && tier <= 3) return 'Bronze'
  if (tier >= 4 && tier <= 6) return 'Silver'
  if (tier >= 7 && tier <= 9) return 'Gold'
  if (tier === 10) return 'Platinum'
  return null
}

/** '1,204'. Anything that is not a number is '0'. */
export function formatCount(n) {
  if (!isNum(n)) return '0'
  return n.toLocaleString('en-US')
}

/** '45m', '62h'. null for no time played. */
export function formatHours(minutes) {
  if (!isNum(minutes) || minutes <= 0) return null
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))}m`
  return `${Math.round(minutes / 60)}h`
}

/** 'today', '3d ago', '1w ago', 'Jun 18', or the year. null when invalid. */
export function formatLastPlayed(iso, now = new Date()) {
  if (!iso) return null
  const then = new Date(iso)
  if (Number.isNaN(then.getTime())) return null

  const days = Math.floor((now.getTime() - then.getTime()) / MS_PER_DAY)
  if (days < 1) return 'today'
  if (days < 7) return `${days}d ago`
  if (days < 28) return `${Math.floor(days / 7)}w ago`
  if (then.getFullYear() === now.getFullYear()) {
    return then.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  }
  return String(then.getFullYear())
}

/** Same wording as SettingsConnected's syncedLabel. */
export function formatSyncedAgo(ts) {
  const when = formatActivityDate(ts)
  if (!when) return 'Synced'
  if (when === 'just now') return 'Synced just now'
  if (/^\d+[mhd]$/.test(when)) return `Synced ${when} ago`
  return `Synced ${when}`
}

function statsOf(row) {
  return row?.stats && typeof row.stats === 'object' ? row.stats : {}
}

const PSN_GRADES = ['platinum', 'gold', 'silver', 'bronze']

function psnGrades(earned) {
  return PSN_GRADES.map((grade) => [formatCount(earned[grade]), capitalize(grade)])
}

/** The big number on the card and page. */
export function headline(row) {
  const stats = statsOf(row)
  const provider = row?.provider

  if (provider === 'psn' && isNum(stats.trophy_level)) {
    const out = {
      label: 'Trophy level',
      value: formatCount(stats.trophy_level),
      sub: psnTierName(stats.tier),
    }
    if (stats.trophy_level < 999 && isNum(stats.progress)) {
      out.progress = stats.progress
      out.progressText = `${stats.progress}% to level ${stats.trophy_level + 1}`
    }
    return out
  }
  if (provider === 'steam' && isNum(stats.level)) {
    return { label: 'Steam level', value: formatCount(stats.level) }
  }
  if (provider === 'xbox' && isNum(stats.gamerscore)) {
    return { label: 'Gamerscore', value: formatCount(stats.gamerscore) }
  }
  return {
    label: provider === 'psn' ? 'Trophies' : 'Achievements',
    value: formatCount(row?.unlocked),
  }
}

/** The small line of [value, label] pairs under the headline on the card. */
export function cardLine(row) {
  const stats = statsOf(row)
  const provider = row?.provider

  if (provider === 'psn') {
    if (stats.earned && typeof stats.earned === 'object') return psnGrades(stats.earned)
    return [
      [formatCount(row?.games), 'games'],
      [formatCount(row?.unlocked), 'trophies'],
    ]
  }
  if (provider === 'steam') {
    return [
      [formatCount(isNum(stats.games_owned) ? stats.games_owned : row?.games), 'games'],
      [formatCount(row?.unlocked), 'achievements'],
      [formatCount(row?.perfect), 'perfect'],
    ]
  }
  if (provider === 'xbox') {
    return [
      [formatCount(row?.games), 'games'],
      [formatCount(row?.unlocked), 'achievements'],
      [formatCount(row?.perfect), 'completed'],
    ]
  }
  return [
    [formatCount(row?.games), 'games'],
    [formatCount(row?.unlocked), 'achievements'],
  ]
}

/** The stat grid on the Achievements page: [value, Label] pairs. */
export function pageGrid(row) {
  const stats = statsOf(row)
  const provider = row?.provider

  if (provider === 'psn') {
    if (stats.earned && typeof stats.earned === 'object') return psnGrades(stats.earned)
    return [
      [formatCount(row?.games), 'Games'],
      [formatCount(row?.unlocked), 'Trophies'],
    ]
  }
  if (provider === 'steam') {
    const grid = [
      [formatCount(isNum(stats.games_owned) ? stats.games_owned : row?.games), 'Games'],
      [formatCount(row?.unlocked), 'Achievements'],
      [formatCount(row?.perfect), 'Perfect'],
    ]
    if (isNum(row?.minutes) && row.minutes > 0) {
      grid.push([formatCount(Math.round(row.minutes / 60)), 'Hours'])
    }
    return grid
  }
  if (provider === 'xbox') {
    return [
      [formatCount(row?.games), 'Games'],
      [formatCount(row?.unlocked), 'Achievements'],
      [formatCount(row?.perfect), 'Completed'],
    ]
  }
  return [
    [formatCount(row?.games), 'Games'],
    [formatCount(row?.unlocked), 'Achievements'],
  ]
}

function timeOrNull(iso) {
  if (!iso) return null
  const t = new Date(iso).getTime()
  return Number.isNaN(t) ? null : t
}

function completionOrNull(game) {
  if (!isNum(game.total) || game.total <= 0) return null
  if (!isNum(game.unlocked)) return null
  return game.unlocked / game.total
}

function titleOrNull(game) {
  const title = typeof game?.title === 'string' ? game.title.trim() : ''
  return title || null
}

/**
 * 'recent' (last played), 'played' (minutes) or 'completion' (unlocked /
 * total), highest first. Nulls last, then title A-Z. 'title' is A to Z by
 * title, case-insensitive, untitled last. Returns a new array.
 */
export function sortGames(games, mode) {
  if (mode === 'title') {
    return [...(games || [])].sort((a, b) => {
      const ta = titleOrNull(a)
      const tb = titleOrNull(b)
      if (ta === null && tb !== null) return 1
      if (tb === null && ta !== null) return -1
      if (ta === null && tb === null) return 0
      return ta.localeCompare(tb, 'en-US', { sensitivity: 'base' })
    })
  }
  const key = {
    recent: (g) => timeOrNull(g.lastPlayedAt),
    played: (g) => (isNum(g.minutes) ? g.minutes : null),
    completion: completionOrNull,
  }[mode] || ((g) => timeOrNull(g.lastPlayedAt))

  return [...(games || [])].sort((a, b) => {
    const ka = key(a)
    const kb = key(b)
    if (ka === null && kb !== null) return 1
    if (kb === null && ka !== null) return -1
    if (ka !== null && kb !== null && ka !== kb) return kb - ka
    return String(a.title ?? '').localeCompare(String(b.title ?? ''), 'en-US')
  })
}

/**
 * Keep the games that pass the flags. No flag on = every game. With several
 * on, a game passing ANY of them stays.
 *   inProgress  0 < unlocked < total
 *   complete    total > 0 and unlocked === total
 *   thisYear    lastPlayedAt falls in `now`'s year
 * Returns a new array; the input is not changed.
 */
export function filterGames(games, { inProgress, complete, thisYear } = {}, now = new Date()) {
  const list = [...(games || [])]
  if (!inProgress && !complete && !thisYear) return list
  const year = now.getFullYear()
  return list.filter((game) => {
    const total = isNum(game?.total) ? game.total : 0
    const unlocked = isNum(game?.unlocked) ? game.unlocked : 0
    if (inProgress && unlocked > 0 && unlocked < total) return true
    if (complete && total > 0 && unlocked === total) return true
    if (thisYear) {
      const t = timeOrNull(game?.lastPlayedAt)
      if (t !== null && new Date(t).getFullYear() === year) return true
    }
    return false
  })
}

/**
 * Next up: the locked achievements people unlock most, highest percent first.
 * Locked items with no percent are left out. Returns a new array.
 */
export function nextUp(items, n = 3) {
  return (items || [])
    .filter((item) => item && !item.unlocked && isNum(item.percent))
    .sort((a, b) => b.percent - a.percent)
    .slice(0, Math.max(0, n))
}

const RARE_TIERS = new Set(['rare', 'very', 'ultra'])

/**
 * One game's list for a tab ('unlocked' | 'locked') and chip ('all' | 'rare').
 * 'rare' keeps rare, very rare and ultra rare (an unknown percent is not rare).
 * Unlocked: newest first, no date last. Locked: highest percent first, no
 * percent last. Returns a new array.
 */
export function filterAchievements(items, { tab, chip } = {}) {
  const wantLocked = tab === 'locked'
  const kept = (items || []).filter((item) => {
    if (!item || Boolean(item.unlocked) === wantLocked) return false
    return chip === 'rare' ? RARE_TIERS.has(rarityTier(item.percent)) : true
  })
  const key = wantLocked
    ? (item) => (isNum(item.percent) ? item.percent : null)
    : (item) => timeOrNull(item.unlockedAt)
  return kept.sort((a, b) => {
    const ka = key(a)
    const kb = key(b)
    if (ka === null && kb !== null) return 1
    if (kb === null && ka !== null) return -1
    if (ka === null && kb === null) return 0
    return kb - ka
  })
}

/** { unlocked, total, pct (floor, 0-100), left, complete } for one game row. */
export function gameProgress(game) {
  const total = isNum(game?.total) && game.total > 0 ? game.total : 0
  const unlocked = isNum(game?.unlocked) && game.unlocked > 0 ? game.unlocked : 0
  const pct = total > 0 ? Math.min(100, Math.floor((unlocked / total) * 100)) : 0
  return {
    unlocked,
    total,
    pct,
    left: Math.max(0, total - unlocked),
    complete: total > 0 && unlocked >= total,
  }
}
