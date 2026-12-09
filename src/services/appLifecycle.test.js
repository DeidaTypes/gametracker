import test from 'node:test'
import assert from 'node:assert/strict'
import * as esbuild from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const dir = mkdtempSync(join(tmpdir(), 'app-lifecycle-'))
const outfile = join(dir, 'appLifecycle.mjs')

await esbuild.build({
  entryPoints: [fileURLToPath(new URL('./appLifecycle.js', import.meta.url))],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile,
  plugins: [
    {
      name: 'stub-deps',
      setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
          if (args.kind === 'entry-point') return null
          return { path: args.path, namespace: 'stub' }
        })
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: `
            export const Capacitor = { isNativePlatform() { return false } }
            export const supabase = { auth: { startAutoRefresh() {}, stopAutoRefresh() {} } }
            export function capturePendingReferral() {}
            export function parseRecoveryParams() { return null }
            export function establishRecoverySession() {}
            export function runResumeSequence() {}
            export function cancelResumeSequence() {}
            export function markBackgrounded() {}
            export function initPush() {}
            export function parseLinkCallback() { return null }
            export default {}
          `,
          loader: 'js',
        }))
      },
    },
  ],
})

const { expandShortLinkPath, pathFromAppUrl } = await import(pathToFileURL(outfile).href)

test('expandShortLinkPath keeps the existing share routes', () => {
  assert.equal(expandShortLinkPath('/r/rev1'), '/review/rev1')
  assert.equal(expandShortLinkPath('/l/list1'), '/list/list1')
  assert.equal(expandShortLinkPath('/q/q1'), '/qa/q/q1')
  assert.equal(expandShortLinkPath('/u/ada'), '/user/ada')
  assert.equal(expandShortLinkPath('/g/99'), '/game/99')
  assert.equal(expandShortLinkPath('/p/post1'), '/post/post1')
  assert.equal(expandShortLinkPath('/r/rev1?t=Hello&th=pink'), '/review/rev1?t=Hello&th=pink')
  assert.equal(expandShortLinkPath('/qa/q/abc'), '/qa/q/abc')
  assert.equal(expandShortLinkPath('/settings'), '/settings')
  assert.equal(expandShortLinkPath(''), '')
  assert.equal(expandShortLinkPath(null), null)
})

test('expandShortLinkPath opens achievement links', () => {
  assert.equal(expandShortLinkPath('/a/ryan'), '/user/ryan/achievements')
  assert.equal(expandShortLinkPath('/a/Cool.User'), '/user/Cool.User/achievements')
  assert.equal(
    expandShortLinkPath('/a/ryan?pv=steam&gm=99'),
    '/user/ryan/achievements/steam/99',
  )
  assert.equal(
    expandShortLinkPath('/a/ryan?pv=xbox&gm=app~1&th=pink&t=Name'),
    '/user/ryan/achievements/xbox/app~1',
  )
  assert.equal(
    expandShortLinkPath('/a/ryan?cl=col-1'),
    '/user/ryan/achievements/collection/col-1',
  )
  assert.equal(
    expandShortLinkPath('/a/ryan?pv=psn&gm=CUSA123&cl=col-1'),
    '/user/ryan/achievements/psn/CUSA123',
  )
  assert.equal(
    expandShortLinkPath('/a/ryan?pv=steam&cl=col-1'),
    '/user/ryan/achievements/collection/col-1',
  )
  assert.equal(expandShortLinkPath('/a/ryan?pv=steam'), '/user/ryan/achievements')
  assert.equal(expandShortLinkPath('/a/ryan?gm=99'), '/user/ryan/achievements')
  assert.equal(expandShortLinkPath('/a/ryan?pv=nintendo&gm=1'), '/user/ryan/achievements')
  assert.equal(expandShortLinkPath('/a/ryan?cl=has space'), '/user/ryan/achievements')
  assert.equal(expandShortLinkPath(`/a/ryan?gm=${'a'.repeat(65)}&pv=steam`), '/user/ryan/achievements')
  assert.equal(
    expandShortLinkPath('/a/ryan?pv=steam&gm=1#done'),
    '/user/ryan/achievements/steam/1#done',
  )
  assert.equal(expandShortLinkPath('/a'), '/a')
})

test('pathFromAppUrl expands short links, including achievement queries', () => {
  assert.equal(
    pathFromAppUrl(new URL('checkpoint://q/xyz')),
    '/qa/q/xyz',
  )
  assert.equal(
    pathFromAppUrl(new URL('checkpoint://qa/q/abc')),
    '/qa/q/abc',
  )
  assert.equal(
    pathFromAppUrl(new URL('https://getcheckpoint.app/r/rev1?t=Hello&th=pink')),
    '/review/rev1?t=Hello&th=pink',
  )
  assert.equal(
    pathFromAppUrl(new URL('checkpoint://a/ryan?pv=steam&gm=99')),
    '/user/ryan/achievements/steam/99',
  )
  assert.equal(
    pathFromAppUrl(new URL('https://getcheckpoint.app/a/ryan?cl=col-1')),
    '/user/ryan/achievements/collection/col-1',
  )
  assert.equal(
    pathFromAppUrl(new URL('checkpoint://a/ryan')),
    '/user/ryan/achievements',
  )
  assert.equal(
    pathFromAppUrl(new URL('https://getcheckpoint.app/review/abc?x=1')),
    '/review/abc?x=1',
  )
})
