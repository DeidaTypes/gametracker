import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dropMention, swapMention, threadParentId } from './replyMention.js'

test('a name with a space comes off whole', () => {
  assert.equal(dropMention('@Jax Teller nice', 'Jax Teller'), 'nice')
})

test('switching who you reply to keeps what you typed', () => {
  assert.equal(swapMention('@Jax Teller nice', 'Jax Teller', 'gully'), '@gully nice')
  assert.equal(swapMention('nice', null, 'gully'), '@gully nice')
})

test('tapping the same person twice changes nothing', () => {
  assert.equal(swapMention('@gully hey', 'gully', 'gully'), '@gully hey')
})

test('a reply to a reply posts under the same comment', () => {
  assert.equal(threadParentId({ id: 'b', parent_comment_id: 'a' }), 'a')
  assert.equal(threadParentId({ id: 'a', parent_comment_id: null }), 'a')
  assert.equal(threadParentId(null), null)
})
