import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  aboutMeHasCode,
  accountIdFromSearch,
  changedTitles,
  gradeFromType,
  igdbSearchTerm,
  isLinkCode,
  isPrivacyError,
  newLinkCode,
  normalizeTitle,
  pickAvatar,
  pickIgdbByName,
  profileRequest,
  rateToPercent,
  serviceNameFor,
  titleTrophiesRequest,
  trophyTotals,
  universalSearchRequest,
  userTitlesRequest,
  userTrophiesEarnedRequest,
  validOnlineId,
} from './psn.js'

describe('newLinkCode', () => {
  it('is CP- plus 4 characters from the unambiguous alphabet', () => {
    for (let i = 0; i < 200; i++) {
      const code = newLinkCode()
      assert.match(code, /^CP-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/)
      assert.equal(isLinkCode(code), true)
    }
  })

  it('never uses I, O, 0 or 1', () => {
    for (let i = 0; i < 200; i++) assert.doesNotMatch(newLinkCode().slice(3), /[IO01]/)
  })

  it('varies', () => {
    const codes = new Set(Array.from({ length: 50 }, () => newLinkCode()))
    assert.ok(codes.size > 40)
  })
})

describe('validOnlineId', () => {
  it('accepts 3-16 letters, digits, - and _ starting with a letter', () => {
    for (const id of ['abc', 'Hakoom', 'Ry_Deida-99', 'a234567890123456']) assert.equal(validOnlineId(id), true, id)
  })

  it('rejects the wrong length, a non-letter start and other characters', () => {
    for (const id of ['ab', 'a2345678901234567', '1abc', '_abc', '-abc', 'ab c', 'abc!', 'abc.def', 'ábc', '', null, 123]) {
      assert.equal(validOnlineId(id), false, String(id))
    }
  })
})

describe('aboutMeHasCode', () => {
  it('finds the code as a whole token, any case', () => {
    assert.equal(aboutMeHasCode('CP-7Q4K', 'CP-7Q4K'), true)
    assert.equal(aboutMeHasCode('linking checkpoint: cp-7q4k thanks', 'CP-7Q4K'), true)
    assert.equal(aboutMeHasCode('Hi!\nCP-7Q4K.', 'CP-7Q4K'), true)
    assert.equal(aboutMeHasCode('(CP-7Q4K)', 'cp-7q4k'), true)
  })

  it('rejects look-alike codes', () => {
    assert.equal(aboutMeHasCode('CP-7Q4KX', 'CP-7Q4K'), false)
    assert.equal(aboutMeHasCode('XCP-7Q4K', 'CP-7Q4K'), false)
    assert.equal(aboutMeHasCode('CP-7Q4K_', 'CP-7Q4K'), false)
    assert.equal(aboutMeHasCode('CP-7Q4K-2', 'CP-7Q4K'), false)
    assert.equal(aboutMeHasCode('CP-7Q4', 'CP-7Q4K'), false)
    assert.equal(aboutMeHasCode('CP 7Q4K', 'CP-7Q4K'), false)
  })

  it('finds a later whole occurrence after a look-alike', () => {
    assert.equal(aboutMeHasCode('CP-7Q4KX and CP-7Q4K', 'CP-7Q4K'), true)
  })

  it('rejects empty input and malformed codes', () => {
    assert.equal(aboutMeHasCode('', 'CP-7Q4K'), false)
    assert.equal(aboutMeHasCode(null, 'CP-7Q4K'), false)
    assert.equal(aboutMeHasCode('anything', ''), false)
    assert.equal(aboutMeHasCode('CP-', 'CP-'), false)
    assert.equal(aboutMeHasCode('CP-ABCDE', 'CP-ABCDE'), false)
  })
})

