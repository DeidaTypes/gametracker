import React, { useCallback, useEffect, useRef, useState } from 'react'
import { LuChevronRight, LuEye, LuEyeOff, LuPencil, LuRefreshCw, LuTrash2, LuUnlink } from 'react-icons/lu'
import { useAuth } from '../contexts/AuthContext'
import SettingsHeader from '../components/SettingsHeader'
import { SettingsGroup, SettingsSwitchRow } from '../components/SettingsRows'
import PlatformIcon from '../components/onboarding/PlatformIcon'
import InlineErrorBanner from '../components/InlineErrorBanner'
import MenuSheet from '../components/MenuSheet'
import CenteredModal from '../components/CenteredModal'
import { Arrive } from '../components/motion/ContentSwap'
import { useConfirmSheet } from '../components/ConfirmSheet'
import { showToast } from '../components/Toast'
import { formatActivityDate } from '../utils/formatActivityDate'
import { hapticImpact, hapticSuccess } from '../utils/haptics'
import {
  connectSteam,
  disconnectPlatform,
  getMyPlatformSettings,
  getPlatformAccounts,
  refreshPlatform,
  setMyPlatformSettings,
  setNintendoFriendCode,
  setPlatformDisplay,
} from '../services/platformService'
import './Settings.css'
import './qa/qaComposerModal.css'
import '../components/forms/forms.css'
import './SettingsConnected.css'

const PLATFORMS_CHANGED_EVENT = 'platforms:changed'
const PLATFORM_LINK_EVENT = 'app:platform-link'
const STEAM_PRIVACY_URL = 'https://steamcommunity.com/my/edit/settings'

const POLL_MS = 3000
const POLL_MAX = 20
const SYNCING = new Set(['pending', 'syncing'])

const STEAM_ERRORS = {
  already_linked: 'That Steam account is linked to another Checkpoint account',
  expired: 'That took too long. Try again.',
}

const FOOTER =
  'Checkpoint never sees your passwords. Steam achievements sync when your Steam game details are public.'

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

/** One platform row. `action` is the right-hand button; `onOpen` makes the row tappable. */
function PlatformRow({ iconId, title, sub, subTone = 'normal', onOpen, action }) {
  const Main = onOpen ? 'button' : 'div'
  return (
    <div className="conn-row">
      <Main
        type={onOpen ? 'button' : undefined}
        className={`conn-row__main${onOpen ? ' conn-row__main--tappable' : ''}`}
        onClick={onOpen}
      >
        <span className="conn-row__well" aria-hidden="true">
          <PlatformIcon id={iconId} size={22} />
        </span>
        <span className="conn-row__text">
          <span className="conn-row__title text-body">{title}</span>
          <span
            className={`conn-row__sub text-caption${subTone === 'secondary' ? ' conn-row__sub--secondary' : ''}`}
            aria-live="polite"
          >
            {sub}
          </span>
        </span>
        {onOpen && !action && (
          <LuChevronRight className="conn-row__chevron" size={16} strokeWidth={1.75} aria-hidden="true" />
        )}
      </Main>
      {action && (
        <button
          type="button"
          className={`conn-row__action${action.filled ? ' conn-row__action--filled' : ''}`}
          onClick={action.onClick}
          disabled={action.disabled}
        >
          <span className="conn-row__pill text-caption">{action.label}</span>
        </button>
      )}
    </div>
  )
}

