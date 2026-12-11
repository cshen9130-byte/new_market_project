import fs from "node:fs"
import path from "node:path"
import { query, rawQuery } from "@/lib/db"
import { shareClassFromProductName } from "@/lib/server/share-class-product"
import {
  DABAN_THEME_START,
  THEME_TIER_RULE,
  buildDabanFundLines,
  buildDabanWeeklyIndex,
  classifyThemeTiers,
  selectMajorThemes,
  type ClassifiedTheme,
  type DabanFundLine,
  type NavPoint,
  type WeeklyIndexPoint,
} from "@/lib/ma/daban-hot-themes"

export type DabanHotThemesPayload = {
  start: string
  end: string
  fundCount: number
  asOf: string | null
  line: WeeklyIndexPoint[]
  funds: DabanFundLine[]
  themes: ClassifiedTheme[]
  themeNote: string | null
}

type CacheEntry = { at: number; key: string; payload: DabanHotThemesPayload }

type ThemeBox = { memory: CacheEntry | null; inflight: Promise<DabanHotThemesPayload> | null }

const CACHE_MS = 10 * 60 * 1000
let schemaReady = false

function themeBox(): ThemeBox {
  const g = globalThis as typeof globalThis & { __dabanHotThemesCache?: ThemeBox }
  if (!g.__dabanHotThemesCache || !("memory" in g.__dabanHotThemesCache)) {
    g.__dabanHotThemesCache = { memory: null, inflight: null }
  }
  return g.__dabanHotThemesCache
}

function themeCachePath(): string {
  return path.join(process.cwd(), "data", "runtime", "daban-hot-themes.json")
}

function readThemeDisk(): CacheEntry | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(themeCachePath(), "utf8")) as CacheEntry
    if (!parsed?.key?.startsWith(`fund-lines|${THEME_TIER_RULE}|`) || !Array.isArray(parsed.payload?.line)) return null
    return parsed
  } catch {
    return null
  }
}

function writeThemeDisk(entry: CacheEntry) {
  try {
    const file = themeCachePath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(entry))
    fs.renameSync(tmp, file)
  } catch (err) {
    console.warn("[daban-themes] cache write", err instanceof Error ? err.message : err)
  }
}

async function stampKey(): Promise<{ key: string; conceptRows: number }> {
  if (!schemaReady) {
    await rawQuery(`
      CREATE TABLE IF NOT EXISTS derived_concept_index_daily (
        trade_date  DATE NOT NULL,
        board_name  VARCHAR(100) NOT NULL,
        close       NUMERIC(16,4),
        change_pct  NUMERIC(10,4),
        source      VARCHAR(60),
        fetched_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (trade_date, board_name)
      )
    `).catch(() => undefined)
    schemaReady = true
  }
  const stamp = await query<{ nav_max: string | null; concept_max: string | null; concept_rows: number }>(
    `SELECT
       (SELECT max(price_date)::text FROM private_fund_nav WHERE price_date >= DATE '2024-09-01') AS nav_max,
       (SELECT max(trade_date)::text FROM derived_concept_index_daily) AS concept_max,
       (SELECT count(*)::int FROM derived_concept_index_daily) AS concept_rows`,
  ).catch(() => [{ nav_max: null, concept_max: null, concept_rows: 0 }])
  const conceptRows = stamp[0]?.concept_rows ?? 0
  const key = `fund-lines|${THEME_TIER_RULE}|${stamp[0]?.nav_max ?? ""}|${stamp[0]?.concept_max ?? ""}|${conceptRows}`
  return { key, conceptRows }
}

async function refreshThemes(): Promise<DabanHotThemesPayload> {
  const { key, conceptRows } = await stampKey()
  const box = themeBox()
  if (box.memory && box.memory.key === key && Date.now() - box.memory.at < CACHE_MS) return box.memory.payload
  const disk = readThemeDisk()
  if (disk && disk.key === key) {
    const entry = { at: Date.now(), key, payload: disk.payload }
    box.memory = entry
    return disk.payload
  }
  const payload = await computeDabanHotThemes(conceptRows)
  const entry = { at: Date.now(), key, payload }
  box.memory = entry
  writeThemeDisk(entry)
  return payload
}

function beginThemes(): Promise<DabanHotThemesPayload> {
  const box = themeBox()
  if (box.inflight) return box.inflight
  const run = refreshThemes().finally(() => {
    if (box.inflight === run) box.inflight = null
  })
  box.inflight = run
  return run
}

export function readDabanHotThemes(): Promise<{ data: DabanHotThemesPayload; stale: boolean }> {
  const box = themeBox()
  if (box.memory && Date.now() - box.memory.at < CACHE_MS) {
    return Promise.resolve({ data: box.memory.payload, stale: false })
  }
  if (box.inflight) return box.inflight.then((data) => ({ data, stale: false }))
  const disk = readThemeDisk()
  const fresh = disk != null && Date.now() - disk.at < CACHE_MS
  if (fresh && disk) {
    box.memory = disk
    return Promise.resolve({ data: disk.payload, stale: false })
  }
  const run = beginThemes()
  if (disk) return Promise.resolve({ data: disk.payload, stale: true })
  return run.then((data) => ({ data, stale: false }))
}

export function loadDabanHotThemes(): Promise<DabanHotThemesPayload> {
  return readDabanHotThemes().then((result) => result.data)
}

