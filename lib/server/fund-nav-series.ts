import { query } from "@/lib/db"
import { isChinaTradingDay } from "@/lib/server/china-trading-calendar"
import {
  loadEmailNavSeries,
  loadPrivateFundLegacyNavRows,
  mergeLegacyWithTeamNav,
  appendEmailAfterSeriesTip,
  appendFof99AfterSeriesTip,
  seriesTipBeforeLongHole,
  mergeNavSeriesWithEmail,
  recomputeNavPriceChanges,
  shouldPreferValuationHistoryOverEmailNav,
  type LegacyNavRow,
} from "@/lib/server/email-nav-query"
import { lookupManagedProductOverride } from "@/lib/server/managed-product-beian"
import { applyFundNavCorrectionToLegacyRows } from "@/lib/server/fund-nav-correction-rules"
import {
  loadManagedProductNavSeed,
  mergeManagedProductDetailNav,
} from "@/lib/server/managed-product-nav-seed"
import { getDetailNavCache } from "@/lib/server/fund-detail-nav-cache-pg"
import { fillMissingNavFromShareClassDonor } from "@/lib/server/share-class-nav-fill"
import { shareClassFamilyBeianCodes } from "@/lib/server/share-class-product"
import {
  loadManagedProductEmailPoints,
  loadManagedProductNavSeries,
  loadManualTeamNavBatch,
  manualNavPointsForBeian,
} from "@/lib/server/team-nav-manage-pg"

/** Chart level: 复权净值, then 累计净值, then 单位净值. Matches the product page. */
function pickNavLevel(row: LegacyNavRow): number | null {
  for (const field of [row.cumulative_nav, row.cum_nav_withdrawal, row.nav]) {
    const value = parseFloat(field)
    if (Number.isFinite(value) && value > 0) return value
  }
  return null
}

async function loadBflNames(beian_hao: string) {
  const rows = await query<{ product_name: string; short_name: string | null }>(
    `SELECT product_name, short_name FROM private_fund_info_bfl WHERE beian_hao = $1 LIMIT 1`,
    [beian_hao],
  ).catch(() => [] as { product_name: string; short_name: string | null }[])
  return rows[0] ?? null
}

export async function resolveFundNames(beian_hao: string, product_name?: string) {
  const bfl = await loadBflNames(beian_hao)
  const bflShort = (bfl?.short_name ?? "").trim()
  const inputName = (product_name ?? "").trim()
  const code = beian_hao.trim().toUpperCase()

  if (inputName && inputName.toUpperCase() !== code) {
    return { product_name: inputName, short_name: bflShort }
  }

  const nameRow = await query<{ product_name: string; fund_short_name: string | null }>(
    `SELECT COALESCE(
       NULLIF(BTRIM(b.fund_short_name), ''),
       NULLIF(BTRIM(t.fund_short_name), ''),
       NULLIF(BTRIM(t.fund_name), '')
     ) AS product_name,
     COALESCE(NULLIF(BTRIM(b.fund_short_name), ''), NULLIF(BTRIM(t.fund_short_name), '')) AS fund_short_name
     FROM type6_ops_team_full t
     LEFT JOIN basicinfo_bfl_track b ON b.register_number = t.register_number
     WHERE t.register_number = $1
     LIMIT 1`,
    [beian_hao],
  ).catch(() => [] as { product_name: string; fund_short_name: string | null }[])

  if (nameRow[0]?.product_name) {
    return {
      product_name: nameRow[0].product_name,
      short_name: nameRow[0].fund_short_name ?? bflShort,
    }
  }

  const amac = await query<{ product_name: string }>(
    `SELECT product_name FROM private_fund_info WHERE beian_hao = $1 LIMIT 1`,
    [beian_hao],
  ).catch(() => [] as { product_name: string }[])

  return {
    product_name: amac[0]?.product_name ?? bfl?.product_name ?? beian_hao,
    short_name: bflShort,
  }
}

async function listFamilyCodesWithNav(beianHao: string): Promise<string[]> {
  const self = beianHao.trim().toUpperCase()
  const family = shareClassFamilyBeianCodes(self).filter((code) => code !== self)
  if (family.length === 0) return []
  const rows = await query<{ code: string }>(
    `SELECT DISTINCT UPPER(BTRIM(code)) AS code
     FROM (
       SELECT beian_hao AS code
       FROM private_fund_nav_group_type6
       WHERE beian_hao = ANY($1::text[])
       UNION
       SELECT beian_hao
       FROM private_fund_nav
       WHERE beian_hao = ANY($1::text[])
       UNION
       SELECT BTRIM(product_code)
       FROM ops_email_nav_records
       WHERE BTRIM(product_code) = ANY($1::text[])
     ) t
     WHERE NULLIF(BTRIM(code), '') IS NOT NULL`,
    [family],
  ).catch(() => [] as { code: string }[])
  return rows.map((row) => row.code).filter(Boolean)
}

