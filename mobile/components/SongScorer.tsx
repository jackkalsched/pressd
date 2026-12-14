// The song step of the rating flow (app/rate/[id].tsx): the in-app keypad and
// hardware keys that type a score, the score itself, its 0–10 ramp, the
// listen button (a track's 30-second preview), Spotify / Apple Music links, the check that finishes a track (sound waves
// and sparks), and the slide that carries one track out and the next in, with
// a motion-blur trail. Worked out in a sandbox and kept as Jack chose it: the
// check is the only way forward (no swipe), and no running average on screen.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AccessibilityInfo, Animated, Easing, Linking, PanResponder, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import Svg, { Circle, Path, Rect } from 'react-native-svg'
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio'
import { Check, Delete, Pause, Play } from 'lucide-react-native'
import { fetchClipUrl } from '../lib/clips'
import * as haptics from '../lib/haptics'
import { colors, fonts, scoreColor, screenWidth, spacing, useColors, useScoreColor } from '../theme/tokens'

export function parseScore(text: string): number | null {
  if (!text.trim()) return null
  const n = Number.parseFloat(text)
  return Number.isFinite(n) ? Math.max(0, Math.min(10, n)) : null
}

/** A key pressed on a score: digits, one point, one decimal, never past 10. A
 *  digit that can't extend the score (it already has its decimal, or would pass
 *  10) starts a new one, so 5.6 then 4 reads 4 without deleting first. */
export function typeKey(text: string, key: string): string {
  if (key === 'del') return text.slice(0, -1)
  if (key === '.') return text.includes('.') ? text : (text || '0') + '.'
  if (text.includes('.') && text.split('.')[1].length >= 1) return key // one decimal, like every song score
  if (text === '0') return key // "07" is just 7
  const next = text + key
  return Number.parseFloat(next) > 10 ? key : next
}

export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false)
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduce).catch(() => {})
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce)
    return () => sub.remove()
  }, [])
  return reduce
}

/** The number pad, in place of the system's, so nothing ever covers the screen.
 *  Each key ticks as it lands and sinks a little under the thumb. */
export function Keypad({ onKey }: { onKey: (k: string) => void }) {
  const tc = useColors()
  const rows = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['.', '0', 'del']]
  return (
    <View style={styles.pad}>
      {rows.map((row) => (
        <View key={row.join()} style={styles.padRow}>
          {row.map((k) => (
            <Pressable
              key={k}
              onPress={() => { haptics.selection(); onKey(k) }}
              accessibilityLabel={k === 'del' ? 'Delete' : k === '.' ? 'Point' : k}
              style={({ pressed }) => [
                styles.key,
                // The bottom corners follow the phone's rounded screen.
                k === '.' && { borderBottomLeftRadius: 30 },
                k === 'del' && { borderBottomRightRadius: 30 },
                { backgroundColor: pressed ? tc.inset : tc.raised, transform: [{ scale: pressed ? 0.95 : 1 }] },
              ]}
            >
              {k === 'del' ? <Delete size={22} color={tc.ink} /> : <Text style={styles.keyText}>{k}</Text>}
            </Pressable>
          ))}
        </View>
      ))}
    </View>
  )
}

/** Takes a hardware keyboard's keys (an iPad's, the Mac's in the simulator)
 *  into the same score as the pad. An invisible field that never raises the
 *  system keyboard and takes focus back whenever it loses it, so typing always
 *  lands. Return moves on. */
export function KeyCatcher({ onKey, onEnter }: { onKey: (k: string) => void; onEnter: () => void }) {
  const ref = useRef<TextInput>(null)
  return (
    <TextInput
      ref={ref}
      autoFocus
      showSoftInputOnFocus={false}
      caretHidden
      value=""
      style={styles.catcher}
      onBlur={() => setTimeout(() => ref.current?.focus(), 0)}
      onKeyPress={({ nativeEvent: { key } }) => {
        if (key === 'Backspace') onKey('del')
        else if (/^[0-9.]$/.test(key)) onKey(key)
      }}
      onSubmitEditing={onEnter}
      submitBehavior="submit"
    />
  )
}

