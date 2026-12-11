import fs from "node:fs"
import path from "node:path"
import { buildClimaxBands, mainlineFamilies, rallyCounts, type MainlineBand, type MainlineSeal, type ThemeRankDay } from "@/lib/ma/daban-fund-mainline"
import { parseStrategyLevel3 } from "@/lib/ma/strategy-level3"
import { query } from "@/lib/db"
import { shareClassFromProductName } from "@/lib/server/share-class-product"

const HISTORY_FROM = "2024-01-01"
const BAND_RULE = "v19"
const BAND_FRESH_MS = 6 * 60 * 60 * 1000
const PALETTE = [
  "#3d5a80", "#c45c26", "#2f7d4a", "#8b3a62", "#1f6f8b",
  "#b08900", "#5c4d7a", "#9a3412", "#0f766e", "#9f1239",
  "#365314", "#1e3a8a", "#7c2d12", "#155e75", "#6b21a8",
]

export type FundMainlinePoint = { date: string; level: number }

export type FundMainlineFund = {
  beian: string
  name: string
  start: string
  end: string
  change: number
  points: FundMainlinePoint[]
}

export type DabanFundMainlinePayload = {
  l1: string
  l2: string
  l3: string
  from: string
  to: string
  themes: { name: string; color: string }[]
  bands: (MainlineBand & { color: string })[]
  funds: FundMainlineFund[]
  missing: string[]
}

type BandFile = { at: number; stamp: string; bands: MainlineBand[] }
type Box = { memory: BandFile | null; inflight: Promise<MainlineBand[]> | null; concepts: Record<string, string[]> | null }

function box(): Box {
  const g = globalThis as typeof globalThis & { __dabanFundMainline?: Box }
  if (!g.__dabanFundMainline) g.__dabanFundMainline = { memory: null, inflight: null, concepts: null }
  return g.__dabanFundMainline
}

function cachePath(): string {
  return path.join(process.cwd(), "data", "runtime", "daban-fund-mainline.json")
}

function readDisk(): BandFile | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath(), "utf8")) as BandFile
    if (!parsed?.stamp || !Array.isArray(parsed.bands)) return null
    return parsed
  } catch {
    return null
  }
}

function writeDisk(entry: BandFile) {
  try {
    const file = cachePath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(entry))
    fs.renameSync(tmp, file)
  } catch (err) {
    console.warn("[daban-fund-mainline] cache write", err instanceof Error ? err.message : err)
  }
}

function conceptMap(): Record<string, string[]> {
  const slot = box()
  if (slot.concepts) return slot.concepts
  const file = path.join(process.cwd(), "data", "daban_limit_up_concepts.json")
  slot.concepts = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, string[]>
  return slot.concepts
}

async function tradeStamp(): Promise<string> {
  const rows = await query<{ trade_date: string | null }>(
    `SELECT max(trade_date)::text AS trade_date
     FROM raw_ashare_daily
     WHERE trade_date >= $1::date`,
    [HISTORY_FROM],
  )
  return `${BAND_RULE}|${rows[0]?.trade_date?.slice(0, 10) ?? ""}`
}

