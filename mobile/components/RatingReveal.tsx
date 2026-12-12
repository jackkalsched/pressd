// The end of a first pass (iPhone), as a payoff rather than a wait. While a submitted rating settles, the album score counts up to its
// final value; then, one beat at a time, its place in the library and how many
// friends have rated it; then the people sheet's people — others who rated the
// record, with your taste overlap and Add — and friends to pass it on to, each
// with Send. Continue hands the cover's place on screen to the cover flight
// (lib/coverFlight.ts), which carries it into the record's discussion.
//
// The screen owns no requests. The rating screen hands it each fact as it
// arrives: `undefined` is still loading, `null` is nothing to say (failed, or
// nobody to suggest), and a beat with nothing to say is left out rather than
// shown empty. A beat still loading holds the sequence until it answers.
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Keyboard,
  KeyboardAvoidingView,
  LayoutAnimation,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native'
import { Star, Triangle, UserPlus } from 'lucide-react-native'
import { overlapScore, type SheetPerson } from '@pressd/shared/types'
import Avatar from './Avatar'
import CoverImage from './CoverImage'
import VinylSpinner from './VinylSpinner'
import * as haptics from '../lib/haptics'
import { RECOMMENDATION_NOTE_MAX } from '../lib/api'
import type { Rect } from '../lib/coverFlight'
import { colors, fonts, pageAlpha, radii, scoreColor, spacing, useColors, useScoreColor } from '../theme/tokens'

export interface RevealFacts {
  /** Its place among the user's rated albums, singles left out. */
  rank?: { rank: number; total: number } | null
  /** Accepted friends with a rated copy. */
  friends?: number | null
  /** Friends to recommend it to, likeliest to love it first: three show, and
   *  the next comes up as each is sent. Empty or null: no beat. */
  suggest?: SuggestedFriend[] | null
  /** The people sheet this rating owed (GET /overlap/sheet), when it is this
   *  record's. Null, or nobody in it: no beat. */
  people?: { raters: number; people: SheetPerson[] } | null
}

export interface PeopleActions {
  /** The people beat came on screen: the sheet's `shown`. */
  onShown: () => void
  /** A friend request: resolves once sent. */
  onAdd: (userId: number) => Promise<void>
  onOpenProfile: (userId: number) => void
}

export interface SuggestedFriend { id: number; name: string; avatarUrl?: string }

type SendFn = (friendId: number, note?: string) => Promise<void>
/** A sent recommendation's star leaves from here (window coordinates). */
type FlyFn = (from: Rect) => void

// The recommendation orange: the star on a recommended cover, RecommendSheet's.
const REC = '#f97316'
// Suggested friends on screen at once.
const SUGGEST_SHOWN = 3

// Long enough to read as a count, short enough that nobody waits on it.
const COUNT_MS = 1400
// One beat's gap: time to read a line before the next arrives.
const BEAT_MS = 750

function fmt(n: number): string {
  return n.toFixed(2)
}

interface Beat {
  key: string
  /** False while its fact is still on its way. */
  ready: boolean
  figure: string
  line: string
  /** The suggestions beat: friends rather than a figure, under `label`. */
  friends?: SuggestedFriend[]
  label?: string
  /** The people beat: others who rated it. */
  people?: { raters: number; people: SheetPerson[] }
}

function buildBeats(facts: RevealFacts): Beat[] {
  const beats: Beat[] = []
  if (facts.rank !== null) {
    const r = facts.rank
    beats.push({
      key: 'rank',
      ready: r !== undefined,
      figure: r ? `#${r.rank}` : '',
      line: r ? `of ${r.total} in your library` : '',
    })
  }
  const f = facts.friends
  if (f !== null) {
    beats.push({
      key: 'friends',
      ready: f !== undefined,
      figure: f ? String(f) : '',
      line: f == null ? '' : f === 0
        ? 'No one you know has rated it yet. Recommend it to a friend!'
        : f === 1 ? 'friend has rated it' : 'friends have rated it',
    })
  }
  // With no friend in on it yet, the friends to send it to follow that line
  // straight away, as Pass it on; otherwise they come last, as a hunch.
  const suggest = facts.suggest !== null && !(facts.suggest && facts.suggest.length === 0)
    ? { key: 'suggest', ready: facts.suggest !== undefined, figure: '', line: '', friends: facts.suggest ?? [] }
    : null
  if (suggest && f === 0) beats.push({ ...suggest, label: 'PASS IT ON' })
  if (facts.people !== null && !(facts.people && facts.people.people.length === 0)) {
    beats.push({ key: 'people', ready: facts.people !== undefined, figure: '', line: '', people: facts.people ?? undefined })
  }
  if (suggest && f !== 0) beats.push({ ...suggest, label: 'WE THINK THESE FRIENDS WOULD LIKE IT…' })
  return beats
}

