/**
 * Fill SAXZ97 祁腾蜂赢8号 missing NAV and empty contract elements.
 *
 * NAV: custodian workbook 2025-05-16 .. 2026-11-20 into private_fund_nav.
 * Elements: empty basicinfo_bfl_track fields only. Existing AMAC name,
 * dates, manager, custodian, and team strategy are left as they are.
 *
 * Usage: npx tsx scripts/ma/_fill_saxz97_nav_elements.ts [--apply]
 */
import fs from "fs"
import path from "path"
import { configureEtlDbTimeout, ensureScriptDatabaseEnv } from "../../lib/server/load-project-env"
import type { ExtractedFundElements } from "../../lib/server/fund-contract-element-extract"

ensureScriptDatabaseEnv()
configureEtlDbTimeout()

const BEIAN = "SAXZ97"
const PRODUCT = "祁腾蜂赢8号私募证券投资基金"
const APPLY = process.argv.includes("--apply")
const XLS_PATH =
  process.argv.find((a) => a.endsWith(".xls") || a.endsWith(".xlsx")) ??
  String.raw`d:\微信\documents\xwechat_files\shencong3036_2378\msg\file\2026-12\SAXZ97_祁腾蜂赢8号私募证券投资基金基金净值数据_20250516至20261123.xls`

const EXTRACTED: ExtractedFundElements = {
  fund_name: PRODUCT,
  register_number: BEIAN,
  advisor: null,
  fund_manager: "宁波祁腾投资管理有限公司",
  inception_date: null,
  puton_date: null,
  custodian: "国泰海通证券股份有限公司",
  open_day: "每周第4个自然日",
  is_temporary_open: "可临开",
  fee_purchase: "0%",
  add_amount: null,
  fee_redeem: "持有不足90日赎回费率1%，满90日赎回费率0%。红利再投份额豁免赎回费。",
  precautious_line: "不设置预警线",
  closed_period: "不设置",
  stop_line: "不设置平仓线",
  fee_manage_rate: "1%",
  fee_trust: null,
  fee_manage: "年管理费率1%，每日计提，按季支付。",
  fee_admin_service: null,
  fee_pay: "单个单笔高水位计提，计提比例20%，未设置计提基准。",
  risk_level: "R4",
  lock_period_desc: "0天；红利再投份额豁免锁定期。",
  fee_pay_formula: null,
}

