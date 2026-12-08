import { INDEX_FUTURES, type IndexProduct } from "@/lib/client/ctp-market"
import { INDEX_SPOT, shanghaiWallDay, type SpotSnapshot } from "@/lib/client/realtime-overlay"
import { chinaWallToUnix, SINA_UA, sinaGet } from "@/lib/server/sina-fetch"

function num(value: string | undefined) {
  if (value == null || value === "") return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

type IndexQuote = {
  last: number | null
  preClose: number | null
  date: string | null
  time: string | null
}

function stampClock(stamp: string) {
  if (!/^20\d{12}$/.test(stamp)) return { date: null as string | null, time: null as string | null }
  return {
    date: `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`,
    time: `${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:${stamp.slice(12, 14)}`,
  }
}

/** Tencent `v_sh000905`: field 3 is the last print, field 4 the previous close. */
export function parseTencentIndexQuotes(text: string) {
  const quotes = new Map<string, IndexQuote>()
  const re = /v_(sh\d+)="([^"]*)"/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    const parts = match[2].split("~")
    const last = num(parts[3])
    const preClose = num(parts[4])
    const stamp = parts.find((part) => /^20\d{12}$/.test(part)) || ""
    if (!(last != null && last > 0) && !(preClose != null && preClose > 0)) continue
    quotes.set(match[1].toLowerCase(), {
      last: last != null && last > 0 ? last : null,
      preClose: preClose != null && preClose > 0 ? preClose : null,
      ...stampClock(stamp),
    })
  }
  return quotes
}

function quoteUsable(quote: IndexQuote | undefined) {
  return quote?.last != null && quote.last > 0
}

function parseIndexHq(text: string) {
  const quotes = new Map<string, IndexQuote>()
  const re = /var hq_str_(sh\d+)="([^"]*)";/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    const symbol = match[1].toLowerCase()
    const parts = match[2].split(",")
    quotes.set(symbol, {
      last: num(parts[3]),
      preClose: num(parts[2]),
      date: parts[30] || null,
      time: parts[31] || null,
    })
  }
  return quotes
}

const INDEX_LIST = INDEX_FUTURES.map((item) => INDEX_SPOT[item.product].sina).join(",")

async function fetchTencentIndexQuotes() {
  const res = await fetch(`https://qt.gtimg.cn/q=${INDEX_LIST}`, {
    cache: "no-store",
    headers: {
      "User-Agent": SINA_UA,
      Referer: "https://gu.qq.com/",
    },
  })
  if (!res.ok) throw new Error(`tencent ${res.status}`)
  const buf = await res.arrayBuffer()
  let text: string
  try {
    text = new TextDecoder("gbk").decode(buf)
  } catch {
    text = new TextDecoder().decode(buf)
  }
  return parseTencentIndexQuotes(text)
}

/**
 * Sina hq.sinajs.cn returns 403 from the production host. The daily kline then
 * stays on yesterday's close while futures are already today's print, so IC/IM
 * 远月 basis flips from 贴水 to a large false 升水. Tencent still has the index.
 */
async function loadIndexQuotes() {
  const quotes = new Map<string, IndexQuote>()
  try {
    const hqText = await sinaGet(`https://hq.sinajs.cn/list=${INDEX_LIST}`, "https://finance.sina.com.cn")
    for (const [symbol, quote] of parseIndexHq(hqText)) quotes.set(symbol, quote)
  } catch {
    // datacenter block; Tencent below
  }
  const missing = INDEX_FUTURES.some((item) => !quoteUsable(quotes.get(INDEX_SPOT[item.product].sina)))
  if (!missing) return quotes
  try {
    const extra = await fetchTencentIndexQuotes()
    for (const [symbol, quote] of extra) {
      if (quoteUsable(quotes.get(symbol))) continue
      quotes.set(symbol, quote)
    }
  } catch {
    // minute bars still fill a last price
  }
  return quotes
}

async function fetchMinBars(sina: string, datalen = 390) {
  const text = await sinaGet(
    `https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData?symbol=${sina}&scale=1&ma=no&datalen=${datalen}`,
    `https://finance.sina.com.cn/realstock/company/${sina}/nc.shtml`,
  )
  let rows: Array<{ day?: string; close?: string }> = []
  try {
    rows = JSON.parse(text) as Array<{ day?: string; close?: string }>
  } catch {
    const open = text.indexOf("[")
    const close = text.lastIndexOf("]")
    if (open < 0 || close < open) return []
    rows = JSON.parse(text.slice(open, close + 1)) as Array<{ day?: string; close?: string }>
  }
  const bars: SpotSnapshot["bars"] = []
  for (const row of rows) {
    const day = String(row.day || "")
    const close = num(String(row.close ?? ""))
    const time = chinaWallToUnix(day)
    if (time == null || close == null) continue
    bars.push({ time, close })
  }
  return bars
}

