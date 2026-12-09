import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  appsToGiveUp,
  changedApps,
  checkAuthBody,
  isValidCheckAuth,
  newNonce,
  openIdLoginUrl,
  orderPendingByFails,
  pickIgdbMatches,
  readOpenIdReturn,
  steamAchievementOutcome,
  steamErrorIsRateLimit,
  steamLevelFrom,
} from './steam.js'

const NONCE = 'abcDEF123_-xyz'
const STEAM_ID = '76561197960287930'

function validReturn(overrides = {}) {
  const params = {
    s: NONCE,
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.mode': 'id_res',
    'openid.op_endpoint': 'https://steamcommunity.com/openid/login',
    'openid.claimed_id': `https://steamcommunity.com/openid/id/${STEAM_ID}`,
    'openid.identity': `https://steamcommunity.com/openid/id/${STEAM_ID}`,
    'openid.return_to': `https://getcheckpoint.app/link/steam?s=${NONCE}`,
    'openid.response_nonce': '2026-12-05T18:00:00ZabcXYZ',
    'openid.assoc_handle': '1234567890',
    'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
    'openid.sig': 'c2lnbmF0dXJl',
    ...overrides,
  }
  for (const key of Object.keys(params)) if (params[key] === undefined) delete params[key]
  return new URLSearchParams(params).toString()
}

describe('openIdLoginUrl', () => {
  it('builds the Steam checkid_setup URL', () => {
    const url = new URL(openIdLoginUrl('test'))
    assert.equal(url.origin + url.pathname, 'https://steamcommunity.com/openid/login')
    const p = url.searchParams
    assert.equal(p.get('openid.ns'), 'http://specs.openid.net/auth/2.0')
    assert.equal(p.get('openid.mode'), 'checkid_setup')
    assert.equal(p.get('openid.return_to'), 'https://getcheckpoint.app/link/steam?s=test')
    assert.equal(p.get('openid.realm'), 'https://getcheckpoint.app')
    assert.equal(p.get('openid.identity'), 'http://specs.openid.net/auth/2.0/identifier_select')
    assert.equal(p.get('openid.claimed_id'), 'http://specs.openid.net/auth/2.0/identifier_select')
  })
})