async function main() {
  if (!fs.existsSync(XLS_PATH)) throw new Error(`workbook not found: ${XLS_PATH}`)

  const { analyzeNavWorkbook } = await import("../../lib/server/nav-cleaner")
  const { query } = await import("../../lib/db")
  const { loadExtractedElementDisplayValues, buildFillEmptyWriteBody, appliedFieldKeys, writeFundElementsFromBody } =
    await import("../../lib/server/fund-elements-write")

  const excel = analyzeNavWorkbook(fs.readFileSync(XLS_PATH), path.basename(XLS_PATH))
  const trading = excel.rows.filter((r) => r.isChinaTradingDay)
  const skipped = excel.rows.filter((r) => !r.isChinaTradingDay)
  console.log("workbook", {
    sheet: excel.sheetName,
    valid: excel.validRowCount,
    trading: trading.length,
    nonTrading: skipped.map((r) => r.date).join(",") || "none",
    first: trading[0] ? `${trading[0].date} u=${trading[0].unitNav}` : null,
    last: trading.at(-1) ? `${trading.at(-1)!.date} u=${trading.at(-1)!.unitNav}` : null,
    warnings: excel.warnings,
    columns: excel.detectedColumns,
  })

  const existing = await query<{ price_date: string; nav: string }>(
    `SELECT price_date::text AS price_date, nav::text AS nav
     FROM private_fund_nav
     WHERE UPPER(BTRIM(beian_hao)) = $1`,
    [BEIAN],
  )
  const byDate = new Map(existing.map((r) => [r.price_date.slice(0, 10), r.nav]))
  let mismatches = 0
  for (const row of trading) {
    const stored = byDate.get(row.date)
    if (stored == null) continue
    if (Math.abs(parseFloat(stored) - row.unitNav) > 0.00015) mismatches++
  }
  const missing = trading.filter((r) => !byDate.has(r.date))
  console.log(`existing=${existing.length} missing=${missing.length} mismatches=${mismatches}`)
  if (mismatches > 0) throw new Error("unit NAV overlap mismatches; refusing to write")

  const current = await loadExtractedElementDisplayValues(BEIAN, PRODUCT, { exactBeian: true })
  const body = buildFillEmptyWriteBody(BEIAN, EXTRACTED, current)
  const fields = appliedFieldKeys(body)
  console.log("element fields to fill", fields)
  for (const key of fields) console.log(`  ${key}: ${String(body?.[key])}`)

  if (!APPLY) {
    console.log("dry-run (pass --apply to write)")
    return
  }

  if (missing.length > 0) {
    const dates = missing.map((r) => r.date)
    const units = missing.map((r) => r.unitNav)
    const cums = missing.map((r) => r.cumulativeNav)
    const changes: Array<number | null> = missing.map((r, i) => {
      if (i === 0 && existing.length === 0) return null
      const prev = i === 0 ? parseFloat(existing.at(-1)?.nav ?? "") : missing[i - 1].unitNav
      if (!Number.isFinite(prev) || prev <= 0) return null
      return ((r.unitNav / prev - 1) * 100)
    })
    // existing rows are unordered from the query; recompute the first new day's change from the prior stored date.
    if (existing.length > 0) {
      const prior = existing
        .map((r) => ({ d: r.price_date.slice(0, 10), nav: parseFloat(r.nav) }))
        .filter((r) => r.d < missing[0].date)
        .sort((a, b) => a.d.localeCompare(b.d))
        .at(-1)
      changes[0] = prior && prior.nav > 0 ? ((missing[0].unitNav / prior.nav - 1) * 100) : null
    }
    const inserted = await query<{ n: string }>(
      `WITH ins AS (
         INSERT INTO private_fund_nav
           (beian_hao, product_name, price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change)
         SELECT $1, $2, d::date, u, c, c, p
         FROM unnest($3::date[], $4::numeric[], $5::numeric[], $6::numeric[]) AS t(d, u, c, p)
         ON CONFLICT (beian_hao, price_date) DO NOTHING
         RETURNING 1
       )
       SELECT COUNT(*)::text AS n FROM ins`,
      [BEIAN, PRODUCT, dates, units, cums, changes],
    )
    console.log(`inserted nav rows=${inserted[0]?.n}`)
  }

  if (body) {
    await writeFundElementsFromBody(body)
    console.log("elements written")
  }

  const {
    invalidateDetailNavCache,
    refreshDetailNavCacheForFund,
  } = await import("../../lib/server/fund-detail-nav-cache-pg")
  const { invalidateListResponseCache } = await import("../../lib/server/list-response-cache")
  const { invalidateTeamDataListCaches } = await import("../../lib/server/team-data-query-pg")
  const { upsertTrackingFundListCacheEntry } = await import("../../lib/server/tracking-funds-list-cache-pg")

  const invalidated = await invalidateDetailNavCache([BEIAN])
  const refreshed = await refreshDetailNavCacheForFund({
    beian_hao: BEIAN,
    product_name: PRODUCT,
    nav_data_source: "platform",
  })
  await upsertTrackingFundListCacheEntry(BEIAN, PRODUCT)
  invalidateListResponseCache()
  invalidateTeamDataListCaches()

  const after = await query<{ n: string; min_d: string; max_d: string; tip: string }>(
    `SELECT COUNT(*)::text AS n, MIN(price_date)::text AS min_d, MAX(price_date)::text AS max_d,
            (SELECT nav::text FROM private_fund_nav WHERE beian_hao = $1 ORDER BY price_date DESC LIMIT 1) AS tip
     FROM private_fund_nav WHERE beian_hao = $1`,
    [BEIAN],
  )
  const info = await query(
    `SELECT latest_nav::text, latest_nav_date::text FROM private_fund_info WHERE beian_hao = $1`,
    [BEIAN],
  )
  const saved = await loadExtractedElementDisplayValues(BEIAN, PRODUCT, { exactBeian: true })
  console.log("after nav", after[0], "list tip", info[0], "cache", { invalidated, refreshed })
  console.log("saved elements", {
    open_day: saved?.open_day,
    is_temporary_open: saved?.is_temporary_open,
    fee_purchase: saved?.fee_purchase,
    fee_redeem: saved?.fee_redeem,
    precautious_line: saved?.precautious_line,
    closed_period: saved?.closed_period,
    stop_line: saved?.stop_line,
    fee_manage_rate: saved?.fee_manage_rate,
    fee_manage: saved?.fee_manage,
    fee_pay: saved?.fee_pay,
    risk_level: saved?.risk_level,
    lock_period_desc: saved?.lock_period_desc,
    fund_name: saved?.fund_name,
    advisor: saved?.advisor,
    fund_manager: saved?.fund_manager,
    custodian: saved?.custodian,
    inception_date: saved?.inception_date,
  })
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err)
  process.exit(1)
})
