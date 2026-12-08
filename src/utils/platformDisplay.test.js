import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PLATFORM_NAMES,
  ACHIEVEMENT_PROVIDERS,
  RARITY_LABEL,
  rarityTier,
  formatPercent,
  psnTierName,
  formatCount,
  formatHours,
  formatLastPlayed,
  formatSyncedAgo,
  headline,
  cardLine,
  pageGrid,
  sortGames,
  filterGames,
  nextUp,
  filterAchievements,
  gameProgress,
} from './platformDisplay.js'

const NOW = new Date(2026, 11, 6, 12, 0, 0) // Dec 6, 2026, local noon
const daysAgo = (n) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000).toISOString()

test('constants', () => {
  assert.deepEqual(PLATFORM_NAMES, {
    steam: 'Steam',
    psn: 'PlayStation',
    xbox: 'Xbox',
    nintendo: 'Nintendo',
  })
  assert.deepEqual(ACHIEVEMENT_PROVIDERS, ['steam', 'xbox', 'psn'])
  assert.deepEqual(RARITY_LABEL, {
    ultra: 'Ultra rare',
    very: 'Very rare',
    rare: 'Rare',
    common: 'Common',
  })
})

test('rarityTier', () => {
  assert.equal(rarityTier(null), null)
  assert.equal(rarityTier(undefined), null)
  assert.equal(rarityTier(NaN), null)
  assert.equal(rarityTier(0), 'ultra')
  assert.equal(rarityTier(0.99), 'ultra')
  assert.equal(rarityTier(1), 'very')
  assert.equal(rarityTier(4.9), 'very')
  assert.equal(rarityTier(5), 'rare')
  assert.equal(rarityTier(9.9), 'rare')
  assert.equal(rarityTier(10), 'common')
  assert.equal(rarityTier(80), 'common')
})

test('formatPercent', () => {
  assert.equal(formatPercent(null), '')
  assert.equal(formatPercent(0.8), '0.8%')
  assert.equal(formatPercent(2.7), '2.7%')
  assert.equal(formatPercent(21), '21%')
  assert.equal(formatPercent(38.5), '39%')
  assert.equal(formatPercent(10), '10%')
  assert.equal(formatPercent(9.99), '10%')
})

test('psnTierName', () => {
  assert.equal(psnTierName(1), 'Bronze')
  assert.equal(psnTierName(3), 'Bronze')
  assert.equal(psnTierName(4), 'Silver')
  assert.equal(psnTierName(6), 'Silver')
  assert.equal(psnTierName(7), 'Gold')
  assert.equal(psnTierName(9), 'Gold')
  assert.equal(psnTierName(10), 'Platinum')
  assert.equal(psnTierName(0), null)
  assert.equal(psnTierName(11), null)
  assert.equal(psnTierName(undefined), null)
})

test('formatCount', () => {
  assert.equal(formatCount(1204), '1,204')
  assert.equal(formatCount(0), '0')
  assert.equal(formatCount(1234567), '1,234,567')
  assert.equal(formatCount(null), '0')
  assert.equal(formatCount('x'), '0')
  assert.equal(formatCount(NaN), '0')
})

test('formatHours', () => {
  assert.equal(formatHours(null), null)
  assert.equal(formatHours(0), null)
  assert.equal(formatHours('x'), null)
  assert.equal(formatHours(45), '45m')
  assert.equal(formatHours(3720), '62h')
  assert.equal(formatHours(60), '1h')
})

test('formatLastPlayed', () => {
  assert.equal(formatLastPlayed('nope', NOW), null)
  assert.equal(formatLastPlayed(null, NOW), null)
  assert.equal(formatLastPlayed(daysAgo(0.1), NOW), 'today')
  assert.equal(formatLastPlayed(daysAgo(3), NOW), '3d ago')
  assert.equal(formatLastPlayed(daysAgo(6), NOW), '6d ago')
  assert.equal(formatLastPlayed(daysAgo(7), NOW), '1w ago')
  assert.equal(formatLastPlayed(daysAgo(10), NOW), '1w ago')
  assert.equal(formatLastPlayed(daysAgo(27), NOW), '3w ago')
  assert.equal(formatLastPlayed(new Date(2026, 5, 18, 12).toISOString(), NOW), 'Jun 18')
  assert.equal(formatLastPlayed(new Date(2024, 2, 5, 12).toISOString(), NOW), '2024')
})