function SkeletonSections() {
  return (
    <div className="conn-sections" aria-hidden="true">
      <SettingsGroup title="Platforms">
        {[0, 1].map((i) => (
          <div key={i} className="conn-row conn-row--skeleton">
            <span className="conn-row__main">
              <span className="skeleton conn-sk-well" />
              <span className="conn-row__text">
                <span className="skeleton conn-sk-title" />
                <span className="skeleton conn-sk-sub" />
              </span>
            </span>
            <span className="conn-sk-action">
              <span className="skeleton conn-sk-pill" />
            </span>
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

function SettingsConnected() {
  const { user } = useAuth()
  const userId = user?.id || null

  const [accounts, setAccounts] = useState([])
  const [settings, setSettings] = useState({ show_achievements: true })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [steamStep, setSteamStep] = useState(null) // null | 'connecting' | 'syncing'
  const [sheet, setSheet] = useState(null) // null | 'steam' | 'nintendo'
  const [codeOpen, setCodeOpen] = useState(false)
  const [confirm, confirmSheet] = useConfirmSheet()

  const aliveRef = useRef(true)
  const loadedRef = useRef(false)
  const pendingWrites = useRef(0)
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
      setAccounts(rows)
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
  const nintendo = accounts.find((a) => a.provider === 'nintendo') || null
  const steamSyncing = Boolean(steam) && SYNCING.has(steam.sync_status) && !steamStep

  // A sync that is still running (after a refresh, or a reopened app) is
  // re-read every few seconds, for a minute at most.
  useEffect(() => {
    if (!steamSyncing) {
      pollCount.current = 0
      return undefined
    }
    if (pollCount.current >= POLL_MAX) return undefined
    const id = setTimeout(() => {
      pollCount.current += 1
      refresh()
    }, POLL_MS)
    return () => clearTimeout(id)
  }, [steamSyncing, accounts, refresh])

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

  const handleRefreshSteam = async () => {
    hapticImpact('Light')
    try {
      await refreshPlatform('steam')
    } catch (err) {
      console.error('[settings/connected] steam refresh failed:', err)
      showToast("Couldn't refresh Steam", 'error')
    }
  }

  const handleDisconnectSteam = async () => {
    const ok = await confirm({
      title: 'Disconnect Steam?',
      message: 'Your Steam achievements leave Checkpoint. Your Library stays.',
      confirmLabel: 'Disconnect',
      cancelLabel: 'Cancel',
      destructive: true,
    })
    if (!ok) return
    const previous = accounts
    setAccounts((rows) => rows.filter((a) => a.provider !== 'steam'))
    try {
      await disconnectPlatform('steam')
    } catch (err) {
      console.error('[settings/connected] steam disconnect failed:', err)
      setAccounts(previous)
      showToast("Couldn't disconnect Steam", 'error')
    }
  }

  const openSteamPrivacy = () => {
    hapticImpact('Light')
    window.open(STEAM_PRIVACY_URL, '_blank', 'noopener')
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

  let steamRow
  if (steamStep || !steam) {
    steamRow = (
      <PlatformRow
        iconId="pc"
        title="Steam"
        sub={
          steamStep === 'connecting'
            ? 'Connecting...'
            : steamStep === 'syncing'
              ? 'Syncing your games...'
              : 'Sign in on Steam'
        }
        action={steamStep ? null : { label: 'Connect', filled: true, onClick: handleConnectSteam }}
      />
    )
  } else if (steam.sync_status === 'private') {
    steamRow = (
      <PlatformRow
        iconId="pc"
        title={steam.handle || 'Steam'}
        sub="Game details are private"
        subTone="secondary"
        onOpen={openSheet('steam')}
        action={{ label: 'Fix', onClick: openSteamPrivacy }}
      />
    )
  } else {
    const sub =
      steam.sync_status === 'error'
        ? "Couldn't sync. Tap to try again."
        : SYNCING.has(steam.sync_status)
          ? 'Syncing your games...'
          : syncedLabel(steam.last_synced_at)
    steamRow = (
      <PlatformRow
        iconId="pc"
        title={steam.handle || 'Steam'}
        sub={sub}
        onOpen={openSheet('steam')}
      />
    )
  }

  const nintendoRow = nintendo ? (
    <PlatformRow
      iconId="nintendo"
      title={nintendo.handle || 'Nintendo'}
      sub="Friend code"
      onOpen={openSheet('nintendo')}
    />
  ) : (
    <PlatformRow
      iconId="nintendo"
      title="Nintendo"
      sub="Add your friend code"
      action={{
        label: 'Add',
        filled: true,
        onClick: () => {
          hapticImpact('Light')
          setCodeOpen(true)
        },
      }}
    />
  )

  const steamItems = steam
    ? [
        {
          icon: <LuRefreshCw size={18} aria-hidden="true" />,
          label: 'Refresh now',
          onClick: handleRefreshSteam,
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
          onClick: handleDisconnectSteam,
        },
      ]
    : []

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
                {nintendoRow}
              </SettingsGroup>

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
        isOpen={sheet === 'nintendo' && Boolean(nintendo)}
        onClose={() => setSheet(null)}
        title="Nintendo"
        items={nintendoItems}
      />
      <FriendCodeModal isOpen={codeOpen} onClose={() => setCodeOpen(false)} initialDigits={initialDigits} />
      {confirmSheet}
    </div>
  )
}

export default SettingsConnected
