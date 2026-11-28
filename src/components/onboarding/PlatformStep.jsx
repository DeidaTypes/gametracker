import React from 'react'
import { Check } from 'lucide-react'
import PlatformIcon from './PlatformIcon'
import './PlatformStep.css'

// Ids are what users.platforms stores.
const PLATFORMS = [
  { id: 'playstation', label: 'PlayStation' },
  { id: 'xbox', label: 'Xbox' },
  { id: 'nintendo', label: 'Nintendo' },
  { id: 'pc', label: 'PC' },
  { id: 'mobile', label: 'Mobile' },
  { id: 'retro', label: 'Retro' },
]

// `year` is what users.gaming_since stores: the first year of the decade.
const DECADES = [
  { year: 1980, label: '80s' },
  { year: 1990, label: '90s' },
  { year: 2000, label: '2000s' },
  { year: 2010, label: '2010s' },
  { year: 2020, label: '2020s' },
]

/**
 * Step 2, "Where do you play?". Six platform tiles, then pick the decade you started.
 * Saving happens in the frame's Continue (Onboarding.jsx).
 */
export default function PlatformStep({
  platforms,
  onTogglePlatform,
  gamingSince,
  onPickGamingSince,
}) {
  const pickedDecade = DECADES.find((d) => d.year === gamingSince)

  return (
    <>
      <h1 className="ob-title text-display-l">Where do you play?</h1>
      <p className="ob-sub text-body">Pick all that apply. It shapes what we suggest.</p>

      <div className="ob-plat" role="group" aria-label="Platforms you play on">
        {PLATFORMS.map((platform) => {
          const picked = platforms.includes(platform.id)
          return (
            <button
              key={platform.id}
              type="button"
              className={`ob-pt${picked ? ' ob-pt--on' : ''}`}
              aria-pressed={picked}
              onClick={() => onTogglePlatform(platform.id)}
            >
              <span className="ob-pt__icon" aria-hidden="true">
                <PlatformIcon id={platform.id} />
              </span>
              <span className="ob-pt__label">{platform.label}</span>
              <span className="ob-pt__tk" aria-hidden="true">
                {picked ? <Check size={12} strokeWidth={2.6} /> : null}
              </span>
            </button>
          )
        })}
      </div>

      <h2 className="ob-plat__heading">When did you start gaming?</h2>
      <p className="ob-plat__hint text-body">Tap the decade.</p>

      <div className="ob-era" role="group" aria-label="When did you start gaming?">
        {DECADES.map((decade) => {
          const picked = gamingSince === decade.year
          return (
            <button
              key={decade.year}
              type="button"
              className={`ob-era__btn${picked ? ' ob-era__btn--on' : ''}`}
              aria-pressed={picked}
              onClick={() => onPickGamingSince(decade.year)}
            >
              {decade.label}
            </button>
          )
        })}
      </div>

      <p className="ob-plat__eral text-caption" aria-live="polite">
        {pickedDecade ? `Gaming since the ${pickedDecade.label}` : '\u00a0'}
      </p>
    </>
  )
}