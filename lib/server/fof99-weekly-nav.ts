import { query } from "@/lib/db"
import { isWeekendIsoDate } from "@/lib/nav-trading-day"
import { isChinaTradingDay } from "@/lib/server/china-trading-calendar"
import { recomputeNavPriceChanges, type LegacyNavRow } from "@/lib/server/email-nav-query"
import { shareClassFamilyBeianCodes } from "@/lib/server/share-class-product"

/**
 * 火富牛 weekly products also store extra mid-week list stamps.
 * When fof99 is the latest source, the product frequency is weekly:
 * keep the last trading day of each week and drop those extra daily points.
 */

export type NavSourceDates = {
  fof: string | null
  email: string | null
  manual: string | null
}

function isoDay(value: string | null | undefined): string {
  const day = String(value ?? "").trim().slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day > "1970-01-01" ? day : ""
}

function laterDate(a: string | null | undefined, b: string | null | undefined): string | null {
  const left = isoDay(a)
  const right = isoDay(b)
  if (!left) return right || null
  if (!right) return left
  return left >= right ? left : right
}

/** Monday of the calendar week, from the date itself (not the server timezone). */
export function navWeekBucketKey(dateStr: string): string {
  const day = isoDay(dateStr)
  const [y, m, d] = day.split("-").map(Number)
  const utc = new Date(Date.UTC(y, m - 1, d))
  const weekday = utc.getUTCDay()
  const mondayOffset = weekday === 0 ? -6 : 1 - weekday
  utc.setUTCDate(utc.getUTCDate() + mondayOffset)
  return utc.toISOString().slice(0, 10)
}

/**
 * Same-day rank matches 更新方式: manual, then email, then fof99.
 * fof99 is latest only when its date is strictly after both of the others.
 */
export function fof99IsLatestSource(dates: NavSourceDates): boolean {
  const fof = isoDay(dates.fof)
  if (!fof) return false
  const email = isoDay(dates.email)
  const manual = isoDay(dates.manual)
  if (email && email >= fof) return false
  if (manual && manual >= fof) return false
  return true
}

/** Last trading day in each week. The first point stays when it would otherwise be dropped. */
export function collapseToWeeklyPoints<T extends { price_date: string }>(rows: T[]): T[] {
  const byDate = new Map<string, T>()
  for (const row of rows) {
    const day = isoDay(row.price_date)
    if (!day || isWeekendIsoDate(day) || !isChinaTradingDay(day)) continue
    byDate.set(day, { ...row, price_date: day })
  }
  const trading = [...byDate.values()].sort((a, b) => a.price_date.localeCompare(b.price_date))
  if (trading.length <= 1) return trading

  const byWeek = new Map<string, T>()
  for (const row of trading) byWeek.set(navWeekBucketKey(row.price_date), row)
  const sampled = [...byWeek.values()].sort((a, b) => a.price_date.localeCompare(b.price_date))
  const first = trading[0]
  if (first && sampled[0] && first.price_date !== sampled[0].price_date) {
    return [first, ...sampled.filter((row) => row.price_date !== first.price_date)]
  }
  return sampled
}

function familyCodes(code: string): string[] {
  const self = code.trim().toUpperCase()
  const family = shareClassFamilyBeianCodes(self)
  return family.length > 0 ? family : (self ? [self] : [])
}

type SourceRow = {
  code: string
  fof_d: string | null
  email_d: string | null
  manual_d: string | null
}

const SOURCE_DATES_TTL_MS = 120_000
const sourceDatesCache = new Map<string, { at: number; dates: NavSourceDates | null }>()

