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
  SECTION_IDS,
  DEFAULT_SECTIONS,
  normalizeSections,
  withGamePrefs,
  groupGames,
  insightBars,
  rarityParts,
  goalLine,
  validViewConfig,
  itemKey,
  showcaseFor,
  profilePins,
  collectionsFor,
  achievementNoun,
  buildTimeline,
  compareAchievements,
  askTitle,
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

test('sortGames puts pinned games first, in the chosen order among themselves', () => {
  const games = [
    { gameId: '1', title: 'Beta', minutes: 100, lastPlayedAt: '2026-06-01T12:00:00Z' },
    { gameId: '2', title: 'Alpha', minutes: 500, lastPlayedAt: '2026-08-01T12:00:00Z' },
    { gameId: '3', title: 'Gamma', minutes: 300, lastPlayedAt: '2026-07-01T12:00:00Z', pinned: true },
    { gameId: '4', title: 'Delta', minutes: 50, lastPlayedAt: null, pinned: true },
    { gameId: '5', title: 'Charlie', minutes: 400, lastPlayedAt: '2026-05-01T12:00:00Z', pinned: false },
  ]
  const snapshot = JSON.parse(JSON.stringify(games))
  const ids = (mode) => sortGames(games, mode).map((g) => g.gameId)
  assert.deepEqual(ids('recent'), ['3', '4', '2', '1', '5'])
  assert.deepEqual(ids('played'), ['3', '4', '2', '5', '1'])
  assert.deepEqual(ids('title'), ['4', '3', '2', '1', '5'])
  assert.deepEqual(games, snapshot, 'input is not mutated')

  const allPinned = [
    { gameId: 'a', title: 'B', pinned: true },
    { gameId: 'b', title: 'A', pinned: true },
  ]
  assert.deepEqual(sortGames(allPinned, 'title').map((g) => g.gameId), ['b', 'a'])
  assert.deepEqual(sortGames([], 'recent'), [])
  assert.deepEqual(sortGames(null, 'recent'), [])
  assert.deepEqual(sortGames([null, { gameId: 'x', title: 'X', pinned: true }], 'title').map((g) => g?.gameId), ['x', undefined])
})

test('filterGames goal and hidden flags', () => {
  const games = [
    { gameId: 'a', unlocked: 0, total: 10, goal: true },
    { gameId: 'b', unlocked: 0, total: 10, hidden: true },
    { gameId: 'c', unlocked: 5, total: 10 },
    { gameId: 'd', unlocked: 10, total: 10, goal: true, hidden: true },
  ]
  const ids = (flags) => filterGames(games, flags, NOW).map((x) => x.gameId)
  assert.deepEqual(ids({}), ['a', 'b', 'c', 'd'], 'hidden games stay without the flag')
  assert.deepEqual(ids({ goal: true }), ['a', 'd'])
  assert.deepEqual(ids({ hidden: true }), ['b', 'd'])
  assert.deepEqual(ids({ goal: true, hidden: true }), ['a', 'b', 'd'])
  assert.deepEqual(ids({ goal: true, inProgress: true }), ['a', 'c', 'd'])
  assert.deepEqual(ids({ goal: false, hidden: false }), ['a', 'b', 'c', 'd'])
  assert.deepEqual(filterGames([null], { goal: true }, NOW), [])
  assert.deepEqual(filterGames(null, { hidden: true }, NOW), [])
})

test('SECTION_IDS and DEFAULT_SECTIONS', () => {
  assert.deepEqual(SECTION_IDS, ['showcase', 'games', 'hunting', 'collections', 'insights'])
  assert.deepEqual(DEFAULT_SECTIONS, [
    { id: 'showcase', on: true },
    { id: 'games', on: true },
    { id: 'hunting', on: true },
    { id: 'collections', on: true },
    { id: 'insights', on: true },
  ])
})

