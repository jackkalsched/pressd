# worker/CLAUDE.md

Source of truth for the scheduled jobs and the ML pipeline: predictions, new releases, cover and
tracklist fills, the Claude integration, external data sources and the deeper-stats card. Loads when
you touch `worker/`. The audio ingest is in `.claude/rules/audio-ingest.md`; taste overlap's nightly
stage and health job in `.claude/rules/taste-overlap.md`; bin imports and blurbs in
`.claude/rules/bins.md`; the tracklist merge in `.claude/rules/upcoming-and-tracklists.md`.
Every family file and what loads it is listed in the root `CLAUDE.md`'s index ("The family"), which
is always loaded.

## Commands (from the repo root, after `pip install -r requirements-worker.txt`)

```bash
python -m worker.nightly_predict                         # all eligible users
python -m worker.nightly_predict --user 1 --skip-llm --force
python -m worker.catalog_predict --dry-run
python song_score_model.py                               # retrain → song_score_model.pkl (broken, below)
python -m worker.fill_tracklists [--dry-run] [--limit N] # top up unsettled copies (daily, fill-covers.yml)
python -m worker.fill_covers [--dry-run]                 # look again for every coverless copy (daily)
python -m worker.refresh_upcoming_releases [--dry-run]   # daily, upcoming-releases.yml
python -m worker.refresh_new_releases                    # every 6h, new-releases.yml
python -m worker.set_cover ID URL [--dry-run]            # a cover by hand; every copy of the record gets it
python -m worker.deep_stats ID|"name" [--user 1] [--out DIR] [--html]
python -m worker.import_bin data/bins/<slug>.csv [--dry-run] [--set RANK DEEZER_ID]
python -m worker.backfill_factors --bins [--dry-run]     # Claude's albumfactors for bin records lacking them
python -m worker.bin_blurbs <slug> [--dry-run] [--force]
python -m worker.taste_evaluate --out PATH [--pairs 1:84,1:12]   # names users: keep the output local
python -m worker.taste_nightly --dry-run
python -m worker.taste_health --dry-run [--report PATH]
```

Workflows (`.github/workflows/`): `nightly-predict.yml` (started by the Mac's ingest via
`workflow_dispatch`; its cron is a fallback with `--skip-if-ran-within 20`; also the `audio-health`
and `taste-health` jobs), `new-releases.yml` (every 6h), `upcoming-releases.yml` (daily 04:40 UTC),
`fill-covers.yml` (03:40 PT: `fill_tracklists` then `fill_covers`). **The repo is public**: nothing
per-user may be published from Actions (no artifact, file or names in the log); it stays in
`workerrun` rows. Every job logs a `workerrun` row (`worker/runlog.py`).

## The prediction pipeline (`nightly_predict.py`)

**Governing rule: every stage that measures an album is shared across the userbase and paid for
once; every stage that decides what a person thinks of it is fitted per user.**

1. **Song model** (`song_score_model.py`): LightGBM over Essentia audio features plus leave-one-out
   cluster taste features. `fit_for_user` ramps between a personal model and the pooled userbase
   model *calibrated onto the user's scale*: personal alone at ≥ `FULL_PERSONAL_SONGS` (1300) rated
   songs with audio, pooled below 20, a weighted blend between. Three classes, one `predict_frame`
   interface, so callers never branch.
2. **Album analysis**: Claude measures each album **once, globally**, into `albumfactors` (five
   theme axes plus distinctness). No album is sent twice; no user's name is in the prompt.
3. **Per-user factors** (`theme_predictor/personalize.py`): a **pure-stdlib** ridge over those axes
   fitted on the user's own theme ratings, blended with a pooled prior (`RIDGE_LAMBDA = 25`,
   `THEME_BLEND_K = 25`). Stdlib is a hard constraint: the **web service** imports this module and its
   requirements have no numpy.
4. **Replay** (`predict_replay_all`): 0.5 × the user's own mean for the artist + 0.5 × their mean
   over that artist's cluster-mates on the global map. `replay_tier` records which tier answered
   (`mates` / `global` / `own` / `genre`); a `global` value is a much weaker claim.
5. **Composite** via `backend.scoring`, the same function that scores a rated album.
6. **Catalog-wide** (`catalog_predict.py`): every album anyone has added **and every bin record**
   (`bin_records`, `catalog_frame`) into `albumprediction`, keyed `(user_id, album_key)`, which is
   what lets `/discover/picks` recommend a record the user has never heard of. A song bin's songs also
   get a per-song prediction (`songprediction`, `(user_id, track_id)`), the mean of that recording's
   rows in the same frame (the frame carries `track_id` for this, never as a feature).

**No audio, no prediction.** The song model's features are audio plus three taste features (the
user's leave-one-out artist mean, their mean over the artist's cluster-mates, and over the album's
cluster). A record joins the catalog only once one of its songs is analysed. Predicting from metadata
alone was refused: the model never trained without audio, and imputing every song to the median
sound makes every track identical.

