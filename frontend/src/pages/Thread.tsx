// A discussion thread on one subject — userbase-wide, unlike the rest of the
// social surface: this is where people who have heard the same record argue
// about it. Reading and posting need the same thing (you finished it), so a
// locked subject draws the lock instead of its contents.
// .claude/rules/threads-reviews-likes.md. Mirror of mobile/app/thread/[subject].tsx.
//
// The web adaptations are input-shaped, not feature-shaped: mobile's long-press
// action sheet becomes an overflow button that appears on hover or focus, and
// the composer sends on Enter the way every other web composer here does.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import ReactionBar from '../components/ReactionBar'
import { Link, useParams, useSearchParams, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft, ChevronDown, ChevronUp, FileText, Lock, MoreHorizontal, Send, Trash2, Triangle,
} from 'lucide-react'
import {
  copyAlbumToLibrary, createThreadPost, fetchReplies, fetchThreadPosts, fetchThreadPreview,
  deletePost, flagSpoiler, replyToPost, reportPost, resolveThread,
} from '../api'
import { songScoreColor } from '../types'
import type {
  DiscussionPost, PostAuthor, SubjectRef, SubjectType, ThreadSort, ThreadSummary,
} from '../types'
import { threadKey } from '../lib/threads'
import { timeAgo } from '../lib/format'
import VoteButtons, { ReplyBubble } from '../components/VoteButtons'
import Avatar from '../components/Avatar'
import FullReviewModal from '../components/FullReviewModal'
import CoverImg from '../components/CoverImg'
import VinylSpinner from '../components/VinylSpinner'

// Matches the red For You uses for a worst track.
const DOWN = 'var(--c-e0492b)'

const SORTS: { key: ThreadSort; label: string }[] = [
  { key: 'popular', label: 'Popular' },
  { key: 'newest', label: 'Newest' },
  { key: 'all', label: 'All time' },
]

// What each locked state should say. The gate exists to make the room worth
// entering, so the copy reads as an invitation rather than a refusal.
const LOCKED_COPY: Record<string, string> = {
  rate_album: 'Rate this record to read every review and join the conversation.',
}

