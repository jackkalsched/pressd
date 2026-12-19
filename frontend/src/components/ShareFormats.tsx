// The share sheet's formats (ShareCard.tsx): a banner in four looks, the top
// three songs, and a 9:16 story. Each is laid out
// at its export size in pixels and scaled down to preview; iPhone's
// ShareFormats.tsx draws the same cards on the same grids: change both.
// They ignore the site's appearance (a picture people post) and use the app's
// faces: the story and top songs take a light or dark look from their cover
// (shared/src/shareTone.ts), or the one picked in the sheet.
import { useEffect, useState } from 'react'
import { fitTitleSize, songScoreColor } from '@pressd/shared/types'
import { shareScoreColor, storyRows, type ShareTheme } from '@pressd/shared/shareTone'
import type { Album } from '../types'
import { GREEN, type BannerLook, type ShareStats } from '../lib/shareStats'

const INK = '#1c1917'
const WARM = '#8a7f72'
const CREAM = '#f7f5f2'
const EP_MAX_TRACKS = 6


/** The cover shrunk to a few pixels, which the browser smooths into a blur
 *  when it's drawn large. html2canvas ignores CSS `filter`, so a blur has to be
 *  in the pixels themselves to survive the export. */
function useBlurredCover(url: string | null, size = 10) {
  const [blurred, setBlurred] = useState<string | null>(null)
  useEffect(() => {
    if (!url) return
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = c.height = size
      c.getContext('2d')?.drawImage(img, 0, 0, size, size)
      try { setBlurred(c.toDataURL()) } catch { setBlurred(null) }
    }
    img.src = url
  }, [url, size])
  return blurred
}

const ratedOn = (album: Album) =>
  new Date(album.dateRated ?? Date.now()).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const scoreText = (n: number | null) => (n === null ? '—' : n.toFixed(2))
const TITLE: React.CSSProperties = { fontFamily: 'var(--font-title)', fontWeight: 800, letterSpacing: '-0.025em', fontVariationSettings: "'ROND' 0" }
const BODY: React.CSSProperties = { fontFamily: 'var(--font-body)' }
const clip: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }

function Cover({ album, size, radius }: { album: Album; size: number; radius: number }) {
  return album.albumArtUrl
    ? <img src={album.albumArtUrl} alt="" crossOrigin="anonymous" style={{ width: size, height: size, borderRadius: radius, objectFit: 'cover', display: 'block', flexShrink: 0 }} />
    : <div style={{ width: size, height: size, borderRadius: radius, background: '#e2dbd0', flexShrink: 0 }} />
}

/** `dim` is black over the cover before the wash (html2canvas drops CSS
 *  brightness() too); a harder `blur` keeps fewer of the cover's pixels. */
function BlurredCover({ album, base, dim = 0, wash, blur = 60 }: { album: Album; base: string; dim?: number; wash: string; blur?: number }) {
  const blurred = useBlurredCover(album.albumArtUrl, blur > 105 ? 6 : 10)
  return (
    <>
      <div style={{ position: 'absolute', inset: 0, background: base }} />
      {/* maxWidth: Tailwind's base caps every img at 100%, which left the
          overscan 20% short of the card's right edge. */}
      {blurred && <img src={blurred} alt="" style={{ position: 'absolute', left: '-20%', top: '-20%', width: '140%', height: '140%', maxWidth: 'none', objectFit: 'cover' }} />}
      {dim > 0 && <div style={{ position: 'absolute', inset: 0, background: `rgba(0,0,0,${dim})` }} />}
      <div style={{ position: 'absolute', inset: 0, background: wash }} />
    </>
  )
}

function Mark({ size = 30, color = INK }: { size?: number; color?: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: size / 3, position: 'relative' }}>
      <img src="/logo.png" alt="" style={{ height: size * 1.2, width: 'auto', display: 'block' }} />
      <span style={{ font: `700 ${size}px 'Clash Display', var(--font-body)`, letterSpacing: '-0.01em', color }}>Pressd</span>
    </div>
  )
}

// ── Banner ────────────────────────────────────────────────────────────────

// The title column's width on each grid, for fitTitleSize: what's left beside
// the cover and a two-decimal score. iPhone's ShareFormats.tsx uses the same.
const BANNER_TITLE_W = 480
const SONGS_TITLE_W = 270
const STORY_TITLE_W = 912
export const BANNER_W = 1150
export const BANNER_H = 290

