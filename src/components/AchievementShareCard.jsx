import { createElement, forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { buildQrDataUrl, CARD_HEIGHT, CARD_WIDTH, shareImageDataUrl } from '../services/share'
import { siteLink } from '../config/site'
import { RARITY_LABEL, formatPercent, rarityTier } from '../utils/platformDisplay'
// The frame (navy canvas, glow, footer with watermark + QR + link) and the
// cover / eyebrow / title styles all come from BrandedShareCard's own CSS, so
// this card is Navy under every app theme by construction (the same way
// QaShareCard is). The file below only adds the achievement layout, in
// --share-* tokens.
import './BrandedShareCard.css'
import './AchievementShareCard.css'

const IMAGE_WAIT_MS = 8000

/** The IGDB cover at the size a card wants (the game screen holds the small one). */
function bigCover(url) {
  return typeof url === 'string' ? url.replace('/t_cover_small/', '/t_cover_big/') : url
}

/**
 * The url when the image loads cleanly for a capture (CORS allowed), else
 * null. A card draws only what it can show: an image that would break the
 * export is left out instead of leaving a hole.
 */
function usableImage(url) {
  if (!url || typeof url !== 'string') return Promise.resolve(null)
  return new Promise((resolve) => {
    const img = new Image()
    const timer = window.setTimeout(() => resolve(null), IMAGE_WAIT_MS)
    const done = (value) => {
      window.clearTimeout(timer)
      resolve(value)
    }
    img.crossOrigin = 'anonymous'
    img.onload = () => done(url)
    img.onerror = () => done(null)
    img.src = url
  })
}

function formatUnlockedOn(iso) {
  if (!iso) return ''
  const when = new Date(iso)
  if (Number.isNaN(when.getTime())) return ''
  return when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * Everything the card shows, from the achievement already on screen. Nothing
 * is invented: no icon, no cover, no description, no rarity or no date simply
 * leaves that element out.
 */
export function buildAchievementShareData(item, { coverUrl = null, iconUrl = null } = {}) {
  const tier = rarityTier(item?.percent ?? null)
  const unlockedOn = formatUnlockedOn(item?.unlockedAt)
  return {
    kind: item?.provider === 'psn' ? 'Trophy' : 'Achievement',
    iconUrl: iconUrl || null,
    coverUrl: coverUrl || null,
    name: item?.name || '',
    description: item?.description || '',
    rarityLine: tier ? `${RARITY_LABEL[tier]} \u00b7 ${formatPercent(item.percent)} of players` : '',
    gameTitle: item?.gameTitle || '',
    unlockedOn: unlockedOn ? `Unlocked ${unlockedOn}` : '',
  }
}

/**
 * AchievementShareCard: 1080x1350 offscreen capture target for one unlock.
 * Same frame as QaShareCard, so the footer's QR + short link (the player's
 * profile) appear only when VITE_SITE_URL is set and the player has a handle.
 */
const AchievementShareCard = forwardRef(function AchievementShareCard(
  { data, deepLinkUrl = '', qrDataUrl = null, onReady },
  ref,
) {
  const rootRef = useRef(null)
  useImperativeHandle(ref, () => rootRef.current)

  useEffect(() => {
    if (typeof onReady !== 'function') return undefined
    const t = window.setTimeout(onReady, 120)
    return () => window.clearTimeout(t)
  }, [onReady])

  const shortUrl = deepLinkUrl.replace(/^https?:\/\//, '')
  const { kind, iconUrl, coverUrl, name, description, rarityLine, gameTitle, unlockedOn } = data || {}
  const showGame = Boolean(coverUrl || gameTitle || unlockedOn)

  return (
    <div ref={rootRef} className="bsc" aria-hidden="true">
      <div className="bsc__bg" />

      <div className="bsc__body">
        <div className="asc">
          <p className="bsc-shelf__eyebrow asc__eyebrow">{kind} unlocked</p>

          {iconUrl ? <img src={iconUrl} alt="" crossOrigin="anonymous" className="asc__icon" /> : null}

          <h2 className="bsc-quote__game-title asc__name">{name}</h2>
          {description ? <p className="asc__desc">{description}</p> : null}
          {rarityLine ? <p className="bsc-shelf__eyebrow asc__rarity">{rarityLine}</p> : null}

          {showGame ? (
            <div className="asc__game">
              {coverUrl ? (
                <img src={coverUrl} alt="" crossOrigin="anonymous" className="bsc-quote__cover asc__cover" />
              ) : null}
              <div className="asc__game-text">
                {gameTitle ? <p className="asc__game-title">{gameTitle}</p> : null}
                {unlockedOn ? <p className="asc__date">{unlockedOn}</p> : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="bsc__footer">
        <span className="bsc__watermark">Checkpoint</span>
        <div className="bsc__qr-wrap">
          {qrDataUrl ? <img src={qrDataUrl} alt="" crossOrigin="anonymous" className="bsc__qr" /> : null}
          <span className="bsc__url">{shortUrl}</span>
        </div>
      </div>
    </div>
  )
})

export default AchievementShareCard

/**
 * Render the card offscreen, capture it as a PNG, and run the app's normal
 * share cascade (Web Share with file -> Capacitor Share -> download).
 *
 * @param {object} item an unlocked achievement (name, description, iconUrl,
 *   percent, unlockedAt, gameTitle, provider)
 * @param {{ coverUrl?: string|null, username?: string|null }} [options]
 *   coverUrl: the matched game's cover (omitted when the game has none);
 *   username: the player's handle, for the footer's achievements link.
 * @returns {Promise<{ method: string, dataUrl: string }>}
 */
function achievementShareLink(item, username) {
  const who = typeof username === 'string' ? username.trim() : ''
  const kind = item?.provider === 'psn' ? 'Trophy' : 'Achievement'
  const gameTitle = item?.gameTitle || ''
  const unlockedOn = formatUnlockedOn(item?.unlockedAt)
  const tier = rarityTier(item?.percent ?? null)
  const rarityLine = tier ? `${RARITY_LABEL[tier]} \u00b7 ${formatPercent(item.percent)} of players` : ''
  return siteLink('achievements', who, {
    title: item?.name || '',
    kicker: gameTitle ? `${kind} \u00b7 ${gameTitle}` : kind,
    subtitle: who ? (unlockedOn ? `${who} unlocked this on ${unlockedOn}` : `${who} unlocked this`) : '',
    pill: rarityLine,
    icon: tier === 'very' || tier === 'ultra' ? 'gem' : 'tro',
    provider: item?.provider,
    gameId: item?.gameId,
  })
}

export async function shareAchievement(item, { coverUrl = null, username = null } = {}) {
  const { toPng } = await import('html-to-image')
  const [icon, cover] = await Promise.all([
    usableImage(item?.iconUrl),
    usableImage(bigCover(coverUrl)),
  ])
  const data = buildAchievementShareData(item, { coverUrl: cover, iconUrl: icon })
  const deepLinkUrl = achievementShareLink(item, username)
  const qrDataUrl = deepLinkUrl ? await buildQrDataUrl(deepLinkUrl) : null

  const host = document.createElement('div')
  host.style.cssText = [
    'position:fixed',
    'left:-9999px',
    'top:-9999px',
    `width:${CARD_WIDTH}px`,
    `height:${CARD_HEIGHT}px`,
    'pointer-events:none',
    'z-index:-1',
    'overflow:hidden',
  ].join(';')
  document.body.appendChild(host)

  const root = createRoot(host)
  let dataUrl = null
  try {
    await new Promise((resolve) => {
      root.render(createElement(AchievementShareCard, { data, deepLinkUrl, qrDataUrl, onReady: resolve }))
    })
    // Every image must be decoded before the capture, or the card exports
    // with an empty box where it should be.
    await Promise.all(
      Array.from(host.querySelectorAll('img')).map((img) =>
        typeof img.decode === 'function' ? img.decode().catch(() => {}) : Promise.resolve(),
      ),
    )
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    dataUrl = await toPng(host.firstElementChild, { cacheBust: true, pixelRatio: 1 })
  } finally {
    root.unmount()
    document.body.removeChild(host)
  }

  const result = await shareImageDataUrl(dataUrl, {
    title: item?.name || 'Achievement on Checkpoint',
    url: deepLinkUrl,
    filename: 'checkpoint-achievement.png',
  })
  return { ...result, dataUrl }
}
