"""
Song Score Regression Model
============================
Predicts individual song scores from Essentia audio features plus
cluster-based taste features (artist / album K-means on anonymized
audio + genre metadata).

Requirements:
    pip install pandas numpy scikit-learn lightgbm xgboost shap matplotlib seaborn

Usage:
    python -m worker.song_score_model
"""

import json
import re
import sys
import pathlib
import warnings

from sqlalchemy import text
warnings.filterwarnings("ignore")

from backend.trackkeys import artist_key
from backend.user_bins import COUNTING_ENTRY_JOIN

import numpy as np
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import Ridge, Lasso
from sklearn.model_selection import KFold, GroupKFold
from sklearn.preprocessing import StandardScaler
from sklearn.impute import SimpleImputer
from sklearn.pipeline import Pipeline
from sklearn.compose import ColumnTransformer
from sklearn.metrics import (
    mean_absolute_error, r2_score, mean_squared_error,
    explained_variance_score, silhouette_score, davies_bouldin_score,
)
from scipy.stats import pearsonr, spearmanr
try:
    import lightgbm as lgb
    _HAS_LGB = True
except Exception:
    lgb = None
    _HAS_LGB = False

try:
    import xgboost as xgb
    _HAS_XGB = True
except Exception:
    xgb = None
    _HAS_XGB = False

# ── 1. Load data ──────────────────────────────────────────────────────────────

_META_COLS = [
    # `artist` is the song credit and `album_artist` the record's. They differ
    # on 50 distinct values — featured guests, mostly — and the cluster map is
    # keyed on the album artist so a guest's tracks fold into the record rather
    # than spawning a one-track artist.
    "song_id", "title", "artist", "album_artist", "album_id", "album_name", "genre",
    "sub_genre1", "sub_genre2", "sub_genre3", "year",
    "theme", "replay_value", "production", "distinctness",
]
_AUDIO_COLS = [
    "bpm", "bpm_confidence", "key", "scale", "key_strength", "chords_changes_rate",
    "loudness_db", "dynamic_complexity", "danceability", "energy", "dissonance",
    "spectral_centroid", "onset_rate", "loudness_lufs", "mfcc",
]
_FEATURE_COLS = _META_COLS[:3] + ["score"] + _META_COLS[3:] + _AUDIO_COLS
# `track_id` rides along at the end of a prediction frame (never a feature) so
# the catalog stage can read one recording's prediction back out of it — a
# song bin's songs (worker/catalog_predict.py).
_PREDICT_COLS = _META_COLS + _AUDIO_COLS + ["track_id"]

# Audio comes from the shared global track store (trackaudio via song.track_id):
# one analysis per unique recording, reused across every user's copy.
# Training is strictly per-user — each user's model sees only their ratings.
_AF_SELECT = """
           af.bpm, af.bpm_confidence, af.key, af.scale, af.key_strength,
           af.chords_changes_rate, af.loudness_db, af.dynamic_complexity,
           af.danceability, af.energy, af.dissonance, af.spectral_centroid,
           af.onset_rate, af.loudness_lufs, af.mfcc
"""

_TRAINING_SQL = text(f"""
    SELECT s.id AS song_id, s.title, s.artist, s.score,
           a.artist AS album_artist,
           a.id AS album_id, a.album_name, a.genre,
           a.sub_genre1, a.sub_genre2, a.sub_genre3, a.year,
           a.theme, a.replay_value, a.production, a.distinctness,
           {_AF_SELECT}
    FROM song s
    JOIN album a ON a.id = s.album_id
    JOIN trackaudio af ON af.track_id = s.track_id
    WHERE s.score IS NOT NULL AND af.bpm IS NOT NULL AND a.user_id = :uid
""")

# Same rows, every user, with the owner appended so the loader can put each
# user's ratings on a common scale before pooling them.
_POOLED_SQL = text(f"""
    SELECT s.id AS song_id, s.title, s.artist, s.score,
           a.artist AS album_artist,
           a.id AS album_id, a.album_name, a.genre,
           a.sub_genre1, a.sub_genre2, a.sub_genre3, a.year,
           a.theme, a.replay_value, a.production, a.distinctness,
           {_AF_SELECT}, a.user_id
    FROM song s
    JOIN album a ON a.id = s.album_id
    JOIN trackaudio af ON af.track_id = s.track_id
    WHERE s.score IS NOT NULL AND af.bpm IS NOT NULL AND a.user_id IS NOT NULL
""")

_ALBUM_SQL = text(f"""
    SELECT s.id AS song_id, s.title, s.artist,
           a.artist AS album_artist,
           a.id AS album_id, a.album_name, a.genre,
           a.sub_genre1, a.sub_genre2, a.sub_genre3, a.year,
           a.theme, a.replay_value, a.production, a.distinctness,
           {_AF_SELECT}, s.track_id
    FROM song s
    JOIN album a ON a.id = s.album_id
    JOIN trackaudio af ON af.track_id = s.track_id
    WHERE s.album_id = :album_id AND af.bpm IS NOT NULL
""")


def load_data(con, user_id: int = 1) -> pd.DataFrame:
    result = con.execute(_TRAINING_SQL, {"uid": user_id})
    return pd.DataFrame(result.fetchall(), columns=_FEATURE_COLS)


# Users below this contribute too little to locate their own scale, so pooling
# their raw scores would import their offset as noise rather than signal.
MIN_SONGS_TO_POOL = 20

# Per-user columns re-expressed on the shared scale before pooling. `score` is
# the target; the album factors feed the album clustering, and mixing one
# user's 8.4 average with another's 5.0 would cluster by rater, not by record.
_POOLED_Z_COLS = ("score", "theme", "replay_value", "production", "distinctness")


def load_pooled_data(con) -> pd.DataFrame:
    """Every user's rated+analyzed songs, each user's ratings z-scored within
    their own distribution so the pooled target means the same thing for all of
    them. Predictions therefore come out as z-scores and must be mapped back
    onto a specific user's scale — see CalibratedModel.
    """
    rows = con.execute(_POOLED_SQL).fetchall()
    df = pd.DataFrame(rows, columns=_FEATURE_COLS + ["user_id"])
    if df.empty:
        return df

    counts = df.groupby("user_id")["score"].transform("size")
    df = df[counts >= MIN_SONGS_TO_POOL].copy()
    if df.empty:
        return df

    for col in _POOLED_Z_COLS:
        if col not in df.columns:
            continue
        g = df.groupby("user_id")[col]
        mu, sd = g.transform("mean"), g.transform("std")
        # A user with no spread on a factor carries no information about it;
        # centring alone keeps the row instead of dropping it to NaN.
        df[col] = (df[col] - mu) / sd.where(sd > 1e-9, 1.0)

    n_users = df["user_id"].nunique()
    print(f"[song_score_model] pooled frame: {len(df)} songs from {n_users} users")
    return df.drop(columns=["user_id"]).reset_index(drop=True)


