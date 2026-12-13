// Album detail — read view for any album, and the entry into the rating screen:
// "Rate" (to-listen), "Continue" (listening), or "Edit rating" (rated). Shows
// the final or predicted score, factor breakdown, and per-track scores.
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Animated,
  Dimensions,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import VinylSpinner from '../../components/VinylSpinner'
import PredictedScore from '../../components/PredictedScore'
import GenreLinks from '../../components/GenreLinks'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Image } from 'expo-image'
import * as haptics from '../../lib/haptics'
import { ArrowLeft, Check, FolderPlus, Heart, Pencil, Share2, Star, Trash2 } from 'lucide-react-native'
import {
  fetchAlbum,
  fetchFriends,
  fetchCommunityAlbum,
  fetchCommunityAlbumByName,
  resolveDeezerAlbum,
  resolveReleaseByName,
  importAlbum,
  copyAlbumToLibrary,
  saveReview,
  deleteReview,
  fetchThreadPreview,
  toggleLike,
  type CommunityAlbum as CommunityAlbumData,
  type CommunityTrack,
} from '../../lib/api'
import { avatarColor, EP_MAX_TRACKS, isUnreleased, type Album, type Song } from '@pressd/shared/types'
import type { SpotifyAlbumResult } from '@pressd/shared/api'
import { useTracklistFill } from '../../lib/useTracklistFill'
import { useAuth } from '../../lib/auth'
import { useProfile } from '../../lib/picks'
import { useOpenProfile } from '../../lib/useOpenProfile'
import Avatar from '../../components/Avatar'
import CommentThread from '../../components/CommentThread'
import AlbumBackdrop from '../../components/AlbumBackdrop'
import BangSkip from '../../components/BangSkip'
import ShareCard from '../../components/ShareCard'
import RecommendSheet from '../../components/RecommendSheet'
import AddToBinSheet from '../../components/AddToBinSheet'
import AlbumThoughts from '../../components/AlbumThoughts'
import NoComparisonYet from '../../components/NoComparisonYet'
import { confirmDeleteAlbum, useDeleteAlbum } from '../../lib/useDeleteAlbum'
import { colors, contentWidth, fitType, fonts, pageAlpha, radii, spacing, useColors, scoreColor } from '../../theme/tokens'
import { scrollToTop } from '../../lib/scrollToTop'

// The owner's face on someone else's cover (web's is 72 on a 380 cover).
const COVER_OWNER = 44

const WINDOW_H = Dimensions.get('window').height

// Destructive red, shared by every delete control so removing a record looks
// the same wherever you reach it from.
const DANGER = '#b91c1c'
// The recommendation accent, shared with the star on a recommended cover.
const RECOMMEND = '#f97316'

/** "today" / "3 days ago" / "12 Mar". Prose rather than CommentThread's compact
 *  "3d" — that one is a suffix on a timestamp line, this reads inside a
 *  sentence about a person, and "sent 3d" is not how anyone says it. */
function relativeDay(iso: string): string {
  const then = new Date(iso)
  if (Number.isNaN(then.getTime())) return ''
  const days = Math.floor((Date.now() - then.getTime()) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 30) return `${days} days ago`
  return then.toLocaleDateString('en-US', { day: 'numeric', month: 'short' })
}

// The album average and the prediction are two readings of one thing, so they
// are set at one size. Both the filled numeral and the stroked one read from
// this — set it once and they can't drift.
//
// 64 is the size the design asks for, but the two share a row, so each gets
// half the content width less the divider. On a narrow screen "10.00" at 64pt
// is wider than that half and wrapped to a second line, which reads as broken
// rather than tight. Deriving the size from the width that's actually there
// keeps every normal phone at 64 and steps only a cramped one down.
const SCORE_COL_W = (contentWidth() - 1) / 2
const SCORE_SIZE = fitType(64, SCORE_COL_W)
const SCORE_LINE = SCORE_SIZE + 4

// The comparison card sits over the album backdrop, and at a lighter wash the
// cover's own colors read straight through and fight the score type. Heavier
// than colors.greenSoft so the card settles a shade darker and mutes whatever
// is behind it, but still short of opaque — the art should show, not compete.
const CMP_CARD_TINT = 0.18
const CMP_CARD_BORDER = 0.26

// Amber at parity, deepening toward green the further above and red the further
// below — the same ramp the library score badges run. ±1.5 saturates it: album
// scores cluster tightly enough that a gap that wide is already extreme.
const DIFF_FULL = 1.5
function diffColor(diff: number): string {
  const t = Math.min(1, Math.abs(diff) / DIFF_FULL)
  return diff >= 0
    ? `hsl(${Math.round(30 + t * 108)}, 70%, 30%)`
    : `hsl(${Math.round(30 - t * 30)}, 72%, 30%)`
}

/** The comparison in two lines: the sentence, with only the number carrying
 *  colour, then the track that drove the gap. Splitting them stops a long song
 *  title from wrapping the verdict into an unreadable block. */
function CompareVerdict({
  even,
  diff,
  before,
  after,
  widest,
}: {
  even: string
  diff: number
  before: string
  after: string
  widest: { title: string } | null
}) {
  if (Math.abs(diff) < 0.005) return <Text style={styles.cmpVerdict}>{even}</Text>
  return (
    <>
      <Text style={styles.cmpVerdict}>
        {before}
        <Text style={[styles.cmpDiff, { color: diffColor(diff) }]}>{Math.abs(diff).toFixed(2)}</Text>
        {after}
      </Text>
      {widest && (
        <Text style={styles.cmpWidest}>Biggest difference on “{widest.title}”</Text>
      )}
    </>
  )
}

/** The prediction at the real score's face and size, filled with the drifting
 *  predicted gradient rather than flat green, so the pair reads as
 *  measured-vs-estimated. Same box as the filled numeral, so both columns'
 *  labels sit on the same line beneath them. */
function PredictedHero({ value, size = SCORE_SIZE }: { value: number; size?: number }) {
  return (
    <View style={{ width: size * 2.6, height: SCORE_LINE, alignItems: 'center' }}>
      <PredictedScore value={value} size={size} style={styles.bigScore} />
    </View>
  )
}