async function loadSeals(): Promise<{ dates: string[]; seals: MainlineSeal[] }> {
  const started = Date.now()
  const rows = await query<{ trade_date: string; ts_code: string; name: string | null; close: number; ratio_bp: number | null }>(
    `WITH px AS (
       SELECT r.trade_date::text AS trade_date,
              r.ts_code,
              d.name,
              r.close::float8 AS close,
              r.high::float8 AS high,
              LAG(r.close::float8) OVER (PARTITION BY r.ts_code ORDER BY r.trade_date) AS prev
       FROM raw_ashare_daily r
       LEFT JOIN dim_ashare_stock d ON d.ts_code = r.ts_code
       WHERE r.trade_date >= $1::date
         AND r.close > 0
     ),
     daily AS (
       SELECT trade_date, ts_code, name, close,
              CASE
                WHEN NOT (prev > 0 AND high > 0 AND close >= high * 0.998) THEN NULL
                WHEN COALESCE(name, '') LIKE '%ST%'
                  AND abs(close - round((prev * 1.05)::numeric, 2)::float8) <= 0.011 THEN 5
                WHEN split_part(ts_code, '.', 1) ~ '^(300|301|688|689)'
                  AND abs(close - round((prev * 1.20)::numeric, 2)::float8) <= 0.011 THEN 20
                WHEN split_part(ts_code, '.', 1) ~ '^(8|43|83|87|92)'
                  AND abs(close - round((prev * 1.30)::numeric, 2)::float8) <= 0.011 THEN 30
                WHEN COALESCE(name, '') NOT LIKE '%ST%'
                  AND split_part(ts_code, '.', 1) !~ '^(300|301|688|689|8|43|83|87|92)'
                  AND abs(close - round((prev * 1.10)::numeric, 2)::float8) <= 0.011 THEN 10
                WHEN COALESCE(name, '') NOT LIKE '%ST%'
                  AND split_part(ts_code, '.', 1) !~ '^(300|301|688|689|8|43|83|87|92)'
                  AND abs(close - round((prev * 1.05)::numeric, 2)::float8) <= 0.011 THEN 5
                ELSE NULL
              END AS ratio_bp
       FROM px
     )
     SELECT trade_date, ts_code, name, close, ratio_bp
     FROM (
       SELECT trade_date, ts_code, name, close, ratio_bp,
              SUM(CASE WHEN ratio_bp IS NOT NULL THEN 1 ELSE 0 END) OVER (PARTITION BY ts_code) AS nlim
       FROM daily
     ) s
     WHERE nlim > 0
     ORDER BY ts_code, trade_date`,
    [HISTORY_FROM],
  )
  const concepts = conceptMap()
  const grouped = new Map<string, { name: string; themes: string[]; days: { date: string; close: number; ratio: number | null }[] }>()
  for (const row of rows) {
    const themes = concepts[row.ts_code] ?? []
    if (!themes.length) continue
    const stock = grouped.get(row.ts_code) ?? {
      name: (row.name ?? row.ts_code).trim() || row.ts_code,
      themes,
      days: [],
    }
    const ratio = row.ratio_bp == null ? null : Number(row.ratio_bp)
    stock.days.push({
      date: row.trade_date.slice(0, 10),
      close: Number(row.close),
      ratio: Number.isFinite(ratio) ? ratio : null,
    })
    grouped.set(row.ts_code, stock)
  }
  const dates: string[] = []
  const seenDates = new Set<string>()
  const seals: MainlineSeal[] = []
  for (const [code, stock] of grouped) {
    const votes = new Map<number, number>()
    for (const day of stock.days) {
      if (day.ratio == null) continue
      votes.set(day.ratio, (votes.get(day.ratio) ?? 0) + 1)
    }
    let step = 0
    let votesForStep = -1
    for (const [ratio, count] of votes) {
      if (count > votesForStep || (count === votesForStep && ratio < step)) {
        step = ratio
        votesForStep = count
      }
    }
    const days = stock.days.map((day) => ({ date: day.date, close: day.close, limited: day.ratio === step }))
    for (const [date, streak] of rallyCounts(days)) {
      if (!seenDates.has(date)) {
        seenDates.add(date)
        dates.push(date)
      }
      seals.push({ date, code, name: stock.name, streak, themes: stock.themes })
    }
  }
  dates.sort()
  seals.sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code))
  console.info(`[daban-fund-mainline] seals ${seals.length} from ${rows.length} rows in ${Date.now() - started}ms`)
  return { dates, seals }
}

function loadThemeDays(): ThemeRankDay[] {
  const file = path.join(process.cwd(), "data", "daban_daily_limit_up.json")
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
    days?: {
      date?: string
      theme?: string[] | string
      theme2?: string[] | string
      theme3?: string[] | string
      themeCount?: number
      theme2Count?: number
      theme3Count?: number
    }[]
  }
  const days: ThemeRankDay[] = []
  for (const day of parsed.days ?? []) {
    const date = String(day.date ?? "").slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    const best = new Map<string, number>()
    const order: string[] = []
    const slots: [string[] | string | undefined, number | undefined][] = [
      [day.theme, day.themeCount],
      [day.theme2, day.theme2Count],
      [day.theme3, day.theme3Count],
    ]
    for (const [raw, countRaw] of slots) {
      const names = Array.isArray(raw) ? raw : raw ? [raw] : []
      const count = Number(countRaw) || 0
      if (count <= 0) continue
      for (const name of names) {
        for (const label of mainlineFamilies([String(name)])) {
          if (!best.has(label)) order.push(label)
          best.set(label, Math.max(best.get(label) ?? 0, count))
        }
      }
    }
    const themes = order.map((name) => ({ name, count: best.get(name) ?? 0 }))
    if (themes.length) days.push({ date, themes })
  }
  return days
}

