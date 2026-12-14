// The share sheet's formats (ShareCard.tsx): a banner in four looks, the top
// three songs, and a 9:16 story. Each is drawn on
// its own design grid and scaled to whatever width it's given (`w`), so the
// same component draws the carousel's thumbnail and the card that's captured.
// Web's ShareFormats.tsx draws the same cards on the same grids: change both.
// They stay light whatever the phone's appearance (a picture people post).
import { useMemo } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Image } from 'expo-image'
import { useQuery } from '@tanstack/react-query'
import {
  songScoreColor,
  EP_MAX_TRACKS,
  fitTitleSize,
  type Album,
} from '@pressd/shared/types'
import { fetchAlbums } from '../lib/api'
import { fonts } from '../theme/tokens'

const INK = '#1c1917'
const INK2 = '#57534e'
const GREEN = '#2d6a4f'
const CORAL = '#b0402f'
const WARM = '#8a7f72'
const FAINT = '#b3a99c'
const CREAM = '#f7f5f2'
const HAIRLINE = 'rgba(28,25,23,0.12)'
export const DIST_BINS = 22

/** What every format says about one rated copy: its songs best first, and
 *  where it sits in its owner's library (the story's distribution). */
export function useShareStats(album: Album) {
  const ownerId = album.userId ?? undefined
  const { data: ratedAlbums = [] } = useQuery({
    queryKey: ['albums', 'rated', ownerId],
    queryFn: () => fetchAlbums({ status: 'rated', userId: ownerId }),
    enabled: ownerId != null,
  })
  return useMemo(() => {
    const rated = album.songs.filter((s) => s.score !== null)
    const byScore = [...rated].sort((a, b) => b.score! - a.score!)
    const scores = ratedAlbums.map((a) => a.score).filter((s): s is number => s !== null)
    const bin = (s: number) => Math.min(DIST_BINS - 1, Math.max(0, Math.round(((s - 1) / 9) * (DIST_BINS - 1))))
    const bins = Array.from({ length: DIST_BINS }, () => 0)
    for (const s of scores) bins[bin(s)] += 1
    return {
      byScore,
      songMean: rated.length ? rated.reduce((t, s) => t + s.score!, 0) / rated.length : null,
      bins,
      maxBin: Math.max(1, ...bins),
      markerBin: album.score !== null ? bin(album.score) : -1,
    }
  }, [album, ratedAlbums])
}
export type ShareStats = ReturnType<typeof useShareStats>

const ratedOn = (album: Album) =>
  new Date(album.dateRated ?? Date.now()).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const scoreText = (n: number | null) => (n === null ? '—' : n.toFixed(2))

function Cover({ album, size, radius }: { album: Album; size: number; radius: number }) {
  return album.albumArtUrl ? (
    <Image source={{ uri: album.albumArtUrl }} style={{ width: size, height: size, borderRadius: radius }} contentFit="cover" />
  ) : (
    <View style={{ width: size, height: size, borderRadius: radius, backgroundColor: '#e2dbd0' }} />
  )
}

/** The cover blown up and blurred behind a pale wash: the backdrop of the top
 *  songs and story cards, and the banner's fourth look (darkened instead). */
function BlurredCover({ album, dark = false, wash = 0.62 }: { album: Album; dark?: boolean; wash?: number }) {
  return (
    <>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: dark ? '#1c1917' : CREAM }]} />
      {album.albumArtUrl && (
        <Image source={{ uri: album.albumArtUrl }} style={[StyleSheet.absoluteFill, { transform: [{ scale: 1.4 }] }]} contentFit="cover" blurRadius={60} />
      )}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: dark ? 'rgba(20,18,17,0.45)' : `rgba(247,245,242,${wash})` }]} />
    </>
  )
}

function Mark({ u, color = INK }: { u: (n: number) => number; color?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: u(10) }}>
      <Image source={require('../assets/icon.png')} style={{ width: u(36), height: u(36), borderRadius: u(8) }} contentFit="contain" />
      <Text allowFontScaling={false} style={{ fontFamily: fonts.wordmark, fontSize: u(30), color, letterSpacing: -0.3 }}>Pressd</Text>
    </View>
  )
}