**`MIN_RATED_ALBUMS = 10`** (`backend/scoring.py`) gates all output, enforced where predictions are
made (here, and the import-time `_queue_predictions` thread in `backend/routers/albums.py`) and where
they're served (`backend/CLAUDE.md`). Below 10 the blend is almost entirely pooled, and while the
userbase is small the pool is largely one person's taste. The tutorial and both For You countdowns
quote it: change both.

**Run order and skips.**
- Before anything, `rescore_library_scores` recomputes every stored album score against the current
  userbase prior (logged as `rescore_scores`; a `--user` run rescores only that user).
- Users whose rating counts haven't moved since their last run are skipped, but their album rows
  still sync (`sync_predictions_to_albums`), **unless the catalog holds records they have no
  prediction for** (`catalog_gap`: a newly analysed bin record, anyone's new import, a song bin's
  song); then only the catalog stage runs (`catalog_only`, logged as a `catalog_predict` run).
- Each user runs in its own try/except and logs to `workerrun`.
- Taste overlap runs right after the artist map persists, in its own try/except and `workerrun` row
  (`taste_overlap`), skipped on `--user` runs.
- The run measures missing `albumfactors` for bin records before reading the theme axes
  (as `backfill_factors --bins` does), so a new bin is measured on its first night.

⚠️ `song_score_model.ARTIST_K = 12` and `worker/artist_clusters.ARTIST_K = 18` are **different
constants with the same name** for different clusterings.
⚠️ `TrackAudio.source`: never mix `yt_full` and `preview_30s` between training and prediction;
30-second preview features shift.
**Known defect:** `python song_score_model.py` crashes. Its `__main__` builds `TasteModel()` without
`clusters=`, so `_ensemble_sim` fails on an empty `np.vstack`. `fit_for_user` passes it, so the
nightly worker is unaffected.

**`artist_clusters.py`**: one global KMeans over every artist with analysed audio. The matrix holds
audio centroid, genre one-hot and subgenre multi-hot and **no scores, ratings or user ids**:
membership must not depend on anyone having rated the artist, or it excludes exactly the artists the
feature exists for.

## The Claude integration

There is no vector RAG and no embedding search. "Retrieval" means few-shot anchors from ratings
(`global_factors._anchor_examples`: one example per score band, preferring the same genre).

| Call site | Runs | Model | Cached |
|---|---|---|---|
| `theme_predictor/theme_analysis.analyze_theme` | nightly worker | `LLM_MODEL` (`THEME_LLM_MODEL`, default `claude-haiku-4-5-20251001`) | `albumfactors`, once per album ever |
| `theme_predictor/distinctness_predictor.predict_distinctness` | nightly worker | same | same row |
| `theme_predictor/corpus.py` (the album corpus) | nightly worker | same | `AlbumCorpus` table + `corpus/*.json` |
| `backend/routers/albums._classify_genre_claude` | web, background thread on import | `claude-haiku-4-5-20251001` | once per record (genre_sync) |
| `generate_genres_lastfm.py` | genre fallback / backfill | `claude-haiku-4-5-20251001` | writes the album |
| `backend/routers/stats.analysis` | **web, synchronous, unbounded** | `claude-haiku-4-5-20251001` | **no** (P10) |
| `worker/bin_blurbs.py` | by hand | `claude-opus-5-5` (effort low, 20 a request) | `data/bins/<slug>.blurbs.json` |

- **The theme measurement asks "what is true about this record?", never "what would a user score
  it?"**, and returns five axes, each 1–10: `narrative_arc`, `concept_unity`,
  `emotional_throughline`, `sequencing_intent`, `lyrical_depth`. Axes rather than one number because a
  tight concept with thin writing and a sprawling record with great writing would land on the same
  number for opposite reasons, and two users who weigh those differently can't both be served by it.
  The axis set was chosen by leave-one-out MAE; a greedy pick fit better and was rejected for drifting
  toward "album quality".
- ⚠️ **`THEME_AXES` is the feature vector's column order.** Append at the end; never reorder; never
  remove one without re-analysing every album and refitting every model.
- `temperature=0.0` for measurements (reproducible); the corpus prompt uses 0.3. Prompt input is
  bounded (corpus analysis truncated to 1400 chars, anchor examples short). `ensure_global_factors`
  is idempotent: the second caller for an album pays nothing.
- **Connection discipline:** `global_factors.analyze_album` exists so a bulk run holds a DB
  connection only for the write, never across the API calls; the session pooler's 15 clients are
  shared with production. Same rule in `bin_blurbs` and every worker.
- **Failures:** `analyze_theme` **raises** rather than returning an error string, so an exhausted
  budget can't look like an album with nothing to say. A **partial** axes block is rejected outright:
  an imputed axis is indistinguishable from a measured one downstream. `store_global_factors` uses
  `COALESCE` throughout, so nulls never overwrite stored values.
