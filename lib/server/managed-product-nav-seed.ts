import fs from "fs"
import path from "path"

import {
  computeFundNavMetrics,
  isPlausibleRiskRatio,
  MAX_PLAUSIBLE_RISK_RATIO,
} from "@/lib/fund-nav-metrics"

export { isPlausibleRiskRatio, MAX_PLAUSIBLE_RISK_RATIO }
import { isChinaTradingDay } from "@/lib/server/china-trading-calendar"
import {
  appendFof99AfterSeriesTip,
  mergeLegacyWithTeamNav,
  mergeNavSeriesWithEmail,
  seriesTipBeforeLongHole,
  type EmailNavPoint,
  type LegacyNavRow,
} from "@/lib/server/email-nav-query"
import type { FundNavSeriesContext } from "@/lib/server/fund-nav-correction-rules"

type ManagedNavSeedFile = {
  beian_hao: string
  before_date: string
  rows: LegacyNavRow[]
}

export type NavHistoryPoint = { nav_date: string; nav: number; return_nav?: number }

/** Team/email list overlay — unit NAV plus optional 累计 / 复权 when the source has them. */
export type TeamNavListPoint = {
  nav_date: string
  unit_nav: string
  cumulative_nav?: string | null
  adjusted_nav?: string | null
  is_protected?: boolean
}

const seedCache = new Map<string, LegacyNavRow[]>()
const MIN_RISK_POINTS = 20

/** Team/email unit NAV may only override seed on dates after the verified reference ends. */
export function buildTeamUnitOverlayAfterSeed(
  seedRows: LegacyNavRow[],
  teamSeries: LegacyNavRow[],
): Array<{ price_date: string; nav: string; cumulative_nav: null; adjusted_nav: null }> {
  const seedLatest = seedRows.length > 0 ? seedRows[seedRows.length - 1].price_date : ""
  return teamSeries
    .filter((row) => !seedLatest || row.price_date > seedLatest)
    .map((row) => ({
      price_date: row.price_date,
      nav: row.nav,
      cumulative_nav: null,
      adjusted_nav: null,
    }))
}

/**
 * Detail-page NAV for 在管产品 with a verified xlsx seed.
 * Seed is authoritative through its last date; team/email may extend after that.
 * Post-seed email is merged against the seed base so cumulative/adj rechains from the
 * verified tail — never finalized in isolation (which loses unit/cum context).
 * Other platform rows within or after the seed window stay dropped. 火富牛 after
 * the seed / team / email tip still fills later dates, same as a stopped manual series.
 */
export function mergeManagedProductDetailNav(
  seedRows: LegacyNavRow[],
  teamEmailPoints: EmailNavPoint[],
  legacyRows: LegacyNavRow[],
  fundContext?: FundNavSeriesContext | null,
): LegacyNavRow[] {
  if (seedRows.length === 0) {
    const teamRows = mergeNavSeriesWithEmail([], teamEmailPoints, fundContext)
    const teamMerged = mergeLegacyWithTeamNav(legacyRows, teamRows, fundContext)
    return appendFof99AfterSeriesTip(
      teamMerged,
      legacyRows,
      fundContext,
      seriesTipBeforeLongHole(teamMerged),
    )
  }

  const seedStart = seedRows[0].price_date
  const seedLatest = seedRows[seedRows.length - 1].price_date
  const extensionPoints = teamEmailPoints.filter((row) => row.price_date > seedLatest)
  const legacyBeforeSeed = legacyRows.filter((row) => row.price_date < seedStart)
  const seedBase = mergeLegacyWithTeamNav(
    legacyBeforeSeed,
    mergeNavSeriesWithEmail(seedRows, [], fundContext),
    fundContext,
  )

  const merged = mergeNavSeriesWithEmail(seedBase, extensionPoints, fundContext)
  return appendFof99AfterSeriesTip(
    merged,
    legacyRows,
    fundContext,
    seriesTipBeforeLongHole(merged),
  )
}

export type ManagedListNavPoint = {
  nav: string
  nav_date: string
  prev_nav: string | null
}