export default function AlbumDetail() {
  const tc = useColors()
  const { id, community, name, artist, deezer, compare, track, release, cover } = useLocalSearchParams<{
    id: string
    community?: string
    name?: string
    artist?: string
    deezer?: string
    /** From Upcoming: the day it comes out, and the list's cover. */
    release?: string
    cover?: string
    compare?: string
    /** A track id from search: scroll to that song and light it up briefly. */
    track?: string
  }>()
  const albumId = Number(id)
  const highlightTrack = track ? Number(track) : null
  const { listRef, scrollToRow } = useScrollToRow()

  // New releases arrive by name+artist (they may not exist in Pressd yet);
  // everything else arrives with a copy's id.
  const byName = !!name && !!artist
  const isCommunity = community === '1' || byName
  const deezerId = deezer ? Number(deezer) : null
  // Opened from Upcoming before the record is out: nothing to rate yet, but it
  // can go on To Listen, with or without a tracklist.
  const upcoming = byName && isUnreleased(release)
  const router = useRouter()
  // Onboarding reaches this screen with an empty stack: welcome replaces itself
  // with the rating flow, which replaces itself with this page, so a new user
  // finishing their first album had a Back button that did nothing. Falling
  // through to the tabs is what "back to the app" means when there is no
  // history to pop.
  const leave = useCallback(() => {
    if (router.canGoBack()) router.back()
    else router.replace('/(tabs)')
  }, [router])
  const queryClient = useQueryClient()
  const { user } = useAuth()

  // Tracklist reveal: rows fade + rise as they cross into view, and each new
  // one that crosses ticks the Taptic engine — the list feels like it's being
  // dealt out rather than simply scrolled past. Measured row offsets drive
  // both: the click lands halfway through a row's reveal (REVEAL_AT + REVEAL_PX / 2).
  const scrollY = useRef(new Animated.Value(0)).current
  const rowYs = useRef<Map<number, number>>(new Map())
  const crossedCount = useRef(-1)
  const onScroll = Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
    useNativeDriver: true,
    listener: (e: { nativeEvent: { contentOffset: { y: number } } }) => {
      const line = e.nativeEvent.contentOffset.y + WINDOW_H - REVEAL_AT - REVEAL_PX / 2
      let crossed = 0
      rowYs.current.forEach((y) => {
        if (y < line) crossed += 1
      })
      // First event just calibrates — rows already on screen shouldn't buzz.
      if (crossedCount.current < 0) {
        crossedCount.current = crossed
        return
      }
      if (crossed > crossedCount.current) haptics.light()
      crossedCount.current = crossed
    },
  })

  const { data: album, isLoading, isError } = useQuery({
    queryKey: ['album', albumId],
    queryFn: () => fetchAlbum(albumId),
    enabled: !isCommunity,
  })

  // Generic entry points (trending, charts) open the userbase's averaged view
  // — one request, and it can't 403 the way a stranger's personal copy does.
  const {
    data: communityData,
    isLoading: communityLoading,
    isError: communityError,
  } = useQuery({
    queryKey: byName ? ['community-by-name', name, artist] : ['album', albumId, 'community'],
    queryFn: () => (byName ? fetchCommunityAlbumByName(name!, artist!) : fetchCommunityAlbum(albumId)),
    enabled: isCommunity,
  })

  // A release nobody has added yet has no Pressd tracklist; resolve one so the
  // page still shows the record, and so Rate now can import it. Releases that
  // never matched Deezer (common for AOTY's most-rated new records) carry no id
  // at all — those are resolved by searching name + artist instead.
  const needsResolve =
    byName && communityData != null && communityData.tracks.length === 0
  const { data: resolvedAlbum } = useQuery({
    queryKey: ['resolved-release', deezerId ?? `${name}::${artist}`],
    queryFn: () =>
      deezerId != null ? resolveDeezerAlbum(deezerId) : resolveReleaseByName(name!, artist!),
    enabled: needsResolve,
    staleTime: 60 * 60_000,
  })

  // Friends resolve the owner's name/color when viewing someone else's copy.
  const { data: friends = [] } = useQuery({
    queryKey: ['friends', user?.id],
    queryFn: () => fetchFriends(user!.id),
    enabled: !!user,
  })

  // Viewing someone else's copy: your own rating of the record, in any edition,
  // so the two can be shown side by side. The server names the copy; it's fetched
  // whole for the per-track scores.
  const myCopyId = album?.viewerCopy?.status === 'rated' ? album.viewerCopy.id : undefined
  const { data: myAlbum } = useQuery({
    queryKey: ['album', myCopyId],
    queryFn: () => fetchAlbum(myCopyId!),
    enabled: !!myCopyId,
  })

  const openProfile = useOpenProfile()
  // Whoever sent you this record, friend or not any more, for their face on the
  // recommendation card. Your own copies only: a sender on someone else's copy
  // is their business.
  const { data: recSender } = useProfile(
    album?.recommendedBy != null && album.userId === user?.id ? album.recommendedBy : undefined,
  )

  // Only your own copy can be deleted — a friend's rating isn't yours to remove.
  // Declared above every early return: the community branch bails before this
  // point, so leaving it further down changed the hook count between renders
  // and blew up with "rendered more hooks than during the previous render" the
  // moment a delete sent the page back through here.
  const { confirmDelete, deleting } = useDeleteAlbum({
    albumId,
    albumName: album?.albumName ?? '',
    onDeleted: leave,
  })

  // Your own copy that may be short — added from Upcoming before it was out,
  // recently out, or songless — is topped up the first time it's opened.
  const { filling } = useTracklistFill(album, !!album && album.userId === user?.id)

  // Above the early returns for the same reason useDeleteAlbum is.
  const [sharing, setSharing] = useState(false)
  const [recommending, setRecommending] = useState(false)
  const [binning, setBinning] = useState(false)
  const [copying, setCopying] = useState<'listening' | 'to_listen' | null>(null)
  const [copyError, setCopyError] = useState<string | null>(null)
  // Held here rather than inside ReviewSection: the button that opens the
  // composer now sits beside the rating CTA, well above that section.
  const [reviewEditing, setReviewEditing] = useState(false)

  if (isCommunity) {
    if (communityLoading) {
      return (
        <SafeAreaView style={[styles.screen, styles.center]}>
          <VinylSpinner size={64} />
        </SafeAreaView>
      )
    }
    if (communityError || !communityData) {
      return <LoadFailed onBack={leave} />
    }
    // Fill in from the resolved release when Pressd has no copy of it yet.
    const filled: CommunityAlbumData = resolvedAlbum
      ? {
          ...communityData,
          year: communityData.year ?? resolvedAlbum.year,
          album_art_url: communityData.album_art_url ?? resolvedAlbum.cover_url,
          tracks: resolvedAlbum.tracks.map((t) => ({
            title: t.title,
            track_number: t.track_number,
            avg_score: null,
            rater_count: 0,
            your_score: null,
          })),
        }
      : communityData
    // Then from what Upcoming carried, for a record no catalog has much on yet.
    const shown: CommunityAlbumData = {
      ...filled,
      album_art_url: filled.album_art_url ?? cover ?? null,
      year: filled.year ?? (release ? Number(release.slice(0, 4)) : null),
    }

    return (
      <CommunityAlbum
        data={shown}
        // Opened from Upcoming, or by a copy of a record that isn't out yet: the
        // server sends the latest release date any copy of it carries.
        upcomingDate={upcoming ? release! : isUnreleased(shown.release_date) ? shown.release_date! : null}
        // Arriving from a personal copy's Compare button opens straight on the
        // breakdown rather than the averaged view.
        initialComparing={compare === '1'}
        highlightTrack={highlightTrack}
        onOpenYours={
          shown.your_album_id != null
            ? () =>
                router.push({
                  pathname: '/album/[id]',
                  params: { id: String(shown.your_album_id) },
                })
            : undefined
        }
        onBack={leave}
        // A record's Pressd page opens an artist on Pressd's numbers, not yours.
        onOpenArtist={(n) =>
          router.push({ pathname: '/artist/[name]', params: { name: encodeURIComponent(n), mode: 'pressd' } })
        }
        onRate={() => startRating(shown)}
        onQueue={() => queueAlbum(shown)}
        onDeleted={leave}
      />
    )
  }

  if (isLoading) {
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <VinylSpinner size={64} />
      </SafeAreaView>
    )
  }
  // Profiles are public, so any copy can be read; what fails here is one that's
  // gone or a request that didn't land. Without this it left the screen spinning
  // forever.
  if (isError || !album) {
    return <LoadFailed onBack={leave} />
  }

  const sorted = [...album.songs].sort((a, b) => (a.trackNumber ?? 0) - (b.trackNumber ?? 0))
  const isEP = album.songs.length <= EP_MAX_TRACKS
  const isRated = album.status === 'rated'
  const showScore = isRated ? album.score : album.predictedScore
  const scoreIsPredicted = !isRated && album.predictedScore != null

  const cta =
    album.status === 'rated' ? 'Edit rating' : album.status === 'listening' ? 'Continue' : 'Rate this album'
  const isMine = user != null && album.userId === user.id

  // Takes over the screen the way it does after a rating, so the card is the
  // whole surface and the Share control sits directly beneath it.
  if (sharing) return <ShareCard album={album} onClose={() => setSharing(false)} />
  // Off the album itself rather than the friends list: profiles are public, so
  // the owner can be anyone.
  const owner = !isMine ? album.owner : null
  const isFriendsCopy = !isMine && friends.some((f) => f.id === album.userId)
  const ownerColor = owner ? avatarColor(owner.name) : tc.green

  // The whole recommended presentation hangs off this one condition: it's your
  // copy and somebody sent it. On a friend's copy the sender is their business,
  // not yours, so the page stays ordinary.
  const wasRecommended = isMine && !!album.recommendedByName
  const canBin = album.songs.length > 2 && !isUnreleased(album.releaseDate)
  // Your copy of the record goes by its id — this one, or yours in another
  // edition; anyone else's is resolved from the catalogs by name.
  const binAlbumId = isMine ? album.id : album.viewerCopy?.id ?? null
  const recWhen = album.recommendedAt ? relativeDay(album.recommendedAt) : null

  // Compare is offered wherever a comparison exists to make, so the control is
  // the same however you reached the record — your own copy from the library or
  // an artist page, or a friend's copy you've also rated. It needs a score of
  // yours to hold against the userbase: this copy's when it's yours, otherwise
  // your separate copy of the same record.
  const canCompare =
    (isMine ? isRated && album.score != null : myAlbum?.status === 'rated' && myAlbum.score != null) === true
  const openCompare = () =>
    router.push({
      pathname: '/album/[id]',
      params: { id: String(albumId), community: '1', compare: '1' },
    })

  const openArtist = (name: string) =>
    router.push({ pathname: '/artist/[name]', params: { name: encodeURIComponent(name) } })

  /** Get this album into your library at `status`, returning your copy's id.
   *  Three routes in: you already have it; Pressd has someone else's copy to
   *  clone; or it's new to Pressd entirely and comes from Deezer. */
  async function ensureInLibrary(data: CommunityAlbumData, status: 'to_listen' | 'listening'): Promise<number> {
    if (data.your_album_id != null) return data.your_album_id
    if (data.album_id != null) {
      const copy = await copyAlbumToLibrary(data.album_id, status)
      queryClient.invalidateQueries({ queryKey: ['albums'] })
      return copy.id
    }
    // Not out yet: a To Listen copy with whatever the catalog lists so far —
    // often just the singles, sometimes nothing. Each later open, and the daily
    // worker, merges in the rest (useTracklistFill, backend/tracklist_fill.py),
    // and a single already rated carries its score over. Named as Upcoming
    // named it, so this page finds it again.
    if (upcoming) {
      const shell: SpotifyAlbumResult = {
        ...(resolvedAlbum ?? {}),
        spotify_id: null,
        album_name: name!,
        artist: artist!,
        year: data.year ?? null,
        cover_url: data.album_art_url ?? null,
        total_tracks: resolvedAlbum?.total_tracks ?? 0,
        tracks: resolvedAlbum?.tracks ?? [],
        genre: resolvedAlbum?.genre ?? null,
        release_date: release,
        upcoming: true,
      }
      const imported = await importAlbum(shell, 'to_listen', user?.id ?? 1)
      queryClient.invalidateQueries({ queryKey: ['albums'] })
      return imported.id
    }
    // Reuse the tracklist the page already resolved; only re-fetch if the user
    // hit Rate now before that query settled.
    const full =
      resolvedAlbum ??
      (deezerId != null
        ? await resolveDeezerAlbum(deezerId)
        : byName
          ? await resolveReleaseByName(name!, artist!)
          : null)
    if (!full) throw new Error('Nothing to import')
    const imported = await importAlbum(full, status, user?.id ?? 1)
    queryClient.invalidateQueries({ queryKey: ['albums'] })
    return imported.id
  }

  async function startRating(data: CommunityAlbumData) {
    const target = await ensureInLibrary(data, 'listening')
    router.push({ pathname: '/rate/[id]', params: { id: String(target) } })
  }

  async function queueAlbum(data: CommunityAlbumData) {
    await ensureInLibrary(data, 'to_listen')
    queryClient.invalidateQueries({ queryKey: ['album', albumId, 'community'] })
    queryClient.invalidateQueries({ queryKey: ['community-by-name', name, artist] })
  }

  // Both of you finished this album → the side-by-side comparison, when asked
  // for (`compare`). Opening someone's rating shows their rating first, with
  // Compare and Your rating to switch, as web's album page does.
  const canCompareFriend = !!(owner && myAlbum && album.status === 'rated' && myAlbum.status === 'rated' &&
    album.score != null && myAlbum.score != null)
  if (compare === '1' && owner && myAlbum && album.status === 'rated' && myAlbum.status === 'rated' &&
      album.score != null && myAlbum.score != null) {
    return (
      <FriendCompare
        theirs={album}
        mine={myAlbum}
        owner={owner}
        color={ownerColor}
        onBack={leave}
        onOpenMine={() => router.push({ pathname: '/album/[id]', params: { id: String(myAlbum.id) } })}
        onOpenAverage={() =>
          router.push({ pathname: '/album/[id]', params: { id: String(albumId), community: '1' } })
        }
        onOpenArtist={openArtist}
        showComments={isFriendsCopy}
      />
    )
  }

  const factors: { label: string; value: number | null }[] = isEP
    ? []
    : [
        { label: 'Theme', value: album.theme },
        { label: 'Replay', value: album.replayValue },
        { label: 'Production', value: album.production },
        { label: 'Distinct', value: album.distinctness },
      ]

  return (
    <View style={styles.root}>
      <AlbumBackdrop albumArtUrl={album.albumArtUrl} album={album.albumName} artist={album.artist} />
      <SafeAreaView style={styles.screen} edges={['top']}>
      <View style={styles.topBar}>
        <Pressable onPress={leave} hitSlop={10} style={styles.backBtn}>
          <ArrowLeft size={18} color={tc.inkSecondary} />
          <Text style={styles.backText}>Back</Text>
        </Pressable>
        {/* Every action travels in one right-hand cluster. Left to space-between
            they spread across the whole bar, and Compare drifts into the middle
            where it reads as a title rather than a control. */}
        <View style={styles.topBarRight}>
        {/* Your copy, once anyone else has rated the record: its Pressd page
            (the average rating), beside Compare — web's Average rating pill. */}
        {/* On someone else's copy, always — the record has at least their rating. */}
        {(isMine ? album.othersRaterCount > 0 : isRated) && (
          <Pressable
            style={styles.compareBtn}
            onPress={() => router.push({ pathname: '/album/[id]', params: { id: String(albumId), community: '1' } })}
            hitSlop={8}
            accessibilityRole="link"
          >
            <Text style={styles.compareBtnText}>Average</Text>
          </Pressable>
        )}
        {/* Someone else's copy of a record you've rated: on to yours. */}
        {!isMine && album.viewerCopy?.status === 'rated' && (
          <Pressable
            style={styles.compareBtn}
            onPress={() => router.push({ pathname: '/album/[id]', params: { id: String(album.viewerCopy!.id) } })}
            hitSlop={8}
            accessibilityRole="link"
          >
            <Text style={styles.compareBtnText} numberOfLines={1}>My rating</Text>
          </Pressable>
        )}
        {canCompare && (
          // On someone else's rating of a record you've rated too, Compare means
          // you against them (FriendCompare), as web's album page; on your own
          // copy, you against the Pressd average.
          <Pressable
            style={styles.compareBtn}
            onPress={!isMine && canCompareFriend
              ? () => router.push({ pathname: '/album/[id]', params: { id: String(albumId), compare: '1' } })
              : openCompare}
            hitSlop={8}
          >
            <Text style={styles.compareBtnText}>Compare</Text>
          </Pressable>
        )}
        {/* Only your own finished album can be shared: the card is your rating
            to post, never someone else's (Jack, November 2026). */}
        {isMine && album.status === 'rated' && album.score != null && (
          <Pressable
            style={styles.shareBtn}
            onPress={() => setSharing(true)}
            hitSlop={10}
            accessibilityLabel={`Share ${album.albumName}`}
          >
            <Share2 size={17} color={tc.green} />
          </Pressable>
        )}
        {/* Only a record you've finished, and only your own copy: passing on an
            album you haven't scored is a suggestion with nothing behind it, and
            a friend's copy isn't yours to send. Same condition the desktop
            detail page uses. */}
        {isMine && album.status === 'rated' && (
          <Pressable
            style={styles.recommendBtn}
            onPress={() => setRecommending(true)}
            hitSlop={10}
            accessibilityLabel={`Recommend ${album.albumName} to a friend`}
          >
            <Star size={17} color={RECOMMEND} fill={RECOMMEND} />
          </Pressable>
        )}
        {/* Add to bin… on any copy of a record a bin can hold: an album or EP
            that's out. A single (two songs or fewer) or a copy with no songs
            yet has nothing to offer a bin, and the server would refuse it. */}
        {/* Your own copy only (Jack, November 2026): someone else's rating page
            is theirs; their record reaches a bin from its Pressd page. */}
        {canBin && isMine && (
          <Pressable
            style={styles.shareBtn}
            onPress={() => {
              haptics.selection()
              setBinning(true)
            }}
            hitSlop={10}
            accessibilityLabel="Add to bin…"
          >
            <FolderPlus size={17} color={tc.green} />
          </Pressable>
        )}
        </View>
      </View>

      <Animated.ScrollView
        ref={listRef}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
      >
        <View style={styles.head}>
          {/* The glow lives on a wrapper, not on the artwork. iOS derives a
              shadow path from the view's own background and corner radius, and
              an Image has neither until its source loads — so the halo simply
              never drew. The wrapper is opaque and the same shape, and it must
              not clip, or it would cut off the light it is casting. */}
          <View style={wasRecommended ? styles.artGlow : undefined}>
            {album.albumArtUrl ? (
              <Image
                source={{ uri: album.albumArtUrl }}
                style={styles.art}
                contentFit="cover"
              />
            ) : (
              <View style={[styles.art, styles.artFallback]}>
                <Text style={styles.artInitial}>{album.albumName[0]}</Text>
              </View>
            )}
            {/* Someone else's copy: their face on the record's bottom-right
                corner, so the page reads as theirs at a glance (web's
                AlbumDetail does the same). It opens their profile. */}
            {owner && (
              <Pressable
                style={styles.coverOwner}
                onPress={() => openProfile(owner.id)}
                hitSlop={6}
                accessibilityRole="link"
                accessibilityLabel={`${owner.name}'s profile`}
              >
                <Avatar name={owner.name} avatarUrl={owner.avatarUrl} size={COVER_OWNER} />
              </Pressable>
            )}
          </View>
          <Text style={styles.albumName} numberOfLines={2} onPress={() => scrollToTop(listRef)} accessibilityRole="button" accessibilityHint="Scrolls to the top">{album.albumName}</Text>
          <Text style={styles.artist} numberOfLines={1}>
            {[album.artist, ...album.extraArtists].map((n, i) => (
              <Text key={n}>
                {i > 0 ? ', ' : ''}
                <Text style={styles.artistLink} onPress={() => openArtist(n)}>{n}</Text>
              </Text>
            ))}
            {album.year ? ` · ${album.year}` : ''}
          </Text>
          {isUnreleased(album.releaseDate) && <Text style={styles.releaseLine}>{outLine(album.releaseDate!)}</Text>}
          {/* Each tag opens the copy owner's ranking in it — yours on your own. */}
          <GenreLinks
            genre={album.genre}
            subs={[album.subGenre1, album.subGenre2, album.subGenre3].filter(Boolean) as string[]}
            userId={album.userId ?? undefined}
            owner={isMine ? undefined : album.owner?.name}
            genreStyle={styles.genre}
            subStyle={styles.subGenres}
          />
        </View>

        <View style={styles.scoreBlock}>
          {/* A prediction is drawn in the drifting predicted gradient and a
              settled score in flat green, so the two are never mistaken for
              each other.

              This used to be a dial here and a stroked numeral on the userbase
              view, then a stroked numeral on both, so the same album's
              prediction keeps one look whichever copy you opened — the one
              place the encoding most needs to hold still. A numeral wins
              because it can sit beside a real score at the same size and
              baseline; a ring cannot. */}
          {scoreIsPredicted && showScore != null ? (
            <PredictedHero value={showScore} />
          ) : (
            <Text
              style={[styles.bigScore, { color: showScore != null ? colors.green : colors.inkMuted }]}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {showScore != null ? showScore.toFixed(2) : '—'}
            </Text>
          )}
          <Text style={styles.scoreLabel}>
            {isRated ? 'FINAL SCORE' : scoreIsPredicted ? 'PREDICTED' : 'NOT YET RATED'}
          </Text>
        </View>

        {/* Why it's on your shelf, from the person who put it there. Sits above
            the tracklist because it's the reason you're looking at this at all —
            and without somewhere to read it, the note the sender wrote would be
            stored and never seen.

            Presented as a message from them, avatar included, rather than as a
            field on the record: a recommendation is a thing a person did, and
            attributing it to a face is what separates this page from every
            other album page in the app. */}
        {wasRecommended && (
          <View style={styles.recCard}>
            <Pressable
              style={styles.recHead}
              disabled={album.recommendedBy == null}
              onPress={() => openProfile(album.recommendedBy!)}
              accessibilityRole="link"
            >
              <View style={[styles.recPfp, { backgroundColor: avatarColor(album.recommendedByName!) }]}>
                {recSender?.avatar_url ? (
                  <Image source={{ uri: recSender.avatar_url }} style={styles.recPfpImg} contentFit="cover" />
                ) : (
                  <Text style={styles.recPfpInitial}>
                    {album.recommendedByName![0]?.toUpperCase()}
                  </Text>
                )}
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.recFrom} numberOfLines={1}>
                  {album.recommendedByName} recommended this
                </Text>
                {recWhen && <Text style={styles.recWhen}>{recWhen}</Text>}
              </View>
              <Star size={15} color={RECOMMEND} fill={RECOMMEND} />
            </Pressable>
            {album.recommendationNote ? (
              <Text style={styles.recNote}>“{album.recommendationNote}”</Text>
            ) : (
              // Without this the card is a header and nothing else, which reads
              // as an empty field rather than as a message with no words in it.
              <Text style={styles.recNoNote}>
                No note — they just thought you should hear it.
              </Text>
            )}
            {!isRated && (
              <Text style={styles.recNudge}>
                Rate it and {album.recommendedByName} will see what you thought.
              </Text>
            )}
          </View>
        )}

        {factors.length > 0 && isRated && (
          <View style={styles.factorRow}>
            {factors.map((f) => (
              <View key={f.label} style={styles.factorCell}>
                <Text style={styles.factorValue}>{f.value != null ? f.value.toFixed(1) : '—'}</Text>
                <Text style={styles.factorLabel}>{f.label}</Text>
              </View>
            ))}
          </View>
        )}

        {/* Only your own copy is yours to score. This page renders a friend's
            rating too, and an ungated CTA offered to "edit" it — the server
            refuses the write, so nothing could be overwritten, but you'd have
            re-rated the whole record before finding that out. */}
        {/* Not out yet, or no songs yet — added before release, or a shell —
            there's nothing to score until it's out with a tracklist. */}
        {isMine && album.songs.length === 0 && filling && (
          <View style={styles.cta}>
            <VinylSpinner color="#fff" />
          </View>
        )}
        {isMine && album.songs.length > 0 && !isUnreleased(album.releaseDate) && (
          <Pressable
            style={({ pressed }) => [styles.cta, pressed && { backgroundColor: colors.greenPressed }]}
            onPress={() => router.push({ pathname: '/rate/[id]', params: { id: String(albumId) } })}
          >
            <Pencil size={17} color="#fff" />
            <Text style={styles.ctaText}>{cta}</Text>
          </Pressable>
        )}
        {/* Someone else's copy of a record you hold but haven't finished: on to
            your copy, never a second one of the same record. Rated, it's My
            rating in the bar above. */}
        {!isMine && album.viewerCopy && album.viewerCopy.status !== 'rated' && (
          <Pressable
            style={({ pressed }) => [styles.cta, pressed && { backgroundColor: colors.greenPressed }]}
            onPress={() => router.push({ pathname: '/rate/[id]', params: { id: String(album.viewerCopy!.id) } })}
          >
            <Pencil size={17} color="#fff" />
            <Text style={styles.ctaText}>
              {album.viewerCopy.status === 'listening' ? 'Continue rating' : 'Rate this album'}
            </Text>
          </Pressable>
        )}
        {/* Someone else's copy of a record you don't hold: the same two offers
            as web. The refetch after adding brings viewerCopy, which swaps these
            for the block above. */}
        {!isMine && !album.viewerCopy && (
          <>
            <View style={styles.ctaRow}>
              <Pressable
                style={({ pressed }) => [styles.cta, styles.ctaInRow, pressed && { backgroundColor: colors.greenPressed }]}
                disabled={copying != null}
                onPress={async () => {
                  setCopying('listening')
                  setCopyError(null)
                  try {
                    const copy = await copyAlbumToLibrary(album.id, 'listening')
                    queryClient.invalidateQueries({ queryKey: ['albums'] })
                    queryClient.invalidateQueries({ queryKey: ['album', albumId] })
                    router.push({ pathname: '/rate/[id]', params: { id: String(copy.id) } })
                  } catch (e) {
                    setCopyError(e instanceof Error ? e.message : 'Failed to add album')
                  } finally {
                    setCopying(null)
                  }
                }}
              >
                {copying === 'listening' ? (
                  <VinylSpinner color="#fff" />
                ) : (
                  <Text style={styles.ctaText} numberOfLines={1}>Rate it yourself</Text>
                )}
              </Pressable>
              <Pressable
                style={({ pressed }) => [styles.cta, styles.ctaInRow, pressed && { backgroundColor: colors.greenPressed }]}
                disabled={copying != null}
                onPress={async () => {
                  setCopying('to_listen')
                  setCopyError(null)
                  try {
                    await copyAlbumToLibrary(album.id, 'to_listen')
                    queryClient.invalidateQueries({ queryKey: ['albums'] })
                    await queryClient.invalidateQueries({ queryKey: ['album', albumId] })
                  } catch (e) {
                    setCopyError(e instanceof Error ? e.message : 'Failed to add album')
                  } finally {
                    setCopying(null)
                  }
                }}
              >
                {copying === 'to_listen' ? (
                  <VinylSpinner color="#fff" />
                ) : (
                  <Text style={styles.ctaText} numberOfLines={1}>Add to Library</Text>
                )}
              </Pressable>
            </View>
            {copyError ? <Text style={styles.copyError}>{copyError}</Text> : null}
          </>
        )}
        <AlbumThoughts
          album={album.albumName}
          artist={album.artist}
          hasReview={!!album.review}
          canWriteReview={isMine && album.status === 'rated'}
          onWriteReview={() => setReviewEditing(true)}
          // Someone else's review leads, above the room and the tracks (Jack,
          // November 2026); yours stays under the tracks, where you edit it.
          lead={owner && album.review ? {
            author: { id: owner.id, name: owner.name, avatarUrl: owner.avatarUrl },
            score: album.status === 'rated' ? album.score : null,
            body: album.review,
          } : undefined}
        />

        {sorted.length > 0 && <Text style={styles.sectionLabel}>TRACKS</Text>}
        {sorted.map((s) => {
          // Only once rated: an unfinished copy's songs still unlock in order, and
          // a search must not point past where the listener has reached.
          const lit = isMine && album.status === 'rated' && highlightTrack != null && s.trackId === highlightTrack
          return (
            <TrackRow
              key={s.id}
              song={s}
              scrollY={scrollY}
              highlighted={lit}
              onMeasure={(y) => {
                rowYs.current.set(s.id, y)
                if (lit) scrollToRow(y)
              }}
            />
          )
        })}

        {/* Yours, to read and edit; someone else's leads above, in AlbumThoughts. */}
        {isMine && (
          <ReviewSection
            album={album}
            editable
            editing={reviewEditing}
            onEditingChange={setReviewEditing}
          />
        )}

        {(isMine || isFriendsCopy) && <CommentThread albumId={albumId} canComment={!isMine} />}

        {/* Deleting your copy sits at the foot of the page, under the comments
            (Jack, November 2026): it has no undo, so it stays away from the
            controls you reach for on the way in. */}
        {isMine && (
          <Pressable
            style={({ pressed }) => [styles.footDelete, pressed && { opacity: 0.6 }]}
            onPress={confirmDelete}
            disabled={deleting}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Delete album from your library"
          >
            {deleting ? <VinylSpinner size="small" color={DANGER} /> : <Trash2 size={15} color={DANGER} />}
            <Text style={styles.footDeleteText}>Delete from library</Text>
          </Pressable>
        )}
      </Animated.ScrollView>
      </SafeAreaView>

      <RecommendSheet
        album={album}
        visible={recommending}
        onClose={() => setRecommending(false)}
      />
      {canBin && (
        <AddToBinSheet
          visible={binning}
          onClose={() => setBinning(false)}
          ownAlbumId={binAlbumId}
          albumName={album.albumName}
          artist={album.artist}
        />
      )}
    </View>
  )
}