const FAMILY_NAV_BORROWED = Symbol.for("market.shareClassFamilyNavBorrowed")
const VALUATION_FALLBACK_ONLY = Symbol.for("market.valuationFallbackOnlyNav")

/** True when this series was copied from a parent/sibling because this share class has no rows. */
export function seriesBorrowedFromShareClassFamily(rows: LegacyNavRow[]): boolean {
  return Boolean((rows as unknown as Record<symbol, boolean>)[FAMILY_NAV_BORROWED])
}

/** True when the merged series came only from 估值表 email NAV, not 火富牛 / 净值表. */
export function seriesIsValuationFallbackOnly(rows: LegacyNavRow[]): boolean {
  return Boolean((rows as unknown as Record<symbol, boolean>)[VALUATION_FALLBACK_ONLY])
}

function markShareClassFamilyNavBorrowed(rows: LegacyNavRow[]): LegacyNavRow[] {
  Object.defineProperty(rows, FAMILY_NAV_BORROWED, { value: true, enumerable: false })
  return rows
}

function markValuationFallbackOnly(rows: LegacyNavRow[]): LegacyNavRow[] {
  Object.defineProperty(rows, VALUATION_FALLBACK_ONLY, { value: true, enumerable: false })
  return rows
}

async function loadFamilyDonorSeries(code: string): Promise<LegacyNavRow[]> {
  const cached = await getDetailNavCache(code).catch(() => null)
  if (
    cached
    && cached.nav_series.length > 0
    && (cached.beian_hao ?? "").trim().toUpperCase() === code
  ) {
    return cached.nav_series.map((row) => ({ ...row }))
  }
  const names = await resolveFundNames(code)
  return loadMergedNavRows(code, names.product_name, names.short_name)
}

/**
 * A share class with zero of its own points (TE102B) still opens a detail page.
 * Show the parent series so 净值分析 is not a blank chart. Do not copy onto an
 * empty parent — a 分红 child must not become the parent's history.
 */
async function inheritEmptyShareClassFamilyNav(beianHao: string): Promise<LegacyNavRow[]> {
  const self = beianHao.trim().toUpperCase()
  if (!/[ABC]$/u.test(self)) return []
  const donors = await listFamilyCodesWithNav(self)
  const ordered = [...donors].sort((a, b) => {
    const aParent = /[ABC]$/u.test(a) ? 1 : 0
    const bParent = /[ABC]$/u.test(b) ? 1 : 0
    return aParent - bParent
  })
  let best: LegacyNavRow[] = []
  for (const code of ordered) {
    const series = await loadFamilyDonorSeries(code)
    if (series.length === 0) continue
    if (!/[ABC]$/u.test(code)) return series
    if (series.length > best.length) best = series
  }
  return best
}

/**
 * Copy missing dates from the parent and A/B siblings when overlapping 单位净值 matches.
 * Never copy from a C-class series onto the main fund.
 */
async function fillMergedNavFromShareClassFamily(
  beianHao: string,
  rows: LegacyNavRow[],
): Promise<LegacyNavRow[]> {
  if (rows.length === 0) return inheritEmptyShareClassFamilyNav(beianHao)
  const donors = await listFamilyCodesWithNav(beianHao)
  let filled = rows
  for (const code of donors) {
    const names = await resolveFundNames(code)
    const donor = await loadMergedNavRows(code, names.product_name, names.short_name)
    filled = fillMissingNavFromShareClassDonor(beianHao, code, filled, donor)
  }
  return filled
}