def user_score_scale(con, user_id: int, prior_n: float = 30.0) -> tuple[float, float]:
    """(mu, sd) of one user's song scores, shrunk toward the userbase's.

    A user with nine rated songs has a real mean and an unreliable one; the
    shrink is what stops an unlucky early run from stretching every prediction
    they see. Converges to their own numbers as they rate.
    """
    row = con.execute(text(
        "SELECT AVG(s.score), STDDEV(s.score), COUNT(*) FROM song s"
        " JOIN album a ON a.id = s.album_id"
        " WHERE a.user_id = :uid AND s.score IS NOT NULL"), {"uid": user_id}).fetchone()
    pooled = con.execute(text(
        "SELECT AVG(s.score), STDDEV(s.score) FROM song s"
        " JOIN album a ON a.id = s.album_id"
        " WHERE s.score IS NOT NULL AND a.user_id IS NOT NULL")).fetchone()

    p_mu = float(pooled[0]) if pooled and pooled[0] is not None else 7.21
    p_sd = float(pooled[1]) if pooled and pooled[1] else 1.0

    if not row or row[2] is None or row[2] == 0 or row[0] is None:
        return p_mu, p_sd
    n = float(row[2])
    u_mu = float(row[0])
    u_sd = float(row[1]) if row[1] else p_sd

    w = n / (n + prior_n)
    return (w * u_mu + (1 - w) * p_mu), (w * u_sd + (1 - w) * p_sd)


def expand_mfcc(df: pd.DataFrame) -> pd.DataFrame:
    """Parse the MFCC JSON column into 13 separate float columns."""
    def parse(x):
        try:
            return json.loads(x) if x else [None] * 13
        except Exception:
            return [None] * 13

    mfcc_cols = pd.DataFrame(
        df["mfcc"].apply(parse).tolist(),
        columns=[f"mfcc_{i}" for i in range(13)],
        index=df.index,
    )
    return pd.concat([df.drop(columns=["mfcc"]), mfcc_cols], axis=1)


# ── 2. Feature engineering ────────────────────────────────────────────────────

def build_features(df: pd.DataFrame) -> pd.DataFrame:
    df = df.copy()

    # Drop raw energy — scales with track length, not normalised
    df.drop(columns=["energy"], inplace=True, errors="ignore")

    # Binary: major=1, minor=0
    df["is_major"] = (df["scale"] == "major").astype(int)

    # Map musical key to chromatic semitone (0–11) for ordinal encoding
    KEY_MAP = {
        "C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3,
        "E": 4, "F": 5, "F#": 6, "Gb": 6, "G": 7, "G#": 8,
        "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11,
    }
    df["key_semitone"] = df["key"].map(KEY_MAP)

    # Normalise loudness_lufs to reasonable range (mono→stereo duplication
    # inflates absolute LUFS, but relative differences are still valid)
    df["loudness_lufs"] = df["loudness_lufs"].fillna(df["loudness_db"])

    return df


def prepare_frame(df_raw: pd.DataFrame) -> pd.DataFrame:
    """Full raw→model-ready pipeline; positional indices align with iloc."""
    df = build_features(expand_mfcc(df_raw))
    # The unit every artist-level quantity groups on. Derived from the album
    # credit, not the song credit: a featured guest's tracks belong to the
    # record's artist, and the two strings disagree on 50 values. Also folds
    # case and diacritics, so 'Cafuné' and 'Cafune' stop being two artists.
    if "album_artist" in df.columns:
        df["artist_key"] = df["album_artist"].map(artist_key)
    elif "artist" in df.columns:
        df["artist_key"] = df["artist"].map(artist_key)
    if "score" in df.columns:
        df = df.dropna(subset=["bpm", "loudness_db", "danceability"])
    return df.reset_index(drop=True)


# ── 3. Column groups ──────────────────────────────────────────────────────────

# inharmonicity excluded: never populated by the analyzer (100% NaN in DB)
AUDIO_FEATURES = [
    "bpm", "bpm_confidence", "key_semitone", "key_strength",
    "chords_changes_rate", "loudness_db", "loudness_lufs",
    "dynamic_complexity", "danceability", "dissonance",
    "spectral_centroid", "onset_rate",
    "is_major",
    *[f"mfcc_{i}" for i in range(13)],
]

TASTE_FEATURES = ["loo_artist_mean", "similar_artist_mean", "similar_album_song_mean"]

FEATURES = AUDIO_FEATURES + TASTE_FEATURES

EXTERNAL_FACTORS = ["theme", "replay_value", "production", "distinctness"]

# Chosen via downstream GroupKFold(album) MAE grid, verified stable across
# KMeans base seeds: (12,55) → MAE 0.7155 ± 0.0028 vs 0.7382 audio-only baseline
ARTIST_K = 12
ALBUM_K = 55
N_CLUSTER_SEEDS = 10

_SUBGENRE_MIN_ARTISTS = 3   # tag must appear on ≥3 artists to enter artist vocab
_SUBGENRE_MIN_ALBUMS = 3    # …and on ≥3 albums for the album vocab

_DECADE_EDGES = [1980, 1990, 2000, 2010, 2020]   # buckets: <80s, 80s, 90s, 00s, 10s, 20s+


def _norm_tag(s):
    if not isinstance(s, str):
        return None
    t = re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()
    return t or None


def _decade_onehot(year) -> np.ndarray:
    v = np.zeros(len(_DECADE_EDGES) + 1)
    if year is None or (isinstance(year, float) and np.isnan(year)):
        return v
    idx = int(np.searchsorted(_DECADE_EDGES, year, side="right"))
    v[idx] = 1.0
    return v


# ── 4. Cluster-based taste features ───────────────────────────────────────────

