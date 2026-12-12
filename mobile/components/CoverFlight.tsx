// The cover flight's three parts (lib/coverFlight.ts has the state):
// - CoverFlightHost, mounted by the screen that hosts the flight (the reveal mockup), draws
//   the flying cover: hovering where the reveal left it, then along an arc into
//   its destination, growing or shrinking to its size, with a little tilt.
// - FlightTarget wraps the destination's cover. It hides it while the flight
//   is in the air and, as the flying one touches down, takes over with the
//   settle: a squash, a springy rebound, a green ring rippling out, a buzz.
// - useFlightLand (a fixed destination, the thread's top bar) and
//   useFlightScroll (a list, the library) report where the destination's cover
//   is, which is what sends the flying cover on its way; useFlightPhase lets a
//   destination open around the cover once it lands.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AccessibilityInfo, Animated, Easing, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import CoverImage from './CoverImage'
import * as haptics from '../lib/haptics'
import { endFlight, flightLanded, flightTarget, useCoverFlight, type Flight, type Rect } from '../lib/coverFlight'
import { radii, useColors } from '../theme/tokens'

// The arc: long enough to follow with the eye, short enough not to wait on.
const FLY_MS = 850
// Give up hovering if the library never finds the cell.
const WAIT_LIMIT_MS = 4000

let reduceMotion = false
AccessibilityInfo.isReduceMotionEnabled().then((v) => { reduceMotion = v }).catch(() => {})
AccessibilityInfo.addEventListener?.('reduceMotionChanged', (v) => { reduceMotion = v })

// Each destination's cover, by flight key, while it is drawn, so it can be measured.
const targets = new Map<string, View>()

function measure(key: string): Promise<Rect | null> {
  const view = targets.get(key)
  if (!view) return Promise.resolve(null)
  return new Promise((resolve) => {
    view.measureInWindow((x, y, width, height) => resolve(width > 0 ? { x, y, width, height } : null))
  })
}

export function CoverFlightHost() {
  const flight = useCoverFlight()
  const [t] = useState(() => new Animated.Value(0))
  const [bob] = useState(() => new Animated.Value(0))
  const [fade] = useState(() => new Animated.Value(1))

  const phase = flight?.phase
  const flightKey = flight?.key

  // Hovering: a slow float while the library gets ready, and a time limit.
  useEffect(() => {
    if (phase !== 'waiting') return
    t.setValue(0)
    fade.setValue(1)
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(bob, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      Animated.timing(bob, { toValue: 0, duration: 700, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
    ]))
    if (!reduceMotion) loop.start()
    const limit = setTimeout(endFlight, WAIT_LIMIT_MS)
    return () => { loop.stop(); clearTimeout(limit) }
  }, [phase, flightKey, t, bob, fade])

  // Flying: along the arc, then hand over to the cell.
  useEffect(() => {
    if (phase !== 'flying') return
    bob.stopAnimation()
    if (reduceMotion) {
      t.setValue(1)
      flightLanded()
      return
    }
    Animated.timing(t, { toValue: 1, duration: FLY_MS, easing: Easing.inOut(Easing.cubic), useNativeDriver: true })
      .start(({ finished }) => { if (finished) flightLanded() })
  }, [phase, t, bob])

  // Landed: the cell has it now. Fade out, in case the cell is a hair off.
  useEffect(() => {
    if (phase !== 'landed') return
    Animated.timing(fade, { toValue: 0, duration: 120, useNativeDriver: true }).start()
    // In case the cell scrolled away before it could settle.
    const limit = setTimeout(endFlight, 1500)
    return () => clearTimeout(limit)
  }, [phase, fade])

  if (!flight) return null
  const { from, to } = flight
  const dx = to ? to.x + to.width / 2 - (from.x + from.width / 2) : 0
  const dy = to ? to.y + to.height / 2 - (from.y + from.height / 2) : 0
  const scale = to ? to.width / from.width : 1
  // Up first, then down into place: the lift is what makes it read as a toss.
  const lift = Math.min(140, 60 + Math.abs(dy) * 0.15)

  const transform = [
    { translateX: t.interpolate({ inputRange: [0, 1], outputRange: [0, dx] }) },
    {
      translateY: Animated.add(
        t.interpolate({ inputRange: [0, 0.35, 1], outputRange: [0, dy * 0.15 - lift, dy] }),
        bob.interpolate({ inputRange: [0, 1], outputRange: [0, -8] }),
      ),
    },
    { rotate: t.interpolate({ inputRange: [0, 0.5, 1], outputRange: ['0deg', '-9deg', '0deg'] }) },
    { scale: t.interpolate({ inputRange: [0, 0.3, 1], outputRange: [1, 1.08, scale] }) },
  ]

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View
        style={[
          styles.flyer,
          { left: from.x, top: from.y, width: from.width, height: from.height, opacity: fade, transform },
        ]}
      >
        <View style={styles.flyerClip}>
          <CoverImage url={flight.artUrl} displayPx={Math.round(from.width)} style={styles.flyerArt} contentFit="cover" />
        </View>
      </Animated.View>
    </View>
  )
}

