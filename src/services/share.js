import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { siteLink } from '../config/site'
import { currentShareTheme, shareThemeVars } from '../utils/shareTheme'

/**
 * Share Service — branded deep-linked card engine.
 *
 * Two public surfaces:
 *   shareCard({ variant, data, title })
 *     Renders a BrandedShareCard offscreen, captures it to PNG, then
 *     shares the picture. On the iPhone app the native sheet gets the
 *     picture and the link in one call. Web Share drops the link when a
 *     file is attached, so there the link goes in the share text.
 *
 *   shareImageDataUrl(dataUrl, { title, url, filename })
 *     Lower-level helper: takes an already-captured data URL and runs
 *     the same share cascade. Used by CompletionCelebration and anywhere
 *     that already has a PNG.
 *
 * Links:
 *   Every link is built by src/config/site.js (siteLink) from VITE_SITE_URL:
 *     review    →  <site>/r/:reviewId
 *     list      →  <site>/l/:listId
 *     question  →  <site>/q/:questionId
 *     profile   →  <site>/u/:username
 *   Those are landing pages in /web that open the app via checkpoint://.
 *   When VITE_SITE_URL is not set there is no link: the card is still shared,
 *   without a QR code or URL. Games have no landing page, so no link either.
 *
 * QR codes are not drawn on cards. buildQrDataUrl stays exported for
 * anything else that still wants one.
 */

// Card dimensions (portrait 4:5, Instagram-safe)
export const CARD_WIDTH = 1080
export const CARD_HEIGHT = 1350

/**
 * Build the public link for a given target, or '' when there is none
 * (site not configured, or the target type has no landing page).
 */
export function buildDeepLinkUrl(target) {
  switch (target?.type) {
    case 'review':
      return siteLink('review', target.id)
    case 'profile':
      return siteLink('profile', target.username)
    case 'list':
      return siteLink('list', target.id)
    case 'question':
      return siteLink('question', target.id)
    default:
      return ''
  }
}

/**
 * Generate a QR code data URL for `text`.
 * Returns null on failure so callers can render without a QR.
 */
export async function buildQrDataUrl(text) {
  try {
    const QRCode = (await import('qrcode')).default
    return await QRCode.toDataURL(text, {
      width: 160,
      margin: 1,
      color: {
        dark: '#f0f3fa',
        light: '#00000000',
      },
    })
  } catch (err) {
    console.warn('[share] QR generation failed:', err)
    return null
  }
}

/**
 * Render a BrandedShareCard variant offscreen and capture it as a PNG.
 *
 * @param {object} opts
 * @param {'game-score'|'profile-dna'|'favorites-shelf'|'quotable-review'} opts.variant
 * @param {object}  opts.data      Real data for the variant (no fabricated values)
 * @param {object}  opts.target    { type, id|username } for deep-link + QR
 * @returns {Promise<string>}      PNG data URL
 */
/** Resolve every image inside `root` before a capture. A failure is skipped. */
export async function whenShareImagesReady(root) {
  if (!root) return
  const imgs = Array.from(root.querySelectorAll('img'))
  await Promise.all(imgs.map((img) => (
    typeof img.decode === 'function' ? img.decode().catch(() => {}) : Promise.resolve()
  )))
}

export async function captureCard({ variant, data, target }) {
  const { toPng } = await import('html-to-image')
  // Lazy-import the card component (keeps the service a plain .js file)
  const BrandedShareCard = (await import('../components/BrandedShareCard')).default

  const deepLinkUrl = buildDeepLinkUrl(target)
  const themeId = currentShareTheme()

  // Mount an offscreen host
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

  // Render and wait for the card's onReady callback
  const root = createRoot(host)
  let dataUrl = null
  try {
    await new Promise((resolve) => {
      root.render(
        createElement(BrandedShareCard, {
          variant,
          data,
          deepLinkUrl,
          themeId,
          onReady: resolve,
        })
      )
    })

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

  return dataUrl
}

function shareWasCanceled(err) {
  if (!err) return false
  if (err.name === 'AbortError') return true
  return /cancel/i.test(String(err.message || err))
}

/**
 * The iPhone share sheet can carry a file and a link in one call.
 * Writes the PNG into the cache and hands both to the native plugin.
 * Returns null when this isn't the native app.
 */
async function shareNativePicture(dataUrl, { title, url, filename }) {
  const { Capacitor } = await import('@capacitor/core')
  if (!Capacitor.isNativePlatform()) return null
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([
    import('@capacitor/filesystem'),
    import('@capacitor/share'),
  ])
  const can = await Share.canShare()
  if (!can?.value) return null
  const comma = typeof dataUrl === 'string' ? dataUrl.indexOf(',') : -1
  const data = comma >= 0 ? dataUrl.slice(comma + 1) : ''
  if (!data) return null
  const safe = String(filename || 'checkpoint-card.png').replace(/[^\w.-]+/g, '-')
  const path = `shares/${Date.now()}-${safe}`
  const { uri } = await Filesystem.writeFile({
    path,
    data,
    directory: Directory.Cache,
    recursive: true,
  })
  try {
    const payload = { title, files: [uri], dialogTitle: 'Share' }
    // `url` is the link item. `text` repeats it so a target that drops the
    // link item when a file is attached (Messages) still gets a tappable link.
    if (url) {
      payload.url = url
      payload.text = url
    }
    await Share.share(payload)
    return { method: 'capacitor-file' }
  } finally {
    Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => {})
  }
}