async function loadMergedNavRows(
  beian_hao: string,
  product_name: string,
  short_name: string,
): Promise<LegacyNavRow[]> {
  const fundContext = { beian_hao, product_name, short_name }
  const bfl = await loadBflNames(beian_hao)
  const extraNames = [bfl?.product_name, bfl?.short_name, product_name, short_name]

  const [legacyRows, emailRows] = await Promise.all([
    loadPrivateFundLegacyNavRows(beian_hao, product_name, short_name),
    loadEmailNavSeries(beian_hao, product_name, short_name || null, extraNames),
  ])

  const valuationFallbackOnly = shouldPreferValuationHistoryOverEmailNav(
    legacyRows.length,
    emailRows,
  )

  let navSeries = mergeNavSeriesWithEmail(legacyRows, emailRows, fundContext)

  const managedOverride =
    lookupManagedProductOverride(beian_hao)
    ?? lookupManagedProductOverride(product_name)

  // Skip the manual-team DB round-trip when a managed-product override already applies.
  // preserve_high_nav_scale must not skip this merge — it only disables return-index trim.
  let effectiveManagedOverride = managedOverride
  if (!effectiveManagedOverride) {
    const manualTeamNavMap = await loadManualTeamNavBatch([beian_hao])
    if (manualNavPointsForBeian(manualTeamNavMap, beian_hao).length > 0) {
      effectiveManagedOverride = { beian_hao, product_name }
    }
  }
  // Verified xlsx seed (data/managed-product-nav/<备案号>.json) is enough to use the
  // seed merge path — do not add the fund to MANAGED_PRODUCT_BEIAN_OVERRIDES.
  if (!effectiveManagedOverride && loadManagedProductNavSeed(beian_hao).length > 0) {
    effectiveManagedOverride = { beian_hao, product_name }
  }

  if (!effectiveManagedOverride) {
    const corrected = applyFundNavCorrectionToLegacyRows(navSeries, fundContext)
    return valuationFallbackOnly ? markValuationFallbackOnly(corrected) : corrected
  }

  try {
    const [teamEmailPoints, teamSeries, seedRows] = await Promise.all([
      loadManagedProductEmailPoints({
        beian_hao: effectiveManagedOverride.beian_hao,
        product_name: effectiveManagedOverride.product_name,
        short_name: short_name || null,
        extraNames,
      }),
      loadManagedProductNavSeries({
        beian_hao: effectiveManagedOverride.beian_hao,
        product_name: effectiveManagedOverride.product_name,
        short_name: short_name || null,
        extraNames,
      }),
      Promise.resolve(loadManagedProductNavSeed(effectiveManagedOverride.beian_hao)),
    ])

    if (seedRows.length > 0) {
      const legacyNoType6 = await loadPrivateFundLegacyNavRows(
        beian_hao,
        product_name,
        short_name,
        { excludeType6: true },
      )
      return applyFundNavCorrectionToLegacyRows(
        mergeManagedProductDetailNav(seedRows, teamEmailPoints, legacyNoType6, fundContext),
        fundContext,
      )
    }

    if (teamSeries.length > 0) {
      const legacyNoType6 = await loadPrivateFundLegacyNavRows(
        beian_hao,
        product_name,
        short_name,
        { excludeType6: true },
      )
      const firstTeamDate = teamSeries[0]?.price_date ?? ""
      const seedBackfill = seedRows.filter((row) => !firstTeamDate || row.price_date < firstTeamDate)
      let base = mergeNavSeriesWithEmail(legacyNoType6, [], fundContext)
      if (seedBackfill.length > 0) {
        base = mergeLegacyWithTeamNav(base, seedBackfill, fundContext)
      }
      const teamMerged = mergeLegacyWithTeamNav(base, teamSeries, fundContext)
      const teamTip = seriesTipBeforeLongHole(teamMerged)
      const withEmail = appendEmailAfterSeriesTip(teamMerged, emailRows, fundContext)
      return applyFundNavCorrectionToLegacyRows(
        appendFof99AfterSeriesTip(withEmail, legacyNoType6, fundContext, teamTip),
        fundContext,
      )
    }

    if (seedRows.length > 0) {
      const seedLatest = seedRows[seedRows.length - 1].price_date
      const emailAfterSeed = emailRows.filter((row) => row.price_date > seedLatest)
      return applyFundNavCorrectionToLegacyRows(
        mergeNavSeriesWithEmail(seedRows, emailAfterSeed, fundContext),
        fundContext,
      )
    }

    const legacyNoType6 = await loadPrivateFundLegacyNavRows(
      beian_hao,
      product_name,
      short_name,
      { excludeType6: true },
    )
    const merged = applyFundNavCorrectionToLegacyRows(
      mergeNavSeriesWithEmail(legacyNoType6, emailRows, fundContext),
      fundContext,
    )
    return valuationFallbackOnly && legacyNoType6.length === 0
      ? markValuationFallbackOnly(merged)
      : merged
  } catch (err) {
    console.error("[loadMergedNavRows] managed product nav failed:", err)
    const corrected = applyFundNavCorrectionToLegacyRows(navSeries, fundContext)
    return valuationFallbackOnly ? markValuationFallbackOnly(corrected) : corrected
  }
}

function filterRowsByDate(
  rows: LegacyNavRow[],
  opts: { from: string; to: string } | { days: number },
): LegacyNavRow[] {
  if ("from" in opts) {
    return rows.filter((row) => {
      const d = row.price_date.slice(0, 10)
      return d >= opts.from && d <= opts.to
    })
  }

  const cutoff = new Date()
  cutoff.setDate(cutoff.getDate() - opts.days)
  const cutoffStr = cutoff.toISOString().slice(0, 10)
  return rows.filter((row) => row.price_date.slice(0, 10) >= cutoffStr)
}

