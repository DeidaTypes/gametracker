import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LuLayers } from 'react-icons/lu'
import { coverUrl, coverSizeForDisplay, imageIdFromCoverUrl } from '../services/igdbImage'
import { getSizedImageUrl } from '../services/imageUtils'
import { coverColorCss, resolveCover } from '../utils/listCover'
import './ListArt.css'

/** Words never draw on art narrower than this. */
const WORDS_MIN_W = 100
const STACK_SLOTS = ['left', 'right']

function tierFor(w) {
  if (w >= 120) return 'l'
  if (w >= 60) return 'm'
  return 's'
}

/** One URL per cover for every layer it appears in, so the blur and glow reuse the fetch. */
export function artCoverSrc(image, w) {
  if (!image) return null
  const displayPx = Math.round((w || 0) * 0.5)
  const imageId = imageIdFromCoverUrl(image)
  if (imageId) return coverUrl(imageId, coverSizeForDisplay(displayPx))
  return getSizedImageUrl(image, Math.max(displayPx, 1))
}

/**
 * The art's width in px: `size` when it is a number, otherwise measured
 * once per change with ResizeObserver (layout width, so a pressed or
 * rising tile doesn't re-measure).
 */
function useArtWidth(size) {
  const ref = useRef(null)
  const fixed = typeof size === 'number' ? size : null
  const [measured, setMeasured] = useState(null)

  useLayoutEffect(() => {
    if (fixed != null) return undefined
    const el = ref.current
    if (!el) return undefined
    const read = (width) => {
      const next = Math.round(width)
      setMeasured((prev) => (prev === next ? prev : next))
    }
    read(el.offsetWidth)
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (entry) read(entry.contentRect.width)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [fixed])

  return [ref, fixed ?? measured]
}

function CoverImg({ src, eager }) {
  if (!src) return null
  return (
    <img
      src={src}
      alt=""
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
    />
  )
}

function Cover({ game, w, eager, className = '', style }) {
  return (
    <span className={`list-art__cover ${className}`} style={style}>
      <CoverImg src={artCoverSrc(game.image, w)} eager={eager} />
    </span>
  )
}

function Covers({ art, w, eager }) {
  const { layout, games } = art

  if (layout === 'stack') {
    const [lead, ...behind] = games
    return (
      <>
        {behind.map((game, i) => (
          <Cover
            key={game.id}
            game={game}
            w={w}
            className={`list-art__cover--behind list-art__cover--${STACK_SLOTS[i]}`}
          />
        ))}
        <Cover game={lead} w={w} eager={eager} className="list-art__cover--lead" />
      </>
    )
  }

  if (layout === 'spot') {
    return <Cover game={games[0]} w={w} eager={eager} className="list-art__cover--lead" />
  }

  if (layout === 'shelf') {
    const n = games.length
    const step = n > 1 ? (98 - 32 - 2) / (n - 1) : 0
    return games.map((game, i) => (
      <Cover
        key={game.id}
        game={game}
        w={w}
        eager={eager && i === 0}
        style={{ left: `${n > 1 ? 2 + i * step : 34}%`, zIndex: i + 1 }}
      />
    ))
  }

  if (layout === 'grid' || layout === 'wall') {
    return (
      <span className={`list-art__${layout}`}>
        {games.map((game, i) => (
          <Cover key={game.id} game={game} w={w} eager={eager && i === 0} />
        ))}
      </span>
    )
  }

  return null
}

function Background({ art, w, eager }) {
  const { bg } = art
  if (bg.kind === 'color') {
    return (
      <>
        <span className="list-art__fill" style={{ background: coverColorCss(bg.a) }} />
        <span className="list-art__shine" />
      </>
    )
  }
  if (bg.kind === 'grad') {
    return (
      <span
        className="list-art__fill"
        style={{ background: `linear-gradient(145deg, ${coverColorCss(bg.a)}, ${coverColorCss(bg.b)})` }}
      />
    )
  }
  if (!art.lead) return null
  return (
    <>
      <span className="list-art__bg">
        <CoverImg src={artCoverSrc(art.lead.image, w)} eager={eager} />
      </span>
      <span className="list-art__vignette" />
    </>
  )
}

function Words({ text, scrim }) {
  const { style, pos, value, sub } = text
  return (
    <>
      {scrim ? <span className={`list-art__scrim list-art__scrim--${pos}`} /> : null}
      <span className={`list-art__words list-art__words--${style} list-art__words--${pos}`} aria-hidden="true">
        <span className="list-art__t">
          {style === 'echo' ? (
            <>
              <span className="list-art__echo list-art__echo--far">{value}</span>
              <span className="list-art__echo list-art__echo--near">{value}</span>
            </>
          ) : null}
          {value}
        </span>
        {sub ? <span className="list-art__sub">{sub}</span> : null}
      </span>
    </>
  )
}

/**
 * ListArt — a list's cover, rendered from resolveCover(list) at any size.
 *
 * Every measurement derives from the art's width (--art-w): the component
 * measures it (size 'tile' fills its container) or takes it from a numeric
 * `size`. No container query units (the iOS target is 15.6).
 *
 * Props:
 *   list       normalized list (games, cover, coverText, coverSubtext, coverImageUrl)
 *   size       'tile' (fills its container) or a width in px
 *   showWords  default true; words never draw under 100 W
 *   eager      the lead cover loads eagerly (art above the fold)
 *   className
 */
export default function ListArt({ list, size = 'tile', showWords = true, eager = false, className = '' }) {
  const [ref, w] = useArtWidth(size)
  const art = useMemo(() => resolveCover(list), [list])

  const width = w || 0
  const words = showWords && art.text && width >= WORDS_MIN_W ? art.text : null
  // Behind words on art backgrounds and over covers; only Shelf with words
  // on top of a color has nothing under them.
  const scrim = !!words && (art.bg.kind === 'art' || art.layout !== 'shelf' || words.pos !== 'top')

  const classes = [
    'list-art',
    `list-art--${art.layout}`,
    `list-art--fx-${art.effect}`,
    art.ink === 'dark' ? 'list-art--ink-dark' : '',
    art.empty ? 'list-art--empty' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  const style = {
    '--art-bg-blur': `${width < WORDS_MIN_W ? 10 : 20}px`,
    '--art-glow-blur': `${Math.round(width * 0.09)}px`,
  }
  if (w) style['--art-w'] = `${w}px`
  if (typeof size === 'number') style.width = `${size}px`

  const name = list?.name ? `${list.name} cover` : 'List cover'

  return (
    <div
      ref={ref}
      className={classes}
      style={style}
      data-tier={tierFor(width)}
      data-words={words ? words.pos : undefined}
      role="img"
      aria-label={name}
    >
      <Background art={art} w={width} eager={eager} />

      {art.empty ? (
        <span className="list-art__empty" aria-hidden="true">
          <LuLayers />
        </span>
      ) : null}

      {art.layout === 'photo' ? (
        <span className="list-art__photo">
          <CoverImg src={art.photoUrl} eager={eager} />
        </span>
      ) : null}

      {art.effect === 'glow' && art.lead && art.layout !== 'photo' ? (
        <span className="list-art__glow">
          <CoverImg src={artCoverSrc(art.lead.image, width)} eager={eager} />
        </span>
      ) : null}

      {!art.empty && art.layout !== 'photo' ? (
        <span className="list-art__layer">
          <Covers art={art} w={width} eager={eager} />
        </span>
      ) : null}

      {words ? <Words text={words} scrim={scrim} /> : null}

      {art.effect === 'grain' ? <span className="list-art__grain" /> : null}
    </div>
  )
}
