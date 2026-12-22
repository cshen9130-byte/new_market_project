/**
 * Persistent cache of private-fund detail NAV series.
 *
 * Every series is produced only by loadDetailNavSeriesFast (same merge as the
 * live product page / FOF tip sync). The detail API serves from this table for
 * instant opens; workers refresh it alongside list caches.
 */

import { query } from "@/lib/db"
import {
  seriesHasStrayTailHole,
  seriesTipBeforeLongHole,
  type LegacyNavRow,
} from "@/lib/server/email-nav-query"
import type { ListCacheFundHeader } from "@/lib/server/fund-detail-fast-path"
import { loadManagedProductNavSeed } from "@/lib/server/managed-product-nav-seed"

const TABLE = "ops_private_fund_detail_nav_cache"

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS ${TABLE} (
    cache_key       TEXT           PRIMARY KEY,
    beian_hao       TEXT,
    product_name    TEXT           NOT NULL,
    short_name      TEXT,
    nav_series      JSONB          NOT NULL,
    nav_data_source TEXT,
    tip_nav_date    DATE,
    tip_unit_nav    NUMERIC(16,6),
    refreshed_at    TIMESTAMPTZ    NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_detail_nav_cache_beian
    ON ${TABLE} (beian_hao);
  CREATE INDEX IF NOT EXISTS idx_detail_nav_cache_name
    ON ${TABLE} (product_name);
`

let tableEnsured = false

export type DetailNavCacheRow = {
  cache_key: string
  beian_hao: string | null
  product_name: string
  short_name: string | null
  nav_series: LegacyNavRow[]
  nav_data_source: "team" | "platform" | null
  tip_nav_date: string | null
  tip_unit_nav: string | null
  refreshed_at: string
}

export type DetailNavCacheIdentity = {
  beian_hao?: string | null
  product_name: string
  short_name?: string | null
  rawId?: string | null
  emailNameAliases?: Array<string | null | undefined>
  listHeader?: ListCacheFundHeader | null
  nav_data_source?: "team" | "platform" | null
}

export function detailNavCacheKey(
  beian_hao: string | null | undefined,
  product_name?: string | null,
): string {
  const beian = (beian_hao ?? "").trim().toUpperCase()
  if (beian) return beian
  return (product_name ?? "").trim()
}

export async function ensureDetailNavCacheTable(): Promise<void> {
  if (tableEnsured) return
  await query(CREATE_TABLE_SQL)
  tableEnsured = true
}

function parseSeries(raw: unknown): LegacyNavRow[] {
  if (!Array.isArray(raw)) return []
  const out: LegacyNavRow[] = []
  for (const row of raw) {
    if (row == null || typeof row !== "object") continue
    const r = row as Record<string, unknown>
    const price_date = String(r.price_date ?? "").slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(price_date)) continue
    out.push({
      price_date,
      nav: String(r.nav ?? ""),
      cumulative_nav: String(r.cumulative_nav ?? ""),
      cum_nav_withdrawal: String(r.cum_nav_withdrawal ?? ""),
      price_change: String(r.price_change ?? ""),
    })
  }
  return out
}

function tipFromSeries(series: LegacyNavRow[]): {
  tip_nav_date: string | null
  tip_unit_nav: number | null
} {
  const latest = series[series.length - 1]
  if (!latest) return { tip_nav_date: null, tip_unit_nav: null }
  const tip_nav_date = latest.price_date?.slice(0, 10) || null
  const unit = parseFloat(String(latest.nav ?? ""))
  return {
    tip_nav_date,
    tip_unit_nav: Number.isFinite(unit) && unit > 0 ? unit : null,
  }
}

function maxIsoDate(...dates: Array<string | null | undefined>): string {
  let best = ""
  for (const raw of dates) {
    const d = (raw ?? "").trim().slice(0, 10)
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d > best) best = d
  }
  return best
}

/**
 * Cache is fresh when its tip date is not behind the newest list tip we already
 * hold: FOF / 在管 / 跟踪 list-cache, or 私募基金 `private_fund_info`.
 * Unit-NAV equality is not required — managed list tips can diverge from detail
 * on the same date (BatchNavResolver vs detail merge).
 */
export function isDetailNavCacheFresh(
  cached: Pick<DetailNavCacheRow, "tip_nav_date" | "nav_series">,
  listHeader: ListCacheFundHeader | null | undefined,
  extraTipDate?: string | null,
): boolean {
  if (!cached.nav_series.length) return false
  const required = maxIsoDate(listHeader?.nav_date, extraTipDate)
  if (!required) return true
  const cacheDate = maxIsoDate(
    cached.tip_nav_date,
    cached.nav_series[cached.nav_series.length - 1]?.price_date,
  )
  if (!cacheDate) return false
  return cacheDate >= required
}

function navFieldClose(got: string | null | undefined, exp: string | null | undefined): boolean {
  const a = parseFloat(String(got ?? ""))
  const b = parseFloat(String(exp ?? ""))
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return false
  return Math.abs(a - b) <= 0.0005
}

/**
 * When a verified xlsx seed exists, the cached row on the seed's last date must
 * match seed unit/累计/复权. Otherwise a "fresh" tip date can still serve a
 * collapsed 复权 series (SADG72 missed the 2026-05-21 dividend).
 */
export function detailNavCacheMatchesSeed(
  cached: Pick<DetailNavCacheRow, "nav_series">,
  beianHao?: string | null,
): boolean {
  const seed = loadManagedProductNavSeed(beianHao ?? "")
  if (seed.length === 0) return true
  const seedLatest = seed[seed.length - 1]
  const seedDate = seedLatest.price_date.slice(0, 10)
  const cachedRow = cached.nav_series.find((row) => String(row.price_date ?? "").slice(0, 10) === seedDate)
  if (!cachedRow) return false
  const unitOk = navFieldClose(cachedRow.nav, seedLatest.nav)
  const cumOk = navFieldClose(cachedRow.cum_nav_withdrawal, seedLatest.cum_nav_withdrawal)
  const adjOk = navFieldClose(cachedRow.cumulative_nav, seedLatest.cumulative_nav)
  if (unitOk && cumOk && adjOk) return true
  // Rechained 复权 can sit above the xlsx seed while 单位 and 累计 still match
  // (SBAH99: seed 复权 1.4707, live 1.4931 on 2026-06-23). Rejecting that cache
  // rebuilds the same series on every open. A collapsed 复权 (SADG72) is lower
  // than the seed and still misses.
  if (!unitOk || !cumOk) return false
  const cachedAdj = parseFloat(String(cachedRow.cumulative_nav ?? ""))
  const seedAdj = parseFloat(String(seedLatest.cumulative_nav ?? ""))
  return Number.isFinite(cachedAdj) && Number.isFinite(seedAdj) && cachedAdj + 0.0005 >= seedAdj
}

/** False when uploaded team/manual NAV dates are missing from the cached series. */
export function detailNavCacheCoversTeamDates(
  cached: Pick<DetailNavCacheRow, "nav_series">,
  teamDates: Array<string | null | undefined>,
): boolean {
  const needed = [...new Set(
    teamDates.map((d) => (d ?? "").trim().slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
  )]
  if (needed.length === 0) return true
  if (!cached.nav_series.length) return false
  const have = new Set(
    cached.nav_series.map((row) => String(row.price_date ?? "").slice(0, 10)),
  )
  return needed.every((date) => have.has(date))
}

/**
 * A cached chart that jumps from the team tip to one later 火富牛 date is stale
 * when private_fund_nav already has the weeks in between (SZX461).
 */
export async function detailCacheMissesFof99InsideStrayTail(
  beianHao: string | null | undefined,
  series: LegacyNavRow[],
): Promise<boolean> {
  const code = (beianHao ?? "").trim().toUpperCase()
  if (!code || !seriesHasStrayTailHole(series)) return false
  const holeStart = seriesTipBeforeLongHole(series)
  const last = series[series.length - 1]?.price_date.slice(0, 10) ?? ""
  if (!holeStart || !last || holeStart >= last) return false
  const rows = await query<{ ok: number }>(
    `SELECT 1 AS ok
     FROM private_fund_nav
     WHERE UPPER(BTRIM(beian_hao)) = $1
       AND price_date > $2::date
       AND price_date < $3::date
     LIMIT 1`,
    [code, holeStart, last],
  ).catch(() => [] as { ok: number }[])
  return rows.length > 0
}

export async function getDetailNavCache(
  beian_hao: string | null | undefined,
  product_name?: string | null,
): Promise<DetailNavCacheRow | null> {
  await ensureDetailNavCacheTable()
  const key = detailNavCacheKey(beian_hao, product_name)
  if (!key) return null

  const byKey = await query<{
    cache_key: string
    beian_hao: string | null
    product_name: string
    short_name: string | null
    nav_series: unknown
    nav_data_source: string | null
    tip_nav_date: string | null
    tip_unit_nav: string | null
    refreshed_at: string
  }>(
    `SELECT cache_key, beian_hao, product_name, short_name, nav_series,
            nav_data_source, tip_nav_date::text AS tip_nav_date,
            tip_unit_nav::text AS tip_unit_nav, refreshed_at::text AS refreshed_at
     FROM ${TABLE}
     WHERE cache_key = $1
     LIMIT 1`,
    [key],
  )
  let row = byKey[0]

  if (!row && product_name?.trim()) {
    const byName = await query<typeof byKey[0]>(
      `SELECT cache_key, beian_hao, product_name, short_name, nav_series,
              nav_data_source, tip_nav_date::text AS tip_nav_date,
              tip_unit_nav::text AS tip_unit_nav, refreshed_at::text AS refreshed_at
       FROM ${TABLE}
       WHERE product_name = $1
       ORDER BY refreshed_at DESC
       LIMIT 1`,
      [product_name.trim()],
    )
    row = byName[0]
  }

  if (!row) return null
  const nav_series = parseSeries(row.nav_series)
  if (nav_series.length === 0) return null

  const src = row.nav_data_source
  return {
    cache_key: row.cache_key,
    beian_hao: row.beian_hao,
    product_name: row.product_name,
    short_name: row.short_name,
    nav_series,
    nav_data_source: src === "team" || src === "platform" ? src : null,
    tip_nav_date: row.tip_nav_date?.slice(0, 10) ?? null,
    tip_unit_nav: row.tip_unit_nav,
    refreshed_at: row.refreshed_at,
  }
}

export async function upsertDetailNavCache(opts: {
  beian_hao?: string | null
  product_name: string
  short_name?: string | null
  nav_series: LegacyNavRow[]
  nav_data_source?: "team" | "platform" | null
}): Promise<void> {
  const series = opts.nav_series
  if (!series.length) return
  await ensureDetailNavCacheTable()

  const cache_key = detailNavCacheKey(opts.beian_hao, opts.product_name)
  if (!cache_key) return

  const { tip_nav_date, tip_unit_nav } = tipFromSeries(series)
  await query(
    `INSERT INTO ${TABLE} (
       cache_key, beian_hao, product_name, short_name,
       nav_series, nav_data_source, tip_nav_date, tip_unit_nav, refreshed_at
     ) VALUES (
       $1, $2, $3, $4, $5::jsonb, $6, $7::date, $8, NOW()
     )
     ON CONFLICT (cache_key) DO UPDATE SET
       beian_hao = EXCLUDED.beian_hao,
       product_name = EXCLUDED.product_name,
       short_name = EXCLUDED.short_name,
       nav_series = EXCLUDED.nav_series,
       nav_data_source = EXCLUDED.nav_data_source,
       tip_nav_date = EXCLUDED.tip_nav_date,
       tip_unit_nav = EXCLUDED.tip_unit_nav,
       refreshed_at = NOW()`,
    [
      cache_key,
      (opts.beian_hao ?? "").trim() || null,
      opts.product_name,
      opts.short_name ?? null,
      JSON.stringify(series),
      opts.nav_data_source ?? null,
      tip_nav_date,
      tip_unit_nav,
    ],
  )
}

/** Persist a series already computed by loadDetailNavSeriesFast (no re-merge). */
export async function persistDetailNavSeries(opts: {
  beian_hao?: string | null
  product_name: string
  short_name?: string | null
  nav_series: LegacyNavRow[]
  nav_data_source?: "team" | "platform" | null
  /** When true, skip FOF list tip write-through (caller updates FOF cache itself). */
  skipFofListTip?: boolean
  /** When true, only store the series. The caller syncs list tips itself. */
  skipListTips?: boolean
}): Promise<void> {
  try {
    await upsertDetailNavCache(opts)
    if (opts.skipListTips) return
    if (!opts.skipFofListTip) {
      await syncFofListTipFromDetailSeries(opts)
    }
    // Always advance 跟踪产品 tip — even when FOF tip is written by the caller.
    await syncTrackingListTipFromDetailSeries(opts)
    await syncPrivateFundListTipFromDetailSeries(opts)
  } catch (err) {
    console.error(
      `[detail-nav-cache] persist failed for ${opts.beian_hao || opts.product_name}:`,
      err,
    )
  }
}

/**
 * Advance list-cache tip fields from a detail NAV series (FOF底层 + 跟踪产品).
 * Safe to call on detail cache hits when the series tip is already ahead of the list.
 */
export async function syncListTipsFromDetailSeries(opts: {
  beian_hao?: string | null
  product_name: string
  nav_series: LegacyNavRow[]
  skipFofListTip?: boolean
}): Promise<void> {
  if (!opts.skipFofListTip) {
    await syncFofListTipFromDetailSeries(opts)
  }
  await syncTrackingListTipFromDetailSeries(opts)
  await syncPrivateFundListTipFromDetailSeries(opts)
}

async function syncFofListTipFromDetailSeries(opts: {
  beian_hao?: string | null
  product_name: string
  nav_series: LegacyNavRow[]
}): Promise<void> {
  try {
    const { patchFofOverviewListCacheTipFromSeries } = await import(
      "@/lib/server/fof-overview-list-cache-pg"
    )
    await patchFofOverviewListCacheTipFromSeries({
      product_name: opts.product_name,
      beian_hao: opts.beian_hao,
      series: opts.nav_series,
    })
  } catch (err) {
    console.warn(
      `[detail-nav-cache] FOF tip sync failed for ${opts.beian_hao || opts.product_name}:`,
      err,
    )
  }
}

async function syncTrackingListTipFromDetailSeries(opts: {
  beian_hao?: string | null
  product_name: string
  nav_series: LegacyNavRow[]
}): Promise<void> {
  try {
    const { patchTrackingFundsListCacheTipFromSeries } = await import(
      "@/lib/server/tracking-funds-list-cache-pg"
    )
    await patchTrackingFundsListCacheTipFromSeries({
      product_name: opts.product_name,
      beian_hao: opts.beian_hao,
      series: opts.nav_series,
    })
  } catch (err) {
    console.warn(
      `[detail-nav-cache] tracking tip sync failed for ${opts.beian_hao || opts.product_name}:`,
      err,
    )
  }
}

async function syncPrivateFundListTipFromDetailSeries(opts: {
  beian_hao?: string | null
  product_name: string
  nav_series: LegacyNavRow[]
}): Promise<void> {
  try {
    const { patchPrivateFundInfoTipFromSeries } = await import(
      "@/lib/server/private-fund-list-nav-sync"
    )
    await patchPrivateFundInfoTipFromSeries({
      product_name: opts.product_name,
      beian_hao: opts.beian_hao,
      series: opts.nav_series,
    })
  } catch (err) {
    console.warn(
      `[detail-nav-cache] private-fund list tip sync failed for ${opts.beian_hao || opts.product_name}:`,
      err,
    )
  }
}

export async function invalidateDetailNavCache(
  beianHaos: Array<string | null | undefined>,
): Promise<number> {
  await ensureDetailNavCacheTable()
  const keys = [
    ...new Set(
      beianHaos.map((b) => (b ?? "").trim().toUpperCase()).filter(Boolean),
    ),
  ]
  if (keys.length === 0) return 0
  try {
    const { invalidateDetailResponseMemoryCache } = await import(
      "@/lib/server/fund-detail-response-memory-cache"
    )
    invalidateDetailResponseMemoryCache(keys)
  } catch {
    // memory cache module may be unavailable in some script contexts
  }
  const rows = await query<{ n: string }>(
    `WITH deleted AS (
       DELETE FROM ${TABLE} WHERE cache_key = ANY($1::text[]) RETURNING 1
     )
     SELECT COUNT(*)::text AS n FROM deleted`,
    [keys],
  )
  return parseInt(rows[0]?.n ?? "0", 10)
}

export async function refreshDetailNavCacheForFund(
  identity: DetailNavCacheIdentity,
): Promise<boolean> {
  const beian = (identity.beian_hao ?? "").trim()
  const product_name = identity.product_name.trim()
  if (!beian && !product_name) return false

  const { loadDetailNavSeriesFast } = await import(
    "@/lib/server/fund-detail-fast-path"
  )
  const series = await loadDetailNavSeriesFast({
    beian_hao: beian,
    product_name,
    short_name: identity.short_name ?? "",
    rawId: identity.rawId ?? undefined,
    emailNameAliases: identity.emailNameAliases,
    listHeader: identity.listHeader,
  })
  if (series.length === 0) return false

  await upsertDetailNavCache({
    beian_hao: beian || null,
    product_name,
    short_name: identity.short_name ?? null,
    nav_series: series,
    nav_data_source: identity.nav_data_source ?? null,
  })
  await syncListTipsFromDetailSeries({
    beian_hao: beian || null,
    product_name,
    nav_series: series,
  })
  return true
}

export async function refreshDetailNavCacheForFunds(
  identities: DetailNavCacheIdentity[],
  options?: { concurrency?: number; label?: string },
): Promise<{ updated: number; failed: number }> {
  const concurrency = options?.concurrency ?? 8
  const label = options?.label ?? "detail-nav-cache"
  let updated = 0
  let failed = 0

  for (let i = 0; i < identities.length; i += concurrency) {
    const chunk = identities.slice(i, i + concurrency)
    const results = await Promise.all(
      chunk.map(async (id) => {
        try {
          return await refreshDetailNavCacheForFund(id)
        } catch (err) {
          console.error(
            `[${label}] refresh failed for ${id.beian_hao || id.product_name}:`,
            err,
          )
          return null
        }
      }),
    )
    for (const ok of results) {
      if (ok === true) updated++
      else if (ok === false) failed++
      else failed++
    }
  }

  return { updated, failed }
}

/** Identities from the three list-cache tables (product-page click universe). */
export async function listDetailNavCacheUniverse(): Promise<DetailNavCacheIdentity[]> {
  await ensureDetailNavCacheTable()
  const rows = await query<{
    beian_hao: string | null
    product_name: string
    short_name: string | null
  }>(
    `SELECT DISTINCT ON (upper(coalesce(nullif(btrim(beian_hao), ''), product_name)))
       nullif(btrim(beian_hao), '') AS beian_hao,
       product_name,
       short_name
     FROM (
       SELECT beian_hao, product_name, short_name FROM ops_fof_overview_list_cache
       UNION ALL
       SELECT beian_hao, product_name, short_name FROM ops_managed_products_list_cache
       UNION ALL
       SELECT beian_hao, product_name, short_name FROM ops_tracking_funds_list_cache
     ) u
     WHERE coalesce(nullif(btrim(beian_hao), ''), product_name) IS NOT NULL
     ORDER BY upper(coalesce(nullif(btrim(beian_hao), ''), product_name)), product_name`,
  ).catch(() => [] as {
    beian_hao: string | null
    product_name: string
    short_name: string | null
  }[])

  return rows.map((r) => ({
    beian_hao: r.beian_hao,
    product_name: r.product_name,
    short_name: r.short_name,
  }))
}
