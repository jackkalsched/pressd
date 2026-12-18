"""push.notify_like: who is told, with no database (fakes for the session and lookups)."""
from types import SimpleNamespace as NS

import backend.blocks
from backend import push
from backend.models import Post, Thread


class FakeSession:
    def __init__(self, post, thread):
        self.rows = {Post: post, Thread: thread}

    def get(self, model, _id):
        return self.rows[model]


class FakeBackground:
    def __init__(self):
        self.calls = []

    def add_task(self, fn, *args):
        self.calls.append(args)


def run(monkeypatch, post, liker_id=2, blocked=False, tokens=("t",)):
    monkeypatch.setattr(backend.blocks, "is_blocked", lambda s, a, b: blocked)
    monkeypatch.setattr(push, "tokens_for_user", lambda s, u, k: list(tokens))
    thread = NS(id=9, title="Blonde", subtitle="Frank Ocean", subject_type="album")
    bg = FakeBackground()
    push.notify_like(FakeSession(post, thread), bg, 5, NS(id=liker_id, name="jack"))
    return bg.calls


def post(**kw):
    base = dict(id=5, user_id=1, thread_id=9, parent_id=None, kind="user", deleted_at=None)
    return NS(**{**base, **kw})


def test_tells_the_author(monkeypatch):
    [(tokens, title, body, data)] = run(monkeypatch, post())
    assert title == "jack liked your post" and data["kind"] == "like" and data["album"] == "Blonde"


def test_names_a_reply_and_a_review(monkeypatch):
    assert run(monkeypatch, post(parent_id=3))[0][1] == "jack liked your reply"
    assert run(monkeypatch, post(kind="review"))[0][1] == "jack liked your review"


def test_skips_own_deleted_blocked_and_switched_off(monkeypatch):
    assert run(monkeypatch, post(), liker_id=1) == []
    assert run(monkeypatch, post(deleted_at="x")) == []
    assert run(monkeypatch, post(user_id=None)) == []
    assert run(monkeypatch, post(), blocked=True) == []
    assert run(monkeypatch, post(), tokens=()) == []
