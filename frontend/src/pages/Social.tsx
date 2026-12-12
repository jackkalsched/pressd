import { useState, useEffect, useRef } from 'react'
import ReactionBar from '../components/ReactionBar'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Music, Search, UserPlus, Check, Heart, X, Clock, MessageCircle, Star, BookOpen, Users, ChevronDown } from 'lucide-react'
import {
  fetchFeed, searchUsers, addFriend, toggleLike, LIKE_QUERY_KEYS,
  fetchFriendRequests, acceptFriendRequest, declineFriendRequest,
  fetchFriends, fetchFriendReviews, fetchDiscussionFeed, fetchCompare,
} from '../api'
import type { FeedItem, UserSearchResult, FriendReview } from '../api'
import type { FeedPost } from '../types'
import { songScoreColor } from '../types'
import { useUser } from '../context/UserContext'
import CommentThread from '../components/CommentThread'
import { threadPath } from '../lib/threads'
import CoverImg from '../components/CoverImg'
import CompareCard from '../components/CompareCard'
import VinylSpinner from '../components/VinylSpinner'

function timeAgo(dateStr?: string): string {
  if (!dateStr) return ''
  const diff = Date.now() - new Date(dateStr).getTime()
  const days = Math.floor(diff / 86400000)
  if (days === 0) return 'today'
  if (days === 1) return '1 day ago'
  if (days < 30) return `${days} days ago`
  const months = Math.floor(days / 30)
  if (months === 1) return '1 month ago'
  return `${months} months ago`
}

function avatarColor(name: string): string {
  const colors = ['var(--c-2d6a4f)', 'var(--c-1d4ed8)', 'var(--c-7c3aed)', 'var(--c-b45309)', 'var(--c-0f766e)', 'var(--c-be185d)', 'var(--c-c2410c)']
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % colors.length
  return colors[h]
}

function FriendAvatar({ name, avatarUrl, size = 32 }: { name: string; avatarUrl?: string; size?: number }) {
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
      />
    )
  }
  return (
    <div style={{
      width: size, height: size, borderRadius: '50%', background: avatarColor(name),
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      color: 'var(--c-fff)', fontSize: size * 0.42, fontWeight: 700, flexShrink: 0,
    }}>
      {name[0].toUpperCase()}
    </div>
  )
}

function scoreColor(score: number): string {
  if (score >= 8.5) return 'var(--c-1a7a3c)'
  if (score >= 7) return 'var(--c-2d6a4f)'
  if (score >= 5.5) return 'var(--c-b45309)'
  return 'var(--c-c0392b)'
}

