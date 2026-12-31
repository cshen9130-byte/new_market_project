/**
 * Intraday 国家队-style event detection on 宽基 ETF minutes.
 *
 * Public tape cannot see the actual 汇金 account. These rules flag patterns
 * that often show up when a large, coordinated buyer is active:
 * consecutive large-order buying, a volume burst at any time of day, several
 * 宽基 ETFs lifting together, dip support, and late-session accumulation.
 */

export const NATIONAL_TEAM_INTRADAY_WATCHLIST = [
  { tsCode: "510300.SH", name: "沪深300ETF华泰柏瑞", group: "沪深300" },
  { tsCode: "510310.SH", name: "沪深300ETF易方达", group: "沪深300" },
  { tsCode: "159919.SZ", name: "沪深300ETF嘉实", group: "沪深300" },
  { tsCode: "510050.SH", name: "上证50ETF华夏", group: "上证50" },
  { tsCode: "510500.SH", name: "中证500ETF南方", group: "中证500" },
  { tsCode: "512100.SH", name: "中证1000ETF南方", group: "中证1000" },
  { tsCode: "159845.SZ", name: "中证1000ETF华夏", group: "中证1000" },
  { tsCode: "588000.SH", name: "科创50ETF华夏", group: "科创50" },
  { tsCode: "563360.SH", name: "中证A500ETF华泰柏瑞", group: "中证A500" },
  { tsCode: "159352.SZ", name: "中证A500ETF南方", group: "中证A500" },
] as const

export type NationalTeamWatchItem = (typeof NATIONAL_TEAM_INTRADAY_WATCHLIST)[number]

export type IntradayMinuteBar = {
  time: string
  close: number
  amount: number
  volume: number
  largeNet: number | null
  mainNet: number | null
}

export type IntradayEtfSession = {
  tsCode: string
  name: string
  group: string
  prevClose: number | null
  bars: IntradayMinuteBar[]
}

export type IntradayIndexBar = {
  time: string
  close: number
}

export type NationalTeamEventType =
  | "consecutive_large_buy"
  | "consecutive_volume"
  | "volume_surge"
  | "sync_buy"
  | "dip_support"
  | "late_session"

export type NationalTeamIntradayEvent = {
  id: string
  type: NationalTeamEventType
  start: string
  end: string
  score: number
  title: string
  detail: string
  etfs: string[]
}

export type NationalTeamIntradayMinute = {
  time: string
  amount: number
  largeNet: number | null
  largeNetCum: number | null
  price: number | null
  pricePct: number | null
  indexClose: number | null
  indexPct: number | null
  hotEtfs: number
}

export type NationalTeamIntradaySession = {
  date: string
  minutes: NationalTeamIntradayMinute[]
  events: NationalTeamIntradayEvent[]
  summary: {
    score: number
    label: string
    eventCount: number
    largeNet: number | null
    amount: number
    hasFlow: boolean
  }
}

const OPEN_SKIP_UNTIL = "09:44"
const LATE_CUTOFF = "14:50"
const LATE_START = "14:30"
const LATE_END = "14:57"
const SURGE_WINDOW = 10

export function sessionTimes(): string[] {
  const out: string[] = []
  const pushRange = (h1: number, m1: number, h2: number, m2: number) => {
    let h = h1
    let m = m1
    while (h < h2 || (h === h2 && m <= m2)) {
      out.push(`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`)
      m += 1
      if (m >= 60) {
        m = 0
        h += 1
      }
    }
  }
  pushRange(9, 30, 11, 30)
  pushRange(13, 0, 15, 0)
  return out
}

const SESSION_TIMES = sessionTimes()
const SESSION_INDEX = new Map(SESSION_TIMES.map((t, i) => [t, i]))

export function isAdjacentSessionTime(a: string, b: string): boolean {
  const ia = SESSION_INDEX.get(a)
  const ib = SESSION_INDEX.get(b)
  if (ia == null || ib == null || ib !== ia + 1) return false
  // Midday close resets a consecutive-buy streak.
  if (a === "11:30") return false
  return true
}

