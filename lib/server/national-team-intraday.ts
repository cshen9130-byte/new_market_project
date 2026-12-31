/**
 * Fetch 宽基 ETF minutes and large-order flow, then run 国家队-style
 * intraday detection. Minute fund-flow from East Money is today-only, so
 * each session's large-order series is archived after the first successful pull.
 */

import { publicQuery } from "@/lib/db"
import {
  NATIONAL_TEAM_INTRADAY_WATCHLIST,
  buildNationalTeamIntradaySession,
  mergeFlowIntoBars,
  type IntradayEtfSession,
  type IntradayIndexBar,
  type IntradayMinuteBar,
  type NationalTeamIntradaySession,
} from "@/lib/ma/national-team-intraday"
import { curlJson } from "@/lib/server/quote-http"

const EM_REFERER = "https://quote.eastmoney.com/"
const SINA_REFERER = "https://finance.sina.com.cn/"
const CACHE_MS_LIVE = 20_000
const CACHE_MS_IDLE = 5 * 60_000
const FETCH = { timeoutSec: 12, attempts: 2 }

export type NationalTeamIntradayPayload = {
  dates: string[]
  date: string | null
  asOfTime: string | null
  watchlist: Array<{ tsCode: string; name: string; group: string }>
  session: NationalTeamIntradaySession | null
  flowSource: "live" | "archive" | "none"
  note: string
  error?: string
}

type TrendDay = {
  date: string
  prevClose: number | null
  bars: IntradayMinuteBar[]
}

type FlowPoint = { largeNet: number; mainNet: number }
type FlowArchive = Record<string, Record<string, FlowPoint>>

type CacheEntry = { at: number; payload: NationalTeamIntradayPayload }
const cache = new Map<string, CacheEntry>()

let tableReady = false

async function ensureTable(): Promise<void> {
  if (tableReady) return
  await publicQuery(`
    CREATE TABLE IF NOT EXISTS derived_national_team_intraday_flow (
      trade_date date PRIMARY KEY,
      flows jsonb NOT NULL,
      updated_at timestamptz DEFAULT now()
    )
  `)
  tableReady = true
}

function shanghaiNow(): { date: string; hhmm: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date())
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ""
  const date = `${get("year")}-${get("month")}-${get("day")}`
  const hhmm = `${get("hour")}:${get("minute")}`
  return { date, hhmm, minutes: Number(get("hour")) * 60 + Number(get("minute")) }
}

function inLiveSession(now = shanghaiNow()): boolean {
  return (now.minutes >= 9 * 60 + 15 && now.minutes <= 11 * 60 + 35) ||
    (now.minutes >= 12 * 60 + 55 && now.minutes <= 15 * 60 + 10)
}

function secid(tsCode: string): string {
  const [code, mkt] = tsCode.split(".")
  return `${mkt === "SH" ? "1" : "0"}.${code}`
}

function sinaSymbol(tsCode: string): string {
  const [code, mkt] = tsCode.split(".")
  return `${mkt === "SH" ? "sh" : "sz"}${code}`
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let cursor = 0
  async function worker() {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      out[index] = await fn(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return out
}

function parseTrends(json: unknown): TrendDay[] {
  const data = (json as { data?: { preClose?: number; trends?: unknown } | null } | null)?.data
  if (!data || !Array.isArray(data.trends)) return []
  const livePrev = Number(data.preClose)
  const byDate = new Map<string, IntradayMinuteBar[]>()
  for (const row of data.trends) {
    const parts = String(row).split(",")
    if (parts.length < 7) continue
    const stamp = parts[0] ?? ""
    const space = stamp.indexOf(" ")
    if (space < 0) continue
    const date = stamp.slice(0, space)
    const time = stamp.slice(space + 1, space + 6)
    const close = Number(parts[2])
    const volume = Number(parts[5])
    const amount = Number(parts[6])
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) continue
    if (!Number.isFinite(close) || close <= 0) continue
    const list = byDate.get(date) ?? []
    list.push({
      time,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
      amount: Number.isFinite(amount) ? amount : 0,
      largeNet: null,
      mainNet: null,
    })
    byDate.set(date, list)
  }
  const dates = [...byDate.keys()].sort()
  const today = shanghaiNow().date
  return dates.map((date, idx) => {
    const bars = byDate.get(date) ?? []
    let prevClose: number | null = idx > 0 ? byDate.get(dates[idx - 1]!)?.at(-1)?.close ?? null : null
    // East Money preClose is yesterday's close, so it only belongs on today's session.
    if (date === today && Number.isFinite(livePrev) && livePrev > 0) prevClose = livePrev
    return { date, prevClose, bars }
  })
}

function dayBarCount(etfDays: Array<{ days: TrendDay[] }>, date: string): number {
  let max = 0
  for (const row of etfDays) {
    const n = row.days.find((d) => d.date === date)?.bars.length ?? 0
    if (n > max) max = n
  }
  return max
}

function pickDefaultDate(dates: string[], etfDays: Array<{ days: TrendDay[] }>): string | null {
  if (!dates.length) return null
  const today = shanghaiNow().date
  const todayCount = dates.includes(today) ? dayBarCount(etfDays, today) : 0
  if (todayCount >= 15) return today
  for (let i = dates.length - 1; i >= 0; i -= 1) {
    const date = dates[i]!
    if (dayBarCount(etfDays, date) >= 60) return date
  }
  return dates.at(-1) ?? null
}

function parseSinaMinutes(json: unknown): TrendDay[] {
  if (!Array.isArray(json)) return []
  const byDate = new Map<string, IntradayMinuteBar[]>()
  for (const row of json as Array<{ day?: string; close?: string; volume?: string; amount?: string }>) {
    const day = String(row.day ?? "")
    const date = day.slice(0, 10)
    const time = day.slice(11, 16)
    const close = Number(row.close)
    const volume = Number(row.volume)
    const amount = Number(row.amount)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time) || !Number.isFinite(close)) continue
    const list = byDate.get(date) ?? []
    list.push({
      time,
      close,
      volume: Number.isFinite(volume) ? volume : 0,
      amount: Number.isFinite(amount) ? amount : 0,
      largeNet: null,
      mainNet: null,
    })
    byDate.set(date, list)
  }
  const dates = [...byDate.keys()].sort()
  return dates.map((date, idx) => ({
    date,
    prevClose: idx > 0 ? byDate.get(dates[idx - 1]!)?.at(-1)?.close ?? null : null,
    bars: byDate.get(date) ?? [],
  }))
}

