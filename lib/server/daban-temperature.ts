/**
 * Half-day tape for the 打板 temperature charts.
 *
 * Mornings and afternoons are stored under data/runtime (gitignored).
 * From 09:25 through 11:30 the morning slot follows the live 涨停/炸板 pools.
 * From 11:31 through 12:59 that slot is rewritten once from the same pools,
 * which have not moved since the morning close. After 13:00 the morning slot
 * stays put and the afternoon slot follows the live pools until 15:00.
 *
 * Days without a saved morning snapshot are filled from the close pool:
 * a name counts at 11:30 only when it first sealed by then and did not re-seal
 * in the afternoon. That count leaves out names that were sealed at lunch and
 * broke later.
 */

import fs from "node:fs"
import path from "node:path"
import { query } from "@/lib/db"
import { curlJson } from "@/lib/server/quote-http"
import {
  amountToYi,
  averageChange,
  brokeInMorning,
  hasLimitTape,
  heldThroughMorning,
  sessionPhase,
  shanghaiClock,
  slotLabel,
  splitCumulative,
  tapeCounts,
  type DabanHalf,
  type DabanRawPoint,
  type DabanSlotSource,
  type SealRow,
  type SessionPhase,
  type TapeCounts,
} from "@/lib/ma/daban-temperature"

const STORE_VERSION = 1
const HISTORY_DAYS = 40
const KEEP_DAYS = 80
const MEM_MS = 15_000
const POOL_REFERER = "https://quote.eastmoney.com/ztb/"
const QQ_REFERER = "https://gu.qq.com/"
const UT = "7eea3edcaed734bea9cbfc24409ed989"

export type DabanTemperaturePayload = {
  clock: string
  phase: SessionPhase
  indexName: string
  points: DabanRawPoint[]
}

type Slot = {
  sealed: number
  boards: number
  first: number
  height: number
  multi: number
  broken: number
  sealRate: number | null
  promo: number | null
  amountYi: number | null
  indexPct: number | null
  source: DabanSlotSource
  asOf: string | null
  codes?: string[]
}

type Store = {
  version: number
  slots: Record<string, { am?: Slot; pm?: Slot }>
}

type Bar = { date: string; hhmm: string; close: number; volume: number }
type MinutePoint = { hhmm: string; price: number; amount: number }
type MinuteBook = { date: string; prev: number; points: MinutePoint[] }

const EMPTY_STORE: Store = { version: STORE_VERSION, slots: {} }
const BARS_MS = 10 * 60 * 1000

type TempBox = {
  memory: { at: number; data: DabanTemperaturePayload } | null
  inflight: Promise<DabanTemperaturePayload> | null
  bars: Map<string, { at: number; bars: Bar[] }>
}

function tempBox(): TempBox {
  const g = globalThis as typeof globalThis & { __dabanTemperature?: TempBox }
  if (!g.__dabanTemperature) g.__dabanTemperature = { memory: null, inflight: null, bars: new Map() }
  return g.__dabanTemperature
}

function storePath(): string {
  return path.join(process.cwd(), "data", "runtime", "daban-temperature.json")
}

function readStore(): Store {
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath(), "utf8")) as Store
    if (parsed.version !== STORE_VERSION || !parsed.slots || typeof parsed.slots !== "object") return { ...EMPTY_STORE, slots: {} }
    return parsed
  } catch {
    return { version: STORE_VERSION, slots: {} }
  }
}

function writeStore(store: Store) {
  const file = storePath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(store))
  fs.renameSync(tmp, file)
}

function ymdCompact(date: string): string {
  return date.replace(/-/g, "")
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function round4(value: number | null): number | null {
  return value == null ? null : Math.round(value * 10000) / 10000
}

function slotFromCounts(counts: TapeCounts, source: DabanSlotSource, asOf: string, keepCodes: boolean): Slot {
  return {
    sealed: counts.sealed,
    boards: counts.boards,
    first: counts.first,
    height: counts.height,
    multi: counts.multi,
    broken: counts.broken,
    sealRate: round4(counts.sealRate),
    promo: round4(counts.promo),
    amountYi: null,
    indexPct: null,
    source,
    asOf,
    ...(keepCodes ? { codes: counts.codes } : {}),
  }
}

function mapPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      await fn(items[index] as T)
    }
  })
  return Promise.all(workers).then(() => undefined)
}

