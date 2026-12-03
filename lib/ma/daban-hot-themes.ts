/**
 * 打板 weekly equal-weight index, plus theme tiers for the hot-theme chart.
 *
 * Heat is a concept index's daily return rank (top 10), not a limit-up count.
 * A rolling 7-of-20 top-10 rule splits grinding mainlines such as 商业航天, so
 * the 3-of-20 flag only marks activity. A theme becomes an absolute mainline
 * when three related boards are in heat together and the leader runs at least
 * 30 sessions for a 25% gain. An unlinked board needs 25 sessions and 30%.
 */

export const DABAN_THEME_START = "2024-09-20"
export const DABAN_MIN_WEEK_FUNDS = 8
export const DABAN_MAX_GAP_DAYS = 12
export const THEME_HOT_RANK = 10
export const THEME_HEAT_WINDOW = 20
export const THEME_HEAT_MIN_HITS = 3
export const THEME_MIN_SEGMENT_DAYS = 10
export const THEME_MIN_SEGMENT_RETURN = 0.1
export const THEME_OTHER_MIN_DAYS = 2
export const THEME_TIER_RULE = "v2-family"
export const THEME_FAMILY_MIN_MEMBERS = 3
export const THEME_ABSOLUTE_MIN_DAYS = 30
export const THEME_ABSOLUTE_MIN_RETURN = 0.25
export const THEME_SECONDARY_MIN_DAYS = 25
export const THEME_SECONDARY_MIN_RETURN = 0.3

export const THEME_TIER_NOTE =
  "绝对主线：同一产业链至少 3 个概念的热度片段互相重叠，且领涨的那条不少于 30 个交易日、涨幅不少于 25%，合成一行。次级主线：没有这组联动，但单段不少于 25 个交易日且涨幅不少于 30%。涨幅不到 30% 的脉冲不画。全样本累计为负的记成假主线。热度是概念指数日涨幅进入前 10（近 20 日不少于 3 天），不是涨停家数。条上的数字是领涨概念指数在该段的涨幅。"

export type NavPoint = { date: string; nav: number }

export type WeeklyIndexPoint = {
  date: string
  level: number
  indexLevel: number | null
  reporters: number
}