async function fetchTrends(tsCode: string): Promise<TrendDay[]> {
  const url =
    "https://push2his.eastmoney.com/api/qt/stock/trends2/get" +
    "?fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13" +
    "&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&ndays=5&secid=" +
    encodeURIComponent(secid(tsCode))
  try {
    const parsed = parseTrends(await curlJson(url, EM_REFERER, FETCH))
    if (parsed.length) return parsed
  } catch {
    // fall through to Sina
  }
  try {
    const sinaUrl =
      `https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData` +
      `?symbol=${sinaSymbol(tsCode)}&scale=1&ma=no&datalen=1200`
    return parseSinaMinutes(await curlJson(sinaUrl, SINA_REFERER, FETCH))
  } catch {
    return []
  }
}

async function fetchIndexTrends(): Promise<TrendDay[]> {
  const url =
    "https://push2his.eastmoney.com/api/qt/stock/trends2/get" +
    "?fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13" +
    "&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&ndays=5&secid=1.000300"
  try {
    const parsed = parseTrends(await curlJson(url, EM_REFERER, FETCH))
    if (parsed.length) return parsed
  } catch {
    // ignore
  }
  return []
}

function parseFlow(json: unknown): { date: string | null; points: Map<string, FlowPoint> } {
  const data = (json as { data?: { klines?: unknown } | null } | null)?.data
  const points = new Map<string, FlowPoint>()
  let date: string | null = null
  if (!data || !Array.isArray(data.klines)) return { date, points }
  for (const row of data.klines) {
    const parts = String(row).split(",")
    if (parts.length < 6) continue
    const stamp = parts[0] ?? ""
    const space = stamp.indexOf(" ")
    if (space < 0) continue
    date = stamp.slice(0, space)
    const time = stamp.slice(space + 1, space + 6)
    const mainNet = Number(parts[1])
    const large = Number(parts[4])
    const superLarge = Number(parts[5])
    if (!/^\d{2}:\d{2}$/.test(time)) continue
    const largeNet = (Number.isFinite(large) ? large : 0) + (Number.isFinite(superLarge) ? superLarge : 0)
    points.set(time, {
      largeNet,
      mainNet: Number.isFinite(mainNet) ? mainNet : largeNet,
    })
  }
  return { date, points }
}

async function fetchLiveFlow(tsCode: string): Promise<{ date: string | null; points: Map<string, FlowPoint> }> {
  const url =
    "https://push2.eastmoney.com/api/qt/stock/fflow/kline/get" +
    "?lmt=0&klt=1&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56&secid=" +
    encodeURIComponent(secid(tsCode))
  try {
    return parseFlow(await curlJson(url, EM_REFERER, FETCH))
  } catch {
    return { date: null, points: new Map() }
  }
}

async function readArchive(date: string): Promise<FlowArchive | null> {
  try {
    await ensureTable()
    const rows = await publicQuery(
      `SELECT flows FROM derived_national_team_intraday_flow WHERE trade_date = $1::date`,
      [date],
    )
    const raw = (rows.rows[0] as { flows?: FlowArchive | string } | undefined)?.flows
    if (!raw) return null
    return typeof raw === "string" ? (JSON.parse(raw) as FlowArchive) : raw
  } catch {
    return null
  }
}

async function writeArchive(date: string, flows: FlowArchive): Promise<void> {
  try {
    await ensureTable()
    await publicQuery(
      `INSERT INTO derived_national_team_intraday_flow (trade_date, flows, updated_at)
       VALUES ($1::date, $2::jsonb, now())
       ON CONFLICT (trade_date) DO UPDATE SET flows = EXCLUDED.flows, updated_at = now()`,
      [date, JSON.stringify(flows)],
    )
  } catch (err) {
    console.warn("[national-team-intraday] archive failed", err instanceof Error ? err.message : err)
  }
}

