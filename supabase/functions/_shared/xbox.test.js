import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  accountDue,
  accountPath,
  ACCOUNT_REFRESH_MS,
  achievementsFrom,
  changedXboxTitles,
  claimFrom,
  gamerscoreFromDelta,
  igdbSearchTerm,
  legacyAchievementsPath,
  minutesFrom,
  modernAchievementsPath,
  pickIgdbForXbox,
  playtimeBatches,
  PLAYTIME_POST_TITLES,
  PLAYTIME_POSTS_MAX,
  playtimeRequest,
  profileXuid,
  settingsMap,
  titleGamerscoreSum,
  titlesFrom,
  titlesPath,
  unwrap,
  validClaimCode,
  validXuid,
  x360AchievementsPath,
  xboxAuthUrl,
  xboxSignature,
  xboxTitleCounts,
  XBL_APP_BASE,
  XBL_BASE,
  XBOX_PLATFORMS,
} from './xbox.js'

// Fixtures are shaped like the OpenXBL probe output, with made-up values.
const XUID = '2500000000000001'

function settings(map) {
  return Object.entries(map).map(([id, value]) => ({ id, value }))
}

function profile(map, id = XUID) {
  return { profileUsers: [{ id, hostId: id, settings: settings(map) }] }
}

const ACCOUNT = profile({
  Gamertag: 'Test Pilot',
  GameDisplayPicRaw: 'https://images-eds-ssl.xboxlive.com/image?url=abc',
  Gamerscore: '12345',
  AccountTier: 'Gold',
  RealName: 'Not Stored',
  RealNameOverride: 'Not Stored Either',
  Location: 'Nowhere',
  Bio: 'hello CP-7Q4K there',
  ModernGamertag: 'Test Pilot',
  ModernGamertagSuffix: '',
  UniqueModernGamertag: 'Test Pilot',
})

describe('constants', () => {
  it('uses OpenXBL v2 and the Xbox + PC IGDB platforms', () => {
    assert.equal(XBL_BASE, 'https://api.xbl.io/v2')
    assert.equal(XBL_APP_BASE, 'https://api.xbl.io/app')
    assert.deepEqual([...XBOX_PLATFORMS].sort((a, b) => a - b), [6, 12, 49, 169])
  })

  it('re-exports igdbSearchTerm from psn.js', () => {
    assert.equal(igdbSearchTerm('Halo™ "Infinite"'), 'Halo Infinite')
  })
})

describe('validXuid', () => {
  it('is digits only', () => {
    assert.equal(validXuid(XUID), true)
    for (const bad of ['', 'abc', '12 3', '12.3', 12345, null, '1'.repeat(21)]) assert.equal(validXuid(bad), false)
  })
})

describe('unwrap', () => {
  it('reads an envelope: its code and content', () => {
    assert.deepEqual(unwrap(200, { content: { a: 1 }, code: 200 }), { code: 200, content: { a: 1 } })
    assert.deepEqual(unwrap(200, { content: null, code: 403 }), { code: 403, content: null })
    assert.deepEqual(unwrap(200, { content: {}, code: '429' }), { code: 429, content: {} })
  })

  it('treats anything else as a plain body with the HTTP status', () => {
    const body = { titles: [] }
    assert.deepEqual(unwrap(200, body), { code: 200, content: body })
    assert.deepEqual(unwrap(404, null), { code: 404, content: null })
    assert.deepEqual(unwrap(200, [1, 2]), { code: 200, content: [1, 2] })
    assert.deepEqual(unwrap(200, { content: 'x' }), { code: 200, content: { content: 'x' } })
    assert.deepEqual(unwrap(200, { content: 'x', code: null }), { code: 200, content: { content: 'x', code: null } })
    assert.deepEqual(unwrap(200, { content: 'x', code: 'oops' }), { code: 200, content: { content: 'x', code: 'oops' } })
  })
})

describe('xboxAuthUrl', () => {
  it('points at the app sign-in with the key trimmed', () => {
    assert.equal(xboxAuthUrl(' made-up-key '), 'https://api.xbl.io/app/auth/made-up-key')
  })

  it('encodes characters that are not safe in a path', () => {
    assert.equal(xboxAuthUrl('a/b?c d#e'), 'https://api.xbl.io/app/auth/a%2Fb%3Fc%20d%23e')
  })

  it('is null for an empty, blank or non-string key', () => {
    for (const bad of ['', '   ', '\t\n', null, undefined, 42, {}, []]) assert.equal(xboxAuthUrl(bad), null, JSON.stringify(bad))
  })
})

