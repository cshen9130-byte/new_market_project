import { NextResponse } from "next/server"
import { query } from "@/lib/db"
import { withMomCache } from "@/lib/server/mom-cache"
import { momNhciFreshnessToken } from "@/lib/server/mom-nhci-freshness"
import { momBookUsesMotherFundNav } from "@/lib/ma/mom-book"
import { getMomBookPrefix, getMomSubAccountId } from "@/lib/server/mom-sub-account"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function parseNum(v: unknown): number {
  if (v == null) return 0
  const clean = String(v).replace(/[,%\s]/g, "").trim()
  const n = parseFloat(clean)
  return isNaN(n) ? 0 : n
}

export interface NavPoint {
  date: string
  nav: number
  cumCapital: number
  dailyReturn: number
  netFlow: number
  pnl: number
}

interface TurnoverPoint {
  date: string
  turnoverPct: number
}

interface HoldingPoint {
  date: string
  avgHoldingDays: number
  closeCount: number
}

const numCol = (col: string) =>
  `COALESCE(NULLIF(REPLACE(REPLACE(COALESCE("${col}", ''), ',', ''), ' ', ''), '')::numeric, 0)`

/** One MOM sub-account. Capital is that account's 上日结存 / 当日存取合计, not the mother-fund subscriptions. */
async function scopedSubAccountNav(req: Request) {
  try {
    const { searchParams } = new URL(req.url)
    const productCode = searchParams.get("product_code")?.trim().toUpperCase() || null

    const rows = await query<{
      date: string
      daily_pnl: string
      daily_equity: string
      net_flow: string
      opening: string
    }>(
      `SELECT
         "交易日期"::text AS date,
         SUM(
           ${numCol("当日盈亏")}
           - ${numCol("当日手续费")}
           + ${numCol("权利金收入")}
           - ${numCol("权利金支出")}
         )::text AS daily_pnl,
         SUM(${numCol("客户权益")})::text AS daily_equity,
         SUM(${numCol("当日存取合计")})::text AS net_flow,
         SUM(${numCol("上日结存")})::text AS opening
       FROM mom_daily_reports
       GROUP BY "交易日期"
       ORDER BY "交易日期"`,
    )

    let turnoverRows: Array<{ date: string; turnover_amount: string }> = []
    try {
      const turnoverParams: unknown[] = []
      const turnoverFilter = productCode ? `WHERE UPPER(TRIM("品种"::text)) = $1` : ""
      if (productCode) turnoverParams.push(productCode)
      turnoverRows = await query<{ date: string; turnover_amount: string }>(
        `SELECT "交易日期"::text AS date, SUM(${numCol("成交额")})::text AS turnover_amount
         FROM mom_summary_details
         ${turnoverFilter}
         GROUP BY "交易日期"
         ORDER BY "交易日期"`,
        turnoverParams.length > 0 ? turnoverParams : undefined,
      )
    } catch {
      turnoverRows = []
    }

    let holdingRows: Array<{ date: string; avg_holding_days: string; close_count: string }> = []
    try {
      const holdingParams: unknown[] = []
      const holdingFilter = productCode ? `AND UPPER(TRIM("合约"::text)) ~ ('^' || $1 || '[0-9]')` : ""
      if (productCode) holdingParams.push(productCode)
      holdingRows = await query<{ date: string; avg_holding_days: string; close_count: string }>(
        `SELECT
           "交易日期"::text AS date,
           AVG(GREATEST(("交易日期"::date - "开仓日期"::date), 0))::text AS avg_holding_days,
           COUNT(*)::text AS close_count
         FROM mom_close_details
         WHERE "交易日期" IS NOT NULL
           AND "开仓日期" IS NOT NULL
           ${holdingFilter}
         GROUP BY "交易日期"
         ORDER BY "交易日期"`,
        holdingParams.length > 0 ? holdingParams : undefined,
      )
    } catch {
      holdingRows = []
    }

    const turnoverMap = new Map<string, number>()
    for (const row of turnoverRows) turnoverMap.set(row.date, parseNum(row.turnover_amount))

    let cumulativeCapital = 0
    let nav = 1
    let seeded = false
    const data: NavPoint[] = []
    const turnoverSeries: TurnoverPoint[] = []

    for (const row of rows) {
      const pnl = parseNum(row.daily_pnl)
      const netFlow = parseNum(row.net_flow)
      const equity = parseNum(row.daily_equity)
      const opening = parseNum(row.opening)
      if (!seeded) {
        const implied = equity - pnl - netFlow
        cumulativeCapital = opening > 0 ? opening : implied > 0 ? implied : Math.max(equity, 0)
        seeded = true
      }
      const dailyReturn = cumulativeCapital > 0 ? pnl / cumulativeCapital : 0
      nav = nav * (1 + dailyReturn)
      cumulativeCapital = cumulativeCapital + netFlow + pnl
      data.push({
        date: row.date,
        nav: Math.round(nav * 1e6) / 1e6,
        cumCapital: Math.round(cumulativeCapital),
        dailyReturn: Math.round(dailyReturn * 1e6) / 1e6,
        netFlow: Math.round(netFlow),
        pnl: Math.round(pnl),
      })
      const turnoverAmount = turnoverMap.get(row.date) ?? 0
      if (equity > 0 && turnoverAmount > 0) {
        turnoverSeries.push({
          date: row.date,
          turnoverPct: Math.round((turnoverAmount / equity) * 1e6) / 1e6,
        })
      }
    }

    const holdingSeries: HoldingPoint[] = holdingRows
      .map((row) => ({
        date: row.date,
        avgHoldingDays: parseNum(row.avg_holding_days),
        closeCount: Math.round(parseNum(row.close_count)),
      }))
      .filter((row) => row.avgHoldingDays > 0 && row.closeCount > 0)

    return NextResponse.json({ ok: true, data, turnoverSeries, holdingSeries })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes("does not exist") || msg.includes("mom_daily_reports")) {
      return NextResponse.json({ ok: true, data: [], notYetRun: true })
    }
    return NextResponse.json({ ok: false, error: msg }, { status: 500 })
  }
}

