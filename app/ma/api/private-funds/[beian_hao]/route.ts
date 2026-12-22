import { NextResponse } from "next/server"
import { query } from "@/lib/db"
import { isWeekendIsoDate, sinceInceptionTradingDays } from "@/lib/nav-trading-day"
import { getCustomFundByCode, tryGetCustomFundPrivateDetail } from "@/lib/server/custom-funds"
import { publicEnhancedIndexDetailResponse } from "@/lib/server/public-enhanced-index-fund"
import { ensureCustomFundNavFresh } from "@/lib/server/custom-fund-nav-daily-refresh"
import { isChinaTradingDay, countChinaTradingDaysInclusive } from "@/lib/server/china-trading-calendar"
import { recomputeNavPriceChanges, type LegacyNavRow } from "@/lib/server/email-nav-query"
import { collapseSeriesIfFof99Weekly } from "@/lib/server/fof99-weekly-nav"
import { clipRowsOnOrAfterInception } from "@/lib/server/nav-anomaly"
import { lookupProductInceptionDate } from "@/lib/server/team-data-query-pg"
import { lookupFundInfoFallback } from "@/lib/server/fof-underlying-query"
import { canonicalizeFundRouteId, lookupManagedProductOverride } from "@/lib/server/managed-product-beian"
import { loadManagedProductNavSeed } from "@/lib/server/managed-product-nav-seed"
import { seriesBorrowedFromShareClassFamily } from "@/lib/server/fund-nav-series"
import { lookupAmacFundMetadata, lookupAmacFundName, lookupAmacWorkingState } from "@/lib/server/amac-fund-metadata"
import { preferAmacOfficialName } from "@/lib/server/fund-name-match"
import { preferOfficialManagerName } from "@/lib/server/manager-name-canonical"
import { ensureShareClassBeianProduct } from "@/lib/server/share-class-product"
import {
  loadBasicinfoTrackByBeianKeys,
  resolveFundElementsBeianKeys,
} from "@/lib/server/fund-elements-lookup"
import {
  buildDetailHeaderFromListCache,
  loadDetailNavSeriesFast,
  lookupListCacheFundHeader,
  resolveRouteFundIdFast,
  type ListCacheFundHeader,
} from "@/lib/server/fund-detail-fast-path"
import {
  detailCacheMissesFof99InsideStrayTail,
  detailNavCacheCoversTeamDates,
  detailNavCacheMatchesSeed,
  getDetailNavCache,
  isDetailNavCacheFresh,
  persistDetailNavSeries,
  syncListTipsFromDetailSeries,
} from "@/lib/server/fund-detail-nav-cache-pg"
import { loadManualTeamNavBatch, manualNavPointsForBeian } from "@/lib/server/team-nav-manage-pg"
import {
  getDetailResponseMemoryCache,
  rememberDetailResponseMemoryCache,
} from "@/lib/server/fund-detail-response-memory-cache"
import { loadTeamBenchmark } from "@/lib/server/ops-team-benchmarks"
import { loadOperationDate as loadStoredOperationDate } from "@/lib/server/ops-fund-operation-dates"
import { ensureFundElementTrackColumns } from "@/lib/server/fund-elements-write"

export const dynamic = "force-dynamic"

// Annualize when there is at least one trading day in the NAV span.
const MIN_TRADING_DAYS_FOR_ANNUALIZATION = 1

