import { createElement, forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { coverUrlFromImageId } from '../../services/igdb'
import { CARD_HEIGHT, CARD_WIDTH, shareImageDataUrl, whenShareImagesReady } from '../../services/share'
import { currentShareTheme, shareThemeVars } from '../../utils/shareTheme'
import ShareCardFrame from '../../components/ShareCardFrame'
import { siteLink } from '../../config/site'
import { displayNameFor } from './qaFormat'
import '../../components/BrandedShareCard.css'
import './QaShareCard.css'

export const SPOILER_LINE = 'Answer hidden \u2014 spoilers'
const MAX_ANSWER_CHARS = 360

/** First lines of an answer, cut at a word boundary. */
function answerExcerpt(body) {
  const text = String(body || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  if (text.length <= MAX_ANSWER_CHARS) return text
  const cut = text.slice(0, MAX_ANSWER_CHARS)
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > MAX_ANSWER_CHARS * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}\u2026`
}

/**
 * Everything the card shows, from the question payload already on screen.
 * Nothing is invented: a missing cover is a blank cover box, a missing name
 * is no byline, and a spoiler (answer or question) never gets its text drawn.
 */
export function buildQaShareData(question, answer) {
  const spoiler = !!(answer?.is_spoiler || question?.is_spoiler)
  const name = answer?.author_deleted ? null : displayNameFor(answer?.author)
  return {
    coverUrl: question?.game_cover_image_id
      ? coverUrlFromImageId(question.game_cover_image_id, 'cover_big')
      : null,
    gameTitle: question?.game_title || '',
    questionTitle: question?.title || '',
    answerText: spoiler ? null : answerExcerpt(answer?.body),
    spoiler,
    authorName: name,
  }
}

/**
 * QaShareCard — a best answer on the shared 1080×1350 frame.
 * The footer link is the question, and only when there is one.
 */
const QaShareCard = forwardRef(function QaShareCard(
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
  const { coverUrl, gameTitle, questionTitle, answerText, spoiler, authorName } = data || {}

  return (
    <ShareCardFrame
      ref={rootRef}
      eyebrow="Best answer on Checkpoint"
      shortUrl={shortUrl}
      themeId={themeId}
    >
      <div className="qsc">
        <div className="bsc-quote__header qsc__header">
          {coverUrl ? (
            <img src={coverUrl} alt="" crossOrigin="anonymous" className="bsc-quote__cover" />
          ) : (
            <div className="bsc-quote__cover bsc-shelf__cover--fallback" />
          )}
          <div className="bsc-quote__game-info qsc__info">
            {gameTitle ? <p className="qsc__game">{gameTitle}</p> : null}
            <h2 className="bsc-quote__game-title qsc__question">{questionTitle}</h2>
          </div>
        </div>

        {spoiler ? (
          <p className="qsc__hidden">{SPOILER_LINE}</p>
        ) : answerText ? (
          <p className="bsc-quote__text qsc__answer">{answerText}</p>
        ) : null}

        {authorName ? <p className="bsc-quote__byline qsc__byline">&mdash; {authorName}</p> : null}
      </div>
    </ShareCardFrame>
  )
})

export default QaShareCard

/**
 * Render the card offscreen, capture it as a PNG, and share it.
 * The native sheet gets the picture and the link together. The link is
 * the question's landing page and exists only when SITE_URL is set.
 *
 * @returns {Promise<{ method: string, dataUrl: string }>}
 */
export async function shareQaBestAnswer(question, answer) {
  const { toPng } = await import('html-to-image')
  const data = buildQaShareData(question, answer)
  const deepLinkUrl = siteLink('question', question?.id, { title: question?.title })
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
      root.render(createElement(QaShareCard, { data, deepLinkUrl, themeId, onReady: resolve }))
    })
    // The cover must be decoded before the capture, or the card exports with
    // an empty cover box.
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
    title: question?.title || 'Best answer on Checkpoint',
    url: deepLinkUrl,
    filename: 'checkpoint-best-answer.png',
  })
  return { ...result, dataUrl }
}
