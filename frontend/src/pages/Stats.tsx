import { useState, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { fetchSummary, fetchGenreStats, fetchSubgenreStats, fetchScatterData, fetchGenreScores, fetchSongs, fetchArtistStats } from '../api'
import GenreBreakdown from '../components/GenreBreakdown'
import { songScoreColor, BANG_THRESHOLD, SKIP_THRESHOLD } from '../types'
import { ScoreHistogram } from '../components/histograms'
import { useUser } from '../context/UserContext'
import { Disc3, ListMusic, Star, Trophy, Heart, CalendarDays, Flame, Music } from 'lucide-react'
import {
  XAxis, YAxis, Tooltip, ResponsiveContainer,
  ScatterChart, Scatter, ZAxis, ReferenceLine,
  LineChart, Line, Legend,
} from 'recharts'
import { Link, useNavigate } from 'react-router-dom'
import VinylSpinner from '../components/VinylSpinner'

function gaussianKDE(scores: number[], h: number, xs: number[]): number[] {
  const n = scores.length
  if (n === 0) return xs.map(() => 0)
  const bw = h > 0 ? h : 1.06 * Math.sqrt(scores.reduce((s, x) => s + (x - scores.reduce((a, b) => a + b) / n) ** 2, 0) / n) * Math.pow(n, -0.2)
  return xs.map(x => scores.reduce((s, xi) => {
    const u = (x - xi) / bw
    return s + Math.exp(-0.5 * u * u) / Math.sqrt(2 * Math.PI)
  }, 0) / (n * bw))
}

// One hue per main genre of the taxonomy (backend/genre_taxonomy.txt).
const GENRE_COLORS: Record<string, string> = {
  'Ambient':            'var(--c-8fbfa6)',
  'Blues':              'var(--c-2980b9)',
  'Classical':          'var(--c-7f8c8d)',
  'Country':            'var(--c-f39c12)',
  'Dance':              'var(--c-8e44ad)',
  'Electronic':         'var(--c-3498db)',
  'Experimental':       'var(--c-57534e)',
  'Folk':               'var(--c-27ae60)',
  'Gospel':             'var(--c-c0392b)',
  'Hip Hop':            'var(--c-e07b39)',
  'Industrial':         'var(--c-44403c)',
  'Jazz':               'var(--c-1abc9c)',
  'Metal':              'var(--c-b91c1c)',
  'Musical Theatre & Entertainment': 'var(--c-c8a84b)',
  'New Age':            'var(--c-6ee7b7)',
  'Pop':                'var(--c-9b59b6)',
  'Psychedelia':        'var(--c-7c3aed)',
  'Punk':               'var(--c-be185d)',
  'R&B':                'var(--c-e91e8c)',
  'Reggae':             'var(--c-4f7f3a)',
  'Rock':               'var(--c-e74c3c)',
  'Singer-Songwriter':  'var(--c-16a085)',
  'Ska':                'var(--c-d35400)',
  'Spoken Word':        'var(--c-a08c76)',
}

function genreColor(genre: string | null | undefined): string {
  if (!genre) return 'var(--c-bbb)'
  return GENRE_COLORS[genre] ?? 'var(--c-bbb)'
}

export default function Stats({ embedded = false }: { embedded?: boolean } = {}) {
  const navigate = useNavigate()
  const { viewingUser, isViewingFriend } = useUser()
  const userId = viewingUser?.id ?? 1
  const [genreFilter, setGenreFilter] = useState<string>('all')

  const { data: summary, isLoading: loadingSummary } = useQuery({
    queryKey: ['stats', 'summary', userId],
    queryFn: () => fetchSummary(userId),
  })

  const { data: genres = [] } = useQuery({
    queryKey: ['stats', 'genres', userId],
    queryFn: () => fetchGenreStats(userId),
  })

  // The subgenre slots, counted the way genres are. Mobile's Stats has shown
  // these since the tag boards landed; the desktop page only had genres.
  const { data: subgenres = [] } = useQuery({
    queryKey: ['stats', 'subgenres', userId],
    queryFn: () => fetchSubgenreStats(userId),
    staleTime: 5 * 60 * 1000,
  })

  const { data: artists = [] } = useQuery({
    queryKey: ['artist-stats', userId],
    queryFn: () => fetchArtistStats(userId),
    staleTime: 5 * 60 * 1000,
  })

  const { data: scatter } = useQuery({
    queryKey: ['stats', 'scatter', userId],
    queryFn: () => fetchScatterData(userId),
    staleTime: 5 * 60 * 1000,
  })

  const { data: genreScores = [] } = useQuery({
    queryKey: ['stats', 'genre-scores', userId],
    queryFn: () => fetchGenreScores(userId),
    staleTime: 5 * 60 * 1000,
  })

  // Every scored song, for the distribution histogram the app's Stats tab has.
  const { data: songs = [] } = useQuery({
    queryKey: ['stats', 'songs', userId],
    queryFn: () => fetchSongs({ userId }),
    staleTime: 5 * 60 * 1000,
  })
  const songScores = useMemo(
    () => songs.filter((s) => s.score != null).map((s) => s.score!),
    [songs],
  )
  // Bang vs skip, on the same thresholds as mobile's card and the share card.
  const bangs = songScores.filter((x) => x >= BANG_THRESHOLD).length
  const skips = songScores.filter((x) => x < SKIP_THRESHOLD).length
  const bangPct = songScores.length ? (bangs / songScores.length) * 100 : null
  const skipPct = songScores.length ? (skips / songScores.length) * 100 : null
  const topArtists = useMemo(
    () => [...artists].sort((a, b) => b.count - a.count).slice(0, 12),
    [artists],
  )
  const ownerName = isViewingFriend ? viewingUser?.name : undefined


  const kdeData = useMemo(() => {
    const xs = Array.from({ length: 80 }, (_, i) => parseFloat((1 + i * (9 / 79)).toFixed(2)))
    const curves = genreScores
      .filter(g => g.scores.length >= 3)
      .map(g => {
        const std = Math.sqrt(g.scores.reduce((s, x) => s + (x - g.scores.reduce((a, b) => a + b) / g.scores.length) ** 2, 0) / g.scores.length)
        const bw = 1.06 * (std || 0.5) * Math.pow(g.scores.length, -0.2)
        const ys = gaussianKDE(g.scores, bw, xs)
        return { genre: g.genre, xs, ys }
      })
    return xs.map((x, i) => {
      const pt: Record<string, number> = { x }
      curves.forEach(c => { pt[c.genre] = parseFloat(c.ys[i].toFixed(5)) })
      return pt
    })
  }, [genreScores])

  if (loadingSummary) {
    return (
      <div className={`${embedded ? 'py-16' : 'min-h-screen'} bg-(--c-f9f8f6) flex items-center justify-center`}>
        <div className="flex items-center gap-2 text-(--c-a8998a)">
          <VinylSpinner size={44} />
          <span className="text-sm">Loading…</span>
        </div>
      </div>
    )
  }

  if (!summary) {
    return (
      <div className={`${embedded ? 'py-16' : 'min-h-screen'} bg-(--c-f9f8f6) flex items-center justify-center`}>
        <p className="text-(--c-a8998a) text-sm">Failed to load stats — check that the backend is running.</p>
      </div>
    )
  }

  const allGenres = scatter
    ? [...new Set(scatter.points.map((p) => p.genre).filter(Boolean) as string[])].sort()
    : []

  const scatterPoints = scatter
    ? scatter.points.filter(
        (p) => p.avg_external !== null && (genreFilter === 'all' || p.genre === genreFilter),
      )
    : []

  // Recompute means for active filter so quadrant lines shift with genre
  const meanSong = scatterPoints.length
    ? scatterPoints.reduce((s, p) => s + p.avg_song_score, 0) / scatterPoints.length
    : scatter?.mean_song ?? null
  const meanExt = scatterPoints.length
    ? scatterPoints.reduce((s, p) => s + (p.avg_external ?? 0), 0) / scatterPoints.length
    : scatter?.mean_external ?? null

  const panelCls = 'border border-(--c-e8e2d9) rounded-2xl p-6'
  const cardCls = 'border border-(--c-e8e2d9) rounded-2xl p-5'
  const labelCls = 'text-[10px] font-semibold text-(--c-a8998a) uppercase tracking-[0.12em] mb-2'
  const tooltipStyle = { background: 'var(--c-faf8f5)', border: '1px solid #e8e2d9', borderRadius: 12, color: 'var(--c-1c1917)', fontSize: 12 }

  return (
    <div className={embedded ? '' : 'min-h-screen bg-(--c-f9f8f6)'}>
      <div className={embedded ? '' : 'p-4 md:p-8'}>
        {!embedded && (
          <h1 className="font-title text-4xl font-bold text-(--c-1c1917) mb-8 tracking-tight">
            {isViewingFriend ? `${viewingUser?.name}'s Stats` : 'Stats'}
          </h1>
        )}

        {/* ── Row 1: Primary metrics ── */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">

          {/* Albums Rated — dark green hero card */}
          <div className="rounded-2xl p-5 bg-(--c-green-fill)">
            <div className="flex items-start justify-between mb-3">
              <p className="text-[10px] font-semibold text-white/60 uppercase tracking-[0.12em]">Albums Rated</p>
              <Disc3 size={15} className="text-white/30 shrink-0 mt-0.5" strokeWidth={1.5} />
            </div>
            <p className="font-metric text-white font-bold text-5xl tabular-nums leading-none">
              {summary?.total_albums_rated ?? '—'}
            </p>
            {summary?.albums_this_year != null && (
              <p className="text-white/55 text-xs mt-2">{summary.albums_this_year} this year</p>
            )}
          </div>

          <div className={cardCls}>
            <div className="flex items-start justify-between mb-3">
              <p className={labelCls}>Songs Rated</p>
              <ListMusic size={15} className="text-(--c-c2b8ad) shrink-0 mt-0.5" strokeWidth={1.5} />
            </div>
            <p className="font-metric text-(--c-1c1917) font-bold text-5xl tabular-nums leading-none">
              {summary?.total_songs_rated != null ? summary.total_songs_rated.toLocaleString() : '—'}
            </p>
            {summary?.total_10s != null && (
              <p className="text-(--c-a8998a) text-xs mt-2">{summary.total_10s} perfect 10s</p>
            )}
          </div>

          <div className={cardCls}>
            <div className="flex items-start justify-between mb-3">
              <p className={labelCls}>Avg Album Score</p>
              <Star size={15} className="text-(--c-c2b8ad) shrink-0 mt-0.5" strokeWidth={1.5} />
            </div>
            <p className="font-metric text-(--c-1c1917) font-bold text-5xl tabular-nums leading-none">
              {summary?.avg_album_score?.toFixed(2) ?? '—'}
            </p>
            {summary?.avg_song_score != null && (
              <p className="text-(--c-a8998a) text-xs mt-2">{summary.avg_song_score.toFixed(2)} avg song</p>
            )}
          </div>

          <div className={cardCls}>
            <div className="flex items-start justify-between mb-3">
              <p className={labelCls}>Rating Streak</p>
              <Flame size={15} className="text-(--c-c2b8ad) shrink-0 mt-0.5" strokeWidth={1.5} />
            </div>
            <p className="font-metric text-(--c-1c1917) font-bold text-5xl tabular-nums leading-none">
              {summary?.longest_streak ?? '—'}
            </p>
            <p className="text-(--c-a8998a) text-xs mt-2">consecutive days</p>
          </div>
        </div>

        {/* ── Row 2: Character stats ── */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-8">

          <div className={cardCls}>
            <div className="flex items-start justify-between mb-3">
              <p className={labelCls}>Top Album</p>
              <Trophy size={15} className="text-(--c-c2b8ad) shrink-0 mt-0.5" strokeWidth={1.5} />
            </div>
            <p className="font-metric text-(--c-1c1917) font-bold text-xl leading-snug line-clamp-2">
              {summary?.top_album?.name ?? '—'}
            </p>
            {summary?.top_album && (
              <p className="text-(--c-a8998a) text-sm mt-2 truncate">
                {summary.top_album.artist} · <span className="text-(--c-2d6a4f) font-semibold">{summary.top_album.score?.toFixed(2)}</span>
              </p>
            )}
          </div>

          <div className={cardCls}>
            <div className="flex items-start justify-between mb-3">
              <p className={labelCls}>Top Song</p>
              <Music size={15} className="text-(--c-c2b8ad) shrink-0 mt-0.5" strokeWidth={1.5} />
            </div>
            <p className="font-metric text-(--c-1c1917) font-bold text-xl leading-snug line-clamp-2">
              {summary?.top_song?.title ?? '—'}
            </p>
            {summary?.top_song && (
              <p className="text-(--c-a8998a) text-sm mt-2 truncate">
                {summary.top_song.artist} · <span className="text-(--c-2d6a4f) font-semibold">{summary.top_song.score.toFixed(1)}</span>
              </p>
            )}
          </div>

          <div className={cardCls}>
            <div className="flex items-start justify-between mb-3">
              <p className={labelCls}>Most Rated Artist</p>
              <Heart size={15} className="text-(--c-c2b8ad) shrink-0 mt-0.5" strokeWidth={1.5} />
            </div>
            {/* The artist with the most songs scored; the name opens their artist page. */}
            {summary?.most_rated_artist ? (
              <Link
                to={`/artist/${encodeURIComponent(summary.most_rated_artist.name)}`}
                className="font-metric block text-(--c-1c1917) font-bold text-xl leading-snug line-clamp-2 hover:text-(--c-2d6a4f) hover:underline underline-offset-2"
              >
                {summary.most_rated_artist.name}
              </Link>
            ) : (
              <p className="font-metric text-(--c-1c1917) font-bold text-xl leading-snug">—</p>
            )}
            {summary?.most_rated_artist && (
              <p className="text-(--c-a8998a) text-sm mt-2">{summary.most_rated_artist.count.toLocaleString()} {summary.most_rated_artist.count === 1 ? 'song' : 'songs'} rated</p>
            )}
          </div>

          <div className={cardCls}>
            <div className="flex items-start justify-between mb-3">
              <p className={labelCls}>Center of Your Taste</p>
              <CalendarDays size={15} className="text-(--c-c2b8ad) shrink-0 mt-0.5" strokeWidth={1.5} />
            </div>
            <p className="font-metric text-(--c-1c1917) font-bold text-5xl tabular-nums leading-none">
              {summary?.avg_release_year ?? '—'}
            </p>
            <p className="text-(--c-a8998a) text-xs mt-2">avg release year</p>
          </div>
        </div>

        {/* ── Row 3: Genres and subgenres, each row opening its ranking ── */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
          <GenreBreakdown title="Genres" kind="genre" rows={genres} userId={userId} ownerName={ownerName} />
          <GenreBreakdown title="Subgenres" kind="subgenre" rows={subgenres} userId={userId} ownerName={ownerName} />
        </div>

        {/* ── Row 4: Bang vs skip + Factor averages ── */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
          {/* One joined distribution with the middle greyed, as mobile and the
              share card draw it. */}
          <div className={panelCls}>
            <h2 className="text-sm font-semibold text-(--c-78716c) mb-5">Bangs vs skips</h2>
            <div className="flex items-end justify-between gap-4">
              <div>
                <p className="font-display text-5xl font-bold tabular-nums leading-none text-(--c-2d6a4f) m-0">
                  {bangPct != null ? bangPct.toFixed(1) : '—'}%
                </p>
                <p className="text-[10px] font-bold tracking-[0.14em] text-(--c-a8998a) mt-2 m-0">BANGS</p>
                <p className="text-xs text-(--c-a8998a) m-0 mt-0.5">
                  {bangs.toLocaleString()} songs · {BANG_THRESHOLD.toFixed(1)}+
                </p>
              </div>
              <span className="font-display italic text-(--c-c2b8ad) text-lg pb-6">vs</span>
              <div className="text-right">
                <p className="font-display text-5xl font-bold tabular-nums leading-none text-(--c-c0392b) m-0">
                  {skipPct != null ? skipPct.toFixed(1) : '—'}%
                </p>
                <p className="text-[10px] font-bold tracking-[0.14em] text-(--c-a8998a) mt-2 m-0">SKIPS</p>
                <p className="text-xs text-(--c-a8998a) m-0 mt-0.5">
                  {skips.toLocaleString()} songs · under {SKIP_THRESHOLD.toFixed(1)}
                </p>
              </div>
            </div>
            <div className="flex gap-1 h-2.5 mt-6">
              <div className="rounded-full bg-(--c-green-fill)" style={{ flex: Math.max(bangs, 0.0001) }} />
              <div className="rounded-full bg-(--c-78645033)" style={{ flex: Math.max(songScores.length - bangs - skips, 0.0001) }} />
              <div className="rounded-full bg-(--c-c0392b)" style={{ flex: Math.max(skips, 0.0001) }} />
            </div>
          </div>

          {/* Factor averages with progress bars */}
          <div className={panelCls}>
            <h2 className="text-sm font-semibold text-(--c-78716c) mb-5">Factor averages</h2>
            <div className="flex flex-col gap-5">
              {[
                { label: 'Theme',        value: summary?.avg_theme },
                { label: 'Replay',       value: summary?.avg_replay },
                { label: 'Production',   value: summary?.avg_production },
                { label: 'Distinctness', value: summary?.avg_distinctness },
              ].map(({ label, value }) => (
                <div key={label}>
                  <div className="flex justify-between items-baseline mb-1.5">
                    <span className="text-xs font-medium text-(--c-78716c)">{label}</span>
                    <span className="font-display text-(--c-1c1917) font-semibold text-xl tabular-nums leading-none">
                      {value?.toFixed(1) ?? '—'}
                    </span>
                  </div>
                  <div className="h-1.5 bg-(--c-e8e2d9) rounded-full overflow-hidden">
                    <div
                      className="h-full bg-(--c-green-fill) rounded-full transition-all duration-700"
                      style={{ width: value != null ? `${(value / 10) * 100}%` : '0%' }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Song score distribution — the same board the app's Stats tab shows */}
        {songScores.length > 0 && (
          <div className={`mt-6 ${panelCls}`}>
            <h2 className="text-sm font-semibold text-(--c-78716c) mb-5">Song Score Distribution</h2>
            <ScoreHistogram scores={songScores} height={150} />
          </div>
        )}

        {/* Most rated artists — the list mobile's Stats ends on */}
        {topArtists.length > 0 && (
          <div className={`mt-6 ${panelCls}`}>
            <h2 className="text-sm font-semibold text-(--c-78716c) mb-4">Most rated artists</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-x-8">
              {topArtists.map((a, i) => (
                <Link
                  key={a.artist}
                  to={`/artist/${encodeURIComponent(a.artist)}`}
                  className="group grid grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-3 py-2.5 border-b border-(--c-f0ebe3) hover:bg-(--c-f2f0ec) -mx-1.5 px-1.5 rounded-lg transition-colors"
                >
                  <span className="text-[11.5px] text-(--c-b5aa9c) tabular-nums text-right">{i + 1}</span>
                  <span className="min-w-0">
                    <span className="block text-[13.5px] font-medium text-(--c-1c1917) truncate group-hover:text-(--c-2d6a4f) transition-colors">
                      {a.artist}
                    </span>
                    <span className="block text-[11.5px] text-(--c-a8998a)">
                      {a.count} song{a.count === 1 ? '' : 's'} · {(a.bangPct * 100).toFixed(0)}% bangs
                    </span>
                  </span>
                  <span className="font-display text-[16px] font-bold tabular-nums" style={{ color: songScoreColor(a.avgSongScore) }}>
                    {a.avgSongScore.toFixed(2)}
                  </span>
                </Link>
              ))}
            </div>
          </div>
        )}

        {/* Genre KDE */}
        {kdeData.length > 0 && (
          <div className={`mt-6 ${panelCls}`}>
            <h2 className="text-sm font-semibold text-(--c-78716c) mb-5">Score Distribution by Genre</h2>
            <ResponsiveContainer width="100%" height={300}>
              <LineChart data={kdeData} margin={{ left: -20, right: 16, top: 8, bottom: 8 }}>
                <XAxis
                  dataKey="x"
                  type="number"
                  domain={[1, 10]}
                  tickCount={10}
                  tick={{ fill: 'var(--c-c2b8ad)', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  label={{ value: 'Avg Song Score', fill: 'var(--c-c2b8ad)', fontSize: 10, position: 'insideBottom', offset: -4 }}
                />
                <YAxis hide />
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(val, name) => [typeof val === 'number' ? val.toFixed(4) : val, name as string]}
                  labelFormatter={(x) => `Score: ${Number(x).toFixed(2)}`}
                />
                <Legend iconType="plainline" iconSize={16} wrapperStyle={{ fontSize: 11, paddingTop: 12 }} />
                {genreScores.filter(g => g.scores.length >= 3).map(g => (
                  <Line
                    key={g.genre}
                    type="monotone"
                    dataKey={g.genre}
                    stroke={genreColor(g.genre)}
                    strokeWidth={2}
                    dot={false}
                    activeDot={{ r: 3 }}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}

        {/* Scatter */}
        <div className={`mt-6 ${panelCls}`}>
          <div className="flex items-center justify-between mb-5">
            <h2 className="text-sm font-semibold text-(--c-78716c)">Song Score vs External Factors — All Artists</h2>
            <select
              value={genreFilter}
              onChange={(e) => setGenreFilter(e.target.value)}
              className="text-xs border border-(--c-e8e2d9) rounded-xl px-2.5 py-1.5 bg-(--c-f9f8f6) text-(--c-78716c) focus:outline-none focus:border-(--c-2d6a4f) transition-colors"
            >
              <option value="all">All Genres</option>
              {allGenres.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
          </div>

          {!scatter ? (
            <div className="flex items-center justify-center h-64 text-(--c-a8998a)">
              <VinylSpinner size={16} />
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={480}>
              <ScatterChart margin={{ left: -10, right: 20, top: 10, bottom: 20 }}>
                <XAxis
                  type="number"
                  dataKey="avg_song_score"
                  name="Avg Song Score"
                  domain={[1, 10]}
                  tick={{ fill: 'var(--c-c2b8ad)', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  label={{ value: 'Avg Song Score', fill: 'var(--c-c2b8ad)', fontSize: 10, position: 'insideBottom', offset: -12 }}
                />
                <YAxis
                  type="number"
                  dataKey="avg_external"
                  name="Avg External"
                  domain={[1, 10]}
                  tick={{ fill: 'var(--c-c2b8ad)', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  label={{ value: 'Avg External', fill: 'var(--c-c2b8ad)', fontSize: 10, angle: -90, position: 'insideLeft', offset: 14 }}
                />
                <ZAxis range={[28, 28]} />
                {meanSong !== null && (
                  <ReferenceLine
                    x={meanSong}
                    stroke="var(--c-e8e2d9)"
                    strokeDasharray="4 3"
                    label={{ value: `avg ${meanSong.toFixed(2)}`, fill: 'var(--c-c2b8ad)', fontSize: 9, position: 'top' }}
                  />
                )}
                {meanExt !== null && (
                  <ReferenceLine
                    y={meanExt}
                    stroke="var(--c-e8e2d9)"
                    strokeDasharray="4 3"
                    label={{ value: `avg ${meanExt.toFixed(2)}`, fill: 'var(--c-c2b8ad)', fontSize: 9, position: 'right' }}
                  />
                )}
                <Tooltip
                  contentStyle={tooltipStyle}
                  cursor={{ strokeDasharray: '3 3', stroke: 'var(--c-e8e2d9)' }}
                  content={({ payload }) => {
                    if (!payload?.length) return null
                    const d = payload[0].payload as { artist: string; avg_song_score: number; avg_external: number; genre: string | null }
                    return (
                      <div className="text-xs p-3 space-y-0.5 bg-(--c-f9f8f6) border border-(--c-e8e2d9) rounded-xl shadow-sm">
                        <p className="font-semibold text-(--c-1c1917)">{d.artist}</p>
                        {d.genre && <p className="text-(--c-a8998a)">{d.genre}</p>}
                        <p className="text-(--c-78716c)">Song: {d.avg_song_score?.toFixed(2)}</p>
                        <p className="text-(--c-78716c)">Ext: {d.avg_external?.toFixed(2)}</p>
                      </div>
                    )
                  }}
                />
                {Object.entries(
                  scatterPoints.reduce((acc, p) => {
                    const key = p.genre ?? 'Other'
                    if (!acc[key]) acc[key] = []
                    acc[key].push(p)
                    return acc
                  }, {} as Record<string, typeof scatterPoints>)
                ).map(([genre, points]) => (
                  <Scatter
                    key={genre}
                    name={genre}
                    data={points}
                    fill={genreColor(genre === 'Other' ? null : genre)}
                    opacity={0.75}
                    onClick={(d) => navigate(`/artist/${encodeURIComponent((d as unknown as { artist: string }).artist)}`)}
                    style={{ cursor: 'pointer' }}
                  />
                ))}
              </ScatterChart>
            </ResponsiveContainer>
          )}

          {scatter && genreFilter === 'all' && allGenres.length > 0 && (
            <div className="flex flex-wrap gap-x-4 gap-y-2 mt-4 pt-4 border-t border-(--c-e8e2d9)">
              {allGenres.map((g) => (
                <button
                  key={g}
                  onClick={() => setGenreFilter(g)}
                  className="flex items-center gap-1.5 text-xs text-(--c-78716c) hover:text-(--c-1c1917) transition-colors"
                >
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ background: genreColor(g) }} />
                  {g}
                </button>
              ))}
            </div>
          )}
        </div>


      </div>
    </div>
  )
}