function archiveToMap(archive: FlowArchive | null, tsCode: string): Map<string, FlowPoint> {
  const out = new Map<string, FlowPoint>()
  const row = archive?.[tsCode]
  if (!row) return out
  for (const [time, point] of Object.entries(row)) {
    if (!point || !Number.isFinite(point.largeNet)) continue
    out.set(time, { largeNet: point.largeNet, mainNet: point.mainNet ?? point.largeNet })
  }
  return out
}

function noteFor(flowSource: NationalTeamIntradayPayload["flowSource"], date: string | null): string {
  if (flowSource === "live") {
    return `${date ?? ""} 分钟线来自宽基ETF成交，大单净额来自东方财富当日分时资金流（大单+超大单）。识别的是公开盘口上的疑似国家队特征，不是账户确认。`
  }
  if (flowSource === "archive") {
    return `${date ?? ""} 分钟线来自宽基ETF成交，大单净额来自当日已存档的分时资金流。识别的是公开盘口上的疑似国家队特征，不是账户确认。`
  }
  return `${date ?? ""} 暂无分钟大单存档，当前用成交额和同步放量识别。盘中打开本页后会存档大单序列，供收盘后回看。日频净申赎仍以份额变化为准。`
}

export async function getNationalTeamIntradayPayload(date?: string): Promise<NationalTeamIntradayPayload> {
  const cacheKey = date || "latest"
  const now = Date.now()
  const ttl = inLiveSession() ? CACHE_MS_LIVE : CACHE_MS_IDLE
  const hit = cache.get(cacheKey)
  if (hit && now - hit.at < ttl) return hit.payload

  const watchlist = NATIONAL_TEAM_INTRADAY_WATCHLIST.map((item) => ({ ...item }))
  const [indexDays, etfDays] = await Promise.all([
    fetchIndexTrends(),
    mapLimit(watchlist, 3, async (item) => ({ item, days: await fetchTrends(item.tsCode) })),
  ])

  const dateSet = new Set<string>()
  for (const day of indexDays) dateSet.add(day.date)
  for (const row of etfDays) for (const day of row.days) dateSet.add(day.date)
  const dates = [...dateSet].sort()
  const selected = (date && dates.includes(date) ? date : pickDefaultDate(dates, etfDays)) ?? null

  if (!selected) {
    const empty: NationalTeamIntradayPayload = {
      dates: [],
      date: null,
      asOfTime: null,
      watchlist,
      session: null,
      flowSource: "none",
      note: "暂无宽基ETF分钟行情。",
    }
    cache.set(cacheKey, { at: now, payload: empty })
    return empty
  }

  const liveFlows = await mapLimit(watchlist, 3, async (item) => ({
    tsCode: item.tsCode,
    flow: await fetchLiveFlow(item.tsCode),
  }))
  const liveDate = liveFlows.find((row) => row.flow.points.size)?.flow.date ?? null
  const liveArchive: FlowArchive = {}
  if (liveDate) {
    for (const row of liveFlows) {
      if (!row.flow.points.size) continue
      liveArchive[row.tsCode] = Object.fromEntries(row.flow.points)
    }
    if (Object.keys(liveArchive).length) await writeArchive(liveDate, liveArchive)
  }

  let flowSource: NationalTeamIntradayPayload["flowSource"] = "none"
  let archive: FlowArchive | null = null
  if (liveDate === selected && Object.keys(liveArchive).length) {
    archive = liveArchive
    flowSource = "live"
  } else {
    archive = await readArchive(selected)
    if (archive && Object.keys(archive).length) flowSource = "archive"
  }

  const etfs: IntradayEtfSession[] = []
  for (const row of etfDays) {
    const day = row.days.find((d) => d.date === selected)
    if (!day?.bars.length) continue
    const flowMap = archiveToMap(archive, row.item.tsCode)
    etfs.push({
      tsCode: row.item.tsCode,
      name: row.item.name,
      group: row.item.group,
      prevClose: day.prevClose,
      bars: mergeFlowIntoBars(day.bars, flowMap),
    })
  }

  const indexDay = indexDays.find((d) => d.date === selected)
  const indexBars: IntradayIndexBar[] = (indexDay?.bars ?? []).map((b) => ({ time: b.time, close: b.close }))
  const session = buildNationalTeamIntradaySession({
    date: selected,
    etfs,
    indexBars,
    indexPrevClose: indexDay?.prevClose ?? null,
  })

  const payload: NationalTeamIntradayPayload = {
    dates,
    date: selected,
    asOfTime: session.minutes.at(-1)?.time ?? null,
    watchlist,
    session,
    flowSource,
    note: noteFor(flowSource, selected),
  }
  cache.set(cacheKey, { at: now, payload })
  cache.set(selected, { at: now, payload })
  return payload
}
