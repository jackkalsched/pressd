"""scoring.write_scores: a library's changed scores go back in one statement,
not one round trip per album, and nothing is sent when nothing moved."""
from backend import scoring


class _Recorder:
    def __init__(self):
        self.calls = []

    def execute(self, stmt, params=None):
        self.calls.append((str(stmt), params))


def test_nothing_changed_sends_nothing():
    s = _Recorder()
    scoring.write_scores(s, [])
    assert s.calls == []


def test_one_statement_for_a_library():
    s = _Recorder()
    changed = [{"id": 100 + i, "score": 5 + i / 100} for i in range(500)]
    scoring.write_scores(s, changed)
    assert len(s.calls) == 1
    sql, params = s.calls[0]
    assert sql.startswith("UPDATE album SET score = v.score FROM (VALUES ")
    assert "WHERE album.id = v.id" in sql
    assert params["i0"] == 100 and params["s0"] == 5.0
    assert params["i499"] == 599 and params["s499"] == 5 + 499 / 100
    # Every row bound, never interpolated into the SQL.
    assert "5.0" not in sql and "599" not in sql


def test_chunks_past_the_limit(monkeypatch):
    monkeypatch.setattr(scoring, "_SCORE_WRITE_CHUNK", 3)
    s = _Recorder()
    scoring.write_scores(s, [{"id": i, "score": 1.0} for i in range(7)])
    assert len(s.calls) == 3
    assert [len(p) // 2 for _, p in s.calls] == [3, 3, 1]
