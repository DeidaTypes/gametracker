import { forwardRef } from 'react'
import { currentShareTheme, shareThemeVars } from '../utils/shareTheme'
import './ShareCardFrame.css'

const MASCOT_SRC = '/brand/checkpoint-mascot-master.png'

/**
 * The one 1080×1350 frame for every share picture.
 *
 * Theme background, a soft glow of the theme primary, an optional eyebrow,
 * the card content, and a footer: mascot, "Checkpoint", and the short link
 * when there is one. No QR code. Variables are inline so the offscreen
 * capture does not read :root. Transitions and animations are off.
 *
 * Props:
 *   eyebrow   string   small line at the top. Omitted when empty.
 *   children  node     the card body
 *   shortUrl  string   link with the protocol stripped. Hidden when empty.
 *   themeId   string   defaults to the theme on screen
 */
const ShareCardFrame = forwardRef(function ShareCardFrame(
  { eyebrow = '', children, shortUrl = '', themeId },
  ref,
) {
  const id = themeId || currentShareTheme()
  const vars = shareThemeVars(id)

  return (
    <div
      ref={ref}
      className="scf"
      data-share-capture
      style={vars}
      aria-hidden="true"
    >
      <div className="scf__glow" />
      <div className="scf__in">
        {eyebrow ? <p className="scf__eyebrow">{eyebrow}</p> : null}
        <div className="scf__mid">{children}</div>
        <div className="scf__ft">
          <img
            src={MASCOT_SRC}
            alt=""
            className="scf__mascot"
            crossOrigin="anonymous"
            draggable={false}
          />
          <span className="scf__word">Checkpoint</span>
          {shortUrl ? <span className="scf__url">{shortUrl}</span> : null}
        </div>
      </div>
    </div>
  )
})

export default ShareCardFrame
