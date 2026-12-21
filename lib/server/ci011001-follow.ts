import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import path from "path"
import { fmtIso, n, query } from "@/lib/db"
import { shanghaiTodayIsoDate } from "@/lib/server/china-trading-calendar"
import {
  loadCi011001RebuildPrices,
  resolveRebuildOutputDir,
  type Ci011001Point,
} from "@/lib/server/ci011001-rebuild"

export const CI011001_FOLLOW_START = "2025-01-02"
export const CI011001_FOLLOW_CAPITAL = 20_000_000
export const CI011001_FOLLOW_LABEL = "实盘跟踪策略"

const CACHE_VERSION = 2
const ETF_FEE_RATE = 0.0003
const US_ETF = "513500"
const US_ETF_LABEL = "标普500ETF 513500"

export const FOLLOW_SLEEVES = ["CN_EQ", "US_EQ", "BOND", "GOLD", "CU", "OIL"] as const
export type FollowSleeve = (typeof FOLLOW_SLEEVES)[number]

export type FollowWeight = {
  date: string
  CASH: number
  CN_EQ: number
  US_EQ: number
  BOND: number
  GOLD: number
  CU: number
  OIL: number
}

export type ListedQuote = {
  date: string
  product: string
  contract: string
  price: number
  oi: number
}

export type FollowProductSpec = {
  sleeve: FollowSleeve
  product: string
  label: string
  kind: "futures" | "etf"
  multiplier: number
  feePerLot: number
}

export const FOLLOW_PRODUCTS: Record<FollowSleeve, FollowProductSpec> = {
  CN_EQ: { sleeve: "CN_EQ", product: "IF", label: "沪深300 IF", kind: "futures", multiplier: 300, feePerLot: 31.9 },
  US_EQ: { sleeve: "US_EQ", product: US_ETF, label: US_ETF_LABEL, kind: "etf", multiplier: 1, feePerLot: 0 },
  BOND: { sleeve: "BOND", product: "T", label: "10年国债 T", kind: "futures", multiplier: 10000, feePerLot: 3 },
  GOLD: { sleeve: "GOLD", product: "AU", label: "黄金 AU", kind: "futures", multiplier: 1000, feePerLot: 20 },
  CU: { sleeve: "CU", product: "CU", label: "铜 CU", kind: "futures", multiplier: 5, feePerLot: 27 },
  OIL: { sleeve: "OIL", product: "SC", label: "原油 SC", kind: "futures", multiplier: 1000, feePerLot: 20 },
}

export type FollowPosition = {
  date: string
  sleeve: FollowSleeve
  product: string
  label: string
  contract: string
  qty: number
  price: number
  multiplier: number
  notional: number
  weight: number
  targetWeight: number
}

export type FollowTrade = {
  date: string
  sleeve: FollowSleeve
  product: string
  label: string
  contract: string
  side: "开仓" | "加仓" | "减仓" | "平仓" | "移仓"
  qty: number
  price: number
  fee: number
}

export type FollowNavPoint = {
  date: string
  equity: number
  nav: number
  dailyPnl: number
  index: number
  indexRebase: number
  strategyRebase: number
}

export type FollowBook = {
  version: number
  label: string
  start: string
  end: string
  initialCapital: number
  cacheKey: string
  warning: string | null
  nav: FollowNavPoint[]
  positions: FollowPosition[]
  trades: FollowTrade[]
}

type Holding = {
  sleeve: FollowSleeve
  contract: string
  qty: number
  price: number
}

type DayMark = {
  contract: string
  price: number
}

function cacheDir(): string {
  return path.join(process.cwd(), "data", "all-weather")
}

function bookCachePath(): string {
  return path.join(cacheDir(), "ci011001-follow.json")
}

function etfCachePath(): string {
  return path.join(cacheDir(), "ci011001-follow-513500.csv")
}

