import { NextResponse } from "next/server"
import { query } from "@/lib/db"
import { sanitizeRiskMetricText } from "@/lib/fund-nav-metrics"
import {
  buildEmailNavLatestExprs,
  buildEmailNavLatestJoins,
} from "@/lib/server/email-nav-query"
import {
  ensureTrackingFundsListCachePopulated,
  shouldUseTrackingFundsListCache,
} from "@/lib/server/tracking-funds-list-cache-pg"
import { enrichTrackFundMetricsRows, overlayPlatformInfoNavOnTrackRows, overlayTeamNavOnTrackRows } from "@/lib/server/list-cache-nav-batch"
import {
  buildListResponseCacheKey,
  invalidateListResponseCache,
  withListResponseCache,
} from "@/lib/server/list-response-cache"
import { EMAIL_OPS_POOL_KEY } from "@/lib/server/email-tracking-pool-sync"
import { recordInteractiveUserTraffic } from "@/lib/server/user-activity-priority"
import { sqlSubjectNameIsStockCostBucket } from "@/lib/server/fund-holding-code"
import { appendStrategyLevelFilter } from "@/lib/ma/strategy-unconfigured"
import { applyFundElementListSort, overlayFundElementListFields } from "@/lib/server/fund-elements-lookup"
import { overlayLatestChangeDate, sqlLatestChangeAt } from "@/lib/server/product-latest-change"
import { attachJyPoolFlags, collapseAliasedTrackingIdentities, parsePoolPresence, purgeValuationFilenameIdentities,
  repairBogusBeianIdentities, REGISTER_POOL_TABLE, sqlPoolPresenceClause, teamVisibleTrackingFundsUnionSql, type PoolPresence } from "@/lib/server/tracking-pool-membership"
import { expandFundSearchKeywords, sqlNameOrCodeShareClass, sqlPreferAmacOfficialName } from "@/lib/server/fund-name-match"
import { resolveTrackingKeywordBeianCodes } from "@/lib/server/tracking-keyword-search"
import { sqlTrackingHiddenParentCte, sqlTrackingIdentityKeyColumns, sqlTrackingVisibleWhere, sqlVisibleTrackingIdentity } from "@/lib/server/tracking-list-identity"
import { ensureTrackingFirstEntryReady } from "@/lib/server/tracking-first-entry"
import { ensureAmacFundNoUpperIndex, overlayAmacOfficialProductNames } from "@/lib/server/amac-fund-metadata"
import { cleanValuationDerivedFundName, isValuationReportTitle } from "@/lib/server/valuation-filename"

function appendEmailOpsJyPoolFilters(
  where: string[],
  pool: string,
  codeExpr: string,
  inJy: PoolPresence,
  inSelected: PoolPresence,
) {
  if (pool !== EMAIL_OPS_POOL_KEY) return
  const jy = sqlPoolPresenceClause(codeExpr, "jy", inJy)
  const selected = sqlPoolPresenceClause(codeExpr, "selected", inSelected)
  if (jy) where.push(jy)
  if (selected) where.push(selected)
}

async function withEmailOpsJyFlags<T extends { beian_hao: string }>(pool: string, rows: T[]): Promise<T[]> {
  if (pool !== EMAIL_OPS_POOL_KEY || rows.length === 0) return rows
  try {
    return await attachJyPoolFlags(rows)
  } catch (err) {
    console.warn("[tracking-funds/list] JY pool flags skipped:", err)
    return rows
  }
}

function appendProductKeywordFilter(
  keyword: string,
  nameExprs: string[],
  where: string[],
  filterParams: unknown[],
) {
  const terms = expandFundSearchKeywords(keyword)
  if (terms.length === 0) return
  const parts: string[] = []
  for (const term of terms) {
    filterParams.push(`%${term}%`)
    const idx = filterParams.length
    for (const expr of nameExprs) {
      parts.push(`${expr} ILIKE $${idx}`)
    }
  }
  where.push(`(${parts.join(" OR ")})`)
}

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** 估值表 股票成本_* / 基金成本 parent buckets must never appear as 跟踪产品. */
const SQL_EXCLUDE_STOCK_COST_BUCKET = `NOT ${sqlSubjectNameIsStockCostBucket("COALESCE(i.product_name, '')")}`

/** Test rows such as SD8500_test_* / "Test Fund …" stay out of the tracking book. */
const SQL_EXCLUDE_TEST_PRODUCT = `COALESCE(i.beian_hao, '') !~* '_test_'
  AND COALESCE(i.product_name, '') !~* '^test fund\\b'
  AND COALESCE(i.product_name, '') !~ '测试基金|测试产品'`

declare global {
  // One-shot: drop stale list JSON that still contains 股票成本_* rows.
  var _trackingListStockCostCacheBustV3: boolean | undefined
  // One-shot: drop list JSON cached before 开放日/费率 sortable ORDER BY.
  var _trackingListElementSortCacheBustV1: boolean | undefined
  // One-shot: drop 全部 results that still included the hidden BFL catalog.
  var _trackingListVisiblePoolsCacheBustV1: boolean | undefined
  // One-shot: drop list JSON from before SAFF24 / 磐松量化选股进取1号 identity split.
  var _trackingListSaff24IdentityCacheBustV1: boolean | undefined
  var _trackingListSaff24IdentityCacheBustV2: boolean | undefined
  var _trackingListSaff24IdentityCacheBustV3: boolean | undefined
  var _trackingListSaff24IdentityCacheBustV4: boolean | undefined
  var _trackingListAmacNameCacheBustV1: boolean | undefined
  var _trackingListValuationFilenameCacheBustV1: boolean | undefined
  var _trackingListValuationFilenameCacheBustV2: boolean | undefined
  var _trackingListNameAliasDedupeV1: boolean | undefined
  // One-shot: drop list JSON that still showed parent + A/B/C of the same product.
  var _trackingListParentShareClassDedupeV1: boolean | undefined
  // One-shot: drop the AAEO3A duplicate of 诚奇睿盈对冲2号A类 (QH717A).
  var _trackingListCustodianAliasCollapseV1: boolean | undefined
  // One-shot: drop the ABFJ9A duplicate of 藤创藤达CTA1号A类 (BJN16A).
  var _trackingListCustodianAliasCollapseV2: boolean | undefined
  var _trackingListTestProductExcludeV1: boolean | undefined
  // One-shot: drop 诚奇浦江CTA1号A类 shown twice (SSB595A +0.34% beside SB595A).
  var _trackingListShareAliasDedupeV1: boolean | undefined
  // One-shot: drop list JSON that used a pool-sync / cache refresh as 首次入表.
  var _trackingListFirstEntryDateV1: boolean | undefined
}

interface NavJoinConfig {
  latestNavJoin: string
  fallbackNavExpr: string
  fallbackDateExpr: string
  fallbackPctExpr: string
  allowedSort: Record<string, string>
  navScalarExpr: (days: number, cutoffExpr: string) => string
}

const TYPE6_LATEST_JOIN = (cutoffExpr: string) => `
    LEFT JOIN LATERAL (
      SELECT nav::numeric AS nav, price_date, price_change::numeric AS price_change
      FROM private_fund_nav_group_type6 n
      WHERE n.price_date <= ${cutoffExpr}
        AND (
          n.beian_hao = i.beian_hao
          OR n.product_name = i.product_name
          OR (i.short_name IS NOT NULL AND n.product_name = i.short_name)
        )
      ORDER BY
        CASE
          WHEN n.beian_hao = i.beian_hao THEN 0
          WHEN n.product_name = i.product_name THEN 1
          ELSE 2
        END,
        n.price_date DESC
      LIMIT 1
    ) nt6 ON true`

const LEGACY_LATEST_JOIN = (cutoffExpr: string) => `
    LEFT JOIN LATERAL (
      SELECT nav::numeric AS nav, price_date, price_change::numeric AS price_change
      FROM private_fund_nav_group
      WHERE beian_hao = i.beian_hao AND price_date <= ${cutoffExpr}
      ORDER BY price_date DESC LIMIT 1
    ) ng ON true
    LEFT JOIN LATERAL (
      SELECT nav::numeric AS nav, price_date, price_change::numeric AS price_change
      FROM private_fund_nav_group
      WHERE product_name = i.product_name AND price_date <= ${cutoffExpr}
      ORDER BY price_date DESC LIMIT 1
    ) ng_name ON true
    LEFT JOIN LATERAL (
      SELECT nav::numeric AS nav, price_date, price_change::numeric AS price_change
      FROM private_fund_nav_group
      WHERE i.short_name IS NOT NULL AND product_name = i.short_name AND price_date <= ${cutoffExpr}
      ORDER BY price_date DESC LIMIT 1
    ) ng_short ON true
    LEFT JOIN LATERAL (
      SELECT nav::numeric AS nav, price_date, price_change::numeric AS price_change
      FROM private_fund_nav_group_hy
      WHERE beian_hao = i.beian_hao AND price_date <= ${cutoffExpr}
      ORDER BY price_date DESC LIMIT 1
    ) nh ON true
    LEFT JOIN LATERAL (
      SELECT nav::numeric AS nav, price_date, price_change::numeric AS price_change
      FROM private_fund_nav_group_hy
      WHERE product_name = i.product_name AND price_date <= ${cutoffExpr}
      ORDER BY price_date DESC LIMIT 1
    ) nh_name ON true
    LEFT JOIN LATERAL (
      SELECT nav::numeric AS nav, price_date, price_change::numeric AS price_change
      FROM private_fund_nav_group_hy
      WHERE i.short_name IS NOT NULL AND product_name = i.short_name AND price_date <= ${cutoffExpr}
      ORDER BY price_date DESC LIMIT 1
    ) nh_short ON true
    LEFT JOIN LATERAL (
      SELECT nav::numeric AS nav, price_date, price_change::numeric AS price_change
      FROM private_fund_nav
      WHERE beian_hao = i.beian_hao AND price_date <= ${cutoffExpr}
      ORDER BY price_date DESC LIMIT 1
    ) nf ON true
    LEFT JOIN LATERAL (
      SELECT nav::numeric AS nav, price_date, price_change::numeric AS price_change
      FROM private_fund_nav
      WHERE product_name = i.product_name AND price_date <= ${cutoffExpr}
      ORDER BY price_date DESC LIMIT 1
    ) nf_name ON true
    LEFT JOIN LATERAL (
      SELECT nav::numeric AS nav, price_date, price_change::numeric AS price_change
      FROM private_fund_nav
      WHERE i.short_name IS NOT NULL AND product_name = i.short_name AND price_date <= ${cutoffExpr}
      ORDER BY price_date DESC LIMIT 1
    ) nf_short ON true`

function type6ScalarExpr(days: number, cutoffExpr: string): string {
  return `(SELECT n.nav::numeric
    FROM private_fund_nav_group_type6 n
    WHERE n.price_date <= ${cutoffExpr} - INTERVAL '${days} days'
      AND (
        n.beian_hao = i.beian_hao
        OR n.product_name = i.product_name
        OR (i.short_name IS NOT NULL AND n.product_name = i.short_name)
      )
    ORDER BY
      CASE
        WHEN n.beian_hao = i.beian_hao THEN 0
        WHEN n.product_name = i.product_name THEN 1
        ELSE 2
      END,
      n.price_date DESC
    LIMIT 1)`
}

