import React, { useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import CenteredModal from './CenteredModal'
import ContentSwap from './motion/ContentSwap'
import { showToast } from './Toast'
import { hapticImpact } from '../utils/haptics'
import { validOnlineId } from '../utils/platformLink'
import { startPsnLink, completePsnLink } from '../services/platformService'
import '../pages/qa/qaComposerModal.css'
import './forms/forms.css'
import './PsnLinkModal.css'

const START_ERRORS = {
  bad_online_id: "We couldn't find that online ID.",
  psn_not_found: "We couldn't find that online ID.",
  already_linked: 'That PlayStation account is linked to another Checkpoint account.',
  psn_unavailable: "PlayStation isn't answering right now. Try again soon.",
}

const NOT_SEEN = "We couldn't see the code yet. Saving on PlayStation can take a minute."
const EXPIRED = 'That code expired. Start again.'

const STEPS = [
  'On your PS5, select your profile picture, then Profile.',
  'Choose Edit profile, then About me. Type the code and save.',
  "Come back and tap Check. You can remove the code once you're linked.",
]

function StepId({ value, onChange, onSubmit, message, inputRef }) {
  return (
    <>
      <label className="psn-modal__label" htmlFor="psn-online-id">
        PSN online ID
      </label>
      <input
        id="psn-online-id"
        ref={inputRef}
        className="psn-modal__field"
        type="text"
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="next"
        placeholder="Your online ID"
        aria-invalid={message?.tone === 'error' ? true : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onSubmit()
        }}
      />
      <p className="psn-modal__hint">
        Your trophies need to be visible to Anyone in your PlayStation privacy settings.
      </p>
      {message && (
        <p className={`psn-modal__msg psn-modal__msg--${message.tone}`} role="alert">
          {message.text}
        </p>
      )}
    </>
  )
}

