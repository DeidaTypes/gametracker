import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronRight, Gamepad2, GamepadDirectional, Monitor } from 'lucide-react'
import { LuCheck, LuExternalLink, LuEye, LuEyeOff, LuInfo, LuPencil, LuRefreshCw, LuTrash2, LuUnlink } from 'react-icons/lu'
import { useAuth } from '../contexts/AuthContext'
import SettingsHeader from '../components/SettingsHeader'
import { SettingsGroup, SettingsRow, SettingsSwitchRow } from '../components/SettingsRows'
import InlineErrorBanner from '../components/InlineErrorBanner'
import MenuSheet from '../components/MenuSheet'
import CenteredModal from '../components/CenteredModal'
import PsnLinkModal from '../components/PsnLinkModal'
import { Arrive } from '../components/motion/ContentSwap'
import { useConfirmSheet } from '../components/ConfirmSheet'
import { showToast } from '../components/Toast'
import { formatActivityDate } from '../utils/formatActivityDate'
import { hapticImpact, hapticSuccess } from '../utils/haptics'
import {
  connectSteam,
  connectXbox,
  disconnectPlatform,
  getMyPlatformSettings,
  getPlatformAccounts,
  refreshPlatform,
  setMyPlatformSettings,
  setNintendoFriendCode,
  setPlatformDisplay,
  setProfilePlatform,
} from '../services/platformService'
import './Settings.css'
import './qa/qaComposerModal.css'
import '../components/forms/forms.css'
import './SettingsConnected.css'

const PLATFORMS_CHANGED_EVENT = 'platforms:changed'

// "On your profile" lists the achievement platforms, in this order.
const PROFILE_CHOICES = [
  { provider: 'steam', label: 'Steam' },
  { provider: 'psn', label: 'PlayStation' },
  { provider: 'xbox', label: 'Xbox' },
]
const PLATFORM_LINK_EVENT = 'app:platform-link'
const STEAM_PRIVACY_URL = 'https://steamcommunity.com/my/edit/settings'

const POLL_MS = 3000
const POLL_MAX = 20
const SYNCING = new Set(['pending', 'syncing'])

const STEAM_ERRORS = {
  already_linked: 'That Steam account is linked to another Checkpoint account',
  expired: 'That took too long. Try again.',
}

const XBOX_ERRORS = {
  already_linked: 'That Xbox account is linked to another Checkpoint account',
  expired: 'That took too long. Try again.',
  xbox_unavailable: 'Xbox sign-in is busy. Try again in a few minutes.',
}

const XBOX_PRIVACY_HELP =
  'Your Xbox privacy settings hide your achievements. Let everyone see your game history in Xbox privacy settings, then refresh.'

const FOOTER =
  'Checkpoint never sees your passwords. Achievements sync when your game details and trophies are public.'

const PSN_PRIVACY_NOTE = 'Set Trophies to Anyone in your PlayStation privacy settings.'

function formatDigits(digits) {
  return digits.match(/.{1,4}/g)?.join('-') ?? ''
}

function syncedLabel(timestamp) {
  const when = formatActivityDate(timestamp)
  if (!when) return 'Synced'
  if (when === 'just now') return 'Synced just now'
  if (/^\d+[mhd]$/.test(when)) return `Synced ${when} ago`
  return `Synced ${when}`
}

/**
 * One platform row: the whole row is one button.
 *
 * Not linked: `goLabel` ("Connect", "Add") in accent, then a chevron.
 * Linked: only the chevron. `dot` puts the green "linked" dot before the
 * second line. `busy` (a link in progress) draws the row without a button.
 */
function PlatformRow({ Icon, title, sub, subTone = 'normal', dot = false, goLabel = null, onOpen, busy = false }) {
  const Root = onOpen && !busy ? 'button' : 'div'
  return (
    <Root
      type={Root === 'button' ? 'button' : undefined}
      className={`conn-row${Root === 'button' ? ' conn-row--tappable' : ''}`}
      onClick={Root === 'button' ? onOpen : undefined}
    >
      <span className="conn-row__well" aria-hidden="true">
        <Icon size={21} strokeWidth={1.75} />
      </span>
      <span className="conn-row__text">
        <span className="conn-row__title">{title}</span>
        <span
          className={`conn-row__sub${subTone === 'secondary' ? ' conn-row__sub--secondary' : ''}`}
          aria-live="polite"
        >
          {dot && <span className="conn-row__dot" aria-hidden="true" />}
          {sub}
        </span>
      </span>
      {Root === 'button' && (
        <span className="conn-row__go">
          {goLabel && <span className="conn-row__go-label">{goLabel}</span>}
          <ChevronRight className="conn-row__chevron" size={18} strokeWidth={1.75} aria-hidden="true" />
        </span>
      )}
    </Root>
  )
}

