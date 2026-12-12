---
paths:
  - "backend/bins.py"
  - "backend/user_bins.py"
  - "backend/routers/bins.py"
  - "backend/tracklink.py"
  - "worker/import_bin.py"
  - "worker/bin_blurbs.py"
  - "worker/catalog_predict.py"
  - "data/bins/**"
  - "shared/src/binSort.ts"
  - "frontend/src/pages/Bin.tsx"
  - "frontend/src/pages/Bins.tsx"
  - "frontend/src/components/*Bin*.tsx"
  - "frontend/src/lib/bins.ts"
  - "frontend/src/lib/useSlideRows.ts"
  - "mobile/app/bins/**"
  - "mobile/components/*Bin*.tsx"
  - "mobile/lib/bins.ts"
  - "tests/test_bin*.py"
  - "tests/test_user_bins.py"
---

# Bins

Source of truth for bins: curated and user bins, blurbs, matching, surfaces, and bin records in
predictions. Loads when you touch a bin file on any side. Every family file is listed in the root
`CLAUDE.md`'s index.

A bin is a themed collection of records (`item_type` album) or songs (`item_type` song). Pressd's
own are `kind` curated (`owner_id` null); anyone's are `kind` user. **A bin is how the app learns
which albums to predict**, not a social surface: no likes, comments, follows or notifications (Jack's
decision). There is **no "add the whole bin"** (Jack's decision): records go in one at a time.

## Data

- `Bin`: slug, kind, `owner_id`, `item_type`, source name / link / date, `visibility`, `sort_order`,
  `cover_url`, `hidden_at`, description, `ranked`.
- `BinEntry`: position, the source's `rank`, the matched catalog's **primary artist** with the
  **list's own title** (so *Abbey Road* isn't "(2019 Mix)"), `subject_key`, Deezer id, cover, the
  resolved album as `tracklist_json` (`/search/resolve`'s shape), `note`, `song_title` /
  `track_id` on a song entry.
- `BinTrack`: one row per song of an entry's tracklist (`entry_id`, `position`, title, `track_id`).
- `BinCover`, `BinReport`, `BinView`; `SongPrediction` for song bins.
- **An entry is a record, never a copy.** A caller's progress and per-row state join their copies on
  `subject_key`, so any edition counts (rated = done; listening and To Listen shown as such).

## ⚠️ Every album in a bin is considered for every user's predictions (Jack's rule)

User bins included, private ones too; the one exception is a bin hidden by reports. The nightly
`catalog_predict` must score bin records into `albumprediction` whether or not anyone has added them,
so a bin's order and `/discover/picks` can offer them. How:

1. **Tracks:** an entry's stored tracklist is linked to `Track`s through
   `tracklink.link_bin_entries`, keyed exactly as the copy a bin's Add makes, so that copy (or any
   edition from search) links to the same tracks and their audio. A song entry's
   `BinEntry.track_id` is its song's track (`song_position`: `match_title`, then the letters without
   spaces, then the one title that opens with it). `import_bin` runs it after every write; the
   nightly ingest runs it as a backstop; idempotent. For a user bin it runs after the entry's commit
   on its own `engine.connect()` (it commits its connection); a failure is logged and the backstop
   links it a night later.
2. **Audio:** the ingest queues those tracks after every library track, curated bins' before user
   bins' (`b.kind <> 'curated'`), at most `BIN_TRACKS_PER_RUN` (700) a night
   (`tracks_needing_audio`), searched by the entry's artist and title, record by record. Capped
   because predictions start only when the ingest ends.
3. **Factors:** Claude's `albumfactors` by the entry's `album_key` (`albums_missing_factors` lists bin
   records after the library's, skipping one a measured copy stands for; `backfill_factors --bins`;
   the nightly run does the same first).
4. **Catalog:** `catalog_predict.catalog_albums` adds `bin_records`: one per `subject_key` with
   analysed audio that no catalog copy covers, `album_id` the entry's id negated, genre the catalog's
   or, for "Alternative", the artist's usual genre on Pressd; `song_score_model.bin_frames` builds its
   songs' frame. A record with no analysed song waits (no audio, no prediction).