describe('validClaimCode', () => {
  it('accepts 1-2048 characters with no whitespace or control characters', () => {
    for (const ok of ['a', 'abc123', 'Ab-9_x.Z~=', 'x'.repeat(2048)]) assert.equal(validClaimCode(ok), true, ok.slice(0, 20))
  })

  it('rejects empty, spaces, tabs, newlines and control characters', () => {
    for (const bad of ['', ' ', 'a b', ' abc', 'abc ', 'a\tb', 'a\nb', 'a\rb', 'a\u0000b', 'a\u001fb', 'a\u007fb', 'a\u0085b', 'a\u00a0b']) {
      assert.equal(validClaimCode(bad), false, JSON.stringify(bad))
    }
  })

  it('rejects 2049 characters and anything that is not a string', () => {
    assert.equal(validClaimCode('x'.repeat(2049)), false)
    for (const bad of [null, undefined, 42, {}, ['abc']]) assert.equal(validClaimCode(bad), false)
  })
})

describe('claimFrom', () => {
  // Shaped like POST /app/claim's answer, with made-up values.
  const CLAIM = {
    app_key: 'made-up-user-app-key',
    xuid: XUID,
    gamertag: 'Test Pilot',
    avatar: 'https://images-eds-ssl.xboxlive.com/image?url=abc',
    email: 'someone@example.invalid',
  }

  it('reads xuid, gamertag and avatar from a plain body', () => {
    assert.deepEqual(claimFrom(CLAIM), {
      xuid: XUID,
      gamertag: 'Test Pilot',
      avatarUrl: 'https://images-eds-ssl.xboxlive.com/image?url=abc',
    })
  })

  it('reads the same from an envelope after unwrap', () => {
    const { code, content } = unwrap(200, { content: CLAIM, code: 200 })
    assert.equal(code, 200)
    assert.equal(claimFrom(content).xuid, XUID)
    assert.equal(claimFrom(unwrap(200, CLAIM).content).gamertag, 'Test Pilot')
  })

  it('never carries app_key or email', () => {
    const out = claimFrom(CLAIM)
    assert.deepEqual(Object.keys(out).sort(), ['avatarUrl', 'gamertag', 'xuid'])
    const text = JSON.stringify(out)
    assert.equal(text.includes('made-up-user-app-key'), false)
    assert.equal(text.includes('example.invalid'), false)
  })

  it('is null for a missing or non-digit xuid', () => {
    for (const xuid of [undefined, null, '', 'abc', '12 3', '12.3', '1'.repeat(21), {}]) {
      assert.equal(claimFrom({ ...CLAIM, xuid }), null, JSON.stringify(xuid))
    }
    const { xuid: _drop, ...noXuid } = CLAIM
    assert.equal(claimFrom(noXuid), null)
  })

  it('accepts a whole-number xuid', () => {
    assert.equal(claimFrom({ ...CLAIM, xuid: 2500000000000001 }).xuid, XUID)
    assert.equal(claimFrom({ ...CLAIM, xuid: 1.5 }), null)
  })

  it('trims the gamertag and needs 1-64 characters', () => {
    assert.equal(claimFrom({ ...CLAIM, gamertag: '  Test Pilot  ' }).gamertag, 'Test Pilot')
    assert.equal(claimFrom({ ...CLAIM, gamertag: 'x'.repeat(64) }).gamertag.length, 64)
    for (const gamertag of ['', '   ', 'x'.repeat(65), undefined, null, 42]) {
      assert.equal(claimFrom({ ...CLAIM, gamertag }), null, JSON.stringify(gamertag))
    }
  })

  it('drops an avatar that is not https', () => {
    assert.equal(claimFrom({ ...CLAIM, avatar: 'http://images.example.invalid/a.png' }).avatarUrl, null)
    for (const avatar of [undefined, null, '', 42]) assert.equal(claimFrom({ ...CLAIM, avatar }).avatarUrl, null)
  })

  it('is null for a body that is not an object', () => {
    for (const bad of [null, undefined, 'x', 42, [], [CLAIM]]) assert.equal(claimFrom(bad), null)
  })
})

describe('settingsMap', () => {
  it('returns only the settings this app reads', () => {
    assert.deepEqual(settingsMap(ACCOUNT), {
      Gamertag: 'Test Pilot',
      GameDisplayPicRaw: 'https://images-eds-ssl.xboxlive.com/image?url=abc',
      Gamerscore: '12345',
      Bio: 'hello CP-7Q4K there',
      ModernGamertag: 'Test Pilot',
      UniqueModernGamertag: 'Test Pilot',
    })
  })

  it('never carries RealName, RealNameOverride or Location', () => {
    const map = settingsMap(ACCOUNT)
    for (const id of ['RealName', 'RealNameOverride', 'Location']) assert.equal(id in map, false, id)
  })

  it('keeps an empty bio as an empty string and survives junk', () => {
    assert.equal(settingsMap(profile({ Bio: '' })).Bio, '')
    for (const junk of [null, undefined, {}, { profileUsers: [] }, { profileUsers: [{}] }, { profileUsers: [{ settings: 'x' }] }]) {
      assert.deepEqual(settingsMap(junk), {})
    }
  })
})