// ── Banner ────────────────────────────────────────────────────────────────

export type BannerLook = 'dark' | 'green' | 'light' | 'blur'
export const BANNER_LOOKS: { key: BannerLook; swatch: string }[] = [
  { key: 'dark', swatch: '#1c1a18' },
  { key: 'green', swatch: GREEN },
  { key: 'light', swatch: CREAM },
  { key: 'blur', swatch: '' },
]
const BANNER_W = 1150
const BANNER_H = 290
// The title column's width on each grid, for fitTitleSize: what's left beside
// the cover and a two-decimal score. Web's ShareFormats.tsx uses the same.
const BANNER_TITLE_W = 480
const SONGS_TITLE_W = 270
const STORY_TITLE_W = 912

export function BannerCard({ album, look, w }: { album: Album; look: BannerLook; w: number }) {
  const u = (px: number) => (px * w) / BANNER_W
  const light = look === 'light'
  const bg = look === 'dark' ? '#1c1a18' : look === 'green' ? GREEN : CREAM
  const title = light ? INK : '#ffffff'
  const sub = light ? WARM : look === 'green' ? 'rgba(255,255,255,0.72)' : 'rgba(255,255,255,0.62)'
  // On green any score hue would fight the fill, so the number goes white there.
  const score =
    album.score === null ? title : look === 'green' ? '#ffffff' : songScoreColor(album.score, !light)
  return (
    <View style={{ width: w, height: u(BANNER_H), borderRadius: u(56), overflow: 'hidden', backgroundColor: bg }}>
      {look === 'blur' && <BlurredCover album={album} dark />}
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', paddingLeft: u(30), paddingRight: u(56), gap: u(34) }}>
        <Cover album={album} size={u(230)} radius={u(30)} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text allowFontScaling={false} numberOfLines={1} style={{ fontFamily: fonts.displayBlack, fontSize: u(fitTitleSize(album.albumName, 68, BANNER_TITLE_W, 1, 44)), color: title }}>
            {album.albumName}
          </Text>
          <Text allowFontScaling={false} numberOfLines={1} style={{ fontFamily: fonts.bodyMedium, fontSize: u(34), color: sub, marginTop: u(6) }}>
            {[album.artist, ...album.extraArtists].join(', ')}
          </Text>
        </View>
        <Text allowFontScaling={false} style={{ fontFamily: fonts.displayBlack, fontSize: u(112), color: score }}>
          {scoreText(album.score)}
        </Text>
      </View>
    </View>
  )
}

// ── Top songs ─────────────────────────────────────────────────────────────

const SONGS_W = 920
export const SONGS_H = 940