test('formatSyncedAgo matches the Settings wording', () => {
  const realNow = Date.now
  Date.now = () => NOW.getTime()
  try {
    assert.equal(formatSyncedAgo(null), 'Synced')
    assert.equal(formatSyncedAgo(new Date(NOW.getTime() - 5000).toISOString()), 'Synced just now')
    assert.equal(formatSyncedAgo(new Date(NOW.getTime() - 5 * 60 * 1000).toISOString()), 'Synced 5m ago')
    assert.equal(formatSyncedAgo(new Date(NOW.getTime() - 3 * 3600 * 1000).toISOString()), 'Synced 3h ago')
    assert.equal(formatSyncedAgo(daysAgo(3)), 'Synced 3d ago')
    assert.equal(formatSyncedAgo(new Date(2026, 5, 18, 12).toISOString()), 'Synced Jun 18, 2026')
  } finally {
    Date.now = realNow
  }
})

test('headline', () => {
  assert.deepEqual(
    headline({ provider: 'psn', stats: { trophy_level: 412, tier: 10, progress: 63 } }),
    {
      label: 'Trophy level',
      value: '412',
      sub: 'Platinum',
      progress: 63,
      progressText: '63% to level 413',
    },
  )
  assert.deepEqual(headline({ provider: 'psn', stats: { trophy_level: 999, tier: 10, progress: 100 } }), {
    label: 'Trophy level',
    value: '999',
    sub: 'Platinum',
  })
  assert.deepEqual(headline({ provider: 'steam', stats: { level: 37, games_owned: 10 } }), {
    label: 'Steam level',
    value: '37',
  })
  assert.deepEqual(headline({ provider: 'xbox', stats: { gamerscore: 48210 } }), {
    label: 'Gamerscore',
    value: '48,210',
  })
  assert.deepEqual(headline({ provider: 'steam', stats: {}, unlocked: 1204 }), {
    label: 'Achievements',
    value: '1,204',
  })
  assert.deepEqual(headline({ provider: 'psn', stats: {}, unlocked: 300 }), {
    label: 'Trophies',
    value: '300',
  })
  assert.deepEqual(headline({ provider: 'psn', stats: null, unlocked: 5 }), {
    label: 'Trophies',
    value: '5',
  })
})

test('cardLine', () => {
  assert.deepEqual(
    cardLine({ provider: 'psn', stats: { earned: { bronze: 219, silver: 88, gold: 41, platinum: 6 } } }),
    [['6', 'Platinum'], ['41', 'Gold'], ['88', 'Silver'], ['219', 'Bronze']],
  )
  assert.deepEqual(
    cardLine({ provider: 'steam', stats: { games_owned: 1204 }, games: 80, unlocked: 3000, perfect: 12 }),
    [['1,204', 'games'], ['3,000', 'achievements'], ['12', 'perfect']],
  )
  assert.deepEqual(
    cardLine({ provider: 'steam', stats: {}, games: 80, unlocked: 3, perfect: 0 }),
    [['80', 'games'], ['3', 'achievements'], ['0', 'perfect']],
  )
  assert.deepEqual(
    cardLine({ provider: 'xbox', stats: {}, games: 20, unlocked: 400, perfect: 4 }),
    [['20', 'games'], ['400', 'achievements'], ['4', 'completed']],
  )
  assert.deepEqual(
    cardLine({ provider: 'psn', stats: {}, games: 50, unlocked: 900 }),
    [['50', 'games'], ['900', 'trophies']],
  )
})

test('pageGrid', () => {
  assert.deepEqual(
    pageGrid({ provider: 'psn', stats: { earned: { bronze: 219, silver: 88, gold: 41, platinum: 6 } } }),
    [['6', 'Platinum'], ['41', 'Gold'], ['88', 'Silver'], ['219', 'Bronze']],
  )
  assert.deepEqual(
    pageGrid({ provider: 'steam', stats: {}, games: 80, unlocked: 3000, perfect: 12, minutes: 3720 }),
    [['80', 'Games'], ['3,000', 'Achievements'], ['12', 'Perfect'], ['62', 'Hours']],
  )
  assert.deepEqual(
    pageGrid({ provider: 'steam', stats: {}, games: 80, unlocked: 3000, perfect: 12, minutes: 0 }),
    [['80', 'Games'], ['3,000', 'Achievements'], ['12', 'Perfect']],
  )
  assert.deepEqual(
    pageGrid({ provider: 'steam', stats: { games_owned: 103 }, games: 0, unlocked: 3000, perfect: 12, minutes: 0 }),
    [['103', 'Games'], ['3,000', 'Achievements'], ['12', 'Perfect']],
  )
  assert.deepEqual(
    pageGrid({ provider: 'xbox', stats: {}, games: 20, unlocked: 400, perfect: 4 }),
    [['20', 'Games'], ['400', 'Achievements'], ['4', 'Completed']],
  )
  assert.deepEqual(
    pageGrid({ provider: 'psn', stats: {}, games: 50, unlocked: 900 }),
    [['50', 'Games'], ['900', 'Trophies']],
  )
})

