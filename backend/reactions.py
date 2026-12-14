"""Emoji reactions on a thread post (December 2026, Jack's request), beside the
heart rather than instead of it: the heart is still the like, the up-vote that
orders the thread's Popular sort and counts in the feeds; a reaction is only a
reaction and orders nothing.

Any one emoji off the keyboard (Jack, December 2026), with `REACTIONS` as the
quick palette the picker leads with (restated in `shared/src/types.ts`: change
both). `is_emoji` is the gate: exactly one emoji, by its shape (a pictograph
with an optional skin tone and VS16, ZWJ-joined; a flag pair; a keycap; a tag
flag), never text. Its pattern is restated as `shared/src/types.ts`
`firstEmoji`, which picks the first emoji out of what the keyboard typed:
change both. shortcut: the pictograph class is the emoji code blocks, not the
Unicode Emoji property, so a few plain symbols in those blocks (★) pass;
upgrade to the `regex` package's Extended_Pictographic if that matters.

One row per person, post and emoji, so a person may give several emojis to one
post, and tapping one you gave takes it back. Counts are read from the rows,
never stored, so there is no counter to drift.
"""
import re

from sqlalchemy import text as _sql
from sqlmodel import Session

REACTIONS = ["🔥", "😂", "😭", "🤯", "💯", "👀", "😍", "🥲", "🙌", "🤔", "😤", "🎧"]
_ORDER = {e: i for i, e in enumerate(REACTIONS)}

_PIC = ("[\u00a9\u00ae\u203c\u2049\u2122\u2139\u2194-\u2199\u21a9\u21aa\u231a-\u23ff"
        "\u24c2\u25aa-\u25fe\u2600-\u27bf\u2934\u2935\u2b05-\u2b55\u3030\u303d\u3297\u3299"
        "\U0001F000-\U0001F1E5\U0001F200-\U0001F3FA\U0001F400-\U0001FAFF]")  # no lone flag letter or skin tone
_ELEM = _PIC + "[\U0001F3FB-\U0001F3FF]?\uFE0F?"
_EMOJI = re.compile(
    "[\U0001F1E6-\U0001F1FF]{2}"                      # flag
    "|[0-9#*]\uFE0F?\u20E3"                           # keycap
    "|\U0001F3F4[\U000E0020-\U000E007E]+\U000E007F"  # tag flag (England)
    f"|{_ELEM}(?:\u200D{_ELEM})*")                     # pictograph, ZWJ-joined
# The column's width (models.PostReaction.emoji); the longest real emoji is 10.
MAX_EMOJI_LEN = 16


def is_emoji(s: str) -> bool:
    """Exactly one emoji, nothing else."""
    return 0 < len(s) <= MAX_EMOJI_LEN and _EMOJI.fullmatch(s) is not None


def reaction_states(session: Session, post_ids: list[int], me: int) -> dict[int, list[dict]]:
    """`{post_id: [{emoji, count, mine}]}`, each post's reactions most-given
    first (the palette's order, then the emoji, breaking ties). A post with none is absent."""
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
        chips.sort(key=lambda c: (-c["count"], _ORDER.get(c["emoji"], len(REACTIONS)), c["emoji"]))
    return out
