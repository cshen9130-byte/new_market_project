/**
 * Confirmation charts for 国家队:
 * daily share fingerprints from the observation pool, plus named holder filings.
 */

import { spawn } from "child_process"
import path from "path"
import { fmtIso, n, publicQuery } from "@/lib/db"
import {
  buildEtfSplit,
  buildFingerprintSeries,
  buildStackedSplit,
  type EtfShareRow,
  type FingerprintPoint,
} from "@/lib/ma/national-team-fingerprints"
import {
  NATIONAL_TEAM_FLAGSHIP_ETFS,
  NATIONAL_TEAM_HOLDER_GROUPS,
  classifyNationalTeamHolder,
  isFundHolderReportDate,
  isHuijinHolder,
  isQuarterReportDate,
} from "@/lib/ma/national-team-holders"
import { ensureNationalTeamTables } from "@/lib/server/national-team-flows"

export const NATIONAL_TEAM_HOLDER_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS raw_national_team_etf_holder (
  report_date date NOT NULL,
  ts_code text NOT NULL,
  fund_name text,
  holder_name text NOT NULL,
  holder_group text,
  shares numeric,
  ratio numeric,
  rank integer,
  source text,
  fetched_at timestamptz DEFAULT now(),
  PRIMARY KEY (report_date, ts_code, holder_name)
);
CREATE INDEX IF NOT EXISTS idx_raw_nt_etf_holder_group
  ON raw_national_team_etf_holder (report_date, holder_group);
CREATE TABLE IF NOT EXISTS raw_national_team_stock_holder (
  report_date date NOT NULL,
  ts_code text NOT NULL,
  stock_name text,
  holder_name text NOT NULL,
  holder_group text NOT NULL,
  shares numeric,
  market_cap numeric,
  ratio numeric,
  hold_change text,
  rank integer,
  source text,
  fetched_at timestamptz DEFAULT now(),
  PRIMARY KEY (report_date, ts_code, holder_name)
);
CREATE INDEX IF NOT EXISTS idx_raw_nt_stock_holder_group
  ON raw_national_team_stock_holder (report_date, holder_group);