/** The typed score, with a small pop on each key. Empty, a ghosted 0.0 reads
 *  as "type a number here", the way a calculator's display does. */
export function ScoreReadout({ text }: { text: string }) {
  const reduceMotion = useReduceMotion()
  const [pop] = useState(() => new Animated.Value(1))
  const n = parseScore(text)
  useEffect(() => {
    if (reduceMotion) return
    pop.setValue(1.07)
    Animated.spring(pop, { toValue: 1, useNativeDriver: true, stiffness: 320, damping: 14 }).start()
  }, [text, pop, reduceMotion])
  return (
    <View style={styles.readout}>
      <Animated.Text
        style={[styles.score, { color: n != null ? scoreColor(n) : colors.inkMuted, transform: [{ scale: pop }] }, !text && styles.ghost]}
      >
        {text || '0.0'}
      </Animated.Text>
    </View>
  )
}

/** Where the score lands on the 0–10 ramp. The dot is driven off the measured
 *  width (a percentage can't animate on the native thread) and springs, so a
 *  digit typed or deleted reads as the same dot moving. */
/** The score slider: a slim track that reveals the red-to-green scale up to the
 *  knob (ringed in the score's colour), ticks at each whole number and 0, 2 … 10
 *  beneath. Dragging or
 *  tapping sets the score in tenths (a tick per step); typing moves it too. */
export function ScoreRamp({ value, onChange, marks = true }: { value: number | null; onChange: (v: number) => void; marks?: boolean }) {
  const tc = useColors()
  const sc = useScoreColor()
  const [w, setW] = useState(0)
  const [x] = useState(() => new Animated.Value(KNOB / 2))
  const reduceMotion = useReduceMotion()
  const run = Math.max(1, w - KNOB) // the knob's centre travels inside the pill
  const centre = (v: number) => KNOB / 2 + (v / 10) * run
  const to = centre(value ?? 0)
  useEffect(() => {
    if (!w) return
    if (reduceMotion) x.setValue(to)
    else Animated.spring(x, { toValue: to, useNativeDriver: true, friction: 10, tension: 160 }).start()
  }, [to, w, x, reduceMotion])

  // Read from the touch's position on the pill, not the gesture's travel, so a
  // responder rebuilt by a re-render mid-drag carries on where the finger is.
  function at(locationX: number) {
    if (!w) return
    const v = Math.round(Math.max(0, Math.min(1, (locationX - KNOB / 2) / run)) * 100) / 10
    if (v !== value) {
      haptics.selection()
      onChange(v)
    }
  }
  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => at(e.nativeEvent.locationX),
    onPanResponderMove: (e) => at(e.nativeEvent.locationX),
  })
  const hue = value != null ? sc(value) : tc.inkTertiary

  return (
    <View
      accessibilityRole="adjustable"
      accessibilityLabel="Score"
      accessibilityValue={{ text: value != null ? value.toFixed(1) : 'none' }}
    >
      {/* The knob overhangs the track, so the touch area is the taller row. */}
      <View style={styles.rail} onLayout={(e) => setW(e.nativeEvent.layout.width)} {...pan.panHandlers}>
        <View style={[styles.track, { backgroundColor: tc.inset }]} pointerEvents="none">
          {w > 0 && (
            // A window that slides in from the left over a fixed scale, so the
            // colours stay put and are uncovered rather than stretched.
            <Animated.View
              style={[styles.reveal, { width: w, opacity: value != null ? 1 : 0, transform: [{ translateX: Animated.add(x, -w) }] }]}
            >
              <Animated.View style={[styles.scale, { width: w, transform: [{ translateX: Animated.multiply(Animated.add(x, -w), -1) }] }]}>
                {Array.from({ length: 10 }, (_, i) => <View key={i} style={{ flex: 1, backgroundColor: sc(i + 0.5) }} />)}
              </Animated.View>
            </Animated.View>
          )}
        </View>
        {w > 0 && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.knob,
              { backgroundColor: tc.raised, borderColor: hue, opacity: value != null ? 1 : 0.5 },
              { transform: [{ translateX: Animated.add(x, -KNOB / 2) }] },
            ]}
          />
        )}
      </View>
      {/* Ticks and numbers, off where several ramps share a screen and room is short. */}
      {marks && (
        <>
          <View style={styles.ticks} pointerEvents="none">
            {w > 0 && Array.from({ length: 11 }, (_, i) => (
              <View key={i} style={[styles.tick, { left: centre(i) - 0.5, height: i % 2 ? 4 : 7, backgroundColor: tc.inkTertiary }]} />
            ))}
          </View>
          <View style={styles.rampNums} pointerEvents="none">
            {w > 0 && [0, 2, 4, 6, 8, 10].map((i) => (
              <Text key={i} style={[styles.rampNum, { left: centre(i) - 10 }]}>{i}</Text>
            ))}
          </View>
        </>
      )}
    </View>
  )
}