describe('profileXuid', () => {
  it('is the first profile id when it is digits', () => {
    assert.equal(profileXuid(ACCOUNT), XUID)
    assert.equal(profileXuid(profile({}, 'x')), null)
    assert.equal(profileXuid(null), null)
  })
})

function titleListEntry(over = {}) {
  return {
    titleId: '1000000001',
    name: 'Modern Game',
    devices: ['PC', 'XboxOne', 'XboxSeries'],
    mediaItemType: 'Application',
    titleHistory: { lastTimePlayed: '2026-03-02T10:00:00.1230000Z' },
    achievement: { currentAchievements: 5, totalAchievements: 20, currentGamerscore: 120, totalGamerscore: 1000 },
    ...over,
  }
}

describe('titlesFrom', () => {
  it('reads titleId, name, last played, gamerscore and achievement counts', () => {
    const [t] = titlesFrom({ titles: [titleListEntry()] })
    assert.deepEqual(t, {
      id: '1000000001',
      name: 'Modern Game',
      lastPlayedAt: '2026-03-02T10:00:00.123Z',
      currentGamerscore: 120,
      totalGamerscore: 1000,
      currentAchievements: 5,
      totalAchievements: 20,
      legacy: false,
    })
  })

  it('keeps mediaItemType Application titles with gamerscore (real games)', () => {
    assert.equal(titlesFrom({ titles: [titleListEntry({ mediaItemType: 'Application' })] }).length, 1)
  })

  it('skips titles whose totalGamerscore is 0 (no achievements)', () => {
    const none = titleListEntry({
      titleId: '1000000002',
      achievement: { currentAchievements: 0, totalAchievements: 0, currentGamerscore: 0, totalGamerscore: 0 },
    })
    const noAchievementBlock = titleListEntry({ titleId: '1000000003', achievement: undefined })
    assert.deepEqual(titlesFrom({ titles: [none, noAchievementBlock] }), [])
  })

  it('includes Xbox 360 titles and marks them legacy', () => {
    const only360 = titleListEntry({ titleId: '1000000001', name: 'Old Game', devices: ['Xbox360'], mediaItemType: 'Xbox360Game' })
    const arcade = titleListEntry({ titleId: '1000000002', name: 'Arcade Game', devices: ['Xbox360', 'XboxOne'], mediaItemType: 'XboxArcadeGame' })
    const devices360 = titleListEntry({ titleId: '1000000003', name: 'Odd Game', devices: ['Xbox360'], mediaItemType: 'Application' })
    const backCompat = titleListEntry({ titleId: '1000000004', name: 'Back Compat', devices: ['Xbox360', 'XboxOne', 'XboxSeries'], mediaItemType: 'Application' })
    const out = titlesFrom({ titles: [only360, arcade, devices360, backCompat] })
    assert.deepEqual(out.map((t) => [t.id, t.legacy]), [
      ['1000000001', true],
      ['1000000002', true],
      ['1000000003', true],
      ['1000000004', false],
    ])
  })

  it('nulls a missing or year-1 last played date', () => {
    const noDate = titleListEntry({ titleId: '1000000004', titleHistory: undefined })
    const year1 = titleListEntry({ titleId: '1000000005', titleHistory: { lastTimePlayed: '0001-01-01T00:00:00.0000000Z' } })
    assert.deepEqual(titlesFrom({ titles: [noDate, year1] }).map((t) => t.lastPlayedAt), [null, null])
  })

  it('skips bad ids, nameless titles and duplicates; survives junk', () => {
    const out = titlesFrom({
      titles: [
        titleListEntry({ titleId: 'abc' }),
        titleListEntry({ titleId: '1000000006', name: '  ' }),
        titleListEntry({ titleId: '1000000007' }),
        titleListEntry({ titleId: '1000000007' }),
        null,
      ],
    })
    assert.deepEqual(out.map((t) => t.id), ['1000000007'])
    for (const junk of [null, undefined, {}, 'x', 5]) assert.deepEqual(titlesFrom(junk), [])
  })

  it('accepts a bare array too', () => {
    assert.equal(titlesFrom([titleListEntry()]).length, 1)
  })
})

