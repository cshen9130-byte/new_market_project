import { NextResponse } from "next/server"
import { query } from "@/lib/db"
import { searchListedPublicFunds, type ListedPublicFundRow } from "@/lib/server/listed-public-fund"
import { loadPublicEnhancedMetricPatches } from "@/lib/server/public-enhanced-index-fund"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const ALLOWED_SORT: Record<string, string> = {
  product_name: "COALESCE(short_name, full_name)",
  latest_nav_date: "COALESCE(nav_end_date, snapshot_nav_date)",
  inception_date: "inception_date",
}

interface ShareListRow {
  fund_code: string
  fund_name: string
  fund_company: string | null
  latest_nav_date: string | null
  inception_date: string | null
}

/**
 * 公募指增 picker list. The 周度回顾 universe is public_enhanced_index_share,
 * one row per Choice share class (000311.OF).
 */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10))
  const pageSize = Math.min(200, Math.max(1, parseInt(searchParams.get("pageSize") || "50", 10)))
  const offset = (page - 1) * pageSize
  const keyword = (searchParams.get("keyword") || "").trim()
  const sortParam = searchParams.get("sort") || "product_name"
  const sortKey = ALLOWED_SORT[sortParam] ? sortParam : "product_name"
  const sortDir = searchParams.get("dir") === "desc" ? "DESC" : "ASC"
  const sortCol = ALLOWED_SORT[sortKey]
  const cutoffRaw = (searchParams.get("cutoff") || "").trim()
  const cutoffDate = /^\d{4}-\d{2}-\d{2}$/.test(cutoffRaw) ? cutoffRaw : null

  if (!keyword) {
    return NextResponse.json({ data: [], total: 0, page, pageSize, totalPages: 0 })
  }

  try {
    const conditions: string[] = []
    const params: unknown[] = []
    let pi = 1

    conditions.push(`(
      short_name ILIKE $${pi}
      OR full_name ILIKE $${pi}
      OR fund_code ILIKE $${pi}
      OR choice_code ILIKE $${pi}
      OR COALESCE(manager_company, '') ILIKE $${pi}
    )`)
    params.push(`%${keyword}%`)
    pi++

    if (cutoffDate) {
      conditions.push(`(COALESCE(nav_end_date, snapshot_nav_date) IS NULL OR COALESCE(nav_end_date, snapshot_nav_date) <= $${pi}::date)`)
      params.push(cutoffDate)
      pi++
    }

    const where = `WHERE ${conditions.join(" AND ")}`

    const countRows = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM public_enhanced_index_share ${where}`,
      params,
    )
    const total = parseInt(countRows[0]?.n || "0", 10)
    const totalPages = total === 0 ? 0 : Math.max(1, Math.ceil(total / pageSize))

    const rows = await query<ShareListRow>(
      `SELECT
         choice_code AS fund_code,
         COALESCE(NULLIF(BTRIM(short_name), ''), NULLIF(BTRIM(full_name), ''), choice_code) AS fund_name,
         manager_company AS fund_company,
         COALESCE(nav_end_date, snapshot_nav_date)::text AS latest_nav_date,
         inception_date::text AS inception_date
       FROM public_enhanced_index_share
       ${where}
       ORDER BY ${sortCol} ${sortDir} NULLS LAST, choice_code ASC
       LIMIT $${pi} OFFSET $${pi + 1}`,
      [...params, pageSize, offset],
    )

    const metrics = await loadPublicEnhancedMetricPatches(
      rows.map((row) => row.fund_code),
      cutoffDate,
    )

    const enhanced = rows.map((row) => {
      const metric = metrics.get(row.fund_code)
      return {
        fund_code: row.fund_code,
        fund_name: row.fund_name,
        fund_company: row.fund_company,
        latest_nav_date: metric?.latest_nav_date ?? row.latest_nav_date,
        ret_ytd: metric?.ret_ytd ?? null,
        ret_ann_since_inception: metric?.ret_ann_since_inception ?? null,
        inception_date: row.inception_date,
      }
    })

    const bare = (code: string) => code.trim().toUpperCase().replace(/\.(?:SH|SZ|OF)$/i, "")
    const seen = new Set(enhanced.map((row) => bare(row.fund_code)))
    const keywordIsEtf = /^\d{6}(?:\.(?:SH|SZ|OF))?$/i.test(keyword)
    let listed: ListedPublicFundRow[] = []
    if (total === 0 || (keywordIsEtf && !seen.has(bare(keyword)))) {
      listed = await searchListedPublicFunds(keyword, cutoffDate)
    }
    const extra = listed.filter((row) => !seen.has(bare(row.fund_code)))
    const data = total === 0 ? extra : [...extra.filter((row) => bare(row.fund_code) === bare(keyword)), ...enhanced]
    const mergedTotal = total === 0 ? data.length : total + (data.length - enhanced.length)

    return NextResponse.json({
      data,
      total: mergedTotal,
      page,
      pageSize,
      totalPages: mergedTotal === 0 ? 0 : Math.max(1, Math.ceil(mergedTotal / pageSize)),
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes("public_enhanced_index") && msg.includes("does not exist")) {
      return NextResponse.json({ data: [], total: 0, page, pageSize, totalPages: 0 })
    }
    console.error("[public-funds/list]", msg)
    return NextResponse.json({ error: "db_error", detail: msg }, { status: 500 })
  }
}