export function TopSongsCard({ album, stats, w }: { album: Album; stats: ShareStats; w: number }) {
  const u = (px: number) => (px * w) / SONGS_W
  const songsTitle = fitTitleSize(album.albumName, 76, SONGS_TITLE_W, 2)
  const top = stats.byScore.slice(0, 3)
  return (
    <View style={{ width: w, height: u(SONGS_H), borderRadius: u(64), overflow: 'hidden' }}>
      <BlurredCover album={album} />
      <View style={{ flex: 1, paddingHorizontal: u(64), paddingTop: u(60), paddingBottom: u(56) }}>
        <Mark u={u} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: u(34), marginTop: u(40) }}>
          <Cover album={album} size={u(196)} radius={u(30)} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text allowFontScaling={false} numberOfLines={2} style={{ fontFamily: fonts.displayBlack, fontSize: u(songsTitle), lineHeight: u(songsTitle * 1.08), color: INK }}>
              {album.albumName}
            </Text>
            <Text allowFontScaling={false} numberOfLines={1} style={{ fontFamily: fonts.bodyMedium, fontSize: u(34), color: WARM, marginTop: u(4) }}>
              {album.artist}
            </Text>
          </View>
          <Text allowFontScaling={false} style={{ fontFamily: fonts.displayBlack, fontSize: u(124), color: album.score !== null ? songScoreColor(album.score) : INK }}>
            {scoreText(album.score)}
          </Text>
        </View>
        <View style={{ marginTop: u(44) }}>
          {top.map((s, i) => (
            <View key={s.id} style={{ flexDirection: 'row', alignItems: 'center', height: u(130), borderTopWidth: 1, borderTopColor: HAIRLINE }}>
              <Text allowFontScaling={false} style={{ fontFamily: fonts.body, fontSize: u(30), color: WARM, width: u(56) }}>{i + 1}</Text>
              <Text allowFontScaling={false} numberOfLines={1} style={{ flex: 1, fontFamily: fonts.display, fontSize: u(46), color: INK }}>{s.title}</Text>
              <Text allowFontScaling={false} style={{ fontFamily: fonts.displayBlack, fontSize: u(58), color: songScoreColor(s.score!) }}>{s.score!.toFixed(1)}</Text>
            </View>
          ))}
        </View>
        <View style={{ flex: 1 }} />
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <Text allowFontScaling={false} style={{ fontFamily: fonts.body, fontSize: u(28), color: WARM }}>Rated {ratedOn(album)}</Text>
          {stats.songMean !== null && (
            <Text allowFontScaling={false} style={{ fontFamily: fonts.body, fontSize: u(28), color: WARM }}>
              <Text style={{ fontFamily: fonts.displayBlack, color: songScoreColor(stats.songMean) }}>{stats.songMean.toFixed(2)}</Text> average song
            </Text>
          )}
        </View>
      </View>
    </View>
  )
}

// ── Story (9:16) ──────────────────────────────────────────────────────────

const STORY_W = 1080
export const STORY_H = 1920
// The tracklist's share of the card: rows shrink to fit a long record.
const TRACKS_H = 480