const KNOB = 26

const CLIP_SECONDS = 30

// Every clip player alive, so rating a song can silence it before its screen
// has slid away.
const CLIPS = new Set<AudioPlayer>()
export function stopClips() {
  CLIPS.forEach((p) => p.pause())
}

/** Listen to the track's 30-second preview (lib/clips.ts): play / pause, a
 *  little equaliser that moves while it plays and holds still when it doesn't,
 *  and the time left. The clip is looked up on the first press; a track with
 *  none greys the button. Key it on the track: unmounting stops the sound. */
export function ListenButton({ title, artist, album }: { title: string; artist: string; album: string }) {
  const tc = useColors()
  const reduceMotion = useReduceMotion()
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused' | 'none'>('idle')
  const [left, setLeft] = useState(CLIP_SECONDS)
  const [player, setPlayer] = useState<AudioPlayer | null>(null)
  const [bars] = useState(() => [0.45, 0.85, 0.6, 1, 0.5].map((h) => new Animated.Value(h)))
  const playing = state === 'playing'

  useEffect(() => {
    if (!player) return
    CLIPS.add(player)
    return () => { CLIPS.delete(player); player.remove() }
  }, [player])

  useEffect(() => {
    if (!player) return
    const sub = player.addListener('playbackStatusUpdate', (st) => {
      if (st.duration > 0) setLeft(Math.max(0, Math.ceil(st.duration - st.currentTime)))
      if (st.didJustFinish) {
        player.seekTo(0).catch(() => {})
        setState('paused')
        setLeft(Math.ceil(st.duration) || CLIP_SECONDS)
      }
    })
    return () => sub.remove()
  }, [player])

  useEffect(() => {
    if (!playing || reduceMotion) return
    const loops = bars.map((b, i) => {
      const loop = Animated.loop(Animated.sequence([
        Animated.timing(b, { toValue: 1, duration: 260 + i * 70, useNativeDriver: true }),
        Animated.timing(b, { toValue: 0.25 + (i % 3) * 0.15, duration: 300 + i * 55, useNativeDriver: true }),
      ]))
      loop.start()
      return loop
    })
    return () => loops.forEach((l) => l.stop())
  }, [playing, reduceMotion, bars])

  async function press() {
    haptics.light()
    if (player) {
      if (playing) { player.pause(); setState('paused') } else { player.play(); setState('playing') }
      return
    }
    setState('loading')
    const url = await fetchClipUrl(title, artist, album)
    if (!url) { setState('none'); return }
    // A preview someone asked to hear plays even with the ringer switch off.
    await setAudioModeAsync({ playsInSilentMode: true }).catch(() => {})
    const p = createAudioPlayer(url)
    setPlayer(p)
    p.play()
    setState('playing')
  }

  const none = state === 'none'
  return (
    <Pressable
      onPress={press}
      disabled={none || state === 'loading'}
      accessibilityRole="button"
      accessibilityLabel={none ? 'No clip for this track' : playing ? 'Pause the clip' : 'Listen to a clip'}
      style={({ pressed }) => [styles.listen, (pressed || none) && { opacity: none ? 0.4 : 0.6 }]}
    >
      {playing ? <Pause size={14} color={tc.ink} fill={tc.ink} /> : <Play size={14} color={tc.ink} fill={tc.ink} />}
      <View style={styles.bars}>
        {bars.map((b, i) => (
          <Animated.View key={i} style={[styles.bar, { backgroundColor: playing ? tc.green : tc.inkTertiary, transform: [{ scaleY: b }] }]} />
        ))}
      </View>
      <Text style={styles.listenTime}>{none ? '—' : `0:${String(left).padStart(2, '0')}`}</Text>
    </Pressable>
  )
}

