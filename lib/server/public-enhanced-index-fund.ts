import { NextResponse } from "next/server"
import { query } from "@/lib/db"
import { countChinaTradingDaysInclusive } from "@/lib/server/china-trading-calendar"
import { addDays, computeOneYearRiskMetrics, type NavPoint } from "@/lib/server/list-cache-nav-batch"

export type PublicEnhancedSearchHit = {
  beian_hao: string
  product_name: string
  short_name: string | null
  /** Share-class short name from Choice, even when the displayed name is the full name. */
  share_short_name: string | null
  strategy_one: string | null
  has_nav: boolean
}

export type PublicEnhancedPickerRow = {
  beian_hao: string
  product_name: string
  short_name: string | null
  strategy_one: string | null
}

/** Choice ticker such as 000311.OF. Bare 6-digit codes are resolved separately. */
export function isPublicEnhancedChoiceCode(id: string): boolean {
  return /^\d{6}\.(?:OF|SZ|SH)$/i.test(id.trim())
}

/**
 * 公募指增 rows appended to the private-fund keyword list.
 * Column order and types match SEARCH_LIST_SOURCE in private-funds/list.
 */
export const PUBLIC_ENHANCED_LIST_UNION = `
  UNION ALL
  SELECT
    s.choice_code AS beian_hao,
    COALESCE(NULLIF(BTRIM(s.short_name), ''), NULLIF(BTRIM(s.full_name), ''), s.choice_code) AS product_name,
    COALESCE(NULLIF(BTRIM(s.full_name), ''), NULLIF(BTRIM(s.short_name), ''), s.choice_code) AS stored_product_name,
    '公募指增'::text AS strategy_l1,
    NULLIF(BTRIM(s.benchmark_index), '') AS strategy_l2,
    COALESCE(NULLIF(BTRIM(s.manager_company), ''), '') AS manager,
    s.inception_date,
    NULLIF(BTRIM(s.benchmark_index), '') AS benchmark,
    NULL::numeric AS ret_1w,
    NULL::numeric AS ret_1m,
    NULL::numeric AS ret_3m,
    NULL::numeric AS ret_6m,
    NULL::numeric AS ret_1y,
    NULL::numeric AS sharpe_1y,
    NULL::numeric AS calmar_1y,
    s.snapshot_unit_nav AS latest_nav,
    COALESCE(s.nav_end_date, s.snapshot_nav_date) AS latest_nav_date
  FROM public_enhanced_index_share s`

export function searchListSourceWithPublicFunds(source: string): string {
  return source.replace(/\) i$/, `${PUBLIC_ENHANCED_LIST_UNION}\n) i`)
}

/** Skip generic one- and two-character words that hit every 证券投资基金 full name. */
export function publicEnhancedHitIsSearchable(hit: PublicEnhancedSearchHit, q: string): boolean {
  const needle = q.trim().toLowerCase()
  if (needle.length < 2) return false
  if (hit.beian_hao.toLowerCase().includes(needle)) return true
  if ((hit.share_short_name || "").toLowerCase().includes(needle)) return true
  if (needle.length >= 4 && hit.product_name.toLowerCase().includes(needle)) return true
  return false
}

type ShareRow = {
  choice_code: string
  fund_code: string
  short_name: string | null
  full_name: string | null
  benchmark_index: string | null
  inception_date: string | null
  manager_company: string | null
  fund_manager: string | null
  aum_yi: string | null
  nav_row_count: number | null
}

type NavDbRow = {
  nav_date: string
  unit_nav: string | null
  accumulated_nav: string | null
  rehabilitation_nav: string | null
}

const PUBLIC_FUND_ID = /^\d{6}(?:\.(?:SZ|SH|OF))?$/i

function missingTable(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return message.includes("does not exist") && message.includes("public_enhanced_index")
}

function strategyLabel(benchmark: string | null): string {
  const text = (benchmark ?? "").trim()
  return text ? `公募指增·${text}` : "公募指增"
}