test('normalizeSections', () => {
  const NEW_ORDER = ['showcase', 'games', 'hunting', 'collections', 'insights']
  const ids = (list) => list.map((s) => s.id)

  // empty and odd input -> defaults (as new objects)
  assert.deepEqual(normalizeSections([]), DEFAULT_SECTIONS)
  assert.deepEqual(normalizeSections(null), DEFAULT_SECTIONS)
  assert.deepEqual(normalizeSections(undefined), DEFAULT_SECTIONS)
  assert.deepEqual(normalizeSections('nope'), DEFAULT_SECTIONS)
  assert.deepEqual(normalizeSections({ id: 'games' }), DEFAULT_SECTIONS)
  assert.notEqual(normalizeSections([])[0], DEFAULT_SECTIONS[0], 'new objects')

  // an old layout (still has rarest) -> the new order, each saved on/off kept
  assert.deepEqual(
    normalizeSections([
      { id: 'games', on: true },
      { id: 'rarest', on: true },
      { id: 'insights', on: false },
      { id: 'showcase', on: false },
      { id: 'hunting', on: true },
      { id: 'collections', on: false },
    ]),
    [
      { id: 'showcase', on: false },
      { id: 'games', on: true },
      { id: 'hunting', on: true },
      { id: 'collections', on: false },
      { id: 'insights', on: false },
    ],
  )
  // an old layout missing some sections: those take their default on
  assert.deepEqual(normalizeSections([{ id: 'rarest', on: true }, { id: 'showcase', on: false }]), [
    { id: 'showcase', on: false },
    { id: 'games', on: true },
    { id: 'hunting', on: true },
    { id: 'collections', on: true },
    { id: 'insights', on: true },
  ])
  // an old layout with games switched off still gets games on
  assert.equal(
    normalizeSections([{ id: 'rarest', on: false }, { id: 'games', on: false }]).find((s) => s.id === 'games').on,
    true,
  )

  // a new layout keeps its saved order and on/off
  assert.deepEqual(
    normalizeSections([
      { id: 'insights', on: false },
      { id: 'games', on: true },
      { id: 'collections', on: true },
      { id: 'showcase', on: true },
      { id: 'hunting', on: false },
    ]),
    [
      { id: 'insights', on: false },
      { id: 'games', on: true },
      { id: 'collections', on: true },
      { id: 'showcase', on: true },
      { id: 'hunting', on: false },
    ],
  )
  // missing ids are added after, in default order, with default on
  assert.deepEqual(normalizeSections([{ id: 'insights', on: false }, { id: 'showcase', on: true }]), [
    { id: 'insights', on: false },
    { id: 'showcase', on: true },
    { id: 'games', on: true },
    { id: 'hunting', on: true },
    { id: 'collections', on: true },
  ])
  // games is forced on, wherever it sits
  assert.deepEqual(
    normalizeSections([{ id: 'hunting', on: false }, { id: 'games', on: false }]).find((s) => s.id === 'games'),
    { id: 'games', on: true },
  )
  // unknown and duplicate ids dropped (first wins)
  assert.deepEqual(
    normalizeSections([
      { id: 'bogus', on: true },
      { id: 'insights', on: false },
      { id: 'insights', on: true },
      { id: 'showcase', on: true },
    ]),
    [
      { id: 'insights', on: false },
      { id: 'showcase', on: true },
      { id: 'games', on: true },
      { id: 'hunting', on: true },
      { id: 'collections', on: true },
    ],
  )
  // malformed items and a non-boolean on
  const messy = normalizeSections([null, 7, 'x', {}, { id: 5 }, { id: 'insights', on: 'yes' }, { id: 'hunting' }])
  assert.deepEqual(messy, [
    { id: 'insights', on: true },
    { id: 'hunting', on: true },
    { id: 'showcase', on: true },
    { id: 'games', on: true },
    { id: 'collections', on: true },
  ])
  // nothing but the section ids come back, rarest never
  assert.deepEqual(ids(normalizeSections([{ id: 'rarest', on: true }])), NEW_ORDER)
  // saved input is not mutated
  const saved = [{ id: 'games', on: false }]
  normalizeSections(saved)
  assert.deepEqual(saved, [{ id: 'games', on: false }])
})