describe('xboxSignature / changedXboxTitles', () => {
  const a = { id: '1', lastPlayedAt: '2026-03-01T00:00:00.000Z', currentGamerscore: 10 }
  const b = { id: '2', lastPlayedAt: '2026-03-05T00:00:00.000Z', currentGamerscore: 20 }
  const c = { id: '3', lastPlayedAt: null, currentGamerscore: 0 }

  it('is last played + current gamerscore', () => {
    assert.equal(xboxSignature(a), '2026-03-01T00:00:00.000Z|10')
    assert.equal(xboxSignature(c), '|0')
  })

  it('lists every title when nothing was seen, most recently played first', () => {
    assert.deepEqual(changedXboxTitles([a, c, b], {}), ['2', '1', '3'])
    assert.deepEqual(changedXboxTitles([a, c, b], null), ['2', '1', '3'])
  })

  it('lists only titles whose signature changed', () => {
    const seen = { 1: xboxSignature(a), 2: '2026-03-04T00:00:00.000Z|20', 3: xboxSignature(c) }
    assert.deepEqual(changedXboxTitles([a, b, c], seen), ['2'])
    assert.deepEqual(changedXboxTitles([a, b, c], { 1: xboxSignature(a), 2: xboxSignature(b), 3: xboxSignature(c) }), [])
  })

  it('notices a gamerscore change with the same last played date', () => {
    assert.deepEqual(changedXboxTitles([{ ...a, currentGamerscore: 25 }], { 1: xboxSignature(a) }), ['1'])
  })

  it('breaks ties by id', () => {
    const x = { id: '9', lastPlayedAt: null, currentGamerscore: 1 }
    const y = { id: '4', lastPlayedAt: null, currentGamerscore: 1 }
    assert.deepEqual(changedXboxTitles([x, y], {}), ['4', '9'])
  })
})

function modernAchievement(over = {}) {
  return {
    id: '1',
    serviceConfigId: '00000000-0000-0000-0000-000000000000',
    name: 'First Win',
    progressState: 'Achieved',
    progression: { requirements: [], timeUnlocked: '2024-05-11T14:07:33.4120000Z' },
    mediaAssets: [{ name: 'icon', type: 'Icon', url: 'https://images-eds-ssl.xboxlive.com/image?url=x' }],
    isSecret: true,
    description: 'Win a match',
    rewards: [{ name: null, description: null, value: '10', type: 'Gamerscore', valueType: 'Int' }],
    rarity: { currentCategory: 'Common', currentPercentage: '41.25' },
    ...over,
  }
}

describe('achievementsFrom (modern)', () => {
  const body = {
    achievements: [
      modernAchievement(),
      modernAchievement({
        id: '2',
        name: 'Not Yet',
        progressState: 'NotStarted',
        progression: { requirements: [], timeUnlocked: '0001-01-01T00:00:00.0000000Z' },
        description: '  ',
        rarity: { currentCategory: 'Rare', currentPercentage: '3.1' },
        rewards: [{ type: 'Gamerscore', value: '25' }],
      }),
    ],
    pagingInfo: { continuationToken: null, totalRecords: 2 },
  }

  it('reads the fields the probe showed', () => {
    const [done, locked] = achievementsFrom(body, false)
    assert.deepEqual(done, {
      achievementId: '1',
      name: 'First Win',
      description: 'Win a match',
      iconUrl: 'https://images-eds-ssl.xboxlive.com/image?url=x',
      percent: 41.25,
      unlocked: true,
      unlockedAt: '2024-05-11T14:07:33.412Z',
      gamerscore: 10,
    })
    assert.equal(locked.unlocked, false)
    assert.equal(locked.unlockedAt, null)
    assert.equal(locked.description, null)
    assert.equal(locked.percent, 3.1)
    assert.equal(locked.gamerscore, 25)
  })

  it('turns the Gamerscore reward string into an integer', () => {
    const [a, b, c] = achievementsFrom({
      achievements: [
        modernAchievement({ id: '1', rewards: [{ type: 'Gamerscore', value: '10' }] }),
        modernAchievement({ id: '2', rewards: [{ type: 'Gamerscore', value: '250' }] }),
        modernAchievement({ id: '3', rewards: [{ type: 'Gamerscore', value: 'lots' }] }),
      ],
    }, false)
    assert.equal(a.gamerscore, 10)
    assert.equal(b.gamerscore, 250)
    assert.equal(c.gamerscore, null)
    assert.equal(Number.isInteger(a.gamerscore), true)
  })

  it('turns a year-1 unlock date into null', () => {
    const [a] = achievementsFrom({ achievements: [modernAchievement({ progression: { timeUnlocked: '0001-01-01T00:00:00.0000000Z' } })] }, false)
    assert.equal(a.unlocked, true)
    assert.equal(a.unlockedAt, null)
  })

  it('nulls a missing date, a pre-2005 date and bad numbers', () => {
    const [a, b, c] = achievementsFrom({
      achievements: [
        modernAchievement({ id: '3', progression: {} }),
        modernAchievement({ id: '4', progression: { timeUnlocked: '1999-05-05T00:00:00Z' } }),
        modernAchievement({ id: '5', rarity: { currentPercentage: 'n/a' }, rewards: [{ type: 'Other', value: '5' }] }),
      ],
    }, false)
    assert.equal(a.unlockedAt, null)
    assert.equal(b.unlockedAt, null)
    assert.equal(c.percent, null)
    assert.equal(c.gamerscore, null)
  })

  it('keeps only https icons of type Icon', () => {
    const [a, b, c] = achievementsFrom({
      achievements: [
        modernAchievement({ id: '6', mediaAssets: [{ type: 'Icon', url: 'http://x/y.png' }] }),
        modernAchievement({ id: '7', mediaAssets: [{ type: 'Banner', url: 'https://x/y.png' }] }),
        modernAchievement({ id: '8', mediaAssets: undefined }),
      ],
    }, false)
    assert.deepEqual([a.iconUrl, b.iconUrl, c.iconUrl], [null, null, null])
  })

  it('rejects percentages outside 0-100, skips nameless and duplicate ids, survives junk', () => {
    const out = achievementsFrom({
      achievements: [
        modernAchievement({ id: '9', rarity: { currentPercentage: '140' } }),
        modernAchievement({ id: '10', name: '' }),
        modernAchievement({ id: '9' }),
        null,
      ],
    }, false)
    assert.equal(out.length, 1)
    assert.equal(out[0].percent, null)
    for (const junk of [null, undefined, {}, 'x']) assert.deepEqual(achievementsFrom(junk, false), [])
  })
})