test('sortGames', () => {
  const games = [
    { gameId: '1', title: 'Beta', unlocked: 5, total: 10, minutes: 100, lastPlayedAt: '2026-06-01T12:00:00Z' },
    { gameId: '2', title: 'Alpha', unlocked: 10, total: 10, minutes: 500, lastPlayedAt: '2026-08-01T12:00:00Z' },
    { gameId: '3', title: 'Gamma', unlocked: 0, total: 0, minutes: null, lastPlayedAt: null },
    { gameId: '4', title: 'Delta', unlocked: 1, total: 10, minutes: null, lastPlayedAt: null },
    { gameId: '5', title: 'Charlie', unlocked: 5, total: 10, minutes: 100, lastPlayedAt: '2026-06-01T12:00:00Z' },
  ]
  const snapshot = JSON.parse(JSON.stringify(games))
  const ids = (mode) => sortGames(games, mode).map((g) => g.gameId)

  assert.deepEqual(ids('recent'), ['2', '1', '5', '4', '3'])
  assert.deepEqual(ids('played'), ['2', '1', '5', '4', '3'])
  assert.deepEqual(ids('completion'), ['2', '1', '5', '4', '3'])
  assert.deepEqual(games, snapshot, 'input is not mutated')
  assert.notEqual(sortGames(games, 'recent'), games)
})

test('sortGames title', () => {
  const games = [
    { gameId: '1', title: 'beta' },
    { gameId: '2', title: 'Alpha' },
    { gameId: '3', title: null },
    { gameId: '4', title: 'Charlie' },
    { gameId: '5', title: '   ' },
    { gameId: '6' },
    { gameId: '7', title: 'alpha 2' },
  ]
  const snapshot = JSON.parse(JSON.stringify(games))
  const ids = sortGames(games, 'title').map((g) => g.gameId)
  assert.deepEqual(ids.slice(0, 4), ['2', '7', '1', '4'])
  assert.deepEqual(ids.slice(4).sort(), ['3', '5', '6'], 'untitled last')
  assert.deepEqual(games, snapshot, 'input is not mutated')
  assert.deepEqual(sortGames([], 'title'), [])
  assert.deepEqual(sortGames(null, 'title'), [])
})

test('filterGames', () => {
  const g = (gameId, unlocked, total, lastPlayedAt = null) => ({
    gameId,
    unlocked,
    total,
    lastPlayedAt,
  })
  const games = [
    g('half', 5, 10, '2026-03-01T12:00:00'),
    g('done', 10, 10, '2025-06-01T12:00:00'),
    g('fresh', 0, 10, '2026-11-01T12:00:00'),
    g('none', 0, 0, '2026-02-01T12:00:00'),
    g('old', 3, 10, '2024-01-01T12:00:00'),
    g('never', 2, 10, null),
  ]
  const snapshot = JSON.parse(JSON.stringify(games))
  const ids = (flags) => filterGames(games, flags, NOW).map((x) => x.gameId)

  assert.deepEqual(ids({}), ['half', 'done', 'fresh', 'none', 'old', 'never'], 'no flags = all')
  assert.deepEqual(ids(), ['half', 'done', 'fresh', 'none', 'old', 'never'])
  assert.deepEqual(
    ids({ inProgress: false, complete: false, thisYear: false }),
    ['half', 'done', 'fresh', 'none', 'old', 'never'],
  )
  assert.deepEqual(ids({ inProgress: true }), ['half', 'old', 'never'])
  assert.deepEqual(ids({ complete: true }), ['done'])
  assert.deepEqual(ids({ thisYear: true }), ['half', 'fresh', 'none'])
  assert.deepEqual(ids({ inProgress: true, complete: true }), ['half', 'done', 'old', 'never'])
  assert.deepEqual(ids({ complete: true, thisYear: true }), ['half', 'done', 'fresh', 'none'])
  assert.deepEqual(
    ids({ inProgress: true, complete: true, thisYear: true }),
    ['half', 'done', 'fresh', 'none', 'old', 'never'],
  )

  // total 0 is neither in progress nor complete
  assert.deepEqual(filterGames([g('z', 0, 0)], { inProgress: true }, NOW), [])
  assert.deepEqual(filterGames([g('z', 0, 0)], { complete: true }, NOW), [])
  assert.deepEqual(filterGames([g('z', null, null)], { complete: true, inProgress: true }, NOW), [])

  // the year comes from `now`
  assert.deepEqual(
    filterGames(games, { thisYear: true }, new Date(2025, 5, 15)).map((x) => x.gameId),
    ['done'],
  )

  // empty input
  assert.deepEqual(filterGames([], { inProgress: true }, NOW), [])
  assert.deepEqual(filterGames(null, { complete: true }, NOW), [])
  assert.deepEqual(filterGames(undefined, {}, NOW), [])

  assert.notEqual(filterGames(games, {}, NOW), games, 'a new array')
  assert.deepEqual(games, snapshot, 'input is not mutated')
})