test('withGamePrefs', () => {
  const games = [{ gameId: '10', title: 'A' }, { gameId: '20', title: 'B' }, { gameId: 30 }]
  const prefs = new Map([
    ['steam:10', { goal: true, goalDate: '2027-01-01', pinned: true, hidden: false }],
    ['psn:20', { goal: true, goalDate: null, pinned: false, hidden: true }],
    ['steam:30', { hidden: true }],
  ])
  const out = withGamePrefs(games, prefs, 'steam')
  assert.deepEqual(out[0], { gameId: '10', title: 'A', goal: true, goalDate: '2027-01-01', pinned: true, hidden: false })
  assert.deepEqual(out[1], { gameId: '20', title: 'B', goal: false, goalDate: null, pinned: false, hidden: false })
  assert.equal(out[2].hidden, true, 'numeric ids match their string key')
  assert.equal(games[0].goal, undefined, 'input is not mutated')

  const plain = withGamePrefs(games, { 'steam:10': { pinned: true } }, 'steam')
  assert.equal(plain[0].pinned, true)

  assert.deepEqual(withGamePrefs([], prefs, 'steam'), [])
  assert.deepEqual(withGamePrefs(null, prefs, 'steam'), [])
  assert.deepEqual(withGamePrefs(games, null, 'steam')[0], {
    gameId: '10', title: 'A', goal: false, goalDate: null, pinned: false, hidden: false,
  })
  assert.equal(withGamePrefs(games, undefined, 'steam').length, 3)
  // malformed pref values read as off
  const bad = withGamePrefs([{ gameId: '1' }], new Map([['steam:1', { goal: 'yes', goalDate: 5, pinned: 1, hidden: null }]]), 'steam')
  assert.deepEqual(bad[0], { gameId: '1', goal: false, goalDate: null, pinned: false, hidden: false })
})

test('groupGames', () => {
  const g = (gameId, lastPlayedAt, unlocked = 0, total = 10) => ({ gameId, lastPlayedAt, unlocked, total })
  const games = [
    g('a', '2025-03-01T12:00:00', 10),
    g('b', null, 0),
    g('c', '2026-02-01T12:00:00', 4),
    g('d', '2025-09-01T12:00:00', 0),
    g('e', '2026-06-01T12:00:00', 10),
    g('f', 'garbage', 1),
    g('z', '2026-06-02T12:00:00', 0, 0),
  ]
  const snapshot = JSON.parse(JSON.stringify(games))
  const shape = (groups) => groups.map((x) => [x.label, x.items.map((i) => i.gameId)])

  assert.deepEqual(shape(groupGames(games, 'none')), [[null, ['a', 'b', 'c', 'd', 'e', 'f', 'z']]])
  assert.deepEqual(shape(groupGames(games, undefined)), [[null, ['a', 'b', 'c', 'd', 'e', 'f', 'z']]])
  assert.deepEqual(shape(groupGames(games, 'wat')), [[null, ['a', 'b', 'c', 'd', 'e', 'f', 'z']]])
  assert.deepEqual(shape(groupGames(games, 'year')), [
    ['2026', ['c', 'e', 'z']],
    ['2025', ['a', 'd']],
    ['Not played yet', ['b', 'f']],
  ])
  assert.deepEqual(shape(groupGames(games, 'progress')), [
    ['Completed', ['a', 'e']],
    ['In progress', ['c', 'f']],
    ['Not started', ['b', 'd', 'z']],
  ])
  assert.deepEqual(games, snapshot, 'input is not mutated')

  // empty groups are dropped
  assert.deepEqual(shape(groupGames([g('a', null, 10)], 'progress')), [['Completed', ['a']]])
  assert.deepEqual(shape(groupGames([g('a', '2026-01-01T12:00:00')], 'year')), [['2026', ['a']]])

  // empty and malformed input
  assert.deepEqual(groupGames([], 'none'), [{ label: null, items: [] }])
  assert.deepEqual(groupGames(null, 'none'), [{ label: null, items: [] }])
  assert.deepEqual(groupGames([], 'year'), [])
  assert.deepEqual(groupGames([], 'progress'), [])
  assert.deepEqual(groupGames(null, 'year'), [])
  // a null entry is kept, as not started / not played
  assert.deepEqual(groupGames([null], 'progress'), [{ label: 'Not started', items: [null] }])
  assert.deepEqual(groupGames([null], 'year'), [{ label: 'Not played yet', items: [null] }])
})

test('insightBars', () => {
  assert.deepEqual(insightBars([2, 4, 0, 1]), [
    { value: 2, ratio: 0.5, peak: false },
    { value: 4, ratio: 1, peak: true },
    { value: 0, ratio: 0, peak: false },
    { value: 1, ratio: 0.25, peak: false },
  ])
  // ties are all the peak
  assert.deepEqual(insightBars([3, 3, 1]).map((b) => b.peak), [true, true, false])
  // all zeros: no peak
  assert.deepEqual(insightBars([0, 0, 0]), [
    { value: 0, ratio: 0, peak: false },
    { value: 0, ratio: 0, peak: false },
    { value: 0, ratio: 0, peak: false },
  ])
  assert.deepEqual(insightBars([]), [])
  assert.deepEqual(insightBars(null), [])
  assert.deepEqual(insightBars(undefined), [])
  assert.deepEqual(insightBars('abc'), [])
  // malformed and negative values count as 0
  assert.deepEqual(insightBars([5, null, 'x', -3, NaN, Infinity]), [
    { value: 5, ratio: 1, peak: true },
    { value: 0, ratio: 0, peak: false },
    { value: 0, ratio: 0, peak: false },
    { value: 0, ratio: 0, peak: false },
    { value: 0, ratio: 0, peak: false },
    { value: 0, ratio: 0, peak: false },
  ])
  assert.equal(insightBars(new Array(12).fill(1)).length, 12)
})