/** A destination's cover: hidden while the flight bound for it is in the air, then settling in. */
export function FlightTarget({
  flightKey,
  style,
  clipStyle,
  children,
}: {
  /** The flight it catches: `thread:<albumId>`, `library:<albumId>`. */
  flightKey: string
  /** The cover's box. Left unclipped, so the bounce and ring can spill past it. */
  style?: StyleProp<ViewStyle>
  /** Rounding and clipping for the cover itself. */
  clipStyle?: StyleProp<ViewStyle>
  children: ReactNode
}) {
  const tc = useColors()
  const flight = useCoverFlight()
  const mine = flight?.key === flightKey ? flight : null
  const ref = useRef<View>(null)
  const [squash] = useState(() => new Animated.Value(1))
  const [ring] = useState(() => new Animated.Value(0))

  useEffect(() => {
    const view = ref.current
    if (!mine || !view) return
    targets.set(flightKey, view)
    return () => { if (targets.get(flightKey) === view) targets.delete(flightKey) }
  }, [mine, flightKey])

  const landed = mine?.phase === 'landed'
  useEffect(() => {
    if (!landed) return
    haptics.success()
    if (reduceMotion) {
      const id = setTimeout(endFlight, 300)
      return () => clearTimeout(id)
    }
    squash.setValue(1)
    ring.setValue(0)
    Animated.parallel([
      Animated.sequence([
        // Hits the shelf and squashes...
        Animated.timing(squash, { toValue: 0.86, duration: 90, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        // ...then springs back up past its size and settles.
        Animated.spring(squash, { toValue: 1, useNativeDriver: true, speed: 9, bounciness: 16 }),
      ]),
      Animated.timing(ring, { toValue: 1, duration: 650, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
    ]).start(() => endFlight())
  }, [landed, squash, ring])

  // Hidden from the moment the flight starts until it lands on us.
  const hidden = !!mine && mine.phase !== 'landed'
  return (
    <View ref={ref} collapsable={false} style={style}>
      <Animated.View style={[{ flex: 1, opacity: hidden ? 0 : 1, transform: [{ scale: squash }] }, clipStyle]}>
        {children}
      </Animated.View>
      {landed && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.ring,
            {
              borderColor: tc.green,
              opacity: ring.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0, 0.9, 0] }),
              transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [1, 1.4] }) }],
            },
          ]}
        />
      )}
    </View>
  )
}

type Scrollable = {
  scrollToIndex?: (p: { index: number; viewPosition?: number; animated?: boolean }) => void
  scrollToOffset?: (p: { offset: number; animated?: boolean }) => void
}

/** Measures the destination's cover (retrying while it hasn't drawn) and sends the flight. */
function land(key: string, cancelled: () => boolean, tries = 4) {
  if (cancelled()) return
  measure(key).then((rect) => {
    if (cancelled()) return
    if (rect) flightTarget(key, rect)
    else if (tries > 0) setTimeout(() => land(key, cancelled, tries - 1), 250)
  })
}

/** Whether the flight bound for `key` is still waiting on its destination. */
function useWaiting(key: string | null) {
  const flight = useCoverFlight()
  return key != null && flight != null && flight.key === key && flight.phase === 'waiting'
}

/**
 * Scrolls the list in `listRef` to the album's cell while a flight is bound
 * for it, then tells the flight where the cell's cover is. `index` is the
 * album's place in the list's data, -1 until the list holds it (the library
 * refetches after a rating).
 */
export function useFlightScroll(listRef: { current: unknown }, key: string | null, index: number, columns = 1) {
  const waiting = useWaiting(key)
  useEffect(() => {
    if (!waiting || key == null || index < 0) return
    let cancelled = false
    // A grid FlatList scrolls by row, not by item.
    ;(listRef.current as Scrollable | null)?.scrollToIndex?.({ index: Math.floor(index / columns), viewPosition: 0.45, animated: true })
    // After the scroll has settled.
    const id = setTimeout(() => land(key, () => cancelled), 650)
    return () => { cancelled = true; clearTimeout(id) }
  }, [waiting, key, index, columns, listRef])
}

/**
 * For a destination that doesn't scroll (the thread's top bar): once `ready`
 * (its cover is drawn), tell the flight where it is; `none` (loaded, and there
 * is no cover to catch it) ends the flight there instead of making it hover.
 */
export function useFlightLand(key: string | null, ready: boolean | 'none') {
  const waiting = useWaiting(key)
  useEffect(() => {
    if (!waiting || key == null || !ready) return
    if (ready === 'none') return endFlight()
    let cancelled = false
    // After the screen's push has settled, so the cover is where it will stay.
    const id = setTimeout(() => land(key, () => cancelled), 450)
    return () => { cancelled = true; clearTimeout(id) }
  }, [waiting, key, ready])
}

/** The phase of the flight bound for `key`, if one is: for a destination that
 *  opens around the cover once it lands. */
export function useFlightPhase(key: string | null): Flight['phase'] | null {
  const flight = useCoverFlight()
  return key != null && flight?.key === key ? flight.phase : null
}

/** A FlatList's onScrollToIndexFailed for useFlightScroll: a cell far down
 *  hasn't been measured yet, so jump near it and ask again once it has.
 *  (A grid's index here is its row, as scrollToIndex's is.) */
export function retryScrollToIndex(listRef: { current: unknown }) {
  return (info: { index: number; averageItemLength: number }) => {
    const list = listRef.current as Scrollable | null
    list?.scrollToOffset?.({ offset: info.averageItemLength * info.index, animated: false })
    setTimeout(() => list?.scrollToIndex?.({ index: info.index, viewPosition: 0.45, animated: true }), 120)
  }
}

const styles = StyleSheet.create({
  flyer: {
    position: 'absolute',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
  },
  flyerClip: { flex: 1, borderRadius: radii.md, overflow: 'hidden' },
  flyerArt: { width: '100%', height: '100%' },
  ring: {
    ...StyleSheet.absoluteFill,
    borderRadius: radii.md,
    borderWidth: 3,
  },
})