export function BannerCard({ album, look }: { album: Album; look: BannerLook }) {
  const light = look === 'light'
  const bg = look === 'dark' ? '#1c1a18' : look === 'green' ? GREEN : CREAM
  const title = light ? INK : '#ffffff'
  const sub = light ? WARM : look === 'green' ? 'rgba(255,255,255,0.72)' : 'rgba(255,255,255,0.62)'
  // On green any score hue would fight the fill, so the number goes white there.
  const score = album.score === null ? title : look === 'green' ? '#ffffff' : songScoreColor(album.score, !light)
  return (
    <div style={{ position: 'relative', width: BANNER_W, height: BANNER_H, borderRadius: 56, overflow: 'hidden', background: bg }}>
      {look === 'blur' && <BlurredCover album={album} base="#1c1917" wash="rgba(20,18,17,0.45)" />}
      <div style={{ position: 'relative', height: '100%', display: 'flex', alignItems: 'center', gap: 34, padding: '0 56px 0 30px' }}>
        <Cover album={album} size={230} radius={30} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ ...TITLE, ...clip, fontSize: fitTitleSize(album.albumName, 68, BANNER_TITLE_W, 1, 44), lineHeight: 1.15, color: title }}>{album.albumName}</div>
          <div style={{ ...BODY, ...clip, fontWeight: 500, fontSize: 34, color: sub, marginTop: 6 }}>{[album.artist, ...album.extraArtists].join(', ')}</div>
        </div>
        <span className="font-display" style={{ fontSize: 112, color: score }}>{scoreText(album.score)}</span>
      </div>
    </div>
  )
}

// ── Top songs ─────────────────────────────────────────────────────────────

export const SONGS_W = 920
export const SONGS_H = 940

