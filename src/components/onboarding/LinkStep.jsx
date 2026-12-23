import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, Copy } from 'lucide-react'
import PlatformIcon from './PlatformIcon'
import { useLeadShift } from './FavoritesStep'
import { showToast } from '../Toast'
import { hapticImpact, hapticSuccess } from '../../utils/haptics'
import { PSN_LINK_STEPS, validOnlineId } from '../../utils/platformLink'
import {
  completePsnLink,
  connectSteam,
  connectXbox,
  getPlatformAccounts,
  setNintendoFriendCode,
  startPsnLink,
} from '../../services/platformService'
import './LinkStep.css'

/**
 * Onboarding step 3, "Link your accounts". Approved in
 * docs/design/checkpoint_warm_themes_link_accounts.html.
 *
 * It lists only the platforms picked on "Where do you play?" that can be
 * linked, one row each. A row's steps open only when that row is tapped, one
 * row at a time. The four flows are the ones in Settings › Connected accounts
 * (same service calls, same wording); nothing here is a second way to link.
 *
 * Nothing on this step jumps: rows, stages inside a row and messages all
 * open and close with the same height ease (.ob-link__fold), every body stays
 * mounted, and no field takes focus by itself.
 */

// "Where do you play?" ids (users.platforms) → what can be linked for them.
const PROVIDER_FOR = { pc: 'steam', playstation: 'psn', xbox: 'xbox', nintendo: 'nintendo' }
const ORDER = ['steam', 'psn', 'xbox', 'nintendo']

/** The providers to offer for a set of picked platform ids, in display order. */
export function linkProvidersFor(platformIds) {
  const wanted = new Set((platformIds || []).map((id) => PROVIDER_FOR[id]).filter(Boolean))
  return ORDER.filter((provider) => wanted.has(provider))
}

const META = {
  steam: { name: 'Steam', icon: 'pc', idle: 'Sign in on Steam', syncing: 'Syncing your games…', hidden: 'Game details are private' },
  psn: { name: 'PlayStation', icon: 'playstation', idle: 'Use your PSN ID', syncing: 'Syncing your trophies…', hidden: 'Trophies are private' },
  xbox: { name: 'Xbox', icon: 'xbox', idle: 'Sign in with Xbox', syncing: 'Syncing your achievements…', hidden: 'Achievements are private' },
  nintendo: { name: 'Nintendo', icon: 'nintendo', idle: 'Add your friend code' },
}

const SIGN_IN_ERRORS = {
  steam: {
    already_linked: 'That Steam account is linked to another Checkpoint account.',
    expired: 'That took too long. Try again.',
  },
  xbox: {
    already_linked: 'That Xbox account is linked to another Checkpoint account.',
    expired: 'That took too long. Try again.',
    xbox_unavailable: 'Xbox sign-in is busy. Try again in a few minutes.',
  },
}

const PSN_START_ERRORS = {
  bad_online_id: "We couldn't find that online ID.",
  psn_not_found: "We couldn't find that online ID.",
  already_linked: 'That PlayStation account is linked to another Checkpoint account.',
  psn_unavailable: "PlayStation isn't answering right now. Try again soon.",
}
const PSN_NOT_SEEN = "We couldn't see the code yet. Saving on PlayStation can take a minute."
const PSN_EXPIRED = 'That code expired. Start again.'

const PENDING = new Set(['pending', 'syncing'])

function formatDigits(digits) {
  return digits.replace(/(\d{4})(?=\d)/g, '$1-')
}

/**
 * Bring a field and its button above the lifted Continue once the keyboard
 * is up. The page does not resize for the keyboard, so the browser's own
 * "scroll the focused field into view" sees nothing to do.
 */