test('rarityParts', () => {
  assert.deepEqual(rarityParts({ ultra: 2, very: 0, rare: 5, common: 40, unknown: 9 }), [
    { tier: 'ultra', label: 'Ultra rare', count: 2 },
    { tier: 'rare', label: 'Rare', count: 5 },
    { tier: 'common', label: 'Common', count: 40 },
  ])
  assert.deepEqual(rarityParts({ very: 1 }), [{ tier: 'very', label: 'Very rare', count: 1 }])
  assert.deepEqual(rarityParts({ ultra: 0, very: 0, rare: 0, common: 0, unknown: 3 }), [])
  assert.deepEqual(rarityParts({}), [])
  assert.deepEqual(rarityParts(null), [])
  assert.deepEqual(rarityParts(undefined), [])
  assert.deepEqual(rarityParts('x'), [])
  assert.deepEqual(rarityParts({ ultra: '3', very: -1, rare: NaN, common: null }), [])
})

test('goalLine', () => {
  const now = new Date(2026, 11, 8, 12, 0, 0)
  assert.equal(goalLine('2026-01-01', now), 'by Jan 1')
  assert.equal(goalLine('2026-12-31', now), 'by Dec 31')
  assert.equal(goalLine('2027-01-01', now), 'by Jan 1, 2027')
  assert.equal(goalLine('2025-06-09', now), 'by Jun 9, 2025')
  assert.equal(goalLine('2026-02-05T00:00:00Z', now), 'by Feb 5', 'a timestamp is read by its date part')
  assert.equal(goalLine('2024-02-29', new Date(2024, 0, 1)), 'by Feb 29')
  assert.equal(goalLine('2026-02-29', now), '', 'not a real day')
  assert.equal(goalLine('2026-13-01', now), '')
  assert.equal(goalLine('2026-00-10', now), '')
  assert.equal(goalLine('Jan 1', now), '')
  assert.equal(goalLine('', now), '')
  assert.equal(goalLine(null, now), '')
  assert.equal(goalLine(undefined, now), '')
  assert.equal(goalLine(20260101, now), '')
  assert.equal(goalLine({}, now), '')
  assert.equal(typeof goalLine('2026-03-03'), 'string', 'now is optional')
})

test('validViewConfig', () => {
  assert.deepEqual(
    validViewConfig({ sort: 'title', group: 'year', flags: { inProgress: true, goal: true } }),
    { sort: 'title', group: 'year', flags: { inProgress: true, goal: true } },
  )
  // missing fields get defaults
  assert.deepEqual(validViewConfig({}), { sort: 'recent', group: 'none', flags: {} })
  assert.deepEqual(validViewConfig({ sort: 'played' }), { sort: 'played', group: 'none', flags: {} })
  // only known flags that are true survive
  assert.deepEqual(
    validViewConfig({ flags: { complete: true, thisYear: false, hidden: 1, bogus: true, goal: 'yes' } }),
    { sort: 'recent', group: 'none', flags: { complete: true } },
  )
  // extra keys are dropped
  assert.deepEqual(Object.keys(validViewConfig({ sort: 'recent', evil: 1 })), ['sort', 'group', 'flags'])
  // invalid fields make the whole config invalid
  assert.equal(validViewConfig({ sort: 'bogus' }), null)
  assert.equal(validViewConfig({ group: 'bogus' }), null)
  assert.equal(validViewConfig({ sort: null }), null)
  assert.equal(validViewConfig({ flags: 'x' }), null)
  assert.equal(validViewConfig({ flags: null }), null)
  assert.equal(validViewConfig({ flags: [] }), null)
  // malformed input
  assert.equal(validViewConfig(null), null)
  assert.equal(validViewConfig(undefined), null)
  assert.equal(validViewConfig('recent'), null)
  assert.equal(validViewConfig(5), null)
  assert.equal(validViewConfig([]), null)
  // input is not mutated
  const input = { sort: 'title', flags: { goal: true, junk: true } }
  validViewConfig(input)
  assert.deepEqual(input, { sort: 'title', flags: { goal: true, junk: true } })
})