function num(value: string | undefined): number | null {
  if (value == null || value === "") return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function parseFollowWeights(text: string): FollowWeight[] {
  const rows: FollowWeight[] = []
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/).slice(1)) {
    const line = raw.trim()
    if (!line) continue
    const parts = line.split(",")
    const date = parts[0]?.trim() ?? ""
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    rows.push({
      date,
      CASH: num(parts[1]) ?? 0,
      CN_EQ: num(parts[2]) ?? 0,
      US_EQ: num(parts[3]) ?? 0,
      BOND: num(parts[4]) ?? 0,
      GOLD: num(parts[5]) ?? 0,
      CU: num(parts[6]) ?? 0,
      OIL: num(parts[7]) ?? 0,
    })
  }
  return rows
}

export function parseCashLevels(text: string): Map<string, number> {
  const out = new Map<string, number>()
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim())
  if (!lines.length) return out
  const header = lines[0]!.split(",").map((key) => key.trim())
  const cashIdx = header.findIndex((key) => key === "CASH")
  const dateIdx = header.findIndex((key) => key === "date" || key === "")
  for (const line of lines.slice(1)) {
    const parts = line.split(",")
    const date = (parts[dateIdx >= 0 ? dateIdx : 0] ?? "").trim()
    const value = num(parts[cashIdx >= 0 ? cashIdx : parts.length - 1])
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && value != null && value > 0) out.set(date, value)
  }
  return out
}

export function normalizeFollowContract(raw: string): { product: string; contract: string } | null {
  const cleaned = raw.trim().toUpperCase().replace(/\.(CFE|CFX|SHF|SHFE|INE)$/i, "")
  const match = /^(IF|AU|CU|SC|T)(\d{4})$/.exec(cleaned)
  if (!match) return null
  return { product: match[1]!, contract: `${match[1]}${match[2]}` }
}

export function pickMainContract(quotes: ListedQuote[]): DayMark | null {
  let best: ListedQuote | null = null
  for (const quote of quotes) {
    if (!(quote.price > 0)) continue
    if (!best) {
      best = quote
      continue
    }
    if (quote.oi > best.oi) best = quote
    else if (quote.oi === best.oi && quote.contract > best.contract) best = quote
  }
  return best ? { contract: best.contract, price: best.price } : null
}

function sizeQty(spec: FollowProductSpec, weight: number, equity: number, price: number): number {
  if (!(price > 0) || !(equity > 0) || !Number.isFinite(weight) || weight <= 0) return 0
  const raw = (weight * equity) / (price * spec.multiplier)
  if (spec.kind === "etf") return Math.max(0, Math.round(raw / 100) * 100)
  return Math.max(0, Math.round(raw))
}

function tradeFee(spec: FollowProductSpec, qty: number, price: number): number {
  const lots = Math.abs(qty)
  if (!lots) return 0
  if (spec.kind === "etf") return lots * price * ETF_FEE_RATE
  return lots * spec.feePerLot
}

function sideOf(prevQty: number, nextQty: number, rolled: boolean): FollowTrade["side"] {
  if (rolled) return "移仓"
  if (prevQty <= 0 && nextQty > 0) return "开仓"
  if (prevQty > 0 && nextQty <= 0) return "平仓"
  if (nextQty > prevQty) return "加仓"
  return "减仓"
}

