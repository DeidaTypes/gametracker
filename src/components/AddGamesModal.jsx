import React, { useState, useEffect, useRef } from 'react'
import { SearchX, Plus, Check, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { MOTION, EASE } from '../motion/xMotion'
import { searchGames } from '../services/searchService'
import {
  getGamesFromList,
  addGameToList as localAddGameToList,
  removeGameFromList as localRemoveGameFromList,
} from '../services/libraryService'
import {
  addGameToList as sbAddGameToList,
  removeGameFromList as sbRemoveGameFromList,
  getListById,
  isTrackerList,
} from '../services/listService'
import CenteredModal from './CenteredModal'
import { showToast } from './Toast'
import EmptyState from './EmptyState'
import { hapticLight } from '../utils/haptics'
import './AddGamesModal.css'
// The tray, the search spinner and the result rows are the New list box's.
import './CreateListModal.css'

const SEARCH_DEBOUNCE_MS = 300

// A tap on a result or a tray cover must not take focus from the search
// field: on iOS that drops the keyboard, and the box slides with it.
function holdFocus(e) {
  e.preventDefault()
}

// Same arrival as the New list box (CreateListModal): a game added now rises
// into the tray; one taken out shrinks away and its space closes. Games the
// list already had are simply there. Reduce Motion: fades only.
function trayCoverMotion(reduced, animateIn) {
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
    initial: animateIn ? { opacity: 0, transform: 'translateY(12px) scale(0.5)' } : false,
    animate: { opacity: 1, transform: 'translateY(0px) scale(1)', transition: t(360, EASE.move) },
    exit: {
      opacity: 0,
      transform: 'translateY(0px) scale(0.6)',
      width: 0,
      marginRight: 0,
      transition: t(MOTION.tabOut, EASE.leave),
    },
  }
}

/**
 * AddGamesModal
 *
 * For CUSTOM lists (Supabase UUIDs): each game tap immediately writes to
 * list_games via addGameToList. Removals also write immediately.
 *
 * For TRACKER lists: games are collected in addedGames state and flushed
 * via the onAddGames callback when the user taps "Done".
 */