export function StoryCard({ album, stats, w }: { album: Album; stats: ShareStats; w: number }) {
  const u = (px: number) => (px * w) / STORY_W
  const songs = [...album.songs].sort((a, b) => a.trackNumber - b.trackNumber)
  const rowH = Math.min(44, TRACKS_H / Math.max(1, songs.length))
  const best = stats.byScore[0]?.id
  const worst = stats.byScore.length > 1 ? stats.byScore[stats.byScore.length - 1].id : undefined
  const isLP = album.songs.length > EP_MAX_TRACKS
  const factors: [string, number | null][] = [
    ['Theme', album.theme],
    ['Replay', album.replayValue],
    ['Production', album.production],
    ['Distinct', album.distinctness],
  ]
  const showFactors = isLP && factors.some(([, v]) => v !== null)
  const fmt = (v: number | null) => (v === null ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(1))

  return (
    <View style={{ width: w, height: u(STORY_H), overflow: 'hidden' }}>
      {/* A thinner wash than Top songs: the story's backdrop should read as the cover. */}
      <BlurredCover album={album} wash={0.4} />
      <View style={{ flex: 1, paddingHorizontal: u(84), paddingTop: u(190), paddingBottom: u(80) }}>
        {/* Cover beside who and when; the title takes the full width below it and
            the score its own line, so a long title never fights the number. */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: u(32) }}>
          <Cover album={album} size={u(152)} radius={u(20)} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text allowFontScaling={false} numberOfLines={2} style={{ fontFamily: fonts.bodyMedium, fontSize: u(34), lineHeight: u(42), color: INK2 }}>
              {[album.artist, ...album.extraArtists].join(', ')}{album.year ? ` · ${album.year}` : ''}
            </Text>
            <Text allowFontScaling={false} style={{ fontFamily: fonts.body, fontSize: u(28), color: WARM, marginTop: u(6) }}>
              Rated {ratedOn(album)}
            </Text>
          </View>
        </View>
        <Text allowFontScaling={false} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8} style={{ fontFamily: fonts.displayBlack, fontSize: u(fitTitleSize(album.albumName, 84, STORY_TITLE_W, 2)), color: INK, marginTop: u(32) }}>
          {album.albumName}
        </Text>
        <Text allowFontScaling={false} style={{ fontFamily: fonts.displayBlack, fontSize: u(132), lineHeight: u(136), marginTop: u(12), color: album.score !== null ? songScoreColor(album.score) : INK }}>
          {scoreText(album.score)}
        </Text>

        {album.review ? (
          <View style={{ flexDirection: 'row', gap: u(20), marginTop: u(40) }}>
            <Text allowFontScaling={false} style={{ fontFamily: fonts.displayBlack, fontSize: u(70), lineHeight: u(70), color: GREEN }}>“</Text>
            <Text allowFontScaling={false} numberOfLines={3} style={{ flex: 1, fontFamily: fonts.body, fontSize: u(32), lineHeight: u(44), color: INK }}>
              {album.review}
            </Text>
          </View>
        ) : null}

        <View style={{ marginTop: u(40) }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: u(8), height: u(88) }}>
            {stats.bins.map((c, i) => (
              <View
                key={i}
                style={{
                  flex: 1,
                  height: Math.max(u(8), (c / stats.maxBin) * u(88)),
                  borderRadius: u(4),
                  backgroundColor: i === stats.markerBin ? GREEN : 'rgba(110,100,90,0.45)',
                }}
              />
            ))}
          </View>
          <View style={{ flexDirection: 'row', gap: u(8), marginTop: u(8) }}>
            {stats.bins.map((_, i) => (
              <Text key={i} allowFontScaling={false} style={{ flex: 1, textAlign: 'center', fontSize: u(26), lineHeight: u(28), color: GREEN }}>
                {i === stats.markerBin ? '▲' : ''}
              </Text>
            ))}
          </View>
        </View>

        <View style={{ marginTop: u(28) }}>
          {songs.map((s, i) => (
            <View key={s.id} style={{ flexDirection: 'row', alignItems: 'center', height: u(rowH) }}>
              <Text allowFontScaling={false} style={{ width: u(46), fontFamily: fonts.body, fontSize: u(rowH * 0.56), color: FAINT }}>{i + 1}</Text>
              <View style={{ width: u(316), flexDirection: 'row', alignItems: 'center', gap: u(12) }}>
                <Text allowFontScaling={false} numberOfLines={1} style={{ flexShrink: 1, fontFamily: fonts.display, fontSize: u(rowH * 0.7), color: INK }}>{s.title}</Text>
                {s.id === best && <Text allowFontScaling={false} style={{ fontSize: u(rowH * 0.5), color: GREEN }}>▲</Text>}
                {s.id === worst && <Text allowFontScaling={false} style={{ fontSize: u(rowH * 0.5), color: CORAL }}>▼</Text>}
              </View>
              <View style={{ flex: 1, height: u(rowH * 0.34), borderRadius: u(99), backgroundColor: 'rgba(28,25,23,0.08)', marginHorizontal: u(24) }}>
                {s.score !== null && (
                  <View style={{ width: `${(s.score / 10) * 100}%`, height: '100%', borderRadius: u(99), backgroundColor: songScoreColor(s.score) }} />
                )}
              </View>
              <Text allowFontScaling={false} style={{ width: u(70), textAlign: 'right', fontFamily: fonts.displayBlack, fontSize: u(rowH * 0.72), color: s.score !== null ? songScoreColor(s.score) : FAINT }}>
                {s.score !== null ? s.score.toFixed(1) : '—'}
              </Text>
            </View>
          ))}
        </View>

        {showFactors && (
          <View style={{ flexDirection: 'row', marginTop: u(40) }}>
            {factors.map(([label, v]) => (
              <View key={label} style={{ flex: 1 }}>
                <Text allowFontScaling={false} style={{ fontFamily: fonts.displayBlack, fontSize: u(56), color: INK }}>{fmt(v)}</Text>
                <Text allowFontScaling={false} style={{ fontFamily: fonts.body, fontSize: u(28), color: WARM }}>{label}</Text>
              </View>
            ))}
          </View>
        )}

        {/* Right under the stats, clear of the username and reply bar a story
            app lays over the card's foot. */}
        <View style={{ alignItems: 'center', marginTop: u(56) }}>
          <Mark u={(n) => u(n * 1.4)} />
        </View>
      </View>
    </View>
  )
}

