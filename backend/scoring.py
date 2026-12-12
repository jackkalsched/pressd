import statistics as _statistics
import threading as _threading
import time as _time

WEIGHTS = {
    "song":         1.00,
    "theme":        0.25,
    "replay_value": 0.15,
    "production":   0.15,
    "distinctness": 0.05,
}

# The four external factors share a fixed 60-point budget (each ≥ 5). A user's
# allocation is stored on PressUser and converted to weights here (weight =
# points / 100). Defaults mirror the historical global WEIGHTS above.
FACTOR_KEYS = ("theme", "replay_value", "production", "distinctness")
DEFAULT_FACTOR_POINTS = {"theme": 25, "replay_value": 15, "production": 15, "distinctness": 5}
TOTAL_FACTOR_POINTS = 60
MIN_FACTOR_POINTS = 5
# Maps a factor key to its PressUser column
_POINT_COLS = {
    "theme":        "theme_pts",
    "replay_value": "replay_pts",
    "production":   "production_pts",
    "distinctness": "distinctness_pts",
}


# Predictions are withheld until a user has rated this many albums. It sat at 50
# once, which meant one user in twenty ever got a prediction; then at 1, which
# produced predictions for anyone who had rated anything at all. The components
# that need a large personal library degrade rather than fail either way — the
# song model falls back to a pooled prior calibrated to the user
# (song_score_model.fit_for_user), and theme/distinctness to the global consensus
# mapped onto their scale (theme_predictor.personalize).
#
# The catch is what that fallback is made of. At one or two ratings the blend is
# almost entirely pooled, and the pool is one person's taste while the userbase
# is this small — so the prediction reads as a stranger's opinion wearing the
# user's name. Ten ratings is where enough of their own signal survives the
# blend to be worth showing.
#
# Enforced where predictions are made (worker/nightly_predict.py, the import-time
# queue in routers/albums.py) and again where they are served (/discover/picks,
# album reads), because rows written before the gate existed are still stored.
# Restated as MIN_RATED_ALBUMS in shared/src/types.ts, which both For You
# screens count down to, and quoted by both first-run tutorials — change all.
MIN_RATED_ALBUMS = 10

PREDICTION_FIELDS = (
    "predicted_score", "predicted_song_mean", "predicted_theme",
    "predicted_theme_reasoning", "predicted_distinctness", "predicted_replay",
)


def predictions_unlocked(session, user_id: int) -> bool:
    """Whether this user has rated enough albums to be shown predictions."""
    from sqlalchemy import func
    from sqlmodel import select
    from .models import Album
    rated = session.exec(
        select(func.count()).select_from(Album)
        .where(Album.user_id == user_id, Album.status == "rated")
    ).one()
    return rated >= MIN_RATED_ALBUMS


def get_user_points(user) -> dict:
    """A user's factor point allocation, falling back to defaults for any unset column."""
    return {
        key: (getattr(user, col) if getattr(user, col, None) is not None else DEFAULT_FACTOR_POINTS[key])
        for key, col in _POINT_COLS.items()
    }


def weights_from_points(points: dict) -> dict:
    """Convert a factor point allocation to a scoring weights dict (weight = points / 100)."""
    return {"song": 1.00, **{key: points.get(key, DEFAULT_FACTOR_POINTS[key]) / 100 for key in FACTOR_KEYS}}


def get_user_weights(user) -> dict:
    """Scoring weights for a PressUser, derived from their factor points."""
    return weights_from_points(get_user_points(user))


BANG_THRESHOLD = 8.0
SKIP_THRESHOLD = 6.5

# Albums this short are EPs: the rating flow skips the four factor ratings,
# and the album score is just the song mean (mirrors isEP in RatingScreen.tsx)
EP_MAX_TRACKS = 6

# Releases this short are singles. They still score, still count toward artist
# stats and a user's own library — they're just kept off the userbase-wide
# charts and trending lists, where a one-track release rated 10 outranks every
# real album on a single person's say-so.
SINGLE_MAX_TRACKS = 2


def tied_top_songs(songs: list) -> list:
    """Every song sharing the album's highest score, best-known order preserved.
    One entry means no tie; two or more is the case worth asking the user about.
    Scores are stored to two decimals, so an exact match is the right test."""
    scored = [s for s in songs if s.score is not None]
    if not scored:
        return []
    best = max(s.score for s in scored)
    return [s for s in scored if s.score == best]


