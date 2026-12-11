/**
 * Main-theme bands for one 打板 fund's rebased net-value line.
 *
 * The chart draws the nine core lines from the reference chart. A line earns a
 * band on a surge, or on a run of height boards (an 8-board dragon, or a
 * 6-board name that stays sealed for several days). Hover leaders are the
 * longest close-seal runs in that line, including 5cm boards.
 */

export const HEIGHT_BOARDS = 7
export const HOT_COUNT = 8
export const TOP_THEMES = 3
export const HEIGHT_GAP_DAYS = 3
export const HOT_PAD_DAYS = 2
export const MIN_HOT_DAYS = 4
export const LEADER_LIMIT = 5
export const MAX_BANDS = 48

export const MAIN_FAMILIES: { label: string; members: readonly string[] }[] = [
  { label: "信创·软件", members: ["信创", "国产软件", "数字经济", "网络安全"] },
  { label: "金融科技", members: ["互联网金融", "数字货币", "移动支付", "跨境支付", "蚂蚁金服概念"] },
  { label: "华为链", members: ["华为概念", "华为昇腾", "华为鲲鹏", "华为欧拉", "华为海思", "华为汽车", "鸿蒙概念"] },
  { label: "机器人", members: ["机器人概念", "人形机器人", "机器人执行器", "虚拟机器人", "机器视觉"] },
  { label: "AI算力", members: ["人工智能", "算力概念", "算力租赁", "数据中心", "液冷服务器", "AIGC概念", "AI应用", "CPO概念", "共封装光学(CPO)", "AI芯片", "智算中心（AIDC）", "DeepSeek概念"] },
  { label: "内需消费", members: ["电商概念", "新零售", "零售概念", "新消费", "文娱消费", "谷子经济"] },
  { label: "军工·航天", members: ["军工", "商业航天", "航天航空", "卫星导航", "卫星互联网", "低空经济", "无人机", "大飞机", "军民融合"] },
  { label: "半导体", members: ["半导体概念", "芯片概念", "存储芯片", "PCB", "第三代半导体", "第四代半导体", "光刻胶", "光刻机", "MCU芯片", "汽车芯片"] },
  { label: "新能源", members: ["新能源", "新能源车", "光伏概念", "储能概念", "电池技术", "锂电池概念", "固态电池"] },
]

const NOISE = new Set([
  "股东户数增加", "股东户数减少", "举牌", "减持计划", "增持计划", "基金重仓", "社保重仓",
  "价值股", "历史新高", "周期股", "趋势股", "高成长股", "百元股", "微盘股", "微盘精选",
  "密集调研", "保险新进", "券商金股", "创业成份", "AB股", "AH股", "GDR", "外资背景", "北交所概念",
  "ST股",
])

export type MainlineSeal = {
  date: string
  code: string
  name: string
  streak: number
  themes: string[]
}

export type MainlineLeader = { name: string; boards: number }

/** A rally ends once the close is 20% under the high of that rally. */
export const RALLY_DRAWDOWN = 0.2

/** Running count of exact limit-up closes inside the current rally, keyed by date. */
export function rallyCounts(days: { date: string; close: number; limited: boolean }[]): Map<string, number> {
  const counts = new Map<string, number>()
  let count = 0
  let peak = 0
  let alive = false
  for (const day of days) {
    if (alive && peak > 0 && day.close < peak * (1 - RALLY_DRAWDOWN)) {
      count = 0
      peak = 0
      alive = false
    }
    if (day.limited) {
      alive = true
      count += 1
      peak = Math.max(peak, day.close)
      counts.set(day.date, count)
    } else if (alive) {
      peak = Math.max(peak, day.close)
    }
  }
  return counts
}

export type MainlineBand = {
  name: string
  start: string
  end: string
  maxBoards: number
  days: { date: string; leaders: MainlineLeader[] }[]
}

type ConceptBand = { concept: string; start: number; end: number }

function clusters(indexes: number[], maxGap: number): [number, number][] {
  if (!indexes.length) return []
  const out: [number, number][] = []
  let start = indexes[0] ?? 0
  let prev = start
  for (let i = 1; i < indexes.length; i++) {
    const cur = indexes[i] ?? prev
    if (cur - prev <= maxGap) {
      prev = cur
      continue
    }
    out.push([start, prev])
    start = cur
    prev = cur
  }
  out.push([start, prev])
  return out
}

