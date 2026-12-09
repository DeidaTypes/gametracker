import test from 'node:test'
import assert from 'node:assert/strict'
import * as esbuild from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const THEME_KEY = 'gametracker.theme.v1'

globalThis.__TEST_ENV__ = {
  VITE_SITE_URL: 'https://getcheckpoint.app',
  VITE_SUPPORT_EMAIL: '',
  VITE_APP_STORE_ID: '',
  VITE_BUILD_NUMBER: '',
}

const dir = mkdtempSync(join(tmpdir(), 'site-link-'))
const outfile = join(dir, 'site.mjs')

await esbuild.build({
  entryPoints: [fileURLToPath(new URL('./site.js', import.meta.url))],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  define: { 'import.meta.env': 'globalThis.__TEST_ENV__' },
  plugins: [
    {
      name: 'stub-capacitor',
      setup(build) {
        build.onResolve({ filter: /^@capacitor\// }, (args) => ({
          path: args.path,
          namespace: 'capacitor-stub',
        }))
        build.onLoad({ filter: /.*/, namespace: 'capacitor-stub' }, () => ({
          contents: `
            export const Capacitor = { isNativePlatform() { return false } }
            export const StatusBar = { setStyle() {} }
            export const Style = { Light: 'LIGHT', Dark: 'DARK' }
            export const Keyboard = { setStyle() {} }
            export const KeyboardStyle = { Light: 'LIGHT', Dark: 'DARK' }
          `,
          loader: 'js',
        }))
      },
    },
  ],
})

const { siteLink, siteRootLink } = await import(pathToFileURL(outfile).href)

function paramsOf(url) {
  return new URL(url).searchParams
}

function setTheme(settings) {
  globalThis.localStorage = {
    getItem(key) {
      return key === THEME_KEY ? JSON.stringify(settings) : null
    },
    setItem() {},
    removeItem() {},
  }
}

function setScheme(dark) {
  globalThis.window = {
    matchMedia() {
      return { matches: dark }
    },
  }
}

test('site links carry the resolved theme and the preview params', () => {
  delete globalThis.localStorage
  delete globalThis.window
  globalThis.__TEST_ENV__.VITE_SITE_URL = 'https://getcheckpoint.app'

  const plain = siteLink('review', 'rev1')
  assert.equal(paramsOf(plain).get('th'), 'navy')
  assert.equal(new URL(plain).pathname, '/r/rev1')

  setTheme({ theme: 'pink', matchSystem: false, lastDark: 'navy', lastLight: 'light' })
  setScheme(true)
  assert.equal(paramsOf(siteLink('post', 'p1')).get('th'), 'pink')

  setTheme({ theme: 'navy', matchSystem: true, lastDark: 'forest', lastLight: 'pink' })
  setScheme(false)
  assert.equal(paramsOf(siteLink('list', 'l1')).get('th'), 'pink')
  setScheme(true)
  assert.equal(paramsOf(siteLink('list', 'l1')).get('th'), 'forest')

  const messy = siteLink('game', '99', {
    title: `  ${'T'.repeat(140)}\n`,
    subtitle: `hello\u0000world ${'s'.repeat(200)}`,
    kicker: ` ${'k'.repeat(80)} `,
    pill: ` ${'p'.repeat(50)} `,
    icon: 'gem',
    number: 7,
    covers: [
      'https://images.igdb.com/igdb/image/upload/t_cover_big/co1abc.jpg',
      'co2def',
      'not valid!!!',
      'co3ghi',
      'co4jkl',
    ],
    provider: 'steam',
    gameId: 'should-not-stick',
  })
  const messyParams = paramsOf(messy)
  assert.equal(messyParams.get('t').length, 100)
  assert.equal(messyParams.get('t').includes('\n'), false)
  assert.equal(messyParams.get('s').startsWith('hello world'), true)
  assert.equal(messyParams.get('s').includes('\u0000'), false)
  assert.ok(messyParams.get('s').length <= 120)
  assert.equal(messyParams.get('kw').length, 60)
  assert.equal(messyParams.get('pl').length, 40)
  assert.equal(messyParams.get('i'), 'gem')
  assert.equal(messyParams.get('n'), '7')
  assert.equal(messyParams.get('c'), 'co1abc,co2def,co3ghi')
  assert.equal(messyParams.get('pv'), null)
  assert.equal(messyParams.get('gm'), null)
  assert.equal(messyParams.get('th'), 'forest')

  assert.equal(paramsOf(siteLink('profile', 'ada', { icon: 'nope', number: '1234' })).get('i'), null)
  assert.equal(paramsOf(siteLink('profile', 'ada', { icon: 'ring', number: '007' })).get('n'), '007')
  assert.equal(paramsOf(siteLink('profile', 'ada', { number: ' 7' })).get('n'), null)

  const achievement = siteLink('achievements', 'ryan', {
    title: 'Platinum',
    kicker: 'Trophy · Hades',
    subtitle: 'ryan unlocked this on Dec 2, 2026',
    pill: 'Ultra rare · 0.4% of players',
    icon: 'gem',
    provider: 'psn',
    gameId: 'CUSA123',
    collectionId: 'col-1',
  })
  assert.equal(new URL(achievement).pathname, '/a/ryan')
  const achievementParams = paramsOf(achievement)
  assert.equal(achievementParams.get('t'), 'Platinum')
  assert.equal(achievementParams.get('kw'), 'Trophy · Hades')
  assert.equal(achievementParams.get('pv'), 'psn')
  assert.equal(achievementParams.get('gm'), 'CUSA123')
  assert.equal(achievementParams.get('cl'), 'col-1')
  assert.equal(achievementParams.get('i'), 'gem')

  const dropped = paramsOf(siteLink('achievements', 'ryan', {
    provider: 'nintendo',
    gameId: 'has space',
    collectionId: '../nope',
    icon: 'TRO',
  }))
  assert.equal(dropped.get('pv'), null)
  assert.equal(dropped.get('gm'), null)
  assert.equal(dropped.get('cl'), null)
  assert.equal(dropped.get('i'), null)
  assert.equal(dropped.get('th'), 'forest')

  assert.equal(siteLink('achievements', '   '), '')
  assert.equal(siteLink('game', null), '')
  assert.equal(siteLink('nope', 'x'), '')

  const invite = siteRootLink({ ref: 'user-1' })
  assert.equal(invite.includes('th='), false)
  assert.equal(invite, 'https://getcheckpoint.app/?ref=user-1')
  assert.equal(siteRootLink().includes('th='), false)

  globalThis.__TEST_ENV__.VITE_SITE_URL = ''
  assert.equal(siteLink('review', 'rev1', { title: 'Hello' }), '')
  assert.equal(siteLink('achievements', 'ryan', { provider: 'steam', gameId: '1' }), '')
  assert.equal(siteRootLink({ ref: 'user-1' }), '')

  globalThis.__TEST_ENV__.VITE_SITE_URL = 'https://getcheckpoint.app///'
  assert.equal(new URL(siteLink('game', '1')).origin, 'https://getcheckpoint.app')
})