describe('readOpenIdReturn', () => {
  it('accepts a valid return', () => {
    assert.deepEqual(readOpenIdReturn(validReturn()), { nonce: NONCE, steamId: STEAM_ID })
  })

  it('accepts a leading ?, URLSearchParams and plain objects', () => {
    const raw = validReturn()
    const expected = { nonce: NONCE, steamId: STEAM_ID }
    assert.deepEqual(readOpenIdReturn(`?${raw}`), expected)
    assert.deepEqual(readOpenIdReturn(new URLSearchParams(raw)), expected)
    assert.deepEqual(readOpenIdReturn(Object.fromEntries(new URLSearchParams(raw))), expected)
  })

  it('rejects a mode other than id_res', () => {
    assert.deepEqual(readOpenIdReturn(validReturn({ 'openid.mode': 'cancel' })), { error: 'invalid' })
    assert.deepEqual(readOpenIdReturn(validReturn({ 'openid.mode': 'check_authentication' })), { error: 'invalid' })
  })

  it('rejects a forged op_endpoint', () => {
    assert.deepEqual(
      readOpenIdReturn(validReturn({ 'openid.op_endpoint': 'https://evil.example/openid/login' })),
      { error: 'invalid' },
    )
    assert.deepEqual(
      readOpenIdReturn(validReturn({ 'openid.op_endpoint': 'http://steamcommunity.com/openid/login' })),
      { error: 'invalid' },
    )
  })

  it('rejects return_to on another host', () => {
    assert.deepEqual(
      readOpenIdReturn(validReturn({ 'openid.return_to': `https://evil.example/link/steam?s=${NONCE}` })),
      { error: 'invalid' },
    )
    assert.deepEqual(
      readOpenIdReturn(validReturn({ 'openid.return_to': `https://getcheckpoint.app.evil.example/link/steam?s=${NONCE}` })),
      { error: 'invalid' },
    )
  })

  it('rejects a return_to nonce that differs from s', () => {
    assert.deepEqual(
      readOpenIdReturn(validReturn({ 'openid.return_to': 'https://getcheckpoint.app/link/steam?s=other' })),
      { error: 'invalid' },
    )
    assert.deepEqual(readOpenIdReturn(validReturn({ s: 'other' })), { error: 'invalid' })
    assert.deepEqual(readOpenIdReturn(validReturn({ s: undefined })), { error: 'invalid' })
    assert.deepEqual(
      readOpenIdReturn(validReturn({ 'openid.return_to': `https://getcheckpoint.app/link/steam?s=${NONCE}&x=1` })),
      { error: 'invalid' },
    )
  })

  it('rejects a 16-digit or 18-digit claimed id', () => {
    const short = 'https://steamcommunity.com/openid/id/7656119796028793'
    const long = 'https://steamcommunity.com/openid/id/765611979602879301'
    assert.deepEqual(
      readOpenIdReturn(validReturn({ 'openid.claimed_id': short, 'openid.identity': short })),
      { error: 'invalid' },
    )
    assert.deepEqual(
      readOpenIdReturn(validReturn({ 'openid.claimed_id': long, 'openid.identity': long })),
      { error: 'invalid' },
    )
  })

  it('rejects a claimed id on another host or http', () => {
    const evil = `https://evil.example/openid/id/${STEAM_ID}`
    const http = `http://steamcommunity.com/openid/id/${STEAM_ID}`
    assert.deepEqual(readOpenIdReturn(validReturn({ 'openid.claimed_id': evil, 'openid.identity': evil })), { error: 'invalid' })
    assert.deepEqual(readOpenIdReturn(validReturn({ 'openid.claimed_id': http, 'openid.identity': http })), { error: 'invalid' })
  })

  it('rejects claimed_id that differs from identity', () => {
    assert.deepEqual(
      readOpenIdReturn(validReturn({ 'openid.identity': 'https://steamcommunity.com/openid/id/76561197960287931' })),
      { error: 'invalid' },
    )
  })

  it('rejects a return whose signature does not cover the fields we use', () => {
    assert.deepEqual(
      readOpenIdReturn(validReturn({ 'openid.signed': 'signed,op_endpoint,identity,return_to,response_nonce' })),
      { error: 'invalid' },
    )
    assert.deepEqual(readOpenIdReturn(validReturn({ 'openid.sig': undefined })), { error: 'invalid' })
  })

  it('rejects repeated keys', () => {
    const raw = `${validReturn()}&openid.claimed_id=${encodeURIComponent('https://steamcommunity.com/openid/id/76561197960287931')}`
    assert.deepEqual(readOpenIdReturn(raw), { error: 'invalid' })
  })

  it('rejects empty and junk input', () => {
    assert.deepEqual(readOpenIdReturn(''), { error: 'invalid' })
    assert.deepEqual(readOpenIdReturn(null), { error: 'invalid' })
    assert.deepEqual(readOpenIdReturn('a=b'), { error: 'invalid' })
  })
})

describe('checkAuthBody', () => {
  it('echoes the openid.* fields with mode check_authentication', () => {
    const body = new URLSearchParams(checkAuthBody(validReturn()))
    assert.equal(body.get('openid.mode'), 'check_authentication')
    assert.equal(body.get('openid.sig'), 'c2lnbmF0dXJl')
    assert.equal(body.get('openid.claimed_id'), `https://steamcommunity.com/openid/id/${STEAM_ID}`)
    assert.equal(body.get('openid.return_to'), `https://getcheckpoint.app/link/steam?s=${NONCE}`)
    assert.equal(body.has('s'), false)
    assert.equal(body.getAll('openid.mode').length, 1)
  })
})

