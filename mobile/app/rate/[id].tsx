// Rating flow — one song at a time. Each track gets its own screen: title,
// runtime, a typed score, and Next / Skip. A list button opens every track
// you've already scored so you can jump back and change one. After the last
// track the four album factors are rated (skipped for EPs), then submitting
// writes everything. A first pass ends in the reveal (components/RatingReveal):
// the score counting up and where it lands, while it settles, then the cover
// flies into the record's discussion. An edit, or a single, ends in the share
// card as before.
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Animated,
  Dimensions,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import VinylSpinner from '../../components/VinylSpinner'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Image } from 'expo-image'
import * as haptics from '../../lib/haptics'
import { ArrowLeft, ArrowRight, Check, ListMusic, Trash2, X } from 'lucide-react-native'
import {
  fetchAlbum,
  fetchAlbums,
  batchRateSongs,
  publishThoughts,
  updateAlbum,
  fetchFactorStats,
  fetchFactorWeights,
  setTopSong,
  fetchRatingReveal,
  fetchPeopleSheet,
  logSheetEvent,
  addFriend,
  recommendAlbum,
} from '../../lib/api'
import {
  computeAlbumScore,
  BANG_THRESHOLD,
  SKIP_THRESHOLD,
  EP_MAX_TRACKS,
  SINGLE_MAX_TRACKS,
  isUnreleased,
  tiedTopSongs,
  libraryPercentileLabel,
  type Album,
  type Song,
} from '@pressd/shared/types'
import { seedDrafts, firstOpenIndex, canJumpTo, nextTrackIndex } from '@pressd/shared/rating'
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
import { colors, fonts, radii, spacing, NUM_SCALE_CAP, useColors, pageAlpha, scoreColor } from '../../theme/tokens'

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

// How far a horizontal drag has to travel before it counts as moving a track.
// Generous, because the gesture shares a screen with a vertical scroll and a
// text field, and an accidental advance costs a track you meant to sit with.
const SWIPE_MIN = 64
const SCREEN_W = Dimensions.get('window').width