function performanceFromSeries(nav_series: LegacyNavRow[], inceptionDate?: string | null) {
  const first = nav_series[0]
  const latest = nav_series[nav_series.length - 1]
  const latestReinvestedNav = latest ? parseFloat(latest.cumulative_nav) : null
  const firstReinvestedNav = first ? parseFloat(first.cumulative_nav) : null
  const ret_since_inception =
    latestReinvestedNav !== null && firstReinvestedNav !== null && firstReinvestedNav > 0
      ? latestReinvestedNav / firstReinvestedNav - 1
      : null
  const firstDate = first ? String(first.price_date).slice(0, 10) : ""
  const lastDate = latest ? String(latest.price_date).slice(0, 10) : ""
  // Vol uses the dates we actually have. 成立以来年化 uses 成立日 when the series starts later.
  const observedDays =
    first && latest ? countChinaTradingDaysInclusive(firstDate, lastDate) : 0
  const tradingDaysN =
    first && latest ? sinceInceptionTradingDays(firstDate, lastDate, inceptionDate) : 0
  const ann_ret =
    ret_since_inception !== null && tradingDaysN >= MIN_TRADING_DAYS_FOR_ANNUALIZATION
      ? Math.pow(1 + ret_since_inception, 252 / tradingDaysN) - 1
      : null
  const yearPrefix = latest ? latest.price_date.slice(0, 4) + "-01-01" : null
  const ytdBase = yearPrefix
    ? [...nav_series].reverse().find((r) => r.price_date < yearPrefix)
      ?? nav_series.find((r) => r.price_date >= yearPrefix)
      ?? null
    : null
  const ytd_ret =
    ytdBase && latest
      ? parseFloat(latest.cumulative_nav) / parseFloat(ytdBase.cumulative_nav) - 1
      : null

  let peak = -Infinity
  let maxDrawdown = 0
  const dailyReturns: number[] = []
  for (let i = 0; i < nav_series.length; i++) {
    const v = parseFloat(nav_series[i].cumulative_nav)
    if (v > peak) peak = v
    const dd = peak > 0 ? (peak - v) / peak : 0
    if (dd > maxDrawdown) maxDrawdown = dd
    if (i > 0) {
      const prev = parseFloat(nav_series[i - 1].cumulative_nav)
      if (prev > 0) dailyReturns.push(v / prev - 1)
    }
  }

  let sharpe_since_inception: string | null = null
  if (ann_ret !== null && dailyReturns.length > 1 && observedDays >= MIN_TRADING_DAYS_FOR_ANNUALIZATION) {
    // Vol still uses sqrt(ppy) from observation density (~252 for daily trading-day series).
    const recordsPerYear = dailyReturns.length / (observedDays / 252)
    const mean = dailyReturns.reduce((s, r) => s + r, 0) / dailyReturns.length
    const variance = dailyReturns.reduce((s, r) => s + (r - mean) ** 2, 0) / dailyReturns.length
    const annVol = Math.sqrt(variance) * Math.sqrt(recordsPerYear)
    if (annVol > 0) sharpe_since_inception = (ann_ret / annVol).toFixed(2)
  }

  return {
    latest_nav: latest?.nav ?? null,
    latest_nav_date: latest?.price_date ?? null,
    latest_cum_nav: latest?.cum_nav_withdrawal ?? null,
    latest_cum_nav_reinvested: latest?.cumulative_nav ?? null,
    ret_since_inception: ret_since_inception !== null ? (ret_since_inception * 100).toFixed(2) : null,
    ann_ret: ann_ret !== null ? (ann_ret * 100).toFixed(2) : null,
    ytd_ret: ytd_ret !== null ? (ytd_ret * 100).toFixed(2) : null,
    max_drawdown: maxDrawdown > 0 ? (maxDrawdown * 100).toFixed(2) : null,
    sharpe_since_inception,
  }
}

type InfoRow = {
  beian_hao: string
  product_name: string
  short_name: string | null
  strategy_l1: string | null
  strategy_l2: string | null
  strategy_l3: string | null
  manager: string
  inception_date: string | null
  benchmark: string | null
  ret_1w: string | null
  ret_1m: string | null
  ret_3m: string | null
  ret_6m: string | null
  ret_1y: string | null
  sharpe_1y: string | null
  calmar_1y: string | null
  latest_nav_date?: string | null
}

function pctFromCache(raw: string | null | undefined): string | null {
  if (raw == null || raw === "") return null
  const n = parseFloat(raw)
  return Number.isFinite(n) ? (n * 100).toFixed(4) : null
}