function AddGamesModal({
  isOpen,
  onClose,
  listId,
  listName,
  listDescription,
  onAddGames,
}) {
  const [searchTerm, setSearchTerm] = useState('')
  const [searchResults, setSearchResults] = useState([])
  const [isSearching, setIsSearching] = useState(false)
  const [searchError, setSearchError] = useState(null)
  const [lastCompletedQuery, setLastCompletedQuery] = useState('')
  const [addedGames, setAddedGames] = useState([])
  const [existingGames, setExistingGames] = useState([])

  const debounceRef = useRef(null)
  const searchCallIdRef = useRef(0)

  const isCustom = listId ? !isTrackerList(listId) : false
  const { reduced } = useMotionPreference()

  // Keyboard-aware sizing is handled by CenteredModal: the card centers in
  // the visual viewport, so the pinned search input + results stay visible
  // above the keyboard.

  // Load existing games on open; reset on close.
  useEffect(() => {
    if (isOpen) {
      const loadGames = async () => {
        let games = []
        if (isCustom && listId) {
          const list = await getListById(listId)
          games = list?.games || []
        } else {
          games = getGamesFromList(listId) || []
        }
        setExistingGames(games)
      }
      loadGames()
    } else {
      setSearchTerm('')
      setSearchResults([])
      setIsSearching(false)
      setSearchError(null)
      setLastCompletedQuery('')
      setAddedGames([])
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [isOpen, listId, isCustom])

  // Search debounce — results include in-list games (shown with checkmark)
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)

    const trimmed = searchTerm.trim()
    if (!trimmed) {
      setSearchResults([])
      setIsSearching(false)
      setSearchError(null)
      setLastCompletedQuery('')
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
        setLastCompletedQuery(trimmed)
      } catch (err) {
        if (callId !== searchCallIdRef.current) return
        console.error('Search error:', err)
        setSearchError('Failed to search games. Please try again.')
        setSearchResults([])
        setLastCompletedQuery(trimmed)
      } finally {
        if (callId === searchCallIdRef.current) setIsSearching(false)
      }
    }, SEARCH_DEBOUNCE_MS)

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [searchTerm])

  const isGameInList = (game) => {
    const id = String(game.id ?? game.igdb_game_id)
    return (
      existingGames.some((g) => String(g.id ?? g.igdb_game_id) === id) ||
      addedGames.some((g) => String(g.id) === id)
    )
  }

  // Optimistic ADD: the game appears in the list immediately, then we confirm
  // with the store. On failure we roll the optimistic state back and toast.
  const handleAddGame = async (game) => {
    if (isGameInList(game)) return

    const gameId = String(game.id ?? game.igdb_game_id)
    const position = existingGames.length + addedGames.length

    // 1) Optimistic UI — show it added right away.
    void hapticLight()
    setAddedGames((prev) => [...prev, game])

    // 2) Persist, rolling back on any failure.
    try {
      if (isCustom) {
        await sbAddGameToList(listId, game.id, position, {
          title: game.title,
          image: game.image,
        })
      } else {
        const ok = localAddGameToList(listId, game)
        if (!ok) throw new Error('Local list write failed')
        window.dispatchEvent(new Event('libraryUpdated'))
      }
    } catch (err) {
      console.error('[AddGamesModal] add failed:', err)
      setAddedGames((prev) => prev.filter((g) => String(g.id) !== gameId))
      showToast("Couldn't add that game", 'error', null, null, null, {
        sub: 'Check your connection and try again',
      })
    }
    // No "Added" toast: the cover rising into the tray is the confirmation,
    // and a toast per game covered the box while adding several.
  }

  // Optimistic REMOVE / toggle-off: reflect the removal instantly, then sync.
  // On failure, restore the previous state and toast.
  const handleRemoveGame = async (game) => {
    const gameId = String(game.id ?? game.igdb_game_id)
    const prevAdded = addedGames
    const prevExisting = existingGames

    // 1) Optimistic removal from whichever bucket holds it.
    setAddedGames((prev) => prev.filter((g) => String(g.id) !== gameId))
    setExistingGames((prev) =>
      prev.filter((g) => String(g.id ?? g.igdb_game_id) !== gameId)
    )

    // 2) Persist, rolling back on failure.
    try {
      if (isCustom) {
        await sbRemoveGameFromList(listId, game.id ?? game.igdb_game_id)
      } else {
        localRemoveGameFromList(listId, game.id ?? game.igdb_game_id)
        window.dispatchEvent(new Event('libraryUpdated'))
      }
    } catch (err) {
      console.error('[AddGamesModal] remove failed:', err)
      setAddedGames(prevAdded)
      setExistingGames(prevExisting)
      showToast("Couldn't remove that game", 'error', null, null, null, {
        sub: 'Check your connection and try again',
      })
    }
  }

  // Writes now persist on each tap (custom → Supabase, tracker → local store),
  // so "Done" just closes. `onAddGames` is still notified for any caller that
  // wants the session's added games, but persistence no longer depends on it.
  const handleDone = () => {
    if (addedGames.length > 0 && onAddGames) {
      onAddGames(addedGames)
    }
    onClose()
  }

  // Newest first, so a game added now rises in at the front of the tray
  // where it can be seen, ahead of what the list already had.
  const addedIds = new Set(addedGames.map((g) => String(g.id)))
  const trayGames = [...addedGames].reverse().concat(existingGames)

  return (
    <CenteredModal
      isOpen={isOpen}
      onClose={handleDone}
      ariaLabel={`Add games to ${listName || 'list'}`}
      maxWidth={400}
      className="agm-card clm-card"
      // One fixed size, set for the space above the keyboard. The keyboard
      // only slides the box. It does not open by itself: it comes up when
      // the search field is tapped.
      steady="fill"
    >
      <div className="clm-step2">
        <div className="clm-step2-header">
          <span className="clm-step2-title agm-title">Add to {listName || 'list'}</span>
          <button type="button" className="clm-create-btn" onClick={handleDone}>
            Done
          </button>
        </div>

        {/* The spinner inside the field is the only "searching" sign, so
            nothing below it moves. */}
        <div className="clm-search-pinned">
          <div className={`clm-search-row${isSearching ? ' clm-search-row--busy' : ''}`}>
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
              type="search"
              className="clm-search-input"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search games to add"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            <span className="clm-search-spin" aria-hidden="true" />
          </div>
        </div>

        {/* The tray: everything in the list, newest first. One fixed row.
            Tap a cover to take it out. */}
        <div className="clm-tray">
          <span className="clm-tray__label">In list · {trayGames.length}</span>
          <div className="clm-tray__strip">
            {trayGames.length === 0 ? (
              <span className="clm-tray__empty">Nothing yet. Tap + on a game.</span>
            ) : null}
            <AnimatePresence initial={false}>
              {trayGames.map((game) => {
                const id = String(game.id ?? game.igdb_game_id)
                return (
                  <motion.button
                    key={id}
                    type="button"
                    className="clm-chip"
                    onMouseDown={holdFocus}
                    onClick={() => handleRemoveGame(game)}
                    aria-label={`Remove ${game.title} from list`}
                    {...trayCoverMotion(reduced, addedIds.has(id))}
                  >
                    {game.image ? (
                      <img src={game.image} alt="" className="clm-chip__img" draggable={false} />
                    ) : (
                      <span className="clm-chip__img clm-chip__img--placeholder">
                        {game.title?.charAt(0) || '?'}
                      </span>
                    )}
                    <span className="clm-chip__x" aria-hidden="true">
                      <X size={10} strokeWidth={3} />
                    </span>
                  </motion.button>
                )
              })}
            </AnimatePresence>
          </div>
        </div>

        <div className="clm-body cm-scroll">
          {searchTerm.trim() === '' && searchResults.length === 0 && !searchError ? (
            <p className="clm-idle">Search for a game, then tap + to add it.</p>
          ) : null}
          {searchError && (
            <p className="clm-status clm-status--error" role="alert">
              {searchError}
            </p>
          )}
          {!isSearching &&
            searchTerm.trim() !== '' &&
            searchTerm.trim() === lastCompletedQuery &&
            searchResults.length === 0 &&
            !searchError && (
              <EmptyState icon={SearchX} size="inline" body={`No games found for "${searchTerm}".`} />
            )}

          {searchResults.length > 0 && (
            <div className="clm-row-list-section">
              <div className="clm-row-list" role="list">
                {searchResults.map((game) => {
                  const inList = isGameInList(game)
                  const meta = [game.year, game.developer].filter(Boolean).join(' · ')
                  return (
                    <button
                      key={game.id}
                      type="button"
                      role="listitem"
                      className="clm-row-item"
                      onMouseDown={holdFocus}
                      onClick={() => (inList ? handleRemoveGame(game) : handleAddGame(game))}
                      aria-label={`${inList ? 'Remove' : 'Add'} ${game.title}`}
                      aria-pressed={inList}
                    >
                      {game.image ? (
                        <img src={game.image} alt="" className="clm-row-cover" draggable={false} />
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
                        className={`clm-row-toggle${inList ? ' clm-row-toggle--selected' : ''}`}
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
        </div>
      </div>
    </CenteredModal>
  )
}

export default AddGamesModal
