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
import { useEffect, useRef, useState } from 'react'
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native'
import { Check, Triangle, UserPlus } from 'lucide-react-native'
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
  /** Friends to pass it on to. Empty or null: no beat. */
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
  /** The pass-it-on beat: friends rather than a figure. */
  friends?: SuggestedFriend[]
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
  if (facts.friends !== null) {
    const f = facts.friends
    beats.push({
      key: 'friends',
      ready: f !== undefined,
      figure: f == null ? '' : String(f),
      line: f == null ? '' : f === 0 ? 'None of your friends have rated it yet' : f === 1 ? 'friend has rated it' : 'friends have rated it',
    })
  }
  if (facts.people !== null && !(facts.people && facts.people.people.length === 0)) {
    beats.push({ key: 'people', ready: facts.people !== undefined, figure: '', line: '', people: facts.people ?? undefined })
  }
  if (facts.suggest !== null && !(facts.suggest && facts.suggest.length === 0)) {
    beats.push({ key: 'suggest', ready: facts.suggest !== undefined, figure: '', line: '', friends: facts.suggest ?? [] })
  }
  return beats
}

function BeatRow({
  beat, still, onSend, people,
}: {
  beat: Beat
  still: boolean
  onSend: SendFn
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
        <View style={styles.suggest}>
          <Text style={styles.suggestLabel}>PASS IT ON</Text>
          {beat.friends.map((f) => <FriendRow key={f.id} friend={f} onSend={onSend} />)}
        </View>
      ) : (
        <View style={styles.beat}>
          <Text style={styles.beatFigure}>{beat.figure}</Text>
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

// Send opens a note field under the friend, as RecommendSheet's does; Send
// again sends, the note optional.
function FriendRow({ friend, onSend }: { friend: SuggestedFriend; onSend: SendFn }) {
  const tc = useColors()
  const [state, setState] = useState<'idle' | 'composing' | 'sending' | 'sent' | 'failed'>('idle')
  const [note, setNote] = useState('')
  const press = () => {
    if (state === 'idle') return setState('composing')
    if (state === 'sending' || state === 'sent') return
    setState('sending')
    Keyboard.dismiss()
    onSend(friend.id, note.trim() || undefined)
      .then(() => { setState('sent'); haptics.light() })
      .catch(() => setState('failed'))
  }
  const open = state === 'composing' || state === 'failed' || (state === 'sending' && note.length > 0)
  return (
    <View>
      <View style={styles.friendRow}>
        <Avatar name={friend.name} avatarUrl={friend.avatarUrl} size={36} />
        <Text style={styles.friendName} numberOfLines={1}>{friend.name}</Text>
        <Pressable
          onPress={press}
          style={[styles.send, state === 'sent' ? [styles.sendDone, { borderColor: tc.green }] : null]}
          accessibilityRole="button"
          accessibilityLabel={state === 'sent' ? `Sent to ${friend.name}` : `Send to ${friend.name}`}
        >
          {state === 'sending' ? (
            <VinylSpinner size="small" color={tc.onGreen} />
          ) : state === 'sent' ? (
            <View style={styles.sentInner}>
              <Check size={14} color={tc.green} strokeWidth={3} />
              <Text style={styles.sentText}>Sent</Text>
            </View>
          ) : (
            <Text style={styles.sendText}>{state === 'failed' ? 'Try again' : 'Send'}</Text>
          )}
        </Pressable>
      </View>
      {open && (
        <TextInput
          style={[styles.note, { borderColor: tc.border }]}
          value={note}
          onChangeText={setNote}
          placeholder={`Tell ${friend.name} why they'd like it (optional)`}
          placeholderTextColor={tc.inkTertiary}
          maxLength={RECOMMENDATION_NOTE_MAX}
          multiline
          autoFocus
          editable={state !== 'sending'}
        />
      )}
    </View>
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
        style={styles.root}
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
          {beats.slice(0, visible).map((b) => <BeatRow key={b.key} beat={b} still={still} onSend={onSend} people={people} />)}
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
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  lift: { flex: 1 },
  note: {
    marginTop: spacing.sm,
    marginLeft: 36 + spacing.md,
    minHeight: 60,
    fontFamily: fonts.body,
    fontSize: 14,
    lineHeight: 20,
    color: colors.ink,
    backgroundColor: colors.raised,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  root: {
    flex: 1,
    paddingHorizontal: spacing.xl,
    paddingTop: 64,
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