function navSeriesTipDate(series: unknown): string {
  if (!Array.isArray(series) || series.length === 0) return ""
  const last = series[series.length - 1] as { price_date?: string }
  return String(last?.price_date ?? "").slice(0, 10)
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

function isoOperationDate(value: string | null | undefined): string | null {
  const day = (value ?? "").slice(0, 10)
  return ISO_DAY.test(day) ? day : null
}

/** 运作日 is manual only. Never infer it from NAV gaps or 成立日. */
async function loadManualOperationDate(keys: Array<string | null | undefined>): Promise<string | null> {
  const unique = [...new Set(keys.map((key) => (key ?? "").trim()).filter(Boolean))]
  if (unique.length === 0) return null
  const stored = await loadStoredOperationDate(unique).catch(() => null)
  const fromOps = isoOperationDate(stored)
  if (fromOps) return fromOps
  await ensureFundElementTrackColumns()
  const rows = await loadBasicinfoTrackByBeianKeys<{ operation_date: string | null }>(
    unique,
    `SELECT operation_date::text AS operation_date
     FROM basicinfo_bfl_track`,
  ).catch(() => [] as { operation_date: string | null }[])
  for (const row of rows) {
    const day = isoOperationDate(row.operation_date)
    if (day) return day
  }
  return null
}

/**
 * Header paint uses a stored series even when its tip lags the list cache by a
 * few days. Replacing that history with the one-point list stub keeps the chart
 * on “加载净值曲线…” until the slow rebuild finishes. The full request still
 * refreshes a stale tip. A seed mismatch stays on the stub so a collapsed 复权
 * series is not shown as current.
 */
function seriesForHeaderPaint(
  navCache: { nav_series: LegacyNavRow[] } | null,
  listStub: LegacyNavRow[],
  beian: string,
): LegacyNavRow[] {
  if (
    navCache
    && navCache.nav_series.length >= 2
    && detailNavCacheMatchesSeed(navCache, beian)
  ) {
    return navCache.nav_series
  }
  return listStub
}

/** Drop non-trading days from detail payload (also sanitizes stale in-memory cache). */
function sanitizeDetailNavSeries<T extends LegacyNavRow>(rows: T[]): T[] {
  const filtered = rows.filter((row) => isChinaTradingDay(String(row.price_date).slice(0, 10)))
  return recomputeNavPriceChanges(filtered) as T[]
}

function sanitizeDetailBody<T extends {
  nav_series?: LegacyNavRow[]
  metrics?: {
    latest_nav?: string | null
    latest_nav_date?: string | null
    latest_cum_nav?: string | null
    latest_cum_nav_reinvested?: string | null
  }
}>(body: T): T {
  const series = Array.isArray(body.nav_series) ? sanitizeDetailNavSeries(body.nav_series) : []
  const latest = series[series.length - 1]
  const metrics = body.metrics
    ? {
        ...body.metrics,
        latest_nav: latest?.nav ?? body.metrics.latest_nav ?? null,
        latest_nav_date: latest?.price_date ?? (
          body.metrics.latest_nav_date && !isWeekendIsoDate(body.metrics.latest_nav_date)
            ? body.metrics.latest_nav_date
            : null
        ),
        latest_cum_nav: latest?.cum_nav_withdrawal ?? body.metrics.latest_cum_nav ?? null,
        latest_cum_nav_reinvested: latest?.cumulative_nav ?? body.metrics.latest_cum_nav_reinvested ?? null,
      }
    : body.metrics
  return { ...body, nav_series: series, metrics }
}

function alignDetailSeriesToInception<T extends {
  nav_series?: LegacyNavRow[]
  info?: { inception_date?: string | null } | null
  metrics?: Partial<ReturnType<typeof performanceFromSeries>>
}>(body: T): T {
  const series = Array.isArray(body.nav_series) ? body.nav_series : []
  const clipped = sanitizeDetailNavSeries(
    clipRowsOnOrAfterInception(series, body.info?.inception_date),
  )
  if (clipped.length === series.length) return { ...body, nav_series: clipped }
  return {
    ...body,
    nav_series: clipped,
    metrics: { ...body.metrics, ...performanceFromSeries(clipped, body.info?.inception_date) },
  }
}

/** Serve a weekly series when fof99 is the latest source. The stored cache stays complete. */
async function presentFof99WeeklyDetail<T extends {
  nav_series?: LegacyNavRow[]
  info?: { inception_date?: string | null } | null
  metrics?: Partial<ReturnType<typeof performanceFromSeries>> | null
  nav_cadence?: "周频" | null
}>(beian: string, body: T): Promise<T> {
  const series = Array.isArray(body.nav_series) ? body.nav_series : []
  const code = beian.trim()
  if (!code || series.length < 2) return { ...body, nav_cadence: null }
  const shown = await collapseSeriesIfFof99Weekly(code, series)
  if (!shown.weekly) return { ...body, nav_cadence: null }
  const nav_series = sanitizeDetailNavSeries(shown.rows)
  const perf = performanceFromSeries(nav_series, body.info?.inception_date)
  return {
    ...body,
    nav_series,
    nav_cadence: "周频",
    metrics: body.metrics ? { ...body.metrics, ...perf } : perf,
  }
}

/** 团队策略 is highest priority; fall back to 平台策略 only when team data is empty. */
function preferTeamStrategy(
  company: { l1: string | null; l2: string | null; l3: string | null },
  platform: { l1: string | null; l2: string | null; l3: string | null },
): { l1: string | null; l2: string | null; l3: string | null } {
  if (company.l1 || company.l2 || company.l3) return company
  return platform
}

function infoFromListCache(
  beian_hao: string,
  cached: ListCacheFundHeader,
): InfoRow {
  const preferred = preferTeamStrategy(
    {
      l1: cached.company_strategy_l1,
      l2: cached.company_strategy_l2,
      l3: cached.company_strategy_l3,
    },
    {
      l1: cached.platform_strategy_l1,
      l2: cached.platform_strategy_l2,
      l3: cached.platform_strategy_l3,
    },
  )
  return {
    beian_hao: cached.beian_hao ?? beian_hao,
    product_name: cached.product_name,
    short_name: cached.short_name,
    strategy_l1: preferred.l1,
    strategy_l2: preferred.l2,
    strategy_l3: preferred.l3,
    manager: "",
    inception_date: null,
    benchmark: null,
    ret_1w: null,
    ret_1m: null,
    ret_3m: null,
    ret_6m: null,
    ret_1y: null,
    sharpe_1y: cached.sharpe_1y,
    calmar_1y: cached.calmar_1y,
  }
}

async function loadTrackingInfoFallback(beian_hao: string): Promise<InfoRow | undefined> {
  try {
    const rows = await query<{
      register_number: string
      fund_name: string
      short_name: string | null
      company_strategy_one: string | null
      company_strategy_two: string | null
      company_strategy_three: string | null
    }>(
      `SELECT register_number, fund_name, fund_short_name AS short_name,
              company_strategy_one, company_strategy_two, company_strategy_three
       FROM type6_ops_team_full
       WHERE register_number = $1
       LIMIT 1`,
      [beian_hao],
    )
    if (rows[0]) {
      return {
        beian_hao: rows[0].register_number,
        product_name: rows[0].short_name ?? rows[0].fund_name,
        short_name: rows[0].fund_name,
        strategy_l1: rows[0].company_strategy_one,
        strategy_l2: rows[0].company_strategy_two,
        strategy_l3: rows[0].company_strategy_three,
        manager: "",
        inception_date: null,
        benchmark: null,
        ret_1w: null, ret_1m: null, ret_3m: null, ret_6m: null, ret_1y: null,
        sharpe_1y: null, calmar_1y: null,
      }
    }
  } catch { /* table may not exist */ }

  const poolTables = [
    { table: "tracking_pool", nameCol: "product_name", idCol: "register_number" },
    { table: "selected_pool", nameCol: "product_name", idCol: "register_number" },
    { table: "core_pool", nameCol: "product_name", idCol: "register_number" },
    { table: "hy_tracking_pool", nameCol: "product_name", idCol: "register_number" },
    { table: "fof_mom_tracking", nameCol: "product_name", idCol: "register_number" },
    { table: "user_custom_pool", nameCol: "product_name", idCol: "register_number" },
  ]
  for (const p of poolTables) {
    try {
      const rows = await query<{ product_name: string }>(
        `SELECT ${p.nameCol} AS product_name FROM ${p.table} WHERE ${p.idCol} = $1 LIMIT 1`,
        [beian_hao],
      )
      if (rows[0]) {
        return {
          beian_hao,
          product_name: rows[0].product_name,
          short_name: null,
          strategy_l1: null,
          strategy_l2: null,
          strategy_l3: null,
          manager: "",
          inception_date: null,
          benchmark: null,
          ret_1w: null, ret_1m: null, ret_3m: null, ret_6m: null, ret_1y: null,
          sharpe_1y: null, calmar_1y: null,
        }
      }
    } catch { /* table may not exist */ }
  }
  return undefined
}

async function maybeRespondCustomFundDetail(
  rawId: string,
  ownerUserId: string | undefined,
  opts: { refreshNav: boolean },
): Promise<NextResponse | null> {
  const customFund = getCustomFundByCode(rawId)
  if (!customFund) return null
  const customDetail = tryGetCustomFundPrivateDetail(rawId, ownerUserId)
  if (!customDetail) {
    return NextResponse.json({ error: "Fund not found" }, { status: 404 })
  }
  if (opts.refreshNav) {
    // Splice/fixed-income rebuild can wait on AMAC NAV; don't block first paint.
    void ensureCustomFundNavFresh(customFund.product_code).catch((err) => {
      console.warn("[private-funds/detail] custom fund nav refresh skipped:", err)
    })
  }
  const teamBenchmark = await loadTeamBenchmark(
    [customDetail.info.beian_hao, rawId].filter(Boolean),
  ).catch(() => null)
  return NextResponse.json({
    ...customDetail,
    info: {
      ...customDetail.info,
      team_benchmark: teamBenchmark || customDetail.info.benchmark || null,
    },
  })
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ beian_hao: string }> },
) {
  try {
    const { beian_hao: rawParam } = await params
    const rawId = (() => {
      try {
        return decodeURIComponent(rawParam).trim()
      } catch {
        return rawParam.trim()
      }
    })()

    const phase = new URL(req.url).searchParams.get("phase")
    const ownerUserId = String(req.headers.get("x-market-user-id") || "").trim() || undefined

    // 自建基金 share this route with AMAC products. Resolve them first so a
    // product-code click does not wait on list-cache / fuzzy name lookups.
    const customEarly = await maybeRespondCustomFundDetail(rawId, ownerUserId, {
      refreshNav: phase !== "header",
    })
    if (customEarly) return customEarly

    const publicEnhanced = await publicEnhancedIndexDetailResponse(rawId)
    if (publicEnhanced) return publicEnhanced

    if (!canonicalizeFundRouteId(rawId)) {
      return NextResponse.json({ error: "Fund not found" }, { status: 404 })
    }

    // Instant paint path: serve name / latest NAV / period returns from list caches.
    if (phase === "header") {
      const cached = await lookupListCacheFundHeader(rawId)
      if (cached) {
        const payload = buildDetailHeaderFromListCache(rawId, cached)
        const [teamBenchmark, navCache, manualOperationDate, inceptionDate, workingState] = await Promise.all([
          loadTeamBenchmark(
            [payload.info.beian_hao, rawId].filter(Boolean),
          ).catch(() => null),
          getDetailNavCache(
            payload.info.beian_hao,
            payload.info.product_name,
          ).catch(() => null),
          loadManualOperationDate([payload.info.beian_hao, rawId]),
          lookupProductInceptionDate(payload.info.beian_hao || rawId).catch(() => null),
          lookupAmacWorkingState(payload.info.beian_hao || rawId).catch(() => null),
        ])
        const headerSeries = sanitizeDetailNavSeries(clipRowsOnOrAfterInception(
          seriesForHeaderPaint(navCache, payload.nav_series, payload.info.beian_hao || rawId),
          inceptionDate,
        ))
        const headerPerf = headerSeries.length >= 2 ? performanceFromSeries(headerSeries, inceptionDate) : null
        const headerBody = {
          ...payload,
          nav_series: headerSeries,
          info: {
            ...payload.info,
            team_benchmark: teamBenchmark,
            operation_date: manualOperationDate,
            inception_date: inceptionDate,
            working_state: workingState,
          },
          metrics: headerPerf ? { ...payload.metrics, ...headerPerf } : payload.metrics,
        }
        return NextResponse.json(
          await presentFof99WeeklyDetail(payload.info.beian_hao || rawId, headerBody),
        )
      }
      return NextResponse.json({ error: "Header cache miss", partial: true }, { status: 404 })
    }

    // Resolve identity + list-cache hint in parallel (cache also feeds the NAV fast path).
    const [beian_hao, listHeaderEarly, teamManualMap] = await Promise.all([
      resolveRouteFundIdFast(rawId),
      lookupListCacheFundHeader(rawId),
      loadManualTeamNavBatch([rawId]),
    ])

    const cacheKey = beian_hao || rawId
    let teamManualPoints = [
      ...manualNavPointsForBeian(teamManualMap, rawId),
      ...manualNavPointsForBeian(teamManualMap, beian_hao),
    ]
    const cachedDetail = getDetailResponseMemoryCache(cacheKey)
    const memorySeries = Array.isArray((cachedDetail as { nav_series?: unknown } | null)?.nav_series)
      ? (cachedDetail as { nav_series: Parameters<typeof detailNavCacheCoversTeamDates>[0]["nav_series"] }).nav_series
      : []
    const memoryCoversTeam = cachedDetail != null && detailNavCacheCoversTeamDates(
      { nav_series: memorySeries },
      teamManualPoints.map((point) => point.nav_date),
    )
    const memoryListTipRows = cachedDetail
      ? await query<{ latest_nav_date: string | null }>(
          `SELECT latest_nav_date::text AS latest_nav_date
           FROM private_fund_info
           WHERE beian_hao = $1 OR beian_hao = $2
           ORDER BY CASE WHEN beian_hao = $1 THEN 0 ELSE 1 END
           LIMIT 1`,
          [cacheKey, rawId],
        ).catch(() => [] as { latest_nav_date: string | null }[])
      : []
    const memoryListTip = (memoryListTipRows[0]?.latest_nav_date ?? "").slice(0, 10)
    const memoryCoversListTip = !memoryListTip || navSeriesTipDate(memorySeries) >= memoryListTip
    const memoryMissesFof99Hole = memorySeries.length > 0
      ? await detailCacheMissesFof99InsideStrayTail(cacheKey, memorySeries)
      : false
    if (
      cachedDetail
      && memorySeries.length > 0
      && memoryCoversTeam
      && memoryCoversListTip
      && !memoryMissesFof99Hole
      && detailNavCacheMatchesSeed({ nav_series: memorySeries }, cacheKey)
    ) {
      const body = sanitizeDetailBody(cachedDetail as Parameters<typeof sanitizeDetailBody>[0])
      const [teamBenchmark, manualOperationDate, workingState] = await Promise.all([
        loadTeamBenchmark([cacheKey, rawId].filter(Boolean)).catch(() => null),
        loadManualOperationDate([cacheKey, beian_hao, rawId]),
        lookupAmacWorkingState(cacheKey || rawId).catch(() => null),
      ])
      if (body && typeof body === "object" && "info" in body && body.info && typeof body.info === "object") {
        const cachedInfo = body.info as {
          product_name?: string | null
          former_product_name?: string | null
          team_benchmark?: string | null
          operation_date?: string | null
        }
        const cachedAmacName = await lookupAmacFundName(rawId).catch(() => null)
        const officialName = preferAmacOfficialName(cachedInfo.product_name, cachedAmacName)
        const storedName = (cachedInfo.former_product_name ?? cachedInfo.product_name ?? "").trim()
        const response = {
          ...body,
          info: {
            ...cachedInfo,
            product_name: officialName,
            former_product_name:
              officialName && storedName && officialName !== storedName ? storedName : null,
            team_benchmark: teamBenchmark ?? cachedInfo.team_benchmark ?? null,
            operation_date: manualOperationDate,
            working_state:
              workingState
              ?? (cachedInfo as { working_state?: string | null }).working_state
              ?? null,
          },
        }
        return NextResponse.json(
          await presentFof99WeeklyDetail(cacheKey, alignDetailSeriesToInception(response)),
        )
      }
      return NextResponse.json(
        await presentFof99WeeklyDetail(cacheKey, alignDetailSeriesToInception(body)),
      )
    }

    const infoRows = await query<InfoRow>(
      `SELECT beian_hao, product_name, NULL::text AS short_name, strategy_l1, strategy_l2, NULL::text AS strategy_l3, manager,
              inception_date::text AS inception_date, benchmark,
              ret_1w::text, ret_1m::text, ret_3m::text, ret_6m::text, ret_1y::text,
              sharpe_1y::text, calmar_1y::text,
              latest_nav_date::text AS latest_nav_date
       FROM private_fund_info WHERE beian_hao = $1`,
      [beian_hao],
    )

    const bflRows = infoRows[0]
      ? []
      : await query<InfoRow>(
          `SELECT beian_hao, product_name, short_name,
                  strategy_one AS strategy_l1,
                  strategy_two AS strategy_l2,
                  strategy_three AS strategy_l3,
                  ''::text     AS manager,
                  NULL::text   AS inception_date,
                  NULL::text   AS benchmark,
                  NULL::text   AS ret_1w,
                  NULL::text   AS ret_1m,
                  NULL::text   AS ret_3m,
                  NULL::text   AS ret_6m,
                  NULL::text   AS ret_1y,
                  NULL::text   AS sharpe_1y,
                  NULL::text   AS calmar_1y
           FROM private_fund_info_bfl
           WHERE beian_hao = $1`,
          [beian_hao],
        )

    const trackingRow = (infoRows[0] || bflRows[0])
      ? undefined
      : await loadTrackingInfoFallback(beian_hao)

    let info: InfoRow | null | undefined = infoRows[0] ?? bflRows[0] ?? trackingRow
    let listHeader =
      listHeaderEarly
      ?? (rawId !== beian_hao ? await lookupListCacheFundHeader(beian_hao) : null)

    const managedRouteOverride =
      lookupManagedProductOverride(rawId)
      ?? lookupManagedProductOverride(beian_hao)
    if (managedRouteOverride) {
      const overrideInfo = await lookupFundInfoFallback(managedRouteOverride.beian_hao)
      if (overrideInfo) info = overrideInfo
    } else if (!info) {
      // Exact FOF/list-cache hit wins over email fallbacks that may carry
      // TA-virtual investor names (AVM35A → "荣熙共赢A类").
      const listBeian = listHeader?.beian_hao?.trim()
      if (
        listHeader
        && listBeian
        && listBeian.toUpperCase() === (beian_hao || rawId).toUpperCase()
      ) {
        info = infoFromListCache(beian_hao, listHeader)
      } else {
        info =
          (await lookupFundInfoFallback(beian_hao))
          ?? (rawId !== beian_hao ? await lookupFundInfoFallback(rawId) : null)
      }
    }

    if (!info && listHeader) {
      info = infoFromListCache(beian_hao, listHeader)
    }
    if (!info) {
      if (rawId !== beian_hao) {
        const customRemapped = await maybeRespondCustomFundDetail(beian_hao, ownerUserId, {
          refreshNav: true,
        })
        if (customRemapped) return customRemapped
      }

      // Element-extract / picker may link to a synthesized share-class code (e.g. AJD58B)
      // before the tier row exists. Materialize it from the main product (SAJD58).
      const ensured =
        await ensureShareClassBeianProduct(rawId)
        ?? (rawId !== beian_hao ? await ensureShareClassBeianProduct(beian_hao) : null)
      if (ensured?.beian_hao) {
        const ensuredRows = await query<InfoRow>(
          `SELECT beian_hao, product_name, short_name,
                  strategy_one AS strategy_l1,
                  strategy_two AS strategy_l2,
                  strategy_three AS strategy_l3,
                  ''::text     AS manager,
                  NULL::text   AS inception_date,
                  NULL::text   AS benchmark,
                  NULL::text   AS ret_1w,
                  NULL::text   AS ret_1m,
                  NULL::text   AS ret_3m,
                  NULL::text   AS ret_6m,
                  NULL::text   AS ret_1y,
                  NULL::text   AS sharpe_1y,
                  NULL::text   AS calmar_1y
           FROM private_fund_info_bfl
           WHERE beian_hao = $1
           LIMIT 1`,
          [ensured.beian_hao],
        ).catch(() => [] as InfoRow[])
        info = ensuredRows[0] ?? {
          beian_hao: ensured.beian_hao,
          product_name: ensured.product_name,
          short_name: ensured.product_name,
          strategy_l1: null,
          strategy_l2: null,
          strategy_l3: null,
          manager: "",
          inception_date: null,
          benchmark: null,
          ret_1w: null,
          ret_1m: null,
          ret_3m: null,
          ret_6m: null,
          ret_1y: null,
          sharpe_1y: null,
          calmar_1y: null,
        }
      }
      if (!info) return NextResponse.json({ error: "Fund not found" }, { status: 404 })
    }

    const routeBeianHao = info.beian_hao || beian_hao
    const productName = info.product_name ?? ""
    let shortName = info.short_name ?? ""
    let strategy_l3: string | null = info.strategy_l3 ?? null

    const needsExtraManual = manualNavPointsForBeian(teamManualMap, routeBeianHao).length === 0
    // Overlap the large NAV-cache read with identity lookups. Freshness is checked after.
    const navCachePromise = getDetailNavCache(routeBeianHao, productName).catch(() => null)
    const [extraManual, nextListHeader, bflNameRows, trackKeys] = await Promise.all([
      needsExtraManual ? loadManualTeamNavBatch([routeBeianHao]) : Promise.resolve(null),
      listHeader
        ? Promise.resolve(listHeader)
        : lookupListCacheFundHeader(routeBeianHao).then((hit) =>
            hit ?? lookupListCacheFundHeader(productName),
          ),
      query<{ product_name: string; short_name: string | null }>(
        `SELECT product_name, short_name FROM private_fund_info_bfl WHERE beian_hao = $1 LIMIT 1`,
        [routeBeianHao],
      ).catch(() => [] as { product_name: string; short_name: string | null }[]),
      resolveFundElementsBeianKeys(routeBeianHao, productName),
    ])
    if (extraManual) {
      teamManualPoints = [
        ...teamManualPoints,
        ...manualNavPointsForBeian(extraManual, routeBeianHao),
      ]
    }
    if (!listHeader && nextListHeader) listHeader = nextListHeader
    if (!shortName && bflNameRows[0]?.short_name) {
      shortName = bflNameRows[0].short_name
    }
    const emailNameAliases = [
      bflNameRows[0]?.product_name,
      bflNameRows[0]?.short_name,
      info.product_name,
      info.short_name,
    ]

    const managedOverride =
      lookupManagedProductOverride(routeBeianHao)
      ?? lookupManagedProductOverride(productName)
      ?? lookupManagedProductOverride(rawId)

    // Track keys were resolved with the NAV cache read. Share-class codes
    // (VN917B) have no AMAC/BFL row — inherit parent SVN917 like 基金档案.
    // Keep operation_date out of this SELECT — a missing column would blank
    // 成立时间 / 管理人 / 规模 the same way it blanks 基金档案 申赎 fields.
    const bflTrackRows = await loadBasicinfoTrackByBeianKeys<{
      scale: string | null
      manager_names: string | null
      advisor: string | null
      register_code: string | null
      inception_date: string | null
    }>(
      trackKeys,
      `SELECT scale, manager_names, advisor, register_code,
              inception_date::text AS inception_date
       FROM basicinfo_bfl_track`,
    ).catch(() => [] as {
      scale: string | null
      manager_names: string | null
      advisor: string | null
      register_code: string | null
      inception_date: string | null
    }[])
    const bflTrack = bflTrackRows[0]
    const trackAdvisor = bflTrack?.advisor?.trim() || null

    // Prefer persistent detail NAV cache (same series as loadDetailNavSeriesFast).
    // Freshness: tip date must not lag FOF/在管/跟踪 list-cache OR 私募基金
    // private_fund_info (火富牛 writes the list without rebuilding this cache).
    const privateListTip = (info.latest_nav_date ?? "").slice(0, 10)
    if (
      privateListTip
      && /^\d{4}-\d{2}-\d{2}$/.test(privateListTip)
      && (!listHeader?.nav_date || privateListTip > listHeader.nav_date.slice(0, 10))
    ) {
      listHeader = listHeader
        ? { ...listHeader, nav_date: privateListTip }
        : listHeader
    }
    const pgCached = await navCachePromise
    const pgMissesFof99Hole = pgCached != null
      ? await detailCacheMissesFof99InsideStrayTail(routeBeianHao, pgCached.nav_series)
      : false
    const pgCacheHit =
      pgCached != null
      && isDetailNavCacheFresh(pgCached, listHeader, privateListTip)
      && detailNavCacheCoversTeamDates(
        pgCached,
        teamManualPoints.map((point) => point.nav_date),
      )
      && !pgMissesFof99Hole
      && detailNavCacheMatchesSeed(pgCached, routeBeianHao)

    const [strategyL3Rows, type6StrategyRows, navSeriesRaw, amacResolved, teamBenchmark, manualOperationDate] = await Promise.all([
      strategy_l3
        ? Promise.resolve([] as { l3: string | null }[])
        : query<{ l3: string | null }>(
            `SELECT strategy_three::text AS l3 FROM private_fund_info_bfl WHERE beian_hao = $1 LIMIT 1`,
            [routeBeianHao],
          ).catch(() => [] as { l3: string | null }[]),
      // type6 holds both company (团队) and platform (平台) strategies.
      // Detail tags / 编辑要素 → 团队策略 must prefer company whenever present.
      query<{
        company_strategy_one: string | null
        company_strategy_two: string | null
        company_strategy_three: string | null
        platform_strategy_one: string | null
        platform_strategy_two: string | null
        platform_strategy_three: string | null
      }>(
        `SELECT NULLIF(BTRIM(company_strategy_one), '')    AS company_strategy_one,
                NULLIF(BTRIM(company_strategy_two), '')    AS company_strategy_two,
                NULLIF(BTRIM(company_strategy_three), '')  AS company_strategy_three,
                NULLIF(BTRIM(platform_strategy_one), '')   AS platform_strategy_one,
                NULLIF(BTRIM(platform_strategy_two), '')   AS platform_strategy_two,
                NULLIF(BTRIM(platform_strategy_three), '') AS platform_strategy_three
         FROM type6_ops_team_full
         WHERE register_number = $1
         ORDER BY updated_at DESC NULLS LAST, id DESC
         LIMIT 1`,
        [routeBeianHao],
      ).catch(() => [] as {
        company_strategy_one: string | null
        company_strategy_two: string | null
        company_strategy_three: string | null
        platform_strategy_one: string | null
        platform_strategy_two: string | null
        platform_strategy_three: string | null
      }[]),
      pgCacheHit && pgCached
        ? Promise.resolve(pgCached.nav_series)
        : loadDetailNavSeriesFast({
            beian_hao: routeBeianHao,
            product_name: productName,
            short_name: shortName,
            rawId,
            emailNameAliases,
            listHeader,
          }),
      lookupAmacFundMetadata(routeBeianHao, {
        managerHint: trackAdvisor || info.manager?.trim() || null,
        registerCode: bflTrack?.register_code ?? null,
      }),
      loadTeamBenchmark([routeBeianHao, beian_hao, rawId].filter(Boolean)).catch(() => null),
      loadManualOperationDate([routeBeianHao, beian_hao, rawId, ...trackKeys]),
    ])
    const inceptionForSeries =
      info.inception_date?.slice(0, 10)
      ?? bflTrack?.inception_date?.slice(0, 10)
      ?? amacResolved?.establish_date?.slice(0, 10)
      ?? null
    const nav_series = sanitizeDetailNavSeries(
      clipRowsOnOrAfterInception(navSeriesRaw, inceptionForSeries),
    )
    // Parent history shown on an empty A/B/C page must not be written back as
    // that share's own cache or list tip (TE102B has no series of its own).
    const borrowedFamilyNav = seriesBorrowedFromShareClassFamily(navSeriesRaw)
    const shownForTips = await collapseSeriesIfFof99Weekly(routeBeianHao, nav_series)
    const tipSeries = shownForTips.weekly
      ? sanitizeDetailNavSeries(shownForTips.rows)
      : nav_series

    if (navSeriesRaw.length > 0 && !borrowedFamilyNav) {
      if (!pgCacheHit) {
        // Cache keeps every point. List 涨跌幅 follows the series this page shows.
        void persistDetailNavSeries({
          beian_hao: routeBeianHao,
          product_name: productName,
          short_name: shortName || null,
          nav_series,
          skipListTips: true,
        })
      }
      void syncListTipsFromDetailSeries({
        beian_hao: routeBeianHao,
        product_name: productName,
        nav_series: tipSeries,
      })
    }

    const type6Strategy = type6StrategyRows[0]
    if (type6Strategy) {
      const preferred = preferTeamStrategy(
        {
          l1: type6Strategy.company_strategy_one,
          l2: type6Strategy.company_strategy_two,
          l3: type6Strategy.company_strategy_three,
        },
        {
          // Prefer type6 platform over BFL strategy_* when team data is empty.
          l1: type6Strategy.platform_strategy_one ?? info.strategy_l1,
          l2: type6Strategy.platform_strategy_two ?? info.strategy_l2,
          l3: type6Strategy.platform_strategy_three ?? strategy_l3 ?? info.strategy_l3,
        },
      )
      info = {
        ...info,
        strategy_l1: preferred.l1,
        strategy_l2: preferred.l2,
        strategy_l3: preferred.l3,
      }
      strategy_l3 = preferred.l3
    } else if (!strategy_l3) {
      strategy_l3 = strategyL3Rows[0]?.l3 ?? null
    }

    const scale = bflTrack?.scale?.trim() || amacResolved?.mgmt_scale || null
    const manager_names = bflTrack?.manager_names?.trim() || null
    const hasSeed = loadManagedProductNavSeed(routeBeianHao).length > 0
    const nav_data_source: "team" | "platform" =
      managedOverride || hasSeed || teamManualPoints.length > 0 ? "team" : "platform"

    const perf = performanceFromSeries(nav_series, inceptionForSeries)

    const body = {
      partial: false,
      info: {
        ...info,
        product_name: preferAmacOfficialName(info.product_name, amacResolved?.fund_name),
        former_product_name: (() => {
          const official = preferAmacOfficialName(info.product_name, amacResolved?.fund_name)
          const stored = (info.product_name ?? "").trim()
          return official && stored && official !== stored ? stored : null
        })(),
        strategy_l3,
        scale,
        manager_names,
        inception_date: inceptionForSeries,
        operation_date: manualOperationDate,
        team_benchmark: teamBenchmark,
        manager:
          preferOfficialManagerName(
            info.manager?.trim() || trackAdvisor,
            amacResolved?.manager_name,
          ) || info.manager,
        manager_registration_no: amacResolved?.registration_no ?? null,
        working_state: amacResolved?.working_state ?? null,
        ret_1w: info.ret_1w ?? pctFromCache(listHeader?.ret_1w) ?? null,
        ret_1m: info.ret_1m ?? pctFromCache(listHeader?.ret_1m) ?? null,
        ret_3m: info.ret_3m ?? pctFromCache(listHeader?.ret_3m) ?? null,
        ret_6m: info.ret_6m ?? pctFromCache(listHeader?.ret_6m) ?? null,
        ret_1y: info.ret_1y ?? pctFromCache(listHeader?.ret_1y) ?? null,
        sharpe_1y: info.sharpe_1y ?? listHeader?.sharpe_1y ?? null,
        calmar_1y: info.calmar_1y ?? listHeader?.calmar_1y ?? null,
      },
      nav_series,
      nav_data_source,
      metrics: perf,
    }

    const safeBody = sanitizeDetailBody(body)
    rememberDetailResponseMemoryCache(cacheKey, safeBody)
    if (routeBeianHao !== cacheKey) {
      rememberDetailResponseMemoryCache(routeBeianHao, safeBody)
    }

    return NextResponse.json(await presentFof99WeeklyDetail(routeBeianHao, safeBody))
  } catch (err) {
    console.error("[private-funds/detail]", err)
    const message = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ error: "Failed to load fund detail", detail: message }, { status: 500 })
  }
}
