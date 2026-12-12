// Social — three tabs under one masthead:
//   Activity — a dense rating log grouped by day, no cards. Each row pairs the
//     friend's avatar with the album cover, and shows the friend's score plus
//     the gap against your own rating (only when you've rated it too).
//   Reviews  — a feed of friends' written reviews.
//   Friends  — your current friends.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DynamicColorIOS, Animated, Dimensions, FlatList, Linking, Modal, Pressable, ScrollView, SectionList, StyleSheet, Text, TextInput, View } from 'react-native'
import VinylSpinner from '../../components/VinylSpinner'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Image } from 'expo-image'
import { LinearGradient } from 'expo-linear-gradient'
import { useFocusEffect, useRouter } from 'expo-router'
import { BookUser, ChevronLeft, ChevronRight, Search, UserPlus, X } from 'lucide-react-native'
import {
  fetchFeed,
  fetchDiscussionFeed,
  fetchFriends,
  fetchAlbums,
  fetchCompare,
  copyAlbumToLibrary,
  toggleLike,
  LIKE_QUERY_KEYS,
  inviteContact,
  searchUsers,
  addFriend,
  fetchFriendRequests,
  acceptFriendRequest,
  declineFriendRequest,
  matchContacts,
  type ContactMatch,
  type FeedItem,
  type CompareItem,
  type UserInfo,
  type UserSearchResult,
} from '../../lib/api'
import LikeButton from '../../components/LikeButton'
import ReactionBar from '../../components/ReactionBar'
import { type FeedPost } from '@pressd/shared/types'
import { useRefreshOnFocus } from '../../lib/refresh'
import { useAuth } from '../../lib/auth'
import { useOpenProfile } from '../../lib/useOpenProfile'
import { markSocialSeen, latestFeedTime } from '../../lib/socialSeen'
import {
  contactsAccess,
  readAddressBook,
  requestContactsAccess,
  type AddressBookEntry,
  type ContactsAccess,
} from '../../lib/contacts'
import { APP_STORE_URL, avatarColor } from '@pressd/shared/types'
import { colors, fonts, radii, spacing, NUM_SCALE_CAP, useColors, scoreColor } from '../../theme/tokens'
import CoverImage from '../../components/CoverImage'
import { scrollToTop, useCompactBar, useTabScrollToTop } from '../../lib/scrollToTop'

const DOWN = '#c0392b'
const CONTENT_W = Dimensions.get('window').width - spacing.lg * 2
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

type Tab = 'activity' | 'compare' | 'discussions' | 'friends'
const TABS: { key: Tab; label: string }[] = [
  { key: 'activity', label: 'Activity' },
  { key: 'compare', label: 'Compare' },
  { key: 'discussions', label: 'Discussions' },
  { key: 'friends', label: 'Friends' },
]

const albumKey = (album: string, artist: string) => `${album.trim().toLowerCase()}||${artist.trim().toLowerCase()}`

function timeOf(it: FeedItem): string | undefined {
  return it.review_at ?? it.recommended_at ?? it.date_rated ?? undefined
}

function relativeTime(iso?: string): string {
  if (!iso) return ''
  const t = Date.parse(iso.length <= 10 ? `${iso}T00:00:00` : iso)
  if (Number.isNaN(t)) return ''
  const min = Math.floor((Date.now() - t) / 60_000)
  if (min < 60) return `${Math.max(1, min)}m`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h`
  return `${Math.floor(hr / 24)}d`
}

function dayLabelFor(key: string): string {
  if (key === 'unknown') return ''
  const d = new Date(`${key}T00:00:00`)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diff = Math.round((today.getTime() - d.getTime()) / 86_400_000)
  if (diff <= 0) return 'TODAY'
  if (diff === 1) return 'YESTERDAY'
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).toUpperCase()
}

function groupFeed(feed: FeedItem[]) {
  const groups: { key: string; label: string; count: number; items: FeedItem[] }[] = []
  for (const it of feed) {
    const key = timeOf(it)?.slice(0, 10) ?? 'unknown'
    let g = groups.find((x) => x.key === key)
    if (!g) {
      g = { key, label: dayLabelFor(key), count: 0, items: [] }
      groups.push(g)
    }
    g.items.push(it)
    g.count += 1
  }
  return groups
}

function Avatar({ name, url, size, style }: { name: string; url?: string | null; size: number; style?: object }) {
  if (url) return <Image source={{ uri: url }} style={[{ width: size, height: size, borderRadius: size / 2 }, style]} contentFit="cover" />
  return (
    <View style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: avatarColor(name), alignItems: 'center', justifyContent: 'center' }, style]}>
      <Text style={{ fontFamily: fonts.bodyBold, fontSize: size * 0.4, color: '#fff' }}>{name[0]?.toUpperCase()}</Text>
    </View>
  )
}

function AlbumTile({ name, url, size, style }: { name: string; url?: string | null; size: number; style?: object }) {
  if (url) return <CoverImage url={url} displayPx={size} style={[{ width: size, height: size, borderRadius: radii.sm }, style]} />
  return (
    <View style={[{ width: size, height: size, borderRadius: radii.sm, backgroundColor: avatarColor(name), alignItems: 'center', justifyContent: 'center' }, style]}>
      <Text style={{ fontFamily: fonts.display, fontSize: size * 0.42, color: 'rgba(255,255,255,0.92)' }}>{name[0]?.toUpperCase()}</Text>
    </View>
  )
}

/** The paired friend-avatar + album-cover cluster that leads every row. */
function Cluster({ item, onOpenUser }: { item: { friend: { id: number; name: string; avatar_url?: string }; album_name: string; album_art_url?: string }; onOpenUser: (id: number) => void }) {
  return (
    <View style={styles.cluster}>
      <AlbumTile name={item.album_name} url={item.album_art_url} size={40} style={styles.albumPos} />
      <Pressable style={styles.avatarPos} onPress={() => onOpenUser(item.friend.id)} accessibilityLabel={`View ${item.friend.name}'s profile`}>
        <Avatar name={item.friend.name} url={item.friend.avatar_url} size={40} />
      </Pressable>
    </View>
  )
}

// Your own initial's bubble, carrying a white letter: ink on the cream page, a
// warm dark gray on the dark one, where ink turns cream and would lose it.
const YOU_FILL = DynamicColorIOS({ light: '#1c1917', dark: '#4a4641' })