export default function Thread() {
  const { subject } = useParams<{ subject: string }>()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const artist = params.get('artist') ?? ''
  const album = params.get('album') ?? ''
  const subjectType = (subject as SubjectType) ?? 'album'

  const [sort, setSort] = useState<ThreadSort>('popular')
  const [draft, setDraft] = useState('')
  const [replyTo, setReplyTo] = useState<DiscussionPost | null>(null)

  const ref: SubjectRef = {
    subjectType,
    artist: artist || undefined,
    album: album || undefined,
  }
  const key = threadKey(subjectType, artist, album)

  const { data: meta, isLoading: metaLoading } = useQuery({
    queryKey: key,
    queryFn: () => resolveThread(ref),
  })

  const threadId = meta?.threadId ?? null
  const { data: page, isLoading: postsLoading } = useQuery({
    queryKey: ['threadPosts', threadId, sort],
    queryFn: () => fetchThreadPosts(threadId!, sort),
    // Only once there is a thread and this viewer has earned it — asking for a
    // locked thread's posts would 403, and there is nothing to show anyway.
    enabled: !!threadId && !!meta?.canRead,
  })

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ['thread'] })
    queryClient.invalidateQueries({ queryKey: ['threadPosts'] })
    queryClient.invalidateQueries({ queryKey: ['heated'] })
    queryClient.invalidateQueries({ queryKey: ['discussionFeed'] })
  }

  // What the reader just posted, so it can be marked once when it lands — and,
  // for a reply, so its parent opens to show it.
  const [fresh, setFresh] = useState<{ id: number; parentId: number | null } | null>(null)
  // Marked once: cleared after the flash has played, so a later remount (a
  // sort change) doesn't replay it on something no longer new.
  useEffect(() => {
    if (!fresh) return
    const t = setTimeout(() => setFresh(null), 2000)
    return () => clearTimeout(t)
  }, [fresh])

  // `?post=`: arriving from a review's reply count (For You), the room scrolls
  // to that post and marks it, once.
  const linkedPost = Number(params.get('post')) || null
  const scrolledTo = useRef<number | null>(null)
  const postsReady = !!page
  useEffect(() => {
    if (!postsReady || linkedPost == null || scrolledTo.current === linkedPost) return
    const t = window.setTimeout(() => {
      const el = document.querySelector(`[data-post-id="${linkedPost}"]`)
      if (!el) return
      scrolledTo.current = linkedPost
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      el.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
      setFresh({ id: linkedPost, parentId: null })
    }, 250)
    return () => window.clearTimeout(t)
  }, [postsReady, linkedPost])

  const send = useMutation({
    mutationFn: async () => {
      const body = draft.trim()
      if (!body) return null
      if (replyTo) {
        const r = await replyToPost(replyTo.id, body)
        return { id: r.id, parentId: replyTo.id }
      }
      const p = await createThreadPost(ref, body)
      return { id: p.id, parentId: null }
    },
    onSuccess: (made) => {
      setDraft('')
      setReplyTo(null)
      if (made) setFresh(made)
      invalidate()
    },
  })

  const posts = page?.posts ?? []
  const locked = !!meta && !meta.canRead

  // Wide the way For You is: a centred 1600px container, the conversation in
  // the main column and the record in a sticky rail beside it. Mobile's thread
  // is one column because a phone is; a desktop window left two-thirds empty
  // reads as a page that failed to load. Below lg the rail stacks on top,
  // which is the mobile order: the record, then the room.
  const title = meta?.title || album || 'Discussion'
  const albumHref = subjectType === 'album' && album
    ? `/album/community?${new URLSearchParams({ name: album, ...(artist ? { artist } : {}) }).toString()}`
    : null

  return (
    <div className="min-h-screen bg-(--c-f9f8f6)">
      <div className="mx-auto w-full max-w-[1600px] px-4 md:px-12 py-6 md:py-8 pb-24">
        <button
          onClick={() => navigate(-1)}
          className="flex items-center gap-1.5 text-[13px] font-medium text-(--c-8a7f72) hover:text-(--c-111) transition-colors mb-5"
          aria-label="Back"
        >
          <ArrowLeft size={16} /> Back
        </button>

        <div className="flex flex-col lg:flex-row-reverse gap-8 lg:gap-12">
          {/* ── The record ─────────────────────────────────────────── */}
          <aside className="lg:w-[360px] xl:w-[400px] shrink-0">
            <div className="lg:sticky lg:top-8">
              {/* The record opens its Pressd page (the community view, by name). */}
              <Link
                to={albumHref ?? '#'}
                onClick={albumHref ? undefined : (e) => e.preventDefault()}
                aria-label={albumHref ? `Open ${title} on Pressd` : undefined}
                className={`group/rec flex lg:flex-col items-center lg:items-stretch gap-4 no-underline ${albumHref ? '' : 'pointer-events-none'}`}
              >
                {meta?.artUrl ? (
                  <CoverImg
                    url={meta.artUrl}
                    displayPx={400}
                    loading="eager"
                    alt=""
                    className="w-16 h-16 lg:w-full lg:h-auto lg:aspect-square rounded-xl lg:rounded-2xl object-cover shrink-0 bg-(--c-f0ebe3) lg:shadow-[0_18px_40px_-18px_rgba(50,30,10,0.45)]"
                  />
                ) : (
                  <div className="w-16 h-16 lg:w-full lg:h-auto lg:aspect-square rounded-xl lg:rounded-2xl shrink-0 bg-(--c-ece6dc)" />
                )}
                <div className="min-w-0">
                  <p className="hidden lg:block text-[10.5px] font-bold uppercase tracking-[0.16em] text-(--c-a8998a) m-0 mb-1">
                    Discussion
                  </p>
                  <h1 className="font-title text-xl lg:text-[28px] lg:leading-tight font-bold text-(--c-111) truncate lg:whitespace-normal m-0 transition-colors group-hover/rec:text-(--c-2d6a4f)">
                    {title}
                  </h1>
                  {!!meta?.subtitle && (
                    <p className="text-[12.5px] lg:text-[15px] text-(--c-8a7f72) truncate m-0 mt-0.5">{meta.subtitle}</p>
                  )}
                </div>
              </Link>

              {!locked && page?.summary && (
                <div className="mt-5 lg:mt-6 lg:pt-6 lg:border-t lg:border-(--c-eee)">
                  <Summary summary={page.summary} />
                </div>
              )}
            </div>
          </aside>

          {/* ── The room ───────────────────────────────────────────── */}
          <main className="flex-1 min-w-0">
            {metaLoading ? (
              <div className="flex items-center gap-2 text-(--c-aaa) text-sm py-16 justify-center">
                <VinylSpinner size={44} /> Loading…
              </div>
            ) : locked ? (
              <LockedRoom subject={ref} reason={meta?.lockedReason ?? null} />
            ) : (
              <>
                {/* ── Sort + who is in the room ──────────────────────── */}
                <div className="flex items-center justify-between gap-3 mb-5">
                  <div className="flex items-center gap-2">
                    {SORTS.map((s) => (
                      <button
                        key={s.key}
                        onClick={() => setSort(s.key)}
                        // Ink with white on the cream page; outlined in the cream on the
                        // dark one (.chip-on), where an ink fill turns cream.
                        className={`text-[12px] font-medium px-3 py-1.5 rounded-full border-[1.5px] border-transparent transition-colors ${
                          sort === s.key
                            ? 'chip-on'
                            : 'bg-(--c-efebe5) text-(--c-666) hover:bg-(--c-e6e0d7)'
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                  {/* Describes the room, not the record — which is why it sits
                      out here rather than in the summary. */}
                  {!!page?.summary && (
                    <span className="text-[12px] text-(--c-a8998a) tabular-nums shrink-0">
                      {page.summary.raters} {page.summary.raters === 1 ? 'rater' : 'raters'}
                    </span>
                  )}
                </div>

                {/* ── Composer ───────────────────────────────────────── */}
                {meta?.canPost && (
                  <div className="mb-7">
                    {replyTo && (
                      <div className="flex items-center justify-between gap-3 mb-2">
                        <span className="text-[12px] text-(--c-8a7f72) truncate">
                          Replying to {replyTo.author?.name ?? 'a post'}
                        </span>
                        <button
                          onClick={() => setReplyTo(null)}
                          className="text-[12px] font-semibold text-(--c-2d6a4f) hover:text-(--c-245c43) transition-colors shrink-0"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                    <div className="flex items-end gap-2">
                      <textarea
                        value={draft}
                        onChange={(e) => setDraft(e.target.value.slice(0, 4000))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault()
                            if (draft.trim() && !send.isPending) send.mutate()
                          }
                        }}
                        rows={2}
                        placeholder={replyTo ? 'Write a reply…' : 'Say something about this record…'}
                        className="flex-1 min-w-0 resize-none bg-(--c-fff) border border-(--c-e2dbd0) rounded-xl px-3.5 py-2.5 text-[14px] text-(--c-111) placeholder:text-(--c-bbb) focus:outline-none focus:border-(--c-2d6a4f) transition-colors"
                      />
                      <button
                        onClick={() => send.mutate()}
                        disabled={!draft.trim() || send.isPending}
                        aria-label="Post"
                        className="w-10 h-10 shrink-0 rounded-full bg-(--c-green-fill) hover:bg-(--c-green-fill-hover) disabled:bg-(--c-ececec) disabled:text-(--c-bbb) text-white flex items-center justify-center transition-colors"
                      >
                        {send.isPending ? <VinylSpinner size={18} /> : <Send size={16} />}
                      </button>
                    </div>
                    {send.isError && (
                      <p className="text-[12px] text-(--c-c0392b) mt-1.5 m-0">
                        {(send.error as Error).message || 'Could not post.'}
                      </p>
                    )}
                  </div>
                )}

                {/* ── The conversation ───────────────────────────────── */}
                {postsLoading && threadId ? (
                  <div className="flex items-center gap-2 text-(--c-aaa) text-sm py-10 justify-center">
                    <VinylSpinner size={44} /> Loading posts…
                  </div>
                ) : posts.length === 0 ? (
                  <p className="text-center text-sm text-(--c-a8998a) py-12 m-0">
                    Nobody has said anything yet. Be the first.
                  </p>
                ) : (
                  <div>
                    {posts.map((p, i) => (
                      <div key={p.id} data-post-id={p.id} className="rise-in" style={{ '--i': i } as CSSProperties}>
                        <PostRow post={p} onChanged={invalidate} onReply={setReplyTo} fresh={fresh} />
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </main>
        </div>
      </div>
    </div>
  )
}

/** A room the reader hasn't earned yet: its three most popular reviews,
 *  clipped and read-only (discussions.thread_preview), then the lock and the
 *  way in — Rate now on your copy of the record, or on a copy cloned from
 *  someone else's, as the community page's Rate now does. A record that can't
 *  be rated yet (no songs, or not out) offers Add to Library instead. */
function LockedRoom({ subject, reason }: { subject: SubjectRef; reason: string | null }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const previewKey = ['threadPreview', subject.subjectType, subject.artist ?? '', subject.album ?? '']
  const { data: preview, isLoading } = useQuery({
    queryKey: previewKey,
    queryFn: () => fetchThreadPreview(subject),
  })

  const posts = preview?.posts ?? []
  const mine = preview?.yourCopy ?? null
  const source = preview?.source ?? null
  const action: 'rate' | 'continue' | 'add' | null = mine
    ? (mine.canRate ? (mine.status === 'listening' ? 'continue' : 'rate') : null)
    : source
      ? (source.canRate ? 'rate' : 'add')
      : null

  async function go() {
    if (busy || !action) return
    setBusy(true); setError(null)
    try {
      if (mine) {
        navigate(`/rate/${mine.id}`)
        return
      }
      const copy = await copyAlbumToLibrary(source!.albumId, action === 'add' ? 'to_listen' : 'listening')
      queryClient.invalidateQueries({ queryKey: ['albums'] })
      if (action === 'add') {
        await queryClient.invalidateQueries({ queryKey: previewKey })
        setBusy(false)
        return
      }
      navigate(`/rate/${copy.id}`)
    } catch {
      setError(action === 'add' ? 'Couldn’t add this album. Please try again.' : 'Couldn’t open this album to rate. Please try again.')
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-[calc(100dvh-240px)] flex-col">
      {isLoading ? (
        <div className="flex justify-center py-10"><VinylSpinner size={44} /></div>
      ) : posts.length > 0 && (
        <>
          <p className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-(--c-a8998a) m-0 mb-1">
            Top reviews
          </p>
          {/* The reviews fade into the page — the room goes on past what you can
              read — and "Not yet" waits where they give out. */}
          <div className="grid gap-x-8 xl:grid-cols-3 [mask-image:linear-gradient(to_bottom,#000_30%,transparent)]">
            {posts.map((p, i) => (
              <div
                key={p.id}
                className="rise-in py-3.5 border-b border-(--c-f0ebe3) xl:border-b-0"
                style={{ '--i': i } as CSSProperties}
              >
                <div className="flex items-center gap-3 mb-1">
                  <AuthorLink author={p.author} gap="gap-3">
                    <Avatar name={p.author.name} avatarUrl={p.author.avatarUrl} size={30} />
                    <span className="text-[16px] font-semibold text-(--c-111) truncate group-hover/author:underline underline-offset-2">
                      {p.author.name}
                    </span>
                  </AuthorLink>
                  {p.createdAt && (
                    <span className="text-[11px] text-(--c-c2b8ad) shrink-0">{timeAgo(p.createdAt)}</span>
                  )}
                  {p.author.score != null && (
                    <span
                      className="ml-auto font-display text-[18px] font-bold tabular-nums shrink-0"
                      style={{ color: songScoreColor(p.author.score) }}
                    >
                      {p.author.score.toFixed(2)}
                    </span>
                  )}
                </div>
                <p className="pl-[42px] text-[14.5px] text-(--c-111) leading-relaxed whitespace-pre-wrap break-words line-clamp-4 m-0">
                  {p.body}
                </p>
              </div>
            ))}
          </div>
        </>
      )}

      {/* It takes the room left under the reviews and centres itself in it. */}
      <div className={`flex flex-1 flex-col items-center justify-center text-center gap-3 px-6 py-10 ${posts.length > 0 ? '-mt-6' : ''}`}>
        <Lock size={28} className="text-(--c-c2b8ad)" />
        <p className="font-title text-xl font-bold text-(--c-111) m-0">Not yet</p>
        <p className="text-sm text-(--c-8a7f72) leading-relaxed max-w-sm m-0">
          {LOCKED_COPY[reason ?? ''] ?? 'This thread is not open to you yet.'}
        </p>
        {action && (
          <button
            onClick={go}
            disabled={busy}
            className="mt-2 inline-flex items-center justify-center gap-2 min-w-[140px] h-10 px-5 rounded-full bg-(--c-green-fill) hover:bg-(--c-green-fill-hover) disabled:opacity-70 text-white text-sm font-semibold transition-colors"
          >
            {busy ? <VinylSpinner size={18} /> : action === 'continue' ? 'Continue rating' : action === 'add' ? 'Add to Library' : 'Rate now'}
          </button>
        )}
        {error && <p className="text-[12px] text-(--c-c0392b) m-0">{error}</p>}
      </div>
    </div>
  )
}

/** The record's numbers, above the conversation.
 *
 *  What the room scored it, the tracks it most and least agreed on, and then
 *  every track's room average in album order. Read fresh on every load rather
 *  than seeded as a post, which went stale the moment anyone else rated the
 *  album.
 */
function Summary({ summary }: { summary: ThreadSummary }) {
  // The full list is always open in the desktop rail. Stacked above the
  // conversation on a narrow window, fifteen rows would push the room off
  // screen, so there it waits behind a toggle.
  const [open, setOpen] = useState(false)
  const best = summary.topTrack?.title
  const worst = summary.bottomTrack?.title

  return (
    <div className="pb-5 border-b border-(--c-eee) lg:pb-0 lg:border-0">
      {/* A rule instead of a filled card: these are the record's numbers, not
          another voice in the room, and a panel made them read as one. */}
      <div className="flex items-center gap-6">
        <span
          className="font-display text-[30px] lg:text-[40px] font-bold tabular-nums leading-none shrink-0"
          style={{ color: songScoreColor(summary.meanScore) }}
        >
          {summary.meanScore.toFixed(2)}
        </span>
        <div className="flex-1 min-w-0 flex flex-col gap-1.5">
          {summary.topTrack && <SummaryTrack best track={summary.topTrack} />}
          {summary.bottomTrack && <SummaryTrack best={false} track={summary.bottomTrack} />}
        </div>
      </div>

      {summary.tracks.length > 1 && (
        <>
          <button
            onClick={() => setOpen((o) => !o)}
            className="lg:hidden mt-4 flex items-center gap-1 text-[12px] font-semibold text-(--c-2d6a4f) hover:text-(--c-245c43) transition-colors"
            aria-expanded={open}
          >
            {open ? 'Hide' : 'Every'} track{open ? 's' : ''} {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          <div className={`${open ? 'block' : 'hidden'} lg:block mt-3 lg:mt-6`}>
            <p className="hidden lg:block text-[10.5px] font-bold uppercase tracking-[0.16em] text-(--c-a8998a) m-0 mb-2">
              Track by track
            </p>
            <ol className="m-0 p-0 list-none">
              {summary.tracks.map((t, i) => (
                <TrackAverage
                  key={`${t.trackNumber ?? 'x'}-${t.title}`}
                  track={t}
                  number={t.trackNumber ?? i + 1}
                  index={i}
                  mark={t.title === best ? 'best' : t.title === worst ? 'worst' : null}
                  // Only worth saying when it differs from the album's count:
                  // a song some raters skipped has fewer voices behind it.
                  fewer={t.raters < summary.raters}
                />
              ))}
            </ol>
          </div>
        </>
      )}
    </div>
  )
}

/** One track's room average. The bar runs on the same 0–10 scale as the
 *  number beside it, tinted by it, so a record's shape reads at a glance. */
function TrackAverage({
  track, number, mark, fewer, index,
}: {
  track: ThreadSummary['tracks'][number]
  number: number
  mark: 'best' | 'worst' | null
  fewer: boolean
  index: number
}) {
  const color = songScoreColor(track.score)
  return (
    <li className="rise-in flex items-center gap-2.5 py-[5px] min-w-0" style={{ '--i': index } as CSSProperties}>
      <span className="w-5 text-right text-[11.5px] text-(--c-b5aa9c) tabular-nums shrink-0">{number}</span>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className={`text-[13px] truncate ${mark ? 'font-semibold text-(--c-111)' : 'text-(--c-44403c)'}`}>
            {track.title}
          </span>
          {mark && (
            <Triangle
              size={9}
              color={mark === 'best' ? 'var(--c-2d6a4f)' : DOWN}
              style={mark === 'best' ? undefined : { transform: 'rotate(180deg)' }}
              className="shrink-0"
            />
          )}
          {fewer && (
            <span className="text-[10.5px] text-(--c-b5aa9c) shrink-0 tabular-nums">
              {track.raters} {track.raters === 1 ? 'rater' : 'raters'}
            </span>
          )}
        </div>
        <div className="mt-1 h-[3px] rounded-full bg-(--c-ece6dc) overflow-hidden">
          <div className="grow-x h-full rounded-full" style={{ width: `${track.score * 10}%`, background: color, '--i': index } as CSSProperties} />
        </div>
      </div>
      <span className="font-display w-8 text-right text-[14px] font-bold tabular-nums shrink-0" style={{ color }}>
        {track.score.toFixed(1)}
      </span>
    </li>
  )
}

/** The app already marks a best and worst track with a green triangle up and a
 *  red one down. Same shapes and colours here so the mark means one thing
 *  everywhere — outlined rather than filled, since these are the room's picks
 *  and not the reader's own. */
function SummaryTrack({ best, track }: { best: boolean; track: { title: string; score: number } }) {
  return (
    <div className="flex items-center gap-2 min-w-0">
      <Triangle
        size={10}
        color={best ? 'var(--c-2d6a4f)' : DOWN}
        style={best ? undefined : { transform: 'rotate(180deg)' }}
        className="shrink-0"
      />
      <span className="text-[13px] font-medium text-(--c-111) truncate">{track.title}</span>
      <span
        className="font-display text-[14px] font-bold tabular-nums shrink-0 ml-auto"
        style={{ color: songScoreColor(track.score) }}
      >
        {track.score.toFixed(1)}
      </span>
    </div>
  )
}

/** One post. The overflow menu carries the same four actions as mobile's
 *  long-press sheet: Reply, Copy text, Flag as spoiler, Report — deliberately
 *  no Block. */
function PostRow({
  post, onChanged, onReply, fresh,
}: {
  post: DiscussionPost
  onChanged: () => void
  onReply: (p: DiscussionPost) => void
  fresh: { id: number; parentId: number | null } | null
}) {
  const [menu, setMenu] = useState(false)
  // Whose full rating is open: this post's, or one of its replies'.
  const [reviewOf, setReviewOf] = useState<number | null>(null)
  // A blurred spoiler is revealed per reader and stays revealed only for this
  // visit — the flag protects everyone else's first read, not this one's.
  const [revealed, setRevealed] = useState(false)
  // Replies are fetched only when someone asks for them: most posts have none,
  // and a thread of thirty would otherwise issue thirty requests on mount.
  const [open, setOpen] = useState(false)
  // A reply the reader just sent opens its parent, so they see it arrive
  // instead of a count ticking up on a closed list. Adjusted during render,
  // once per reply, rather than in an effect that would paint closed first.
  const [openedFor, setOpenedFor] = useState<number | null>(null)
  if (fresh?.parentId === post.id && openedFor !== fresh.id) {
    setOpenedFor(fresh.id)
    setOpen(true)
  }
  const { data: replies = [], isLoading: repliesLoading } = useQuery({
    queryKey: ['replies', post.id],
    queryFn: () => fetchReplies(post.id),
    enabled: open,
  })

  // Escape closes the actions menu. Without it the invisible backdrop that
  // catches the dismissing click stays over the page, and a reader who opened
  // the menu from the keyboard has no way to put it away.
  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [menu])

  const system = post.kind === 'system'
  const hidden = post.isSpoiler && !revealed && !system

  // Your own post or reply can be deleted (a tombstone stays, for the replies
  // under it). A review takes the review on your copy with it, and the pages
  // that show it are refreshed.
  const queryClient = useQueryClient()
  async function remove(target: DiscussionPost) {
    const review = target.kind === 'review'
    const what = review ? 'review' : target.parentId ? 'reply' : 'post'
    if (!confirm(`Delete your ${what}?${review ? ' It comes off your album page too.' : ''}`)) return
    try {
      await deletePost(target.id)
    } catch {
      alert(`Couldn't delete your ${what}. Please try again.`)
      return
    }
    queryClient.invalidateQueries({ queryKey: ['replies', post.id] })
    if (review) {
      for (const queryKey of [['album'], ['albums'], ['feed'], ['top-reviews'], ['reviews'], ['threadPreview']]) {
        queryClient.invalidateQueries({ queryKey })
      }
    }
    onChanged()
  }

  async function act(value: string) {
    setMenu(false)
    if (value === 'reply') return onReply(post)
    if (value === 'delete') return remove(post)
    if (value === 'copy') {
      await navigator.clipboard.writeText(post.body).catch(() => {})
      return
    }
    if (value === 'spoiler') {
      await flagSpoiler(post.id).catch(() => {})
      return onChanged()
    }
    if (value === 'report') {
      if (!confirm('Report this post? A few reports hide it while it is looked at.')) return
      await reportPost(post.id, 'abuse').catch(() => {})
      onChanged()
    }
  }

  if (post.deleted) {
    return (
      <p className="text-[13px] italic text-(--c-c2b8ad) py-3.5 border-b border-(--c-f0ebe3) m-0">
        This post was removed.
      </p>
    )
  }

  if (system) {
    return (
      <div className="bg-(--c-2d6a4f)/8 rounded-xl px-4 py-3.5 mb-3">
        <p className="text-[10px] font-bold tracking-[0.1em] text-(--c-2d6a4f) mb-1 m-0">PRESS&rsquo;D</p>
        <p className="font-display text-[15px] text-(--c-111) leading-relaxed whitespace-pre-wrap break-words m-0">
          {post.body}
        </p>
      </div>
    )
  }

  return (
    <div className={`group py-3.5 border-b border-(--c-f0ebe3) rounded-lg ${fresh?.id === post.id ? 'flash' : ''}`}>
      <div className="flex items-center gap-3 mb-1">
        {/* The person first and largest. Whose opinion this is matters more than
            what they scored it — so their face, then their name. */}
        <AuthorLink author={post.author} gap="gap-3">
          <Avatar name={post.author?.name ?? '?'} avatarUrl={post.author?.avatarUrl} size={30} />
          <span className="text-[16px] font-semibold text-(--c-111) truncate group-hover/author:underline underline-offset-2">
            {post.author?.name ?? 'Unknown'}
          </span>
        </AuthorLink>
        {post.createdAt && (
          <span className="text-[11px] text-(--c-c2b8ad) shrink-0">{timeAgo(post.createdAt)}</span>
        )}
        <div className="ml-auto flex items-center gap-2.5 shrink-0">
          {post.author?.score != null && (
            <span
              className="font-display text-[18px] font-bold tabular-nums"
              style={{ color: songScoreColor(post.author.score) }}
            >
              {post.author.score.toFixed(2)}
            </span>
          )}
          {/* A score means a rated copy stands behind the post, so there is a
              full rating to open. Always visible, unlike the overflow menu:
              it's something to read, not an action to tuck away. */}
          {post.author?.score != null && (
            <FullReviewButton name={post.author?.name ?? 'their'} onOpen={() => setReviewOf(post.id)} />
          )}
          <div className="relative">
            <button
              onClick={() => setMenu((v) => !v)}
              aria-label="Post actions"
              className="text-(--c-ccc) hover:text-(--c-555) opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
            >
              <MoreHorizontal size={16} />
            </button>
            {menu && (
              <>
                {/* Catches the click that dismisses the menu. */}
                <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
                <div className="menu-in absolute right-0 top-6 z-20 w-44 bg-(--c-fff) border border-(--c-e8e2d9) rounded-xl shadow-lg py-1">
                  {[
                    { value: 'reply', label: 'Reply' },
                    { value: 'copy', label: 'Copy text' },
                    ...(post.canDelete
                      ? [{ value: 'delete', label: post.kind === 'review' ? 'Delete review' : 'Delete post' }]
                      : [
                          { value: 'spoiler', label: 'Flag as spoiler' },
                          { value: 'report', label: 'Report post' },
                        ]),
                  ].map((o) => (
                    <button
                      key={o.value}
                      onClick={() => act(o.value)}
                      className="w-full text-left px-3.5 py-2 text-[13px] text-(--c-444) hover:bg-(--c-f7f5f2) transition-colors"
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Everything under the name hangs from it, not from the avatar: 30px of
          face plus the 12px gap. */}
      <div className="pl-[42px]">
      {hidden ? (
        <button
          onClick={() => setRevealed(true)}
          className="text-[14px] italic text-(--c-bbb) hover:text-(--c-888) transition-colors text-left"
        >
          Spoiler — click to read
        </button>
      ) : (
        <p className="text-[14.5px] text-(--c-111) leading-relaxed whitespace-pre-wrap break-words m-0">
          {post.body}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 mt-2.5">
        <VoteButtons
          postId={post.id}
          likes={post.likeCount}
          myVote={post.myVote}
        />
        <ReactionBar postId={post.id} reactions={post.reactions} />
        {/* The bubble opens the replies and starts one of your own; open, it
            folds them away. */}
        <ReplyBubble
          count={post.replyCount}
          open={open}
          onClick={() => {
            if (open) { setOpen(false); return }
            if (post.replyCount > 0) setOpen(true)
            onReply(post)
          }}
        />
      </div>

      {/* Indented and ruled on the left so a reply reads as hanging off the post
          above it rather than as another post in the thread. */}
      {open && (
        <div className="mt-3 pl-3.5 border-l-2 border-(--c-f0ebe3)">
          {repliesLoading ? (
            <div className="flex items-center gap-1.5 text-(--c-bbb) text-xs py-2">
              <VinylSpinner size={44} /> Loading replies…
            </div>
          ) : (
            replies.map((r, ri) => (
              <div
                key={r.id}
                className={`py-2 rounded-lg rise-in ${fresh?.id === r.id ? 'flash' : ''}`}
                style={{ '--i': ri } as CSSProperties}
              >
                {r.deleted ? (
                  <p className="text-[13px] italic text-(--c-c2b8ad) m-0">This reply was removed.</p>
                ) : (
                  <>
                    <div className="flex items-center gap-2.5 mb-0.5">
                      <AuthorLink author={r.author} gap="gap-2.5">
                        <Avatar name={r.author?.name ?? '?'} avatarUrl={r.author?.avatarUrl} size={22} />
                        <span className="text-[13.5px] font-semibold text-(--c-111) truncate group-hover/author:underline underline-offset-2">
                          {r.author?.name ?? 'Unknown'}
                        </span>
                      </AuthorLink>
                      {r.createdAt && (
                        <span className="text-[10.5px] text-(--c-c2b8ad) shrink-0">{timeAgo(r.createdAt)}</span>
                      )}
                      {r.author?.score != null && (
                        <span
                          className="font-display text-[15px] font-bold tabular-nums ml-auto shrink-0"
                          style={{ color: songScoreColor(r.author.score) }}
                        >
                          {r.author.score.toFixed(2)}
                        </span>
                      )}
                      {r.author?.score != null && (
                        <FullReviewButton compact name={r.author?.name ?? 'their'} onOpen={() => setReviewOf(r.id)} />
                      )}
                    </div>
                    <p className="text-[13.5px] text-(--c-111) leading-relaxed whitespace-pre-wrap break-words m-0">
                      {r.body}
                    </p>
                    <div className="mt-1.5 flex items-center gap-3">
                      <VoteButtons
                        postId={r.id}
                        likes={r.likeCount}
                        myVote={r.myVote}
                        compact
                      />
                      <ReactionBar postId={r.id} reactions={r.reactions} />
                      {r.canDelete && (
                        <button
                          type="button"
                          onClick={() => remove(r)}
                          aria-label="Delete your reply"
                          title="Delete your reply"
                          className="text-(--c-c2b8ad) hover:text-(--c-c0392b) transition-colors"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            ))
          )}
        </div>
      )}
      </div>
      {reviewOf != null && <FullReviewModal postId={reviewOf} onClose={() => setReviewOf(null)} />}
    </div>
  )
}

/** Someone's full rating of the record — beside the overflow menu on a post,
 *  and on a reply. An icon that drops down one named action, so the icon can
 *  stay quiet while what it opens is still spelled out, with whose it is. */
/** A post's author, linking to their profile — public to every user, so the
 *  name works whether or not you've friended them. */
function AuthorLink({ author, gap, children }: { author: PostAuthor | null; gap: string; children: ReactNode }) {
  if (!author) return <span className={`flex min-w-0 items-center ${gap}`}>{children}</span>
  return (
    <Link
      to={`/u/${author.id}`}
      className={`group/author flex min-w-0 items-center no-underline ${gap}`}
      aria-label={`Open ${author.name}'s profile`}
    >
      {children}
    </Link>
  )
}

function FullReviewButton({
  name, onOpen, compact = false,
}: {
  name: string
  onOpen: () => void
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)

  // Escape closes it, for the same reason as the overflow menu: otherwise the
  // invisible backdrop stays over the page for a keyboard user.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-label={`${name}'s full review`}
        aria-expanded={open}
        className={`transition-colors ${open ? 'text-(--c-2d6a4f)' : 'text-(--c-b5aa9c) hover:text-(--c-2d6a4f)'}`}
      >
        <FileText size={compact ? 13 : 15} />
      </button>
      {open && (
        <>
          {/* Catches the click that dismisses the dropdown. */}
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="menu-in absolute right-0 top-6 z-20 bg-(--c-fff) border border-(--c-e8e2d9) rounded-xl shadow-lg py-1">
            <button
              onClick={() => { setOpen(false); onOpen() }}
              className="w-full flex items-center gap-2 whitespace-nowrap text-left px-3.5 py-2 text-[13px] text-(--c-444) hover:bg-(--c-f7f5f2) transition-colors"
            >
              <FileText size={13} className="text-(--c-8a7f72)" />
              Access {name}&rsquo;s full review
            </button>
          </div>
        </>
      )}
    </div>
  )
}
