import { useEffect, useState } from 'react'
import { getCachedTimeToBeatSync, getTimeToBeat } from '../../services/timeToBeatService'

/**
 * How long a game normally takes to beat, in seconds, from the same source
 * the game page and Library use. null while unknown or when the game has no
 * figure. Reads the cache on the first render so a cached game never shifts.
 */
export function useTimeToBeat(igdbGameId) {
  const id = Number(igdbGameId) || null
  const [seconds, setSeconds] = useState(() => {
    if (!id) return null
    return getCachedTimeToBeatSync(id)?.normallySeconds ?? null
  })

  useEffect(() => {
    if (!id) {
      setSeconds(null)
      return undefined
    }
    let alive = true
    setSeconds(getCachedTimeToBeatSync(id)?.normallySeconds ?? null)
    getTimeToBeat(id)
      .then((data) => {
        if (alive) setSeconds(data?.normallySeconds ?? null)
      })
      .catch(() => {})
    return () => { alive = false }
  }, [id])

  return seconds
}