- `anthropic` is pinned to 0.44.0 (root `CLAUDE.md`): 1.x removed `temperature`.

## New releases (`refresh_new_releases.py` → `backend/new_releases.py build()`)

Every 6h in GitHub Actions:
1. AOTY this-week scrape (ranked by rater count). Tried first, one request, but behind a Cloudflare
   challenge, so in practice `[]`. Nothing tries to get past the challenge.
2. ListenBrainz fresh releases (every album + EP of the last 7 days) ∪ Apple Music most-played albums
   released in the window (for big records MusicBrainz hasn't listed yet).
3. Last.fm `album.getinfo` listeners for each, paced 4.5/s; ListenBrainz's own `listen_count` is 0
   for fresh releases, so it can't rank. Last.fm listeners track AOTY's own weekly lists closely;
   the old Deezer-fans fallback didn't.
4. Top 45 resolved on Deezer for importable ids; 30 stored in `cachedfeed`.

A thin list fails the run (exit 1, `workerrun` `error`) rather than overwrite the last good one; the
row carries `lastfm`, a count of every lookup outcome, so a "too few releases" failure says what
Last.fm did. `GET /discover/new-releases` serves the memory copy (re-read every 30 min), then the
`cachedfeed` row while under 3 days old, then `quick_build` (Apple's recent most-played padded with
Deezer's chart, ~4s, stored) only with no recent row, then any older row; 502 only with nothing
stored. The page never waits on an outside source.

## Covers (`backend/covers.py`, `fill_covers.py`, `set_cover.py`)

A copy saved without a cover is looked for again: another copy of the record, then Deezer, iTunes,
and MusicBrainz + the Cover Art Archive, each hit checked with `same_album`. Runs in the background
right after an import (`albums._queue_cover_fill`), daily in `fill-covers.yml` after
`fill_tracklists`, and via `POST /albums/enrich-covers` from web's Library. The Archive can know a
cover before it serves it (a 500 on the image), so the check GETs the image and keeps only a real
one, and falls back from the release group's image to each release's. What no catalog has is set by
hand with `set_cover.py` (checked to be an image, written to every copy). A coverless copy is often a
misspelt name: correct the name first. Archive covers are stored as the `_thumb500` copy
(`front-500`), never the uploaded original. Display sizing: `.claude/rules/design-cross-platform.md`.

## External data

| Source | Used for | Key | Cache |
|---|---|---|---|
| iTunes | search, tracklist, covers | none | in-proc 600s |
| Deezer | search, tracklist, covers, artist photos, release resolution | none | in-proc + `ArtistMeta` |
| MusicBrainz | search (release groups), tracklist, upcoming releases | none, UA | in-proc 600s |
| Cover Art Archive | covers for MB hits, stored as the 500px thumbnail | none | via MB result |
| Last.fm | listener counts (search prior, new-release and upcoming ranking), genre tags | `LASTFM_API_KEY` (web + GitHub secret) | in-proc 600s; rankings stored |
| ListenBrainz | new-release candidates; upcoming (`future=true`, 90-day windows) | none, UA | stored lists |
| Wikipedia (MediaWiki API) | upcoming: "List of {year} albums", parsed from wikitext | none, UA | stored list |
| Apple Music RSS | most-played albums this week | none | stored list |
| albumoftheyear.org | new releases, tried first; Cloudflare-blocked | none | — |
| Discogs | artist discographies (`/aoty/*`, no client left) | `DISCOGS_TOKEN` | `ArtistMeta.albums_json` |

Not integrated: Spotify (removed), fanart.tv (rejected). Search and artist-photo specifics:
`backend/CLAUDE.md`.

## The deeper-stats card (`deep_stats.py`)

Jack's end card for album-review videos: a creator tool, deliberately in neither app. Read-only,
drawn by headless Chrome. Needs `.env`, Google Chrome in `/Applications`, and a connection for fonts
and cover. `python3.13 -m worker.deep_stats "kid a"` searches user 1's rated albums by name (a name
matching several lists them with ids and exits 1; pass the id) and prints the PNG's path,
`export/deep-stats/<album>.png` (`export/` is untracked). 1080×1920: cover, title, bang and skip rates
(AlbumDetail's figures) and score; every track as a bar with its score and a BANG/SKIP tag in a
right-aligned column (**`BANG`/`SKIP` restate `shared/src/types.ts`'s thresholds: change both**), a
green ▲ on the favourite (`top_song_id`, else the first top score) and a red ▼ on the least, a dashed
line at the owner's song average over their library; the album's percentile on a density curve of
the owner's album scores, the share below shaded; the four factors as histograms of the owner's
values with this album marked. Distributions leave out singles, as the library does. Playfair's
old-style numerals are kept on purpose.
