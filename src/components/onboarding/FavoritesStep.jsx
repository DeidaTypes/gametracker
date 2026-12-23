import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { Gamepad2, Plus, X } from 'lucide-react'
import { searchGames } from '../../services/searchService'
import { getBestImageUrl } from '../../services/imageUtils'
import { useMotionPreference } from '../../hooks/useMotionPreference'
import { hapticImpact } from '../../utils/haptics'
import { MOTION, EASE } from '../../motion/xMotion'
import SearchField from '../SearchField'
import './FavoritesStep.css'

const FAVORITES_MAX = 4
const SEARCH_DEBOUNCE_MS = 300

/**
 * The same search the old picker made: searchGames(term, 20), 300ms after
 * the last keystroke. Shared by the favorites step and the now-playing step.
 * A newer keystroke (or a clear) bumps the request id so a late response
 * cannot refill a field the user already emptied.
 *
 * The last results stay on screen while the next search runs (`loading`
 * drives the spinner in the field), so typing never swaps the list for a
 * "Searching…" panel and back. `searchedFor` is the term the results on
 * screen belong to; it is empty until a search has come back.
 */
export function useOnboardingGameSearch() {
  const inputRef = useRef(null)
  const debounceRef = useRef(null)
  const reqRef = useRef(0)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [searchedFor, setSearchedFor] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => () => {
    clearTimeout(debounceRef.current)
    reqRef.current += 1
  }, [])

  const onQueryChange = useCallback((val) => {
    setQuery(val)
    clearTimeout(debounceRef.current)
    const trimmed = val.trim()
    if (!trimmed) {
      reqRef.current += 1
      setResults([])
      setSearchedFor('')
      setLoading(false)
      setError(null)
      return
    }
    setLoading(true)
    setError(null)
    const req = ++reqRef.current
    debounceRef.current = setTimeout(async () => {
      try {
        const games = await searchGames(trimmed, 20)
        if (req !== reqRef.current) return
        setResults(Array.isArray(games) ? games : [])
        setSearchedFor(trimmed)
      } catch (err) {
        if (req !== reqRef.current) return
        console.error('[Onboarding] search failed:', err)
        setError('Search failed — please try again.')
        setResults([])
        setSearchedFor('')
      } finally {
        if (req === reqRef.current) setLoading(false)
      }
    }, SEARCH_DEBOUNCE_MS)
  }, [])

  return { query, onQueryChange, results, searchedFor, loading, error, inputRef }
}

/**
 * The title block above the search field, and how far the step slides up
 * when the keyboard opens. The block is never unmounted: the step moves up
 * by exactly its height (a transform, timed to the keyboard) while it fades,
 * so the field ends up where the title was without anything snapping.
 * Spread `shift` on the step root and `lead` on the block. The CSS is in
 * src/pages/Onboarding.css (.ob-kb, .ob-lead).
 */