function keepAboveKeyboard(el) {
  const scroller = el?.closest('.ob-scroll')
  if (!scroller) return
  setTimeout(() => {
    if (!el.isConnected) return
    const foot = scroller.parentElement?.querySelector('.ob-foot')
    const limit = (foot ? foot.getBoundingClientRect().top : window.innerHeight) - 16
    const block = el.closest('[data-ob-keep-visible]') || el
    const over = block.getBoundingClientRect().bottom - limit
    if (over > 0) scroller.scrollBy({ top: over, behavior: 'smooth' })
  }, 320)
}

// React 18 passes inert through as a plain attribute; React 19 treats it as
// a boolean. The string 'true' switches it on in both.
const INERT = { inert: 'true' }

/** A block whose height eases open and closed. Its content stays mounted. */
function Fold({ open, children, className = '' }) {
  return (
    <div className={`ob-link__fold${open ? ' ob-link__fold--open' : ''} ${className}`} {...(open ? {} : INERT)}>
      <div className="ob-link__fold-in">{children}</div>
    </div>
  )
}

function Message({ message }) {
  // The last text stays while the line folds shut, so it never blanks first.
  const lastRef = useRef(message)
  if (message) lastRef.current = message
  const shown = message || lastRef.current
  return (
    <Fold open={Boolean(message)}>
      <p className={`ob-link__msg ob-link__msg--${shown?.tone || 'soft'}`} role={message ? 'alert' : undefined}>
        {shown?.text || '\u00a0'}
      </p>
    </Fold>
  )
}

function ActionButton({ busy, busyLabel, children, ...rest }) {
  return (
    <button type="button" className="ob-link__btn" {...rest} disabled={rest.disabled || busy}>
      {busy ? (
        <>
          <span className="ob-link__spin" aria-hidden="true" />
          {busyLabel}
        </>
      ) : (
        children
      )}
    </button>
  )
}

/* ── Steam and Xbox: two steps, one button ─────────────────────────────── */

function SignInBody({ provider, phase, message, onSignIn }) {
  const steam = provider === 'steam'
  return (
    <>
      <ol className="ob-link__steps">
        <li>
          <span>
            <b>{steam ? 'Sign in on Steam’s own page.' : 'Sign in with your Microsoft account'}</b>
            {steam ? ' It opens over Checkpoint.' : ' on Xbox’s own page.'}
          </span>
        </li>
        <li>
          <span>
            <b>You come straight back here.</b>
            {steam ? ' Your games and achievements sync on their own.' : ' Your achievements sync on their own.'}
          </span>
        </li>
      </ol>
      <p className="ob-link__need">
        {steam
          ? 'Steam only shares your games when Game details is set to Public.'
          : 'Xbox only shares achievements when everyone can see your game history.'}
      </p>
      <ActionButton onClick={onSignIn} busy={phase === 'busy'} busyLabel="Connecting…">
        {META[provider].idle}
      </ActionButton>
      <Message message={message} />
    </>
  )
}

/* ── PlayStation: online ID, then the code on the console ──────────────── */