export function simulateFollowBook(input: {
  dates: string[]
  weights: Map<string, FollowWeight>
  marks: Map<string, Map<FollowSleeve, DayMark>>
  contractPrices: Map<string, number>
  cash: Map<string, number>
  index: Map<string, number>
  initialCapital?: number
}): Omit<FollowBook, "cacheKey" | "warning" | "version" | "label"> {
  const initialCapital = input.initialCapital ?? CI011001_FOLLOW_CAPITAL
  const dates = input.dates.filter((date) => input.weights.has(date) && input.index.has(date))
  if (dates.length < 2) throw new Error("实盘跟踪策略的交易日不足")

  let equity = initialCapital
  const holdings = new Map<FollowSleeve, Holding>()
  const nav: FollowNavPoint[] = []
  const positions: FollowPosition[] = []
  const trades: FollowTrade[] = []
  const index0 = input.index.get(dates[0]!)!

  const markOf = (date: string, sleeve: FollowSleeve): DayMark | null => input.marks.get(date)?.get(sleeve) ?? null
  const heldPrice = (date: string, held: Holding, sleeve: FollowSleeve): number | null => {
    const exact = input.contractPrices.get(`${date}|${held.contract}`)
    if (exact && exact > 0) return exact
    const mark = markOf(date, sleeve)
    if (mark && mark.contract === held.contract && mark.price > 0) return mark.price
    if (mark && mark.price > 0 && held.contract.endsWith("0")) return mark.price
    return null
  }

  const rebalance = (date: string, weight: FollowWeight) => {
    for (const sleeve of FOLLOW_SLEEVES) {
      const spec = FOLLOW_PRODUCTS[sleeve]
      const mark = markOf(date, sleeve)
      const prev = holdings.get(sleeve)
      const targetWeight = weight[sleeve]
      if (!mark) {
        if (prev && prev.qty > 0 && targetWeight <= 0) {
          const fee = tradeFee(spec, prev.qty, prev.price)
          equity -= fee
          trades.push({
            date,
            sleeve,
            product: spec.product,
            label: spec.label,
            contract: prev.contract,
            side: "平仓",
            qty: prev.qty,
            price: prev.price,
            fee,
          })
          holdings.delete(sleeve)
        }
        continue
      }
      const targetQty = sizeQty(spec, targetWeight, equity, mark.price)
      const prevQty = prev?.qty ?? 0
      const prevContract = prev?.contract ?? ""
      const rolled = Boolean(prev && prev.qty > 0 && prevContract && prevContract !== mark.contract)
      if (!rolled && prevQty === targetQty && (!prev || prev.contract === mark.contract || targetQty === 0)) {
        if (targetQty > 0) {
          holdings.set(sleeve, { sleeve, contract: mark.contract, qty: targetQty, price: mark.price })
        } else {
          holdings.delete(sleeve)
        }
        continue
      }
      let fee = 0
      if (rolled && prev) {
        fee += tradeFee(spec, prev.qty, prev.price)
        trades.push({
          date,
          sleeve,
          product: spec.product,
          label: spec.label,
          contract: prev.contract,
          side: "移仓",
          qty: prev.qty,
          price: prev.price,
          fee: tradeFee(spec, prev.qty, prev.price),
        })
        if (targetQty > 0) {
          const openFee = tradeFee(spec, targetQty, mark.price)
          fee += openFee
          trades.push({
            date,
            sleeve,
            product: spec.product,
            label: spec.label,
            contract: mark.contract,
            side: "移仓",
            qty: targetQty,
            price: mark.price,
            fee: openFee,
          })
        }
      } else if (prevQty !== targetQty) {
        const delta = Math.abs(targetQty - prevQty)
        fee += tradeFee(spec, delta, mark.price)
        trades.push({
          date,
          sleeve,
          product: spec.product,
          label: spec.label,
          contract: mark.contract,
          side: sideOf(prevQty, targetQty, false),
          qty: delta,
          price: mark.price,
          fee,
        })
      }
      equity -= fee
      if (targetQty > 0) holdings.set(sleeve, { sleeve, contract: mark.contract, qty: targetQty, price: mark.price })
      else holdings.delete(sleeve)
    }
  }

  const snapshot = (date: string, weight: FollowWeight) => {
    for (const sleeve of FOLLOW_SLEEVES) {
      const spec = FOLLOW_PRODUCTS[sleeve]
      const held = holdings.get(sleeve)
      const mark = markOf(date, sleeve)
      const qty = held?.qty ?? 0
      const price = held?.price ?? mark?.price ?? 0
      const notional = qty * price * spec.multiplier
      positions.push({
        date,
        sleeve,
        product: spec.product,
        label: spec.label,
        contract: held?.contract || mark?.contract || "",
        qty,
        price,
        multiplier: spec.multiplier,
        notional,
        weight: equity > 0 ? notional / equity : 0,
        targetWeight: weight[sleeve],
      })
    }
  }

  const first = dates[0]!
  const firstWeight = input.weights.get(first)!
  rebalance(first, firstWeight)
  nav.push({
    date: first,
    equity,
    nav: equity / initialCapital,
    dailyPnl: equity - initialCapital,
    index: index0,
    indexRebase: 100,
    strategyRebase: 100,
  })
  snapshot(first, firstWeight)

  for (let i = 1; i < dates.length; i++) {
    const date = dates[i]!
    const prevDate = dates[i - 1]!
    const prevWeight = input.weights.get(prevDate)!
    const weight = input.weights.get(date)!
    const equityBefore = equity
    let pnl = 0
    for (const sleeve of FOLLOW_SLEEVES) {
      const held = holdings.get(sleeve)
      if (!held || held.qty <= 0) continue
      const price = heldPrice(date, held, sleeve)
      if (!(price && price > 0)) continue
      const spec = FOLLOW_PRODUCTS[sleeve]
      pnl += held.qty * (price - held.price) * spec.multiplier
      held.price = price
    }
    const cashPrev = input.cash.get(prevDate)
    const cashNow = input.cash.get(date)
    const cashRet = cashPrev && cashNow && cashPrev > 0 ? cashNow / cashPrev - 1 : 0
    pnl += equityBefore * prevWeight.CASH * cashRet
    equity = equityBefore + pnl
    rebalance(date, weight)
    const index = input.index.get(date)!
    nav.push({
      date,
      equity,
      nav: equity / initialCapital,
      dailyPnl: equity - equityBefore,
      index,
      indexRebase: index0 > 0 ? (index / index0) * 100 : 100,
      strategyRebase: (equity / initialCapital) / (nav[0]!.nav || 1) * 100,
    })
    snapshot(date, weight)
  }

  return {
    start: dates[0]!,
    end: dates[dates.length - 1]!,
    initialCapital,
    nav,
    positions,
    trades,
  }
}

