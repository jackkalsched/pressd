"""Authentication dependencies: JWT issuance + server-side identity verification.

Every request that touches user-owned data must depend on `current_user`, which
derives the caller's identity from a signed token — never from a client-supplied
`user_id`. Read endpoints that support viewing a friend's data should call
`authorize_view` to confirm the caller is the target user or one of their friends.
"""
import os
from datetime import datetime, timedelta, timezone

import jwt
from fastapi import Depends, Header, HTTPException, Query
from sqlmodel import Session, select

from .database import get_session
from .models import PressUser, Friendship

JWT_SECRET = os.getenv("JWT_SECRET", "dev-insecure-secret-change-me")
JWT_ALGO = "HS256"
# Web sessions default to a week; set TOKEN_TTL_DAYS higher on Render once the
# mobile app ships so people aren't re-logging in on their phone every few days.
TOKEN_TTL_DAYS = int(os.getenv("TOKEN_TTL_DAYS", "7"))


# Who may drive the maintenance routes in routers/util.py: comma-separated user
# ids. Unset means nobody, so a missing variable closes them rather than opens them.
ADMIN_USER_IDS = {int(x) for x in os.getenv("ADMIN_USER_IDS", "").split(",") if x.strip().isdigit()}


def create_access_token(user_id: int) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "iat": now,
        "exp": now + timedelta(days=TOKEN_TTL_DAYS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGO)


def public_user(user: PressUser) -> dict:
    """Everything one user may see about another: who they are, never how they
    sign in. Email, provider subject ids, factor weights and first-run state stay
    on the row. Any endpoint listing people returns this rather than the row
    itself, because serialising a PressUser hands every column to the caller."""
    return {"id": user.id, "name": user.name, "avatar_url": user.avatar_url, "bio": user.bio}


def own_user(user: PressUser) -> dict:
    """The signed-in user's view of themselves: public fields plus the state
    only they need."""
    return {
        **public_user(user),
        "tutorial_seen": user.tutorial_seen_at is not None,
        "username_chosen": user.username_chosen_at is not None,
        # The release whose "What's new" was dismissed; null owes the current one.
        "whats_new_seen": user.whats_new_seen,
        # Owed until the prompt was answered or a number was added some other
        # way (Settings), so nobody is asked for a number they already gave.
        "phone_prompt_done": user.phone_prompt is not None or user.phone_hash is not None,
        "phone_last4": user.phone_last4 if user.phone_hash else None,
    }


def auth_response(user: PressUser) -> dict:
    """Standard login payload: a session token plus the caller's own fields."""
    return {"token": create_access_token(user.id), "user": own_user(user)}


def current_user(
    authorization: str | None = Header(default=None),
    session: Session = Depends(get_session),
) -> PressUser:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Not authenticated")
    token = authorization.split(" ", 1)[1].strip()
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGO])
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    sub = payload.get("sub")
    user = session.get(PressUser, int(sub)) if sub is not None else None
    if not user:
        raise HTTPException(status_code=401, detail="User not found")
    return user


def optional_user(
    authorization: str | None = Header(default=None),
    session: Session = Depends(get_session),
) -> PressUser | None:
    """Like current_user but returns None instead of 401 when no valid token."""
    if not authorization or not authorization.lower().startswith("bearer "):
        return None
    try:
        payload = jwt.decode(
            authorization.split(" ", 1)[1].strip(), JWT_SECRET, algorithms=[JWT_ALGO]
        )
    except jwt.PyJWTError:
        return None
    sub = payload.get("sub")
    return session.get(PressUser, int(sub)) if sub is not None else None


def are_friends(session: Session, a: int, b: int) -> bool:
    if a == b:
        return True
    lo, hi = min(a, b), max(a, b)
    # Pending requests grant no access — only accepted friendships count
    return session.exec(
        select(Friendship).where(
            Friendship.user_id_a == lo,
            Friendship.user_id_b == hi,
            Friendship.status == "accepted",
        )
    ).first() is not None


def authorize_view(viewer: PressUser, target_user_id: int, session: Session) -> None:
    """Allow reading `target_user_id`'s library, ratings and stats.

    Any signed-in user may, as of October 2026: profiles are public, the way a
    Letterboxd profile is. Until then this required an accepted friendship, so
    a reviewer's name in For You or a discussion led to "This profile isn't
    available" for everyone who hadn't friended them yet — most people, with
    new users joining. What stays friends-only goes through `authorize_friend`
    instead, and a note a friend attached to a recommendation is blanked for
    anyone but its recipient (`routers/albums.py`, `_for_viewer`)."""
    if target_user_id != viewer.id and session.get(PressUser, target_user_id) is None:
        raise HTTPException(status_code=404, detail="User not found")


def authorize_friend(viewer: PressUser, target_user_id: int, session: Session) -> None:
    """Allow only the user themselves or an accepted friend. For what is a
    conversation between friends rather than a profile — comments on an album
    copy — and for the uncached Claude analysis (§10 P10), which public access
    would turn into anyone's to spend."""
    if target_user_id != viewer.id and not are_friends(session, viewer.id, target_user_id):
        raise HTTPException(status_code=403, detail="Not authorized to view this user's data")


def viewable_user_id(
    user_id: int | None = Query(default=None),
    user: PressUser = Depends(current_user),
    session: Session = Depends(get_session),
) -> int:
    """Resolve the target user for a read endpoint: the caller by default, or
    any user named by `?user_id=` (see `authorize_view`)."""
    target = user_id if user_id is not None else user.id
    authorize_view(user, target, session)
    return target


# ── Discussion access (.claude/rules/threads-reviews-likes.md) ─────────────────────────────
# A thread is a room of people who have actually heard the thing. Reading and
# posting carry the same requirement, deliberately: a thread on a record the
# viewer is halfway through is the most spoiler-prone surface in the app, and
# the whole point of the gate is that walking in means you have finished.
#
# One function, asked by every thread endpoint. Inlining the condition is how
# `isEP` ended up duplicated across the rating screens, and a gate that
# disagrees with itself is a privacy bug rather than a cosmetic one.

def thread_access(
    session: Session, user_id: int, subject_type: str, subject_key: str
) -> tuple[bool, str | None]:
    """(allowed, reason_when_locked) for one user against one subject.

    Non-raising, because the resolve endpoint has to describe a locked thread
    to draw the lock rather than 403 at it. `authorize_thread` is the raising
    form every other endpoint uses.
    """
    from sqlalchemy import text as _sql

    if subject_type == "album":
        hit = session.execute(_sql(
            "SELECT 1 FROM album WHERE user_id = :u AND subject_key = :k"
            " AND status = 'rated' LIMIT 1"), {"u": user_id, "k": subject_key}).first()
        return (True, None) if hit else (False, "rate_album")

    return (False, "unknown_subject")


def authorize_thread(
    session: Session, user_id: int, subject_type: str, subject_key: str
) -> None:
    """403 unless the caller has earned this room. The client's lock UI is a
    courtesy; this is the thing that actually holds."""
    allowed, reason = thread_access(session, user_id, subject_type, subject_key)
    if not allowed:
        raise HTTPException(status_code=403, detail=f"Thread locked: {reason}")


def admin_user(user: PressUser = Depends(current_user)) -> PressUser:
    """The caller, when they are listed in ADMIN_USER_IDS; 403 for anyone else."""
    if user.id not in ADMIN_USER_IDS:
        raise HTTPException(403, "Not allowed")
    return user