export async function searchPublicEnhancedIndexFunds(
  q: string,
  limit: number,
): Promise<PublicEnhancedSearchHit[]> {
  const trimmed = q.trim()
  if (!trimmed || limit <= 0) return []
  const like = `%${trimmed}%`
  const prefix = `${trimmed}%`
  try {
    const rows = await query<ShareRow & { has_nav: boolean }>(
      `SELECT
         choice_code,
         fund_code,
         short_name,
         full_name,
         benchmark_index,
         (COALESCE(nav_row_count, 0) > 0) AS has_nav
       FROM public_enhanced_index_share
       WHERE short_name ILIKE $1
          OR full_name ILIKE $1
          OR fund_code ILIKE $1
          OR choice_code ILIKE $1
       ORDER BY
         CASE
           WHEN fund_code ILIKE $2 OR choice_code ILIKE $2 THEN 0
           WHEN short_name ILIKE $2 OR full_name ILIKE $2 THEN 1
           ELSE 2
         END,
         is_etf DESC,
         LENGTH(COALESCE(short_name, full_name, '')) ASC,
         choice_code ASC
       LIMIT $3`,
      [like, prefix, limit],
    )
    const needle = trimmed.toLowerCase()
    return rows.map((row) => {
      const short = row.short_name ?? ""
      const full = row.full_name ?? ""
      const shown = short.toLowerCase().includes(needle)
        ? short
        : full.toLowerCase().includes(needle)
          ? full
          : (short || full)
      return {
        beian_hao: row.choice_code,
        product_name: full || short || row.choice_code,
        short_name: shown || null,
        share_short_name: row.short_name,
        strategy_one: strategyLabel(row.benchmark_index),
        has_nav: row.has_nav === true,
      }
    })
  } catch (err) {
    if (!missingTable(err)) console.error("[public-enhanced-index] search", err)
    return []
  }
}

export async function searchPublicEnhancedPickerRows(q: string, limit: number): Promise<PublicEnhancedPickerRow[]> {
  const hits = await searchPublicEnhancedIndexFunds(q, Math.max(limit, 8))
  return hits.filter((hit) => publicEnhancedHitIsSearchable(hit, q)).slice(0, limit).map((hit) => ({
    beian_hao: hit.beian_hao,
    product_name: hit.share_short_name || hit.short_name || hit.product_name,
    short_name: hit.share_short_name,
    strategy_one: hit.strategy_one,
  }))
}

/** Keep private-fund hits first. Leave room at the end so a 公募指增 match stays visible. */
export function mergePublicEnhancedPickerRows<T extends { beian_hao: string }>(
  primary: T[],
  extra: T[],
  limit: number,
): T[] {
  const seen = new Set(primary.map((row) => row.beian_hao.trim().toUpperCase()))
  const rest = extra.filter((row) => row.beian_hao && !seen.has(row.beian_hao.trim().toUpperCase()))
  if (rest.length === 0) return primary.slice(0, limit)
  const take = Math.min(rest.length, 8, limit)
  return [...primary.slice(0, Math.max(0, limit - take)), ...rest.slice(0, take)]
}