export default function Social() {
  const tc = useColors()
  const { user } = useAuth()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<Tab>('activity')
  const [findOpen, setFindOpen] = useState(false)
  const [queued, setQueued] = useState<Set<number>>(new Set())

  const { data: feed = [], isLoading: feedLoading, refetch: refetchFeed } = useQuery({
    queryKey: ['feed', user?.id],
    queryFn: () => fetchFeed(user!.id),
    enabled: !!user,
  })
  // Opening the tab pulls fresh activity. Before this, the feed you saw was
  // whatever had loaded the first time the tab mounted, however long ago.
  useRefreshOnFocus(refetchFeed)
  // What friends have said in any thread. Friends-scoped by design, and worth
  // saying out loud: the threads themselves are userbase-wide, so this is a
  // lens on public writing rather than a privacy boundary.
  const { data: discussion } = useQuery({
    queryKey: ['discussionFeed'],
    queryFn: () => fetchDiscussionFeed(),
    enabled: !!user && tab === 'discussions',
    retry: false,
  })

  // Opening Social clears the tab bar's "new activity" dot. Keyed on the newest
  // feed timestamp, so activity that lands while you're already on this screen
  // is marked seen too rather than leaving the dot behind when you navigate off.
  const latestActivity = latestFeedTime(feed)
  useFocusEffect(
    useCallback(() => {
      if (latestActivity > 0) markSocialSeen(latestActivity)
    }, [latestActivity]),
  )

  const { data: friends = [], isLoading: friendsLoading } = useQuery({
    queryKey: ['friends', user?.id],
    queryFn: () => fetchFriends(user!.id),
    enabled: !!user,
  })
  const { data: compare = [], isLoading: compareLoading } = useQuery({
    queryKey: ['compare', user?.id],
    queryFn: fetchCompare,
    enabled: !!user && tab === 'compare',
  })
  const { data: myRated = [] } = useQuery({
    queryKey: ['albums', 'rated', user?.id],
    queryFn: () => fetchAlbums({ status: 'rated', userId: user!.id }),
    enabled: !!user,
  })
  // Every album in your library, any shelf: what decides whether a review offers
  // Add to queue (you don't have it) or Compare (you do).
  const { data: myAlbums = [] } = useQuery({
    queryKey: ['albums', 'all', user?.id],
    queryFn: () => fetchAlbums({ userId: user!.id }),
    enabled: !!user,
  })
  const { data: requests } = useQuery({
    queryKey: ['friend-requests', user?.id],
    queryFn: () => fetchFriendRequests(user!.id),
    enabled: !!user,
  })

  const incomingCount = requests?.incoming.length ?? 0

  // Scroll-reactive masthead, matching For You: the big title lifts + fades as
  // the active tab scrolls, and a compact title bar fades in at the top. One
  // shared scrollY (only the active tab scrolls); reset it when switching tabs.
  const scrollY = useRef(new Animated.Value(0)).current
  const mastheadOpacity = scrollY.interpolate({ inputRange: [0, 70], outputRange: [1, 0], extrapolate: 'clamp' })
  const mastheadShift = scrollY.interpolate({ inputRange: [0, 70], outputRange: [0, -14], extrapolate: 'clamp' })
  const compactOpacity = scrollY.interpolate({ inputRange: [36, 82], outputRange: [0, 1], extrapolate: 'clamp' })
  // The titles take you back to the top (lib/scrollToTop); the compact bar
  // takes taps only while it shows.
  const scrollRef = useRef<unknown>(null)
  useTabScrollToTop(scrollRef)
  const bar = useCompactBar(36)
  const onScroll = Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true, listener: bar.track })
  function selectTab(t: Tab) {
    scrollY.setValue(0)
    setTab(t)
  }

  const groups = useMemo(() => groupFeed(feed), [feed])
  const myScores = useMemo(() => {
    const m = new Map<string, number>()
    for (const a of myRated) if (a.score != null) m.set(albumKey(a.albumName, a.artist), a.score)
    return m
  }, [myRated])
  const inLibrary = useMemo(() => new Set(myAlbums.map((a) => albumKey(a.albumName, a.artist))), [myAlbums])

  const openFriend = useOpenProfile()
  function openAlbum(id: number) {
    router.push({ pathname: '/album/[id]', params: { id: String(id) } })
  }
  async function like(albumId: number) {
    if (!user) return
    await toggleLike(user.id, albumId)
    // A review's like is its thread post's up-vote: refresh every list showing it.
    for (const queryKey of LIKE_QUERY_KEYS) queryClient.invalidateQueries({ queryKey })
  }
  async function addToQueue(item: FeedItem) {
    if (!user || queued.has(item.album_id)) return
    setQueued((prev) => new Set(prev).add(item.album_id))
    try {
      // Clone the friend's exact album (metadata + tracklist) into your queue.
      await copyAlbumToLibrary(item.album_id, 'to_listen')
      queryClient.invalidateQueries({ queryKey: ['albums', 'to_listen', user.id] })
      queryClient.invalidateQueries({ queryKey: ['albums', 'all', user.id] })
    } catch {
      setQueued((prev) => {
        const next = new Set(prev)
        next.delete(item.album_id)
        return next
      })
    }
  }

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      {/* Absolute children ignore the SafeAreaView's inset padding, so push the
          compact bar down below the status bar (clock) explicitly. */}
      <Animated.View
        style={[[styles.compactHeader, { borderColor: tc.border }], { opacity: compactOpacity, paddingTop: insets.top + spacing.sm }]}
        pointerEvents={bar.pointerEvents}
      >
        <Text style={styles.compactTitle} onPress={() => scrollToTop(scrollRef)} accessibilityRole="button" accessibilityHint="Scrolls to the top">Social</Text>
      </Animated.View>

      <Animated.View style={{ opacity: mastheadOpacity, transform: [{ translateY: mastheadShift }] }}>
        <View style={styles.header}>
          <Text style={styles.pageTitle} onPress={() => scrollToTop(scrollRef)}>Social</Text>
          <Pressable style={styles.findBtn} onPress={() => setFindOpen(true)}>
            <UserPlus size={17} color={tc.green} />
            <Text style={styles.findBtnText}>Find friends</Text>
            {incomingCount > 0 && (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{incomingCount}</Text>
              </View>
            )}
          </Pressable>
        </View>
      </Animated.View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabsScroll}
        contentContainerStyle={styles.tabs}
      >
        {TABS.map(({ key, label }) => (
          <Pressable key={key} style={styles.tab} onPress={() => selectTab(key)}>
            <Text style={[styles.tabText, tab === key && styles.tabTextActive]}>{label}</Text>
            <View style={[styles.tabUnderline, tab === key && styles.tabUnderlineActive]} />
          </Pressable>
        ))}
      </ScrollView>

      {tab === 'activity' ? (
        feedLoading && feed.length === 0 ? (
          <VinylSpinner size={48} style={{ marginTop: spacing.xxl }} />
        ) : groups.length === 0 ? (
          <Text style={styles.empty}>No friend activity yet. Add friends to see their ratings.</Text>
        ) : (
          <Animated.ScrollView
            ref={(r) => { scrollRef.current = r }}
            style={styles.fill}
            contentContainerStyle={styles.list}
            showsVerticalScrollIndicator={false}
            onScroll={onScroll}
            scrollEventThrottle={16}
          >
            {groups.map((g) => (
              <View key={g.key}>
                <View style={styles.dayHead}>
                  <Text style={styles.dayLabel}>{g.label}</Text>
                  <View style={styles.dayRule} />
                </View>
                {g.items.map((item, i) => (
                  <ActivityRow
                    key={`${item.type}-${item.album_id}-${item.friend.id}-${i}`}
                    item={item}
                    first={i === 0}
                    myScore={item.score != null ? myScores.get(albumKey(item.album_name, item.artist)) ?? null : null}
                    queued={queued.has(item.album_id)}
                    owned={inLibrary.has(albumKey(item.album_name, item.artist))}
                    onOpenAlbum={openAlbum}
                    onOpenUser={openFriend}
                    onLike={() => like(item.album_id)}
                    onRate={() => router.push({ pathname: '/rate/[id]', params: { id: String(item.album_id) } })}
                    onAddQueue={() => addToQueue(item)}
                    onOpenReplies={() =>
                      item.post_id != null
                        ? router.push({
                            pathname: '/thread/[subject]',
                            params: { subject: 'album', artist: item.artist, album: item.album_name, title: item.album_name },
                          })
                        : openAlbum(item.album_id)
                    }
                  />
                ))}
              </View>
            ))}
          </Animated.ScrollView>
        )
      ) : tab === 'compare' ? (
        <Animated.FlatList
          ref={(r) => { scrollRef.current = r }}
          data={compare}
          keyExtractor={(item, i) => `${item.album_id}-${i}`}
          style={styles.fill}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
          onScroll={onScroll}
          scrollEventThrottle={16}
          renderItem={({ item, index }) => (
            // No rule between records: each card's own spacing sets them apart.
            <View style={index > 0 ? styles.compareGap : undefined}>
              <CompareCard item={item} onOpen={openAlbum} onOpenUser={openFriend} />
            </View>
          )}
          ListEmptyComponent={
            compareLoading ? (
              <VinylSpinner size={48} style={{ marginTop: spacing.xxl }} />
            ) : (
              <Text style={styles.empty}>
                Nothing to compare yet. When you and a friend both rate an album, it shows up here.
              </Text>
            )
          }
        />
      ) : tab === 'discussions' ? (
        <Animated.FlatList
          ref={(r) => { scrollRef.current = r }}
          data={discussion?.posts ?? []}
          keyExtractor={(p) => String(p.id)}
          style={styles.fill}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
          onScroll={onScroll}
          scrollEventThrottle={16}
          renderItem={({ item }) => (
            <FeedPostRow
              onOpenUser={openFriend}
              item={item}
              onOpen={() =>
                router.push({
                  pathname: '/thread/[subject]',
                  params: {
                    subject: item.thread.subjectType,
                    artist: item.thread.subtitle ?? '',
                    album: item.thread.title,
                    title: item.thread.title,
                  },
                })
              }
            />
          )}
          ListEmptyComponent={
            <Text style={styles.empty}>
              Nothing from your friends yet. When they weigh in on a record, it lands here.
            </Text>
          }
        />
      ) : (
        <Animated.FlatList
          ref={(r) => { scrollRef.current = r }}
          data={friends}
          keyExtractor={(f) => String(f.id)}
          style={styles.fill}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
          onScroll={onScroll}
          scrollEventThrottle={16}
          renderItem={({ item, index }) => (
            <Pressable style={styles.friendRow} onPress={() => openFriend(item.id)}>
              <Avatar name={item.name} url={item.avatarUrl} size={44} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.friendName} numberOfLines={1}>{item.name}</Text>
                {item.bio ? <Text style={styles.friendBio} numberOfLines={1}>{item.bio}</Text> : null}
              </View>
            </Pressable>
          )}
          ListEmptyComponent={
            friendsLoading ? (
              <VinylSpinner size={48} style={{ marginTop: spacing.xxl }} />
            ) : (
              <Text style={styles.empty}>No friends yet. Tap Find friends to add some.</Text>
            )
          }
        />
      )}

      <FindFriends visible={findOpen} onClose={() => setFindOpen(false)} onOpenFriend={openFriend} />
    </SafeAreaView>
  )
}