function windowEndIndex(startIdx: number, length: number): number {
  let endIdx = Math.min(startIdx + length - 1, SESSION_TIMES.length - 1)
  const start = SESSION_TIMES[startIdx]!
  const end = SESSION_TIMES[endIdx]!
  if (start <= "11:30" && end >= "13:00") {
    endIdx = SESSION_INDEX.get("11:30") ?? startIdx
  }
  return endIdx
}

function median(values: number[]): number | null {
  const nums = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
  if (!nums.length) return null
  const mid = Math.floor(nums.length / 2)
  return nums.length % 2 ? nums[mid]! : (nums[mid - 1]! + nums[mid]!) / 2
}

function inBaseline(time: string): boolean {
  return (time >= "10:00" && time <= "11:20") || (time >= "13:05" && time <= "13:40")
}

function barMap(bars: IntradayMinuteBar[]): Map<string, IntradayMinuteBar> {
  return new Map(bars.map((b) => [b.time, b]))
}

function etfMedianAmount(bars: IntradayMinuteBar[]): number {
  const sample = bars.filter((b) => b.time > OPEN_SKIP_UNTIL && b.time <= LATE_CUTOFF).map((b) => b.amount)
  return median(sample) ?? median(bars.map((b) => b.amount)) ?? 0
}

function windowAmount(bars: Map<string, IntradayMinuteBar>, start: string, end: string): number {
  let sum = 0
  for (const time of SESSION_TIMES) {
    if (time < start || time > end) continue
    sum += bars.get(time)?.amount ?? 0
  }
  return sum
}

function windowLargeNet(bars: Map<string, IntradayMinuteBar>, start: string, end: string): number | null {
  let sum = 0
  let seen = false
  for (const time of SESSION_TIMES) {
    if (time < start || time > end) continue
    const v = bars.get(time)?.largeNet
    if (v == null) continue
    seen = true
    sum += v
  }
  return seen ? sum : null
}

function closeAt(bars: Map<string, IntradayMinuteBar>, time: string): number | null {
  const exact = bars.get(time)?.close
  if (exact != null) return exact
  let last: number | null = null
  for (const t of SESSION_TIMES) {
    if (t > time) break
    const c = bars.get(t)?.close
    if (c != null) last = c
  }
  return last
}

function pctChange(now: number | null, prev: number | null): number | null {
  if (now == null || prev == null || prev === 0) return null
  return ((now - prev) / prev) * 100
}

function scoreLabel(score: number): string {
  if (score >= 70) return "强疑似"
  if (score >= 40) return "中疑似"
  if (score >= 18) return "弱疑似"
  return "未见明显特征"
}

function pushEvent(events: NationalTeamIntradayEvent[], event: NationalTeamIntradayEvent) {
  const overlap = events.find(
    (e) => e.type === event.type && !(event.end < e.start || event.start > e.end),
  )
  if (overlap) {
    if (event.score > overlap.score) Object.assign(overlap, event)
    return
  }
  events.push(event)
}

type Streak = { start: string; end: string; minutes: number; amount: number; largeNet: number | null }

function collectStreaks(
  bars: IntradayMinuteBar[],
  pred: (bar: IntradayMinuteBar) => boolean,
): Streak[] {
  const out: Streak[] = []
  let cur: Streak | null = null
  for (const bar of bars) {
    if (bar.time <= OPEN_SKIP_UNTIL) {
      cur = null
      continue
    }
    if (!pred(bar)) {
      cur = null
      continue
    }
    if (cur && isAdjacentSessionTime(cur.end, bar.time)) {
      cur.end = bar.time
      cur.minutes += 1
      cur.amount += bar.amount
      if (bar.largeNet != null) cur.largeNet = (cur.largeNet ?? 0) + bar.largeNet
    } else {
      cur = {
        start: bar.time,
        end: bar.time,
        minutes: 1,
        amount: bar.amount,
        largeNet: bar.largeNet,
      }
      out.push(cur)
    }
  }
  return out
}

