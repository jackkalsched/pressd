// A review's emoji reactions, beside its heart: the emojis given so far as
// chips (click one to add yours or take it back) and a smiley that opens the
// quick palette (`REACTIONS`: fire, thumbs up, sobbing) as a pill above the row,
// then a "+" that swaps the pill for an emoji picker (emoji-picker-react,
// loaded on first open; browsers can't open the OS picker from a page).
// The heart is still the like; a reaction orders nothing (backend/reactions.py).
// Mirror of mobile/components/ReactionBar.
//
// Optimistic, as the heart is: the chip moves on click and the server's answer
// replaces the guess; a failed write puts it back.
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Plus, SmilePlus } from 'lucide-react'
import { REACTIONS, firstEmoji, type Reaction } from '@pressd/shared/types'
import { reactToPost } from '../api'
import VinylSpinner from './VinylSpinner'

const EmojiPicker = lazy(() => import('emoji-picker-react'))

function toggled(list: Reaction[], emoji: string): Reaction[] {
  const at = list.find((r) => r.emoji === emoji)
  if (!at) return [...list, { emoji, count: 1, mine: true }]
  if (at.mine) {
    return at.count <= 1
      ? list.filter((r) => r !== at)
      : list.map((r) => (r === at ? { ...r, count: r.count - 1, mine: false } : r))
  }
  return list.map((r) => (r === at ? { ...r, count: r.count + 1, mine: true } : r))
}

export default function ReactionBar({ postId, reactions, max }: {
  postId: number
  reactions: Reaction[]
  /** Chips shown before the rest fold into "+N" (the feeds' tight rows). */
  max?: number
}) {
  const [list, setList] = useState(reactions)
  const [seen, setSeen] = useState(reactions)
  if (seen !== reactions) {
    setSeen(reactions)
    setList(reactions)
  }
  const [open, setOpen] = useState(false)
  const [typing, setTyping] = useState(false)
  // The picker opens on whichever side of the row has more room.
  const [below, setBelow] = useState(false)
  const close = () => { setOpen(false); setTyping(false) }
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) {
        setOpen(false)
        setTyping(false)
      }
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  async function react(emoji: string) {
    const before = list
    setList(toggled(list, emoji))
    try {
      setList(await reactToPost(postId, emoji))
    } catch {
      setList(before)
    }
  }

  const shown = max != null ? list.slice(0, max) : list
  const folded = list.length - shown.length

  return (
    <div ref={box} className="relative flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
      {shown.map((r) => (
        <button
          key={r.emoji}
          type="button"
          onClick={() => react(r.emoji)}
          aria-pressed={r.mine}
          aria-label={`${r.emoji} ${r.count}`}
          className={`flex items-center gap-1 h-6 px-2 rounded-full border cursor-pointer transition-transform active:scale-90 ${
            r.mine ? 'border-(--c-2d6a4f) bg-(--c-2d6a4f)/10 text-(--c-2d6a4f)' : 'border-(--c-ece5da) bg-transparent text-(--c-57534e)'
          }`}
        >
          <span className="text-[13px] leading-none">{r.emoji}</span>
          <span className="text-[11.5px] font-medium tabular-nums">{r.count}</span>
        </button>
      ))}
      {folded > 0 && <span className="text-[11.5px] font-medium text-(--c-8a7f72)">+{folded}</span>}
      <button
        type="button"
        onClick={() => (open ? close() : setOpen(true))}
        aria-label="Add a reaction"
        aria-expanded={open}
        className="flex items-center bg-transparent border-none p-1 cursor-pointer text-(--c-8a7f72) hover:text-(--c-1c1917)"
      >
        <SmilePlus size={15} strokeWidth={1.75} />
      </button>
      {open && typing && (
        <div className={`absolute left-0 z-40 rounded-2xl shadow-lg ${below ? 'top-full mt-2' : 'bottom-full mb-2'}`}>
          <Suspense fallback={<div className="w-[320px] h-[340px] flex items-center justify-center rounded-2xl bg-(--c-fff)"><VinylSpinner size={44} /></div>}>
            <EmojiPicker
              width={320}
              height={340}
              emojiStyle="native"
              theme={document.documentElement.classList.contains('dark') ? 'dark' : 'light'}
              autoFocusSearch
              lazyLoadEmojis
              previewConfig={{ showPreview: false }}
              onEmojiClick={(e) => {
                const emoji = firstEmoji(e.emoji)
                if (emoji) { close(); react(emoji) }
              }}
            />
          </Suspense>
        </div>
      )}
      {open && !typing && (
        <div
          role="menu"
          className="absolute bottom-full left-0 mb-2 z-30 w-[156px] flex overflow-x-auto snap-x snap-mandatory p-1.5 rounded-full border border-(--c-ece5da) bg-(--c-fff) shadow-lg [scrollbar-width:none]"
        >
          <>
          {REACTIONS.map((emoji) => {
            const mine = list.some((r) => r.emoji === emoji && r.mine)
            return (
              <button
                key={emoji}
                type="button"
                role="menuitem"
                onClick={() => { close(); react(emoji) }}
                aria-label={mine ? `Take back ${emoji}` : `React ${emoji}`}
                className={`shrink-0 snap-start w-9 h-9 rounded-full border-none cursor-pointer text-[20px] leading-none transition-transform hover:scale-110 ${
                  mine ? 'bg-(--c-2d6a4f)/10' : 'bg-transparent'
                }`}
              >
                {emoji}
              </button>
            )
          })}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const r = box.current?.getBoundingClientRect()
              setBelow(r != null && r.top < 360 && window.innerHeight - r.bottom > r.top)
              setTyping(true)
            }}
            aria-label="Any emoji"
            className="shrink-0 snap-start w-9 h-9 flex items-center justify-center rounded-full border-none bg-transparent cursor-pointer text-(--c-57534e) hover:text-(--c-1c1917)"
          >
            <Plus size={18} strokeWidth={1.75} />
          </button>
          </>
        </div>
      )}
    </div>
  )
}