test('itemKey', () => {
  assert.equal(itemKey({ provider: 'steam', gameId: '620', achievementId: 'ACH_1' }), 'steam:620:ACH_1')
  assert.equal(itemKey({ provider: 'psn', gameId: 'NPWR1_00', achievementId: 3 }), 'psn:NPWR1_00:3')
  // malformed input never throws
  assert.equal(typeof itemKey(null), 'string')
  assert.equal(typeof itemKey(undefined), 'string')
  assert.equal(typeof itemKey({}), 'string')
})

test('filterAchievements notes chip', () => {
  const mk = (achievementId, unlocked, extra = {}) => ({
    provider: 'steam',
    gameId: '10',
    achievementId,
    unlocked,
    percent: 50,
    unlockedAt: unlocked ? '2026-12-01T10:00:00.000Z' : null,
    ...extra,
  })
  const items = [mk('a', true), mk('b', false), mk('c', true), mk('d', false, { percent: 5 })]
  const noteKeys = new Set(['steam:10:a', 'steam:10:d', 'steam:99:c'])
  const ids = (opts) => filterAchievements(items, opts).map((i) => i.achievementId)
  assert.deepEqual(ids({ tab: 'unlocked', chip: 'notes', noteKeys }), ['a'])
  assert.deepEqual(ids({ tab: 'locked', chip: 'notes', noteKeys }), ['d'])
  assert.deepEqual(ids({ tab: 'unlocked', chip: 'notes', noteKeys: new Set() }), [])
  // no Set, or something that is not a Set, keeps none
  assert.deepEqual(ids({ tab: 'unlocked', chip: 'notes' }), [])
  assert.deepEqual(ids({ tab: 'unlocked', chip: 'notes', noteKeys: ['steam:10:a'] }), [])
  // other chips ignore the Set
  assert.deepEqual(ids({ tab: 'unlocked', chip: 'all', noteKeys }), ['a', 'c'])
  // empty and malformed input
  assert.deepEqual(filterAchievements([], { tab: 'locked', chip: 'notes', noteKeys }), [])
  assert.deepEqual(filterAchievements(null, { chip: 'notes', noteKeys }), [])
  assert.deepEqual(filterAchievements([null, undefined, 5], { tab: 'locked', chip: 'notes', noteKeys }), [])
})

test('buildTimeline', () => {
  // local-time dates, so the test does not depend on the machine's zone
  const at = (y, m, d, h, min = 0) => new Date(y, m - 1, d, h, min).toISOString()
  const items = [
    { achievementId: 'a', unlocked: true, unlockedAt: at(2026, 12, 2, 9) },
    { achievementId: 'b', unlocked: true, unlockedAt: at(2026, 12, 2, 21) },
    { achievementId: 'c', unlocked: true, unlockedAt: at(2026, 11, 30, 23, 59) },
    { achievementId: 'd', unlocked: true, unlockedAt: at(2026, 12, 5, 0, 1) },
    { achievementId: 'locked', unlocked: false, unlockedAt: null },
    { achievementId: 'locked-with-date', unlocked: false, unlockedAt: at(2026, 12, 3, 12) },
    { achievementId: 'nodate', unlocked: true, unlockedAt: null },
    { achievementId: 'bad', unlocked: true, unlockedAt: 'not a date' },
    null,
  ]
  const sessions = [
    { id: 's1', hours: 2, note: null, playedOn: '2026-12-02' },
    { id: 's2', hours: 1, note: 'x', playedOn: '2026-12-02' },
    { id: 's3', hours: 3, note: null, playedOn: '2026-12-04' }, // session-only day
    { id: 's4', hours: 1, note: null, playedOn: '2026-11-30' },
    { id: 's5', hours: 1, note: null, playedOn: null },
    null,
  ]
  const days = buildTimeline(items, sessions)
  assert.deepEqual(
    days.map((d) => [d.date, d.label]),
    [
      ['2026-12-05', 'Dec 5, 2026'],
      ['2026-12-02', 'Dec 2, 2026'],
      ['2026-11-30', 'Nov 30, 2026'],
    ],
  )
  assert.deepEqual(days[0].items.map((i) => i.achievementId), ['d'])
  assert.deepEqual(days[0].sessions, [])
  assert.deepEqual(days[1].items.map((i) => i.achievementId), ['b', 'a'], 'newest first inside a day')
  assert.deepEqual(days[1].sessions.map((s) => s.id), ['s1', 's2'])
  assert.deepEqual(days[2].sessions.map((s) => s.id), ['s4'])
  assert.ok(!days.some((d) => d.date === '2026-12-04'), 'session-only day left out')

  // a session-only input, empty and malformed input
  assert.deepEqual(buildTimeline([], sessions), [])
  assert.deepEqual(buildTimeline(null, null), [])
  assert.deepEqual(buildTimeline(undefined, 'x'), [])
  assert.deepEqual(buildTimeline('x', [{ playedOn: '2026-12-02' }]), [])
  assert.deepEqual(
    buildTimeline([{ achievementId: 'a', unlocked: true, unlockedAt: at(2026, 1, 9, 8) }], null).map((d) => d.label),
    ['Jan 9, 2026'],
  )
  assert.deepEqual(buildTimeline([{ unlockedAt: at(2026, 1, 9, 8) }], [])[0].items.length, 1, 'no unlocked flag counts')

  // inputs are not changed
  const frozen = [{ achievementId: 'z', unlocked: true, unlockedAt: at(2026, 3, 3, 3) }]
  Object.freeze(frozen[0])
  Object.freeze(frozen)
  assert.equal(buildTimeline(frozen, []).length, 1)
})

