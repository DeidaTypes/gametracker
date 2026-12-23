import React, { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { Globe, Lock, ChevronLeft, Plus, Check, X, SearchX } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { MOTION, EASE } from '../motion/xMotion'
import { searchGames } from '../services/searchService'
import { hapticSuccess } from '../utils/haptics'
import CenteredModal from './CenteredModal'
import { hideKeyboard } from '../services/keyboardInset'
import EmptyState from './EmptyState'
import { discardConfirm, useConfirmSheet } from './ConfirmSheet'
import { ugcErrorMessage } from '../services/moderationService'
import './CreateListModal.css'

const NAME_MAX = 60
const SEARCH_DEBOUNCE_MS = 300

// A picked cover arrives (opacity 0 -> 1, scale .8 -> 1, popIn on the move
// curve) and leaves (opacity -> 0, scale -> .8 on the leave curve while its
// space closes). The 200 ms leave is MOTION.tabOut. Reduce Motion: fades only.
function pickedCoverMotion(reduced, animateIn) {
  const t = (ms, ease) => ({ duration: ms / 1000, ease })
  if (reduced) {
    const fade = t(MOTION.reducedFade, EASE.fade)
    return {
      initial: animateIn ? { opacity: 0 } : false,
      animate: { opacity: 1, transition: fade },
      exit: { opacity: 0, transition: fade },
    }
  }
  return {
    initial: animateIn ? { opacity: 0, transform: 'scale(0.8)' } : false,
    animate: { opacity: 1, transform: 'scale(1)', transition: t(MOTION.popIn, EASE.move) },
    exit: {
      opacity: 0,
      transform: 'scale(0.8)',
      width: 0,
      marginRight: 0,
      transition: t(MOTION.tabOut, EASE.leave),
    },
  }
}

/**
 * CreateListModal — two-step "New List" flow on the shared CenteredModal shell.
 *
 * Step 1 (identity): name + optional description + Public/Private visibility.
 * Held in local state only — nothing is created yet.
 *
 * Step 2 (game picker): search + pick games. "Create" commits everything in
 * one flow: createList({ name, description, isPublic }) then addGameToList
 * for each picked game (see Library.jsx's handleCreateList), then navigate
 * to the new list. `onCreate` performs that sequence; this component only
 * collects the inputs and calls it once.
 */
function CreateListModal({ isOpen, onClose, onCreate }) {
  const [step, setStep] = useState(1)
  const [confirm, confirmSheet] = useConfirmSheet()

  // ── Step 1 fields ────────────────────────────────────────────────────────
  const [listName, setListName]     = useState('')
  const [description, setDescription] = useState('')
  const [isPublic, setIsPublic]     = useState(true)

  // ── Step 2 — game picker ────────────────────────────────────────────────
  const [selectedGames, setSelectedGames] = useState([])
  const [searchTerm, setSearchTerm]       = useState('')
  const [searchResults, setSearchResults] = useState([])
  const [isSearching, setIsSearching]     = useState(false)
  const [searchError, setSearchError]     = useState(null)
  const [lastQuery, setLastQuery]         = useState('')
  const [isSubmitting, setIsSubmitting]   = useState(false)
  const [submitError, setSubmitError]     = useState(null)

  const nameInputRef    = useRef(null)
  const searchInputRef  = useRef(null)
  const debounceRef     = useRef(null)
  const searchCallIdRef = useRef(0)
  const stripRef        = useRef(null)
  // Ids added this session: only these animate in, so reopening step 2 or
  // stepping back and forward never replays the arrival for picks already there.
  const enterIdsRef     = useRef(new Set())
  const prevCountRef    = useRef(0)
  const [stripClosing, setStripClosing] = useState(false)
  const { reduced } = useMotionPreference()

  /* ─── Derived state ──────────────────────────────────────────────────────── */
  const trimmedName  = listName.trim()
  const isNameValid  = trimmedName.length > 0
  const isCreateValid = isNameValid && selectedGames.length > 0
  const hasAnyInput = (
    trimmedName !== '' ||
    description.trim() !== '' ||
    selectedGames.length > 0 ||
    searchTerm.trim() !== ''
  )

  /* ─── Reset when sheet closes ────────────────────────────────────────────── */
  const resetForm = () => {
    setStep(1)
    setListName('')
    setDescription('')
    setIsPublic(true)
    setSelectedGames([])
    enterIdsRef.current.clear()
    prevCountRef.current = 0
    setStripClosing(false)
    setSearchTerm('')
    setSearchResults([])
    setSearchError(null)
    setLastQuery('')
    setIsSubmitting(false)
    setSubmitError(null)
    setIsSearching(false)
    if (debounceRef.current) clearTimeout(debounceRef.current)
  }

  useEffect(() => {
    if (!isOpen) resetForm()
  }, [isOpen])

  // Same tap that opens the card. React commits this layout effect before
  // the click returns, so iOS treats the focus as part of that tap and the
  // keyboard rises with the card. No timer, and no wait for the enter
  // animation (keyboardOnOpen on the shell opts out of that hold).
  //
  // The same holds between the steps: Next and Back move the focus straight
  // from one field to the other inside the tap, so the keyboard stays where
  // it is. A timer here let the keyboard start down and come back up.
  useLayoutEffect(() => {
    if (!isOpen) return
    if (step === 2) searchInputRef.current?.focus()
    else nameInputRef.current?.focus()
  }, [isOpen, step])

  /* ─── Debounced game search ───────────────────────────────────────────────── */
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    const trimmed = searchTerm.trim()
    if (!trimmed) {
      setSearchResults([])
      setIsSearching(false)
      setSearchError(null)
      setLastQuery('')
      return
    }

    setIsSearching(true)
    setSearchError(null)
    const callId = ++searchCallIdRef.current

    debounceRef.current = setTimeout(async () => {
      try {
        const results = await searchGames(trimmed, 20)
        if (callId !== searchCallIdRef.current) return
        setSearchResults(results)
        setLastQuery(trimmed)
      } catch {
        if (callId !== searchCallIdRef.current) return
        setSearchError('Search failed. Please try again.')
        setSearchResults([])
        setLastQuery(trimmed)
      } finally {
        if (callId === searchCallIdRef.current) setIsSearching(false)
      }
    }, SEARCH_DEBOUNCE_MS)

    return () => { if (debounceRef.current) clearTimeout(debounceRef.current) }
  }, [searchTerm])

  /* ─── Toggle selection ───────────────────────────────────────────────────── */
  // Remove only: the × badge on a picked cover can never add a game back,
  // even if it is tapped while its cover is still shrinking out.
  const removeGame = (game) => {
    enterIdsRef.current.delete(game.id)
    if (selectedGames.length <= 1) setStripClosing(true)
    setSelectedGames((prev) => prev.filter((g) => g.id !== game.id))
  }

  // + adds, the filled check removes. Optimistic: the picked row and both
  // counts change in the same render as the tap.
  const toggleGame = (game) => {
    const alreadySelected = !!selectedGames.find((g) => g.id === game.id)
    if (alreadySelected) {
      removeGame(game)
    } else {
      enterIdsRef.current.add(game.id)
      setSelectedGames((prev) => [...prev, game])
    }
  }

  // A newly added cover is always last: scroll the row to bring it into view.
  useEffect(() => {
    if (selectedGames.length > prevCountRef.current) {
      requestAnimationFrame(() => {
        stripRef.current?.scrollTo({
          left: stripRef.current.scrollWidth,
          behavior: reduced ? 'auto' : 'smooth',
        })
      })
    }
    prevCountRef.current = selectedGames.length
  }, [selectedGames.length, reduced])

  /* ─── Step navigation ────────────────────────────────────────────────────── */
  const handleNext = () => {
    if (!isNameValid) return
    setSubmitError(null)
    setStep(2)
  }

  const handleBack = () => {
    setSubmitError(null)
    setStep(1)
  }

  /* ─── Submit — commits name + description + visibility + games ─────────── */
  const handleSubmit = async () => {
    if (!isCreateValid || isSubmitting) return
    setIsSubmitting(true)
    setSubmitError(null)
    try {
      await onCreate(trimmedName, description.trim(), selectedGames, isPublic)
      hapticSuccess()
      onClose()
    } catch (err) {
      console.error('[CreateListModal] onCreate failed:', err)
      setSubmitError(ugcErrorMessage(err) || 'Failed to create list. Please try again.')
      setIsSubmitting(false)
    }
  }

  /* ─── Cancel / discard ───────────────────────────────────────────────────── */
  const handleCancel = async () => {
    if (hasAnyInput) {
      // The discard sheet must not open underneath the keyboard.
      void hideKeyboard()
      if (!(await confirm(discardConfirm('list')))) return
    }
    onClose()
    // The keyboard goes down with the card, as it does for steady boxes.
    void hideKeyboard()
  }

  /* ─── Keyboard: Enter on name field advances to step 2, doesn't submit ──── */
  const handleNameKeyDown = (e) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    handleNext()
  }

  return (
    <>
    <CenteredModal
      isOpen={isOpen}
      onClose={handleCancel}
      ariaLabel={step === 1 ? 'Create a list' : `Add games to ${trimmedName || 'list'}`}
      maxWidth={400}
      className="clm-card"
      // One fixed size for both steps, set for the space above the keyboard.
      // The keyboard only slides the box, and a tap inside it (adding a game)
      // no longer drops the keyboard. Before, the box hugged its contents and
      // re-centred on every add, every search and every keyboard change.
      steady="fill"
      keyboardOnOpen
    >
      {step === 1 ? (
        /* ══════════════════════ STEP 1 — Identity ══════════════════════ */
        // data-kb-keep: a tap on Cancel, Next or the visibility pill must
        // not drop the keyboard first. When it did, the card slid down with
        // the keyboard, the button left the finger before the tap finished,
        // and Cancel needed a second tap. Never put this on an input itself
        // (keyboardInset.js matches it from the focused field upward).
        <div className="clm-step1" data-kb-keep="">
          <p className="clm-eyebrow">New List</p>

          <div className={`clm-name-field${isNameValid ? ' clm-name-field--filled' : ''}`}>
            <input
              ref={nameInputRef}
              className="clm-name-input"
              type="text"
              placeholder="Name your list…"
              value={listName}
              onChange={(e) => setListName(e.target.value.slice(0, NAME_MAX))}
              onKeyDown={handleNameKeyDown}
              autoComplete="off"
              maxLength={NAME_MAX}
            />
          </div>

          <textarea
            className="clm-desc-input"
            placeholder="Add a description… (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value.slice(0, 300))}
            rows={2}
            maxLength={300}
          />

          <div className="clm-step1-footer">
            <button
              type="button"
              className="clm-visibility-pill"
              onClick={() => setIsPublic((p) => !p)}
              aria-pressed={isPublic}
              aria-label={`Visibility: ${isPublic ? 'Public' : 'Private'}. Tap to toggle.`}
            >
              {isPublic ? <Globe size={14} aria-hidden="true" /> : <Lock size={14} aria-hidden="true" />}
              <span>{isPublic ? 'Public' : 'Private'}</span>
            </button>

            <div className="clm-step1-actions">
              <button type="button" className="clm-cancel-link" onClick={handleCancel}>
                Cancel
              </button>
              <button
                type="button"
                className="clm-next-btn"
                onClick={handleNext}
                disabled={!isNameValid}
              >
                Next
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* ══════════════════════ STEP 2 — Game picker ══════════════════════ */
        <div className="clm-step2">
          <div className="clm-step2-header">
            <button type="button" className="clm-back-btn" onClick={handleBack} aria-label="Back">
              <ChevronLeft size={18} aria-hidden="true" />
              <span>Back</span>
            </button>
            <span className="clm-step2-title">Add games</span>
            <button
              type="button"
              className="clm-create-btn"
              onClick={handleSubmit}
              disabled={!isCreateValid || isSubmitting}
            >
              {isSubmitting ? 'Creating…' : `Create · ${selectedGames.length}`}
            </button>
          </div>

          <div className="clm-progress-dots" aria-hidden="true">
            <span className="clm-dot" />
            <span className="clm-dot clm-dot--active" />
          </div>

          <p className="clm-step2-subtitle">Building {trimmedName}</p>

          {/* ── Pinned search input — stays fixed, visible above the keyboard ── */}
          <div className="clm-search-pinned">
            <div className="clm-search-row">
              <svg
                className="clm-search-icon"
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <circle cx="6.5" cy="6.5" r="5" stroke="currentColor" strokeWidth="1.5" />
                <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <input
                ref={searchInputRef}
                className="clm-search-input"
                type="search"
                placeholder="Search games to add"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </div>
          </div>

          {/* ── Scrollable body ─────────────────────────────────────────────── */}
          <div className="clm-body cm-scroll">
            {/* Picked games — pinned horizontal strip, tap-to-remove */}
            {/* Always here, at one height, so the first game added does not
                push the results down. */}
            {(
              <div className="clm-selected-section">
                <p className="clm-selected-label">
                  In this list&thinsp;·&thinsp;{selectedGames.length}
                </p>
                <div className="clm-selected-strip" ref={stripRef}>
                  {selectedGames.length === 0 && !stripClosing ? (
                    <p className="clm-selected-empty">Games you add show up here</p>
                  ) : null}
                  <AnimatePresence initial={false} onExitComplete={() => setStripClosing(false)}>
                    {selectedGames.map((game) => (
                      <motion.div
                        key={game.id}
                        className="clm-selected-thumb"
                        {...pickedCoverMotion(reduced, enterIdsRef.current.has(game.id))}
                      >
                        {game.image ? (
                          <img
                            src={game.image}
                            alt={game.title}
                            className="clm-selected-img"
                            draggable={false}
                          />
                        ) : (
                          <div className="clm-selected-img clm-selected-img--placeholder">
                            {game.title?.charAt(0) || '?'}
                          </div>
                        )}
                        <button
                          type="button"
                          className="clm-selected-remove"
                          onClick={() => removeGame(game)}
                          aria-label={`Remove ${game.title}`}
                        >
                          <span className="clm-selected-remove__badge" aria-hidden="true">
                            <X size={12} strokeWidth={2.6} />
                          </span>
                        </button>
                      </motion.div>
                    ))}
                  </AnimatePresence>
                </div>
              </div>
            )}

            {/* Status lines. "Searching…" is not one of them: it takes the
                place of the Results label below, so nothing moves while a
                search runs. */}
            {searchError && (
              <p className="clm-status clm-status--error">{searchError}</p>
            )}
            {!isSearching &&
              searchTerm.trim() !== '' &&
              searchTerm.trim() === lastQuery &&
              searchResults.length === 0 &&
              !searchError && (
                <EmptyState icon={SearchX} size="inline" body={`No games found for "${searchTerm}".`} />
              )}

            {/* Results — row list: cover + title + year/dev + add/added toggle */}
            {(searchResults.length > 0 || isSearching) && (
              <div className="clm-row-list-section">
                <p className="clm-selected-label" aria-live="polite">
                  {isSearching ? 'Searching…' : 'Results'}
                </p>
                <div className="clm-row-list" role="list">
                  {searchResults.map((game) => {
                    const isSelected = !!selectedGames.find((g) => g.id === game.id)
                    const meta = [game.year, game.developer].filter(Boolean).join(' · ')
                    return (
                      <button
                        key={game.id}
                        type="button"
                        role="listitem"
                        className="clm-row-item"
                        onClick={() => toggleGame(game)}
                        aria-label={`${isSelected ? 'Remove' : 'Add'} ${game.title}`}
                        aria-pressed={isSelected}
                      >
                        {game.image ? (
                          <img
                            src={game.image}
                            alt=""
                            className="clm-row-cover"
                            draggable={false}
                          />
                        ) : (
                          <div className="clm-row-cover clm-row-cover--placeholder">
                            {game.title?.charAt(0) || '?'}
                          </div>
                        )}
                        <div className="clm-row-info">
                          <p className="clm-row-title">{game.title}</p>
                          {meta && <p className="clm-row-meta">{meta}</p>}
                        </div>
                        <span
                          className={`clm-row-toggle${isSelected ? ' clm-row-toggle--selected' : ''}`}
                          aria-hidden="true"
                        >
                          <Plus size={14} strokeWidth={2.5} className="clm-row-toggle__icon clm-row-toggle__icon--plus" />
                          <Check size={14} strokeWidth={2.5} className="clm-row-toggle__icon clm-row-toggle__icon--check" />
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {submitError && (
              <p className="clm-status clm-status--error" role="alert">{submitError}</p>
            )}
          </div>
        </div>
      )}
    </CenteredModal>
    {confirmSheet}
    </>
  )
}

export default CreateListModal
