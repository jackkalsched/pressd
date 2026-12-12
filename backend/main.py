import asyncio
import os
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import memory
from .database import init_db
from .routers import albums, songs, stats, search, util, audio, users, auth, social, comments, discover, public, discussions, overlap, search_all, bins

app = FastAPI(title="Pressd API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "https://pressd-eta.vercel.app",
        os.getenv("APP_URL", ""),
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def on_startup():
    # Refuse to serve on Render without a real signing key: deps.py falls back to
    # a literal that is public in this repo, and any token signed with it would
    # pass. Checked here, not in deps.py, because the workers import deps too.
    if os.getenv("RENDER") and not os.getenv("JWT_SECRET"):
        raise RuntimeError("JWT_SECRET is not set")
    init_db()


@app.on_event("startup")
async def keep_memory_flat():
    # Fewer pool threads and freed pages handed back: backend/memory.py says why.
    memory.limit_threads()
    app.state.trim_task = asyncio.create_task(memory.trim_forever())


app.include_router(albums.router)
app.include_router(songs.router)
app.include_router(stats.router)
app.include_router(search.router)
app.include_router(search_all.router)
app.include_router(util.router)
app.include_router(audio.router)
app.include_router(users.router)
app.include_router(auth.router)
app.include_router(social.router)
app.include_router(comments.router)
app.include_router(discussions.router)
app.include_router(discover.router)
app.include_router(overlap.router)
app.include_router(bins.router)
app.include_router(public.router)  # unauthenticated: marketing-site charts


@app.get("/health")
def health():
    return {"status": "ok"}