test('compareAchievements', () => {
  const mk = (achievementId, unlocked, percent) => ({ achievementId, unlocked, percent, name: achievementId })
  const mine = [mk('a', true, 10), mk('b', true, 2), mk('c', false, 40), mk('d', true, null), mk('e', false, 1), mk('f', true, 30)]
  const theirs = [mk('a', true, 10), mk('b', false, 2), mk('c', true, 40), mk('d', true, null), mk('e', false, 1), mk('g', true, 5)]
  const result = compareAchievements(mine, theirs)
  const ids = (list) => list.map((i) => i.achievementId)
  assert.deepEqual(Object.keys(result), ['onlyMe', 'onlyThem', 'both', 'neither'])
  assert.deepEqual(ids(result.onlyMe), ['b', 'f'], 'f: they do not have it listed')
  assert.deepEqual(ids(result.onlyThem), ['g', 'c'])
  assert.deepEqual(ids(result.both), ['a', 'd'], 'no percent last')
  assert.deepEqual(ids(result.neither), ['e'])
  // every achievement lands in exactly one group
  const all = [...result.onlyMe, ...result.onlyThem, ...result.both, ...result.neither]
  assert.equal(all.length, 7)
  assert.equal(new Set(ids(all)).size, 7)
  // entries are copies
  assert.notEqual(result.both[0], mine[0])
  // an entry missing a percent borrows the other list's
  const borrowed = compareAchievements([mk('x', true, null)], [mk('x', true, 12)])
  assert.equal(borrowed.both[0].percent, 12)
  // ids match as strings; the first duplicate wins; items without an id are dropped
  const odd = compareAchievements(
    [mk(1, true, 3), mk(1, false, 9), { unlocked: true }, null],
    [mk('1', true, 3), mk('', true, 1)],
  )
  assert.deepEqual(ids(odd.both), [1])
  assert.equal(odd.onlyMe.length + odd.onlyThem.length + odd.neither.length, 0)
  // ties keep input order
  const ties = compareAchievements([mk('p', true, 5), mk('q', true, 5), mk('r', true, 1)], [mk('p', true, 5), mk('q', true, 5), mk('r', true, 1)])
  assert.deepEqual(ids(ties.both), ['r', 'p', 'q'])
  // empty and malformed input
  assert.deepEqual(compareAchievements([], []), { onlyMe: [], onlyThem: [], both: [], neither: [] })
  assert.deepEqual(compareAchievements(null, undefined), { onlyMe: [], onlyThem: [], both: [], neither: [] })
  assert.deepEqual(compareAchievements('x', 5), { onlyMe: [], onlyThem: [], both: [], neither: [] })
  const onlyMine = compareAchievements([mk('a', true, 1), mk('b', false, 2)], null)
  assert.deepEqual([ids(onlyMine.onlyMe), ids(onlyMine.neither)], [['a'], ['b']])
  // inputs are not changed
  assert.equal(mine[0].unlocked, true)
  assert.equal(mine.length, 6)
})

