import React, { useCallback, useEffect, useState } from 'react'
import ReservedSlot from './ReservedSlot'
import { Arrive } from './motion/ContentSwap'
import {
  getStoreLinks,
  peekOrderedStoreLinks,
  getMyPlatforms,
  orderStoreLinks,
  summarizeStoreLinks,
} from '../services/storeLinks'
import { getSWR, peekSWR, subscribeSWR } from '../services/swrCache'
import { runAfterSlide } from '../motion/xMotion'
import { hapticImpact } from '../utils/haptics'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { MOTION } from '../motion/xMotion'
import './WhereToBuy.css'

// IGDB-backed, same window as the game page cache.
const STORES_TTL_MS = 5 * 60 * 1000

function storesCacheKey(gameId) {
  return gameId ? `stores:${gameId}` : null
}

const STORAGE_KEY = 'cp.wtb.open'

function readOpenPref() {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function writeOpenPref(open) {
  try {
    localStorage.setItem(STORAGE_KEY, open ? '1' : '0')
  } catch {
    /* ignore */
  }
}

function storeCountLabel(count) {
  return count === 1 ? '1 store' : `${count} stores`
}

function ChevronIcon({ className }) {
  return (
    <svg
      className={className}
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  )
}

function ExternalIcon({ className }) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 16L16 8M9 8h7v7" />
    </svg>
  )
}

/**
 * Store links accordion on the game page — after Questions / Posts, before Top
 * reviews. Starts loading on gameId immediately (same turn as getGameById).
 */
export default function WhereToBuy({ gameId }) {
  const { reduced } = useMotionPreference()
  const [open, setOpen] = useState(readOpenPref)
  const cacheKey = storesCacheKey(gameId)
  const cachedRows = cacheKey ? peekSWR(cacheKey) ?? peekOrderedStoreLinks(gameId) : undefined
  const [rows, setRows] = useState(() => (Array.isArray(cachedRows) ? cachedRows : []))
  const [loading, setLoading] = useState(() => cacheKey != null && cachedRows === undefined)

  useEffect(() => {
    if (!cacheKey) {
      setRows([])
      setLoading(false)
      return undefined
    }
    let cancelled = false
    const painted = Array.isArray(peekSWR(cacheKey) ?? peekOrderedStoreLinks(gameId))
    const apply = (next) => {
      if (cancelled || !Array.isArray(next)) return
      // A warm peek is already on the first frame. A later write waits
      // out the slide so the header doesn't change while the page travels.
      // A cold result may land during the slide: the row is already its
      // final height, and only the label's opacity changes.
      runAfterSlide(() => {
        if (cancelled) return
        setRows(next)
        setLoading(false)
      }, { placeholder: !painted })
    }
    const unsub = subscribeSWR(cacheKey, apply)
    getSWR(
      cacheKey,
      async () => {
        const [links, platforms] = await Promise.all([
          getStoreLinks(gameId),
          getMyPlatforms(),
        ])
        return orderStoreLinks(links, platforms)
      },
      { ttlMs: STORES_TTL_MS }
    )
      .then(apply)
      .catch(() => {
        if (cancelled) return
        runAfterSlide(() => {
          if (cancelled) return
          if (peekSWR(cacheKey) === undefined) setRows([])
          setLoading(false)
        }, { placeholder: !painted })
      })
    return () => {
      cancelled = true
      unsub()
    }
  }, [cacheKey, gameId])

  const toggleOpen = useCallback(() => {
    hapticImpact('Light')
    setOpen((was) => {
      const next = !was
      writeOpenPref(next)
      return next
    })
  }, [])

  const handleRowClick = useCallback((url) => {
    window.open(url, '_blank')
  }, [])

  const slotOpen = loading || rows.length > 0
  const summary = summarizeStoreLinks(rows)
  const platformLine = summary.platformLabels.join(' · ')

  const motionStyle = {
    '--wtb-move-ms': reduced ? '0ms' : 'var(--motion-seg-move)',
    '--wtb-fade-out-ms': reduced
      ? 'var(--motion-reduced-fade)'
      : 'var(--motion-seg-out)',
    '--wtb-fade-in-ms': reduced
      ? 'var(--motion-reduced-fade)'
      : 'var(--motion-seg-in)',
    '--wtb-fade-delay': reduced ? '0ms' : `${MOTION.bootReadyBeat}ms`,
  }

  return (
    <ReservedSlot open={slotOpen} className="wtb-slot">
      <div className="wtb-wrap">
        <p className="gd-section-label">Where to buy</p>
        <div
          className={`wtb-card${open ? ' wtb-card--open' : ''}`}
          style={motionStyle}
        >
          <button
            type="button"
            className="wtb-header"
            onClick={toggleOpen}
            aria-expanded={open}
            disabled={loading}
          >
            <span className="wtb-header-text">
              <Arrive
                as="span"
                ready={!loading}
                placeholder={<span className="wtb-header-count">{'\u00a0'}</span>}
              >
                <span className="wtb-header-count">
                  {storeCountLabel(summary.count)}
                </span>
              </Arrive>
              <span className="wtb-header-platforms">
                {!loading && platformLine ? platformLine : '\u00a0'}
              </span>
            </span>
            <ChevronIcon className="wtb-header-chevron" />
          </button>

          {!loading && rows.length > 0 && (
            <div className="wtb-body">
              <div className="wtb-body-clip">
                <div className="wtb-body-in">
                  {rows.map((row) => {
                    const platforms =
                      row.platforms && row.platforms.length > 0
                        ? row.platforms.join(' · ')
                        : ''
                    return (
                      <button
                        key={row.store}
                        type="button"
                        className="wtb-row"
                        onClick={() => handleRowClick(row.url)}
                        aria-label={`Open ${row.name}`}
                      >
                        <span className="wtb-row-text">
                          <span className="wtb-row-name">{row.name}</span>
                          {platforms ? (
                            <span className="wtb-row-platforms">{platforms}</span>
                          ) : null}
                        </span>
                        <ExternalIcon className="wtb-row-icon" />
                      </button>
                    )
                  })}
                  <p className="wtb-footer">
                    Opens the store&apos;s page for this game.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </ReservedSlot>
  )
}