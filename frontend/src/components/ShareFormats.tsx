// The share sheet's formats (ShareCard.tsx): a banner in four looks, the top
// three songs, and a 9:16 story. Each is laid out
// at its export size in pixels and scaled down to preview; iPhone's
// ShareFormats.tsx draws the same cards on the same grids: change both.
// They stay light in dark mode (a picture people post) and use the app's faces.
import { useEffect, useState } from 'react'
import { fitTitleSize, songScoreColor } from '@pressd/shared/types'
import type { Album } from '../types'
import { GREEN, type BannerLook, type ShareStats } from '../lib/shareStats'

const INK = '#1c1917'
const INK2 = '#57534e'
const CORAL = '#b0402f'
const WARM = '#8a7f72'
const FAINT = '#b3a99c'
const CREAM = '#f7f5f2'
const HAIRLINE = 'rgba(28,25,23,0.12)'
const EP_MAX_TRACKS = 6


/** The cover shrunk to a few pixels, which the browser smooths into a blur
 *  when it's drawn large. html2canvas ignores CSS `filter`, so a blur has to be
 *  in the pixels themselves to survive the export. */
function useBlurredCover(url: string | null) {
  const [blurred, setBlurred] = useState<string | null>(null)
  useEffect(() => {
    if (!url) return
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = c.height = 10
      c.getContext('2d')?.drawImage(img, 0, 0, 10, 10)
      try { setBlurred(c.toDataURL()) } catch { setBlurred(null) }
    }
    img.src = url
  }, [url])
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

function BlurredCover({ album, dark = false, wash = 0.62 }: { album: Album; dark?: boolean; wash?: number }) {
  const blurred = useBlurredCover(album.albumArtUrl)
  return (
    <>
      <div style={{ position: 'absolute', inset: 0, background: dark ? '#1c1917' : CREAM }} />
      {/* maxWidth: Tailwind's base caps every img at 100%, which left the
          overscan 20% short of the card's right edge. */}
      {blurred && <img src={blurred} alt="" style={{ position: 'absolute', left: '-20%', top: '-20%', width: '140%', height: '140%', maxWidth: 'none', objectFit: 'cover' }} />}
      <div style={{ position: 'absolute', inset: 0, background: dark ? 'rgba(20,18,17,0.45)' : `rgba(247,245,242,${wash})` }} />
    </>
  )
}

function Mark({ size = 30 }: { size?: number }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: size / 3, position: 'relative' }}>
      <img src="/logo.png" alt="" style={{ height: size * 1.2, width: 'auto', display: 'block' }} />
      <span style={{ font: `700 ${size}px 'Clash Display', var(--font-body)`, letterSpacing: '-0.01em', color: INK }}>Pressd</span>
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
      {look === 'blur' && <BlurredCover album={album} dark />}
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