function detectConsecutiveLargeBuy(etf: IntradayEtfSession, events: NationalTeamIntradayEvent[]) {
  const flowBars = etf.bars.filter((b) => b.largeNet != null)
  if (flowBars.length < 20) return
  const absMedian = median(flowBars.map((b) => Math.abs(b.largeNet ?? 0))) ?? 0
  const floor = Math.max(2_000_000, absMedian * 2.2)
  const streaks = collectStreaks(etf.bars, (bar) => (bar.largeNet ?? 0) >= floor)
  for (const streak of streaks) {
    if (streak.minutes < 5) continue
    const net = streak.largeNet ?? 0
    if (net < 8_000_000) continue
    const startPx = etf.bars.find((b) => b.time === streak.start)?.close ?? null
    const endPx = etf.bars.find((b) => b.time === streak.end)?.close ?? null
    const held = startPx != null && endPx != null ? endPx >= startPx * 0.998 : true
    if (!held) continue
    pushEvent(events, {
      id: `large-${etf.tsCode}-${streak.start}`,
      type: "consecutive_large_buy",
      start: streak.start,
      end: streak.end,
      score: Math.min(28, 12 + streak.minutes + net / 8_000_000),
      title: "连续大单买入",
      detail: `${etf.name} ${streak.start}–${streak.end} 连续 ${streak.minutes} 分钟大单净买入 ${(net / 1e8).toFixed(2)} 亿元`,
      etfs: [etf.tsCode],
    })
  }
}

function detectConsecutiveVolume(etf: IntradayEtfSession, events: NationalTeamIntradayEvent[]) {
  if (!FLAGSHIP_CODES.has(etf.tsCode)) return
  const med = etfMedianAmount(etf.bars)
  if (!(med > 0)) return
  const streaks = collectStreaks(etf.bars, (bar) => bar.time >= "09:50" && bar.amount >= med * 2.6)
  for (const streak of streaks) {
    if (streak.minutes < 8) continue
    const startPx = etf.bars.find((b) => b.time === streak.start)?.close ?? null
    const endPx = etf.bars.find((b) => b.time === streak.end)?.close ?? null
    const held = startPx != null && endPx != null ? endPx >= startPx * 0.998 : true
    if (!held) continue
    const flowNote =
      streak.largeNet != null
        ? `，同期大单净额 ${(streak.largeNet / 1e8).toFixed(2)} 亿元`
        : ""
    pushEvent(events, {
      id: `vol-${etf.tsCode}-${streak.start}`,
      type: "consecutive_volume",
      start: streak.start,
      end: streak.end,
      score: Math.min(18, 8 + streak.minutes * 0.8),
      title: "连续放量上攻",
      detail: `${etf.name} ${streak.start}–${streak.end} 连续 ${streak.minutes} 分钟成交额高于自身中位数 2.6 倍${flowNote}`,
      etfs: [etf.tsCode],
    })
  }
}

