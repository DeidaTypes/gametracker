import React, { useCallback, useEffect, useRef, useState } from 'react'
import { LuCheck } from 'react-icons/lu'
import { SearchX } from 'lucide-react'
import MenuSheet from '../MenuSheet'
import EmptyState from '../EmptyState'
import { PickerField, PickerLabel, PickerRow } from '../GamePickerSheet'
import { showToast } from '../Toast'
import { getContinuePlayingGames, getGameStatus, setGameStatus } from '../../services/libraryService'
import { peekSearchCache, searchGames } from '../../services/searchService'
import { setHomeNowPlayingGameId } from '../../services/userSettingsService'
import './HomeNowPlayingPicker.css'

const SEARCH_LIMIT = 20

function readPlaying() {
  try {
    return getContinuePlayingGames(10000)
  } catch {
    return []
  }
}

function GameChoice({ game, meta, selected, onChoose }) {
  return (
    <div className={`npp-row${selected ? ' npp-row--on' : ''}`}>
      <PickerRow game={game} meta={meta} onChoose={() => onChoose(game)} />
      {selected ? <LuCheck size={18} className="npp-check" aria-hidden="true" /> : null}
    </div>
  )
}

/**
 * Show on Home — Currently Playing, most recently played first, then the
 * shared game search field. The playing rows are read synchronously so
 * the sheet opens with them already drawn.
 */
function HomeNowPlayingPicker({ isOpen, onClose, showingId }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const inputRef = useRef(null)
  const debounceRef = useRef(null)
  const playing = isOpen ? readPlaying() : []
  const playingIds = new Set(playing.map((game) => String(game.id)))
  const showing = showingId == null ? null : String(showingId)
  const trimmed = query.trim()

  const clearSearch = useCallback(() => {
    clearTimeout(debounceRef.current)
    setQuery('')
    setResults([])
    setLoading(false)
    setError(null)
  }, [])

  useEffect(() => () => clearTimeout(debounceRef.current), [])

  useEffect(() => {
    if (!isOpen) clearSearch()
  }, [isOpen, clearSearch])

  const choose = useCallback((game) => {
    const id = String(game.id)
    if (getGameStatus(id) !== 'currently') {
      const ok = setGameStatus(id, 'currently', {
        id: game.id,
        title: game.title,
        image: game.image || game.coverUrl || null,
      })
      if (!ok) {
        showToast("Couldn't update that game", 'error', null, null, null, { sub: 'Try again' })
        return
      }
    }
    setHomeNowPlayingGameId(id)
    onClose()
  }, [onClose])

  const handleQueryChange = useCallback((e) => {
    const val = e.target.value
    setQuery(val)
    clearTimeout(debounceRef.current)

    const term = val.trim()
    if (!term) {
      setResults([])
      setLoading(false)
      setError(null)
      return
    }

    const cached = peekSearchCache(term, SEARCH_LIMIT)
    if (cached) {
      setResults(cached)
      setLoading(false)
      setError(null)
      return
    }

    setLoading(true)
    setError(null)
    debounceRef.current = setTimeout(async () => {
      try {
        const games = await searchGames(term, SEARCH_LIMIT)
        setResults(games)
      } catch (err) {
        console.error('[HomeNowPlayingPicker] search failed:', err)
        setError('Search failed. Please try again.')
        setResults([])
      } finally {
        setLoading(false)
      }
    }, 300)
  }, [])

  const handleClear = useCallback(() => {
    clearSearch()
    inputRef.current?.focus()
  }, [clearSearch])

  const showingGame = playing.find((g) => String(g.id) === showing) || null
  const otherPlaying = showingGame ? playing.filter((g) => g !== showingGame) : playing

  let resultsPane = null
  if (trimmed) {
    if (results.length > 0) {
      resultsPane = (
        <section>
          <PickerLabel>Results</PickerLabel>
          <div className="gps-list">
            {results.map((game) => {
              const id = String(game.id)
              const inPlaying = playingIds.has(id)
              return (
                <GameChoice
                  key={id}
                  game={game}
                  selected={id === showing}
                  meta={inPlaying ? null : 'Adds to Playing'}
                  onChoose={choose}
                />
              )
            })}
          </div>
        </section>
      )
    } else if (loading) {
      // The field's spinner says it is searching; nothing to show yet.
      resultsPane = null
    } else if (error) {
      resultsPane = (
        <p className="gps-state-row gps-state-row--error" aria-live="assertive">
          {error}
        </p>
      )
    } else {
      resultsPane = (
        <div aria-live="polite">
          <EmptyState icon={SearchX} size="inline" body={`No games found for "${trimmed}"`} />
        </div>
      )
    }
  }

  return (
    <MenuSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Show on Home"
      ariaLabel="Show on Home"
    >
      {/* data-kb-keep: a tap anywhere in here leaves the keyboard up (see
          tapKeepsKeyboard in keyboardInset.js). Without it the first tap on a
          result only dismissed the keyboard, iOS dropped the click as the
          keyboard went away, and it took a second tap to choose the game. */}
      <div className="npp-keep" data-kb-keep="">
        {/* The game on Home now, then search right under it, then the rest of
            Currently Playing. With a long Playing list the field used to sit
            below every row, off the bottom of the sheet. While a search is
            typed its results take the place of the rest of the list. */}
        {showingGame ? (
          <div className="gps-list">
            <GameChoice game={showingGame} selected onChoose={choose} />
          </div>
        ) : null}
        <PickerField
          value={query}
          onChange={handleQueryChange}
          onClear={handleClear}
          inputRef={inputRef}
          busy={Boolean(trimmed) && loading}
        />
        {/* Only this part scrolls. The title, the current game and the search
            field stay put above it, so the field can never leave the screen. */}
        <div className="npp-scroll">
          {trimmed ? resultsPane : otherPlaying.length > 0 ? (
            <div className="gps-list">
              {otherPlaying.map((game) => (
                <GameChoice
                  key={String(game.id)}
                  game={game}
                  selected={false}
                  onChoose={choose}
                />
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </MenuSheet>
  )
}

export default HomeNowPlayingPicker
