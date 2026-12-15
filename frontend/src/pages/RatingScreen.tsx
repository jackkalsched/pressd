// Rating flow — one song at a time, the way mobile's rate/[id].tsx does it.
// Each track gets the stage to itself: title, runtime, its 30-second clip and
// Spotify / Apple Music links, the score (typed on the keyboard or the keypad,
// or dragged on the slider), and the check that moves on (components/
// SongScorer.tsx). After the last track the four album factors share one
// screen (an EP gets a finish step), then an optional review, then submitting
// writes everything, asks about a tied top song if there is one, and surfaces
// the share card.
//
// This replaced a page that laid the whole tracklist out as a form. That form
// honoured the unlock rule by greying rows, but it still put the album's end in
// view from the first track — and the one-at-a-time constraint is the product
// (CLAUDE.md). The desktop adaptation is the rail: the tracklist mobile keeps
// behind a list button sits beside the stage. The running average is a line at
// the top of that list, never on the stage (Jack's decision, as on iPhone).
//
// Songs unlock in track order on the first pass only. Anything already scored
// or skipped can be revisited, and a rated album is editable anywhere.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Check, CloudUpload, ListMusic, Lock, Trash2, X } from 'lucide-react'
import {
  fetchAlbum, fetchAlbums, batchRateSongs, updateAlbum, fetchFactorStats, fetchFactorWeights,
  publishThoughts, setTopSong, deleteAlbum,
} from '../api'
import {
  computeAlbumScore, songScoreColor, tiedTopSongs, libraryPercentileLabel, EP_MAX_TRACKS, SINGLE_MAX_TRACKS, isUnreleased,
} from '../types'
import type { Song, Album } from '../types'
import ShareCardModal from '../components/ShareCard'
import { PEOPLE_SHEET_KEY } from '../lib/peopleSheet'
import TopSongTiebreak from '../components/TopSongTiebreak'
import { useUser } from '../context/UserContext'
import { useRecalibrationMessage } from '@pressd/shared/hooks/useRecalibration'
import CoverImg from '../components/CoverImg'
import { coverUrl } from '@pressd/shared/covers'
import { seedDrafts, firstOpenIndex, canJumpTo, nextTrackIndex, typeKey } from '@pressd/shared/rating'
import { CheckButton, Keypad, ListenButton, ScoreRamp, StreamLinks } from '../components/SongScorer'
import { stopClips } from '../lib/clips'
import VinylSpinner from '../components/VinylSpinner'
import { useTracklistFill } from '../lib/useTracklistFill'
import { localDay } from '../lib/upcoming'

const DANGER = 'var(--c-b91c1c)'

/**
 * Covers the screen while a submitted rating settles.
 *
 * Mounted only for the duration of the wait, so the message sequence restarts
 * cleanly each submit. Not dismissible: the album is mid-recompute and there is
 * nothing useful to go back to until it lands.
 */
function RecalibratingOverlay() {
  const message = useRecalibrationMessage()
  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center px-8 fade-in"
      style={{ background: 'color-mix(in srgb, var(--c-f9f8f6) 94%, transparent)', backdropFilter: 'blur(3px)' }}
      role="status"
      aria-live="polite"
    >
      <VinylSpinner size={96} className="mb-8" label="Recalibrating your score" />
      <p key={message} className="m-0 max-w-md text-center text-[17px] font-bold leading-snug text-(--c-1c1917) rise-in">
        {message}
      </p>
    </div>
  )
}

const FACTORS = [
  { key: 'theme', label: 'Theme / Cohesion', desc: 'Strength and cohesion of the central idea' },
  { key: 'replay', label: 'Replay Value', desc: 'How replayable the album is' },
  { key: 'production', label: 'Production', desc: 'Sound quality, mixing, sonic palette' },
  { key: 'distinctness', label: 'Distinctness', desc: 'Originality and genre-bending' },
] as const
type FactorKey = typeof FACTORS[number]['key']

// Past this many characters a title drops a size, so it stays off the score.
const LONG_TITLE = 17

// Long enough that typing "8.5" is one write rather than three, short enough
// that closing the tab mid-album has already saved. Same as mobile.
const AUTOSAVE_DELAY_MS = 1200