function detectVolumeSurge(
  etfs: IntradayEtfSession[],
  maps: Map<string, Map<string, IntradayMinuteBar>>,
  events: NationalTeamIntradayEvent[],
) {
  const medians = new Map(etfs.map((etf) => [etf.tsCode, etfMedianAmount(etf.bars)]))
  for (let i = 0; i < SESSION_TIMES.length; i += 1) {
    const start = SESSION_TIMES[i]!
    if (start < "09:50") continue
    const endIdx = windowEndIndex(i, SURGE_WINDOW)
    const end = SESSION_TIMES[endIdx]!
    if (end < start) continue
    const span = endIdx - i + 1
    if (span < 6) continue
    const hot: Array<{ etf: IntradayEtfSession; ratio: number; largeNet: number | null }> = []
    let ratioSum = 0
    let ratioCount = 0
    for (const etf of etfs) {
      const map = maps.get(etf.tsCode)
      const med = medians.get(etf.tsCode) ?? 0
      if (!map || !(med > 0)) continue
      const ratio = windowAmount(map, start, end) / (med * span)
      ratioSum += ratio
      ratioCount += 1
      if (ratio < 1.55) continue
      hot.push({ etf, ratio, largeNet: windowLargeNet(map, start, end) })
    }
    if (hot.length < 4 || !ratioCount) continue
    const avg = ratioSum / ratioCount
    if (avg < 1.45) continue
    const flowHot = hot.filter((r) => (r.largeNet ?? 0) > 0)
    const flowSeen = hot.filter((r) => r.largeNet != null).length
    if (flowSeen >= 3 && flowHot.length < Math.ceil(flowSeen * 0.5)) continue
    pushEvent(events, {
      id: `surge-${start}`,
      type: "volume_surge",
      start,
      end,
      score: Math.min(26, 12 + hot.length * 1.5 + Math.max(0, avg - 1.45) * 10),
      title: "宽基放量",
      detail: `${start}–${end} 观察ETF合计成交约为当日中位数的 ${avg.toFixed(2)} 倍，${hot.length} 只同步放量` +
        (flowHot.length ? `，其中 ${flowHot.length} 只大单净买入` : ""),
      etfs: hot.map((r) => r.etf.tsCode),
    })
    i = Math.min(SESSION_TIMES.length - 1, endIdx + 8)
  }
}

function detectSyncBuy(
  etfs: IntradayEtfSession[],
  maps: Map<string, Map<string, IntradayMinuteBar>>,
  events: NationalTeamIntradayEvent[],
) {
  const medians = new Map(etfs.map((etf) => [etf.tsCode, etfMedianAmount(etf.bars)]))
  for (let i = 0; i < SESSION_TIMES.length; i += 1) {
    const start = SESSION_TIMES[i]!
    if (start < "10:00") continue
    const endIdx = windowEndIndex(i, 5)
    const end = SESSION_TIMES[endIdx]!
    if (end < start || endIdx - i + 1 < 4) continue
    const hot: IntradayEtfSession[] = []
    let buyCount = 0
    let flowSeen = 0
    for (const etf of etfs) {
      const map = maps.get(etf.tsCode)
      const med = medians.get(etf.tsCode) ?? 0
      if (!map || !(med > 0)) continue
      const amt = windowAmount(map, start, end)
      const span = endIdx - i + 1
      if (amt < med * span * 2.0) continue
      hot.push(etf)
      const net = windowLargeNet(map, start, end)
      if (net != null) {
        flowSeen += 1
        if (net > 0) buyCount += 1
      }
    }
    if (hot.length < 6) continue
    if (!hot.some((e) => FLAGSHIP_CODES.has(e.tsCode))) continue
    if (flowSeen >= 3 && buyCount < Math.ceil(flowSeen * 0.6)) continue
    const groups = new Set(hot.map((e) => e.group))
    if (groups.size < 3) continue
    pushEvent(events, {
      id: `sync-${start}`,
      type: "sync_buy",
      start,
      end,
      score: Math.min(24, 10 + hot.length + groups.size),
      title: "多只宽基同步放量",
      detail: `${start}–${end} 有 ${hot.length} 只宽基ETF同时放量，覆盖 ${[...groups].join("、")}` +
        (flowSeen ? `，大单净买入 ${buyCount}/${flowSeen}` : ""),
      etfs: hot.map((e) => e.tsCode),
    })
    i = Math.min(SESSION_TIMES.length - 1, endIdx + 10)
  }
}