function FeedCard({ item }: { item: FeedItem }) {
  const { activeUser, setViewingUser } = useUser()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const isRec = item.type === 'recommendation'
  const isReview = item.type === 'review'
  const [liked, setLiked] = useState(!!item.liked_by_me)
  const [likeCount, setLikeCount] = useState(item.like_count ?? 0)
  const [liking, setLiking] = useState(false)
  const [showComments, setShowComments] = useState(false)

  function handleView() {
    if (isRec) {
      // A recommendation lands in your own library — view it as yourself.
      navigate(`/album/${item.album_id}`)
    } else {
      setViewingUser({ id: item.friend.id, name: item.friend.name, avatarUrl: item.friend.avatar_url })
      navigate(`/album/${item.album_id}`)
    }
  }

  async function handleLike() {
    if (!activeUser || liking) return
    setLiking(true)
    // optimistic update
    const wasLiked = liked
    setLiked(!wasLiked)
    setLikeCount(c => wasLiked ? c - 1 : c + 1)
    try {
      await toggleLike(activeUser.id, item.album_id)
      for (const queryKey of LIKE_QUERY_KEYS) queryClient.invalidateQueries({ queryKey })
    } catch {
      // revert
      setLiked(wasLiked)
      setLikeCount(c => wasLiked ? c + 1 : c - 1)
    } finally {
      setLiking(false)
    }
  }

  const timestamp = isRec ? item.recommended_at : isReview ? item.review_at : item.date_rated

  return (
    <div className="bg-(--c-fff) border border-(--c-e2e2e2) rounded-2xl p-5 hover:border-(--c-c8c8c8) transition-colors self-start">
      <div className="flex gap-5">
        {/* Album art */}
        <div className="w-24 h-24 shrink-0 rounded-xl overflow-hidden bg-(--c-e8e8e8) flex items-center justify-center text-(--c-aaa)">
          {item.album_art_url
            ? <CoverImg url={item.album_art_url} displayPx={96} alt={item.album_name} className="w-full h-full object-cover" />
            : <Music size={30} />}
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2 mb-1">
            <button
              onClick={() => {
                setViewingUser({ id: item.friend.id, name: item.friend.name, avatarUrl: item.friend.avatar_url })
                navigate(`/u/${item.friend.id}`)
              }}
              className="flex items-center gap-2 min-w-0 group/friend"
            >
              <FriendAvatar name={item.friend.name} avatarUrl={item.friend.avatar_url} size={22} />
              <span className="text-sm font-semibold text-(--c-111) truncate group-hover/friend:underline underline-offset-2">{item.friend.name}</span>
            </button>
            {timestamp && (
              <span className="text-xs text-(--c-aaa) shrink-0">{timeAgo(timestamp)}</span>
            )}
          </div>

          {isRec ? (
            <p className="text-sm text-(--c-444) leading-snug mb-3 flex items-start gap-1.5">
              <Star size={13} className="text-(--c-ea7a2a) shrink-0 mt-0.5" fill="var(--c-ea7a2a)" strokeWidth={0} />
              <span>
                recommended{' '}
                <span className="font-medium text-(--c-111)">{item.album_name}</span>
                {' '}by{' '}
                <span className="font-medium text-(--c-111)">{item.artist}</span>
                {' '}to you
              </span>
            </p>
          ) : isReview ? (
            <>
              <p className="text-sm text-(--c-444) leading-snug mb-2 flex items-start gap-1.5">
                <BookOpen size={13} className="text-(--c-2d6a4f) shrink-0 mt-0.5" strokeWidth={2} />
                <span>
                  reviewed{' '}
                  <span className="font-medium text-(--c-111)">{item.album_name}</span>
                  {' '}by{' '}
                  <span className="font-medium text-(--c-111)">{item.artist}</span>
                  {item.score != null && (
                    <>
                      {' · '}
                      <span className="font-bold tabular-nums" style={{ color: scoreColor(item.score) }}>
                        {item.score.toFixed(2)}
                      </span>
                    </>
                  )}
                </span>
              </p>
              {item.review_excerpt && (
                <p className="text-[13px] text-(--c-555) leading-relaxed mb-3 italic border-l-2 border-(--c-e2e2e2) pl-3">
                  {item.review_excerpt}
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-(--c-444) leading-snug mb-3">
              rated{' '}
              <span className="font-medium text-(--c-111)">{item.album_name}</span>
              {' '}by{' '}
              <span className="font-medium text-(--c-111)">{item.artist}</span>
              {' '}a{' '}
              <span className="font-bold tabular-nums" style={{ color: scoreColor(item.score ?? 0) }}>
                {(item.score ?? 0).toFixed(2)}
              </span>
            </p>
          )}

          <div className="flex items-center justify-between">
            <button
              onClick={handleView}
              className="text-xs font-medium text-(--c-2d6a4f) hover:text-(--c-245c43) transition-colors"
            >
              {isRec ? 'View album →' : isReview ? 'Read full review →' : 'View full rating →'}
            </button>

            {!isRec && (
              <div className="flex items-center gap-4">
                <button
                  onClick={() => setShowComments(s => !s)}
                  className={`flex items-center gap-1.5 text-xs font-medium transition-colors ${
                    showComments ? 'text-(--c-2d6a4f)' : 'text-(--c-bbb) hover:text-(--c-2d6a4f)'
                  }`}
                  aria-label="Comments"
                >
                  <MessageCircle size={14} strokeWidth={1.75} />
                  {(item.comment_count ?? 0) > 0 && <span>{item.comment_count}</span>}
                </button>

                <button
                  onClick={handleLike}
                  disabled={liking}
                  className={`flex items-center gap-1.5 text-xs font-medium transition-colors ${
                    liked ? 'text-(--c-e05555)' : 'text-(--c-bbb) hover:text-(--c-e05555)'
                  }`}
                  aria-label={liked ? 'Unlike' : 'Like'}
                >
                  <Heart
                    size={14}
                    className="transition-transform active:scale-125"
                    fill={liked ? 'currentColor' : 'none'}
                    strokeWidth={liked ? 0 : 1.75}
                  />
                  {likeCount > 0 && <span>{likeCount}</span>}
                </button>
                {item.post_id != null && <ReactionBar postId={item.post_id} reactions={item.reactions ?? []} max={3} />}
              </div>
            )}
          </div>
        </div>
      </div>

      {!isRec && showComments && (
        <div className="mt-3 pt-3 border-t border-(--c-f0f0f0)">
          <CommentThread albumId={item.album_id} />
        </div>
      )}
    </div>
  )
}

function FriendsMenu() {
  const { activeUser } = useUser()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<Set<number>>(new Set())
  const menuRef = useRef<HTMLDivElement | null>(null)

  const { data: requests } = useQuery({
    queryKey: ['friend-requests', activeUser?.id],
    queryFn: () => fetchFriendRequests(activeUser!.id),
    enabled: !!activeUser,
    staleTime: 30_000,
  })
  const { data: friends } = useQuery({
    queryKey: ['friends', activeUser?.id],
    queryFn: () => fetchFriends(activeUser!.id),
    enabled: !!activeUser,
    staleTime: 30_000,
  })

  useEffect(() => {
    if (!open) return
    function handler(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  const incoming = requests?.incoming ?? []
  const outgoing = requests?.outgoing ?? []
  const accepted = friends ?? []

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ['friend-requests'] })
    queryClient.invalidateQueries({ queryKey: ['friends'] })
    queryClient.invalidateQueries({ queryKey: ['feed'] })
  }

  async function act(otherId: number, fn: (uid: number, oid: number) => Promise<void>) {
    if (busy.has(otherId)) return
    setBusy(prev => new Set(prev).add(otherId))
    try {
      await fn(activeUser!.id, otherId)
      refresh()
    } finally {
      setBusy(prev => { const n = new Set(prev); n.delete(otherId); return n })
    }
  }

  return (
    <div ref={menuRef} className="relative shrink-0">
      <button
        onClick={() => setOpen(o => !o)}
        className="flex items-center gap-2 px-3 py-2.5 bg-(--c-f5f5f5) border border-(--c-e2e2e2) rounded-xl text-sm font-medium text-(--c-111) hover:border-(--c-2d6a4f) transition-colors"
      >
        <Users size={14} className="text-(--c-777)" />
        <span>Friends</span>
        <span className="text-(--c-999)">{accepted.length}</span>
        {incoming.length > 0 && (
          <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-(--c-green-fill) text-white text-[10px] font-bold flex items-center justify-center">
            {incoming.length}
          </span>
        )}
        <ChevronDown size={14} className={`text-(--c-aaa) transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute top-full right-0 mt-2 w-80 max-w-[90vw] max-h-[70vh] overflow-y-auto bg-(--c-fff) border border-(--c-e2e2e2) rounded-xl shadow-lg z-20">
          {incoming.length > 0 && (
            <div className="border-b border-(--c-f0f0f0)">
              <p className="px-4 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-(--c-aaa)">Requests</p>
              {incoming.map(u => (
                <div key={`in-${u.id}`} className="flex items-center gap-3 px-4 py-2.5">
                  <FriendAvatar name={u.name} avatarUrl={u.avatarUrl} size={28} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-(--c-111) truncate">{u.name}</p>
                    <p className="text-[11px] text-(--c-aaa)">wants to be friends</p>
                  </div>
                  <button
                    onClick={() => act(u.id, acceptFriendRequest)}
                    disabled={busy.has(u.id)}
                    className="flex items-center gap-1 text-xs font-semibold text-white bg-(--c-green-fill) hover:bg-(--c-green-fill-hover) px-2.5 py-1.5 rounded-lg transition-colors disabled:opacity-50"
                  >
                    <Check size={12} /> Accept
                  </button>
                  <button
                    onClick={() => act(u.id, declineFriendRequest)}
                    disabled={busy.has(u.id)}
                    className="text-(--c-999) hover:text-(--c-c0392b) px-1 py-1.5 transition-colors disabled:opacity-50"
                    aria-label="Decline"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {accepted.map(u => (
            <button
              key={`fr-${u.id}`}
              onClick={() => { setOpen(false); navigate(`/u/${u.id}`) }}
              className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-(--c-fafafa) transition-colors"
            >
              <FriendAvatar name={u.name} avatarUrl={u.avatarUrl} size={28} />
              <span className="flex-1 min-w-0 text-sm font-medium text-(--c-111) truncate">{u.name}</span>
              <Check size={14} className="text-(--c-2d6a4f) shrink-0" />
            </button>
          ))}

          {outgoing.map(u => (
            <div key={`out-${u.id}`} className="flex items-center gap-3 px-4 py-2.5">
              <FriendAvatar name={u.name} avatarUrl={u.avatarUrl} size={28} />
              <span className="flex-1 min-w-0 text-sm font-medium text-(--c-111) truncate">{u.name}</span>
              <span className="flex items-center gap-1 text-[11px] text-(--c-aaa) font-medium shrink-0">
                <Clock size={11} /> Pending
              </span>
              <button
                onClick={() => act(u.id, declineFriendRequest)}
                disabled={busy.has(u.id)}
                className="text-(--c-bbb) hover:text-(--c-c0392b) px-1 transition-colors disabled:opacity-50"
                aria-label="Cancel request"
              >
                <X size={13} />
              </button>
            </div>
          ))}

          {incoming.length === 0 && accepted.length === 0 && outgoing.length === 0 && (
            <p className="px-4 py-4 text-xs text-(--c-bbb)">No friends yet — search for people above.</p>
          )}
        </div>
      )}
    </div>
  )
}

function FindPeople() {
  const { activeUser } = useUser()
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<UserSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [sent, setSent] = useState<Set<number>>(new Set())
  const [becameFriends, setBecameFriends] = useState<Set<number>>(new Set())
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (debounce.current) clearTimeout(debounce.current)
    if (!query.trim()) { setResults([]); return }
    debounce.current = setTimeout(async () => {
      setSearching(true)
      const res = await searchUsers(query, activeUser!.id)
      setResults(res)
      setSearching(false)
    }, 300)
    return () => { if (debounce.current) clearTimeout(debounce.current) }
  }, [query, activeUser])

  async function handleAdd(user: UserSearchResult) {
    const r = await addFriend(activeUser!.id, user.id)
    if (r.status === 'accepted') {
      setBecameFriends(prev => new Set(prev).add(user.id))
    } else {
      setSent(prev => new Set(prev).add(user.id))
    }
    queryClient.invalidateQueries({ queryKey: ['friends'] })
    queryClient.invalidateQueries({ queryKey: ['feed'] })
    queryClient.invalidateQueries({ queryKey: ['friend-requests'] })
  }

  return (
    <div className="relative w-44 sm:w-64 md:w-72 shrink-0">
      <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-(--c-bbb) pointer-events-none" />
      <input
        value={query}
        onChange={e => setQuery(e.target.value)}
        placeholder="Find people…"
        className="w-full pl-8 pr-8 py-2.5 bg-(--c-f5f5f5) border border-(--c-e2e2e2) rounded-xl text-sm text-(--c-111) placeholder:text-(--c-bbb) focus:outline-none focus:border-(--c-2d6a4f) transition-colors"
      />
      {searching && <VinylSpinner size={15} className="absolute right-3 top-1/2 -translate-y-1/2" />}

      {results.length > 0 && (
        <div className="absolute top-full right-0 mt-2 w-80 max-w-[90vw] bg-(--c-fff) border border-(--c-e2e2e2) rounded-xl overflow-hidden divide-y divide-(--c-f0f0f0) shadow-lg z-20">
          {results.map(u => {
            const isFriend = u.already_friends || becameFriends.has(u.id)
            const requested = !isFriend && (u.request_sent || sent.has(u.id))
            const theyAsked = !isFriend && !requested && u.request_received
            return (
              <div key={u.id} className="flex items-center gap-3 px-4 py-3 bg-(--c-fff)">
                <div
                  className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
                  style={{ background: 'var(--c-2d6a4f)' }}
                >
                  {u.name[0].toUpperCase()}
                </div>
                <span className="flex-1 text-sm font-medium text-(--c-111)">{u.name}</span>
                {isFriend ? (
                  <span className="flex items-center gap-1 text-xs text-(--c-2d6a4f) font-medium">
                    <Check size={13} /> Friends
                  </span>
                ) : requested ? (
                  <span className="flex items-center gap-1 text-xs text-(--c-aaa) font-medium">
                    <Clock size={12} /> Requested
                  </span>
                ) : (
                  <button
                    onClick={() => handleAdd(u)}
                    className="flex items-center gap-1.5 text-xs font-semibold text-white bg-(--c-green-fill) hover:bg-(--c-green-fill-hover) px-3 py-1.5 rounded-lg transition-colors"
                  >
                    {theyAsked ? <><Check size={12} /> Accept</> : <><UserPlus size={12} /> Add</>}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

      {query.trim() && !searching && results.length === 0 && (
        <div className="absolute top-full right-0 mt-2 w-80 max-w-[90vw] bg-(--c-fff) border border-(--c-e2e2e2) rounded-xl px-4 py-3 shadow-lg z-20">
          <p className="text-xs text-(--c-bbb)">No users found.</p>
        </div>
      )}
    </div>
  )
}

function ReviewCard({ review }: { review: FriendReview }) {
  const { activeUser, setViewingUser } = useUser()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [liked, setLiked] = useState(review.liked_by_me)
  const [likeCount, setLikeCount] = useState(review.like_count)
  const [liking, setLiking] = useState(false)
  const [showComments, setShowComments] = useState(false)
  const [expanded, setExpanded] = useState(false)

  const isLong = review.review.length > 420
  const shown = isLong && !expanded ? review.review.slice(0, 420).trimEnd() + '…' : review.review

  function handleView() {
    setViewingUser({ id: review.friend.id, name: review.friend.name, avatarUrl: review.friend.avatar_url })
    navigate(`/album/${review.album_id}`)
  }

  async function handleLike() {
    if (!activeUser || liking) return
    setLiking(true)
    const wasLiked = liked
    setLiked(!wasLiked)
    setLikeCount(c => wasLiked ? c - 1 : c + 1)
    try {
      await toggleLike(activeUser.id, review.album_id)
      for (const queryKey of LIKE_QUERY_KEYS) queryClient.invalidateQueries({ queryKey })
    } catch {
      setLiked(wasLiked)
      setLikeCount(c => wasLiked ? c + 1 : c - 1)
    } finally {
      setLiking(false)
    }
  }

  return (
    <div className="bg-(--c-fff) border border-(--c-e2e2e2) rounded-2xl p-5 hover:border-(--c-c8c8c8) transition-colors self-start">
      <div className="flex gap-4 mb-3">
        <div className="w-16 h-16 shrink-0 rounded-lg overflow-hidden bg-(--c-e8e8e8) flex items-center justify-center text-(--c-aaa)">
          {review.album_art_url
            ? <CoverImg url={review.album_art_url} displayPx={64} alt={review.album_name} className="w-full h-full object-cover" />
            : <Music size={22} />}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => {
                setViewingUser({ id: review.friend.id, name: review.friend.name, avatarUrl: review.friend.avatar_url })
                navigate(`/u/${review.friend.id}`)
              }}
              className="flex items-center gap-2 min-w-0 group/friend"
            >
              <FriendAvatar name={review.friend.name} avatarUrl={review.friend.avatar_url} size={20} />
              <span className="text-sm font-semibold text-(--c-111) truncate group-hover/friend:underline underline-offset-2">{review.friend.name}</span>
            </button>
            {review.review_at && <span className="text-xs text-(--c-aaa) shrink-0 ml-auto">{timeAgo(review.review_at)}</span>}
          </div>
          <p className="text-xs text-(--c-666) mt-1 truncate">
            <span className="font-medium text-(--c-111)">{review.album_name}</span>
            {' · '}{review.artist}
            {review.score != null && (
              <>{' · '}<span className="font-bold tabular-nums" style={{ color: scoreColor(review.score) }}>{review.score.toFixed(2)}</span></>
            )}
          </p>
        </div>
      </div>

      <p className="text-[13px] text-(--c-3c3530) leading-relaxed whitespace-pre-wrap break-words mb-1">{shown}</p>
      {isLong && (
        <button onClick={() => setExpanded(e => !e)} className="text-xs font-medium text-(--c-2d6a4f) hover:text-(--c-245c43) mb-2">
          {expanded ? 'Show less' : 'Read more'}
        </button>
      )}

      <div className="flex items-center justify-between mt-2">
        <button onClick={handleView} className="text-xs font-medium text-(--c-2d6a4f) hover:text-(--c-245c43) transition-colors">
          View album →
        </button>
        <div className="flex items-center gap-4">
          <button
            onClick={() => setShowComments(s => !s)}
            className={`flex items-center gap-1.5 text-xs font-medium transition-colors ${showComments ? 'text-(--c-2d6a4f)' : 'text-(--c-bbb) hover:text-(--c-2d6a4f)'}`}
            aria-label="Comments"
          >
            <MessageCircle size={14} strokeWidth={1.75} />
            {review.comment_count > 0 && <span>{review.comment_count}</span>}
          </button>
          <button
            onClick={handleLike}
            disabled={liking}
            className={`flex items-center gap-1.5 text-xs font-medium transition-colors ${liked ? 'text-(--c-e05555)' : 'text-(--c-bbb) hover:text-(--c-e05555)'}`}
            aria-label={liked ? 'Unlike' : 'Like'}
          >
            <Heart size={14} className="transition-transform active:scale-125" fill={liked ? 'currentColor' : 'none'} strokeWidth={liked ? 0 : 1.75} />
            {likeCount > 0 && <span>{likeCount}</span>}
          </button>
          {review.post_id != null && <ReactionBar postId={review.post_id} reactions={review.reactions ?? []} max={3} />}
        </div>
      </div>

      {showComments && (
        <div className="mt-3 pt-3 border-t border-(--c-f0f0f0)">
          <CommentThread albumId={review.album_id} />
        </div>
      )}
    </div>
  )
}

function ReviewsTab() {
  const { activeUser } = useUser()
  const [sort, setSort] = useState<'recent' | 'top'>('recent')

  const { data: reviews = [], isLoading } = useQuery({
    queryKey: ['friend-reviews', sort, activeUser?.id],
    queryFn: () => fetchFriendReviews(sort),
    enabled: !!activeUser,
    staleTime: 60_000,
  })

  const sortBtn = (key: 'recent' | 'top', label: string) => (
    <button
      onClick={() => setSort(key)}
      className={`text-xs font-medium px-3 py-1.5 rounded-full transition-colors ${
        sort === key ? 'bg-(--c-green-fill) text-white' : 'bg-(--c-f0f0f0) text-(--c-777) hover:bg-(--c-e8e8e8)'
      }`}
    >
      {label}
    </button>
  )

  return (
    <div>
      <div className="flex items-center gap-2 mb-4">
        {sortBtn('recent', 'Recent')}
        {sortBtn('top', 'Most liked')}
      </div>

      {isLoading ? (
        <div className="flex items-center gap-2 text-(--c-aaa)">
          <VinylSpinner size={44} /> Loading…
        </div>
      ) : reviews.length === 0 ? (
        <div className="text-center py-16">
          <p className="text-(--c-bbb) text-sm">No reviews yet.</p>
          <p className="text-(--c-ccc) text-xs mt-1">When your friends write reviews, they'll show up here.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
          {reviews.map(r => <ReviewCard key={r.album_id} review={r} />)}
        </div>
      )}
    </div>
  )
}

/** The discussion feed: what the people you follow have been saying in the
 *  rooms, plus anything said back to you.
 *
 *  Replies to you are not friend-scoped and are marked — anyone who has rated
 *  the record can answer you, and hiding that would leave you looking like you
 *  ignored them (.claude/rules/threads-reviews-likes.md).
 */
function DiscussionsTab() {
  const { data, isLoading } = useQuery({
    queryKey: ['discussionFeed'],
    queryFn: () => fetchDiscussionFeed(),
    staleTime: 60_000,
  })
  const posts = data?.posts ?? []

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-(--c-aaa)">
        <VinylSpinner size={44} /> Loading…
      </div>
    )
  }
  if (posts.length === 0) {
    return (
      <div className="text-center py-16">
        <p className="text-(--c-bbb) text-sm">Nothing from your friends yet.</p>
        <p className="text-(--c-ccc) text-xs mt-1">When they weigh in on a record, it lands here.</p>
      </div>
    )
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
      {posts.map((post) => <FeedPostCard key={post.id} post={post} />)}
    </div>
  )
}

/** Albums you and at least one friend have both rated, every score on one
 *  line. The server orders them and flags the widest disagreement. */
function CompareTab() {
  const { activeUser } = useUser()
  const { data: items = [], isLoading } = useQuery({
    queryKey: ['compare', activeUser?.id],
    queryFn: fetchCompare,
    enabled: !!activeUser,
    staleTime: 60_000,
  })

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-(--c-aaa)">
        <VinylSpinner size={44} /> Loading…
      </div>
    )
  }
  if (items.length === 0) {
    return (
      <div className="text-center py-16">
        <p className="text-(--c-bbb) text-sm">Nothing to compare yet.</p>
        <p className="text-(--c-ccc) text-xs mt-1">When you and a friend both rate an album, it shows up here.</p>
      </div>
    )
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
      {items.map((item) => <CompareCard key={item.album_id} item={item} />)}
    </div>
  )
}

function FeedPostCard({ post }: { post: FeedPost }) {
  const navigate = useNavigate()
  const what = post.toMe
    ? ' replied to you'
    : post.isReply
      ? ' replied'
      : post.kind === 'review'
        ? ' reviewed it'
        : ' posted'

  return (
    <Link
      to={threadPath(post.thread.subjectType, post.thread.subtitle, post.thread.title)}
      className={`block no-underline rounded-2xl border p-4 transition-colors hover:border-(--c-2d6a4f)/50 hover:bg-(--c-f7faf8) ${
        post.toMe ? 'border-(--c-cfe0d6) bg-(--c-f7faf8)' : 'border-(--c-e8e2d9) bg-(--c-fff)/70'
      }`}
    >
      <div className="flex items-center gap-2.5 mb-2.5">
        {post.thread.artUrl ? (
          <CoverImg url={post.thread.artUrl} displayPx={36} alt="" className="w-9 h-9 rounded-lg object-cover shrink-0 bg-(--c-f0ebe3)" />
        ) : (
          <div className="w-9 h-9 rounded-lg bg-(--c-f0ebe3) shrink-0" />
        )}
        <div className="min-w-0">
          <p className="m-0 text-[13.5px] font-bold text-(--c-1c1917) truncate">{post.thread.title}</p>
          {!!post.thread.subtitle && (
            <p className="m-0 text-[11.5px] text-(--c-8a7f72) truncate">{post.thread.subtitle}</p>
          )}
        </div>
      </div>

      <div className="flex items-start gap-3">
        {post.author.score != null && (
          <span
            className="font-display text-[17px] font-bold tabular-nums shrink-0 leading-tight"
            style={{ color: songScoreColor(post.author.score) }}
          >
            {post.author.score.toFixed(2)}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[12.5px] text-(--c-111)">
            {/* The card is a link to the thread; the name is a link inside it
                to the author's profile, so it stops the card's own click. */}
            <span
              role="link"
              tabIndex={0}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/u/${post.author.id}`) }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); navigate(`/u/${post.author.id}`) }
              }}
              className="font-semibold cursor-pointer hover:underline underline-offset-2"
            >
              {post.author.name}
            </span>
            <span className="text-(--c-8a7f72)">{what}</span>
            {post.createdAt && <span className="text-(--c-c2b8ad)"> · {timeAgo(post.createdAt)}</span>}
          </p>
          <p className="m-0 mt-1 text-[13px] text-(--c-444) leading-snug line-clamp-3 break-words">
            {post.isSpoiler ? 'Marked as a spoiler — open the thread to read it' : post.body}
          </p>
        </div>
      </div>
    </Link>
  )
}