/** One 打板 product, rebased to 1 on its first week. Null weeks have no nav and break the line. */
export type DabanFundLine = {
  name: string
  levels: (number | null)[]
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

export type ThemeTier = "absolute" | "secondary" | "fake"

export type ClassifiedTheme = {
  name: string
  tier: ThemeTier
  bestReturn: number
  fullReturn: number
  segments: ThemeSegment[]
  /** Sibling boards that put this row in the absolute tier. */
  detail: string | null
}

const THEME_FAMILIES: { label: string; members: readonly string[] }[] = [
  {
    label: "AI",
    members: [
      "华为昇腾",
      "华为欧拉",
      "华为鲲鹏",
      "中国AI 50",
      "智谱AI",
      "AI PC",
      "共封装光学(CPO)",
      "液冷服务器",
      "光纤概念",
      "铜缆高速连接",
      "PCB概念",
      "F5G概念",
      "国家大基金持股",
    ],
  },
  {
    label: "商业航天",
    members: ["商业航天", "卫星导航", "大飞机", "航空发动机", "军工信息化"],
  },
]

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

type WeekSlot = { key: string; end: string }

function weekSlots(start: string, tradingDays: string[]): WeekSlot[] {
  const weeks: WeekSlot[] = []
  for (const day of tradingDays) {
    if (day < start) continue
    const key = isoWeekKey(day)
    const last = weeks[weeks.length - 1]
    if (last?.key === key) last.end = day
    else weeks.push({ key, end: day })
  }
  return weeks
}

function navByWeek(points: NavPoint[]): Map<string, NavPoint> {
  const byWeek = new Map<string, NavPoint>()
  for (const point of points) {
    if (!(point.nav > 0) || !point.date) continue
    const key = isoWeekKey(point.date)
    const prev = byWeek.get(key)
    if (!prev || point.date >= prev.date) byWeek.set(key, point)
  }
  return byWeek
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000
}

export function buildDabanFundLines(input: {
  start: string
  tradingDays: string[]
  funds: { name: string; id?: string; points: NavPoint[] }[]
}): DabanFundLine[] {
  const weeks = weekSlots(input.start, input.tradingDays)
  if (!weeks.length) return []
  const drafts: { name: string; id: string; levels: (number | null)[] }[] = []
  for (const fund of input.funds) {
    const byWeek = navByWeek(fund.points)
    let base: number | null = null
    let count = 0
    const levels: (number | null)[] = []
    for (const week of weeks) {
      const cur = byWeek.get(week.key)
      if (!cur) {
        levels.push(null)
        continue
      }
      if (base == null) base = cur.nav
      levels.push(round4(cur.nav / base))
      count += 1
    }
    if (count < 2) continue
    drafts.push({ name: fund.name.trim() || fund.id || "未命名", id: fund.id ?? "", levels })
  }
  const counts = new Map<string, number>()
  for (const line of drafts) counts.set(line.name, (counts.get(line.name) ?? 0) + 1)
  const seen = new Map<string, number>()
  return drafts.map((line) => {
    if ((counts.get(line.name) ?? 0) < 2) return { name: line.name, levels: line.levels }
    if (line.id) return { name: `${line.name}（${line.id}）`, levels: line.levels }
    const n = (seen.get(line.name) ?? 0) + 1
    seen.set(line.name, n)
    return { name: `${line.name} (${n})`, levels: line.levels }
  })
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
  const weeks = weekSlots(start, input.tradingDays)
  if (!weeks.length) return []

  const fundWeeks = input.funds.map((points) => navByWeek(points))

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

  themes.sort(compareThemes)
  return themes
}

function bestSegment(theme: MajorTheme): ThemeSegment | null {
  return theme.segments.find((segment) => segment.role === "best") ?? theme.segments[0] ?? null
}

function segmentsOverlap(a: ThemeSegment, b: ThemeSegment): boolean {
  return a.start <= b.end && b.start <= a.end
}

function isIndexBoard(name: string): boolean {
  return /指数|同花顺/.test(name)
}

function compareThemes(a: { name: string; segments: ThemeSegment[] }, b: { name: string; segments: ThemeSegment[] }): number {
  const as = a.segments.find((segment) => segment.role === "best")?.start ?? a.segments[0]?.start ?? ""
  const bs = b.segments.find((segment) => segment.role === "best")?.start ?? b.segments[0]?.start ?? ""
  if (as !== bs) return as < bs ? -1 : 1
  return a.name.localeCompare(b.name, "zh")
}

/**
 * Turn activity segments into absolute / secondary / fake rows.
 * Related boards that overlap become one absolute row. Everything else needs
 * a longer, stronger segment of its own, or it is dropped as a pulse.
 */
export function classifyThemeTiers(themes: MajorTheme[]): ClassifiedTheme[] {
  const pool = themes.filter((theme) => !isIndexBoard(theme.name) && bestSegment(theme))
  const consumed = new Set<string>()
  const out: ClassifiedTheme[] = []

  for (const family of THEME_FAMILIES) {
    const members = pool.filter((theme) => family.members.includes(theme.name))
    const groups = overlappingGroups(members)
    const waves: ThemeSegment[] = []
    const names: string[] = []
    for (const group of groups) {
      if (group.length < THEME_FAMILY_MIN_MEMBERS) continue
      const leads = group.filter((theme) => {
        const best = bestSegment(theme)
        return best != null && best.days >= THEME_ABSOLUTE_MIN_DAYS && best.ret >= THEME_ABSOLUTE_MIN_RETURN
      })
      if (!leads.length) continue
      const lead = leads.reduce((a, b) => ((bestSegment(b)?.ret ?? 0) > (bestSegment(a)?.ret ?? 0) ? b : a))
      const best = bestSegment(lead)
      if (!best) continue
      waves.push({ ...best, role: "best" })
      for (const theme of group) {
        consumed.add(theme.name)
        if (!names.includes(theme.name)) names.push(theme.name)
      }
    }
    if (!waves.length) continue
    waves.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))
    const top = waves.reduce((a, b) => (b.ret > a.ret ? b : a))
    out.push({
      name: family.label,
      tier: "absolute",
      bestReturn: top.ret,
      fullReturn: Math.max(...members.filter((theme) => consumed.has(theme.name)).map((theme) => theme.fullReturn)),
      segments: waves,
      detail: names.join("、"),
    })
  }

  for (const theme of pool) {
    if (consumed.has(theme.name)) continue
    const best = bestSegment(theme)
    if (!best || best.days < THEME_SECONDARY_MIN_DAYS || best.ret < THEME_SECONDARY_MIN_RETURN) continue
    const fake = theme.fullReturn < 0 || theme.kind === "fake"
    out.push({
      name: theme.name,
      tier: fake ? "fake" : "secondary",
      bestReturn: best.ret,
      fullReturn: theme.fullReturn,
      segments: [{ ...best, role: "best" }],
      detail: null,
    })
  }

  out.sort(compareThemes)
  return out
}

function overlappingGroups(themes: MajorTheme[]): MajorTheme[][] {
  const parent = themes.map((_, index) => index)
  const find = (index: number): number => {
    let cursor = index
    while (parent[cursor] !== cursor) cursor = parent[cursor]
    return cursor
  }
  const unite = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }
  for (let i = 0; i < themes.length; i++) {
    const left = bestSegment(themes[i])
    if (!left) continue
    for (let j = i + 1; j < themes.length; j++) {
      const right = bestSegment(themes[j])
      if (right && segmentsOverlap(left, right)) unite(i, j)
    }
  }
  const groups = new Map<number, MajorTheme[]>()
  themes.forEach((theme, index) => {
    const root = find(index)
    const list = groups.get(root) ?? []
    list.push(theme)
    groups.set(root, list)
  })
  return [...groups.values()]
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