def pick_top_song(album, songs: list):
    """The album's best track. Honours the user's tie-break when they made one,
    otherwise the highest score — the behaviour everything had before.

    The stored pick is validated against the songs passed in rather than
    trusted: a track can be removed by a re-import long after the tie was
    broken, and a dangling id should quietly fall back, not blank the field."""
    scored = [s for s in songs if s.score is not None]
    if not scored:
        return None
    chosen = getattr(album, "top_song_id", None)
    if chosen is not None:
        for s in scored:
            if s.id == chosen:
                return s
    return max(scored, key=lambda s: s.score)


def top_bottom_songs(album, songs: list):
    """(favourite, least favourite) of one rating, as the review previews show
    them: the top song as `pick_top_song` picks it, and the lowest score, only
    when there are two scored songs to tell apart. Shared by For You's reviews
    and the people sheet after a rating, so both draw the same pair."""
    scored = [s for s in songs if s.score is not None]
    top = pick_top_song(album, scored)
    bottom = min(scored, key=lambda s: s.score) if len(scored) >= 2 else None
    return top, bottom


def is_single_release(album_name: str | None, track_count: int | None) -> bool:
    """Whether a release is a single rather than a record. Track count is the
    reliable signal; the "- Single" suffix is an iTunes naming convention that
    only some copies carry, so it's a supplement, not the test."""
    if track_count is not None and 0 < track_count <= SINGLE_MAX_TRACKS:
        return True
    return (album_name or "").strip().lower().endswith("- single")


def compute_a_score(score: float) -> float:
    return (15 * score - 14) / 13


# Weight of the global prior when shrinking a thin library's factor stats,
# expressed in album-equivalents: at SHRINKAGE_K rated albums a user's own
# baseline carries equal weight with the userbase's. Derived from the variance
# components of the corpus (k = within-user variance / between-user variance),
# which implied ~3.2; 5 sits just above that, trading a little crowd bias for
# steadier scores. Worth recomputing as the userbase grows.
SHRINKAGE_K = 5

# Used only when the userbase itself has too little data to form a prior.
_COLD_PRIOR = {k: (5.0, 1.0) for k in FACTOR_KEYS}


def _fetch_factor_values(session, user_id: int | None = None) -> dict:
    """{field: [values]} over rated albums carrying a complete set of factors.

    Selects the four factor columns and nothing else. Without a user_id this
    reads every rated album in the userbase, and it runs on every finished
    rating, so loading whole rows — review prose and predicted-theme reasoning
    included — to read four floats was most of its cost.
    """
    from sqlmodel import select
    from .models import Album

    q = select(Album.theme, Album.replay_value, Album.production, Album.distinctness).where(
        Album.status == "rated",
        Album.theme.is_not(None),
        Album.replay_value.is_not(None),
        Album.production.is_not(None),
        Album.distinctness.is_not(None),
    )
    if user_id is not None:
        q = q.where(Album.user_id == user_id)
    rows = session.exec(q).all()
    # Column order in the select above is FACTOR_KEYS order.
    return {key: [row[i] for row in rows] for i, key in enumerate(FACTOR_KEYS)}


def get_global_factor_stats(session) -> dict:
    """{field: (mean, std)} across the whole userbase — the shrinkage prior, and
    the scale the global Pressd rating is computed on."""
    values = _fetch_factor_values(session)
    if len(next(iter(values.values()), [])) < 2:
        return dict(_COLD_PRIOR)
    return {key: (_statistics.mean(v), max(_statistics.stdev(v), 0.001))
            for key, v in values.items()}


def shrink_to_prior(values: dict, prior: dict, k: float = SHRINKAGE_K) -> dict:
    """Empirical-Bayes: pull a user's factor mean and variance toward the global
    prior, weighted by how much of their own data there is.

        mu  = (n*mu_user + k*mu_global) / (n + k)
        var = (n*var_user + k*var_global) / (n + k)

    At n=0 this is the prior outright; at n=k it is an even blend; by n>>k it
    converges on the user's own stats, so a settled library scores as it does
    today. This is what stops a 2-album library from producing a near-zero
    standard deviation, whose z-scores would otherwise pin scores to the clamp.
    """
    out = {}
    for key in FACTOR_KEYS:
        mu_g, sd_g = prior[key]
        vals = values.get(key) or []
        n = len(vals)
        if n == 0:
            out[key] = (mu_g, sd_g)
            continue
        var_u = _statistics.variance(vals) if n > 1 else 0.0
        mu = (n * _statistics.mean(vals) + k * mu_g) / (n + k)
        var = (n * var_u + k * sd_g ** 2) / (n + k)
        out[key] = (mu, max(var ** 0.5, 0.001))
    return out


