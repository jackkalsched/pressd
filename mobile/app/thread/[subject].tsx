// A discussion thread on one subject — a record, an artist, or a track.
// Userbase-wide, unlike the rest of the social surface: this is where people
// who have heard the same thing argue about it. Reading and posting need the
// same thing (you finished it), so a locked thread shows the lock instead of
// its contents. .claude/rules/threads-reviews-likes.md
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { AccessibilityInfo, Animated, DynamicColorIOS, Alert, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type View as RNView } from 'react-native'
import VinylSpinner from '../../components/VinylSpinner'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Image } from 'expo-image'
import MaskedView from '@react-native-masked-view/masked-view'
import { LinearGradient } from 'expo-linear-gradient'
import * as Clipboard from 'expo-clipboard'
import * as haptics from '../../lib/haptics'
import { ArrowLeft, ChevronDown, ChevronUp, FileText, Lock, Send, Trash2, Triangle } from 'lucide-react-native'
import {
  copyAlbumToLibrary,
  createThreadPost,
  fetchThreadPosts,
  fetchThreadPreview,
  flagSpoiler,
  reportPost,
  deletePost,
  replyToPost,
  resolveThread,
  fetchReplies,
} from '../../lib/api'
import {
  type DiscussionPost,
  type SubjectRef,
  type SubjectType,
  type ThreadSort,
  type ThreadSummary,
} from '@pressd/shared/types'
import AnchoredMenu from '../../components/AnchoredMenu'
import Avatar from '../../components/Avatar'
import FullReviewSheet from '../../components/FullReviewSheet'
import { useOpenProfile } from '../../lib/useOpenProfile'
import ReactionBar from '../../components/ReactionBar'
import { MentionText, useMentionPicker } from '../../components/Mentions'
import { replyDraft as addressedTo } from '@pressd/shared/mentions'
import VoteButtons, { ReplyBubble } from '../../components/VoteButtons'
import { threadKey } from '../../lib/refresh'
import { FlightTarget, useFlightLand, useFlightPhase } from '../../components/CoverFlight'
import { colors, fonts, radii, spacing, NUM_SCALE_CAP, useColors, useScoreColor, scoreColor } from '../../theme/tokens'

// Matches the red For You uses for a worst track.
const DOWN = '#e0492b'

const SORTS: { key: ThreadSort; label: string }[] = [
  { key: 'popular', label: 'Popular' },
  { key: 'newest', label: 'Newest' },
  { key: 'all', label: 'All time' },
]

// What each locked state should say. The gate exists to make the room worth
// entering, so the copy has to read as an invitation rather than a refusal.
const LOCKED_COPY: Record<string, string> = {
  rate_album: 'Rate this record to read every review and join the conversation.',
}