function readText(filePath: string): string {
  return readFileSync(filePath, "utf8")
}

function parseEtfCsv(text: string): Map<string, number> {
  const out = new Map<string, number>()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith("date")) continue
    const [date, close] = line.split(",")
    const price = Number(close)
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && price > 0) out.set(date, price)
  }
  return out
}

async function fetchUsEtfCloses(from: string, to: string): Promise<Map<string, number>> {
  const cached = existsSync(etfCachePath()) ? parseEtfCsv(readText(etfCachePath())) : new Map<string, number>()
  const cachedEnd = [...cached.keys()].sort().at(-1) ?? ""
  if (cached.size > 20 && cachedEnd >= to) return cached

  const urls = [
    `https://web.ifzq.gtimg.cn/appstock/app/kline/kline?param=sh513500,day,${from},${to},800`,
    `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=sh513500&scale=240&ma=no&datalen=800`,
  ]
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0", Referer: "https://finance.sina.com.cn/" },
        signal: AbortSignal.timeout(12_000),
        cache: "no-store",
      })
      if (!res.ok) continue
      const text = await res.text()
      const next = new Map(cached)
      if (url.includes("gtimg")) {
        const payload = JSON.parse(text) as { data?: { sh513500?: { day?: string[][] } } }
        for (const row of payload.data?.sh513500?.day ?? []) {
          const date = String(row[0] ?? "").slice(0, 10)
          const close = Number(row[2])
          if (/^\d{4}-\d{2}-\d{2}$/.test(date) && close > 0) next.set(date, close)
        }
      } else {
        const payload = JSON.parse(text) as Array<{ day?: string; close?: string }>
        for (const row of payload) {
          const date = String(row.day ?? "").slice(0, 10)
          const close = Number(row.close)
          if (/^\d{4}-\d{2}-\d{2}$/.test(date) && close > 0) next.set(date, close)
        }
      }
      if (next.size > cached.size || ([...next.keys()].sort().at(-1) ?? "") > cachedEnd) {
        mkdirSync(cacheDir(), { recursive: true })
        const lines = ["date,close", ...[...next.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, close]) => `${date},${close}`)]
        writeFileSync(etfCachePath(), `${lines.join("\n")}\n`, "utf8")
        return next
      }
    } catch {
      // Try the next quote source, then the cached file.
    }
  }
  return cached
}