describe('isValidCheckAuth', () => {
  it('is true only for an exact is_valid:true line', () => {
    assert.equal(isValidCheckAuth('ns:http://specs.openid.net/auth/2.0\nis_valid:true\n'), true)
    assert.equal(isValidCheckAuth('ns:http://specs.openid.net/auth/2.0\r\nis_valid:true\r\n'), true)
  })

  it('is false for is_valid:false and near misses', () => {
    assert.equal(isValidCheckAuth('ns:http://specs.openid.net/auth/2.0\nis_valid:false\n'), false)
    assert.equal(isValidCheckAuth('is_valid:true2'), false)
    assert.equal(isValidCheckAuth(' is_valid:true'), false)
    assert.equal(isValidCheckAuth('x is_valid:true'), false)
    assert.equal(isValidCheckAuth('<html>is_valid:true</html>'), false)
    assert.equal(isValidCheckAuth(''), false)
    assert.equal(isValidCheckAuth(null), false)
  })
})

describe('changedApps', () => {
  const games = [
    { appid: 10, playtime_forever: 120, rtime_last_played: 1000 },
    { appid: 20, playtime_forever: 0, rtime_last_played: 5000 },
    { appid: 30, playtime_forever: 5, rtime_last_played: 3000 },
    { appid: 40, playtime_forever: 60, rtime_last_played: 2000 },
    { appid: 50, playtime_forever: 1, rtime_last_played: 0 },
  ]

  it('returns played apps, newest first, when nothing is seen', () => {
    assert.deepEqual(changedApps(games, {}), [30, 40, 10, 50])
    assert.deepEqual(changedApps(games, undefined), [30, 40, 10, 50])
  })

  it('skips apps not played since they were last seen', () => {
    assert.deepEqual(changedApps(games, { 10: 1000, 30: 2999, 40: 2000, 50: 0 }), [30])
  })

  it('handles empty input', () => {
    assert.deepEqual(changedApps([], {}), [])
    assert.deepEqual(changedApps(null, {}), [])
  })
})

describe('pickIgdbMatches', () => {
  it('maps only Steam (source 1) entries whose uid is the appid', () => {
    const igdb = [
      { id: 100, external_games: [{ uid: '730', external_game_source: 1 }] },
      { id: 200, external_games: [{ uid: '570', external_game_source: 5 }] },
      { id: 300, external_games: [{ uid: '4400', external_game_source: 1 }] },
      { id: 400, external_games: [{ uid: '570', external_game_source: 1 }, { uid: '730', external_game_source: 1 }] },
    ]
    assert.deepEqual(pickIgdbMatches([730, 570, 999], igdb), { 730: 100, 570: 400 })
  })

  it('ignores missing external_games and bad ids', () => {
    assert.deepEqual(pickIgdbMatches([1], [{ id: 5 }, { id: 'x', external_games: [{ uid: '1', external_game_source: 1 }] }]), {})
    assert.deepEqual(pickIgdbMatches([], null), {})
  })
})

describe('newNonce', () => {
  it('is 32 random bytes in base64url', () => {
    const a = newNonce()
    const b = newNonce()
    assert.match(a, /^[A-Za-z0-9_-]{43}$/)
    assert.notEqual(a, b)
    assert.equal(Buffer.from(a, 'base64url').length, 32)
  })
})

describe('steamLevelFrom', () => {
  it('reads player_level as an integer >= 0', () => {
    assert.equal(steamLevelFrom({ response: { player_level: 37 } }), 37)
    assert.equal(steamLevelFrom({ response: { player_level: '37' } }), 37)
    assert.equal(steamLevelFrom({ response: { player_level: 0 } }), 0)
  })

  it('is null when missing or unusable', () => {
    assert.equal(steamLevelFrom({ response: {} }), null)
    assert.equal(steamLevelFrom({}), null)
    assert.equal(steamLevelFrom(null), null)
    assert.equal(steamLevelFrom({ response: { player_level: -1 } }), null)
    assert.equal(steamLevelFrom({ response: { player_level: 'x' } }), null)
    assert.equal(steamLevelFrom({ response: { player_level: '' } }), null)
    assert.equal(steamLevelFrom({ response: { player_level: null } }), null)
    assert.equal(steamLevelFrom({ response: { player_level: 3.5 } }), null)
  })
})