function num(value: string | null): number | null {
  if (value == null || value === "") return null
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

function metricsFromSeries(series: Array<{ price_date: string; nav: string; cumulative_nav: string; cum_nav_withdrawal: string }>) {
  const first = series[0]
  const latest = series[series.length - 1]
  const latestRehab = latest ? num(latest.cumulative_nav) : null
  const firstRehab = first ? num(first.cumulative_nav) : null
  const retSince = latestRehab != null && firstRehab != null && firstRehab > 0
    ? latestRehab / firstRehab - 1
    : null
  const tradingDays = first && latest
    ? countChinaTradingDaysInclusive(first.price_date, latest.price_date)
    : 0
  const ann = retSince != null && tradingDays >= 1
    ? Math.pow(1 + retSince, 252 / tradingDays) - 1
    : null
  const yearStart = latest ? `${latest.price_date.slice(0, 4)}-01-01` : null
  const ytdBase = yearStart
    ? [...series].reverse().find((row) => row.price_date < yearStart)
      ?? series.find((row) => row.price_date >= yearStart)
      ?? null
    : null
  const ytd = ytdBase && latestRehab != null && num(ytdBase.cumulative_nav)
    ? latestRehab / num(ytdBase.cumulative_nav)! - 1
    : null
  let peak = -Infinity
  let maxDrawdown = 0
  const daily: number[] = []
  for (let i = 0; i < series.length; i++) {
    const value = num(series[i].cumulative_nav)
    if (value == null) continue
    if (value > peak) peak = value
    const dd = peak > 0 ? (peak - value) / peak : 0
    if (dd > maxDrawdown) maxDrawdown = dd
    if (i > 0) {
      const prev = num(series[i - 1].cumulative_nav)
      if (prev != null && prev > 0) daily.push(value / prev - 1)
    }
  }
  let sharpe: string | null = null
  if (ann != null && daily.length > 1 && tradingDays >= 1) {
    const recordsPerYear = daily.length / (tradingDays / 252)
    const mean = daily.reduce((sum, ret) => sum + ret, 0) / daily.length
    const variance = daily.reduce((sum, ret) => sum + (ret - mean) ** 2, 0) / daily.length
    const annVol = Math.sqrt(variance) * Math.sqrt(recordsPerYear)
    if (annVol > 0) sharpe = (ann / annVol).toFixed(2)
  }
  const pct = (value: number | null) => (value == null ? null : (value * 100).toFixed(2))
  return {
    latest_nav: latest?.nav ?? null,
    latest_nav_date: latest?.price_date ?? null,
    latest_cum_nav: latest?.cum_nav_withdrawal ?? null,
    latest_cum_nav_reinvested: latest?.cumulative_nav ?? null,
    ret_since_inception: pct(retSince),
    ann_ret: pct(ann),
    ytd_ret: pct(ytd),
    max_drawdown: maxDrawdown > 0 ? (maxDrawdown * 100).toFixed(2) : null,
    sharpe_since_inception: sharpe,
  }
}

async function loadShare(rawId: string): Promise<ShareRow | null> {
  const id = rawId.trim()
  if (!PUBLIC_FUND_ID.test(id)) return null
  const rows = await query<ShareRow>(
    `SELECT
       choice_code,
       fund_code,
       short_name,
       full_name,
       benchmark_index,
       inception_date::text AS inception_date,
       manager_company,
       fund_manager,
       aum_yi::text AS aum_yi,
       nav_row_count
     FROM public_enhanced_index_share
     WHERE UPPER(choice_code) = UPPER($1)
        OR fund_code = $1
     ORDER BY
       CASE WHEN UPPER(choice_code) = UPPER($1) THEN 0 ELSE 1 END,
       is_etf DESC,
       choice_code ASC
     LIMIT 1`,
    [id],
  )
  return rows[0] ?? null
}

/** Rehabilitation NAV for 基金对比 / chart preview. Empty when this id is not a 公募指增 code. */
export async function loadPublicEnhancedChartLevels(
  rawId: string,
  opts: { from: string; to: string } | { days: number },
): Promise<Array<{ price_date: string; level: number }>> {
  if (!PUBLIC_FUND_ID.test(rawId.trim())) return []
  let share: ShareRow | null
  try {
    share = await loadShare(rawId)
  } catch (err) {
    if (!missingTable(err)) console.error("[public-enhanced-index] chart", err)
    return []
  }
  if (!share) return []
  const until = "to" in opts ? opts.to : new Date().toISOString().slice(0, 10)
  const since = "from" in opts ? opts.from : addDays(until, opts.days)
  try {
    const rows = await query<NavDbRow>(
      `SELECT
         nav_date::text AS nav_date,
         unit_nav::text AS unit_nav,
         accumulated_nav::text AS accumulated_nav,
         rehabilitation_nav::text AS rehabilitation_nav
       FROM public_enhanced_index_nav
       WHERE choice_code = $1
         AND nav_date >= $2::date
         AND nav_date <= $3::date
       ORDER BY nav_date ASC`,
      [share.choice_code, since, until],
    )
    return rows.flatMap((row) => {
      const level = num(row.rehabilitation_nav) ?? num(row.unit_nav)
      if (level == null) return []
      return [{ price_date: row.nav_date, level }]
    })
  } catch (err) {
    if (!missingTable(err)) console.error("[public-enhanced-index] chart", err)
    return []
  }
}

type PublicNavPoint = { date: string; unit: number; rehab: number }

const RETURN_WINDOWS = [
  ["ret_1w", 7],
  ["ret_1m", 30],
  ["ret_3m", 90],
  ["ret_6m", 180],
  ["ret_1y", 365],
] as const

export type PublicEnhancedMetricPatch = {
  latest_nav: string | null
  latest_nav_date: string | null
  ret_1w: string | null
  ret_1m: string | null
  ret_3m: string | null
  ret_6m: string | null
  ret_1y: string | null
  ret_ytd: string | null
  ret_ann_since_inception: string | null
  sharpe_1y: string | null
  calmar_1y: string | null
}

function pctText(current: number, base: number | null): string | null {
  if (base == null || !(base > 0) || !Number.isFinite(current)) return null
  return String(Math.round((current / base - 1) * 10000) / 100)
}

function rehabAtOrBefore(points: PublicNavPoint[], before: string): number | null {
  let result: number | null = null
  for (const point of points) {
    if (point.date > before) break
    result = point.rehab
  }
  return result
}

function metricsFromPoints(points: PublicNavPoint[]): PublicEnhancedMetricPatch | null {
  if (points.length === 0) return null
  const latest = points[points.length - 1]
  const first = points[0]
  const asOf = latest.date
  const patch: PublicEnhancedMetricPatch = {
    latest_nav: String(latest.unit),
    latest_nav_date: asOf,
    ret_1w: null,
    ret_1m: null,
    ret_3m: null,
    ret_6m: null,
    ret_1y: null,
    ret_ytd: null,
    ret_ann_since_inception: null,
    sharpe_1y: null,
    calmar_1y: null,
  }
  for (const [key, days] of RETURN_WINDOWS) {
    patch[key] = pctText(latest.rehab, rehabAtOrBefore(points, addDays(asOf, days)))
  }
  const yearStart = `${asOf.slice(0, 4)}-01-01`
  const ytdBase = [...points].reverse().find((point) => point.date < yearStart) ?? points.find((point) => point.date >= yearStart)
  patch.ret_ytd = ytdBase ? pctText(latest.rehab, ytdBase.rehab) : null
  const tradingDays = countChinaTradingDaysInclusive(first.date, asOf)
  if (first.rehab > 0 && tradingDays >= 1) {
    const growth = latest.rehab / first.rehab
    if (growth > 0) {
      const ann = Math.pow(growth, 252 / tradingDays) - 1
      patch.ret_ann_since_inception = (ann * 100).toFixed(2)
    }
  }
  const since = addDays(asOf, 400)
  const history: NavPoint[] = points
    .filter((point) => point.date >= since)
    .map((point) => ({ nav_date: point.date, nav: point.unit, return_nav: point.rehab }))
  const risk = computeOneYearRiskMetrics(asOf, history)
  if (risk.sharpe_1y != null) patch.sharpe_1y = String(risk.sharpe_1y)
  if (risk.calmar_1y != null) patch.calmar_1y = String(risk.calmar_1y)
  return patch
}

/** Window returns and latest unit NAV for 公募指增 codes on a search page. */
export async function loadPublicEnhancedMetricPatches(
  codes: string[],
  cutoffDate: string | null,
): Promise<Map<string, PublicEnhancedMetricPatch>> {
  const ids = [...new Set(codes.map((code) => code.trim()).filter((code) => isPublicEnhancedChoiceCode(code)))]
  const out = new Map<string, PublicEnhancedMetricPatch>()
  if (ids.length === 0) return out
  const today = new Date().toISOString().slice(0, 10)
  const until = cutoffDate && cutoffDate < today ? cutoffDate : null
  const asOfForWindow = until ?? today
  const since = addDays(asOfForWindow, 400)
  try {
    const [rows, firstRows] = await Promise.all([
      query<{ choice_code: string; nav_date: string; unit_nav: string | null; rehabilitation_nav: string | null }>(
        `SELECT
           choice_code,
           nav_date::text AS nav_date,
           unit_nav::text AS unit_nav,
           rehabilitation_nav::text AS rehabilitation_nav
         FROM public_enhanced_index_nav
         WHERE choice_code = ANY($1::text[])
           AND nav_date >= $2::date
           AND ($3::date IS NULL OR nav_date <= $3::date)
           AND rehabilitation_nav IS NOT NULL
           AND rehabilitation_nav > 0
         ORDER BY choice_code, nav_date ASC`,
        [ids, since, until],
      ),
      query<{ choice_code: string; nav_date: string; rehabilitation_nav: string | null }>(
        `SELECT DISTINCT ON (choice_code)
           choice_code,
           nav_date::text AS nav_date,
           rehabilitation_nav::text AS rehabilitation_nav
         FROM public_enhanced_index_nav
         WHERE choice_code = ANY($1::text[])
           AND ($2::date IS NULL OR nav_date <= $2::date)
           AND rehabilitation_nav IS NOT NULL
           AND rehabilitation_nav > 0
         ORDER BY choice_code, nav_date ASC`,
        [ids, until],
      ),
    ])
    const grouped = new Map<string, PublicNavPoint[]>()
    for (const row of rows) {
      const rehab = num(row.rehabilitation_nav)
      const unit = num(row.unit_nav) ?? rehab
      if (rehab == null || unit == null) continue
      const list = grouped.get(row.choice_code) ?? []
      list.push({ date: row.nav_date.slice(0, 10), unit, rehab })
      grouped.set(row.choice_code, list)
    }
    const firstByCode = new Map(firstRows.flatMap((row) => {
      const rehab = num(row.rehabilitation_nav)
      return rehab == null ? [] : [[row.choice_code, { date: row.nav_date.slice(0, 10), rehab }] as const]
    }))
    for (const [code, points] of grouped) {
      const first = firstByCode.get(code)
      const series = first && points[0] && first.date < points[0].date
        ? [{ date: first.date, unit: points[0].unit, rehab: first.rehab }, ...points]
        : points
      const patch = metricsFromPoints(series)
      if (patch) out.set(code, patch)
    }
  } catch (err) {
    if (!missingTable(err)) console.error("[public-enhanced-index] metrics", err)
  }
  return out
}

export async function fillPublicEnhancedListMetrics<T extends { beian_hao: string }>(
  rows: T[],
  cutoffDate: string | null,
): Promise<T[]> {
  const patches = await loadPublicEnhancedMetricPatches(rows.map((row) => row.beian_hao), cutoffDate)
  if (patches.size === 0) return rows
  return rows.map((row) => {
    const patch = patches.get(row.beian_hao)
    return patch ? { ...row, ...patch } : row
  })
}

/** Detail payload for a Choice 公募指增 code, or null when this id is not one. */
export async function publicEnhancedIndexDetailResponse(rawId: string): Promise<NextResponse | null> {
  let share: ShareRow | null
  try {
    share = await loadShare(rawId)
  } catch (err) {
    if (!missingTable(err)) console.error("[public-enhanced-index] detail", err)
    return null
  }
  if (!share) return null

  const navRows = await query<NavDbRow>(
    `SELECT
       nav_date::text AS nav_date,
       unit_nav::text AS unit_nav,
       accumulated_nav::text AS accumulated_nav,
       rehabilitation_nav::text AS rehabilitation_nav
     FROM public_enhanced_index_nav
     WHERE choice_code = $1
     ORDER BY nav_date ASC`,
    [share.choice_code],
  )

  let prevRehab: number | null = null
  const nav_series = navRows.flatMap((row) => {
    const unit = num(row.unit_nav)
    const rehab = num(row.rehabilitation_nav) ?? unit
    const accum = num(row.accumulated_nav) ?? unit
    if (unit == null || rehab == null || accum == null) return []
    const priceChange = prevRehab != null && prevRehab > 0
      ? ((rehab / prevRehab - 1) * 100).toFixed(4)
      : ""
    prevRehab = rehab
    return [{
      price_date: row.nav_date,
      nav: String(unit),
      cumulative_nav: String(rehab),
      cum_nav_withdrawal: String(accum),
      price_change: priceChange,
    }]
  })

  const name = share.full_name || share.short_name || share.choice_code
  const aum = num(share.aum_yi)
  return NextResponse.json({
    is_public_enhanced_index: true,
    partial: false,
    info: {
      beian_hao: share.choice_code,
      product_name: name,
      short_name: share.short_name,
      strategy_l1: "公募指增",
      strategy_l2: share.benchmark_index,
      strategy_l3: null,
      manager: share.manager_company ?? "",
      manager_names: share.fund_manager,
      scale: aum != null ? `${aum}亿` : null,
      inception_date: share.inception_date,
      operation_date: null,
      benchmark: share.benchmark_index,
      ret_1w: null,
      ret_1m: null,
      ret_3m: null,
      ret_6m: null,
      ret_1y: null,
      sharpe_1y: null,
      calmar_1y: null,
    },
    nav_series,
    nav_data_source: "platform",
    metrics: metricsFromSeries(nav_series),
  })
}