let inflight: Promise<Record<IndexProduct, SpotSnapshot>> | null = null
let cached: { at: number; data: Record<IndexProduct, SpotSnapshot> } | null = null
const lastGoodBars = new Map<IndexProduct, SpotSnapshot["bars"]>()
const TTL_MS = 2000

export async function getIndexSpotRealtime() {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.data
  if (inflight) return inflight
  inflight = (async () => {
    const quotes = await loadIndexQuotes()
    const entries = await Promise.all(
      INDEX_FUTURES.map(async (item) => {
        const meta = INDEX_SPOT[item.product]
        const quote = quotes.get(meta.sina)
        let bars: SpotSnapshot["bars"] = []
        try {
          bars = await fetchMinBars(meta.sina)
        } catch {
          bars = []
        }
        const lastBar = bars.at(-1)
        const price = quote?.last ?? lastBar?.close ?? lastGoodBars.get(item.product)?.at(-1)?.close ?? null
        const preClose = quote?.preClose ?? null
        const date = quote?.date ?? (lastBar ? shanghaiWallDay(lastBar.time) : null)
        const change = price != null && preClose != null ? price - preClose : null
        const pct = change != null && preClose ? (change / preClose) * 100 : null
        if (bars.length >= 8) lastGoodBars.set(item.product, bars)
        else {
          const kept = lastGoodBars.get(item.product)
          if (kept?.length) bars = kept.slice()
        }
        if (quote?.date && quote.time && price != null) {
          const time = chinaWallToUnix(`${quote.date} ${quote.time.slice(0, 5)}`)
          if (time != null) {
            const prev = bars.at(-1)
            if (!prev || time > prev.time) bars.push({ time, close: price })
            else if (prev.time === time) prev.close = price
          }
        }
        const snap: SpotSnapshot = {
          product: item.product,
          sina: meta.sina,
          name: meta.name,
          price,
          preClose,
          change,
          pct,
          date,
          updateTime: quote?.time ?? null,
          bars,
        }
        return [item.product, snap] as const
      }),
    )
    return Object.fromEntries(entries) as Record<IndexProduct, SpotSnapshot>
  })().finally(() => {
    inflight = null
  })
  const data = await inflight
  cached = { at: Date.now(), data }
  return data
}

export type IndexSpotLast = {
  price: number | null
  date: string | null
  time: string | null
}

let lastInflight: Promise<Record<IndexProduct, IndexSpotLast>> | null = null
let lastCached: { at: number; data: Record<IndexProduct, IndexSpotLast> } | null = null
const LAST_TTL_MS = 8_000

/** Last index print only. Minute bars are the last resort after Sina hq and Tencent. */
export async function getIndexSpotLast() {
  if (lastCached && Date.now() - lastCached.at < LAST_TTL_MS) return lastCached.data
  if (lastInflight) return lastInflight
  lastInflight = (async () => {
    const quotes = await loadIndexQuotes()
    const out = {} as Record<IndexProduct, IndexSpotLast>
    await Promise.all(
      INDEX_FUTURES.map(async (item) => {
        const quote = quotes.get(INDEX_SPOT[item.product].sina)
        let price = quote?.last != null && quote.last > 0 ? quote.last : null
        let date = quote?.date ? quote.date.slice(0, 10).replace(/\//g, "-") : null
        let time = quote?.time ?? null
        if (price == null) {
          try {
            const bars = await fetchMinBars(INDEX_SPOT[item.product].sina, 1)
            const last = bars.at(-1)
            if (last && last.close > 0) {
              price = last.close
              date = shanghaiWallDay(last.time)
              const clock = new Date(last.time * 1000)
              const p = (n: number) => String(n).padStart(2, "0")
              time = `${p(clock.getUTCHours())}:${p(clock.getUTCMinutes())}:00`
            }
          } catch {
            // leave the product blank
          }
        }
        out[item.product] = { price, date, time }
      }),
    )
    return out
  })().finally(() => {
    lastInflight = null
  })
  const data = await lastInflight
  lastCached = { at: Date.now(), data }
  return data
}
