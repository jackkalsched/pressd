// The numbers every share format draws (components/ShareFormats.tsx), kept apart from the components for fast refresh.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { fetchAlbums } from '../api'
import type { Album } from '../types'

export const GREEN = '#2d6a4f'
export const DIST_BINS = 22

/** What every format says about one rated copy: its songs best first, and
 *  where it sits in its owner's library (the story's distribution). */
export function useShareStats(album: Album, fallbackUserId: number) {
  const ownerId = album.userId ?? fallbackUserId
  const { data: ratedAlbums = [] } = useQuery({
    queryKey: ['albums', 'rated', ownerId],
    queryFn: () => fetchAlbums({ status: 'rated', userId: ownerId }),
    enabled: ownerId > 0,
  })
  return useMemo(() => {
    const rated = album.songs.filter((s) => s.score !== null)
    const byScore = [...rated].sort((a, b) => b.score! - a.score!)
    const scores = ratedAlbums.map((a) => a.score).filter((s): s is number => s !== null)
    const bin = (s: number) => Math.min(DIST_BINS - 1, Math.max(0, Math.round(((s - 1) / 9) * (DIST_BINS - 1))))
    const bins = Array.from({ length: DIST_BINS }, () => 0)
    for (const s of scores) bins[bin(s)] += 1
    return {
      byScore,
      songMean: rated.length ? rated.reduce((t, s) => t + s.score!, 0) / rated.length : null,
      bins,
      maxBin: Math.max(1, ...bins),
      markerBin: album.score !== null ? bin(album.score) : -1,
    }
  }, [album, ratedAlbums])
}
export type ShareStats = ReturnType<typeof useShareStats>

export type BannerLook = 'dark' | 'green' | 'light' | 'blur'
export const BANNER_LOOKS: { key: BannerLook; swatch: string }[] = [
  { key: 'dark', swatch: '#1c1a18' },
  { key: 'green', swatch: GREEN },
  { key: 'light', swatch: '#f7f5f2' },
  { key: 'blur', swatch: '' },
]