function type6ScalarParts(days: number, cutoffExpr: string): string[] {
  return [type6ScalarExpr(days, cutoffExpr)]
}

function legacyScalarParts(days: number, cutoffExpr: string): string[] {
  return [
    `(SELECT ngc.nav::numeric FROM private_fund_nav_group ngc
     WHERE ngc.beian_hao = i.beian_hao AND ngc.price_date <= ${cutoffExpr} - INTERVAL '${days} days'
     ORDER BY ngc.price_date DESC LIMIT 1)`,
    `(SELECT ngn.nav::numeric FROM private_fund_nav_group ngn
     WHERE ngn.product_name = i.product_name AND ngn.price_date <= ${cutoffExpr} - INTERVAL '${days} days'
     ORDER BY ngn.price_date DESC LIMIT 1)`,
    `(SELECT ngs.nav::numeric FROM private_fund_nav_group ngs
     WHERE i.short_name IS NOT NULL AND ngs.product_name = i.short_name AND ngs.price_date <= ${cutoffExpr} - INTERVAL '${days} days'
     ORDER BY ngs.price_date DESC LIMIT 1)`,
    `(SELECT nhc.nav::numeric FROM private_fund_nav_group_hy nhc
     WHERE nhc.beian_hao = i.beian_hao AND nhc.price_date <= ${cutoffExpr} - INTERVAL '${days} days'
     ORDER BY nhc.price_date DESC LIMIT 1)`,
    `(SELECT nhn.nav::numeric FROM private_fund_nav_group_hy nhn
     WHERE nhn.product_name = i.product_name AND nhn.price_date <= ${cutoffExpr} - INTERVAL '${days} days'
     ORDER BY nhn.price_date DESC LIMIT 1)`,
    `(SELECT nhs.nav::numeric FROM private_fund_nav_group_hy nhs
     WHERE i.short_name IS NOT NULL AND nhs.product_name = i.short_name AND nhs.price_date <= ${cutoffExpr} - INTERVAL '${days} days'
     ORDER BY nhs.price_date DESC LIMIT 1)`,
    `(SELECT nfc.nav::numeric FROM private_fund_nav nfc
     WHERE nfc.beian_hao = i.beian_hao AND nfc.price_date <= ${cutoffExpr} - INTERVAL '${days} days'
     ORDER BY nfc.price_date DESC LIMIT 1)`,
    `(SELECT nfn.nav::numeric FROM private_fund_nav nfn
     WHERE nfn.product_name = i.product_name AND nfn.price_date <= ${cutoffExpr} - INTERVAL '${days} days'
     ORDER BY nfn.price_date DESC LIMIT 1)`,
    `(SELECT nfs.nav::numeric FROM private_fund_nav nfs
     WHERE i.short_name IS NOT NULL AND nfs.product_name = i.short_name AND nfs.price_date <= ${cutoffExpr} - INTERVAL '${days} days'
     ORDER BY nfs.price_date DESC LIMIT 1)`,
  ]
}

function buildNavJoinConfig(pool: string, cutoffExpr: string): NavJoinConfig {
  const useType6Only = pool === "bfl_ops"
  const fallbackNavExpr = useType6Only
    ? "nt6.nav"
    : "COALESCE(ng.nav, ng_name.nav, ng_short.nav, nh.nav, nh_name.nav, nh_short.nav, nf.nav, nf_name.nav, nf_short.nav)"
  const fallbackDateExpr = useType6Only
    ? "nt6.price_date"
    : "COALESCE(ng.price_date, ng_name.price_date, ng_short.price_date, nh.price_date, nh_name.price_date, nh_short.price_date, nf.price_date, nf_name.price_date, nf_short.price_date)"
  const fallbackPctExpr = useType6Only
    ? "nt6.price_change"
    : "COALESCE(ng.price_change, ng_name.price_change, ng_short.price_change, nh.price_change, nh_name.price_change, nh_short.price_change, nf.price_change, nf_name.price_change, nf_short.price_change)"

  return {
    latestNavJoin: useType6Only ? TYPE6_LATEST_JOIN(cutoffExpr) : LEGACY_LATEST_JOIN(cutoffExpr),
    fallbackNavExpr,
    fallbackDateExpr,
    fallbackPctExpr,
    allowedSort: {
      product_name: "i.product_name",
      first_added_at: "fe.first_entry_date",
      latest_change_date: sqlLatestChangeAt("i.beian_hao"),
      latest_nav: `COALESCE(en.nav, ${fallbackNavExpr})::numeric`,
      latest_nav_date: `COALESCE(en.nav_date, ${fallbackDateExpr})`,
      latest_price_change: `CASE WHEN en.nav IS NOT NULL AND en_prev.nav IS NOT NULL AND en_prev.nav <> 0 THEN (en.nav / en_prev.nav - 1) ELSE ${fallbackPctExpr}::numeric END`,
      ret_1w: "ret_1w",
      ret_1m: "ret_1m",
      ret_3m: "ret_3m",
      ret_6m: "ret_6m",
      ret_1y: "ret_1y",
      sharpe_1y: "pinfo.sharpe_1y",
      calmar_1y: "pinfo.calmar_1y",
    },
    navScalarExpr: (days, cutoff) => {
      const parts = useType6Only
        ? type6ScalarParts(days, cutoff)
        : legacyScalarParts(days, cutoff)
      return `COALESCE(\n    ${parts.join(",\n    ")}\n  )`
    },
  }
}

function navAtOffset(alias: string, days: number, cutoffExpr: string, navScalarExpr: NavJoinConfig["navScalarExpr"]): string {
  return `LEFT JOIN LATERAL (
    SELECT ${navScalarExpr(days, cutoffExpr)} AS nav
  ) ${alias} ON true`
}

interface TrackRow {
  beian_hao: string
  product_name: string
  short_name: string | null
  strategy_l1: string | null
  strategy_l2: string | null
  platform_strategy_l1: string | null
  platform_strategy_l2: string | null
  platform_strategy_l3: string | null
  company_strategy_l1: string | null
  company_strategy_l2: string | null
  company_strategy_l3: string | null
  manager: string | null
  inception_date: string | null
  first_added_at: string | null
  latest_change_date: string | null
  latest_change_label: string | null
  latest_nav: string | null
  latest_nav_date: string | null
  latest_price_change: string | null
  ret_1w: string | null
  ret_1m: string | null
  ret_3m: string | null
  ret_6m: string | null
  ret_1y: string | null
  sharpe_1y: string | null
  calmar_1y: string | null
}

function sanitizeTrackRows(rows: TrackRow[]): TrackRow[] {
  return rows
    .filter((row) => !isValuationReportTitle(row.beian_hao) && !isValuationReportTitle(row.product_name))
    .map((row) => ({
      ...row,
      product_name: cleanValuationDerivedFundName(row.product_name) || row.product_name,
      short_name: cleanValuationDerivedFundName(row.short_name) || row.short_name,
      sharpe_1y: sanitizeRiskMetricText(row.sharpe_1y),
      calmar_1y: sanitizeRiskMetricText(row.calmar_1y),
    }))
}

type StrategySource = "company" | "platform"

function normalizeStrategySource(raw: string | null): StrategySource {
  return raw === "platform" ? "platform" : "company"
}

const ORG_SIZE_SCALE: Record<string, string> = {
  "100亿以上": "100亿元以上",
  "50-100亿": "50-100亿元",
  "20-50亿": "20-50亿元",
  "10-20亿": "10-20亿元",
  "5-10亿": "5-10亿元",
  "0-5亿": "0-5亿元",
}

function rawStrategyJsonExpr(alias: string): string {
  const rawText = `LTRIM(COALESCE(${alias}.raw_strategy, ''))`
  return `
    CASE
      WHEN LEFT(${rawText}, 2) = '{"' THEN ${rawText}::jsonb
      WHEN LEFT(${rawText}, 2) = '{' || CHR(39) THEN REPLACE(${rawText}, CHR(39), CHR(34))::jsonb
      ELSE '{}'::jsonb
    END
  `.trim()
}

const SHANGHAI_DATE_EXPR = (col: string) => `(${col} AT TIME ZONE 'Asia/Shanghai')::date`

const BFL_OPS_SOURCE_CTE = `
WITH source AS (
  SELECT DISTINCT ON (o.register_number)
    o.register_number AS beian_hao,
    COALESCE(o.fund_short_name, o.fund_name) AS product_name,
    o.fund_name AS short_name,
    MIN(${SHANGHAI_DATE_EXPR("o.imported_at")}) OVER (PARTITION BY o.register_number) AS first_added_at,
    tag_data.strategy_company,
    o.company_strategy_one,
    o.company_strategy_two,
    o.company_strategy_three,
    o.platform_strategy_one,
    o.platform_strategy_two,
    o.platform_strategy_three
  FROM type6_ops_team_full o
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN jsonb_typeof(o.tag->'company') = 'array' THEN (
        SELECT string_agg(BTRIM(tag_value), ',')
        FROM jsonb_array_elements_text(o.tag->'company') AS tag_values(tag_value)
        WHERE BTRIM(tag_value) <> ''
      )
      ELSE NULL
    END AS strategy_company
  ) tag_data
  WHERE o.register_number IS NOT NULL
  ORDER BY o.register_number, o.updated_at DESC NULLS LAST, o.id DESC
)`

const BFL_OPS_TYPE6_LATEST_CTES = (cutoffExpr: string) => `
, latest_by_code AS (
  SELECT DISTINCT ON (beian_hao)
    beian_hao, nav::numeric AS nav, price_date, price_change::numeric AS price_change
  FROM private_fund_nav_group_type6
  WHERE price_date <= ${cutoffExpr}
  ORDER BY beian_hao, price_date DESC
),
latest_by_name AS (
  SELECT DISTINCT ON (product_name)
    product_name, nav::numeric AS nav, price_date, price_change::numeric AS price_change
  FROM private_fund_nav_group_type6
  WHERE price_date <= ${cutoffExpr}
  ORDER BY product_name, price_date DESC
)`

function bflOpsNavExpr(): string {
  return "COALESCE(lbc.nav, lbn.nav, lbs.nav)"
}

function bflOpsNavDateExpr(): string {
  return "COALESCE(lbc.price_date, lbn.price_date, lbs.price_date)"
}

function bflOpsNavPctExpr(): string {
  return "COALESCE(lbc.price_change, lbn.price_change, lbs.price_change)"
}

/**
 * 首次入表. Join this on the page query (sort + selected rows).
 * Do not sort or display i.first_added_at: that is one pool row's imported_at
 * and moves forward when email / FOF sync inserts the row during a cache build.
 * See docs/tracking-pool-rules.md.
 */
// Snapshot of sqlTrackingFirstEntryByCode(), not cache.refreshed_at. See tracking-first-entry.ts.
const FIRST_ENTRY_JOIN = `LEFT JOIN ops_tracking_first_entry fe ON fe.code = UPPER(BTRIM(i.beian_hao))`