/** Text → score, tolerating partial input like "8." while typing. */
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
  const { id } = useParams()
  const albumId = Number(id)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { isViewingFriend, activeUser } = useUser()
  // Route is gated by <RequireUser>, so activeUser is always present here.
  const userId = activeUser?.id ?? 0

  useEffect(() => {
    if (isViewingFriend) navigate(-1)
  }, [isViewingFriend, navigate])

  const { data: album, isLoading } = useQuery({
    queryKey: ['album', albumId],
    queryFn: () => fetchAlbum(albumId),
  })
  // A copy with no songs — added from Upcoming before release — gets them here
  // once it's out, the same as on its album page.
  const { filling } = useTracklistFill(album, !!album && album.userId === userId)
  const { data: factorStats } = useQuery({
    queryKey: ['factor-stats'],
    queryFn: fetchFactorStats,
    staleTime: 5 * 60 * 1000,
  })
  // The user's own factor weights, so the projected score matches how the
  // server will score the album.
  const { data: factorWeights } = useQuery({
    queryKey: ['factor-weights', userId],
    queryFn: () => fetchFactorWeights(userId),
    enabled: userId > 0,
    staleTime: 5 * 60 * 1000,
  })
  // For "on pace for your top / bottom N%". Shared cache with the onboarding
  // gate and Stats, so this is usually free.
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
  // Which way the last move went, so the next track slides in from that side.
  const [dir, setDir] = useState<'next' | 'prev'>('next')
  const [phase, setPhase] = useState<'tracks' | 'factors' | 'review'>('tracks')
  const [factorText, setFactorText] = useState<Record<FactorKey, string>>({
    theme: '', replay: '', production: '', distinctness: '',
  })
  // The album factor the keyboard and keypad type into.
  const [fAt, setFAt] = useState(0)
  const [listOpen, setListOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [initialized, setInitialized] = useState(false)
  const [shareAlbum, setShareAlbum] = useState<Album | null>(null)
  // Held between submitting and the share card: the album whose top score two
  // or more tracks reached, waiting on the user to say which one counts.
  const [tiebreak, setTiebreak] = useState<Album | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Seed once the album arrives, carried scores included, and resume at the
  // first track that genuinely needs a score. The rules are shared with mobile
  // (shared/src/rating.ts). Not before there are songs: a songless copy seeds
  // once useTracklistFill brings them.
  if (album && !initialized && album.songs.length > 0) {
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
        ? runningAvg !== null ? Math.round(runningAvg * 100) / 100 : null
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

  function goTo(i: number) {
    setDir(i < idx || phase !== 'tracks' ? 'prev' : 'next')
    setListOpen(false)
    setPhase('tracks')
    setIdx(i)
  }

  // Passes over carried tracks, so a run of them doesn't need a Next each.
  const nextIdx = nextTrackIndex(idx, sortedSongs.length, carried)

  function advance() {
    stopClips()
    setDir('next')
    if (nextIdx !== -1) setIdx(nextIdx)
    else setPhase('factors')
  }

  function onNext() {
    if (parseScore(drafts[idx] ?? '') === null) return
    advance()
  }

  // One key on the current score, from the keyboard or the keypad: a digit
  // that can't extend it starts a new one (typeKey, shared with mobile).
  function keyTrack(k: string) {
    setDraftAt(idx, typeKey(drafts[idx] ?? '', k))
  }
  function setFactor(i: number, text: string) {
    setFactorText((prev) => ({ ...prev, [FACTORS[i].key]: cleanScoreText(text) }))
  }
  const keyFactor = (k: string) => setFactor(fAt, typeKey(factorText[FACTORS[fAt].key], k))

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
  // people sheet (backend/routers/overlap.py); Layout's host asks again once
  // the album page mounts it, so the sheet opens over the album, never here.
  function closeFlow() {
    queryClient.invalidateQueries({ queryKey: PEOPLE_SHEET_KEY })
    navigate(`/album/${albumId}`, { replace: true })
  }

  const submit = useMutation({
    mutationFn: async () => {
      await persist('rated')
      // After the rating, never as part of it: a review is a consequence of
      // having rated the record, and a thread that refuses a post must not be
      // able to cost someone the rating they just spent an album on.
      await publishThoughts(albumId, review.trim() || null).catch(() => {})
    },
    onSuccess: async () => {
      setError(null)
      queryClient.invalidateQueries({ queryKey: ['albums'] })
      queryClient.invalidateQueries({ queryKey: ['stats'] })
      queryClient.invalidateQueries({ queryKey: ['album', albumId] })
      queryClient.invalidateQueries({ queryKey: ['thread'] })
      const fresh = await fetchAlbum(albumId).catch(() => null)
      if (!fresh) {
        closeFlow()
        return
      }
      // Ask about a tie before the share card, since the card is one of the
      // things that has to name a single favourite.
      if (tiedTopSongs(fresh).length > 1) setTiebreak(fresh)
      else setShareAlbum(fresh)
    },
    onError: () => setError('Could not save your rating. Please try again.'),
  })

  // Recording the pick shouldn't be able to cost someone their share card, so
  // a failure falls through to it rather than stranding them on the dialog.
  const chooseTopSong = useMutation({
    mutationFn: (songId: number) => setTopSong(albumId, songId),
    onSuccess: (_updated, songId) => {
      setShareAlbum(tiebreak ? { ...tiebreak, topSongId: songId } : null)
    },
    onError: () => setShareAlbum(tiebreak),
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
      navigate(-1)
    },
    onError: () => setError('Could not save. Please try again.'),
  })

  const remove = useMutation({
    mutationFn: () => deleteAlbum(albumId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['albums'] })
      queryClient.invalidateQueries({ queryKey: ['stats'] })
      navigate('/library', { replace: true })
    },
    onError: () => setError('Could not delete this album. Please try again.'),
  })

  // ── Autosave ──────────────────────────────────────────────────────────────
  // Writes exactly what Save draft writes, after a pause in typing, so closing
  // the tab mid-album costs nothing: scores live on the songs, and seeding reads
  // them back and resumes at the first unscored track.
  const lastSavedRef = useRef<string | null>(null)
  const autosaving = useRef(false)
  // Where you are sitting (idx, phase) is left out deliberately: it is derived
  // on the way back in, and including it would write on every Next.
  const snapshot = useMemo(
    () => JSON.stringify({ drafts, factorText, skipped: [...skipped].sort() }),
    [drafts, factorText, skipped],
  )

  useEffect(() => {
    if (!album || !initialized) return
    if (album.userId !== userId) return // not yours to write
    // Submitting owns the record from here; an autosave landing after it would
    // put `listening` back on an album that just finished being rated.
    if (submit.isPending || saveDraft.isPending || submit.isSuccess || remove.isPending) return
    if (tiebreak || shareAlbum) return
    // The first pass after seeding sets the baseline, so opening a part-rated
    // album doesn't immediately write back what it just read.
    if (lastSavedRef.current === null) {
      lastSavedRef.current = snapshot
      return
    }
    if (snapshot === lastSavedRef.current) return

    const t = setTimeout(async () => {
      if (autosaving.current) return
      autosaving.current = true
      const attempted = snapshot
      try {
        await persist(isEditing ? 'rated' : 'listening')
        lastSavedRef.current = attempted
        queryClient.invalidateQueries({ queryKey: ['albums'] })
      } catch {
        // Silent, and the baseline is left alone so the next edit retries.
        // Save draft still reports failure, which is where it matters.
      } finally {
        autosaving.current = false
      }
    }, AUTOSAVE_DELAY_MS)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, album, initialized, isEditing, submit.isPending, submit.isSuccess, saveDraft.isPending, remove.isPending, tiebreak, shareAlbum])

  // Typing anywhere on the page scores the track or factor on screen; Return
  // moves on. A field (the review) keeps its own keys.
  useEffect(() => {
    const typing = phase === 'tracks' || (phase === 'factors' && !isEP)
    if (!typing || listOpen || confirmDelete) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, [contenteditable="true"]') || e.metaKey || e.ctrlKey || e.altKey) return
      const k = /^[0-9.]$/.test(e.key) ? e.key : e.key === 'Backspace' ? 'del' : e.key === 'Enter' ? 'enter' : null
      if (!k) return
      e.preventDefault()
      if (phase === 'tracks') {
        if (k === 'enter') onNext()
        else keyTrack(k)
      } else if (k === 'enter') {
        if (fAt < FACTORS.length - 1) setFAt(fAt + 1)
        else if (canSubmit) setPhase('review')
      } else keyFactor(k)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Escape closes the tracklist sheet or the delete question.
  useEffect(() => {
    if (!listOpen && !confirmDelete) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setListOpen(false); setConfirmDelete(false) } }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [listOpen, confirmDelete])

  if (tiebreak) {
    const tied = tiedTopSongs(tiebreak)
    return (
      <div className="min-h-screen bg-(--c-f9f8f6)">
        <TopSongTiebreak
          songs={tied}
          score={tied[0]?.score ?? 0}
          busy={chooseTopSong.isPending}
          onPick={(songId) => chooseTopSong.mutate(songId)}
          onSkip={() => {
            setShareAlbum(tiebreak)
            setTiebreak(null)
          }}
        />
      </div>
    )
  }

  if (shareAlbum) {
    return (
      <ShareCardModal
        album={shareAlbum}
        onClose={closeFlow}
      />
    )
  }

  if (isLoading || !album) {
    return (
      <div className="min-h-screen bg-(--c-f9f8f6) flex items-center justify-center text-(--c-aaa) gap-2">
        <VinylSpinner size={44} /> Loading album…
      </div>
    )
  }

  // Someone else's copy is not yours to score. The server refuses every write
  // anyway, so fail at the door rather than after a whole album of scoring.
  if (album.userId !== userId) {
    return (
      <div className="min-h-screen bg-(--c-f9f8f6) flex flex-col items-center justify-center text-center px-6">
        <p className="font-title text-2xl font-bold text-(--c-1c1917) m-0">This isn&rsquo;t your rating</p>
        <p className="text-sm text-(--c-78716c) mt-2 max-w-sm leading-relaxed">
          You can read {album.albumName} on its album page, but only its owner can score it.
        </p>
        <button
          onClick={() => navigate(-1)}
          className="mt-5 px-5 py-2 rounded-full bg-(--c-2d6a4f)/10 text-(--c-2d6a4f) text-sm font-semibold hover:bg-(--c-2d6a4f)/15"
        >
          Go back
        </button>
      </div>
    )
  }

  // Nothing to score before the record is out, whatever songs it has so far
  // (often only the singles), nor without a tracklist. Songs arrive by merge
  // when it's opened (useTracklistFill) and from the daily worker.
  const out = isUnreleased(album.releaseDate)
  if (out || album.songs.length === 0) {
    if (!out && filling) {
      return (
        <div className="min-h-screen bg-(--c-f9f8f6) flex items-center justify-center">
          <VinylSpinner size={64} />
        </div>
      )
    }
    return (
      <div className="min-h-screen bg-(--c-f9f8f6) flex flex-col items-center justify-center text-center px-6">
        <p className="font-title text-2xl font-bold text-(--c-1c1917) m-0">{out ? 'Not out yet' : 'No tracklist yet'}</p>
        <p className="text-sm text-(--c-78716c) mt-2 max-w-sm leading-relaxed">
          {out
            ? `${album.albumName} comes out ${localDay(album.releaseDate!).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}. It's on your To Listen, ready to rate once it's out.`
            : `Pressd couldn't find the songs on ${album.albumName} yet. Try again once the catalogs list it.`}
        </p>
        <button
          onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate(`/album/${album.id}`))}
          className="mt-5 px-5 py-2 rounded-full bg-(--c-2d6a4f)/10 text-(--c-2d6a4f) text-sm font-semibold hover:bg-(--c-2d6a4f)/15"
        >
          Go back
        </button>
      </div>
    )
  }

  const busy = submit.isPending || saveDraft.isPending || remove.isPending
  const song = sortedSongs[idx]
  const currentScore = parseScore(drafts[idx] ?? '')

  // ── Pieces shared by the stage (narrow) and the rail (wide) ────────────────

  const upNext = nextIdx === -1 ? 'the album' : sortedSongs[nextIdx]?.title
  const trackPos = phase === 'tracks' ? idx + 1 : sortedSongs.length

  // Where the album would land in the library at the running average. Needs
  // a library of ten for the number to mean much.
  const others = ratedAlbums.filter((a) => a.id !== albumId && a.score != null).map((a) => a.score!)
  const pace = runningAvg != null && others.length >= 10 ? libraryPercentileLabel(runningAvg, others) : null

  // The tally under the tracklist, like a receipt's total: the running
  // average and where it would land in the library.
  const tally = (
    <div className="flex items-baseline justify-between gap-3 border-t border-(--c-e2dbd0) pt-2.5 text-[13px] text-(--c-8a7f72)">
      <span>
        Average{' '}
        <span className="font-display text-[15px] font-bold tabular-nums" style={{ color: runningAvg != null ? songScoreColor(runningAvg) : undefined }}>
          {runningAvg != null ? runningAvg.toFixed(2) : '—'}
        </span>
      </span>
      {pace && <span>on pace for your {pace}</span>}
    </div>
  )

  const trackList = (
    <>
    <ol className="m-0 p-0 list-none">
      {sortedSongs.map((s, i) => {
        const v = scores[i]
        const isSkipped = skipped.has(i)
        const current = phase === 'tracks' && i === idx
        const open = reach(i, phase === 'tracks' ? idx : -1)
        return (
          <li key={s.id}>
            <button
              onClick={() => open && goTo(i)}
              disabled={!open}
              className={`w-full grid grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-3 px-2.5 py-2 rounded-lg text-left transition-colors ${
                current ? 'bg-(--c-2d6a4f)/10' : open ? 'hover:bg-(--c-f2f0ec)' : ''
              }`}
            >
              <span className="text-[11.5px] text-(--c-b5aa9c) tabular-nums text-right">{s.trackNumber ?? i + 1}</span>
              <span className={`text-[13.5px] truncate ${current ? 'font-semibold text-(--c-1c1917)' : v != null ? 'text-(--c-44403c)' : 'text-(--c-b5aa9c)'}`}>
                {s.title}
              </span>
              {v != null ? (
                <span key={v} className="pop font-display text-[14px] font-bold tabular-nums" style={{ color: songScoreColor(v) }}>
                  {v.toFixed(1)}
                </span>
              ) : isSkipped ? (
                <span className="text-[11px] text-(--c-b5aa9c)">skipped</span>
              ) : current ? (
                <span className="text-[11px] font-semibold text-(--c-2d6a4f)">now</span>
              ) : (
                <Lock size={11} className="text-(--c-cfc6b8)" />
              )}
            </button>
          </li>
        )
      })}
    </ol>
    </>
  )

  return (
    <div className="relative min-h-screen bg-(--c-f9f8f6) overflow-x-hidden">
      {submit.isPending && !isSong && <RecalibratingOverlay />}

      {/* The record's colour, faintly, behind the top of the page — the web
          version of mobile's subtle AlbumBackdrop. */}
      {album.albumArtUrl && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-[520px] opacity-[0.34] fade-in"
          style={{
            // Blurred 70px: a small image is all it needs.
            backgroundImage: `url(${coverUrl(album.albumArtUrl, 120)})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            filter: 'blur(70px) saturate(1.3)',
            maskImage: 'linear-gradient(to bottom, black, transparent)',
            WebkitMaskImage: 'linear-gradient(to bottom, black, transparent)',
          }}
        />
      )}

      <div className="relative mx-auto w-full max-w-[1400px] px-4 md:px-10 pb-20">
        {/* ── Top bar ───────────────────────────────────────────────── */}
        <div className="flex items-center gap-3 pt-5 pb-4">
          <button
            onClick={() => navigate(-1)}
            aria-label="Back"
            className="w-9 h-9 rounded-full flex items-center justify-center text-(--c-57534e) hover:bg-black/5"
          >
            <ArrowLeft size={18} />
          </button>
          {album.albumArtUrl ? (
            <CoverImg url={album.albumArtUrl} displayPx={40} alt="" className="w-10 h-10 rounded-lg object-cover shrink-0 lg:hidden" />
          ) : null}
          <div className="min-w-0 flex-1 lg:hidden">
            <p className="m-0 text-[14.5px] font-semibold text-(--c-1c1917) truncate">{album.albumName}</p>
            <p className="m-0 text-[12.5px] text-(--c-8a7f72) truncate">{album.artist}</p>
          </div>
          <div className="flex-1 hidden lg:block" />
          <button
            onClick={() => setConfirmDelete(true)}
            disabled={busy}
            aria-label="Delete album"
            title="Delete album"
            className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-(--c-b91c1c)/8 disabled:opacity-40"
            style={{ color: DANGER }}
          >
            {remove.isPending ? <VinylSpinner size={18} /> : <Trash2 size={20} />}
          </button>
          <button
            onClick={() => { setError(null); saveDraft.mutate() }}
            disabled={busy}
            aria-label="Save draft"
            title="Save draft"
            className="w-10 h-10 rounded-full flex items-center justify-center text-(--c-2d6a4f) hover:bg-(--c-2d6a4f)/8 disabled:opacity-40"
          >
            {saveDraft.isPending ? <VinylSpinner size={18} /> : <CloudUpload size={22} />}
          </button>
        </div>

        {/* ── Progress: the track on screen, not how many have scores ── */}
        {!(phase === 'factors' && !isEP) && (
          <div className="mb-8">
            <div className="flex items-center gap-3">
              <div className="flex-1 h-1.5 rounded-full bg-(--c-e8e2d9) overflow-hidden">
                <div
                  className="h-full rounded-full bg-(--c-green-fill) transition-[width] duration-500 ease-out"
                  style={{ width: `${(trackPos / Math.max(1, sortedSongs.length)) * 100}%` }}
                />
              </div>
              <span className="text-[12px] font-medium text-(--c-8a7f72) tabular-nums">{trackPos} / {sortedSongs.length}</span>
            </div>
            {phase === 'tracks' && upNext && (
              <p className="m-0 mt-2 text-[12.5px] text-(--c-8a7f72) truncate">Up next · {upNext}</p>
            )}
          </div>
        )}

        <div className="grid lg:grid-cols-[minmax(0,1fr)_380px] gap-10 xl:gap-16">
          {/* ── Stage ─────────────────────────────────────────────── */}
          <main className="min-w-0">
            <div className="max-w-[640px] mx-auto">
              {phase === 'tracks' && song ? (
                <div
                  key={`t${idx}`}
                  // On a wide window the stage runs as tall as the rail, so Skip and the
                  // check sit level with the rail's foot, the tally under its tracklist.
                  className={`${dir === 'next' ? 'slide-next' : 'slide-prev'} lg:flex lg:flex-col lg:min-h-[calc(100vh-244px)]`}
                >
                  <h1
                    className={`m-0 mt-2 text-center font-title leading-tight font-bold text-(--c-1c1917) break-words line-clamp-2 ${
                      song.title.length > LONG_TITLE ? 'text-[28px] md:text-[34px]' : 'text-[34px] md:text-[44px]'
                    }`}
                  >
                    {song.title}
                  </h1>
                  {runtime(song.durationMs) && (
                    <p className="m-0 mt-1.5 text-center text-[13px] font-medium text-(--c-a8998a) tabular-nums">
                      {runtime(song.durationMs)}
                    </p>
                  )}
                  <div className="mt-3 flex items-center justify-center gap-3">
                    <ListenButton key={song.id} title={song.title} artist={album.artist} album={album.albumName} />
                    <StreamLinks title={song.title} artist={album.artist} />
                  </div>

                  {/* Wide windows: the score centred between the listen row and the
                      slider, and a smaller gap under the slider before the buttons. */}
                  <div className="lg:flex-1 lg:flex lg:items-center lg:justify-center">
                    <ScoreReadout text={drafts[idx] ?? ''} />
                  </div>
                  <div>
                  <ScoreRamp value={currentScore} onChange={(v) => setDraftAt(idx, v.toFixed(1))} />

                  {/* Where a prefilled score came from. Gone once edited. */}
                  {carried.has(idx) && song.carriedFromAlbumName && (
                    <div className="mt-3 flex justify-center">
                      <div className="inline-flex max-w-full items-center gap-3 rounded-full border border-(--c-e2dbd0) bg-(--c-fff)/80 py-1.5 pl-1.5 pr-5 pop-in">
                        {song.carriedFromAlbumArtUrl && (
                          <CoverImg url={song.carriedFromAlbumArtUrl} displayPx={32} alt="" className="w-8 h-8 shrink-0 rounded-full object-cover" />
                        )}
                        <span className="truncate text-[14.5px] text-(--c-57534e)">
                          From <span className="font-semibold text-(--c-1c1917)">{song.carriedFromAlbumName}</span>
                        </span>
                      </div>
                    </div>
                  )}

                  </div>
                  <div aria-hidden className="hidden lg:block lg:flex-[0.6]" />

                  <div className="flex items-center gap-2 mt-6 lg:mt-0">
                    <button
                      onClick={() => setListOpen(true)}
                      aria-label="Jump to a track"
                      className="lg:hidden w-12 h-12 shrink-0 rounded-xl border border-(--c-e2dbd0) bg-(--c-fff) text-(--c-57534e) flex items-center justify-center hover:bg-(--c-f5f1ea)"
                    >
                      <ListMusic size={19} />
                    </button>
                    <button
                      onClick={() => goTo(idx - 1)}
                      disabled={idx === 0}
                      aria-label="Previous track"
                      className="w-12 h-12 shrink-0 rounded-xl border border-(--c-e2dbd0) bg-(--c-fff) text-(--c-57534e) flex items-center justify-center hover:bg-(--c-f5f1ea) disabled:opacity-40"
                    >
                      <ArrowLeft size={18} />
                    </button>
                    <button
                      onClick={onSkip}
                      className="flex-1 h-12 rounded-xl border border-(--c-e2dbd0) bg-(--c-fff) text-[14px] font-semibold text-(--c-57534e) hover:bg-(--c-f5f1ea)"
                    >
                      Skip
                    </button>
                    <CheckButton key={idx} score={currentScore} onCheck={advance} />
                  </div>
                  <div className="lg:hidden mt-4">
                    <Keypad onKey={keyTrack} />
                  </div>
                </div>
              ) : phase === 'factors' && !isEP ? (
                <div key="factors" className="slide-next">
                  <p className="m-0 text-center text-[11px] font-bold tracking-[0.16em] text-(--c-a8998a)">THE ALBUM</p>
                  <h1 className="m-0 mt-2 text-center font-title text-[30px] md:text-[38px] leading-tight font-bold text-(--c-1c1917)">
                    {album.albumName}
                  </h1>
                  <p className="m-0 mt-1 text-center text-[13px] font-medium text-(--c-78716c)">
                    {album.artist}{album.year ? ` · ${album.year}` : ''}
                  </p>

                  <div className="mt-6 flex flex-col gap-1">
                    {FACTORS.map(({ key, label, desc }, i) => (
                      <FactorRow
                        key={key}
                        label={label}
                        desc={desc}
                        value={factorVals[key]}
                        current={i === fAt}
                        onPick={() => setFAt(i)}
                        onChange={(v) => { setFAt(i); setFactor(i, v.toFixed(1)) }}
                      />
                    ))}
                  </div>

                  {!songsComplete && (
                    <p className="mt-4 mb-0 rounded-xl bg-(--c-fdf3e7) text-(--c-9a5b13) text-[13px] px-4 py-2.5 text-center">
                      Every track needs a score or a skip before you can submit.
                    </p>
                  )}
                  {error && <p className="text-(--c-c0392b) text-[13px] text-center mt-4 mb-0">{error}</p>}

                  <div className="flex items-center gap-2 mt-6">
                    <button
                      onClick={() => goTo(sortedSongs.length - 1)}
                      aria-label="Back to the last track"
                      className="w-12 h-12 shrink-0 rounded-xl border border-(--c-e2dbd0) bg-(--c-fff) text-(--c-57534e) flex items-center justify-center hover:bg-(--c-f5f1ea)"
                    >
                      <ArrowLeft size={18} />
                    </button>
                    <CheckButton
                      score={factorsComplete ? (previewScore ?? runningAvg) : null}
                      onCheck={() => { setDir('next'); setPhase('review') }}
                    />
                  </div>
                  <div className="lg:hidden mt-4">
                    <Keypad onKey={keyFactor} />
                  </div>
                </div>
              ) : phase === 'factors' ? (
                <div key="factors" className="slide-next">
                  <p className="m-0 text-center text-[11px] font-bold tracking-[0.16em] text-(--c-a8998a)">FINISH</p>
                  <h1 className="m-0 mt-2 text-center font-title text-[34px] md:text-[44px] leading-tight font-bold text-(--c-1c1917)">
                    {album.albumName}
                  </h1>
                  <p className="m-0 mt-1.5 text-center text-[13px] font-medium text-(--c-a8998a)">
                    {withScores.length} track{withScores.length === 1 ? '' : 's'} scored · avg{' '}
                    {runningAvg != null ? runningAvg.toFixed(2) : '—'}
                  </p>

                  {!songsComplete && (
                    <p className="mt-5 mb-0 rounded-xl bg-(--c-fdf3e7) text-(--c-9a5b13) text-[13px] px-4 py-2.5 text-center">
                      Every track needs a score or a skip before you can submit.
                    </p>
                  )}

                  {previewScore !== null && <Projected score={previewScore} />}

                  {error && <p className="text-(--c-c0392b) text-[13px] text-center mt-4 mb-0">{error}</p>}

                  <button
                    onClick={() => { setDir('next'); setPhase('review') }}
                    disabled={!canSubmit || busy}
                    className="mt-7 w-full h-12 rounded-xl bg-(--c-green-fill) hover:bg-(--c-green-fill-hover) text-white text-[15px] font-semibold flex items-center justify-center gap-2 disabled:bg-(--c-e8e2d9) disabled:text-(--c-a8998a)"
                  >
                    Next: your review <ArrowRight size={16} />
                  </button>
                  <button
                    onClick={() => goTo(sortedSongs.length - 1)}
                    className="mt-2 w-full py-2.5 text-[13.5px] font-semibold text-(--c-8a7f72) hover:text-(--c-1c1917)"
                  >
                    Back to tracks
                  </button>
                </div>
              ) : (
                /* Review — the last thing before submitting, because you have
                   just finished the record and this is when you have something
                   to say. An empty box submits the rating and posts nothing. */
                <div key="review" className="slide-next">
                  <p className="m-0 text-center text-[11px] font-bold tracking-[0.16em] text-(--c-a8998a)">YOUR REVIEW</p>
                  <h1 className="m-0 mt-2 text-center font-title text-[34px] md:text-[44px] leading-tight font-bold text-(--c-1c1917)">
                    {album.albumName}
                  </h1>
                  {previewScore != null && (
                    <p
                      className="m-0 mt-1.5 text-center font-display text-[18px] font-bold tabular-nums"
                      style={{ color: songScoreColor(previewScore) }}
                    >
                      {previewScore.toFixed(2)}
                    </p>
                  )}

                  <textarea
                    value={review}
                    onChange={(e) => setReview(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !busy) submit.mutate()
                    }}
                    autoFocus
                    rows={8}
                    placeholder="What did you make of it?"
                    className="mt-7 w-full resize-none rounded-2xl border border-(--c-e2dbd0) bg-(--c-fff)/80 px-5 py-4 font-display text-[16px] leading-relaxed text-(--c-1c1917) placeholder:text-(--c-c2b8ad) focus:outline-none focus:border-(--c-2d6a4f)"
                  />

                  {error && <p className="text-(--c-c0392b) text-[13px] text-center mt-4 mb-0">{error}</p>}

                  {/* The check's burst, in the projected final's colour, then the save. */}
                  <div className="mt-5 flex">
                    <CheckButton
                      score={canSubmit ? (previewScore ?? runningAvg) : null}
                      disabled={busy}
                      onCheck={() => { setError(null); submit.mutate() }}
                    >
                      {submit.isPending ? <VinylSpinner size={18} /> : <Check size={18} strokeWidth={3} />}
                      {isEditing ? 'Update rating' : 'Submit rating'}
                    </CheckButton>
                  </div>
                  <button
                    onClick={() => { setDir('prev'); setPhase('factors') }}
                    className="mt-2 w-full py-2.5 text-[13.5px] font-semibold text-(--c-8a7f72) hover:text-(--c-1c1917)"
                  >
                    Back
                  </button>
                </div>
              )}
            </div>
          </main>

          {/* ── Rail (wide windows) ──────────────────────────────────── */}
          <aside className="hidden lg:block">
            <div className="sticky top-6 flex flex-col gap-5">
              <div className="flex items-center gap-4">
                {album.albumArtUrl ? (
                  <CoverImg
                    url={album.albumArtUrl}
                    displayPx={96}
                    alt=""
                    className="w-24 h-24 rounded-2xl object-cover shrink-0 shadow-[0_16px_34px_-16px_rgba(50,30,10,0.5)]"
                  />
                ) : (
                  <div className="w-24 h-24 rounded-2xl bg-(--c-ece6dc) shrink-0" />
                )}
                <div className="min-w-0">
                  <p className="m-0 font-title text-[22px] leading-tight font-bold text-(--c-1c1917) line-clamp-2">{album.albumName}</p>
                  <p className="m-0 mt-1 text-[13.5px] text-(--c-8a7f72) truncate">
                    {[album.artist, ...album.extraArtists].join(', ')}{album.year ? ` · ${album.year}` : ''}
                  </p>
                </div>
              </div>

              <div
                className="-mx-2.5 -mb-3 h-[calc(100vh-401.5px)] min-h-[160px] overflow-y-auto pb-8 [scrollbar-width:thin]"
                style={{ maskImage: 'linear-gradient(to bottom, black calc(100% - 48px), transparent)', WebkitMaskImage: 'linear-gradient(to bottom, black calc(100% - 48px), transparent)' }}
              >
                {trackList}
              </div>
              {tally}
            </div>
          </aside>
        </div>
      </div>

      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-6" role="dialog" aria-modal="true" aria-labelledby="delete-title">
          <div className="absolute inset-0 bg-black/30 fade-in" onClick={() => setConfirmDelete(false)} />
          <div className="relative w-full max-w-sm rounded-3xl bg-(--c-faf8f5) p-6 text-center pop-in">
            <p id="delete-title" className="m-0 font-title text-[22px] font-bold text-(--c-1c1917)">Delete {album.albumName}?</p>
            <p className="m-0 mt-2 text-[14px] leading-relaxed text-(--c-78716c)">
              It leaves your library, and your scores for it are lost.
            </p>
            <div className="mt-6 flex gap-2">
              <button
                autoFocus
                onClick={() => setConfirmDelete(false)}
                className="flex-1 h-11 rounded-xl border border-(--c-e2dbd0) bg-(--c-fff) text-[14px] font-semibold text-(--c-57534e) hover:bg-(--c-f5f1ea)"
              >
                Cancel
              </button>
              <button
                onClick={() => { setConfirmDelete(false); remove.mutate() }}
                className="flex-1 h-11 rounded-xl text-[14px] font-semibold text-white hover:opacity-90"
                style={{ background: DANGER }}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Narrow windows: the tracklist as a sheet, like mobile's. */}
      {listOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true">
          <div className="absolute inset-0 bg-black/30 fade-in" onClick={() => setListOpen(false)} />
          <div className="relative w-full sm:max-w-md bg-(--c-faf8f5) rounded-t-3xl sm:rounded-3xl p-4 pb-6 max-h-[75vh] overflow-y-auto pop-in">
            <div className="flex items-center justify-between px-2 mb-2">
              <p className="m-0 font-title text-[20px] font-bold text-(--c-1c1917)">Tracks</p>
              <button onClick={() => setListOpen(false)} aria-label="Close" className="text-(--c-a8998a) hover:text-(--c-57534e)">
                <X size={19} />
              </button>
            </div>
            {trackList}
            <div className="mt-3 px-2.5">{tally}</div>
          </div>
        </div>
      )}
    </div>
  )
}

/** The big score. Typed on the keyboard or keypad, never an input field, so
 *  a digit over a finished score can start a new one; empty reads a ghosted 0.0. */
function ScoreReadout({ text }: { text: string }) {
  const n = parseScore(text)
  return (
    <div className="mt-3 mb-8 lg:my-0 flex justify-center">
      <p
        key={text}
        aria-live="polite"
        className={`m-0 font-display font-bold leading-none tabular-nums ${text ? 'pop' : ''}`}
        style={{ fontSize: 104, color: n != null ? songScoreColor(n) : 'var(--c-d6cec2)', opacity: text ? 1 : 0.55 }}
      >
        {text || '0.0'}
      </p>
    </div>
  )
}

/** One album factor on the one-page step: its name and line, its value (a
 *  faint 0.0 when empty) and its own slider. The current one's value pulses a
 *  stroke; clicking a row or dragging its slider makes it current. */
function FactorRow({
  label, desc, value, current, onPick, onChange,
}: {
  label: string
  desc: string
  value: number | null
  current: boolean
  onPick: () => void
  onChange: (v: number) => void
}) {
  return (
    <div onClick={onPick} className="rounded-2xl px-2 py-2 cursor-pointer">
      <div className="flex items-start gap-3 px-3">
        <div className="flex-1 min-w-0">
          <p className="m-0 text-[15px] font-semibold text-(--c-1c1917)">{label}</p>
          <p className="m-0 mt-0.5 text-[12.5px] text-(--c-78716c)">{desc}</p>
        </div>
        <div className="relative px-2.5 py-1">
          {current && (
            <span
              aria-hidden
              className="factor-pulse absolute inset-0 rounded-xl border-[1.5px]"
              style={{ borderColor: value != null ? songScoreColor(value) : 'var(--c-1c1917)' }}
            />
          )}
          <span
            className="font-display text-[28px] font-bold leading-none tabular-nums"
            style={{ color: value != null ? songScoreColor(value) : 'var(--c-d6cec2)' }}
          >
            {value != null ? value.toFixed(1) : '0.0'}
          </span>
        </div>
      </div>
      <ScoreRamp value={value} onChange={onChange} marks={false} />
    </div>
  )
}

function Projected({ score }: { score: number }) {
  return (
    <div className="mt-7 text-center pop-in">
      <p className="m-0 font-display text-[52px] font-bold leading-none tabular-nums" style={{ color: 'var(--c-2d6a4f)' }}>
        {score.toFixed(2)}
      </p>
      <p className="m-0 mt-1.5 text-[10.5px] font-bold tracking-[0.16em] text-(--c-2d6a4f)">PROJECTED FINAL</p>
    </div>
  )
}
