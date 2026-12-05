import test from 'node:test'
import assert from 'node:assert/strict'
import { parseLinkCallback, normalizeFriendCode } from './platformLink.js'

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
