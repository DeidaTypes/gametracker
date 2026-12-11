import React, { useEffect, useRef, useState } from 'react'
import { LuLink, LuSend, LuShare2 } from 'react-icons/lu'
import MenuSheet from './MenuSheet'
import DmShareSheet from './DmShareSheet'
import { MOTION } from '../motion/xMotion'
import { showToast } from './Toast'
import { siteLink } from '../config/site'
import { shareContent } from '../utils/share'

const TITLES = Object.freeze({
  review: 'Share review',
  list: 'Share list',
  game: 'Share game',
  post: 'Share post',
  profile: 'Share profile',
  question: 'Share question',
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
 *   Share…            iPhone share sheet (when there is a link), or the
 *                     screen's own share when it passes onShare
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
 *   onShare     optional () => void. A screen that already shares something
 *               of its own (a picture card, a plain text share) passes it
 *               here: "Share…" then runs it instead of the iPhone sheet,
 *               and shows even when there is no link. It is called exactly
 *               as the screen called it before.
 *   layer       'base' (default) or 'top'. 'top' opens the menu above a
 *               CenteredModal, for a screen that is itself a popup.
 *   onSendOpenChange  optional (open: boolean) => void, told when the friend
 *               picker opens and closes (so a popup under it can leave
 *               Escape to the picker).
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
  onShare,
  layer = 'base',
  onSendOpenChange,
}) {
  const [dmOpen, setDmOpen] = useState(false)
  const [dmQueued, setDmQueued] = useState(false)

  const reportSendOpen = useRef(onSendOpenChange)
  reportSendOpen.current = onSendOpenChange
  const firstReport = useRef(true)
  useEffect(() => {
    // Nothing to report on mount: the picker starts closed.
    if (firstReport.current) {
      firstReport.current = false
      return
    }
    reportSendOpen.current?.(dmOpen)
  }, [dmOpen])

  useEffect(() => {
    if (!dmQueued || isOpen) return undefined
    const id = window.setTimeout(() => {
      setDmOpen(true)
      setDmQueued(false)
    }, MOTION.sheetOut)
    return () => window.clearTimeout(id)
  }, [dmQueued, isOpen])

  const openDmPicker = () => {
    onClose()
    setDmQueued(true)
  }

  const url = siteLink(kind, id, { title, subtitle, covers })
  const linkable = !!canLink && !!url

  const handleShare = () => {
    if (onShare) {
      onShare()
      return
    }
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
    ...(linkable || onShare
      ? [
          {
            icon: <LuShare2 size={18} />,
            label: 'Share\u2026',
            detail: 'Messages, X, any app',
            onClick: handleShare,
          },
        ]
      : []),
    ...(linkable
      ? [{ icon: <LuLink size={18} />, label: 'Copy link', onClick: handleCopy }]
      : []),
    {
      icon: <LuSend size={18} />,
      label: 'Send in Checkpoint',
      onClick: openDmPicker,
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
        layer={layer}
      />
      <DmShareSheet
        isOpen={dmOpen}
        onClose={() => setDmOpen(false)}
        attachment={attachment}
        layer={layer}
      />
    </>
  )
}
