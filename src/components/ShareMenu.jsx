import React, { useState } from 'react'
import { LuLink, LuSend, LuShare2 } from 'react-icons/lu'
import MenuSheet from './MenuSheet'
import DmShareSheet from './DmShareSheet'
import { showToast } from './Toast'
import { siteLink } from '../config/site'
import { shareContent } from '../utils/share'

const TITLES = Object.freeze({
  review: 'Share review',
  list: 'Share list',
  game: 'Share game',
  post: 'Share post',
})

/**
 * Opens the iPhone share sheet. The native plugin is called directly so that
 * cancelling it ends the action: shareContent() treats a cancel as "plugin
 * unavailable" and would fall through to a second share sheet. Everything
 * else (web, no plugin) goes through shareContent's normal cascade.
 */
async function openShareSheet({ title, text, url }) {
  const payload = {}
  if (title) payload.title = title
  if (text) payload.text = text
  if (url) payload.url = url

  let nativeReady = false
  try {
    const { Share } = await import('@capacitor/share')
    const can = await Share.canShare()
    if (can?.value) {
      nativeReady = true
      await Share.share({ ...payload, dialogTitle: 'Share' })
      return
    }
  } catch (err) {
    // Cancelling the sheet is a normal outcome, not a failure.
    if (nativeReady) {
      if (/cancel/i.test(err?.message || '')) return
      showToast("Couldn't share that", 'error', null, null, null, { sub: 'Try again' })
      return
    }
  }

  const result = await shareContent({ ...payload, dialogTitle: 'Share' })
  if (result?.method === 'clipboard') {
    showToast('Link copied', 'success', null, null, 'link')
  } else if (result?.method === 'failed') {
    showToast("Couldn't share that", 'error', null, null, null, { sub: 'Try again' })
  }
}

/**
 * ShareMenu — the one Share menu for a review, a list, a game or a post.
 *
 *   Share…            iPhone share sheet (only when there is a link)
 *   Copy link         (only when there is a link)
 *   Send in Checkpoint  the DM picker (DmShareSheet), always
 *
 * Props:
 *   isOpen, onClose
 *   kind        'review' | 'list' | 'game' | 'post'
 *   id          review / list / game / post id (becomes the link)
 *   title       what the link is called (goes into ?t=)
 *   subtitle    the link preview's one line (goes into ?s=)
 *   covers      IGDB cover URLs or ids for the link preview (goes into ?c=)
 *   text        the share text, e.g. "Hades on Checkpoint"
 *   canLink     false hides the link rows (private list). Also false in
 *               effect when no site is configured (siteLink returns '').
 *   attachment  the card DmShareSheet sends
 *   menuTitle   optional sheet title, replaces the "Share …" title
 *   extraItems  optional MenuSheet rows, appended after a divider
 *
 * Opening and closing is in-page state only: no navigation, no URL change.
 */
export default function ShareMenu({
  isOpen,
  onClose,
  kind,
  id,
  title,
  subtitle,
  covers,
  text,
  canLink = false,
  attachment = null,
  menuTitle,
  extraItems,
}) {
  const [dmOpen, setDmOpen] = useState(false)

  const url = siteLink(kind, id, { title, subtitle, covers })
  const linkable = !!canLink && !!url

  const handleShare = () => {
    openShareSheet({ title, text, url })
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      showToast('Link copied', 'success', null, null, 'link')
    } catch {
      showToast("Couldn't copy the link", 'error', null, null, null, { sub: 'Try again' })
    }
  }

  const items = [
    ...(linkable
      ? [
          {
            icon: <LuShare2 size={18} />,
            label: 'Share\u2026',
            detail: 'Messages, X, any app',
            onClick: handleShare,
          },
          { icon: <LuLink size={18} />, label: 'Copy link', onClick: handleCopy },
        ]
      : []),
    {
      icon: <LuSend size={18} />,
      label: 'Send in Checkpoint',
      onClick: () => setDmOpen(true),
    },
    ...(extraItems?.length ? [{ divider: true }, ...extraItems] : []),
  ]

  return (
    <>
      <MenuSheet
        isOpen={isOpen}
        onClose={onClose}
        title={menuTitle || TITLES[kind] || 'Share'}
        items={items}
      />
      <DmShareSheet
        isOpen={dmOpen}
        onClose={() => setDmOpen(false)}
        attachment={attachment}
      />
    </>
  )
}