async function loadListedQuotes(from: string, to: string): Promise<ListedQuote[]> {
  const rows = await query<{
    trade_date: string
    contract: string
    close: string | number | null
    clear: string | number | null
    hqoi: string | number | null
  }>(
    `SELECT trade_date::text AS trade_date,
            contract,
            close,
            clear,
            hqoi
       FROM raw_futures_contracts_daily
      WHERE trade_date >= $1::date
        AND trade_date <= $2::date
        AND upper(regexp_replace(split_part(contract, '.', 1), '[^A-Za-z0-9]', '', 'g')) ~ '^(IF|AU|CU|SC|T)[0-9]{4}$'`,
    [from, to],
  )
  const best = new Map<string, ListedQuote>()
  for (const row of rows) {
    const parsed = normalizeFollowContract(row.contract)
    if (!parsed) continue
    const settle = n(row.clear)
    const close = n(row.close)
    // Daily close matches the rebuild panel. Settlement in this table is often a stale print.
    const price = close && close > 0 ? close : settle
    if (price == null || !(price > 0)) continue
    const date = fmtIso(row.trade_date)
    const key = `${date}|${parsed.contract}`
    const oi = n(row.hqoi) ?? 0
    const prev = best.get(key)
    if (!prev || oi > prev.oi) {
      best.set(key, { date, product: parsed.product, contract: parsed.contract, price, oi })
    }
  }
  return [...best.values()]
}

async function loadFallbackMarks(from: string, to: string): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>()
  const put = (date: string, product: string, price: number | null) => {
    if (price == null || !(price > 0)) return
    const day = out.get(date) ?? new Map<string, number>()
    day.set(product, price)
    out.set(date, day)
  }
  const ifRows = await query<{ trade_date: string; px: string | number | null }>(
    `SELECT trade_date::text AS trade_date,
            COALESCE(NULLIF(settle, 0), NULLIF(close, 0)) AS px
       FROM raw_futures_daily
      WHERE ts_code = 'IFL.CFX'
        AND trade_date >= $1::date
        AND trade_date <= $2::date`,
    [from, to],
  )
  for (const row of ifRows) put(fmtIso(row.trade_date), "IF", n(row.px))

  const akRows = await query<{ trade_date: string; code: string; close: string | number | null }>(
    `SELECT trade_date::text AS trade_date, code, close
       FROM raw_akshare_futures_daily
      WHERE code = ANY($1)
        AND trade_date >= $2::date
        AND trade_date <= $3::date`,
    [["T0.CFE", "AU0.SHF", "CU0.SHF", "SCM.INE"], from, to],
  )
  const akProduct: Record<string, string> = {
    "T0.CFE": "T",
    "AU0.SHF": "AU",
    "CU0.SHF": "CU",
    "SCM.INE": "SC",
  }
  for (const row of akRows) {
    const product = akProduct[row.code]
    if (product) put(fmtIso(row.trade_date), product, n(row.close))
  }
  return out
}

function buildMarks(
  dates: string[],
  quotes: ListedQuote[],
  fallback: Map<string, Map<string, number>>,
  etf: Map<string, number>,
): { marks: Map<string, Map<FollowSleeve, DayMark>>; contractPrices: Map<string, number> } {
  const byDayProduct = new Map<string, ListedQuote[]>()
  const contractPrices = new Map<string, number>()
  for (const quote of quotes) {
    const key = `${quote.date}|${quote.product}`
    const list = byDayProduct.get(key) ?? []
    list.push(quote)
    byDayProduct.set(key, list)
    contractPrices.set(`${quote.date}|${quote.contract}`, quote.price)
  }
  for (const [date, price] of etf) contractPrices.set(`${date}|${US_ETF}`, price)

  const lastContract = new Map<string, string>()
  const marks = new Map<string, Map<FollowSleeve, DayMark>>()
  for (const date of dates) {
    const day = new Map<FollowSleeve, DayMark>()
    for (const sleeve of FOLLOW_SLEEVES) {
      const spec = FOLLOW_PRODUCTS[sleeve]
      if (spec.kind === "etf") {
        const price = etf.get(date)
        if (price && price > 0) day.set(sleeve, { contract: US_ETF, price })
        continue
      }
      const picked = pickMainContract(byDayProduct.get(`${date}|${spec.product}`) ?? [])
      if (picked) {
        lastContract.set(spec.product, picked.contract)
        day.set(sleeve, picked)
        continue
      }
      const carried = lastContract.get(spec.product)
      const carriedPrice = carried ? contractPrices.get(`${date}|${carried}`) : undefined
      if (carried && carriedPrice && carriedPrice > 0) {
        day.set(sleeve, { contract: carried, price: carriedPrice })
        continue
      }
      const fb = fallback.get(date)?.get(spec.product)
      if (fb && fb > 0) {
        const contract = carried || `${spec.product}0`
        day.set(sleeve, { contract, price: fb })
        if (!contractPrices.has(`${date}|${contract}`)) contractPrices.set(`${date}|${contract}`, fb)
      }
    }
    marks.set(date, day)
  }
  return { marks, contractPrices }
}

