import { NextResponse } from "next/server"
import { query } from "@/lib/db"
import { parseMomBookId } from "@/lib/ma/mom-book"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function parseNum(v: string | null | undefined): number {
  if (!v) return 0
  const clean = String(v).replace(/[,%\s]/g, "").trim()
  const n = parseFloat(clean)
  return isNaN(n) ? 0 : n
}

export async function GET(req: Request) {
  try {
    const searchParams = new URL(req.url).searchParams
    const book = parseMomBookId(searchParams.get("book"))
    if (book === false) {
      return NextResponse.json({ ok: false, error: "无效产品" }, { status: 400 })
    }
    const includeAccountDays = searchParams.get("accountDays") === "1"

    const dayRows = await query<{ date: string; account: string; day_net: string | null }>(
      `SELECT
         "交易日期"::date::text AS date,
         "账户" AS account,
         (
           COALESCE((NULLIF(REPLACE(REPLACE(COALESCE("当日盈亏", ''), ',', ''), ' ', ''), ''))::numeric, 0)
           - COALESCE((NULLIF(REPLACE(REPLACE(COALESCE("当日手续费", ''), ',', ''), ' ', ''), ''))::numeric, 0)
           + COALESCE((NULLIF(REPLACE(REPLACE(COALESCE("权利金收入", ''), ',', ''), ' ', ''), ''))::numeric, 0)
           - COALESCE((NULLIF(REPLACE(REPLACE(COALESCE("权利金支出", ''), ',', ''), ' ', ''), ''))::numeric, 0)
         )::text AS day_net
       FROM mom_daily_reports
       WHERE "交易日期" IS NOT NULL
         AND ($1::text IS NULL OR lower("账户") LIKE $1 || '%')
       ORDER BY "交易日期"::date, "账户"`,
      [book],
    )

    if (dayRows.length === 0) {
      return NextResponse.json({ ok: true, rows: [], notYetRun: true })
    }

    const days = new Map<string, Array<{ account: string; dayNet: number }>>()
    for (const row of dayRows) {
      const list = days.get(row.date) ?? []
      list.push({ account: row.account, dayNet: parseNum(row.day_net) })
      days.set(row.date, list)
    }

    const dates = Array.from(days.keys()).sort()
    const cumByAccount = new Map<string, number>()
    const ascending: Array<{ date: string; profit: number; loss: number }> = []

    for (const date of dates) {
      for (const row of days.get(date) ?? []) {
        cumByAccount.set(row.account, (cumByAccount.get(row.account) ?? 0) + row.dayNet)
      }

      let profit = 0
      let loss = 0
      for (const cumNetPnl of cumByAccount.values()) {
        if (cumNetPnl > 0) profit += cumNetPnl
        else if (cumNetPnl < 0) loss += cumNetPnl
      }
      ascending.push({ date, profit, loss })
    }

    return NextResponse.json({
      ok: true,
      rows: ascending.reverse(),
      ...(includeAccountDays
        ? {
            accountDays: dayRows.map((row) => ({
              date: row.date,
              account: row.account,
              dayNet: parseNum(row.day_net),
            })),
          }
        : {}),
    })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes("mom_daily_reports") || msg.includes("does not exist")) {
      return NextResponse.json({ ok: true, rows: [], notYetRun: true })
    }
    return NextResponse.json({ ok: false, error: msg }, { status: 500 })
  }
}
