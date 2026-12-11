import fs from "fs"
import path from "path"
import { query } from "@/lib/db"

type Day = {
  date: string
  count: number
  industry: string[]
  industryCount: number | null
  theme: string[]
  themeCount: number | null
  theme2: string[]
  theme2Count: number | null
  theme3: string[]
  theme3Count: number | null
  source?: string
}

type Payload = {
  start: string
  end?: string
  chartEnd: string
  days: Day[]
  themeOrder: string[]
  industryOrder: string[]
  gaps: [string, string][]
  note?: string
}

type SealedRow = { trade_date: string; ts_code: string; name: string | null }

const NOISE = new Set([
  "股东户数增加", "股东户数减少", "举牌", "减持计划", "增持计划", "基金重仓", "社保重仓",
  "价值股", "历史新高", "周期股", "趋势股", "高成长股", "百元股", "微盘股", "微盘精选",
  "密集调研", "保险新进", "券商金股", "创业成份", "AB股", "AH股", "GDR", "外资背景", "北交所概念",
])

let conceptCache: Record<string, string[]> | null = null
let industryCache: Record<string, string> | null = null
const fetchedConcepts = new Map<string, string[]>()

function dataPath(name: string) {
  return path.join(process.cwd(), "data", name)
}

function readJson<T>(name: string): T {
  return JSON.parse(fs.readFileSync(dataPath(name), "utf-8")) as T
}

function concepts(): Record<string, string[]> {
  if (!conceptCache) conceptCache = readJson<Record<string, string[]>>("daban_limit_up_concepts.json")
  return conceptCache
}

function industries(): Record<string, string> {
  if (!industryCache) industryCache = readJson<Record<string, string>>("daban_limit_up_industry.json")
  return industryCache
}

function themeVocabulary(): Set<string> {
  const vocab = new Set<string>()
  for (const themes of Object.values(concepts())) for (const theme of themes) vocab.add(theme)
  return vocab
}

function emCode(tsCode: string): string {
  const [code, ex] = tsCode.split(".")
  return `${ex ?? ""}${code}`
}

async function fetchMissingConcepts(tsCode: string, vocab: Set<string>): Promise<string[]> {
  const cached = fetchedConcepts.get(tsCode)
  if (cached) return cached
  try {
    const res = await fetch(
      `https://emweb.securities.eastmoney.com/PC_HSF10/CoreConception/PageAjax?code=${emCode(tsCode)}`,
      { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(8000) },
    )
    if (!res.ok) return []
    const json = (await res.json()) as { ssbk?: { BOARD_NAME?: string }[] }
    const themes = (json.ssbk ?? [])
      .map((row) => row.BOARD_NAME?.trim() ?? "")
      .filter((name) => name && vocab.has(name) && !NOISE.has(name))
    fetchedConcepts.set(tsCode, themes)
    return themes
  } catch {
    return []
  }
}

