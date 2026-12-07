/**
 * Detect when FOF 估值表 holdings NAV is a different series from platform/type6
 * (e.g. VN917B parent-scale type6 vs B-class 虚拟净值).
 */

export const VALUATION_SERIES_SCALE_MISMATCH_RATIO = 0.03

/** True when the latest overlapping date is a different NAV scale, not a one-day move. */
export function valuationScaleMismatchesSeries(
  series: Array<{ price_date?: string; nav?: string | number | null }>,
  valuation: Array<{ price_date?: string; nav?: string | number | null }>,
  ratio = VALUATION_SERIES_SCALE_MISMATCH_RATIO,
): boolean {
  const seriesNav = new Map<string, number>()
  for (const row of series) {
    const date = String(row.price_date ?? "").slice(0, 10)
    const nav = typeof row.nav === "number" ? row.nav : parseFloat(String(row.nav ?? ""))
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(nav) || nav <= 0) continue
    seriesNav.set(date, nav)
  }
  let last: { seriesNav: number; valNav: number } | null = null
  for (const point of valuation) {
    const date = String(point.price_date ?? "").slice(0, 10)
    const nav = typeof point.nav === "number" ? point.nav : parseFloat(String(point.nav ?? ""))
    const base = seriesNav.get(date)
    if (base == null || !Number.isFinite(nav) || nav <= 0) continue
    last = { seriesNav: base, valNav: nav }
  }
  if (!last) return false
  return Math.abs(last.valNav / last.seriesNav - 1) > ratio
}

function positiveLevel(raw: string | number | null | undefined): number | null {
  if (raw == null || raw === "") return null
  const n = typeof raw === "number" ? raw : parseFloat(String(raw))
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * Parent pages keep a series that already has 累计/复权 when the only
 * challenger is unit-only FOF 市价.
 * 俊丹鹰击一号 SBAK10: A类 virtual NAV is 1.0684 / 累计 1.3455 on 2026-12-04.
 * Holding prices are 1.0287 with 复权 copied from 单位, so the 2026-09-28
 * unit reset (单位 1 → 累计 1.2771) draws as a loss. A share-class page
 * (VN917B) can still replace parent-scale type6 with its own valuation.
 */
export function parentSeriesKeepsDividendGapOverUnitValuation(
  beianHao: string | null | undefined,
  series: Array<{
    nav?: string | number | null
    cumulative_nav?: string | number | null
    cum_nav_withdrawal?: string | number | null
  }>,
  valuation: Array<{
    nav?: string | number | null
    cumulative_nav?: string | number | null
  }>,
): boolean {
  const code = String(beianHao ?? "").trim().toUpperCase()
  if (!code || /[ABC]$/u.test(code)) return false
  if (series.length === 0 || valuation.length === 0) return false
  const hasGap = series.some((row) => {
    const unit = positiveLevel(row.nav)
    if (unit == null) return false
    const cum = positiveLevel(row.cum_nav_withdrawal) ?? positiveLevel(row.cumulative_nav)
    const adj = positiveLevel(row.cumulative_nav)
    return (cum != null && cum - unit > 0.03) || (adj != null && adj - unit > 0.03)
  })
  if (!hasGap) return false
  return valuation.every((point) => {
    const unit = positiveLevel(point.nav)
    const cum = positiveLevel(point.cumulative_nav)
    if (unit == null || cum == null) return true
    return Math.abs(cum - unit) / unit <= 0.005
  })
}

/**
 * True when the valuation series does not extend past the platform tip.
 * An older mark must not replace platform history: its level can sit well
 * below today's tip just because the fund rose (SB2980: 2026-02-02 1.0787
 * vs 火富牛 2026-09-24 1.1550).
 */
export function valuationTipIsNotAfterSeries(
  series: Array<{ price_date?: string | null }>,
  valuation: Array<{ price_date?: string | null }>,
): boolean {
  const seriesDate = String(series.at(-1)?.price_date ?? "").slice(0, 10)
  const valDate = String(valuation.at(-1)?.price_date ?? "").slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(seriesDate) || !/^\d{4}-\d{2}-\d{2}$/.test(valDate)) {
    return false
  }
  return valDate <= seriesDate
}
