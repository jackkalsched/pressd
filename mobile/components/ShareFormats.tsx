// The share sheet's formats (ShareCard.tsx): a banner in four looks, the top
// three songs, and a 9:16 story. Each is drawn on
// its own design grid and scaled to whatever width it's given (`w`), so the
// same component draws the carousel's thumbnail and the card that's captured.
// Web's ShareFormats.tsx draws the same cards on the same grids: change both.
// They ignore the phone's appearance (a picture people post): the story and top
// songs take a light or dark look from their cover (shared/src/shareTone.ts),
// or the one picked in the sheet.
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
import { shareScoreColor, storyRows, type ShareTheme } from '@pressd/shared/shareTone'
import { fetchAlbums } from '../lib/api'
import { fonts } from '../theme/tokens'

const INK = '#1c1917'
const GREEN = '#2d6a4f'
const WARM = '#8a7f72'
const CREAM = '#f7f5f2'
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

/** The cover blown up and blurred behind a wash: the backdrop of the top
 *  songs and story cards (their theme's), and the banner's fourth look. `dim`
 *  is black laid over the cover first, which a CSS brightness() would do. */
function BlurredCover({ album, base, dim = 0, wash, blur = 60 }: { album: Album; base: string; dim?: number; wash: string; blur?: number }) {
  return (
    <>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: base }]} />
      {album.albumArtUrl && (
        <Image source={{ uri: album.albumArtUrl }} style={[StyleSheet.absoluteFill, { transform: [{ scale: 1.4 }] }]} contentFit="cover" blurRadius={blur} />
      )}
      {dim > 0 && <View style={[StyleSheet.absoluteFill, { backgroundColor: `rgba(0,0,0,${dim})` }]} />}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: wash }]} />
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
      {look === 'blur' && <BlurredCover album={album} base="#1c1917" wash="rgba(20,18,17,0.45)" />}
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