function asRows(json: unknown): { total: number; rows: SealRow[] } {
  const data = (json as { data?: { tc?: number; pool?: unknown[] } | null } | null)?.data
  const pool = Array.isArray(data?.pool) ? data.pool : []
  const rows: SealRow[] = []
  for (const item of pool) {
    if (!item || typeof item !== "object") continue
    const row = item as { c?: unknown; lbc?: unknown; fbt?: unknown; lbt?: unknown; zbc?: unknown }
    const code = String(row.c ?? "")
    if (!/^\d{6}$/.test(code)) continue
    rows.push({
      code,
      lbc: Number(row.lbc) || 0,
      fbt: Number(row.fbt) || 0,
      lbt: Number(row.lbt) || 0,
      zbc: Number(row.zbc) || 0,
    })
  }
  return { total: Number(data?.tc) || rows.length, rows }
}

async function fetchPool(kind: "ZT" | "ZB", ymd: string): Promise<SealRow[]> {
  const rows: SealRow[] = []
  const seen = new Set<string>()
  let total = Number.POSITIVE_INFINITY
  for (let page = 0; page < 6 && rows.length < total; page += 1) {
    const url =
      `https://push2ex.eastmoney.com/getTopic${kind}Pool` +
      `?ut=${UT}&dpt=wz.ztzt&Pageindex=${page}&pagesize=1000&sort=fbt:asc&date=${ymd}`
    const json = await curlJson(url, POOL_REFERER, { timeoutSec: 20, attempts: 2 })
    const parsed = asRows(json)
    total = parsed.total
    if (!parsed.rows.length) break
    for (const row of parsed.rows) {
      if (seen.has(row.code)) continue
      seen.add(row.code)
      rows.push(row)
    }
    if (parsed.rows.length < 1000) break
  }
  return rows
}

function parseM30(json: unknown, code: string): Bar[] {
  const rows = (json as { data?: Record<string, { m30?: unknown[] }> }).data?.[code]?.m30
  if (!Array.isArray(rows)) return []
  const out: Bar[] = []
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 6) continue
    const stamp = String(row[0] ?? "")
    if (!/^\d{12}$/.test(stamp)) continue
    const close = Number(row[2])
    const volume = Number(row[5])
    if (!Number.isFinite(close) || !Number.isFinite(volume)) continue
    out.push({
      date: `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`,
      hhmm: stamp.slice(8),
      close,
      volume,
    })
  }
  return out
}

async function loadM30(code: string): Promise<Bar[]> {
  const hit = tempBox().bars.get(code)
  if (hit && Date.now() - hit.at < BARS_MS) return hit.bars
  const url = `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/kline/mkline?param=${code},m30,,320`
  const json = await curlJson(url, QQ_REFERER, { timeoutSec: 20, attempts: 2 })
  const bars = parseM30(json, code)
  if (bars.length) tempBox().bars.set(code, { at: Date.now(), bars })
  return bars
}

function parseMinute(json: unknown, code: string): MinuteBook | null {
  const node = (json as {
    data?: Record<string, { data?: { data?: unknown; date?: unknown }; qt?: Record<string, unknown[]> }>
  }).data?.[code]
  const lines = node?.data?.data
  const stamp = String(node?.data?.date ?? "")
  if (!Array.isArray(lines) || !/^\d{8}$/.test(stamp)) return null
  const prev = Number(node?.qt?.[code]?.[4])
  const points: MinutePoint[] = []
  for (const line of lines) {
    const parts = String(line).trim().split(/\s+/)
    if (parts.length < 4 || !/^\d{4}$/.test(parts[0] ?? "")) continue
    const price = Number(parts[1])
    const amount = Number(parts[3])
    if (!Number.isFinite(price) || !Number.isFinite(amount)) continue
    points.push({ hhmm: parts[0] ?? "", price, amount })
  }
  if (!points.length || !Number.isFinite(prev) || prev <= 0) return null
  return {
    date: `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`,
    prev,
    points,
  }
}

async function loadMinute(code: string): Promise<MinuteBook | null> {
  try {
    const url = `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/minute/query?code=${code}`
    const json = await curlJson(url, QQ_REFERER, { timeoutSec: 15, attempts: 1 })
    return parseMinute(json, code)
  } catch (err) {
    console.warn("[daban-temperature] minute", code, err instanceof Error ? err.message : err)
    return null
  }
}

function atMinute(book: MinuteBook, hhmm: string): MinutePoint | null {
  let found: MinutePoint | null = null
  for (const point of book.points) {
    if (point.hhmm <= hhmm) found = point
    else break
  }
  return found
}

function barsOn(bars: Bar[], date: string): Bar[] {
  return bars.filter((bar) => bar.date === date)
}

