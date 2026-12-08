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