function topLevels(counter: Map<string, number>, k: number): { names: string[]; count: number | null } {
  const sorted = [...counter.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh"))
  const levels = [...new Set(sorted.map(([, n]) => n))].sort((a, b) => b - a)
  if (levels.length < k) return { names: [], count: null }
  const level = levels[k - 1]
  return { names: sorted.filter(([, n]) => n === level).map(([name]) => name), count: level }
}



async function loadSealedAfter(afterDate: string): Promise<{ rows: SealedRow[]; calendar: string[] }> {
  const rows = await query<SealedRow>(
    `WITH px AS (
       SELECT r.trade_date,
              r.ts_code,
              d.name,
              r.close::float8 AS close,
              r.high::float8 AS high,
              LAG(r.close::float8) OVER (PARTITION BY r.ts_code ORDER BY r.trade_date) AS prev
       FROM raw_ashare_daily r
       LEFT JOIN dim_ashare_stock d ON d.ts_code = r.ts_code
       WHERE r.trade_date >= $1::date - 15
         AND r.close > 0
     )
     SELECT trade_date::text AS trade_date, ts_code, name
     FROM px
     WHERE trade_date > $1::date
       AND prev > 0
       AND high > 0
       AND close >= high * 0.998
       AND close / prev - 1 >= CASE
             WHEN name LIKE '%ST%' THEN 0.048
             WHEN split_part(ts_code, '.', 1) ~ '^(300|301|688|689)' THEN 0.198
             WHEN split_part(ts_code, '.', 1) ~ '^(8|43|83|87|92)' THEN 0.298
             ELSE 0.098
           END
     ORDER BY trade_date, ts_code`,
    [afterDate],
  )
  let calendar: string[] = []
  try {
    const calendarRows = await query<{ trade_date: string }>(
      `SELECT trade_date::text AS trade_date
       FROM raw_ashare_index_daily
       WHERE ts_code = '000001.SH'
         AND trade_date > $1::date
       ORDER BY trade_date`,
      [afterDate],
    )
    calendar = calendarRows.map((row) => row.trade_date.slice(0, 10))
  } catch (err) {
    console.warn("[daban-limit-up-daily] calendar", err instanceof Error ? err.message : err)
  }
  return { rows, calendar }
}

async function aggregateDays(rows: SealedRow[]): Promise<Day[]> {
  const byDate = new Map<string, SealedRow[]>()
  for (const row of rows) {
    const date = row.trade_date.slice(0, 10)
    const list = byDate.get(date) ?? []
    list.push(row)
    byDate.set(date, list)
  }
  const conceptMap = concepts()
  const industryMap = industries()
  const vocab = themeVocabulary()
  const missing = [...new Set(rows.map((row) => row.ts_code))].filter((code) => !(code in conceptMap))
  await Promise.all(missing.map((code) => fetchMissingConcepts(code, vocab)))

  const days: Day[] = []
  for (const date of [...byDate.keys()].sort()) {
    const stocks = byDate.get(date) ?? []
    const themeCount = new Map<string, number>()
    const industryCount = new Map<string, number>()
    for (const stock of stocks) {
      const themes = conceptMap[stock.ts_code] ?? fetchedConcepts.get(stock.ts_code) ?? []
      for (const theme of new Set(themes)) themeCount.set(theme, (themeCount.get(theme) ?? 0) + 1)
      const industry = industryMap[stock.ts_code]
      if (industry) industryCount.set(industry, (industryCount.get(industry) ?? 0) + 1)
    }
    const t1 = topLevels(themeCount, 1)
    const t2 = topLevels(themeCount, 2)
    const t3 = topLevels(themeCount, 3)
    const i1 = topLevels(industryCount, 1)
    days.push({
      date,
      count: stocks.length,
      industry: i1.names,
      industryCount: i1.count,
      theme: t1.names,
      themeCount: t1.count,
      theme2: t2.names,
      theme2Count: t2.count,
      theme3: t3.names,
      theme3Count: t3.count,
      source: "raw_ashare_daily",
    })
  }
  return days
}

function extendOrder(order: string[], days: Day[], pick: (day: Day) => string[]): string[] {
  const seen = new Set(order)
  const extra: string[] = []
  for (const day of days) {
    for (const name of pick(day)) {
      if (!seen.has(name)) {
        seen.add(name)
        extra.push(name)
      }
    }
  }
  return extra.length ? [...order, ...extra] : order
}

const LIMIT_FRESH_MS = 5 * 60 * 1000

type LimitCache = { at: number; baseStamp: string; payload: Payload }

type LimitBox = { memory: LimitCache | null; inflight: Promise<Payload> | null }

function limitBox(): LimitBox {
  const g = globalThis as typeof globalThis & { __dabanLimitUpDaily?: LimitBox }
  if (!g.__dabanLimitUpDaily) g.__dabanLimitUpDaily = { memory: null, inflight: null }
  return g.__dabanLimitUpDaily
}

function limitCachePath(): string {
  return path.join(process.cwd(), "data", "runtime", "daban-limit-up-daily.json")
}

function baseStamp(): string {
  try {
    return String(fs.statSync(dataPath("daban_daily_limit_up.json")).mtimeMs)
  } catch {
    return ""
  }
}

function readLimitDisk(): LimitCache | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(limitCachePath(), "utf8")) as LimitCache
    if (!parsed?.payload?.days || !Array.isArray(parsed.payload.days)) return null
    return parsed
  } catch {
    return null
  }
}

