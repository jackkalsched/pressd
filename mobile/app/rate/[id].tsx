// Rating flow — one song at a time. Each track gets its own screen: title,
// runtime, Spotify / Apple Music links, the score typed on an in-app keypad,
// and back / Skip / the check that finishes it (components/SongScorer). A list
// button opens every track you've already scored so you can jump back and
// change one, with the running average and Delete album. After the last
// track the four album factors are rated (skipped for EPs), then submitting
// writes everything. A first pass ends in the reveal (components/RatingReveal):
// the score counting up and where it lands, while it settles, then the cover
// flies into the record's discussion. An edit, or a single, ends in the share
// card as before.
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Animated,
  Easing,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import VinylSpinner from '../../components/VinylSpinner'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Image } from 'expo-image'
import * as haptics from '../../lib/haptics'
import { ArrowLeft, ArrowRight, Check, ChevronLeft, CloudUpload, ListMusic, Trash2, X } from 'lucide-react-native'
import {
  fetchAlbum,
  batchRateSongs,
  publishThoughts,
  updateAlbum,
  fetchFactorStats,
  fetchFactorWeights,
  fetchRatingReveal,
  fetchPeopleSheet,
  logSheetEvent,
  addFriend,
  recommendAlbum,
} from '../../lib/api'
import {
  computeAlbumScore,
  EP_MAX_TRACKS,
  SINGLE_MAX_TRACKS,
  isUnreleased,
  tiedTopSongs,
  type Album,
  type Song,
} from '@pressd/shared/types'
import { seedDrafts, firstOpenIndex, canJumpTo, nextTrackIndex, typeKey } from '@pressd/shared/rating'
import { useAuth } from '../../lib/auth'
import ShareCard from '../../components/ShareCard'
import { PEOPLE_SHEET_KEY } from '../../lib/peopleSheet'
import TopSongTiebreak from '../../components/TopSongTiebreak'
import RatingReveal, { type PeopleActions, type RevealFacts } from '../../components/RatingReveal'
import { startFlight, type Rect } from '../../lib/coverFlight'
import AlbumBackdrop from '../../components/AlbumBackdrop'
import CoverImage from '../../components/CoverImage'
import { useDeleteAlbum } from '../../lib/useDeleteAlbum'
import { useTracklistFill } from '../../lib/useTracklistFill'
import { useRecalibrationMessage } from '@pressd/shared/hooks/useRecalibration'
import { colors, fonts, radii, spacing, NUM_SCALE_CAP, useColors, useScoreColor, pageAlpha, scoreColor } from '../../theme/tokens'
import {
  CheckButton, KeyCatcher, Keypad, ListenButton, ScoreRamp, ScoreReadout, SlidingTrack, StreamLinks,
  makeSlider, parseScore, stopClips, useReduceMotion,
} from '../../components/SongScorer'

const DANGER = '#b91c1c'

/**
 * Covers the screen while a submitted rating settles.
 *
 * Rendered only while the submit is in flight, so the message sequence starts
 * from the top each time. Not dismissible: the album is mid-recompute and there
 * is nothing useful to go back to until it lands.
 */
function RecalibratingOverlay() {
  const message = useRecalibrationMessage()
  // Held in state rather than a ref: reading `.current` during render to build
  // the style is exactly what the refs lint rule rejects, and a lazy useState
  // initializer gives the same single instance per mount.
  const [fade] = useState(() => new Animated.Value(0))

  useEffect(() => {
    fade.setValue(0)
    Animated.timing(fade, { toValue: 1, duration: 320, useNativeDriver: true }).start()
  }, [message, fade])

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => {}}>
      <View style={styles.recalRoot}>
        <VinylSpinner size={96} accessibilityLabel="Recalibrating your score" />
        <Animated.Text style={[styles.recalMessage, { opacity: fade }]}>{message}</Animated.Text>
      </View>
    </Modal>
  )
}

const FACTORS = [
  { key: 'theme', label: 'Theme / Cohesion', desc: 'Strength and cohesion of the central idea' },
  { key: 'replay', label: 'Replay Value', desc: 'How replayable the album is' },
  { key: 'production', label: 'Production', desc: 'Sound quality, mixing, sonic palette' },
  { key: 'distinctness', label: 'Distinctness', desc: 'Originality and genre-bending' },
] as const

/** Text → score, tolerating partial input like "8." while typing. */
// Long enough that typing "8.5" is one write rather than three, short enough
// that putting the phone down mid-album has already saved.
const AUTOSAVE_DELAY_MS = 1200
// Past this many characters a track title wraps at 32pt on a 6.1" phone, so it
// drops to 24 to leave the score room above the slider.
const LONG_TITLE = 17

/** Keep only digits and a single decimal point, capped at 10. */
function cleanScoreText(text: string): string {
  let t = text.replace(/[^0-9.]/g, '')
  const firstDot = t.indexOf('.')
  if (firstDot !== -1) t = t.slice(0, firstDot + 1) + t.slice(firstDot + 1).replace(/\./g, '')
  const n = Number.parseFloat(t)
  if (Number.isFinite(n) && n > 10) return '10'
  return t.slice(0, 4)
}