`

let holderTablesReady = false
let holderFetchStarted = 0

export async function ensureNationalTeamHolderTables(): Promise<void> {
  if (holderTablesReady) return
  await publicQuery(NATIONAL_TEAM_HOLDER_TABLE_SQL)
  holderTablesReady = true
}

function shiftDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  return dt.toISOString().slice(0, 10)
}

async function loadShareRows(start: string, end: string): Promise<EtfShareRow[]> {
  await ensureNationalTeamTables()
  const rows = await publicQuery(
    `SELECT trade_date, ts_code, name, shares, COALESCE(nav, close) AS px
     FROM raw_national_team_etf_daily
     WHERE in_pool
       AND trade_date >= $1::date
       AND trade_date <= $2::date
     ORDER BY ts_code, trade_date`,
    [start, end],
  )
  return rows.rows.map((r) => ({
    date: fmtIso(r.trade_date as string),
    tsCode: String(r.ts_code),
    name: String(r.name || r.ts_code),
    shares: n(r.shares),
    px: n(r.px),
  }))
}

async function loadCsi300(start: string, end: string): Promise<Array<{ date: string; close: number }>> {
  const rows = await publicQuery(
    `SELECT trade_date, close
     FROM raw_ashare_index_daily
     WHERE ts_code = '000300.SH'
       AND trade_date >= $1::date
       AND trade_date <= $2::date
     ORDER BY trade_date`,
    [start, end],
  )
  return rows.rows
    .map((r) => ({ date: fmtIso(r.trade_date as string), close: n(r.close) }))
    .filter((r): r is { date: string; close: number } => r.close != null)
}

async function shareBounds(): Promise<{ min: string | null; max: string | null }> {
  await ensureNationalTeamTables()
  const rows = await publicQuery(
    `SELECT MIN(trade_date) AS min, MAX(trade_date) AS max
     FROM raw_national_team_etf_daily
     WHERE in_pool`,
  )
  const r = rows.rows[0] || {}
  return {
    min: r.min ? fmtIso(r.min as string) : null,
    max: r.max ? fmtIso(r.max as string) : null,
  }
}

export async function getNationalTeamFingerprintPayload(options?: {
  start?: string
  end?: string
  date?: string
}) {
  const bounds = await shareBounds()
  const end = options?.end || bounds.max
  const start = options?.start || (end ? shiftDays(end, -370) : bounds.min)
  if (!start || !end) {
    return {
      bounds,
      series: [] as FingerprintPoint[],
      split_date: null,
      split: [],
      stacked: { dates: [], series: [] },
    }
  }
  const lookback = shiftDays(start, -20)
  const [rows, closes] = await Promise.all([loadShareRows(lookback, end), loadCsi300(lookback, end)])
  const series = buildFingerprintSeries(rows, closes).filter((p) => p.date >= start && p.date <= end)
  const splitDate =
    options?.date && series.some((p) => p.date === options.date)
      ? options.date
      : series.length
        ? series[series.length - 1].date
        : null
  const windowRows = rows.filter((r) => r.date >= lookback && r.date <= end)
  return {
    bounds,
    start,
    end,
    series,
    split_date: splitDate,
    split: splitDate ? buildEtfSplit(windowRows, splitDate) : [],
    stacked: (() => {
      const stacked = buildStackedSplit(windowRows, 8)
      const keep = stacked.dates
        .map((date, i) => ({ date, i }))
        .filter((item) => item.date >= start && item.date <= end)
      return {
        dates: keep.map((item) => item.date),
        series: stacked.series.map((s) => ({
          ...s,
          data: keep.map((item) => s.data[item.i] ?? null),
        })),
      }
    })(),
    note: "份额增加按相邻交易日计算。逆市申购 = 观察池净申赎为正且沪深300当日下跌。同步申购 = 同一指数至少 60% 的 ETF 份额增加。",
  }
}

type HolderCountRow = { etf: string | number; stock: string | number }

async function holderCounts(): Promise<{ etf: number; stock: number }> {
  await ensureNationalTeamHolderTables()
  const rows = await publicQuery(
    `SELECT
       (SELECT COUNT(*) FROM raw_national_team_etf_holder) AS etf,
       (SELECT COUNT(*) FROM raw_national_team_stock_holder) AS stock`,
  )
  const row = (rows.rows[0] || {}) as HolderCountRow
  return { etf: Number(row.etf ?? 0), stock: Number(row.stock ?? 0) }
}

export function spawnNationalTeamHolderRefresh(args: string[] = ["--incremental"]): void {
  const now = Date.now()
  if (now - holderFetchStarted < 10 * 60 * 1000) return
  holderFetchStarted = now
  const script = path.join(process.cwd(), "scripts", "ma", "fetch_national_team_holders.py")
  const child = spawn("python", [script, ...args], {
    cwd: process.cwd(),
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  })
  child.unref()
}

function yiShares(v: number | null): number | null {
  if (v == null) return null
  return v / 1e8
}

export async function getNationalTeamHolderPayload(options?: { fund?: string }) {
  await ensureNationalTeamTables()
  await ensureNationalTeamHolderTables()
  const counts = await holderCounts()
  if (counts.etf === 0 || counts.stock === 0) {
    spawnNationalTeamHolderRefresh(counts.etf === 0 && counts.stock === 0 ? [] : ["--incremental"])
  }

  const fund = options?.fund || NATIONAL_TEAM_FLAGSHIP_ETFS[0].tsCode

  const etfRows = (
    await publicQuery(
      `SELECT report_date, ts_code, fund_name, holder_name, holder_group, shares, ratio, rank
       FROM raw_national_team_etf_holder
       ORDER BY report_date, ts_code, rank`,
    )
  ).rows

  const stockRows = (
    await publicQuery(
      `SELECT report_date, ts_code, stock_name, holder_name, holder_group,
              shares, market_cap, ratio, hold_change, rank
       FROM raw_national_team_stock_holder
       ORDER BY report_date, holder_group, market_cap DESC NULLS LAST`,
    )
  ).rows

  const etfReports = [...new Set(etfRows.map((r) => fmtIso(r.report_date as string)))]
    .filter(isFundHolderReportDate)
    .sort()
  const stockReports = [...new Set(stockRows.map((r) => fmtIso(r.report_date as string)))]
    .filter(isQuarterReportDate)
    .sort()

  const etfSeriesMap = new Map<string, { huijin: number; huijin_am: number; funds: Set<string> }>()
  for (const row of etfRows) {
    if (!isHuijinHolder(String(row.holder_name))) continue
    const date = fmtIso(row.report_date as string)
    if (!isFundHolderReportDate(date)) continue
    const rec = etfSeriesMap.get(date) ?? { huijin: 0, huijin_am: 0, funds: new Set<string>() }
    const shares = n(row.shares) ?? 0
    const group = classifyNationalTeamHolder(String(row.holder_name))?.id
    if (group === "huijin") rec.huijin += shares
    if (group === "huijin_am") rec.huijin_am += shares
    rec.funds.add(String(row.ts_code))
    etfSeriesMap.set(date, rec)
  }
  const etfSeries = [...etfSeriesMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, rec]) => ({
      date,
      huijin: yiShares(rec.huijin),
      huijin_am: yiShares(rec.huijin_am),
      total: yiShares(rec.huijin + rec.huijin_am),
      funds: rec.funds.size,
    }))

  const latestEtfDate = etfReports.at(-1) ?? null
  const latestEtf = latestEtfDate
    ? NATIONAL_TEAM_FLAGSHIP_ETFS.map((item) => {
        const rows = etfRows.filter(
          (r) => fmtIso(r.report_date as string) === latestEtfDate && String(r.ts_code) === item.tsCode,
        )
        const huijin = rows.find((r) => classifyNationalTeamHolder(String(r.holder_name))?.id === "huijin")
        const huijinAm = rows.find((r) => classifyNationalTeamHolder(String(r.holder_name))?.id === "huijin_am")
        const ratio =
          (n(huijin?.ratio) ?? 0) + (n(huijinAm?.ratio) ?? 0) || null
        return {
          ts_code: item.tsCode,
          name: String(rows[0]?.fund_name || item.name),
          report_date: latestEtfDate,
          huijin_shares: yiShares(n(huijin?.shares)),
          huijin_am_shares: yiShares(n(huijinAm?.shares)),
          huijin_ratio: n(huijin?.ratio),
          huijin_am_ratio: n(huijinAm?.ratio),
          combined_ratio: ratio,
          present: Boolean(huijin || huijinAm),
        }
      })
    : []

  const stockSeriesMap = new Map<string, Record<string, { cap: number; names: number }>>()
  for (const row of stockRows) {
    const date = fmtIso(row.report_date as string)
    if (!isQuarterReportDate(date)) continue
    const group = String(row.holder_group)
    const rec = stockSeriesMap.get(date) ?? {}
    const bucket = rec[group] ?? { cap: 0, names: 0 }
    bucket.cap += n(row.market_cap) ?? 0
    bucket.names += 1
    rec[group] = bucket
    stockSeriesMap.set(date, rec)
  }
  const stockSeries = [...stockSeriesMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, rec]) => {
      const point: Record<string, string | number | null> = { date }
      for (const group of NATIONAL_TEAM_HOLDER_GROUPS) {
        point[`${group.id}_cap`] = rec[group.id] ? rec[group.id].cap / 1e8 : null
        point[`${group.id}_n`] = rec[group.id]?.names ?? 0
      }
      return point
    })

  const latestStockDate = stockReports.at(-1) ?? null
  const latestStocks = latestStockDate
    ? stockRows
        .filter((r) => fmtIso(r.report_date as string) === latestStockDate)
        .sort((a, b) => (n(b.market_cap) ?? 0) - (n(a.market_cap) ?? 0))
        .slice(0, 40)
        .map((r) => ({
          report_date: latestStockDate,
          ts_code: String(r.ts_code),
          name: String(r.stock_name || r.ts_code),
          holder_group: String(r.holder_group),
          shares: n(r.shares),
          market_cap: n(r.market_cap) != null ? (n(r.market_cap) as number) / 1e8 : null,
          ratio: n(r.ratio),
          hold_change: r.hold_change ? String(r.hold_change) : null,
        }))
    : []

  const fundHolders = etfRows
    .filter((r) => String(r.ts_code) === fund && isHuijinHolder(String(r.holder_name)))
    .map((r) => ({
      date: fmtIso(r.report_date as string),
      holder_name: String(r.holder_name),
      group: classifyNationalTeamHolder(String(r.holder_name))?.id ?? null,
      shares: yiShares(n(r.shares)),
      ratio: n(r.ratio),
    }))

  const disclosedByDate = new Map<string, number>()
  for (const row of fundHolders) {
    disclosedByDate.set(row.date, (disclosedByDate.get(row.date) ?? 0) + (row.shares ?? 0))
  }

  const daily = (
    await publicQuery(
      `SELECT trade_date, shares, name
       FROM raw_national_team_etf_daily
       WHERE ts_code = $1 AND shares IS NOT NULL
       ORDER BY trade_date`,
      [fund],
    )
  ).rows.map((r) => ({
    date: fmtIso(r.trade_date as string),
    shares: yiShares(n(r.shares)),
    name: String(r.name || fund),
  }))

  const poolDaily = (
    await publicQuery(
      `SELECT trade_date, SUM(shares) AS shares
       FROM raw_national_team_etf_daily
       WHERE in_pool AND shares IS NOT NULL
       GROUP BY trade_date
       ORDER BY trade_date`,
    )
  ).rows.map((r) => ({
    date: fmtIso(r.trade_date as string),
    shares: yiShares(n(r.shares)),
  }))

  const poolDisclosed = etfSeries.map((p) => ({ date: p.date, shares: p.total }))

  return {
    pending: counts.etf === 0 || counts.stock === 0,
    counts,
    groups: NATIONAL_TEAM_HOLDER_GROUPS.map((g) => ({ id: g.id, label: g.label })),
    flagships: NATIONAL_TEAM_FLAGSHIP_ETFS,
    fund,
    etf: {
      reports: etfReports,
      series: etfSeries,
      latest: latestEtf,
      latest_date: latestEtfDate,
    },
    stocks: {
      reports: stockReports,
      series: stockSeries,
      latest: latestStocks,
      latest_date: latestStockDate,
    },
    overlay: {
      fund,
      fund_name: daily.at(-1)?.name ?? fund,
      daily,
      disclosed: [...disclosedByDate.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, shares]) => ({ date, shares })),
      pool_daily: poolDaily,
      pool_disclosed: poolDisclosed,
    },
    note: "ETF 前十大持有人只在中报和年报披露。股票持仓来自十大流通股东。披露确认的是报告期末持仓，不是当日买卖。",
  }
}