function closeAt(bars: Bar[], date: string, hhmm: string): number | null {
  const bar = bars.find((item) => item.date === date && item.hhmm === hhmm)
  return bar ? bar.close : null
}

function volumeThrough(bars: Bar[], date: string, hhmm: string | null): number {
  return barsOn(bars, date)
    .filter((bar) => hhmm == null || bar.hhmm <= hhmm)
    .reduce((sum, bar) => sum + bar.volume, 0)
}

function tradingDates(bars: Bar[]): string[] {
  return [...new Set(bars.map((bar) => bar.date))].sort()
}

function previousTradingDate(dates: string[], date: string): string | null {
  const index = dates.indexOf(date)
  if (index > 0) return dates[index - 1] ?? null
  let prev: string | null = null
  for (const item of dates) {
    if (item < date) prev = item
    else break
  }
  return prev
}

function yesterdayCodes(store: Store, dates: string[], date: string): Set<string> {
  const prev = previousTradingDate(dates, date)
  const codes = prev ? store.slots[prev]?.pm?.codes : undefined
  return new Set(codes ?? [])
}

function morningLocked(slot: Slot | undefined): boolean {
  return slot?.source === "snapshot" && (slot.asOf ?? "") >= "11:30"
}

function needsHistory(store: Store, date: string): boolean {
  const slot = store.slots[date]
  if (!slot?.pm || slot.pm.source !== "close") return true
  return !slot.am
}

async function loadAmountYi(from: string, to: string): Promise<Map<string, number>> {
  const rows = await query<{ trade_date: string; total_amount: number | null }>(
    `SELECT trade_date::text AS trade_date, total_amount::float8 AS total_amount
     FROM derived_ashare_market_breadth_daily
     WHERE trade_date >= $1::date AND trade_date <= $2::date`,
    [from, to],
  )
  const out = new Map<string, number>()
  for (const row of rows) {
    const yi = amountToYi(Number(row.total_amount))
    if (yi != null) out.set(String(row.trade_date).slice(0, 10), yi)
  }
  return out
}

function changePct(close: number | null, prev: number | null): number | null {
  if (close == null || prev == null || !(prev > 0)) return null
  return round2((close / prev - 1) * 100)
}

function applyBarMarket(
  slot: Slot,
  date: string,
  half: DabanHalf,
  sh: Bar[],
  sz: Bar[],
  shPrev: number | null,
  szPrev: number | null,
  dayAmount: number | null,
  keepIndex: boolean,
) {
  const hhmm = half === "am" ? "1130" : "1500"
  const nextIndex = averageChange(changePct(closeAt(sh, date, hhmm), shPrev), changePct(closeAt(sz, date, hhmm), szPrev))
  if (nextIndex != null && (!keepIndex || slot.indexPct == null)) slot.indexPct = nextIndex
  if (slot.amountYi != null || dayAmount == null) return
  if (half === "pm") {
    slot.amountYi = dayAmount
    return
  }
  const part = volumeThrough(sh, date, "1130") + volumeThrough(sz, date, "1130")
  const all = volumeThrough(sh, date, null) + volumeThrough(sz, date, null)
  slot.amountYi = splitCumulative(dayAmount, part, all)
}

function minuteChange(book: MinuteBook | null, hhmm: string): number | null {
  if (!book) return null
  const point = atMinute(book, hhmm)
  if (!point) return null
  return round2((point.price / book.prev - 1) * 100)
}

function applyMinuteMarket(slot: Slot, sh: MinuteBook | null, sz: MinuteBook | null, hhmm: string) {
  const nextIndex = averageChange(minuteChange(sh, hhmm), minuteChange(sz, hhmm))
  if (nextIndex != null) slot.indexPct = nextIndex
  if (!sh || !sz) return
  const shPoint = atMinute(sh, hhmm)
  const szPoint = atMinute(sz, hhmm)
  if (!shPoint || !szPoint) return
  const yi = (shPoint.amount + szPoint.amount) / 1e8
  if (yi >= 1 && yi <= 80000) slot.amountYi = Math.round(yi * 10) / 10
}

function prevCloseMap(bars: Bar[], dates: string[]): Map<string, number> {
  const out = new Map<string, number>()
  for (let i = 1; i < dates.length; i += 1) {
    const prev = dates[i - 1]
    const date = dates[i]
    if (!prev || !date) continue
    const close = closeAt(bars, prev, "1500") ?? barsOn(bars, prev).at(-1)?.close ?? null
    if (close != null) out.set(date, close)
  }
  return out
}