export function useLeadShift() {
  const leadRef = useRef(null)
  const [height, setHeight] = useState(0)

  useLayoutEffect(() => {
    const el = leadRef.current
    if (!el) return undefined
    const measure = () => setHeight(el.offsetHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return {
    lead: { ref: leadRef, className: 'ob-lead' },
    shift: { style: { '--ob-lead-h': `${height}px` } },
  }
}

/** Slim row the favorites write already stores: id, title, image, developer. */
export function slimPick(game) {
  return {
    id: game.id,
    title: game.title || '',
    image: game.image || null,
    developer: game.developer || '',
  }
}

export function sameGameId(a, b) {
  return a != null && b != null && String(a) === String(b)
}

function yearText(game) {
  const year = Number(game?.year)
  return Number.isFinite(year) && year > 0 ? String(year) : ''
}

export function ObCover({ game, className, px = 240 }) {
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const url = failed ? null : getBestImageUrl(game, px)
  if (!url) {
    return (
      <span className={`${className} is-fallback`} aria-hidden="true">
        <Gamepad2 size={16} strokeWidth={1.8} />
      </span>
    )
  }
  return (
    <img
      src={url}
      alt=""
      className={className}
      draggable={false}
      data-in={loaded ? '' : undefined}
      onLoad={() => setLoaded(true)}
      onError={() => setFailed(true)}
    />
  )
}

/**
 * Step 3. Search on top, four equal slots underneath. A result drops into
 * the next empty slot, the field clears, and the cursor stays put.
 */
export default function FavoritesStep({ games, onChange }) {
  const { reduced } = useMotionPreference()
  const { lead, shift } = useLeadShift()
  const { query, onQueryChange, results, searchedFor, loading, error, inputRef } =
    useOnboardingGameSearch()
  const gamesRef = useRef(games)
  gamesRef.current = games
  const trimmed = query.trim()
  const full = games.length >= FAVORITES_MAX

  const note =
    games.length === 0
      ? 'Pick up to 4'
      : games.length >= FAVORITES_MAX
        ? 'All 4 picked'
        : `${games.length} of 4 picked`

  const pick = (game) => {
    const current = gamesRef.current
    if (
      current.length >= FAVORITES_MAX ||
      current.some((g) => sameGameId(g.id, game.id))
    ) {
      return
    }
    hapticImpact('Light')
    const next = [...current, slimPick(game)]
    gamesRef.current = next
    onChange(next)
    onQueryChange('')
    const el = inputRef.current
    el?.focus({ preventScroll: true })
    queueMicrotask(() => el?.focus({ preventScroll: true }))
  }

  const remove = (id) => {
    hapticImpact('Light')
    const next = gamesRef.current.filter((g) => !sameGameId(g.id, id))
    gamesRef.current = next
    onChange(next)
  }

  const pop = reduced
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1 },
        transition: { duration: MOTION.reducedFade / 1000, ease: EASE.fade },
      }
    : {
        // The cover rises into its slot from where the results were.
        initial: { opacity: 0, y: 12, scale: 0.6 },
        animate: { opacity: 1, y: 0, scale: 1 },
        transition: { duration: 0.36, ease: EASE.move },
      }

  // What the list under the field shows. null keeps it closed: the first
  // search of a term shows only the spinner in the field until it lands.
  let drop = null
  if (trimmed && error) {
    drop = <div className="sfield__empty" role="alert">{error}</div>
  } else if (trimmed && results.length > 0) {
    drop = results.map((game) => {
          const taken = games.some((g) => sameGameId(g.id, game.id))
          const disabled = full || taken
          const sub = taken
            ? 'Already in your 4'
            : full
              ? 'Remove one to swap'
              : yearText(game)
          return (
            <button
              key={game.id}
              type="button"
              className="sfield__row"
              role="option"
              aria-selected={taken}
              disabled={disabled}
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={(event) => {
                event.currentTarget.dataset.obStartX = String(event.clientX)
                event.currentTarget.dataset.obStartY = String(event.clientY)
              }}
              onClick={(event) => {
                const sx = Number(event.currentTarget.dataset.obStartX)
                const sy = Number(event.currentTarget.dataset.obStartY)
                if (
                  Number.isFinite(sx) &&
                  Math.hypot(event.clientX - sx, event.clientY - sy) > 8
                ) {
                  return
                }
                pick(game)
              }}
            >
              <ObCover game={game} className="sfield__cover" px={92} />
              <span className="sfield__meta">
                <span className="sfield__title">{game.title}</span>
                {sub ? <span className="sfield__sub">{sub}</span> : null}
              </span>
            </button>
          )
    })
  } else if (trimmed && !loading && searchedFor) {
    drop = (
      <div className="sfield__empty" role="status">
        No games named ‘{trimmed}’
      </div>
    )
  }

  return (
    <div className="ob-fav ob-kb" {...shift}>
      <div {...lead}>
        <h1 className="ob-title text-display-l">Your 4 favorites</h1>
        <p className="ob-sub text-body">
          The ones you&rsquo;d defend forever. They sit at the top of your profile.
        </p>
      </div>

      <SearchField
        onboarding
        ref={inputRef}
        value={query}
        busy={Boolean(trimmed) && loading}
        onChange={(event) => onQueryChange(event.target.value)}
        onClear={() => onQueryChange('')}
      >
        {drop}
      </SearchField>

      <div className="ob-fav__slots" role="list" aria-label="Your 4 favorites">
        {Array.from({ length: FAVORITES_MAX }, (_, i) => {
          const game = games[i]
          if (!game) {
            return (
              <button
                key={`empty-${i}`}
                type="button"
                className="ob-fav__slot"
                role="listitem"
                aria-label="Add a favorite"
                onClick={() => inputRef.current?.focus({ preventScroll: true })}
              >
                <Plus size={22} strokeWidth={1.8} />
              </button>
            )
          }
          return (
            <motion.button
              key={game.id}
              type="button"
              className="ob-fav__slot ob-fav__slot--on"
              role="listitem"
              aria-label={`Remove ${game.title}`}
              onClick={() => remove(game.id)}
              {...pop}
            >
              <ObCover game={game} className="ob-fav__art" px={240} />
              <span className="ob-fav__rm" aria-hidden="true">
                <X size={11} strokeWidth={3} />
              </span>
            </motion.button>
          )
        })}
      </div>

      <p className="ob-note text-caption" aria-live="polite">{note}</p>
    </div>
  )
}
