/**
 * Exchange-listed public ETFs that are not in the 公募指增 universe.
 * 510880 红利ETF华泰柏瑞 is the case that sent users to an empty 公募 picker.
 * Names come from East Money fund search. The price series is the exchange close.
 */

import { countChinaTradingDaysInclusive } from "@/lib/server/china-trading-calendar"
import { isExchangeEtfTicker, listedFundCodeToTickers } from "@/lib/server/fund-holding-code"
import { addDays } from "@/lib/server/list-cache-nav-batch"
import { curlJson } from "@/lib/server/quote-http"

export type ListedPublicFundRow = {
  fund_code: string
  fund_name: string
  fund_company: string | null
  latest_nav_date: string | null
  ret_ytd: string | null
  ret_ann_since_inception: string | null
  inception_date: string | null
}

type Bar = { date: string; close: number }

type SuggestHit = {
  code: string
  name: string
  company: string | null
  navDate: string | null
}

const SERIES_TTL_MS = 6 * 60 * 60 * 1000
const seriesCache = new Map<string, { at: number; name: string | null; bars: Bar[] }>()

const SUGGEST_URL = "https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key="
const SINA_KLINE_URL = "https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData"

export function bareExchangeEtfCode(raw: string): string | null {
  const text = raw.trim().toUpperCase()
  const match = text.match(/^(\d{6})(?:\.(?:SH|SZ|OF))?$/)
  if (!match || !isExchangeEtfTicker(match[1])) return null
  return match[1]
}

export function listedEtfTsCode(code: string): string {
  return listedFundCodeToTickers(code)[0] ?? `${code}.SH`
}

function sinaSymbol(code: string): string {
  return `${code.startsWith("5") || code.startsWith("6") ? "sh" : "sz"}${code}`
}

function pctText(current: number, base: number | null): string | null {
  if (base == null || !(base > 0) || !Number.isFinite(current)) return null
  return String(Math.round((current / base - 1) * 10000) / 100)
}

export function metricsFromAdjustedBars(
  bars: Bar[],
  cutoffDate: string | null,
): Pick<ListedPublicFundRow, "latest_nav_date" | "inception_date" | "ret_ytd" | "ret_ann_since_inception"> {
  const until = cutoffDate && /^\d{4}-\d{2}-\d{2}$/.test(cutoffDate) ? cutoffDate : null
  const usable = bars.filter((bar) => !until || bar.date <= until)
  const first = usable[0]
  const latest = usable[usable.length - 1]
  if (!first || !latest) {
    return { latest_nav_date: null, inception_date: null, ret_ytd: null, ret_ann_since_inception: null }
  }
  const yearStart = `${latest.date.slice(0, 4)}-01-01`
  const ytdBase = [...usable].reverse().find((bar) => bar.date < yearStart) ?? usable.find((bar) => bar.date >= yearStart)
  const tradingDays = countChinaTradingDaysInclusive(first.date, latest.date)
  let ann: string | null = null
  if (first.close > 0 && tradingDays >= 1) {
    const growth = latest.close / first.close
    if (growth > 0) ann = String(Math.round((Math.pow(growth, 252 / tradingDays) - 1) * 10000) / 100)
  }
  return {
    latest_nav_date: latest.date,
    inception_date: first.date,
    ret_ytd: ytdBase ? pctText(latest.close, ytdBase.close) : null,
    ret_ann_since_inception: ann,
  }
}

export function parseSuggestFunds(payload: unknown, keyword: string): SuggestHit[] {
  const datas = (payload as { Datas?: unknown } | null)?.Datas
  if (!Array.isArray(datas)) return []
  const needle = keyword.trim().toLowerCase()
  const hits: SuggestHit[] = []
  const seen = new Set<string>()
  for (const row of datas) {
    if (!row || typeof row !== "object") continue
    const record = row as {
      CODE?: unknown
      NAME?: unknown
      FundBaseInfo?: { SHORTNAME?: unknown; JJGS?: unknown; FSRQ?: unknown }
    }
    const code = String(record.CODE ?? "").trim()
    if (!isExchangeEtfTicker(code) || seen.has(code)) continue
    const shortName = String(record.FundBaseInfo?.SHORTNAME ?? "").trim()
    const name = shortName || String(record.NAME ?? "").trim() || code
    const company = String(record.FundBaseInfo?.JJGS ?? "").trim() || null
    const navDate = String(record.FundBaseInfo?.FSRQ ?? "").slice(0, 10)
    const blob = `${code} ${name}`.toLowerCase()
    if (needle && !blob.includes(needle) && !needle.includes(code.toLowerCase())) continue
    seen.add(code)
    hits.push({
      code,
      name,
      company,
      navDate: /^\d{4}-\d{2}-\d{2}$/.test(navDate) ? navDate : null,
    })
  }
  const exact = bareExchangeEtfCode(keyword)
  hits.sort((a, b) => {
    if (exact && a.code === exact) return -1
    if (exact && b.code === exact) return 1
    return a.code.localeCompare(b.code)
  })
  return hits.slice(0, 8)
}