function prune(store: Store, dates: string[]) {
  const keep = new Set(dates.slice(-KEEP_DAYS))
  for (const date of Object.keys(store.slots)) {
    if (!keep.has(date)) delete store.slots[date]
  }
}

function toPoint(date: string, half: DabanHalf, slot: Slot, live: boolean): DabanRawPoint {
  return {
    date,
    half,
    label: slotLabel(date, half),
    live,
    sealed: slot.sealed,
    boards: slot.boards,
    first: slot.first,
    height: slot.height,
    multi: slot.multi,
    broken: slot.broken,
    sealRate: slot.sealRate,
    promo: slot.promo,
    amountYi: slot.amountYi,
    indexPct: slot.indexPct,
    source: slot.source,
    asOf: slot.asOf,
  }
}

function payloadFrom(store: Store, dates: string[], clock: { date: string; hhmm: string }, phase: SessionPhase): DabanTemperaturePayload {
  const window = dates.slice(-HISTORY_DAYS)
  const points: DabanRawPoint[] = []
  for (const date of window) {
    const slot = store.slots[date]
    if (!slot) continue
    const liveAm = date === clock.date && phase === "morning"
    const livePm = date === clock.date && phase === "afternoon"
    if (slot.am && hasLimitTape(slot.am)) points.push(toPoint(date, "am", slot.am, liveAm))
    const showPm = slot.pm && hasLimitTape(slot.pm) && (date !== clock.date || (phase !== "morning" && phase !== "lunch"))
    if (showPm && slot.pm) points.push(toPoint(date, "pm", slot.pm, livePm))
  }
  return { clock: `${clock.date} ${clock.hhmm}`, phase, indexName: "指数", points }
}

