// The rating screen's controls, web's copy of mobile/components/SongScorer.tsx
// (Jack's design, settled on iPhone): the score slider, the keypad, the check
// that moves on, the 30-second listen button and the Spotify / Apple Music
// links. Layout and motion differ by platform; what each control does matches.
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { Check, Delete, Pause, Play } from 'lucide-react'
import { songScoreColor } from '../types'
import { fetchClipUrl } from '@pressd/shared/clips'
import { CLIPS, stopClips } from '../lib/clips'

const RAMP = `linear-gradient(to right, ${Array.from({ length: 11 }, (_, i) => songScoreColor(i)).join(', ')})`

/** The 0–10 slider: a slim track uncovering the red-to-green scale up to a
 *  knob ringed in the score's colour. Dragged or clicked it sets the score in
 *  tenths. `marks` draws the whole-number ticks and 0, 2 … 10 under it. */
export function ScoreRamp({
  value, onChange, marks = true,
}: { value: number | null; onChange: (v: number) => void; marks?: boolean }) {
  const rail = useRef<HTMLDivElement>(null)
  // Under the pointer the knob and fill follow it exactly; the ease is only
  // for a typed score.
  const [dragging, setDragging] = useState(false)
  const pct = ((value ?? 0) / 10) * 100
  const ease = dragging ? '' : 'duration-200 ease-out'
  const set = (e: PointerEvent<HTMLDivElement>) => {
    const r = rail.current!.getBoundingClientRect()
    const v = Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 100) / 10
    onChange(v)
  }
  return (
    <div className="w-full select-none">
      <div
        ref={rail}
        role="slider"
        aria-label="Score"
        aria-valuemin={0}
        aria-valuemax={10}
        aria-valuenow={value ?? undefined}
        tabIndex={-1}
        className="relative h-[34px] mx-[13px] cursor-pointer touch-none"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDragging(true); set(e) }}
        onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) set(e) }}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
      >
        <div className="absolute inset-x-0 top-1/2 -mt-[7px] h-[14px] rounded-full bg-(--c-ece6dc) overflow-hidden">
          {/* The scale is sized to the whole track, so a 7 uncovers red through yellow-green. */}
          <div
            className={`absolute inset-y-0 left-0 transition-[width,background-size] ${ease}`}
            style={{ width: `${pct}%`, backgroundImage: RAMP, backgroundSize: `${pct > 0 ? 10000 / pct : 100}% 100%` }}
          />
        </div>
        <div
          className={`absolute top-1/2 w-[26px] h-[26px] -ml-[13px] -mt-[13px] rounded-full bg-(--c-fff) shadow-md transition-[left,opacity] ${ease}`}
          style={{
            left: `${pct}%`,
            border: `4px solid ${value != null ? songScoreColor(value) : 'var(--c-c8c0b4)'}`,
            opacity: value == null ? 0.45 : 1,
          }}
        />
      </div>
      {marks && (
        <div className="relative mx-[13px] h-6">
          {Array.from({ length: 11 }, (_, i) => (
            <div key={i} className="absolute top-0 flex flex-col items-center -translate-x-1/2" style={{ left: `${i * 10}%` }}>
              <span className={`w-px bg-(--c-cfc6b8) ${i % 2 ? 'h-1' : 'h-1.5'}`} />
              {i % 2 === 0 && <span className="text-[11px] leading-none mt-1 text-(--c-a8998a) tabular-nums">{i}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'del']

/** The in-app keypad, for touch screens without a keyboard to type on. */
export function Keypad({ onKey }: { onKey: (k: string) => void }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {KEYS.map((k) => (
        <button
          key={k}
          type="button"
          onClick={() => onKey(k)}
          aria-label={k === 'del' ? 'Delete' : k === '.' ? 'Decimal point' : k}
          className="h-14 rounded-xl bg-(--c-fff)/80 border border-(--c-ece5da) font-display text-[26px] font-bold text-(--c-1c1917) flex items-center justify-center active:scale-95 hover:bg-(--c-fff)"
        >
          {k === 'del' ? <Delete size={22} /> : k}
        </button>
      ))}
    </div>
  )
}

const BURST = ['#F5C542', '#4f9a77', '#ffffff']

/** The only way forward: a rounded square in the score's colour. Pressed it
 *  squashes and throws sound waves from its ends, a ring and sparks, then
 *  calls onCheck once they've had a moment. `children` replaces the check
 *  mark (the review's Submit), `disabled` holds it even with a score. */
export function CheckButton({
  score, onCheck, disabled = false, children,
}: { score: number | null; onCheck: () => void; disabled?: boolean; children?: ReactNode }) {
  const [burst, setBurst] = useState(0)
  const going = useRef(false)
  const color = score != null ? songScoreColor(score) : 'var(--c-e8e2d9)'
  const press = () => {
    if (score == null || disabled || going.current) return
    going.current = true
    stopClips() // the song's rated: its clip ends with the press, not the slide
    setBurst((b) => b + 1)
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    setTimeout(() => { going.current = false; onCheck() }, reduced ? 0 : 420)
  }
  return (
    <div className="relative flex-1">
      {burst > 0 && (
        <div key={burst} aria-hidden className="pointer-events-none absolute inset-0 overflow-visible">
          <span className="check-ring absolute inset-0 rounded-xl" style={{ borderColor: color }} />
          {[0, 1, 2].map((w) => (['l', 'r'] as const).map((side) => (
            <span
              key={`${side}${w}`}
              className={`check-wave check-wave-${side} absolute top-1/2 w-3 h-10 -mt-5 rounded-full`}
              style={{ '--w': w, borderColor: w === 1 ? '#F5C542' : color, [side === 'l' ? 'left' : 'right']: -6 } as CSSProperties}
            />
          )))}
          {Array.from({ length: 14 }, (_, i) => {
            const a = (i / 14) * Math.PI * 2
            const end = i % 2 ? 'right' : 'left'
            return (
              <span
                key={i}
                className="check-spark absolute top-1/2 w-1.5 h-1.5 -mt-[3px] rounded-full"
                style={{
                  [end]: 10,
                  background: i % 4 === 3 ? color : BURST[i % 3],
                  '--dx': `${Math.cos(a) * 46}px`,
                  '--dy': `${Math.sin(a) * 34}px`,
                } as CSSProperties}
              />
            )
          })}
        </div>
      )}
      <button
        type="button"
        onClick={press}
        disabled={score == null || disabled}
        aria-label={children ? undefined : 'Rate and move on'}
        key={`press${burst}`}
        className={`relative w-full h-12 rounded-xl flex items-center justify-center gap-2 text-white text-[15px] font-semibold disabled:opacity-60 ${burst ? 'check-press' : ''}`}
        style={{ background: color }}
      >
        {children ?? <Check size={26} strokeWidth={3} />}
      </button>
    </div>
  )
}

/** Listen to the track's 30-second preview (shared/src/clips.ts): play /
 *  pause, a moving equaliser and the time left; greyed when there's none. */
export function ListenButton({ title, artist, album }: { title: string; artist: string; album: string }) {
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused' | 'none'>('idle')
  const [left, setLeft] = useState(30)
  const audio = useRef<HTMLAudioElement | null>(null)

  useEffect(() => () => {
    const a = audio.current
    if (a) { a.pause(); CLIPS.delete(a) }
  }, [])

  async function press() {
    const a = audio.current
    if (a) {
      if (a.paused) { stopClips(); a.play().catch(() => {}) } else a.pause()
      return
    }
    setState('loading')
    const url = await fetchClipUrl(title, artist, album)
    if (!url) { setState('none'); return }
    const el = new Audio(url)
    el.onplay = () => setState('playing')
    el.onpause = () => setState('paused')
    el.ontimeupdate = () => setLeft(Math.max(0, Math.ceil((el.duration || 30) - el.currentTime)))
    el.onended = () => { el.currentTime = 0; setLeft(Math.ceil(el.duration) || 30) }
    audio.current = el
    CLIPS.add(el)
    stopClips()
    el.play().catch(() => setState('paused'))
  }

  const none = state === 'none'
  const playing = state === 'playing'
  return (
    <button
      type="button"
      onClick={press}
      disabled={none || state === 'loading'}
      aria-label={none ? 'No clip for this track' : playing ? 'Pause the clip' : 'Listen to a clip'}
      className={`flex items-center gap-2 h-11 px-1 text-(--c-1c1917) ${none ? 'opacity-40' : 'hover:opacity-70'}`}
    >
      {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
      <span className="flex items-center gap-[3px] h-4">
        {[0.45, 0.85, 0.6, 1, 0.5].map((h, i) => (
          <span
            key={i}
            className={`w-[3px] h-full rounded-full origin-center ${playing ? 'eq-bar bg-(--c-2d6a4f)' : 'bg-(--c-b5aa9c)'}`}
            style={{ transform: `scaleY(${h})`, '--i': i } as CSSProperties}
          />
        ))}
      </span>
      <span className="text-[13px] font-medium tabular-nums text-(--c-78716c)">
        {none ? '—' : `0:${String(left).padStart(2, '0')}`}
      </span>
    </button>
  )
}

/** The track in Spotify and Apple Music, as outlined marks.
 *  shortcut: a search by title and artist, not the exact track; link the
 *  track itself once the catalog lookup carries Spotify / Apple ids. */
export function StreamLinks({ title, artist }: { title: string; artist: string }) {
  const q = encodeURIComponent(`${title} ${artist}`)
  const link = 'w-11 h-11 flex items-center justify-center text-(--c-57534e) hover:text-(--c-1c1917)'
  return (
    <div className="flex items-center">
      <a href={`https://open.spotify.com/search/${q}`} target="_blank" rel="noreferrer" aria-label="Open in Spotify" className={link}>
        <svg width={26} height={26} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
          <circle cx={12} cy={12} r={10.5} />
          <path d="M6.8 9.6c3.4-1.1 7.4-.8 10.5 1" />
          <path d="M7.5 12.8c2.8-.8 6-.5 8.4.9" />
          <path d="M8.1 15.8c2.2-.5 4.6-.3 6.4.7" />
        </svg>
      </a>
      <a href={`https://music.apple.com/us/search?term=${q}`} target="_blank" rel="noreferrer" aria-label="Open in Apple Music" className={link}>
        <svg width={26} height={26} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
          <rect x={1.5} y={1.5} width={21} height={21} rx={6} />
          <path d="M10 16.2V8.4l6-1.4v7.6" />
          <circle cx={8.4} cy={16.2} r={1.6} />
          <circle cx={14.4} cy={14.6} r={1.6} />
        </svg>
      </a>
    </div>
  )
}