function runtime(ms?: number | null): string | null {
  if (!ms) return null
  const total = Math.round(ms / 1000)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export default function RatingScreen() {
  const tc = useColors()
  const { id } = useLocalSearchParams<{ id: string }>()
  const albumId = Number(id)
  const router = useRouter()
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const userId = user?.id ?? 0

  const { data: album, isLoading } = useQuery({
    queryKey: ['album', albumId],
    queryFn: () => fetchAlbum(albumId),
  })

  // Declared before the loading guards below, since hooks can't sit behind an
  // early return. Deleting drops you back wherever you opened the flow from.
  const { confirmDelete, deleting } = useDeleteAlbum({
    albumId,
    albumName: album?.albumName ?? 'This album',
    onDeleted: () => router.replace('/(tabs)'),
  })
  const { filling } = useTracklistFill(album, !!album && album.userId === user?.id)
  const { data: factorStats } = useQuery({
    queryKey: ['factor-stats'],
    queryFn: fetchFactorStats,
    staleTime: 5 * 60_000,
  })
  const { data: factorWeights } = useQuery({
    queryKey: ['factor-weights', userId],
    queryFn: () => fetchFactorWeights(userId),
    enabled: userId > 0,
    staleTime: 5 * 60_000,
  })

  const sortedSongs = useMemo(
    () => (album ? [...album.songs].sort((a, b) => (a.trackNumber ?? 0) - (b.trackNumber ?? 0)) : []),
    [album],
  )
  const isEP = (album?.songs.length ?? 0) <= EP_MAX_TRACKS
  // A song (1–2 tracks) is its songs' average — nothing to weigh against the
  // library, so no recalibration wait.
  const isSong = (album?.songs.length ?? 0) > 0 && (album?.songs.length ?? 0) <= SINGLE_MAX_TRACKS
  const isEditing = album?.status === 'rated'

  const [drafts, setDrafts] = useState<string[]>([])
  const [review, setReview] = useState('')
  const [skipped, setSkipped] = useState<Set<number>>(new Set())
  // Tracks whose draft is a score carried from another of the user's records
  // and not yet touched. Editing or skipping one takes it out.
  const [carried, setCarried] = useState<Set<number>>(new Set())
  const [idx, setIdx] = useState(0)
  const [phase, setPhase] = useState<'tracks' | 'factors' | 'review'>('tracks')
  const [factorText, setFactorText] = useState<Record<string, string>>({
    theme: '', replay: '', production: '', distinctness: '',
  })
  // The album step shows all four factors at once; fAt is the one the keypad types into.
  const [fAt, setFAt] = useState(0)
  const [listOpen, setListOpen] = useState(false)
  const [initialized, setInitialized] = useState(false)
  const [shareAlbum, setShareAlbum] = useState<Album | null>(null)
  // Held between submitting and the share card: the album whose top score two
  // or more tracks reached, waiting on the user to say which one counts.
  const [tiebreak, setTiebreak] = useState<Album | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The reveal, for a first pass of anything but a single: up from the moment
  // the rating is submitted (score null until it lands), its facts filled in as
  // each request answers.
  const [revealing, setRevealing] = useState(false)
  // Set by Continue: from then on the screen draws only the page under the
  // reveal, so as the reveal's modal fades and the stack moves on to the
  // discussion, the review step never shows through (Jack's request).
  const [leaving, setLeaving] = useState(false)
  const revealingRef = useRef(false)
  const [revealScore, setRevealScore] = useState<number | null>(null)
  const [revealFacts, setRevealFacts] = useState<RevealFacts>({})
  const [wall, setWall] = useState<string[]>([])
  const sheetIdRef = useRef<number | null>(null)

  // Seed once the album arrives, carried scores included, and resume at the
  // first track that genuinely needs a score. The rules are shared with web
  // (shared/src/rating.ts).
  // Not before the tracklist is settled: a copy added from Upcoming has only
  // what the catalog listed until it's out, and seeding a partial list would
  // leave the flow without drafts for the songs useTracklistFill then merges in.
  if (album && !initialized && album.songs.length > 0 && !isUnreleased(album.releaseDate) && !filling) {
    const seed = seedDrafts(sortedSongs)
    setDrafts(seed.drafts)
    setCarried(seed.carried)
    setReview(album.review ?? '')
    setFactorText({
      theme: album.theme != null ? String(album.theme) : '',
      replay: album.replayValue != null ? String(album.replayValue) : '',
      production: album.production != null ? String(album.production) : '',
      distinctness: album.distinctness != null ? String(album.distinctness) : '',
    })
    const start = firstOpenIndex(seed.drafts, new Set())
    setIdx(start === -1 ? 0 : start)
    if (start === -1 && !isEP) setPhase('factors')
    setInitialized(true)
  }

  const scores = useMemo(() => drafts.map(parseScore), [drafts])
  const firstOpen = firstOpenIndex(drafts, skipped)
  const reach = (i: number, current: number) =>
    canJumpTo(i, { scores, skipped, carried, current, firstOpen })
  const factorVals = useMemo(
    () => ({
      theme: parseScore(factorText.theme),
      replay: parseScore(factorText.replay),
      production: parseScore(factorText.production),
      distinctness: parseScore(factorText.distinctness),
    }),
    [factorText],
  )

  const withScores = scores.filter((s): s is number => s !== null)
  const runningAvg = withScores.length ? withScores.reduce((a, b) => a + b, 0) / withScores.length : null

  const songsComplete = drafts.length > 0 && drafts.every((t, i) => parseScore(t) !== null || skipped.has(i))
  const factorsComplete =
    isEP || (factorVals.theme !== null && factorVals.replay !== null &&
             factorVals.production !== null && factorVals.distinctness !== null)
  const canSubmit = songsComplete && factorsComplete

  const previewScore =
    songsComplete && factorsComplete && (isEP || factorStats)
      ? isEP
        ? runningAvg !== null
          ? Math.round(runningAvg * 100) / 100
          : null
        : computeAlbumScore(
            sortedSongs.map((s, i) => ({ ...s, score: scores[i] })) as Song[],
            factorVals.theme!, factorVals.replay!, factorVals.production!, factorVals.distinctness!,
            factorStats!,
            factorWeights?.points,
          )
      : null

  function uncarry(i: number) {
    if (!carried.has(i)) return
    setCarried((prev) => {
      const next = new Set(prev)
      next.delete(i)
      return next
    })
  }

  function setDraftAt(i: number, text: string) {
    setDrafts((prev) => {
      const next = [...prev]
      next[i] = cleanScoreText(text)
      return next
    })
    // Touched, so it is the listener's own score now. The source record keeps
    // whatever it had.
    uncarry(i)
    if (skipped.has(i)) {
      setSkipped((prev) => {
        const next = new Set(prev)
        next.delete(i)
        return next
      })
    }
  }

  // Passes over carried tracks, so a run of them doesn't need a check each.
  const nextIdx = nextTrackIndex(idx, sortedSongs.length, carried)

  // The track slides out to the left and the next comes in from the right.
  const reduceMotion = useReduceMotion()
  // The screen keeps its bottom edge for the keypad, lifted clear of the home indicator.
  const insets = useSafeAreaInsets()
  const [slider] = useState(makeSlider)
  useEffect(() => { slider.setReduce(reduceMotion) }, [slider, reduceMotion])

  function advance() {
    stopClips()
    if (nextIdx !== -1) slider.go(1, () => setIdx(nextIdx))
    else setPhase('factors')
  }

  function onNext() {
    if (parseScore(drafts[idx] ?? '') === null) return
    advance()
  }

  function back() {
    if (idx === 0) return
    haptics.light()
    slider.go(-1, () => setIdx(idx - 1))
  }

  function keyTrack(k: string) {
    setDraftAt(idx, typeKey(drafts[idx] ?? '', k))
  }

  function onSkip() {
    haptics.light()
    uncarry(idx)
    setSkipped((prev) => new Set(prev).add(idx))
    setDrafts((prev) => {
      const next = [...prev]
      next[idx] = ''
      return next
    })
    advance()
  }

  function jumpTo(i: number) {
    setListOpen(false)
    if (phase !== 'tracks') { setPhase('tracks'); setIdx(i); return }
    if (i !== idx) slider.go(i > idx ? 1 : -1, () => setIdx(i))
  }

  const fScores = FACTORS.map(({ key }) => factorVals[key])
  const setFactor = (i: number, t: string) => setFactorText((prev) => ({ ...prev, [FACTORS[i].key]: t }))
  const keyFactor = (k: string) => setFactor(fAt, typeKey(factorText[FACTORS[fAt].key], k))

  function pickFactor(i: number) {
    if (i === fAt) return
    haptics.selection()
    setFAt(i)
  }

  // Return moves down a row; on the last, with all four set, it goes on to the review.
  function enterFactor() {
    if (fScores[fAt] === null) return
    if (fAt < FACTORS.length - 1) setFAt(fAt + 1)
    else if (factorsComplete) setPhase('review')
  }

  const persist = async (status: 'rated' | 'listening', topSongId?: number): Promise<Album | undefined> => {
    if (!album) return
    await batchRateSongs(sortedSongs.map((song, i) => ({ id: song.id, score: scores[i] ?? null })), userId)
    return updateAlbum(album.id, {
      ...(topSongId != null ? { top_song_id: topSongId } : {}),
      ...(isEP
        ? {}
        : {
            theme: factorVals.theme,
            replay_value: factorVals.replay,
            production: factorVals.production,
            distinctness: factorVals.distinctness,
          }),
      status,
    })
  }

  // The end of the flow, as the share card closes. A first rating may owe a
  // people sheet (backend/routers/overlap.py); the root layout's host asks
  // again, and holds it until the album page has replaced this screen, so the
  // sheet opens over the album, never here.
  const closeFlow = () => {
    queryClient.invalidateQueries({ queryKey: PEOPLE_SHEET_KEY })
    router.replace({ pathname: '/album/[id]', params: { id: String(albumId) } })
  }

  // The reveal's facts, all at once after the rating lands. Each fails to
  // "nothing to say" rather than holding the sequence.
  const loadReveal = (score: number | null) => {
    setRevealScore(score)
    fetchRatingReveal(albumId)
      .then((r) => {
        setWall(r.wall)
        setRevealFacts((f) => ({
          ...f,
          rank: r.rank,
          friends: r.friendsRated,
          suggest: r.suggest.map((u) => ({ id: u.id, name: u.name, avatarUrl: u.avatarUrl ?? undefined })),
        }))
      })
      .catch(() => setRevealFacts((f) => ({ ...f, rank: null, friends: null, suggest: null })))
    // The people sheet this rating owed moves onto the reveal, when it is this
    // record's; the sheet itself then never opens (the reveal logs `shown`).
    fetchPeopleSheet()
      .then((sheet) => {
        if (sheet && sheet.album.id === albumId && sheet.people.length > 0) {
          sheetIdRef.current = sheet.sheetId
          setRevealFacts((f) => ({ ...f, people: { raters: sheet.raters, people: sheet.people } }))
        } else {
          setRevealFacts((f) => ({ ...f, people: null }))
        }
      })
      .catch(() => setRevealFacts((f) => ({ ...f, people: null })))
  }

  const sheetEvent = (action: 'shown' | 'add' | 'open_profile', target?: number) => {
    const id = sheetIdRef.current
    if (id != null) logSheetEvent(id, action, target).catch(() => {})
  }

  const peopleActions: PeopleActions = {
    onShown: () => sheetEvent('shown'),
    onAdd: async (id) => {
      await addFriend(userId, id)
      sheetEvent('add', id)
      queryClient.invalidateQueries({ queryKey: ['friends'] })
    },
    onOpenProfile: (id) => {
      sheetEvent('open_profile', id)
      router.replace({ pathname: '/album/[id]', params: { id: String(albumId) } })
      router.push({ pathname: '/friend/[id]', params: { id: String(id) } })
    },
  }

  // Continue: the cover flies from the reveal into the record's discussion,
  // which opens around it; back from there is the album page.
  const finishReveal = (cover: Rect | null) => {
    if (!album) return
    setLeaving(true)
    const flightKey = `thread:${albumId}`
    if (cover) startFlight({ key: flightKey, artUrl: album.albumArtUrl ?? null, from: cover })
    queryClient.invalidateQueries({ queryKey: PEOPLE_SHEET_KEY })
    router.replace({ pathname: '/album/[id]', params: { id: String(albumId) } })
    router.push({
      pathname: '/thread/[subject]',
      params: {
        subject: 'album',
        artist: album.artist,
        album: album.albumName,
        title: album.albumName,
        ...(cover ? { flight: flightKey } : {}),
        ...(album.albumArtUrl ? { art: album.albumArtUrl } : {}),
      },
    })
  }

  // Submit asks about a tie for favourite first, from the scores on screen, so
  // the pick goes out with the rating instead of as a save of its own after it.
  const startSubmit = () => {
    if (!album) return
    const local = { ...album, songs: sortedSongs.map((s, i) => ({ ...s, score: scores[i] ?? null })) }
    if (tiedTopSongs(local).length > 1) setTiebreak(local)
    else submit.mutate(undefined)
  }

  const submit = useMutation({
    onMutate: () => {
      const reveal = !isEditing && !isSong
      revealingRef.current = reveal
      if (reveal) setRevealing(true)
    },
    mutationFn: async (topSongId: number | undefined) => {
      const saved = await persist('rated', topSongId)
      // After the rating, never as part of it: a note is a consequence of
      // having rated the record, and a thread that refuses a post must not be
      // able to cost someone the rating they just spent an album on. One
      // request, because a client-side loop would lose writing outright if the
      // connection dropped halfway through.
      await publishThoughts(albumId, review.trim() || null).catch(() => {})
      return saved
    },
    onSuccess: (saved) => {
      setError(null)
      haptics.success()
      queryClient.invalidateQueries({ queryKey: ['albums'] })
      queryClient.invalidateQueries({ queryKey: ['stats'] })
      // The save answers with the album, its new score and its songs, so it
      // isn't fetched again here; marked stale, the album page reads it fresh
      // once it opens.
      queryClient.invalidateQueries({ queryKey: ['album', albumId], refetchType: 'none' })
      if (!saved) {
        revealingRef.current = false
        setRevealing(false)
        closeFlow()
        return
      }
      if (revealingRef.current) loadReveal(saved.score ?? null)
      else setShareAlbum(saved)
    },
    onError: () => {
      revealingRef.current = false
      setRevealing(false)
      setError('Could not save your rating. Please try again.')
    },
  })


  const saveDraft = useMutation({
    mutationFn: () => persist(isEditing ? 'rated' : 'listening'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['albums'] })
      queryClient.invalidateQueries({ queryKey: ['album', albumId] })
      router.back()
    },
    onError: () => setError('Could not save. Please try again.'),
  })

  // ── Autosave ────────────────────────────────────────────────────────────────
  // Everything needed to resume was already here: scores live on the songs, and
  // the seeding block above reads them back and jumps to the first unscored
  // track. The only missing half was writing without being asked, which is what
  // cost you the work if the app died mid-album.
  //
  // It writes exactly what Save & exit writes, so this introduces no new server
  // behaviour — only a new moment to do it at.
  const lastSavedRef = useRef<string | null>(null)
  const autosaving = useRef(false)

  // Everything a resume would need to reconstruct. `idx` and `phase` are left
  // out deliberately: where you were sitting is derived on the way back in, and
  // including them would write on every arrow press.
  const snapshot = useMemo(
    () => JSON.stringify({ drafts, factorText, skipped: [...skipped].sort() }),
    [drafts, factorText, skipped],
  )

  useEffect(() => {
    if (!album || !initialized) return
    if (user == null || album.userId !== user.id) return // not yours to write
    // Submitting owns the record from here; an autosave landing after it would
    // put `listening` back on an album that just finished being rated.
    if (submit.isPending || saveDraft.isPending || submit.isSuccess) return
    if (tiebreak || shareAlbum) return

    // First pass after seeding establishes the baseline, so opening a
    // part-rated album doesn't immediately write back what it just read.
    if (lastSavedRef.current === null) {
      lastSavedRef.current = snapshot
      return
    }
    if (snapshot === lastSavedRef.current) return

    // Typing a two-digit score passes through a one-digit state; a pause is
    // what separates "still typing" from "moved on".
    const t = setTimeout(async () => {
      if (autosaving.current) return
      autosaving.current = true
      const attempted = snapshot
      try {
        await persist(isEditing ? 'rated' : 'listening')
        lastSavedRef.current = attempted
        // The library grid reads status and score off this album, so a
        // part-rated record shows as in-progress without a manual save.
        queryClient.invalidateQueries({ queryKey: ['albums'] })
      } catch {
        // Deliberately silent, and the baseline is left untouched so the next
        // edit retries. A dropped connection mid-album should not put an error
        // banner over the track you are trying to score — the explicit Save &
        // exit still reports failure, which is where it matters.
      } finally {
        autosaving.current = false
      }
    }, AUTOSAVE_DELAY_MS)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, album, initialized, isEditing, submit.isPending, submit.isSuccess, saveDraft.isPending, tiebreak, shareAlbum])

  if (tiebreak) {
    const tied = tiedTopSongs(tiebreak)
    return (
      <TopSongTiebreak
        visible
        songs={tied}
        score={tied[0]?.score ?? 0}
        busy={false}
        onPick={(songId) => {
          setTiebreak(null)
          submit.mutate(songId)
        }}
        onSkip={() => {
          setTiebreak(null)
          submit.mutate(undefined)
        }}
      />
    )
  }

  if (shareAlbum) {
    return (
      <ShareCard
        album={shareAlbum}
        onClose={closeFlow}
      />
    )
  }

  if (isLoading || !album) {
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <VinylSpinner size={64} />
      </SafeAreaView>
    )
  }

  // Someone else's copy is not yours to score. The server refuses every write
  // here anyway, so reaching this screen by deep link or a stale history entry
  // only ever ended in rating the whole record and then failing at submit.
  // Fail at the door instead, and say why.
  if (user != null && album.userId !== user.id) {
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <Text style={styles.notYoursTitle}>This isn’t your rating</Text>
        <Text style={styles.notYoursBody}>
          You can read {album.albumName} on its album page, but only its owner can score it.
        </Text>
        <Pressable style={styles.notYoursBtn} onPress={() => router.back()}>
          <Text style={styles.notYoursBtnText}>Go back</Text>
        </Pressable>
      </SafeAreaView>
    )
  }

  // Nothing to score until the record is out with a tracklist. One added from
  // Upcoming may hold its singles already, but the first pass is the whole
  // record front to back, so it waits for release day; its songs are topped up
  // on open (useTracklistFill) and nightly.
  const out = isUnreleased(album.releaseDate)
  if (!out && filling && !initialized) {
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <VinylSpinner size={64} />
      </SafeAreaView>
    )
  }
  if (album.songs.length === 0 || out) {
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <Text style={styles.notYoursTitle}>{out ? 'Not out yet' : 'No tracklist yet'}</Text>
        <Text style={styles.notYoursBody}>
          {out
            ? `${album.albumName} comes out ${new Date(`${album.releaseDate!.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}. It's on your To Listen, ready to rate once it's out.`
            : `Pressd couldn't find the songs on ${album.albumName} yet. Try again once the catalogs list it.`}
        </Text>
        <Pressable style={styles.notYoursBtn} onPress={() => router.back()}>
          <Text style={styles.notYoursBtnText}>Go back</Text>
        </Pressable>
      </SafeAreaView>
    )
  }

  const busy = submit.isPending || saveDraft.isPending
  const song = sortedSongs[idx]
  // Where you are in the record, not how many songs have scores: carried scores
  // from singles would otherwise put the count ahead of the track on screen.
  const trackPos = phase === 'tracks' ? idx + 1 : sortedSongs.length

  // One track's screen, drawn by SlidingTrack again as its motion-blur trail.
  const trackContent = song ? (
    <>
      <View style={styles.trackBlock}>
        {/* The track number's line, left empty (Jack's decision) so the title stays put. */}
        <Text style={[styles.trackEyebrow, { opacity: 0, marginTop: spacing.sm }]} accessibilityElementsHidden importantForAccessibility="no"> </Text>
        {/* A title long enough to wrap drops a size, so two lines don't push the score onto the slider. */}
        <Text style={[styles.trackTitle, song.title.length > LONG_TITLE && styles.trackTitleLong]} numberOfLines={2}>{song.title}</Text>
        {runtime(song.durationMs) && <Text style={styles.trackMeta}>{runtime(song.durationMs)}</Text>}
        <View style={styles.listenRow}>
          <ListenButton key={song.id} title={song.title} artist={album.artist} album={album.albumName} />
          <StreamLinks title={song.title} artist={album.artist} />
        </View>
      </View>
      <View style={[styles.scoreBlock, { paddingBottom: spacing.lg }]}>
        {/* The score takes the room between the links and the ramp, centred in it. */}
        <View style={styles.readoutRoom}>
          <ScoreReadout text={drafts[idx] ?? ''} />
        </View>
        <ScoreRamp value={scores[idx]} onChange={(v) => setDraftAt(idx, v === 10 ? '10' : v.toFixed(1))} />
        {/* Where a prefilled score came from. Gone once edited. */}
        {carried.has(idx) && song.carriedFromAlbumName ? (
          <View style={styles.carryRow}>
            {song.carriedFromAlbumArtUrl ? (
              <CoverImage url={song.carriedFromAlbumArtUrl} displayPx={16} style={styles.carryArt} />
            ) : null}
            <Text style={styles.carryText} numberOfLines={1}>from {song.carriedFromAlbumName}</Text>
          </View>
        ) : null}
      </View>
    </>
  ) : null

  return (
    <View style={styles.root}>
      {submit.isPending && !isSong && !revealing && <RecalibratingOverlay />}
      {revealing && (
        <RatingReveal
          albumName={album.albumName}
          artist={album.artist}
          artUrl={album.albumArtUrl ?? null}
          score={revealScore}
          facts={revealFacts}
          canContinue
          onSend={async (friendId, note) => {
            await recommendAlbum(albumId, friendId, userId, note)
          }}
          people={peopleActions}
          onContinue={finishReveal}
          wall={wall}
        />
      )}
      {!leaving && <AlbumBackdrop albumArtUrl={album.albumArtUrl} album={album.albumName} artist={album.artist} subtle />}
      {!leaving && <SafeAreaView style={styles.screen} edges={['top']}>
        {/* Header: album identity + save draft */}
        <View style={styles.topBar}>
          <Pressable onPress={() => router.back()} hitSlop={10}>
            <ArrowLeft size={20} color={tc.inkSecondary} />
          </Pressable>
          {album.albumArtUrl ? (
            <Image source={{ uri: album.albumArtUrl }} style={styles.topArt} contentFit="cover" />
          ) : (
            <View style={[styles.topArt, styles.artFallback]}>
              <Text style={styles.artInitial}>{album.albumName[0]}</Text>
            </View>
          )}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.topAlbum} numberOfLines={1}>{album.albumName}</Text>
            <Text style={styles.topArtist} numberOfLines={1}>
              {album.artist}{phase === 'factors' && !isEP && album.year ? ` · ${album.year}` : ''}
            </Text>
          </View>
          {/* Saves and leaves; autosave already keeps the work between taps. */}
          <Pressable onPress={() => saveDraft.mutate()} disabled={busy} hitSlop={10} accessibilityLabel="Save draft and exit">
            {saveDraft.isPending ? <VinylSpinner size="small" color={tc.green} /> : <CloudUpload size={23} color={tc.green} strokeWidth={2.2} />}
          </Pressable>
        </View>

        {/* The album step needs no progress bar: its four factors are all on screen. */}
        {!(phase === 'factors' && !isEP) && (
        <View style={styles.progressRow}>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${(trackPos / Math.max(1, sortedSongs.length)) * 100}%` }]} />
          </View>
          <Text style={styles.progressText}>{trackPos} / {sortedSongs.length}</Text>
        </View>
        )}
        {phase === 'tracks' && song ? (
          <Text style={styles.upNext} numberOfLines={1}>
            Up next · {nextIdx !== -1 ? sortedSongs[nextIdx].title : 'the album'}
          </Text>
        ) : null}

        {phase === 'tracks' && song ? (
          <>
            <SlidingTrack slider={slider}>{trackContent}</SlidingTrack>
            <View style={[styles.bottom, { paddingBottom: Math.max(insets.bottom - 6, spacing.sm) }]}>
              <View style={styles.actions}>
                <Pressable style={[styles.iconBtn, { borderColor: tc.border }]} onPress={() => setListOpen(true)} accessibilityLabel="Jump to a track">
                  <ListMusic size={20} color={tc.inkSecondary} />
                </Pressable>
                <Pressable
                  style={[styles.iconBtn, { borderColor: tc.border }, idx === 0 && styles.off]}
                  onPress={back}
                  disabled={idx === 0}
                  accessibilityLabel="Previous track"
                >
                  <ChevronLeft size={22} color={tc.inkSecondary} />
                </Pressable>
                <Pressable style={[styles.skipBtn, { borderColor: tc.border }]} onPress={onSkip}>
                  <Text style={styles.skipBtnText}>Skip</Text>
                </Pressable>
                <CheckButton key={idx} score={scores[idx]} onCheck={advance} />
              </View>
              <Keypad onKey={keyTrack} />
              <KeyCatcher onKey={keyTrack} onEnter={onNext} />
            </View>
          </>
        ) : phase === 'factors' && !isEP ? (
          <>
            <View style={styles.factorRows}>
              {FACTORS.map((f, i) => (
                <FactorRow
                  key={f.key}
                  label={f.label}
                  desc={f.desc}
                  value={fScores[i]}
                  on={i === fAt}
                  onPick={() => pickFactor(i)}
                  onSlide={(v) => { setFAt(i); setFactor(i, v === 10 ? '10' : v.toFixed(1)) }}
                />
              ))}
            </View>
            <View style={[styles.bottom, { paddingBottom: Math.max(insets.bottom - 6, spacing.sm) }]}>
              <View style={styles.actions}>
                <Pressable
                  style={[styles.iconBtn, { borderColor: tc.border }]}
                  onPress={() => { haptics.light(); setPhase('tracks'); setIdx(sortedSongs.length - 1) }}
                  accessibilityLabel="Back to the tracks"
                >
                  <ChevronLeft size={22} color={tc.inkSecondary} />
                </Pressable>
                {/* Lights up once all four are set, in the projected final's colour. */}
                <CheckButton score={factorsComplete ? (previewScore ?? runningAvg) : null} onCheck={() => setPhase('review')} />
              </View>
              <Keypad onKey={keyFactor} />
              <KeyCatcher onKey={keyFactor} onEnter={enterFactor} />
            </View>
          </>
        ) : (
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {phase === 'factors' ? (
            /* Factors */
            <>
              {isEP ? (
                <>
                  <Text style={styles.trackEyebrow}>FINISH</Text>
                  <Text style={styles.trackTitle}>{album.albumName}</Text>
                  <Text style={styles.trackMeta}>
                    {withScores.length} track{withScores.length === 1 ? '' : 's'} scored · avg{' '}
                    {runningAvg != null ? runningAvg.toFixed(2) : '—'}
                  </Text>
                </>
              ) : null}

              {!songsComplete && (
                <Text style={styles.warn}>Every track needs a score or a skip before you can submit.</Text>
              )}

              {/* Only an EP lands here: it scores as its song mean and never reads
                  the factors, so it gets this finish screen without them. */}
              {previewScore !== null && (
                <View style={styles.previewBlock}>
                  <Text style={[styles.previewScore, { color: colors.green }]} numberOfLines={1} maxFontSizeMultiplier={NUM_SCALE_CAP}>{previewScore.toFixed(2)}</Text>
                  <Text style={styles.previewLabel}>PROJECTED FINAL</Text>
                </View>
              )}


              {error && <Text style={styles.error}>{error}</Text>}

              <Pressable
                style={[styles.submit, (!canSubmit || busy) && styles.submitOff]}
                onPress={() => setPhase('review')}
                disabled={!canSubmit || busy}
              >
                <ArrowRight size={16} color={canSubmit ? '#fff' : tc.inkMuted} />
                <Text style={[styles.submitText, !canSubmit && { color: colors.inkMuted }]}>
                  Next: your review
                </Text>
              </Pressable>

              <Pressable style={styles.backToTracks} onPress={() => { setPhase('tracks'); setIdx(sortedSongs.length - 1) }}>
                <Text style={styles.backToTracksText}>Back to tracks</Text>
              </Pressable>
            </>
          ) : (
            /* Review — the last thing before submitting, because you have just
               finished the record and this is when you have something to say.
               Optional: an empty box submits the rating and posts nothing. */
            <>
              <Text style={styles.trackEyebrow}>YOUR REVIEW</Text>
              <Text style={styles.trackTitle}>{album.albumName}</Text>
              <Text style={styles.trackMeta}>
                {previewScore != null ? `${previewScore.toFixed(2)} · ` : ''}
                Optional &mdash; skip it if you would rather not
              </Text>

              <TextInput
                style={styles.reviewInput}
                value={review}
                onChangeText={setReview}
                placeholder="What did you make of it?"
                placeholderTextColor={tc.inkMuted}
                multiline
                textAlignVertical="top"
              />

              {/* The last factor leads here even with a track still open. */}
              {!songsComplete && (
                <Text style={styles.warn}>Every track needs a score or a skip before you can submit.</Text>
              )}
              {error && <Text style={styles.error}>{error}</Text>}

              <Pressable
                style={[styles.submit, (!canSubmit || busy) && styles.submitOff]}
                onPress={startSubmit}
                disabled={!canSubmit || busy}
              >
                {submit.isPending ? (
                  <VinylSpinner color="#fff" />
                ) : (
                  <>
                    <Check size={16} color="#fff" />
                    <Text style={styles.submitText}>
                      {isEditing ? 'Update rating' : 'Submit rating'}
                    </Text>
                  </>
                )}
              </Pressable>

              <Pressable
                style={styles.backToTracks}
                onPress={() => setPhase(isEP ? 'tracks' : 'factors')}
              >
                <Text style={styles.backToTracksText}>Back</Text>
              </Pressable>
            </>
          )}

          {/* Bottom of the scroll, well past Submit and Save draft. Abandoning
              a rating is a real thing to want, but it shouldn't sit anywhere
              near the controls you're using to finish one. */}
          <Pressable
            style={styles.deleteRow}
            onPress={confirmDelete}
            disabled={deleting || busy}
            hitSlop={8}
            accessibilityLabel="Delete album from your library"
          >
            {deleting ? (
              <VinylSpinner size="small" color={DANGER} />
            ) : (
              <Trash2 size={14} color={DANGER} />
            )}
            <Text style={styles.deleteRowText}>Delete album</Text>
          </Pressable>
        </ScrollView>
        )}

        <TrackSheet
          visible={listOpen}
          songs={sortedSongs}
          scores={scores}
          skipped={skipped}
          reach={reach}
          current={phase === 'tracks' ? idx : -1}
          avg={runningAvg}
          onPick={jumpTo}
          onClose={() => setListOpen(false)}
          onDelete={() => { setListOpen(false); confirmDelete() }}
          deleting={deleting || busy}
        />
      </SafeAreaView>}
    </View>
  )
}

function TrackSheet({
  visible,
  songs,
  scores,
  skipped,
  reach,
  current,
  avg,
  onPick,
  onClose,
  onDelete,
  deleting,
}: {
  visible: boolean
  songs: Song[]
  scores: (number | null)[]
  skipped: Set<number>
  /** The screen's canJumpTo, so the sheet and the chips agree. */
  reach: (i: number, current: number) => boolean
  current: number
  /** The running average, here rather than on the track's screen (Jack's decision). */
  avg: number | null
  onPick: (i: number) => void
  onClose: () => void
  onDelete: () => void
  deleting: boolean
}) {
  const tc = useColors()
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.sheet}>
          <View style={styles.sheetHead}>
            <View>
              <Text style={styles.sheetTitle}>Tracks</Text>
              <Text style={styles.sheetAvg}>avg {avg != null ? avg.toFixed(2) : '—'}</Text>
            </View>
            <Pressable onPress={onClose} hitSlop={10}><X size={20} color={tc.inkTertiary} /></Pressable>
          </View>
          <ScrollView style={{ maxHeight: 380 }}>
            {songs.map((s, i) => {
              const v = scores[i]
              const isSkipped = skipped.has(i)
              const visited = v != null || isSkipped
              const open = reach(i, current)
              return (
                <Pressable
                  key={s.id}
                  style={[[styles.sheetRow, { borderColor: tc.border }], i === current && styles.sheetRowCurrent]}
                  onPress={() => open && onPick(i)}
                  disabled={!open}
                >
                  <Text style={styles.sheetNum}>{s.trackNumber}</Text>
                  <Text
                    style={[styles.sheetTrack, !visited && i !== current && styles.sheetTrackLocked]}
                    numberOfLines={1}
                  >
                    {s.title}
                  </Text>
                  {v != null ? (
                    <Text style={[styles.sheetScore, { color: scoreColor(v) }]} numberOfLines={1} maxFontSizeMultiplier={NUM_SCALE_CAP}>{v.toFixed(1)}</Text>
                  ) : isSkipped ? (
                    <Text style={styles.sheetMuted}>skipped</Text>
                  ) : i === current ? (
                    <Text style={styles.sheetCurrent}>now</Text>
                  ) : (
                    <Text style={styles.sheetMuted}>locked</Text>
                  )}
                </Pressable>
              )
            })}
          </ScrollView>
          {/* Abandoning a rating is a real thing to want, but not near the
              controls used to finish one. */}
          <Pressable
            style={styles.deleteRow}
            onPress={onDelete}
            disabled={deleting}
            hitSlop={8}
            accessibilityLabel="Delete album from your library"
          >
            <Trash2 size={14} color={DANGER} />
            <Text style={styles.deleteRowText}>Delete album</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  )
}

// A soft glow of the page colour behind small text, lifting it off the blurred
// cover wherever the cover runs dark or busy.
const HALO = { textShadowColor: pageAlpha(0.95), textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 8 }

/** A factor on the album step: its name and line, its value, and a slider of
 *  its own (no ticks or numbers, for room). The one the keypad types into has a
 *  stroke round its value that fades in and out; tapping a row or dragging its
 *  slider selects it. */
function FactorRow({ label, desc, value, on, onPick, onSlide }: {
  label: string; desc: string; value: number | null; on: boolean; onPick: () => void; onSlide: (v: number) => void
}) {
  const tc = useColors()
  const sc = useScoreColor()
  return (
    <Pressable onPress={onPick} accessibilityLabel={`${label}${value != null ? ` ${value.toFixed(1)}` : ''}`} style={styles.factorRow}>
      <View style={styles.factorHead}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.factorLabel} numberOfLines={1}>{label}</Text>
          <Text style={styles.factorDesc} numberOfLines={1}>{desc}</Text>
        </View>
        <View style={styles.factorValueBox}>
          {on && <Pulse color={value != null ? sc(value) : tc.ink} />}
          <Text style={[styles.factorValue, { color: value != null ? sc(value) : tc.inkMuted, opacity: value != null ? 1 : 0.5 }]}>
            {value != null ? value.toFixed(1) : '0.0'}
          </Text>
        </View>
      </View>
      <ScoreRamp value={value} onChange={onSlide} marks={false} />
    </Pressable>
  )
}

/** The current factor's stroke: fades in and out, held steady under Reduce Motion. */
function Pulse({ color }: { color: string }) {
  const reduce = useReduceMotion()
  const [o] = useState(() => new Animated.Value(1))
  useEffect(() => {
    if (reduce) { o.setValue(1); return }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(o, { toValue: 0.15, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(o, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]))
    loop.start()
    return () => loop.stop()
  }, [o, reduce])
  return <Animated.View pointerEvents="none" style={[styles.pulse, { borderColor: color, opacity: o }]} />
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  screen: { flex: 1, backgroundColor: 'transparent' },
  center: { alignItems: 'center', justifyContent: 'center' },

  notYoursTitle: { fontFamily: fonts.display, fontSize: 22, color: colors.ink, textAlign: 'center' },
  notYoursBody: {
    fontFamily: fonts.body,
    fontSize: 14,
    lineHeight: 21,
    color: colors.inkTertiary,
    textAlign: 'center',
    marginTop: spacing.sm,
    paddingHorizontal: spacing.xl,
  },
  notYoursBtn: {
    marginTop: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.greenSoft,
  },
  notYoursBtnText: { fontFamily: fonts.bodySemiBold, fontSize: 14, color: colors.green },

  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  topArt: { width: 38, height: 38, borderRadius: radii.sm },
  artFallback: { backgroundColor: colors.inset, alignItems: 'center', justifyContent: 'center' },
  artInitial: { fontFamily: fonts.display, fontSize: 18, color: colors.inkMuted },
  topAlbum: { fontFamily: fonts.bodyBold, fontSize: 15, color: colors.ink },
  topArtist: { fontFamily: fonts.bodyMedium, fontSize: 12.5, color: colors.ink, opacity: 0.78, marginTop: 1, ...HALO },

  progressRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, marginTop: 2 },
  progressTrack: { flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.inset, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: colors.green, borderRadius: 3 },
  progressText: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.inkTertiary },
  upNext: { fontFamily: fonts.bodyMedium, fontSize: 12.5, color: colors.inkTertiary, paddingHorizontal: spacing.lg, marginTop: 6 },

  content: { paddingHorizontal: spacing.lg, paddingBottom: 60 },

  trackBlock: { alignItems: 'center', paddingHorizontal: spacing.lg },
  listenRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.md },
  scoreBlock: { flex: 1, paddingHorizontal: spacing.sm, paddingBottom: spacing.xs },
  readoutRoom: { flex: 1, justifyContent: 'center' },
  bottom: { paddingHorizontal: spacing.md, paddingBottom: spacing.xs },
  actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm },
  iconBtn: { width: 48, height: 48, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  skipBtn: { flex: 1, height: 48, paddingHorizontal: 18, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  skipBtnText: { fontFamily: fonts.bodyBold, fontSize: 15, color: colors.inkSecondary },
  off: { opacity: 0.4 },

  trackEyebrow: {
    fontFamily: fonts.bodyBold,
    fontSize: 11,
    letterSpacing: 1.6,
    // inkMuted sat at ~2.5:1 on the app background — too faint for an 11px
    // label that carries the only positional context on the screen.
    color: colors.inkSecondary,
    textAlign: 'center',
    marginTop: spacing.xl,
  },
  trackTitle: { fontFamily: fonts.displayBlack, fontSize: 32, color: colors.ink, textAlign: 'center', marginTop: 6 },
  trackTitleLong: { fontSize: 24 },
  trackMeta: { fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.inkTertiary, textAlign: 'center', marginTop: 6 },



  reviewInput: {
    minHeight: 180, borderRadius: radii.md, backgroundColor: colors.inset,
    paddingHorizontal: spacing.md, paddingVertical: spacing.md, marginTop: spacing.lg,
    fontFamily: fonts.body, fontSize: 15, lineHeight: 22, color: colors.ink,
  },

  carryRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, marginTop: spacing.md,
  },
  carryArt: { width: 16, height: 16, borderRadius: 3 },
  carryText: { fontFamily: fonts.body, fontSize: 12, color: colors.inkSecondary, flexShrink: 1 },


  warn: { fontFamily: fonts.body, fontSize: 13, color: colors.danger, textAlign: 'center', marginTop: spacing.md },

  factorRows: { flex: 1, justifyContent: 'space-evenly', paddingHorizontal: spacing.sm },
  factorRow: { paddingHorizontal: spacing.sm, paddingTop: 6, paddingBottom: 4 },
  factorHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: 4 },
  factorLabel: { fontFamily: fonts.bodyBold, fontSize: 15, color: colors.ink },
  factorDesc: { fontFamily: fonts.bodyMedium, fontSize: 12, color: colors.ink, opacity: 0.7, marginTop: 1, ...HALO },
  factorValueBox: { paddingHorizontal: 8, paddingVertical: 1, minWidth: 64, alignItems: 'center' },
  factorValue: { fontFamily: fonts.display, fontSize: 28 },
  pulse: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderWidth: 1.5, borderRadius: 10 },

  previewBlock: { alignItems: 'center', marginTop: spacing.xl },
  previewScore: { fontFamily: fonts.display, fontSize: 52, lineHeight: 58 },
  previewLabel: { fontFamily: fonts.bodyBold, fontSize: 11, letterSpacing: 1.4, color: colors.inkMuted },

  error: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.danger, textAlign: 'center', marginTop: spacing.md },
  recalRoot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    backgroundColor: pageAlpha(0.96),
  },
  recalMessage: {
    marginTop: spacing.lg,
    fontFamily: fonts.bodySemiBold,
    fontSize: 17,
    color: colors.ink,
    textAlign: 'center',
  },
  submit: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: colors.green,
    borderRadius: radii.md,
    paddingVertical: 16,
    marginTop: spacing.lg,
  },
  submitOff: { backgroundColor: colors.inset },
  submitText: { fontFamily: fonts.bodySemiBold, fontSize: 16, color: '#fff' },
  backToTracks: { alignSelf: 'center', marginTop: spacing.lg },
  backToTracksText: { fontFamily: fonts.bodySemiBold, fontSize: 14, color: colors.inkTertiary },
  deleteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: spacing.xxl,
    paddingVertical: spacing.sm,
  },
  deleteRowText: { fontFamily: fonts.bodySemiBold, fontSize: 13, color: DANGER },

  backdrop: { flex: 1, backgroundColor: 'rgba(28,25,23,0.4)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.bg,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    paddingTop: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm },
  sheetTitle: { fontFamily: fonts.bodySemiBold, fontSize: 16, color: colors.ink },
  sheetAvg: { fontFamily: fonts.body, fontSize: 12.5, color: colors.inkTertiary, marginTop: 2 },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetRowCurrent: { backgroundColor: colors.greenSoft, borderRadius: radii.sm, paddingHorizontal: spacing.sm },
  sheetNum: { fontFamily: fonts.body, fontSize: 12, color: colors.inkMuted, width: 20 },
  sheetTrack: { flex: 1, fontFamily: fonts.bodyMedium, fontSize: 15, color: colors.ink },
  sheetTrackLocked: { color: colors.inkMuted },
  sheetScore: { fontFamily: fonts.bodyBold, fontSize: 15 },
  sheetMuted: { fontFamily: fonts.body, fontSize: 12, color: colors.inkMuted },
  sheetCurrent: { fontFamily: fonts.bodySemiBold, fontSize: 12, color: colors.green },
})
