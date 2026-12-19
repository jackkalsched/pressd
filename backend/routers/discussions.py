"""Discussion threads on records (.claude/rules/threads-reviews-likes.md).

Userbase-wide, unlike everything else social here: the friends-scoped surfaces
exist so you can see what people you know are listening to, and this exists so
strangers who love the same record can find each other. Nothing in this module
may ever be reachable without a token — `routers/public.py` stays the only
unauthenticated surface.

Two rules shape every endpoint:

  A client never decides a subject key. Callers pass an artist and an album
  name, or a track id, and the server runs trackkeys.subject_key_album over
  them. Letting the client send the key means one normalisation drift silently
  forks a room, and the client is the half of the system that is hardest to
  update.

  Reading and posting carry the same permission (`deps.thread_access`). See
  §4.1 — the gate is what makes the room worth entering.
"""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, Field as PydField
from sqlalchemy import text as _sql
from sqlmodel import Session, select

from ..database import get_session
from ..deps import authorize_thread, current_user, public_user, thread_access
from ..models import Album, Post, PostLike, PostReaction, PostReport, PressUser, Song, Thread
from ..reactions import is_emoji, reaction_states
from ..threads import _recount, display_for, get_or_create_thread, thread_summary
from ..push import notify_like, send_push, tokens_for_user
from ..trackkeys import subject_key_album
from ..threads import SPOILER_FLAGS_TO_BLUR
from ..blocks import BLOCKED_SQL, blocked_ids, is_blocked
from ..mentions import dump_ids, load_ids, mentioned_users, notify_mentions, resolve_mentions

router = APIRouter(tags=["discussions"])

MAX_POST_LEN = 4000
PAGE_SIZE = 25

# Flags needed before a post is blurred / hidden for everyone. Low enough to
# work at this userbase's size, and both are per-person by unique constraint so
# one determined tapper cannot reach them alone (§4.3).
REPORTS_TO_HIDE = 5

# Artist threads were built and then dropped (Jack's decision); the
# code that served them is gone rather than left dormant.
SUBJECT_TYPES = ("album",)


# ── Subject resolution ───────────────────────────────────────────────────────

class SubjectRef(BaseModel):
    subject_type: str
    artist: str | None = None
    album: str | None = None
    track_id: int | None = None


def _resolve_key(ref: SubjectRef) -> str:
    """The server's word on what room this is. Never the client's."""
    if ref.subject_type == "album":
        if not ref.artist or not ref.album:
            raise HTTPException(400, "album threads need artist and album")
        return subject_key_album(ref.artist, ref.album)
    raise HTTPException(400, f"unknown subject_type {ref.subject_type!r}")


# ── Author scores (§4.2) ─────────────────────────────────────────────────────

def _author_scores(session: Session, thread: Thread, user_ids: list[int]) -> dict[int, float]:
    """Each author's current score for this subject.

    Live rather than snapshotted onto the post: a user can edit any song score
    or factor afterwards and the album recomputes, so a frozen number would sit
    next to a standing opinion and contradict it.
    """
    if not user_ids:
        return {}
    ids = tuple(user_ids)
    sql = ("SELECT user_id, score FROM album WHERE subject_key = :k"
           " AND status = 'rated' AND score IS NOT NULL AND user_id IN :ids")
    params = {"k": thread.subject_key, "ids": ids}
    rows = session.execute(_sql(sql), params).fetchall()
    return {r[0]: round(float(r[1]), 2) for r in rows if r[1] is not None}


# ── Endpoints ────────────────────────────────────────────────────────────────