describe('steamAchievementOutcome', () => {
  const stats = (playerstats) => ({ playerstats })

  it('200 with an achievements array is ok', () => {
    assert.equal(steamAchievementOutcome(200, stats({ achievements: [{ apiname: 'A' }] })), 'ok')
    assert.equal(steamAchievementOutcome(200, stats({ achievements: [] })), 'ok')
  })

  it('200 without achievements is none', () => {
    assert.equal(steamAchievementOutcome(200, stats({ success: true })), 'none')
    assert.equal(steamAchievementOutcome(200, {}), 'none')
    assert.equal(steamAchievementOutcome(200, stats({ achievements: 'x' })), 'none')
  })

  it('400 "no stats" is none', () => {
    assert.equal(steamAchievementOutcome(400, stats({ error: 'Requested app has no stats', success: false })), 'none')
  })

  it('401/403 saying the profile is not public is private', () => {
    assert.equal(steamAchievementOutcome(403, stats({ error: 'Profile is not public', success: false })), 'private')
    assert.equal(steamAchievementOutcome(401, stats({ error: 'Profile is private' })), 'private')
  })

  it('a 403 with any other error is none, not private', () => {
    assert.equal(steamAchievementOutcome(403, stats({ error: 'Forbidden for this app' })), 'none')
    assert.equal(steamAchievementOutcome(403, stats({ error: 'Requested app has no stats' })), 'none')
    assert.equal(steamAchievementOutcome(403, {}), 'none')
  })

  it('any other 4xx is none', () => {
    assert.equal(steamAchievementOutcome(400, stats({ error: 'Something else' })), 'none')
    assert.equal(steamAchievementOutcome(404, null), 'none')
    assert.equal(steamAchievementOutcome(418, {}), 'none')
  })

  it('429, 5xx and no response are retry', () => {
    assert.equal(steamAchievementOutcome(429, null), 'retry')
    assert.equal(steamAchievementOutcome(500, null), 'retry')
    assert.equal(steamAchievementOutcome(503, stats({ error: 'Profile is not public' })), 'retry')
    assert.equal(steamAchievementOutcome(undefined, null), 'retry')
    assert.equal(steamAchievementOutcome(null, {}), 'retry')
    assert.equal(steamAchievementOutcome(0, null), 'retry')
    assert.equal(steamAchievementOutcome('abc', null), 'retry')
  })

  it('survives odd bodies', () => {
    assert.equal(steamAchievementOutcome(200, null), 'none')
    assert.equal(steamAchievementOutcome(200, 'oops'), 'none')
    assert.equal(steamAchievementOutcome(403, null), 'none')
    assert.equal(steamAchievementOutcome(403, 'Profile is not public'), 'none')
    assert.equal(steamAchievementOutcome(400, 42), 'none')
    assert.equal(steamAchievementOutcome(403, stats({ error: 7 })), 'none')
    assert.equal(steamAchievementOutcome(200, { playerstats: null }), 'none')
  })
})

describe('steamErrorIsRateLimit', () => {
  it('is true for a 429 message', () => {
    assert.equal(steamErrorIsRateLimit('ISteamUserStats/GetPlayerAchievements/v1: status 429'), true)
  })

  it('is false for 5xx, network failures and non-strings', () => {
    assert.equal(steamErrorIsRateLimit('ISteamUserStats/GetPlayerAchievements/v1: status 503'), false)
    assert.equal(steamErrorIsRateLimit('ISteamUserStats/GetPlayerAchievements/v1: request failed'), false)
    assert.equal(steamErrorIsRateLimit(null), false)
    assert.equal(steamErrorIsRateLimit(undefined), false)
    assert.equal(steamErrorIsRateLimit(429), false)
    assert.equal(steamErrorIsRateLimit({ message: 'status 429' }), false)
  })
})

