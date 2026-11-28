import React from 'react'

/**
 * Hardware silhouettes for "Where do you play?" — docs/design/checkpoint_launch_fixes.html
 * (symbols p-ps, p-xb, p-nt, p-pc, p-mb, p-rt). No brand marks.
 */
const SHAPES = {
  playstation: (
    <>
      <path d="M7.2 6.5h9.6a3.6 3.6 0 0 1 3.5 2.8l1.3 6a2.5 2.5 0 0 1-4.5 2l-1.7-2.3H8.6l-1.7 2.3a2.5 2.5 0 0 1-4.5-2l1.3-6a3.6 3.6 0 0 1 3.5-2.8z" />
      <circle cx="9.4" cy="13" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="14.6" cy="13" r="1.3" fill="currentColor" stroke="none" />
      <path d="M6.7 9v2.2M5.6 10.1h2.2" />
      <path d="M17.3 9.3v.01M18.4 10.4v.01M16.2 10.4v.01M17.3 11.5v.01" strokeWidth={2} />
    </>
  ),
  xbox: (
    <>
      <path d="M8 6h8c2 0 3.3 1.2 3.9 3.2l1.5 5.6c.5 1.9-.5 3.5-2 3.7-1.3.2-2.2-.6-2.9-1.7L15.3 15H8.7l-1.2 1.8c-.7 1.1-1.6 1.9-2.9 1.7-1.5-.2-2.5-1.8-2-3.7l1.5-5.6C4.7 7.2 6 6 8 6z" />
      <circle cx="7.6" cy="9.8" r="1.3" fill="currentColor" stroke="none" />
      <circle cx="14.3" cy="12.6" r="1.3" fill="currentColor" stroke="none" />
      <path d="M9.8 11.6v2M8.8 12.6h2" />
      <path d="M17 8.6v.01M18.2 9.8v.01M15.8 9.8v.01M17 11v.01" strokeWidth={2} />
    </>
  ),
  nintendo: (
    <>
      <rect x="2" y="6.5" width="20" height="11" rx="3.2" />
      <path d="M6.8 6.5v11M17.2 6.5v11" />
      <circle cx="4.4" cy="10" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="19.6" cy="14" r="0.9" fill="currentColor" stroke="none" />
      <path d="M4.4 13.6v.01M19.6 10v.01" strokeWidth={2} />
    </>
  ),
  pc: (
    <>
      <rect x="2.5" y="3.5" width="15" height="10" rx="1.8" />
      <path d="M10 13.5V16M6.5 16.5h7" />
      <rect x="3" y="19" width="11" height="2.5" rx="1" />
      <rect x="18.5" y="15.5" width="3.5" height="6" rx="1.75" />
      <path d="M20.25 17v1" />
    </>
  ),
  mobile: (
    <>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.8" />
      <path d="M10.5 5h3" />
      <path d="M10 12.5v2.4M8.8 13.7h2.4" />
      <path d="M14.6 13.2v.01M14.6 15v.01" strokeWidth={2} />
    </>
  ),
  retro: (
    <>
      <path d="M5 3.5h14v13.5l-2 3.5H7l-2-3.5V3.5z" />
      <rect x="8" y="6.5" width="8" height="5.5" rx="1" />
      <path d="M9 20.5v-2.5M12 20.5v-2.5M15 20.5v-2.5" />
    </>
  ),
}

export default function PlatformIcon({ id, size = 38 }) {
  const shape = SHAPES[id]
  if (!shape) return null
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {shape}
    </svg>
  )
}