function LoadFailed({ onBack }: { onBack: () => void }) {
  return (
    <SafeAreaView style={[styles.screen, styles.center]}>
      <Text style={styles.failTitle}>This album didn't load</Text>
      <Text style={styles.failBody}>It may have been removed.</Text>
      <Pressable style={styles.failBtn} onPress={onBack}>
        <Text style={styles.failBtnText}>Go back</Text>
      </Pressable>
    </SafeAreaView>
  )
}

/**
 * The userbase's view of an album: averaged score, factors and track scores in
 * the standard layout. When you've rated it too, a Compare control swaps in a
 * you-versus-everyone breakdown built from the same styles as the friend view.
 */
function CommunityAlbum({
  data,
  onBack,
  onOpenArtist,
  onRate,
  onQueue,
  initialComparing = false,
  highlightTrack = null,
  onOpenYours,
  onDeleted,
  upcomingDate = null,
}: {
  data: CommunityAlbumData
  /** The release date when the record isn't out yet: no Rate now, and Add puts
   *  it on To Listen. */
  upcomingDate?: string | null
  highlightTrack?: number | null
  onBack: () => void
  onOpenArtist: (name: string) => void
  onRate: () => void
  onQueue: () => Promise<void>
  initialComparing?: boolean
  onOpenYours?: () => void
  /** Where to go once the copy is gone — this page is showing the thing that
   *  just stopped existing. */
  onDeleted?: () => void
}) {
  const tc = useColors()
  const queryClient = useQueryClient()
  const [comparing, setComparing] = useState(initialComparing)
  const { listRef, scrollToRow } = useScrollToRow()
  const [rating, setRating] = useState(false)
  const [queuing, setQueuing] = useState(false)
  const [queued, setQueued] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [binning, setBinning] = useState(false)
  // Add to bin… on a record a bin can hold: an album or EP that's out.
  const canBin = data.tracks.length > 2 && !upcomingDate
  const notRated = data.your_status !== 'rated'
  const inLibrary = data.your_album_id != null
  // Someone other than you has to have rated it. Without that check the button
  // appeared on a record only you had scored, and opened a side-by-side of your
  // score against a "Pressd average" that was your score.
  const noOneElse = data.others_rater_count === 0
  const canCompare = data.you?.score != null && data.avg_score != null && !noOneElse
  const subs = [data.sub_genre1, data.sub_genre2, data.sub_genre3].filter(Boolean) as string[]
  const raters = `${data.rater_count} ${data.rater_count === 1 ? 'rater' : 'raters'}`

  const factors: { label: string; value: number | null }[] = [
    { label: 'Theme', value: data.avg_theme },
    { label: 'Replay', value: data.avg_replay_value },
    { label: 'Production', value: data.avg_production },
    { label: 'Distinct', value: data.avg_distinctness },
  ]

  const header = (
    <View style={styles.topBar}>
      <Pressable onPress={onBack} hitSlop={10} style={styles.backBtn}>
        <ArrowLeft size={18} color={tc.inkSecondary} />
        <Text style={styles.backText}>Back</Text>
      </Pressable>
      <View style={styles.topBarRight}>
        {/* Your own rating was only reachable through the comparison's fork —
            two taps and a detour through a screen you didn't ask for. It sits
            beside Compare now, since wanting your copy and wanting the
            side-by-side are different intentions. */}
        {canCompare && !comparing && onOpenYours ? (
          <Pressable style={styles.compareBtn} onPress={onOpenYours} hitSlop={8}>
            <Text style={styles.compareBtnText}>My Rating</Text>
          </Pressable>
        ) : null}
        {canCompare && !comparing ? (
          <Pressable style={styles.compareBtn} onPress={() => setComparing(true)} hitSlop={8}>
            <Text style={styles.compareBtnText}>Compare</Text>
          </Pressable>
        ) : null}
        {/* The comparison's two exits, in the bar rather than halfway down the
            page. Every other screen keeps its controls in this corner, and a
            fork buried under the verdict meant scrolling to leave a view you
            could enter from up here. */}
        {comparing && onOpenYours ? (
          <Pressable style={[styles.compareBtn, styles.compareBtnFlex]} onPress={onOpenYours} hitSlop={8}>
            <Text style={styles.compareBtnText} numberOfLines={1}>Your Rating</Text>
          </Pressable>
        ) : null}
        {comparing ? (
          <Pressable style={[styles.compareBtn, styles.compareBtnFlex]} onPress={() => setComparing(false)} hitSlop={8}>
            <Text style={styles.compareBtnText} numberOfLines={1}>Average Rating</Text>
          </Pressable>
        ) : null}
        {canBin && (
          <Pressable
            style={styles.shareBtn}
            onPress={() => {
              haptics.selection()
              setBinning(true)
            }}
            hitSlop={10}
            accessibilityLabel="Add to bin…"
          >
            <FolderPlus size={17} color={tc.green} />
          </Pressable>
        )}
        {/* Removing an unrated copy lives here rather than on the library tile:
            a 12px target in a grid is a bad place for something with no undo,
            and by this point you're looking at the record you'd be deleting.
            Sits last in the bar, away from Back, like the rated page's. */}
        {inLibrary && notRated && (
          <Pressable
            style={styles.deleteBtn}
            onPress={() => {
              if (deleting) return
              confirmDeleteAlbum(
                { albumId: data.your_album_id!, albumName: data.album_name, onDeleted },
                queryClient,
                setDeleting,
              )
            }}
            disabled={deleting}
            hitSlop={10}
            accessibilityLabel={`Remove ${data.album_name} from your library`}
          >
            {deleting ? (
              <VinylSpinner size="small" color={DANGER} />
            ) : (
              <Trash2 size={17} color={DANGER} />
            )}
          </Pressable>
        )}
      </View>
    </View>
  )

  if (comparing && data.you && !noOneElse) {
    const you = data.you
    const pos = (v: number) => ((Math.max(5, Math.min(10, v)) - 5) / 5) * 100
    // Everyone but you. `avg_score` pools your own copy in, so a panel headed
    // "PRESSD USERS | YOU" was counting the reader on both sides — on a record
    // with one other rater that halves the gap exactly.
    const avgScore = data.others_avg_score ?? data.avg_score!
    const cmpRaters = data.others_rater_count || data.rater_count
    const yourScore = you.score!
    const diff = yourScore - avgScore
    const youLeft = yourScore <= avgScore

    const otherScore = (t: CommunityTrack) => t.others_avg_score ?? t.avg_score
    const rated = data.tracks.filter((t) => otherScore(t) != null && t.your_score != null)
    let widest: { title: string; gap: number } | null = null
    for (const t of rated) {
      const gap = Math.abs(t.your_score! - otherScore(t)!)
      if (!widest || gap > widest.gap) widest = { title: t.title, gap }
    }

    const left = youLeft
      ? { label: 'YOU', score: yourScore, color: tc.inkSecondary, head: tc.inkMuted }
      : { label: "PRESSD USERS", score: avgScore, color: tc.green, head: tc.green }
    const right = youLeft
      ? { label: "PRESSD USERS", score: avgScore, color: tc.green, head: tc.green }
      : { label: 'YOU', score: yourScore, color: tc.inkSecondary, head: tc.inkMuted }

    return (
      <View style={styles.root}>
        <AlbumBackdrop albumArtUrl={data.album_art_url} album={data.album_name} artist={data.artist} subtle />
        <SafeAreaView style={styles.screen} edges={['top']}>
          {header}
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <View style={styles.cmpHead}>
              <View style={[styles.cmpAccent, { backgroundColor: colors.green }]} />
              {data.album_art_url ? (
                <Image source={{ uri: data.album_art_url }} style={styles.cmpArt} contentFit="cover" />
              ) : (
                <View style={[styles.cmpArt, styles.artFallback]}>
                  <Text style={styles.artInitial}>{data.album_name[0]}</Text>
                </View>
              )}
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.cmpAlbumName} numberOfLines={2}>{data.album_name}</Text>
                <Text style={styles.cmpArtist} numberOfLines={1}>
                  <Text style={styles.artistLink} onPress={() => onOpenArtist(data.artist)}>{data.artist}</Text>
                  {data.year ? ` · ${data.year}` : ''}
                </Text>
                <GenreLinks genre={data.genre} subs={subs} charts genreStyle={styles.cmpGenre} subStyle={styles.cmpSubGenres} />
              </View>
            </View>

            <View
              style={[
                styles.cmpCard,
                {
                  backgroundColor: `rgba(45,106,79,${CMP_CARD_TINT})`,
                  borderColor: `rgba(45,106,79,${CMP_CARD_BORDER})`,
                },
              ]}
            >
              <View style={styles.cmpScores}>
                <View style={styles.cmpScoreCol}>
                  <Text style={[styles.cmpWho, { color: left.head }]} numberOfLines={1}>{left.label}</Text>
                  <Text style={[styles.cmpScore, { color: left.color }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>{left.score.toFixed(2)}</Text>
                </View>
                <View style={[styles.cmpDivider, { backgroundColor: 'rgba(45,106,79,0.25)' }]} />
                <View style={styles.cmpScoreCol}>
                  <Text style={[styles.cmpWho, { color: right.head }]} numberOfLines={1}>{right.label}</Text>
                  <Text style={[styles.cmpScore, { color: right.color }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>{right.score.toFixed(2)}</Text>
                </View>
              </View>

              <View style={styles.railWrap}>
                <View style={styles.rail} />
                <View style={[styles.railFill, { width: `${Math.max(pos(avgScore), pos(yourScore))}%`, backgroundColor: 'rgba(45,106,79,0.45)' }]} />
                <View style={[styles.railTick, { left: `${pos(avgScore)}%`, backgroundColor: colors.green }]} />
                <View style={[styles.railTick, { left: `${pos(yourScore)}%`, backgroundColor: colors.ink }]} />
              </View>
              <View style={styles.railAxis}>
                {[5, 6, 7, 8, 9, 10].map((n) => (
                  <Text key={n} style={styles.railAxisLabel}>{n}</Text>
                ))}
              </View>

              <CompareVerdict
                even="You landed exactly on the Pressd average."
                diff={diff}
                before="You rated this "
                after={` ${diff > 0 ? 'above' : 'below'} the Pressd average`}
                widest={widest}
              />
              <Text style={styles.cmpRaters}>
                Averaged across {cmpRaters} other {cmpRaters === 1 ? 'rater' : 'raters'}
              </Text>
            </View>

            <View style={styles.cmpTracksHead}>
              <Text style={styles.cmpTracksLabel}>TRACKS</Text>
              <Text style={styles.cmpColHead} numberOfLines={1}>
                <Text style={{ color: left.head }}>{left.label}</Text>
                <Text style={styles.cmpColSlash}> / </Text>
                <Text style={{ color: right.head }}>{right.label}</Text>
              </Text>
            </View>
            {data.tracks.map((t, i) => {
              const leftVal = youLeft ? t.your_score : otherScore(t)
              const rightVal = youLeft ? otherScore(t) : t.your_score
              return (
                <View key={`${t.title}-${i}`} style={[styles.cmpTrackRow, i > 0 && styles.cmpTrackDivider]}>
                  <Text style={styles.cmpTrackNum}>{t.track_number}</Text>
                  <Text style={styles.cmpTrackTitle} numberOfLines={1}>{t.title}</Text>
                  <Text style={[styles.cmpTrackScore, { color: left.head }]}>
                    {leftVal != null ? leftVal.toFixed(1) : '—'}
                  </Text>
                  <Text style={[styles.cmpTrackScore, { color: right.head }]}>
                    {rightVal != null ? rightVal.toFixed(1) : '—'}
                  </Text>
                </View>
              )
            })}
          </ScrollView>
        </SafeAreaView>
        {canBin && (
          <AddToBinSheet
            visible={binning}
            onClose={() => setBinning(false)}
            ownAlbumId={data.your_album_id ?? null}
            albumName={data.album_name}
            artist={data.artist}
          />
        )}
      </View>
    )
  }

  // Classic layout, showing what everyone averaged.
  return (
    <View style={styles.root}>
      <AlbumBackdrop albumArtUrl={data.album_art_url} album={data.album_name} artist={data.artist} />
      <SafeAreaView style={styles.screen} edges={['top']}>
        {header}
        <ScrollView ref={listRef} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <View style={styles.head}>
            {data.album_art_url ? (
              <Image source={{ uri: data.album_art_url }} style={styles.art} contentFit="cover" />
            ) : (
              <View style={[styles.art, styles.artFallback]}>
                <Text style={styles.artInitial}>{data.album_name[0]}</Text>
              </View>
            )}
            <Text style={styles.albumName} numberOfLines={2} onPress={() => scrollToTop(listRef)} accessibilityRole="button" accessibilityHint="Scrolls to the top">{data.album_name}</Text>
            <Text style={styles.artist} numberOfLines={1}>
              <Text style={styles.artistLink} onPress={() => onOpenArtist(data.artist)}>{data.artist}</Text>
              {data.year ? ` · ${data.year}` : ''}
            </Text>
            {upcomingDate && <Text style={styles.releaseLine}>{outLine(upcomingDate)}</Text>}
            {/* The record's Pressd page: each tag opens your own ranking in it. */}
            <GenreLinks genre={data.genre} subs={subs} charts genreStyle={styles.genre} subStyle={styles.subGenres} />
          </View>

          {/* Pressd average and — when the model has a read on it and you
              haven't rated it — your predicted score, side by side. Paired in
              one row so the dial doesn't interrupt the vertical flow. */}
          {/* What the userbase thinks against what we think you'll think —
              two readings of one album, so they share a card, a baseline and a
              type size, split by a rule rather than set as headline + footnote. */}
          <View style={styles.scoreCard}>
            <View style={styles.scoreCol}>
              {/* Sized to the column at build time; these two also guard against
                  a large system text setting, which no width maths can predict. */}
              <Text
                style={[styles.bigScore, { color: data.avg_score != null ? colors.green : colors.inkMuted }]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {data.avg_score != null ? data.avg_score.toFixed(2) : '—'}
              </Text>
              <Text style={styles.scoreLabel}>PRESSD AVG</Text>
              <Text style={styles.raterLine}>{raters}</Text>
            </View>
            {notRated && data.predicted_score != null && (
              <>
                <View style={styles.scoreDivider} />
                <View style={styles.scoreCol}>
                  <PredictedHero value={data.predicted_score} />
                  <View style={styles.forYouRow}>
                    <Star size={11} color={tc.green} fill={tc.green} strokeWidth={0} />
                    <Text style={styles.scoreLabel}>FOR YOU</Text>
                  </View>
                  <Text style={styles.raterLine}>predicted</Text>
                </View>
              </>
            )}
          </View>

          {/* You've scored it and nobody else has, so there is no comparison to
              draw — say why, and point at the thing that would create one. */}
          {data.you?.score != null && noOneElse && (
            <View style={{ marginTop: spacing.lg }}>
              <NoComparisonYet
                title={`No one else has rated ${data.album_name} :(. Recommend it to a friend!`}
              />
            </View>
          )}

          {/* Same card the personal view carries. It reads off your own copy,
              so it says why this record is on your shelf — which is worth
              knowing here too, where the decision to rate it gets made. */}
          {data.recommended_by_name && (
            <View style={styles.recCard}>
              <View style={styles.recHead}>
                <Star size={13} color={RECOMMEND} fill={RECOMMEND} />
                <Text style={styles.recFrom}>Recommended by {data.recommended_by_name}</Text>
              </View>
              {data.recommendation_note ? (
                <Text style={styles.recNote}>“{data.recommendation_note}”</Text>
              ) : null}
            </View>
          )}

          {factors.some((f) => f.value != null) && (
            <View style={styles.factorRow}>
              {factors.map((f) => (
                <View key={f.label} style={styles.factorCell}>
                  <Text style={styles.factorValue}>{f.value != null ? f.value.toFixed(1) : '—'}</Text>
                  <Text style={styles.factorLabel}>{f.label}</Text>
                </View>
              ))}
            </View>
          )}

          {/* The two ways in sit side by side rather than stacked — they're
              alternatives, not a primary with an afterthought under it. Each
              takes an equal share of the row, and a lone one spans the width on
              its own. Queueing only means anything for albums you don't hold. */}
          {upcomingDate ? (
            <View style={styles.ctaRow}>
              <Pressable
                style={({ pressed }) => [
                  styles.cta,
                  styles.ctaInRow,
                  (queued || inLibrary) && styles.ctaDone,
                  pressed && !(queued || inLibrary) && { backgroundColor: colors.greenPressed },
                ]}
                onPress={async () => {
                  if (queuing || queued || inLibrary) return
                  setQueuing(true)
                  try {
                    await onQueue()
                    setQueued(true)
                  } finally {
                    setQueuing(false)
                  }
                }}
                disabled={queuing || queued || inLibrary}
              >
                {queuing ? (
                  <VinylSpinner color="#fff" />
                ) : (
                  <Text style={styles.ctaText} numberOfLines={1}>
                    {queued || inLibrary ? 'In Library' : 'Add to Library'}
                  </Text>
                )}
              </Pressable>
            </View>
          ) : (notRated || !inLibrary) && (
            <View style={styles.ctaRow}>
              {notRated && (
                <Pressable
                  style={({ pressed }) => [styles.cta, styles.ctaInRow, pressed && { backgroundColor: colors.greenPressed }]}
                  onPress={async () => {
                    if (rating) return
                    setRating(true)
                    try {
                      await onRate()
                    } finally {
                      setRating(false)
                    }
                  }}
                  disabled={rating}
                >
                  {rating ? (
                    <VinylSpinner color="#fff" />
                  ) : (
                    <Text style={styles.ctaText} numberOfLines={1}>
                      {data.your_status === 'listening' ? 'Continue' : 'Rate now'}
                    </Text>
                  )}
                </Pressable>
              )}

              {!inLibrary && (
                <Pressable
                  style={({ pressed }) => [
                    styles.cta,
                    styles.ctaInRow,
                    queued && styles.ctaDone,
                    pressed && !queued && { backgroundColor: colors.greenPressed },
                  ]}
                  onPress={async () => {
                    if (queuing || queued) return
                    setQueuing(true)
                    try {
                      await onQueue()
                      setQueued(true)
                    } finally {
                      setQueuing(false)
                    }
                  }}
                  disabled={queuing || queued}
                >
                  {queuing ? (
                    <VinylSpinner color="#fff" />
                  ) : (
                    <Text style={styles.ctaText} numberOfLines={1}>
                      {queued ? 'Added' : 'Add to Library'}
                    </Text>
                  )}
                </Pressable>
              )}
            </View>
          )}

          {/* The record's discussion, as the copy view has it: a way in even
              before you've rated it (then a preview of its top reviews). A
              release new to Pressd has no room yet. */}
          {data.album_id != null && (
            <AlbumThoughts
              album={data.album_name}
              artist={data.artist}
              hasReview={false}
              canWriteReview={false}
              onWriteReview={() => {}}
            />
          )}

          {data.tracks.length > 0 && <Text style={styles.sectionLabel}>TRACKS</Text>}
          {data.tracks.map((t, i) => {
            const lit = highlightTrack != null && t.track_id === highlightTrack
            return (
            <View
              key={`${t.title}-${i}`}
              style={styles.trackRow}
              onLayout={lit ? (e) => scrollToRow(e.nativeEvent.layout.y) : undefined}
            >
              {lit && <HighlightWash />}
              <Text style={styles.trackNum}>{t.track_number}</Text>
              <Text style={styles.trackTitle} numberOfLines={1}>{t.title}</Text>
              <BangSkip score={t.avg_score} />
              {t.avg_score != null ? (
                <Text style={[styles.trackScore, { color: scoreColor(t.avg_score) }]}>
                  {t.avg_score.toFixed(1)}
                </Text>
              ) : (
                <Text style={styles.trackScoreEmpty}>—</Text>
              )}
            </View>
            )
          })}
        </ScrollView>
      </SafeAreaView>
      {canBin && (
        <AddToBinSheet
          visible={binning}
          onClose={() => setBinning(false)}
          ownAlbumId={data.your_album_id ?? null}
          albumName={data.album_name}
          artist={data.artist}
        />
      )}
    </View>
  )
}

/** The page's scroll view, and a one-time jump that brings a row (by its offset in
 *  the content) to the upper third of the screen — for a song opened from search. */
function useScrollToRow() {
  const listRef = useRef<ScrollView>(null)
  const done = useRef(false)
  const scrollTo = useCallback((y: number) => {
    if (done.current) return
    done.current = true
    // After the rows above it have laid out, so the offset holds.
    setTimeout(() => listRef.current?.scrollTo({ y: Math.max(0, y - WINDOW_H * 0.35), animated: true }), 300)
  }, [])
  return { listRef, scrollToRow: scrollTo }
}

/** A green wash behind the song search opened the page on, fading once it's in view. */
function HighlightWash() {
  const [fade] = useState(() => new Animated.Value(1))
  useEffect(() => {
    const run = Animated.sequence([
      Animated.delay(800),
      Animated.timing(fade, { toValue: 0, duration: 1500, useNativeDriver: true }),
    ])
    run.start()
    return () => run.stop()
  }, [fade])
  return <Animated.View pointerEvents="none" style={[styles.highlightWash, { opacity: fade }]} />
}

// A row starts revealing REVEAL_AT above the screen's foot and is fully in
// REVEAL_PX of scroll later: short, so each row snaps in rather than drifts.
const REVEAL_AT = 100
const REVEAL_PX = 64

/**
 * One track, revealed as it scrolls into view. Rows render visible until they
 * report their offset, so nothing flashes on mount — by the time a row knows
 * it sits below the fold, it's already off screen and can fade in cleanly.
 */
function TrackRow({
  song,
  scrollY,
  highlighted = false,
  onMeasure,
}: {
  song: Song
  scrollY: Animated.Value
  highlighted?: boolean
  onMeasure: (y: number) => void
}) {
  const [y, setY] = useState<number | null>(null)
  const start = (y ?? 0) - WINDOW_H + REVEAL_AT
  const progress = scrollY.interpolate({
    inputRange: [start, start + REVEAL_PX],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  })
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [26, 0] })
  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] })

  return (
    <Animated.View
      onLayout={(e) => {
        const next = e.nativeEvent.layout.y
        setY(next)
        onMeasure(next)
      }}
      style={[
        styles.trackRow,
        y == null ? null : { opacity: progress, transform: [{ translateY }, { scale }] },
      ]}
    >
      {highlighted && <HighlightWash />}
      <View style={styles.trackMain}>
        <View style={styles.trackTop}>
          <Text style={styles.trackNum}>{song.trackNumber}</Text>
          <Text style={styles.trackTitle} numberOfLines={1}>{song.title}</Text>
          <BangSkip score={song.score} />
          {song.score != null ? (
            <Text style={[styles.trackScore, { color: scoreColor(song.score) }]}>
              {song.score.toFixed(1)}
            </Text>
          ) : (
            <Text style={styles.trackScoreEmpty}>—</Text>
          )}
        </View>

      </View>
    </Animated.View>
  )
}