describe('trophyTotals', () => {
  it('sums bronze/silver/gold/platinum', () => {
    assert.deepEqual(
      trophyTotals({ bronze: 40, silver: 10, gold: 3, platinum: 1 }, { bronze: 12, silver: 2, gold: 0, platinum: 0 }),
      { total: 54, unlocked: 14 },
    )
  })

  it('treats missing or bad counts as 0', () => {
    assert.deepEqual(trophyTotals(null, undefined), { total: 0, unlocked: 0 })
    assert.deepEqual(trophyTotals({ bronze: 'x', silver: -2, gold: 1 }, { bronze: 1, other: 9 }), { total: 1, unlocked: 1 })
  })
})

describe('gradeFromType', () => {
  it('maps the four grades', () => {
    for (const g of ['bronze', 'silver', 'gold', 'platinum']) assert.equal(gradeFromType(g), g)
    assert.equal(gradeFromType('Gold'), 'gold')
  })

  it('is null for anything else', () => {
    for (const t of ['', 'diamond', null, undefined, 3]) assert.equal(gradeFromType(t), null)
  })
})

describe('rateToPercent', () => {
  it('parses a 0-100 rate', () => {
    assert.equal(rateToPercent('12.3'), 12.3)
    assert.equal(rateToPercent('0.1'), 0.1)
    assert.equal(rateToPercent('100.0'), 100)
    assert.equal(rateToPercent('0'), 0)
    assert.equal(rateToPercent(55.555), 55.56)
  })

  it('is null outside 0-100 or unparseable', () => {
    for (const r of ['100.1', '-1', 'abc', '', '  ', null, undefined, {}, NaN]) assert.equal(rateToPercent(r), null, String(r))
  })
})

describe('normalizeTitle', () => {
  it('lowercases, drops trademark marks and collapses punctuation', () => {
    assert.equal(normalizeTitle('ELDEN RING(TM)'), 'elden ring')
    assert.equal(normalizeTitle('ELDEN RING™'), 'elden ring')
    assert.equal(normalizeTitle("Marvel's Spider-Man 2"), 'marvel s spider man 2')
    assert.equal(normalizeTitle('Marvel’s Spider-Man® 2'), 'marvel s spider man 2')
    assert.equal(normalizeTitle('Game (R) Name (C)'), 'game name')
    assert.equal(normalizeTitle('  A:  B -- C  '), 'a b c')
  })

  it('drops the words "trophies" and "trophy set"', () => {
    assert.equal(normalizeTitle('Astro Bot Trophies'), 'astro bot')
    assert.equal(normalizeTitle('God of War Trophy Set'), 'god of war')
    assert.equal(normalizeTitle('Trophyville'), 'trophyville')
  })

  it('is empty for non-strings', () => {
    assert.equal(normalizeTitle(null), '')
    assert.equal(normalizeTitle(undefined), '')
  })
})

describe('igdbSearchTerm', () => {
  it('strips marks, quotes and backslashes but keeps the name', () => {
    assert.equal(igdbSearchTerm('ELDEN RING(TM)'), 'ELDEN RING')
    assert.equal(igdbSearchTerm('Say "Hi"\\'), 'Say Hi')
    assert.equal(igdbSearchTerm("Marvel's Spider-Man 2"), "Marvel's Spider-Man 2")
  })
})

