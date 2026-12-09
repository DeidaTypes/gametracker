/*
 * Share landing pages with link-preview tags.
 *
 * vercel.json sends /r|l|q|u|g|p|a/<id> here (k = kind, id = the path id, plus the
 * link's own query). The page body is the kind's index.html, unchanged; only
 * <head> gains a <title> and the og:/twitter: tags that Messages, X, WhatsApp
 * and Slack read for the preview card.
 *
 * No database, no network: the preview shows only what the person sharing put
 * in the link (?t= title, ?s= one line, ?c= IGDB cover ids, ?th= theme,
 * ?i= art icon, ?n= ring digits, ?pl= pill, ?kw= kind line). Kind a also keeps
 * ?pv=, ?gm= and ?cl= for the app. Anything that fails validation is dropped,
 * and every value is escaped before it is written.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const KINDS = new Set(['r', 'l', 'q', 'u', 'g', 'p', 'a'])
const FALLBACK_TITLE = {
  r: 'A review on Checkpoint',
  l: 'A list on Checkpoint',
  g: 'A game on Checkpoint',
  p: 'A post on Checkpoint',
  q: 'A question on Checkpoint',
  u: 'A profile on Checkpoint',
  a: 'Achievements on Checkpoint',
}
const FALLBACK_DESCRIPTION = 'Open it in the Checkpoint app on your iPhone.'
const DEFAULT_ORIGIN = 'https://getcheckpoint.app'

const ID_OK = /^[A-Za-z0-9._~-]{1,128}$/
const COVER_ID_OK = /^[A-Za-z0-9]{1,40}$/
const THEME_OK = /^[a-z]{1,20}$/
const RING_OK = /^\d{1,3}$/
const APP_ID_OK = /^[A-Za-z0-9._~-]{1,64}$/
const ICONS = new Set(['tro', 'gem', 'ring'])
const PLATFORMS = new Set(['steam', 'xbox', 'psn'])
const HOST_OK = /^[A-Za-z0-9.-]+(:\d{1,5})?$/
const MAX_TITLE = 100
const MAX_SUBTITLE = 120
const MAX_PILL = 40
const MAX_KIND_WORD = 60
const MAX_COVERS = 3

const pages = new Map()

function landingPage(kind) {
  if (!pages.has(kind)) {
    pages.set(kind, readFileSync(join(process.cwd(), kind, 'index.html'), 'utf8'))
  }
  return pages.get(kind)
}

function first(value) {
  return Array.isArray(value) ? value[0] : value
}

function cleanText(value, max) {
  if (typeof value !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max).trim()
}

function cleanCovers(value) {
  if (typeof value !== 'string') return []
  return value
    .split(',')
    .map((id) => id.trim())
    .filter((id) => COVER_ID_OK.test(id))
    .slice(0, MAX_COVERS)
}

function exact(value, ok) {
  return typeof value === 'string' && ok.test(value) ? value : ''
}

function choice(value, allowed) {
  return typeof value === 'string' && allowed.has(value) ? value : ''
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function origin(req) {
  const host = first(req.headers['x-forwarded-host']) || first(req.headers.host) || ''
  return HOST_OK.test(host) ? `https://${host}` : DEFAULT_ORIGIN
}

function query(params) {
  return Object.entries(params)
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')
}

export default function handler(req, res) {
  const kind = first(req.query.k)
  if (!KINDS.has(kind)) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.end('Not found')
    return
  }

  const rawId = first(req.query.id)
  const id = typeof rawId === 'string' && ID_OK.test(rawId) ? rawId : ''
  const title = cleanText(first(req.query.t), MAX_TITLE)
  const subtitle = cleanText(first(req.query.s), MAX_SUBTITLE)
  const covers = cleanCovers(first(req.query.c)).join(',')
  const theme = exact(first(req.query.th), THEME_OK)
  const icon = choice(first(req.query.i), ICONS)
  const ring = exact(first(req.query.n), RING_OK)
  const pill = cleanText(first(req.query.pl), MAX_PILL)
  const kindWord = cleanText(first(req.query.kw), MAX_KIND_WORD)
  const platform = kind === 'a' ? choice(first(req.query.pv), PLATFORMS) : ''
  const gameId = kind === 'a' ? exact(first(req.query.gm), APP_ID_OK) : ''
  const collectionId = kind === 'a' ? exact(first(req.query.cl), APP_ID_OK) : ''

  const site = origin(req)
  const preview = { t: title, s: subtitle, c: covers, th: theme, i: icon, n: ring, pl: pill, kw: kindWord }
  const linkQuery = query({ ...preview, pv: platform, gm: gameId, cl: collectionId })
  const pageUrl = `${site}/${kind}${id ? `/${encodeURIComponent(id)}` : ''}${linkQuery ? `?${linkQuery}` : ''}`
  const imageUrl = `${site}/api/card?${query({ k: kind, ...preview })}`
  const ogTitle = title || FALLBACK_TITLE[kind]
  const ogDescription = subtitle || FALLBACK_DESCRIPTION

  const meta = [
    ['property', 'og:title', ogTitle],
    ['property', 'og:description', ogDescription],
    ['property', 'og:type', 'website'],
    ['property', 'og:site_name', 'Checkpoint'],
    ['property', 'og:url', pageUrl],
    ['property', 'og:image', imageUrl],
    ['property', 'og:image:width', '1200'],
    ['property', 'og:image:height', '630'],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:title', ogTitle],
    ['name', 'twitter:description', ogDescription],
    ['name', 'twitter:image', imageUrl],
  ]
    .map(([attr, key, value]) => `  <meta ${attr}="${key}" content="${escapeHtml(value)}">`)
    .join('\n')

  const html = landingPage(kind)
    .replace(/<title>[\s\S]*?<\/title>/, () => `<title>${escapeHtml(ogTitle)} | Checkpoint</title>`)
    .replace('</head>', () => `${meta}\n</head>`)

  res.statusCode = 200
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=86400')
  res.end(html)
}