test('askTitle', () => {
  assert.equal(askTitle('Speed Demon'), 'How do I get "Speed Demon"?')
  assert.equal(askTitle('  Two   words \n'), 'How do I get "Two words"?')
  // exactly at the 120-character limit stays whole
  const fits = 'x'.repeat(104)
  assert.equal(askTitle(fits), `How do I get "${fits}"?`)
  assert.equal(askTitle(fits).length, 120)
  // one over is shortened to the limit, keeping the closing quote and ?
  const long = 'y'.repeat(105)
  const cut = askTitle(long)
  assert.equal(cut.length, 120)
  assert.ok(cut.startsWith('How do I get "yyy'))
  assert.ok(cut.endsWith('…"?'))
  assert.ok(askTitle('z'.repeat(500)).length <= 120)
  // never splits a character made of two code units
  const emoji = askTitle('\u{1F600}'.repeat(200))
  assert.ok(Array.from(emoji).length <= 120)
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(emoji), 'no lone surrogate')
  // no name is no title
  assert.equal(askTitle(''), '')
  assert.equal(askTitle('   '), '')
  assert.equal(askTitle(null), '')
  assert.equal(askTitle(undefined), '')
  assert.equal(askTitle(42), '')
  assert.equal(askTitle({}), '')
})

test('showcaseFor', () => {
  const pick = (provider, achievementId, slot) => ({ provider, gameId: 'g', achievementId, slot })
  // the server hands rows back ordered by provider, then slot
  const picks = [
    pick('psn', 'p1', 1),
    pick('steam', 's1', 1),
    pick('steam', 's2', 2),
    pick('xbox', 'x1', 1),
    pick('xbox', 'x2', 2),
    pick('xbox', 'x3', 3),
  ]
  const ids = (list) => list.map((p) => p.achievementId)

  // one platform: only its picks, in slot order
  assert.deepEqual(ids(showcaseFor(picks, 'xbox')), ['x1', 'x2', 'x3'])
  assert.deepEqual(ids(showcaseFor(picks, 'psn')), ['p1'])
  // a platform with no pins shows nothing (never a fallback)
  assert.deepEqual(showcaseFor([pick('xbox', 'x1', 1)], 'steam'), [])
  // 'all' and null: every pick, platforms in the providers order, slots inside
  assert.deepEqual(ids(showcaseFor(picks, 'all', ['xbox', 'psn', 'steam'])), [
    'x1', 'x2', 'x3', 'p1', 's1', 's2',
  ])
  assert.deepEqual(ids(showcaseFor(picks, null, ['steam', 'xbox', 'psn'])), [
    's1', 's2', 'x1', 'x2', 'x3', 'p1',
  ])
  // a platform missing from providers follows the others
  assert.deepEqual(ids(showcaseFor(picks, 'all', ['xbox'])), ['x1', 'x2', 'x3', 'p1', 's1', 's2'])
  // no providers: the order given
  assert.deepEqual(ids(showcaseFor(picks, 'all')), ['p1', 's1', 's2', 'x1', 'x2', 'x3'])
  // slot order inside a platform is kept even when the input is mixed
  const mixed = [pick('xbox', 'x1', 1), pick('psn', 'p1', 1), pick('xbox', 'x2', 2)]
  assert.deepEqual(ids(showcaseFor(mixed, 'all', ['psn', 'xbox'])), ['p1', 'x1', 'x2'])
  // bad input is an empty list, and the input is never changed
  assert.deepEqual(showcaseFor(undefined, 'xbox'), [])
  assert.deepEqual(showcaseFor(null, 'all', ['xbox']), [])
  const before = picks.slice()
  showcaseFor(picks, 'all', ['xbox', 'psn', 'steam'])
  assert.deepEqual(picks, before)
})