export async function loadFundLatestUnitNav(
  beian_hao: string,
  product_name?: string,
): Promise<{ nav: number | null; price_date: string | null }> {
  const names = await resolveFundNames(beian_hao, product_name)
  const rows = await loadMergedNavRows(beian_hao, names.product_name, names.short_name)
  const latest = rows.at(-1)
  if (!latest) return { nav: null, price_date: null }
  const nav = parseFloat(latest.nav)
  return {
    nav: Number.isFinite(nav) && nav > 0 ? nav : null,
    price_date: latest.price_date.slice(0, 10),
  }
}

/** Unit NAV on `asOfDate`, or the latest point on/before that date. */
export async function loadFundUnitNavOnOrBefore(
  beian_hao: string,
  asOfDate: string,
  product_name?: string,
): Promise<{ nav: number | null; price_date: string | null; exact: boolean }> {
  const asOf = asOfDate.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    return { nav: null, price_date: null, exact: false }
  }
  const names = await resolveFundNames(beian_hao, product_name)
  const rows = await loadMergedNavRows(beian_hao, names.product_name, names.short_name)
  let bestDate: string | null = null
  let bestNav: number | null = null
  for (const row of rows) {
    const d = row.price_date.slice(0, 10)
    if (d > asOf) continue
    const unit = parseFloat(row.nav)
    if (!Number.isFinite(unit) || unit <= 0) continue
    if (bestDate == null || d >= bestDate) {
      bestDate = d
      bestNav = unit
    }
  }
  if (bestDate == null || bestNav == null) {
    return { nav: null, price_date: null, exact: false }
  }
  return {
    nav: bestNav,
    price_date: bestDate,
    exact: bestDate === asOf,
  }
}

export async function loadFundNavRange(
  beian_hao: string,
  product_name: string,
  short_name: string,
): Promise<{ nav_start_date: string | null; latest_nav_date: string | null }> {
  // Same tip as product detail / active products: raw merge alone can freeze behind
  // valuation/FOF extend (see loadFundNavSeries). Report list latestNavDate and
  // days-behind go through resolveFofWeeklyProductNavRange -> here.
  const { loadDetailNavSeriesFast } = await import("@/lib/server/fund-detail-fast-path")
  const rows = await loadDetailNavSeriesFast({ beian_hao, product_name, short_name })
  if (rows.length === 0) return { nav_start_date: null, latest_nav_date: null }
  return {
    nav_start_date: rows[0].price_date.slice(0, 10),
    latest_nav_date: rows.at(-1)!.price_date.slice(0, 10),
  }
}

export async function loadMergedFundNavRows(
  beian_hao: string,
  product_name: string,
  short_name: string,
): Promise<LegacyNavRow[]> {
  // Defense in depth: custody forward-fills can still leak if a merge path skips finalize.
  const own = await loadMergedNavRows(beian_hao, product_name, short_name)
  const filled = await fillMergedNavFromShareClassFamily(beian_hao, own)
  const rows = recomputeNavPriceChanges(
    filled.filter((row) => isChinaTradingDay(row.price_date.slice(0, 10))),
  )
  if (own.length === 0 && rows.length > 0) markShareClassFamilyNavBorrowed(rows)
  if (
    seriesIsValuationFallbackOnly(own)
    && !seriesBorrowedFromShareClassFamily(rows)
  ) {
    markValuationFallbackOnly(rows)
  }
  return rows
}

export async function loadFundNavSeries(
  beian_hao: string,
  product_name: string,
  short_name: string,
  opts: { from: string; to: string } | { days: number },
): Promise<{ price_date: string; level: string }[]> {
  // Same series as the product detail page (platform/email merge + FOF 估值表
  // extend). The raw merge can freeze at an older team/email tip — BAH99A
  // 荣熙恒盈2号A类 stopped at 2026-07-01 in 基金对比 while the product page
  // already showed 2026-09-04.
  const { loadDetailNavSeriesFast } = await import("@/lib/server/fund-detail-fast-path")
  const { collapseSeriesIfFof99Weekly } = await import("@/lib/server/fof99-weekly-nav")
  const merged = await loadDetailNavSeriesFast({ beian_hao, product_name, short_name })
  const shown = await collapseSeriesIfFof99Weekly(beian_hao, merged)
  const rows = filterRowsByDate(shown.rows, opts)
  return rows.flatMap((row) => {
    const level = pickNavLevel(row)
    if (level == null) return []
    return [{ price_date: row.price_date.slice(0, 10), level: String(level) }]
  })
}