export default function ThreadScreen() {
  const scrollRef = useRef<ScrollView>(null)
  const tc = useColors()
  const { subject, artist, album, title, post: postParam, flight: flightParam, art: artParam } = useLocalSearchParams<{
    subject: string
    artist?: string
    album?: string
    title?: string
    /** Arriving from the rating reveal: the cover flight this page's cover catches. */
    flight?: string
    /** The record's cover, so it is drawn (and catches the flight) before the thread loads. */
    art?: string
    /** Arriving from a review's reply count (For You): scroll to this post. */
    post?: string
  }>()
  const linkedPost = Number(postParam) || null
  const scrolledTo = useRef<number | null>(null)
  const scrollToPost = useCallback((id: number, y: number) => {
    if (scrolledTo.current === id) return
    scrolledTo.current = id
    // After the posts above it have laid out, so the offset holds.
    setTimeout(() => scrollRef.current?.scrollTo({ y: Math.max(0, y - spacing.xl), animated: true }), 300)
  }, [])
  const router = useRouter()
  const queryClient = useQueryClient()
  const insets = useSafeAreaInsets()
  // The composer has to clear the home indicator, but only while the keyboard
  // is down — KeyboardAvoidingView already lifts the bar by the keyboard's
  // height, and the inset on top of that leaves a strip of background floating
  // above the keys.
  const [keyboardUp, setKeyboardUp] = useState(false)

  // A reply is written in a box right under the post it answers, not in the
  // bar at the foot (Jack, November 2026). Once the keyboard is up, the list
  // scrolls just far enough to keep that box above it.
  const offset = useRef(0)
  const keyboardTop = useRef<number | null>(null)
  const replyBox = useRef<RNView | null>(null)
  const liftReplyBox = useCallback(() => {
    setTimeout(() => {
      const top = keyboardTop.current
      if (top == null) return
      replyBox.current?.measureInWindow((_x, y, _w, h) => {
        const over = y + h + spacing.md - top
        if (over > 0) scrollRef.current?.scrollTo({ y: offset.current + over, animated: true })
      })
    }, 80) // after KeyboardAvoidingView has re-laid the list out
  }, [])
  useEffect(() => {
    const show = Keyboard.addListener('keyboardWillShow', () => setKeyboardUp(true))
    const hide = Keyboard.addListener('keyboardWillHide', () => setKeyboardUp(false))
    const shown = Keyboard.addListener('keyboardDidShow', (e) => {
      keyboardTop.current = e.endCoordinates.screenY
      liftReplyBox()
    })
    const hidden = Keyboard.addListener('keyboardDidHide', () => { keyboardTop.current = null })
    return () => { show.remove(); hide.remove(); shown.remove(); hidden.remove() }
  }, [liftReplyBox])
  const composerPad = keyboardUp ? spacing.md : Math.max(insets.bottom, spacing.md)
  const [sort, setSort] = useState<ThreadSort>('popular')
  const [draft, setDraft] = useState('')
  const [replyTo, setReplyTo] = useState<DiscussionPost | null>(null)
  // Its own draft, so starting a reply doesn't eat a post being written below.
  const [replyDraft, setReplyDraft] = useState('')

  const ref: SubjectRef = {
    subjectType: (subject as SubjectType) ?? 'album',
    artist: artist || undefined,
    album: album || undefined,
  }
  const key = threadKey(ref.subjectType, ref.artist, ref.album)

  const { data: meta, isLoading: metaLoading } = useQuery({
    queryKey: key,
    queryFn: () => resolveThread(ref),
  })

  const threadId = meta?.threadId ?? null
  const { data: page, isLoading: postsLoading } = useQuery({
    queryKey: ['threadPosts', threadId, sort],
    queryFn: () => fetchThreadPosts(threadId!, sort),
    // Only once there is a thread and this viewer has earned it — asking for a
    // locked thread's posts would 403, and there is nothing to show anyway.
    enabled: !!threadId && !!meta?.canRead,
  })

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['thread'] })
    queryClient.invalidateQueries({ queryKey: ['threadPosts'] })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, subject, artist, album])

  const send = useMutation({
    mutationFn: async () => {
      const body = (replyTo ? replyDraft : draft).trim()
      if (!body) return
      if (replyTo) await replyToPost(replyTo.id, body)
      else await createThreadPost(ref, body)
    },
    onSuccess: () => {
      if (replyTo) {
        queryClient.invalidateQueries({ queryKey: ['replies', replyTo.id] })
        setReplyDraft('')
        setReplyTo(null)
      } else {
        setDraft('')
      }
      haptics.light()
      invalidate()
    },
    onError: (e: Error) => Alert.alert('Could not post', e.message),
  })

  const postPicker = useMentionPicker(threadId, draft, setDraft)
  const replyPicker = useMentionPicker(threadId, replyDraft, setReplyDraft)

  const posts = page?.posts ?? []
  const locked = meta && !meta.canRead

  // Arriving from the rating reveal: the top bar's cover catches the flying
  // cover, and the room opens around it once it has landed.
  const flightKey = flightParam || null
  const artUrl = meta?.artUrl ?? artParam ?? null
  useFlightLand(flightKey, artUrl ? true : metaLoading ? false : 'none')
  const flightPhase = useFlightPhase(flightKey)
  const roomOpen = flightPhase == null || flightPhase === 'landed'
  const [room] = useState(() => new Animated.Value(flightKey ? 0 : 1))
  useEffect(() => {
    if (!roomOpen) return
    Animated.timing(room, { toValue: 1, duration: 420, useNativeDriver: true }).start()
  }, [roomOpen, room])

  return (
    <View style={styles.root}>
      <SafeAreaView style={styles.screen} edges={['top']}>
        <View style={styles.topBar}>
          <Pressable onPress={() => router.back()} hitSlop={10} style={styles.backBtn}>
            <ArrowLeft size={18} color={tc.inkSecondary} />
          </Pressable>
          {/* The record opens its Pressd page (the community view, by name). */}
          <Pressable
            style={styles.topRecord}
            disabled={subject !== 'album' || !album}
            onPress={() => router.push({
              pathname: '/album/[id]',
              // The id segment goes unused once name and artist are present.
              params: { id: '0', name: album!, ...(artist ? { artist } : {}) },
            })}
            accessibilityRole="link"
            accessibilityLabel={`Open ${meta?.title || title || 'the album'} on Pressd`}
          >
            {artUrl ? (
              flightKey ? (
                <FlightTarget flightKey={flightKey} style={styles.artBox} clipStyle={styles.artClip}>
                  <Image source={{ uri: artUrl }} style={styles.artFill} contentFit="cover" />
                </FlightTarget>
              ) : (
                <Image source={{ uri: artUrl }} style={styles.art} contentFit="cover" />
              )
            ) : null}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.topTitle} numberOfLines={1}>
                {meta?.title || title || 'Discussion'}
              </Text>
              {!!meta?.subtitle && (
                <Text style={styles.topSub} numberOfLines={1}>{meta.subtitle}</Text>
              )}
            </View>
          </Pressable>
        </View>

        <Animated.View style={{ flex: 1, opacity: room }}>
        {metaLoading ? (
          <ThreadSkeleton withSorts />
        ) : locked ? (
          <LockedRoom subject={ref} reason={meta?.lockedReason ?? null} scrollRef={scrollRef} />
        ) : (
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            keyboardVerticalOffset={8}
          >
            <ScrollView
              ref={scrollRef}
              contentContainerStyle={styles.list}
              onScroll={(e) => { offset.current = e.nativeEvent.contentOffset.y }}
              scrollEventThrottle={16}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {page?.summary && <Summary summary={page.summary} />}

              {/* The filters sit under the record's numbers, at the head of the posts
                  they sort (Jack, December 2026). */}
              <View style={styles.sortRow}>
                <View style={styles.sortChips}>
                  {SORTS.map((s) => (
                    <Pressable
                      key={s.key}
                      onPress={() => setSort(s.key)}
                      style={[styles.sortChip, sort === s.key && [styles.sortChipOn, { borderColor: tc.ink }]]}
                    >
                      <Text style={[styles.sortText, sort === s.key && styles.sortTextOn]}>
                        {s.label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
                {/* Sits out here rather than in the summary card: it describes the
                    room, not the record, and the card is for the record. */}
                {!!page?.summary && (
                  <Text style={styles.raterCount} maxFontSizeMultiplier={NUM_SCALE_CAP}>
                    {page.summary.raters} {page.summary.raters === 1 ? 'rater' : 'raters'}
                  </Text>
                )}
              </View>

              {postsLoading && threadId ? (
                <ThreadSkeleton />
              ) : posts.length === 0 ? (
                <Text style={styles.empty}>
                  Nobody has said anything yet. Be the first.
                </Text>
              ) : (
                posts.map((p) => (
                  <PostRow
                    key={p.id}
                    post={p}
                    highlighted={p.id === linkedPost}
                    onLayoutY={p.id === linkedPost ? (y) => scrollToPost(p.id, y) : undefined}
                    onChanged={invalidate}
                    onReply={(post) => {
                      // A reply starts addressed to the post's author; your own
                      // post isn't addressed to you (canDelete is true only on yours).
                      if (replyTo?.id !== post.id) setReplyDraft(addressedTo('', post.canDelete ? null : post.author?.name))
                      setReplyTo(post)
                    }}
                    replyBox={replyTo?.id === p.id ? (
                      <View ref={replyBox} style={styles.inlineReply}>
                        <View style={styles.replyBanner}>
                          <Text style={styles.replyBannerText} numberOfLines={1}>
                            Replying to {p.author?.name ?? 'this post'}
                          </Text>
                          <Pressable onPress={() => { setReplyTo(null); setReplyDraft('') }} hitSlop={10}>
                            <Text style={styles.replyCancel}>Cancel</Text>
                          </Pressable>
                        </View>
                        {replyPicker.list}
                        <View style={styles.composerRow}>
                          <TextInput
                            style={styles.input}
                            value={replyDraft}
                            onChangeText={setReplyDraft}
                            onSelectionChange={replyPicker.onSelectionChange}
                            onFocus={liftReplyBox}
                            placeholder="Write a reply…"
                            placeholderTextColor={tc.inkMuted}
                            multiline
                            maxLength={4000}
                            autoFocus
                          />
                          <Pressable
                            onPress={() => send.mutate()}
                            disabled={!replyDraft.trim() || send.isPending}
                            style={[styles.sendBtn, (!replyDraft.trim() || send.isPending) && styles.sendOff]}
                            hitSlop={8}
                          >
                            <Send size={17} color={replyDraft.trim() ? '#fff' : tc.inkMuted} />
                          </Pressable>
                        </View>
                      </View>
                    ) : null}
                  />
                ))
              )}
            </ScrollView>

            {/* The foot bar is for new posts; a reply has its box under its post. */}
            {meta?.canPost && !replyTo && (
              <View style={[[styles.composer, { borderColor: tc.border }], { paddingBottom: composerPad }]}>
                {postPicker.list}
                <View style={styles.composerRow}>
                  <TextInput
                    style={styles.input}
                    value={draft}
                    onChangeText={setDraft}
                    onSelectionChange={postPicker.onSelectionChange}
                    placeholder="Say something about this record…"
                    placeholderTextColor={tc.inkMuted}
                    multiline
                    maxLength={4000}
                  />
                  <Pressable
                    onPress={() => send.mutate()}
                    disabled={!draft.trim() || send.isPending}
                    style={[styles.sendBtn, (!draft.trim() || send.isPending) && styles.sendOff]}
                    hitSlop={8}
                  >
                    <Send size={17} color={draft.trim() ? '#fff' : tc.inkMuted} />
                  </Pressable>
                </View>
              </View>
            )}
          </KeyboardAvoidingView>
        )}
        </Animated.View>
      </SafeAreaView>
    </View>
  )
}

// The room while it loads (Jack's request, December 2026): the shape of the
// sort chips and a few posts, pulsing, rather than a spinner, so arriving from
// the rating reveal lands in something that already looks like the discussion.
// Still under Reduce Motion.
function ThreadSkeleton({ withSorts = false }: { withSorts?: boolean }) {
  const tc = useColors()
  const [pulse] = useState(() => new Animated.Value(0.55))
  useEffect(() => {
    let loop: Animated.CompositeAnimation | null = null
    AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (reduce) return
      loop = Animated.loop(Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.55, duration: 700, useNativeDriver: true }),
      ]))
      loop.start()
    }).catch(() => {})
    return () => loop?.stop()
  }, [pulse])
  const bar = (width: number | `${number}%`, height = 12) => (
    <View style={[styles.skelBar, { width, height, backgroundColor: tc.inset }]} />
  )
  return (
    <Animated.View
      style={{ opacity: pulse }}
      accessibilityLabel="Loading the discussion"
      accessible
    >
      {withSorts && (
        <View style={styles.sortRow}>
          <View style={styles.sortChips}>
            {[64, 74, 66].map((w, i) => (
              <View key={i} style={[styles.skelBar, { width: w, height: 30, borderRadius: radii.pill, backgroundColor: tc.inset }]} />
            ))}
          </View>
        </View>
      )}
      <View style={withSorts ? styles.list : undefined}>
        {[0.92, 0.7, 0.84, 0.6].map((w, i) => (
          <View key={i} style={[styles.post, { borderBottomColor: tc.border }]}>
            <View style={styles.skelHead}>
              <View style={[styles.skelAvatar, { backgroundColor: tc.inset }]} />
              {bar(96)}
              <View style={{ flex: 1 }} />
              {bar(34, 18)}
            </View>
            <View style={styles.skelLines}>
              {bar('100%')}
              {bar(`${Math.round(w * 100)}%`)}
            </View>
          </View>
        ))}
      </View>
    </Animated.View>
  )
}