async function computeBands(): Promise<{ stamp: string; bands: MainlineBand[] }> {
  const stamp = await tradeStamp()
  const [{ seals }, themeDays] = await Promise.all([loadSeals(), Promise.resolve(loadThemeDays())])
  const bands = buildClimaxBands(themeDays, seals)
  return { stamp, bands }
}

function beginBands(stamp: string): Promise<MainlineBand[]> {
  const slot = box()
  if (slot.inflight) return slot.inflight
  const run = computeBands()
    .then(({ stamp: nextStamp, bands }) => {
      const entry = { at: Date.now(), stamp: nextStamp || stamp, bands }
      slot.memory = entry
      writeDisk(entry)
      return bands
    })
    .finally(() => {
      if (slot.inflight === run) slot.inflight = null
    })
  slot.inflight = run
  return run
}

async function readyBands(): Promise<{ bands: MainlineBand[]; stale: boolean }> {
  const slot = box()
  const stamp = await tradeStamp()
  const memoryFresh = slot.memory != null && slot.memory.stamp === stamp && Date.now() - slot.memory.at < BAND_FRESH_MS
  if (memoryFresh && slot.memory) return { bands: slot.memory.bands, stale: false }
  if (slot.inflight) {
    const bands = await slot.inflight
    return { bands, stale: false }
  }
  const disk = readDisk()
  if (disk && disk.stamp === stamp) {
    slot.memory = { ...disk, at: Date.now() }
    return { bands: disk.bands, stale: false }
  }
  if (disk) {
    void beginBands(stamp)
    return { bands: disk.bands, stale: true }
  }
  const bands = await beginBands(stamp)
  return { bands, stale: false }
}

function paint(bands: MainlineBand[]): DabanFundMainlinePayload["bands"] {
  const names = [...new Set(bands.map((band) => band.name))].sort((a, b) => a.localeCompare(b, "zh"))
  const color = new Map(names.map((name, index) => [name, PALETTE[index % PALETTE.length] ?? "#3d5a80"]))
  return bands.map((band) => ({ ...band, color: color.get(band.name) ?? "#3d5a80" }))
}

async function loadFunds(l1: string, l2: string, l3: string): Promise<{ beian: string; name: string }[]> {
  const rows = await query<{ beian: string; fund_name: string | null; l3: string | null }>(
    `SELECT DISTINCT ON (upper(register_number))
       upper(register_number) AS beian,
       fund_name,
       company_strategy_three AS l3
     FROM type6_ops_team_full
     WHERE NULLIF(BTRIM(company_strategy_one), '') = $1
       AND NULLIF(BTRIM(company_strategy_two), '') = $2
       AND NULLIF(BTRIM(register_number), '') IS NOT NULL
     ORDER BY upper(register_number), updated_at DESC NULLS LAST, id DESC`,
    [l1, l2],
  )
  return rows.flatMap((row) => {
    const name = (row.fund_name ?? "").trim()
    if (!name || shareClassFromProductName(name)) return []
    if (!parseStrategyLevel3(row.l3 ?? "").includes(l3)) return []
    return [{ beian: row.beian, name }]
  })
}

async function loadNavs(beians: string[]): Promise<Map<string, { date: string; nav: number }[]>> {
  const out = new Map<string, { date: string; nav: number }[]>()
  if (!beians.length) return out
  const rows = await query<{ beian: string; price_date: string; nav: number }>(
    `SELECT beian, price_date, nav
     FROM (
       SELECT upper(beian_hao) AS beian, price_date::text AS price_date, cumulative_nav::float8 AS nav, 1 AS pri
       FROM private_fund_nav
       WHERE upper(beian_hao) = ANY($1::text[])
         AND price_date >= $2::date
         AND cumulative_nav IS NOT NULL
         AND cumulative_nav::float8 > 0
       UNION ALL
       SELECT upper(beian_hao), price_date::text, cumulative_nav::float8, 2
       FROM private_fund_nav_group_type6
       WHERE upper(beian_hao) = ANY($1::text[])
         AND price_date >= $2::date
         AND cumulative_nav IS NOT NULL
         AND cumulative_nav::float8 > 0
     ) n
     ORDER BY beian, price_date, pri`,
    [beians, HISTORY_FROM],
  )
  const seen = new Set<string>()
  for (const row of rows) {
    const date = row.price_date.slice(0, 10)
    const token = `${row.beian}|${date}`
    if (seen.has(token)) continue
    seen.add(token)
    const nav = Number(row.nav)
    if (!(nav > 0)) continue
    const list = out.get(row.beian) ?? []
    list.push({ date, nav })
    out.set(row.beian, list)
  }
  for (const list of out.values()) list.sort((a, b) => a.date.localeCompare(b.date))
  return out
}