describe('pickIgdbByName', () => {
  const spiderMan2 = { id: 119388, name: "Marvel's Spider-Man 2", platforms: [167] }
  const eldenRing = { id: 119133, name: 'Elden Ring', platforms: [6, 48, 49, 167, 169] }

  it('matches on name with a PlayStation platform', () => {
    assert.equal(pickIgdbByName("Marvel's Spider-Man 2", [spiderMan2, { id: 1, name: "Marvel's Spider-Man", platforms: [48] }]), 119388)
    assert.equal(pickIgdbByName('ELDEN RING(TM)', [eldenRing]), 119133)
  })

  it('matches on an alternative name', () => {
    const game = { id: 7, name: 'Biohazard 4', alternative_names: [{ name: 'Resident Evil 4' }], platforms: [48] }
    assert.equal(pickIgdbByName('Resident Evil 4 Trophies', [game]), 7)
  })

  it('accepts expanded platform objects', () => {
    assert.equal(pickIgdbByName('Elden Ring', [{ ...eldenRing, platforms: [{ id: 167 }] }]), 119133)
  })

  it('ignores games without a PlayStation platform', () => {
    assert.equal(pickIgdbByName('Elden Ring', [{ ...eldenRing, platforms: [6, 169] }]), null)
    assert.equal(pickIgdbByName('Elden Ring', [{ ...eldenRing, platforms: undefined }]), null)
  })

  it('is null for two IGDB games with the same name', () => {
    const a = { id: 10, name: 'Doom', platforms: [48] }
    const b = { id: 11, name: 'DOOM', platforms: [9] }
    assert.equal(pickIgdbByName('DOOM', [a, b]), null)
  })

  it('is null when a name and another game\'s alternative name collide', () => {
    const a = { id: 10, name: 'Doom', platforms: [48] }
    const b = { id: 11, name: 'Doom (2016)', alternative_names: [{ name: 'Doom' }], platforms: [48] }
    assert.equal(pickIgdbByName('Doom', [a, b]), null)
  })

  it('counts the same game listed twice once', () => {
    assert.equal(pickIgdbByName('Elden Ring', [eldenRing, eldenRing]), 119133)
  })

  it('is null for no match, an empty title or bad input', () => {
    assert.equal(pickIgdbByName('Bloodborne', [eldenRing]), null)
    assert.equal(pickIgdbByName('™', [eldenRing]), null)
    assert.equal(pickIgdbByName('Elden Ring', null), null)
    assert.equal(pickIgdbByName('Elden Ring', [{ id: 'x', name: 'Elden Ring', platforms: [167] }]), null)
  })
})

describe('changedTitles', () => {
  const titles = [
    { npCommunicationId: 'NPWR00001_00', lastUpdatedDateTime: '2026-01-01T00:00:00Z' },
    { npCommunicationId: 'NPWR00002_00', lastUpdatedDateTime: '2026-03-01T00:00:00Z' },
    { npCommunicationId: 'NPWR00003_00', lastUpdatedDateTime: '2026-02-01T00:00:00Z' },
    { npCommunicationId: '../bad', lastUpdatedDateTime: '2026-04-01T00:00:00Z' },
  ]

  it('returns every valid title newest first when nothing is seen', () => {
    assert.deepEqual(changedTitles(titles, {}), ['NPWR00002_00', 'NPWR00003_00', 'NPWR00001_00'])
  })

  it('skips titles not updated since they were seen', () => {
    const seen = {
      NPWR00001_00: '2026-01-01T00:00:00Z',
      NPWR00002_00: '2026-02-15T00:00:00Z',
      NPWR00003_00: '2026-02-01T00:00:00Z',
    }
    assert.deepEqual(changedTitles(titles, seen), ['NPWR00002_00'])
  })

  it('handles empty input', () => {
    assert.deepEqual(changedTitles(null, null), [])
  })
})

describe('serviceNameFor', () => {
  it('passes PS5 trophy2 through and defaults to trophy', () => {
    assert.equal(serviceNameFor({ npServiceName: 'trophy2', trophyTitlePlatform: 'PS5' }), 'trophy2')
    assert.equal(serviceNameFor({ npServiceName: 'trophy', trophyTitlePlatform: 'PS4' }), 'trophy')
    assert.equal(serviceNameFor({}), 'trophy')
  })
})

describe('isPrivacyError', () => {
  it('is true for 403 or "Not permitted by access control"', () => {
    assert.equal(isPrivacyError(403, null), true)
    assert.equal(isPrivacyError(200, { error: { code: 2240526, message: 'Not permitted by access control' } }), true)
  })

  it('is false otherwise', () => {
    assert.equal(isPrivacyError(200, { trophyTitles: [] }), false)
    assert.equal(isPrivacyError(404, { error: { message: 'Resource not found' } }), false)
  })
})