/** A room the reader hasn't earned yet: its three most popular reviews,
 *  clipped and read-only (discussions.thread_preview), then the lock and the
 *  way in — Rate now on your copy of the record, or on a copy cloned from
 *  someone else's, as the community view's Rate now does. A record that can't
 *  be rated yet (no songs, or not out) offers Add to Library instead. */
function LockedRoom({
  subject,
  reason,
  scrollRef,
}: {
  subject: SubjectRef
  reason: string | null
  scrollRef: RefObject<ScrollView | null>
}) {
  const tc = useColors()
  const router = useRouter()
  const queryClient = useQueryClient()
  const openProfile = useOpenProfile()
  const [busy, setBusy] = useState(false)
  const previewKey = ['threadPreview', subject.subjectType, subject.artist ?? '', subject.album ?? '']
  const { data: preview, isLoading } = useQuery({
    queryKey: previewKey,
    queryFn: () => fetchThreadPreview(subject),
  })

  const posts = preview?.posts ?? []
  const mine = preview?.yourCopy ?? null
  const source = preview?.source ?? null
  const action: 'rate' | 'continue' | 'add' | null = mine
    ? (mine.canRate ? (mine.status === 'listening' ? 'continue' : 'rate') : null)
    : source
      ? (source.canRate ? 'rate' : 'add')
      : null

  async function go() {
    if (busy || !action) return
    haptics.light()
    if (mine) {
      router.push({ pathname: '/rate/[id]', params: { id: String(mine.id) } })
      return
    }
    setBusy(true)
    try {
      const copy = await copyAlbumToLibrary(source!.albumId, action === 'add' ? 'to_listen' : 'listening')
      queryClient.invalidateQueries({ queryKey: ['albums'] })
      if (action === 'add') {
        haptics.success()
        await queryClient.invalidateQueries({ queryKey: previewKey })
      } else {
        router.push({ pathname: '/rate/[id]', params: { id: String(copy.id) } })
      }
    } catch {
      Alert.alert(action === 'add' ? 'Couldn’t add this album' : 'Couldn’t open this album to rate', 'Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <ScrollView ref={scrollRef} contentContainerStyle={styles.lockedList} showsVerticalScrollIndicator={false}>
      {isLoading ? (
        <VinylSpinner size={48} style={{ marginTop: spacing.xl }} />
      ) : posts.length > 0 && (
        <>
          <Text style={styles.lockedHeading}>TOP REVIEWS</Text>
          {/* The reviews fade into the page — the room goes on past what you can
              read — and "Not yet" waits where they give out. */}
          <MaskedView
            maskElement={
              <LinearGradient
                style={StyleSheet.absoluteFill}
                colors={['black', 'black', 'transparent']}
                locations={[0, 0.35, 1]}
              />
            }
          >
          {posts.map((p) => (
            <View key={p.id} style={[styles.post, { borderColor: tc.border }]}>
              <View style={styles.postHead}>
                <Pressable
                  style={styles.authorLink}
                  onPress={() => openProfile(p.author.id)}
                  accessibilityRole="button"
                  accessibilityLabel={`View ${p.author.name}'s profile`}
                >
                  <Avatar name={p.author.name} avatarUrl={p.author.avatarUrl} size={30} />
                  <Text style={styles.postAuthor} numberOfLines={1}>{p.author.name}</Text>
                </Pressable>
                {p.author.score != null && (
                  <Text
                    style={[styles.postScore, { color: scoreColor(p.author.score) }]}
                    maxFontSizeMultiplier={NUM_SCALE_CAP}
                  >
                    {p.author.score.toFixed(2)}
                  </Text>
                )}
              </View>
              <Text style={styles.postBody} numberOfLines={4}><MentionText body={p.body} mentions={p.mentions} /></Text>
            </View>
          ))}
          </MaskedView>
        </>
      )}

      <View style={[styles.lockedBox, posts.length > 0 && styles.lockedBoxUnder]}>
        <Lock size={28} color={tc.inkMuted} />
        <Text style={styles.lockedTitle}>Not yet</Text>
        <Text style={styles.lockedBody}>
          {LOCKED_COPY[reason ?? ''] ?? 'This thread is not open to you yet.'}
        </Text>
        {action && (
          <Pressable
            onPress={go}
            disabled={busy}
            style={({ pressed }) => [styles.rateBtn, (pressed || busy) && { opacity: 0.8 }]}
            accessibilityRole="button"
          >
            {busy ? (
              <VinylSpinner size={18} />
            ) : (
              <Text style={styles.rateBtnText}>
                {action === 'continue' ? 'Continue rating' : action === 'add' ? 'Add to Library' : 'Rate now'}
              </Text>
            )}
          </Pressable>
        )}
      </View>
    </ScrollView>
  )
}

/** The record's numbers, above the conversation.
 *
 *  Three facts and no sentence: what the room scored it, and the tracks it
 *  most and least agreed on. This used to be a seeded Press'd post writing the
 *  same thing out in prose, which went stale the moment anyone rated the album
 *  and had to be regenerated by hand. Read fresh every time now.
 */
function Summary({ summary }: { summary: ThreadSummary }) {
  const sc = useScoreColor()
  const tc = useColors()
  // Every track's room average, behind a toggle: fifteen rows above the
  // conversation would push the room off the screen.
  const [open, setOpen] = useState(false)
  const best = summary.topTrack?.title
  const worst = summary.bottomTrack?.title

  return (
    <View style={[styles.summaryWrap, { borderColor: tc.border }]}>
      <View style={styles.summary}>
        <Text
          style={[styles.summaryValue, { color: scoreColor(summary.meanScore) }]}
          maxFontSizeMultiplier={NUM_SCALE_CAP}
        >
          {summary.meanScore.toFixed(2)}
        </Text>

        <View style={styles.summaryTracks}>
          {summary.topTrack && <SummaryTrack best track={summary.topTrack} />}
          {summary.bottomTrack && <SummaryTrack best={false} track={summary.bottomTrack} />}
        </View>
      </View>

      {summary.tracks.length > 1 && (
        <>
          <Pressable onPress={() => setOpen((o) => !o)} hitSlop={8} style={[styles.disclosure, styles.everyToggle]}>
            <Text style={styles.replyToggle}>{open ? 'Hide tracks' : 'See all tracks'}</Text>
            {open ? <ChevronUp size={13} color={tc.green} /> : <ChevronDown size={13} color={tc.green} />}
          </Pressable>
          {open && (
            <View style={styles.everyList}>
              {summary.tracks.map((t, i) => {
                const mark = t.title === best ? 'best' : t.title === worst ? 'worst' : null
                const color = sc(t.score)
                return (
                  <View key={`${t.trackNumber ?? 'x'}-${t.title}`} style={styles.everyRow}>
                    <Text style={styles.everyNum} maxFontSizeMultiplier={NUM_SCALE_CAP}>{t.trackNumber ?? i + 1}</Text>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <View style={styles.everyTop}>
                        <Text style={[styles.everyTitle, mark && styles.everyTitleMarked]} numberOfLines={1}>
                          {t.title}
                        </Text>
                        {mark && (
                          <View style={mark === 'best' ? undefined : { transform: [{ rotate: '180deg' }] }}>
                            <Triangle size={9} color={mark === 'best' ? tc.green : DOWN} />
                          </View>
                        )}
                        {/* Only when it differs from the album's count: a song
                            some raters skipped has fewer voices behind it. */}
                        {t.raters < summary.raters && (
                          <Text style={styles.everyRaters} maxFontSizeMultiplier={NUM_SCALE_CAP}>
                            {t.raters} {t.raters === 1 ? 'rater' : 'raters'}
                          </Text>
                        )}
                      </View>
                      <View style={styles.everyBar}>
                        <View style={[styles.everyBarFill, { width: `${t.score * 10}%`, backgroundColor: color }]} />
                      </View>
                    </View>
                    <Text style={[styles.everyScore, { color }]} maxFontSizeMultiplier={NUM_SCALE_CAP}>
                      {t.score.toFixed(1)}
                    </Text>
                  </View>
                )
              })}
            </View>
          )}
        </>
      )}
    </View>
  )
}

/** The app already marks a best and worst track with a green triangle up and a
 *  red one down (For You's review cells do it). Same shapes and colours here so
 *  the mark means one thing everywhere — outlined rather than filled, since
 *  these are the room's picks and not the reader's own. */
function SummaryTrack({ best, track }: { best: boolean; track: { title: string; score: number } }) {
  const tc = useColors()
  return (
    <View style={styles.summaryTrack}>
      <View style={best ? undefined : { transform: [{ rotate: '180deg' }] }}>
        <Triangle size={11} color={best ? tc.green : DOWN} />
      </View>
      <Text style={styles.summaryTrackTitle} numberOfLines={1}>{track.title}</Text>
      <Text
        style={[styles.summaryTrackScore, { color: scoreColor(track.score) }]}
        maxFontSizeMultiplier={NUM_SCALE_CAP}
      >
        {track.score.toFixed(1)}
      </Text>
    </View>
  )
}

/** Run `fn` once an AnchoredMenu has finished closing. The menu is a native
 *  modal that stays mounted through its ~110ms fade, and on iOS dismissing a
 *  modal takes down anything presented over it — so a sheet opened straight
 *  from the menu's select would flash and vanish. */
function afterMenu(fn: () => void) {
  setTimeout(fn, 180)
}

/** Someone's full rating of the record — beside the score on a post, and on a
 *  reply. A tap opens it straight away (FullReviewSheet). */
function FullReviewPill({
  name,
  onOpen,
  compact = false,
}: {
  name: string
  onOpen: () => void
  compact?: boolean
}) {
  const tc = useColors()
  return (
    <Pressable
      onPress={onOpen}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={`${name}'s full review`}
      style={({ pressed }) => pressed && { opacity: 0.5 }}
    >
      <FileText size={compact ? 14 : 16} color={tc.inkMuted} />
    </Pressable>
  )
}

/** A green wash behind the post a link opened the room on, fading once it's in
 *  view — the album page's song highlight, on a post. */
function PostWash() {
  const [fade] = useState(() => new Animated.Value(1))
  useEffect(() => {
    const run = Animated.sequence([
      Animated.delay(900),
      Animated.timing(fade, { toValue: 0, duration: 1500, useNativeDriver: true }),
    ])
    run.start()
    return () => run.stop()
  }, [fade])
  return <Animated.View pointerEvents="none" style={[styles.postWash, { opacity: fade }]} />
}

/** One post. Long-press opens the actions from the design review:
 *  Reply, Copy text, Flag as spoiler, Report — deliberately no Block. */
function PostRow({
  post,
  onChanged,
  onReply,
  replyBox,
  highlighted = false,
  onLayoutY,
}: {
  /** The post a link opened the room on: washed green, fading. */
  highlighted?: boolean
  /** Its offset in the list, for scrolling to it. */
  onLayoutY?: (y: number) => void
  post: DiscussionPost
  onChanged: () => void
  onReply: (p: DiscussionPost) => void
  /** The reply being written to this post, drawn right under it. */
  replyBox?: React.ReactNode
}) {
  const tc = useColors()
  const openProfile = useOpenProfile()
  const anchor = useRef<RNView | null>(null)
  const [menu, setMenu] = useState(false)
  // Whose full rating is open: this post's, or one of its replies'.
  const [reviewOf, setReviewOf] = useState<number | null>(null)
  // A blurred spoiler is revealed per reader and stays revealed only for this
  // screen — the flag protects everyone else's first read, not this one's.
  const [revealed, setRevealed] = useState(false)
  // Replies are fetched for posts that have some, so the first can be
  // previewed under the post; posts with none (most of them) cost nothing.
  const [open, setOpen] = useState(false)
  const { data: replies = [], isLoading: repliesLoading } = useQuery({
    queryKey: ['replies', post.id],
    queryFn: () => fetchReplies(post.id),
    enabled: open || post.replyCount > 0,
  })
  const preview = !open ? replies.find((r) => !r.deleted) : undefined

  const system = post.kind === 'system'
  const hidden = post.isSpoiler && !revealed && !system

  // Your own post or reply can be deleted (a tombstone stays, for the replies
  // under it). A review takes the review on your copy with it, and the pages
  // that show it are refreshed.
  const queryClient = useQueryClient()
  function confirmDelete(target: DiscussionPost) {
    const review = target.kind === 'review'
    Alert.alert(
      review ? 'Delete your review?' : target.parentId ? 'Delete your reply?' : 'Delete your post?',
      review ? 'It comes off your album page too.' : undefined,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              await deletePost(target.id)
            } catch (e) {
              Alert.alert('Could not delete', e instanceof Error ? e.message : '')
              return
            }
            haptics.light()
            queryClient.invalidateQueries({ queryKey: ['replies', post.id] })
            if (review) {
              for (const queryKey of [['album'], ['albums'], ['feed'], ['top-reviews'], ['reviews'], ['threadPreview']]) {
                queryClient.invalidateQueries({ queryKey })
              }
            }
            onChanged()
          },
        },
      ],
    )
  }

  async function onSelect(value: string | number) {
    setMenu(false)
    if (value === 'delete') return afterMenu(() => confirmDelete(post))
    if (value === 'reply') return onReply(post)
    if (value === 'review') return afterMenu(() => setReviewOf(post.id))
    if (value === 'copy') {
      await Clipboard.setStringAsync(post.body)
      haptics.light()
      return
    }
    if (value === 'spoiler') {
      await flagSpoiler(post.id).catch(() => {})
      return onChanged()
    }
    if (value === 'report') {
      Alert.alert('Report this post?', 'A few reports hide it while it is looked at.', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Report',
          style: 'destructive',
          onPress: async () => {
            await reportPost(post.id, 'abuse').catch(() => {})
            onChanged()
          },
        },
      ])
    }
  }

  if (post.deleted) {
    return <Text style={[styles.tombstone, { borderColor: tc.border }]}>This post was removed.</Text>
  }

  return (
    <View
      ref={anchor}
      style={[[styles.post, { borderColor: tc.border }], system && styles.postSystem]}
      onLayout={onLayoutY ? (e) => onLayoutY(e.nativeEvent.layout.y) : undefined}
    >
      {highlighted && <PostWash />}
      {system ? (
        <Text style={styles.systemLabel}>PRESS&rsquo;D</Text>
      ) : (
        <View style={styles.postHead}>
          {/* The person first and largest. Whose opinion this is matters more
              than what they scored it — and the "REVIEW" tag it used to lead
              with said nothing, since almost every post here is one. */}
          <Pressable
            style={styles.authorLink}
            onPress={() => post.author && openProfile(post.author.id)}
            disabled={!post.author}
            accessibilityRole="button"
            accessibilityLabel={`View ${post.author?.name ?? 'their'}'s profile`}
          >
            <Avatar name={post.author?.name ?? '?'} avatarUrl={post.author?.avatarUrl} size={28} />
            <Text style={styles.postAuthor} numberOfLines={1}>{post.author?.name ?? 'Unknown'}</Text>
          </Pressable>
          {post.author?.score != null && (
            <Text
              style={[styles.postScore, { color: scoreColor(post.author.score) }]}
              maxFontSizeMultiplier={NUM_SCALE_CAP}
            >
              {post.author.score.toFixed(2)}
            </Text>
          )}
          {/* A score means a rated copy stands behind the post, so there is a
              full rating to open. Also in the long-press menu; out here too
              because it's something to read, not an action to tuck away. */}
          {post.author?.score != null && <FullReviewPill name={post.author?.name ?? 'their'} onOpen={() => setReviewOf(post.id)} />}
        </View>
      )}

      <Pressable
        onLongPress={system ? undefined : () => { haptics.selection(); setMenu(true) }}
        onPress={hidden ? () => setRevealed(true) : undefined}
        delayLongPress={300}
      >
        <Text style={[styles.postBody, system && styles.systemBody, hidden && styles.postHidden]}>
          {hidden ? 'Spoiler — tap to read' : <MentionText body={post.body} mentions={post.mentions} />}
        </Text>
      </Pressable>

      {!system && (
        <View style={styles.postActions}>
          <VoteButtons
            postId={post.id}
            likes={post.likeCount}
            myVote={post.myVote}
          />
          <ReactionBar postId={post.id} reactions={post.reactions} />
          {/* The bubble opens the replies and starts one of your own; open, it
              folds them away. */}
          <ReplyBubble
            count={post.replyCount}
            open={open}
            onPress={() => {
              if (open) { setOpen(false); return }
              if (post.replyCount > 0) setOpen(true)
              onReply(post)
            }}
          />
        </View>
      )}

      {replyBox}

      {/* Closed, a post with replies shows the first one, cut to two lines,
          and how many more there are: a conversation under a review reads as
          one at a glance. Tapping it opens them all. */}
      {preview && (
        <Pressable
          style={[[styles.replies, { borderColor: tc.border }], styles.preview]}
          onPress={() => setOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`Show ${post.replyCount} ${post.replyCount === 1 ? 'reply' : 'replies'}`}
        >
          <Pressable
            style={styles.previewHead}
            onPress={() => preview.author && openProfile(preview.author.id)}
            disabled={!preview.author}
            hitSlop={6}
            accessibilityRole="link"
            accessibilityLabel={`View ${preview.author?.name ?? 'their'}'s profile`}
          >
            <Avatar name={preview.author?.name ?? '?'} avatarUrl={preview.author?.avatarUrl} size={18} />
            <Text style={styles.previewAuthor} numberOfLines={1}>{preview.author?.name ?? 'Unknown'}</Text>
          </Pressable>
          <Text style={styles.previewBody} numberOfLines={2}><MentionText body={preview.body} mentions={preview.mentions} /></Text>
          {post.replyCount > 1 && (
            <Text style={styles.previewMore}>View all {post.replyCount} replies</Text>
          )}
        </Pressable>
      )}

      {open && (
        <View style={[styles.replies, { borderColor: tc.border }]}>
          {repliesLoading ? (
            <VinylSpinner size={32} style={{ marginVertical: spacing.sm }} />
          ) : (
            replies.map((r) => (
              <View key={r.id} style={styles.reply}>
                {r.deleted ? (
                  <Text style={[styles.tombstone, { borderColor: tc.border }]}>This reply was removed.</Text>
                ) : (
                  <>
                    <View style={styles.postHead}>
                      <Pressable
                        style={styles.authorLink}
                        onPress={() => r.author && openProfile(r.author.id)}
                        disabled={!r.author}
                        accessibilityRole="button"
                        accessibilityLabel={`View ${r.author?.name ?? 'their'}'s profile`}
                      >
                        <Avatar name={r.author?.name ?? '?'} avatarUrl={r.author?.avatarUrl} size={22} />
                        <Text style={styles.replyAuthor} numberOfLines={1}>
                          {r.author?.name ?? 'Unknown'}
                        </Text>
                      </Pressable>
                      {r.author?.score != null && (
                        <Text
                          style={[styles.replyScore, { color: scoreColor(r.author.score) }]}
                          maxFontSizeMultiplier={NUM_SCALE_CAP}
                        >
                          {r.author.score.toFixed(2)}
                        </Text>
                      )}
                      {r.author?.score != null && <FullReviewPill compact name={r.author?.name ?? 'their'} onOpen={() => setReviewOf(r.id)} />}
                    </View>
                    <Text style={styles.replyBody}><MentionText body={r.body} mentions={r.mentions} /></Text>
                    <View style={styles.replyActions}>
                      <VoteButtons
                        postId={r.id}
                        likes={r.likeCount}
                        myVote={r.myVote}
                        compact
                      />
                      <ReactionBar postId={r.id} reactions={r.reactions} />
                      {r.canDelete && (
                        <Pressable
                          onPress={() => confirmDelete(r)}
                          hitSlop={10}
                          style={styles.replyDelete}
                          accessibilityRole="button"
                          accessibilityLabel="Delete your reply"
                        >
                          <Trash2 size={14} color={tc.inkTertiary} />
                        </Pressable>
                      )}
                    </View>
                  </>
                )}
              </View>
            ))
          )}
        </View>
      )}

      <FullReviewSheet postId={reviewOf} onClose={() => setReviewOf(null)} />

      <AnchoredMenu
        visible={menu}
        anchorRef={anchor}
        onClose={() => setMenu(false)}
        onSelect={onSelect}
        options={[
          { key: 'reply', value: 'reply', label: 'Reply', selected: false },
          ...(post.author?.score != null
            ? [{ key: 'review', value: 'review', label: `Access ${post.author?.name ?? 'their'}'s full review`, selected: false }]
            : []),
          { key: 'copy', value: 'copy', label: 'Copy text', selected: false },
          ...(post.canDelete
            ? [{ key: 'delete', value: 'delete', label: post.kind === 'review' ? 'Delete review' : 'Delete post', selected: false }]
            : [
                { key: 'spoiler', value: 'spoiler', label: 'Flag as spoiler', selected: false },
                { key: 'report', value: 'report', label: 'Report post', selected: false },
              ]),
        ]}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  screen: { flex: 1 },
  skelBar: { borderRadius: 6 },
  skelHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  skelAvatar: { width: 32, height: 32, borderRadius: 16 },
  skelLines: { gap: 8, marginTop: spacing.md, marginLeft: 32 + spacing.sm },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, gap: spacing.md },

  topBar: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    paddingHorizontal: spacing.lg, paddingBottom: spacing.md,
  },
  backBtn: { paddingVertical: 4 },
  topRecord: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  art: { width: 34, height: 34, borderRadius: radii.sm, backgroundColor: colors.inset },
  artBox: { width: 34, height: 34 },
  artClip: { borderRadius: radii.sm, overflow: 'hidden', backgroundColor: colors.inset },
  artFill: { width: '100%', height: '100%' },
  topTitle: { fontFamily: fonts.display, fontSize: 17, color: colors.ink },
  topSub: { fontFamily: fonts.body, fontSize: 12, color: colors.inkTertiary },

  lockedTitle: { fontFamily: fonts.display, fontSize: 20, color: colors.ink },
  lockedBody: { fontFamily: fonts.body, fontSize: 14, color: colors.inkTertiary, textAlign: 'center', lineHeight: 21 },
  lockedList: { flexGrow: 1, paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl },
  lockedHeading: {
    fontFamily: fonts.bodyBold, fontSize: 10.5, letterSpacing: 1.6, color: colors.inkTertiary,
    marginTop: spacing.sm,
  },
  // No box (November 2026): the reviews above fade out into the page, and this
  // sits where they give out, as web's does.
  // It takes the room left under the reviews and centres itself in it.
  lockedBox: {
    flexGrow: 1, justifyContent: 'center',
    alignItems: 'center', gap: spacing.md, marginTop: spacing.xl,
    paddingVertical: spacing.xl, paddingHorizontal: spacing.lg,
  },
  lockedBoxUnder: { marginTop: -spacing.xl },
  rateBtn: {
    marginTop: spacing.sm, minWidth: 150, height: 44, paddingHorizontal: spacing.xl,
    borderRadius: radii.pill, backgroundColor: colors.green,
    alignItems: 'center', justifyContent: 'center',
  },
  rateBtnText: { fontFamily: fonts.bodySemiBold, fontSize: 15, color: '#fff' },

  sortRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    gap: spacing.sm, paddingTop: spacing.lg, paddingBottom: spacing.md,
  },
  sortChips: { flexDirection: 'row', gap: spacing.sm, flexShrink: 1 },
  raterCount: { fontFamily: fonts.body, fontSize: 12, color: colors.inkTertiary },
  // The border is there on every chip so selecting one doesn't shift the row.
  sortChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radii.pill,
    borderWidth: 1.5,
    borderColor: 'transparent',
    backgroundColor: colors.inset,
  },
  // Filled with ink on the cream page; on the dark one, outlined in the cream
  // instead — a cream fill there was a white slab with its label lost in it.
  sortChipOn: {
    backgroundColor: DynamicColorIOS({ light: '#1c1917', dark: '#2a2826' }),
  },
  sortText: { fontFamily: fonts.bodyMedium, fontSize: 12, color: colors.inkSecondary },
  sortTextOn: { color: DynamicColorIOS({ light: '#ffffff', dark: '#f4efe7' }) },

  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl },
  empty: { fontFamily: fonts.body, fontSize: 14, color: colors.inkTertiary, textAlign: 'center', marginTop: spacing.xxl },

  // A rule instead of a filled card: these are the record's numbers, not
  // another voice in the room, and a green panel made them read as one. The
  // line still has to be there — without it the average runs straight into
  // the first post and looks like somebody's score.
  summaryWrap: {
    paddingTop: spacing.sm, paddingBottom: spacing.lg, marginBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  summary: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  everyToggle: { marginTop: spacing.md, alignSelf: 'flex-start' },
  everyList: { marginTop: spacing.sm },
  everyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 5 },
  everyNum: { width: 20, textAlign: 'right', fontFamily: fonts.body, fontSize: 11.5, color: colors.inkMuted },
  everyTop: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  everyTitle: { flexShrink: 1, fontFamily: fonts.body, fontSize: 13, color: colors.inkSecondary },
  everyTitleMarked: { fontFamily: fonts.bodySemiBold, color: colors.ink },
  everyRaters: { fontFamily: fonts.body, fontSize: 10.5, color: colors.inkMuted },
  everyBar: { height: 3, borderRadius: 2, backgroundColor: colors.inset, overflow: 'hidden', marginTop: 4 },
  everyBarFill: { height: '100%', borderRadius: 2 },
  everyScore: { width: 32, textAlign: 'right', fontFamily: fonts.display, fontSize: 14 },
  summaryValue: { fontFamily: fonts.display, fontSize: 30 },
  summaryTracks: { flex: 1, minWidth: 0, gap: 6 },
  summaryTrack: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  summaryTrackTitle: { flex: 1, minWidth: 0, fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.ink },
  summaryTrackScore: { fontFamily: fonts.display, fontSize: 15 },
  post: { paddingVertical: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, },
  postSystem: {
    backgroundColor: colors.greenSoft, borderRadius: radii.md, borderBottomWidth: 0,
    paddingHorizontal: spacing.md, marginTop: spacing.sm, marginBottom: spacing.sm,
  },
  systemLabel: { fontFamily: fonts.bodyBold, fontSize: 10, letterSpacing: 1, color: colors.green, marginBottom: 4 },
  systemBody: { fontFamily: fonts.displayRegular, fontSize: 15, color: colors.ink },
  // Face and name as one target; it takes the row's slack, as the name alone did.
  authorLink: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  postHead: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: 6,
    justifyContent: 'space-between',
  },
  replyAuthor: { flex: 1, minWidth: 0, fontFamily: fonts.bodySemiBold, fontSize: 14.5, color: colors.ink },
  // Smaller than the name it sits beside, deliberately.
  postScore: { fontFamily: fonts.display, fontSize: 15 },
  postAuthor: { flex: 1, minWidth: 0, fontFamily: fonts.bodySemiBold, fontSize: 17, color: colors.ink },
  postBody: { fontFamily: fonts.body, fontSize: 15, color: colors.ink, lineHeight: 22 },
  postHidden: { color: colors.inkMuted, fontStyle: 'italic' },
  postActions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
  disclosure: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  replyToggle: { fontFamily: fonts.bodySemiBold, fontSize: 12, color: colors.green },
  // Indented and ruled on the left so a reply reads as hanging off the post
  // above it rather than as another post in the thread.
  replies: {
    marginTop: spacing.sm, marginLeft: spacing.md, paddingLeft: spacing.md,
    borderLeftWidth: 2,
  },
  reply: { paddingVertical: spacing.sm },
  preview: { paddingVertical: spacing.sm },
  previewHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  previewAuthor: { flexShrink: 1, fontFamily: fonts.bodySemiBold, fontSize: 13, color: colors.ink },
  previewBody: { fontFamily: fonts.body, fontSize: 13.5, lineHeight: 19, color: colors.inkSecondary, marginTop: 3 },
  previewMore: { fontFamily: fonts.bodySemiBold, fontSize: 12, color: colors.green, marginTop: 5 },
  replyScore: { fontFamily: fonts.display, fontSize: 13 },
  replyBody: { fontFamily: fonts.body, fontSize: 14, color: colors.ink, lineHeight: 20 },
  replyActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: 6 },
  replyDelete: { marginLeft: spacing.md, padding: 2 },
  tombstone: {
    fontFamily: fonts.body, fontSize: 13, color: colors.inkMuted, fontStyle: 'italic',
    paddingVertical: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth,
  },

  postWash: {
    position: 'absolute', top: 0, bottom: 0, left: -spacing.sm, right: -spacing.sm,
    borderRadius: radii.sm, backgroundColor: colors.greenSoft,
  },
  inlineReply: { marginTop: spacing.md, gap: spacing.sm },
  composer: { borderTopWidth: StyleSheet.hairlineWidth, padding: spacing.md, gap: spacing.sm },
  replyBanner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  replyBannerText: { fontFamily: fonts.body, fontSize: 12, color: colors.inkTertiary, flexShrink: 1 },
  replyCancel: { fontFamily: fonts.bodySemiBold, fontSize: 12, color: colors.green },
  composerRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm },
  input: {
    flex: 1, minHeight: 40, maxHeight: 120, borderRadius: radii.lg, backgroundColor: colors.inset,
    paddingHorizontal: spacing.md, paddingTop: 10, paddingBottom: 10,
    fontFamily: fonts.body, fontSize: 15, color: colors.ink,
  },
  sendBtn: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: colors.green,
    alignItems: 'center', justifyContent: 'center',
  },
  sendOff: { backgroundColor: colors.inset },
})