export function TopSongsCard({ album, stats, theme, w }: { album: Album; stats: ShareStats; theme: ShareTheme; w: number }) {
  const u = (px: number) => (px * w) / SONGS_W
  const songsTitle = fitTitleSize(album.albumName, 76, SONGS_TITLE_W, 2)
  const top = stats.byScore.slice(0, 3)
  return (
    <View style={{ width: w, height: u(SONGS_H), borderRadius: u(64), overflow: 'hidden' }}>
      <BlurredCover album={album} base={theme.base} dim={theme.dim} wash={theme.wash} blur={theme.blur} />
      <View style={{ flex: 1, paddingHorizontal: u(64), paddingTop: u(60), paddingBottom: u(56) }}>
        <Mark u={u} color={theme.ink} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: u(34), marginTop: u(40) }}>
          <Cover album={album} size={u(196)} radius={u(30)} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text allowFontScaling={false} numberOfLines={2} style={{ fontFamily: fonts.displayBlack, fontSize: u(songsTitle), lineHeight: u(songsTitle * 1.08), color: theme.ink }}>
              {album.albumName}
            </Text>
            <Text allowFontScaling={false} numberOfLines={1} style={{ fontFamily: fonts.bodyMedium, fontSize: u(34), color: theme.sub, marginTop: u(4) }}>
              {album.artist}
            </Text>
          </View>
          <Text allowFontScaling={false} style={{ fontFamily: fonts.displayBlack, fontSize: u(124), color: album.score !== null ? shareScoreColor(album.score, theme.dark) : theme.ink }}>
            {scoreText(album.score)}
          </Text>
        </View>
        <View style={{ marginTop: u(44) }}>
          {top.map((s, i) => (
            <View key={s.id} style={{ flexDirection: 'row', alignItems: 'center', height: u(130), borderTopWidth: 1, borderTopColor: theme.rule }}>
              <Text allowFontScaling={false} style={{ fontFamily: fonts.body, fontSize: u(30), color: theme.faint, width: u(56) }}>{i + 1}</Text>
              <Text allowFontScaling={false} numberOfLines={1} style={{ flex: 1, fontFamily: fonts.display, fontSize: u(46), color: theme.ink }}>{s.title}</Text>
              <Text allowFontScaling={false} style={{ fontFamily: fonts.displayBlack, fontSize: u(58), color: shareScoreColor(s.score!, theme.dark) }}>{s.score!.toFixed(1)}</Text>
            </View>
          ))}
        </View>
        <View style={{ flex: 1 }} />
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <Text allowFontScaling={false} style={{ fontFamily: fonts.body, fontSize: u(28), color: theme.sub }}>Rated {ratedOn(album)}</Text>
          {stats.songMean !== null && (
            <Text allowFontScaling={false} style={{ fontFamily: fonts.body, fontSize: u(28), color: theme.sub }}>
              <Text style={{ fontFamily: fonts.displayBlack, color: shareScoreColor(stats.songMean, theme.dark) }}>{stats.songMean.toFixed(2)}</Text> average song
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
// The tracklist's height under a one-line title with a review and factors; the
// rows grow into whatever a shorter header, no review or no factors leave.
const TRACKS_H = 520

/** Whether a title set at `size` on the 912px column wraps to a second line. */
const titleLines = (title: string, size: number) => ([...title].length * size * 0.55 > STORY_TITLE_W * 0.92 ? 2 : 1)

export function StoryCard({ album, stats, theme, w }: { album: Album; stats: ShareStats; theme: ShareTheme; w: number }) {
  const u = (px: number) => (px * w) / STORY_W
  const songs = [...album.songs].sort((a, b) => a.trackNumber - b.trackNumber)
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
  const title = fitTitleSize(album.albumName, 88, STORY_TITLE_W, 2, 52)
  const budget = TRACKS_H - (titleLines(album.albumName, title) * title - 88) * 1.06 + (album.review ? 0 : 124) + (showFactors ? 0 : 84)
  const { twoCol, rows, rowH } = storyRows(songs.length, budget)
  const columns = twoCol ? [songs.slice(0, rows), songs.slice(rows)] : [songs]

  return (
    <View style={{ width: w, height: u(STORY_H), overflow: 'hidden' }}>
      <BlurredCover album={album} base={theme.base} dim={theme.dim} wash={theme.wash} blur={theme.blur} />
      <View style={{ flex: 1, paddingHorizontal: u(84), paddingTop: u(170), paddingBottom: u(80) }}>
        {/* Centred stack: cover, then the title on its own lines, who, and the score alone. */}
        <View style={{ alignItems: 'center' }}>
          <Cover album={album} size={u(264)} radius={u(28)} />
          <Text allowFontScaling={false} numberOfLines={2} style={{ fontFamily: fonts.displayBlack, fontSize: u(title), lineHeight: u(title * 1.05), color: theme.ink, textAlign: 'center', marginTop: u(32) }}>
            {album.albumName}
          </Text>
          <Text allowFontScaling={false} numberOfLines={1} style={{ fontFamily: fonts.bodySemiBold, fontSize: u(34), color: theme.ink, marginTop: u(10) }}>
            {[album.artist, ...album.extraArtists].join(', ')}{album.year ? ` · ${album.year}` : ''}
          </Text>
          <Text allowFontScaling={false} style={{ fontFamily: fonts.displayBlack, fontSize: u(120), lineHeight: u(124), marginTop: u(14), color: album.score !== null ? shareScoreColor(album.score, theme.dark) : theme.ink }}>
            {scoreText(album.score)}
          </Text>
        </View>

        {album.review ? (
          <View style={{ flexDirection: 'row', gap: u(18), marginTop: u(36) }}>
            <Text allowFontScaling={false} style={{ fontFamily: fonts.displayBlack, fontSize: u(64), lineHeight: u(60), color: theme.accent }}>“</Text>
            <Text allowFontScaling={false} numberOfLines={2} style={{ flex: 1, fontFamily: fonts.bodyMedium, fontSize: u(32), lineHeight: u(44), color: theme.ink }}>
              {album.review}
            </Text>
          </View>
        ) : null}

        <View style={{ marginTop: u(32) }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: u(7), height: u(64) }}>
            {stats.bins.map((c, i) => (
              <View
                key={i}
                style={{
                  flex: 1,
                  height: Math.max(u(6), (c / stats.maxBin) * u(64)),
                  borderRadius: u(4),
                  backgroundColor: i === stats.markerBin ? theme.accent : theme.bin,
                }}
              />
            ))}
          </View>
          <View style={{ flexDirection: 'row', gap: u(7), marginTop: u(6) }}>
            {stats.bins.map((_, i) => (
              <Text key={i} allowFontScaling={false} style={{ flex: 1, textAlign: 'center', fontSize: u(24), lineHeight: u(26), color: theme.accent }}>
                {i === stats.markerBin ? '▲' : ''}
              </Text>
            ))}
          </View>
        </View>

        {/* The tracklist takes the room that's left; past 14 tracks it splits
            into two columns and drops the bars, so a long record stays legible. */}
        <View style={{ flex: 1, justifyContent: 'center', marginTop: u(24) }}>
          <View style={{ flexDirection: 'row', gap: u(48) }}>
            {columns.map((col, c) => (
              <View key={c} style={{ flex: 1, minWidth: 0 }}>
                {col.map((s) => (
                  <View key={s.id} style={{ flexDirection: 'row', alignItems: 'center', height: u(rowH) }}>
                    <Text allowFontScaling={false} style={{ width: u(rowH * 1.1), fontFamily: fonts.bodyMedium, fontSize: u(rowH * 0.5), color: theme.faint }}>{s.trackNumber}</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: u(12), minWidth: 0, ...(twoCol ? { flex: 1 } : { width: u(400) }) }}>
                      <Text allowFontScaling={false} numberOfLines={1} style={{ flexShrink: 1, fontFamily: fonts.display, fontSize: u(rowH * 0.68), color: theme.ink }}>{s.title}</Text>
                      {s.id === best && <Text allowFontScaling={false} style={{ fontSize: u(rowH * 0.48), color: theme.accent }}>▲</Text>}
                      {s.id === worst && <Text allowFontScaling={false} style={{ fontSize: u(rowH * 0.48), color: theme.down }}>▼</Text>}
                    </View>
                    {!twoCol && (
                      <View style={{ flex: 1, height: u(Math.max(8, rowH * 0.28)), borderRadius: u(99), backgroundColor: theme.track, marginHorizontal: u(24) }}>
                        {s.score !== null && (
                          <View style={{ width: `${(s.score / 10) * 100}%`, height: '100%', borderRadius: u(99), backgroundColor: shareScoreColor(s.score, theme.dark) }} />
                        )}
                      </View>
                    )}
                    <Text allowFontScaling={false} style={{ width: u(twoCol ? rowH * 1.5 : 84), textAlign: 'right', fontFamily: fonts.displayBlack, fontSize: u(rowH * 0.7), color: s.score !== null ? shareScoreColor(s.score, theme.dark) : theme.faint }}>
                      {s.score !== null ? s.score.toFixed(1) : '—'}
                    </Text>
                  </View>
                ))}
              </View>
            ))}
          </View>

          {/* The factors at the tracks' size, spread edge to edge. */}
          {showFactors && (
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: u(22), paddingTop: u(18), borderTopWidth: u(2), borderTopColor: theme.rule }}>
              {factors.map(([label, v]) => (
                <View key={label} style={{ flexDirection: 'row', alignItems: 'baseline', gap: u(12) }}>
                  <Text allowFontScaling={false} style={{ fontFamily: fonts.displayBlack, fontSize: u(rowH * 0.68), color: theme.ink }}>{fmt(v)}</Text>
                  <Text allowFontScaling={false} style={{ fontFamily: fonts.bodyMedium, fontSize: u(rowH * 0.5), color: theme.sub }}>{label}</Text>
                </View>
              ))}
            </View>
          )}
        </View>

        <Text allowFontScaling={false} style={{ textAlign: 'center', fontFamily: fonts.bodyMedium, fontSize: u(28), color: theme.sub, marginTop: u(32) }}>
          Rated {ratedOn(album)}
        </Text>
        {/* Right under the date, clear of the username and reply bar a story
            app lays over the card's foot. */}
        <View style={{ alignItems: 'center', marginTop: u(24) }}>
          <Mark u={(n) => u(n * 1.4)} color={theme.ink} />
        </View>
      </View>
    </View>
  )
}