function BeatRow({
  beat, still, onSend, onFly, people,
}: {
  beat: Beat
  still: boolean
  onSend: SendFn
  onFly: FlyFn
  people: PeopleActions
}) {
  const [t] = useState(() => new Animated.Value(still ? 1 : 0))
  useEffect(() => {
    if (still) return
    Animated.timing(t, {
      toValue: 1, duration: 360, easing: Easing.out(Easing.cubic), useNativeDriver: true,
    }).start()
  }, [t, still])
  const translateY = t.interpolate({ inputRange: [0, 1], outputRange: [10, 0] })
  return (
    <Animated.View style={{ opacity: t, transform: [{ translateY }] }}>
      {beat.people ? (
        <View style={styles.suggest}>
          <Text style={styles.suggestLabel}>
            {beat.people.raters === 1 ? '1 OTHER PERSON RATED IT' : `${beat.people.raters} OTHERS RATED IT`}
          </Text>
          {beat.people.people.map((p) => <PersonRow key={p.user.id} person={p} actions={people} />)}
        </View>
      ) : beat.friends ? (
        <SuggestList label={beat.label ?? ''} friends={beat.friends} onSend={onSend} onFly={onFly} />
      ) : (
        <View style={styles.beat}>
          {beat.figure ? <Text style={styles.beatFigure}>{beat.figure}</Text> : null}
          <Text style={styles.beatLine}>{beat.line}</Text>
        </View>
      )}
    </Animated.View>
  )
}

const DOWN = '#e0492b'

// Behind the reveal, the user's own covers in Library's grid (three across), under
// a near-opaque wash of the page colour so they only just show through.
const WALL_COLS = 3
const WALL_GAP = 10
const WALL_VEIL = 0.88

function CoverWall({ covers }: { covers: (string | null)[] }) {
  const { width, height } = useWindowDimensions()
  if (covers.length === 0) return null
  const cell = (width - spacing.lg * 2 - WALL_GAP * (WALL_COLS - 1)) / WALL_COLS
  const count = Math.ceil(height / (cell + WALL_GAP)) * WALL_COLS
  const cells = Array.from({ length: count }, (_, i) => covers[i % covers.length])
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={[styles.wall, { gap: WALL_GAP }]}>
        {cells.map((url, i) => (
          <CoverImage key={i} url={url} displayPx={Math.round(cell)} style={[styles.wallCell, { width: cell, height: cell }]} contentFit="cover" />
        ))}
      </View>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: pageAlpha(WALL_VEIL) }]} />
    </View>
  )
}