test('profilePins', () => {
  const pick = (provider, achievementId, slot) => ({ provider, gameId: 'g', achievementId, slot })
  const ids = (list) => list.map((p) => p.achievementId)
  const picks = [
    pick('psn', 'p1', 1),
    pick('steam', 's1', 1),
    pick('steam', 's2', 2),
    pick('steam', 's3', 3),
    pick('xbox', 'x1', 1),
    pick('xbox', 'x2', 2),
  ]
  const all = ['steam', 'xbox', 'psn']

  // one platform: its pins in slot order, up to 3
  assert.deepEqual(ids(profilePins(picks, 'steam', all)), ['s1', 's2', 's3'])
  assert.deepEqual(ids(profilePins(picks, 'psn', all)), ['p1'])
  assert.deepEqual(
    ids(profilePins([pick('xbox', 'x2', 2), pick('xbox', 'x1', 1)], 'xbox', all)),
    ['x1', 'x2'],
  )
  // a platform with no pins, or not in providers, shows nothing (never a fallback)
  assert.deepEqual(profilePins([pick('xbox', 'x1', 1)], 'steam', all), [])
  assert.deepEqual(profilePins(picks, 'steam', ['xbox', 'psn']), [])
  // All: slot 1 of each platform in providers order, then slot 2, then slot 3
  assert.deepEqual(ids(profilePins(picks, null, all)), ['s1', 'x1', 'p1'])
  assert.deepEqual(ids(profilePins(picks, null, ['psn', 'xbox', 'steam'])), ['p1', 'x1', 's1'])
  assert.deepEqual(ids(profilePins(picks, null, ['steam', 'xbox'])), ['s1', 'x1', 's2'])
  assert.deepEqual(ids(profilePins(picks, null, ['xbox', 'steam'])), ['x1', 's1', 'x2'])
  assert.deepEqual(ids(profilePins(picks, null, ['steam'])), ['s1', 's2', 's3'])
  // platforms not in providers are skipped
  assert.deepEqual(ids(profilePins(picks, null, ['psn'])), ['p1'])
  // fewer than 3 pins: just those
  assert.deepEqual(ids(profilePins([pick('xbox', 'x1', 1)], null, all)), ['x1'])
  // bad input is [], and the input is never changed
  assert.deepEqual(profilePins(undefined, null, all), [])
  assert.deepEqual(profilePins(picks, null, undefined), [])
  assert.deepEqual(profilePins(null, 'steam', all), [])
  assert.deepEqual(profilePins([null, undefined], null, all), [])
  const before = picks.slice()
  profilePins(picks, null, all)
  assert.deepEqual(picks, before)
})

test('collectionsFor', () => {
  const made = (id, provider) => ({ id, provider })
  // newest first, as the server hands them back
  const list = [made('c1', 'xbox'), made('c2', 'psn'), made('c3', 'xbox'), made('c4', 'steam')]
  const ids = (items) => items.map((c) => c.id)

  // one platform: only its collections, order unchanged
  assert.deepEqual(ids(collectionsFor(list, 'xbox')), ['c1', 'c3'])
  assert.deepEqual(ids(collectionsFor(list, 'psn')), ['c2'])
  assert.deepEqual(ids(collectionsFor(list, 'steam')), ['c4'])
  // a platform with none shows nothing (never a fallback)
  assert.deepEqual(collectionsFor([made('c1', 'xbox')], 'steam'), [])
  // 'all', null and undefined: every collection, order unchanged
  assert.deepEqual(ids(collectionsFor(list, 'all')), ['c1', 'c2', 'c3', 'c4'])
  assert.deepEqual(ids(collectionsFor(list, null)), ['c1', 'c2', 'c3', 'c4'])
  assert.deepEqual(ids(collectionsFor(list, undefined)), ['c1', 'c2', 'c3', 'c4'])
  // one with no provider is never on a platform tab, but is on All
  const odd = [made('a', null), made('b', 'xbox')]
  assert.deepEqual(ids(collectionsFor(odd, 'xbox')), ['b'])
  assert.deepEqual(ids(collectionsFor(odd, 'all')), ['a', 'b'])
  // bad input is an empty list, and the input is never changed
  assert.deepEqual(collectionsFor(undefined, 'xbox'), [])
  assert.deepEqual(collectionsFor(null, 'all'), [])
  const before = list.slice()
  const out = collectionsFor(list, 'all')
  assert.notEqual(out, list)
  assert.deepEqual(list, before)
})

test('achievementNoun', () => {
  assert.equal(achievementNoun('xbox', 2), 'achievements')
  assert.equal(achievementNoun('steam', 1), 'achievement')
  assert.equal(achievementNoun('psn', 2), 'trophies')
  assert.equal(achievementNoun('psn', 1), 'trophy')
  assert.equal(achievementNoun('psn', 0), 'trophies')
  assert.equal(achievementNoun('xbox'), 'achievements')
})
