// @-mentions in thread posts (backend/mentions.py). The server decides who a
// post mentions; these only draw the result and drive the composer's typeahead.
import { USERNAME_RE, type MentionedUser } from './types'

// Restates backend/mentions.py MENTION_RE: change both. A capture group stands
// in for its lookbehind, so the handle starts at index + lead.length.
const MENTION_RE = /(^|[^A-Za-z0-9._@])@([A-Za-z0-9._]{3,20})/g

export type MentionPart = { text: string; user?: MentionedUser }

/** A body cut into plain runs and the @names the server resolved to a user,
 *  so each platform draws the latter as a link to the profile. An @name the
 *  server didn't resolve (not a reader of the room, renamed since) stays text. */
export function splitMentions(body: string, mentions: MentionedUser[]): MentionPart[] {
  if (!mentions.length) return [{ text: body }]
  const byName = new Map(mentions.map((u) => [u.name.toLowerCase(), u]))
  const parts: MentionPart[] = []
  let last = 0
  for (const m of body.matchAll(MENTION_RE)) {
    // A trailing "." is punctuation, as the server reads it.
    const name = m[2].replace(/\.+$/, '')
    const user = byName.get(name.toLowerCase())
    if (!user) continue
    const start = m.index! + m[1].length
    if (start > last) parts.push({ text: body.slice(last, start) })
    parts.push({ text: `@${name}`, user })
    last = start + 1 + name.length
  }
  if (last < body.length) parts.push({ text: body.slice(last) })
  return parts
}

/** The @word being typed at the caret, if any: where its "@" is and what
 *  follows it, for the composer to ask `fetchMentionable` about. */
export function activeMention(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|[^A-Za-z0-9._@])@([A-Za-z0-9._]{0,20})$/.exec(text.slice(0, caret))
  return m ? { start: m.index + m[1].length, query: m[2].toLowerCase() } : null
}

/** Replace the @word at `start` (through the caret) with a picked name. */
export function insertMention(text: string, start: number, caret: number, name: string): { text: string; caret: number } {
  const insert = `@${name} `
  return { text: text.slice(0, start) + insert + text.slice(caret), caret: start + insert.length }
}

/** The draft a reply box starts from: "@author " (Jack, December 2026), unless
 *  the reader has already written something of their own, or the author's name
 *  isn't a username a mention can reach (an older name with a space in it). */
export function replyDraft(draft: string, authorName: string | null | undefined): string {
  const fresh = draft.trim() === '' || /^@[A-Za-z0-9._]+\s*$/.test(draft)
  if (!fresh) return draft
  return authorName && USERNAME_RE.test(authorName) ? `@${authorName} ` : ''
}