function ActivityRow({
  item,
  first,
  myScore,
  queued,
  owned,
  onOpenAlbum,
  onOpenUser,
  onLike,
  onRate,
  onAddQueue,
  onOpenReplies,
}: {
  item: FeedItem
  first: boolean
  myScore: number | null
  queued: boolean
  /** The record is already in your library, on any shelf. */
  owned: boolean
  onOpenAlbum: (id: number) => void
  onOpenUser: (id: number) => void
  onLike: () => void
  onRate: () => void
  onAddQueue: () => void
  onOpenReplies: () => void
}) {
  const tc = useColors()
  const verb = item.type === 'review' ? 'reviewed' : item.type === 'recommendation' ? 'sent you' : 'rated'
  const time = relativeTime(timeOf(item))
  // Only compare when you've rated the same album — otherwise no subtext at all.
  const gap = item.score != null && myScore != null ? item.score - myScore : null

  return (
    <Pressable style={[styles.row, !first && [styles.divider, { borderColor: tc.border }]]} onPress={() => onOpenAlbum(item.album_id)}>
      <View style={styles.rowMain}>
        <Cluster item={item} onOpenUser={onOpenUser} />
        <View style={styles.rowText}>
          <Text style={styles.line1}>
            <Text style={styles.bold} onPress={() => onOpenUser(item.friend.id)}>{item.friend.name}</Text>
            <Text style={styles.reg}> {verb} </Text>
            <Text style={styles.bold}>{item.album_name}</Text>
          </Text>
          <Text style={styles.line2} numberOfLines={1}>
            {item.artist}
            {item.type === 'recommendation' ? ' · in your queue' : ''}
            {time ? ` · ${time}` : ''}
          </Text>
        </View>
        <View style={styles.rowRight}>
          {item.type === 'recommendation' ? (
            <Pressable style={styles.rateBtn} onPress={onRate}>
              <Text style={styles.rateBtnText}>Rate</Text>
            </Pressable>
          ) : item.score != null ? (
            <>
              <Text style={[styles.score, { color: scoreColor(item.score) }]} numberOfLines={1} maxFontSizeMultiplier={NUM_SCALE_CAP}>{item.score.toFixed(2)}</Text>
              {gap != null && (
                <Text style={[styles.gap, { color: gap >= 0 ? colors.green : DOWN }]}>
                  {gap >= 0 ? '+' : '−'}{Math.abs(gap).toFixed(2)} vs you
                </Text>
              )}
            </>
          ) : null}
        </View>
      </View>

      {item.type === 'review' && item.review_excerpt ? (
        <View style={styles.reviewBlock}>
          <Text style={styles.reviewQuote}>“{item.review_excerpt}”</Text>
          <View style={styles.reviewActions}>
            <LikeButton liked={!!item.liked_by_me} count={item.like_count ?? 0} onToggle={onLike} />
            {item.post_id != null && <ReactionBar postId={item.post_id} reactions={item.reactions ?? []} max={3} />}
            {/* The review's replies are the thread's, so they're read there. */}
            <Pressable onPress={onOpenReplies} hitSlop={6}>
              <Text style={styles.actionText}>
                {item.comment_count ?? 0} {item.comment_count === 1 ? 'reply' : 'replies'}
              </Text>
            </Pressable>
            {/* Already yours: their copy's page, which sets your rating beside
                theirs once you've both rated it. Otherwise, a way to get it. */}
            {owned && !queued ? (
              <Pressable onPress={() => onOpenAlbum(item.album_id)} hitSlop={6}>
                <Text style={styles.addQueue}>Compare</Text>
              </Pressable>
            ) : (
              <Pressable onPress={onAddQueue} hitSlop={6} disabled={queued}>
                <Text style={styles.addQueue}>{queued ? 'Added' : 'Add to queue'}</Text>
              </Pressable>
            )}
          </View>
        </View>
      ) : null}
    </Pressable>
  )
}

