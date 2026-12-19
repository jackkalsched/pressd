// The thread composer's @ typeahead (backend/mentions.py, components/Mentions.tsx).
import { useState, type KeyboardEvent, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import { activeMention, insertMention } from '@pressd/shared/mentions'
import { fetchMentionable } from '../api'
import type { MentionedUser } from '../types'
import Avatar from '../components/Avatar'

/** The typeahead's state for one textarea: what's being typed after an "@",
 *  who matches, and the key handling. `onKeyDown` returns true when it used
 *  the key, so the composer's own Enter-to-send stays out of the way. */
export function useMentionPicker(
  threadId: number | null,
  draft: string,
  setDraft: (text: string) => void,
  inputRef: RefObject<HTMLTextAreaElement | null>,
) {
  const [caret, setCaret] = useState(0)
  const [pick, setPick] = useState(0)
  // The "@" Escape dismissed, so the list stays shut until a new one is typed.
  const [dismissed, setDismissed] = useState<number | null>(null)
  const mention = activeMention(draft, caret)
  const { data: users = [] } = useQuery({
    queryKey: ['mentionable', threadId, mention?.query],
    queryFn: () => fetchMentionable(threadId!, mention!.query),
    enabled: threadId != null && mention != null,
    staleTime: 30_000,
  })
  const open = mention != null && mention.start !== dismissed && users.length > 0
  const active = Math.min(pick, users.length - 1)

  function choose(user: MentionedUser) {
    if (!mention) return
    const next = insertMention(draft, mention.start, caret, user.name)
    setDraft(next.text)
    setCaret(next.caret)
    setPick(0)
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.setSelectionRange(next.caret, next.caret)
    })
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!open) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : -1
      setPick((active + step + users.length) % users.length)
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      choose(users[active])
    } else if (e.key === 'Escape') {
      setDismissed(mention!.start)
    } else {
      return false
    }
    e.preventDefault()
    return true
  }

  // Read off the element on every change, click and arrow, since the "@" that
  // matters is the one at the caret, not the last one in the text.
  const track = (el: HTMLTextAreaElement) => { setCaret(el.selectionStart); setPick(0) }

  const list = open ? (
    <ul
      role="listbox"
      className="absolute left-0 bottom-full mb-1.5 z-20 w-64 max-w-full m-0 p-1 list-none bg-(--c-fff) border border-(--c-e2dbd0) rounded-xl shadow-lg menu-in"
    >
      {users.map((u, i) => (
        <li key={u.id} role="option" aria-selected={i === active}>
          <button
            type="button"
            // Keeps the textarea focused, so the caret the name goes in survives.
            onMouseDown={(e) => { e.preventDefault(); choose(u) }}
            onMouseEnter={() => setPick(i)}
            className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left text-[13.5px] text-(--c-111) ${i === active ? 'bg-(--c-f5f0e8)' : ''}`}
          >
            <Avatar name={u.name} avatarUrl={u.avatarUrl} size={22} />
            <span className="truncate">{u.name}</span>
          </button>
        </li>
      ))}
    </ul>
  ) : null

  return { list, onKeyDown, track, setCaret }
}
