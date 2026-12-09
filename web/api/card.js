/*
 * Link-preview picture for a shared link: a 1200 x 630 PNG in the sharer's
 * theme (th). Missing or unknown themes are Navy. Kind i (invite) is always
 * Navy and ignores th.
 *
 * Reads only the link's own values (k kind, t title, s one line, c up to three
 * IGDB cover ids, th theme, i art icon, n ring digits, pl pill, kw kind line)
 * and draws them; nothing is looked up. Covers come straight from IGDB's image
 * CDN. A cover that can't be loaded is left off. If the picture still can't be
 * drawn, the no-cover layout is used. It never answers with an error image.
 *
 * X puts its domain label over the bottom-left corner, so the bottom-left
 * 260 x 90 px stays empty in every layout.
 */
import { ImageResponse } from '@vercel/og'
import { themeColors } from './themes.js'

export const config = { runtime: 'edge' }

const WIDTH = 1200
const HEIGHT = 630
const KIND_WORD = {
  r: 'Review',
  l: 'List',
  g: 'Game',
  p: 'Post',
  q: 'Question',
  u: 'Profile',
  a: 'Achievements',
  i: 'Invite',
}
const FALLBACK_TITLE = {
  r: 'A review on Checkpoint',
  l: 'A list on Checkpoint',
  g: 'A game on Checkpoint',
  p: 'A post on Checkpoint',
  q: 'A question on Checkpoint',
  u: 'A profile on Checkpoint',
  a: 'Achievements on Checkpoint',
  i: 'An invite to Checkpoint',
}
const COVER_ID_OK = /^[A-Za-z0-9]{1,40}$/
const RING_OK = /^\d{1,3}$/
const MAX_TITLE = 100
const MAX_SUBTITLE = 120
const MAX_KIND_WORD = 60
const MAX_PILL = 40
const IMAGE_TIMEOUT_MS = 4000

const ICONS = {
  tro: ['M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3'],
  gem: ['M6 3h12l4 6-10 12L2 9z', 'M2 9h20M9 3l-1 6 4 12 4-12-1-6'],
}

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

function rgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function rgba(hex, alpha) {
  const [r, g, b] = rgb(hex)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function mix(hex, into, amount) {
  const a = rgb(hex)
  const b = rgb(into)
  const c = a.map((channel, i) => Math.round(channel * amount + b[i] * (1 - amount)))
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`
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

function coverImage(src, width, height, colors, style = {}) {
  return img(src, width, height, {
    borderRadius: 20,
    objectFit: 'cover',
    backgroundColor: colors.surface,
    boxShadow: '0 24px 48px rgba(0, 0, 0, 0.45)',
    ...style,
  })
}

function lineIcon(paths, color) {
  return {
    type: 'svg',
    props: {
      width: 120,
      height: 120,
      viewBox: '0 0 24 24',
      fill: 'none',
      children: paths.map((d) => ({
        type: 'path',
        props: {
          d,
          fill: 'none',
          stroke: color,
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        },
      })),
    },
  }
}

/* Round medal from the link-preview mockup (.medal): line icon in the theme primary. */
function medal(icon, colors) {
  const size = 264
  return div(
    {
      width: size,
      height: size,
      boxSizing: 'border-box',
      borderRadius: size / 2,
      borderWidth: 5,
      borderStyle: 'solid',
      borderColor: rgba(colors.primary, 0.6),
      backgroundColor: mix(colors.primary, colors.surface, 0.18),
      alignItems: 'center',
      justifyContent: 'center',
    },
    lineIcon(ICONS[icon], colors.primary)
  )
}

/* Progress ring (.ring). Satori has no conic-gradient, so the arc is a stroked
   circle. The turn matches the link-preview mockup's ring; it is not a stat.
   The digits in the middle are n. */
const RING_TURN = 0.62

function progressRing(value, colors) {
  const size = 264
  const inner = 223
  const stroke = (size - inner) / 2
  const radius = (size - stroke) / 2
  const center = size / 2
  const turn = 2 * Math.PI * radius
  return div(
    {
      width: size,
      height: size,
      position: 'relative',
      alignItems: 'center',
      justifyContent: 'center',
    },
    {
      type: 'svg',
      props: {
        width: size,
        height: size,
        viewBox: `0 0 ${size} ${size}`,
        children: [
          {
            type: 'circle',
            props: {
              cx: center,
              cy: center,
              r: radius,
              fill: 'none',
              stroke: rgba(colors.text, 0.12),
              strokeWidth: stroke,
            },
          },
          {
            type: 'circle',
            props: {
              cx: center,
              cy: center,
              r: radius,
              fill: 'none',
              stroke: colors.primary,
              strokeWidth: stroke,
              strokeDasharray: `${(RING_TURN * turn).toFixed(2)} ${turn.toFixed(2)}`,
              transform: `rotate(-90 ${center} ${center})`,
            },
          },
          {
            type: 'circle',
            props: { cx: center, cy: center, r: inner / 2, fill: colors.base },
          },
        ],
      },
    },
    div(
      {
        position: 'absolute',
        width: inner,
        height: inner,
        alignItems: 'center',
        justifyContent: 'center',
        color: colors.text,
        fontSize: value.length > 2 ? 72 : 96,
        fontWeight: 700,
      },
      value
    )
  )
}

/* ── Layout ─────────────────────────────────────────────────────────────── */

const ART_TOP = 115
const ART_HEIGHT = 400

function artFrame(node) {
  return div(
    {
      position: 'absolute',
      left: 80,
      top: ART_TOP,
      width: 324,
      height: ART_HEIGHT,
      alignItems: 'center',
      justifyContent: 'center',
    },
    node
  )
}

function art(covers, mascot, colors, icon, ringValue) {
  if (covers.length === 1) {
    return {
      textLeft: 444,
      node: div({ position: 'absolute', left: 80, top: ART_TOP }, coverImage(covers[0], 300, 400, colors)),
    }
  }
  if (covers.length > 1) {
    const [front, second, third] = covers
    const back = { position: 'absolute', top: 40 }
    return {
      textLeft: 540,
      node: div(
        { position: 'absolute', left: 60, top: ART_TOP, width: 420, height: ART_HEIGHT },
        third && coverImage(third, 240, 320, colors, { ...back, left: 0, transform: 'rotate(-8deg)' }),
        second && coverImage(second, 240, 320, colors, { ...back, left: 180, transform: 'rotate(8deg)' }),
        coverImage(front, 300, 400, colors, { position: 'absolute', left: 60, top: 0 })
      ),
    }
  }
  if (icon === 'tro' || icon === 'gem') {
    return { textLeft: 444, node: artFrame(medal(icon, colors)) }
  }
  if (icon === 'ring' && ringValue) {
    return { textLeft: 444, node: artFrame(progressRing(ringValue, colors)) }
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

function card({ kind, title, subtitle, kindWord, pill, covers, mascot, colors, icon, ringValue }) {
  const { textLeft, node } = art(covers, mascot, colors, icon, ringValue)
  return div(
    {
      position: 'relative',
      width: WIDTH,
      height: HEIGHT,
      backgroundColor: colors.base,
      color: colors.text,
      fontFamily: 'DM Sans',
    },
    div({
      position: 'absolute',
      left: 0,
      top: 0,
      width: WIDTH,
      height: HEIGHT,
      backgroundImage: `radial-gradient(70% 90% at 12% 40%, ${rgba(colors.primary, 0.24)} 0%, transparent 70%)`,
    }),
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
      div({ fontSize: 26, color: colors.muted, marginBottom: 12 }, kindWord),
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
            color: colors.muted,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          },
          children: subtitle,
        },
      },
      pill &&
        div(
          {
            alignSelf: 'flex-start',
            marginTop: 22,
            padding: '7px 22px',
            borderRadius: 99,
            backgroundColor: rgba(colors.primary, 0.14),
            color: colors.primary,
            fontSize: 25,
            fontWeight: 700,
            whiteSpace: 'nowrap',
          },
          pill
        )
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
  const kindWord = cleanText(params.get('kw'), MAX_KIND_WORD) || KIND_WORD[kind]
  const pill = cleanText(params.get('pl'), MAX_PILL)
  const iconParam = params.get('i')
  const icon =
    kind !== 'i' && (iconParam === 'tro' || iconParam === 'gem' || iconParam === 'ring') ? iconParam : ''
  const ringValue = RING_OK.test(params.get('n') || '') ? params.get('n') : ''
  // Invite cards are the brand, not the sharer's theme.
  const colors = themeColors(kind === 'i' ? 'navy' : params.get('th'))
  const maxCovers = kind === 'u' || kind === 'i' ? 0 : kind === 'l' || kind === 'a' ? 3 : 1
  const coverIds = maxCovers ? cleanCovers(params.get('c'), maxCovers) : []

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

  const draw = { kind, title, subtitle, kindWord, pill, mascot, colors, icon, ringValue }

  try {
    const body = await renderPng(card({ ...draw, covers }), fonts)
    return png(body, complete ? CACHE_LONG : CACHE_SHORT)
  } catch (err) {
    // A cover the renderer can't decode: draw the no-cover layout instead.
    console.error('[card] render failed, retrying without covers:', err)
  }
  try {
    const body = await renderPng(card({ ...draw, covers: [] }), fonts)
    return png(body, CACHE_SHORT)
  } catch (err) {
    console.error('[card] no-cover render failed:', err)
    return Response.redirect(`${url.origin}/icon.png`, 302)
  }
}