/** One friend's post from any thread. Leads with the record, because a line of
 *  someone's opinion means little until you know what it is about. */
function FeedPostRow({ item, onOpen, onOpenUser }: { item: FeedPost; onOpen: () => void; onOpenUser: (id: number) => void }) {
  const tc = useColors()
  return (
    <Pressable
      style={({ pressed }) => [styles.fpRow, item.toMe && [styles.fpToMe, { borderColor: tc.green }], pressed && { opacity: 0.7 }]}
      onPress={onOpen}
    >
      <View style={styles.fpHead}>
        {item.thread.artUrl ? (
          <CoverImage url={item.thread.artUrl} displayPx={38} style={styles.fpArt} />
        ) : (
          <View style={[styles.fpArt, { backgroundColor: colors.inset }]} />
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.fpTitle} numberOfLines={1}>{item.thread.title}</Text>
          {!!item.thread.subtitle && (
            <Text style={styles.fpSub} numberOfLines={1}>{item.thread.subtitle}</Text>
          )}
        </View>
      </View>

      <View style={styles.fpBody}>
        {item.author.score != null && (
          <Text
            style={[styles.fpScore, { color: scoreColor(item.author.score) }]}
            maxFontSizeMultiplier={NUM_SCALE_CAP}
          >
            {item.author.score.toFixed(2)}
          </Text>
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.fpWho}>
            <Text onPress={() => onOpenUser(item.author.id)}>{item.author.name}</Text>
            <Text style={styles.fpKind}>
              {item.toMe
                ? ' replied to you'
                : item.isReply
                  ? ' replied'
                  : item.kind === 'review'
                    ? ' reviewed it'
                    : ' posted'}
            </Text>
          </Text>
          <Text style={styles.fpText} numberOfLines={3}>
            {item.isSpoiler ? 'Marked as a spoiler — open the thread to read it' : item.body}
          </Text>
        </View>
      </View>
    </Pressable>
  )
}

function FindFriends({ visible, onClose, onOpenFriend }: { visible: boolean; onClose: () => void; onOpenFriend: (id: number) => void }) {
  const tc = useColors()
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const [q, setQ] = useState('')

  const { data: results = [], isFetching } = useQuery({
    queryKey: ['user-search', q, user?.id],
    queryFn: () => searchUsers(q.trim(), user!.id),
    enabled: !!user && q.trim().length >= 2,
  })
  const { data: requests } = useQuery({
    queryKey: ['friend-requests', user?.id],
    queryFn: () => fetchFriendRequests(user!.id),
    enabled: !!user,
  })

  const incoming = requests?.incoming ?? []

  // This sheet is a native modal sitting on top of the navigator, so a push
  // from inside it lands on a screen nobody can see: the profile opens behind
  // the sheet, the sheet stays up, and tapping again just stacks another one.
  // Closing first is what puts the pushed screen in front.
  //
  // The ref guards the gap between the two — `visible` is already false while
  // the sheet animates out, but it is still on screen and still taking taps,
  // and a second one would push a second profile.
  const navigatingRef = useRef(false)
  useEffect(() => {
    if (visible) navigatingRef.current = false
  }, [visible])

  function openProfile(id: number) {
    if (navigatingRef.current) return
    navigatingRef.current = true
    onClose()
    onOpenFriend(id)
  }

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ['friend-requests', user?.id] })
    queryClient.invalidateQueries({ queryKey: ['user-search'] })
    queryClient.invalidateQueries({ queryKey: ['friends', user?.id] })
    queryClient.invalidateQueries({ queryKey: ['feed'] })
  }

  async function request(id: number) { if (user) { await addFriend(user.id, id); invalidate() } }
  async function accept(id: number) { if (user) { await acceptFriendRequest(user.id, id); invalidate() } }
  async function decline(id: number) { if (user) { await declineFriendRequest(user.id, id); invalidate() } }

  const showRequests = q.trim().length < 2 && incoming.length > 0

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <SafeAreaView style={styles.screen} edges={['top']}>
        <View style={styles.header}>
          <Text style={styles.title}>Find friends</Text>
          <Pressable onPress={onClose} hitSlop={12}><X size={22} color={tc.inkTertiary} /></Pressable>
        </View>
        <View style={[styles.searchBar, { borderColor: tc.border }]}>
          <Search size={16} color={tc.inkMuted} />
          <TextInput
            style={styles.searchInput}
            value={q}
            onChangeText={setQ}
            placeholder="Search by name"
            placeholderTextColor={tc.inkMuted}
            autoFocus
            autoCorrect={false}
          />
          {q.length > 0 && <Pressable onPress={() => setQ('')} hitSlop={8}><X size={15} color={tc.inkMuted} /></Pressable>}
        </View>

        {showRequests && (
          <>
            <Text style={styles.sectionLabel}>REQUESTS</Text>
            {incoming.map((u) => (
              <View key={u.id} style={styles.userRow}>
                <Pressable style={styles.userInfo} onPress={() => openProfile(u.id)}>
                  <Avatar name={u.name} url={u.avatarUrl} size={36} />
                  <Text style={styles.userName}>{u.name}</Text>
                </Pressable>
                <View style={styles.reqBtns}>
                  <Pressable style={styles.acceptBtn} onPress={() => accept(u.id)}>
                    <Text style={styles.acceptText}>Accept</Text>
                  </Pressable>
                  <Pressable style={styles.declineBtn} onPress={() => decline(u.id)}>
                    <Text style={styles.declineText}>Decline</Text>
                  </Pressable>
                </View>
              </View>
            ))}
          </>
        )}

        {q.trim().length < 2 ? (
          <ContactFriends
            onOpenProfile={openProfile}
            onRequest={request}
            onAccept={accept}
          />
        ) : (
        <FlatList
          data={results}
          keyExtractor={(u) => String(u.id)}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.list}
          ListHeaderComponent={
            isFetching ? <VinylSpinner size={32} style={{ marginVertical: spacing.md }} /> : null
          }
          renderItem={({ item }) => (
            <View style={styles.userRow}>
              <Pressable style={styles.userInfo} onPress={() => openProfile(item.id)}>
                <Avatar name={item.name} url={item.avatar_url} size={36} />
                <Text style={styles.userName}>{item.name}</Text>
              </Pressable>
              <FriendAction u={item} onRequest={() => request(item.id)} onAccept={() => accept(item.id)} />
            </View>
          )}
          ListEmptyComponent={
            !isFetching ? <Text style={styles.empty}>No users found.</Text> : null
          }
        />
        )}
      </SafeAreaView>
    </Modal>
  )
}

