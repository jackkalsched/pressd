// How the story and top-songs share cards stay readable over their blurred
// cover. The backend reads the cover once (`/util/cover-tone/{id}`, three
// horizontal bands as the story crops it, plus how busy it is); this turns that
// into a look. For each look (a cream wash under dark ink, or the cover dimmed
// and a near-black wash under light ink) it finds the least wash that brings
// every band to a backdrop the ink and the score colours stay readable on (the
// large score digits at 3:1 or better), and Auto takes the look that needs
// less, so the most cover shows through. A busier cover is blurred harder.
// Both apps' ShareFormats.tsx draw from this.

export type ShareMode = 'auto' | 'light' | 'dark'
export interface CoverTone { bands: [number, number, number][]; std: number }

export interface ShareTheme {
  dark: boolean
  /** What the card is filled with under the cover, and the wash over it. */
  base: string
  wash: string
  /** Black laid over the cover before the wash (the dark look dims it first). */
  dim: number
  /** Blur in card pixels at the 1080-wide story grid. */
  blur: number
  ink: string
  sub: string
  faint: string
  accent: string
  down: string
  rule: string
  track: string
  bin: string
}

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
const lum = ([r, g, b]: number[]) => 0.2126 * lin(r / 255) + 0.7152 * lin(g / 255) + 0.0722 * lin(b / 255)

const LIGHT_RGB = [247, 245, 242]
const DARK_RGB = [18, 16, 15]
const DARK_DIM = 0.3
// The backdrop each look needs: light ink on ≤0.045, dark scores (hsl …, 30%) on ≥0.62.
const okLight = (L: number) => L >= 0.62
const okDark = (L: number) => L <= 0.045

function washFor(rgb: number[], ok: (L: number) => boolean, band: number[], dim: number): number {
  for (let a = 0.15; a <= 0.96; a += 0.01) {
    const mixed = band.map((v, i) => v * (1 - dim) * (1 - a) + rgb[i] * a)
    if (ok(lum(mixed))) return a
  }
  return 0.96
}

// No tone yet (still loading, or a cover the server can't fetch): a mid grey
// with a darker foot, which lands on a safe light wash.
const FALLBACK: CoverTone = { bands: [[200, 200, 200], [180, 180, 180], [120, 120, 120]], std: 0.2 }

export function shareTheme(tone: CoverTone | null | undefined, mode: ShareMode): ShareTheme {
  const t = tone ?? FALLBACK
  const light = Math.max(...t.bands.map((b) => washFor(LIGHT_RGB, okLight, b, 0)))
  const dark = Math.max(...t.bands.map((b) => washFor(DARK_RGB, okDark, b, DARK_DIM)))
  const isDark = mode === 'dark' || (mode === 'auto' && dark < light)
  const blur = Math.round(Math.min(150, 60 + t.std * 260))
  if (isDark) {
    return {
      dark: true, base: '#121010', wash: `rgba(${DARK_RGB.join(',')},${dark.toFixed(2)})`, dim: DARK_DIM, blur,
      ink: '#f6f2ec', sub: '#cfc7bc', faint: '#a8a096', accent: '#74c69d', down: '#f08a7a',
      rule: 'rgba(246,242,236,0.18)', track: 'rgba(246,242,236,0.14)', bin: 'rgba(246,242,236,0.34)',
    }
  }
  return {
    dark: false, base: '#f7f5f2', wash: `rgba(${LIGHT_RGB.join(',')},${light.toFixed(2)})`, dim: 0, blur,
    ink: '#1c1917', sub: '#57534e', faint: '#78716c', accent: '#2d6a4f', down: '#b0402f',
    rule: 'rgba(28,25,23,0.14)', track: 'rgba(28,25,23,0.10)', bin: 'rgba(28,25,23,0.32)',
  }
}

/** A song or album score's colour on a share card: the app's score hue, light
 *  enough for the dark look, deep enough for the light one. */
export function shareScoreColor(score: number, dark: boolean): string {
  const h = Math.round(((score - 1) / 9) * 130)
  return dark ? `hsl(${h}, 55%, 62%)` : `hsl(${h}, 65%, 30%)`
}

/** The story's tracklist grid: rows take the height left (up to 62px at the
 *  1080 grid); past 14 tracks one column gets too small to read, so it splits
 *  into two and the score bars go. */
export const STORY_TWO_COLUMNS_AFTER = 14
export function storyRows(trackCount: number, budget: number) {
  const twoCol = trackCount > STORY_TWO_COLUMNS_AFTER
  const rows = Math.max(1, twoCol ? Math.ceil(trackCount / 2) : trackCount)
  return { twoCol, rows, rowH: Math.min(62, budget / rows) }
}