class TasteModel:
    """K-means clustering of artists and albums on anonymized metadata
    (audio centroids + genre/subgenre encodings; albums also get audio
    std-dev, external factor scores, and decade). Produces three
    score-derived features whose sums are always computed from a
    training subset only, so CV stays leak-free.
    """

    def __init__(self, album_k: int = ALBUM_K, clusters=None,
                 random_state: int = 42, n_seeds: int = N_CLUSTER_SEEDS):
        """`clusters` is a fitted worker.artist_clusters.ArtistClusters, shared
        by every model in the run. This class no longer clusters artists at all:
        it used to build a private map from whatever the caller's frame held, so
        a user with eleven artists got a two-way split of eleven artists feeding
        `similar_artist_mean`, and "similar artist" meant something different
        for every user. Album clustering stays per-model — that matrix embeds
        personal ratings (EXTERNAL_FACTORS) and cannot go global the same way.
        """
        self.album_k = album_k
        self.clusters = clusters
        self.random_state = random_state
        # Cluster-mean features are averaged over n_seeds independent KMeans
        # runs — single hard clusterings are noisy at cluster boundaries
        self.n_seeds = n_seeds

    # ---- matrix construction (no names, no scores) ----

    def prepare(self, df: pd.DataFrame):
        """Build the album clustering matrix from the full frame.

        The artist half of this method is gone — it lives in ArtistClusters,
        fit once per run over every artist with analyzed audio rather than once
        per model over whoever the caller happened to have rated.
        """
        self.genre_cats = sorted(df["genre"].dropna().unique().tolist())
        # One row per album — was built alongside the deleted artist block, and
        # the album matrix below still needs it.
        alb_meta = df.drop_duplicates("album_id").set_index("album_id")

        # ── album matrix
        mean_ = df.groupby("album_id")[AUDIO_FEATURES].mean()
        std_ = df.groupby("album_id")[AUDIO_FEATURES].std()
        self._album_audio_median = mean_.median()
        mean_ = mean_.fillna(self._album_audio_median)
        std_ = std_.fillna(0.0)
        self.album_ids = mean_.index.tolist()
        meta = alb_meta.loc[self.album_ids]

        ext = meta[EXTERNAL_FACTORS].astype(float)
        self.ext_medians = ext.median()
        ext = ext.fillna(self.ext_medians)

        num = np.hstack([mean_.values, std_.values, ext.values])
        self.album_scaler = StandardScaler().fit(num)
        Xn = self.album_scaler.transform(num)

        alb_tag_sets = []
        for aid in self.album_ids:
            row = meta.loc[aid]
            tags = {_norm_tag(row[c]) for c in ("sub_genre1", "sub_genre2", "sub_genre3")}
            alb_tag_sets.append({t for t in tags if t})
        tag_counts: dict = {}
        for ts in alb_tag_sets:
            for t in ts:
                tag_counts[t] = tag_counts.get(t, 0) + 1
        self.album_sub_vocab = sorted(t for t, c in tag_counts.items()
                                      if c >= _SUBGENRE_MIN_ALBUMS)

        G2 = self._genre_block(meta["genre"].tolist())
        S2 = self._tag_block(alb_tag_sets, self.album_sub_vocab)
        D = np.vstack([_decade_onehot(y) for y in meta["year"].tolist()])
        self._X_album = np.hstack([Xn, G2, S2, D])
        return self

    def _genre_block(self, genres: list) -> np.ndarray:
        X = np.zeros((len(genres), len(self.genre_cats)))
        idx = {g: i for i, g in enumerate(self.genre_cats)}
        for i, g in enumerate(genres):
            if g in idx:
                X[i, idx[g]] = 1.0
        return X

    @staticmethod
    def _tag_block(tag_sets: list, vocab: list) -> np.ndarray:
        X = np.zeros((len(tag_sets), len(vocab)))
        idx = {t: i for i, t in enumerate(vocab)}
        for i, ts in enumerate(tag_sets):
            for t in ts:
                if t in idx:
                    X[i, idx[t]] = 1.0
        return X

    # ---- clustering ----

    def fit_clusters(self):
        # A reference, not a copy: the ML feature and the replay heuristic now
        # read the same single map, so `similar_artist_mean` and a replay
        # prediction refer to the same neighbourhoods instead of two maps that
        # happened to be built from different frames.
        self.artist_clusters = self.clusters.maps if self.clusters else []

        self.album_kms, self.album_clusters = [], []
        for i in range(self.n_seeds):
            seed = self.random_state + i * 101
            bkm = KMeans(n_clusters=self.album_k, n_init=10,
                         random_state=seed).fit(self._X_album)
            self.album_kms.append(bkm)
            self.album_clusters.append(dict(zip(self.album_ids, bkm.labels_)))
        # First seed's labels kept for inspection / membership printouts
        self.artist_cluster = self.artist_clusters[0] if self.artist_clusters else {}
        self.album_cluster = self.album_clusters[0]
        return self

    # ---- score sums (train subset only — call per CV fold) ----

    def fit_scores(self, train_df: pd.DataFrame):
        self.train_ids = set(train_df["song_id"])
        # Grouped on the canonical album artist, matching the map. Previously
        # the sums were keyed on the raw song credit while the cluster map was
        # keyed on something else entirely, so featured-guest rows looked up a
        # key that was never in it.
        self.a_sum = train_df.groupby("artist_key")["score"].sum()
        self.a_cnt = train_df.groupby("artist_key")["score"].size()

        self.ac_sums, self.ac_cnts = [], []
        for cmap in self.artist_clusters:
            acl = train_df["artist_key"].map(cmap)
            self.ac_sums.append(train_df.groupby(acl)["score"].sum())
            self.ac_cnts.append(train_df.groupby(acl)["score"].size())

        self.b_sum = train_df.groupby("album_id")["score"].sum()
        self.b_cnt = train_df.groupby("album_id")["score"].size()

        self.bc_sums, self.bc_cnts = [], []
        for cmap in self.album_clusters:
            bcl = train_df["album_id"].map(cmap)
            self.bc_sums.append(train_df.groupby(bcl)["score"].sum())
            self.bc_cnts.append(train_df.groupby(bcl)["score"].size())
        return self

    # ---- feature computation ----

    @staticmethod
    def _ensemble_sim(keys: pd.Series, cluster_maps: list, c_sums: list,
                      c_cnts: list, own_sum: np.ndarray,
                      own_cnt: np.ndarray) -> np.ndarray:
        """Cluster-mates' mean score (own entity excluded), averaged across
        the KMeans seed ensemble. NaN where no cluster-mates exist."""
        sims = []
        for cmap, cs, cc in zip(cluster_maps, c_sums, c_cnts):
            cl = keys.map(cmap)
            c_sum = cl.map(cs).fillna(0.0).values
            c_cnt = cl.map(cc).fillna(0.0).values
            den = c_cnt - own_cnt
            sims.append(np.divide(c_sum - own_sum, den,
                                  out=np.full(len(keys), np.nan), where=den > 0))
        return np.nanmean(np.vstack(sims), axis=0)

    def transform(self, df: pd.DataFrame) -> pd.DataFrame:
        score = df["score"] if "score" in df.columns else pd.Series(np.nan, index=df.index)
        in_train = df["song_id"].isin(self.train_ids) & score.notna()
        score_f = score.fillna(0.0).values
        it = in_train.values.astype(float)

        a_sum = df["artist_key"].map(self.a_sum).fillna(0.0).values
        a_cnt = df["artist_key"].map(self.a_cnt).fillna(0).astype(float).values
        loo_sum = a_sum - score_f * it
        loo_cnt = a_cnt - it
        loo_mean = np.divide(loo_sum, loo_cnt,
                             out=np.full(len(df), np.nan), where=loo_cnt > 0)

        # Averaged over the KMeans seed ensemble to smooth boundary noise
        sim_artist = self._ensemble_sim(
            df["artist_key"], self.artist_clusters, self.ac_sums, self.ac_cnts,
            a_sum, a_cnt)

        # Tiered artist mean: ≥15 songs → pure LOO; 8–14 → 0.4·LOO + 0.6·cluster;
        # ≤7 → not included (NaN)
        sim_fb = np.where(np.isnan(sim_artist), loo_mean, sim_artist)
        blend = 0.4 * loo_mean + 0.6 * sim_fb
        loo_feat = np.where(loo_cnt >= 15, loo_mean,
                            np.where(loo_cnt >= 8, blend, np.nan))

        b_sum = df["album_id"].map(self.b_sum).fillna(0.0).values
        b_cnt = df["album_id"].map(self.b_cnt).fillna(0).astype(float).values
        sim_album = self._ensemble_sim(
            df["album_id"], self.album_clusters, self.bc_sums, self.bc_cnts,
            b_sum, b_cnt)

        return pd.DataFrame({
            "loo_artist_mean": loo_feat,
            "similar_artist_mean": sim_artist,
            "similar_album_song_mean": sim_album,
        }, index=df.index)

    # ---- deployment: assign clusters for an unseen album / artist ----

    def extend(self, df_pred: pd.DataFrame):
        """Map any unseen albums in the frame to their nearest album cluster.

        Two bugs lived here, both from assuming `df_pred` is a single album —
        `catalog_predict` calls this with the entire ~830-album catalog frame.
        Only row 0's album ever got a cluster, so every other unseen album left
        `similar_album_song_mean` NaN; and unseen *artists* were placed using
        row 0's genre and tags, so two of the three blocks in the artist matrix
        were wrong for all of them.

        The artist half is gone entirely — placement now happens once, on the
        shared ArtistClusters, with each artist's own genre and tags. That also
        removes the order dependence: assignments no longer depend on which
        user's model ran first.
        """
        for aid, rows in df_pred.groupby("album_id"):
            if aid in self.album_clusters[0]:
                continue
            meta = rows.iloc[0]
            tags = {_norm_tag(meta.get(c))
                    for c in ("sub_genre1", "sub_genre2", "sub_genre3")}
            tags = {t for t in tags if t}
            mean_ = rows[AUDIO_FEATURES].mean().fillna(self._album_audio_median)
            std_ = rows[AUDIO_FEATURES].std().fillna(0.0)
            ext = pd.Series({f: meta.get(f) for f in EXTERNAL_FACTORS},
                            dtype=float).fillna(self.ext_medians)
            num = np.concatenate([mean_.values, std_.values, ext.values]).reshape(1, -1)
            Xn = self.album_scaler.transform(num)
            G2 = self._genre_block([meta.get("genre")])
            S2 = self._tag_block([tags], self.album_sub_vocab)
            D = _decade_onehot(meta.get("year")).reshape(1, -1)
            X = np.hstack([Xn, G2, S2, D])
            for km, cmap in zip(self.album_kms, self.album_clusters):
                cmap[aid] = int(km.predict(X)[0])
        return self

    def extend_artists(self, df_pred: pd.DataFrame):
        """Place any artists in the frame that the global fit didn't cover —
        analyzed between nightly runs. Each gets its own genre mode and tag
        union, not whichever album happened to sort first."""
        if self.clusters is None or "artist_key" not in df_pred.columns:
            return self
        for key, rows in df_pred.groupby("artist_key"):
            if not key or key in self.clusters.maps[0]:
                continue
            meta = rows.iloc[0]
            tags = set()
            for c in ("sub_genre1", "sub_genre2", "sub_genre3"):
                for t in rows[c].map(_norm_tag).dropna().unique():
                    tags.add(t)
            genres = rows["genre"].dropna()
            self.clusters.assign(
                key, rows[AUDIO_FEATURES].mean(),
                genres.mode().iloc[0] if len(genres) else meta.get("genre"),
                tags)
        return self