describe('achievementsFrom (legacy)', () => {
  const body = [
    {
      id: '30',
      titleId: '1000000001',
      name: 'Old Win',
      unlocked: true,
      isSecret: false,
      gamerscore: '15',
      imageId: '30',
      description: 'You did it',
      lockedDescription: 'Do it',
      timeUnlocked: '2013-03-14T09:12:05.2500000Z',
      rarity: { currentCategory: 'Common', currentPercentage: '8.5' },
    },
    {
      id: '31',
      name: 'Fake Date',
      unlocked: false,
      gamerscore: '20',
      imageId: '31',
      timeUnlocked: '2009-01-01T00:00:00.0000000Z',
      rarity: { currentPercentage: '2' },
    },
    {
      id: '32',
      name: 'Placeholder',
      unlocked: true,
      gamerscore: '5',
      timeUnlocked: '0001-01-01T00:00:00.0000000Z',
    },
  ]

  it('reads the 360 shape and never builds an icon url from imageId', () => {
    const [a, b, c] = achievementsFrom(body, true)
    assert.deepEqual(a, {
      achievementId: '30',
      name: 'Old Win',
      description: 'You did it',
      iconUrl: null,
      percent: 8.5,
      unlocked: true,
      unlockedAt: '2013-03-14T09:12:05.250Z',
      gamerscore: 15,
    })
    assert.equal(b.iconUrl, null)
    assert.equal(c.iconUrl, null)
  })

  it('unlocked is the boolean; a fake date on a locked item is null', () => {
    const [, b, c] = achievementsFrom(body, true)
    assert.equal(b.unlocked, false)
    assert.equal(b.unlockedAt, null)
    assert.equal(c.unlocked, true)
    assert.equal(c.unlockedAt, null)
  })

  it('reads gamerscore when it is a number', () => {
    const [a] = achievementsFrom([{ id: '1', name: 'X', unlocked: true, gamerscore: 25, timeUnlocked: '2013-03-14T09:12:05Z' }], true)
    assert.equal(a.gamerscore, 25)
    assert.equal(Number.isInteger(a.gamerscore), true)
  })

  it('does not treat the string "true" as unlocked, and reads { achievements: [...] } too', () => {
    const [a] = achievementsFrom({ achievements: [{ id: '1', name: 'X', unlocked: 'true', gamerscore: 5 }] }, true)
    assert.equal(a.unlocked, false)
    assert.equal(achievementsFrom({ achievements: body }, true).length, 3)
  })
})

