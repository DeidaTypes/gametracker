import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ATTACHMENT_KINDS,
  attachmentKindLabel,
  attachmentPreviewLine,
  attachmentVisual,
  buildAttachment,
  normalizeAttachment,
} from './dmAttachment.js'

const COVER = 'https://images.igdb.com/igdb/image/upload/t_cover_big/co1.jpg'

/* One sample per kind. Titles and numbers here are test inputs only. */
const SAMPLES = {
  game: { id: '1', title: 'A Game', cover_url: COVER, subtitle: 'A Studio', url_path: '/game/1' },
  review: { id: 'r1', title: 'A review', cover_url: COVER, url_path: '/reviews/r1' },
  list: { id: 'l1', title: 'A list', subtitle: '3 games', url_path: '/list/l1' },
  post: { id: 'p1', title: 'A post', url_path: '/post/p1' },
  achievement: {
    id: 'a1',
    title: 'An achievement',
    subtitle: 'A Game',
    provider: 'steam',
    pill: 'Rare',
    tone: 'app',
    visual: 'medal',
    url_path: '/user/me/achievements/steam/1',
  },
  progress: { id: 'g1', title: 'A Game', percent: 40, detail: '4 of 10', visual: 'ring', url_path: '/x' },
  badge: { id: 'timekeeper', title: 'A badge', visual: 'badge', url_path: '/user/id/u1/badges' },
  collection: {
    id: 'c1',
    title: 'A collection',
    covers: [COVER, COVER],
    visual: 'covers',
    url_path: '/user/me/achievements/collection/c1',
  },
  profile: { id: 'u1', title: 'someone', cover_url: COVER, ring: 12, visual: 'avatar', url_path: '/user/someone' },
  question: { id: 'q1', title: 'A question?', detail: '2 answers', url_path: '/qa/q/q1' },
  level: { id: 'u1', title: 'Level 3', number: 3, visual: 'ring', url_path: '/user/someone' },
}

test('every kind builds and keeps its kind', () => {
  assert.deepEqual(Object.keys(SAMPLES).sort(), Object.keys(ATTACHMENT_KINDS).sort())
  for (const [kind, data] of Object.entries(SAMPLES)) {
    const built = buildAttachment(kind, data)
    assert.ok(built, `${kind} builds`)
    assert.equal(built.type, kind)
    assert.equal(built.title, data.title)
    assert.equal(built.url_path, data.url_path)
  }
})

test('labels: Trophy only for psn, plus every plain label', () => {
  assert.equal(attachmentKindLabel('game'), 'Game')
  assert.equal(attachmentKindLabel('review'), 'Review')
  assert.equal(attachmentKindLabel('list'), 'List')
  assert.equal(attachmentKindLabel('achievement', 'psn'), 'Trophy')
  assert.equal(attachmentKindLabel('achievement', 'PSN'), 'Trophy')
  assert.equal(attachmentKindLabel('achievement', 'steam'), 'Achievement')
  assert.equal(attachmentKindLabel('achievement'), 'Achievement')
  assert.equal(attachmentKindLabel('progress', 'psn'), 'Trophy progress')
  assert.equal(attachmentKindLabel('progress', 'xbox'), 'Achievement progress')
  assert.equal(attachmentKindLabel('badge'), 'Badge')
  assert.equal(attachmentKindLabel('collection'), 'Collection')
  assert.equal(attachmentKindLabel('profile'), 'Profile')
  assert.equal(attachmentKindLabel('question'), 'Question')
  assert.equal(attachmentKindLabel('level'), 'Level up')
  assert.equal(attachmentKindLabel('hologram'), 'Shared')
  assert.equal(attachmentKindLabel(undefined), 'Shared')
})

test('text is trimmed and capped', () => {
  const built = buildAttachment('game', {
    title: `  ${'t'.repeat(150)}  `,
    subtitle: 's'.repeat(200),
    detail: 'd'.repeat(200),
    pill: 'p'.repeat(80),
    url_path: '/game/1',
  })
  assert.equal(built.title.length, 100)
  assert.equal(built.subtitle.length, 120)
  assert.equal(built.detail.length, 120)
  assert.equal(built.pill.length, 40)
  assert.equal(buildAttachment('game', { title: '  Padded  ', url_path: '/g' }).title, 'Padded')
})

test('only https image URLs survive', () => {
  const base = { title: 'X', url_path: '/x' }
  assert.equal(buildAttachment('game', { ...base, cover_url: COVER }).cover_url, COVER)
  assert.equal('cover_url' in buildAttachment('game', { ...base, cover_url: 'http://a.com/x.jpg' }), false)
  assert.equal('cover_url' in buildAttachment('game', { ...base, cover_url: 'javascript:alert(1)' }), false)
  assert.equal('cover_url' in buildAttachment('game', { ...base, cover_url: 'data:image/png;base64,AAAA' }), false)
  assert.equal(
    buildAttachment('game', { ...base, cover_url: '//images.igdb.com/a.jpg' }).cover_url,
    'https://images.igdb.com/a.jpg',
  )

  const collection = buildAttachment('collection', {
    ...base,
    covers: [COVER, 'http://a.com/x.jpg', COVER, COVER],
  })
  assert.deepEqual(collection.covers, [COVER, COVER])
  const none = buildAttachment('collection', { ...base, covers: ['http://a.com/x.jpg'] })
  assert.equal('covers' in none, false)
})

