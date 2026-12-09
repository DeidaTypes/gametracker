import { createElement, forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { CARD_HEIGHT, CARD_WIDTH, shareImageDataUrl, whenShareImagesReady } from '../services/share'
import { currentShareTheme, shareThemeVars } from '../utils/shareTheme'
import ShareCardFrame from './ShareCardFrame'
import { siteLink } from '../config/site'
import { RARITY_LABEL, formatPercent, rarityTier } from '../utils/platformDisplay'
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
 * is invented: no cover, no description, no rarity or no date simply leaves
 * that part out. The medal is the trophy or gem; a real icon sits inside it
 * only when that image loaded.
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
    // Very rare and ultra rare use the journal accent, matching the gem medal.
    rare: tier === 'very' || tier === 'ultra',
    gameTitle: item?.gameTitle || '',
    unlockedOn: unlockedOn ? `Unlocked ${unlockedOn}` : '',
  }
}

function MedalIcon({ rare }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {rare ? (
        <>
          <path d="M6 3h12l4 6-10 12L2 9z" />
          <path d="M2 9h20M9 3l-1 6 4 12 4-12-1-6" />
        </>
      ) : (
        <path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3" />
      )}
    </svg>
  )
}

/**
 * AchievementShareCard: one unlock on the shared 1080×1350 frame.
 * Medal, name, description, rarity pill, then the game row. The footer
 * link is the player's achievements page, and only when there is one.
 */
const AchievementShareCard = forwardRef(function AchievementShareCard(
  { data, deepLinkUrl = '', themeId, onReady },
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
  const { kind, iconUrl, coverUrl, name, description, rarityLine, rare, gameTitle, unlockedOn } = data || {}
  const showGame = Boolean(coverUrl || gameTitle || unlockedOn)
  const medalClass = rare ? 'asc__medal asc__medal--rare' : 'asc__medal'
  const pillClass = rare ? 'asc__rarity asc__rarity--rare' : 'asc__rarity'

  return (
    <ShareCardFrame
      ref={rootRef}
      eyebrow={kind ? `${kind} unlocked` : ''}
      shortUrl={shortUrl}
      themeId={themeId}
    >
      <div className="asc">
        <div className={medalClass}>
          {iconUrl
            ? <img src={iconUrl} alt="" crossOrigin="anonymous" className="asc__medal-img" />
            : <MedalIcon rare={!!rare} />}
        </div>

        <h2 className="asc__name">{name}</h2>
        {description ? <p className="asc__desc">{description}</p> : null}
        {rarityLine ? <p className={pillClass}>{rarityLine}</p> : null}

        {showGame ? (
          <div className="asc__game">
            {coverUrl ? (
              <img src={coverUrl} alt="" crossOrigin="anonymous" className="asc__cover" />
            ) : null}
            <div className="asc__game-text">
              {gameTitle ? <p className="asc__game-title">{gameTitle}</p> : null}
              {unlockedOn ? <p className="asc__date">{unlockedOn}</p> : null}
            </div>
          </div>
        ) : null}
      </div>
    </ShareCardFrame>
  )
})

export default AchievementShareCard

/**
 * Render the card offscreen, capture it as a PNG, and share it.
 * The native sheet gets the picture and the link together.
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
  const themeId = currentShareTheme()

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
      root.render(createElement(AchievementShareCard, { data, deepLinkUrl, themeId, onReady: resolve }))
    })
    // Every image must be decoded before the capture, or the card exports
    // with an empty box where it should be.
    await whenShareImagesReady(host)
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    dataUrl = await toPng(host.firstElementChild, {
      cacheBust: true,
      pixelRatio: 1,
      backgroundColor: shareThemeVars(themeId)['--share-bg'],
    })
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