describe('PSN requests match psn-api 2.18.0', () => {
  it('profile2 by online ID with the library field list', () => {
    const req = profileRequest('Hakoom')
    assert.equal(req.method, 'GET')
    const url = new URL(req.url)
    assert.equal(url.origin + url.pathname, 'https://us-prof.np.community.playstation.net/userProfile/v1/users/Hakoom/profile2')
    assert.equal(
      url.searchParams.get('fields'),
      'npId,onlineId,accountId,avatarUrls,plus,aboutMe,languagesUsed,' +
        'trophySummary(@default,level,progress,earnedTrophies),' +
        'isOfficiallyVerified,personalDetail(@default,profilePictureUrls),personalDetailSharing,personalDetailSharingRequestMessageFlag,' +
        'primaryOnlineStatus,presences(@default,@titleInfo,platform,lastOnlineDate,hasBroadcastData),' +
        'requestMessageFlag,blocking,friendRelation,following,consoleAvailability',
    )
    assert.equal(profileRequest('../x'), null)
  })

  it('universal search', () => {
    assert.deepEqual(universalSearchRequest('Hakoom'), {
      method: 'POST',
      url: 'https://m.np.playstation.com/api/search/v1/universalSearch',
      body: { searchTerm: 'Hakoom', domainRequests: [{ domain: 'SocialAllAccounts' }] },
    })
  })

  it('user titles with limit then offset', () => {
    assert.equal(
      userTitlesRequest('962157895908076652', { limit: 800, offset: 0 }).url,
      'https://m.np.playstation.com/api/trophy/v1/users/962157895908076652/trophyTitles?limit=800&offset=0',
    )
    assert.equal(userTitlesRequest('me'), null)
  })

  it('title trophies and earned trophies with npServiceName', () => {
    assert.equal(
      titleTrophiesRequest('NPWR22810_00', { npServiceName: 'trophy2' }).url,
      'https://m.np.playstation.com/api/trophy/v1/npCommunicationIds/NPWR22810_00/trophyGroups/all/trophies?npServiceName=trophy2',
    )
    assert.equal(
      userTrophiesEarnedRequest('962157895908076652', 'NPWR10600_00', { npServiceName: 'trophy' }).url,
      'https://m.np.playstation.com/api/trophy/v1/users/962157895908076652/npCommunicationIds/NPWR10600_00/trophyGroups/all/trophies?npServiceName=trophy',
    )
    assert.equal(titleTrophiesRequest('NPWR/../x'), null)
    assert.equal(userTrophiesEarnedRequest('abc', 'NPWR10600_00'), null)
  })
})

describe('accountIdFromSearch', () => {
  const data = {
    domainResponses: [{
      results: [
        { socialMetadata: { onlineId: 'Hakoom2', accountId: '111' } },
        { socialMetadata: { onlineId: 'hakoom', accountId: '962157895908076652' } },
      ],
    }],
  }

  it('takes only an exact online ID match', () => {
    assert.equal(accountIdFromSearch(data, 'Hakoom'), '962157895908076652')
    assert.equal(accountIdFromSearch(data, 'Hako'), null)
    assert.equal(accountIdFromSearch(null, 'Hakoom'), null)
  })
})

describe('pickAvatar', () => {
  it('prefers the largest https avatar', () => {
    assert.equal(pickAvatar([
      { size: 's', avatarUrl: 'https://a/s.png' },
      { size: 'xl', avatarUrl: 'http://a/xl.png' },
      { size: 'l', avatarUrl: 'https://a/l.png' },
    ]), 'https://a/l.png')
    assert.equal(pickAvatar([{ size: 'xl', avatarUrl: 'http://a/xl.png' }]), null)
    assert.equal(pickAvatar(undefined), null)
  })
})
