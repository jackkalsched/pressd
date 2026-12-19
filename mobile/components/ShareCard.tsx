// The share sheet: a rating as a picture to post or send, in one of the formats
// drawn in ShareFormats.tsx (story, top songs, banner), picked by name between
// two arrows; the story and top songs take Auto / Light / Dark under the card,
// the banner its four looks. Web's ShareCard.tsx is the same sheet: change both.
//
// Reached two ways — automatically after submitting a rating, and from the
// Share control on any finished album — so it takes the album to render rather
// than assuming it belongs to the viewer. Rank and distribution are computed
// against *that album's owner* (useShareStats).
import { useMemo, useRef, useState } from 'react'
import { Animated, Dimensions, Easing, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import VinylSpinner from './VinylSpinner'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Image } from 'expo-image'
import { captureRef } from 'react-native-view-shot'
import * as Sharing from 'expo-sharing'
import { ChevronLeft, ChevronRight, Share2, X } from 'lucide-react-native'
import { useQuery } from '@tanstack/react-query'
import type { Album } from '@pressd/shared/types'
import { shareTheme, type ShareMode, type ShareTheme } from '@pressd/shared/shareTone'
import { fetchCoverTone } from '../lib/api'
import { colors, fonts, useColors } from '../theme/tokens'
import {
  BANNER_LOOKS,
  BannerCard,
  StoryCard,
  TopSongsCard,
  useShareStats,
  type BannerLook,
  type ShareStats,
} from './ShareFormats'

const SCREEN_W = Dimensions.get('window').width
// Fits the phone with a margin, capped so it doesn't balloon on a tablet.
const CARD_W = Math.min(SCREEN_W - 32, 420)
const STORY_W = CARD_W * 0.62
// One slide between formats: slow off the mark, fastest midway, settling in.
const SLIDE_MS = 440
const SLIDE_EASING = Easing.inOut(Easing.cubic)

type Format = 'story' | 'songs' | 'banner'
const FORMATS: { key: Format; label: string }[] = [
  { key: 'story', label: 'Story' },
  { key: 'songs', label: 'Top songs' },
  { key: 'banner', label: 'Banner' },
]

// The story and top songs pick light or dark from the cover, or take the one chosen here.
const MODES: { key: ShareMode; label: string }[] = [
  { key: 'auto', label: 'Auto' },
  { key: 'light', label: 'Light' },
  { key: 'dark', label: 'Dark' },
]

type CardProps = { format: Format; album: Album; stats: ShareStats; look: BannerLook; theme: ShareTheme }
function FormatCard({ format, album, stats, look, theme }: CardProps) {
  if (format === 'story') return <StoryCard album={album} stats={stats} theme={theme} w={STORY_W} />
  if (format === 'songs') return <TopSongsCard album={album} stats={stats} theme={theme} w={CARD_W} />
  return <BannerCard album={album} look={look} w={CARD_W} />
}