describe('appsToGiveUp', () => {
  it('returns only the failed apps at the limit', () => {
    const failed = [111, 222, 333]
    const fails = { 111: 3, 222: 2, 333: 4, 444: 9 }
    assert.deepEqual(appsToGiveUp(failed, fails, 5, 0), [111, 333])
  })

  it('honours a custom limit', () => {
    assert.deepEqual(appsToGiveUp([111, 222], { 111: 1, 222: 2 }, 1, 0, 2), [222])
  })

  it('gives up when only an earlier run saved titles', () => {
    assert.deepEqual(appsToGiveUp([111, 222], { 111: 3, 222: 1 }, 0, 4), [111])
  })

  it('gives up when both this run and earlier runs saved titles', () => {
    assert.deepEqual(appsToGiveUp([111], { 111: 3 }, 2, 7), [111])
  })

  it('is empty when Steam has never answered for this account', () => {
    assert.deepEqual(appsToGiveUp([111], { 111: 3 }, 0, 0), [])
    assert.deepEqual(appsToGiveUp([111], { 111: 3 }, 0, undefined), [])
  })

  it('survives odd input', () => {
    assert.deepEqual(appsToGiveUp(null, { 111: 3 }, 2, 0), [])
    assert.deepEqual(appsToGiveUp([111], null, 2, 0), [])
    assert.deepEqual(appsToGiveUp([111], { 111: 3 }, undefined, undefined), [])
    assert.deepEqual(appsToGiveUp([111], { 111: 3 }, 'x', null), [])
  })
})

describe('orderPendingByFails', () => {
  it('keeps never-failed apps first in their order, then failing by count', () => {
    const pending = [10, 20, 30, 40, 50, 60]
    const fails = { 10: 2, 30: 1, 50: 1 }
    assert.deepEqual(orderPendingByFails(pending, fails), [20, 40, 60, 30, 50, 10])
  })

  it('is stable for equal counts', () => {
    assert.deepEqual(orderPendingByFails([3, 1, 2], { 1: 2, 2: 2, 3: 2 }), [3, 1, 2])
  })

  it('leaves the order alone when nothing failed', () => {
    assert.deepEqual(orderPendingByFails([5, 4, 6], {}), [5, 4, 6])
    assert.deepEqual(orderPendingByFails([5, 4, 6], { 9: 3 }), [5, 4, 6])
  })

  it('treats zero, negative and junk counts as no failures', () => {
    assert.deepEqual(orderPendingByFails([1, 2, 3, 4], { 1: 0, 2: -1, 3: 'x', 4: 1 }), [1, 2, 3, 4])
    assert.deepEqual(orderPendingByFails([4, 1, 2], { 4: 1, 1: 0 }), [1, 2, 4])
  })

  it('never drops or adds appids', () => {
    const pending = [7, 8, 9, 8]
    const out = orderPendingByFails(pending, { 7: 5, 9: 1, 99: 2 })
    assert.deepEqual([...out].sort(), [...pending].sort())
    assert.equal(out.length, pending.length)
  })

  it('does not mutate its input', () => {
    const pending = [1, 2, 3]
    orderPendingByFails(pending, { 1: 1 })
    assert.deepEqual(pending, [1, 2, 3])
  })

  it('survives odd input', () => {
    assert.deepEqual(orderPendingByFails([], { 1: 1 }), [])
    assert.deepEqual(orderPendingByFails(null, {}), [])
    assert.deepEqual(orderPendingByFails(undefined, undefined), [])
    assert.deepEqual(orderPendingByFails([2, 1], null), [2, 1])
  })
})