export function TopSongsCard({ album, stats }: { album: Album; stats: ShareStats }) {
  return (
    <div style={{ position: 'relative', width: SONGS_W, height: SONGS_H, borderRadius: 64, overflow: 'hidden', color: INK }}>
      <BlurredCover album={album} />
      <div style={{ position: 'relative', height: '100%', boxSizing: 'border-box', padding: '60px 64px 56px', display: 'flex', flexDirection: 'column' }}>
        <Mark />
        <div style={{ display: 'flex', alignItems: 'center', gap: 34, marginTop: 40 }}>
          <Cover album={album} size={196} radius={30} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ ...TITLE, fontSize: fitTitleSize(album.albumName, 76, SONGS_TITLE_W, 2), lineHeight: 1.08, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{album.albumName}</div>
            <div style={{ ...BODY, ...clip, fontWeight: 500, fontSize: 34, color: WARM, marginTop: 4 }}>{album.artist}</div>
          </div>
          <span className="font-display" style={{ fontSize: 124, color: album.score !== null ? songScoreColor(album.score) : INK }}>{scoreText(album.score)}</span>
        </div>
        <div style={{ marginTop: 44 }}>
          {stats.byScore.slice(0, 3).map((s, i) => (
            <div key={s.id} style={{ display: 'flex', alignItems: 'center', height: 130, borderTop: `1px solid ${HAIRLINE}` }}>
              <span style={{ ...BODY, fontSize: 30, color: WARM, width: 56 }}>{i + 1}</span>
              <span style={{ ...TITLE, ...clip, fontWeight: 700, flex: 1, fontSize: 46 }}>{s.title}</span>
              <span className="font-display" style={{ fontSize: 58, color: songScoreColor(s.score!) }}>{s.score!.toFixed(1)}</span>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 'auto', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', ...BODY, fontSize: 28, color: WARM }}>
          <span>Rated {ratedOn(album)}</span>
          {stats.songMean !== null && (
            <span><span className="font-display" style={{ color: songScoreColor(stats.songMean) }}>{stats.songMean.toFixed(2)}</span> average song</span>
          )}
        </div>
      </div>
    </div>
  )
}

// ── Story (9:16) ──────────────────────────────────────────────────────────

export const STORY_W = 1080
export const STORY_H = 1920
// The tracklist's share of the card: rows shrink to fit a long record.
const TRACKS_H = 480

export function StoryCard({ album, stats }: { album: Album; stats: ShareStats }) {
  const songs = [...album.songs].sort((a, b) => a.trackNumber - b.trackNumber)
  const rowH = Math.min(44, TRACKS_H / Math.max(1, songs.length))
  const best = stats.byScore[0]?.id
  const worst = stats.byScore.length > 1 ? stats.byScore[stats.byScore.length - 1].id : undefined
  const factors: [string, number | null][] = [
    ['Theme', album.theme], ['Replay', album.replayValue], ['Production', album.production], ['Distinct', album.distinctness],
  ]
  const showFactors = album.songs.length > EP_MAX_TRACKS && factors.some(([, v]) => v !== null)
  const fmt = (v: number | null) => (v === null ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(1))

  return (
    <div style={{ position: 'relative', width: STORY_W, height: STORY_H, overflow: 'hidden', color: INK }}>
      {/* A thinner wash than Top songs: the story's backdrop should read as the cover. */}
      <BlurredCover album={album} wash={0.4} />
      <div style={{ position: 'relative', height: '100%', boxSizing: 'border-box', padding: '190px 84px 80px', display: 'flex', flexDirection: 'column' }}>
        {/* Cover beside who and when; the title takes the full width below it and
            the score its own line, so a long title never fights the number. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 32 }}>
          <Cover album={album} size={152} radius={20} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ ...BODY, fontWeight: 500, fontSize: 34, lineHeight: '42px', color: INK2, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{[album.artist, ...album.extraArtists].join(', ')}{album.year ? ` · ${album.year}` : ''}</div>
            <div style={{ ...BODY, fontSize: 28, color: WARM, marginTop: 6 }}>Rated {ratedOn(album)}</div>
          </div>
        </div>
        {/* A long title shrinks rather than breaking a word or losing one. */}
        <div style={{ ...TITLE, fontSize: fitTitleSize(album.albumName, 84, STORY_TITLE_W, 2), lineHeight: 1.06, marginTop: 32, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{album.albumName}</div>
        <span className="font-display" style={{ fontSize: 132, lineHeight: '136px', marginTop: 12, color: album.score !== null ? songScoreColor(album.score) : INK }}>{scoreText(album.score)}</span>

        {album.review && (
          <div style={{ display: 'flex', gap: 20, marginTop: 40 }}>
            <span style={{ ...TITLE, fontSize: 70, lineHeight: 1, color: GREEN }}>“</span>
            <p style={{ ...BODY, margin: 0, flex: 1, fontSize: 32, lineHeight: '44px', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{album.review}</p>
          </div>
        )}

        <div style={{ marginTop: 40 }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, height: 88 }}>
            {stats.bins.map((c, i) => (
              <div key={i} style={{ flex: 1, height: Math.max(8, (c / stats.maxBin) * 88), borderRadius: 4, background: i === stats.markerBin ? GREEN : 'rgba(110,100,90,0.45)' }} />
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, height: 28 }}>
            {stats.bins.map((_, i) => (
              <span key={i} style={{ flex: 1, textAlign: 'center', fontSize: 26, lineHeight: '28px', color: GREEN }}>{i === stats.markerBin ? '▲' : ''}</span>
            ))}
          </div>
        </div>

        <div style={{ marginTop: 28 }}>
          {songs.map((s, i) => (
            <div key={s.id} style={{ display: 'flex', alignItems: 'center', height: rowH }}>
              <span style={{ ...BODY, width: 46, fontSize: rowH * 0.56, color: FAINT }}>{i + 1}</span>
              <div style={{ width: 316, display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                <span style={{ ...TITLE, ...clip, fontWeight: 700, fontSize: rowH * 0.7, minWidth: 0 }}>{s.title}</span>
                {s.id === best && <span style={{ fontSize: rowH * 0.5, color: GREEN }}>▲</span>}
                {s.id === worst && <span style={{ fontSize: rowH * 0.5, color: CORAL }}>▼</span>}
              </div>
              <div style={{ flex: 1, height: rowH * 0.34, borderRadius: 99, background: 'rgba(28,25,23,0.08)', margin: '0 24px' }}>
                {s.score !== null && <div style={{ width: `${s.score * 10}%`, height: '100%', borderRadius: 99, background: songScoreColor(s.score) }} />}
              </div>
              <span className="font-display" style={{ width: 70, textAlign: 'right', fontSize: rowH * 0.72, color: s.score !== null ? songScoreColor(s.score) : FAINT }}>
                {s.score !== null ? s.score.toFixed(1) : '—'}
              </span>
            </div>
          ))}
        </div>

        {showFactors && (
          <div style={{ display: 'flex', marginTop: 40 }}>
            {factors.map(([label, v]) => (
              <div key={label} style={{ flex: 1 }}>
                <div className="font-display" style={{ fontSize: 56 }}>{fmt(v)}</div>
                <div style={{ ...BODY, fontSize: 28, color: WARM }}>{label}</div>
              </div>
            ))}
          </div>
        )}

        {/* Right under the stats, clear of the username and reply bar a story
            app lays over the card's foot. */}
        <div style={{ marginTop: 56, display: 'flex', justifyContent: 'center' }}><Mark size={42} /></div>
      </div>
    </div>
  )
}