function detectDipSupport(
  priceEtf: IntradayEtfSession | undefined,
  combined: NationalTeamIntradayMinute[],
  events: NationalTeamIntradayEvent[],
) {
  if (!priceEtf || combined.length < 30) return
  const amounts = combined.filter((m) => m.time > OPEN_SKIP_UNTIL && m.time <= LATE_CUTOFF).map((m) => m.amount)
  const med = median(amounts)
  if (med == null || !(med > 0)) return
  let sessionHigh = -Infinity
  for (let i = 0; i < combined.length; i += 1) {
    const row = combined[i]!
    if (row.price == null) continue
    sessionHigh = Math.max(sessionHigh, row.price)
    if (!(sessionHigh > 0)) continue
    const drawdown = (row.price - sessionHigh) / sessionHigh
    if (drawdown > -0.006) continue
    const look = combined.slice(i, Math.min(combined.length, i + 20))
    const burst = look.find((m) => m.amount >= med * 2.4 && (m.largeNet == null || m.largeNet > 0))
    if (!burst) continue
    const recover = look.find((m) => m.time > burst.time && m.price != null && m.price >= row.price * 1.0025)
    if (!recover) continue
    pushEvent(events, {
      id: `dip-${row.time}`,
      type: "dip_support",
      start: burst.time,
      end: recover.time,
      score: 16,
      title: "下跌中放量托底",
      detail: `${priceEtf.name} 自高点回撤 ${(drawdown * 100).toFixed(2)}% 后，${burst.time} 观察池放量，${recover.time} 价格回升`,
      etfs: [priceEtf.tsCode],
    })
    i += 15
  }
}

function detectLateSession(
  etfs: IntradayEtfSession[],
  maps: Map<string, Map<string, IntradayMinuteBar>>,
  priceEtf: IntradayEtfSession | undefined,
  events: NationalTeamIntradayEvent[],
) {
  const hot: IntradayEtfSession[] = []
  let flowBuy = 0
  let flowSeen = 0
  for (const etf of etfs) {
    const map = maps.get(etf.tsCode)
    if (!map) continue
    const baseVals = etf.bars.filter((b) => inBaseline(b.time)).map((b) => b.amount)
    const base = median(baseVals)
    if (base == null || !(base > 0)) continue
    const minutes = SESSION_TIMES.filter((t) => t >= LATE_START && t <= LATE_END).length
    const ratio = windowAmount(map, LATE_START, LATE_END) / (base * minutes)
    if (ratio < 1.55) continue
    hot.push(etf)
    const net = windowLargeNet(map, LATE_START, LATE_END)
    if (net != null) {
      flowSeen += 1
      if (net > 0) flowBuy += 1
    }
  }
  if (hot.length < 5) return
  if (flowSeen >= 3 && flowBuy < Math.ceil(flowSeen * 0.5)) return
  if (priceEtf) {
    const map = maps.get(priceEtf.tsCode)
    const startPx = map ? closeAt(map, LATE_START) : null
    const endPx = map ? closeAt(map, LATE_END) : null
    if (startPx != null && endPx != null && endPx < startPx * 0.998) return
  }
  pushEvent(events, {
    id: "late-session",
    type: "late_session",
    start: LATE_START,
    end: LATE_END,
    score: Math.min(22, 10 + hot.length),
    title: "尾盘集中买入",
    detail: `${LATE_START}–${LATE_END} 有 ${hot.length} 只宽基ETF尾盘放量` +
      (flowSeen ? `，大单净买入 ${flowBuy}/${flowSeen}` : ""),
    etfs: hot.map((e) => e.tsCode),
  })
}

const CORE_PRICE_CODES = ["510300.SH", "510050.SH", "510500.SH", "159919.SZ"]
const FLAGSHIP_CODES = new Set(["510300.SH", "510310.SH", "159919.SZ", "510050.SH", "510500.SH"])

function pickPriceEtf(etfs: IntradayEtfSession[]): IntradayEtfSession | undefined {
  for (const code of CORE_PRICE_CODES) {
    const hit = etfs.find((e) => e.tsCode === code)
    if (hit) return hit
  }
  return etfs[0]
}

function keepTopEvents(events: NationalTeamIntradayEvent[], type: NationalTeamEventType, limit: number) {
  const typed = events.filter((e) => e.type === type).sort((a, b) => b.score - a.score || a.start.localeCompare(b.start))
  const drop = new Set(typed.slice(limit).map((e) => e.id))
  return events.filter((e) => !drop.has(e.id))
}

function sessionScore(events: NationalTeamIntradayEvent[]): number {
  const ranked = [...events].sort((a, b) => b.score - a.score)
  let score = 0
  ranked.forEach((event, idx) => {
    const weight = idx === 0 ? 1 : idx === 1 ? 0.7 : 0.35
    score += event.score * weight
  })
  return Math.max(0, Math.min(100, Math.round(score)))
}