describe('minutesFrom', () => {
  const stat = (titleid, value, name = 'MinutesPlayed') => ({
    groupproperties: {},
    xuid: XUID,
    scid: '00000000-0000-0000-0000-000000000000',
    titleid,
    name,
    type: 'Integer',
    value,
    properties: {},
  })

  it('maps titleId -> whole minutes from statlistscollection', () => {
    const map = minutesFrom({
      groups: [],
      statlistscollection: [{ arrangebyfield: 'xuid', arrangebyfieldid: XUID, stats: [stat('1000000001', '1830'), stat('1000000002', '61.4')] }],
    })
    assert.deepEqual([...map], [['1000000001', 1830], ['1000000002', 61]])
  })

  it('reads the lowercase titleid key (and skips a non-numeric value)', () => {
    const map = minutesFrom({
      statlistscollection: [{ stats: [{ name: 'MinutesPlayed', titleid: '1000000001', value: '90' }, { name: 'MinutesPlayed', titleid: '1000000002', value: 'n/a' }] }],
    })
    assert.deepEqual([...map], [['1000000001', 90]])
  })

  it('ignores other stat names, bad values and bad ids', () => {
    const map = minutesFrom({
      statlistscollection: [{ stats: [stat('1000000001', '5', 'Other'), stat('x', '5'), stat('1000000003', 'lots'), stat('1000000004', '-3'), stat('1000000005', '0')] }],
    })
    assert.deepEqual([...map], [['1000000005', 0]])
  })

  it('also reads a collection inside groups[]', () => {
    const map = minutesFrom({ groups: [{ name: 'Hero', titleid: '1000000001', statlistscollection: [{ stats: [stat('1000000001', '7')] }] }] })
    assert.equal(map.get('1000000001'), 7)
  })

  it('is an empty Map for an unknown shape', () => {
    for (const junk of [null, undefined, {}, 'x', { statlistscollection: 'x' }, { statlistscollection: [{}] }]) {
      const map = minutesFrom(junk)
      assert.equal(map instanceof Map, true)
      assert.equal(map.size, 0)
    }
  })
})

describe('pickIgdbForXbox', () => {
  const game = (id, name, platforms, alt = []) => ({ id, name, platforms, alternative_names: alt.map((n) => ({ name: n })) })

  it('picks the one game with an exact normalized name on an Xbox or PC platform', () => {
    assert.equal(pickIgdbForXbox('Modern Game™', [game(7, 'Modern Game', [49])]), 7)
    assert.equal(pickIgdbForXbox('Modern Game', [game(7, 'Modern Game', [6])]), 7)
    assert.equal(pickIgdbForXbox('Modern Game', [game(7, 'Modern Game', [{ id: 169 }])]), 7)
    assert.equal(pickIgdbForXbox('Old Game', [game(8, 'Old Game', [12])]), 8)
  })

  it('matches an alternative name', () => {
    assert.equal(pickIgdbForXbox('Alt Title', [game(9, 'Real Title', [49], ['Alt Title'])]), 9)
  })

  it('ignores games that are not on an Xbox or PC platform (PlayStation only)', () => {
    assert.equal(pickIgdbForXbox('Modern Game', [game(7, 'Modern Game', [48, 167])]), null)
  })

  it('is null for none or for more than one match', () => {
    assert.equal(pickIgdbForXbox('Modern Game', []), null)
    assert.equal(pickIgdbForXbox('Modern Game', [game(1, 'Other Game', [49])]), null)
    assert.equal(pickIgdbForXbox('Modern Game', [game(1, 'Modern Game', [49]), game(2, 'Modern Game', [6])]), null)
    assert.equal(pickIgdbForXbox('', [game(1, 'Modern Game', [49])]), null)
    assert.equal(pickIgdbForXbox('Modern Game', null), null)
  })

  it('counts the same game once', () => {
    assert.equal(pickIgdbForXbox('Modern Game', [game(1, 'Modern Game', [49]), game(1, 'Modern Game', [6])]), 1)
  })
})

describe('request paths', () => {
  it('builds account, title list and per-title paths for digit ids only', () => {
    assert.equal(accountPath(XUID), `/account/${XUID}`)
    assert.equal(titlesPath(XUID), `/achievements/player/${XUID}`)
    assert.equal(modernAchievementsPath(XUID, '1000000001'), `/achievements/player/${XUID}/1000000001`)
    assert.equal(legacyAchievementsPath(XUID, '1000000001'), `/achievements/player/${XUID}/title/1000000001`)
    assert.equal(x360AchievementsPath(XUID, '1000000001'), `/achievements/x360/${XUID}/title/1000000001`)
    for (const fn of [accountPath, titlesPath]) assert.equal(fn('../x'), null)
    for (const fn of [modernAchievementsPath, legacyAchievementsPath, x360AchievementsPath]) {
      assert.equal(fn(XUID, '1/../x'), null)
      assert.equal(fn('x', '1'), null)
    }
  })

  it('builds the stats request: one MinutesPlayed entry per title, at most 25', () => {
    const req = playtimeRequest(XUID, ['1000000001', '1000000002', 'bad'])
    assert.deepEqual(req, {
      method: 'POST',
      path: '/player/stats',
      body: {
        xuids: [XUID],
        stats: [
          { name: 'MinutesPlayed', titleId: '1000000001' },
          { name: 'MinutesPlayed', titleId: '1000000002' },
        ],
      },
    })
    const many = Array.from({ length: 150 }, (_, i) => String(1000 + i))
    assert.equal(playtimeRequest(XUID, many).body.stats.length, 25)
    assert.equal(playtimeRequest(XUID, []), null)
    assert.equal(playtimeRequest('x', ['1']), null)
  })
})