export function parseSinaCloses(payload: unknown): Bar[] {
  if (!Array.isArray(payload)) return []
  const bars: Bar[] = []
  for (const row of payload) {
    if (!row || typeof row !== "object") continue
    const record = row as { day?: unknown; close?: unknown }
    const date = String(record.day ?? "").slice(0, 10)
    const close = Number(record.close)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(close) || close <= 0) continue
    bars.push({ date, close })
  }
  bars.sort((a, b) => a.date.localeCompare(b.date))
  return bars
}

async function loadCloseBars(code: string): Promise<Bar[]> {
  const cached = seriesCache.get(code)
  if (cached && Date.now() - cached.at < SERIES_TTL_MS) return cached.bars
  const url = `${SINA_KLINE_URL}?symbol=${sinaSymbol(code)}&scale=240&ma=no&datalen=10000`
  try {
    const payload = await curlJson(url, "https://finance.sina.com.cn/", { timeoutSec: 20, attempts: 2 })
    const bars = parseSinaCloses(payload)
    if (bars.length > 0) seriesCache.set(code, { at: Date.now(), name: null, bars })
    return bars
  } catch (err) {
    console.error("[listed-public-fund] kline", code, err)
    return cached?.bars ?? []
  }
}

async function suggestFunds(keyword: string): Promise<SuggestHit[]> {
  const url = SUGGEST_URL + encodeURIComponent(keyword.trim())
  try {
    const payload = await curlJson(url, "https://fund.eastmoney.com/", { timeoutSec: 12, attempts: 2 })
    return parseSuggestFunds(payload, keyword)
  } catch (err) {
    console.error("[listed-public-fund] suggest", err)
    return []
  }
}

function rowFromHit(hit: SuggestHit, bars: Bar[], cutoffDate: string | null): ListedPublicFundRow {
  const metrics = metricsFromAdjustedBars(bars, cutoffDate)
  return {
    fund_code: listedEtfTsCode(hit.code),
    fund_name: hit.name,
    fund_company: hit.company,
    latest_nav_date: metrics.latest_nav_date ?? hit.navDate,
    ret_ytd: metrics.ret_ytd,
    ret_ann_since_inception: metrics.ret_ann_since_inception,
    inception_date: metrics.inception_date,
  }
}

/** Listed ETFs matching a 公募 picker keyword. Empty when East Money has no exchange-traded hit. */
export async function searchListedPublicFunds(
  keyword: string,
  cutoffDate: string | null,
): Promise<ListedPublicFundRow[]> {
  const trimmed = keyword.trim()
  if (trimmed.length < 2) return []
  const exact = bareExchangeEtfCode(trimmed)
  let hits = await suggestFunds(trimmed)
  if (exact && !hits.some((hit) => hit.code === exact)) {
    const bars = await loadCloseBars(exact)
    if (bars.length > 0) {
      hits = [{ code: exact, name: exact, company: null, navDate: null }, ...hits]
    }
  }
  if (hits.length === 0) return []

  const shouldLoadSeries = exact != null || hits.length === 1
  const seriesByCode = new Map<string, Bar[]>()
  if (shouldLoadSeries) {
    await Promise.all(hits.map(async (hit) => {
      if (exact && hit.code !== exact) return
      seriesByCode.set(hit.code, await loadCloseBars(hit.code))
    }))
  }

  return hits.map((hit) => rowFromHit(hit, seriesByCode.get(hit.code) ?? [], cutoffDate))
}

/** Exchange close for 基金对比 / chart preview. Empty when this id is not a listed ETF we can price. */
export async function loadListedPublicFundChartLevels(
  rawId: string,
  opts: { from: string; to: string } | { days: number },
): Promise<Array<{ price_date: string; level: number }>> {
  const code = bareExchangeEtfCode(rawId)
  if (!code) return []
  const bars = await loadCloseBars(code)
  if (bars.length === 0) return []
  const until = "to" in opts ? opts.to : bars[bars.length - 1].date
  const since = "from" in opts ? opts.from : addDays(until, opts.days)
  return bars.flatMap((bar) => {
    if (bar.date < since || bar.date > until) return []
    return [{ price_date: bar.date, level: bar.close }]
  })
}