const FAMILY_OF = new Map<string, string[]>()
for (const family of MAIN_FAMILIES) {
  for (const member of family.members) {
    const labels = FAMILY_OF.get(member) ?? []
    labels.push(family.label)
    FAMILY_OF.set(member, labels)
  }
}

function primaryTheme(themes: string[]): string | null {
  for (const theme of themes) {
    const name = theme.trim()
    if (!name || NOISE.has(name) || !FAMILY_OF.has(name)) continue
    return name
  }
  return null
}

export function mainlineFamilies(themes: string[]): string[] {
  const labels = new Set<string>()
  for (const theme of themes) {
    for (const label of FAMILY_OF.get(theme) ?? []) labels.add(label)
  }
  return [...labels]
}

export function buildMainlineBands(dates: string[], seals: MainlineSeal[]): MainlineBand[] {
  if (dates.length < 2 || !seals.length) return []
  const indexOf = new Map(dates.map((date, index) => [date, index]))
  const counts = new Map<string, Map<string, number>>()
  const cleanThemes = new Map<string, string[]>()
  const seenStock = new Set<string>()
  const uniqueSeals: MainlineSeal[] = []

  for (const seal of seals) {
    if (indexOf.get(seal.date) == null || !(seal.streak >= 1)) continue
    const token = `${seal.date}|${seal.code}`
    if (seenStock.has(token)) continue
    seenStock.add(token)
    const themes = [...new Set(seal.themes.map((theme) => theme.trim()).filter((theme) => theme && !NOISE.has(theme)))]
    const families = mainlineFamilies(themes)
    cleanThemes.set(token, families)
    uniqueSeals.push(seal)
    for (const family of families) {
      const byTheme = counts.get(seal.date) ?? new Map<string, number>()
      byTheme.set(family, (byTheme.get(family) ?? 0) + 1)
      counts.set(seal.date, byTheme)
    }
  }

  const hot = new Map<string, Set<string>>()
  for (const date of dates) {
    const ranked = [...(counts.get(date)?.entries() ?? [])]
      .filter(([, count]) => count >= HOT_COUNT)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh"))
      .slice(0, TOP_THEMES)
    hot.set(date, new Set(ranked.map(([theme]) => theme)))
  }

  const height = new Map<string, number[]>()
  for (const seal of uniqueSeals) {
    if (seal.streak < HEIGHT_BOARDS) continue
    const index = indexOf.get(seal.date)
    if (index == null) continue
    const families = cleanThemes.get(`${seal.date}|${seal.code}`) ?? []
    const hotSet = hot.get(seal.date)
    for (const family of families) {
      if (!hotSet?.has(family)) continue
      const days = height.get(family) ?? []
      days.push(index)
      height.set(family, days)
    }
  }

  const conceptBands: ConceptBand[] = []
  for (const [concept, rawIndexes] of height) {
    const indexes = [...new Set(rawIndexes)].sort((a, b) => a - b)
    for (const [from, to] of clusters(indexes, HEIGHT_GAP_DAYS)) {
      let start = from
      let end = to
      for (let cursor = from - 1; cursor >= 0 && from - cursor <= HOT_PAD_DAYS; cursor--) {
        if (!hot.get(dates[cursor] ?? "")?.has(concept)) break
        start = cursor
      }
      for (let cursor = to + 1; cursor < dates.length && cursor - to <= HOT_PAD_DAYS; cursor++) {
        if (!hot.get(dates[cursor] ?? "")?.has(concept)) break
        end = cursor
      }
      let hotDays = 0
      for (let cursor = start; cursor <= end; cursor++) {
        if (hot.get(dates[cursor] ?? "")?.has(concept)) hotDays += 1
      }
      if (hotDays < MIN_HOT_DAYS) continue
      conceptBands.push({ concept, start, end })
    }
  }

  type Merged = { name: string; start: number; end: number }
  const grouped = new Map<string, ConceptBand[]>()
  for (const band of conceptBands) {
    const list = grouped.get(band.concept) ?? []
    list.push(band)
    grouped.set(band.concept, list)
  }
  const merged: Merged[] = []
  for (const [name, list] of grouped) {
    const ordered = [...list].sort((a, b) => a.start - b.start || a.end - b.end)
    let current: Merged | null = null
    for (const band of ordered) {
      if (current && band.start <= current.end + HEIGHT_GAP_DAYS) {
        current.end = Math.max(current.end, band.end)
        continue
      }
      current = { name, start: band.start, end: band.end }
      merged.push(current)
    }
  }

  const sealsByDate = new Map<string, MainlineSeal[]>()
  for (const seal of seals) {
    if (seal.streak < HEIGHT_BOARDS) continue
    const list = sealsByDate.get(seal.date) ?? []
    list.push(seal)
    sealsByDate.set(seal.date, list)
  }

  const bands: MainlineBand[] = []
  for (const band of merged) {
    const days: MainlineBand["days"] = []
    let maxBoards = 0
    for (let cursor = band.start; cursor <= band.end; cursor++) {
      const date = dates[cursor]
      if (!date) continue
      const leaders: MainlineLeader[] = []
      const seenName = new Set<string>()
      const ranked = [...(sealsByDate.get(date) ?? [])]
        .filter((seal) => (cleanThemes.get(`${seal.date}|${seal.code}`) ?? mainlineFamilies(seal.themes)).includes(band.name))
        .sort((a, b) => b.streak - a.streak || a.name.localeCompare(b.name, "zh"))
      for (const seal of ranked) {
        if (seenName.has(seal.name)) continue
        seenName.add(seal.name)
        leaders.push({ name: seal.name, boards: seal.streak })
        if (seal.streak > maxBoards) maxBoards = seal.streak
        if (leaders.length >= LEADER_LIMIT) break
      }
      if (leaders.length) days.push({ date, leaders })
    }
    const start = dates[band.start]
    const end = dates[band.end]
    if (!start || !end || !days.length) continue
    bands.push({ name: band.name, start, end, maxBoards, days })
  }

  bands.sort((a, b) => b.maxBoards - a.maxBoards || b.days.length - a.days.length || a.start.localeCompare(b.start))
  const kept = bands.slice(0, MAX_BANDS)
  kept.sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name, "zh"))
  return kept
}