function parseScore(text: string): number | null {
  if (!text.trim()) return null
  const n = Number.parseFloat(text)
  if (!Number.isFinite(n)) return null
  return Math.max(0, Math.min(10, n))
}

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
  // Already-rated albums, for the "on pace for a top-N album" read-out. Shared
  // cache with Profile/Social, so this is usually free.
  const { data: ratedAlbums = [] } = useQuery({
    queryKey: ['albums', 'rated', userId],
    queryFn: () => fetchAlbums({ status: 'rated', userId }),
    enabled: userId > 0,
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

  const ratedIdx = scores.map((s, i) => (s !== null || skipped.has(i) ? i : -1)).filter((i) => i >= 0)
  const withScores = scores.filter((s): s is number => s !== null)
  const runningAvg = withScores.length ? withScores.reduce((a, b) => a + b, 0) / withScores.length : null
  const bangs = withScores.filter((s) => s >= BANG_THRESHOLD).length
  const skips = withScores.filter((s) => s < SKIP_THRESHOLD).length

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

  // Where this album would land in the library if it finished at the running
  // avg, as a percentile. Needs a library of ten for the number to mean much.
  const pace = useMemo(() => {
    if (runningAvg == null || ratedAlbums.length < 10) return null
    const others = ratedAlbums.filter((a) => a.id !== albumId && a.score != null).map((a) => a.score!)
    return libraryPercentileLabel(runningAvg, others)
  }, [runningAvg, ratedAlbums, albumId])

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

  // Passes over carried tracks, so a run of them doesn't need a Next each.
  const nextIdx = nextTrackIndex(idx, sortedSongs.length, carried)

  function advance() {
    haptics.selection()
    if (nextIdx !== -1) setIdx(nextIdx)
    else setPhase('factors')
  }

  function onNext() {
    if (parseScore(drafts[idx] ?? '') === null) return
    advance()
  }

  // ── Swipe between tracks ───────────────────────────────────────────────────
  // The responder is built once and would otherwise close over the first
  // render's state, so what it needs lives in `swipe` — a plain object with a
  // stable identity that every render writes into, which the handlers read at
  // gesture time rather than at build time.
  //
  // Lazy useState rather than useRef for all three: they are created once
  // either way, and reading a ref's .current during render is exactly what
  // ScoreScale further down is already flagged for.
  const [slideX] = useState(() => new Animated.Value(0))
  const [swipe] = useState(() => ({
    canFwd: false, canBack: false, fwd: () => {}, back: () => {},
  }))
  Object.assign(swipe, {
    // Forward is the same gate the Next button uses: the track needs a score.
    // Songs unlock in order, so there is nothing to swipe ahead to.
    canFwd: parseScore(drafts[idx] ?? '') !== null,
    canBack: idx > 0,
    fwd: onNext,
    back: () => setIdx(idx - 1),
  })

  const [pan] = useState(() =>
    PanResponder.create({
      // Claim horizontal drags only, so the vertical scroll underneath keeps
      // working and a mostly-vertical flick never counts as a swipe.
      onMoveShouldSetPanResponder: (_e, g) =>
        Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
      onPanResponderMove: (_e, g) => {
        const { canFwd, canBack } = swipe
        // A drag with nowhere to go still moves, but heavily damped: the end of
        // the record and an unscored track should feel like walls rather than
        // dead pixels.
        const blocked = (g.dx < 0 && !canFwd) || (g.dx > 0 && !canBack)
        slideX.setValue(blocked ? g.dx * 0.22 : g.dx)
      },
      onPanResponderRelease: (_e, g) => {
        const { canFwd, canBack, fwd, back } = swipe
        const leave = (dir: -1 | 1, act: () => void) => {
          Animated.timing(slideX, {
            toValue: dir * SCREEN_W,
            duration: 130,
            useNativeDriver: true,
          }).start(() => {
            act()
            // Re-enter from the far side, so the new track reads as having come
            // from the direction you swiped rather than appearing in place.
            slideX.setValue(-dir * SCREEN_W)
            Animated.spring(slideX, {
              toValue: 0, useNativeDriver: true, speed: 18, bounciness: 4,
            }).start()
          })
        }
        if (g.dx < -SWIPE_MIN && canFwd) return leave(-1, fwd)
        if (g.dx > SWIPE_MIN && canBack) return leave(1, back)
        Animated.spring(slideX, {
          toValue: 0, useNativeDriver: true, speed: 20, bounciness: 6,
        }).start()
      },
      onPanResponderTerminate: () => {
        Animated.spring(slideX, { toValue: 0, useNativeDriver: true, speed: 20 }).start()
      },
    }),
  )

  function onSkip() {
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
    setPhase('tracks')
    setIdx(i)
  }

  const persist = async (status: 'rated' | 'listening') => {
    if (!album) return
    await batchRateSongs(sortedSongs.map((song, i) => ({ id: song.id, score: scores[i] ?? null })), userId)
    await updateAlbum(album.id, {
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

  const submit = useMutation({
    onMutate: () => {
      const reveal = !isEditing && !isSong
      revealingRef.current = reveal
      if (reveal) setRevealing(true)
    },
    mutationFn: async () => {
      await persist('rated')
      // After the rating, never as part of it: a note is a consequence of
      // having rated the record, and a thread that refuses a post must not be
      // able to cost someone the rating they just spent an album on. One
      // request, because a client-side loop would lose writing outright if the
      // connection dropped halfway through.
      await publishThoughts(albumId, review.trim() || null).catch(() => {})
    },
    onSuccess: async () => {
      setError(null)
      haptics.success()
      queryClient.invalidateQueries({ queryKey: ['albums'] })
      queryClient.invalidateQueries({ queryKey: ['stats'] })
      queryClient.invalidateQueries({ queryKey: ['album', albumId] })
      const fresh = await fetchAlbum(albumId).catch(() => null)
      if (!fresh) {
        revealingRef.current = false
        setRevealing(false)
        closeFlow()
        return
      }
      // Ask about a tie first, since the share card and the reveal's count-up
      // both follow from the one favourite.
      if (tiedTopSongs(fresh).length > 1) setTiebreak(fresh)
      else if (revealingRef.current) loadReveal(fresh.score ?? null)
      else setShareAlbum(fresh)
    },
    onError: () => {
      revealingRef.current = false
      setRevealing(false)
      setError('Could not save your rating. Please try again.')
    },
  })

  const afterTiebreak = (a: Album) => {
    if (revealingRef.current) loadReveal(a.score ?? null)
    else setShareAlbum(a)
  }

  // Recording the pick shouldn't be able to cost someone their share card, so a
  // failure here falls through to it rather than stranding them on the dialog.
  const chooseTopSong = useMutation({
    mutationFn: (songId: number) => setTopSong(albumId, songId),
    // Carry the album we already hold rather than the one the request echoes
    // back. It has the songs the share card is built from, and this way the
    // card doesn't depend on the response shape of an endpoint it never reads
    // directly.
    onSuccess: (_updated, songId) => {
      if (tiebreak) afterTiebreak({ ...tiebreak, topSongId: songId })
    },
    // A failed write shouldn't cost them the card, and shouldn't claim a pick
    // that never landed either.
    onError: () => { if (tiebreak) afterTiebreak(tiebreak) },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['album', albumId] })
      queryClient.invalidateQueries({ queryKey: ['reviews'] })
      setTiebreak(null)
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
        busy={chooseTopSong.isPending}
        onPick={(songId) => chooseTopSong.mutate(songId)}
        onSkip={() => {
          afterTiebreak(tiebreak)
          setTiebreak(null)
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
  const done = ratedIdx.length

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
      <AlbumBackdrop albumArtUrl={album.albumArtUrl} album={album.albumName} artist={album.artist} subtle />
      <SafeAreaView style={styles.screen} edges={['top']}>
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
            <Text style={styles.topArtist} numberOfLines={1}>{album.artist}</Text>
          </View>
          <Pressable onPress={() => saveDraft.mutate()} disabled={busy} hitSlop={10}>
            <Text style={styles.saveDraft}>{saveDraft.isPending ? 'Saving…' : 'Save draft'}</Text>
          </Pressable>
        </View>

        {/* Progress */}
        <View style={styles.progressRow}>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${(done / Math.max(1, sortedSongs.length)) * 100}%` }]} />
          </View>
          <Text style={styles.progressText}>{done} / {sortedSongs.length}</Text>
        </View>

        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {phase === 'tracks' && song ? (
            <Animated.View
              {...pan.panHandlers}
              style={{ transform: [{ translateX: slideX }] }}
            >
              <Text style={styles.trackEyebrow}>TRACK {song.trackNumber ?? idx + 1}</Text>
              <Text style={styles.trackTitle}>{song.title}</Text>
              {runtime(song.durationMs) && <Text style={styles.trackMeta}>{runtime(song.durationMs)}</Text>}

              <ScoreField
                value={drafts[idx] ?? ''}
                onChange={(t) => setDraftAt(idx, t)}
                label={skipped.has(idx) ? 'SKIPPED' : 'YOUR SCORE'}
                autoFocus
              />
              <ScoreScale value={scores[idx]} />

              {/* Where a prefilled score came from. Gone once edited. */}
              {carried.has(idx) && song.carriedFromAlbumName ? (
                <View style={styles.carryRow}>
                  {song.carriedFromAlbumArtUrl ? (
                    <CoverImage url={song.carriedFromAlbumArtUrl} displayPx={16} style={styles.carryArt} />
                  ) : null}
                  <Text style={styles.carryText} numberOfLines={1}>from {song.carriedFromAlbumName}</Text>
                </View>
              ) : null}

              <View style={styles.actions}>
                <Pressable style={[styles.listBtn, { borderColor: tc.border }]} onPress={() => setListOpen(true)} accessibilityLabel="Jump to a track">
                  <ListMusic size={20} color={tc.inkSecondary} />
                </Pressable>
                <Pressable
                  style={({ pressed }) => [
                    styles.nextBtn,
                    parseScore(drafts[idx] ?? '') === null && styles.nextBtnOff,
                    pressed && { opacity: 0.9 },
                  ]}
                  onPress={onNext}
                  disabled={parseScore(drafts[idx] ?? '') === null}
                >
                  <Text style={styles.nextBtnText}>
                    {nextIdx !== -1 ? 'Next track' : isEP ? 'Finish' : 'Rate the album'}
                  </Text>
                  <ArrowRight size={16} color="#fff" />
                </Pressable>
                <Pressable style={[styles.skipBtn, { borderColor: tc.border }]} onPress={onSkip}>
                  <Text style={styles.skipBtnText}>Skip</Text>
                </Pressable>
              </View>

              {/* Running average */}
              <View style={styles.runCard}>
                <View style={styles.runTop}>
                  <View>
                    <Text style={styles.runLabel}>RUNNING AVG</Text>
                    <Text style={styles.runValue} numberOfLines={1} maxFontSizeMultiplier={NUM_SCALE_CAP}>{runningAvg != null ? runningAvg.toFixed(2) : '—'}</Text>
                  </View>
                  <View style={styles.runNotes}>
                    <Text style={styles.runNote}>{bangs} bang{bangs === 1 ? '' : 's'} · {skips} skip{skips === 1 ? '' : 's'}</Text>
                    {album.predictedScore != null && (
                      <Text style={styles.runNote}>predicted was {album.predictedScore.toFixed(2)}</Text>
                    )}
                    {pace != null && <Text style={styles.runNote}>on pace for the {pace}</Text>}
                  </View>
                </View>
                <View style={styles.chipRow}>
                  {sortedSongs.map((s, i) => {
                    const v = scores[i]
                    const open = reach(i, idx)
                    return (
                      <Pressable
                        key={s.id}
                        onPress={() => open && jumpTo(i)}
                        disabled={!open}
                        // Vertical only, and half the 4px gap horizontally: a
                        // wider slop would overlap its neighbour and hand the
                        // tap to the wrong track.
                        hitSlop={{ top: 14, bottom: 14, left: 2, right: 2 }}
                        accessibilityRole="button"
                        accessibilityState={{ disabled: !open, selected: i === idx }}
                        accessibilityLabel={
                          `Track ${s.trackNumber ?? i + 1}, ${s.title}` +
                          (v != null ? `, scored ${v.toFixed(1)}`
                            : skipped.has(i) ? ', skipped'
                            : i === idx ? ', rating now'
                            : ', locked')
                        }
                        style={({ pressed }) => [
                          styles.chip,
                          { backgroundColor: v != null ? scoreColor(v) : colors.inset },
                          i === idx && [styles.chipCurrent, { borderColor: tc.ink }],
                          pressed && open && styles.chipPressed,
                        ]}
                      />
                    )
                  })}
                </View>
                {/* The chips were previously decoration, so say once that they
                    are not — only when there is somewhere back to go. */}
                {sortedSongs.some((_, i) => i !== idx && reach(i, idx)) && (
                  <Text style={styles.chipHint}>Tap a track to go back</Text>
                )}
              </View>

              {/* Up next */}
              {idx < sortedSongs.length - 1 && (
                <>
                  <Text style={styles.sectionLabel}>UP NEXT</Text>
                  {sortedSongs.slice(idx + 1, idx + 4).map((s) => (
                    <View key={s.id} style={[styles.upRow, { borderColor: tc.border }]}>
                      <Text style={styles.upNum}>{s.trackNumber}</Text>
                      <Text style={styles.upTitle} numberOfLines={1}>{s.title}</Text>
                      <Text style={styles.upLocked}>locked</Text>
                    </View>
                  ))}
                </>
              )}
            </Animated.View>
          ) : phase === 'factors' ? (
            /* Factors */
            <>
              <Text style={styles.trackEyebrow}>{isEP ? 'FINISH' : 'THE ALBUM'}</Text>
              <Text style={styles.trackTitle}>{album.albumName}</Text>
              <Text style={styles.trackMeta}>
                {withScores.length} track{withScores.length === 1 ? '' : 's'} scored · avg{' '}
                {runningAvg != null ? runningAvg.toFixed(2) : '—'}
              </Text>

              {!songsComplete && (
                <Text style={styles.warn}>Every track needs a score or a skip before you can submit.</Text>
              )}

              {/* An EP scores as its song mean and never reads these, so it
                  gets the finish screen without them rather than four inputs
                  that change nothing. */}
              {!isEP && FACTORS.map(({ key, label, desc }) => (
                <View key={key} style={[styles.factorRow, { borderColor: tc.border }]}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.factorLabel}>{label}</Text>
                    <Text style={styles.factorDesc}>{desc}</Text>
                  </View>
                  <TextInput
                    style={[styles.factorInput, { borderColor: tc.border }]}
                    value={factorText[key]}
                    onChangeText={(t) => setFactorText((prev) => ({ ...prev, [key]: cleanScoreText(t) }))}
                    keyboardType="decimal-pad"
                    placeholder="—"
                    placeholderTextColor={tc.inkMuted}
                    maxLength={4}
                  />
                </View>
              ))}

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

              <Pressable style={styles.backToTracks} onPress={() => { setPhase('tracks'); setIdx(0) }}>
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

              {error && <Text style={styles.error}>{error}</Text>}

              <Pressable
                style={[styles.submit, busy && styles.submitOff]}
                onPress={() => submit.mutate()}
                disabled={busy}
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

        <TrackSheet
          visible={listOpen}
          songs={sortedSongs}
          scores={scores}
          skipped={skipped}
          reach={reach}
          current={phase === 'tracks' ? idx : -1}
          onPick={jumpTo}
          onClose={() => setListOpen(false)}
        />
      </SafeAreaView>
    </View>
  )
}

/** The big typed score. The number itself is the input. */
function ScoreField({
  value,
  onChange,
  label,
  autoFocus,
}: {
  value: string
  onChange: (t: string) => void
  label: string
  autoFocus?: boolean
}) {
  const tc = useColors()
  const n = parseScore(value)
  return (
    <View style={styles.scoreWrap}>
      <TextInput
        style={[styles.scoreInput, { color: n != null ? scoreColor(n) : colors.inkMuted }]}
        value={value}
        onChangeText={onChange}
        keyboardType="decimal-pad"
        placeholder="—"
        placeholderTextColor={tc.inkMuted}
        maxLength={4}
        autoFocus={autoFocus}
        selectTextOnFocus
        textAlign="center"
      />
      <Text style={styles.scoreLabel}>{label}</Text>
    </View>
  )
}

/** Where the score you're typing lands on the 0–10 ramp.
 *
 *  The dot is driven off a measured track width rather than a percentage
 *  string: percentages can't be animated on the native thread, and this runs on
 *  every keystroke. It springs rather than snapping so a digit typed or deleted
 *  reads as the same dot moving, not a new one appearing somewhere else.
 *
 *  The SKIP / BANG captions that used to sit under here are gone. They were in
 *  a space-between row with 0 and 10, which spread all four evenly — so 6.5 and
 *  8.0 were drawn at a third and two thirds of the track, nowhere near where
 *  those scores actually fall. A caption that lies about its own position is
 *  worse than no caption; the ramp's colour already says where the bands are. */
function ScoreScale({ value }: { value: number | null }) {
  const tc = useColors()
  const [trackW, setTrackW] = useState(0)
  const x = useRef(new Animated.Value(0)).current
  const opacity = useRef(new Animated.Value(0)).current

  const clamped = value != null ? Math.max(0, Math.min(10, value)) : null
  const target = clamped != null && trackW > 0 ? (clamped / 10) * trackW : 0

  // The dot appears at its value rather than sliding in from zero the first
  // time; every move after that animates.
  const placed = useRef(false)

  useEffect(() => {
    if (trackW === 0) return
    if (clamped == null) {
      Animated.timing(opacity, { toValue: 0, duration: 120, useNativeDriver: true }).start()
      placed.current = false
      return
    }
    if (placed.current) {
      Animated.spring(x, { toValue: target, useNativeDriver: true, friction: 9, tension: 90 }).start()
    } else {
      x.setValue(target)
      placed.current = true
    }
    Animated.timing(opacity, { toValue: 1, duration: 140, useNativeDriver: true }).start()
  }, [clamped, target, trackW, x, opacity])

  return (
    <View style={styles.scaleWrap}>
      <View style={styles.scaleTrack} onLayout={(e) => setTrackW(e.nativeEvent.layout.width)}>
        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => (
          <View key={i} style={{ flex: 1, backgroundColor: scoreColor(i + 0.5) }} />
        ))}
      </View>
      <Animated.View
        pointerEvents="none"
        style={[[styles.scaleMarker, { borderColor: tc.green }], { opacity, transform: [{ translateX: x }] }]}
      />
      <View style={styles.scaleLabels}>
        <Text style={styles.scaleLabel}>0</Text>
        <Text style={styles.scaleLabel}>10</Text>
      </View>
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
  onPick,
  onClose,
}: {
  visible: boolean
  songs: Song[]
  scores: (number | null)[]
  skipped: Set<number>
  /** The screen's canJumpTo, so the sheet and the chips agree. */
  reach: (i: number, current: number) => boolean
  current: number
  onPick: (i: number) => void
  onClose: () => void
}) {
  const tc = useColors()
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.sheet}>
          <View style={styles.sheetHead}>
            <Text style={styles.sheetTitle}>Tracks</Text>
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
        </Pressable>
      </Pressable>
    </Modal>
  )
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
  topArtist: { fontFamily: fonts.body, fontSize: 12.5, color: colors.inkTertiary, marginTop: 1 },
  saveDraft: { fontFamily: fonts.bodySemiBold, fontSize: 14, color: colors.green },

  progressRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, marginTop: 2 },
  progressTrack: { flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.inset, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: colors.green, borderRadius: 3 },
  progressText: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.inkTertiary },

  content: { paddingHorizontal: spacing.lg, paddingBottom: 60 },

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
  trackMeta: { fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.inkTertiary, textAlign: 'center', marginTop: 6 },

  scoreWrap: { alignItems: 'center', marginTop: spacing.xl },
  scoreInput: {
    fontFamily: fonts.display,
    fontSize: 72,
    lineHeight: 82,
    minWidth: 180,
    padding: 0,
  },
  scoreLabel: { fontFamily: fonts.bodyBold, fontSize: 11, letterSpacing: 1.6, color: colors.inkMuted, marginTop: -2 },

  scaleWrap: { marginTop: spacing.lg },
  scaleTrack: { flexDirection: 'row', height: 6, borderRadius: 3, overflow: 'hidden' },
  scaleMarker: {
    position: 'absolute',
    top: -5,
    // Anchored at the track's origin; translateX carries it. The negative
    // margin centres the dot on its value rather than hanging it to the right.
    left: 0,
    marginLeft: -8,
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: '#fff',
    borderWidth: 2.5,
  },
  scaleLabels: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 },
  scaleLabel: { fontFamily: fonts.bodyMedium, fontSize: 10, color: colors.inkMuted },

  reviewInput: {
    minHeight: 180, borderRadius: radii.md, backgroundColor: colors.inset,
    paddingHorizontal: spacing.md, paddingVertical: spacing.md, marginTop: spacing.lg,
    fontFamily: fonts.body, fontSize: 15, lineHeight: 22, color: colors.ink,
  },
  actions: { flexDirection: 'row', alignItems: 'stretch', gap: spacing.sm, marginTop: spacing.xl },
  nextBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.green,
    borderRadius: radii.md,
    paddingVertical: 16,
  },
  nextBtnOff: { backgroundColor: colors.inkMuted },
  nextBtnText: { fontFamily: fonts.bodySemiBold, fontSize: 16, color: '#fff' },
  skipBtn: {
    justifyContent: 'center',
    paddingHorizontal: 22,
    backgroundColor: colors.raised,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  skipBtnText: { fontFamily: fonts.bodySemiBold, fontSize: 15, color: colors.inkSecondary },
  listBtn: {
    justifyContent: 'center',
    alignItems: 'center',
    width: 52,
    backgroundColor: colors.raised,
    borderRadius: radii.md,
    borderWidth: 1,
  },

  runCard: {
    backgroundColor: 'rgba(45,106,79,0.07)',
    borderRadius: radii.lg,
    padding: spacing.lg,
    marginTop: spacing.xl,
  },
  runTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
  runLabel: { fontFamily: fonts.bodyBold, fontSize: 11, letterSpacing: 1.2, color: colors.green },
  runValue: { fontFamily: fonts.display, fontSize: 34, color: colors.green, marginTop: 2 },
  runNotes: { alignItems: 'flex-end', gap: 2 },
  runNote: { fontFamily: fonts.body, fontSize: 12.5, color: colors.inkSecondary },
  chipRow: { flexDirection: 'row', gap: 4, marginTop: spacing.md },
  chip: { flex: 1, height: 28, borderRadius: 5 },
  chipCurrent: { borderWidth: 2, },
  chipPressed: { opacity: 0.55 },
  carryRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 6, marginTop: spacing.md,
  },
  carryArt: { width: 16, height: 16, borderRadius: 3 },
  carryText: { fontFamily: fonts.body, fontSize: 12, color: colors.inkSecondary, flexShrink: 1 },
  chipHint: { fontFamily: fonts.body, fontSize: 11, color: colors.inkTertiary, marginTop: spacing.sm, textAlign: 'center' },

  sectionLabel: {
    fontFamily: fonts.labelBold,
    fontSize: 11,
    letterSpacing: 1.2,
    color: colors.inkMuted,
    marginTop: spacing.xl,
    marginBottom: spacing.xs,
  },
  upRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  upNum: { fontFamily: fonts.body, fontSize: 12, color: colors.inkMuted, width: 18 },
  upTitle: { flex: 1, fontFamily: fonts.bodyMedium, fontSize: 15, color: colors.inkTertiary },
  upLocked: { fontFamily: fonts.body, fontSize: 12, color: colors.inkMuted },

  warn: { fontFamily: fonts.body, fontSize: 13, color: colors.danger, textAlign: 'center', marginTop: spacing.md },

  factorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  factorLabel: { fontFamily: fonts.bodySemiBold, fontSize: 15, color: colors.ink },
  factorDesc: { fontFamily: fonts.body, fontSize: 12, color: colors.inkTertiary, marginTop: 2 },
  factorInput: {
    width: 72,
    textAlign: 'center',
    fontFamily: fonts.display,
    fontSize: 26,
    color: colors.ink,
    paddingVertical: 4,
    backgroundColor: colors.raised,
    borderRadius: radii.md,
    borderWidth: 1,
  },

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
