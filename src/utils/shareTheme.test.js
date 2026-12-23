import test from 'node:test'
import assert from 'node:assert/strict'
import * as esbuild from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const THEME_KEY = 'gametracker.theme.v1'

const dir = mkdtempSync(join(tmpdir(), 'share-theme-'))
const outfile = join(dir, 'shareTheme.mjs')

await esbuild.build({
  entryPoints: [fileURLToPath(new URL('./shareTheme.js', import.meta.url))],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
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

const { shareThemeVars, currentShareTheme } = await import(pathToFileURL(outfile).href)

const KEYS = [
  '--share-bg',
  '--share-surface',
  '--share-primary',
  '--share-review',
  '--share-journal',
  '--share-text',
  '--share-muted',
  '--share-line',
]

function installDom({ attribute = null, settings = null, dark = true } = {}) {
  globalThis.document = {
    documentElement: {
      getAttribute(name) {
        return name === 'data-app-theme' ? attribute : null
      },
    },
  }
  globalThis.localStorage = {
    getItem(key) {
      return key === THEME_KEY && settings ? JSON.stringify(settings) : null
    },
    setItem() {},
    removeItem() {},
  }
  globalThis.window = {
    matchMedia() {
      return { matches: dark }
    },
  }
}

test('shareThemeVars maps a theme and derives the two inks', () => {
  const pink = shareThemeVars('pink')
  assert.deepEqual(Object.keys(pink), KEYS)
  assert.equal(pink['--share-bg'], '#ebc7d3')
  assert.equal(pink['--share-surface'], '#f0d5de')
  assert.equal(pink['--share-primary'], '#c92b62')
  assert.equal(pink['--share-review'], '#0f6d5a')
  assert.equal(pink['--share-journal'], '#7532e0')
  assert.equal(pink['--share-text'], '#1b1f2a')
  assert.equal(pink['--share-muted'], 'color-mix(in srgb, #1b1f2a 66%, transparent)')
  assert.equal(pink['--share-line'], 'color-mix(in srgb, #1b1f2a 12%, transparent)')

  const forest = shareThemeVars('forest')
  assert.equal(forest['--share-bg'], '#061811')
  assert.equal(forest['--share-primary'], '#32a87a')
  assert.equal(forest['--share-text'], '#f0f3fa')
  assert.match(forest['--share-muted'], /#f0f3fa 66%/)
  assert.match(forest['--share-line'], /#f0f3fa 12%/)

  const cream = shareThemeVars('cream')
  assert.equal(cream['--share-bg'], '#ebe5d7')
  assert.equal(cream['--share-text'], '#1b1f2a')

  const navy = shareThemeVars('navy')
  assert.equal(navy['--share-bg'], '#080f2e')
  assert.equal(navy['--share-primary'], '#3172da')
  assert.equal(navy['--share-review'], '#43d396')
  assert.equal(navy['--share-journal'], '#b88bea')
  assert.equal(navy['--share-text'], '#f0f3fa')
})

test('an unknown theme id is Navy', () => {
  assert.deepEqual(shareThemeVars('nope'), shareThemeVars('navy'))
  assert.deepEqual(shareThemeVars(''), shareThemeVars('navy'))
  assert.deepEqual(shareThemeVars(undefined), shareThemeVars('navy'))
})

test('currentShareTheme is the theme on screen, else the resolved id, else Navy', () => {
  installDom({ attribute: 'cream', settings: { theme: 'navy', matchSystem: false } })
  assert.equal(currentShareTheme(), 'cream')

  installDom({ attribute: 'not-a-theme', settings: { theme: 'pink', matchSystem: false } })
  assert.equal(currentShareTheme(), 'pink')

  installDom({
    attribute: null,
    settings: { theme: 'navy', matchSystem: true, lastDark: 'forest', lastLight: 'cream' },
    dark: true,
  })
  assert.equal(currentShareTheme(), 'forest')

  installDom({
    attribute: null,
    settings: { theme: 'navy', matchSystem: true, lastDark: 'forest', lastLight: 'cream' },
    dark: false,
  })
  assert.equal(currentShareTheme(), 'cream')

  installDom({ attribute: 'nope' })
  assert.equal(currentShareTheme(), 'navy')
})