const ach = (id, unlocked, percent, unlockedAt = null) => ({
  achievementId: id,
  name: id,
  unlocked,
  percent,
  unlockedAt,
})

test('nextUp', () => {
  const items = [
    ach('a', true, 90, '2026-01-01T00:00:00Z'),
    ach('b', false, 40),
    ach('c', false, 75),
    ach('d', false, null),
    ach('e', false, 2),
    ach('f', false, 60),
  ]
  const snapshot = JSON.parse(JSON.stringify(items))
  assert.deepEqual(nextUp(items).map((i) => i.achievementId), ['c', 'f', 'b'])
  assert.deepEqual(nextUp(items, 2).map((i) => i.achievementId), ['c', 'f'])
  assert.deepEqual(nextUp(items, 10).map((i) => i.achievementId), ['c', 'f', 'b', 'e'])
  assert.deepEqual(nextUp(items, 0), [])
  assert.deepEqual(nextUp([]), [])
  assert.deepEqual(nextUp(null), [])
  assert.deepEqual(nextUp([ach('x', false, null), ach('y', true, 50)]), [])
  assert.deepEqual(items, snapshot, 'input is not mutated')
})

test('filterAchievements', () => {
  const items = [
    ach('u-old', true, 50, '2026-01-01T00:00:00Z'),
    ach('u-new', true, 0.5, '2026-12-01T00:00:00Z'),
    ach('u-none', true, 20, null),
    ach('u-rare', true, 8, '2026-06-01T00:00:00Z'),
    ach('u-nopct', true, null, '2026-03-01T00:00:00Z'),
    ach('l-low', false, 3),
    ach('l-high', false, 80),
    ach('l-none', false, null),
    ach('l-mid', false, 9.9),
  ]
  const snapshot = JSON.parse(JSON.stringify(items))
  const ids = (opts) => filterAchievements(items, opts).map((i) => i.achievementId)

  assert.deepEqual(ids({ tab: 'unlocked', chip: 'all' }), [
    'u-new',
    'u-rare',
    'u-nopct',
    'u-old',
    'u-none',
  ])
  assert.deepEqual(ids({ tab: 'unlocked', chip: 'rare' }), ['u-new', 'u-rare'])
  assert.deepEqual(ids({ tab: 'locked', chip: 'all' }), ['l-high', 'l-mid', 'l-low', 'l-none'])
  assert.deepEqual(ids({ tab: 'locked', chip: 'rare' }), ['l-mid', 'l-low'])
  assert.deepEqual(filterAchievements([], { tab: 'locked', chip: 'all' }), [])
  assert.deepEqual(filterAchievements(null, { tab: 'unlocked', chip: 'rare' }), [])
  assert.deepEqual(items, snapshot, 'input is not mutated')
})

test('gameProgress', () => {
  assert.deepEqual(gameProgress({ unlocked: 12, total: 40 }), {
    unlocked: 12,
    total: 40,
    pct: 30,
    left: 28,
    complete: false,
  })
  assert.equal(gameProgress({ unlocked: 1, total: 3 }).pct, 33, 'floors')
  assert.equal(gameProgress({ unlocked: 199, total: 200 }).pct, 99, 'never rounds up to 100')
  assert.deepEqual(gameProgress({ unlocked: 40, total: 40 }), {
    unlocked: 40,
    total: 40,
    pct: 100,
    left: 0,
    complete: true,
  })
  assert.deepEqual(gameProgress({ unlocked: 0, total: 0 }), {
    unlocked: 0,
    total: 0,
    pct: 0,
    left: 0,
    complete: false,
  })
  assert.deepEqual(gameProgress({ unlocked: 5, total: 0 }).complete, false)
  assert.equal(gameProgress({ unlocked: 50, total: 40 }).pct, 100, 'capped at 100')
  assert.equal(gameProgress({ unlocked: 50, total: 40 }).left, 0)
  assert.deepEqual(gameProgress(null), { unlocked: 0, total: 0, pct: 0, left: 0, complete: false })
  assert.deepEqual(gameProgress({ unlocked: null, total: 10 }), {
    unlocked: 0,
    total: 10,
    pct: 0,
    left: 10,
    complete: false,
  })
})