async function compute(): Promise<DabanTemperaturePayload> {
  const clock = shanghaiClock()
  const phase = sessionPhase(clock.minutes)
  const store = readStore()
  let shBars: Bar[] = []
  let szBars: Bar[] = []
  try {
    ;[shBars, szBars] = await Promise.all([loadM30("sh000001"), loadM30("sz399001")])
  } catch (err) {
    console.warn("[daban-temperature] 30-min bars", err instanceof Error ? err.message : err)
    if (Object.keys(store.slots).length) return payloadFrom(store, Object.keys(store.slots).sort(), clock, phase)
    throw err
  }

  const dates = tradingDates(shBars)
  const history = dates.filter((date) => date < clock.date && needsHistory(store, date))
  const fetched = new Map<string, { zt: SealRow[]; zb: SealRow[] }>()
  if (history.length) {
    console.info(`[daban-temperature] backfill ${history.length} days`)
    await mapPool(history, 5, async (date) => {
      try {
        const [zt, zb] = await Promise.all([fetchPool("ZT", ymdCompact(date)), fetchPool("ZB", ymdCompact(date))])
        fetched.set(date, { zt, zb })
      } catch (err) {
        console.warn("[daban-temperature] pool", date, err instanceof Error ? err.message : err)
      }
    })
    for (const date of history) {
      const pools = fetched.get(date)
      if (!pools) continue
      const sealedSet = new Set(pools.zt.map((row) => row.code))
      const zb = pools.zb.filter((row) => !sealedSet.has(row.code))
      const yesterday = yesterdayCodes(store, dates, date)
      const current = store.slots[date] ?? {}
      if (!morningLocked(current.am)) {
        const sealed = pools.zt.filter(heldThroughMorning)
        const broken = zb.filter(brokeInMorning).length
        current.am = slotFromCounts(tapeCounts(sealed, broken, yesterday), "reconstructed", "11:30", false)
      }
      const pm = slotFromCounts(tapeCounts(pools.zt, zb.length, yesterday), "close", "15:00", true)
      current.pm = pm
      store.slots[date] = current
    }
  }

  if (phase !== "before") {
    try {
      const ymd = ymdCompact(clock.date)
      const [zt, zb, shMin, szMin] = await Promise.all([
        fetchPool("ZT", ymd),
        fetchPool("ZB", ymd),
        loadMinute("sh000001"),
        loadMinute("sz399001"),
      ])
      if (zt.length || zb.length) {
        const shBook = shMin?.date === clock.date ? shMin : null
        const szBook = szMin?.date === clock.date ? szMin : null
        const sealedSet = new Set(zt.map((row) => row.code))
        const openBoards = zb.filter((row) => !sealedSet.has(row.code))
        const yesterday = yesterdayCodes(store, dates, clock.date)
        const current = store.slots[clock.date] ?? {}
        const amHhmm = phase === "morning" ? clock.hhmm.replace(":", "") : "1130"
        const pmHhmm = phase === "afternoon" ? clock.hhmm.replace(":", "") : "1500"
        const liveMorning = phase === "morning" || phase === "lunch"
        if (liveMorning || !morningLocked(current.am)) {
          const sealed = liveMorning ? zt : zt.filter(heldThroughMorning)
          const broken = liveMorning ? openBoards.length : openBoards.filter(brokeInMorning).length
          const source: DabanSlotSource = liveMorning ? "snapshot" : "reconstructed"
          current.am = slotFromCounts(tapeCounts(sealed, broken, yesterday), source, liveMorning ? clock.hhmm : "11:30", false)
          applyMinuteMarket(current.am, shBook, szBook, amHhmm)
        } else if (current.am) {
          applyMinuteMarket(current.am, shBook, szBook, "1130")
        }
        if (phase === "afternoon" || phase === "after") {
          const source: DabanSlotSource = phase === "after" ? "close" : "snapshot"
          current.pm = slotFromCounts(tapeCounts(zt, openBoards.length, yesterday), source, phase === "after" ? "15:00" : clock.hhmm, true)
          applyMinuteMarket(current.pm, shBook, szBook, pmHhmm)
        }
        store.slots[clock.date] = current
        if (!dates.includes(clock.date)) dates.push(clock.date)
      }
    } catch (err) {
      console.warn("[daban-temperature] today", err instanceof Error ? err.message : err)
    }
  }

  const sorted = [...new Set([...dates, ...Object.keys(store.slots)])].sort()
  let amounts = new Map<string, number>()
  const from = sorted[0]
  const to = sorted[sorted.length - 1]
  if (from && to) {
    try {
      amounts = await loadAmountYi(from, to)
    } catch (err) {
      console.warn("[daban-temperature] amount", err instanceof Error ? err.message || String(err) : err)
    }
  }
  const shPrev = prevCloseMap(shBars, tradingDates(shBars))
  const szPrev = prevCloseMap(szBars, tradingDates(szBars))
  for (const date of sorted) {
    const slot = store.slots[date]
    if (!slot) continue
    const dayAmount = date === clock.date ? null : (amounts.get(date) ?? null)
    const keepIndex = date === clock.date
    const previousSh = shPrev.get(date) ?? null
    const previousSz = szPrev.get(date) ?? null
    if (slot.am) applyBarMarket(slot.am, date, "am", shBars, szBars, previousSh, previousSz, dayAmount, keepIndex)
    if (slot.pm) applyBarMarket(slot.pm, date, "pm", shBars, szBars, previousSh, previousSz, dayAmount, keepIndex)
  }

  prune(store, sorted)
  try {
    writeStore(store)
  } catch (err) {
    console.warn("[daban-temperature] snapshot write", err instanceof Error ? err.message : err)
  }
  return payloadFrom(store, sorted, clock, phase)
}

function snapshotFromStore(): DabanTemperaturePayload | null {
  const store = readStore()
  const dates = Object.keys(store.slots).sort()
  if (!dates.length) return null
  const clock = shanghaiClock()
  const data = payloadFrom(store, dates, clock, sessionPhase(clock.minutes))
  return data.points.length ? data : null
}

function beginCompute(): Promise<DabanTemperaturePayload> {
  const box = tempBox()
  if (box.inflight) return box.inflight
  const run = compute()
    .then((data) => {
      box.memory = { at: Date.now(), data }
      return data
    })
    .finally(() => {
      if (box.inflight === run) box.inflight = null
    })
  box.inflight = run
  return run
}

/** Page reads return the last snapshot immediately. A follower waits for the refresh. */
export function readDabanTemperature(force = false): Promise<{ data: DabanTemperaturePayload; stale: boolean }> {
  const box = tempBox()
  if (!force && box.memory && Date.now() - box.memory.at < MEM_MS) {
    return Promise.resolve({ data: box.memory.data, stale: false })
  }
  if (!force && box.inflight) return box.inflight.then((data) => ({ data, stale: false }))
  const snap = force ? null : box.memory?.data ?? snapshotFromStore()
  const run = beginCompute()
  if (snap) return Promise.resolve({ data: snap, stale: true })
  return run.then((data) => ({ data, stale: false }))
}

export function loadDabanTemperature(force = false): Promise<DabanTemperaturePayload> {
  return readDabanTemperature(force).then((result) => result.data)
}
