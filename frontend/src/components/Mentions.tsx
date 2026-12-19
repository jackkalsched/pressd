// @-mentions in a thread (backend/mentions.py): a post's resolved @names drawn
// as profile links, and the composer's typeahead (hooks/useMentionPicker.tsx).
// Mirror of mobile/components/Mentions.tsx; the parsing lives once in
// shared/src/mentions.ts.
import { Link, useNavigate } from 'react-router-dom'
import { splitMentions } from '@pressd/shared/mentions'
import type { MentionedUser } from '../types'

const LINK = 'font-semibold text-(--c-2d6a4f) no-underline hover:underline underline-offset-2'

/** `inLink`: the body sits inside a card that is itself a link, where an <a>
 *  can't nest, so each name is a span that opens the profile instead. */
export function MentionText({ body, mentions, inLink = false }: {
  body: string
  mentions: MentionedUser[]
  inLink?: boolean
}) {
  const navigate = useNavigate()
  return (
    <>
      {splitMentions(body, mentions).map((part, i) => {
        if (!part.user) return part.text
        const to = `/u/${part.user.id}`
        if (!inLink) return <Link key={i} to={to} className={LINK}>{part.text}</Link>
        const open = (e: { preventDefault(): void; stopPropagation(): void }) => {
          e.preventDefault()
          e.stopPropagation()
          navigate(to)
        }
        return (
          <span
            key={i}
            role="link"
            tabIndex={0}
            className={`${LINK} cursor-pointer`}
            onClick={open}
            onKeyDown={(e) => { if (e.key === 'Enter') open(e) }}
          >
            {part.text}
          </span>
        )
      })}
    </>
  )
}