const LIST_CACHE_JOINS = `
    LEFT JOIN ops_tracking_funds_list_cache cache ON cache.beian_hao = i.beian_hao
    LEFT JOIN LATERAL (
      SELECT latest_nav, latest_nav_date
      FROM private_fund_info p
      WHERE p.beian_hao = i.beian_hao
      ORDER BY latest_nav_date DESC NULLS LAST
      LIMIT 1
    ) pinfo_tip ON true
    LEFT JOIN LATERAL (
      SELECT fund_name
      FROM amac_private_funds am
      WHERE UPPER(BTRIM(am.fund_no)) = UPPER(BTRIM(i.beian_hao))
      LIMIT 1
    ) amac ON true`

/**
 * 火富牛 writes private_fund_info.latest_nav_date without rebuilding
 * ops_tracking_funds_list_cache. Sort and the selected page must use that
 * newer trading-day tip. Weekend rows stay on the cache date; the response
 * overlay still drops statutory holidays. See docs/tracking-pool-rules.md.
 */
const PLATFORM_TIP_READY_SQL = `
  pinfo_tip.latest_nav_date IS NOT NULL
  AND pinfo_tip.latest_nav_date <= CURRENT_DATE
  AND (cache.nav_date IS NULL OR pinfo_tip.latest_nav_date > cache.nav_date)
  AND pinfo_tip.latest_nav > 0.1
  AND pinfo_tip.latest_nav <= 50
  AND EXTRACT(DOW FROM pinfo_tip.latest_nav_date) NOT IN (0, 6)`

const PLATFORM_TIP_NAV_SQL = `CASE WHEN ${PLATFORM_TIP_READY_SQL} THEN pinfo_tip.latest_nav ELSE cache.unit_nav END`
const PLATFORM_TIP_DATE_SQL = `CASE WHEN ${PLATFORM_TIP_READY_SQL} THEN pinfo_tip.latest_nav_date ELSE cache.nav_date END`

/** Pool/cache name, then AMAC official name when T6/BFL still has a stale rename. */
function resolvedCachedProductNameExpr(): string {
  const stored = `CASE
    WHEN i.product_name ~ '^[A-Za-z0-9]{4,10}$'
      OR UPPER(BTRIM(i.product_name)) = UPPER(BTRIM(i.beian_hao))
    THEN COALESCE(
      CASE WHEN cache.product_name ~ '[ABC]类' THEN NULLIF(BTRIM(cache.product_name), '') END,
      NULLIF(BTRIM(cache.short_name), ''),
      NULLIF(BTRIM(cache.product_name), ''),
      i.product_name
    )
    ELSE i.product_name
  END`
  return sqlPreferAmacOfficialName(stored, "amac.fund_name")
}

const CACHE_ALLOWED_SORT: Record<string, string> = {
  product_name: resolvedCachedProductNameExpr(),
  first_added_at: "fe.first_entry_date",
  latest_change_date: sqlLatestChangeAt("i.beian_hao"),
  latest_nav: PLATFORM_TIP_NAV_SQL,
  latest_nav_date: PLATFORM_TIP_DATE_SQL,
  latest_price_change: "cache.return_pct",
  ret_1w: "cache.ret_1w",
  ret_1m: "cache.ret_1m",
  ret_3m: "cache.ret_3m",
  ret_6m: "cache.ret_6m",
  ret_1y: "cache.ret_1y",
  sharpe_1y: "cache.sharpe_1y",
  calmar_1y: "cache.calmar_1y",
}

function cachedStrategyExprs(
  pool: string,
  strategySource: StrategySource,
): { l1: string; l2: string; l3: string } {
  const src = strategySource === "platform" ? "platform" : "company"
  const json = "cache.raw_strategy_json"
  // bfl / all: prefer denormalized columns (patched on 团队策略 save), fall back to JSON.
  if (pool === "bfl" || pool === "all") {
    return {
      l1: `NULLIF(BTRIM(COALESCE(cache.${src}_strategy_l1, (${json}->'${src}'->>'strategy_one'), '')), '')`,
      l2: `NULLIF(BTRIM(COALESCE(cache.${src}_strategy_l2, (${json}->'${src}'->>'strategy_two'), '')), '')`,
      l3: `NULLIF(BTRIM(COALESCE(cache.${src}_strategy_l3, (${json}->'${src}'->>'strategy_three'), '')), '')`,
    }
  }
  return {
    l1: `NULLIF(BTRIM(COALESCE(cache.${src}_strategy_l1, '')), '')`,
    l2: `NULLIF(BTRIM(COALESCE(cache.${src}_strategy_l2, '')), '')`,
    l3: `NULLIF(BTRIM(COALESCE(cache.${src}_strategy_l3, '')), '')`,
  }
}

function cachedIndependentStrategyExprs(): {
  platform_l1: string
  platform_l2: string
  platform_l3: string
  company_l1: string
  company_l2: string
  company_l3: string
} {
  const json = "cache.raw_strategy_json"
  return {
    platform_l1: `NULLIF(BTRIM(COALESCE(cache.platform_strategy_l1, ${json}->'platform'->>'strategy_one', '')), '')`,
    platform_l2: `NULLIF(BTRIM(COALESCE(cache.platform_strategy_l2, ${json}->'platform'->>'strategy_two', '')), '')`,
    platform_l3: `NULLIF(BTRIM(COALESCE(cache.platform_strategy_l3, ${json}->'platform'->>'strategy_three', '')), '')`,
    company_l1: `NULLIF(BTRIM(COALESCE(cache.company_strategy_l1, ${json}->'company'->>'strategy_one', '')), '')`,
    company_l2: `NULLIF(BTRIM(COALESCE(cache.company_strategy_l2, ${json}->'company'->>'strategy_two', '')), '')`,
    company_l3: `NULLIF(BTRIM(COALESCE(cache.company_strategy_l3, ${json}->'company'->>'strategy_three', '')), '')`,
  }
}

function sourceIndependentStrategyExprs(
  alias: string,
  pool: string,
  isExternalPool: boolean,
): {
  platform_l1: string
  platform_l2: string
  platform_l3: string
  company_l1: string
  company_l2: string
  company_l3: string
} {
  const json = rawStrategyJsonExpr(alias)
  if (pool === "bfl") {
    return {
      platform_l1: `NULLIF(BTRIM(COALESCE((${json})->'platform'->>'strategy_one', '')), '')`,
      platform_l2: `NULLIF(BTRIM(COALESCE((${json})->'platform'->>'strategy_two', '')), '')`,
      platform_l3: `NULLIF(BTRIM(COALESCE((${json})->'platform'->>'strategy_three', '')), '')`,
      company_l1: `NULLIF(BTRIM(COALESCE((${json})->'company'->>'strategy_one', '')), '')`,
      company_l2: `NULLIF(BTRIM(COALESCE((${json})->'company'->>'strategy_two', '')), '')`,
      company_l3: `NULLIF(BTRIM(COALESCE((${json})->'company'->>'strategy_three', '')), '')`,
    }
  }
  const col = (side: "platform" | "company", level: "one" | "two" | "three", key: string) =>
    `NULLIF(BTRIM(COALESCE(${alias}.${side}_strategy_${level}, (${json})->'${side}'->>'${key}', '')), '')`
  if (pool === "all" || isExternalPool) {
    return {
      platform_l1: col("platform", "one", "strategy_one"),
      platform_l2: col("platform", "two", "strategy_two"),
      platform_l3: col("platform", "three", "strategy_three"),
      company_l1: col("company", "one", "strategy_one"),
      company_l2: col("company", "two", "strategy_two"),
      company_l3: col("company", "three", "strategy_three"),
    }
  }
  return {
    platform_l1: `NULLIF(BTRIM(COALESCE((${json})->'platform'->>'strategy_one', '')), '')`,
    platform_l2: `NULLIF(BTRIM(COALESCE((${json})->'platform'->>'strategy_two', '')), '')`,
    platform_l3: `NULLIF(BTRIM(COALESCE((${json})->'platform'->>'strategy_three', '')), '')`,
    company_l1: `NULLIF(BTRIM(COALESCE((${json})->'company'->>'strategy_one', '')), '')`,
    company_l2: `NULLIF(BTRIM(COALESCE((${json})->'company'->>'strategy_two', '')), '')`,
    company_l3: `NULLIF(BTRIM(COALESCE((${json})->'company'->>'strategy_three', '')), '')`,
  }
}

/**
 * Callers must read from a MATERIALIZED `keyed` CTE that already has
 * family_key / name_key / canon_share / canon_code. Computing those regexes
 * inside the EXISTS made 「全部」 a ~6s nested loop (one scan per fund) before LIMIT.
 */
function sqlShareClassKeyColumns(alias: string): string {
  return sqlTrackingIdentityKeyColumns(alias)
}

function sqlHideParentBesideShareClass(rowAlias: string, siblingFrom = "keyed"): string {
  return sqlVisibleTrackingIdentity(rowAlias, siblingFrom)
}