export default function ShareCard({ album, onClose }: { album: Album; onClose: () => void }) {
  const tc = useColors()
  const cardRef = useRef<View>(null)
  const [sharing, setSharing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [index, setIndex] = useState(0)
  // The format sliding in, and from which side (+1 from the right).
  const [incoming, setIncoming] = useState<{ to: number; dir: number } | null>(null)
  const [slide] = useState(() => new Animated.Value(0))
  const [look, setLook] = useState<BannerLook>('dark')
  const [mode, setMode] = useState<ShareMode>('auto')
  const { data: tone } = useQuery({
    queryKey: ['cover-tone', album.id],
    queryFn: () => fetchCoverTone(album.id),
    staleTime: Infinity,
  })
  const theme = useMemo(() => shareTheme(tone, mode), [tone, mode])
  const stats = useShareStats(album)
  const format = FORMATS[index].key

  // The arrows wrap: past the last format comes the first.
  function step(dir: number) {
    if (incoming) return
    const to = (index + dir + FORMATS.length) % FORMATS.length
    // The card on screen only carries the slide while one runs, so the value is
    // reset here, before it's attached: resetting it after a native-driven run
    // could leave the arrived card parked off-screen until something redrew it.
    slide.setValue(0)
    setIncoming({ to, dir })
    Animated.timing(slide, { toValue: 1, duration: SLIDE_MS, easing: SLIDE_EASING, useNativeDriver: true }).start(() => {
      setIndex(to)
      setIncoming(null)
    })
  }

  async function share() {
    if (sharing) return
    setSharing(true)
    setError(null)
    try {
      const uri = await captureRef(cardRef, { format: 'png', quality: 1 })
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: album.albumName })
      } else {
        setError('Sharing is not available on this device.')
      }
    } catch {
      setError('Could not render the card. Please try again.')
    } finally {
      setSharing(false)
    }
  }

  const dir = incoming?.dir ?? 1
  const out = slide.interpolate({ inputRange: [0, 1], outputRange: [0, -dir * SCREEN_W] })
  const into = slide.interpolate({ inputRange: [0, 1], outputRange: [dir * SCREEN_W, 0] })
  const shown = FORMATS[incoming?.to ?? index]

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <Text allowFontScaling={false} style={styles.headerTitle}>Share</Text>
        <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Close">
          <X size={22} color={tc.inkTertiary} />
        </Pressable>
      </View>

      <View style={styles.picker}>
        <Pressable onPress={() => step(-1)} hitSlop={14} accessibilityLabel="Previous format">
          <ChevronLeft size={26} color={tc.ink} />
        </Pressable>
        <Text allowFontScaling={false} style={styles.pickerLabel}>{shown.label}</Text>
        <Pressable onPress={() => step(1)} hitSlop={14} accessibilityLabel="Next format">
          <ChevronRight size={26} color={tc.ink} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.stage}>
          <Animated.View style={incoming ? { transform: [{ translateX: out }] } : null}>
            {/* Captured region — everything inside becomes the shared PNG. */}
            <View ref={cardRef} collapsable={false}>
              <FormatCard format={format} album={album} stats={stats} look={look} theme={theme} />
            </View>
          </Animated.View>
          {incoming && (
            <Animated.View style={[styles.incoming, { transform: [{ translateX: into }] }]}>
              <FormatCard format={FORMATS[incoming.to].key} album={album} stats={stats} look={look} theme={theme} />
            </Animated.View>
          )}
        </View>

        {shown.key === 'banner' && (
          <View style={styles.looks}>
            {BANNER_LOOKS.map((l) => (
              <Pressable
                key={l.key}
                onPress={() => setLook(l.key)}
                accessibilityLabel={`${l.key} banner`}
                style={[styles.look, { borderColor: look === l.key ? tc.green : tc.border }]}
              >
                {l.key === 'blur' && album.albumArtUrl ? (
                  <Image source={{ uri: album.albumArtUrl }} style={styles.lookFill} blurRadius={8} contentFit="cover" />
                ) : (
                  <View style={[styles.lookFill, { backgroundColor: l.swatch }]} />
                )}
              </Pressable>
            ))}
          </View>
        )}

        {shown.key !== 'banner' && (
          <View style={[styles.modes, { borderColor: tc.border }]} accessibilityRole="radiogroup">
            {MODES.map((m) => (
              <Pressable
                key={m.key}
                onPress={() => setMode(m.key)}
                accessibilityRole="radio"
                accessibilityState={{ selected: mode === m.key }}
                style={[styles.mode, mode === m.key && { backgroundColor: tc.ink }]}
              >
                <Text allowFontScaling={false} style={[styles.modeText, { color: mode === m.key ? tc.bg : tc.inkSecondary }]}>{m.label}</Text>
              </Pressable>
            ))}
          </View>
        )}

        {error && <Text allowFontScaling={false} style={styles.error}>{error}</Text>}
      </ScrollView>

      {/* Share sits directly under the card, so what you're sending and the
          control that sends it read as one unit. */}
      <View style={styles.actions}>
        <Pressable
          style={({ pressed }) => [styles.shareBtn, pressed && { backgroundColor: colors.greenPressed }]}
          onPress={share}
          disabled={sharing || !!incoming}
          accessibilityLabel={`Share ${album.albumName}`}
        >
          {sharing ? (
            <VinylSpinner color="#fff" />
          ) : (
            <>
              <Share2 size={17} color="#fff" />
              <Text allowFontScaling={false} style={styles.shareBtnText}>Share</Text>
            </>
          )}
        </Pressable>
        <Pressable style={[styles.doneBtn, { borderColor: tc.border }]} onPress={onClose}>
          <Text allowFontScaling={false} style={styles.doneBtnText}>Done</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  headerTitle: { fontFamily: fonts.bodySemiBold, fontSize: 16, color: colors.ink },
  picker: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 28, paddingVertical: 14 },
  pickerLabel: { fontFamily: fonts.display, fontSize: 20, color: colors.ink, minWidth: 120, textAlign: 'center' },
  // Each format is shorter than the room left, so centre it there; flexGrow
  // lets it still scroll when a card is taller than the viewport.
  scroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingBottom: 16 },
  // Full width so a card can slide in from off the screen's edge.
  stage: { width: SCREEN_W, alignItems: 'center', justifyContent: 'center' },
  incoming: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
  looks: { flexDirection: 'row', gap: 14, marginTop: 18 },
  look: { width: 38, height: 38, borderRadius: 19, borderWidth: 2, padding: 3 },
  lookFill: { flex: 1, borderRadius: 16 },
  modes: { flexDirection: 'row', borderWidth: 1, borderRadius: 999, padding: 3, marginTop: 18 },
  mode: { minWidth: 72, alignItems: 'center', paddingVertical: 8, paddingHorizontal: 14, borderRadius: 999 },
  modeText: { fontFamily: fonts.bodyMedium, fontSize: 13 },
  error: { fontFamily: fonts.body, fontSize: 12, color: '#c0392b', textAlign: 'center', marginTop: 10, paddingHorizontal: 24 },
  actions: { flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingBottom: 12, paddingTop: 4 },
  shareBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.green,
    borderRadius: 12,
    paddingVertical: 15,
  },
  shareBtnText: { fontFamily: fonts.bodySemiBold, fontSize: 15, color: '#fff' },
  doneBtn: {
    paddingHorizontal: 24,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    borderWidth: 1,
    backgroundColor: colors.raised,
  },
  doneBtnText: { fontFamily: fonts.bodyMedium, fontSize: 15, color: colors.inkSecondary },
})