/** Find friends from the address book, under the search box while nothing is
 *  typed. The reason Apple wants before any contact leaves the phone is in the
 *  iOS permission prompt (NSContactsUsageDescription). Then it shows who's on
 *  Pressd (matched by phone
 *  number on the server, which keeps nothing; lib/contacts.ts) and offers an
 *  invite text to everyone else, carrying the App Store link (APP_STORE_URL).
 *
 *  Once connected, the list sits behind a Contacts row rather than filling the
 *  sheet every time it opens — it's opened straight away only on the visit
 *  that connected, which is the one time it was just asked for. */
function ContactFriends({ onOpenProfile, onRequest, onAccept }: {
  onOpenProfile: (id: number) => void
  onRequest: (id: number) => Promise<void>
  onAccept: (id: number) => Promise<void>
}) {
  const tc = useColors()
  const { user } = useAuth()
  const [access, setAccess] = useState<ContactsAccess | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    contactsAccess().then(setAccess).catch(() => setAccess('undetermined'))
  }, [])

  const granted = access === 'granted'
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['contact-matches', user?.id],
    queryFn: async () => {
      const book = await readAddressBook()
      const phones: string[] = []
      const owner: number[] = [] // phones[i] belongs to book[owner[i]]
      book.forEach((c, ci) => c.numbers.forEach((n) => { phones.push(n); owner.push(ci) }))
      const matches = phones.length ? await matchContacts(phones) : []
      const matchedContacts = new Set(matches.map((m) => owner[m.phone_index]))
      return {
        onPressd: matches.map((m) => ({ ...m, contactName: book[owner[m.phone_index]]?.name ?? '' })),
        invite: book.filter((_, ci) => !matchedContacts.has(ci)),
      }
    },
    enabled: !!user && granted,
    staleTime: 5 * 60_000,
  })

  async function connect() {
    const next = await requestContactsAccess()
    setAccess(next)
    if (next === 'granted') setOpen(true)
  }

  function sendInvite(c: AddressBookEntry) {
    // The App Store listing, not the web invite link: a contact on a phone wants
    // the app, and the listing opens straight in the App Store.
    const body = `I’m rating albums on Pressd — come compare music taste with me: ${APP_STORE_URL}`
    // If they join and verify any of these numbers, they get a request from you.
    inviteContact(c.numbers)
    // iOS reads "sms:<number>&body=…"; the number as the contact stores it.
    Linking.openURL(`sms:${encodeURIComponent(c.rawNumbers[0] ?? '')}&body=${encodeURIComponent(body)}`).catch(() => {})
  }

  if (access === null) return null

  if (!granted) {
    return (
      <View style={styles.contactsCard}>
        <View style={styles.contactsIcon}><BookUser size={20} color={tc.green} /></View>
        {/* No explanation here: iOS's own prompt carries it
            (NSContactsUsageDescription), and nothing is read before it. */}
        <Text style={styles.contactsTitle}>Find friends from your contacts</Text>
        {access === 'denied' ? (
          <Pressable style={styles.contactsBtn} onPress={() => Linking.openSettings().catch(() => {})}>
            <Text style={styles.contactsBtnText}>Allow contacts in Settings</Text>
          </Pressable>
        ) : (
          <Pressable style={styles.contactsBtn} onPress={connect}>
            <Text style={styles.contactsBtnText}>Connect contacts</Text>
          </Pressable>
        )}
      </View>
    )
  }

  if (!open) {
    const found = data?.onPressd.length ?? 0
    return (
      <Pressable
        style={({ pressed }) => [styles.contactsRow, pressed && styles.contactsRowPressed]}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel="Open contacts"
      >
        <View style={styles.contactsRowIcon}><BookUser size={18} color={tc.green} /></View>
        <View style={{ flex: 1 }}>
          <Text style={styles.userName}>Contacts</Text>
          {data && (
            <Text style={styles.contactSub}>
              {found === 0 ? 'None on Pressd yet' : `${found} on Pressd`}
            </Text>
          )}
        </View>
        <ChevronRight size={18} color={tc.inkMuted} />
      </Pressable>
    )
  }

  const back = (
    <Pressable style={styles.contactsBack} onPress={() => setOpen(false)} hitSlop={8} accessibilityRole="button">
      <ChevronLeft size={18} color={tc.green} />
      <Text style={styles.contactsBackText}>Contacts</Text>
    </Pressable>
  )

  if (isLoading) return <View>{back}<VinylSpinner size={48} style={{ marginTop: spacing.xl }} /></View>
  if (error || !data) {
    return (
      <View>
        {back}
        <Pressable onPress={() => refetch()}>
          <Text style={styles.empty}>{error instanceof Error ? error.message : 'Couldn’t check your contacts.'} Tap to try again.</Text>
        </Pressable>
      </View>
    )
  }

  type Row = (ContactMatch & { contactName: string }) | AddressBookEntry
  const sections: { key: string; title: string; data: Row[] }[] = [
    { key: 'on', title: 'ON PRESSD', data: data.onPressd },
    { key: 'invite', title: 'INVITE TO PRESSD', data: data.invite },
  ].filter((sec) => sec.data.length > 0)

  return (
    <SectionList<Row>
      sections={sections}
      keyExtractor={(r) => ('phone_index' in r ? `u${r.id}` : `c${r.id}`)}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: 130 }}
      stickySectionHeadersEnabled={false}
      renderSectionHeader={({ section }) => <Text style={styles.sectionLabel}>{section.title}</Text>}
      ListHeaderComponent={
        <>
          {back}
          {data.onPressd.length === 0 ? (
            <Text style={styles.contactsNone}>None of your contacts are on Pressd yet.</Text>
          ) : null}
        </>
      }
      renderItem={({ item }) =>
        'phone_index' in item ? (
          <View style={styles.userRow}>
            <Pressable style={styles.userInfo} onPress={() => onOpenProfile(item.id)}>
              <Avatar name={item.name} url={item.avatar_url} size={36} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.userName} numberOfLines={1}>{item.name}</Text>
                {item.contactName && item.contactName !== item.name ? (
                  <Text style={styles.contactSub} numberOfLines={1}>{item.contactName}</Text>
                ) : null}
              </View>
            </Pressable>
            <FriendAction u={item} onRequest={() => onRequest(item.id).then(() => refetch())} onAccept={() => onAccept(item.id).then(() => refetch())} />
          </View>
        ) : (
          <View style={styles.userRow}>
            <View style={styles.userInfo}>
              <Avatar name={item.name} size={36} />
              <Text style={[styles.userName, { flex: 1 }]} numberOfLines={1}>{item.name}</Text>
            </View>
            <Pressable style={[styles.inviteBtn, { borderColor: tc.green }]} onPress={() => sendInvite(item)} accessibilityLabel={`Invite ${item.name}`}>
              <Text style={styles.inviteBtnText}>Invite</Text>
            </Pressable>
          </View>
        )
      }
    />
  )
}