async function computeDabanHotThemes(conceptRows: number): Promise<DabanHotThemesPayload> {
  const funds = await loadDabanFunds()
  const navs = await loadNavs(funds.map((fund) => fund.beian))
  const indexRows = await query<{ trade_date: string; close: number }>(
    `SELECT trade_date::text AS trade_date, close::float8 AS close
     FROM raw_ashare_index_daily
     WHERE ts_code = '000852.SH'
       AND trade_date >= DATE '2024-09-01'
       AND close > 0
     ORDER BY trade_date`,
  )
  const indexClose = new Map<string, number>()
  const tradingDays: string[] = []
  for (const row of indexRows) {
    const date = row.trade_date.slice(0, 10)
    const close = Number(row.close)
    if (!(close > 0)) continue
    tradingDays.push(date)
    indexClose.set(date, close)
  }
  const named = funds.flatMap((fund) => {
    const points = navs.get(fund.beian)
    return points?.length ? [{ name: fund.name.trim() || fund.beian, id: fund.beian, points }] : []
  })
  const series = named.map((fund) => fund.points)
  const line = buildDabanWeeklyIndex({
    start: DABAN_THEME_START,
    tradingDays,
    indexClose,
    funds: series,
  })
  const fundLines = buildDabanFundLines({
    start: DABAN_THEME_START,
    tradingDays,
    funds: named,
  })
  const themes = conceptRows > 0 ? await loadThemes() : { themes: [], names: 0 }
  const end = line[line.length - 1]?.date ?? DABAN_THEME_START
  const themeNote = themes.themes.length
    ? null
    : themes.names > 0
      ? `题材指数还在补齐（已有 ${themes.names} 个）。主线片段要等全市场排名齐了再画，避免只按一部分题材排名。打板和中证1000已经按最新净值重算。`
      : "题材指数日线还没有回到 2024-09，主线片段会在日线补齐后出现。打板和中证1000按最新净值重算。"
  return {
    start: DABAN_THEME_START,
    end,
    fundCount: series.length,
    asOf: end,
    line,
    funds: fundLines,
    themes: themes.themes,
    themeNote,
  }
}

async function loadDabanFunds(): Promise<{ beian: string; name: string }[]> {
  const rows = await query<{ beian: string; fund_name: string | null }>(
    `SELECT DISTINCT ON (upper(register_number))
       upper(register_number) AS beian,
       fund_name
     FROM type6_ops_team_full
     WHERE NULLIF(BTRIM(company_strategy_two), '') = '打板'
       AND NULLIF(BTRIM(register_number), '') IS NOT NULL
     ORDER BY upper(register_number), updated_at DESC NULLS LAST, id DESC`,
  )
  return rows.flatMap((row) => {
    const name = row.fund_name ?? ""
    if (shareClassFromProductName(name)) return []
    return [{ beian: row.beian, name }]
  })
}

async function loadNavs(beians: string[]): Promise<Map<string, NavPoint[]>> {
  const out = new Map<string, NavPoint[]>()
  if (!beians.length) return out
  const rows = await query<{ beian: string; price_date: string; nav: number; pri: number }>(
    `SELECT upper(beian_hao) AS beian, price_date::text AS price_date, cumulative_nav::float8 AS nav, pri
     FROM (
       SELECT beian_hao, price_date, cumulative_nav, 1 AS pri
       FROM private_fund_nav
       WHERE upper(beian_hao) = ANY($1::text[])
         AND price_date >= DATE '2024-09-01'
         AND cumulative_nav IS NOT NULL
         AND cumulative_nav::float8 > 0
       UNION ALL
       SELECT beian_hao, price_date, cumulative_nav, 2 AS pri
       FROM private_fund_nav_group_type6
       WHERE upper(beian_hao) = ANY($1::text[])
         AND price_date >= DATE '2024-09-01'
         AND cumulative_nav IS NOT NULL
         AND cumulative_nav::float8 > 0
     ) n
     ORDER BY beian, price_date, pri`,
    [beians],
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
  return out
}

async function loadThemes(): Promise<{ themes: ClassifiedTheme[]; names: number }> {
  const rows = await query<{ trade_date: string; board_name: string; close: number }>(
    `SELECT trade_date::text AS trade_date, board_name, close::float8 AS close
     FROM derived_concept_index_daily
     WHERE trade_date >= DATE '2024-08-01'
       AND close > 0
     ORDER BY board_name, trade_date`,
  )
  const dates: string[] = []
  const seenDates = new Set<string>()
  const byName = new Map<string, { date: string; close: number }[]>()
  for (const row of rows) {
    const date = row.trade_date.slice(0, 10)
    const close = Number(row.close)
    if (!(close > 0)) continue
    if (!seenDates.has(date)) {
      seenDates.add(date)
      dates.push(date)
    }
    const list = byName.get(row.board_name) ?? []
    list.push({ date, close })
    byName.set(row.board_name, list)
  }
  if (byName.size < 200) return { themes: [], names: byName.size }
  dates.sort()
  return {
    names: byName.size,
    themes: classifyThemeTiers(
      selectMajorThemes({
        dates,
        series: [...byName.entries()].map(([name, closes]) => ({ name, closes })),
      }),
    ),
  }
}