function buildCachedFromClause(
  pool: string,
  isCustomPool: boolean,
  isMineAllPool: boolean,
  opts?: { lightweight?: boolean },
): string {
  // Count does not read 火富牛 tips or AMAC names. Skip those per-fund lookups.
  const joins = opts?.lightweight
    ? `
    LEFT JOIN ops_tracking_funds_list_cache cache ON cache.beian_hao = i.beian_hao`
    : LIST_CACHE_JOINS
  if (pool === "all") {
    return `FROM (
      WITH grouped AS (
        SELECT
          f.beian_hao,
          (ARRAY_AGG(f.product_name ORDER BY
            CASE
              WHEN UPPER(BTRIM(f.product_name)) = UPPER(BTRIM(f.beian_hao)) THEN 2
              WHEN f.product_name ~ '^[A-Za-z0-9]{4,10}$' THEN 1
              ELSE 0
            END,
            f.priority ASC
          ))[1] AS product_name,
          ${SHANGHAI_DATE_EXPR("MIN(f.added_at)")} AS first_added_at
        FROM (${teamVisibleTrackingFundsUnionSql()}
        ) f
        GROUP BY f.beian_hao
      ),
      keyed AS MATERIALIZED (
        SELECT
          g.beian_hao,
          g.product_name,
          g.first_added_at,
          ${sqlShareClassKeyColumns("g")},
          (g.beian_hao ~ '^[A-Za-z0-9]{4,16}$') AS is_code,
          ${sqlNameOrCodeShareClass("g.product_name", "g.beian_hao")} AS share_class
        FROM grouped g
      ),
      ${sqlTrackingHiddenParentCte("keyed")}
      SELECT k.beian_hao, k.product_name, k.first_added_at
      FROM keyed k
      WHERE (
        k.is_code
        OR NOT EXISTS (
           SELECT 1 FROM keyed c
           WHERE c.is_code
             AND c.name_key = k.name_key
             AND c.share_class IS NOT DISTINCT FROM k.share_class
         )
      )
        AND ${sqlTrackingVisibleWhere("k")}
    ) i
    ${joins}`
  }
  if (pool === "bfl_ops") {
    // Start from type6 membership so manual adds appear immediately even before
    // the nightly list-cache refresh. Metrics come from LEFT JOIN cache.
    return `FROM (
      SELECT DISTINCT ON (t.register_number)
        t.register_number AS beian_hao,
        COALESCE(t.fund_short_name, t.fund_name) AS product_name,
        MIN(${SHANGHAI_DATE_EXPR("t.imported_at")}) OVER (PARTITION BY t.register_number) AS first_added_at
      FROM type6_ops_team_full t
      WHERE t.register_number IS NOT NULL
      ORDER BY t.register_number, t.updated_at DESC NULLS LAST, t.id DESC
    ) i
    ${joins}`
  }
  if (pool === "bfl") {
    return `FROM (
      SELECT i0.*, NULL::date AS first_added_at FROM private_fund_info_bfl i0
    ) i
    ${joins}`
  }
  if (isCustomPool) {
    const poolFilter = isMineAllPool
      ? "AND (p.pool_key = 'mine_default' OR p.pool_key LIKE 'mine_custom_%')"
      : "AND p.pool_key = $1"
    return `FROM (
      WITH grouped AS (
        SELECT DISTINCT ON (UPPER(BTRIM(register_number)))
          p.register_number AS beian_hao,
          p.product_name,
          MIN(${SHANGHAI_DATE_EXPR("p.imported_at")}) OVER (PARTITION BY UPPER(BTRIM(register_number))) AS first_added_at
        FROM user_custom_pool p
        WHERE p.register_number IS NOT NULL ${poolFilter}
        ORDER BY UPPER(BTRIM(register_number)), p.updated_at DESC NULLS LAST, p.id DESC
      ),
      keyed AS MATERIALIZED (
        SELECT g.*,
          ${sqlShareClassKeyColumns("g")}
        FROM grouped g
      ),
      ${sqlTrackingHiddenParentCte("keyed")}
      SELECT k.beian_hao, k.product_name, k.first_added_at
      FROM keyed k
      WHERE ${sqlTrackingVisibleWhere("k")}
    ) i
    ${joins}`
  }
  const sourceTable =
    pool === "selected" ? "selected_pool"
    : pool === "core" ? "core_pool"
    : pool === "hy" ? "hy_tracking_pool"
    : pool === "fof" ? "fof_mom_tracking"
    : pool === "jy" || pool === "tracking" ? "tracking_pool"
    : "tracking_pool"
  return `FROM (
    WITH grouped AS (
      SELECT p.register_number AS beian_hao, p.product_name,
        MIN(${SHANGHAI_DATE_EXPR("p.imported_at")}) AS first_added_at
      FROM ${sourceTable} p
      WHERE p.register_number IS NOT NULL
      GROUP BY p.register_number, p.product_name
    ),
    keyed AS MATERIALIZED (
      SELECT g.*,
        ${sqlShareClassKeyColumns("g")}
      FROM grouped g
    ),
    ${sqlTrackingHiddenParentCte("keyed")}
    SELECT k.beian_hao, k.product_name, k.first_added_at
    FROM keyed k
    WHERE ${sqlTrackingVisibleWhere("k")}
  ) i
  ${joins}`
}

type CachedListOpts = {
  page: number
  pageSize: number
  offset: number
  sortKey: string
  sortDir: string
  pool: string
  requestedPool: string | null
  isCustomPool: boolean
  isMineAllPool: boolean
  keyword: string
  strategyL1: string
  strategyL2: string
  strategyL3: string
  strategySource: StrategySource
  orgSize: string
  teamTagMode: string
  teamTags: string[]
  personalTagMode: string
  personalTags: string[]
  personalUserKey: string
  asOfDate: string
  navSource?: string
  inJy?: PoolPresence
  inSelected?: PoolPresence
}

/**
 * Keyword search reads the list cache by beian code instead of ILIKE-ing the
 * full pool union (that union cannot push a name predicate down, so every
 * keystroke rebuilt every tracked fund).
 * Returns null when the cache has no name hit and the caller should use the
 * full scan.
 */