function StepCode({ code, onCopy, message }) {
  return (
    <>
      <div className="psn-modal__label">Add this code to your About me</div>
      <div className="psn-modal__code">
        <strong className="psn-modal__code-text">{code}</strong>
        <button type="button" className="psn-modal__copy" onClick={onCopy}>
          <Copy size={17} strokeWidth={1.75} aria-hidden="true" />
          Copy
        </button>
      </div>
      <ol className="psn-modal__steps">
        {STEPS.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ol>
      {message && (
        <p className={`psn-modal__msg psn-modal__msg--${message.tone}`} role="alert">
          {message.text}
        </p>
      )}
    </>
  )
}

/**
 * Two-step PlayStation link, a CenteredModal over Connected accounts.
 *
 *   Step 1  type the PSN online ID, Next asks the server for a code
 *   Step 2  put the code in About me on PlayStation, Check looks for it
 *
 * The steps crossfade in place (ContentSwap); a hidden copy of step 2 sizes
 * the box, so it is already its final size when the content arrives.
 *
 * onLinked()        the account row exists: close the popup, show "Syncing".
 * onSettled(result) the first sync finished (result is { ok, status }).
 */
function PsnLinkModal({ isOpen, onClose, onLinked, onSettled }) {
  const [step, setStep] = useState('id') // 'id' | 'code'
  const [onlineId, setOnlineId] = useState('')
  const [code, setCode] = useState('')
  const [message, setMessage] = useState(null) // { text, tone: 'error' | 'soft' } | null
  const [busy, setBusy] = useState(false)
  const inputRef = useRef(null)
  const aliveRef = useRef(true)
  const openRef = useRef(isOpen)
  openRef.current = isOpen

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  // A fresh start every time the popup opens.
  useEffect(() => {
    if (!isOpen) return
    setStep('id')
    setOnlineId('')
    setCode('')
    setMessage(null)
    setBusy(false)
    // CenteredModal holds this focus until its enter has finished.
    inputRef.current?.focus()
  }, [isOpen])

  const trimmed = onlineId.trim()
  const canNext = validOnlineId(trimmed) && !busy
  const canCheck = !busy
  const canAct = step === 'id' ? canNext : canCheck

  const handleNext = async () => {
    if (!canNext) return
    hapticImpact('Light')
    setBusy(true)
    setMessage(null)
    try {
      const result = await startPsnLink(trimmed)
      if (!aliveRef.current || !openRef.current) return
      if (result.error) {
        setMessage({ text: START_ERRORS[result.error] || START_ERRORS.psn_unavailable, tone: 'error' })
        return
      }
      setCode(result.code)
      setStep('code')
    } catch (err) {
      console.error('[psn-link] start failed:', err)
      if (aliveRef.current && openRef.current) {
        setMessage({ text: START_ERRORS.psn_unavailable, tone: 'error' })
      }
    } finally {
      if (aliveRef.current) setBusy(false)
    }
  }

  const handleCheck = async () => {
    if (!canCheck) return
    hapticImpact('Light')
    setBusy(true)
    setMessage(null)
    try {
      const result = await completePsnLink((progress) => {
        // The row exists the moment the link lands; the first sync is still running.
        if (progress === 'syncing' && aliveRef.current) {
          setBusy(false)
          onLinked?.()
        }
      })
      if (!aliveRef.current) return
      if (result.error) {
        if (result.error === 'expired') {
          setStep('id')
          setMessage({ text: EXPIRED, tone: 'soft' })
        } else if (result.error === 'code_not_found' || result.error === 'too_soon') {
          setMessage({ text: NOT_SEEN, tone: 'soft' })
        } else if (result.error === 'already_linked') {
          setStep('id')
          setMessage({ text: START_ERRORS.already_linked, tone: 'error' })
        } else {
          setMessage({ text: START_ERRORS.psn_unavailable, tone: 'error' })
        }
        return
      }
      onSettled?.(result)
    } catch (err) {
      console.error('[psn-link] check failed:', err)
      if (aliveRef.current && openRef.current) {
        setMessage({ text: START_ERRORS.psn_unavailable, tone: 'error' })
      }
    } finally {
      if (aliveRef.current) setBusy(false)
    }
  }

  const handleCopy = async () => {
    hapticImpact('Light')
    try {
      await navigator.clipboard.writeText(code)
      showToast('Code copied', 'success', null, null, 'copy')
    } catch (err) {
      console.error('[psn-link] copy failed:', err)
      showToast("Couldn't copy the code", 'error')
    }
  }

  const handleAction = step === 'id' ? handleNext : handleCheck

  return (
    <CenteredModal isOpen={isOpen} onClose={onClose} ariaLabel="PlayStation" maxWidth={360} steady>
      <div className="qa-cmp-topbar">
        <button className="qa-cmp-topbar-cancel" onClick={onClose} type="button">
          Cancel
        </button>
        <span className="qa-cmp-topbar-title">PlayStation</span>
        <button
          className={`qa-cmp-topbar-post${!canAct ? ' qa-cmp-topbar-post--disabled' : ''}`}
          onClick={handleAction}
          disabled={!canAct}
          aria-disabled={!canAct}
          type="button"
        >
          {busy ? (
            <span className="qa-cmp-post-spinner" aria-label={step === 'id' ? 'Looking up' : 'Checking'} />
          ) : step === 'id' ? (
            'Next'
          ) : (
            'Check'
          )}
        </button>
      </div>

      <div className="cm-scroll psn-modal">
        {/* The taller step, invisible, so the box never changes size. */}
        <div className="psn-modal__cell psn-modal__sizer" aria-hidden="true">
          <StepCode code="CP-0000" onCopy={undefined} message={{ text: NOT_SEEN, tone: 'soft' }} />
        </div>
        <div className="psn-modal__cell">
          <ContentSwap swapKey={step}>
            {step === 'id' ? (
              <StepId
                value={onlineId}
                onChange={(next) => {
                  setOnlineId(next)
                  setMessage(null)
                }}
                onSubmit={handleNext}
                message={message}
                inputRef={inputRef}
              />
            ) : (
              <StepCode code={code} onCopy={handleCopy} message={message} />
            )}
          </ContentSwap>
        </div>
      </div>
    </CenteredModal>
  )
}

export default PsnLinkModal