/** Spotify and Apple Music as outlined marks in the page's ink, each a search
 *  for the song by name and artist, which opens the app when it's installed
 *  (both are universal links) and the web player when it isn't. Each tap area
 *  is 44pt around a 26pt mark.
 *  shortcut: a search, not the exact track; link the track itself once the
 *  catalog lookup carries Spotify / Apple ids. */
export function StreamLinks({ title, artist }: { title: string; artist: string }) {
  const tc = useColors()
  const q = encodeURIComponent(`${title} ${artist}`)
  const open = (url: string) => { haptics.light(); Linking.openURL(url).catch(() => {}) }
  const pressed = ({ pressed: p }: { pressed: boolean }) => p && { opacity: 0.7, transform: [{ scale: 0.94 }] }
  return (
    <View style={styles.streams}>
      <Pressable
        onPress={() => open(`https://open.spotify.com/search/${q}`)}
        accessibilityRole="link"
        accessibilityLabel="Open in Spotify"
        hitSlop={9}
        style={pressed}
      >
        <Svg width={26} height={26} viewBox="0 0 24 24" fill="none" stroke={tc.inkSecondary} strokeWidth={1.6} strokeLinecap="round">
          <Circle cx={12} cy={12} r={10.5} />
          <Path d="M6.8 9.6c3.4-1.1 7.4-.8 10.5 1" />
          <Path d="M7.5 12.8c2.8-.8 6-.5 8.4.9" />
          <Path d="M8.1 15.8c2.2-.5 4.6-.3 6.4.7" />
        </Svg>
      </Pressable>
      <Pressable
        onPress={() => open(`https://music.apple.com/us/search?term=${q}`)}
        accessibilityRole="link"
        accessibilityLabel="Open in Apple Music"
        hitSlop={9}
        style={pressed}
      >
        <Svg width={26} height={26} viewBox="0 0 24 24" fill="none" stroke={tc.inkSecondary} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
          <Rect x={1.5} y={1.5} width={21} height={21} rx={6} />
          <Path d="M10 16.2V8.4l6-1.4v7.6" />
          <Circle cx={8.4} cy={16.2} r={1.6} />
          <Circle cx={14.4} cy={14.6} r={1.6} />
        </Svg>
      </Pressable>
    </View>
  )
}

/** Moves the track on screen: the current one slides out to the left and the
 *  next comes in from the right (reversed going back). Made once per mount
 *  (`useState(makeSlider)`); Reduce Motion is handed in through setReduce,
 *  since the React compiler won't let a component mutate what it holds. */
