"""@-mentions in thread posts and replies (.claude/rules/threads-reviews-likes.md).

A mention is resolved on the server when a post is written or edited, never
trusted from the client: the body's `@username` tokens are looked up by the
`usernames.py` rule (lowercase, 3–20 of letters, numbers, `.` and `_`) and kept
as `Post.mention_ids`, a JSON list of user ids, read back as `public_user`.

Only someone who can read the thread can be mentioned (Jack, December 2026):
the room is spoiler-gated on having rated the record, and a mention that pushed
a person into it mid-listen would undo the gate. So a mention of anyone else,
yourself, or someone blocked either way is left as plain text: no link, no push.
At most MAX_MENTIONS per post, so one post can't page a crowd.

Stored ids, not a foreign key: a deleted account just drops out when the ids
are read back, so `delete_own_account` needs nothing here.
"""
from __future__ import annotations

import json
import re

from sqlalchemy import text as _sql

MAX_MENTIONS = 5
# Bounds the lookups a pasted wall of @s can cost; only MAX_MENTIONS survive anyway.
MAX_CANDIDATES = 20

# Restated as MENTION_RE in shared/src/mentions.ts: change both. Not preceded by
# a handle character, so an email address isn't a mention.
MENTION_RE = re.compile(r"(?<![A-Za-z0-9._@])@([A-Za-z0-9._]{3,20})")


def parse_mentions(body: str) -> list[str]:
    """The distinct usernames a body @-mentions, lowercased, in order.

    shortcut: a trailing "." is read as punctuation ("thanks @jack."), so a
    username ending in "." can't be mentioned; allow it if anyone picks one.
    """
    out: list[str] = []
    for m in MENTION_RE.finditer(body or ""):
        name = m.group(1).rstrip(".").lower()
        if len(name) >= 3 and name not in out:
            out.append(name)
        if len(out) >= MAX_CANDIDATES:
            break
    return out


def _users_named(session, names: list[str]) -> dict[str, int]:
    rows = session.execute(_sql(
        "SELECT id, LOWER(name) FROM pressuser WHERE LOWER(name) IN :n"),
        {"n": tuple(names)}).fetchall()
    return {name: uid for uid, name in rows}


def resolve_mentions(session, body: str, author_id: int, thread) -> list[int]:
    """The user ids a post mentions: readers of the thread, never the author or
    anyone blocked either way with them, first MAX_MENTIONS in text order."""
    from .blocks import is_blocked
    from .deps import thread_access

    names = parse_mentions(body)
    if not names:
        return []
    found = _users_named(session, names)
    ids: list[int] = []
    for name in names:
        uid = found.get(name)
        if uid is None or uid == author_id or uid in ids:
            continue
        if is_blocked(session, author_id, uid):
            continue
        if not thread_access(session, uid, thread.subject_type, thread.subject_key)[0]:
            continue
        ids.append(uid)
        if len(ids) >= MAX_MENTIONS:
            break
    return ids


def load_ids(raw: str | None) -> list[int]:
    try:
        return [int(i) for i in json.loads(raw)] if raw else []
    except (ValueError, TypeError):
        return []


def dump_ids(ids: list[int]) -> str | None:
    return json.dumps(ids) if ids else None


def notify_mentions(session, background, post, thread, author, user_ids, skip=()) -> None:
    """Push "{name} mentioned you" to each id not in `skip`: someone the reply
    push already told, or someone an earlier version of an edited post named.
    Never the post's text, as the reply push."""
    from .push import send_push, tokens_for_user

    for uid in user_ids:
        if uid in skip:
            continue
        tokens = tokens_for_user(session, uid, "mention")
        if not tokens:
            continue
        background.add_task(
            send_push, tokens,
            f"{author.name} mentioned you",
            f"On {thread.title}. Tap to see it.",
            # The reply push's payload, so a tap opens the same room at the post.
            {"kind": "mention", "subject_type": thread.subject_type, "artist": thread.subtitle or "",
             "album": thread.title, "title": thread.title, "thread_id": thread.id, "post_id": post.id},
        )


def mentioned_users(session, rows_ids: dict[int, list[int]]) -> dict[int, dict]:
    """Every user any of these posts mentions, as public_user, by id, in one read."""
    from sqlmodel import select

    from .deps import public_user
    from .models import PressUser

    wanted = {uid for ids in rows_ids.values() for uid in ids}
    if not wanted:
        return {}
    return {u.id: public_user(u) for u in session.exec(
        select(PressUser).where(PressUser.id.in_(wanted))).all()}