// The 5–10 scale line: friends as colored bubbles at their score, you as a dark
// tick. No numbers under it — the stack below carries the exact scores.
function NumberLine({ raters }: { raters: CompareItem['raters'] }) {
  const tc = useColors()
  const pos = (score: number) => ((clamp(score, 5, 10) - 5) / 5) * CONTENT_W
  return (
    <View style={styles.line}>
      <LinearGradient
        colors={['#d9a6a2', '#d8c99c', '#8fbb8c']}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 0 }}
        style={styles.lineTrack}
      />
      {raters.map((r, i) => {
        const x = pos(r.score)
        // A real picture replaces the initial in the bubble; the tick below it
        // still takes the name's color, so the mark stays findable on the line
        // whether or not the photo reads at 26px.
        const color = r.is_you ? tc.ink : avatarColor(r.name)
        if (r.is_you) {
          // Same bubble as friends, set apart by a soft glow ring.
          return (
            <View key={i} pointerEvents="none">
              <View style={[styles.lineTick, { left: x - 1.5, backgroundColor: color }]} />
              <View style={[styles.youGlow, { left: clamp(x - 15, 0, CONTENT_W - 30) }]}>
                {r.avatar_url ? (
                  <Image source={{ uri: r.avatar_url }} style={[styles.bubbleImg, { borderColor: tc.bg }]} contentFit="cover" />
                ) : (
                  <View style={[styles.youBubble, { borderColor: tc.bg }]}>
                    <Text style={styles.bubbleText}>{r.name[0]?.toUpperCase()}</Text>
                  </View>
                )}
              </View>
            </View>
          )
        }
        return (
          <View key={i} pointerEvents="none">
            <View style={[styles.lineTick, { left: x - 1.5, backgroundColor: color }]} />
            <View style={[[styles.bubble, { borderColor: tc.bg }], { left: clamp(x - 13, 0, CONTENT_W - 26), backgroundColor: color }]}>
              {r.avatar_url ? (
                <Image source={{ uri: r.avatar_url }} style={[styles.bubbleImg, { borderColor: tc.bg }]} contentFit="cover" />
              ) : (
                <Text style={styles.bubbleText}>{r.name[0]?.toUpperCase()}</Text>
              )}
            </View>
          </View>
        )
      })}
      <View style={styles.axis}>
        {[5, 6, 7, 8, 9, 10].map((n) => (
          <Text key={n} style={styles.axisLabel}>{n}</Text>
        ))}
      </View>
    </View>
  )
}