async function loadCachedNavs(beians: string[]): Promise<Map<string, { date: string; nav: number }[]>> {
  const out = new Map<string, { date: string; nav: number }[]>()
  if (!beians.length) return out
  try {
    const rows = await query<{ beian: string; price_date: string; nav: number }>(
      `SELECT upper(c.beian_hao) AS beian,
              left(elem->>'price_date', 10) AS price_date,
              COALESCE(NULLIF(elem->>'cumulative_nav', '')::float8, NULLIF(elem->>'nav', '')::float8) AS nav
       FROM ops_private_fund_detail_nav_cache c
       CROSS JOIN LATERAL jsonb_array_elements(c.nav_series) elem
       WHERE upper(c.beian_hao) = ANY($1::text[])
         AND left(elem->>'price_date', 10) >= $2
         AND COALESCE(NULLIF(elem->>'cumulative_nav', '')::float8, NULLIF(elem->>'nav', '')::float8) > 0`,
      [beians, HISTORY_FROM],
    )
    const seen = new Set<string>()
    for (const row of rows) {
      const date = row.price_date.slice(0, 10)
      const token = `${row.beian}|${date}`
      if (seen.has(token)) continue
      seen.add(token)
      const nav = Number(row.nav)
      if (!(nav > 0)) continue
      const list = out.get(row.beian) ?? []
      list.push({ date, nav })
      out.set(row.beian, list)
    }
    for (const list of out.values()) list.sort((a, b) => a.date.localeCompare(b.date))
  } catch (err) {
    console.warn("[daban-fund-mainline] detail nav", err instanceof Error ? err.message : err)
  }
  return out
}

function tulipRank(name: string): number {
  if (name.includes("特夫郁金香全量化")) return 0
  if (name.includes("特夫郁金香")) return 1
  return 2
}

export async function readDabanFundMainline(l1: string, l2: string, l3: string): Promise<{ data: DabanFundMainlinePayload; stale: boolean }> {
  const [{ bands, stale }, funds] = await Promise.all([readyBands(), loadFunds(l1, l2, l3)])
  const navs = await loadNavs(funds.map((fund) => fund.beian))
  const thin = funds.filter((fund) => (navs.get(fund.beian)?.length ?? 0) < 2).map((fund) => fund.beian)
  const cached = await loadCachedNavs(thin)
  for (const [beian, points] of cached) {
    if ((navs.get(beian)?.length ?? 0) >= 2) continue
    navs.set(beian, points)
  }
  const painted = paint(bands)
  const series: FundMainlineFund[] = []
  const missing: string[] = []
  for (const fund of funds.sort((a, b) => a.name.localeCompare(b.name, "zh"))) {
    const points = navs.get(fund.beian) ?? []
    const first = points[0]
    const last = points[points.length - 1]
    if (!first || !last || points.length < 2) {
      missing.push(fund.name)
      continue
    }
    series.push({
      beian: fund.beian,
      name: fund.name,
      start: first.date,
      end: last.date,
      change: last.nav / first.nav - 1,
      points: points.map((point) => ({ date: point.date, level: point.nav / first.nav })),
    })
  }
  series.sort((a, b) => {
    const rank = tulipRank(a.name) - tulipRank(b.name)
    if (rank !== 0) return rank
    if (tulipRank(a.name) < 2) {
      const byStart = a.start.localeCompare(b.start)
      if (byStart !== 0) return byStart
      const byEnd = b.end.localeCompare(a.end)
      if (byEnd !== 0) return byEnd
    }
    return a.name.localeCompare(b.name, "zh")
  })
  const themeNames = [...new Set(painted.map((band) => band.name))].sort((a, b) => a.localeCompare(b, "zh"))
  return {
    stale,
    data: {
      l1,
      l2,
      l3,
      from: HISTORY_FROM,
      to: bands.length ? bands.reduce((max, band) => (band.end > max ? band.end : max), bands[0]?.end ?? "") : "",
      themes: themeNames.map((name) => ({ name, color: painted.find((band) => band.name === name)?.color ?? "#3d5a80" })),
      bands: painted,
      funds: series,
      missing,
    },
  }
}