export function buildNationalTeamIntradaySession(input: {
  date: string
  etfs: IntradayEtfSession[]
  indexBars: IntradayIndexBar[]
  indexPrevClose: number | null
}): NationalTeamIntradaySession {
  const etfs = input.etfs.filter((e) => e.bars.length)
  const maps = new Map(etfs.map((e) => [e.tsCode, barMap(e.bars)]))
  const priceEtf = pickPriceEtf(etfs)
  const priceMap = priceEtf ? maps.get(priceEtf.tsCode) : undefined
  const indexMap = new Map(input.indexBars.map((b) => [b.time, b.close]))
  const medians = new Map(etfs.map((e) => [e.tsCode, etfMedianAmount(e.bars)]))
  const hasFlow = etfs.some((e) => e.bars.some((b) => b.largeNet != null))

  const times = SESSION_TIMES.filter((time) => etfs.some((e) => maps.get(e.tsCode)?.has(time)))
  const minutes: NationalTeamIntradayMinute[] = []
  let largeCum = 0
  let largeSeen = false
  for (const time of times) {
    let amount = 0
    let largeNet = 0
    let flowCount = 0
    let hotEtfs = 0
    for (const etf of etfs) {
      const bar = maps.get(etf.tsCode)?.get(time)
      if (!bar) continue
      amount += bar.amount
      if (bar.largeNet != null) {
        largeNet += bar.largeNet
        flowCount += 1
      }
      const med = medians.get(etf.tsCode) ?? 0
      if (time > OPEN_SKIP_UNTIL && med > 0 && bar.amount >= med * 2.0) hotEtfs += 1
    }
    if (flowCount) {
      largeSeen = true
      largeCum += largeNet
    }
    const price = priceMap ? closeAt(priceMap, time) : null
    const indexClose = indexMap.get(time) ?? null
    minutes.push({
      time,
      amount,
      largeNet: flowCount ? largeNet : null,
      largeNetCum: largeSeen ? largeCum : null,
      price,
      pricePct: pctChange(price, priceEtf?.prevClose ?? null),
      indexClose,
      indexPct: pctChange(indexClose, input.indexPrevClose),
      hotEtfs,
    })
  }

  const events: NationalTeamIntradayEvent[] = []
  for (const etf of etfs) {
    detectConsecutiveLargeBuy(etf, events)
    detectConsecutiveVolume(etf, events)
  }
  detectVolumeSurge(etfs, maps, events)
  detectSyncBuy(etfs, maps, events)
  detectDipSupport(priceEtf, minutes, events)
  detectLateSession(etfs, maps, priceEtf, events)
  let kept = keepTopEvents(events, "consecutive_volume", 2)
  kept = keepTopEvents(kept, "volume_surge", 3)
  kept = keepTopEvents(kept, "sync_buy", 3)
  kept = keepTopEvents(kept, "dip_support", 1)
  kept = keepTopEvents(kept, "consecutive_large_buy", 3)
  kept.sort((a, b) => a.start.localeCompare(b.start) || b.score - a.score)

  const largeNet = largeSeen ? largeCum : null
  const amount = minutes.reduce((s, m) => s + m.amount, 0)
  const score = sessionScore(kept)

  return {
    date: input.date,
    minutes,
    events: kept,
    summary: {
      score,
      label: scoreLabel(score),
      eventCount: kept.length,
      largeNet,
      amount,
      hasFlow,
    },
  }
}

export function mergeFlowIntoBars(
  bars: IntradayMinuteBar[],
  flow: Map<string, { largeNet: number; mainNet: number }>,
): IntradayMinuteBar[] {
  if (!flow.size) return bars
  return bars.map((bar) => {
    const hit = flow.get(bar.time)
    if (!hit) return bar
    return { ...bar, largeNet: hit.largeNet, mainNet: hit.mainNet }
  })
}