// One of the people sheet's rows, in the reveal's own layout: the face and name
// open their profile; their best and worst song on the record on one line; the
// taste overlap on the score scale; Add, then Requested.
function PersonRow({ person, actions }: { person: SheetPerson; actions: PeopleActions }) {
  const tc = useColors()
  const sc = useScoreColor()
  const [state, setState] = useState<'idle' | 'adding' | 'added'>('idle')
  const add = () => {
    if (state !== 'idle') return
    haptics.selection()
    setState('adding')
    actions.onAdd(person.user.id)
      .then(() => { setState('added'); haptics.light() })
      .catch(() => setState('idle'))
  }
  const { topSong, bottomSong } = person
  const overlap = sc(overlapScore(person.percent))
  return (
    <View style={styles.friendRow}>
      <Pressable
        style={styles.person}
        onPress={() => actions.onOpenProfile(person.user.id)}
        accessibilityRole="link"
        accessibilityLabel={`Open ${person.user.name}'s profile`}
      >
        <Avatar name={person.user.name} avatarUrl={person.user.avatarUrl} size={36} />
        <View style={styles.personText}>
          <Text style={styles.friendName} numberOfLines={1}>{person.user.name}</Text>
          {(topSong || bottomSong) && (
            <View style={styles.songs}>
              {topSong && (
                <>
                  <Triangle size={9} color={tc.green} fill={tc.green} />
                  <Text style={styles.songTitle} numberOfLines={1}>{topSong.title}</Text>
                  <Text style={[styles.songScore, { color: sc(topSong.score) }]}>{topSong.score.toFixed(1)}</Text>
                </>
              )}
              {bottomSong && (
                <>
                  <View style={{ transform: [{ rotate: '180deg' }], marginLeft: topSong ? spacing.sm : 0 }}>
                    <Triangle size={9} color={DOWN} fill={DOWN} />
                  </View>
                  <Text style={styles.songTitle} numberOfLines={1}>{bottomSong.title}</Text>
                  <Text style={[styles.songScore, { color: sc(bottomSong.score) }]}>{bottomSong.score.toFixed(1)}</Text>
                </>
              )}
            </View>
          )}
        </View>
      </Pressable>
      <View style={styles.overlap}>
        <Text style={[styles.overlapFigure, { color: overlap }]}>{person.percent}%</Text>
        <Text style={[styles.overlapLabel, { color: overlap }]}>overlap</Text>
      </View>
      <Pressable
        onPress={add}
        style={[styles.send, styles.add, state === 'added' ? [styles.sendDone, { borderColor: tc.green }] : null]}
        accessibilityRole="button"
        accessibilityLabel={state === 'added' ? `Requested ${person.user.name}` : `Add ${person.user.name}`}
      >
        {state === 'adding' ? (
          <VinylSpinner size="small" color={tc.onGreen} />
        ) : state === 'added' ? (
          <Text style={styles.sentText}>Requested</Text>
        ) : (
          <View style={styles.sentInner}>
            <UserPlus size={14} color={tc.onGreen} strokeWidth={2.5} />
            <Text style={styles.sendText}>Add</Text>
          </View>
        )}
      </Pressable>
    </View>
  )
}

// Three suggested friends at a time, best first. Sending to one lets its
// star fly off and brings the next in the queue up into its place.
function SuggestList({ label, friends, onSend, onFly }: {
  label: string
  friends: SuggestedFriend[]
  onSend: SendFn
  onFly: FlyFn
}) {
  const [sent, setSent] = useState<number[]>([])
  const left = friends.filter((f) => !sent.includes(f.id))
  if (left.length === 0) return null
  const gone = (id: number) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut)
    setSent((s) => [...s, id])
  }
  return (
    <View style={styles.suggest}>
      <Text style={styles.suggestLabel}>{label}</Text>
      {left.slice(0, SUGGEST_SHOWN).map((f) => (
        <FriendRow key={f.id} friend={f} onSend={onSend} onFly={onFly} onGone={() => gone(f.id)} />
      ))}
    </View>
  )
}

// The orange star opens a note to the friend under their row; Send sends it
// (the note optional), and the star flies off as the row makes way.
function FriendRow({ friend, onSend, onFly, onGone }: {
  friend: SuggestedFriend
  onSend: SendFn
  onFly: FlyFn
  onGone: () => void
}) {
  const tc = useColors()
  const [state, setState] = useState<'idle' | 'composing' | 'sending' | 'failed'>('idle')
  const [note, setNote] = useState('')
  const starRef = useRef<View>(null)
  const open = () => {
    if (state !== 'idle') return
    haptics.selection()
    setState('composing')
  }
  const send = () => {
    if (state === 'sending') return
    setState('sending')
    Keyboard.dismiss()
    onSend(friend.id, note.trim() || undefined)
      .then(() => {
        haptics.success()
        // Where the star is, before its row makes way.
        const view = starRef.current
        if (!view) return onGone()
        view.measureInWindow((x, y, width, height) => {
          if (width > 0) onFly({ x, y, width, height })
          onGone()
        })
      })
      .catch(() => setState('failed'))
  }
  const composing = state !== 'idle'
  return (
    // Composing, the row and its note become one card, so the note reads as theirs.
    <View style={[styles.friendBlock, composing && [styles.friendBlockOn, { borderColor: tc.border }]]}>
      <View style={styles.friendRow}>
        <Avatar name={friend.name} avatarUrl={friend.avatarUrl} size={36} />
        <Text style={styles.friendName} numberOfLines={1}>{friend.name}</Text>
        <Pressable
          ref={starRef}
          collapsable={false}
          onPress={open}
          style={[styles.star, { borderColor: REC }, composing && styles.starOn]}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={`Recommend it to ${friend.name}`}
        >
          <Star size={17} color={composing ? '#ffffff' : REC} fill={composing ? '#ffffff' : REC} />
        </Pressable>
      </View>
      {composing && (
        <View style={[styles.compose, { borderTopColor: tc.border }]}>
          <TextInput
            style={styles.note}
            value={note}
            onChangeText={setNote}
            placeholder="Add a note (optional)"
            placeholderTextColor={tc.inkTertiary}
            maxLength={RECOMMENDATION_NOTE_MAX}
            multiline
            autoFocus
            editable={state !== 'sending'}
          />
          <Pressable onPress={send} style={styles.recSend} accessibilityRole="button" accessibilityLabel={`Send to ${friend.name}`}>
            {state === 'sending' ? (
              <VinylSpinner size="small" color="#ffffff" />
            ) : (
              <Text style={styles.recSendText}>{state === 'failed' ? 'Try again' : 'Send'}</Text>
            )}
          </Pressable>
        </View>
      )}
    </View>
  )
}