**What counts:** one rule, `user_bins.COUNTING_ENTRY_JOIN` (`JOIN bin b … b.hidden_at IS NULL`), is in
every reader of `binentry`: `tracklink.link_bin_entries` and its song-entry backfill,
`catalog_predict.bin_records` and `song_bin_tracks`, `audio_ingest.tracks_needing_audio`,
`nightly_predict.catalog_gap` (else a hidden bin's songs force the catalog stage every night) and
`song_score_model.bin_frames`. **A new reader of `binentry` joins it.**

`GET /bins/{slug}`'s `predicted_score` is the record's, by `album_key`, else by subject key when
another edition's copy stands for it; on a song bin, the song's own (`SongPrediction`, one decimal).
Shown only when `predictions_unlocked`.

## Curated bins and the import tool (`worker/import_bin.py`, `backend/bins.py`)

- Written only by `import_bin` from `data/bins/<slug>.csv` (the list as printed) + `<slug>.json`
  (title, source, `overrides`). Reusable for every list.
- Album matching (`bins.pick_release`): `same_album`, then the exact artist (a substring credit let a
  ukulele tribute pass for *Revolver*), then album or EP over compilation, the standard edition over
  deluxe / edited / anniversary, the list's year within one, fewest tracks; never a single.
- Song matching (`bins.pick_song_release`), by Deezer track search: the track's and the album's
  artist (never a various-artists sampler), the title by `match_title`, then the studio take, a
  non-collection album over hits / best-of / Christmas sets, the album over the single, the list's
  year, the earliest. It stores the album the song came out on: `song_title` is the song (the list's
  spelling); `album_name` / `subject_key` / `tracklist_json` the album.
- The dry run lists doubtful rows; `--set RANK DEEZER_ID` pins one into the JSON's `overrides`. A
  credit of several acts is written "A and B" so the lead-artist search finds it; a bracketed guest is
  dropped from the title. An unmatched row is kept in place with nothing to add.
- **A run that loses the network for any lookup writes nothing and exits 1** (`NETWORK_FAILURES`), so
  a dropped connection can't store a bin full of holes.
- Current curated bins: Apple Music *100 Best Albums* (credited by name, not linked; no Apple artwork
  or blurbs; pinned: *Exile on Main St.*, *The Velvet Underground & Nico*); Rolling Stone *The 200
  Greatest Rock Songs of the 21st Century So Far* (song bin); Pitchfork *The 100 Best Songs of 2026*
  (song bin, `sort_order` 2; pinned: "Autosmile" by an artist named only by a symbol, Cameron Winter's
  "Emperor XIII in Shades", ksuuvi's "shake n bake", Eliana Glass's "On the Way Down" on *E at Home*;
  two rows have no Deezer match: Los Thuthanaka's "Quta (capo-kullawada)" and Tomeka Reid Quartet's
  "dance! skip! hop!").

## Blurbs (`worker/bin_blurbs.py`)

Pressd's own sentence per entry (`BinEntry.note`, served as `blurb` on a curated bin), **never the
source's write-up**. Claude gets only the facts (artist, title, year, genre; a song's album) and
writes one factual line of at most ~22 words: no hype words, no quality talk, no "This album". They
live in `data/bins/<slug>.blurbs.json` by rank, versioned with the list; `import_bin` sets `note` from
that file on every re-import. The tool asks only for ranks the file lacks (`--force` redoes them);
correct one by editing the file and re-running. Read new blurbs for accuracy.

## Song entries (`bins.song_states`)

A song entry has no copy of its own: it is found on everyone's copies of the album by `match_title`.
Your score once given (status rated), else the album's place in your library. PRESSD is the plain
mean of everyone's scores for the song (one decimal). `track_id` when any copy holds it, so a tap opens
the album's Pressd page with the song highlighted (`track`). Progress counts scored songs. Rate now /
Add act on the album.

## User bins (`backend/user_bins.py`)

