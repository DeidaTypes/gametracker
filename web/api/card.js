/*
 * Link-preview picture for a shared link: a 1200 x 630 PNG, always Navy.
 *
 * Reads only the link's own values (k kind, t title, s one line, c up to three
 * IGDB cover ids) and draws them; nothing is looked up. Covers come straight
 * from IGDB's image CDN. If a cover can't be loaded the card falls back to the
 * mascot layout; it never answers with an error image.
 *
 * X puts its domain label over the bottom-left corner, so the bottom-left
 * 260 x 90 px stays empty in every layout.
 */
import { ImageResponse } from '@vercel/og'

export const config = { runtime: 'edge' }

/* Navy values from web/style.css (which mirrors the app's theme.css). */
const COLOR = {
  base: '#0a0f1f',
  surface: '#131a35',
  text: '#f0f3fa',
  muted: '#94a8d4',
  cobalt: '#3b82f6',
}

const WIDTH = 1200
const HEIGHT = 630
const KIND_WORD = { r: 'Review', l: 'List', g: 'Game', p: 'Post', q: 'Question', u: 'Profile' }
const FALLBACK_TITLE = {
  r: 'A review on Checkpoint',
  l: 'A list on Checkpoint',
  g: 'A game on Checkpoint',
  p: 'A post on Checkpoint',
  q: 'A question on Checkpoint',
  u: 'A profile on Checkpoint',
}
const COVER_ID_OK = /^[A-Za-z0-9]{1,40}$/
const MAX_TITLE = 100
const MAX_SUBTITLE = 120
const IMAGE_TIMEOUT_MS = 4000

const CACHE_LONG = 'public, max-age=86400, s-maxage=604800, immutable'
const CACHE_SHORT = 'public, max-age=300, s-maxage=300'

function cleanText(value, max) {
  if (typeof value !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max).trim()
}

function cleanCovers(value, max) {
  if (typeof value !== 'string') return []
  return value
    .split(',')
    .map((id) => id.trim())
    .filter((id) => COVER_ID_OK.test(id))
    .slice(0, max)
}

