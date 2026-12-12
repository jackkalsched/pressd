"""The Listening shelf's rated/total, sent on GET /albums/ (albums._song_progress)."""
from types import SimpleNamespace

from backend.routers import albums


class _Session:
    def __init__(self, rows):
        self.rows = rows

    def exec(self, _q):
        return SimpleNamespace(all=lambda: self.rows)


def _album(id, status):
    return SimpleNamespace(id=id, status=status, user_id=7)


def test_counts_scored_songs_and_carryover_only_on_own_listening(monkeypatch):
    monkeypatch.setattr(albums, "carryover_for_album", lambda s, aid, uid: {1: {}, 2: {}})
    shelf = [_album(1, "listening"), _album(2, "rated"), _album(3, "listening")]
    rows = [(1, 3, 12), (2, 10, 10), (3, 5, 5)]

    own = albums._song_progress(_Session(rows), shelf, own=True)
    assert own[1] == {"songs_rated": 5, "songs_total": 12}  # 3 saved + 2 carried
    assert own[2] == {"songs_rated": 10, "songs_total": 10}  # not listening: no carryover
    assert own[3] == {"songs_rated": 5, "songs_total": 5}    # finished: carryover skipped

    theirs = albums._song_progress(_Session(rows), shelf, own=False)
    assert theirs[1] == {"songs_rated": 3, "songs_total": 12}


def test_empty_list_runs_no_query():
    assert albums._song_progress(None, [], own=True) == {}