/** hsl(...) → hsla(..., a), so a friend's avatar color can tint a surface. */
function tint(hsl: string, alpha: number): string {
  return hsl.replace('hsl(', 'hsla(').replace(')', `, ${alpha})`)
}

// Matching your copy's tracks to theirs: same rules the server uses, so the
// two views agree about what counts as one track.

/** Clip a display name so long usernames can't blow out a column header. */
const shortName = (name: string, max: number) =>
  name.length > max ? `${name.slice(0, max - 1).trimEnd()}…` : name

/**
 * Side-by-side view shown when you and a friend have both finished rating the
 * same album: their score against yours, their review, and every track scored
 * by each of you.
 */
function FriendCompare({
  theirs,
  mine,
  owner,
  color,
  onBack,
  onOpenMine,
  onOpenAverage,
  onOpenArtist,
  showComments,
}: {
  theirs: Album
  mine: Album
  owner: { id: number; name: string; avatarUrl?: string }
  color: string
  onBack: () => void
  onOpenMine: () => void
  onOpenAverage: () => void
  onOpenArtist: (name: string) => void
  showComments: boolean
}) {
  const tc = useColors()
  const { user } = useAuth()
  const [liked, setLiked] = useState(theirs.likedByMe ?? false)

  const theirScore = theirs.score!
  const myScore = mine.score!
  const diff = theirScore - myScore

  // Pair tracks on the recording, not the title: two editions spell a song
  // differently, and a live cut can share a studio title. A song only you have
  // (the other edition's bonus track) gets a row too.
  const mineByTrack = new Map(mine.songs.filter((s) => s.trackId != null).map((s) => [s.trackId, s]))
  const byNumber = (a: Song, b: Song) => (a.trackNumber ?? 0) - (b.trackNumber ?? 0)
  const paired = new Set<number>()
  const theirRows = [...theirs.songs].sort(byNumber).map((song: Song) => {
    const match = song.trackId != null ? mineByTrack.get(song.trackId) : undefined
    if (match) paired.add(match.id)
    return { song, theirScore: song.score, myScore: match?.score ?? null }
  })
  const tracks = [
    ...theirRows,
    ...[...mine.songs].sort(byNumber).filter((s) => !paired.has(s.id))
      .map((song: Song) => ({ song, theirScore: null as number | null, myScore: song.score })),
  ]

  let widest: { title: string; gap: number } | null = null
  for (const t of tracks) {
    if (t.theirScore == null || t.myScore == null) continue
    const gap = Math.abs(t.theirScore - t.myScore)
    if (!widest || gap > widest.gap) widest = { title: t.song.title, gap }
  }

  // Both scores on one 5–10 rail, matching the Compare tab's scale.
  const pos = (v: number) => ((Math.max(5, Math.min(10, v)) - 5) / 5) * 100

  // Lower score sits on the left so the pair reads ascending; the track columns
  // follow the same order so nothing swaps places mid-page.
  const youLeft = myScore <= theirScore
  const left = youLeft
    ? { label: 'YOU', score: myScore, color: tc.inkSecondary, head: tc.inkMuted }
    : { label: shortName(owner.name, 10).toUpperCase(), score: theirScore, color, head: color }
  const right = youLeft
    ? { label: owner.name.toUpperCase(), score: theirScore, color, head: color }
    : { label: 'YOU', score: myScore, color: tc.inkSecondary, head: tc.inkMuted }


  async function like() {
    if (!user) return
    setLiked((v) => !v)
    try {
      await toggleLike(user.id, theirs.id)
    } catch {
      setLiked((v) => !v)
    }
  }

  return (
    <View style={styles.root}>
      <AlbumBackdrop albumArtUrl={theirs.albumArtUrl} album={theirs.albumName} artist={theirs.artist} subtle />
      <SafeAreaView style={styles.screen} edges={['top']}>
        <View style={styles.topBar}>
          <Pressable onPress={onBack} hitSlop={10} style={styles.backBtn}>
            <ArrowLeft size={18} color={tc.inkSecondary} />
            <Text style={styles.backText}>Back</Text>
          </Pressable>
          {/* No "{name}'s rating" tag here: the comparison below names them. The
              two ways on sit at the right, as on every album page's bar (they
              ended the page until November 2026). */}
          <View style={styles.topBarRight}>
            <Pressable style={styles.compareBtn} onPress={onOpenAverage} hitSlop={8} accessibilityRole="link">
              <Text style={styles.compareBtnText} numberOfLines={1}>Average</Text>
            </Pressable>
            <Pressable style={styles.compareBtn} onPress={onOpenMine} hitSlop={8} accessibilityRole="link">
              <Text style={styles.compareBtnText} numberOfLines={1}>My rating</Text>
            </Pressable>
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {/* Album identity: cover left, details right, accent rule in their color */}
          <View style={styles.cmpHead}>
            <View style={[styles.cmpAccent, { backgroundColor: color }]} />
            {theirs.albumArtUrl ? (
              <Image source={{ uri: theirs.albumArtUrl }} style={styles.cmpArt} contentFit="cover" />
            ) : (
              <View style={[styles.cmpArt, styles.artFallback]}>
                <Text style={styles.artInitial}>{theirs.albumName[0]}</Text>
              </View>
            )}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.cmpAlbumName} numberOfLines={2}>{theirs.albumName}</Text>
              <Text style={styles.cmpArtist} numberOfLines={1}>
                <Text style={styles.artistLink} onPress={() => onOpenArtist(theirs.artist)}>{theirs.artist}</Text>
                {theirs.year ? ` · ${theirs.year}` : ''}
              </Text>
              <GenreLinks
                genre={theirs.genre}
                subs={[theirs.subGenre1, theirs.subGenre2, theirs.subGenre3].filter(Boolean) as string[]}
                userId={theirs.userId ?? undefined}
                owner={owner.name}
                genreStyle={styles.cmpGenre}
                subStyle={styles.cmpSubGenres}
              />
            </View>
          </View>

          {/* Score comparison */}
          <View style={[styles.cmpCard, { backgroundColor: tint(color, CMP_CARD_TINT), borderColor: tint(color, CMP_CARD_BORDER) }]}>
            <View style={styles.cmpScores}>
              <View style={styles.cmpScoreCol}>
                <Text style={[styles.cmpWho, { color: left.head }]} numberOfLines={1}>{left.label}</Text>
                <Text style={[styles.cmpScore, { color: left.color }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>{left.score.toFixed(2)}</Text>
              </View>
              <View style={[styles.cmpDivider, { backgroundColor: tint(color, 0.25) }]} />
              <View style={styles.cmpScoreCol}>
                <Text style={[styles.cmpWho, { color: right.head }]} numberOfLines={1}>{right.label}</Text>
                <Text style={[styles.cmpScore, { color: right.color }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>{right.score.toFixed(2)}</Text>
              </View>
            </View>

            <View style={styles.railWrap}>
              <View style={styles.rail} />
              <View style={[styles.railFill, { width: `${Math.max(pos(theirScore), pos(myScore))}%`, backgroundColor: tint(color, 0.45) }]} />
              <View style={[styles.railTick, { left: `${pos(theirScore)}%`, backgroundColor: color }]} />
              <View style={[styles.railTick, { left: `${pos(myScore)}%`, backgroundColor: colors.ink }]} />
            </View>
            <View style={styles.railAxis}>
              {[5, 6, 7, 8, 9, 10].map((n) => (
                <Text key={n} style={styles.railAxisLabel}>{n}</Text>
              ))}
            </View>

            <CompareVerdict
              even={`You and ${owner.name} landed on exactly the same score.`}
              diff={diff}
              before={`${owner.name} rated this `}
              after={` ${diff > 0 ? 'higher' : 'lower'} than you`}
              widest={widest}
            />
          </View>

          {/* Their review */}
          {theirs.review ? (
            <View style={styles.cmpReview}>
              <Text style={[styles.cmpSection, { color }]} numberOfLines={1}>
                {shortName(owner.name, 16).toUpperCase()}'S REVIEW
              </Text>
              <Text style={styles.cmpQuote}>“{theirs.review}”</Text>
              <Pressable style={styles.cmpLike} onPress={like} hitSlop={8}>
                <Heart size={16} color={liked ? '#c0392b' : tc.inkTertiary} fill={liked ? '#c0392b' : 'transparent'} />
                <Text style={styles.cmpLikeText}>{liked ? 'Liked' : 'Like'}</Text>
              </Pressable>
            </View>
          ) : null}

          {/* Track-by-track */}
          <View style={styles.cmpTracksHead}>
            <Text style={styles.cmpTracksLabel}>TRACKS</Text>
            <Text style={styles.cmpColHead} numberOfLines={1}>
              <Text style={{ color: left.head }}>{left.label}</Text>
              <Text style={styles.cmpColSlash}> / </Text>
              <Text style={{ color: right.head }}>{right.label}</Text>
            </Text>
          </View>
          {tracks.map(({ song, theirScore: ts, myScore: ms }, i) => (
            <View key={song.id} style={[styles.cmpTrackRow, i > 0 && styles.cmpTrackDivider]}>
              <Text style={styles.cmpTrackNum}>{song.trackNumber}</Text>
              <Text style={styles.cmpTrackTitle} numberOfLines={1}>{song.title}</Text>
              <Text style={[styles.cmpTrackScore, { color: left.head }]}>
                {(youLeft ? ms : ts) != null ? (youLeft ? ms! : ts!).toFixed(1) : '—'}
              </Text>
              <Text style={[styles.cmpTrackScore, { color: right.head }]}>
                {(youLeft ? ts : ms) != null ? (youLeft ? ts! : ms!).toFixed(1) : '—'}
              </Text>
            </View>
          ))}

          {showComments && <CommentThread albumId={theirs.id} />}
        </ScrollView>
      </SafeAreaView>
    </View>
  )
}

function ReviewSection({
  album,
  editable,
  ownerId,
  editing,
  onEditingChange,
}: {
  album: Album
  editable: boolean
  /** Someone else's copy: its owner, whose review may already be on the page. */
  ownerId?: number
  editing: boolean
  onEditingChange: (v: boolean) => void
}) {
  const tc = useColors()
  // AlbumThoughts' preview of the room (same key; read from its cache, never
  // fetched here). When the owner's review is one of the three it shows, the
  // page already has it, so it isn't printed again under the tracks.
  const { data: roomPreview } = useQuery({
    queryKey: ['threadPreview', 'album', album.artist, album.albumName],
    queryFn: () => fetchThreadPreview({ subjectType: 'album', artist: album.artist, album: album.albumName }),
    enabled: false,
  })
  const shownAbove = ownerId != null && (roomPreview?.posts ?? []).slice(0, 3).some((p) => p.author.id === ownerId)

  const queryClient = useQueryClient()
  // A Modal renders in its own native hierarchy, outside the SafeAreaProvider,
  // so SafeAreaView is inert in there — the bar drew straight under the status
  // bar. Read the insets from the app's tree and apply them by hand.
  const insets = useSafeAreaInsets()
  const [draft, setDraft] = useState(album.review ?? '')
  const [busy, setBusy] = useState(false)

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ['album', album.id] })
    queryClient.invalidateQueries({ queryKey: ['feed'] })
    queryClient.invalidateQueries({ queryKey: ['reviews'] })
  }

  async function save() {
    setBusy(true)
    try {
      await saveReview(album.id, draft.trim())
      onEditingChange(false)
      invalidate()
    } finally {
      setBusy(false)
    }
  }
  async function remove() {
    setBusy(true)
    try {
      await deleteReview(album.id)
      setDraft('')
      onEditingChange(false)
      invalidate()
    } finally {
      setBusy(false)
    }
  }

  // Nothing to *show* without a review, but the component stays mounted so the
  // composer it owns can still be opened from the button beside the rating CTA.
  if (!editable && (!album.review || shownAbove)) return null

  function cancel() {
    setDraft(album.review ?? '')
    onEditingChange(false)
  }

  return (
    <View>
      {album.review ? (
        <>
          <Text style={styles.sectionLabel}>REVIEW</Text>
          <Text style={styles.reviewBody}>{album.review}</Text>
          {editable && (
            <Pressable style={styles.reviewEdit} onPress={() => { setDraft(album.review ?? ''); onEditingChange(true) }}>
              <Pencil size={13} color={tc.inkTertiary} />
              <Text style={styles.reviewEditText}>Edit review</Text>
            </Pressable>
          )}
        </>
      ) : null}

      {/* Writing happens on its own surface, over the album page. Inline, the
          box sat near the bottom of a long scroll and the keyboard covered the
          thing you were typing into. Here the field takes every point between
          the bar and the keyboard, so what you write is always in view. */}
      <Modal visible={editing} animationType="slide" onRequestClose={cancel}>
        <View style={[styles.reviewSheet, { paddingTop: insets.top }]}>
          <View style={[styles.reviewSheetBar, { borderColor: tc.border }]}>
            <Pressable onPress={cancel} hitSlop={10} disabled={busy}>
              <Text style={styles.reviewCancelText}>Cancel</Text>
            </Pressable>
            <Text style={styles.reviewSheetTitle} numberOfLines={1}>{album.albumName}</Text>
            <Pressable onPress={save} disabled={busy} hitSlop={10}>
              {busy ? (
                <VinylSpinner size="small" color={tc.green} />
              ) : (
                <Text style={styles.reviewSheetSave}>Save</Text>
              )}
            </Pressable>
          </View>

          <KeyboardAvoidingView
            style={[styles.reviewSheetBody, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          >
            <TextInput
              style={styles.reviewSheetInput}
              value={draft}
              onChangeText={setDraft}
              placeholder="Write your thoughts on this album…"
              placeholderTextColor={tc.inkMuted}
              multiline
              autoFocus
              textAlignVertical="top"
            />
            {album.review && (
              <Pressable style={styles.reviewSheetDelete} onPress={remove} disabled={busy} hitSlop={8}>
                <Trash2 size={15} color={tc.danger} />
                <Text style={styles.reviewSheetDeleteText}>Delete review</Text>
              </Pressable>
            )}
          </KeyboardAvoidingView>
        </View>
      </Modal>
    </View>
  )
}

// "Out Friday, November 14 · in 2 days" for a record whose release date is
// still ahead (YYYY-MM-DD, read as a local date so it can't slip a day).
function outLine(date: string): string {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number)
  const day = new Date(y, m - 1, d)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const n = Math.round((day.getTime() - today.getTime()) / 86400000)
  const when = day.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
  const rel = n <= 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`
  return `Out ${when} · ${rel}`
}

// The top bar's controls: the page colour at 60%.
const CHIP_BG = pageAlpha(0.6)

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  screen: { flex: 1, backgroundColor: 'transparent' },
  center: { alignItems: 'center', justifyContent: 'center' },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  // Compare and the delete control travel together at the right, so the bar
  // still reads as one edge no matter which of them is showing.
  topBarRight: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexShrink: 1, minWidth: 0 },
  backBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 },
  // Two word-labels ride this bar in the comparison; at a large text size they
  // give way rather than pushing Back off the screen.
  footDelete: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    alignSelf: 'center', marginTop: spacing.xxl, paddingVertical: spacing.sm, paddingHorizontal: spacing.md,
  },
  footDeleteText: { fontFamily: fonts.bodySemiBold, fontSize: 14, color: DANGER },
  compareBtnFlex: { flexShrink: 1, minWidth: 0 },
  backText: { fontFamily: fonts.bodyMedium, fontSize: 15, color: colors.inkSecondary },
  ownerTag: { flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 1 },
  ownerPfp: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  ownerPfpImg: { width: '100%', height: '100%' },
  ownerPfpInitial: { fontFamily: fonts.bodyBold, fontSize: 11, color: '#ffffff' },
  ownerName: { fontFamily: fonts.bodySemiBold, fontSize: 14, flexShrink: 1 },
  content: { paddingHorizontal: spacing.lg, paddingBottom: 60 },

  // ── Friend comparison view ──
  cmpHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: spacing.lg },
  cmpAccent: { width: 3, alignSelf: 'stretch', borderRadius: 2, marginVertical: 6 },
  cmpArt: { width: 92, height: 92, borderRadius: radii.lg },
  cmpAlbumName: { fontFamily: fonts.display, fontSize: 26, color: colors.ink },
  cmpArtist: { fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.inkSecondary, marginTop: 3 },
  cmpGenre: {
    fontFamily: fonts.bodyBold,
    fontSize: 11,
    letterSpacing: 1.2,
    color: colors.green,
    marginTop: 6,
    textTransform: 'uppercase',
  },
  // Same treatment as the album detail page, left-aligned for this header.
  cmpSubGenres: { fontFamily: fonts.bodyMedium, fontSize: 12, color: colors.inkTertiary, marginTop: 4 },

  cmpCard: {
    borderRadius: radii.lg,
    borderWidth: 1,
    padding: spacing.lg,
    marginTop: spacing.xl,
  },
  cmpScores: { flexDirection: 'row', alignItems: 'center' },
  cmpScoreCol: { flex: 1 },
  cmpDivider: { width: 1, alignSelf: 'stretch', marginHorizontal: spacing.md },
  cmpWho: { fontFamily: fonts.bodyBold, fontSize: 11, letterSpacing: 1.4 },
  cmpScore: { fontFamily: fonts.display, fontSize: 42, lineHeight: 48 },

  railWrap: { height: 14, justifyContent: 'center', marginTop: spacing.md },
  rail: { position: 'absolute', left: 0, right: 0, height: 5, borderRadius: 3, backgroundColor: colors.inset },
  railFill: { position: 'absolute', left: 0, height: 5, borderRadius: 3 },
  railTick: { position: 'absolute', width: 3, height: 14, borderRadius: 1.5, marginLeft: -1.5 },
  // Scale labels sit under the rail; first/last hug the ends so the 5–10 span
  // the ticks are positioned against is legible.
  railAxis: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 5 },
  railAxisLabel: { fontFamily: fonts.body, fontSize: 10, color: colors.inkMuted },
  cmpVerdict: { fontFamily: fonts.body, fontSize: 13, lineHeight: 19, color: colors.inkSecondary, marginTop: spacing.md },
  // Only the number is coloured — the sentence around it stays neutral so the
  // gradient reads as data rather than decoration.
  cmpDiff: { fontFamily: fonts.bodyBold, fontSize: 14 },
  cmpWidest: { fontFamily: fonts.body, fontSize: 13, lineHeight: 19, color: colors.inkSecondary, marginTop: 2 },

  cmpReview: { marginTop: spacing.xl },
  cmpSection: { fontFamily: fonts.bodyBold, fontSize: 11, letterSpacing: 1.2 },
  cmpQuote: { fontFamily: fonts.displayRegular, fontSize: 16, lineHeight: 25, color: colors.ink, marginTop: spacing.sm },
  cmpLike: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: spacing.md },
  cmpLikeText: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.inkTertiary },

  cmpTracksHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.xl,
    marginBottom: 2,
  },
  // Own label style (not the shared sectionLabel) so the header row isn't
  // double-margined and the column head can sit tight above the first track.
  cmpTracksLabel: { fontFamily: fonts.bodyBold, fontSize: 11, letterSpacing: 1.2, color: colors.inkTertiary },
  cmpColHead: { fontFamily: fonts.bodyBold, fontSize: 10, letterSpacing: 1 },
  cmpColSlash: { color: colors.inkTertiary },
  cmpTrackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  // Separators sit between tracks only — none against the header, none trailing.
  // No rule between songs: the row spacing sets them apart.
  cmpTrackDivider: {},
  cmpTrackNum: { fontFamily: fonts.body, fontSize: 12, color: colors.inkTertiary, width: 18 },
  cmpTrackTitle: { flex: 1, fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.ink },
  cmpTrackScore: { fontFamily: fonts.bodyBold, fontSize: 15, width: 40, textAlign: 'right' },


  head: { alignItems: 'center', marginTop: spacing.xxl },
  art: { width: 148, height: 148, borderRadius: radii.lg },
  // The owner's face on the cover's corner, ringed in the page colour.
  coverOwner: {
    position: 'absolute',
    right: -12,
    bottom: -10,
    padding: 3,
    borderRadius: (COVER_OWNER + 6) / 2,
    backgroundColor: colors.bg,
    shadowColor: '#28190a',
    shadowOpacity: 0.3,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 5 },
  },
  artFallback: { backgroundColor: colors.inset, alignItems: 'center', justifyContent: 'center' },
  artInitial: { fontFamily: fonts.display, fontSize: 56, color: colors.inkMuted },
  albumName: { fontFamily: fonts.display, fontSize: 26, color: colors.ink, textAlign: 'center', marginTop: spacing.lg },
  artist: { fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.inkSecondary, marginTop: 6, textAlign: 'center' },
  // Artist names route to the artist page — weighted darker so they read as
  // the tappable part of the line.
  artistLink: { fontFamily: fonts.bodySemiBold, color: colors.ink },
  genre: {
    fontFamily: fonts.bodyBold,
    fontSize: 11,
    letterSpacing: 1.2,
    color: colors.green,
    marginTop: spacing.sm,
    textTransform: 'uppercase',
  },
  releaseLine: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 13,
    color: colors.green,
    marginTop: spacing.sm,
    textAlign: 'center',
  },
  subGenres: {
    fontFamily: fonts.bodyMedium,
    fontSize: 12,
    color: colors.inkSecondary,
    marginTop: 5,
    textAlign: 'center',
  },

  // These three sit directly on the album backdrop. A 10% tint washed out over
  // busy artwork; a light fill read as a white cell stamped on the art. The
  // middle ground is a stronger tint of their own colour plus a border, so the
  // artwork still shows through the control.
  compareBtn: {
    backgroundColor: CHIP_BG,
    // A veil of the page colour, with a soft shadow, so the controls stand off
    // the cover's wash behind the bar without sitting on it as solid tiles
    // (Jack, November 2026: between the old tint and an opaque chip).
    shadowColor: '#1c1917',
    shadowOpacity: 0.1,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    borderRadius: radii.pill,
    paddingHorizontal: 14,
    // Matches the 34pt icon buttons beside it so the cluster sits on one line
    // rather than three controls of three heights.
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  compareBtnText: { fontFamily: fonts.bodyBold, fontSize: 13, color: colors.green },
  shareBtn: {
    width: 34,
    height: 34,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: CHIP_BG,
    // A veil of the page colour, with a soft shadow, so the controls stand off
    // the cover's wash behind the bar without sitting on it as solid tiles
    // (Jack, November 2026: between the old tint and an opaque chip).
    shadowColor: '#1c1917',
    shadowOpacity: 0.1,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  // A warm glow around the cover rather than a stroke on it. A border sits on
  // the artwork and reads as a frame someone put there; light coming off the
  // edges belongs to the record. Zero offset so it radiates evenly instead of
  // falling to one side like a drop shadow.
  //
  // backgroundColor is load-bearing, not decoration: without an opaque
  // background iOS has no path to cast from and draws nothing at all.
  artGlow: {
    width: 148,
    height: 148,
    borderRadius: radii.lg,
    backgroundColor: colors.inset,
    shadowColor: RECOMMEND,
    shadowOpacity: 0.9,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 0 },
    // Android has no shadow colour, so elevation would render a grey drop
    // shadow rather than an orange halo — left off deliberately.
  },
  recCard: {
    backgroundColor: colors.warnSoft,
    borderWidth: 1,
    borderColor: 'rgba(249,115,22,0.30)',
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    marginTop: spacing.lg,
  },
  recHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  recPfp: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  recPfpImg: { width: '100%', height: '100%' },
  recPfpInitial: { fontFamily: fonts.bodyBold, fontSize: 14, color: '#ffffff' },
  recFrom: { fontFamily: fonts.bodySemiBold, fontSize: 13.5, color: '#c2410c' },
  recWhen: { fontFamily: fonts.body, fontSize: 11.5, color: '#c2410c', opacity: 0.75, marginTop: 1 },
  recNote: {
    fontFamily: fonts.body,
    fontSize: 14,
    lineHeight: 21,
    color: colors.inkSecondary,
    marginTop: spacing.sm,
  },
  recNoNote: {
    fontFamily: fonts.body,
    fontSize: 13,
    fontStyle: 'italic',
    color: colors.inkTertiary,
    marginTop: spacing.sm,
  },
  // Only while it's unrated — once you've scored it, telling you to score it is
  // noise, and the sender can already see the result.
  recNudge: {
    fontFamily: fonts.bodySemiBold,
    fontSize: 12.5,
    color: '#c2410c',
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(249,115,22,0.30)',
  },
  // Same shape as Share, in the recommendation orange rather than the brand
  // green, so the two read as siblings without reading as the same action.
  recommendBtn: {
    width: 34,
    height: 34,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: CHIP_BG,
    // A veil of the page colour, with a soft shadow, so the controls stand off
    // the cover's wash behind the bar without sitting on it as solid tiles
    // (Jack, November 2026: between the old tint and an opaque chip).
    shadowColor: '#1c1917',
    shadowOpacity: 0.1,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  deleteBtn: {
    width: 34,
    height: 34,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: CHIP_BG,
    // A veil of the page colour, with a soft shadow, so the controls stand off
    // the cover's wash behind the bar without sitting on it as solid tiles
    // (Jack, November 2026: between the old tint and an opaque chip).
    shadowColor: '#1c1917',
    shadowOpacity: 0.1,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  raterLine: { fontFamily: fonts.body, fontSize: 12, color: colors.inkTertiary, marginTop: 4 },

  // Average and prediction share one card. A single column centres itself when
  // there's no prediction to pair it with.
  scoreCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    // No fill and no frame — the album wash behind carries the block, and a
    // white panel stamped over the artwork was fighting it.
    paddingVertical: spacing.lg,
    marginTop: spacing.xl,
  },
  scoreCol: { flex: 1, alignItems: 'center' },
  // Stops short of the card's padding so it reads as a rule between two
  // readings, not a wall between two boxes.
  scoreDivider: { width: 1, alignSelf: 'stretch', marginVertical: 4, backgroundColor: colors.border },
  forYouRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  cmpRaters: { fontFamily: fonts.body, fontSize: 12, color: colors.inkTertiary, marginTop: 4 },

  failTitle: { fontFamily: fonts.display, fontSize: 22, color: colors.ink, textAlign: 'center' },
  failBody: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.inkTertiary,
    textAlign: 'center',
    lineHeight: 20,
    marginTop: spacing.sm,
    paddingHorizontal: spacing.xl,
  },
  failBtn: {
    backgroundColor: colors.green,
    borderRadius: radii.md,
    paddingHorizontal: 24,
    paddingVertical: 12,
    marginTop: spacing.lg,
  },
  failBtnText: { fontFamily: fonts.bodySemiBold, fontSize: 15, color: '#fff' },

  scoreBlock: { alignItems: 'center', marginTop: spacing.xl },
  bigScore: { fontFamily: fonts.display, fontSize: SCORE_SIZE, lineHeight: SCORE_LINE },
  scoreLabel: { fontFamily: fonts.bodyBold, fontSize: 11, letterSpacing: 1.4, color: colors.green },

  factorRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing.xl },
  factorCell: { alignItems: 'center', flex: 1 },
  factorValue: { fontFamily: fonts.bodyBold, fontSize: 17, color: colors.ink },
  factorLabel: { fontFamily: fonts.bodyMedium, fontSize: 10, color: colors.inkSecondary, marginTop: 2 },

  ctaRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xl },
  copyError: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.danger, textAlign: 'center', marginTop: spacing.sm },
  // The standalone button — Edit rating on a finished album. Owns its own top
  // margin, since nothing wraps it.
  cta: {
    flexDirection: 'row',
    gap: spacing.sm,
    backgroundColor: colors.green,
    borderRadius: radii.lg,
    paddingVertical: 15,
    paddingHorizontal: spacing.md,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.xl,
  },
  // Paired inside ctaRow, which supplies the margin for both.
  ctaInRow: { flex: 1, marginTop: 0 },
  // Shelved: holds the button's shape so the row doesn't reflow under the tap,
  // but stops reading as something still to press.
  ctaDone: { backgroundColor: colors.inkMuted },
  ctaText: { fontFamily: fonts.bodySemiBold, fontSize: 15, color: '#fff', textAlign: 'center' },

  sectionLabel: {
    fontFamily: fonts.labelBold,
    fontSize: 11,
    letterSpacing: 1.2,
    color: colors.inkTertiary,
    marginTop: spacing.xl,
    marginBottom: spacing.sm,
  },
  trackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  highlightWash: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: -spacing.sm,
    right: -spacing.sm,
    borderRadius: radii.sm,
    backgroundColor: colors.greenSoft,
  },
  trackMain: { flex: 1, minWidth: 0 },
  trackTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  trackNum: { fontFamily: fonts.body, fontSize: 12, color: colors.inkTertiary, width: 20 },
  trackTitle: { flex: 1, fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.ink },
  trackScore: { fontFamily: fonts.bodyBold, fontSize: 15 },
  trackScoreEmpty: { fontFamily: fonts.body, fontSize: 15, color: colors.inkTertiary },

  reviewBody: { fontFamily: fonts.body, fontSize: 15, color: colors.inkSecondary, lineHeight: 22 },
  // The write-a-review sheet: a full surface over the album page, so the field
  // can own everything between the bar and the keyboard.
  reviewSheet: { flex: 1, backgroundColor: colors.bg },
  reviewSheetBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
  },
  reviewSheetTitle: {
    flex: 1,
    textAlign: 'center',
    fontFamily: fonts.bodySemiBold,
    fontSize: 15,
    color: colors.ink,
  },
  reviewSheetSave: { fontFamily: fonts.bodySemiBold, fontSize: 15, color: colors.green },
  reviewSheetBody: { flex: 1, paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  // flex rather than a fixed height: whatever the keyboard leaves is the field.
  reviewSheetInput: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: 16,
    lineHeight: 24,
    color: colors.ink,
  },
  reviewSheetDelete: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: spacing.md,
  },
  reviewSheetDeleteText: { fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.danger },

  reviewCancelText: { fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.inkTertiary },
  reviewEdit: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: spacing.sm },
  reviewEditText: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.inkTertiary },
})
