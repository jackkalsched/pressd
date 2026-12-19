// @-mentions in a thread (backend/mentions.py): a post's resolved @names drawn
// as profile links, and the composer's typeahead. Mirror of
// mobile/components/Mentions.tsx; the parsing lives once in shared/src/mentions.ts.
import { Link } from 'react-router-dom'
import { splitMentions } from '@pressd/shared/mentions'
import type { MentionedUser } from '../types'

export function MentionText({ body, mentions }: { body: string; mentions: MentionedUser[] }) {
  return (
    <>
      {splitMentions(body, mentions).map((part, i) =>
        part.user ? (
          <Link
            key={i}
            to={`/u/${part.user.id}`}
            className="font-semibold text-(--c-2d6a4f) no-underline hover:underline underline-offset-2"
          >
            {part.text}
          </Link>
        ) : (
          part.text
        ),
      )}
    </>
  )
}