// A sent recommendation's star, leaving the screen up and to the right from
// where its button was. Drawn over everything, so the beats' scroll can't clip it.
function FlyingStar({ from, onDone }: { from: Rect; onDone: () => void }) {
  const { width } = useWindowDimensions()
  const [t] = useState(() => new Animated.Value(0))
  // Once, on mount: the parent re-renders mid-flight with a new onDone.
  const done = useRef(onDone)
  useEffect(() => { done.current = onDone }, [onDone])
  useEffect(() => {
    Animated.timing(t, { toValue: 1, duration: 700, easing: Easing.in(Easing.cubic), useNativeDriver: true })
      .start(() => done.current())
  }, [t])
  const dx = width - from.x + 40
  const dy = -(from.y + 80)
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.flying,
        {
          left: from.x, top: from.y, width: from.width, height: from.height,
          opacity: t.interpolate({ inputRange: [0, 0.8, 1], outputRange: [1, 1, 0] }),
          transform: [
            { translateX: t.interpolate({ inputRange: [0, 1], outputRange: [0, dx] }) },
            { translateY: t.interpolate({ inputRange: [0, 1], outputRange: [0, dy] }) },
            { rotate: t.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '200deg'] }) },
            { scale: t.interpolate({ inputRange: [0, 0.25, 1], outputRange: [1, 1.5, 0.9] }) },
          ],
        },
      ]}
    >
      <Star size={22} color={REC} fill={REC} />
    </Animated.View>
  )
}