function PsnBody({ row, set, onLinked }) {
  const inputRef = useRef(null)
  const aliveRef = useRef(true)
  useEffect(() => () => { aliveRef.current = false }, [])

  const stage = row.stage || 'id'
  const onlineId = row.onlineId || ''
  const trimmed = onlineId.trim()
  const busy = row.phase === 'busy'

  const start = async () => {
    if (busy || !validOnlineId(trimmed)) return
    hapticImpact('Light')
    set({ phase: 'busy', message: null })
    try {
      const result = await startPsnLink(trimmed)
      if (!aliveRef.current) return
      if (result.error) {
        set({ phase: 'idle', message: { text: PSN_START_ERRORS[result.error] || PSN_START_ERRORS.psn_unavailable, tone: 'error' } })
        return
      }
      // The field is done with: let the keyboard go before the stage changes.
      inputRef.current?.blur()
      set({ phase: 'idle', stage: 'code', code: result.code, message: null })
    } catch (err) {
      console.error('[onboarding/link] psn start failed:', err)
      if (aliveRef.current) set({ phase: 'idle', message: { text: PSN_START_ERRORS.psn_unavailable, tone: 'error' } })
    }
  }

  const check = async () => {
    if (busy) return
    hapticImpact('Light')
    set({ phase: 'busy', message: null })
    try {
      const result = await completePsnLink((progress) => {
        // The account row exists the moment the link lands; the first sync
        // carries on by itself, so onboarding does not wait for it.
        if (progress === 'syncing' && aliveRef.current) onLinked()
      })
      if (!aliveRef.current || !result?.error) return
      if (result.error === 'expired') {
        set({ phase: 'idle', stage: 'id', message: { text: PSN_EXPIRED, tone: 'soft' } })
      } else if (result.error === 'code_not_found' || result.error === 'too_soon') {
        set({ phase: 'idle', message: { text: PSN_NOT_SEEN, tone: 'soft' } })
      } else if (result.error === 'already_linked') {
        set({ phase: 'idle', stage: 'id', message: { text: PSN_START_ERRORS.already_linked, tone: 'error' } })
      } else {
        set({ phase: 'idle', message: { text: PSN_START_ERRORS.psn_unavailable, tone: 'error' } })
      }
    } catch (err) {
      console.error('[onboarding/link] psn check failed:', err)
      if (aliveRef.current) set({ phase: 'idle', message: { text: PSN_START_ERRORS.psn_unavailable, tone: 'error' } })
    }
  }

  const copy = async () => {
    hapticImpact('Light')
    try {
      await navigator.clipboard.writeText(row.code || '')
      showToast('Code copied', 'success', null, null, 'copy')
    } catch (err) {
      console.error('[onboarding/link] copy failed:', err)
      showToast("Couldn't copy the code", 'error')
    }
  }

  return (
    <>
      <Fold open={stage === 'id'}>
        <div data-ob-keep-visible>
          <ol className="ob-link__steps">
            <li>
              <span>
                <b>Type your online ID.</b> PlayStation has no sign-in for apps, so we check it is
                yours with a short code.
              </span>
            </li>
          </ol>
          <input
            ref={inputRef}
            className="ob-link__field"
            type="text"
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="next"
            placeholder="Your online ID"
            aria-label="PSN online ID"
            value={onlineId}
            onChange={(event) => set({ onlineId: event.target.value, message: null })}
            onFocus={(event) => keepAboveKeyboard(event.currentTarget)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') start()
            }}
          />
          <ActionButton onClick={start} busy={busy && stage === 'id'} busyLabel="Looking up…" disabled={!validOnlineId(trimmed)}>
            Get my code
          </ActionButton>
        </div>
      </Fold>
      <Fold open={stage === 'code'}>
        <div className="ob-link__code">
          <strong className="ob-link__code-text">{row.code || '\u00a0'}</strong>
          <button type="button" className="ob-link__copy" onClick={copy}>
            <Copy size={15} strokeWidth={1.8} aria-hidden="true" />
            Copy
          </button>
        </div>
        <ol className="ob-link__steps">
          {PSN_LINK_STEPS.map((line) => (
            <li key={line}>
              <span>{line}</span>
            </li>
          ))}
        </ol>
        <p className="ob-link__need">Set Trophies to Anyone in your PlayStation privacy settings.</p>
        <ActionButton onClick={check} busy={busy && stage === 'code'} busyLabel="Checking…">
          Check
        </ActionButton>
        <button
          type="button"
          className="ob-link__quiet"
          onClick={() => set({ stage: 'id', message: null })}
          disabled={busy}
        >
          Use a different online ID
        </button>
      </Fold>
      <Message message={row.message} />
    </>
  )
}

/* ── Nintendo: friend code only ────────────────────────────────────────── */