function SkeletonSections() {
  return (
    <div className="conn-sections" aria-hidden="true">
      <SettingsGroup title="Platforms">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="conn-row conn-row--skeleton">
            <span className="skeleton conn-sk-well" />
            <span className="conn-row__text">
              <span className="skeleton conn-sk-title" />
              <span className="skeleton conn-sk-sub" />
            </span>
            <span className="skeleton conn-sk-go" />
          </div>
        ))}
      </SettingsGroup>
      <SettingsGroup title="Privacy">
        <div className="settings-row conn-switch-sk">
          <span className="skeleton conn-sk-label" />
          <span className="skeleton conn-sk-switch" />
        </div>
      </SettingsGroup>
    </div>
  )
}

function FriendCodeModal({ isOpen, onClose, initialDigits }) {
  const [digits, setDigits] = useState('')
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const inputRef = useRef(null)
  // Read once per open: a refetch behind the popup must not reset typing.
  const initialRef = useRef(initialDigits)
  initialRef.current = initialDigits

  useEffect(() => {
    if (!isOpen) return
    setDigits(initialRef.current)
    setError(null)
    setSaving(false)
    // CenteredModal holds this focus until its enter has finished.
    inputRef.current?.focus()
  }, [isOpen])

  const canSave = digits.length === 12 && !saving

  const handleSave = async () => {
    if (!canSave) return
    hapticImpact('Light')
    setSaving(true)
    try {
      await setNintendoFriendCode(`SW-${formatDigits(digits)}`)
      onClose()
    } catch (err) {
      if (err?.message === 'bad_friend_code') {
        setError("That friend code isn't valid")
      } else {
        console.error('[settings/connected] friend code save failed:', err)
        showToast("Couldn't save friend code", 'error')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <CenteredModal isOpen={isOpen} onClose={onClose} ariaLabel="Nintendo friend code" maxWidth={360} steady>
      <div className="qa-cmp-topbar">
        <button className="qa-cmp-topbar-cancel" onClick={onClose} type="button">
          Cancel
        </button>
        <span className="qa-cmp-topbar-title">Nintendo friend code</span>
        <button
          className={`qa-cmp-topbar-post${!canSave ? ' qa-cmp-topbar-post--disabled' : ''}`}
          onClick={handleSave}
          disabled={!canSave}
          aria-disabled={!canSave}
          type="button"
        >
          {saving ? <span className="qa-cmp-post-spinner" aria-label="Saving" /> : 'Save'}
        </button>
      </div>

      <div className="cm-scroll conn-modal">
        <label className={`conn-code${error ? ' conn-code--error' : ''}`}>
          <span className="conn-code__prefix" aria-hidden="true">SW-</span>
          <input
            ref={inputRef}
            className="conn-code__input"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
            placeholder="0000-0000-0000"
            aria-label="Friend code, 12 digits"
            aria-invalid={error ? true : undefined}
            value={formatDigits(digits)}
            onChange={(e) => {
              setDigits(e.target.value.replace(/\D/g, '').slice(0, 12))
              setError(null)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSave()
            }}
          />
        </label>
        {error && (
          <p className="form-field__error" role="alert">
            {error}
          </p>
        )}
      </div>
    </CenteredModal>
  )
}

/** The check at the right of an "On your profile" row. Always 18px wide, so no chevron appears. */
function ProfileCheck({ selected }) {
  return (
    <span className="conn-check">
      {selected && <LuCheck size={18} role="img" aria-label="Selected" />}
    </span>
  )
}

function SettingsConnected() {
  const { user } = useAuth()
  const userId = user?.id || null

  const [accounts, setAccounts] = useState([])
  const [settings, setSettings] = useState({ show_achievements: true })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [steamStep, setSteamStep] = useState(null) // null | 'connecting' | 'syncing'
  const [xboxStep, setXboxStep] = useState(null) // null | 'connecting' | 'syncing'
  const [psnStep, setPsnStep] = useState(null) // null | 'syncing'
  const [sheet, setSheet] = useState(null) // null | 'steam' | 'psn' | 'xbox' | 'nintendo'
  const [codeOpen, setCodeOpen] = useState(false)
  const [psnOpen, setPsnOpen] = useState(false)
  const [confirm, confirmSheet] = useConfirmSheet()

  const aliveRef = useRef(true)
  const loadedRef = useRef(false)
  const pendingWrites = useRef(0)
  const mainWrites = useRef(0)
  const writeChain = useRef(Promise.resolve())
  const pollCount = useRef(0)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  const refresh = useCallback(async () => {
    if (!userId) return
    try {
      const [rows, mine] = await Promise.all([getPlatformAccounts(userId), getMyPlatformSettings()])
      if (!aliveRef.current) return
      loadedRef.current = true
      // A profile-platform write in flight owns profile_main until it lands or rolls back.
      setAccounts((prev) =>
        mainWrites.current === 0
          ? rows
          : rows.map((row) => ({
              ...row,
              profile_main:
                prev.find((a) => a.provider === row.provider)?.profile_main ?? row.profile_main,
            })),
      )
      // A switch write in flight owns the value until it lands or rolls back.
      if (pendingWrites.current === 0) setSettings(mine)
      setLoadError(false)
    } catch (err) {
      console.error('[settings/connected] load failed:', err)
      // A failed refetch keeps what is on screen; only a first load shows the banner.
      if (aliveRef.current && !loadedRef.current) setLoadError(true)
    } finally {
      if (aliveRef.current) setLoading(false)
    }
  }, [userId])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    const onChanged = () => refresh()
    window.addEventListener(PLATFORMS_CHANGED_EVENT, onChanged)
    window.addEventListener(PLATFORM_LINK_EVENT, onChanged)
    return () => {
      window.removeEventListener(PLATFORMS_CHANGED_EVENT, onChanged)
      window.removeEventListener(PLATFORM_LINK_EVENT, onChanged)
    }
  }, [refresh])

  const steam = accounts.find((a) => a.provider === 'steam') || null
  const psn = accounts.find((a) => a.provider === 'psn') || null
  const xbox = accounts.find((a) => a.provider === 'xbox') || null
  const nintendo = accounts.find((a) => a.provider === 'nintendo') || null
  const steamSyncing = Boolean(steam) && SYNCING.has(steam.sync_status) && !steamStep
  const psnSyncing = Boolean(psn) && SYNCING.has(psn.sync_status) && !psnStep
  const xboxSyncing = Boolean(xbox) && SYNCING.has(xbox.sync_status) && !xboxStep
  const anySyncing = steamSyncing || psnSyncing || xboxSyncing

  // A sync that is still running (after a refresh, or a reopened app) is
  // re-read every few seconds, for a minute at most.
  useEffect(() => {
    if (!anySyncing) {
      pollCount.current = 0
      return undefined
    }
    if (pollCount.current >= POLL_MAX) return undefined
    const id = setTimeout(() => {
      pollCount.current += 1
      refresh()
    }, POLL_MS)
    return () => clearTimeout(id)
  }, [anySyncing, accounts, refresh])

  // ── Steam ────────────────────────────────────────────────────────────────

  const handleConnectSteam = async () => {
    if (steamStep) return
    hapticImpact('Light')
    setSteamStep('connecting')
    try {
      const result = await connectSteam((step) => {
        if (step === 'syncing' && aliveRef.current) setSteamStep('syncing')
      })
      if (result?.cancelled) return
      if (result?.error) {
        showToast(STEAM_ERRORS[result.error] || "Couldn't connect Steam", 'error')
        return
      }
      hapticSuccess()
    } catch (err) {
      console.error('[settings/connected] steam connect failed:', err)
      showToast("Couldn't connect Steam", 'error')
    } finally {
      if (aliveRef.current) setSteamStep(null)
      refresh()
    }
  }

  // ── Xbox ─────────────────────────────────────────────────────────────────

  const handleConnectXbox = async () => {
    if (xboxStep) return
    hapticImpact('Light')
    setXboxStep('connecting')
    try {
      const result = await connectXbox((step) => {
        if (step === 'syncing' && aliveRef.current) setXboxStep('syncing')
      })
      if (result?.cancelled) return
      if (result?.error) {
        showToast(XBOX_ERRORS[result.error] || "Couldn't connect Xbox", 'error')
        return
      }
      hapticSuccess()
    } catch (err) {
      console.error('[settings/connected] xbox connect failed:', err)
      showToast("Couldn't connect Xbox", 'error')
    } finally {
      if (aliveRef.current) setXboxStep(null)
      refresh()
    }
  }

  const handleRefreshPlatform = (provider, name) => async () => {
    hapticImpact('Light')
    try {
      await refreshPlatform(provider)
    } catch (err) {
      console.error(`[settings/connected] ${provider} refresh failed:`, err)
      showToast(`Couldn't refresh ${name}`, 'error')
    }
  }

  const handleDisconnectPlatform = (provider, name, message) => async () => {
    const ok = await confirm({
      title: `Disconnect ${name}?`,
      message,
      confirmLabel: 'Disconnect',
      cancelLabel: 'Cancel',
      destructive: true,
    })
    if (!ok) return
    const previous = accounts
    setAccounts((rows) => rows.filter((a) => a.provider !== provider))
    try {
      await disconnectPlatform(provider)
    } catch (err) {
      console.error(`[settings/connected] ${provider} disconnect failed:`, err)
      setAccounts(previous)
      showToast(`Couldn't disconnect ${name}`, 'error')
    }
  }

  const openSteamPrivacy = () => {
    hapticImpact('Light')
    window.open(STEAM_PRIVACY_URL, '_blank', 'noopener')
  }

  // ── PlayStation ──────────────────────────────────────────────────────────

  const handleConnectPsn = () => {
    if (psnStep) return
    hapticImpact('Light')
    setPsnOpen(true)
  }

  // The link landed: the popup closes and the row shows the first sync.
  const handlePsnLinked = () => {
    if (!aliveRef.current) return
    setPsnOpen(false)
    setPsnStep('syncing')
    refresh()
  }

  const handlePsnSettled = () => {
    if (aliveRef.current) setPsnStep(null)
    hapticSuccess()
    refresh()
  }

  // ── Shared ───────────────────────────────────────────────────────────────

  const handleToggleDisplay = async (account) => {
    hapticImpact('Light')
    const previous = accounts
    const show = !account.show_on_profile
    setAccounts((rows) =>
      rows.map((a) => (a.provider === account.provider ? { ...a, show_on_profile: show } : a)),
    )
    try {
      await setPlatformDisplay(account.provider, { show, sort: account.sort_order })
    } catch (err) {
      console.error('[settings/connected] display change failed:', err)
      setAccounts(previous)
      showToast("Couldn't update", 'error', null, null, null, { sub: 'Try again' })
    }
  }

  // Which platform leads the profile card. provider null = All platforms.
  const handleSelectMain = async (provider) => {
    hapticImpact('Light')
    const previous = accounts
    const current = accounts.find((a) => a.profile_main)?.provider ?? null
    if (current === provider) return
    setAccounts((rows) =>
      rows.map((a) => ({ ...a, profile_main: provider !== null && a.provider === provider })),
    )
    mainWrites.current += 1
    try {
      await setProfilePlatform(provider)
    } catch (err) {
      console.error('[settings/connected] profile platform change failed:', err)
      setAccounts(previous)
      showToast("Couldn't save", 'error')
    } finally {
      mainWrites.current -= 1
    }
  }

  const handleRemoveNintendo = async () => {
    hapticImpact('Medium')
    const previous = accounts
    setAccounts((rows) => rows.filter((a) => a.provider !== 'nintendo'))
    try {
      await setNintendoFriendCode('')
    } catch (err) {
      console.error('[settings/connected] friend code remove failed:', err)
      setAccounts(previous)
      showToast("Couldn't remove friend code", 'error')
    }
  }

  const handleToggleAchievements = (next) => {
    setSettings((prev) => ({ ...prev, show_achievements: next }))
    pendingWrites.current += 1
    // Serialised so fast taps land in order.
    writeChain.current = writeChain.current
      .then(() => setMyPlatformSettings({ show_achievements: next }))
      .catch((err) => {
        console.error('[settings/connected] switch write failed:', err)
        setSettings((prev) => ({ ...prev, show_achievements: !next }))
        showToast("Couldn't update", 'error', null, null, null, { sub: 'Try again' })
      })
      .finally(() => {
        pendingWrites.current -= 1
      })
  }

  // ── Rows ─────────────────────────────────────────────────────────────────

  const openSheet = (which) => () => {
    hapticImpact('Light')
    setSheet(which)
  }

  const linkedName = (account, fallback) => account.handle || fallback

  let steamRow
  if (steamStep || !steam) {
    steamRow = (
      <PlatformRow
        Icon={Monitor}
        title="Steam"
        sub={
          steamStep === 'connecting'
            ? 'Connecting...'
            : steamStep === 'syncing'
              ? 'Syncing your games...'
              : 'Sign in on Steam'
        }
        busy={Boolean(steamStep)}
        goLabel="Connect"
        onOpen={handleConnectSteam}
      />
    )
  } else if (steam.sync_status === 'private') {
    steamRow = (
      <PlatformRow
        Icon={Monitor}
        title="Steam"
        sub="Game details are private"
        subTone="secondary"
        onOpen={openSheet('steam')}
      />
    )
  } else if (steam.sync_status === 'error') {
    steamRow = (
      <PlatformRow
        Icon={Monitor}
        title="Steam"
        sub="Couldn't sync. Tap to try again."
        onOpen={openSheet('steam')}
      />
    )
  } else if (SYNCING.has(steam.sync_status)) {
    steamRow = (
      <PlatformRow Icon={Monitor} title="Steam" sub="Syncing your games..." onOpen={openSheet('steam')} />
    )
  } else {
    steamRow = (
      <PlatformRow
        Icon={Monitor}
        title="Steam"
        sub={`${linkedName(steam, 'Steam')} · ${syncedLabel(steam.last_synced_at)}`}
        dot
        onOpen={openSheet('steam')}
      />
    )
  }

  let psnRow
  if (psnStep || !psn) {
    psnRow = (
      <PlatformRow
        Icon={Gamepad2}
        title="PlayStation"
        sub={psnStep ? 'Syncing your trophies...' : 'Use your PSN ID'}
        busy={Boolean(psnStep)}
        goLabel="Connect"
        onOpen={handleConnectPsn}
      />
    )
  } else if (psn.sync_status === 'private') {
    psnRow = (
      <PlatformRow
        Icon={Gamepad2}
        title="PlayStation"
        sub="Trophies are private"
        subTone="secondary"
        onOpen={openSheet('psn')}
      />
    )
  } else if (psn.sync_status === 'error') {
    psnRow = (
      <PlatformRow
        Icon={Gamepad2}
        title="PlayStation"
        sub="Couldn't sync. Tap to try again."
        onOpen={openSheet('psn')}
      />
    )
  } else if (SYNCING.has(psn.sync_status)) {
    psnRow = (
      <PlatformRow Icon={Gamepad2} title="PlayStation" sub="Syncing your trophies..." onOpen={openSheet('psn')} />
    )
  } else {
    psnRow = (
      <PlatformRow
        Icon={Gamepad2}
        title="PlayStation"
        sub={`${linkedName(psn, 'PlayStation')} · ${syncedLabel(psn.last_synced_at)}`}
        dot
        onOpen={openSheet('psn')}
      />
    )
  }

  let xboxRow
  if (xboxStep || !xbox) {
    xboxRow = (
      <PlatformRow
        Icon={Gamepad2}
        title="Xbox"
        sub={
          xboxStep === 'connecting'
            ? 'Connecting...'
            : xboxStep === 'syncing'
              ? 'Syncing your achievements...'
              : 'Sign in with Xbox'
        }
        busy={Boolean(xboxStep)}
        goLabel="Connect"
        onOpen={handleConnectXbox}
      />
    )
  } else if (xbox.sync_status === 'private') {
    xboxRow = (
      <PlatformRow
        Icon={Gamepad2}
        title="Xbox"
        sub="Achievements are private"
        subTone="secondary"
        onOpen={openSheet('xbox')}
      />
    )
  } else if (xbox.sync_status === 'error') {
    xboxRow = (
      <PlatformRow
        Icon={Gamepad2}
        title="Xbox"
        sub="Couldn't sync. Tap to try again."
        onOpen={openSheet('xbox')}
      />
    )
  } else if (SYNCING.has(xbox.sync_status)) {
    xboxRow = (
      <PlatformRow Icon={Gamepad2} title="Xbox" sub="Syncing your achievements..." onOpen={openSheet('xbox')} />
    )
  } else {
    xboxRow = (
      <PlatformRow
        Icon={Gamepad2}
        title="Xbox"
        sub={`${linkedName(xbox, 'Xbox')} · ${syncedLabel(xbox.last_synced_at)}`}
        dot
        onOpen={openSheet('xbox')}
      />
    )
  }

  const nintendoRow = nintendo ? (
    <PlatformRow
      Icon={GamepadDirectional}
      title="Nintendo"
      sub={nintendo.handle ? `Friend code · ${nintendo.handle}` : 'Friend code'}
      dot
      onOpen={openSheet('nintendo')}
    />
  ) : (
    <PlatformRow
      Icon={GamepadDirectional}
      title="Nintendo"
      sub="Add your friend code"
      goLabel="Add"
      onOpen={() => {
        hapticImpact('Light')
        setCodeOpen(true)
      }}
    />
  )

  const steamItems = steam
    ? [
        {
          icon: <LuRefreshCw size={18} aria-hidden="true" />,
          label: 'Refresh now',
          onClick: handleRefreshPlatform('steam', 'Steam'),
        },
        {
          icon: steam.show_on_profile ? <LuEyeOff size={18} aria-hidden="true" /> : <LuEye size={18} aria-hidden="true" />,
          label: steam.show_on_profile ? 'Hide from my profile' : 'Show on my profile',
          onClick: () => handleToggleDisplay(steam),
        },
        {
          icon: <LuUnlink size={18} aria-hidden="true" />,
          label: 'Disconnect',
          destructive: true,
          onClick: handleDisconnectPlatform(
            'steam',
            'Steam',
            'Your Steam achievements leave Checkpoint. Your Library stays.',
          ),
        },
      ]
    : []

  // A private Steam profile used to have a "Fix" button on its row; the row is
  // one button now, so the same link lives first in the sheet.
  if (steam?.sync_status === 'private') {
    steamItems.unshift({
      icon: <LuExternalLink size={18} aria-hidden="true" />,
      label: 'Open Steam privacy settings',
      onClick: openSteamPrivacy,
    })
  }

  const psnItems = psn
    ? [
        {
          icon: <LuRefreshCw size={18} aria-hidden="true" />,
          label: 'Refresh now',
          onClick: handleRefreshPlatform('psn', 'PlayStation'),
        },
        {
          icon: psn.show_on_profile ? <LuEyeOff size={18} aria-hidden="true" /> : <LuEye size={18} aria-hidden="true" />,
          label: psn.show_on_profile ? 'Hide from my profile' : 'Show on my profile',
          onClick: () => handleToggleDisplay(psn),
        },
        {
          icon: <LuUnlink size={18} aria-hidden="true" />,
          label: 'Disconnect',
          destructive: true,
          onClick: handleDisconnectPlatform(
            'psn',
            'PlayStation',
            'Your trophies leave Checkpoint. Your Library stays.',
          ),
        },
      ]
    : []

  const xboxItems = xbox
    ? [
        {
          icon: <LuRefreshCw size={18} aria-hidden="true" />,
          label: 'Refresh now',
          onClick: handleRefreshPlatform('xbox', 'Xbox'),
        },
        {
          icon: xbox.show_on_profile ? <LuEyeOff size={18} aria-hidden="true" /> : <LuEye size={18} aria-hidden="true" />,
          label: xbox.show_on_profile ? 'Hide from my profile' : 'Show on my profile',
          onClick: () => handleToggleDisplay(xbox),
        },
        {
          icon: <LuUnlink size={18} aria-hidden="true" />,
          label: 'Disconnect',
          destructive: true,
          onClick: handleDisconnectPlatform(
            'xbox',
            'Xbox',
            'Your Xbox achievements leave Checkpoint. Your Library stays.',
          ),
        },
      ]
    : []

  // Steam's private-profile item opens a settings page. Xbox has no such page
  // to open, so the same slot is a locked row that only explains the fix.
  if (xbox?.sync_status === 'private') {
    xboxItems.unshift({
      icon: <LuInfo size={18} aria-hidden="true" />,
      label: 'Xbox privacy settings',
      detail: XBOX_PRIVACY_HELP,
      disabled: true,
    })
  }

  const nintendoItems = nintendo
    ? [
        {
          icon: <LuPencil size={18} aria-hidden="true" />,
          label: 'Edit friend code',
          onClick: () => {
            hapticImpact('Light')
            setCodeOpen(true)
          },
        },
        {
          icon: nintendo.show_on_profile ? <LuEyeOff size={18} aria-hidden="true" /> : <LuEye size={18} aria-hidden="true" />,
          label: nintendo.show_on_profile ? 'Hide from my profile' : 'Show on my profile',
          onClick: () => handleToggleDisplay(nintendo),
        },
        {
          icon: <LuTrash2 size={18} aria-hidden="true" />,
          label: 'Remove',
          destructive: true,
          onClick: handleRemoveNintendo,
        },
      ]
    : []

  const choices = PROFILE_CHOICES.filter((c) => accounts.some((a) => a.provider === c.provider))
  const mainProvider =
    choices.find((c) => accounts.find((a) => a.provider === c.provider)?.profile_main)?.provider ?? null

  const initialDigits = String(nintendo?.handle || '').replace(/\D/g, '').slice(0, 12)

  return (
    <div className="settings-page">
      <SettingsHeader title="Connected accounts" />

      <div className="settings-page__body">
        {loadError ? (
          <InlineErrorBanner
            message="Couldn't load. Tap to retry."
            onRetry={() => {
              setLoadError(false)
              setLoading(true)
              refresh()
            }}
          />
        ) : (
          <Arrive ready={!loading} placeholder={<SkeletonSections />}>
            <div className="conn-sections">
              <SettingsGroup title="Platforms">
                {steamRow}
                {psnRow}
                {xboxRow}
                {nintendoRow}
              </SettingsGroup>
              {psn?.sync_status === 'private' && !psnStep && (
                <p className="conn-note text-caption">{PSN_PRIVACY_NOTE}</p>
              )}

              {choices.length > 0 && (
                <SettingsGroup title="On your profile">
                  <SettingsRow
                    label="All platforms"
                    onClick={() => handleSelectMain(null)}
                    trailing={<ProfileCheck selected={mainProvider === null} />}
                  />
                  {choices.map((c) => (
                    <SettingsRow
                      key={c.provider}
                      label={c.label}
                      onClick={() => handleSelectMain(c.provider)}
                      trailing={<ProfileCheck selected={mainProvider === c.provider} />}
                    />
                  ))}
                </SettingsGroup>
              )}

              <SettingsGroup title="Privacy">
                <SettingsSwitchRow
                  settingId="platform-achievements"
                  label="Show achievements on my profile"
                  checked={settings.show_achievements}
                  onChange={handleToggleAchievements}
                />
              </SettingsGroup>
            </div>
          </Arrive>
        )}

        <p className="conn-footer text-caption">{FOOTER}</p>
      </div>

      <MenuSheet
        isOpen={sheet === 'steam' && Boolean(steam)}
        onClose={() => setSheet(null)}
        title="Steam"
        items={steamItems}
      />
      <MenuSheet
        isOpen={sheet === 'psn' && Boolean(psn)}
        onClose={() => setSheet(null)}
        title="PlayStation"
        items={psnItems}
      />
      <MenuSheet
        isOpen={sheet === 'xbox' && Boolean(xbox)}
        onClose={() => setSheet(null)}
        title="Xbox"
        items={xboxItems}
      />
      <MenuSheet
        isOpen={sheet === 'nintendo' && Boolean(nintendo)}
        onClose={() => setSheet(null)}
        title="Nintendo"
        items={nintendoItems}
      />
      <PsnLinkModal
        isOpen={psnOpen}
        onClose={() => setPsnOpen(false)}
        onLinked={handlePsnLinked}
        onSettled={handlePsnSettled}
      />
      <FriendCodeModal isOpen={codeOpen} onClose={() => setCodeOpen(false)} initialDigits={initialDigits} />
      {confirmSheet}
    </div>
  )
}

export default SettingsConnected
