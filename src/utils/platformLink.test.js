import test from 'node:test'
import assert from 'node:assert/strict'
import { parseLinkCallback, normalizeFriendCode, validOnlineId } from './platformLink.js'

test('parseLinkCallback: ok', () => {
  assert.deepEqual(parseLinkCallback('checkpoint://link/steam?result=ok'), {
    provider: 'steam',
    result: 'ok',
    ok: true,
  })
})

test('parseLinkCallback: error codes pass through', () => {
  for (const code of ['invalid', 'expired', 'already_linked', 'error']) {
    assert.deepEqual(parseLinkCallback(`checkpoint://link/steam?result=${code}`), {
      provider: 'steam',
      result: code,
      ok: false,
      error: code,
    })
  }
})

test('parseLinkCallback: missing or unknown result becomes error', () => {
  assert.equal(parseLinkCallback('checkpoint://link/steam').error, 'error')
  assert.equal(parseLinkCallback('checkpoint://link/steam?result=').error, 'error')
  assert.equal(parseLinkCallback('checkpoint://link/steam?result=<script>').error, 'error')
})

test('parseLinkCallback: trailing slash and case', () => {
  assert.equal(parseLinkCallback('checkpoint://link/steam/?result=ok').ok, true)
  assert.equal(parseLinkCallback('checkpoint://link/STEAM?result=ok').provider, 'steam')
})

test('parseLinkCallback: other providers are accepted by name only', () => {
  assert.equal(parseLinkCallback('checkpoint://link/xbox?result=ok').provider, 'xbox')
  assert.equal(parseLinkCallback('checkpoint://link/gog?result=ok'), null)
})

test('parseLinkCallback: xbox with a code', () => {
  assert.deepEqual(parseLinkCallback('checkpoint://link/xbox?code=abc123.DEF_-~'), {
    provider: 'xbox',
    ok: true,
    code: 'abc123.DEF_-~',
  })
  assert.equal(parseLinkCallback(`checkpoint://link/xbox?code=${'a'.repeat(2048)}`).ok, true)
})

test('parseLinkCallback: xbox result=error and neither', () => {
  assert.deepEqual(parseLinkCallback('checkpoint://link/xbox?result=error'), {
    provider: 'xbox',
    result: 'error',
    ok: false,
    error: 'error',
  })
  const bare = parseLinkCallback('checkpoint://link/xbox')
  assert.equal(bare.ok, false)
  assert.equal(bare.error, 'error')
  assert.equal(parseLinkCallback('checkpoint://link/xbox?code=').ok, false)
})

test('parseLinkCallback: xbox code with whitespace, control characters or too long is not ok', () => {
  for (const bad of ['abc%20def', 'abc+def', 'abc%09def', 'abc%0Adef', 'abc%00def', '%20', 'a'.repeat(2049)]) {
    const parsed = parseLinkCallback(`checkpoint://link/xbox?code=${bad}`)
    assert.equal(parsed.ok, false, bad.slice(0, 20))
    assert.equal(parsed.error, 'error', bad.slice(0, 20))
    assert.equal('code' in parsed, false, bad.slice(0, 20))
  }
})

test('parseLinkCallback: a code only counts for xbox', () => {
  assert.equal(parseLinkCallback('checkpoint://link/steam?code=abc').ok, false)
  assert.equal(parseLinkCallback('checkpoint://link/psn?code=abc').ok, false)
})

test('parseLinkCallback: not a link callback', () => {
  assert.equal(parseLinkCallback('checkpoint://reset-password#access_token=x'), null)
  assert.equal(parseLinkCallback('checkpoint://qa/q/abc'), null)
  assert.equal(parseLinkCallback('checkpoint://link'), null)
  assert.equal(parseLinkCallback('https://getcheckpoint.app/link/steam?result=ok'), null)
  assert.equal(parseLinkCallback('not a url'), null)
  assert.equal(parseLinkCallback(''), null)
  assert.equal(parseLinkCallback(null), null)
  assert.equal(parseLinkCallback(undefined), null)
})

test('normalizeFriendCode: digits only', () => {
  assert.equal(normalizeFriendCode('123456789012'), 'SW-1234-5678-9012')
})

test('normalizeFriendCode: already formatted or loosely typed', () => {
  assert.equal(normalizeFriendCode('SW-1234-5678-9012'), 'SW-1234-5678-9012')
  assert.equal(normalizeFriendCode('sw 1234 5678 9012'), 'SW-1234-5678-9012')
  assert.equal(normalizeFriendCode('  1234.5678.9012 '), 'SW-1234-5678-9012')
})

test('normalizeFriendCode: empty removes the code', () => {
  assert.equal(normalizeFriendCode(''), '')
  assert.equal(normalizeFriendCode('   '), '')
  assert.equal(normalizeFriendCode(null), '')
  assert.equal(normalizeFriendCode('SW-'), '')
})

test('normalizeFriendCode: wrong length is invalid', () => {
  assert.equal(normalizeFriendCode('12345678901'), null)
  assert.equal(normalizeFriendCode('1234567890123'), null)
  assert.equal(normalizeFriendCode('SW-1234-5678'), null)
})

test('validOnlineId: accepts 3-16 characters starting with a letter', () => {
  for (const id of ['abc', 'Abc', 'theantifail_', 'a-b_c9', 'A1234567890123456'.slice(0, 16)]) {
    assert.equal(validOnlineId(id), true, id)
  }
})

test('validOnlineId: rejects the wrong length', () => {
  assert.equal(validOnlineId(''), false)
  assert.equal(validOnlineId('ab'), false)
  assert.equal(validOnlineId('a'.repeat(17)), false)
})

test('validOnlineId: must start with a letter', () => {
  for (const id of ['1abc', '_abc', '-abc']) assert.equal(validOnlineId(id), false, id)
})

test('validOnlineId: rejects other characters, spaces and non-strings', () => {
  for (const id of ['ab c', 'ab.c', 'ab!c', 'abc ', ' abc', 'abcé']) {
    assert.equal(validOnlineId(id), false, JSON.stringify(id))
  }
  for (const v of [null, undefined, 123, {}, ['abc']]) assert.equal(validOnlineId(v), false)
})