test('url_path must start with a single slash', () => {
  const at = (url_path) => buildAttachment('game', { title: 'X', url_path })
  assert.equal(at('/game/1').url_path, '/game/1')
  assert.equal('url_path' in at('game/1'), false)
  assert.equal('url_path' in at('https://evil.example/x'), false)
  assert.equal('url_path' in at('//evil.example/x'), false)
  assert.equal('url_path' in at(''), false)
  assert.equal('url_path' in at(42), false)
})

test('unknown fields are dropped and numbers are bounded', () => {
  const built = buildAttachment('profile', {
    title: 'someone',
    url_path: '/user/someone',
    secret: 'nope',
    percent: 250,
    number: -4,
    ring: 3.6,
    tone: 'copper',
    visual: 'hologram',
  })
  assert.equal('secret' in built, false)
  assert.equal(built.percent, 100)
  assert.equal(built.number, 0)
  assert.equal(built.ring, 4)
  assert.equal('tone' in built, false)
  assert.equal('visual' in built, false)
  assert.equal('percent' in buildAttachment('progress', { title: 'X', percent: 'lots' }), false)
  assert.equal('percent' in buildAttachment('progress', { title: 'X', percent: NaN }), false)
})

test('build refuses an unknown kind, a missing title and non-objects', () => {
  assert.equal(buildAttachment('hologram', { title: 'X' }), null)
  assert.equal(buildAttachment('game', { title: '   ' }), null)
  assert.equal(buildAttachment('game', {}), null)
  assert.equal(buildAttachment('game', null), null)
  assert.equal(buildAttachment('game', 'text'), null)
  assert.equal(buildAttachment(undefined, { title: 'X' }), null)
})

test('an old three-kind attachment normalizes unchanged', () => {
  const olds = [
    { type: 'game', id: '1942', title: 'Hades', cover_url: COVER, subtitle: 'Supergiant Games', url_path: '/game/1942' },
    { type: 'review', id: 'abc', title: 'A take', cover_url: null, subtitle: 'Hades', url_path: '/reviews/abc' },
    { type: 'list', id: 'xyz', title: 'Favourites', cover_url: COVER, subtitle: '12 games', url_path: '/list/xyz' },
    { type: 'list', id: 'xyz', title: 'Empty', cover_url: null, subtitle: null, url_path: '/list/xyz' },
    { type: 'post', id: 'p1', title: 'A post', cover_url: null, subtitle: null, url_path: '/post/p1' },
  ]
  for (const old of olds) {
    assert.deepEqual(normalizeAttachment(old), old)
  }
})

test('an unknown kind keeps title and url_path and reads as Shared', () => {
  const normalized = normalizeAttachment({
    type: 'hologram',
    id: '9',
    title: 'Something new',
    subtitle: 'x',
    cover_url: COVER,
    url_path: '/somewhere',
  })
  assert.deepEqual(normalized, { type: 'hologram', title: 'Something new', url_path: '/somewhere' })
  assert.equal(attachmentKindLabel(normalized.type), 'Shared')
  assert.deepEqual(normalizeAttachment({ title: 'No kind', url_path: '/p' }), {
    title: 'No kind',
    url_path: '/p',
  })
})

test('stored data is made safe, not trusted', () => {
  const normalized = normalizeAttachment({
    type: 'game',
    title: 'Hades',
    cover_url: 'http://insecure.example/c.jpg',
    url_path: 'javascript:alert(1)',
  })
  assert.deepEqual(normalized, { type: 'game', title: 'Hades' })
})

test('junk input returns null', () => {
  for (const junk of [null, undefined, 0, 1, '', 'text', true, [], [1, 2], {}, { type: 'game' }, { title: '   ' }]) {
    assert.equal(normalizeAttachment(junk), null, JSON.stringify(junk))
  }
})

test('each kind has a default picture, and a named one wins', () => {
  assert.equal(attachmentVisual({ type: 'game' }), 'cover')
  assert.equal(attachmentVisual({ type: 'achievement' }), 'medal')
  assert.equal(attachmentVisual({ type: 'progress' }), 'ring')
  assert.equal(attachmentVisual({ type: 'badge' }), 'badge')
  assert.equal(attachmentVisual({ type: 'collection' }), 'covers')
  assert.equal(attachmentVisual({ type: 'profile' }), 'avatar')
  assert.equal(attachmentVisual({ type: 'level' }), 'ring')
  assert.equal(attachmentVisual({ type: 'achievement', visual: 'badge' }), 'badge')
  assert.equal(attachmentVisual(null), null)
})

test('inbox preview line', () => {
  assert.equal(attachmentPreviewLine(null), null)
  assert.equal(attachmentPreviewLine(undefined), null)
  assert.equal(attachmentPreviewLine({ type: 'game', title: 'Hades' }), 'Sent a game: Hades')
  assert.equal(
    attachmentPreviewLine({ type: 'game', title: 'Hades' }, { fromMe: true }),
    'You: Sent a game: Hades',
  )
  assert.equal(
    attachmentPreviewLine({ type: 'achievement', title: 'T', provider: 'psn' }),
    'Sent a trophy: T',
  )
  assert.equal(
    attachmentPreviewLine({ type: 'achievement', title: 'T', provider: 'steam' }),
    'Sent an achievement: T',
  )
  assert.equal(attachmentPreviewLine({ type: 'level', title: 'Level 3' }), 'Sent a level up: Level 3')
  assert.equal(attachmentPreviewLine({ type: 'hologram', title: 'T' }), 'Sent a shared item: T')
  assert.equal(attachmentPreviewLine({ nonsense: true }), 'Sent an attachment')
})