function readCache(cacheKey: string): FollowBook | null {
  const file = bookCachePath()
  if (!existsSync(file)) return null
  try {
    const payload = JSON.parse(readText(file)) as FollowBook
    if (payload.version === CACHE_VERSION && payload.cacheKey === cacheKey && payload.nav?.length > 2) return payload
  } catch {
    return null
  }
  return null
}

function writeCache(book: FollowBook) {
  mkdirSync(cacheDir(), { recursive: true })
  writeFileSync(bookCachePath(), JSON.stringify(book), "utf8")
}

export async function loadCi011001FollowBook(): Promise<FollowBook> {
  const outputDir = resolveRebuildOutputDir()
  if (!outputDir) throw new Error("找不到全天候指数重建输出目录")
  const weightsPath = path.join(outputDir, "weights_daily.csv")
  const panelPath = path.join(outputDir, "price_panel.csv")
  if (!existsSync(weightsPath)) throw new Error("重建每日仓位文件不存在")

  const weights = parseFollowWeights(readText(weightsPath))
  const weightByDate = new Map(weights.map((row) => [row.date, row]))
  const cash = existsSync(panelPath) ? parseCashLevels(readText(panelPath)) : new Map<string, number>()
  const indexPoints = await loadCi011001RebuildPrices(CI011001_FOLLOW_START, shanghaiTodayIsoDate())
  const index = new Map(indexPoints.map((point) => [point.date, point.value]))
  const end = [weights.at(-1)?.date, indexPoints.at(-1)?.date].filter(Boolean).sort().at(0)
  if (!end) throw new Error("重建指数或仓位为空")

  const dates = indexPoints
    .map((point) => point.date)
    .filter((date) => date >= CI011001_FOLLOW_START && date <= end && weightByDate.has(date))
  if (dates.length < 2) throw new Error("2025年以来的重建仓位不足，无法生成实盘跟踪策略")

  const quoteStamp = await query<{ d: string | null }>(
    `SELECT MAX(trade_date)::text AS d FROM raw_futures_contracts_daily WHERE trade_date <= $1::date`,
    [dates[dates.length - 1]!],
  )
  const cacheKey = `${CACHE_VERSION}|${dates[0]}|${dates[dates.length - 1]}|${weights.length}|${indexPoints.length}|${quoteStamp[0]?.d ?? ""}`
  const cached = readCache(cacheKey)
  if (cached) return cached

  const [quotes, fallback, etf] = await Promise.all([
    loadListedQuotes(dates[0]!, dates[dates.length - 1]!),
    loadFallbackMarks(dates[0]!, dates[dates.length - 1]!),
    fetchUsEtfCloses("2024-12-01", dates[dates.length - 1]!),
  ])
  if (etf.size < 20) throw new Error("标普500ETF 513500 行情不足，无法生成实盘跟踪策略")

  const { marks, contractPrices } = buildMarks(dates, quotes, fallback, etf)
  const simulated = simulateFollowBook({
    dates,
    weights: weightByDate,
    marks,
    contractPrices,
    cash,
    index,
  })
  const book: FollowBook = {
    version: CACHE_VERSION,
    label: CI011001_FOLLOW_LABEL,
    cacheKey,
    warning: null,
    ...simulated,
  }
  writeCache(book)
  return book
}

export function followChartPoints(book: FollowBook): Array<{
  date: string
  index: number
  strategy: number
  indexLevel: number
  equity: number
}> {
  return book.nav.map((row) => ({
    date: row.date,
    index: row.indexRebase,
    strategy: row.strategyRebase,
    indexLevel: row.index,
    equity: row.equity,
  }))
}

export type { Ci011001Point }