/**
 * Web Share payload. Where the browser accepts a file and a link together,
 * send both. Where it does not (iPhone Safari drops `url` once `files` is
 * set), send the picture and put the link in the text.
 */
function webSharePayload(file, title, url) {
  const picture = { files: [file], title }
  if (!url) return picture
  const withLink = { ...picture, url, text: url }
  if (typeof navigator.canShare === 'function' && navigator.canShare(withLink)) return withLink
  return { ...picture, text: url }
}

/**
 * Share a PNG data URL via:
 *   1. Capacitor Share with the picture and the link (native app)
 *   2. Web Share API with the picture, and the link when the browser allows it
 *   3. Browser download (<a download>)
 *
 * @param {string}  dataUrl
 * @param {object}  opts
 * @param {string}  opts.title
 * @param {string}  [opts.url]     Link to include; omitted when there is none
 * @param {string}  [opts.filename]
 * @returns {Promise<{ method: string }>}
 */
export async function shareImageDataUrl(dataUrl, { title = 'Checkpoint', url = '', filename = 'checkpoint-card.png' } = {}) {
  try {
    const native = await shareNativePicture(dataUrl, { title, url, filename })
    if (native) return native
  } catch (err) {
    if (shareWasCanceled(err)) return { method: 'aborted' }
  }

  // Convert data URL to File for the Web Share API
  let file = null
  try {
    const res = await fetch(dataUrl)
    const blob = await res.blob()
    file = new File([blob], filename, { type: 'image/png' })
  } catch {
    // If conversion fails, skip file sharing paths
  }

  if (
    file &&
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    navigator.canShare?.({ files: [file] })
  ) {
    try {
      await navigator.share(webSharePayload(file, title, url))
      return { method: 'web-share-file' }
    } catch (e) {
      if (shareWasCanceled(e)) return { method: 'aborted' }
    }
  }

  // No picture could be attached. A link by itself is still worth sending.
  if (!file && url) {
    try {
      const { Share } = await import('@capacitor/share')
      const canShare = await Share.canShare()
      if (canShare?.value) {
        await Share.share({ title, url, dialogTitle: 'Share' })
        return { method: 'capacitor' }
      }
    } catch (err) {
      if (shareWasCanceled(err)) return { method: 'aborted' }
    }
  }

  // 3. Download the PNG
  if (typeof document !== 'undefined') {
    const a = document.createElement('a')
    a.href = dataUrl
    a.download = filename
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }
  return { method: 'download' }
}

/**
 * Full pipeline: capture a branded card then share it.
 *
 * @param {object} opts
 * @param {'game-score'|'profile-dna'|'favorites-shelf'|'quotable-review'} opts.variant
 * @param {object}  opts.data    Real data for the variant
 * @param {object}  opts.target  { type, id|username }
 * @param {string}  [opts.title] Share sheet title
 * @returns {Promise<{ method: string, dataUrl: string }>}
 */
export async function shareCard({ variant, data, target, title }) {
  const deepLinkUrl = buildDeepLinkUrl(target)
  const dataUrl = await captureCard({ variant, data, target })
  const result = await shareImageDataUrl(dataUrl, {
    title: title || 'Checkpoint',
    url: deepLinkUrl,
    filename: `checkpoint-${variant}.png`,
  })
  return { ...result, dataUrl }
}