function CompareCard({
  item,
  onOpen,
  onOpenUser,
}: {
  item: CompareItem
  onOpen: (id: number) => void
  onOpenUser: (id: number) => void
}) {
  const tc = useColors()
  const week = item.recent ? ' this week' : ''
  const subtitle =
    item.highlight === 'disagreement'
      ? `Widest disagreement${week} · ${item.spread.toFixed(1)} spread`
      : `${item.friend_count} ${item.friend_count === 1 ? 'friend' : 'friends'} rated${week}`
  const subColor = item.highlight === 'disagreement' ? DOWN : tc.green

  return (
    <View style={styles.compareCard}>
      <View style={styles.compareHead}>
        <AlbumTile name={item.album_name} url={item.album_art_url} size={72} />
        <View style={styles.compareHeadText}>
          {/* The title is the way in — a separate "View album" button underneath
              said the same thing twice, and the name is what you were reaching
              for anyway. */}
          <Pressable
            onPress={() => onOpen(item.album_id)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`View ${item.album_name}`}
          >
            <Text style={styles.compareName} numberOfLines={1}>{item.album_name}</Text>
          </Pressable>
          <Text style={styles.compareMeta} numberOfLines={1}>
            {item.artist}{item.year ? ` · ${item.year}` : ''}
          </Text>
          <Text style={[styles.compareSub, { color: subColor }]}>{subtitle}</Text>
        </View>
      </View>

      <NumberLine raters={item.raters} />

      <View style={styles.stack}>
        {item.raters.map((r, i) => (
          <View key={i} style={styles.stackRow}>
            {/* Avatar + name are the link. Your own row isn't one — you're
                already looking at your ratings. */}
            <Pressable
              style={styles.stackWho}
              onPress={() => !r.is_you && onOpenUser(r.user_id)}
              disabled={r.is_you}
              hitSlop={6}
              accessibilityRole={r.is_you ? undefined : 'button'}
              accessibilityLabel={r.is_you ? undefined : `View ${r.name}'s profile`}
            >
              <Avatar
                name={r.name}
                url={r.avatar_url}
                size={28}
                style={r.is_you && !r.avatar_url ? { backgroundColor: YOU_FILL } : undefined}
              />
              <Text style={styles.stackName}>{r.is_you ? 'You' : r.name}</Text>
            </Pressable>
            {r.review ? (
              <Text style={styles.stackReview} numberOfLines={1}>“{r.review}”</Text>
            ) : (
              <View style={{ flex: 1 }} />
            )}
            <Text style={[styles.stackScore, { color: scoreColor(r.score) }]} numberOfLines={1} maxFontSizeMultiplier={NUM_SCALE_CAP}>{r.score.toFixed(2)}</Text>
          </View>
        ))}
      </View>

    </View>
  )
}

