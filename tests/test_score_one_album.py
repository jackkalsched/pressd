"""scoring.score_one_album: a finished rating's score from the cached averages,
the same formula the library rescore applies, without reading the library."""
from types import SimpleNamespace

from backend import scoring

STATS = {k: (5.0, 2.0) for k in scoring.FACTOR_KEYS}


def _album(scores, factors=(7, 6, 8, 5)):
    theme, replay, production, distinctness = factors
    return SimpleNamespace(
        songs=[SimpleNamespace(score=s) for s in scores],
        theme=theme, replay_value=replay, production=production, distinctness=distinctness,
        score=None,
    )


def _user():
    return SimpleNamespace(id=7)


def test_matches_compute_album_score(monkeypatch):
    monkeypatch.setattr(scoring, "cached_user_stats", lambda session, uid: STATS)
    monkeypatch.setattr(scoring, "get_user_weights", lambda user: scoring.WEIGHTS)
    album = _album([8.0, 7.0, 9.0, 6.0, 7.5, 8.5, 7.0])
    got = scoring.score_one_album(None, album, _user())
    want = scoring.compute_album_score([7.571428571428571], 7, 6, 8, 5, STATS, scoring.WEIGHTS)
    assert got == want == album.score


def test_ep_without_factors_is_its_song_mean(monkeypatch):
    monkeypatch.setattr(scoring, "cached_user_stats", lambda *a: STATS)
    album = _album([8.0, 7.0, 6.0], factors=(None, None, None, None))
    assert scoring.score_one_album(None, album, _user()) == 7.0


def test_full_album_missing_factors_keeps_its_score(monkeypatch):
    monkeypatch.setattr(scoring, "cached_user_stats", lambda *a: STATS)
    album = _album([8.0] * 10, factors=(7, None, 8, 5))
    album.score = 6.5
    assert scoring.score_one_album(None, album, _user()) == 6.5


def test_user_stats_are_cached_between_ratings(monkeypatch):
    calls = []
    monkeypatch.setattr(scoring, "_USER_STATS", {})
    monkeypatch.setattr(scoring, "cached_prior", lambda session: STATS)
    monkeypatch.setattr(scoring, "get_factor_stats", lambda session, user_id, prior: calls.append(user_id) or STATS)
    assert scoring.cached_user_stats(None, 3) is STATS
    assert scoring.cached_user_stats(None, 3) is STATS
    assert calls == [3]
