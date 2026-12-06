import React, { useState } from 'react'
import { LuChevronRight } from 'react-icons/lu'
import MenuSheet from './MenuSheet'
import { showToast } from './Toast'
import { PLATFORM_ICONS } from './platformIcons'
import { PLATFORM_NAMES, formatCount } from '../utils/platformDisplay'
import './ProfilePlatformsLink.css'

function isNum(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function joinDetail(parts) {
  const text = parts.filter(Boolean).join(' · ')
  return text || undefined
}

/** The second line of a Platforms row. */
function detailFor(row) {
  const stats = row.stats && typeof row.stats === 'object' ? row.stats : {}
  const handle = row.handle || null

  if (row.provider === 'nintendo') return handle || undefined
  if (!row.achievementsVisible) return handle || undefined

  if (row.provider === 'steam') {
    return joinDetail([handle, `${formatCount(row.unlocked)} achievements`])
  }
  if (row.provider === 'psn') {
    return joinDetail([
      handle,
      isNum(stats.trophy_level)
        ? `Trophy level ${formatCount(stats.trophy_level)}`
        : `${formatCount(row.unlocked)} trophies`,
    ])
  }
  if (row.provider === 'xbox') {
    return joinDetail([
      handle,
      isNum(stats.gamerscore)
        ? `${formatCount(stats.gamerscore)} Gamerscore`
        : `${formatCount(row.unlocked)} achievements`,
    ])
  }
  return handle || undefined
}

async function copyFriendCode(code) {
  try {
    await navigator.clipboard.writeText(code)
    showToast('Friend code copied')
  } catch (err) {
    console.error('[platforms] copy failed:', err)
    showToast("Couldn't copy", 'error')
  }
}

/**
 * "Platforms >" in the profile's links line. Opens a MenuSheet that lists
 * every linked platform the viewer may see. An achievements row opens that
 * platform's tab on the Achievements page; Nintendo copies the friend code.
 *
 * Opening the sheet is in-page state, never a route.
 */
function ProfilePlatformsLink({ rows, onOpenPlatform }) {
  const [open, setOpen] = useState(false)

  const items = (rows || []).map((row) => {
    const Icon = PLATFORM_ICONS[row.provider]
    const base = {
      icon: Icon ? <Icon size={18} aria-hidden="true" /> : undefined,
      label: PLATFORM_NAMES[row.provider] || row.provider,
      detail: detailFor(row),
    }

    if (row.provider === 'nintendo') {
      const code = row.handle || ''
      return { ...base, onClick: code ? () => copyFriendCode(code) : undefined }
    }
    if (row.achievementsVisible) {
      return { ...base, chevron: true, onClick: () => onOpenPlatform?.(row.provider) }
    }
    return base
  })

  return (
    <>
      <button type="button" className="profile-platforms-link" onClick={() => setOpen(true)}>
        <span>Platforms</span>
        <LuChevronRight size={16} aria-hidden="true" />
      </button>
      <MenuSheet
        isOpen={open}
        onClose={() => setOpen(false)}
        title="Platforms"
        items={items}
      />
    </>
  )
}

export default ProfilePlatformsLink