export function makeSlider() {
  const x = new Animated.Value(0)
  // How smeared the slide is, signed by direction: -1 to 1, 0 at rest.
  const smear = new Animated.Value(0)
  let reduce = false
  let moving = false // a second tap mid-slide would otherwise move two tracks

  function go(dir: 1 | -1, swap: () => void) {
    if (reduce) { swap(); x.setValue(0); return }
    if (moving) return
    moving = true
    Animated.parallel([
      Animated.timing(x, { toValue: -dir * screenWidth, duration: 170, easing: Easing.in(Easing.cubic), useNativeDriver: true }),
      Animated.timing(smear, { toValue: dir, duration: 170, easing: Easing.in(Easing.quad), useNativeDriver: true }),
    ]).start(() => {
      swap()
      x.setValue(dir * screenWidth)
      Animated.parallel([
        Animated.spring(x, { toValue: 0, useNativeDriver: true, stiffness: 240, damping: 24 }),
        Animated.timing(smear, { toValue: 0, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      ]).start(() => { moving = false })
    })
  }

  return { x, smear, go, setReduce: (r: boolean) => { reduce = r } }
}
export type Slider = ReturnType<typeof makeSlider>

const GHOSTS = [1, 2, 3]

/** The track as it slides. Motion blur without a blur library (expo-blur would
 *  be a native module): fading copies trail it while it moves and vanish at
 *  rest; the copies are hidden from touch and VoiceOver. */
export function SlidingTrack({ slider, children }: { slider: Slider; children: ReactNode }) {
  return (
    <View style={styles.slide}>
      {GHOSTS.map((g) => (
        <Animated.View
          key={g}
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={[StyleSheet.absoluteFill, {
            opacity: slider.smear.interpolate({ inputRange: [-1, 0, 1], outputRange: [0.32 / g, 0, 0.32 / g] }),
            transform: [{ translateX: Animated.add(slider.x, Animated.multiply(slider.smear, 22 * g)) }],
          }]}
        >
          {children}
        </Animated.View>
      ))}
      <Animated.View style={[StyleSheet.absoluteFill, {
        opacity: slider.smear.interpolate({ inputRange: [-1, 0, 1], outputRange: [0.75, 1, 0.75] }),
        transform: [{ translateX: slider.x }],
      }]}>
        {children}
      </Animated.View>
    </View>
  )
}

const BURST_COLORS = ['#F5C542', '#4f9a77', '#ffffff']
/** Sound waves, three a side, rolling out of the check as if it were a speaker,
 *  each a beat after the one before. */
const WAVES = [0, 1, 2]

/** The celebration out of the check, once per mount: sound waves to either
 *  side, a ring, and sparks. */
function Burst({ color, half }: { color: string; half: number }) {
  const [t] = useState(() => new Animated.Value(0))
  useEffect(() => {
    Animated.timing(t, { toValue: 1, duration: 700, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start()
  }, [t])
  const fade = t.interpolate({ inputRange: [0, 0.6, 1], outputRange: [1, 1, 0] })
  const count = 14
  return (
    <View pointerEvents="none" style={styles.burst}>
      {WAVES.flatMap((i) => [1, -1].map((side) => {
        // Each wave starts a little later and travels further.
        const start = i * 0.14
        const w = t.interpolate({ inputRange: [start, Math.min(1, start + 0.7)], outputRange: [0, 1], extrapolate: 'clamp' })
        return (
          <Animated.View
            key={`${i}${side}`}
            style={[styles.wave, {
              opacity: w.interpolate({ inputRange: [0, 0.1, 0.7, 1], outputRange: [0, 1, 0.8, 0] }),
              transform: [
                { translateX: w.interpolate({ inputRange: [0, 1], outputRange: [side * (half - 6), side * (half + 18 + i * 14)] }) },
                { scaleX: side },
                { scale: w.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1 + i * 0.25] }) },
              ],
            }]}
          >
            <Svg width={14} height={44} viewBox="0 0 14 44">
              <Path d="M3 4Q14 22 3 40" stroke={i === 1 ? '#F5C542' : color} strokeWidth={3.2} strokeLinecap="round" fill="none" />
            </Svg>
          </Animated.View>
        )
      }))}
      <Animated.View
        style={[styles.ring, { borderColor: color, opacity: t.interpolate({ inputRange: [0, 1], outputRange: [0.7, 0] }), transform: [{ scaleX: t.interpolate({ inputRange: [0, 1], outputRange: [1, 1 + 36 / half] }) }, { scaleY: t.interpolate({ inputRange: [0, 1], outputRange: [1, 2] }) }] }]}
      />
      {Array.from({ length: count }, (_, i) => {
        const a = (i / count) * 2 * Math.PI + (i % 2) * 0.2
        const d = 44 + (i % 3) * 16
        return (
          <Animated.View
            key={i}
            style={[
              i % 2 === 0 ? styles.spark : styles.dot,
              {
                backgroundColor: i % 4 === 0 ? color : BURST_COLORS[i % 3],
                opacity: fade,
                transform: [
                  // Thrown from the button's edge, so a wide button sprays from its ends.
                  { translateX: t.interpolate({ inputRange: [0, 1], outputRange: [Math.cos(a) * (half - 24), Math.cos(a) * (half - 24 + d)] }) },
                  { translateY: t.interpolate({ inputRange: [0, 1], outputRange: [0, Math.sin(a) * d] }) },
                  { rotate: `${a + Math.PI / 2}rad` },
                  { scale: t.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0.2, 1.2, 0.5] }) },
                ],
              },
            ]}
          />
        )
      })}
    </View>
  )
}

