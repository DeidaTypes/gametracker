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
import './AddGamesModal.css'

const SEARCH_DEBOUNCE_MS = 300
const COLLAPSE_THRESHOLD = 5

// A game added to "In this list" arrives (opacity 0 -> 1, scale .8 -> 1, popIn
// on the move curve) and leaves (opacity -> 0, scale -> .8 on the leave curve
// while its row closes). The 200 ms leave is MOTION.tabOut. Reduce Motion:
// fades only, no scale.
function inListRowMotion(reduced, animateIn) {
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
      height: 0,
      transition: t(MOTION.tabOut, EASE.leave),
    },
  }
}

// ── Shared row component used for both search results and "In this list" ──
function GameRow({ game, mode, isInList, onAdd, onRemove }) {
  const handleRowClick = () => {
    if (mode === 'existing') return
    if (isInList) {
      onRemove(game)
    } else {
      onAdd(game)
    }
  }

  return (
    <div
      className={`agm-game-row${mode === 'existing' ? ' agm-game-row--existing' : ''}`}
      onClick={handleRowClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          handleRowClick()
        }
      }}
      aria-label={
        mode === 'existing'
          ? game.title
          : isInList
          ? `Remove ${game.title} from list`
          : `Add ${game.title} to list`
      }
    >
      {game.image ? (
        <img
          src={game.image}
          alt={game.title}
          className="agm-game-cover"
        />
      ) : (
        <div className="agm-game-cover agm-game-cover--placeholder">
          {game.title?.charAt(0) || '?'}
        </div>
      )}

      <div className="agm-game-info">
        <div className="agm-game-title">{game.title}</div>
        <div className="agm-game-meta">
          {[game.year, game.developer].filter(Boolean).join(' · ')}
        </div>
      </div>

      {mode === 'existing' ? (
        <button
          type="button"
          className="agm-remove-btn"
          onClick={(e) => {
            e.stopPropagation()
            onRemove(game)
          }}
          aria-label={`Remove ${game.title} from list`}
        >
          <span className="agm-remove-btn__badge" aria-hidden="true">
            <X size={12} strokeWidth={2.6} />
          </span>
        </button>
      ) : (
        // One circle for both states so + fills and swaps to a check in place.
        // The whole row is the tap target (it adds, or removes when checked).
        <span
          className={`agm-toggle${isInList ? ' agm-toggle--on' : ''}`}
          aria-hidden="true"
        >
          <Plus size={14} strokeWidth={2.2} className="agm-toggle__icon agm-toggle__icon--plus" />
          <Check size={14} strokeWidth={2.2} className="agm-toggle__icon agm-toggle__icon--check" />
        </span>
      )}
    </div>
  )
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
  const [existingExpanded, setExistingExpanded] = useState(false)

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
        // Auto-expand when the list is small enough to show in full
        setExistingExpanded(games.length <= COLLAPSE_THRESHOLD && games.length > 0)
      }
      loadGames()
    } else {
      setSearchTerm('')
      setSearchResults([])
      setIsSearching(false)
      setSearchError(null)
      setLastCompletedQuery('')
      setAddedGames([])
      setExistingExpanded(false)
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
      return
    }

    showToast(listName ? `Added to ${listName}` : 'Added to list', 'success', 1800, null, null, {
      image: game.image || null,
      sub: game.title,
      tone: 'list',
    })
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

  const allExistingGames = [...existingGames, ...addedGames]
  const hasMoreThanThreshold = allExistingGames.length > COLLAPSE_THRESHOLD
  const visibleExistingGames = existingExpanded
    ? allExistingGames
    : allExistingGames.slice(0, COLLAPSE_THRESHOLD)

  return (
    <CenteredModal
      isOpen={isOpen}
      onClose={handleDone}
      ariaLabel={`Add games to ${listName || 'list'}`}
      maxWidth={400}
      className="agm-card"
    >
      {/* ── Header row: title left, Done top-right ── */}
      <div className="agm-header">
        <h2 className="agm-header-title">Add to {listName || 'List'}</h2>
        <button type="button" className="agm-done-link" onClick={handleDone}>
          Done
        </button>
      </div>

      {/* ── Pinned search input — stays fixed below the header, always
           visible above the keyboard, never scrolls away ── */}
      <div className="agm-search-pinned">
        <div className="agm-search-row">
          <svg
            className="agm-search-icon"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="6.5" cy="6.5" r="5" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M10.5 10.5L14 14"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
          <input
            type="text"
            className="agm-search-input"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search games…"
            autoComplete="off"
            autoFocus
          />
        </div>
      </div>

      {/* ── Scrollable results body — shrinks to the space above the
           keyboard; results scroll here without covering the input ── */}
      <div className="agm-body cm-scroll">
        {/* Status */}
        {isSearching && (
          <p className="agm-status" aria-live="polite">
            Searching…
          </p>
        )}
        {searchError && (
          <p className="agm-status agm-status--error" role="alert">
            {searchError}
          </p>
        )}

        {/* Search results */}
        {searchResults.length > 0 && (
          <div className="agm-results-list" role="list">
            {searchResults.map((game) => (
              <GameRow
                key={game.id}
                game={game}
                mode="search"
                isInList={isGameInList(game)}
                onAdd={handleAddGame}
                onRemove={handleRemoveGame}
              />
            ))}
          </div>
        )}

        {/* No results */}
        {!isSearching &&
          searchTerm.trim() !== '' &&
          searchTerm.trim() === lastCompletedQuery &&
          searchResults.length === 0 &&
          !searchError && (
            <EmptyState icon={SearchX} size="inline" body={`No games found for "${searchTerm}".`} />
          )}

        {/* ── In this list section ── */}
        {allExistingGames.length > 0 && (
          <div className="agm-in-list">
            <div className="agm-in-list-header">
              <span className="agm-in-list-label">
                In this list ({allExistingGames.length})
              </span>
              {hasMoreThanThreshold && (
                <button
                  type="button"
                  className="agm-show-all-btn"
                  onClick={() => setExistingExpanded((s) => !s)}
                >
                  {existingExpanded ? 'Show less' : 'Show all'}
                </button>
              )}
            </div>
            <div className="agm-results-list" role="list">
              <AnimatePresence initial={false}>
                {visibleExistingGames.map((game) => {
                  const id = String(game.id ?? game.igdb_game_id)
                  // Only games added in this session animate in; the ones the
                  // list already had are simply there.
                  const addedNow = addedGames.some((g) => String(g.id) === id)
                  return (
                    <motion.div
                      key={id}
                      role="listitem"
                      className="agm-row-wrap"
                      {...inListRowMotion(reduced, addedNow)}
                    >
                      <GameRow
                        game={game}
                        mode="existing"
                        isInList={true}
                        onAdd={handleAddGame}
                        onRemove={handleRemoveGame}
                      />
                    </motion.div>
                  )
                })}
              </AnimatePresence>
            </div>
          </div>
        )}
      </div>
    </CenteredModal>
  )
}

export default AddGamesModal