/** Latest NAV on or before asOfDate from team/email rows (no xlsx seed). */
export function resolveTeamSeriesListNavAt(
  rows: TeamNavListPoint[],
  asOfDate: string,
): ManagedListNavPoint | null {
  const merged = rows
    .map((row) => ({ nav_date: row.nav_date.slice(0, 10), nav: row.unit_nav }))
    // Custody forward-fills Fri onto Sat/Sun — list "最新净值日期" must stay on trading days.
    .filter((row) => row.nav_date <= asOfDate && isChinaTradingDay(row.nav_date))
    .sort((a, b) => a.nav_date.localeCompare(b.nav_date))

  if (merged.length === 0) return null
  const best = merged[merged.length - 1]
  const prev = merged.length > 1 ? merged[merged.length - 2].nav : null
  return { nav: best.nav, nav_date: best.nav_date, prev_nav: prev }
}

function parsePositiveNav(value: string | null | undefined): number | null {
  if (value == null || value === "") return null
  const n = parseFloat(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

function legacyRowToListNavPoint(row: LegacyNavRow): NavHistoryPoint | null {
  const nav_date = row.price_date.slice(0, 10)
  if (!isChinaTradingDay(nav_date)) return null
  const nav = parsePositiveNav(row.nav)
  if (nav == null) return null
  const adj = parsePositiveNav(row.cumulative_nav)
  return { nav_date, nav, return_nav: adj ?? nav }
}

function teamPointsToEmailOverlay(rows: TeamNavListPoint[]): EmailNavPoint[] {
  const out: EmailNavPoint[] = []
  for (const row of rows) {
    const nav_date = row.nav_date.slice(0, 10)
    if (!isChinaTradingDay(nav_date)) continue
    const nav = parsePositiveNav(row.unit_nav)
    if (nav == null) continue
    out.push({
      price_date: nav_date,
      nav: row.unit_nav,
      cumulative_nav: row.cumulative_nav ?? null,
      adjusted_nav: row.adjusted_nav ?? null,
    })
  }
  return out
}

/**
 * NAV history used for 在管产品 list period returns — same dates as list latest NAV
 * (seed through last verified date, then team/email extensions; or full team series when no seed).
 * Period returns use 复权净值 (`return_nav`); unit NAV is kept for the listed 单位净值.
 */
export function buildManagedProductListNavHistory(
  beianHao: string,
  postSeedTeamNav: TeamNavListPoint[] = [],
  fullTeamNav: TeamNavListPoint[] = [],
): NavHistoryPoint[] {
  const seed = loadManagedProductNavSeed(beianHao)

  if (seed.length > 0) {
    const seedLatest = seed[seed.length - 1].price_date
    const overlay = postSeedTeamNav
      .filter((row) => {
        const nav_date = row.nav_date.slice(0, 10)
        return nav_date > seedLatest && isChinaTradingDay(nav_date)
      })
      .map((row) => ({
        price_date: row.nav_date.slice(0, 10),
        nav: row.unit_nav,
        cumulative_nav: null,
        adjusted_nav: null,
      }))
    // Rechain 复权 onto post-seed unit points (SBAH99 May 分红: unit dropped, 复权 did not).
    const merged = mergeNavSeriesWithEmail(seed, overlay)
    return merged
      .map(legacyRowToListNavPoint)
      .filter((p): p is NavHistoryPoint => p != null)
      .sort((a, b) => a.nav_date.localeCompare(b.nav_date))
  }

  const overlay = teamPointsToEmailOverlay(fullTeamNav)
  if (overlay.length === 0) return []
  // No seed: still compute 复权 from email/manual 累计+adjusted so 分红 products
  // (not just SBAH99) are not stuck on 单位净值 period returns.
  const merged = mergeNavSeriesWithEmail([], overlay)
  return merged
    .map(legacyRowToListNavPoint)
    .filter((p): p is NavHistoryPoint => p != null)
    .sort((a, b) => a.nav_date.localeCompare(b.nav_date))
}

/** Latest NAV on or before asOfDate — seed through its last date, then team/manual extensions. */
export function resolveManagedProductListNavAt(
  beianHao: string,
  asOfDate: string,
  postSeedTeamNav: TeamNavListPoint[] = [],
): ManagedListNavPoint | null {
  const seed = loadManagedProductNavSeed(beianHao)
  if (seed.length === 0) return null

  const seedLatest = seed[seed.length - 1].price_date
  const merged: Array<{ nav_date: string; nav: string }> = []

  for (const row of seed) {
    const nav_date = row.price_date.slice(0, 10)
    if (nav_date <= asOfDate && isChinaTradingDay(nav_date)) {
      merged.push({ nav_date, nav: row.nav })
    }
  }
  for (const row of postSeedTeamNav) {
    const nav_date = row.nav_date.slice(0, 10)
    if (nav_date > seedLatest && nav_date <= asOfDate && isChinaTradingDay(nav_date)) {
      merged.push({ nav_date, nav: row.unit_nav })
    }
  }

  if (merged.length === 0) return null
  merged.sort((a, b) => a.nav_date.localeCompare(b.nav_date))

  const best = merged[merged.length - 1]
  const prev = merged.length > 1 ? merged[merged.length - 2].nav : null
  return { nav: best.nav, nav_date: best.nav_date, prev_nav: prev }
}

/** Latest verified seed point on or before asOfDate (only within seed file coverage). */
export function resolveManagedProductSeedNavAt(
  beianHao: string,
  asOfDate: string,
): { nav: string; nav_date: string; prev_nav: string | null } | null {
  const seed = loadManagedProductNavSeed(beianHao)
  if (seed.length === 0) return null

  const seedLatest = seed[seed.length - 1].price_date
  let bestIdx = -1
  for (let i = 0; i < seed.length; i++) {
    const nav_date = seed[i].price_date.slice(0, 10)
    if (nav_date > asOfDate) break
    if (isChinaTradingDay(nav_date)) bestIdx = i
  }
  if (bestIdx < 0) return null

  const best = seed[bestIdx]
  if (best.price_date > seedLatest) return null

  let prev: string | null = null
  for (let i = bestIdx - 1; i >= 0; i--) {
    if (isChinaTradingDay(seed[i].price_date.slice(0, 10))) {
      prev = seed[i].nav
      break
    }
  }
  return { nav: best.nav, nav_date: best.price_date.slice(0, 10), prev_nav: prev }
}

/** Reference NAV rows from verified xlsx. */
export function loadManagedProductNavSeed(beianHao: string): LegacyNavRow[] {
  const key = (beianHao ?? "").trim().toUpperCase()
  if (!key) return []
  const cached = seedCache.get(key)
  if (cached) return cached

  const seedPath = path.join(process.cwd(), "data", "managed-product-nav", `${key}.json`)
  if (!fs.existsSync(seedPath)) return []

  try {
    const raw = JSON.parse(fs.readFileSync(seedPath, "utf8")) as ManagedNavSeedFile
    const rows = (raw.rows ?? []).map((row) => ({ ...row }))
    seedCache.set(key, rows)
    return rows
  } catch (err) {
    console.error("[loadManagedProductNavSeed]", err)
    return []
  }
}

/** 1Y Sharpe / Calmar from 复权净值; optional unit overlay rechains derived fields. */
export function computeManagedProductOneYearRiskMetrics(
  beianHao: string,
  navDate: string | null,
  unitHistory: NavHistoryPoint[] = [],
): { sharpe_1y: number | null; calmar_1y: number | null } {
  const seed = loadManagedProductNavSeed(beianHao)
  if (seed.length === 0) return { sharpe_1y: null, calmar_1y: null }

  let series = seed
  if (unitHistory.length > 0) {
    series = mergeNavSeriesWithEmail(
      seed,
      unitHistory.map((p) => ({
        price_date: p.nav_date,
        nav: String(p.nav),
        cumulative_nav: null,
        adjusted_nav: null,
      })),
    )
  }

  const refDate = navDate
    ? new Date(navDate)
    : new Date(series[series.length - 1].price_date)
  const cutoffTs = refDate.getTime() - 365 * 86400000

  const dates: string[] = []
  const values: number[] = []
  for (const row of series) {
    const ts = new Date(row.price_date).getTime()
    const v = parseFloat(row.cumulative_nav)
    if (ts >= cutoffTs && ts <= refDate.getTime() && Number.isFinite(v) && v > 0) {
      dates.push(row.price_date)
      values.push(v)
    }
  }

  if (dates.length < MIN_RISK_POINTS) return { sharpe_1y: null, calmar_1y: null }

  const metrics = computeFundNavMetrics({ dates, values })
  if (!metrics) return { sharpe_1y: null, calmar_1y: null }

  return {
    sharpe_1y: isPlausibleRiskRatio(metrics.sharpe)
      ? Math.round(metrics.sharpe * 10000) / 10000
      : null,
    calmar_1y: isPlausibleRiskRatio(metrics.calmar)
      ? Math.round(metrics.calmar * 10000) / 10000
      : null,
  }
}
