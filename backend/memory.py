"""Keeping the web service's memory flat (December 2026).

Render's Starter instance has 512 MB, and the backend was killed for going over it on
2026-11-28 and 2026-12-01. It was never one request: the curve rose from ~170 MB at boot
to ~450 MB within three or four hours, then sat at 515–527 MB until an ordinary request
tipped it over. No cache grows without bound (search's holds 500 entries, the ratings
board one value); what grows is the allocator. FastAPI runs every plain `def` endpoint on
AnyIO's thread pool — 40 threads by default — and glibc gives threads their own malloc
arenas, each keeping the high-water mark of whatever ran on it. The heavy reads allocate
15–30 MB apiece while they run (the Pressd-wide artist page, charts, trending, the stats
summary, a profile's friends overlap) and keep almost none of it, yet a process serving
them climbed from 124 to 235 MB in twenty requests.

Three things, together:
  * THREADS — the pool is held to the database pool's size (`DB_POOL_SIZE` +
    `DB_MAX_OVERFLOW`, 15 on Render). A thread past that only waits for a connection
    while holding its memory, so more of them buy nothing but arenas.
  * TRIM — every TRIM_EVERY_S, glibc's `malloc_trim(0)` hands freed pages back to the
    system. A no-op where there is no glibc (the Mac).
  * `MALLOC_ARENA_MAX=2`, set on Render as an environment variable: glibc reads it when
    the process starts, so it can't be set from here.
"""
import asyncio
import ctypes
import ctypes.util
import logging
import os

log = logging.getLogger(__name__)

TRIM_EVERY_S = 60


def _malloc_trim():
    """glibc's malloc_trim, or None where there is no glibc."""
    name = ctypes.util.find_library("c")
    if not name:
        return None
    try:
        fn = getattr(ctypes.CDLL(name), "malloc_trim")
    except (OSError, AttributeError):
        return None
    fn.argtypes, fn.restype = [ctypes.c_size_t], ctypes.c_int
    return fn


def thread_limit() -> int:
    """The database pool's size: as many threads as can hold a connection at once."""
    pool = int(os.getenv("DB_POOL_SIZE", 5 if os.getenv("DATABASE_URL") else 2))
    overflow = int(os.getenv("DB_MAX_OVERFLOW", 10 if os.getenv("DATABASE_URL") else 2))
    return max(4, pool + overflow)


def limit_threads() -> None:
    """Cap AnyIO's default thread pool, which every plain `def` endpoint runs on.
    Called from the startup event, inside the running event loop."""
    from anyio import to_thread

    to_thread.current_default_thread_limiter().total_tokens = thread_limit()


async def trim_forever() -> None:
    trim = _malloc_trim()
    if trim is None:
        return
    while True:
        await asyncio.sleep(TRIM_EVERY_S)
        try:
            trim(0)
        except Exception as e:  # never let upkeep take the service down
            log.warning("malloc_trim failed: %s", e)
            return
