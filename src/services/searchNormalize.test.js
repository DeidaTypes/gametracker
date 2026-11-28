import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildNameMatchClause,
  cleanTerm,
  exactVariantTitle,
  looserTokens,
  tokenVariants,
  tokensMatchTitle,
} from './searchNormalize.js'

function clauseMatchesTitle(clause, title) {
  const hay = title.toLowerCase()
  const cut = clause.indexOf('alternative_names')
  let namePart = clause.slice(0, cut).trim().replace(/\|\s*$/, '')
  if (namePart.startsWith('(') && namePart.endsWith(')')) {
    namePart = namePart.slice(1, -1).trim()
  }
  const groups = namePart.split(' & ')
  return groups.every((group) => {
    const variants = [...group.matchAll(/name ~ \*"((?:\\.|[^"\\])*)"\*/g)].map((m) =>
      m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').toLowerCase()
    )
    return variants.length > 0 && variants.some((v) => hay.includes(v))
  })
}

describe('cleanTerm', () => {
  it('strips apostrophes and turns punctuation into spaces', () => {
    assert.equal(cleanTerm("hero's"), 'heros')
    assert.equal(cleanTerm('hero’s'), 'heros')
    assert.equal(cleanTerm('dragon quest: heroes'), 'dragon quest heroes')
    assert.equal(cleanTerm('a - b/c'), 'a b c')
  })
})

describe('tokenVariants', () => {
  it('stems a trailing s or es and never emits a 1-letter stem', () => {
    assert.deepEqual(tokenVariants('heros'), ['heros', 'hero'])
    assert.ok(tokenVariants('heroes').includes('hero'))
    assert.ok(!tokenVariants('heroes').includes(''))
    assert.ok(tokenVariants('heroes').every((v) => v.length > 1))
  })

  it('maps and/& and 1–10 to roman numerals both ways', () => {
    assert.ok(tokenVariants('and').includes('&'))
    assert.ok(tokenVariants('&').includes('and'))
    assert.ok(tokenVariants('7').includes('vii'))
    assert.ok(tokenVariants('vii').includes('7'))
    assert.ok(tokenVariants('2').includes('ii'))
    assert.ok(tokenVariants('ii').includes('2'))
    assert.ok(tokenVariants('10').includes('x'))
  })
})

describe('buildNameMatchClause', () => {
  it('matches Dragon Quest Heroes for hero\'s, heros and heroes', () => {
    for (const term of ["dragon quest hero's", 'dragon quest heros', 'dragon quest heroes']) {
      const clause = buildNameMatchClause(term)
      assert.equal(clauseMatchesTitle(clause, 'Dragon Quest Heroes'), true, term)
    }
  })

  it('keeps the raw phrase on the alternative-names arm when cleaning changes it', () => {
    const clause = buildNameMatchClause("dragon quest hero's")
    assert.match(clause, /alternative_names\.name ~ \*"dragon quest heros"\*/)
    assert.match(clause, /alternative_names\.name ~ \*"dragon quest hero's"\*/)
  })

  it('matches Final Fantasy 7 and Final Fantasy VII to each other', () => {
    assert.equal(clauseMatchesTitle(buildNameMatchClause('final fantasy 7'), 'Final Fantasy VII'), true)
    assert.equal(clauseMatchesTitle(buildNameMatchClause('final fantasy vii'), 'Final Fantasy 7'), true)
  })

  it('matches Ratchet & Clank from "ratchet and clank"', () => {
    assert.equal(clauseMatchesTitle(buildNameMatchClause('ratchet and clank'), 'Ratchet & Clank'), true)
  })

  it('still ANDs two tokens for "zelda wild"', () => {
    const clause = buildNameMatchClause('zelda wild')
    assert.match(clause, /name ~ \*"zelda"\* & name ~ \*"wild"\*/)
    assert.equal(clauseMatchesTitle(clause, 'The Legend of Zelda: Breath of the Wild'), true)
    assert.equal(clauseMatchesTitle(clause, 'The Legend of Zelda'), false)
  })
})

describe('ranking helpers', () => {
  it('treats a variant that starts a word as a match', () => {
    assert.equal(tokensMatchTitle("dragon quest hero's", 'Dragon Quest Heroes'), true)
    assert.equal(tokensMatchTitle('final fantasy 7', 'Final Fantasy VII'), true)
    assert.equal(tokensMatchTitle('final fantasy vii', 'Final Fantasy 7'), true)
    assert.equal(tokensMatchTitle('ratchet and clank', 'Ratchet & Clank'), true)
    assert.equal(tokensMatchTitle('zelda wild', 'The Legend of Zelda: Breath of the Wild'), true)
    assert.equal(tokensMatchTitle("dragon quest hero's", 'Dragon Quest XI'), false)
  })

  it('calls equal-length variant titles the same title', () => {
    assert.equal(exactVariantTitle('final fantasy 7', 'Final Fantasy VII'), true)
    assert.equal(exactVariantTitle('final fantasy vii', 'Final Fantasy 7'), true)
    assert.equal(exactVariantTitle('final fantasy 7', 'Final Fantasy VII Remake'), false)
    assert.equal(exactVariantTitle('ratchet and clank', 'Ratchet & Clank'), true)
  })
})

describe('looserTokens', () => {
  it('cuts only tokens of 5 or more letters', () => {
    assert.deepEqual(looserTokens(['dragon', 'quest', 'heros']), ['drag', 'ques', 'hero'])
    assert.deepEqual(looserTokens(['zelda', 'wild']), ['zeld', 'wild'])
    assert.deepEqual(looserTokens(['hero']), ['hero'])
  })
})