export type ThemeRankDay = { date: string; themes: { name: string; count: number }[] }

const HEIGHT_DAY = 8
const KEEP_HEIGHT = 6
const HEIGHT_CLUSTER_GAP = 5
const SURGE_COUNT = 16
const SURGE_GAP_DAYS = 10
const SURGE_MIN_DAYS = 2
const KEEP_SURGE_DAYS = 3
const KEEP_HUGE_COUNT = 28
const CLIMAX_RADIUS_DAYS = 9
const SEPARATE_DAYS = 18
const MIN_BAND_COUNT = 20
const TOP_SURGES = 5

function calendarGap(earlier: string, later: string): number {
  const start = Date.parse(`${earlier}T00:00:00Z`)
  const end = Date.parse(`${later}T00:00:00Z`)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 99
  return Math.round((end - start) / 86_400_000)
}

function dateClusters(dates: string[], gap: number, minimum: number): [string, string][] {
  if (!dates.length) return []
  const out: [string, string][] = []
  let start = dates[0] ?? ""
  let prev = start
  let count = 1
  const flush = () => {
    if (count >= minimum && start && prev) out.push([start, prev])
  }
  for (const cur of dates.slice(1)) {
    if (calendarGap(prev, cur) <= gap) {
      prev = cur
      count += 1
      continue
    }
    flush()
    start = cur
    prev = cur
    count = 1
  }
  flush()
  return out
}

function keepTopSurges(spans: { name: string; start: string; end: string; maxCount: number }[]) {
  const grouped = new Map<string, { name: string; start: string; end: string; maxCount: number }[]>()
  for (const span of spans) {
    const list = grouped.get(span.name) ?? []
    list.push(span)
    grouped.set(span.name, list)
  }
  const seeds: { name: string; start: string; end: string; maxCount: number }[] = []
  for (const list of grouped.values()) {
    const ordered = [...list].sort((a, b) => b.maxCount - a.maxCount || a.start.localeCompare(b.start))
    seeds.push(...ordered.slice(0, TOP_SURGES))
  }
  const kept = spans.filter((span) => {
    if (seeds.includes(span)) return true
    return seeds.some((seed) => span.start <= seed.end && span.end >= seed.start)
  })
  return kept
}

