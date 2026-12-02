/**
 * Same rules as the 打板 / 大题材 chart:
 * weekly equal-weight 打板 (zero-fill a week with fewer than 8 continuous
 * reporters), and a 大题材 whose 20-day heat segment lasts at least 15
 * sessions with a theme-index gain of at least 15%.
 */

export const DABAN_THEME_START = "2024-09-20"
export const DABAN_MIN_WEEK_FUNDS = 8
export const DABAN_MAX_GAP_DAYS = 12
export const THEME_HOT_RANK = 10
export const THEME_HEAT_WINDOW = 20
export const THEME_HEAT_MIN_HITS = 3
export const THEME_MIN_SEGMENT_DAYS = 15
export const THEME_MIN_SEGMENT_RETURN = 0.15
export const THEME_OTHER_MIN_DAYS = 2

export type NavPoint = { date: string; nav: number }

export type WeeklyIndexPoint = {
  date: string
  level: number
  indexLevel: number | null
  reporters: number
}

export type ThemeSegment = {
  start: string
  end: string
  days: number
  ret: number
  role: "best" | "other"
}

export type MajorTheme = {
  name: string
  kind: "real" | "fake"
  bestReturn: number
  fullReturn: number
  segments: ThemeSegment[]
}

export function daysBetween(earlier: string, later: string): number {
  const a = Date.parse(`${earlier}T00:00:00Z`)
  const b = Date.parse(`${later}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 99
  return Math.round((b - a) / 86_400_000)
}

/** ISO week of a YYYY-MM-DD date, Thursday-based. */
export function isoWeekKey(ymd: string): string {
  const [year, month, day] = ymd.split("-").map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  const weekday = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - weekday)
  const isoYear = date.getUTCFullYear()
  const yearStart = new Date(Date.UTC(isoYear, 0, 1))
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${isoYear}-W${String(week).padStart(2, "0")}`
}

function average(values: number[]): number {
  if (!values.length) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

export function buildDabanWeeklyIndex(input: {
  start: string
  tradingDays: string[]
  indexClose: Map<string, number>
  funds: NavPoint[][]
  minFunds?: number
  maxGapDays?: number
}): WeeklyIndexPoint[] {
  const start = input.start
  const minFunds = input.minFunds ?? DABAN_MIN_WEEK_FUNDS
  const maxGapDays = input.maxGapDays ?? DABAN_MAX_GAP_DAYS
  const days = input.tradingDays.filter((day) => day >= start)
  if (!days.length) return []

  const weeks: { key: string; end: string }[] = []
  for (const day of days) {
    const key = isoWeekKey(day)
    const last = weeks[weeks.length - 1]
    if (last?.key === key) last.end = day
    else weeks.push({ key, end: day })
  }

  const fundWeeks = input.funds.map((points) => {
    const byWeek = new Map<string, NavPoint>()
    for (const point of points) {
      if (!(point.nav > 0) || !point.date) continue
      const key = isoWeekKey(point.date)
      const prev = byWeek.get(key)
      if (!prev || point.date >= prev.date) byWeek.set(key, point)
    }
    return byWeek
  })

  let level = 1
  const firstClose = closeOnOrBefore(input.indexClose, weeks[0]?.end ?? start)
  const out: WeeklyIndexPoint[] = []
  for (let i = 0; i < weeks.length; i++) {
    const week = weeks[i]
    let reporters = 0
    const returns: number[] = []
    if (i > 0) {
      const prevKey = weeks[i - 1].key
      for (const byWeek of fundWeeks) {
        const cur = byWeek.get(week.key)
        const prev = byWeek.get(prevKey)
        if (!cur || !prev) continue
        const gap = daysBetween(prev.date, cur.date)
        if (gap <= 0 || gap > maxGapDays) continue
        returns.push(cur.nav / prev.nav - 1)
      }
      reporters = returns.length
      const weekReturn = reporters >= minFunds ? average(returns) : 0
      level *= 1 + weekReturn
    }
    const close = closeOnOrBefore(input.indexClose, week.end)
    out.push({
      date: week.end,
      level,
      indexLevel: firstClose && close ? close / firstClose : null,
      reporters,
    })
  }
  return out
}

function closeOnOrBefore(closes: Map<string, number>, date: string): number | null {
  let found: number | null = null
  for (const day of [...closes.keys()].sort()) {
    if (day > date) break
    const close = closes.get(day)
    if (close && close > 0) found = close
  }
  return found
}

type CloseBar = { date: string; close: number }

export function selectMajorThemes(input: {
  dates: string[]
  series: { name: string; closes: CloseBar[] }[]
  hotRank?: number
  heatWindow?: number
  heatMinHits?: number
  minSegmentDays?: number
  minSegmentReturn?: number
}): MajorTheme[] {
  const dates = input.dates
  if (dates.length < 2 || !input.series.length) return []
  const hotRank = input.hotRank ?? THEME_HOT_RANK
  const heatWindow = input.heatWindow ?? THEME_HEAT_WINDOW
  const heatMinHits = input.heatMinHits ?? THEME_HEAT_MIN_HITS
  const minSegmentDays = input.minSegmentDays ?? THEME_MIN_SEGMENT_DAYS
  const minSegmentReturn = input.minSegmentReturn ?? THEME_MIN_SEGMENT_RETURN
  const indexOf = new Map(dates.map((date, index) => [date, index]))

  const retByName = new Map<string, Array<number | null>>()
  const closeByName = new Map<string, Array<number | null>>()
  for (const series of input.series) {
    const ret = Array<number | null>(dates.length).fill(null)
    const close = Array<number | null>(dates.length).fill(null)
    let prev: CloseBar | null = null
    for (const bar of series.closes) {
      const idx = indexOf.get(bar.date)
      if (idx == null || !(bar.close > 0)) continue
      close[idx] = bar.close
      if (prev && daysBetween(prev.date, bar.date) > 0 && daysBetween(prev.date, bar.date) <= 5) {
        ret[idx] = bar.close / prev.close - 1
      }
      prev = bar
    }
    retByName.set(series.name, ret)
    closeByName.set(series.name, close)
  }

  const hot = new Map<string, number[]>()
  for (const name of retByName.keys()) hot.set(name, Array(dates.length).fill(0))
  for (let i = 0; i < dates.length; i++) {
    const ranked: { name: string; ret: number }[] = []
    for (const [name, ret] of retByName) {
      const value = ret[i]
      if (value == null || !Number.isFinite(value)) continue
      ranked.push({ name, ret: value })
    }
    ranked.sort((a, b) => b.ret - a.ret || a.name.localeCompare(b.name, "zh"))
    for (let rank = 0; rank < Math.min(hotRank, ranked.length); rank++) {
      hot.get(ranked[rank].name)![i] = 1
    }
  }

  const themes: MajorTheme[] = []
  for (const series of input.series) {
    const flags = hot.get(series.name)
    const closes = closeByName.get(series.name)
    if (!flags || !closes) continue
    const heat: number[] = []
    let rolling = 0
    for (let i = 0; i < flags.length; i++) {
      rolling += flags[i]
      if (i >= heatWindow) rolling -= flags[i - heatWindow]
      heat.push(rolling)
    }
    const inHeat = heat.map((value, i) => (i >= heatWindow - 1 && value >= heatMinHits ? 1 : 0))
    const runs = heatRuns(dates, inHeat, closes)
    const long = runs.filter((run) => run.days >= minSegmentDays)
    if (!long.length) continue
    const best = long.reduce((a, b) => (b.ret > a.ret ? b : a))
    if (!(best.ret >= minSegmentReturn)) continue
    const full = fullSampleReturn(closes)
    const segments: ThemeSegment[] = runs
      .filter((run) => run === best || run.days >= THEME_OTHER_MIN_DAYS)
      .map((run) => ({
        start: run.start,
        end: run.end,
        days: run.days,
        ret: run.ret,
        role: run === best ? "best" : "other",
      }))
    themes.push({
      name: series.name,
      kind: full < 0 ? "fake" : "real",
      bestReturn: best.ret,
      fullReturn: full,
      segments,
    })
  }

  themes.sort((a, b) => {
    const as = a.segments.find((segment) => segment.role === "best")?.start ?? ""
    const bs = b.segments.find((segment) => segment.role === "best")?.start ?? ""
    if (as !== bs) return as < bs ? -1 : 1
    return a.name.localeCompare(b.name, "zh")
  })
  return themes
}

function heatRuns(
  dates: string[],
  inHeat: number[],
  closes: Array<number | null>,
): { start: string; end: string; days: number; ret: number }[] {
  const runs: { start: string; end: string; days: number; ret: number }[] = []
  let begin = -1
  for (let i = 0; i <= inHeat.length; i++) {
    const on = i < inHeat.length && inHeat[i] === 1
    if (on && begin < 0) begin = i
    if (!on && begin >= 0) {
      const end = i - 1
      const startClose = closeAtOrBefore(closes, begin)
      const endClose = closes[end]
      const ret = startClose && endClose ? endClose / startClose - 1 : 0
      runs.push({ start: dates[begin], end: dates[end], days: end - begin + 1, ret })
      begin = -1
    }
  }
  return runs
}

function closeAtOrBefore(closes: Array<number | null>, index: number): number | null {
  for (let i = index; i >= 0; i--) {
    const close = closes[i]
    if (close != null && close > 0) return close
  }
  return null
}

function fullSampleReturn(closes: Array<number | null>): number {
  let first: number | null = null
  let last: number | null = null
  for (const close of closes) {
    if (!(close != null && close > 0)) continue
    if (first == null) first = close
    last = close
  }
  if (!first || !last) return 0
  return last / first - 1
}