def fit_taste_full(df: pd.DataFrame, clusters=None,
                   album_k: int | None = None) -> TasteModel:
    """album_k=None auto-scales to the library: the tuned 55 assumes a ~360-album
    library and would overfit a small user's data.

    `artist_k` is gone — artists are clustered once, globally, by ArtistClusters.
    It used to scale to `nunique // 4`, which gave a user with eleven artists a
    two-way split and fed that straight into their song predictions.
    """
    if album_k is None:
        album_k = int(np.clip(df["album_id"].nunique() // 6, 2, ALBUM_K))
    return (TasteModel(album_k, clusters=clusters)
            .prepare(df).fit_clusters().fit_scores(df))


def fold_features(df: pd.DataFrame, taste: TasteModel) -> pd.DataFrame:
    return pd.concat([df[AUDIO_FEATURES], taste.transform(df)], axis=1)


# ── 5. Preprocessor & models ──────────────────────────────────────────────────

def build_preprocessor():
    numeric_pipe = Pipeline([
        ("imputer", SimpleImputer(strategy="median", add_indicator=True)),
        ("scaler", StandardScaler()),
    ])
    return ColumnTransformer([("num", numeric_pipe, FEATURES)], remainder="drop")


# Hyperparameters tuned via staged grid search on GroupKFold(album) OOF MAE
# with per-fold taste features (2026-07): RF 0.7046 ± 0.0008 MAE across KMeans
# seeds, LightGBM 0.708, XGBoost 0.710. Regularization beyond this hurt.
def get_models():
    models = {
        "Ridge":        Pipeline([("pre", build_preprocessor()), ("model", Ridge(alpha=1.0))]),
        "Lasso":        Pipeline([("pre", build_preprocessor()), ("model", Lasso(alpha=0.01))]),
        "RandomForest": Pipeline([("pre", build_preprocessor()), ("model", RandomForestRegressor(n_estimators=800, max_features="sqrt", min_samples_leaf=1, random_state=42, n_jobs=-1))]),
    }
    if _HAS_XGB:
        models["XGBoost"] = Pipeline([("pre", build_preprocessor()), ("model", xgb.XGBRegressor(n_estimators=400, learning_rate=0.02, max_depth=6, subsample=0.7, colsample_bytree=0.8, random_state=42, verbosity=0))])
    if _HAS_LGB:
        models["LightGBM"] = Pipeline([("pre", build_preprocessor()), ("model", lgb.LGBMRegressor(n_estimators=500, learning_rate=0.02, num_leaves=31, min_child_samples=5, subsample=0.6, subsample_freq=1, colsample_bytree=0.5, random_state=42, verbose=-1))])
    return models


# ── 6. Cross-validation ───────────────────────────────────────────────────────

def make_splits(df: pd.DataFrame) -> dict:
    """Three CV schemes: randomized KFold (legacy baseline), GroupKFold by
    album (matches deployment: predict a fresh album given the rest of the
    library), and GroupKFold by artist (new-artist stress test)."""
    return {
        "KFold (randomized)": list(KFold(5, shuffle=True, random_state=42).split(df)),
        "GroupKFold (album)": list(GroupKFold(5).split(df, groups=df["album_id"])),
        # Grouped on the canonical key, not the raw song credit: a featured
        # guest's row carries a different `artist` string for the same act, so
        # grouping on it put the same artist in train and test and made the
        # new-artist stress test easier than it should be.
        "GroupKFold (artist)": list(GroupKFold(5).split(df, groups=df["artist_key"])),
    }


def oof_predict(df: pd.DataFrame, target: pd.Series, taste: TasteModel,
                splits: list, pipe) -> np.ndarray:
    """Out-of-fold predictions with taste features recomputed per fold
    from the training split only (no target leakage)."""
    oof = np.full(len(target), np.nan)
    for tr, va in splits:
        taste.fit_scores(df.iloc[tr])
        feats = fold_features(df, taste)
        pipe.fit(feats.iloc[tr], target.iloc[tr])
        oof[va] = pipe.predict(feats.iloc[va])
    return oof


def _metrics(y: np.ndarray, yh: np.ndarray) -> dict:
    return dict(
        mae=mean_absolute_error(y, yh),
        rmse=np.sqrt(mean_squared_error(y, yh)),
        r2=r2_score(y, yh),
        evs=explained_variance_score(y, yh),
        pearson=pearsonr(y, yh).statistic,
        spearman=spearmanr(y, yh).statistic,
    )


def evaluate(df: pd.DataFrame, target: pd.Series, taste: TasteModel,
             splits: list, cv_label: str):
    models = get_models()
    results = {}

    header = f"{'Model':<16} {'MAE':>7} {'RMSE':>7} {'R²':>7} {'Expl.Var':>9} {'Pearson r':>10} {'Spearman ρ':>11}"
    print(f"\n{header}  ({cv_label})")
    print("─" * len(header))

    for name, pipe in models.items():
        oof = oof_predict(df, target, taste, splits, pipe)
        m = _metrics(target.values, oof)
        results[name] = {k: round(v, 4) for k, v in m.items()}
        print(f"{name:<16} {m['mae']:>7.4f} {m['rmse']:>7.4f} {m['r2']:>7.4f} "
              f"{m['evs']:>9.4f} {m['pearson']:>10.4f} {m['spearman']:>11.4f}")

    return results


# ── 7. Clustering diagnostics ─────────────────────────────────────────────────

def cluster_diagnostics(df: pd.DataFrame, album_ks=(15, 20, 25, 30, 35, 40)):
    """Album clustering only. The artist side moved to ArtistClusters, which
    fits over the whole userbase rather than one frame — use its `diagnostics`.
    """
    tm = TasteModel().prepare(df)
    print("\n── Album clustering (silhouette ↑ better, Davies-Bouldin ↓ better) ──")
    X = tm._X_album
    print(f"\n{X.shape[0]} albums × {X.shape[1]} dims:")
    print(f"  {'k':>4} {'silhouette':>11} {'davies-bouldin':>15}")
    for k in album_ks:
        km = KMeans(n_clusters=k, n_init=10, random_state=42).fit(X)
        print(f"  {k:>4} {silhouette_score(X, km.labels_):>11.4f}"
              f" {davies_bouldin_score(X, km.labels_):>15.4f}")
    return tm


def print_cluster_members(df: pd.DataFrame, clusters, max_clusters=None):
    """Sanity check: artist names per cluster with the frame's mean song score.

    Takes an ArtistClusters now, not a TasteModel — the map is global, so the
    scores shown are just this frame's view of it.
    """
    a_mean = df.groupby("artist_key")["score"].mean()
    a_cnt = df.groupby("artist_key")["score"].size()
    print(f"\n── Artist cluster membership (k={clusters.k}) ──")
    for c, names in clusters.members(seed=0, limit=10**6).items():
        if max_clusters is not None and c >= max_clusters:
            break
        keys = [k for k, v in clusters.maps[0].items() if v == c]
        n = sum(int(a_cnt.get(k, 0)) for k in keys)
        num = sum(float(a_mean.get(k, 0)) * int(a_cnt.get(k, 0)) for k in keys)
        mean = num / n if n else float("nan")
        print(f"\n  Cluster {c} — {len(keys)} artists, song-weighted mean {mean:.2f}:")
        print(f"    {', '.join(names)}")


# ── 8. Random Forest deep-dive ────────────────────────────────────────────────

def rf_deep_dive(df: pd.DataFrame, target: pd.Series, taste: TasteModel,
                 splits: list):
    """Full OOF analysis for Random Forest: most accurate predictions,
    per-tree prediction variance, and built-in feature importances."""
    print("\n── Random Forest deep-dive (GroupKFold by album) ────────────────")

    rf_pipe = Pipeline([
        ("pre",   build_preprocessor()),
        ("model", RandomForestRegressor(
            n_estimators=800, max_features="sqrt", min_samples_leaf=1,
            oob_score=False, random_state=42, n_jobs=-1
        )),
    ])

    oof_preds = np.zeros(len(target))
    oof_std   = np.zeros(len(target))   # per-song prediction std across trees

    for train_idx, val_idx in splits:
        taste.fit_scores(df.iloc[train_idx])
        feats = fold_features(df, taste)
        rf_pipe.fit(feats.iloc[train_idx], target.iloc[train_idx])
        X_val = rf_pipe.named_steps["pre"].transform(feats.iloc[val_idx])
        # Collect each tree's prediction for uncertainty estimate
        tree_preds = np.array([t.predict(X_val) for t in rf_pipe.named_steps["model"].estimators_])
        oof_preds[val_idx] = tree_preds.mean(axis=0)
        oof_std[val_idx]   = tree_preds.std(axis=0)

    results = df[["song_id", "title", "artist", "album_name", "genre", "score"]].copy()
    results["predicted"]  = oof_preds.round(3)
    results["residual"]   = (results["score"] - results["predicted"]).round(3)
    results["abs_error"]  = results["residual"].abs()
    results["pred_std"]   = oof_std.round(3)   # model uncertainty

    # ── Most accurate predictions (lowest absolute error)
    print("\nMost accurate predictions (|error| ≤ 0.10):")
    accurate = results[results["abs_error"] <= 0.10].sort_values("abs_error")
    print(accurate[["title", "artist", "score", "predicted", "residual", "pred_std"]].head(20).to_string(index=False))

    # ── Accuracy buckets
    print("\nPrediction accuracy buckets (OOF):")
    for thresh, label in [(0.25, "within 0.25"), (0.5, "within 0.5"), (1.0, "within 1.0"), (1.5, "within 1.5")]:
        pct = (results["abs_error"] <= thresh).mean() * 100
        print(f"  {label}: {pct:.1f}% of songs")

    # ── Songs model is most confident about (low pred_std)
    print("\nPredictions model is most certain about (lowest tree std):")
    certain = results.sort_values("pred_std").head(15)
    print(certain[["title", "artist", "score", "predicted", "residual", "pred_std"]].to_string(index=False))

    # –– Highest predicted songs
    print("\nSongs model predicted highest scores for (OOF predictions):")
    max_results = results.sort_values("predicted", ascending=False).head(15)
    print(max_results[["title", "artist", "score", "predicted", "residual", "pred_std"]].to_string(index=False))

    # ── Built-in feature importances (train on full data for this)
    taste.fit_scores(df)
    feats = fold_features(df, taste)
    rf_pipe.fit(feats, target)
    pre   = rf_pipe.named_steps["pre"]
    model = rf_pipe.named_steps["model"]
    feat_names = list(pre.get_feature_names_out())
    importances = pd.Series(model.feature_importances_, index=feat_names).sort_values(ascending=False)

    print("\nTop 20 feature importances (Random Forest, trained on full data):")
    print(importances.head(20).round(4).to_string())

    return results


# ── 9. SHAP feature importance (best model) ───────────────────────────────────

def shap_analysis(pipe, features_df: pd.DataFrame, target: pd.Series, model_name: str):
    try:
        import shap
        import matplotlib.pyplot as plt

        pipe.fit(features_df, target)
        X_transformed = pipe.named_steps["pre"].transform(features_df)

        all_names = list(pipe.named_steps["pre"].get_feature_names_out())

        model = pipe.named_steps["model"]
        explainer = shap.TreeExplainer(model)
        shap_values = explainer.shap_values(X_transformed)

        mean_abs = np.abs(shap_values).mean(axis=0)
        shap_df = (
            pd.Series(mean_abs, index=all_names)
            .sort_values(ascending=False)
            .reset_index()
        )
        shap_df.columns = ["feature", "mean_|shap|"]
        print(f"\nSHAP feature importances — {model_name} (mean |SHAP value|):")
        print(f"{'Rank':<5} {'Feature':<40} {'Mean |SHAP|':>12}")
        print("─" * 60)
        for rank, (_, row) in enumerate(shap_df.iterrows(), 1):
            print(f"{rank:<5} {row['feature']:<40} {row['mean_|shap|']:>12.5f}")

        plt.figure(figsize=(10, 7))
        shap.summary_plot(shap_values, X_transformed, feature_names=all_names,
                          show=False, max_display=20)
        plt.title(f"SHAP Feature Importance — {model_name}")
        plt.tight_layout()
        plt.savefig("shap_importance.png", dpi=150)
        print(f"\nSHAP plot saved → shap_importance.png")
    except ImportError:
        print("\nshap not installed — run: pip install shap")
    except Exception as e:
        print(f"\nSHAP failed: {e}")


# ── 10. Prediction helper ─────────────────────────────────────────────────────

def train_and_predict(df: pd.DataFrame, target: pd.Series, taste: TasteModel):
    """Train the best model on all data and return a DataFrame with predictions."""
    taste.fit_scores(df)
    feats = fold_features(df, taste)
    pipe = get_models()["LightGBM"]
    pipe.fit(feats, target)

    df_out = df[["song_id", "title", "artist", "album_name", "genre", "score"]].copy()
    df_out["predicted_score"] = pipe.predict(feats).round(2)
    df_out["residual"] = (df_out["score"] - df_out["predicted_score"]).round(2)
    return df_out.sort_values("residual", key=abs, ascending=False)


# ── 11. Backend integration (train / predict for an album) ───────────────────
# No model cache: the nightly worker retrains per user per run (~1–2 min), so
# artifact management (per-user .pkl files, staleness keys) buys nothing.


class UserModel:
    """A user's fitted library: training frame, taste model, and pipeline.
    taste.extend() calls during prediction accumulate, so cluster-based
    features (and replay cluster means) stay available for unseen artists.

    `scale` records what the frame's score-derived columns mean. A model fit on
    one user holds their raw 1–10 ratings ("raw"); the pooled model holds
    per-user z-scores ("z"). Callers that read replay_value or theme off the
    frame must check, via `raw_frame` — a z-scored replay read as a 1–10 value
    lands near the bottom of the clamp for almost every album.
    """
    def __init__(self, user_id: int, df: pd.DataFrame, taste: TasteModel, pipe,
                 scale: str = "raw"):
        self.user_id = user_id
        self.df = df
        self.taste = taste
        self.pipe = pipe
        self.scale = scale

    def predict_frame(self, df_pred: pd.DataFrame) -> np.ndarray:
        """Per-song predictions for one album's frame, on this model's own
        output scale. The single point every model variant has to implement."""
        # Albums are placed per-model; artists are placed once on the shared
        # map, so every user sees the same assignment regardless of when their
        # model runs. That ordering dependence is what made a rerun with the
        # user list reversed produce different predictions.
        self.taste.extend(df_pred)
        self.taste.extend_artists(df_pred)
        return self.pipe.predict(fold_features(df_pred, self.taste))

    @property
    def raw_frame(self) -> pd.DataFrame | None:
        """The training frame, but only when its factor columns are on the
        user's own 1–10 scale. None means "don't read ratings off me"."""
        return self.df if self.scale == "raw" else None

    @property
    def source(self) -> str:
        return "personal"


class CalibratedModel:
    """A pooled model plus the mapping from its z-score output onto one user's
    scale. Same shape as the userbase's taste, positioned on the user's ruler.
    """
    def __init__(self, inner: UserModel, user_id: int, mu: float, sd: float):
        self.inner = inner
        self.user_id = user_id
        self.mu = mu
        self.sd = sd

    @property
    def df(self):
        return self.inner.df

    @property
    def taste(self):
        return self.inner.taste

    @property
    def raw_frame(self):
        """None: the pooled frame's factor columns are per-user z-scores, so
        nothing may read replay or theme values off it."""
        return None

    def predict_frame(self, df_pred: pd.DataFrame) -> np.ndarray:
        return self.inner.predict_frame(df_pred) * self.sd + self.mu

    @property
    def source(self) -> str:
        return "pooled"


class BlendedModel:
    """Personal model weighted against the calibrated pooled one.

    `weight` is the share given to the personal model. It ramps with the
    user's rated-song count so a library that has only just become fittable
    leans on the userbase, and one that stands on its own is left alone —
    at full weight this is exactly the personal model, unchanged.
    """
    def __init__(self, personal: UserModel, pooled: CalibratedModel, weight: float):
        self.personal = personal
        self.pooled = pooled
        self.weight = weight
        self.user_id = personal.user_id

    @property
    def df(self):
        return self.personal.df

    @property
    def taste(self):
        return self.personal.taste

    @property
    def raw_frame(self):
        return self.personal.raw_frame

    def predict_frame(self, df_pred: pd.DataFrame) -> np.ndarray:
        w = self.weight
        return (w * self.personal.predict_frame(df_pred)
                + (1 - w) * self.pooled.predict_frame(df_pred))

    @property
    def source(self) -> str:
        return f"blend({self.weight:.2f} personal)"


def fit_user_model(con, user_id: int = 1, clusters=None) -> UserModel | None:
    """Train the song score model on one user's rated+analyzed songs only."""
    df = prepare_frame(load_data(con, user_id))
    if len(df) < 20:
        print(f"[song_score_model] user {user_id}: only {len(df)} training songs — need ≥20")
        return None

    taste = fit_taste_full(df, clusters=clusters)
    feats = fold_features(df, taste)

    models = get_models()
    for model_name in ("LightGBM", "XGBoost", "RandomForest"):
        if model_name not in models:
            continue
        try:
            pipe = models[model_name]
            pipe.fit(feats, df["score"])
            print(f"[song_score_model] user {user_id}: trained {model_name} on {len(df)} songs")
            return UserModel(user_id, df, taste, pipe)
        except Exception as e:
            print(f"[song_score_model] {model_name} failed ({e}), trying next")
    return None


def fit_pooled_model(con, clusters=None) -> UserModel | None:
    """One model over the whole userbase, trained on per-user z-scores.

    This is the cold-start prior: it cannot know a given user's taste, but it
    knows how audio maps to *a* listener's scores, which is enough to make
    predictions vary by album instead of collapsing to one constant.
    """
    df = prepare_frame(load_pooled_data(con))
    if len(df) < 20:
        print(f"[song_score_model] pooled: only {len(df)} training songs — need ≥20")
        return None

    taste = fit_taste_full(df, clusters=clusters)
    feats = fold_features(df, taste)
    for model_name in ("LightGBM", "XGBoost", "RandomForest"):
        models = get_models()
        if model_name not in models:
            continue
        try:
            pipe = models[model_name]
            pipe.fit(feats, df["score"])
            print(f"[song_score_model] pooled: trained {model_name} on {len(df)} songs")
            return UserModel(0, df, taste, pipe, scale="z")
        except Exception as e:
            print(f"[song_score_model] pooled {model_name} failed ({e}), trying next")
    return None


# Rated+analyzed songs at which the personal model stands entirely on its own.
# Below it the personal model is blended with the pooled prior in proportion to
# how much data backs it; above it nothing changes for that user.
FULL_PERSONAL_SONGS = 1300


def fit_for_user(con, user_id: int, pooled: UserModel | None = None,
                 clusters=None):
    """The right song model for one user, whatever their library size.

      • enough songs to fit their own and past FULL_PERSONAL_SONGS → personal
      • enough to fit their own, but not that many                 → blended
      • too few to fit anything                                    → pooled
      • no pooled model either (empty DB)                          → None

    Returns any of UserModel / BlendedModel / CalibratedModel — all of which
    answer `predict_frame`, so callers don't branch.
    """
    n = con.execute(text(
        "SELECT COUNT(*) FROM song s JOIN album a ON a.id = s.album_id"
        " JOIN trackaudio ta ON ta.track_id = s.track_id"
        " WHERE a.user_id = :uid AND s.score IS NOT NULL AND ta.bpm IS NOT NULL"),
        {"uid": user_id}).scalar() or 0

    personal = fit_user_model(con, user_id, clusters=clusters) if n >= 20 else None
    if personal is not None and n >= FULL_PERSONAL_SONGS:
        print(f"[song_score_model] user {user_id}: personal model ({n} songs)")
        return personal

    if pooled is None:
        pooled = fit_pooled_model(con, clusters=clusters)
    if pooled is None:
        return personal  # nothing to blend with; personal or nothing

    mu, sd = user_score_scale(con, user_id)
    calibrated = CalibratedModel(pooled, user_id, mu, sd)

    if personal is None:
        print(f"[song_score_model] user {user_id}: pooled model, calibrated to "
              f"mu={mu:.2f} sd={sd:.2f} ({n} songs — too few to fit their own)")
        return calibrated

    weight = min(1.0, n / FULL_PERSONAL_SONGS)
    print(f"[song_score_model] user {user_id}: blended, {weight:.0%} personal "
          f"({n}/{FULL_PERSONAL_SONGS} songs)")
    return BlendedModel(personal, calibrated, weight)


def train_model(con, user_id: int = 1):
    """Legacy-shaped wrapper: returns (pipeline, n_training_songs)."""
    um = fit_user_model(con, user_id)
    return (um.pipe if um else None), (len(um.df) if um else 0)


_ALBUMS_SQL = text(f"""
    SELECT s.id AS song_id, s.title, s.artist,
           a.artist AS album_artist,
           a.id AS album_id, a.album_name, a.genre,
           a.sub_genre1, a.sub_genre2, a.sub_genre3, a.year,
           a.theme, a.replay_value, a.production, a.distinctness,
           {_AF_SELECT}, s.track_id
    FROM song s
    JOIN album a ON a.id = s.album_id
    JOIN trackaudio af ON af.track_id = s.track_id
    WHERE s.album_id = ANY(:album_ids) AND af.bpm IS NOT NULL
""")


def _album_frame(con, album_id: int) -> pd.DataFrame | None:
    rows = con.execute(_ALBUM_SQL, {"album_id": album_id}).fetchall()
    if not rows:
        return None
    df_pred = prepare_frame(pd.DataFrame(rows, columns=_PREDICT_COLS))
    return None if df_pred.empty else df_pred


def album_frames(con, album_ids: list[int]) -> pd.DataFrame | None:
    """One prepared frame covering many albums at once, `album_id` intact so
    callers can group predictions back per album.

    Scoring a whole catalog for every user is a query-count problem before it
    is a compute problem: per-album loading would be one round trip per album
    per user, where this is one round trip total and one vectorised predict
    per user.
    """
    if not album_ids:
        return None
    rows = con.execute(_ALBUMS_SQL, {"album_ids": list(album_ids)}).fetchall()
    if not rows:
        return None
    df_pred = prepare_frame(pd.DataFrame(rows, columns=_PREDICT_COLS))
    return None if df_pred.empty else df_pred


_BIN_SQL = text(f"""
    SELECT -bt.id AS song_id, bt.title, e.artist,
           e.artist AS album_artist,
           -e.id AS album_id, e.album_name, NULL AS genre,
           NULL AS sub_genre1, NULL AS sub_genre2, NULL AS sub_genre3, e.year,
           NULL AS theme, NULL AS replay_value, NULL AS production, NULL AS distinctness,
           {_AF_SELECT}, bt.track_id
    FROM bintrack bt
    JOIN binentry e ON e.id = bt.entry_id
    {COUNTING_ENTRY_JOIN}
    JOIN trackaudio af ON af.track_id = bt.track_id
    WHERE bt.entry_id = ANY(:entry_ids) AND af.bpm IS NOT NULL
""")


def bin_frames(con, records: list[dict]) -> pd.DataFrame | None:
    """album_frames for bin records nobody holds a copy of (BinTrack rows with
    audio), shaped like a copy's: the album id is the entry's id negated, so it
    can't meet a real album, and song ids are negated BinTrack ids. `records`
    are catalog rows carrying `bin_entry_id`, `genre` and `year`, which fill
    the meta columns; a record has no factor ratings (nobody rated it), so the
    album clustering imputes them as it does any unseen album's."""
    if not records:
        return None
    rows = con.execute(_BIN_SQL, {"entry_ids": [r["bin_entry_id"] for r in records]}).fetchall()
    if not rows:
        return None
    df = pd.DataFrame(rows, columns=_PREDICT_COLS)
    meta = {-r["bin_entry_id"]: r for r in records}
    df["genre"] = df["album_id"].map(lambda a: meta[a]["genre"])
    df["year"] = df["album_id"].map(lambda a: meta[a]["year"])
    df_pred = prepare_frame(df)
    return None if df_pred.empty else df_pred


def predict_song_mean(con, um, album_id: int) -> float | None:
    """Predict one album's mean song score with an already-fitted model.

    `um` is any of UserModel / BlendedModel / CalibratedModel."""
    df_pred = _album_frame(con, album_id)
    if df_pred is None:
        return None
    return float(np.mean(um.predict_frame(df_pred)))


def predict_for_album(con, album_id: int) -> float | None:
    """Self-contained single-album prediction (fits the album owner's model
    from scratch — prefer fit_for_user + predict_song_mean for batches)."""
    row = con.execute(text("SELECT user_id FROM album WHERE id = :id"),
                      {"id": album_id}).fetchone()
    if not row:
        return None
    um = fit_for_user(con, row[0] or 1)
    if um is None:
        return None
    avg = predict_song_mean(con, um, album_id)
    if avg is not None:
        print(f"[song_score_model] album {album_id}: avg={round(avg, 3)} ({um.source})")
    return avg


def repredict_all_song_means(con, user_id: int = 1, um=None,
                             recompute_composites: bool = True) -> dict:
    """Refresh predicted_song_mean for every one of the user's unrated albums
    (to_listen + listening) that has analyzed audio.

    This is the post-rating pipeline: run it whenever the user rates an album
    so predictions absorb the new data. Pass a prefitted model to reuse across
    pipeline stages (the nightly worker does); the worker also passes
    recompute_composites=False because it runs its own composite stage."""
    albums = con.execute(text(
        "SELECT id FROM album WHERE status IN ('to_listen', 'listening')"
        " AND user_id = :uid ORDER BY id"), {"uid": user_id}).fetchall()

    if um is None:
        um = fit_for_user(con, user_id)
    if um is None:
        return {"updated": 0, "skipped": len(albums)}

    updated, skipped = 0, 0
    for (album_id,) in albums:
        mean = predict_song_mean(con, um, album_id)
        if mean is None:
            skipped += 1
            continue
        con.execute(
            text("UPDATE album SET predicted_song_mean = :mean WHERE id = :id"),
            {"mean": round(mean, 4), "id": album_id},
        )
        updated += 1

    con.commit()
    print(f"[song_score_model] user {user_id}: repredicted {updated} unrated albums "
          f"({skipped} skipped, no analyzed audio)")

    if recompute_composites:
        try:
            from theme_predictor.predict_single import recompute_all_predictions
            recompute_all_predictions()
        except Exception as e:
            print(f"[song_score_model] composite recompute failed: {e}")

    return {"updated": updated, "skipped": skipped}


# ── 12. Main ──────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
    from backend.database import engine

    print("Loading data…")
    with engine.connect() as _con:
        df_raw = load_data(_con)
    print(f"  {len(df_raw):,} songs with scores and audio features")

    df = prepare_frame(df_raw)
    print(f"  {len(df):,} songs after dropping incomplete rows")
    target = df["score"]

    # ── Clustering diagnostics + sanity check
    cluster_diagnostics(df)
    taste = TasteModel().prepare(df).fit_clusters()
    print_cluster_members(df, taste)

    # ── Evaluate all models under each CV scheme
    splits = make_splits(df)
    for cv_label, cv_splits in splits.items():
        print(f"\nEvaluating models — {cv_label}…")
        evaluate(df, target, taste, cv_splits, cv_label)

    album_splits = splits["GroupKFold (album)"]

    # ── Random Forest deep-dive
    print("\nRunning Random Forest deep-dive…")
    rf_results = rf_deep_dive(df, target, taste, album_splits)

    # ── LightGBM full-data predictions (underrated / overrated)
    print("\nTraining LightGBM on full dataset for residual analysis…")
    predictions = train_and_predict(df, target, taste)

    print("\nSongs the model scored much higher than you did (possible underrates):")
    underrated = predictions[predictions["residual"] < -1.5].sort_values("residual")
    print(underrated[["title", "artist", "score", "predicted_score", "residual"]].head(15).to_string(index=False))

    print("\nSongs you scored much higher than the model expected (possible overrates):")
    overrated = predictions[predictions["residual"] > 1.5].sort_values("residual", ascending=False)
    print(overrated[["title", "artist", "score", "predicted_score", "residual"]].head(15).to_string(index=False))

    # ── SHAP analysis on LightGBM
    print("\nRunning SHAP analysis on LightGBM…")
    taste.fit_scores(df)
    shap_analysis(get_models()["LightGBM"], fold_features(df, taste), target, "LightGBM")

    print("\nDone.")
