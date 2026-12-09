/**
 * Site configuration — the ONLY place the app's outward-facing values live.
 *
 * Everything here is read from VITE_ env vars at build time (see .env.example)
 * and is public by nature: it is compiled into the bundle, so nothing in this
 * file may be secret.
 *
 * Rule for every consumer: a value that is not configured is an empty string,
 * and the feature that needs it is HIDDEN (or, for share actions, degrades to
 * sharing text without a link). Never substitute a placeholder.
 *
 *   SITE_URL        https://… origin of the static site in /web. Powers the
 *                   Privacy / Terms rows and every shared link.
 *   SUPPORT_EMAIL   Address behind "Send feedback".
 *   APP_STORE_ID    Numeric App Store ID. Powers "Rate the app".
 */

import { imageIdFromCoverUrl } from '../services/igdbImage'
import { getThemeSettings, resolveThemeId } from '../services/themeService'

const env = import.meta.env ?? {}

function clean(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function readSiteUrl() {
  const raw = clean(env.VITE_SITE_URL).replace(/\/+$/, '')
  return /^https?:\/\/[^\s/]+/i.test(raw) ? raw : ''
}

function readSupportEmail() {
  const raw = clean(env.VITE_SUPPORT_EMAIL)
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw) ? raw : ''
}

function readAppStoreId() {
  const raw = clean(env.VITE_APP_STORE_ID)
  // Real App Store IDs are 9-10 digits; an all-zero value is not an ID.
  return /^(?!0+$)\d{6,}$/.test(raw) ? raw : ''
}

export const SITE_URL = readSiteUrl()
export const SUPPORT_EMAIL = readSupportEmail()
export const APP_STORE_ID = readAppStoreId()

/**
 * Version comes from package.json, injected at build time by vite.config.js
 * (`define: { __APP_VERSION__ }`). Empty when the build did not inject it.
 */
export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : ''
export const BUILD_NUMBER = clean(env.VITE_BUILD_NUMBER)

/** Custom URL scheme registered in ios/App/App/Info.plist. */
export const APP_URL_SCHEME = 'checkpoint'

export const PRIVACY_URL = SITE_URL ? `${SITE_URL}/privacy` : ''
export const TERMS_URL = SITE_URL ? `${SITE_URL}/terms` : ''

/** itms-apps:// opens the App Store's review screen directly on iOS. */
export const RATE_APP_URL = APP_STORE_ID
  ? `itms-apps://itunes.apple.com/app/id${APP_STORE_ID}?action=write-review`
  : ''

/** True when share actions can include a link. */
export const SHARE_LINKS_ENABLED = Boolean(SITE_URL)

/**
 * One short path segment per shareable thing. The same segments are used by
 * the web landing pages (/web/r, /l, /q, /u, /g, /p, /a) and by the
 * checkpoint:// deep links, and appLifecycle.js maps them onto app routes.
 */
const LINK_SEGMENT = Object.freeze({
  review: 'r',
  list: 'l',
  question: 'q',
  profile: 'u',
  game: 'g',
  post: 'p',
  achievements: 'a',
})

const MAX_LINK_TITLE = 100
const MAX_LINK_SUBTITLE = 120
const MAX_LINK_KICKER = 60
const MAX_LINK_PILL = 40
const MAX_LINK_COVERS = 3
const COVER_ID_OK = /^[A-Za-z0-9]{1,40}$/
const THEME_OK = /^[a-z]{1,20}$/
const RING_OK = /^\d{1,3}$/
const APP_ID_OK = /^[A-Za-z0-9._~-]{1,64}$/
const ICONS = new Set(['tro', 'gem', 'ring'])
const PLATFORMS = new Set(['steam', 'xbox', 'psn'])

/**
 * Same text cleaning as the website's preview (web/api/page.js): control
 * characters become spaces, then trim, then the length cap, then trim again.
 */
function cleanText(value, max) {
  if (typeof value !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max).trim()
}

function choice(value, allowed) {
  return typeof value === 'string' && allowed.has(value) ? value : ''
}

function exactId(value) {
  if (value == null || value === '') return ''
  const raw = String(value).trim()
  return APP_ID_OK.test(raw) ? raw : ''
}

/** 1–3 digits, or '' . A finite number is stringified; anything else is dropped. */
function linkRing(value) {
  const raw = typeof value === 'number' && Number.isFinite(value) ? String(value) : value
  return typeof raw === 'string' && RING_OK.test(raw) ? raw : ''
}

/**
 * The theme actually on screen. Match iPhone uses the light or dark pick,
 * so a "match system" device sends that resolved id, not the words "system".
 */