type SocialTab = 'activity' | 'reviews' | 'compare' | 'discussions'

export default function Social() {
  const { activeUser } = useUser()
  const [tab, setTab] = useState<SocialTab>('activity')

  const { data: feed = [], isLoading } = useQuery({
    queryKey: ['feed', activeUser?.id],
    queryFn: () => fetchFeed(activeUser!.id),
    enabled: !!activeUser,
    staleTime: 60_000,
  })

  const tabBtn = (key: SocialTab, label: string) => (
    <button
      onClick={() => setTab(key)}
      className={`text-sm font-semibold px-1 py-2 border-b-2 transition-colors ${
        tab === key ? 'border-(--c-2d6a4f) text-(--c-111)' : 'border-transparent text-(--c-999) hover:text-(--c-555)'
      }`}
    >
      {label}
    </button>
  )

  return (
    <div className="p-4 md:p-8">
      <div className="flex items-center justify-between gap-3 mb-6">
        <h1 className="font-title text-3xl font-bold text-(--c-111)">Friends</h1>
        <div className="flex items-center gap-2">
          <FindPeople />
          <FriendsMenu />
        </div>
      </div>

      <div className="flex items-center gap-5 border-b border-(--c-eee) mb-6">
        {tabBtn('activity', 'Activity')}
        {tabBtn('reviews', 'Reviews')}
        {tabBtn('compare', 'Compare')}
        {tabBtn('discussions', 'Discussions')}
      </div>

      {tab === 'reviews' ? (
        <ReviewsTab />
      ) : tab === 'compare' ? (
        <CompareTab />
      ) : tab === 'discussions' ? (
        <DiscussionsTab />
      ) : isLoading ? (
        <div className="flex items-center gap-2 text-(--c-aaa)">
          <VinylSpinner size={44} /> Loading…
        </div>
      ) : feed.length === 0 ? (
        <div className="text-center py-16">
          <p className="text-(--c-bbb) text-sm">No activity yet.</p>
          <p className="text-(--c-ccc) text-xs mt-1">Ratings, reviews, and recommendations from your friends will show up here.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
          {feed.map((item) => (
            <FeedCard key={`${item.type}-${item.friend.id}-${item.album_id}`} item={item} />
          ))}
        </div>
      )}
    </div>
  )
}