def get_factor_stats(session, user_id: int | None = None, prior: dict | None = None) -> dict:
    """{field: (mean, std)} used to z-score an album's external factors.

    Without a `user_id` this is the userbase-wide distribution. With one, it is
    that user's own distribution shrunk toward the global prior, so a new user's
    scores don't swing wildly as their first few albums land. Pass `prior` to
    reuse an already-fetched global stat block instead of re-querying.
    """
    if user_id is None:
        return prior or get_global_factor_stats(session)
    prior = prior or get_global_factor_stats(session)
    return shrink_to_prior(_fetch_factor_values(session, user_id=user_id), prior)


def compute_album_score(
    song_scores: list[float],
    theme: float,
    replay_value: float,
    production: float,
    distinctness: float,
    factor_stats: dict,
    weights: dict | None = None,
) -> float:
    if not song_scores:
        return 0.0
    w = weights or WEIGHTS
    avg_song = sum(song_scores) / len(song_scores)

    def z(val, key):
        mu, sd = factor_stats[key]
        return (val - mu) / sd

    composite = (
        w["song"]         * avg_song
        + w["theme"]        * z(theme,        "theme")
        + w["replay_value"] * z(replay_value, "replay_value")
        + w["production"]   * z(production,   "production")
        + w["distinctness"] * z(distinctness, "distinctness")
    )
    # Clamp to the 1–10 display scale: above-average factors add z-score
    # bonuses on top of the song mean, which can otherwise push a standout
    # album past 10 (or a weak one below 1).
    return round(max(1.0, min(10.0, composite)), 4)


def recompute_user_scores(session, user, prior: dict | None = None) -> int:
    """Recompute (but don't commit) every rated album for one user, using their
    own factor stats (shrunk toward the global prior) and weights. Returns the
    number of albums re-scored. Pass `prior` when looping over users, so the
    global stat block is fetched once rather than per user.

    A score needs only an album's four factors and the mean of its song
    scores, so one aggregate query reads exactly that, and one UPDATE (write_scores)
    writes back only the scores that moved. It used to load every rated album
    as a full row and every one of their songs (6,332 rows for a 472-album
    library) on each finished rating, which made saving the factors the slow
    step of the whole flow. The arithmetic is unchanged — `compute_album_score`
    over the same mean — so the scores are the same ones.

    Raw SQL, so album rows already loaded in the session keep their old score
    until refreshed; every caller commits next, which expires them."""
    from sqlalchemy import text

    if prior is None:
        prior = get_global_factor_stats(session)
        _remember_prior(prior)
    factor_stats = get_factor_stats(session, user_id=user.id, prior=prior)
    with _CACHE_LOCK:
        _USER_STATS[user.id] = factor_stats
    weights = get_user_weights(user)

    rows = session.execute(
        text(
            "SELECT a.id, a.theme, a.replay_value, a.production, a.distinctness, a.score,"
            " count(s.id) AS n_songs, avg(s.score) AS mean"
            " FROM album a LEFT JOIN song s ON s.album_id = a.id"
            " WHERE a.user_id = :u AND a.status = 'rated'"
            " GROUP BY a.id"
        ),
        {"u": user.id},
    ).all()

    count = 0
    changed = []
    for aid, theme, replay, production, distinctness, old, n_songs, mean in rows:
        if mean is None:
            continue  # no song scored yet
        mean = float(mean)
        if None not in (theme, replay, production, distinctness):
            score = compute_album_score(
                [mean], theme, replay, production, distinctness, factor_stats, weights,
            )
        elif n_songs <= EP_MAX_TRACKS:
            # EP: no factor ratings by design — score is the song mean
            score = round(mean, 2)
        else:
            continue  # full album still awaiting factor ratings
        count += 1
        if old is None or abs(old - score) > 1e-9:
            changed.append({"id": aid, "score": score})

    write_scores(session, changed)
    return count


