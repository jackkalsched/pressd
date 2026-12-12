---
paths:
  - "worker/audio_ingest.py"
  - "worker/audio_health.py"
  - "run_audio_ingest.sh"
  - "ops/launchd/**"
  - "tests/test_audio_queue.py"
---

# Audio ingest (phase A, on the Mac)

Source of truth for the nightly audio download and analysis: why it runs on the Mac, how launchd
schedules it, the queue, failure handling and its health check. Loads when you touch these files.
Every family file is listed in the root `CLAUDE.md`'s index. Prediction (phase B) is in
`worker/CLAUDE.md`.

## Why the Mac, and why a deploy clone

- yt-dlp is bot-blocked from datacenter IPs, so the ingest runs on the Mac. It **cannot be a
  self-hosted runner**: the repo is public, and a fork's pull request could run code on the machine
  holding `.env`.
- macOS privacy protection (TCC) denies launchd jobs access to `~/Desktop` (`Operation not
  permitted`, exit 126), and a working copy would run whatever branch is checked out. So
  `ops/launchd/install.sh` clones the repo over HTTPS (public; launchd has no SSH agent) into
  `~/Library/Application Support/pressd/ingest`, copies `.env` in at `0600`, and puts `nightly.sh`
  beside it. Each night `nightly.sh` fetches `origin/main`, checks it out detached and runs it:
  **merged code reaches the job with no reinstall; unmerged code never does.** Re-run `install.sh`
  after changing `.env`. The installer preflights under launchd first and refuses a target ref that
  lacks the canary-era ingest. `--uninstall` deletes the clone and its `.env` copy.
- Logs: `~/Library/Logs/pressd/audio-ingest.log`, unbuffered (`tail -f` follows it live);
  `workerrun` and `trackaudio` in Supabase are the durable record.
- `run_audio_ingest.sh` puts `/usr/local/bin` (node, ffmpeg, ffprobe) on PATH: without it yt-dlp still
  searches but produces nothing.

```bash
./run_audio_ingest.sh [--limit 20]            # by hand
./run_audio_ingest.sh --preflight             # tools, canary download + analysis, DB; writes nothing
ops/launchd/install.sh [--ref B] [--uninstall]
python -m worker.audio_health                 # the check GitHub runs: exit 1 if stale or failed
```

## When it runs (the first awake, online half-hour after 00:30)

Two agents, both needing the user logged in (not VS Code or Claude):
- `com.pressd.audio-ingest` fires at 00:30 local, or on the next wake if asleep then (missed runs
  coalesce).
- `com.pressd.audio-ingest.catchup` runs at login and every 30 minutes with `--catch-up`, and runs
  only when tonight's is still owed: no success (`last_success`, a stamp beside the clone written only
  by a finished real run) since the most recent 00:30, and at least an hour past it. A periodic rule
  like "no success in 20h" would creep earlier each day; don't use one. It replaced a login-only
  agent (`.login`, which `install.sh` removes), because opening the lid is a wake, not a login.
- Offline, either agent exits 0 and leaves the night to the next catch-up (the scheduled run after
  waiting up to 3 min, a catch-up after 1 min). Neither starts in a **dark wake** (`pmset -g
  systemstate` without Graphics): a run started there advances in few-second bursts for hours.
  `pmset -g log` shows dark wakes.
- A `lockf` lock stops two running at once; finding it held exits 0.
- A run whose lid is shut mid-way advances in dark-wake bursts, harmless except to a database call in
  flight: the engine sets TCP keepalives (`database._build_engine`), so a dead connection raises about
  a minute after the next wake instead of hanging in `poll()` holding the lock. A hung run otherwise
  needs killing by hand (`pgrep -f worker.audio_ingest`) and its `workerrun` row marking `error`.

## The run

- **Canary first:** every run starts with a download through the real yt-dlp invocation, because a
  broken toolchain and a track with no YouTube match look identical per track. Status is honest
  (`error` on failure), never always `ok`.
- **Queue of recordings, not album copies** (`tracks_needing_audio`): one row per `Track` without
  audio, however many people own the record, so each is downloaded and analysed once. Place in line is
  `COALESCE(audio_failed_at, created_at)`, so a failure goes to the back. Behind all library tracks
  come tracks only a bin holds (`BinTrack`), curated bins' before user bins', at most
  `BIN_TRACKS_PER_RUN` (700, about an hour) a night, in the bins' order so a record finishes before the
  next starts; once anyone imports the record its songs link to those tracks and move up. Every bin
  reader joins `user_bins.COUNTING_ENTRY_JOIN` (`.claude/rules/bins.md`).
- **`DOWNLOADERS` (3) at once**, on threads; Essentia and the writes stay on the main thread, one
  track at a time (`run_queue`). The first download YouTube refuses as a rate limit or bot check
  (`BLOCK_SIGNS`) drops the run to one downloader for the rest of the night after a 60s pause (never a
  stop), and that track goes back to its place without a strike. The `workerrun` row records
  `downloaders`, and `fell_back_at` / `block_reason` when it fell back.
- **Failures:** each counted on its `Track` (`audio_failures`, `audio_failed_at`,
  `audio_fail_reason`; at most one per 12 hours, so a crashed run and its catch-up are one bad night).
  After `MAX_TRIES` (3) it waits `RETRY_AFTER_DAYS` (7) between attempts; success resets it.
- **Then predictions:** on success the Mac starts the prediction workflow at once
  (`audio_ingest.start_predictions`, a `workflow_dispatch` with `GITHUB_DISPATCH_TOKEN` from the Mac's
  `.env` only, a fine-grained token with *Actions: read and write*). Without it, predictions wait for
  GitHub's cron, which is only the fallback (`--skip-if-ran-within 20`).
- `TrackAudio.source`: never mix `yt_full` and `preview_30s` between training and prediction.

## Health (`worker/audio_health.py`)

The `audio-health` job in `nightly-predict.yml`, independent of `predict`, reads the ingest's
`workerrun` row and goes red if the last run errored, died mid-run, or is more than 36h old: the
ingest's only channel into GitHub. It forgives a run stuck at `running` while a success is under 36h
old.