function NintendoBody({ row, set, onLinked }) {
  const inputRef = useRef(null)
  const digits = row.digits || ''
  const busy = row.phase === 'busy'

  const save = async () => {
    if (busy || digits.length !== 12) return
    hapticImpact('Light')
    set({ phase: 'busy', message: null })
    try {
      const saved = await setNintendoFriendCode(`SW-${formatDigits(digits)}`)
      inputRef.current?.blur()
      onLinked(saved)
    } catch (err) {
      if (err?.message !== 'bad_friend_code') console.error('[onboarding/link] friend code save failed:', err)
      set({
        phase: 'idle',
        message: {
          text: err?.message === 'bad_friend_code' ? "That friend code isn't valid" : "Couldn't save your friend code. Try again.",
          tone: 'error',
        },
      })
    }
  }

  return (
    <div data-ob-keep-visible>
      <ol className="ob-link__steps">
        <li>
          <span>
            <b>Nintendo doesn’t share achievements</b>, so there is nothing to sync. Add your friend
            code and it shows on your profile.
          </span>
        </li>
      </ol>
      <label className="ob-link__field ob-link__field--code">
        <span aria-hidden="true">SW-</span>
        <input
          ref={inputRef}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          placeholder="0000-0000-0000"
          aria-label="Friend code, 12 digits"
          value={formatDigits(digits)}
          onChange={(event) => set({ digits: event.target.value.replace(/\D/g, '').slice(0, 12), message: null })}
          onFocus={(event) => keepAboveKeyboard(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') save()
          }}
        />
      </label>
      <ActionButton onClick={save} busy={busy} busyLabel="Saving…" disabled={digits.length !== 12}>
        Save friend code
      </ActionButton>
      <Message message={row.message} />
    </div>
  )
}

/* ── The step ──────────────────────────────────────────────────────────── */