async function _GET(req: Request) {
  // 如川套利 has no 荣熙恒盈 subscription book. Its NAV is the rc accounts' own equity.
  if (getMomSubAccountId() || !momBookUsesMotherFundNav(getMomBookPrefix())) return scopedSubAccountNav(req)
  try {
    const { searchParams } = new URL(req.url)
    const productCode = searchParams.get("product_code") || null
    const normalizedProductCode = productCode?.trim().toUpperCase() || null

    await query(`
      CREATE TABLE IF NOT EXISTS mom_manual_capital_flows (
        id          BIGSERIAL PRIMARY KEY,
        flow_date   DATE            NOT NULL,
        direction   VARCHAR(8)      NOT NULL CHECK (direction IN ('in', 'out')),
        flow_value  NUMERIC(20, 2)  NOT NULL CHECK (flow_value > 0),
        net_flow    NUMERIC(20, 2)  NOT NULL,
        note        VARCHAR(200),
        created_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
      )
    `)

    // ── 1. Capital flows from mom_fund_transactions ──────────────────────
    // Inflows  (申购/认购): confirmed_amount is net investment (fees already
    //   go to distributor before reaching fund). Subtract fees for safety in
    //   case any TA export has confirmed_amount as gross.
    // Outflows (赎回/分红): total money leaving fund =
    //   confirmed_amount (to investor) + handling_fee + performance_fee (to manager)
    //   = total_confirmed_amount. DB confirms:
    //     赎回 row: confirmed=500000, fees=49493, total=549493
    //     分红 row: confirmed=0,      fees=474424, total=474424
    // 分红方式变更 rows are excluded (admin record, all amounts zero).
    const txParams: unknown[] = []
    const txExtraWhere = productCode
      ? (txParams.push(productCode), `AND product_code = $${txParams.length}`)
      : ""

    const includeManualFlows = !normalizedProductCode
    const capitalFlowRows = await query<{ date: string; net_flow: string }>(
      `WITH imported_flows AS (
         SELECT
           confirmation_date::date AS date,
           SUM(
             CASE
               WHEN transaction_type IN ('认购确认', '申购确认') THEN
                 COALESCE(confirmed_amount, 0)
                 - COALESCE(handling_fee, 0)
                 - COALESCE(performance_fee, 0)
               WHEN transaction_type IN ('赎回确认', '分红确认') THEN
                 -(COALESCE(confirmed_amount, 0)
                 + COALESCE(handling_fee, 0)
                 + COALESCE(performance_fee, 0))
               ELSE 0
             END
           ) AS net_flow
         FROM mom_fund_transactions
         WHERE transaction_type IN ('认购确认', '申购确认', '赎回确认', '分红确认')
           AND confirmation_date IS NOT NULL
           ${txExtraWhere}
         GROUP BY confirmation_date::date
       )
       ${includeManualFlows ? `, manual_flows AS (
         SELECT flow_date::date AS date, SUM(net_flow) AS net_flow
         FROM mom_manual_capital_flows
         GROUP BY flow_date::date
       )` : ""}
       SELECT
         date::text AS date,
         SUM(net_flow)::text AS net_flow
       FROM (
         SELECT date, net_flow FROM imported_flows
         ${includeManualFlows ? "UNION ALL SELECT date, net_flow FROM manual_flows" : ""}
       ) flows
       GROUP BY date
       ORDER BY date`,
      txParams.length > 0 ? txParams : undefined,
    )

    // ── 2. Aggregate daily PnL from mom_daily_reports ───────────────────
    // pnl = 当日盈亏 - 当日手续费 + 权利金收入 - 权利金支出
    const numExpr = (col: string) =>
      `COALESCE(NULLIF(REPLACE(REPLACE(COALESCE("${col}", ''), ',', ''), ' ', ''), '')::numeric, 0)`

    const pnlRows = await query<{ date: string; daily_pnl: string; daily_equity: string }>(
      `SELECT
         "交易日期"::text AS date,
         SUM(
           ${numExpr("当日盈亏")}
           - ${numExpr("当日手续费")}
           + ${numExpr("权利金收入")}
           - ${numExpr("权利金支出")}
         )::text AS daily_pnl,
         SUM(${numExpr("客户权益")})::text AS daily_equity
       FROM mom_daily_reports
       GROUP BY "交易日期"
       ORDER BY "交易日期"`,
    )

    let turnoverRows: Array<{ date: string; turnover_amount: string }> = []
    try {
      const turnoverParams: unknown[] = []
      const turnoverFilter = normalizedProductCode
        ? `WHERE UPPER(TRIM("品种"::text)) = $1`
        : ""
      if (normalizedProductCode) {
        turnoverParams.push(normalizedProductCode)
      }

      turnoverRows = await query<{ date: string; turnover_amount: string }>(
        `SELECT
           "交易日期"::text AS date,
           SUM(${numExpr("成交额")})::text AS turnover_amount
         FROM mom_summary_details
         ${turnoverFilter}
         GROUP BY "交易日期"
         ORDER BY "交易日期"`,
        turnoverParams.length > 0 ? turnoverParams : undefined,
      )
    } catch {
      turnoverRows = []
    }

    let holdingRows: Array<{ date: string; avg_holding_days: string; close_count: string }> = []
    try {
      const holdingParams: unknown[] = []
      const holdingFilter = normalizedProductCode
        ? `AND UPPER(TRIM("合约"::text)) ~ ('^' || $1 || '[0-9]')`
        : ""
      if (normalizedProductCode) {
        holdingParams.push(normalizedProductCode)
      }

      holdingRows = await query<{ date: string; avg_holding_days: string; close_count: string }>(
        `SELECT
           "交易日期"::text AS date,
           AVG(GREATEST(("交易日期"::date - "开仓日期"::date), 0))::text AS avg_holding_days,
           COUNT(*)::text AS close_count
         FROM mom_close_details
         WHERE "交易日期" IS NOT NULL
           AND "开仓日期" IS NOT NULL
           ${holdingFilter}
         GROUP BY "交易日期"
         ORDER BY "交易日期"`,
        holdingParams.length > 0 ? holdingParams : undefined,
      )
    } catch {
      holdingRows = []
    }

    // ── 3. Merge & compute NAV curve ─────────────────────────────────────
    const flowMap = new Map<string, number>()
    for (const row of capitalFlowRows) {
      flowMap.set(row.date, parseNum(row.net_flow))
    }
    const pnlMap = new Map<string, number>()
    const equityMap = new Map<string, number>()
    for (const row of pnlRows) {
      pnlMap.set(row.date, parseNum(row.daily_pnl))
      equityMap.set(row.date, parseNum(row.daily_equity))
    }

    // Exclude guoxin (guosen account 665300200077) from total NAV/pnl/equity.
    // We subtract daily guoxin pnl from the aggregated pnl and use guoxin equity
    // as a daily capital offset so the displayed total capital excludes guoxin.
    const guoxinPnlMap = new Map<string, number>()
    const guoxinEquityMap = new Map<string, number>()
    try {
      const guoxinRows = await query<{ date: string; daily_pnl: string; equity: string }>(
        `SELECT
           trade_date::text AS date,
           (COALESCE(realized_pl, 0) + COALESCE(mtm_pl, 0) + COALESCE(exercise_pl, 0) - COALESCE(commission, 0))::text AS daily_pnl,
           COALESCE(client_equity, 0)::text AS equity
         FROM guosen_account_summary
         WHERE client_id = '665300200077'
         ORDER BY trade_date`,
      )
      for (const row of guoxinRows) {
        guoxinPnlMap.set(row.date, parseNum(row.daily_pnl))
        guoxinEquityMap.set(row.date, parseNum(row.equity))
      }
    } catch {
      // guosen_account_summary not available — skip exclusion
    }

    const turnoverMap = new Map<string, number>()
    for (const row of turnoverRows) {
      turnoverMap.set(row.date, parseNum(row.turnover_amount))
    }

    const allDates = Array.from(new Set([...flowMap.keys(), ...pnlMap.keys()])).sort()
    const guoxinCapitalOffset = normalizedProductCode ? 0 : 10_000_000

    let cumulativeCapital = 0
    let nav = 1.0
    const data: NavPoint[] = []
    const turnoverSeries: TurnoverPoint[] = []

    for (const date of allDates) {
      const netFlow = flowMap.get(date) ?? 0
      const rawPnl = pnlMap.get(date) ?? 0
      const guoxinPnl = guoxinPnlMap.get(date) ?? 0
      const pnl = rawPnl - guoxinPnl
      const rawEquity = equityMap.get(date) ?? 0
      const guoxinEquity = guoxinEquityMap.get(date) ?? 0
      const equity = Math.max(0, rawEquity - guoxinEquity)
      const turnoverAmount = turnoverMap.get(date) ?? 0

      // Daily return = pnl / previous capital (as specified by user)
      // Capital flows on the same day don't contribute to that day's return base.
      const dailyReturn = cumulativeCapital > 0 ? pnl / cumulativeCapital : 0

      nav = nav * (1 + dailyReturn)
      cumulativeCapital = cumulativeCapital + netFlow + pnl
      const reportedCumCapital = cumulativeCapital - guoxinCapitalOffset

      data.push({
        date,
        nav: Math.round(nav * 1e6) / 1e6,
        cumCapital: Math.round(reportedCumCapital),
        dailyReturn: Math.round(dailyReturn * 1e6) / 1e6,
        netFlow: Math.round(netFlow),
        pnl: Math.round(pnl),
      })

      if (equity > 0 && turnoverAmount > 0) {
        turnoverSeries.push({
          date,
          turnoverPct: Math.round((turnoverAmount / equity) * 1e6) / 1e6,
        })
      }
    }

    const holdingSeries: HoldingPoint[] = holdingRows
      .map((row) => ({
        date: row.date,
        avgHoldingDays: parseNum(row.avg_holding_days),
        closeCount: Math.round(parseNum(row.close_count)),
      }))
      .filter((row) => row.avgHoldingDays > 0 && row.closeCount > 0)

    return NextResponse.json({ ok: true, data, turnoverSeries, holdingSeries })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    if (
      msg.includes("does not exist") ||
      msg.includes("mom_fund_transactions") ||
      msg.includes("mom_daily_reports")
    ) {
      return NextResponse.json({ ok: true, data: [], notYetRun: true })
    }
    return NextResponse.json({ ok: false, error: msg }, { status: 500 })
  }
}

export const GET = withMomCache("product-nav", _GET, {
  freshness: momNhciFreshnessToken,
})
