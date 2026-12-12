// A just-rated album's cover flying from the rating reveal to where it lands
// next: the record's discussion, whose top-bar cover
// catches it as the board opens around it — or, unused for now, its cell in the
// library. The flight outlives the screen it starts on, so its state lives
// here, outside any component: the reveal starts it with the cover's place on
// screen and a destination `key` (`thread:<albumId>`, `library:<albumId>`); the
// destination says where its own cover is; the root layout's CoverFlightHost
// draws the cover in between. The destination's cover (FlightTarget, by key)
// stays hidden until the flying one lands on it, then settles in with a bounce.
import { useSyncExternalStore } from 'react'

export interface Rect { x: number; y: number; width: number; height: number }

export interface Flight {
  /** Where it's headed: `thread:<albumId>` or `library:<albumId>`. */
  key: string
  artUrl: string | null
  from: Rect
  /** Where the destination's cover is, once it's on screen. */
  to: Rect | null
  /** waiting: hovering where it started, until the destination answers.
   *  landed: the cell has taken over and is playing its settle. */
  phase: 'waiting' | 'flying' | 'landed'
  /** Called once it has settled, or given up. */
  onDone?: () => void
}

let current: Flight | null = null
const listeners = new Set<() => void>()

function set(next: Flight | null) {
  current = next
  listeners.forEach((l) => l())
}

export function startFlight(f: Omit<Flight, 'to' | 'phase'>) {
  set({ ...f, to: null, phase: 'waiting' })
}

/** The destination's cover is on screen, here. */
export function flightTarget(key: string, to: Rect) {
  if (current?.key === key && current.phase === 'waiting') set({ ...current, to, phase: 'flying' })
}

export function flightLanded() {
  if (current && current.phase === 'flying') set({ ...current, phase: 'landed' })
}

export function endFlight() {
  const done = current?.onDone
  set(null)
  done?.()
}

export function useCoverFlight(): Flight | null {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l) } },
    () => current,
  )
}