/** The button that finishes a track: a rounded square like the keypad's keys,
 *  sharing the row with Skip, in the score's colour (greyed until there is one). Pressed, it squashes, springs back past its size and sends
 *  out its sound waves and sparks, held a beat before the next track comes in
 *  so they're seen. Key it on the track so it resets. */
export function CheckButton({ score, onCheck }: { score: number | null; onCheck: () => void }) {
  const tc = useColors()
  const sc = useScoreColor()
  const reduceMotion = useReduceMotion()
  const [scale] = useState(() => new Animated.Value(1))
  const [burst, setBurst] = useState(0)
  const [w, setW] = useState(120)
  const color = score != null ? sc(score) : tc.inset
  return (
    <View style={styles.checkWrap} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
      {burst > 0 && !reduceMotion && <Burst key={burst} color={color} half={w / 2} />}
      <Animated.View style={{ alignSelf: 'stretch', transform: [{ scale }] }}>
        <Pressable
          disabled={score == null || burst > 0}
          accessibilityRole="button"
          accessibilityLabel="Done with this track"
          onPress={() => {
            haptics.success()
            stopClips() // the song's rated: its clip ends with the press, not the slide
            setBurst((b) => b + 1)
            if (!reduceMotion) {
              scale.setValue(0.9)
              Animated.spring(scale, { toValue: 1, useNativeDriver: true, stiffness: 380, damping: 8 }).start()
            }
            setTimeout(onCheck, reduceMotion ? 0 : 420)
          }}
        >
          <View style={[styles.checkBtn, { backgroundColor: color }]}>
            <Check size={24} color={score == null ? tc.inkMuted : '#fff'} strokeWidth={3} />
          </View>
        </Pressable>
      </Animated.View>
    </View>
  )
}

const styles = StyleSheet.create({
  pad: { gap: 6 },
  padRow: { flexDirection: 'row', gap: 6 },
  key: { flex: 1, height: 60, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  keyText: { fontFamily: fonts.display, fontSize: 28, color: colors.ink },
  catcher: { position: 'absolute', width: 1, height: 1, opacity: 0 },
  readout: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  score: { fontFamily: fonts.display, fontSize: 104, lineHeight: 118 },
  ghost: { opacity: 0.25 },
  rail: { height: 34, justifyContent: 'center' },
  track: { height: 14, borderRadius: 7, overflow: 'hidden' },
  reveal: { position: 'absolute', top: 0, bottom: 0, left: 0, overflow: 'hidden' },
  scale: { flexDirection: 'row', height: '100%' },
  knob: { position: 'absolute', top: (34 - KNOB) / 2, left: 0, width: KNOB, height: KNOB, borderRadius: KNOB / 2, borderWidth: 4 },
  ticks: { height: 8, marginTop: 2 },
  tick: { position: 'absolute', top: 0, width: 1, borderRadius: 0.5, opacity: 0.55 },
  rampNums: { height: 16, marginTop: 2 },
  rampNum: { position: 'absolute', width: 20, textAlign: 'center', fontFamily: fonts.bodyMedium, fontSize: 11, color: colors.inkTertiary, fontVariant: ['tabular-nums'] },
  streams: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginLeft: 4 },
  listen: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingRight: spacing.sm },
  bars: { flexDirection: 'row', alignItems: 'center', gap: 2.5, height: 16 },
  bar: { width: 3, height: 16, borderRadius: 1.5 },
  listenTime: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.inkTertiary, fontVariant: ['tabular-nums'] },
  slide: { flex: 1 },
  checkWrap: { flex: 1, height: 48, justifyContent: 'center' },
  checkBtn: { height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  burst: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 12, borderWidth: 3 },
  spark: { position: 'absolute', width: 4, height: 12, borderRadius: 2 },
  dot: { position: 'absolute', width: 7, height: 7, borderRadius: 4 },
  wave: { position: 'absolute', width: 14, height: 44 },
})
