"""Emoji reactions on a thread post (December 2026, Jack's request), beside the
heart rather than instead of it: the heart is still the like, the up-vote that
orders the thread's Popular sort and counts in the feeds; a reaction is only a
reaction and orders nothing.

A fixed palette, not the whole keyboard: one tap from a small picker, a short
row of chips under a post rather than a tail of one-offs, and nothing to
moderate. Grow it by adding to `REACTIONS`; the clients read the list from
here through every post's payload only as chips, and keep their own copy of the
palette for the picker (`shared/src/types.ts` `REACTIONS`) — change both.

One row per person, post and emoji, so a person may give several emojis to one
post, and tapping one you gave takes it back. Counts are read from the rows,
never stored, so there is no counter to drift.
"""
from sqlalchemy import text as _sql
from sqlmodel import Session

REACTIONS = ["🔥", "😂", "😭", "🤯", "💯", "👀", "😍", "🥲", "🙌", "🤔", "😤", "🎧"]
_ORDER = {e: i for i, e in enumerate(REACTIONS)}


def reaction_states(session: Session, post_ids: list[int], me: int) -> dict[int, list[dict]]:
    """`{post_id: [{emoji, count, mine}]}`, each post's reactions most-given
    first (the palette's order breaking ties). A post with none is absent."""
    ids = list({p for p in post_ids if p is not None})
    if not ids:
        return {}
    rows = session.execute(_sql("""
        SELECT post_id, emoji, COUNT(*), BOOL_OR(user_id = :me)
        FROM postreaction WHERE post_id = ANY(:ids)
        GROUP BY post_id, emoji"""), {"ids": ids, "me": me}).all()
    out: dict[int, list[dict]] = {}
    for pid, emoji, n, mine in rows:
        out.setdefault(pid, []).append({"emoji": emoji, "count": n, "mine": bool(mine)})
    for chips in out.values():
        chips.sort(key=lambda c: (-c["count"], _ORDER.get(c["emoji"], len(REACTIONS))))
    return out
