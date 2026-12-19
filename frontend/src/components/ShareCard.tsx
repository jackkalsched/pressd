// The share sheet: a rating as a picture to download, in one of the formats
// drawn in ShareFormats.tsx (story, top songs, banner), picked by name between
// two arrows; the story and top songs take Auto / Light / Dark under the card,
// the banner its four looks. iPhone's ShareCard.tsx is the same sheet: change both.
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { X, Download, ChevronLeft, ChevronRight } from 'lucide-react'
import html2canvas from 'html2canvas'
import { useQuery } from '@tanstack/react-query'
import { shareTheme, type ShareMode, type ShareTheme } from '@pressd/shared/shareTone'
import { fetchCoverTone } from '../api'
import type { Album } from '../types'
import { useUser } from '../context/UserContext'
import VinylSpinner from './VinylSpinner'
import {
  BANNER_H, BANNER_W, BannerCard, SONGS_H, SONGS_W, STORY_H, STORY_W, StoryCard, TopSongsCard,
} from './ShareFormats'
import { BANNER_LOOKS, useShareStats, type BannerLook, type ShareStats } from '../lib/shareStats'

type Format = 'story' | 'songs' | 'banner'
const FORMATS: { key: Format; label: string; w: number; h: number }[] = [
  { key: 'story', label: 'Story', w: STORY_W, h: STORY_H },
  { key: 'songs', label: 'Top songs', w: SONGS_W, h: SONGS_H },
  { key: 'banner', label: 'Banner', w: BANNER_W, h: BANNER_H },
]
// The preview's room, and one slide between formats: slow off the mark,
// fastest midway, settling in (ease-in-out cubic).
const STAGE_W = 440
const STAGE_H = 480
const SLIDE_MS = 440
const SLIDE_EASING = 'cubic-bezier(0.65, 0, 0.35, 1)'

const scaleOf = (f: (typeof FORMATS)[number]) => Math.min(420 / f.w, STAGE_H / f.h)

// The story and top songs pick light or dark from the cover, or take the one chosen here.
const MODES: { key: ShareMode; label: string }[] = [
  { key: 'auto', label: 'Auto' },
  { key: 'light', label: 'Light' },
  { key: 'dark', label: 'Dark' },
]

type CardProps = { format: Format; album: Album; stats: ShareStats; look: BannerLook; theme: ShareTheme }
function FormatCard({ format, album, stats, look, theme }: CardProps) {
  if (format === 'story') return <StoryCard album={album} stats={stats} theme={theme} />
  if (format === 'songs') return <TopSongsCard album={album} stats={stats} theme={theme} />
  return <BannerCard album={album} look={look} />
}

/** A format laid out at export size, drawn at preview scale; `cardRef` gets the
 *  full-size node html2canvas captures. */
function Preview({ f, children, cardRef }: { f: (typeof FORMATS)[number]; children: React.ReactNode; cardRef?: React.Ref<HTMLDivElement> }) {
  const k = scaleOf(f)
  return (
    <div style={{ width: f.w * k, height: f.h * k, overflow: 'hidden', borderRadius: 16, boxShadow: '0 18px 44px -22px rgba(60,45,30,.5)' }}>
      <div style={{ transform: `scale(${k})`, transformOrigin: 'top left' }}>
        <div ref={cardRef} style={{ width: f.w, height: f.h }}>{children}</div>
      </div>
    </div>
  )
}