function separateSurges(spans: { name: string; start: string; end: string; maxCount: number }[]) {
  const grouped = new Map<string, { name: string; start: string; end: string; maxCount: number }[]>()
  for (const span of spans) {
    const list = grouped.get(span.name) ?? []
    list.push(span)
    grouped.set(span.name, list)
  }
  const kept: { name: string; start: string; end: string }[] = []
  for (const list of grouped.values()) {
    const ordered = [...list].sort((a, b) => b.maxCount - a.maxCount || a.start.localeCompare(b.start))
    const chosen: { name: string; start: string; end: string }[] = []
    for (const span of ordered) {
      const crowded = chosen.some((other) => {
        const left = span.end < other.start ? span : other
        const right = span.end < other.start ? other : span
        if (left.end >= right.start) return true
        return calendarGap(left.end, right.start) <= SEPARATE_DAYS
      })
      if (crowded) continue
      chosen.push(span)
    }
    kept.push(...chosen)
  }
  return kept
}

function mergeSpans(spans: { name: string; start: string; end: string }[]): { name: string; start: string; end: string }[] {
  const grouped = new Map<string, { name: string; start: string; end: string }[]>()
  for (const span of spans) {
    const list = grouped.get(span.name) ?? []
    list.push(span)
    grouped.set(span.name, list)
  }
  const merged: { name: string; start: string; end: string }[] = []
  for (const list of grouped.values()) {
    const ordered = [...list].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))
    let current: { name: string; start: string; end: string } | null = null
    for (const span of ordered) {
      if (current && calendarGap(current.end, span.start) <= 3) {
        if (span.end > current.end) current.end = span.end
        continue
      }
      current = { ...span }
      merged.push(current)
    }
  }
  return merged
}

function familyStreak(rows: MainlineSeal[] | undefined, family: string): number {
  let best = 0
  for (const seal of rows ?? []) {
    if (!mainlineFamilies(seal.themes).includes(family)) continue
    if (seal.streak > best) best = seal.streak
  }
  return best
}

function clipSpan(
  span: { name: string; start: string; end: string },
  sealDates: string[],
  sealsByDate: Map<string, MainlineSeal[]>,
): { name: string; start: string; end: string }[] {
  const dated = sealDates.filter((date) => date >= span.start && date <= span.end)
  if (!dated.length) return [span]
  const tall = dated.filter((date) => familyStreak(sealsByDate.get(date), span.name) >= KEEP_HEIGHT)
  return dateClusters(tall, HEIGHT_CLUSTER_GAP, 1).map(([start, end]) => ({ name: span.name, start, end }))
}

/** Days a line has a real height board, even when another concept had more limit-up names. */
function heightSpans(sealsByDate: Map<string, MainlineSeal[]>): { name: string; start: string; end: string }[] {
  const datesByFamily = new Map<string, { date: string; streak: number }[]>()
  for (const date of [...sealsByDate.keys()].sort()) {
    const best = new Map<string, number>()
    for (const seal of sealsByDate.get(date) ?? []) {
      if (seal.streak < KEEP_HEIGHT) continue
      for (const family of mainlineFamilies(seal.themes)) {
        best.set(family, Math.max(best.get(family) ?? 0, seal.streak))
      }
    }
    for (const [family, streak] of best) {
      const list = datesByFamily.get(family) ?? []
      list.push({ date, streak })
      datesByFamily.set(family, list)
    }
  }
  const spans: { name: string; start: string; end: string }[] = []
  for (const [name, rows] of datesByFamily) {
    for (const [start, end] of dateClusters(rows.map((row) => row.date), HEIGHT_CLUSTER_GAP, 2)) {
      const inside = rows.filter((row) => row.date >= start && row.date <= end)
      const maxStreak = inside.reduce((max, row) => Math.max(max, row.streak), 0)
      if (maxStreak < HEIGHT_DAY) continue
      const first = inside[0]?.date
      const last = inside[inside.length - 1]?.date
      if (first && last) spans.push({ name, start: first, end: last })
    }
  }
  return spans
}