function writeLimitDisk(entry: LimitCache) {
  try {
    const file = limitCachePath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(entry))
    fs.renameSync(tmp, file)
  } catch (err) {
    console.warn("[daban-limit-up-daily] cache write", err instanceof Error ? err.message : err)
  }
}

async function computeLimitUp(): Promise<Payload> {
  const base = readJson<Payload>("daban_daily_limit_up.json")
  const baseDays = [...base.days].sort((a, b) => a.date.localeCompare(b.date))
  const lastStored = baseDays[baseDays.length - 1]?.date ?? base.start

  let liveDays: Day[] = []
  let dbCalendar: string[] = []
  try {
    const live = await loadSealedAfter(lastStored)
    dbCalendar = live.calendar
    liveDays = await aggregateDays(live.rows)
  } catch (err) {
    console.error("[daban-limit-up-daily] live query failed, using stored file", err)
  }

  const storedDates = new Set(baseDays.map((day) => day.date))
  const merged = [...baseDays, ...liveDays.filter((day) => !storedDates.has(day.date))]
  merged.sort((a, b) => a.date.localeCompare(b.date))

  const covered = new Set(merged.map((day) => day.date))
  const gaps: [string, string][] = []
  for (const [gapStart, gapEnd] of base.gaps) {
    // Only recompute gaps that begin after the stored history. Earlier gaps
    // include dates the daily table never had, and shrinking them would hide them.
    if (gapStart > lastStored && dbCalendar.length) {
      const missing = dbCalendar.filter((date) => date >= gapStart && date <= gapEnd && !covered.has(date))
      if (missing.length) gaps.push([missing[0], missing[missing.length - 1]])
      continue
    }
    gaps.push([gapStart, gapEnd])
  }
  const lastDay = merged[merged.length - 1]?.date ?? base.chartEnd
  const latestCalendar = dbCalendar[dbCalendar.length - 1] ?? lastDay
  const trailing = dbCalendar.filter((date) => date > lastDay)
  if (trailing.length) gaps.push([trailing[0], trailing[trailing.length - 1]])
  const chartEnd = latestCalendar > lastDay ? latestCalendar : lastDay

  return {
    ...base,
    end: lastDay,
    chartEnd,
    days: merged,
    themeOrder: extendOrder(base.themeOrder, merged, (day) => day.theme),
    industryOrder: extendOrder(base.industryOrder, merged, (day) => day.industry),
    gaps,
  }
}

function beginLimitUp(): Promise<Payload> {
  const box = limitBox()
  if (box.inflight) return box.inflight
  const run = computeLimitUp()
    .then((payload) => {
      const entry = { at: Date.now(), baseStamp: baseStamp(), payload }
      box.memory = entry
      writeLimitDisk(entry)
      return payload
    })
    .finally(() => {
      if (box.inflight === run) box.inflight = null
    })
  box.inflight = run
  return run
}

export function readDabanLimitUpDaily(): Promise<{ data: Payload; stale: boolean }> {
  const box = limitBox()
  const stamp = baseStamp()
  const memoryFresh = box.memory != null && box.memory.baseStamp === stamp && Date.now() - box.memory.at < LIMIT_FRESH_MS
  if (memoryFresh && box.memory) return Promise.resolve({ data: box.memory.payload, stale: false })
  if (box.inflight) return box.inflight.then((data) => ({ data, stale: false }))
  const disk = readLimitDisk()
  const diskFresh = disk != null && disk.baseStamp === stamp && Date.now() - disk.at < LIMIT_FRESH_MS
  if (diskFresh && disk) {
    box.memory = disk
    return Promise.resolve({ data: disk.payload, stale: false })
  }
  const snap = box.memory?.payload ?? disk?.payload ?? null
  const run = beginLimitUp()
  if (snap) return Promise.resolve({ data: snap, stale: true })
  return run.then((data) => ({ data, stale: false }))
}

export function loadDabanLimitUpDaily(): Promise<Payload> {
  return readDabanLimitUpDaily().then((result) => result.data)
}
