"""mentions.py: parsing, who a mention reaches, and who is pushed. No database."""
from types import SimpleNamespace as NS

import backend.blocks
import backend.deps
from backend import mentions, push

THREAD = NS(id=9, title="Blonde", subtitle="Frank Ocean", subject_type="album", subject_key="k")


def test_parse():
    assert mentions.parse_mentions("hey @Jack and @sam_1, also @jack again") == ["jack", "sam_1"]
    assert mentions.parse_mentions("thanks @jack.") == ["jack"]
    assert mentions.parse_mentions("mail me@example.com") == []
    assert mentions.parse_mentions("@ab is too short, @@x too") == []
    assert mentions.parse_mentions("no mentions") == []


def resolve(monkeypatch, body, users, readers, blocked=(), author=1):
    monkeypatch.setattr(mentions, "_users_named", lambda s, names: {n: users[n] for n in names if n in users})
    monkeypatch.setattr(backend.blocks, "is_blocked", lambda s, a, b: b in blocked)
    monkeypatch.setattr(backend.deps, "thread_access", lambda s, u, t, k: (u in readers, None))
    return mentions.resolve_mentions(None, body, author, THREAD)


def test_only_readers_not_self_not_blocked(monkeypatch):
    users = {"me": 1, "amy": 2, "bob": 3, "cat": 4, "dan": 5}
    got = resolve(monkeypatch, "@me @amy @bob @cat @dan @ghost", users, readers={1, 2, 3, 5}, blocked={5})
    assert got == [2, 3]  # me is the author, cat hasn't rated, dan is blocked, ghost doesn't exist


def test_caps_at_five_in_text_order(monkeypatch):
    users = {f"user{i}": 10 + i for i in range(8)}
    body = " ".join(f"@user{i}" for i in range(8))
    assert resolve(monkeypatch, body, users, readers=set(users.values())) == [10, 11, 12, 13, 14]


class FakeBackground:
    def __init__(self):
        self.calls = []

    def add_task(self, fn, *args):
        self.calls.append(args)


def test_notify_skips_and_switches_off(monkeypatch):
    monkeypatch.setattr(push, "tokens_for_user", lambda s, u, k: [] if u == 4 else [f"t{u}"])
    bg = FakeBackground()
    mentions.notify_mentions(None, bg, NS(id=7), THREAD, NS(name="jack"), [2, 3, 4], skip={3})
    [(tokens, title, body, data)] = bg.calls
    assert tokens == ["t2"] and title == "jack mentioned you"
    assert data["kind"] == "mention" and data["post_id"] == 7 and data["album"] == "Blonde"
    assert "Tap to see it" in body


def test_ids_round_trip():
    assert mentions.load_ids(mentions.dump_ids([2, 3])) == [2, 3]
    assert mentions.dump_ids([]) is None and mentions.load_ids(None) == [] and mentions.load_ids("junk") == []


def test_mention_is_a_push_kind():
    assert push.NOTIFY_KINDS["mention"] == "notify_mentions"