async function fetchBytes(url, { image = false } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) return null
    if (image && !/^image\//.test(res.headers.get('content-type') || '')) return null
    return await res.arrayBuffer()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

let assets = null

/** Fonts and mascot, bundled with this function and loaded once. */
function loadAssets() {
  if (!assets) {
    assets = Promise.all([
      fetchBytes(new URL('../fonts/dm-sans-latin-400-normal.woff', import.meta.url)),
      fetchBytes(new URL('../fonts/dm-sans-latin-700-normal.woff', import.meta.url)),
      fetchBytes(new URL('../icon.png', import.meta.url)),
    ]).then(([regular, bold, mascot]) => {
      const loaded = { regular, bold, mascot }
      if (!regular || !bold || !mascot) assets = null
      return loaded
    })
  }
  return assets
}

/* ── Element helpers (satori takes plain { type, props } objects) ───────── */

function div(style, ...children) {
  return {
    type: 'div',
    props: { style: { display: 'flex', ...style }, children: children.filter(Boolean) },
  }
}

function img(src, width, height, style = {}) {
  return { type: 'img', props: { src, width, height, style: { width, height, ...style } } }
}

function coverImage(src, width, height, style = {}) {
  return img(src, width, height, {
    borderRadius: 20,
    objectFit: 'cover',
    backgroundColor: COLOR.surface,
    boxShadow: '0 24px 48px rgba(0, 0, 0, 0.45)',
    ...style,
  })
}

/* ── Layout ─────────────────────────────────────────────────────────────── */

const ART_TOP = 115
const ART_HEIGHT = 400

function art(covers, mascot) {
  if (covers.length === 1) {
    return {
      textLeft: 444,
      node: div({ position: 'absolute', left: 80, top: ART_TOP }, coverImage(covers[0], 300, 400)),
    }
  }
  if (covers.length > 1) {
    const [front, second, third] = covers
    const back = { position: 'absolute', top: 40 }
    return {
      textLeft: 540,
      node: div(
        { position: 'absolute', left: 60, top: ART_TOP, width: 420, height: ART_HEIGHT },
        third && coverImage(third, 240, 320, { ...back, left: 0, transform: 'rotate(-8deg)' }),
        second && coverImage(second, 240, 320, { ...back, left: 180, transform: 'rotate(8deg)' }),
        coverImage(front, 300, 400, { position: 'absolute', left: 60, top: 0 })
      ),
    }
  }
  return {
    textLeft: 384,
    node: mascot
      ? div(
          { position: 'absolute', left: 100, top: (HEIGHT - 220) / 2 },
          img(mascot, 220, 220, { borderRadius: 48 })
        )
      : null,
  }
}

function card({ kind, title, subtitle, covers, mascot }) {
  const { textLeft, node } = art(covers, mascot)
  return div(
    {
      position: 'relative',
      width: WIDTH,
      height: HEIGHT,
      backgroundColor: COLOR.base,
      color: COLOR.text,
      fontFamily: 'DM Sans',
    },
    node,
    div(
      { position: 'absolute', top: 48, right: 64, alignItems: 'center' },
      mascot && img(mascot, 56, 56, { marginRight: 16, borderRadius: 12 }),
      div({ fontSize: 30, fontWeight: 700, letterSpacing: '-0.02em' }, 'Checkpoint')
    ),
    div(
      {
        position: 'absolute',
        left: textLeft,
        right: 80,
        top: ART_TOP,
        height: ART_HEIGHT,
        flexDirection: 'column',
        justifyContent: 'center',
      },
      div({ fontSize: 26, color: COLOR.muted, marginBottom: 12 }, KIND_WORD[kind]),
      {
        type: 'div',
        props: {
          style: {
            display: 'block',
            fontSize: 60,
            fontWeight: 700,
            lineHeight: 1.12,
            letterSpacing: '-0.02em',
            lineClamp: 2,
            overflow: 'hidden',
          },
          children: title,
        },
      },
      subtitle && {
        type: 'div',
        props: {
          style: {
            display: 'block',
            marginTop: 20,
            fontSize: 30,
            color: COLOR.muted,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          },
          children: subtitle,
        },
      }
    )
  )
}

async function renderPng(element, fonts) {
  // An empty fonts list would replace @vercel/og's built-in font with nothing.
  const options = fonts.length ? { width: WIDTH, height: HEIGHT, fonts } : { width: WIDTH, height: HEIGHT }
  const response = new ImageResponse(element, options)
  return response.arrayBuffer()
}

function png(body, cache) {
  return new Response(body, {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': cache },
  })
}

export default async function handler(request) {
  const url = new URL(request.url)
  const params = url.searchParams
  const kind = KIND_WORD[params.get('k')] ? params.get('k') : 'u'
  const title = cleanText(params.get('t'), MAX_TITLE) || FALLBACK_TITLE[kind]
  const subtitle = cleanText(params.get('s'), MAX_SUBTITLE)
  const coverIds = kind === 'u' ? [] : cleanCovers(params.get('c'), kind === 'l' ? 3 : 1)

  const [{ regular, bold, mascot }, ...coverBytes] = await Promise.all([
    loadAssets(),
    ...coverIds.map((id) =>
      fetchBytes(`https://images.igdb.com/igdb/image/upload/t_cover_big_2x/${id}.jpg`, {
        image: true,
      })
    ),
  ])

  const covers = coverBytes.filter(Boolean)
  const complete = covers.length === coverIds.length && regular && bold && mascot
  const fonts = [
    regular && { name: 'DM Sans', data: regular, weight: 400, style: 'normal' },
    bold && { name: 'DM Sans', data: bold, weight: 700, style: 'normal' },
  ].filter(Boolean)

  try {
    const body = await renderPng(card({ kind, title, subtitle, covers, mascot }), fonts)
    return png(body, complete ? CACHE_LONG : CACHE_SHORT)
  } catch (err) {
    // A cover the renderer can't decode: draw the no-cover layout instead.
    console.error('[card] render failed, retrying without covers:', err)
  }
  try {
    const body = await renderPng(card({ kind, title, subtitle, covers: [], mascot }), fonts)
    return png(body, CACHE_SHORT)
  } catch (err) {
    console.error('[card] no-cover render failed:', err)
    return Response.redirect(`${url.origin}/icon.png`, 302)
  }
}
