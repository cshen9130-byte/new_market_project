import { NextResponse } from "next/server"
import { parseMomBookId } from "@/lib/ma/mom-book"
import { findStaleCache, readCache, writeCache } from "@/lib/server/mom-cache-key"
import { momBookAlsRun } from "@/lib/server/mom-sub-account"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** File name stem. Nightly ETL and the MOM import job write today's file. */
export const QUANT_POSITIONS_CACHE_KEY = "quant-positions-v2"
const FILE_KEY = `mom__${QUANT_POSITIONS_CACHE_KEY}`

const cacheHeaders = {
  "Cache-Control": "no-cache",
  "X-Mom-Cache": "hit",
}

export async function GET(req: Request) {
  const url = new URL(req.url)
  const bookParsed = parseMomBookId(url.searchParams.get("book") ?? req.headers.get("x-mom-book"))
  if (bookParsed === false) {
    return NextResponse.json({ ok: false, error: "无效产品" }, { status: 400 })
  }
  const fileKey = bookParsed ? `${FILE_KEY}_book=${bookParsed}` : FILE_KEY
  const nocache = url.searchParams.get("nocache") === "1"
  const raw = url.searchParams.get("date")?.trim() || null
  if (raw && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return NextResponse.json({ ok: false, error: "date 需要 YYYY-MM-DD" }, { status: 400 })
  }
  // The button always asks for the latest day. That payload is today's file.
  // A dated request is a one-off and is not stored over the daily snapshot.
  // A missing today-file is recomputed. Serving an older file here left the
  // page on 2026-11-19 after the evening job deleted the current snapshot.
  const cacheable = !raw
  if (cacheable && !nocache) {
    const cached = readCache(fileKey)
    if (cached) {
      return NextResponse.json(cached, { headers: cacheHeaders })
    }
  }
  try {
    const { loadQuantPositionExposure } = await import("@/lib/server/quant-position-snapshot")
    const exposure = bookParsed
      ? await momBookAlsRun(bookParsed, () => loadQuantPositionExposure(raw))
      : await loadQuantPositionExposure(raw)
    const body = { ok: true, ...exposure }
    if (cacheable) writeCache(fileKey, body)
    return NextResponse.json(body, { headers: { "X-Mom-Cache": "miss" } })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes("does not exist") || msg.includes("不存在")) {
      return NextResponse.json({
        ok: true,
        date: null,
        sectors: [],
        rows: [],
        total: { nets: {}, longs: {}, shorts: {}, net: 0, gross: 0, dailyPnl: null },
        conflicts: [],
        bullets: [],
        footnotes: ["持仓表尚未导入。"],
      })
    }
    console.error("[quant-positions]", err)
    if (cacheable && !nocache) {
      const stale = findStaleCache("mom", QUANT_POSITIONS_CACHE_KEY, bookParsed ? `_book=${bookParsed}` : "", "")
      if (stale) {
        return NextResponse.json(stale.data, { headers: { ...cacheHeaders, "X-Mom-Cache": "stale" } })
      }
    }
    return NextResponse.json({ ok: false, error: msg }, { status: 500 })
  }
}
