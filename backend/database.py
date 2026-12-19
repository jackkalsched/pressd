import os
import re
from dotenv import load_dotenv
from sqlalchemy import text
from sqlalchemy.engine import URL
from sqlmodel import create_engine, Session, SQLModel

load_dotenv()


def _build_engine():
    database_url = os.getenv("DATABASE_URL")
    if database_url:
        # Render / production: single connection string
        url = database_url
    else:
        # Local dev: individual PG_* vars from .env
        pg_host = os.getenv("PG_HOST")
        if not pg_host:
            raise RuntimeError("Set DATABASE_URL or PG_HOST in .env")
        url = URL.create(
            "postgresql",
            username=os.getenv("PG_USER", "postgres"),
            password=os.getenv("PG_PASSWORD"),
            host=pg_host,
            port=int(os.getenv("PG_PORT", "5432")),
            database=os.getenv("PG_DB", "postgres"),
        )
    # TCP keepalives, so a connection whose far end has gone fails instead of
    # waiting forever. libpq sets no timeout on a query in flight, and without
    # keepalives a socket the pooler dropped still reads ESTABLISHED. On Oct 11
    # 2026 the nightly audio ingest sent a COMMIT, the lid shut, the commit
    # landed on the server and its reply never came back: the job sat in poll()
    # for eleven hours holding the run lock. With these, a dead peer is found
    # about a minute after the Mac wakes and the call raises.
    #
    # Pool size. Supabase's session pooler allows 15 clients for the whole
    # project, so every process's ceiling comes out of the one Render serves the
    # app from. Render (DATABASE_URL) keeps 5 + 10. Anything configured from .env's
    # PG_* — a backend started for the simulator, the Mac's nightly ingest, a
    # script — defaults to 2 + 2: on 2026-11-10 a local uvicorn held 8 of the 15,
    # and a query from the same Mac was refused with "max clients reached".
    # DB_POOL_SIZE / DB_MAX_OVERFLOW override either.
    pool_size, overflow = (5, 10) if database_url else (2, 2)
    pool_size = int(os.getenv("DB_POOL_SIZE", pool_size))
    overflow = int(os.getenv("DB_MAX_OVERFLOW", overflow))
    return create_engine(url, pool_size=pool_size, max_overflow=overflow, pool_pre_ping=True, echo=False,
                         connect_args={"keepalives": 1, "keepalives_idle": 30,
                                       "keepalives_interval": 10, "keepalives_count": 3})


engine = _build_engine()


_ADD_COLUMN = re.compile(r"^\s*ALTER TABLE\s+(\w+)\s+ADD COLUMN\s+(?:IF NOT EXISTS\s+)?(\w+)", re.I)
_CREATE_INDEX = re.compile(r"^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF NOT EXISTS\s+(\w+)", re.I)


def _already_applied(conn, stmt: str) -> bool:
    """True when an ADD COLUMN or CREATE INDEX IF NOT EXISTS has nothing to do.

    Asked of the catalog, which takes no lock, before the statement runs: an
    ALTER TABLE takes an exclusive lock on its table *before* it finds the
    column already there. On every boot that lock waited behind the live app's
    open transactions, and while it waited Postgres queued every read of the
    table behind it — on 2026-11-05, two backends booting at once stalled every
    album read in production until each ALTER hit the statement timeout."""
    m = _ADD_COLUMN.match(stmt)
    if m:
        return conn.execute(text(
            "SELECT 1 FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = :t AND column_name = :c"),
            {"t": m.group(1).lower(), "c": m.group(2).lower()}).first() is not None
    m = _CREATE_INDEX.match(stmt)
    if m:
        return conn.execute(text(
            "SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = :i"),
            {"i": m.group(1).lower()}).first() is not None
    return False