export default function RatingReveal({
  albumName,
  artist,
  artUrl,
  score,
  facts,
  canContinue,
  onSend,
  people,
  onContinue,
  wall = [],
}: {
  albumName: string
  artist: string
  artUrl: string | null
  /** The album's final score, once the rating has landed; null until then. */
  score: number | null
  facts: RevealFacts
  /** Whether what comes after is ready to open. */
  canContinue: boolean
  /** Recommend the record to one friend, with their note if they wrote one. */
  onSend: SendFn
  people: PeopleActions
  /** With the cover's place on screen, for the flight into the discussion. */
  onContinue: (cover: Rect | null) => void
  /** The user's covers, for the wall behind the reveal. */
  wall?: (string | null)[]
}) {
  const coverRef = useRef<View>(null)
  const { height: screenH } = useWindowDimensions()
  // Stars of sent recommendations, in flight.
  const [stars, setStars] = useState<{ id: number; from: Rect }[]>([])
  const starSeq = useRef(0)
  const fly = useCallback((from: Rect) => {
    starSeq.current += 1
    const id = starSeq.current
    setStars((s) => [...s, { id, from }])
  }, [])
  const landStar = useCallback((id: number) => setStars((s) => s.filter((x) => x.id !== id)), [])
  const continueNow = () => {
    const view = coverRef.current
    if (!view) return onContinue(null)
    view.measureInWindow((x, y, width, height) => onContinue(width > 0 ? { x, y, width, height } : null))
  }
  const [reduce, setReduce] = useState<boolean | null>(null)
  const [count] = useState(() => new Animated.Value(0))
  const [pop] = useState(() => new Animated.Value(1))
  const [shownScore, setShownScore] = useState('0.00')
  const [landed, setLanded] = useState(false)
  const [shown, setShown] = useState(0)
  // A tap anywhere skips to the end of the sequence.
  const [skipped, setSkipped] = useState(false)

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduce).catch(() => setReduce(false))
  }, [])

  const still = reduce === true || skipped

  // The count-up, once the score is in and we know whether to animate.
  useEffect(() => {
    if (score == null || reduce == null || landed) return
    const land = () => {
      setShownScore(fmt(score))
      setLanded(true)
      haptics.success()
      if (!reduce) {
        pop.setValue(1.12)
        Animated.spring(pop, { toValue: 1, useNativeDriver: true, speed: 14, bounciness: 10 }).start()
      }
    }
    if (reduce || skipped) {
      land()
      return
    }
    const id = count.addListener(({ value }) => setShownScore(fmt(value)))
    Animated.timing(count, {
      toValue: score, duration: COUNT_MS, easing: Easing.out(Easing.poly(5)), useNativeDriver: false,
    }).start(({ finished }) => { if (finished) land() })
    return () => {
      count.removeListener(id)
      count.stopAnimation()
    }
  }, [score, reduce, skipped, landed, count, pop])

  const beats = score == null ? [] : buildBeats(facts)
  // How many beats in a row, from the top, have their facts.
  const readyRun = beats.findIndex((b) => !b.ready)
  const available = readyRun === -1 ? beats.length : readyRun

  // One beat at a time after the score lands; all at once when still.
  useEffect(() => {
    if (!landed || still || shown >= available) return
    const timer = setTimeout(() => {
      setShown((n) => n + 1)
      haptics.selection()
    }, BEAT_MS)
    return () => clearTimeout(timer)
  }, [landed, still, shown, available])

  // Still (Reduce Motion, or tapped through): every beat whose fact is in.
  const visible = still ? available : shown
  const done = landed && visible >= beats.length

  // The people beat on screen is the sheet shown: once.
  const peopleShown = beats.slice(0, visible).some((b) => b.key === 'people')
  const reportedShown = useRef(false)
  const onShown = people.onShown
  useEffect(() => {
    if (!peopleShown || reportedShown.current) return
    reportedShown.current = true
    onShown()
  }, [peopleShown, onShown])

  // A new beat may land below the fold: bring it up.
  const scrollRef = useRef<ScrollView>(null)
  useEffect(() => {
    if (visible === 0 || still) return
    const id = setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 60)
    return () => clearTimeout(id)
  }, [visible, still])

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => {}}>
      {/* A note field opens low on the screen: lift everything over the keyboard. */}
      <View style={styles.backdrop}>
      <CoverWall covers={wall} />
      <KeyboardAvoidingView behavior="position" style={styles.lift} contentContainerStyle={styles.lift}>
      <Pressable
        style={[styles.root, { paddingTop: Math.round(screenH * 0.14) }]}
        onPress={() => { if (done) Keyboard.dismiss(); else setSkipped(true) }}
        accessibilityLabel={done ? undefined : 'Show all'}
      >
        <View style={styles.head}>
          <View ref={coverRef} collapsable={false} style={styles.cover}>
            <CoverImage url={artUrl} displayPx={112} style={styles.coverArt} contentFit="cover" />
          </View>
          <Text style={styles.title} numberOfLines={2}>{albumName}</Text>
          <Text style={styles.artist} numberOfLines={1}>{artist}</Text>
        </View>

        <View style={styles.scoreSlot}>
          {score == null ? (
            <VinylSpinner size={56} accessibilityLabel="Settling your score" />
          ) : (
            <Animated.Text
              style={[styles.score, { color: scoreColor(Number(shownScore)), transform: [{ scale: pop }] }]}
              accessibilityLabel={`Your score, ${fmt(score)}`}
            >
              {shownScore}
            </Animated.Text>
          )}
        </View>

        {/* The head and score stay put; the beats scroll when they outgrow the screen. */}
        <ScrollView ref={scrollRef} style={styles.beatsScroll} contentContainerStyle={styles.beats} keyboardShouldPersistTaps="handled">
          {beats.slice(0, visible).map((b) => <BeatRow key={b.key} beat={b} still={still} onSend={onSend} onFly={fly} people={people} />)}
        </ScrollView>

        <View style={styles.foot}>
          {done && (
            canContinue ? (
              <Pressable style={styles.cta} onPress={continueNow} accessibilityRole="button">
                <Text style={styles.ctaText}>Continue</Text>
              </Pressable>
            ) : (
              <VinylSpinner size="small" />
            )
          )}
        </View>
      </Pressable>
      </KeyboardAvoidingView>
      {stars.map((s) => <FlyingStar key={s.id} from={s.from} onDone={() => landStar(s.id)} />)}
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  lift: { flex: 1 },
  note: {
    flex: 1,
    minHeight: 34,
    maxHeight: 110,
    fontFamily: fonts.body,
    fontSize: 15,
    lineHeight: 21,
    color: colors.ink,
    paddingTop: 6,
    paddingBottom: 6,
    paddingHorizontal: 0,
  },
  root: {
    flex: 1,
    paddingHorizontal: spacing.xl,
    // paddingTop is set from the screen's height, so the cover sits well clear of the top.
    paddingBottom: 40,
  },
  backdrop: { flex: 1, backgroundColor: colors.bg },
  wall: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
  },
  wallCell: { borderRadius: radii.sm, overflow: 'hidden' },
  head: { alignItems: 'center' },
  cover: { width: 112, height: 112, borderRadius: radii.md, overflow: 'hidden' },
  coverArt: { width: '100%', height: '100%' },
  title: {
    marginTop: spacing.md,
    fontFamily: fonts.display,
    fontSize: 22,
    color: colors.ink,
    textAlign: 'center',
  },
  artist: {
    marginTop: spacing.xs,
    fontFamily: fonts.bodyMedium,
    fontSize: 15,
    color: colors.inkSecondary,
    textAlign: 'center',
  },
  scoreSlot: {
    height: 96,
    marginTop: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  score: {
    fontFamily: fonts.displayBlack,
    fontSize: 76,
    fontVariant: ['tabular-nums'],
  },
  beatsScroll: { flex: 1, marginTop: spacing.sm, marginBottom: spacing.md },
  beats: { gap: spacing.md, paddingBottom: spacing.sm },
  person: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  personText: { flex: 1, minWidth: 0 },
  songs: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  songTitle: { flexShrink: 1, fontFamily: fonts.body, fontSize: 12, color: colors.inkSecondary },
  songScore: { fontFamily: fonts.display, fontSize: 12 },
  overlap: { alignItems: 'flex-end' },
  overlapFigure: { fontFamily: fonts.display, fontSize: 18, lineHeight: 20 },
  overlapLabel: { fontFamily: fonts.body, fontSize: 10 },
  add: { minWidth: 0, paddingHorizontal: spacing.md },
  beat: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.md },
  beatFigure: {
    minWidth: 76,
    textAlign: 'right',
    fontFamily: fonts.display,
    fontSize: 26,
    color: colors.ink,
  },
  beatLine: {
    flex: 1,
    fontFamily: fonts.bodyMedium,
    fontSize: 16,
    color: colors.inkSecondary,
  },
  suggest: { marginTop: spacing.md, gap: spacing.sm },
  suggestLabel: {
    fontFamily: fonts.labelBold,
    fontSize: 12,
    letterSpacing: 1.4,
    color: colors.inkTertiary,
    marginBottom: spacing.xs,
  },
  friendRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  friendName: { flex: 1, fontFamily: fonts.bodySemiBold, fontSize: 16, color: colors.ink },
  send: {
    minWidth: 76,
    height: 34,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.pill,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
  },
  star: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  starOn: { backgroundColor: REC },
  friendBlock: { borderWidth: 1, borderColor: 'transparent', borderRadius: radii.lg, marginHorizontal: -spacing.md, padding: spacing.md, paddingVertical: spacing.xs },
  friendBlockOn: { backgroundColor: colors.raised, paddingVertical: spacing.md },
  compose: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.md,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  recSend: {
    minWidth: 76,
    height: 34,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.pill,
    backgroundColor: REC,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recSendText: { fontFamily: fonts.bodyBold, fontSize: 14, color: '#ffffff' },
  flying: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  sendDone: { backgroundColor: 'transparent', borderWidth: 1.5 },
  sendText: { fontFamily: fonts.bodyBold, fontSize: 14, color: colors.onGreen },
  sentInner: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  sentText: { fontFamily: fonts.bodyBold, fontSize: 14, color: colors.green },
  foot: { height: 54, alignItems: 'center', justifyContent: 'center' },
  cta: {
    alignSelf: 'stretch',
    height: 54,
    borderRadius: radii.pill,
    backgroundColor: colors.green,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctaText: { fontFamily: fonts.bodyBold, fontSize: 17, color: colors.onGreen },
})