export default function LinkStep({ providers, userId }) {
  const { lead, shift } = useLeadShift()
  const [open, setOpen] = useState(null)
  const [rows, setRows] = useState({}) // provider → { phase, message, linked, … }
  const [accounts, setAccounts] = useState([])
  const aliveRef = useRef(true)

  const patch = useCallback((provider, next) => {
    setRows((prev) => ({ ...prev, [provider]: { ...(prev[provider] || {}), ...next } }))
  }, [])

  const refresh = useCallback(async () => {
    if (!userId) return
    try {
      const list = await getPlatformAccounts(userId)
      if (aliveRef.current && Array.isArray(list)) setAccounts(list)
    } catch (err) {
      console.error('[onboarding/link] accounts read failed:', err)
    }
  }, [userId])

  useEffect(() => {
    aliveRef.current = true
    refresh()
    const onChanged = () => refresh()
    window.addEventListener('platforms:changed', onChanged)
    return () => {
      aliveRef.current = false
      window.removeEventListener('platforms:changed', onChanged)
    }
  }, [refresh])

  const markLinked = useCallback(
    (provider, handle) => {
      hapticSuccess()
      patch(provider, { linked: true, phase: 'idle', message: null, ...(handle ? { handle } : {}) })
      setOpen((current) => (current === provider ? null : current))
      refresh()
    },
    [patch, refresh],
  )

  const signIn = (provider) => async () => {
    if (rows[provider]?.phase === 'busy') return
    hapticImpact('Light')
    patch(provider, { phase: 'busy', message: null })
    const connect = provider === 'steam' ? connectSteam : connectXbox
    try {
      const result = await connect((step) => {
        // Linked as soon as the account row exists. The first sync runs on
        // by itself; onboarding never waits for it.
        if (step === 'syncing' && aliveRef.current) markLinked(provider)
      })
      if (!aliveRef.current) return
      if (result?.cancelled) {
        patch(provider, { phase: 'idle' })
      } else if (result?.error) {
        patch(provider, {
          phase: 'idle',
          message: {
            text: SIGN_IN_ERRORS[provider][result.error] || `Couldn't connect ${META[provider].name}. Try again.`,
            tone: 'error',
          },
        })
      } else {
        refresh()
      }
    } catch (err) {
      console.error(`[onboarding/link] ${provider} connect failed:`, err)
      if (aliveRef.current) {
        patch(provider, {
          phase: 'idle',
          message: { text: `Couldn't connect ${META[provider].name}. Try again.`, tone: 'error' },
        })
      }
    }
  }

  const toggle = (provider) => {
    hapticImpact('Light')
    setOpen((current) => (current === provider ? null : provider))
  }

  const accountFor = (provider) => accounts.find((a) => a.provider === provider) || null
  const isLinked = (provider) => Boolean(rows[provider]?.linked || accountFor(provider))
  const linkedCount = providers.filter(isLinked).length
  const onlyNintendo = providers.length === 1 && providers[0] === 'nintendo'

  const subFor = (provider) => {
    const meta = META[provider]
    const row = rows[provider] || {}
    const account = accountFor(provider)
    if (isLinked(provider)) {
      if (provider === 'nintendo') return account?.handle || row.handle || 'Friend code saved'
      const status = account?.sync_status
      if (!account || PENDING.has(status)) return meta.syncing
      if (status === 'private') return `${meta.hidden}. Fix it later in Settings.`
      return account.handle || 'Linked'
    }
    if (row.phase === 'busy' && (provider === 'steam' || provider === 'xbox')) return 'Connecting…'
    if (provider === 'psn' && row.stage === 'code') return 'Waiting for your code'
    return meta.idle
  }

  return (
    <div className="ob-link ob-kb" {...shift}>
      <div {...lead}>
        <h1 className="ob-title text-display-l">Link your accounts</h1>
        <p className="ob-sub text-body">
          {onlyNintendo
            ? 'Add your friend code so friends can find you, or skip and do it later in Settings.'
            : 'Bring in your achievements and trophies. Tap one to set it up, or skip and do it later in Settings.'}
        </p>
      </div>

      <div className="ob-link__rows">
        {providers.map((provider) => {
          const meta = META[provider]
          const linked = isLinked(provider)
          const isOpen = open === provider && !linked
          const row = rows[provider] || {}
          const set = (next) => patch(provider, next)
          const Top = linked ? 'div' : 'button'
          return (
            <div
              key={provider}
              className={`ob-link__row${isOpen ? ' ob-link__row--open' : ''}${linked ? ' ob-link__row--linked' : ''}`}
            >
              <Top
                className="ob-link__top"
                {...(linked ? {} : { type: 'button', onClick: () => toggle(provider), 'aria-expanded': isOpen })}
              >
                <span className="ob-link__icon" aria-hidden="true">
                  <PlatformIcon id={meta.icon} />
                </span>
                <span className="ob-link__text">
                  <span className="ob-link__name">{meta.name}</span>
                  <span className="ob-link__sub">{subFor(provider)}</span>
                </span>
                {linked ? (
                  <span className="ob-link__tick" aria-label="Linked">
                    <Check size={12} strokeWidth={3} aria-hidden="true" />
                  </span>
                ) : (
                  <span className="ob-link__go">
                    Connect
                    <ChevronRight size={16} strokeWidth={2} aria-hidden="true" />
                  </span>
                )}
              </Top>
              <Fold open={isOpen}>
                {/* data-kb-keep: a tap on this row's button keeps the keyboard,
                    so the button does not slide away from the finger. */}
                <div className="ob-link__body" data-kb-keep>
                  {(provider === 'steam' || provider === 'xbox') && (
                    <SignInBody provider={provider} phase={row.phase} message={row.message} onSignIn={signIn(provider)} />
                  )}
                  {provider === 'psn' && <PsnBody row={row} set={set} onLinked={() => markLinked('psn')} />}
                  {provider === 'nintendo' && (
                    <NintendoBody row={row} set={set} onLinked={(handle) => markLinked('nintendo', handle)} />
                  )}
                </div>
              </Fold>
            </div>
          )
        })}
      </div>

      <p className="ob-note text-caption" aria-live="polite">
        {linkedCount > 0
          ? `${linkedCount} linked. You can add the rest later in Settings.`
          : 'Checkpoint never sees your passwords.'}
      </p>
    </div>
  )
}