async function loadSourceDatesByCode(codes: string[]): Promise<Map<string, NavSourceDates>> {
  const out = new Map<string, NavSourceDates>()
  if (codes.length === 0) return out
  const now = Date.now()
  const missing: string[] = []
  for (const raw of codes) {
    const key = raw.trim().toUpperCase()
    if (!key) continue
    const hit = sourceDatesCache.get(key)
    if (hit && now - hit.at < SOURCE_DATES_TTL_MS) {
      if (hit.dates) out.set(key, hit.dates)
    } else {
      missing.push(key)
    }
  }
  if (missing.length === 0) return out
  const rows = await query<SourceRow>(
    `WITH codes AS (
       SELECT UPPER(BTRIM(x)) AS code FROM unnest($1::text[]) AS t(x)
     ),
     fof AS (
       SELECT UPPER(BTRIM(reg_code)) AS code, MAX(price_date)::date AS d
       FROM fof99_nav_fetch_log
       WHERE status = 'ok'
         AND price_date > DATE '1970-01-01'
         AND UPPER(BTRIM(reg_code)) = ANY($1::text[])
       GROUP BY 1
     ),
     email_nav AS (
       SELECT UPPER(BTRIM(product_code)) AS code, MAX(nav_date)::date AS d
       FROM ops_email_nav_records
       WHERE nav IS NOT NULL
         AND nav_date IS NOT NULL
         AND nav_date > DATE '1970-01-01'
         AND UPPER(BTRIM(product_code)) = ANY($1::text[])
       GROUP BY 1
     ),
     manual_nav AS (
       SELECT UPPER(BTRIM(beian_hao)) AS code, MAX(nav_date)::date AS d
       FROM ops_team_nav_manual
       WHERE unit_nav IS NOT NULL
         AND nav_date IS NOT NULL
         AND nav_type = 'pre_fee'
         AND nav_date > DATE '1970-01-01'
         AND UPPER(BTRIM(beian_hao)) = ANY($1::text[])
       GROUP BY 1
     ),
     val AS (
       SELECT UPPER(BTRIM(product_code)) AS code,
              MAX(valuation_date) FILTER (
                WHERE COALESCE(source, '') = 'manual_upload'
                   OR COALESCE(crawl_email_account, '') = 'team_manual_upload'
              )::date AS manual_d,
              MAX(valuation_date) FILTER (
                WHERE NOT (
                  COALESCE(source, '') = 'manual_upload'
                  OR COALESCE(crawl_email_account, '') = 'team_manual_upload'
                )
              )::date AS email_d
       FROM ops_email_valuation_records
       WHERE valuation_date IS NOT NULL
         AND valuation_date > DATE '1970-01-01'
         AND UPPER(BTRIM(product_code)) = ANY($1::text[])
       GROUP BY 1
     )
     SELECT c.code,
            fof.d::text AS fof_d,
            GREATEST(email_nav.d, val.email_d)::text AS email_d,
            GREATEST(manual_nav.d, val.manual_d)::text AS manual_d
     FROM codes c
     LEFT JOIN fof ON fof.code = c.code
     LEFT JOIN email_nav ON email_nav.code = c.code
     LEFT JOIN manual_nav ON manual_nav.code = c.code
     LEFT JOIN val ON val.code = c.code`,
    [missing],
  )
  const seen = new Set<string>()
  for (const row of rows) {
    const key = row.code.trim().toUpperCase()
    const dates = {
      fof: row.fof_d,
      email: row.email_d,
      manual: row.manual_d,
    }
    out.set(key, dates)
    sourceDatesCache.set(key, { at: now, dates })
    seen.add(key)
  }
  for (const key of missing) {
    if (seen.has(key)) continue
    sourceDatesCache.set(key, { at: now, dates: null })
  }
  if (sourceDatesCache.size > 800) {
    const oldest = sourceDatesCache.keys().next().value
    if (oldest) sourceDatesCache.delete(oldest)
  }
  return out
}

function datesForCode(code: string, byCode: Map<string, NavSourceDates>): NavSourceDates {
  let fof: string | null = null
  let email: string | null = null
  let manual: string | null = null
  for (const member of familyCodes(code)) {
    const row = byCode.get(member)
    if (!row) continue
    fof = laterDate(fof, row.fof)
    email = laterDate(email, row.email)
    manual = laterDate(manual, row.manual)
  }
  return { fof, email, manual }
}

/** Requested 备案号s whose latest email / manual / fof99 write is fof99. */
export async function fof99LatestSourceCodes(codes: string[]): Promise<Set<string>> {
  const requested = [...new Set(codes.map((code) => code.trim().toUpperCase()).filter(Boolean))]
  const weekly = new Set<string>()
  if (requested.length === 0) return weekly
  const lookup = [...new Set(requested.flatMap((code) => familyCodes(code)))]
  let byCode: Map<string, NavSourceDates>
  try {
    byCode = await loadSourceDatesByCode(lookup)
  } catch (err) {
    console.error("[fof99-weekly-nav] latest source lookup failed:", err)
    return weekly
  }
  for (const code of requested) {
    if (fof99IsLatestSource(datesForCode(code, byCode))) weekly.add(code)
  }
  return weekly
}

function rowsHaveUnitNav(rows: Array<{ nav?: unknown }>): boolean {
  return rows.some((row) => row.nav != null && String(row.nav).trim() !== "")
}

/**
 * When this product's latest source is fof99, return the weekly series.
 * `weekly` stays true even when the series was already one point per week,
 * so pages can treat the frequency as 周频.
 */
export async function collapseSeriesIfFof99Weekly<T extends { price_date: string }>(
  beian: string,
  rows: T[],
): Promise<{ rows: T[]; weekly: boolean }> {
  const code = beian.trim().toUpperCase()
  if (!code || rows.length === 0) return { rows, weekly: false }
  const weeklyCodes = await fof99LatestSourceCodes([code])
  if (!weeklyCodes.has(code)) return { rows, weekly: false }
  const collapsed = collapseToWeeklyPoints(rows)
  if (!rowsHaveUnitNav(collapsed)) return { rows: collapsed, weekly: true }
  return {
    rows: recomputeNavPriceChanges(collapsed as LegacyNavRow[]) as T[],
    weekly: true,
  }
}