async function buildFastKeywordCachedBody(opts: CachedListOpts): Promise<{
  page: number
  pageSize: number
  total: number
  totalPages: number
  data: TrackRow[]
} | null> {
  const codes = await resolveTrackingKeywordBeianCodes({
    keyword: opts.keyword,
    pool: opts.pool,
    isCustomPool: opts.isCustomPool,
    isMineAllPool: opts.isMineAllPool,
  })
  if (codes == null) return null
  if (codes.length === 0) {
    return { page: opts.page, pageSize: opts.pageSize, total: 0, totalPages: 0, data: [] }
  }

  const { l1: strategyL1Expr, l2: strategyL2Expr, l3: strategyL3Expr } =
    cachedStrategyExprs(opts.pool, opts.strategySource)
  const indepStrategy = cachedIndependentStrategyExprs()
  const tagsCol = "COALESCE(cache.team_tags, '[]'::jsonb)"
  const filterParams: unknown[] = [codes]
  const where: string[] = [
    `cache.beian_hao = ANY($1::text[])`,
    `NOT ${sqlSubjectNameIsStockCostBucket("COALESCE(cache.product_name, '')")}`,
  ]
  appendStrategyLevelFilter(opts.strategyL1, strategyL1Expr, where, filterParams)
  appendStrategyLevelFilter(opts.strategyL2, strategyL2Expr, where, filterParams)
  appendStrategyLevelFilter(opts.strategyL3, strategyL3Expr, where, filterParams, "ilike")
  if (opts.teamTags.length > 0) {
    filterParams.push(opts.teamTags)
    if (opts.teamTagMode === "or") {
      where.push(
        `EXISTS (SELECT 1 FROM jsonb_array_elements_text(${tagsCol}) t WHERE BTRIM(t) = ANY($${filterParams.length}::text[]))`,
      )
    } else {
      where.push(
        `NOT EXISTS (SELECT 1 FROM unnest($${filterParams.length}::text[]) req(tag) WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(${tagsCol}) t WHERE BTRIM(t) = req.tag))`,
      )
    }
  }
  if (opts.personalTags.length > 0 && opts.personalUserKey) {
    await query(`
      CREATE TABLE IF NOT EXISTS ops_personal_fund_tags (
        id         SERIAL PRIMARY KEY,
        beian_hao  VARCHAR(64) NOT NULL,
        tag_name   VARCHAR(255) NOT NULL,
        user_key   VARCHAR(255) NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (beian_hao, tag_name, user_key)
      )
    `)
    filterParams.push(opts.personalUserKey)
    const userKeyParam = filterParams.length
    const clauses = opts.personalTags.map((tag) => {
      filterParams.push(tag)
      return `EXISTS (
        SELECT 1 FROM ops_personal_fund_tags pt
        WHERE pt.beian_hao = cache.beian_hao
          AND pt.user_key = $${userKeyParam}
          AND pt.tag_name = $${filterParams.length}
      )`
    })
    where.push(opts.personalTagMode === "or" ? `(${clauses.join(" OR ")})` : clauses.join(" AND "))
  }
  const scaleValue = ORG_SIZE_SCALE[opts.orgSize]
  if (scaleValue) {
    filterParams.push(scaleValue)
    where.push(`EXISTS (
      SELECT 1 FROM basicinfo_bfl_track b
      WHERE b.scale = $${filterParams.length}
        AND (b.record_key = cache.beian_hao OR b.register_number = cache.beian_hao)
    )`)
  }
  appendEmailOpsJyPoolFilters(where, opts.pool, "cache.beian_hao", opts.inJy ?? "all", opts.inSelected ?? "all")

  const whereClause = `WHERE ${where.join(" AND ")}`
  const sortMap: Record<string, string> = {
    product_name: "cache.product_name",
    latest_nav: "cache.unit_nav",
    latest_nav_date: "cache.nav_date",
    latest_price_change: "cache.return_pct",
    ret_1w: "cache.ret_1w",
    ret_1m: "cache.ret_1m",
    ret_3m: "cache.ret_3m",
    ret_6m: "cache.ret_6m",
    ret_1y: "cache.ret_1y",
    sharpe_1y: "cache.sharpe_1y",
    calmar_1y: "cache.calmar_1y",
  }
  const sortExpr = sortMap[opts.sortKey]
  const pageParams = [...filterParams]
  let orderSql = `${sortExpr ?? "cache.product_name"} ${opts.sortDir} NULLS LAST, cache.product_name ASC`
  if (!sortExpr) {
    const prefixes = expandFundSearchKeywords(opts.keyword).map((term) => `${term}%`)
    pageParams.push(prefixes)
    const prefixIdx = pageParams.length
    orderSql = `CASE
      WHEN cache.product_name ILIKE ANY($${prefixIdx}::text[])
        OR cache.beian_hao ILIKE ANY($${prefixIdx}::text[])
        OR COALESCE(cache.short_name, '') ILIKE ANY($${prefixIdx}::text[])
      THEN 0 ELSE 1
    END, LENGTH(cache.product_name), cache.product_name`
  }
  const pLimit = pageParams.length + 1
  const pOffset = pageParams.length + 2

  const [countRow, pageRows] = await Promise.all([
    query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM ops_tracking_funds_list_cache cache ${whereClause}`,
      filterParams,
    ),
    query<{
      beian_hao: string
      product_name: string
      short_name: string | null
      strategy_l1: string | null
      strategy_l2: string | null
      platform_strategy_l1: string | null
      platform_strategy_l2: string | null
      platform_strategy_l3: string | null
      company_strategy_l1: string | null
      company_strategy_l2: string | null
      company_strategy_l3: string | null
      latest_nav: string | null
      latest_nav_date: string | null
      latest_price_change: string | null
      ret_1w: string | null
      ret_1m: string | null
      ret_3m: string | null
      ret_6m: string | null
      ret_1y: string | null
      sharpe_1y: string | null
      calmar_1y: string | null
    }>(
      `SELECT
         cache.beian_hao,
         cache.product_name,
         cache.short_name,
         ${strategyL1Expr} AS strategy_l1,
         ${strategyL2Expr} AS strategy_l2,
         ${indepStrategy.platform_l1} AS platform_strategy_l1,
         ${indepStrategy.platform_l2} AS platform_strategy_l2,
         ${indepStrategy.platform_l3} AS platform_strategy_l3,
         ${indepStrategy.company_l1} AS company_strategy_l1,
         ${indepStrategy.company_l2} AS company_strategy_l2,
         ${indepStrategy.company_l3} AS company_strategy_l3,
         cache.unit_nav::text AS latest_nav,
         cache.nav_date::text AS latest_nav_date,
         cache.return_pct::text AS latest_price_change,
         cache.ret_1w::text,
         cache.ret_1m::text,
         cache.ret_3m::text,
         cache.ret_6m::text,
         cache.ret_1y::text,
         cache.sharpe_1y::text,
         cache.calmar_1y::text
       FROM ops_tracking_funds_list_cache cache
       ${whereClause}
       ORDER BY ${orderSql}
       LIMIT $${pLimit} OFFSET $${pOffset}`,
      [...pageParams, opts.pageSize, opts.offset],
    ),
  ])

  const pageCodes = pageRows.map((row) => row.beian_hao)
  const addedAt = new Map<string, string>()
  if (pageCodes.length > 0) {
    try {
      const addedRows = await query<{ register_number: string; first_added_at: string | null }>(
        firstAddedSql(),
        [pageCodes.map((code) => code.trim().toUpperCase())],
      )
      for (const row of addedRows) {
        if (row.register_number && row.first_added_at) {
          addedAt.set(row.register_number.trim().toUpperCase(), row.first_added_at)
        }
      }
    } catch (err) {
      console.error("[tracking-funds/list] keyword first_added_at", err)
    }
  }

  const total = parseInt(countRow[0]?.total ?? "0", 10)
  const rows: TrackRow[] = pageRows.map((row) => ({
    beian_hao: row.beian_hao,
    product_name: row.product_name,
    short_name: row.short_name,
    strategy_l1: row.strategy_l1,
    strategy_l2: row.strategy_l2,
    platform_strategy_l1: row.platform_strategy_l1,
    platform_strategy_l2: row.platform_strategy_l2,
    platform_strategy_l3: row.platform_strategy_l3,
    company_strategy_l1: row.company_strategy_l1,
    company_strategy_l2: row.company_strategy_l2,
    company_strategy_l3: row.company_strategy_l3,
    manager: null,
    inception_date: null,
    first_added_at: addedAt.get(row.beian_hao.trim().toUpperCase()) ?? null,
    latest_nav: row.latest_nav,
    latest_nav_date: row.latest_nav_date,
    latest_price_change: row.latest_price_change,
    ret_1w: row.ret_1w,
    ret_1m: row.ret_1m,
    ret_3m: row.ret_3m,
    ret_6m: row.ret_6m,
    ret_1y: row.ret_1y,
    sharpe_1y: row.sharpe_1y,
    calmar_1y: row.calmar_1y,
  }))
  const enrichedRows = await enrichTrackFundMetricsRows(rows, opts.asOfDate)
  return {
    page: opts.page,
    pageSize: opts.pageSize,
    total,
    totalPages: Math.ceil(total / opts.pageSize),
    data: sanitizeTrackRows(await overlayAmacOfficialProductNames(enrichedRows)),
  }
}

function firstAddedSql(): string {
  return `SELECT code AS register_number, first_entry_date::text AS first_added_at
    FROM ops_tracking_first_entry
    WHERE code = ANY($1::text[])`
}

async function handleCachedTrackingList(opts: {
  page: number
  pageSize: number
  offset: number
  sortKey: string
  sortDir: string
  pool: string
  requestedPool: string | null
  isCustomPool: boolean
  isMineAllPool: boolean
  keyword: string
  strategyL1: string
  strategyL2: string
  strategyL3: string
  strategySource: StrategySource
  orgSize: string
  teamTagMode: string
  teamTags: string[]
  personalTagMode: string
  personalTags: string[]
  personalUserKey: string
  asOfDate: string
  navSource?: string
  inJy?: PoolPresence
  inSelected?: PoolPresence
}): Promise<NextResponse> {
  const {
    page, pageSize, offset, sortKey, sortDir, pool, requestedPool,
    isCustomPool, isMineAllPool, keyword, strategyL1, strategyL2, strategyL3,
    strategySource, orgSize, teamTagMode, teamTags,
    personalTagMode, personalTags, personalUserKey, asOfDate, navSource,
    inJy, inSelected,
  } = opts
  // Check server-side response cache first, with concurrent request deduplication
  // so that multiple simultaneous requests for the same pool never race to run
  // the same expensive query in parallel (only one fires; others await it).
  const serverCacheKey = buildListResponseCacheKey(opts)
  void navSource

  try {
    const responseBody = await withListResponseCache(serverCacheKey, async () => {
      await ensureTrackingFundsListCachePopulated()

      if (keyword) {
        try {
          const fast = await buildFastKeywordCachedBody(opts)
          if (fast) return fast
        } catch (err) {
          console.error("[tracking-funds/list] fast keyword", err)
        }
      }

      const { l1: strategyL1Expr, l2: strategyL2Expr, l3: strategyL3Expr } =
        cachedStrategyExprs(pool, strategySource)
      const indepStrategy = cachedIndependentStrategyExprs()
      const tagsCol = "COALESCE(cache.team_tags, '[]'::jsonb)"

      const filterParams: unknown[] =
        isCustomPool && requestedPool && !isMineAllPool ? [requestedPool] : []
      const where: string[] = [SQL_EXCLUDE_STOCK_COST_BUCKET, SQL_EXCLUDE_TEST_PRODUCT]

      appendStrategyLevelFilter(strategyL1, strategyL1Expr, where, filterParams)
      appendStrategyLevelFilter(strategyL2, strategyL2Expr, where, filterParams)
      appendStrategyLevelFilter(strategyL3, strategyL3Expr, where, filterParams, "ilike")
      if (keyword) {
        appendProductKeywordFilter(
          keyword,
          [
            resolvedCachedProductNameExpr(),
            "i.product_name",
            "i.beian_hao",
            "cache.product_name",
            "cache.short_name",
            "amac.fund_name",
          ],
          where,
          filterParams,
        )
      }
      if (teamTags.length > 0) {
        filterParams.push(teamTags)
        if (teamTagMode === "or") {
          where.push(
            `EXISTS (SELECT 1 FROM jsonb_array_elements_text(${tagsCol}) t WHERE BTRIM(t) = ANY($${filterParams.length}::text[]))`,
          )
        } else {
          where.push(
            `NOT EXISTS (SELECT 1 FROM unnest($${filterParams.length}::text[]) req(tag) WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(${tagsCol}) t WHERE BTRIM(t) = req.tag))`,
          )
        }
      }
      if (personalTags.length > 0 && personalUserKey) {
        filterParams.push(personalUserKey)
        const userKeyParam = filterParams.length
        const clauses = personalTags.map((tag) => {
          filterParams.push(tag)
          return `EXISTS (
            SELECT 1 FROM ops_personal_fund_tags pt
            WHERE pt.beian_hao = i.beian_hao
              AND pt.user_key = $${userKeyParam}
              AND pt.tag_name = $${filterParams.length}
          )`
        })
        where.push(personalTagMode === "or" ? `(${clauses.join(" OR ")})` : clauses.join(" AND "))
      }
      const scaleValue = ORG_SIZE_SCALE[orgSize]
      if (scaleValue) {
        filterParams.push(scaleValue)
        where.push(`EXISTS (
          SELECT 1 FROM basicinfo_bfl_track b
          WHERE b.scale = $${filterParams.length}
            AND (b.record_key = i.beian_hao OR b.register_number = i.beian_hao)
        )`)
      }
      appendEmailOpsJyPoolFilters(where, pool, "i.beian_hao", inJy ?? "all", inSelected ?? "all")

      const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : ""
      const pLimit = filterParams.length + 1
      const pOffset = filterParams.length + 2
      const elementSort = applyFundElementListSort(sortKey, sortDir, "i.beian_hao")
      const orderCol = CACHE_ALLOWED_SORT[sortKey] ?? "fe.first_entry_date"
      const orderSql = elementSort.active
        ? `${elementSort.orderSql}, ${resolvedCachedProductNameExpr()} ASC`
        : sortKey === "first_added_at" || !CACHE_ALLOWED_SORT[sortKey]
          ? `${orderCol} ${sortDir} NULLS LAST, ${resolvedCachedProductNameExpr()} ASC`
          : `${orderCol} ${sortDir} NULLS LAST`
      const baseFrom = buildCachedFromClause(pool, isCustomPool, isMineAllPool)
      const countFrom = keyword
        ? baseFrom
        : buildCachedFromClause(pool, isCustomPool, isMineAllPool, { lightweight: true })

      if (personalTags.length > 0) {
        await query(`
          CREATE TABLE IF NOT EXISTS ops_personal_fund_tags (
            id         SERIAL PRIMARY KEY,
            beian_hao  VARCHAR(64) NOT NULL,
            tag_name   VARCHAR(255) NOT NULL,
            user_key   VARCHAR(255) NOT NULL DEFAULT '',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (beian_hao, tag_name, user_key)
          )
        `)
      }

      const [rows, countRow] = await Promise.all([
        query<TrackRow>(
          `SELECT
             i.beian_hao,
             ${resolvedCachedProductNameExpr()} AS product_name,
             cache.short_name,
             ${strategyL1Expr} AS strategy_l1,
             ${strategyL2Expr} AS strategy_l2,
             ${indepStrategy.platform_l1} AS platform_strategy_l1,
             ${indepStrategy.platform_l2} AS platform_strategy_l2,
             ${indepStrategy.platform_l3} AS platform_strategy_l3,
             ${indepStrategy.company_l1} AS company_strategy_l1,
             ${indepStrategy.company_l2} AS company_strategy_l2,
             ${indepStrategy.company_l3} AS company_strategy_l3,
             NULL::text AS manager,
             NULL::text AS inception_date,
             fe.first_entry_date::text AS first_added_at,
             cache.nav_date::text AS source_nav_date,
             cache.unit_nav::text AS source_unit_nav,
             cache.return_pct::text AS source_return_pct,
             ${PLATFORM_TIP_NAV_SQL}::text AS latest_nav,
             ${PLATFORM_TIP_DATE_SQL}::text AS latest_nav_date,
             cache.return_pct::text AS latest_price_change,
             cache.ret_1w::text,
             cache.ret_1m::text,
             cache.ret_3m::text,
             cache.ret_6m::text,
             cache.ret_1y::text,
             cache.sharpe_1y::text,
             cache.calmar_1y::text
           ${baseFrom}
           ${FIRST_ENTRY_JOIN}
           ${elementSort.joinSql}
           ${whereClause}
           ORDER BY ${orderSql}
           LIMIT $${pLimit} OFFSET $${pOffset}`,
          [...filterParams, pageSize, offset],
        ),
        query<{ total: string }>(
          `SELECT COUNT(*) AS total ${countFrom} ${whereClause}`,
          filterParams,
        ),
      ])

      const total = parseInt(countRow[0]?.total ?? "0")
      const enrichedRows = await enrichTrackFundMetricsRows(rows, asOfDate)
      // Cache pre-overlay rows; team/manual tip overlay runs outside the TTL cache
      // so a fresh upload is visible immediately without waiting for cache expiry.
      return {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize),
        data: sanitizeTrackRows(await overlayAmacOfficialProductNames(enrichedRows)),
      }
    }) as {
      page: number
      pageSize: number
      total: number
      totalPages: number
      data: TrackRow[]
    }
    const baseRows = sanitizeTrackRows(responseBody.data ?? [])
    // Team NAV feeds the platform tip. Element fields and 最新变动日期 do not,
    // so they run alongside that pair instead of after it.
    const [navRows, elementRows, changeRows] = await Promise.all([
      overlayPlatformInfoNavOnTrackRows(
        await overlayTeamNavOnTrackRows(baseRows, asOfDate),
        asOfDate,
      ),
      overlayFundElementListFields(baseRows),
      overlayLatestChangeDate(baseRows),
    ])
    const merged = navRows.map((row, i) => {
      const change = changeRows[i]
      return {
        ...elementRows[i],
        ...row,
        latest_change_date: change?.latest_change_date ?? null,
        latest_change_label: change?.latest_change_label ?? null,
      }
    })
    const data = await withEmailOpsJyFlags(pool, merged)
    return NextResponse.json({ ...responseBody, data })
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

async function handleBflOpsList(opts: {
  page: number
  pageSize: number
  offset: number
  sortKey: string
  sortDir: string
  cutoffExpr: string
  keyword: string
  strategyL1: string
  strategyL2: string
  strategyL3: string
  strategyPrefix: string
  orgSize: string
  teamTagMode: string
  teamTags: string[]
  navSource?: string
  asOfDate?: string
}): Promise<NextResponse> {
  const {
    page, pageSize, offset, sortKey, sortDir, cutoffExpr,
    keyword, strategyL1, strategyL2, strategyL3, strategyPrefix,
    orgSize, teamTagMode, teamTags, navSource, asOfDate,
  } = opts

  const strategyL1Expr = `NULLIF(BTRIM(COALESCE(i.${strategyPrefix}_strategy_one, '')), '')`
  const strategyL2Expr = `NULLIF(BTRIM(COALESCE(i.${strategyPrefix}_strategy_two, '')), '')`
  const strategyL3Expr = `NULLIF(BTRIM(COALESCE(i.${strategyPrefix}_strategy_three, '')), '')`

  const filterParams: (string | number)[] = []
  const where: string[] = [SQL_EXCLUDE_STOCK_COST_BUCKET, SQL_EXCLUDE_TEST_PRODUCT]

  appendStrategyLevelFilter(strategyL1, strategyL1Expr, where, filterParams)
  appendStrategyLevelFilter(strategyL2, strategyL2Expr, where, filterParams)
  appendStrategyLevelFilter(strategyL3, strategyL3Expr, where, filterParams, "ilike")
  if (keyword) {
    appendProductKeywordFilter(keyword, ["i.product_name", "i.beian_hao"], where, filterParams)
  }
  if (teamTags.length > 0) {
    const clauses = teamTags.map((tag) => {
      filterParams.push(tag)
      return `POSITION(',' || $${filterParams.length} || ',' IN ',' || regexp_replace(COALESCE(i.strategy_company, ''), '\\s+', '', 'g') || ',') > 0`
    })
    where.push(teamTagMode === "or" ? `(${clauses.join(" OR ")})` : clauses.join(" AND "))
  }
  const scaleValue = ORG_SIZE_SCALE[orgSize]
  if (scaleValue) {
    filterParams.push(scaleValue)
    where.push(`EXISTS (
      SELECT 1 FROM basicinfo_bfl_track b
      WHERE b.scale = $${filterParams.length}
        AND (b.record_key = i.beian_hao OR b.register_number = i.beian_hao)
    )`)
  }

  const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : ""
  const pLimit = filterParams.length + 1
  const pOffset = filterParams.length + 2

  const allowedSort: Record<string, string> = {
    product_name: "i.product_name",
    first_added_at: "fe.first_entry_date",
    latest_change_date: sqlLatestChangeAt("i.beian_hao"),
    latest_nav: `${bflOpsNavExpr()}::numeric`,
    latest_nav_date: bflOpsNavDateExpr(),
    latest_price_change: `${bflOpsNavPctExpr()}::numeric`,
    ret_1w: "ret_1w",
    ret_1m: "ret_1m",
    ret_3m: "ret_3m",
    ret_6m: "ret_6m",
    ret_1y: "ret_1y",
  }
  const elementSort = applyFundElementListSort(sortKey, sortDir, "i.beian_hao")
  const orderCol = allowedSort[sortKey] ?? "fe.first_entry_date"
  const orderSql = elementSort.active
    ? `${elementSort.orderSql}, i.product_name ASC`
    : sortKey === "first_added_at" || !allowedSort[sortKey]
      ? `${orderCol} ${sortDir} NULLS LAST, i.product_name ASC`
      : `${orderCol} ${sortDir} NULLS LAST`
  const sourceWithNav = `${BFL_OPS_SOURCE_CTE}${BFL_OPS_TYPE6_LATEST_CTES(cutoffExpr)}`

  try {
    const [rows, countRow] = await Promise.all([
      query<TrackRow>(
        `${sourceWithNav}
         SELECT
           i.beian_hao,
           i.product_name,
           i.short_name,
           ${strategyL1Expr} AS strategy_l1,
           ${strategyL2Expr} AS strategy_l2,
           NULLIF(BTRIM(i.platform_strategy_one), '') AS platform_strategy_l1,
           NULLIF(BTRIM(i.platform_strategy_two), '') AS platform_strategy_l2,
           NULLIF(BTRIM(i.platform_strategy_three), '') AS platform_strategy_l3,
           NULLIF(BTRIM(i.company_strategy_one), '') AS company_strategy_l1,
           NULLIF(BTRIM(i.company_strategy_two), '') AS company_strategy_l2,
           NULLIF(BTRIM(i.company_strategy_three), '') AS company_strategy_l3,
           NULL::text AS manager,
           NULL::text AS inception_date,
           fe.first_entry_date::text AS first_added_at,
           ${bflOpsNavExpr()}::text AS latest_nav,
           ${bflOpsNavDateExpr()}::text AS latest_nav_date,
           ${bflOpsNavPctExpr()}::text AS latest_price_change,
           NULL::text AS ret_1w,
           NULL::text AS ret_1m,
           NULL::text AS ret_3m,
           NULL::text AS ret_6m,
           NULL::text AS ret_1y,
           NULL::text AS sharpe_1y,
           NULL::text AS calmar_1y
         FROM source i
         ${FIRST_ENTRY_JOIN}
         LEFT JOIN latest_by_code lbc ON lbc.beian_hao = i.beian_hao
         LEFT JOIN latest_by_name lbn ON lbn.product_name = i.product_name AND lbc.nav IS NULL
         LEFT JOIN latest_by_name lbs ON lbs.product_name = i.short_name AND lbc.nav IS NULL AND lbn.nav IS NULL
           AND i.short_name IS NOT NULL AND i.short_name <> i.product_name
         ${elementSort.joinSql}
         ${whereClause}
         ORDER BY ${orderSql}
         LIMIT $${pLimit} OFFSET $${pOffset}`,
        [...filterParams, pageSize, offset],
      ),
      query<{ total: string }>(
        `${BFL_OPS_SOURCE_CTE}
         SELECT COUNT(*) AS total FROM source i ${whereClause}`,
        filterParams,
      ),
    ])

    const total = parseInt(countRow[0]?.total ?? "0")
    let data = sanitizeTrackRows(rows)
    if (asOfDate) {
      data = sanitizeTrackRows(
        await overlayPlatformInfoNavOnTrackRows(
          await overlayTeamNavOnTrackRows(data, asOfDate),
          asOfDate,
        ),
      )
    }
    data = await overlayLatestChangeDate(await overlayFundElementListFields(data))
    return NextResponse.json({
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
      data,
    })
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function GET(req: Request) {
  if (!global._trackingListStockCostCacheBustV3) {
    global._trackingListStockCostCacheBustV3 = true
    invalidateListResponseCache()
  }
  if (!global._trackingListElementSortCacheBustV1) {
    global._trackingListElementSortCacheBustV1 = true
    invalidateListResponseCache()
  }
  if (!global._trackingListVisiblePoolsCacheBustV1) {
    global._trackingListVisiblePoolsCacheBustV1 = true
    invalidateListResponseCache("all")
  }
  if (!global._trackingListSaff24IdentityCacheBustV1) {
    global._trackingListSaff24IdentityCacheBustV1 = true
    invalidateListResponseCache()
  }
  if (!global._trackingListSaff24IdentityCacheBustV2) {
    global._trackingListSaff24IdentityCacheBustV2 = true
    invalidateListResponseCache()
  }
  if (!global._trackingListSaff24IdentityCacheBustV3) {
    global._trackingListSaff24IdentityCacheBustV3 = true
    invalidateListResponseCache()
  }
  if (!global._trackingListSaff24IdentityCacheBustV4) {
    global._trackingListSaff24IdentityCacheBustV4 = true
    invalidateListResponseCache()
  }
  if (!global._trackingListAmacNameCacheBustV1) {
    global._trackingListAmacNameCacheBustV1 = true
    invalidateListResponseCache()
  }
  if (!global._trackingListValuationFilenameCacheBustV1) {
    global._trackingListValuationFilenameCacheBustV1 = true
    invalidateListResponseCache()
  }
  if (!global._trackingListNameAliasDedupeV1) {
    global._trackingListNameAliasDedupeV1 = true
    invalidateListResponseCache()
  }
  if (!global._trackingListParentShareClassDedupeV1) {
    global._trackingListParentShareClassDedupeV1 = true
    invalidateListResponseCache()
  }
  if (!global._trackingListValuationFilenameCacheBustV2) {
    global._trackingListValuationFilenameCacheBustV2 = true
    invalidateListResponseCache()
    await purgeValuationFilenameIdentities()
    await repairBogusBeianIdentities()
  }
  if (!global._trackingListCustodianAliasCollapseV1) {
    global._trackingListCustodianAliasCollapseV1 = true
    invalidateListResponseCache()
    await collapseAliasedTrackingIdentities()
  }
  if (!global._trackingListCustodianAliasCollapseV2) {
    global._trackingListCustodianAliasCollapseV2 = true
    invalidateListResponseCache()
    await collapseAliasedTrackingIdentities()
  }
  if (!global._trackingListTestProductExcludeV1) {
    global._trackingListTestProductExcludeV1 = true
    invalidateListResponseCache()
  }
  if (!global._trackingListShareAliasDedupeV1) {
    global._trackingListShareAliasDedupeV1 = true
    invalidateListResponseCache()
  }
  if (!global._trackingListFirstEntryDateV1) {
    global._trackingListFirstEntryDateV1 = true
    invalidateListResponseCache()
  }
  const { reconcileAccountRiskDirectNavDisplayNamesSafe } = await import(
    "@/lib/server/account-risk-direct-nav-sync"
  )
  // Name repair and pool sync must not sit in front of the table. They invalidate
  // the list cache themselves when they actually change a row.
  void reconcileAccountRiskDirectNavDisplayNamesSafe()
  await Promise.all([
    ensureTrackingFirstEntryReady(),
    ensureAmacFundNoUpperIndex(),
  ])
  const userId = String(req.headers.get("x-market-user-id") || "").trim()
  recordInteractiveUserTraffic("/ma/api/tracking-funds/list", "GET", userId)
  const { searchParams } = new URL(req.url)
  const page     = Math.max(1, parseInt(searchParams.get("page") || "1"))
  const requestedPool = searchParams.get("pool")
  const isMineAllPool = requestedPool === "mine_all"
  const isCustomPool = requestedPool ? (requestedPool.startsWith("custom_") || requestedPool.startsWith("mine_custom_") || requestedPool === "mine_default" || requestedPool === "jy_ops" || isMineAllPool) : false
  const KNOWN_POOLS = new Set(["bfl_ops", "bfl", "jy_ops", "jy", "tracking", "selected", "core", "hy", "fof", "all"])
  if (requestedPool && !KNOWN_POOLS.has(requestedPool) && !isCustomPool) {
    return NextResponse.json({ page, pageSize: 50, total: 0, totalPages: 0, data: [] })
  }
  const pool: string =
    (requestedPool === "bfl_ops" || requestedPool === "jy_ops" || requestedPool === "jy"
      || requestedPool === "tracking" || requestedPool === "selected"
      || requestedPool === "core" || requestedPool === "hy" || requestedPool === "fof"
      || requestedPool === "all" || isCustomPool) && requestedPool
      ? requestedPool
      : "bfl"
  const isExport = searchParams.get("export") === "1"
  const requestedPageSize = parseInt(searchParams.get("pageSize") || "", 10)
  const pageSize = isExport
    ? 100000
    : Math.min(100, Math.max(1, Number.isFinite(requestedPageSize) && requestedPageSize > 0 ? requestedPageSize : 50))
  const offset   = isExport ? 0 : (page - 1) * pageSize
  const rawSort = searchParams.get("sort")
  const sortKey  = rawSort || "first_added_at"
  const sortDir  = searchParams.get("dir") === "desc" ? "DESC"
    : searchParams.get("dir") === "asc" ? "ASC"
    : rawSort ? "ASC" : "DESC"
  const keyword    = (searchParams.get("keyword") || "").trim()
  const strategyL1 = (searchParams.get("strategy_l1") || "").trim()
  const strategyL2 = (searchParams.get("strategy_l2") || "").trim()
  const strategyL3 = (searchParams.get("strategy_l3") || "").trim()
  const orgSize = (searchParams.get("org_size") || "").trim()
  const inJy = parsePoolPresence(searchParams.get("in_jy"))
  const inSelected = parsePoolPresence(searchParams.get("in_selected"))
  const teamTagMode = searchParams.get("team_tag_mode") === "or" ? "or" : "and"
  const teamTags = searchParams.getAll("team_tag").map((s) => s.trim()).filter(Boolean)
  const personalTagMode = searchParams.get("personal_tag_mode") === "or" ? "or" : "and"
  const personalTags = searchParams.getAll("personal_tag").map((s) => s.trim()).filter(Boolean)
  const personalUserKey = String(req.headers.get("x-market-user-id") || "").trim()
  const strategySource = normalizeStrategySource((searchParams.get("strategy_source") || "").trim().toLowerCase())
  const cutoffRaw = (searchParams.get("cutoff") || "").trim()
  const cutoffExpr = /^\d{4}-\d{2}-\d{2}$/.test(cutoffRaw) ? `'${cutoffRaw}'::date` : "CURRENT_DATE"
  const strategyPrefix = strategySource === "platform" ? "platform" : "company"
  const navSource = searchParams.get("nav_source") === "team" ? "team" : "platform"
  const asOfDateForNav = /^\d{4}-\d{2}-\d{2}$/.test(cutoffRaw)
    ? cutoffRaw
    : new Date().toISOString().slice(0, 10)

  // 邮箱运维池: FOF底层 NAV products must be in the pool. Visibility stays on 直投产品 only.
  if (pool === EMAIL_OPS_POOL_KEY) {
    try {
      const { ensureFofUnderlyingInEmailPool } = await import("@/lib/server/fof-email-product-sync")
      await ensureFofUnderlyingInEmailPool()
    } catch (err) {
      console.warn("[tracking-funds/list] FOF→邮箱池 sync skipped:", err)
    }
  }

  // JY跟踪池: FOF底层 私募持仓 must appear without a manual add.
  if (pool === "jy" || pool === "tracking" || pool === "all") {
    try {
      const { ensureFofUnderlyingInJyTrackingPool } = await import(
        "@/lib/server/fof-jy-tracking-pool-sync"
      )
      void ensureFofUnderlyingInJyTrackingPool().catch((err) => {
        console.warn("[tracking-funds/list] FOF→JY跟踪池 sync skipped:", err)
      })
    } catch (err) {
      console.warn("[tracking-funds/list] FOF→JY跟踪池 sync skipped:", err)
    }
  }

  if (await shouldUseTrackingFundsListCache(cutoffRaw)) {
    return handleCachedTrackingList({
      page,
      pageSize,
      offset,
      sortKey,
      sortDir,
      pool,
      requestedPool,
      isCustomPool,
      isMineAllPool,
      keyword,
      strategyL1,
      strategyL2,
      strategyL3,
      strategySource,
      orgSize,
      teamTagMode,
      teamTags,
      personalTagMode,
      personalTags,
      personalUserKey,
      asOfDate: asOfDateForNav,
      navSource,
      inJy,
      inSelected,
    })
  }

  if (pool === "bfl_ops") {
    return handleBflOpsList({
      page,
      pageSize,
      offset,
      sortKey,
      sortDir,
      cutoffExpr,
      keyword,
      strategyL1,
      strategyL2,
      strategyL3,
      strategyPrefix,
      orgSize,
      teamTagMode,
      teamTags,
      navSource,
      asOfDate: asOfDateForNav,
    })
  }

  const navConfig = buildNavJoinConfig(pool, cutoffExpr)
  const elementSort = applyFundElementListSort(sortKey, sortDir, "i.beian_hao")
  const orderCol = navConfig.allowedSort[sortKey] ?? "fe.first_entry_date"

  const sourceJsonExpr = rawStrategyJsonExpr("i")
  const isExternalPool = pool === "jy" || pool === "tracking" || pool === "selected" || pool === "core" || pool === "hy" || pool === "fof" || isCustomPool
  const sourceTable = pool === "selected" ? "selected_pool" : pool === "core" ? "core_pool" : pool === "hy" ? "hy_tracking_pool" : pool === "fof" ? "fof_mom_tracking" : isCustomPool ? "user_custom_pool" : "tracking_pool"
  const strategyL1Expr = pool === "all"
    ? `NULLIF(BTRIM(COALESCE(i.${strategyPrefix}_strategy_one, (${sourceJsonExpr}->'${strategySource}'->>'strategy_one'), '')), '')`
    : isExternalPool
    ? `NULLIF(BTRIM(COALESCE(i.${strategyPrefix}_strategy_one, '')), '')`
    : `NULLIF(BTRIM(COALESCE((${sourceJsonExpr}->'${strategySource}'->>'strategy_one'), '')), '')`
  const strategyL2Expr = pool === "all"
    ? `NULLIF(BTRIM(COALESCE(i.${strategyPrefix}_strategy_two, (${sourceJsonExpr}->'${strategySource}'->>'strategy_two'), '')), '')`
    : isExternalPool
    ? `NULLIF(BTRIM(COALESCE(i.${strategyPrefix}_strategy_two, '')), '')`
    : `NULLIF(BTRIM(COALESCE((${sourceJsonExpr}->'${strategySource}'->>'strategy_two'), '')), '')`
  const strategyL3Expr = pool === "all"
    ? `NULLIF(BTRIM(COALESCE(i.${strategyPrefix}_strategy_three, (${sourceJsonExpr}->'${strategySource}'->>'strategy_three'), '')), '')`
    : isExternalPool
    ? `NULLIF(BTRIM(COALESCE(i.${strategyPrefix}_strategy_three, '')), '')`
    : `NULLIF(BTRIM(COALESCE((${sourceJsonExpr}->'${strategySource}'->>'strategy_three'), '')), '')`

  const indepStrategy = sourceIndependentStrategyExprs("i", pool, isExternalPool)

  const sourceCte = pool === "all"
    ? `WITH all_funds AS (
        ${teamVisibleTrackingFundsUnionSql()}
      ),
      deduped AS (
        SELECT DISTINCT ON (beian_hao) beian_hao, product_name
        FROM all_funds
        ORDER BY beian_hao, priority ASC
      ),
      keyed AS MATERIALIZED (
        SELECT d.beian_hao, d.product_name,
          ${sqlShareClassKeyColumns("d")}
        FROM deduped d
      ),
      visible AS (
        SELECT beian_hao, product_name FROM keyed k
        WHERE ${sqlHideParentBesideShareClass("k")}
      ),
      first_added AS (
        SELECT beian_hao, MIN(added_at) AS added_at FROM all_funds GROUP BY beian_hao
      ),
      source AS (
        SELECT
          d.beian_hao,
          d.product_name,
          COALESCE(o.fund_short_name, bfl.short_name) AS short_name,
          bfl.raw_strategy,
          COALESCE(tag_data.strategy_company, bfl.strategy_company) AS strategy_company,
          o.company_strategy_one,
          o.company_strategy_two,
          o.company_strategy_three,
          o.platform_strategy_one,
          o.platform_strategy_two,
          o.platform_strategy_three,
          ${SHANGHAI_DATE_EXPR("fa.added_at")} AS first_added_at
        FROM visible d
        LEFT JOIN first_added fa ON fa.beian_hao = d.beian_hao
        LEFT JOIN LATERAL (
          SELECT * FROM type6_ops_team_full o
          WHERE o.register_number = d.beian_hao
          ORDER BY o.updated_at DESC NULLS LAST, o.id DESC
          LIMIT 1
        ) o ON true
        LEFT JOIN LATERAL (
          SELECT short_name, raw_strategy, strategy_company
          FROM private_fund_info_bfl
          WHERE beian_hao = d.beian_hao
          LIMIT 1
        ) bfl ON true
        CROSS JOIN LATERAL (
          SELECT CASE
            WHEN jsonb_typeof(o.tag->'company') = 'array' THEN (
              SELECT string_agg(BTRIM(tag_value), ',')
              FROM jsonb_array_elements_text(o.tag->'company') AS tag_values(tag_value)
              WHERE BTRIM(tag_value) <> ''
            )
            ELSE NULL
          END AS strategy_company
        ) tag_data
      )`
    : pool === "bfl_ops"
    ? `WITH source AS (
        SELECT DISTINCT ON (o.register_number)
          o.register_number AS beian_hao,
          COALESCE(o.fund_short_name, o.fund_name) AS product_name,
          o.fund_name AS short_name,
          NULL::text AS raw_strategy,
          tag_data.strategy_company,
          o.company_strategy_one,
          o.company_strategy_two,
          o.company_strategy_three,
          o.platform_strategy_one,
          o.platform_strategy_two,
          o.platform_strategy_three,
          MIN(${SHANGHAI_DATE_EXPR("o.imported_at")}) OVER (PARTITION BY o.register_number) AS first_added_at
        FROM type6_ops_team_full o
        CROSS JOIN LATERAL (
          SELECT CASE
            WHEN jsonb_typeof(o.tag->'company') = 'array' THEN (
              SELECT string_agg(BTRIM(tag_value), ',')
              FROM jsonb_array_elements_text(o.tag->'company') AS tag_values(tag_value)
              WHERE BTRIM(tag_value) <> ''
            )
            ELSE NULL
          END AS strategy_company
        ) tag_data
        WHERE o.register_number IS NOT NULL
        ORDER BY o.register_number, o.updated_at DESC NULLS LAST, o.id DESC
      )`
    : isExternalPool
    ? `WITH grouped AS (
        SELECT
          p.register_number AS beian_hao,
          CASE
            WHEN p.product_name ~ '^[A-Za-z0-9]{4,10}$'
              OR UPPER(BTRIM(p.product_name)) = UPPER(BTRIM(p.register_number))
            THEN COALESCE(
              CASE WHEN o.fund_name ~ '[ABC]类' THEN NULLIF(BTRIM(o.fund_name), '') END,
              NULLIF(BTRIM(o.fund_short_name), ''),
              NULLIF(BTRIM(o.fund_name), ''),
              NULLIF(BTRIM(b.fund_short_name), ''),
              p.product_name
            )
            ELSE p.product_name
          END AS product_name,
          COALESCE(o.fund_short_name, b.fund_short_name) AS short_name,
          NULL::text AS raw_strategy,
          tag_data.strategy_company,
          o.company_strategy_one,
          o.company_strategy_two,
          o.company_strategy_three,
          o.platform_strategy_one,
          o.platform_strategy_two,
          o.platform_strategy_three,
          ${SHANGHAI_DATE_EXPR("p.imported_at")} AS first_added_at
        FROM ${sourceTable} p
        LEFT JOIN LATERAL (
          SELECT * FROM type6_ops_team_full o
          WHERE o.register_number = p.register_number
          ORDER BY o.updated_at DESC NULLS LAST, o.id DESC
          LIMIT 1
        ) o ON true
        LEFT JOIN LATERAL (
          SELECT * FROM basicinfo_bfl_track b
          WHERE b.register_number = p.register_number OR b.record_key = p.register_number
          ORDER BY b.updated_at DESC NULLS LAST, b.id DESC
          LIMIT 1
        ) b ON true
        CROSS JOIN LATERAL (
          SELECT CASE
            WHEN jsonb_typeof(o.tag->'company') = 'array' THEN (
              SELECT string_agg(BTRIM(tag_value), ',')
              FROM jsonb_array_elements_text(o.tag->'company') AS tag_values(tag_value)
              WHERE BTRIM(tag_value) <> ''
            )
            ELSE NULL
          END AS strategy_company
        ) tag_data
        WHERE p.register_number IS NOT NULL
          ${isCustomPool ? (isMineAllPool ? "AND (p.pool_key = 'mine_default' OR p.pool_key LIKE 'mine_custom_%')" : "AND p.pool_key = $1") : ""}
      ),
      keyed AS MATERIALIZED (
        SELECT g.*,
          ${sqlShareClassKeyColumns("g")}
        FROM grouped g
      ),
      source AS (
        SELECT * FROM keyed k
        WHERE ${sqlHideParentBesideShareClass("k")}
      )`
    : `WITH source AS (
        SELECT
          beian_hao,
          product_name,
          short_name,
          raw_strategy,
          strategy_company,
          NULL::text AS company_strategy_one,
          NULL::text AS company_strategy_two,
          NULL::text AS company_strategy_three,
          NULL::text AS platform_strategy_one,
          NULL::text AS platform_strategy_two,
          NULL::text AS platform_strategy_three,
          NULL::date AS first_added_at
        FROM private_fund_info_bfl
      )`

  // For custom pools, pool_key is always the first param ($1) unless listing all mine pools
      const filterParams: (string | number | string[])[] =
        isCustomPool && requestedPool && !isMineAllPool ? [requestedPool] : []
      const where: string[] = [SQL_EXCLUDE_STOCK_COST_BUCKET, SQL_EXCLUDE_TEST_PRODUCT]

  appendStrategyLevelFilter(strategyL1, strategyL1Expr, where, filterParams)
  appendStrategyLevelFilter(strategyL2, strategyL2Expr, where, filterParams)
  appendStrategyLevelFilter(strategyL3, strategyL3Expr, where, filterParams, "ilike")
  if (keyword) {
    appendProductKeywordFilter(keyword, ["i.product_name", "i.beian_hao"], where, filterParams)
  }
  if (teamTags.length > 0) {
    const clauses = teamTags.map((tag) => {
      filterParams.push(tag)
      return `POSITION(',' || $${filterParams.length} || ',' IN ',' || regexp_replace(COALESCE(i.strategy_company, ''), '\\s+', '', 'g') || ',') > 0`
    })
    where.push(teamTagMode === "or" ? `(${clauses.join(" OR ")})` : clauses.join(" AND "))
  }
  if (personalTags.length > 0 && personalUserKey) {
    filterParams.push(personalUserKey)
    const userKeyParam = filterParams.length
    const clauses = personalTags.map((tag) => {
      filterParams.push(tag)
      return `EXISTS (
        SELECT 1 FROM ops_personal_fund_tags pt
        WHERE pt.beian_hao = i.beian_hao
          AND pt.user_key = $${userKeyParam}
          AND pt.tag_name = $${filterParams.length}
      )`
    })
    where.push(personalTagMode === "or" ? `(${clauses.join(" OR ")})` : clauses.join(" AND "))
  }
  const scaleValue = ORG_SIZE_SCALE[orgSize]
  if (scaleValue) {
    filterParams.push(scaleValue)
    where.push(`EXISTS (
      SELECT 1 FROM basicinfo_bfl_track b
      WHERE b.scale = $${filterParams.length}
        AND (b.record_key = i.beian_hao OR b.register_number = i.beian_hao)
    )`)
  }
  appendEmailOpsJyPoolFilters(where, pool, "i.beian_hao", inJy, inSelected)

  const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : ""
  const pLimit  = filterParams.length + 1
  const pOffset = filterParams.length + 2

  const orderSql = elementSort.active
    ? `${elementSort.orderSql}, i.product_name ASC`
    : sortKey === "first_added_at" || !navConfig.allowedSort[sortKey]
      ? `${orderCol} ${sortDir} NULLS LAST, i.product_name ASC`
      : `${orderCol} ${sortDir} NULLS LAST`

  const { latestNavJoin, fallbackNavExpr, fallbackDateExpr, fallbackPctExpr } = navConfig
  const emailNavJoins = buildEmailNavLatestJoins("i.beian_hao", "i.product_name", "i.short_name", cutoffExpr)
  const { navExpr: currentNavExpr, dateExpr: currentDateExpr, pctExpr: currentPctExpr } =
    buildEmailNavLatestExprs(fallbackNavExpr, fallbackDateExpr, fallbackPctExpr)

  const histJoins = [
    navAtOffset("h1w",  7,   cutoffExpr, navConfig.navScalarExpr),
    navAtOffset("h1m",  30,  cutoffExpr, navConfig.navScalarExpr),
    navAtOffset("h3m",  90,  cutoffExpr, navConfig.navScalarExpr),
    navAtOffset("h6m",  180, cutoffExpr, navConfig.navScalarExpr),
    navAtOffset("h1y",  365, cutoffExpr, navConfig.navScalarExpr),
  ].join("\n")

  try {
    if (personalTags.length > 0) {
      await query(`
        CREATE TABLE IF NOT EXISTS ops_personal_fund_tags (
          id         SERIAL PRIMARY KEY,
          beian_hao  VARCHAR(64) NOT NULL,
          tag_name   VARCHAR(255) NOT NULL,
          user_key   VARCHAR(255) NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (beian_hao, tag_name, user_key)
        )
      `)
    }
    const [rows, countRow] = await Promise.all([
      query<TrackRow>(
        `${sourceCte}
         SELECT
           i.beian_hao,
           i.product_name,
           i.short_name,
            ${strategyL1Expr}                             AS strategy_l1,
            ${strategyL2Expr}                             AS strategy_l2,
           ${indepStrategy.platform_l1}                   AS platform_strategy_l1,
           ${indepStrategy.platform_l2}                   AS platform_strategy_l2,
           ${indepStrategy.platform_l3}                   AS platform_strategy_l3,
           ${indepStrategy.company_l1}                    AS company_strategy_l1,
           ${indepStrategy.company_l2}                    AS company_strategy_l2,
           ${indepStrategy.company_l3}                    AS company_strategy_l3,
           NULL::text                                    AS manager,
           NULL::text                                    AS inception_date,
           fe.first_entry_date::text                       AS first_added_at,
           ${currentNavExpr}::text                         AS latest_nav,
           ${currentDateExpr}::text                        AS latest_nav_date,
           ${currentPctExpr}::text                         AS latest_price_change,
           CASE WHEN h1w.nav IS NOT NULL AND h1w.nav <> 0
             THEN (((${currentNavExpr}) / h1w.nav) - 1)::text END AS ret_1w,
           CASE WHEN h1m.nav IS NOT NULL AND h1m.nav <> 0
             THEN (((${currentNavExpr}) / h1m.nav) - 1)::text END AS ret_1m,
           CASE WHEN h3m.nav IS NOT NULL AND h3m.nav <> 0
             THEN (((${currentNavExpr}) / h3m.nav) - 1)::text END AS ret_3m,
           CASE WHEN h6m.nav IS NOT NULL AND h6m.nav <> 0
             THEN (((${currentNavExpr}) / h6m.nav) - 1)::text END AS ret_6m,
           CASE WHEN h1y.nav IS NOT NULL AND h1y.nav <> 0
             THEN (((${currentNavExpr}) / h1y.nav) - 1)::text END AS ret_1y,
           pinfo.sharpe_1y::text AS sharpe_1y,
           pinfo.calmar_1y::text AS calmar_1y
         FROM source i
         ${FIRST_ENTRY_JOIN}
         LEFT JOIN private_fund_info pinfo ON pinfo.beian_hao = i.beian_hao
         ${emailNavJoins}
         ${latestNavJoin}
         ${histJoins}
         ${elementSort.joinSql}
         ${whereClause}
         ORDER BY ${orderSql}
         LIMIT $${pLimit} OFFSET $${pOffset}`,
        [...filterParams, pageSize, offset]
      ),
      query<{ total: string }>(
        `${sourceCte}
         SELECT COUNT(*) AS total FROM source i ${whereClause}`,
        filterParams
      ),
    ])

    const total = parseInt(countRow[0]?.total ?? "0")
    // Historical cutoffs skip the precomputed cache — still recompute stale/corrupt NAV
    // so parent funds (e.g. SBHK26) pick up share-class email dates like the detail page.
    let data = await enrichTrackFundMetricsRows(rows, asOfDateForNav)
    data = await overlayPlatformInfoNavOnTrackRows(
      await overlayTeamNavOnTrackRows(data, asOfDateForNav),
      asOfDateForNav,
    )
    return NextResponse.json({
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
      data: await withEmailOpsJyFlags(
        pool,
        await overlayLatestChangeDate(
          await overlayFundElementListFields(sanitizeTrackRows(await overlayAmacOfficialProductNames(data))),
        ),
      ),
    })
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }
}

// ---------------------------------------------------------------------------
// Startup warm-up for bfl_ops (worker only). On next-server (RUN_BACKGROUND_JOBS=0)
// this used to fire in every PM2 cluster worker and peg both CPUs at boot.
// ---------------------------------------------------------------------------
declare global { var _bflOpsWarmScheduled: boolean | undefined }
if (!global._bflOpsWarmScheduled && process.env.RUN_BACKGROUND_JOBS !== "0") {
  global._bflOpsWarmScheduled = true
  setTimeout(async () => {
    try {
      const asOfDate = new Date().toISOString().slice(0, 10)
      await handleCachedTrackingList({
        page: 1, pageSize: 50, offset: 0,
        sortKey: "product_name", sortDir: "DESC",
        pool: "bfl_ops", requestedPool: "bfl_ops",
        isCustomPool: false, isMineAllPool: false,
        keyword: "", strategyL1: "", strategyL2: "", strategyL3: "",
        strategySource: "company" as const, orgSize: "不限", teamTagMode: "and", teamTags: [],
        personalTagMode: "and", personalTags: [], personalUserKey: "", asOfDate,
      })
    } catch { /* ignore — warm-up is best-effort */ }
  }, 1_000)
}
