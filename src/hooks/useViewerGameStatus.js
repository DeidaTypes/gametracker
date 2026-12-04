import { useEffect, useState } from 'react'
import { getGameStatus } from '../services/libraryService'

/**
 * useViewerGameStatus — the signed-in viewer's own status for a game, read
 * from their library: 'want' | 'currently' | 'played' | 'dropped' | null.
 * Re-read on 'libraryUpdated', the same way BacklogPill does.
 */
export function useViewerGameStatus(gameId) {
  const [status, setStatus] = useState(() => (gameId != null ? getGameStatus(gameId) : null))

  useEffect(() => {
    if (gameId == null) {
      setStatus(null)
      return undefined
    }
    const sync = () => setStatus(getGameStatus(gameId))
    sync()
    window.addEventListener('libraryUpdated', sync)
    return () => window.removeEventListener('libraryUpdated', sync)
  }, [gameId])

  return status
}

export default useViewerGameStatus
