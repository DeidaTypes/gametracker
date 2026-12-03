import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isPlausibleTimeToBeat } from './timeToBeatService.js'

const h = (hours) => hours * 3600

function ttb(rushed, main, complete, count = 40) {
  return {
    hastilySeconds: rushed == null ? null : h(rushed),
    normallySeconds: main == null ? null : h(main),
    completelySeconds: complete == null ? null : h(complete),
    count,
  }
}

describe('isPlausibleTimeToBeat', () => {
  it('accepts ordinary times (22 / 38 / 95 h)', () => {
    assert.equal(isPlausibleTimeToBeat(ttb(22, 38, 95)), true)
  })

  it('rejects GTA VI data (1,644 / 8,165 / 323 h)', () => {
    assert.equal(isPlausibleTimeToBeat(ttb(1644, 8165, 323)), false)
  })

  it('rejects any value over 1,000 hours', () => {
    assert.equal(isPlausibleTimeToBeat(ttb(20, 40, 1001)), false)
    assert.equal(isPlausibleTimeToBeat(ttb(20, 40, 1000)), true)
  })

  it('rejects rushed longer than main', () => {
    assert.equal(isPlausibleTimeToBeat(ttb(50, 38, 95)), false)
  })

  it('rejects main longer than completionist', () => {
    assert.equal(isPlausibleTimeToBeat(ttb(22, 120, 95)), false)
  })

  it('compares only the values present', () => {
    assert.equal(isPlausibleTimeToBeat(ttb(null, 38, 95)), true)
    assert.equal(isPlausibleTimeToBeat(ttb(22, null, 95)), true)
    assert.equal(isPlausibleTimeToBeat(ttb(22, 38, null)), true)
    assert.equal(isPlausibleTimeToBeat(ttb(null, 38, null)), true)
    assert.equal(isPlausibleTimeToBeat(ttb(100, null, 95)), false)
  })

  it('rejects fewer than 3 submissions when count is present', () => {
    assert.equal(isPlausibleTimeToBeat(ttb(22, 38, 95, 2)), false)
    assert.equal(isPlausibleTimeToBeat(ttb(22, 38, 95, 3)), true)
  })

  it('treats a missing count as unknown', () => {
    assert.equal(isPlausibleTimeToBeat(ttb(22, 38, 95, 0)), true)
    assert.equal(isPlausibleTimeToBeat(ttb(22, 38, 95, null)), true)
  })

  it('rejects empty input', () => {
    assert.equal(isPlausibleTimeToBeat(null), false)
    assert.equal(isPlausibleTimeToBeat(undefined), false)
    assert.equal(isPlausibleTimeToBeat(ttb(null, null, null)), false)
  })
})