describe('playtimeBatches', () => {
  const ids = (n) => Array.from({ length: n }, (_, i) => String(1000 + i))

  it('is 25 per POST and at most 4 POSTs', () => {
    assert.equal(PLAYTIME_POST_TITLES, 25)
    assert.equal(PLAYTIME_POSTS_MAX, 4)
    assert.deepEqual(playtimeBatches(ids(60)).map((b) => b.length), [25, 25, 10])
    assert.deepEqual(playtimeBatches(ids(100)).map((b) => b.length), [25, 25, 25, 25])
    assert.deepEqual(playtimeBatches(ids(300)).map((b) => b.length), [25, 25, 25, 25])
  })

  it('keeps the first (most recent) ids when it has to drop some', () => {
    const batches = playtimeBatches(ids(300))
    assert.equal(batches[0][0], '1000')
    assert.equal(batches[3][24], '1099')
  })

  it('is empty for no valid ids and skips invalid ones', () => {
    assert.deepEqual(playtimeBatches([]), [])
    assert.deepEqual(playtimeBatches(null), [])
    assert.deepEqual(playtimeBatches(['x', '1000', '']), [['1000']])
  })
})

describe('accountDue', () => {
  const now = Date.parse('2026-12-06T12:00:00Z')

  it('is due when accountAt is missing or not a date', () => {
    for (const v of [undefined, null, '', 'nope', 42, {}]) assert.equal(accountDue(v, now), true)
  })

  it('is not due inside 7 days, due from 7 days on', () => {
    assert.equal(accountDue(new Date(now - 60 * 1000).toISOString(), now), false)
    assert.equal(accountDue(new Date(now - ACCOUNT_REFRESH_MS + 1000).toISOString(), now), false)
    assert.equal(accountDue(new Date(now - ACCOUNT_REFRESH_MS).toISOString(), now), true)
    assert.equal(accountDue(new Date(now - 8 * 24 * 3600 * 1000).toISOString(), now), true)
  })

  it('treats a date in the future as due', () => {
    assert.equal(accountDue(new Date(now + 3600 * 1000).toISOString(), now), true)
  })
})

describe('Gamerscore delta', () => {
  const titles = (...scores) => scores.map((currentGamerscore, i) => ({ id: String(1000 + i), currentGamerscore }))

  it('sums currentGamerscore over the titles', () => {
    assert.equal(titleGamerscoreSum(titles(100, 250, 0)), 350)
    assert.equal(titleGamerscoreSum([]), 0)
    assert.equal(titleGamerscoreSum(null), 0)
  })

  it('is the account Gamerscore plus the title list growth', () => {
    // Account said 12345 when the titles summed to 12000.
    assert.equal(gamerscoreFromDelta(12345, 12000, titles(12000)), 12345)
    assert.equal(gamerscoreFromDelta(12345, 12000, titles(7000, 5075)), 12420)
    assert.equal(gamerscoreFromDelta('12345', '12000', titles(12100)), 12445)
  })

  it('keeps what the account counts beyond the titles (the 345 here)', () => {
    assert.equal(gamerscoreFromDelta(12345, 12000, titles(12010)), 12355)
  })

  it('never goes below 0 and survives a shrinking list', () => {
    assert.equal(gamerscoreFromDelta(100, 5000, titles(1000)), 0)
    assert.equal(gamerscoreFromDelta(12345, 12000, titles(11000)), 11345)
  })

  it('is null when the stored baseline is missing or unusable', () => {
    for (const [a, b] of [[undefined, 1], [1, undefined], ['x', 1], [1, null], [-5, 1], [1, -5]]) {
      assert.equal(gamerscoreFromDelta(a, b, titles(10)), null)
    }
  })
})