export default function ShareCardModal({ album, onClose }: { album: Album; onClose: () => void }) {
  const { activeUser } = useUser()
  const cardRef = useRef<HTMLDivElement>(null)
  const outRef = useRef<HTMLDivElement>(null)
  const inRef = useRef<HTMLDivElement>(null)
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [index, setIndex] = useState(0)
  // The format sliding in, and from which side (+1 from the right).
  const [incoming, setIncoming] = useState<{ to: number; dir: number } | null>(null)
  const [look, setLook] = useState<BannerLook>('dark')
  const [mode, setMode] = useState<ShareMode>('auto')
  const { data: tone } = useQuery({
    queryKey: ['cover-tone', album.id],
    queryFn: () => fetchCoverTone(album.id),
    staleTime: Infinity,
  })
  const theme = useMemo(() => shareTheme(tone, mode), [tone, mode])
  const stats = useShareStats(album, activeUser?.id ?? 0)
  const current = FORMATS[index]
  const shown = FORMATS[incoming?.to ?? index]

  // The arrows wrap: past the last format comes the first.
  function step(dir: number) {
    if (!incoming) setIncoming({ to: (index + dir + FORMATS.length) % FORMATS.length, dir })
  }

  // Both cards move as one: the old out one side, the new in from the other.
  useLayoutEffect(() => {
    if (!incoming || !outRef.current || !inRef.current) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const opts = { duration: reduce ? 0 : SLIDE_MS, easing: SLIDE_EASING, fill: 'forwards' as const }
    const off = `${-incoming.dir * STAGE_W}px`
    outRef.current.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${off})` }], opts)
    const a = inRef.current.animate([{ transform: `translateX(${incoming.dir * STAGE_W}px)` }, { transform: 'translateX(0)' }], opts)
    a.onfinish = () => {
      setIndex(incoming.to)
      setIncoming(null)
    }
  }, [incoming])

  async function download() {
    if (!cardRef.current) return
    setDownloading(true)
    setError(null)
    try {
      const canvas = await html2canvas(cardRef.current, {
        useCORS: true, backgroundColor: null, scale: 1, logging: false, width: current.w, height: current.h,
      })
      const link = document.createElement('a')
      link.download = `pressd-${album.albumName.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${current.key}.png`
      link.href = canvas.toDataURL('image/png')
      link.click()
    } catch {
      setError('Could not render the image — the album art host may be blocking it.')
    } finally {
      setDownloading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm fade-in" onClick={onClose} />
      <div className="relative bg-(--c-fff) rounded-2xl shadow-xl border border-(--c-e6ded2) p-5 flex flex-col items-center max-h-[94vh] w-[480px] max-w-full pop-in">
        <div className="w-full flex items-center justify-between mb-4">
          <h2 className="text-(--c-1c1917) font-semibold text-[15px]">Share</h2>
          <button onClick={onClose} aria-label="Close" className="text-(--c-a8a29e) hover:text-(--c-57534e) transition-colors"><X size={18} /></button>
        </div>

        <div className="flex items-center justify-center gap-6 pb-3">
          <button onClick={() => step(-1)} aria-label="Previous format" className="p-1 text-(--c-1c1917) hover:opacity-60 transition-opacity"><ChevronLeft size={24} /></button>
          <span className="font-title text-lg font-bold text-(--c-1c1917) min-w-[120px] text-center">{shown.label}</span>
          <button onClick={() => step(1)} aria-label="Next format" className="p-1 text-(--c-1c1917) hover:opacity-60 transition-opacity"><ChevronRight size={24} /></button>
        </div>

        <div className="relative overflow-hidden flex items-center justify-center" style={{ width: STAGE_W, maxWidth: '100%', height: STAGE_H }}>
          <div ref={outRef} key={`out-${index}`}>
            <Preview f={current} cardRef={cardRef}>
              <FormatCard format={current.key} album={album} stats={stats} look={look} theme={theme} />
            </Preview>
          </div>
          {incoming && (
            <div ref={inRef} className="absolute inset-0 flex items-center justify-center">
              <Preview f={FORMATS[incoming.to]}>
                <FormatCard format={FORMATS[incoming.to].key} album={album} stats={stats} look={look} theme={theme} />
              </Preview>
            </div>
          )}
        </div>

        {shown.key === 'banner' && (
          <div className="flex gap-3 mt-4">
            {BANNER_LOOKS.map((l) => (
              <button
                key={l.key}
                onClick={() => setLook(l.key)}
                aria-label={`${l.key} banner`}
                aria-pressed={look === l.key}
                className="w-9 h-9 rounded-full border-2 p-0.5"
                style={{ borderColor: look === l.key ? 'var(--c-2d6a4f)' : 'var(--c-e6ded2)' }}
              >
                <span
                  className="block w-full h-full rounded-full bg-cover bg-center"
                  style={l.key === 'blur' ? { backgroundImage: album.albumArtUrl ? `url(${album.albumArtUrl})` : undefined, filter: 'blur(2px)' } : { background: l.swatch }}
                />
              </button>
            ))}
          </div>
        )}

        {shown.key !== 'banner' && (
          <div role="radiogroup" aria-label="Card look" className="flex mt-4 p-[3px] rounded-full border border-(--c-e6ded2)">
            {MODES.map((m) => (
              <button
                key={m.key}
                role="radio"
                aria-checked={mode === m.key}
                onClick={() => setMode(m.key)}
                className={`min-w-[72px] px-3.5 py-1.5 rounded-full text-[13px] font-medium transition-colors ${mode === m.key ? 'bg-(--c-1c1917) text-(--c-fff)' : 'text-(--c-57534e) hover:text-(--c-1c1917)'}`}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}

        {error && <p className="text-(--c-c0392b) text-xs mt-3 max-w-[360px] text-center">{error}</p>}
        <button
          onClick={download}
          disabled={downloading || !!incoming}
          className="mt-4 w-full py-2.5 rounded-xl text-sm font-semibold bg-(--c-green-fill) hover:opacity-90 text-white transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {downloading ? <><VinylSpinner size={17} /> Rendering…</> : <><Download size={15} /> Download image</>}
        </button>
      </div>
    </div>
  )
}