# The averages a rating is z-scored against, as of the last library rescore.
# Finishing a rating scores that one album against these straight away and
# replies; the rescore that moves the averages (and every other score in the
# library) runs after the reply (routers/albums.py, _rescore_library), so the
# rater never waits on it (Jack's decision, December 2026). One process holds
# them (backend/CLAUDE.md, P5); a miss reads them fresh.
_PRIOR_TTL_S = 600
_CACHE_LOCK = _threading.Lock()
_PRIOR: dict = {"at": 0.0, "value": None}
_USER_STATS: dict[int, dict] = {}


def _remember_prior(prior: dict) -> None:
    with _CACHE_LOCK:
        _PRIOR["value"] = prior
        _PRIOR["at"] = _time.monotonic()


def cached_prior(session) -> dict:
    """The userbase prior, re-read at most every _PRIOR_TTL_S."""
    with _CACHE_LOCK:
        value, at = _PRIOR["value"], _PRIOR["at"]
    if value is not None and _time.monotonic() - at < _PRIOR_TTL_S:
        return value
    prior = get_global_factor_stats(session)
    _remember_prior(prior)
    return prior


def cached_user_stats(session, user_id: int) -> dict:
    """One user's shrunk factor stats as of their last rescore."""
    with _CACHE_LOCK:
        stats = _USER_STATS.get(user_id)
    if stats is not None:
        return stats
    stats = get_factor_stats(session, user_id=user_id, prior=cached_prior(session))
    with _CACHE_LOCK:
        _USER_STATS[user_id] = stats
    return stats


def score_one_album(session, album, user) -> float | None:
    """An album's score from its own songs and factors against the cached
    averages: what a finished rating shows before the library rescore. Sets
    and returns `album.score` (None while a full album still lacks factors)."""
    scored = [s.score for s in album.songs if s.score is not None]
    if not scored:
        return album.score
    mean = sum(scored) / len(scored)
    factors = (album.theme, album.replay_value, album.production, album.distinctness)
    if None not in factors:
        album.score = compute_album_score(
            [mean], *factors, cached_user_stats(session, user.id), get_user_weights(user),
        )
    elif len(album.songs) <= EP_MAX_TRACKS:
        album.score = round(mean, 2)
    return album.score


# Rows per UPDATE statement: two bound values each, well under Postgres's
# 65,535-parameter limit, and one statement covers any library seen so far.
_SCORE_WRITE_CHUNK = 2000


def write_scores(session, changed: list[dict]) -> None:
    """Write {id, score} rows back in one UPDATE per _SCORE_WRITE_CHUNK rows.

    A list of parameter sets handed to one statement is a loop on psycopg2: one
    round trip to the database per album. The global prior moves a little with
    every rating anyone makes, so nearly every score in a library drifts past
    recompute_user_scores' threshold on every save, autosaves included, and a
    500-album library paid about 500 round trips per save — most of a rating's
    1.3–1.8s wait (measured December 2026). A VALUES list joined on id makes it
    one."""
    from sqlalchemy import text

    for start in range(0, len(changed), _SCORE_WRITE_CHUNK):
        chunk = changed[start:start + _SCORE_WRITE_CHUNK]
        params: dict = {}
        rows = []
        for i, row in enumerate(chunk):
            params[f"i{i}"] = row["id"]
            params[f"s{i}"] = row["score"]
            rows.append(f"(CAST(:i{i} AS integer), CAST(:s{i} AS double precision))")
        session.execute(
            text(
                "UPDATE album SET score = v.score FROM (VALUES " + ", ".join(rows) + ")"
                " AS v(id, score) WHERE album.id = v.id"
            ),
            params,
        )


def recompute_all_scores(session) -> None:
    """Recompute and persist scores for every rated album, using each user's own
    factor stats and weights. The global prior is read once and shared.

    Runs nightly in the worker, not on a rating. Every user's factor stats are
    shrunk toward the userbase prior, so any new rating nudges everyone's scores
    in principle — but by very little. Measured on 544 real rated albums: one
    rating moves other users' scores by at most 0.005, and a day of 20 sampled
    real ratings by about 0.01 at the most-affected album and 0.0004 on average.
    Scores display to two decimals. So the rater's own library is recomputed
    inline (routers/albums.py) and everyone is made exact again overnight; this
    used to run inside the rating request, where its cost grew with the whole
    userbase rather than with the one library that changed."""
    from sqlmodel import select
    from .models import PressUser

    prior = get_global_factor_stats(session)
    users = session.exec(select(PressUser)).all()
    for user in users:
        recompute_user_scores(session, user, prior=prior)

    session.commit()