- Albums and EPs only. Limits: `MAX_ENTRIES` 100 a bin, `MAX_BINS_PER_USER` 25, `TITLE_MAX` 80,
  `DESCRIPTION_MAX` 500, `NOTE_MAX` 280 (a note per album; `BinEntry.note` is the user's `note` on
  theirs, and the payload carries `blurb` and `note` with the other null). `ranked` (the list's order is
  the rank). `visibility` **private** (default) or **published**; no unlisted level. Web restates the
  limits in `frontend/src/lib/bins.ts`, iPhone in `mobile/lib/bins.ts`: change all three.
- Never an unreleased album and never a single (`addable_release`; also refused on a "- Single" title
  or a future year with no date). One entry per record (`subject_key`), from the caller's library
  (`album_id`) or a resolved catalog release stored as `tracklist_json`, its numbers checked on the
  way in. Random slug (`new_slug`).
- Cover: the 2×2 of the first four albums, or an uploaded square (`BinCover`, `BIN_COVER_SIZE`
  800×800, base64 JSON `{data}` through `_normalize_image`; multipart would need `python-multipart`,
  which isn't installed). `DELETE` goes back to the mosaic.
- **Visibility** (`can_view`, and its SQL copies in `routers/bins.py` and
  `search_all.BIN_SEARCH_SQL`): the owner sees their own bin whatever its state; anyone else only a
  published, unhidden bin whose owner isn't blocked either way and which they haven't reported. Every
  other route is a 404, owner writes included, so a private bin can't be probed.
- **Reports:** `POST /bins/{slug}/report` (`BinReport`, one per person and bin, reason up to
  `DESCRIPTION_MAX`; Pressd's bins and your own can't be reported). The bin leaves the reporter's
  lists at once; `REPORTS_TO_HIDE` (5) distinct reporters set `hidden_at`.
- **Popularity** orders From the community (Jack's decision): distinct people who opened the bin in
  the last `POPULAR_DAYS` (30), the owner not counted (`BinView (bin_id, user_id)`, one row refreshed
  by `GET /bins/{slug}` for a user bin you don't own); ties and unopened bins newest first
  (`community_order`). The count is never sent.
- **Account deletion:** the user's reports and views go; **private bins are deleted whole** (reports,
  views, cover, `bintrack`, entries, bin, in that order); **published bins stay, ownerless**
  (`owner_id` null), credited as "a former Pressd member". Jack may prefer them deleted (one `DELETE`).
- `BIN_SEARCH_SQL` and the upsert / privacy paths are only covered by tests that never open a database:
  run them against a non-production Postgres before release.

## Endpoints (`routers/bins.py`, all behind `current_user`)

- `GET /bins?scope=curated|mine|community|for_you` → cards (the first four covers as a 2×2, the
  caller's `progress`); community leaves out your own. `owner=<id>` gives one person's (all of yours,
  or someone else's published ones) for a profile's Bins tab. `for_you` (`for_you_pick`): Pressd's
  first bin always, then random community bins (re-drawn per load), curated filling a shortfall.
- `GET /bins/{slug}`: each entry with `mine` `{id, status, score}`, `pressd_avg` / `pressd_raters`
  (the plain mean of rated copies, the community page's number), `predicted_score`; plus `owner`,
  `can_edit`, `description`, `ranked`.
- `POST /bins`, `PATCH` / `DELETE /bins/{slug}`; `POST /bins/{slug}/entries` (`album_id`, or a
  release); `PATCH` / `DELETE /bins/{slug}/entries/{id}`; `PUT /bins/{slug}/order` (`validate_order`:
  exactly the bin's own ids); `POST` / `GET` / `DELETE /bins/{slug}/cover` (the GET is
  unauthenticated, for `<img>`); `POST /bins/{slug}/report`.
- `POST /bins/{slug}/entries/{id}/add` `{status: listening | to_listen}` (Rate now / Add): makes a
  copy from the stored tracklist through `albums.create_copy` (no outbound call), or returns the copy
  already held in any edition. **The copy doesn't remember the bin** (Jack's decision).
- An entry write returns a partial `BinEntry` (no genre or Pressd figures): clients invalidate and
  refetch rather than replace cached entries.

## Surfaces (both platforms)

- **Bins page** (web `/bins`, `pages/Bins.tsx`; iPhone `app/bins/index.tsx`): sections from
  `binSections(bins, me)` (`shared/src/binSort.ts`): **Your bins**, **Pressd Official**, **From the
  community**, empty ones left out; New bin (web) / + (iPhone). Web draws each bin as a square
  `BinPoster` (the 2×2 is the whole card, title / source / progress in white over a dark fade, the
  Pressd chip top-right, two to four across).
- **For You's BINS** row: up to three `BinCard`s ("See all →"), the `for_you` scope. A Pressd bin's
  card has the full-colour mark on a cream chip in its collage's lower-right (`BinMosaic`'s `pressd`,
  `PressdBinBadge`).
- **A bin's page** (web `/bins/:slug`, `pages/Bin.tsx`; iPhone `app/bins/[slug].tsx`): a banner the
  width of the screen, the lead cover blurred into a wash with the first three covers fanned over it,
  ending in a hard edge (no fade into the page; literal dark colours in either appearance); then,
  centred, on a Pressd bin the bare Pressd mark, the title in Playfair, and **progress**
  (`BinProgress`): "22 of 100 rated" over a strip of one cell per record in the list's order, fifty to
  a row (`binCells`), green where rated, pale green where in your library. No source line and no
  average (Jack's decisions). On iPhone the back button floats on a dark disc and the status bar is
  light. Web shows two columns at `2xl`.
- **Sort by** (iPhone `AnchoredMenu`, web its own menu): the source's order, Pressd's order (the
  average), Most rated, Your rating, Not yet rated (unrated first, best predicted first, then rated by
  your score); Ascending / Descending, each order resetting to its own direction; a record with no
  number stays last either way (`sortBinEntries`, `BIN_SORT_DIR`). A change slides rows to their new
  place (`LayoutAnimation` on iPhone, a FLIP on web via `lib/useSlideRows.ts`); nothing moves under
  Reduce Motion.
- **Search** (`BinSearch`): a round magnifier beside Sort by on a bin's page, and on the Bins page
  (beside the title on iPhone, at the header's far right opening leftward on web). Opening it squishes
  Sort by to its ⇅ icon while the field grows; tapping the icon folds the search away (the page holds
  `open` / `onOpenChange`). It filters by title, song, artist, album, year or genre (or bins by title
  and source), ignoring case, accents and punctuation, every word required (`binEntryMatches`,
  `binCardMatches`).
- **Rows:** a large cover at the left edge (120pt iPhone, 152px web) with the rank in white Playfair
  Black lower-left; title, artist, year · genre (the genre its copies on Pressd carry most, else the
  catalog's); the figures (YOU leading once rated, PRESSD smaller in grey; reversed in Pressd's order;
  a RATINGS count leading in Most rated); while unrated, a star (Rate now; continues your copy) and a
  bookmark (save to library, filled once there). On web the figures and buttons are one group at the
  row's right edge and the middle holds the blurb or note (two lines, from `md`). iPhone shows no blurb
  (notes, yes). **A row always opens the record's Pressd page** (through your copy's id when you hold
  one, else by name), never anyone's own rating. Predicted figures are `PredictedScore`.
- **Editing:** web `NewBinDialog`, `BinEditor`, `AddToBinMenu`, `BannerCropper`'s square mode for a
  cover, `pages/Bin.tsx` opening in edit mode on `?edit=1` (a new bin), drag-to-reorder; iPhone
  `NewBinSheet`, `BinEditor` (reorder by arrows: a drag needs a gesture module this build lacks; in-
  flight writes counted so one landing never frees Done under another), `AddToBinSheet`. The editor
  sets title, description, ranked, visibility, cover, order, removal and a note per row, and adds
  albums from your library or a catalog search. `lib/bins.ts` (web) has `binByline`, `binErrorText`.
- **Add to bin** is on an album page (web's menu; iPhone's `FolderPlus` in the top bar, on your copy
  and the community view, not on FriendCompare), never inside the rating flow.
- Someone else's public bin reads like a curated one (progress, Sort by, search, Rate now / Add) with
  Report in a "…" menu. A profile's **Bins** tab (`ProfileBins`, after Rankings) lists them, with New
  bin on your own.
- Terms and Community Guidelines describe bins: change them with the product.

Not built: song bins by users, a Bins shelf in Library, copying a bin, "where Pressd disagrees".