@router.get("/threads/resolve")
def resolve_thread(
    subject_type: str = Query(...),
    artist: str | None = None,
    album: str | None = None,
    track_id: int | None = None,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    """Thread metadata plus whether this caller is allowed in.

    Deliberately does not 403 on a locked subject: the album page has to draw
    the lock and say what would unlock it, which it cannot do from an error.
    """
    if subject_type not in SUBJECT_TYPES:
        raise HTTPException(400, f"unknown subject_type {subject_type!r}")
    key = _resolve_key(SubjectRef(subject_type=subject_type, artist=artist,
                                  album=album, track_id=track_id))
    allowed, reason = thread_access(session, user.id, subject_type, key)
    row = session.execute(_sql(
        "SELECT id, title, subtitle, art_url, post_count, last_post_at FROM thread"
        " WHERE subject_type = :s AND subject_key = :k"), {"s": subject_type, "k": key}).first()
    title, subtitle, art = display_for(session, subject_type, key)

    # How many reviews stand, and how many other people have rated the record.
    # Both are what the album page needs to decide whether writing is joining a
    # conversation or starting one, and it should not have to pull the whole
    # thread to find out. Excludes the caller: "alongside N pressers" counts the
    # company you would be keeping, not you.
    review_count = rater_count = participant_count = 0
    if subject_type == "album":
        review_count, rater_count, participant_count = session.execute(_sql("""
            SELECT
              (SELECT COUNT(*) FROM post p JOIN thread t ON t.id = p.thread_id
                WHERE t.subject_type = 'album' AND t.subject_key = :k
                  AND p.kind = 'review' AND p.deleted_at IS NULL),
              (SELECT COUNT(DISTINCT a.user_id) FROM album a
                WHERE a.subject_key = :k AND a.status = 'rated' AND a.user_id <> :me),
              -- People, not posts: "N pressers weighed in" counts voices in the
              -- room, so someone who wrote a review and three replies is one.
              -- Includes the caller, who is one of the voices.
              (SELECT COUNT(DISTINCT p.user_id) FROM post p JOIN thread t ON t.id = p.thread_id
                WHERE t.subject_type = 'album' AND t.subject_key = :k
                  AND p.kind <> 'system' AND p.deleted_at IS NULL AND p.user_id IS NOT NULL)
        """), {"k": key, "me": user.id}).first()
    return {
        "subject_type": subject_type,
        "subject_key": key,
        "thread_id": row[0] if row else None,
        "title": row[1] if row else title,
        "subtitle": row[2] if row else subtitle,
        "art_url": row[3] if row else art,
        "post_count": row[4] if row else 0,
        "review_count": review_count,
        "rater_count": rater_count,
        "participant_count": participant_count,
        "last_post_at": row[5].isoformat() if row and row[5] else None,
        "can_read": allowed,
        "can_post": allowed,
        "locked_reason": reason,
    }


# ── The locked room's preview ────────────────────────────────────────────────

PREVIEW_POSTS = 3
PREVIEW_CHARS = 280


def clip_body(body: str, limit: int = PREVIEW_CHARS) -> tuple[str, bool]:
    """(text, truncated): at most `limit` characters, cut back to the last word
    break when one is near, with an ellipsis. Done on the server so the rest of
    a review never reaches someone who hasn't rated the record."""
    text = (body or "").strip()
    if len(text) <= limit:
        return text, False
    cut = text[:limit]
    space = cut.rfind(" ")
    if space >= limit * 0.6:
        cut = cut[:space]
    return cut.rstrip(" ,;:—-") + "…", True


def can_rate(song_count: int, release_date, today) -> bool:
    """Whether a copy can go into the rating flow: it has songs, and it is out
    (no date reads as out, as the clients' isUnreleased does)."""
    if song_count <= 0:
        return False
    return release_date is None or release_date <= today


@router.get("/threads/preview")
def thread_preview(
    subject_type: str = Query(...),
    artist: str | None = None,
    album: str | None = None,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    """A taste of a room the caller hasn't earned: its three most popular
    reviews, clipped, plus what Rate now needs.

    A deliberate, narrow exception to `thread_access` (Jack asked for it,
    November 2026: the locked thread should show what is waiting behind the
    rating, not a blank lock). The full thread stays gated — this returns no
    replies, no votes of the caller's, no per-song scores and nobody's full
    rating; at most `PREVIEW_POSTS` top-level reviews, each cut to
    `PREVIEW_CHARS` here rather than in the client. Spoilers are what the gate
    exists for, so a post marked as a spoiler by its author or flagged as one
    by *anyone* is left out entirely (stricter than the thread's blur at
    `SPOILER_FLAGS_TO_BLUR`), as are deleted posts, posts hidden by reports or
    reported by the caller, and posts by anyone blocked either way. Authors are
    `public_user` plus their score for the record, as the thread shows it.

    Order is the thread's own `popular` (seven days of votes and replies), then
    all-time standing, then newest, so a quiet week still shows the room's best.

    `your_copy` is the caller's copy of the record in any edition (rated is
    impossible here — they'd be inside), and `source` the copy Rate now / Add
    clones when they have none: a rated one first, then the longest tracklist.
    `can_rate` is false for a copy with no songs or not out yet, where the
    client offers Add to Library (or nothing) instead of Rate now.
    """
    if subject_type not in SUBJECT_TYPES:
        raise HTTPException(400, f"unknown subject_type {subject_type!r}")
    key = _resolve_key(SubjectRef(subject_type=subject_type, artist=artist, album=album))
    from datetime import date as _date

    today = _date.today()

    popular = ("(SELECT COALESCE(SUM(pl.value), 0) FROM postlike pl WHERE pl.post_id = p.id"
               "   AND pl.created_at > NOW() - INTERVAL '7 days')"
               " + (SELECT COUNT(*) FROM post r WHERE r.parent_id = p.id"
               "   AND r.created_at > NOW() - INTERVAL '7 days')")
    rows = session.execute(_sql(f"""
        SELECT p.id, p.user_id, p.body, p.created_at, p.mention_ids
        FROM post p JOIN thread t ON t.id = p.thread_id
        WHERE t.subject_type = :s AND t.subject_key = :k
          AND p.parent_id IS NULL AND p.kind = 'review'
          AND p.deleted_at IS NULL AND p.user_id IS NOT NULL
          AND NOT COALESCE(p.is_spoiler, false)
          AND NOT EXISTS (SELECT 1 FROM postreport pr WHERE pr.post_id = p.id
                            AND pr.reason = 'spoiler')
          AND (SELECT COUNT(*) FROM postreport pr WHERE pr.post_id = p.id
                 AND pr.reason <> 'spoiler') < {REPORTS_TO_HIDE}
          AND NOT EXISTS (SELECT 1 FROM postreport pr WHERE pr.post_id = p.id
                            AND pr.user_id = :me AND pr.reason <> 'spoiler')
          {BLOCKED_SQL.format(col="p.user_id")}
        ORDER BY {popular} DESC,
                 (p.like_count - p.dislike_count + p.reply_count) DESC,
                 p.created_at DESC, p.id DESC
        LIMIT {PREVIEW_POSTS}
    """), {"s": subject_type, "k": key, "me": user.id, "blk_me": user.id}).fetchall()

    authors = {u.id: u for u in session.exec(
        select(PressUser).where(PressUser.id.in_([r[1] for r in rows]))).all()} if rows else {}
    scores: dict[int, float] = {}
    if rows:
        scores = {r[0]: round(float(r[1]), 2) for r in session.execute(_sql(
            "SELECT user_id, score FROM album WHERE subject_key = :k AND status = 'rated'"
            " AND score IS NOT NULL AND user_id IN :ids"),
            {"k": key, "ids": tuple(authors)}).fetchall()}
    # @names stay links here too (Jack, December 2026): seeing who a review
    # talks to gives nothing of the record away.
    mention_ids = {r[0]: load_ids(r[4]) for r in rows}
    mentioned = mentioned_users(session, mention_ids)
    hidden = blocked_ids(session, user.id) if mentioned else set()
    posts = []
    for pid, uid, body, created_at, _ in rows:
        if uid not in authors:
            continue
        text, truncated = clip_body(body)
        posts.append({
            "id": pid,
            "body": text,
            "truncated": truncated,
            "created_at": created_at.isoformat() if created_at else None,
            "author": {**public_user(authors[uid]), "score": scores.get(uid)},
            "mentions": [mentioned[m] for m in mention_ids[pid] if m in mentioned and m not in hidden],
        })

    copy_sql = """
        SELECT a.id, a.status, a.release_date,
               (SELECT COUNT(*) FROM song s WHERE s.album_id = a.id) AS n
        FROM album a WHERE a.subject_key = :k {extra}
        ORDER BY {order} LIMIT 1
    """
    mine = session.execute(_sql(copy_sql.format(
        extra="AND a.user_id = :me",
        # The one furthest along: Listening before To Listen.
        order="(a.status = 'listening') DESC, a.id")), {"k": key, "me": user.id}).first()
    source = None if mine else session.execute(_sql(copy_sql.format(
        extra="",
        order="(a.status = 'rated') DESC, n DESC, a.id")), {"k": key}).first()

    return {
        "subject_key": key,
        "posts": posts,
        "your_copy": None if not mine else {
            "id": mine[0], "status": mine[1], "can_rate": can_rate(mine[3], mine[2], today),
        },
        "source": None if not source else {
            "album_id": source[0], "can_rate": can_rate(source[3], source[2], today),
        },
    }


def _mentions_for(session: Session, rows, viewer_id: int) -> dict[int, list[dict]]:
    """Each post's mentioned users as public_user, minus anyone blocked either
    way with the viewer. One read for the page."""
    ids = {r[0]: load_ids(r[15]) for r in rows}
    users = mentioned_users(session, ids)
    if not users:
        return {}
    hidden = blocked_ids(session, viewer_id)
    return {pid: [users[u] for u in uids if u in users and u not in hidden] for pid, uids in ids.items()}


def _serialize(row, viewer_id: int, scores: dict[int, float], votes: dict[int, int],
               reactions: dict[int, list[dict]], mentions: dict[int, list[dict]]) -> dict:
    (pid, uid, parent_id, body, kind, is_spoiler, created_at, edited_at, deleted_at,
     like_count, dislike_count, reply_count, name, avatar, spoiler_flags, _mention_ids) = row
    removed = deleted_at is not None
    return {
        "id": pid,
        "parent_id": parent_id,
        "kind": kind,
        "body": "" if removed else body,
        "deleted": removed,
        "is_spoiler": bool(is_spoiler) or (spoiler_flags or 0) >= SPOILER_FLAGS_TO_BLUR,
        "created_at": created_at.isoformat() if created_at else None,
        "edited_at": edited_at.isoformat() if edited_at else None,
        "like_count": like_count or 0,
        "dislike_count": dislike_count or 0,
        "my_vote": votes.get(pid, 0),
        "reply_count": reply_count or 0,
        "reactions": [] if removed else reactions.get(pid, []),
        "mentions": [] if removed else mentions.get(pid, []),
        "author": None if uid is None else {
            "id": uid, "name": name or "Unknown", "avatar_url": avatar,
            "score": scores.get(uid),
        },
        "can_delete": uid is not None and uid == viewer_id,
        "can_edit": uid is not None and uid == viewer_id and not removed,
    }


@router.get("/threads/{thread_id}/posts")
def list_posts(
    thread_id: int,
    sort: str = Query("popular", pattern="^(newest|popular|all)$"),
    cursor: str | None = None,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    thread = session.get(Thread, thread_id)
    if not thread:
        raise HTTPException(404, "Thread not found")
    authorize_thread(session, user.id, thread.subject_type, thread.subject_key)

    # Popular is a 7-day window over likes and replies; All time is the same
    # ranking unwindowed, which the denormalised counters answer directly (§6).
    if sort == "newest":
        order = "p.created_at DESC, p.id DESC"
        rank = "0"
    elif sort == "all":
        order = "(p.like_count - p.dislike_count + p.reply_count) DESC, p.created_at DESC, p.id DESC"
        rank = "0"
    else:
        rank = ("(SELECT COALESCE(SUM(pl.value), 0) FROM postlike pl WHERE pl.post_id = p.id"
                "   AND pl.created_at > NOW() - INTERVAL '7 days')"
                " + (SELECT COUNT(*) FROM post r WHERE r.parent_id = p.id"
                "   AND r.created_at > NOW() - INTERVAL '7 days')")
        order = f"{rank} DESC, p.created_at DESC, p.id DESC"

    # Keyset for newest, offset for the two ranked sorts: a rank is not
    # monotonic, so a cursor on it drifts between pages. These are top-of-thread
    # views that are rarely deep-paged, and correctness of page 1 matters more.
    where_extra, params = "", {"t": thread_id, "lim": PAGE_SIZE + 1, "blk_me": user.id}
    offset = 0
    if sort == "newest" and cursor:
        try:
            params["cid"] = int(cursor)
            where_extra = " AND p.id < :cid"
        except ValueError:
            raise HTTPException(400, "bad cursor")
    elif cursor:
        try:
            offset = max(0, int(cursor))
        except ValueError:
            raise HTTPException(400, "bad cursor")
    params["off"] = offset

    rows = session.execute(_sql(f"""
        SELECT p.id, p.user_id, p.parent_id, p.body, p.kind, p.is_spoiler,
               p.created_at, p.edited_at, p.deleted_at, p.like_count, p.dislike_count, p.reply_count,
               u.name, u.avatar_url,
               (SELECT COUNT(*) FROM postreport pr
                 WHERE pr.post_id = p.id AND pr.reason = 'spoiler') AS spoiler_flags,
               p.mention_ids
        FROM post p
        LEFT JOIN pressuser u ON u.id = p.user_id
        WHERE p.thread_id = :t AND p.parent_id IS NULL{where_extra}{BLOCKED_SQL.format(col="p.user_id")}
          -- Hidden once enough distinct people report it, and always hidden
          -- from anyone who reported it themselves (§4.3).
          AND (SELECT COUNT(*) FROM postreport pr WHERE pr.post_id = p.id
                 AND pr.reason <> 'spoiler') < {REPORTS_TO_HIDE}
          AND NOT EXISTS (SELECT 1 FROM postreport pr WHERE pr.post_id = p.id
                            AND pr.user_id = :me AND pr.reason <> 'spoiler')
        ORDER BY p.kind = 'system' DESC, {order}
        LIMIT :lim OFFSET :off
    """), {**params, "me": user.id}).fetchall()

    more = len(rows) > PAGE_SIZE
    rows = rows[:PAGE_SIZE]
    ids = [r[0] for r in rows]
    authors = [r[1] for r in rows if r[1] is not None]
    scores = _author_scores(session, thread, authors)
    votes: dict[int, int] = {}
    if ids:
        votes = {r[0]: r[1] for r in session.execute(_sql(
            "SELECT post_id, value FROM postlike WHERE user_id = :u AND post_id IN :ids"),
            {"u": user.id, "ids": tuple(ids)}).fetchall()}

    reactions = reaction_states(session, ids, user.id)
    mentions = _mentions_for(session, rows, user.id)

    next_cursor = None
    if more:
        next_cursor = str(rows[-1][0]) if sort == "newest" else str(offset + PAGE_SIZE)
    return {
        "thread_id": thread_id,
        "sort": sort,
        # Computed per read rather than stored: the numbers move every time
        # someone rates the record, and a sentence written into a post row is
        # wrong by the next morning. See threads.thread_summary.
        "summary": thread_summary(session, thread),
        "posts": [_serialize(r, user.id, scores, votes, reactions, mentions) for r in rows],
        "next_cursor": next_cursor,
    }


MENTION_SUGGESTIONS = 8


@router.get("/threads/{thread_id}/mentionable")
def mentionable_users(
    thread_id: int,
    q: str = Query("", max_length=20),
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    """The composer's @ typeahead: people who can read this thread (the only ones
    a mention reaches, mentions.py), names starting with `q`, friends first, then
    everyone else. Blocks either way and the caller are left out."""
    thread = session.get(Thread, thread_id)
    if not thread:
        raise HTTPException(404, "Thread not found")
    authorize_thread(session, user.id, thread.subject_type, thread.subject_key)
    # Escape LIKE's wildcards: "_" is a legal username character.
    prefix = q.strip().lower().replace("\\", "").replace("%", "").replace("_", "\\_")
    rows = session.execute(_sql(f"""
        SELECT u.id FROM pressuser u
        WHERE u.id <> :me AND LOWER(u.name) LIKE :p
          -- deps.thread_access for an album, the only subject type, as one set.
          AND EXISTS (SELECT 1 FROM album a WHERE a.user_id = u.id
                        AND a.subject_key = :k AND a.status = 'rated'){BLOCKED_SQL.format(col="u.id")}
        ORDER BY EXISTS (SELECT 1 FROM friendship f WHERE f.status = 'accepted'
                           AND ((f.user_id_a = :me AND f.user_id_b = u.id)
                             OR (f.user_id_b = :me AND f.user_id_a = u.id))) DESC,
                 LOWER(u.name)
        LIMIT :lim
    """), {"me": user.id, "blk_me": user.id, "p": prefix + "%", "k": thread.subject_key,
           "lim": MENTION_SUGGESTIONS}).fetchall()
    ids = [r[0] for r in rows]
    users = {u.id: u for u in session.exec(select(PressUser).where(PressUser.id.in_(ids))).all()} if ids else {}
    return [public_user(users[i]) for i in ids if i in users]


class NewPost(BaseModel):
    subject_type: str
    artist: str | None = None
    album: str | None = None
    track_id: int | None = None
    body: str = PydField(min_length=1, max_length=MAX_POST_LEN)
    is_spoiler: bool = False


@router.post("/threads/posts")
def create_post(
    payload: NewPost,
    background: BackgroundTasks,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    key = _resolve_key(SubjectRef(**payload.model_dump(exclude={"body", "is_spoiler"})))
    authorize_thread(session, user.id, payload.subject_type, key)
    thread = get_or_create_thread(session, payload.subject_type, key)
    body = payload.body.strip()
    mentioned = resolve_mentions(session, body, user.id, thread)
    post = Post(thread_id=thread.id, user_id=user.id, body=body,
                is_spoiler=payload.is_spoiler, mention_ids=dump_ids(mentioned))
    session.add(post)
    thread.post_count = (thread.post_count or 0) + 1
    thread.last_post_at = datetime.utcnow()
    session.add(thread)
    session.commit()
    session.refresh(post)
    notify_mentions(session, background, post, thread, user, mentioned)
    return {"id": post.id, "thread_id": thread.id}


class NewReply(BaseModel):
    body: str = PydField(min_length=1, max_length=MAX_POST_LEN)


@router.post("/posts/{post_id}/replies")
def create_reply(
    post_id: int,
    payload: NewReply,
    background: BackgroundTasks,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    parent = session.get(Post, post_id)
    if not parent or parent.deleted_at:
        raise HTTPException(404, "Post not found")
    if parent.kind == "system":
        raise HTTPException(400, "Cannot reply to a Press'd post")
    thread = session.get(Thread, parent.thread_id)
    authorize_thread(session, user.id, thread.subject_type, thread.subject_key)

    # One level, always: a reply to a reply attaches to the same top-level post.
    # Arbitrary nesting is unreadable at phone width and has no design (§3).
    root_id = parent.parent_id or parent.id
    body = payload.body.strip()
    mentioned = resolve_mentions(session, body, user.id, thread)
    reply = Post(thread_id=thread.id, user_id=user.id, parent_id=root_id,
                 body=body, mention_ids=dump_ids(mentioned))
    session.add(reply)
    root = session.get(Post, root_id)
    root.reply_count = (root.reply_count or 0) + 1
    thread.post_count = (thread.post_count or 0) + 1
    thread.last_post_at = datetime.utcnow()
    session.add_all([root, thread])
    session.commit()
    session.refresh(reply)

    # Someone answered you: the one thing worth interrupting a person for
    # (.claude/rules/threads-reviews-likes.md). Deliberately not "new activity in
    # a thread you read", which is how a music app turns into a notification you
    # swipe away without reading. Likes have their own push (push.notify_like).
    #
    # Tokens are read here, while the session is open; the send runs after the
    # response so a slow call to Google cannot hold up the reply, and a failed
    # one cannot fail it.
    told_by_reply = root.user_id is not None and root.user_id != user.id \
        and not is_blocked(session, root.user_id, user.id)
    if told_by_reply:
        tokens = tokens_for_user(session, root.user_id, "reply")
        if tokens:
            background.add_task(
                send_push, tokens,
                f"{user.name} replied",
                "Tap to see what they said.",
                {
                    "kind": "reply",
                    # What the app needs to open the room, computed here — a
                    # client never derives a subject key.
                    "subject_type": thread.subject_type,
                    "artist": thread.subtitle or "",
                    "album": thread.title,
                    "title": thread.title,
                    "thread_id": thread.id,
                    "post_id": reply.id,
                },
            )
    # The post's author already has the reply push; a mention doesn't add a second.
    notify_mentions(session, background, reply, thread, user, mentioned,
                    skip={root.user_id} if told_by_reply else ())
    return {"id": reply.id, "parent_id": root_id}


@router.get("/posts/{post_id}/replies")
def list_replies(
    post_id: int,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    parent = session.get(Post, post_id)
    if not parent:
        raise HTTPException(404, "Post not found")
    thread = session.get(Thread, parent.thread_id)
    authorize_thread(session, user.id, thread.subject_type, thread.subject_key)
    rows = session.execute(_sql("""
        SELECT p.id, p.user_id, p.parent_id, p.body, p.kind, p.is_spoiler,
               p.created_at, p.edited_at, p.deleted_at, p.like_count, p.dislike_count, p.reply_count,
               u.name, u.avatar_url,
               (SELECT COUNT(*) FROM postreport pr WHERE pr.post_id = p.id
                  AND pr.reason = 'spoiler') AS spoiler_flags,
               p.mention_ids
        FROM post p LEFT JOIN pressuser u ON u.id = p.user_id
        WHERE p.parent_id = :p""" + BLOCKED_SQL.format(col="p.user_id") + """ ORDER BY p.created_at ASC
    """), {"p": post_id, "blk_me": user.id}).fetchall()
    authors = [r[1] for r in rows if r[1] is not None]
    scores = _author_scores(session, thread, authors)
    votes: dict[int, int] = {}
    if rows:
        votes = {r[0]: r[1] for r in session.execute(_sql(
            "SELECT post_id, value FROM postlike WHERE user_id = :u AND post_id IN :ids"),
            {"u": user.id, "ids": tuple(r[0] for r in rows)}).fetchall()}
    reactions = reaction_states(session, [r[0] for r in rows], user.id)
    mentions = _mentions_for(session, rows, user.id)
    return [_serialize(r, user.id, scores, votes, reactions, mentions) for r in rows]


@router.get("/posts/{post_id}/rating")
def post_author_rating(
    post_id: int,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    """The full rating behind a post: its author's score, four factors, every
    song score in track order and the written review, for this record only.

    This is the one place a user sees another's per-song scores without being
    their friend, so it is scoped as narrowly as the ask. It hangs off a post,
    not a user id: only someone who has spoken in the room can be looked up,
    and only for the record the room is about — never their library. The reader
    passes the same `thread_access` gate as reading the post itself, so they
    have finished the record too and nothing here is a spoiler. The author's
    album score is already on every post; this is the working behind it.
    """
    post = session.get(Post, post_id)
    if not post or post.deleted_at or post.user_id is None:
        raise HTTPException(404, "Post not found")
    thread = session.get(Thread, post.thread_id)
    if not thread or thread.subject_type != "album":
        raise HTTPException(404, "Post not found")
    authorize_thread(session, user.id, thread.subject_type, thread.subject_key)

    author = session.get(PressUser, post.user_id)
    album = session.exec(
        select(Album).where(
            Album.user_id == post.user_id,
            Album.subject_key == thread.subject_key,
            Album.status == "rated",
        ).order_by(Album.id)
    ).first()
    if not author or not album:
        raise HTTPException(404, "No rating to show")

    songs = session.exec(
        select(Song).where(Song.album_id == album.id).order_by(Song.track_number, Song.id)
    ).all()
    return {
        "author": public_user(author),
        "album_name": album.album_name,
        "artist": album.artist,
        "album_art_url": album.album_art_url,
        "score": album.score,
        "theme": album.theme,
        "replay_value": album.replay_value,
        "production": album.production,
        "distinctness": album.distinctness,
        "review": album.review,
        "date_rated": album.date_rated.isoformat() if album.date_rated else None,
        "top_song_id": album.top_song_id,
        "songs": [
            {"id": s.id, "title": s.title, "track_number": s.track_number, "score": s.score}
            for s in songs
        ],
    }


class EditPost(BaseModel):
    body: str = PydField(min_length=1, max_length=MAX_POST_LEN)


@router.patch("/posts/{post_id}")
def edit_post(
    post_id: int,
    payload: EditPost,
    background: BackgroundTasks,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    post = session.get(Post, post_id)
    if not post or post.deleted_at:
        raise HTTPException(404, "Post not found")
    if post.user_id != user.id:
        raise HTTPException(403, "Not your post")
    thread = session.get(Thread, post.thread_id)
    before = load_ids(post.mention_ids)
    post.body = payload.body.strip()
    mentioned = resolve_mentions(session, post.body, user.id, thread)
    post.mention_ids = dump_ids(mentioned)
    post.edited_at = datetime.utcnow()
    session.add(post)
    session.commit()
    # Only people this edit newly names: nobody is pushed twice for one post.
    notify_mentions(session, background, post, thread, user, mentioned, skip=set(before))
    return {"ok": True}


@router.delete("/posts/{post_id}")
def delete_post(
    post_id: int,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    """Soft, because a removed parent still has to anchor its replies (§3).
    Both apps offer it on your own posts and replies (November 2026).

    A reply comes off its parent's count. A review post is the mirror of the
    review on your copy of the record (threads.sync_review_post), so deleting it
    clears that review too — otherwise the album page and the feeds would keep
    showing words the thread says are gone, and the next save would bring the
    post back."""
    post = session.get(Post, post_id)
    if not post:
        raise HTTPException(404, "Post not found")
    if post.user_id != user.id:
        raise HTTPException(403, "Not your post")
    if post.deleted_at:
        return {"ok": True}
    post.deleted_at = datetime.utcnow()
    session.add(post)
    if post.parent_id:
        root = session.get(Post, post.parent_id)
        if root:
            root.reply_count = max(0, (root.reply_count or 1) - 1)
            session.add(root)
    if post.kind == "review":
        thread = session.get(Thread, post.thread_id)
        if thread and thread.subject_type == "album":
            for copy in session.exec(
                select(Album).where(Album.user_id == user.id, Album.subject_key == thread.subject_key)
            ).all():
                if copy.review:
                    copy.review = None
                    session.add(copy)
    session.commit()
    _recount(session, post.thread_id)
    return {"ok": True}


class Vote(BaseModel):
    value: int = PydField(ge=-1, le=1)   # 1 up, -1 down, 0 clears


@router.post("/posts/{post_id}/vote")
def vote_post(
    post_id: int,
    payload: Vote,
    background: BackgroundTasks,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    """Up, down, or neither. Voting the same way twice clears the vote, which is
    what tapping a pressed button should do.

    One row per (user, post) with a direction, so changing your mind is an
    update and the unique constraint keeps you from being both for and against.
    The two counters are recomputed from the rows rather than nudged — a vote
    can be added, flipped or removed, and three separate increments would have
    to agree forever.
    """
    post = session.get(Post, post_id)
    if not post or post.deleted_at:
        raise HTTPException(404, "Post not found")
    if post.kind == "system":
        raise HTTPException(400, "Cannot vote on a Press'd post")
    thread = session.get(Thread, post.thread_id)
    authorize_thread(session, user.id, thread.subject_type, thread.subject_key)

    current = session.execute(_sql(
        "SELECT value FROM postlike WHERE user_id = :u AND post_id = :p"),
        {"u": user.id, "p": post_id}).scalar()
    want = payload.value
    if want == 0 or want == current:
        session.execute(_sql("DELETE FROM postlike WHERE user_id = :u AND post_id = :p"),
                        {"u": user.id, "p": post_id})
        want = 0
    elif current is None:
        session.add(PostLike(user_id=user.id, post_id=post_id, value=want))
    else:
        session.execute(_sql(
            "UPDATE postlike SET value = :v, created_at = NOW()"
            " WHERE user_id = :u AND post_id = :p"),
            {"v": want, "u": user.id, "p": post_id})
    session.commit()

    up, down = session.execute(_sql(
        "SELECT COUNT(*) FILTER (WHERE value = 1), COUNT(*) FILTER (WHERE value = -1)"
        " FROM postlike WHERE post_id = :p"), {"p": post_id}).first()
    post.like_count, post.dislike_count = up or 0, down or 0
    session.add(post)
    session.commit()
    if want == 1:
        notify_like(session, background, post_id, user)
    return {"my_vote": want, "like_count": post.like_count, "dislike_count": post.dislike_count}


class React(BaseModel):
    emoji: str = PydField(max_length=16)


@router.post("/posts/{post_id}/react")
def react_to_post(
    post_id: int,
    payload: React,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    """Give an emoji, or take it back if you'd given it. Returns the post's
    reactions as every post payload carries them.

    A review is reacted to from the feeds too, so it skips the thread gate as
    the feed's like does: you were shown the review, you didn't walk into the
    room. A reply is only ever seen inside the room, so it keeps the gate.
    """
    if not is_emoji(payload.emoji):
        raise HTTPException(400, "Not a reaction")
    post = session.get(Post, post_id)
    if not post or post.deleted_at:
        raise HTTPException(404, "Post not found")
    if post.kind == "system":
        raise HTTPException(400, "Cannot react to a Press'd post")
    if post.user_id is not None and is_blocked(session, post.user_id, user.id):
        raise HTTPException(404, "Post not found")
    if post.kind != "review":
        thread = session.get(Thread, post.thread_id)
        authorize_thread(session, user.id, thread.subject_type, thread.subject_key)

    gone = session.execute(_sql(
        "DELETE FROM postreaction WHERE user_id = :u AND post_id = :p AND emoji = :e RETURNING id"),
        {"u": user.id, "p": post_id, "e": payload.emoji}).first()
    if not gone:
        session.add(PostReaction(user_id=user.id, post_id=post_id, emoji=payload.emoji))
    session.commit()
    return {"reactions": reaction_states(session, [post_id], user.id).get(post_id, [])}


class Report(BaseModel):
    reason: str = PydField(pattern="^(abuse|off_subject|spoiler)$")


@router.post("/posts/{post_id}/report")
def report_post(
    post_id: int,
    payload: Report,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    """Reporting hides the post from the reporter at once; enough distinct
    reporters hide it from everyone pending review. Unique per (user, post), so
    repeated taps cannot manufacture the count (§4.3).

    There is no admin console yet — resolving one means running SQL by hand.
    Acceptable at this size, a liability at scale, and noted as such in the plan.
    """
    post = session.get(Post, post_id)
    if not post or post.deleted_at:
        raise HTTPException(404, "Post not found")
    if post.user_id == user.id:
        raise HTTPException(400, "Cannot report your own post")
    existing = session.execute(_sql(
        "SELECT 1 FROM postreport WHERE user_id = :u AND post_id = :p"),
        {"u": user.id, "p": post_id}).first()
    if not existing:
        session.add(PostReport(post_id=post_id, user_id=user.id, reason=payload.reason))
        session.commit()
    return {"ok": True}


@router.post("/posts/{post_id}/spoiler")
def flag_spoiler(
    post_id: int,
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    """A spoiler flag is a report with reason='spoiler': same one-per-person
    constraint, different threshold, and it blurs rather than hides. An author
    can mark their own, which is the one case a self-report makes sense."""
    post = session.get(Post, post_id)
    if not post or post.deleted_at:
        raise HTTPException(404, "Post not found")
    if post.user_id == user.id:
        post.is_spoiler = True
        session.add(post)
        session.commit()
        return {"ok": True, "blurred": True}
    existing = session.execute(_sql(
        "SELECT 1 FROM postreport WHERE user_id = :u AND post_id = :p"),
        {"u": user.id, "p": post_id}).first()
    if not existing:
        session.add(PostReport(post_id=post_id, user_id=user.id, reason="spoiler"))
        session.commit()
    flags = session.execute(_sql(
        "SELECT COUNT(*) FROM postreport WHERE post_id = :p AND reason = 'spoiler'"),
        {"p": post_id}).scalar()
    return {"ok": True, "blurred": flags >= SPOILER_FLAGS_TO_BLUR}


@router.get("/discussions/feed")
def discussion_feed(
    cursor: str | None = None,
    limit: int = Query(25, ge=1, le=50),
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
):
    """Everything worth knowing about from the threads: what the people you
    follow have written, and anything anyone wrote back to you.

    Two different reasons for a row to be here, deliberately in one feed. A
    friend's post is something you might want to read; a reply to your own post
    is something addressed to you, and burying that behind a separate screen is
    how people stop answering each other.

    The two halves have different scopes on purpose. Friends' posts are
    friends-scoped — note the asymmetry, because it will be misread otherwise:
    the *threads* are userbase-wide, so this is a lens on public writing rather
    than a privacy boundary. Replies to you are **not** friend-filtered: a
    stranger who has rated the record can answer your review, and hiding that
    would leave you looking like you ignored them.

    Deleted and system posts are left out — one has nothing to read, the other
    was written by the app rather than by a person.
    """
    friend_ids = [r[0] for r in session.execute(_sql("""
        SELECT CASE WHEN user_id_a = :me THEN user_id_b ELSE user_id_a END
        FROM friendship
        WHERE status = 'accepted' AND (user_id_a = :me OR user_id_b = :me)
    """), {"me": user.id}).fetchall()]

    params: dict = {"me": user.id, "lim": limit + 1, "blk_me": user.id}
    # An empty IN () is a syntax error, so the friends branch drops out entirely
    # for someone with no friends rather than being handed an empty tuple.
    friends_clause = ""
    if friend_ids:
        friends_clause = "p.user_id IN :ids OR "
        params["ids"] = tuple(friend_ids)

    where_extra = ""
    if cursor:
        try:
            params["cid"] = int(cursor)
            where_extra = " AND p.id < :cid"
        except ValueError:
            raise HTTPException(400, "bad cursor")

    rows = session.execute(_sql(f"""
        SELECT p.id, p.user_id, p.parent_id, p.kind, p.body, p.is_spoiler,
               p.created_at, p.like_count, p.dislike_count, p.reply_count,
               u.name, u.avatar_url,
               t.id, t.subject_type, t.subject_key, t.title, t.subtitle, t.art_url,
               (parent.user_id = :me) AS to_me
        FROM post p
        JOIN thread t ON t.id = p.thread_id
        JOIN pressuser u ON u.id = p.user_id
        LEFT JOIN post parent ON parent.id = p.parent_id
        WHERE p.deleted_at IS NULL AND p.kind <> 'system' AND p.user_id <> :me
          AND ({friends_clause}parent.user_id = :me){BLOCKED_SQL.format(col="p.user_id")}
          {where_extra}
        ORDER BY p.id DESC
        LIMIT :lim
    """), params).fetchall()

    more = len(rows) > limit
    rows = rows[:limit]
    if not rows:
        return {"posts": [], "next_cursor": None}

    # Each author's current score for the post's subject, every thread in one
    # query: _author_scores's rule, matched on the subject key the main query
    # already carries. It was two round trips a thread — the thread, then its
    # scores — and at ~0.12s a trip a page of 23 threads took over six seconds.
    score_rows = session.execute(_sql(
        "SELECT user_id, subject_key, score FROM album"
        " WHERE status = 'rated' AND score IS NOT NULL"
        "   AND subject_key IN :keys AND user_id IN :ids"),
        {"keys": tuple({r[14] for r in rows}), "ids": tuple({r[1] for r in rows})}).fetchall()
    by_subject = {(r[1], r[0]): round(float(r[2]), 2) for r in score_rows}
    scores: dict[tuple[int, int], float] = {
        (r[12], r[1]): by_subject[(r[14], r[1])] for r in rows if (r[14], r[1]) in by_subject
    }

    return {
        "posts": [{
            "id": r[0],
            "is_reply": r[2] is not None,
            "to_me": bool(r[18]),
            "kind": r[3],
            "body": r[4],
            "is_spoiler": bool(r[5]),
            "created_at": r[6].isoformat() if r[6] else None,
            "like_count": r[7] or 0,
            "dislike_count": r[8] or 0,
            "reply_count": r[9] or 0,
            "author": {"id": r[1], "name": r[10] or "Unknown", "avatar_url": r[11],
                       "score": scores.get((r[12], r[1]))},
            "thread": {"id": r[12], "subject_type": r[13], "subject_key": r[14],
                       "title": r[15], "subtitle": r[16], "art_url": r[17]},
        } for r in rows],
        "next_cursor": str(rows[-1][0]) if more else None,
    }