/** Bands are the multi-day surges in the nine main lines, not every week a line led. */
export function buildClimaxBands(days: ThemeRankDay[], seals: MainlineSeal[]): MainlineBand[] {
  const focused = seals.flatMap((seal) => {
    const theme = primaryTheme(seal.themes)
    return theme ? [{ ...seal, themes: [theme] }] : []
  })
  seals = focused
  const ordered = [...days].filter((day) => day.date && day.themes.length).sort((a, b) => a.date.localeCompare(b.date))
  const peaks = new Map<string, { date: string; count: number }[]>()
  for (const day of ordered) {
    const best = new Map<string, number>()
    for (const theme of day.themes) {
      if (!theme?.name || !(theme.count > 0)) continue
      best.set(theme.name, Math.max(best.get(theme.name) ?? 0, theme.count))
    }
    for (const [name, count] of best) {
      if (count < SURGE_COUNT) continue
      const list = peaks.get(name) ?? []
      list.push({ date: day.date, count })
      peaks.set(name, list)
    }
  }

  const spans: { name: string; start: string; end: string; maxCount: number }[] = []
  for (const [name, rows] of peaks) {
    for (const [start, end] of dateClusters(rows.map((row) => row.date), SURGE_GAP_DAYS, SURGE_MIN_DAYS)) {
      const inside = rows.filter((row) => row.date >= start && row.date <= end)
      const maxCount = inside.reduce((max, row) => Math.max(max, row.count), 0)
      if (inside.length < KEEP_SURGE_DAYS && maxCount < KEEP_HUGE_COUNT) continue
      const climax = inside.reduce((best, row) => (row.count > best.count ? row : best), inside[0] ?? { date: start, count: 0 })
      const near = inside.filter((row) => {
        const earlier = row.date < climax.date ? row.date : climax.date
        const later = row.date < climax.date ? climax.date : row.date
        return calendarGap(earlier, later) <= CLIMAX_RADIUS_DAYS
      })
      const first = near[0]?.date
      const last = near[near.length - 1]?.date
      if (!first || !last) continue
      if (near.length < KEEP_SURGE_DAYS && maxCount < KEEP_HUGE_COUNT) continue
      if (maxCount < MIN_BAND_COUNT) continue
      spans.push({ name, start: first, end: last, maxCount })
    }
  }

  const sealDates = new Set<string>()
  const sealsByDate = new Map<string, MainlineSeal[]>()
  for (const seal of seals) {
    sealDates.add(seal.date)
    if (seal.streak < KEEP_HEIGHT) continue
    const list = sealsByDate.get(seal.date) ?? []
    list.push(seal)
    sealsByDate.set(seal.date, list)
  }
  const coveredDates = [...sealDates].sort()

  const countSpans = mergeSpans(separateSurges(keepTopSurges(spans))).flatMap((span) => clipSpan(span, coveredDates, sealsByDate))
  const bands: MainlineBand[] = []
  for (const span of mergeSpans([...countSpans, ...heightSpans(sealsByDate)])) {
    const history = new Map<string, { date: string; boards: number }[]>()
    const datesInSpan: string[] = []
    for (const [date, rows] of [...sealsByDate.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (date < span.start || date > span.end) continue
      datesInSpan.push(date)
      for (const seal of rows) {
        if (!mainlineFamilies(seal.themes).includes(span.name)) continue
        const list = history.get(seal.name) ?? []
        const prev = list[list.length - 1]
        if (prev && prev.date === date) {
          if (seal.streak > prev.boards) prev.boards = seal.streak
        } else {
          list.push({ date, boards: seal.streak })
          history.set(seal.name, list)
        }
      }
    }
    const leadersByDate: MainlineBand["days"] = []
    let maxBoards = 0
    for (const date of datesInSpan) {
      const leaders = [...history.entries()]
        .map(([name, points]) => {
          let boards = 0
          for (const point of points) {
            if (point.date > date) break
            boards = point.boards
          }
          return { name, boards }
        })
        .filter((leader) => leader.boards >= HEIGHT_DAY)
        .sort((a, b) => b.boards - a.boards || a.name.localeCompare(b.name, "zh"))
        .slice(0, LEADER_LIMIT)
      if (!leaders.length) continue
      maxBoards = Math.max(maxBoards, leaders[0]?.boards ?? 0)
      leadersByDate.push({ date, leaders })
    }
    leadersByDate.sort((a, b) => a.date.localeCompare(b.date))
    bands.push({ name: span.name, start: span.start, end: span.end, maxBoards, days: leadersByDate })
  }
  bands.sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name, "zh"))
  return bands
}