export function TopSongsCard({ album, stats, theme }: { album: Album; stats: ShareStats; theme: ShareTheme }) {
  return (
    <div style={{ position: 'relative', width: SONGS_W, height: SONGS_H, borderRadius: 64, overflow: 'hidden', color: theme.ink }}>
      <BlurredCover album={album} base={theme.base} dim={theme.dim} wash={theme.wash} blur={theme.blur} />
      <div style={{ position: 'relative', height: '100%', boxSizing: 'border-box', padding: '60px 64px 56px', display: 'flex', flexDirection: 'column' }}>
        <Mark color={theme.ink} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 34, marginTop: 40 }}>
          <Cover album={album} size={196} radius={30} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ ...TITLE, fontSize: fitTitleSize(album.albumName, 76, SONGS_TITLE_W, 2), lineHeight: 1.08, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{album.albumName}</div>
            <div style={{ ...BODY, ...clip, fontWeight: 500, fontSize: 34, color: theme.sub, marginTop: 4 }}>{album.artist}</div>
          </div>
          <span className="font-display" style={{ fontSize: 124, color: album.score !== null ? shareScoreColor(album.score, theme.dark) : theme.ink }}>{scoreText(album.score)}</span>
        </div>
        <div style={{ marginTop: 44 }}>
          {stats.byScore.slice(0, 3).map((s, i) => (
            <div key={s.id} style={{ display: 'flex', alignItems: 'center', height: 130, borderTop: `1px solid ${theme.rule}` }}>
              <span style={{ ...BODY, fontSize: 30, color: theme.faint, width: 56 }}>{i + 1}</span>
              <span style={{ ...TITLE, ...clip, fontWeight: 700, flex: 1, fontSize: 46 }}>{s.title}</span>
              <span className="font-display" style={{ fontSize: 58, color: shareScoreColor(s.score!, theme.dark) }}>{s.score!.toFixed(1)}</span>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 'auto', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', ...BODY, fontSize: 28, color: theme.sub }}>
          <span>Rated {ratedOn(album)}</span>
          {stats.songMean !== null && (
            <span><span className="font-display" style={{ color: shareScoreColor(stats.songMean, theme.dark) }}>{stats.songMean.toFixed(2)}</span> average song</span>
          )}
        </div>
      </div>
    </div>
  )
}

// ── Story (9:16) ──────────────────────────────────────────────────────────

export const STORY_W = 1080
export const STORY_H = 1920
// The tracklist's height under a one-line title with a review and factors; the
// rows grow into whatever a shorter header, no review or no factors leave.
const TRACKS_H = 520

/** Whether a title set at `size` on the 912px column wraps to a second line. */
const titleLines = (title: string, size: number) => ([...title].length * size * 0.55 > STORY_TITLE_W * 0.92 ? 2 : 1)

export function StoryCard({ album, stats, theme }: { album: Album; stats: ShareStats; theme: ShareTheme }) {
  const songs = [...album.songs].sort((a, b) => a.trackNumber - b.trackNumber)
  const best = stats.byScore[0]?.id
  const worst = stats.byScore.length > 1 ? stats.byScore[stats.byScore.length - 1].id : undefined
  const factors: [string, number | null][] = [
    ['Theme', album.theme], ['Replay', album.replayValue], ['Production', album.production], ['Distinct', album.distinctness],
  ]
  const showFactors = album.songs.length > EP_MAX_TRACKS && factors.some(([, v]) => v !== null)
  const fmt = (v: number | null) => (v === null ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(1))
  const title = fitTitleSize(album.albumName, 88, STORY_TITLE_W, 2, 52)
  const budget = TRACKS_H - (titleLines(album.albumName, title) * title - 88) * 1.06 + (album.review ? 0 : 124) + (showFactors ? 0 : 84)
  const { twoCol, rows, rowH } = storyRows(songs.length, budget)
  const scoreColor = (s: number | null) => (s !== null ? shareScoreColor(s, theme.dark) : theme.faint)

  return (
    <div style={{ position: 'relative', width: STORY_W, height: STORY_H, overflow: 'hidden', color: theme.ink }}>
      <BlurredCover album={album} base={theme.base} dim={theme.dim} wash={theme.wash} blur={theme.blur} />
      <div style={{ position: 'relative', height: '100%', boxSizing: 'border-box', padding: '170px 84px 80px', display: 'flex', flexDirection: 'column' }}>
        {/* Centred stack: cover, then the title on its own lines, who, and the score alone. */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
          <Cover album={album} size={264} radius={28} />
          <div style={{ ...TITLE, maxWidth: STORY_TITLE_W, fontSize: title, lineHeight: 1.05, marginTop: 32, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{album.albumName}</div>
          <div style={{ ...BODY, ...clip, maxWidth: STORY_TITLE_W, fontWeight: 600, fontSize: 34, marginTop: 10 }}>{[album.artist, ...album.extraArtists].join(', ')}{album.year ? ` · ${album.year}` : ''}</div>
          <span className="font-display" style={{ fontSize: 120, lineHeight: '124px', marginTop: 14, color: album.score !== null ? shareScoreColor(album.score, theme.dark) : theme.ink }}>{scoreText(album.score)}</span>
        </div>

        {album.review && (
          <div style={{ display: 'flex', gap: 18, marginTop: 36 }}>
            <span style={{ ...TITLE, fontSize: 64, lineHeight: '60px', color: theme.accent }}>“</span>
            <p style={{ ...BODY, margin: 0, flex: 1, fontWeight: 500, fontSize: 32, lineHeight: '44px', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{album.review}</p>
          </div>
        )}

        <div style={{ marginTop: 32 }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 7, height: 64 }}>
            {stats.bins.map((c, i) => (
              <div key={i} style={{ flex: 1, height: Math.max(6, (c / stats.maxBin) * 64), borderRadius: 4, background: i === stats.markerBin ? theme.accent : theme.bin }} />
            ))}
          </div>
          <div style={{ display: 'flex', gap: 7, marginTop: 6, height: 26 }}>
            {stats.bins.map((_, i) => (
              <span key={i} style={{ flex: 1, textAlign: 'center', fontSize: 24, lineHeight: '26px', color: theme.accent }}>{i === stats.markerBin ? '▲' : ''}</span>
            ))}
          </div>
        </div>

        {/* The tracklist takes the room that's left; past 14 tracks it splits
            into two columns and drops the bars, so a long record stays legible. */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', marginTop: 24, minHeight: 0 }}>
          <div style={{ display: 'grid', gridTemplateColumns: twoCol ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)', gridTemplateRows: `repeat(${rows}, ${rowH}px)`, gridAutoFlow: 'column', columnGap: 48 }}>
            {songs.map((s) => (
              <div key={s.id} style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                <span style={{ ...BODY, flexShrink: 0, width: rowH * 1.1, fontWeight: 500, fontSize: rowH * 0.5, color: theme.faint }}>{s.trackNumber}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, ...(twoCol ? { flex: 1 } : { width: 400, flexShrink: 0 }) }}>
                  <span style={{ ...TITLE, ...clip, fontWeight: 700, fontSize: rowH * 0.68, minWidth: 0 }}>{s.title}</span>
                  {s.id === best && <span style={{ fontSize: rowH * 0.48, color: theme.accent }}>▲</span>}
                  {s.id === worst && <span style={{ fontSize: rowH * 0.48, color: theme.down }}>▼</span>}
                </div>
                {!twoCol && (
                  <div style={{ flex: 1, height: Math.max(8, rowH * 0.28), borderRadius: 99, background: theme.track, margin: '0 24px' }}>
                    {s.score !== null && <div style={{ width: `${s.score * 10}%`, height: '100%', borderRadius: 99, background: scoreColor(s.score) }} />}
                  </div>
                )}
                <span className="font-display" style={{ flexShrink: 0, width: twoCol ? rowH * 1.5 : 84, textAlign: 'right', fontSize: rowH * 0.7, color: scoreColor(s.score) }}>
                  {s.score !== null ? s.score.toFixed(1) : '—'}
                </span>
              </div>
            ))}
          </div>

          {/* The factors at the tracks' size, spread edge to edge. */}
          {showFactors && (
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 22, paddingTop: 18, borderTop: `2px solid ${theme.rule}` }}>
              {factors.map(([label, v]) => (
                <div key={label} style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
                  <span className="font-display" style={{ fontSize: rowH * 0.68 }}>{fmt(v)}</span>
                  <span style={{ ...BODY, fontWeight: 500, fontSize: rowH * 0.5, color: theme.sub }}>{label}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{ ...BODY, textAlign: 'center', fontWeight: 500, fontSize: 28, color: theme.sub, marginTop: 32 }}>Rated {ratedOn(album)}</div>
        {/* Right under the date, clear of the username and reply bar a story
            app lays over the card's foot. */}
        <div style={{ marginTop: 24, display: 'flex', justifyContent: 'center' }}><Mark size={42} color={theme.ink} /></div>
      </div>
    </div>
  )
}