function currentThemeId() {
  let prefersDark = true
  try {
    prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  } catch {
    prefersDark = true
  }
  try {
    const id = resolveThemeId(getThemeSettings(), prefersDark)
    return THEME_OK.test(id) ? id : 'navy'
  } catch {
    return 'navy'
  }
}

/** IGDB image ids for ?c=: accepts raw ids or IGDB cover URLs, skips the rest. */
function linkCoverIds(covers) {
  if (!Array.isArray(covers)) return []
  const ids = []
  for (const entry of covers) {
    const raw = clean(entry == null ? '' : String(entry))
    const id = raw.includes('images.igdb.com') ? imageIdFromCoverUrl(raw) : raw
    if (id && COVER_ID_OK.test(id)) ids.push(id)
    if (ids.length === MAX_LINK_COVERS) break
  }
  return ids
}

/**
 * Public https link to a share landing page, or '' when SITE_URL is not set
 * (or the thing has no id). Callers share text without a link in that case.
 *
 * Everything in the query is optional and is all the website ever knows about
 * what was shared (it never fetches anything): ?t= names it on the landing
 * page and in the link preview, ?s= is the preview's one line, ?c= is up to
 * three IGDB cover ids for the preview picture. ?th= is the sharer's resolved
 * theme. ?kw= is the kind line, ?i= the art icon (tro, gem, ring), ?n= ring
 * digits, ?pl= the pill. Achievement links also keep ?pv=, ?gm= and ?cl= so
 * the app can open that game or collection.
 *
 * @param {'review'|'list'|'question'|'profile'|'game'|'post'|'achievements'} kind
 * @param {string} id   review / list / question / game / post id, or a username
 * @param {{ title?: string, subtitle?: string, covers?: string[], kicker?: string, icon?: 'tro'|'gem'|'ring', number?: string|number, pill?: string, provider?: string, gameId?: string, collectionId?: string }} [opts]
 *   covers: IGDB image ids or IGDB cover URLs.
 *   provider, gameId and collectionId are kept only for achievements.
 * @returns {string}
 */
export function siteLink(kind, id, {
  title,
  subtitle,
  covers,
  kicker,
  icon,
  number,
  pill,
  provider,
  gameId,
  collectionId,
} = {}) {
  const origin = readSiteUrl()
  const segment = LINK_SEGMENT[kind]
  const value = id == null ? '' : String(id).trim()
  if (!origin || !segment || !value) return ''
  const base = `${origin}/${segment}/${encodeURIComponent(value)}`
  const label = cleanText(title, MAX_LINK_TITLE)
  const line = cleanText(subtitle, MAX_LINK_SUBTITLE)
  const kindWord = cleanText(kicker, MAX_LINK_KICKER)
  const pillText = cleanText(pill, MAX_LINK_PILL)
  const iconId = choice(icon, ICONS)
  const ring = linkRing(number)
  const coverIds = linkCoverIds(covers)
  const themeId = currentThemeId()
  const query = [
    label && `t=${encodeURIComponent(label)}`,
    line && `s=${encodeURIComponent(line)}`,
    coverIds.length > 0 && `c=${coverIds.join(',')}`,
    themeId && `th=${encodeURIComponent(themeId)}`,
    iconId && `i=${iconId}`,
    ring && `n=${ring}`,
    pillText && `pl=${encodeURIComponent(pillText)}`,
    kindWord && `kw=${encodeURIComponent(kindWord)}`,
  ]
  if (kind === 'achievements') {
    const platform = choice(provider, PLATFORMS)
    const game = exactId(gameId)
    const collection = exactId(collectionId)
    if (platform) query.push(`pv=${platform}`)
    if (game) query.push(`gm=${encodeURIComponent(game)}`)
    if (collection) query.push(`cl=${encodeURIComponent(collection)}`)
  }
  const parts = query.filter(Boolean)
  return parts.length ? `${base}?${parts.join('&')}` : base
}

/**
 * Link to the site root. Used for invites, which carry ?ref=<userId>.
 * '' when SITE_URL is not set. Invites never carry ?th= — the preview is Navy.
 */
export function siteRootLink(params) {
  const origin = readSiteUrl()
  if (!origin) return ''
  const query = params ? new URLSearchParams(params).toString() : ''
  return query ? `${origin}/?${query}` : origin
}

/** mailto: link to support, or '' when SUPPORT_EMAIL is not set. */
export function supportMailto(subject) {
  if (!SUPPORT_EMAIL) return ''
  return subject
    ? `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}`
    : `mailto:${SUPPORT_EMAIL}`
}
