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
 * title, case-insensitive, untitled last. Pinned games always come first, in
 * the chosen order among themselves. Returns a new array.
 */
export function sortGames(games, mode) {
  const sorted = sortByMode(games, mode)
  const pinned = sorted.filter((game) => game?.pinned === true)
  if (pinned.length === 0 || pinned.length === sorted.length) return sorted
  return [...pinned, ...sorted.filter((game) => game?.pinned !== true)]
}

function sortByMode(games, mode) {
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
 *   goal        game.goal is true
 *   hidden      game.hidden is true (without this flag hidden games stay)
 * Returns a new array; the input is not changed.
 */
export function filterGames(
  games,
  { inProgress, complete, thisYear, goal, hidden } = {},
  now = new Date(),
) {
  const list = [...(games || [])]
  if (!inProgress && !complete && !thisYear && !goal && !hidden) return list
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
    if (goal && game?.goal === true) return true
    if (hidden && game?.hidden === true) return true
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

/** `${provider}:${gameId}:${achievementId}`, the key notes and tracking use. */
export function itemKey(item) {
  return `${item?.provider}:${item?.gameId}:${item?.achievementId}`
}

/**
 * One platform's pins in slot order, or every pin for the All tab.
 *
 * `picks` is the saved showcase (rows come ordered by provider, then slot).
 * A provider id keeps only that platform's picks, in the order given. 'all' or
 * null keeps every pick, platforms in the order of `providers` (picks from a
 * platform not in that array follow, in the order given), slots in order
 * inside each platform. Without `providers` the order given is kept. Returns a
 * new array and never picks anything by itself.
 */
export function showcaseFor(picks, provider, providers) {
  const list = Array.isArray(picks) ? picks.filter(Boolean) : []
  if (provider && provider !== 'all') return list.filter((pick) => pick.provider === provider)
  if (!Array.isArray(providers)) return list
  const rank = (pick) => {
    const at = providers.indexOf(pick.provider)
    return at < 0 ? providers.length : at
  }
  return list
    .map((pick, index) => ({ pick, index }))
    .sort((a, b) => rank(a.pick) - rank(b.pick) || a.index - b.index)
    .map(({ pick }) => pick)
}

/**
 * The pins the profile Achievements card shows: up to 3, never an automatic
 * pick. A `mainProvider` keeps only that platform's pins, in slot order (the
 * slot order). Null ("All") takes slot 1 of each platform in the order of
 * `providers`, then slot 2 of each, then slot 3, until there are 3. A platform
 * missing from `providers` is skipped. Bad input gives []. New array.
 */
export function profilePins(picks, mainProvider, providers) {
  if (!Array.isArray(picks) || !Array.isArray(providers)) return []
  const slotOf = (pick, index) => (Number.isFinite(Number(pick.slot)) ? Number(pick.slot) : index)
  const laneOf = (provider) =>
    picks
      .map((pick, index) => ({ pick, index }))
      .filter(({ pick }) => pick && pick.provider === provider)
      .sort((a, b) => slotOf(a.pick, a.index) - slotOf(b.pick, b.index) || a.index - b.index)
      .map(({ pick }) => pick)
  if (mainProvider) {
    return providers.includes(mainProvider) ? laneOf(mainProvider).slice(0, 3) : []
  }
  const lanes = providers
    .filter((provider, at) => providers.indexOf(provider) === at)
    .map(laneOf)
  const out = []
  for (let round = 0; round < 3 && out.length < 3; round += 1) {
    for (const lane of lanes) {
      if (out.length < 3 && lane[round]) out.push(lane[round])
    }
  }
  return out
}

/**
 * One platform's collections, or every collection for the All tab. A provider
 * id keeps only the collections made on that platform; 'all' or null keeps
 * them all. The order given is kept. Returns a new array.
 */
export function collectionsFor(collections, provider) {
  const list = Array.isArray(collections) ? collections.filter(Boolean) : []
  if (!provider || provider === 'all') return list
  return list.filter((collection) => collection.provider === provider)
}

/**
 * "achievement(s)" or, on PlayStation, "trophy / trophies". `count` picks the
 * singular (1) or the plural (anything else).
 */
export function achievementNoun(provider, count = 2) {
  const one = count === 1
  if (provider === 'psn') return one ? 'trophy' : 'trophies'
  return one ? 'achievement' : 'achievements'
}

/**
 * One game's list for a tab ('unlocked' | 'locked') and chip ('all' | 'rare' |
 * 'notes'). 'rare' keeps rare, very rare and ultra rare (an unknown percent is
 * not rare). 'notes' keeps items whose itemKey is in `noteKeys` (a Set; no Set
 * keeps none). Unlocked: newest first, no date last. Locked: highest percent
 * first, no percent last. Returns a new array.
 */
export function filterAchievements(items, { tab, chip, noteKeys } = {}) {
  const wantLocked = tab === 'locked'
  const kept = (items || []).filter((item) => {
    if (!item || Boolean(item.unlocked) === wantLocked) return false
    if (chip === 'rare') return RARE_TIERS.has(rarityTier(item.percent))
    if (chip === 'notes') return noteKeys instanceof Set && noteKeys.has(itemKey(item))
    return true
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

// ── Page layout ──────────────────────────────────────────────────────────────

export const SECTION_IDS = ['showcase', 'insights', 'hunting', 'collections', 'rarest', 'games']

export const DEFAULT_SECTIONS = [
  { id: 'showcase', on: true },
  { id: 'insights', on: true },
  { id: 'hunting', on: true },
  { id: 'collections', on: true },
  { id: 'rarest', on: false },
  { id: 'games', on: true },
]

// Sections added after layouts were first saved. A saved layout without them
// gets them in front of 'rarest' (or 'games' when 'rarest' is absent).
const ADDED_SECTION_IDS = new Set(['hunting', 'collections'])

/**
 * A saved layout, made safe to render: known ids in saved order, unknown and
 * duplicate ids dropped, missing ids added with their default on value, and
 * games always on. Hunting and collections go before 'rarest' (or before
 * 'games' when 'rarest' is absent); any other missing id is appended in
 * default order. Always returns a new array of new { id, on } objects,
 * whatever it is given.
 */
export function normalizeSections(saved) {
  const defaults = new Map(DEFAULT_SECTIONS.map((section) => [section.id, section.on]))
  const seen = new Set()
  const out = []
  for (const item of Array.isArray(saved) ? saved : []) {
    const id = item?.id
    if (typeof id !== 'string' || !defaults.has(id) || seen.has(id)) continue
    seen.add(id)
    out.push({ id, on: typeof item.on === 'boolean' ? item.on : defaults.get(id) })
  }
  for (const section of DEFAULT_SECTIONS) {
    if (seen.has(section.id)) continue
    const entry = { id: section.id, on: section.on }
    let at = -1
    if (ADDED_SECTION_IDS.has(section.id)) {
      at = out.findIndex((existing) => existing.id === 'rarest')
      if (at < 0) at = out.findIndex((existing) => existing.id === 'games')
    }
    if (at < 0) out.push(entry)
    else out.splice(at, 0, entry)
  }
  return out.map((section) => (section.id === 'games' ? { ...section, on: true } : section))
}

// ── Game choices ─────────────────────────────────────────────────────────────

/**
 * Each game gains goal, goalDate, pinned and hidden from the choices map
 * (key `${provider}:${gameId}`). No entry = all off. Returns a new array of
 * new objects.
 */
export function withGamePrefs(games, prefsMap, provider) {
  const lookup = (id) => {
    if (prefsMap instanceof Map) return prefsMap.get(`${provider}:${id}`)
    if (prefsMap && typeof prefsMap === 'object') return prefsMap[`${provider}:${id}`]
    return undefined
  }
  return (games || []).map((game) => {
    const pref = lookup(game?.gameId)
    return {
      ...game,
      goal: pref?.goal === true,
      goalDate: typeof pref?.goalDate === 'string' && pref.goalDate ? pref.goalDate : null,
      pinned: pref?.pinned === true,
      hidden: pref?.hidden === true,
    }
  })
}

const NOT_PLAYED_LABEL = 'Not played yet'

/**
 * Group a list for display. Order inside a group is the input order.
 *   'none'      one group, label null
 *   'year'      by the year of lastPlayedAt, newest first; no date last under
 *               'Not played yet'
 *   'progress'  'Completed', 'In progress', 'Not started' (empty ones dropped)
 * Anything else is 'none'. Returns [{ label, items }].
 */
export function groupGames(games, by) {
  const list = [...(games || [])]
  if (by === 'year') {
    const years = new Map()
    const undated = []
    for (const game of list) {
      const t = timeOrNull(game?.lastPlayedAt)
      if (t === null) {
        undated.push(game)
        continue
      }
      const year = new Date(t).getFullYear()
      if (!years.has(year)) years.set(year, [])
      years.get(year).push(game)
    }
    const groups = [...years.keys()]
      .sort((a, b) => b - a)
      .map((year) => ({ label: String(year), items: years.get(year) }))
    if (undated.length > 0) groups.push({ label: NOT_PLAYED_LABEL, items: undated })
    return groups
  }
  if (by === 'progress') {
    const buckets = { Completed: [], 'In progress': [], 'Not started': [] }
    for (const game of list) {
      const { complete, unlocked } = gameProgress(game)
      if (complete) buckets.Completed.push(game)
      else if (unlocked > 0) buckets['In progress'].push(game)
      else buckets['Not started'].push(game)
    }
    return Object.entries(buckets)
      .filter(([, items]) => items.length > 0)
      .map(([label, items]) => ({ label, items }))
  }
  return [{ label: null, items: list }]
}

// ── Insights ─────────────────────────────────────────────────────────────────

function countOf(value) {
  return isNum(value) && value > 0 ? value : 0
}

/**
 * Bars for a list of counts: { value, ratio (0-1 of the largest), peak }.
 * Every bar equal to the largest is the peak. All zeros (or no list) = ratio
 * 0 and no peak.
 */
export function insightBars(counts) {
  const values = (Array.isArray(counts) ? counts : []).map(countOf)
  const max = values.reduce((a, b) => Math.max(a, b), 0)
  return values.map((value) => ({
    value,
    ratio: max > 0 ? value / max : 0,
    peak: max > 0 && value === max,
  }))
}

const RARITY_PART_TIERS = ['ultra', 'very', 'rare', 'common']

/** The rarity split as [{ tier, label, count }], rarest first, empty tiers left out. */
export function rarityParts(rarity) {
  const source = rarity && typeof rarity === 'object' ? rarity : {}
  return RARITY_PART_TIERS.map((tier) => ({
    tier,
    label: RARITY_LABEL[tier],
    count: countOf(source[tier]),
  })).filter((part) => part.count > 0)
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * 'by Jan 1' (this year), 'by Jan 1, 2027' (another year), '' for no or an
 * invalid date. goalDate is 'YYYY-MM-DD' and is read as written, with no time
 * zone shift.
 */
export function goalLine(goalDate, now = new Date()) {
  if (typeof goalDate !== 'string') return ''
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(goalDate)
  if (!match) return ''
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const check = new Date(Date.UTC(year, month - 1, day))
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return ''
  }
  const text = `by ${MONTHS_SHORT[month - 1]} ${day}`
  return year === now.getFullYear() ? text : `${text}, ${year}`
}

// ── Saved views ──────────────────────────────────────────────────────────────

export const VIEW_SORTS = ['recent', 'played', 'completion', 'title']
export const VIEW_GROUPS = ['none', 'year', 'progress']
export const VIEW_FLAGS = ['inProgress', 'complete', 'thisYear', 'goal', 'hidden']

/**
 * A saved view's config made safe: { sort, group, flags }. A missing sort or
 * group is 'recent' / 'none'; a present but unknown one makes the whole view
 * invalid. flags keeps only the known flags that are true. Returns null for
 * anything that is not a plain object or that has an invalid field.
 */
export function validViewConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null
  const sort = config.sort === undefined ? 'recent' : config.sort
  const group = config.group === undefined ? 'none' : config.group
  if (!VIEW_SORTS.includes(sort) || !VIEW_GROUPS.includes(group)) return null
  const rawFlags = config.flags === undefined ? {} : config.flags
  if (!rawFlags || typeof rawFlags !== 'object' || Array.isArray(rawFlags)) return null
  const flags = {}
  for (const flag of VIEW_FLAGS) {
    if (rawFlags[flag] === true) flags[flag] = true
  }
  return { sort, group, flags }
}

// ── Timeline, compare and ask ────────────────────────────────────────────────

const pad2 = (n) => String(n).padStart(2, '0')

/**
 * One game's timeline. Unlocked items with a valid unlockedAt are grouped by
 * the viewer's local day, newest day first; items inside a day are newest
 * first. Each day is { date: 'YYYY-MM-DD', label: 'Dec 2, 2026', sessions,
 * items }, where sessions are the entries whose playedOn ('YYYY-MM-DD') is that
 * day, in the order given. Days with only sessions are not included. Returns
 * new arrays; the inputs are not changed.
 */
export function buildTimeline(items, sessions) {
  const byDate = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || item.unlocked === false) continue
    const time = timeOrNull(item.unlockedAt)
    if (time === null) continue
    const when = new Date(time)
    const date = `${when.getFullYear()}-${pad2(when.getMonth() + 1)}-${pad2(when.getDate())}`
    if (!byDate.has(date)) {
      byDate.set(date, {
        date,
        label: `${MONTHS_SHORT[when.getMonth()]} ${when.getDate()}, ${when.getFullYear()}`,
        sessions: [],
        items: [],
        times: [],
      })
    }
    const day = byDate.get(date)
    day.items.push(item)
    day.times.push(time)
  }
  for (const session of Array.isArray(sessions) ? sessions : []) {
    const day = typeof session?.playedOn === 'string' ? byDate.get(session.playedOn) : undefined
    if (day) day.sessions.push(session)
  }
  return [...byDate.values()]
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .map((day) => {
      const order = day.items.map((_, index) => index).sort((a, b) => day.times[b] - day.times[a] || a - b)
      return {
        date: day.date,
        label: day.label,
        sessions: day.sessions,
        items: order.map((index) => day.items[index]),
      }
    })
}

function percentAscending(a, b) {
  const pa = isNum(a.percent) ? a.percent : null
  const pb = isNum(b.percent) ? b.percent : null
  if (pa === null && pb !== null) return 1
  if (pb === null && pa !== null) return -1
  if (pa === null && pb === null) return 0
  return pa - pb
}

function indexByAchievement(list) {
  const map = new Map()
  for (const item of Array.isArray(list) ? list : []) {
    const id = item?.achievementId
    if (id === null || id === undefined || id === '') continue
    const key = String(id)
    if (!map.has(key)) map.set(key, item)
  }
  return map
}

/**
 * Two players' lists for the same game, matched by achievementId. Every
 * achievement in either list lands in exactly one group: onlyMe (only mine is
 * unlocked), onlyThem, both, or neither. One missing from a list counts as
 * locked there. Each entry is a copy of my item (or theirs when I do not have
 * it), with a missing percent filled from the other list. Each group is
 * sorted by percent ascending, no percent last.
 */
export function compareAchievements(mine, theirs) {
  const mineById = indexByAchievement(mine)
  const theirsById = indexByAchievement(theirs)
  const out = { onlyMe: [], onlyThem: [], both: [], neither: [] }
  for (const id of new Set([...mineById.keys(), ...theirsById.keys()])) {
    const a = mineById.get(id)
    const b = theirsById.get(id)
    const iHave = Boolean(a?.unlocked)
    const theyHave = Boolean(b?.unlocked)
    const entry = { ...(a || b) }
    if (!isNum(entry.percent) && a && isNum(b?.percent)) entry.percent = b.percent
    const group = iHave && theyHave ? 'both' : iHave ? 'onlyMe' : theyHave ? 'onlyThem' : 'neither'
    out[group].push(entry)
  }
  for (const group of Object.keys(out)) out[group].sort(percentAscending)
  return out
}

// The Q&A title limit: QA_TITLE_MAX in src/pages/qa/qaComposer.js (120). Kept
// here as a copy because that module pulls in the Supabase client and cannot
// load in the node test run.
const ASK_TITLE_MAX = 120

/**
 * The question a player asks about a locked achievement:
 * How do I get "Name"? A name too long for the Q&A title limit is shortened
 * with an ellipsis so the closing quote and question mark stay. '' when there
 * is no name.
 */
export function askTitle(name) {
  const clean = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : ''
  if (!clean) return ''
  const open = 'How do I get "'
  const close = '"?'
  const room = ASK_TITLE_MAX - open.length - close.length
  const chars = Array.from(clean)
  if (chars.length <= room) return `${open}${clean}${close}`
  return `${open}${chars.slice(0, room - 1).join('').trimEnd()}…${close}`
}