def _exec_migration(conn, stmt: str):
    """Run one idempotent migration statement. Expected idempotency errors
    (column/index already exists) stay quiet; anything else is logged so
    schema drift is never silently swallowed."""
    try:
        if _already_applied(conn, stmt):
            conn.rollback()  # end the catalog read's transaction
            return
        conn.execute(text(stmt))
        conn.commit()
    except Exception as e:
        conn.rollback()
        msg = str(e).lower()
        if "already exists" not in msg and "duplicate column" not in msg:
            print(f"[init_db] migration failed: {stmt[:80]}... -> {e}")


def init_db():
    SQLModel.metadata.create_all(engine)
    with engine.connect() as conn:
        # Seed default user (Jack = 1) — must exist before album FK is added
        try:
            conn.execute(text("INSERT INTO pressuser (id, name) VALUES (1, 'Jack') ON CONFLICT (id) DO NOTHING"))
            conn.commit()
        except Exception as e:
            conn.rollback()
            print(f"[init_db] seed user failed: {e}")

        # Disable statement timeout for DDL (Supabase pooler sets a short default),
        # but cap how long any one statement may wait for a lock: a migration that
        # needs one gives up after 5s and is tried again on the next boot, rather
        # than queueing the live app's reads of its table behind it. Committed,
        # because _exec_migration rolls back after its catalog checks and would
        # otherwise undo both.
        try:
            conn.execute(text("SET statement_timeout = 0"))
            conn.execute(text("SET lock_timeout = '5s'"))
            conn.commit()
        except Exception:
            conn.rollback()  # not Postgres (e.g. sqlite in tests) — fine

        for stmt in [
            "ALTER TABLE pressuser ADD COLUMN avatar_url VARCHAR",
            "ALTER TABLE pressuser ADD COLUMN apple_sub VARCHAR",
            "ALTER TABLE pressuser ADD COLUMN email VARCHAR",
            "ALTER TABLE pressuser ADD COLUMN google_sub VARCHAR",
            "ALTER TABLE album ADD COLUMN predicted_song_mean REAL",
            "ALTER TABLE album ADD COLUMN recommended_by INTEGER",
            "ALTER TABLE album ADD COLUMN recommended_by_name VARCHAR",
            "ALTER TABLE album ADD COLUMN extra_artists TEXT",
            "ALTER TABLE album ADD COLUMN predicted_theme REAL",
            "ALTER TABLE album ADD COLUMN predicted_theme_reasoning TEXT",
            "ALTER TABLE album ADD COLUMN predicted_distinctness REAL",
            "ALTER TABLE album ADD COLUMN predicted_replay REAL",
            "ALTER TABLE album ADD COLUMN predicted_score REAL",
            "ALTER TABLE album ADD COLUMN sub_genre3 VARCHAR",
            "ALTER TABLE album ADD COLUMN user_id INTEGER",
            "ALTER TABLE invite ADD COLUMN IF NOT EXISTS permanent BOOLEAN DEFAULT FALSE",
            "ALTER TABLE invite ALTER COLUMN email SET DEFAULT ''",
            "UPDATE invite SET permanent = FALSE WHERE permanent IS NULL",
            "UPDATE album SET user_id = 1 WHERE user_id IS NULL",
            # ── Data integrity: dedupe legacy rows, then enforce uniqueness ──
            # (create_all only adds the model constraints on fresh DBs; existing
            # tables get equivalent unique indexes here)
            "DELETE FROM friendship WHERE id NOT IN (SELECT MIN(id) FROM friendship GROUP BY user_id_a, user_id_b)",
            'DELETE FROM "like" WHERE id NOT IN (SELECT MIN(id) FROM "like" GROUP BY user_id, album_id)',
            # Remove likes orphaned by album deletes that predate cascade cleanup
            'DELETE FROM "like" WHERE album_id NOT IN (SELECT id FROM album)',
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_friendship_pair ON friendship (user_id_a, user_id_b)",
            'CREATE UNIQUE INDEX IF NOT EXISTS uq_like_user_album ON "like" (user_id, album_id)',
            # ── Friend requests: pre-existing friendships stay accepted ──
            "ALTER TABLE friendship ADD COLUMN status VARCHAR DEFAULT 'accepted'",
            "ALTER TABLE friendship ADD COLUMN requested_by INTEGER",
            "UPDATE friendship SET status = 'accepted' WHERE status IS NULL",
            # ── ML worker split: shared global track store ──
            "ALTER TABLE song ADD COLUMN track_id INTEGER",
            "CREATE INDEX IF NOT EXISTS ix_song_track_id ON song (track_id)",
            # ── Profile bio ──
            "ALTER TABLE pressuser ADD COLUMN bio TEXT",
            # ── Social: recommendations as feed events ──
            "ALTER TABLE album ADD COLUMN recommended_at TIMESTAMP",
            # ── Reviews: long-form prose attached to an album rating ──
            "ALTER TABLE album ADD COLUMN review TEXT",
            "ALTER TABLE album ADD COLUMN review_at TIMESTAMP",
            # ── Artist photos, resolved from Deezer ──
            "ALTER TABLE artistmeta ADD COLUMN deezer_artist_id INTEGER",
            "ALTER TABLE artistmeta ADD COLUMN image_url VARCHAR",
            "ALTER TABLE artistmeta ADD COLUMN image_checked_at TIMESTAMP",
            # ── Per-user external-factor weights (60-point budget) ──
            "ALTER TABLE pressuser ADD COLUMN theme_pts INTEGER DEFAULT 25",
            "ALTER TABLE pressuser ADD COLUMN replay_pts INTEGER DEFAULT 15",
            "ALTER TABLE pressuser ADD COLUMN production_pts INTEGER DEFAULT 15",
            "ALTER TABLE pressuser ADD COLUMN distinctness_pts INTEGER DEFAULT 5",
            # The default stamps every account that exists when the column
            # arrives — they are past the first run — and is dropped at once so
            # accounts created afterwards start null. On later boots the ADD is
            # a no-op and DROP DEFAULT has nothing to drop.
            "ALTER TABLE pressuser ADD COLUMN tutorial_seen_at TIMESTAMP DEFAULT NOW()",
            "ALTER TABLE pressuser ALTER COLUMN tutorial_seen_at DROP DEFAULT",
            "UPDATE pressuser SET theme_pts = 25 WHERE theme_pts IS NULL",
            "UPDATE pressuser SET replay_pts = 15 WHERE replay_pts IS NULL",
            "UPDATE pressuser SET production_pts = 15 WHERE production_pts IS NULL",
            "UPDATE pressuser SET distinctness_pts = 5 WHERE distinctness_pts IS NULL",
            # ── Tie-break: which track wins when several share the top score ──
            "ALTER TABLE album ADD COLUMN top_song_id INTEGER",
            # ── A note carried alongside a recommendation ──
            "ALTER TABLE album ADD COLUMN recommendation_note VARCHAR",
            # ── Profile favourites: one album, one song, one artist ──
            "ALTER TABLE pressuser ADD COLUMN favorite_album_id INTEGER",
            "ALTER TABLE pressuser ADD COLUMN favorite_song_id INTEGER",
            "ALTER TABLE pressuser ADD COLUMN favorite_artist VARCHAR",
            # ── Global theme/distinctness store (one LLM pass per album, not
            #    per user copy). create_all builds the table on fresh DBs; the
            #    unique index is what existing DBs need.
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_albumfactors_key ON albumfactors (album_key)",
            "ALTER TABLE albumfactors ADD COLUMN theme_features TEXT",
            # ── Catalog-wide predictions: one row per (user, album), including
            #    albums the user doesn't own.
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_albumprediction_user_album ON albumprediction (user_id, album_key)",
            "CREATE INDEX IF NOT EXISTS ix_albumprediction_user ON albumprediction (user_id)",
            # ── The global artist map, recorded after each nightly fit. Written
            #    only; the fit in memory stays authoritative. Its value is that
            #    "what is the clustering, over how many artists, at what k?"
            #    becomes a query rather than a code-reading exercise.
            "CREATE INDEX IF NOT EXISTS ix_artistcluster_key ON artistcluster (artist_key)",
            # Which tier answered a replay prediction — a global-tier value is a
            # much weaker claim than one drawn from the user's own cluster-mates,
            # and there was previously no way to tell them apart after the fact.
            "ALTER TABLE albumprediction ADD COLUMN replay_tier VARCHAR",
            # ── Device push tokens. create_all builds the table on fresh DBs;
            #    the index is what an existing one needs.
            "CREATE INDEX IF NOT EXISTS ix_pushtoken_user ON pushtoken (user_id)",
            # ── Discussions (.claude/rules/threads-reviews-likes.md). Which record a copy
            #    is, across every user's spelling of it. Backfilled once by
            #    a Python one-off (since deleted) — a migration string cannot do
            #    it, since the value comes from Python normalisation.
            "ALTER TABLE album ADD COLUMN subject_key VARCHAR",
            "CREATE INDEX IF NOT EXISTS ix_album_subject_key ON album (subject_key)",
            #    create_all builds the four tables on fresh DBs; existing ones
            #    need the constraints and indexes.
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_thread_subject ON thread (subject_type, subject_key)",
            "CREATE INDEX IF NOT EXISTS ix_thread_last_post ON thread (last_post_at DESC)",
            #    Single-column indexes on post.thread_id/user_id/parent_id come
            #    from the models' index=True and are created by create_all —
            #    repeating them here only bought a second copy to maintain.
            #    The Popular sort counts likes and replies inside a 7-day
            #    window, so both need (target, created_at) to stay a range scan.
            "CREATE INDEX IF NOT EXISTS ix_postlike_post_created ON postlike (post_id, created_at)",
            "CREATE INDEX IF NOT EXISTS ix_post_parent_created ON post (parent_id, created_at)",
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_postlike ON postlike (user_id, post_id)",
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_postreport ON postreport (user_id, post_id)",
            #    A comment on a friend's rating is mirrored into the record's
            #    thread as a reply; this remembers which post, so deleting one
            #    takes the other with it. Nullable and never backfilled — older
            #    comments were written friends-only and stay that way.
            "ALTER TABLE comment ADD COLUMN post_id INTEGER",
            #    Votes carry a direction. Existing rows were all likes, which is
            #    what the default says.
            #    Release date, for "new in the last fortnight" — `year` cannot
            #    answer that. Backfilled by nothing: the value was never stored.
            "ALTER TABLE album ADD COLUMN release_date DATE",
            "ALTER TABLE postlike ADD COLUMN value INTEGER DEFAULT 1",
            "UPDATE postlike SET value = 1 WHERE value IS NULL",
            "ALTER TABLE post ADD COLUMN dislike_count INTEGER DEFAULT 0",
            "UPDATE post SET dislike_count = 0 WHERE dislike_count IS NULL",
            "CREATE INDEX IF NOT EXISTS ix_comment_post_id ON comment (post_id)",
            # ── When an account or a library copy was made, so signups and
            #    activation can be counted by day. Added without a default and
            #    given one after, so existing rows stay null: a DEFAULT on the
            #    ADD would stamp all of them with the deploy time and read as
            #    every account signing up that day — the opposite of
            #    tutorial_seen_at above, where stamping existing rows was the
            #    point. The ORM sets the value itself; the default covers raw
            #    SQL inserts.
            "ALTER TABLE pressuser ADD COLUMN created_at TIMESTAMPTZ",
            "ALTER TABLE pressuser ALTER COLUMN created_at SET DEFAULT NOW()",
            "ALTER TABLE album ADD COLUMN created_at TIMESTAMPTZ",
            "ALTER TABLE album ALTER COLUMN created_at SET DEFAULT NOW()",
            # ── Per-kind notification switches. Defaulted on, existing rows
            #    included: everyone who has a push token today asked for pushes,
            #    and these only let them narrow that.
            "ALTER TABLE pressuser ADD COLUMN notify_recommendations BOOLEAN NOT NULL DEFAULT TRUE",
            "ALTER TABLE pressuser ADD COLUMN notify_friends BOOLEAN NOT NULL DEFAULT TRUE",
            "ALTER TABLE pressuser ADD COLUMN notify_replies BOOLEAN NOT NULL DEFAULT TRUE",
            "ALTER TABLE pressuser ADD COLUMN IF NOT EXISTS notify_reviews BOOLEAN NOT NULL DEFAULT TRUE",
            "ALTER TABLE pressuser ADD COLUMN IF NOT EXISTS notify_ratings BOOLEAN NOT NULL DEFAULT TRUE",
            "ALTER TABLE pressuser ADD COLUMN IF NOT EXISTS notify_likes BOOLEAN NOT NULL DEFAULT TRUE",
            "ALTER TABLE pressuser ADD COLUMN IF NOT EXISTS notify_mentions BOOLEAN NOT NULL DEFAULT TRUE",
            "ALTER TABLE post ADD COLUMN IF NOT EXISTS mention_ids TEXT",
            # ── Phone numbers, for finding friends from contacts (backend/
            #    phone.py). Null for every existing account on purpose: a null
            #    phone_prompt is what shows them the one-time prompt. One
            #    account per verified number, enforced by the partial index.
            "ALTER TABLE pressuser ADD COLUMN phone_hash VARCHAR",
            "ALTER TABLE pressuser ADD COLUMN phone_last4 VARCHAR",
            "ALTER TABLE pressuser ADD COLUMN phone_verified_at TIMESTAMPTZ",
            "ALTER TABLE pressuser ADD COLUMN phone_prompt VARCHAR",
            "ALTER TABLE pressuser ADD COLUMN phone_prompt_at TIMESTAMPTZ",
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_pressuser_phone_hash ON pressuser (phone_hash) WHERE phone_hash IS NOT NULL",
            # ── Custom profile header (UserBanner). Null means the header keeps
            #    washing in the favourite album's cover.
            "ALTER TABLE pressuser ADD COLUMN banner_url VARCHAR",
            # ── First-run username step. Stamped then undefaulted exactly as
            #    tutorial_seen_at is, so existing accounts are never asked.
            "ALTER TABLE pressuser ADD COLUMN username_chosen_at TIMESTAMP DEFAULT NOW()",
            "ALTER TABLE pressuser ALTER COLUMN username_chosen_at DROP DEFAULT",
            # ── The audio ingest's failed attempts per recording, so a track with
            #    no usable YouTube match stops being retried every night
            #    (worker/audio_ingest.py). Existing rows start at zero failures.
            "ALTER TABLE track ADD COLUMN audio_failures INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE track ADD COLUMN audio_failed_at TIMESTAMPTZ",
            "ALTER TABLE track ADD COLUMN audio_fail_reason VARCHAR",
            # ── When a friendship was requested and accepted, and when an album
            #    copy was first rated (models.py). No default and no backfill:
            #    when older rows happened was never stored, so they stay null,
            #    as created_at's did. The index serves the owed-sheet lookup
            #    (taste overlap); create_all builds its table.
            "ALTER TABLE friendship ADD COLUMN IF NOT EXISTS requested_at TIMESTAMPTZ",
            "ALTER TABLE friendship ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ",
            "ALTER TABLE album ADD COLUMN IF NOT EXISTS rated_at TIMESTAMPTZ",
            "CREATE INDEX IF NOT EXISTS ix_overlapsheet_user_status ON overlapsheet (user_id, status)",
            # ── Profile location: free text the person types, beside the handle ──
            "ALTER TABLE pressuser ADD COLUMN IF NOT EXISTS location TEXT",
            # ── The shelf (models.py): seeded once from the favourite album, so
            #    nobody's pick vanishes. A cleared shelf is stored as five nulls,
            #    never NULL, so this never refills it.
            "ALTER TABLE pressuser ADD COLUMN IF NOT EXISTS shelf TEXT",
            # The "What's new" a person has dismissed, by release id; null owes it.
            "ALTER TABLE pressuser ADD COLUMN IF NOT EXISTS whats_new_seen TEXT",
            "UPDATE pressuser SET shelf = '[' || favorite_album_id || ',null,null,null,null]' "
            "WHERE shelf IS NULL AND favorite_album_id IS NOT NULL",
            # ── A user bin's own picture (BinCover); null shows its entries' covers.
            "ALTER TABLE bin ADD COLUMN IF NOT EXISTS cover_url TEXT",
            # ── A review's likes are its thread post's up-votes (social.toggle_like).
            #    Likes given in the feed before that move onto the post — an
            #    up-vote each, dated when they were given — and leave the old
            #    table, so a vote taken back since can't return on the next boot.
            #    Then the moved posts' counters are recounted from their rows.
            """INSERT INTO postlike (user_id, post_id, value, created_at)
               SELECT l.user_id, p.id, 1, l.created_at
               FROM "like" l
               JOIN album a ON a.id = l.album_id
               JOIN thread t ON t.subject_type = 'album' AND t.subject_key = a.subject_key
               JOIN post p ON p.thread_id = t.id AND p.user_id = a.user_id AND p.kind = 'review'
               ON CONFLICT (user_id, post_id) DO NOTHING""",
            """DELETE FROM "like" l USING album a, thread t, post p
               WHERE a.id = l.album_id AND t.subject_type = 'album' AND t.subject_key = a.subject_key
                 AND p.thread_id = t.id AND p.user_id = a.user_id AND p.kind = 'review'""",
            """UPDATE post SET like_count = v.up, dislike_count = v.down
               FROM (SELECT post_id, COUNT(*) FILTER (WHERE value = 1) AS up,
                            COUNT(*) FILTER (WHERE value = -1) AS down
                     FROM postlike GROUP BY post_id) v
               WHERE post.id = v.post_id AND post.kind = 'review'
                 AND (post.like_count IS DISTINCT FROM v.up OR post.dislike_count IS DISTINCT FROM v.down)""",
            # ── When a copy's tracklist stopped changing (backend/tracklist_fill.py):
            #    its first pull on or after release day, or an import with songs
            #    of a record already out. Added and backfilled in one block that
            #    acts only while the column is missing, so the stamp happens once:
            #    a plain UPDATE here would run every boot and settle a copy
            #    added before release the day it came out, before its one pull.
            #    Stamped: every copy with songs whose record is out (or undated).
            #    Left null: songless copies, and ones whose release is ahead.
            """DO $$ BEGIN
                 IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                                WHERE table_schema = 'public' AND table_name = 'album'
                                  AND column_name = 'tracklist_settled_at') THEN
                   ALTER TABLE album ADD COLUMN tracklist_settled_at TIMESTAMPTZ;
                   UPDATE album a SET tracklist_settled_at = NOW()
                   WHERE (a.release_date IS NULL OR a.release_date <= CURRENT_DATE)
                     AND EXISTS (SELECT 1 FROM song s WHERE s.album_id = a.id);
                 END IF;
               END $$""",
            # ── Row-level security on every public table, last so it covers the
            #    tables create_all just made. Supabase serves the public schema
            #    over its REST API to anyone holding the project's publishable
            #    key; with RLS off, that key read and wrote these tables directly
            #    — pushtoken and post among them, until October 2026. Enabled
            #    with no policies, so the REST roles (anon, authenticated) see
            #    nothing. The backend is unaffected: it connects as `postgres`,
            #    which has BYPASSRLS and owns every table. A new table arrives
            #    without RLS, so this re-checks on every boot rather than naming
            #    tables. FORCE ROW LEVEL SECURITY would lock the owner out too —
            #    never add it here.
            """DO $$
            DECLARE t record;
            BEGIN
              FOR t IN SELECT tablename FROM pg_tables
                       WHERE schemaname = 'public' AND NOT rowsecurity LOOP
                EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
              END LOOP;
            END $$""",
        ]:
            _exec_migration(conn, stmt)


def get_session():
    with Session(engine) as session:
        yield session