function FriendAction({ u, onRequest, onAccept }: { u: UserSearchResult; onRequest: () => void; onAccept: () => void }) {
  if (u.already_friends) return <Text style={styles.friendsTag}>Friends</Text>
  if (u.request_received) return (
    <Pressable style={styles.acceptBtn} onPress={onAccept}><Text style={styles.acceptText}>Accept</Text></Pressable>
  )
  if (u.request_sent) return <Text style={styles.pendingTag}>Requested</Text>
  return (
    <Pressable style={styles.addBtn} onPress={onRequest}>
      <UserPlus size={15} color="#fff" />
      <Text style={styles.addBtnText}>Add</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  // No rule between posts: their own spacing sets them apart.
  fpRow: { paddingVertical: spacing.lg },
  // A reply to you is the one row on this screen addressed to you rather than
  // merely visible to you, so it carries a rule the others do not.
  fpToMe: { borderLeftWidth: 2, paddingLeft: spacing.md },
  fpHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  fpArt: { width: 38, height: 38, borderRadius: radii.sm },
  fpTitle: { fontFamily: fonts.display, fontSize: 15, color: colors.ink },
  fpSub: { fontFamily: fonts.body, fontSize: 12, color: colors.inkTertiary },
  fpBody: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.md, alignItems: 'flex-start' },
  fpScore: { fontFamily: fonts.display, fontSize: 20, minWidth: 44 },
  fpWho: { fontFamily: fonts.bodySemiBold, fontSize: 13, color: colors.ink },
  fpKind: { fontFamily: fonts.body, color: colors.inkTertiary },
  fpText: { fontFamily: fonts.body, fontSize: 14, lineHeight: 20, color: colors.ink, marginTop: 3 },
  screen: { flex: 1, backgroundColor: colors.bg },
  fill: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    marginTop: spacing.md,
  },
  pageTitle: { flexShrink: 0, fontFamily: fonts.displayBlack, fontSize: 40, color: colors.ink, letterSpacing: 0.5 },
  compactHeader: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
    backgroundColor: colors.bg,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  compactTitle: { fontFamily: fonts.displayBlack, fontSize: 22, color: colors.ink, letterSpacing: 0.5 },
  title: { fontFamily: fonts.display, fontSize: 34, color: colors.ink, letterSpacing: 1 },
  findBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.greenSoft, paddingHorizontal: 12, paddingVertical: 8, borderRadius: radii.pill },
  findBtnText: { fontFamily: fonts.bodySemiBold, fontSize: 13, color: colors.green },
  badge: { backgroundColor: DOWN, borderRadius: 9, minWidth: 18, height: 18, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  badgeText: { fontFamily: fonts.bodyBold, fontSize: 11, color: '#fff' },

  tabsScroll: { flexGrow: 0, marginTop: spacing.lg },
  // Four labels at a 24pt gap overflow a narrow screen and clip mid-word on
  // the last one. The row scrolls, so nothing is unreachable, but a tab sliced
  // in half reads as broken rather than scrollable — tighter spacing fits all
  // four on every current iPhone and the scroll stays as the safety valve.
  tabs: { flexDirection: 'row', gap: spacing.lg, paddingHorizontal: spacing.lg, paddingRight: spacing.lg },
  tab: { alignItems: 'center', gap: 6 },
  tabText: { fontFamily: fonts.bodySemiBold, fontSize: 15, color: colors.inkMuted },
  tabTextActive: { color: colors.ink },
  tabUnderline: { height: 2, width: '100%', borderRadius: 1, backgroundColor: 'transparent' },
  tabUnderlineActive: { backgroundColor: colors.green },

  list: { paddingHorizontal: spacing.lg, paddingBottom: 130 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, },

  dayHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.xl, marginBottom: spacing.sm },
  dayLabel: { fontFamily: fonts.bodyBold, fontSize: 11, letterSpacing: 1.2, color: colors.inkMuted },
  dayRule: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.border },

  row: { paddingVertical: spacing.lg },
  rowMain: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  cluster: { width: 66, height: 40 },
  albumPos: { position: 'absolute', left: 26, top: 0 },
  avatarPos: { position: 'absolute', left: 0, top: 0 },
  rowText: { flex: 1, minWidth: 0 },
  line1: { fontSize: 15, lineHeight: 21 },
  bold: { fontFamily: fonts.bodyBold, color: colors.ink },
  reg: { fontFamily: fonts.body, color: colors.inkSecondary },
  line2: { fontFamily: fonts.body, fontSize: 12, color: colors.inkTertiary, marginTop: 2 },
  rowRight: { alignItems: 'flex-end', minWidth: 60 },
  score: { fontFamily: fonts.bodyBold, fontSize: 22 },
  gap: { fontFamily: fonts.bodyBold, fontSize: 11, marginTop: 1 },
  rateBtn: { backgroundColor: colors.green, paddingHorizontal: 16, paddingVertical: 8, borderRadius: radii.sm },
  rateBtnText: { fontFamily: fonts.bodySemiBold, fontSize: 13, color: '#fff' },

  reviewBlock: { marginLeft: 66 + spacing.md, marginTop: spacing.sm },
  reviewQuote: { fontFamily: fonts.displayRegular, fontSize: 15, lineHeight: 22, color: colors.ink },
  reviewActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.xl, marginTop: spacing.sm },
  actionBtn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  actionText: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.inkTertiary },
  addQueue: { fontFamily: fonts.bodySemiBold, fontSize: 13, color: colors.green },

  friendRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md },
  friendName: { fontFamily: fonts.bodySemiBold, fontSize: 16, color: colors.ink },
  friendBio: { fontFamily: fonts.body, fontSize: 13, color: colors.inkTertiary, marginTop: 1 },

  // Compare
  compareCard: { paddingVertical: spacing.lg },
  compareGap: { marginTop: spacing.sm },
  compareHead: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  compareHeadText: { flex: 1, minWidth: 0, paddingTop: 2 },
  compareName: { fontFamily: fonts.bodyBold, fontSize: 20, color: colors.ink },
  compareMeta: { fontFamily: fonts.body, fontSize: 13, color: colors.inkTertiary, marginTop: 2 },
  compareSub: { fontFamily: fonts.bodySemiBold, fontSize: 13, marginTop: 6 },

  line: { height: 66, marginTop: spacing.lg },
  lineTrack: { position: 'absolute', left: 0, right: 0, top: 38, height: 5, borderRadius: 3 },
  bubble: {
    position: 'absolute',
    top: 6,
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
  },
  bubbleText: { fontFamily: fonts.bodyBold, fontSize: 11, color: '#fff' },
  lineTick: { position: 'absolute', top: 32, width: 3, height: 11, borderRadius: 1.5 },
  // Fills the bubble edge to edge. Keeps the same ring as the initial version
  // so a photo and a fallback sit identically on the line.
  bubbleImg: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
  },
  youGlow: {
    position: 'absolute',
    top: 4,
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(45,106,79,0.30)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  youBubble: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: YOU_FILL,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.green,
    shadowOpacity: 0.9,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 0 },
    elevation: 4,
  },
  axis: { position: 'absolute', left: 0, right: 0, top: 50, flexDirection: 'row', justifyContent: 'space-between' },
  axisLabel: { fontFamily: fonts.body, fontSize: 11, color: colors.inkMuted },

  stack: { marginTop: spacing.md },
  stackRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 6 },
  // Avatar + name as one tap target. Sized to its contents so the review text
  // beside it keeps the rest of the row.
  stackWho: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  stackName: { fontFamily: fonts.bodyBold, fontSize: 15, color: colors.ink },
  stackReview: { flex: 1, fontFamily: fonts.displayRegular, fontSize: 14, color: colors.inkSecondary },
  stackScore: { fontFamily: fonts.bodyBold, fontSize: 18 },

  empty: { fontFamily: fonts.body, fontSize: 14, color: colors.inkTertiary, textAlign: 'center', marginTop: spacing.xxl, paddingHorizontal: spacing.lg },

  // Find friends modal
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    paddingHorizontal: spacing.md,
    height: 44,
    backgroundColor: colors.raised,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  searchInput: { flex: 1, fontFamily: fonts.body, fontSize: 15, color: colors.ink },
  sectionLabel: {
    fontFamily: fonts.labelBold,
    fontSize: 11,
    letterSpacing: 1.2,
    color: colors.inkMuted,
    paddingHorizontal: spacing.lg,
    marginTop: spacing.lg,
    marginBottom: spacing.xs,
  },
  userRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  userInfo: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, flex: 1, minWidth: 0 },
  userName: { fontFamily: fonts.bodySemiBold, fontSize: 15, color: colors.ink },
  reqBtns: { flexDirection: 'row', gap: spacing.sm },
  addBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: colors.green, paddingHorizontal: 14, paddingVertical: 8, borderRadius: radii.pill },
  addBtnText: { fontFamily: fonts.bodySemiBold, fontSize: 13, color: '#fff' },
  acceptBtn: { backgroundColor: colors.green, paddingHorizontal: 14, paddingVertical: 8, borderRadius: radii.pill },
  acceptText: { fontFamily: fonts.bodySemiBold, fontSize: 13, color: '#fff' },
  declineBtn: { backgroundColor: colors.inset, paddingHorizontal: 14, paddingVertical: 8, borderRadius: radii.pill },
  declineText: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.inkSecondary },
  friendsTag: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.inkTertiary },
  contactsCard: { marginHorizontal: spacing.lg, marginTop: spacing.lg, padding: spacing.lg, borderRadius: radii.lg, backgroundColor: colors.greenSoft, alignItems: 'flex-start' },
  contactsIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' },
  contactsTitle: { fontFamily: fonts.display, fontSize: 20, color: colors.ink, marginTop: spacing.md },
  contactsBtn: { marginTop: spacing.lg, backgroundColor: colors.green, paddingHorizontal: 18, paddingVertical: 11, borderRadius: radii.pill },
  contactsBtnText: { fontFamily: fonts.bodySemiBold, fontSize: 14.5, color: '#fff' },
  contactsNone: { fontFamily: fonts.body, fontSize: 14, color: colors.inkTertiary, paddingHorizontal: spacing.lg, marginTop: spacing.lg },
  contactsRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, marginTop: spacing.sm },
  contactsRowPressed: { backgroundColor: colors.inset },
  contactsRowIcon: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.greenSoft, alignItems: 'center', justifyContent: 'center' },
  contactsBack: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: spacing.md, paddingTop: spacing.md, alignSelf: 'flex-start' },
  contactsBackText: { fontFamily: fonts.bodySemiBold, fontSize: 15, color: colors.green },
  contactSub: { fontFamily: fonts.body, fontSize: 12.5, color: colors.inkTertiary, marginTop: 1 },
  inviteBtn: { borderWidth: 1, paddingHorizontal: 14, paddingVertical: 7, borderRadius: radii.pill },
  inviteBtnText: { fontFamily: fonts.bodySemiBold, fontSize: 13, color: colors.green },
  pendingTag: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.inkMuted },
})