describe('what one refresh pass costs', () => {
  // Mirrors platform-sync: 1 (title list) + 1 if the account is due + the
  // playtime POSTs for changed modern titles.
  const now = Date.parse('2026-12-06T12:00:00Z')
  const list = [
    { id: '1', lastPlayedAt: '2026-03-01T00:00:00.000Z', currentGamerscore: 10, legacy: false },
    { id: '2', lastPlayedAt: '2026-03-05T00:00:00.000Z', currentGamerscore: 20, legacy: true },
  ]
  const seenAll = { 1: xboxSignature(list[0]), 2: xboxSignature(list[1]) }
  const cost = (titles, seen, accountAt) => {
    const changed = changedXboxTitles(titles, seen)
    const modern = changed.filter((id) => !titles.find((t) => t.id === id).legacy)
    return 1 + (accountDue(accountAt, now) ? 1 : 0) + playtimeBatches(modern).length
  }
  const fresh = new Date(now - 24 * 3600 * 1000).toISOString()

  it('is exactly 1 call when nothing changed and the account is not due', () => {
    assert.equal(cost(list, seenAll, fresh), 1)
  })

  it('is 2 when the account is due (never read, or older than 7 days)', () => {
    assert.equal(cost(list, seenAll, undefined), 2)
    assert.equal(cost(list, seenAll, new Date(now - 8 * 24 * 3600 * 1000).toISOString()), 2)
  })

  it('adds one playtime POST per 25 changed modern titles, none for legacy-only changes', () => {
    assert.equal(cost(list, { ...seenAll, 2: 'old' }, fresh), 1)
    assert.equal(cost(list, { ...seenAll, 1: 'old' }, fresh), 2)
    const many = Array.from({ length: 60 }, (_, i) => ({ id: String(100 + i), lastPlayedAt: null, currentGamerscore: i, legacy: false }))
    assert.equal(cost(many, {}, fresh), 1 + 3)
  })
})

describe('xboxTitleCounts', () => {
  const rows = (n, unlocked) => Array.from({ length: n }, (_, i) => ({ achievementId: String(i), unlocked: i < unlocked }))

  it('a modern title (list total 0) takes its total from the rows: 28 of 43', () => {
    assert.deepEqual(xboxTitleCounts(rows(43, 28), 0, 0), { unlocked: 28, total: 43 })
    assert.deepEqual(xboxTitleCounts(rows(43, 28), 6, 0), { unlocked: 28, total: 43 })
  })

  it('a legacy title whose list total is right keeps it', () => {
    assert.deepEqual(xboxTitleCounts(rows(12, 5), 5, 12), { unlocked: 5, total: 12 })
    // the list knows of more achievements than the read returned
    assert.deepEqual(xboxTitleCounts(rows(10, 5), 5, 12), { unlocked: 5, total: 12 })
  })

  it('an empty read keeps the list numbers and never invents a total', () => {
    assert.deepEqual(xboxTitleCounts([], 6, 0), { unlocked: 6, total: 0 })
    assert.deepEqual(xboxTitleCounts([], 6, 20), { unlocked: 6, total: 20 })
    assert.deepEqual(xboxTitleCounts([], 0, 0), { unlocked: 0, total: 0 })
    assert.deepEqual(xboxTitleCounts(null, 3, 0), { unlocked: 3, total: 0 })
  })

  it('bad input gives whole, non-negative numbers', () => {
    assert.deepEqual(xboxTitleCounts(null, null, null), { unlocked: 0, total: 0 })
    assert.deepEqual(xboxTitleCounts('rows', 'x', undefined), { unlocked: 0, total: 0 })
    assert.deepEqual(xboxTitleCounts([], '7', '9'), { unlocked: 7, total: 9 })
    assert.deepEqual(xboxTitleCounts([], -4, -1), { unlocked: 0, total: 0 })
    assert.deepEqual(xboxTitleCounts([], 2.9, 5.7), { unlocked: 2, total: 5 })
    assert.deepEqual(xboxTitleCounts(rows(4, 1), 'a', 'b'), { unlocked: 1, total: 4 })
  })

  it('unlocked is never above a known total', () => {
    assert.deepEqual(xboxTitleCounts([], 50, 20), { unlocked: 20, total: 20 })
    assert.deepEqual(xboxTitleCounts(rows(5, 5), 99, 3), { unlocked: 5, total: 5 })
    for (const [n, u, lu, lt] of [[0, 0, 9, 4], [3, 3, 0, 0], [8, 2, 100, 1], [1, 1, 1, 1]]) {
      const c = xboxTitleCounts(rows(n, u), lu, lt)
      assert.ok(Number.isInteger(c.unlocked) && Number.isInteger(c.total) && c.unlocked >= 0 && c.total >= 0)
      if (c.total > 0) assert.ok(c.unlocked <= c.total)
    }
  })
})
