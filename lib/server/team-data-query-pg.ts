/**
 * Team data list — one row per fund discovered in ops_email_nav_records
 * or as an FOF底层 underlying that already has email/估值表 NAV.
 * Share-class naming and deduplication mirror 投资 FOF底层.
 * Identity tables are loaded once per process and reused across list requests.
 */

import { query } from "@/lib/db"
import { isChinaTradingDay } from "@/lib/server/china-trading-calendar"
import { isStrategyUnconfigured, matchesStrategyLevelFilter } from "@/lib/ma/strategy-unconfigured"
import { extractNavMetadata, normalizeFundDisplayName } from "@/lib/server/email-nav-extract"
import { ensureEmailNavTable } from "@/lib/server/email-nav-pg"
import { ensureEmailValuationTable } from "@/lib/server/email-valuation-pg"
import { getAllEmailParseRecords } from "@/lib/server/email-parse-records"
import {
  EMAIL_NAV_SOURCE_PRIORITY,
  sqlPostInvestmentVirtualNavExpr,
} from "@/lib/server/email-nav-query"
import { shareClassFromFundName } from "@/lib/server/fund-holding-code"
import { buildTieredBeianCode, shareClassFamilyBeianCodes, type ShareClassLetter } from "@/lib/server/share-class-product"
import { gapDatesFilledFromShareClassFamily, isCShareClassBeian, shareClassDonorExplainsGap } from "@/lib/server/share-class-nav-fill"
import { expandBeiansWithShareClassFamily } from "@/lib/server/list-cache-nav-batch"
import {
  canonicalizeEmailProductCode,
  fundDisplayNamesMatch,
  fundNicknameMatchesFullName,
  isPlausibleEmailProductCode,
  shareClassProductCodesMatch,
  sqlFundNameMatch,
} from "@/lib/server/fund-name-match"
import {
  alternateBeianCodesFor,
  canonicalizeFundRouteId,
  remapManagedProductBeianCode,
  resolveManagedProductBeian,
} from "@/lib/server/managed-product-beian"
import { loadFofUnderlyingNavFunds } from "@/lib/server/fof-email-product-sync"
import { isValuationStockCostSubjectName } from "@/lib/valuation-holding-display-name"
import {
  cleanValuationDerivedFundName,
  isValuationReportTitle,
  parseValuationWorkbookFilename,
} from "@/lib/server/valuation-filename"
import { analyzeInteriorNavGap, hasInteriorNavGap } from "@/lib/server/nav-interior-gap"
import { diagnoseInteriorNavGap, type NavGapDiagnosis } from "@/lib/server/nav-gap-cause"
import { NAV_FREQUENCY_OPTIONS, classifyNavFrequency, type NavFrequencyFilter, type NavFrequencyLabel } from "@/lib/server/nav-frequency"
import { fof99LatestSourceCodes } from "@/lib/server/fof99-weekly-nav"
import {
  anomalyScanStart,
  chartNavLevel,
  navAnomalyHit,
  type NavAnomalyHit,
  type NavAnomalyPoint,
} from "@/lib/server/nav-anomaly"
import {
  diagnoseNavAnomaly,
  navSourceLabel,
  NAV_SOURCE_RANK,
  type NavSourceField,
  type NavSourcePoint,
  type NavSourceSeries,
} from "@/lib/server/nav-anomaly-cause"
import { ensureOpsFundOperationDates, loadOperationDatesByCodes } from "@/lib/server/ops-fund-operation-dates"
import {
  emptyInceptionGapCounts,
  type InceptionGapBucket,
} from "@/lib/ops-data-overview"

export { hasInteriorNavGap } from "@/lib/server/nav-interior-gap"

/**
 * Explicit 备案号 for team-data rows when email product_code is missing on some
 * messages (name-only rows) but the fund identity is known.
 * Share-class codes follow platform convention (no leading S): BQG14B not SBQG14B.
 */
const TEAM_DATA_BEIAN_OVERRIDES: Readonly<Record<string, string>> = {
  峰云汇高地一号B类: "BQG14B",
  青钱基石1号B类: "BDW42B",
  量宇红番茄十一号B类: "JM483B",
  量宇红番茄十一号私募证券投资基金B类份额: "JM483B",
  准星量化对冲三号A类: "AJU79A",
  // Occasional OCR / reading mix-up with 准星
  淮星量化对冲三号A类: "AJU79A",
  众量资产万里阳光1号: "SLP301",
  // Email files use SB969A. The filing is B9695A (parent SB9695); SB969A opens a different page.
  铸锋太阿3号A类: "B9695A",
  // C2026 was a false extract (letter + year); canonical AMAC code is SBDU00.
  桫罗稳鸿: "SBDU00",
  桫罗稳鸿C类: "SBDU00",
  金舆稳健增长1号FOF: "SCU622",
  // Year token 2026 was stored as product_code on several 鸣石 / 草本 emails.
  草本致远1号: "SND951",
  鸣石广胜中证A500指数增强1号量化: "SBNJ90",
  鸣石广鸣中证1000指数增强1号: "SNK642",
}

function teamDataBeianOverride(productName: string): string | null {
  const name = productName.trim()
  if (!name) return null
  const exact = TEAM_DATA_BEIAN_OVERRIDES[name]
  if (exact) return exact
  for (const [key, code] of Object.entries(TEAM_DATA_BEIAN_OVERRIDES)) {
    if (fundNamesMatch(key, name) && shareClassFromFundName(key) === shareClassFromFundName(name)) {
      return code
    }
  }
  return null
}

function productNameDedupeKey(productName: string): string {
  const cls = shareClassFromFundName(productName) || ""
  return `${fundNameBase(productName).toLowerCase()}|${cls}`
}

export type TeamDataElementsFilter = "all" | "missing" | "present"
export type TeamDataNavLagFilter = "all" | "behind_2w" | "within_2w"
/** Interior holes in the NAV series (missing share of expected points), not lag of the latest date. */
export type TeamDataNavGapFilter = "all" | "interior_2w" | "no_interior_2w"
/** Suspicious jumps or one-point spikes on the default 复权净值 chart. */
export type TeamDataNavAnomalyFilter = "all" | "jump" | "no_jump"
/** Why a flagged step exists. Only applied together with 有异常. */
export type TeamDataNavAnomalyCauseFilter = "all" | "source" | "rules"
/** Why an interior hole exists. Only applied together with 中间缺失超1/10. */
export type TeamDataNavGapCauseFilter = "all" | "source" | "rules"
export type TeamDataProductSourceFilter = "all" | "manual" | "email" | "fof99"
/** Filter by whether a manual or 产品要素 运作日期 is set. */
export type TeamDataOperationDateFilter = "all" | "present" | "absent"
/**
 * Compare 产品成立日 with the first date of the product NAV series.
 * match / mismatch / missing narrow the list. all leaves every row.
 */
export type TeamDataInceptionNavFilter = "all" | "match" | "mismatch" | "missing"
/** Among 不一致 rows, which exclusive gap the two dates fall in. */
export type TeamDataInceptionNavGapFilter = "all" | "w2" | "w2_m1" | "m1_3" | "m3_6" | "m6_12" | "over_y1"
/** First unit NAV on 净值起始日. near_1 is within 5% of 1. */
export type TeamDataNavStartValueFilter = "all" | "near_1" | "away_1" | "missing"
/** Recent disclosure cadence of the charted NAV series. */
export type TeamDataNavFrequencyFilter = NavFrequencyFilter
export type NavStartValueBand = Exclude<TeamDataNavStartValueFilter, "all">
/** Inclusive band around 1.0000. 0.95 and 1.05 count as near. */
export const NAV_START_NEAR_ONE = 0.05
export type InceptionNavMatchStatus = "match" | "mismatch" | "missing"

const TEAM_NAV_LAG_DAYS = 14
/** How the newest data point (团队净值 / 估值表 / fof99) was written. */
const TEAM_DATA_UPDATE_METHOD = {
  manual: "手动更新",
  email: "邮箱抓取",
  fof99: "fof99",
} as const
const TEAM_DATA_PRODUCT_SOURCE: Record<Exclude<TeamDataProductSourceFilter, "all">, string> = {
  manual: TEAM_DATA_UPDATE_METHOD.manual,
  email: TEAM_DATA_UPDATE_METHOD.email,
  fof99: TEAM_DATA_UPDATE_METHOD.fof99,
}

export type TeamDataListParams = {
  page: number
  pageSize: number
  keyword: string
  strategySource: "company" | "platform"
  strategyL1: string
  strategyL2: string
  strategyL3: string
  /** Filter by whether 产品要素 (申赎字段) exist in basicinfo_bfl_track. */
  elementsFilter?: TeamDataElementsFilter
  /** Filter by fund-page latest NAV date lag vs Asia/Shanghai today. Missing NAV counts as behind. */
  navLagFilter?: TeamDataNavLagFilter
  /** Filter by missing-NAV share inside the series (平台数据 / detail cache). */
  navGapFilter?: TeamDataNavGapFilter
  /** Among 中间缺失超1/10 rows, keep 源数据缺失 or 计算或修正导致. */
  navGapCauseFilter?: TeamDataNavGapCauseFilter
  /** Filter by a large jump or reverting spike on the charted NAV series. */
  navAnomalyFilter?: TeamDataNavAnomalyFilter
  /** Among 有异常 rows, keep 源数据异常 or 计算或修正导致. */
  navAnomalyCauseFilter?: TeamDataNavAnomalyCauseFilter
  /** Filter by 更新方式 (邮箱抓取 / 手动更新 / fof99). */
  productSourceFilter?: TeamDataProductSourceFilter
  /** Filter by whether 运作日期 is set (ops_fund_operation_dates or basicinfo_bfl_track). */
  operationDateFilter?: TeamDataOperationDateFilter
  /** Filter by whether 净值起始日 equals 产品成立日. */
  inceptionNavFilter?: TeamDataInceptionNavFilter
  /** Only with 不一致: keep rows whose date gap falls in this window. */
  inceptionNavGapFilter?: TeamDataInceptionNavGapFilter
  /** Only with 成立对齐 narrowed: first unit NAV near 1, away from 1, or missing. */
  navStartValueFilter?: TeamDataNavStartValueFilter
  /** Filter by recent NAV cadence (日频 / 周频 / 月频 / 混合 / …). */
  navFrequencyFilter?: TeamDataNavFrequencyFilter
  sort: string
  sortDir: "ASC" | "DESC"
}

export type TeamDataListRow = {
  id: string
  beian_hao: string | null
  product_name: string
  platform_nav: string | null
  platform_nav_date: string | null
  team_nav: string | null
  /** Latest trading day on the fund page (单位净值 date), not the raw email tip. */
  team_nav_date: string | null
  /** Unit NAV shown on the product page header. Detail-cache tip, else the later of team and platform. */
  unit_nav?: string | null
  /** NAV date shown on the product page header (单位净值（date）). */
  nav_date?: string | null
  valuation_date: string | null
  /** True when a 估值表 was fetched for this product (email/upload), not merely FOF-underlying NAV. */
  has_valuation: boolean
  /** 更新方式 of the latest data point: 邮箱抓取 / 手动更新 / fof99. */
  product_source: string
  strategy_l1: string | null
  /** Last edit / sync time. */
  updated_at: string | null
  /** Calendar date the product first appeared in 团队数据 (stable; NAV updates do not change it). */
  first_entry_date: string | null
  /** FOF底层汇总 has this product, but latest 估值表 no longer holds it. */
  redeemed: boolean
  /** Set when the list is filtered to 净值异常 / 有异常. */
  nav_anomaly?: NavAnomalyHit | null
  /** Set when the list is filtered to 净值断档 / 中间缺失超1/10. */
  nav_gap?: NavGapDiagnosis | null
  /** Set when the list is filtered to 运作日期 / 有. */
  operation_date?: string | null
  /** Set when 成立对齐 is not 不限. Same priority as the product page. */
  inception_date?: string | null
  /** Earliest date on the product NAV series (detail cache, else raw NAV tables). A share class with no series of its own uses the parent filing, same as the product page. */
  nav_start_date?: string | null
  /** Unit NAV on 净值起始日. */
  nav_start_value?: string | null
  /** Whether 净值起始日 and 产品成立日 are the same day. */
  inception_nav_match?: InceptionNavMatchStatus | null
  /** Absolute calendar days between 产品成立日 and 净值起始日, when both exist. */
  inception_nav_gap_days?: number | null
  /** Set when 平台数据 is filtered to 在跟踪池 / 名称重复. Other filings of the same fund name. */
  name_dup_peers?: { beian_hao: string; product_name: string }[]
}

type RawEmailFund = {
  fund_key: string
  product_code: string | null
  fund_name: string | null
  team_nav_date: string
  team_nav: string
  updated_at: string
  first_entry_date: string
}

type ResolvedFund = {
  id: string
  beian_hao: string | null
  product_name: string
  team_nav_date: string
  team_nav: string
  strategy_l1: string | null
  strategy_l2: string | null
  strategy_l3: string | null
  product_source: string
  updated_at: string
  first_entry_date: string
  /** Official / short / email names so keyword search matches the add-product picker. */
  search_aliases?: string[]
  /** Original and remapped 备案号 variants. */
  search_codes?: string[]
}

type BflRow = {
  beian_hao: string
  product_name: string
  short_name: string | null
  strategy_company: string | null
}

type T6Row = {
  register_number: string
  fund_short_name: string | null
  company_strategy_one: string | null
  company_strategy_two: string | null
  company_strategy_three: string | null
  platform_strategy_one: string | null
  platform_strategy_two: string | null
  platform_strategy_three: string | null
}

type NamedFundRow = {
  beian_hao: string | null
  product_name: string
}

type AmacRow = {
  fund_no: string
  fund_name: string
}

type IdentityTables = {
  bfl: BflRow[]
  t6: T6Row[]
  fofDetail: NamedFundRow[]
  fofTrack: NamedFundRow[]
  amac: AmacRow[]
}

type IdentityIndexes = {
  bflByBeian: Map<string, BflRow>
  t6ByRegister: Map<string, T6Row>
  amacByFundNo: Map<string, AmacRow>
  bflByNameBase: Map<string, BflRow[]>
  t6ByNameBase: Map<string, T6Row[]>
  amacByNameBase: Map<string, AmacRow[]>
  fofDetailByNameBase: Map<string, NamedFundRow[]>
  fofTrackByNameBase: Map<string, NamedFundRow[]>
}

const IDENTITY_CACHE_TTL_MS = 5 * 60 * 1000
const EMAIL_FUNDS_CACHE_TTL_MS = 60 * 1000
const RESOLVED_LIST_CACHE_TTL_MS = 60 * 1000

let identityCache: { tables: IdentityTables; indexes: IdentityIndexes; at: number } | null = null
let emailFundsCache: { rows: RawEmailFund[]; at: number } | null = null
let resolvedListCache: {
  strategySource: "company" | "platform"
  rows: ResolvedFund[]
  at: number
} | null = null
let navGapIdsCache: { key: string; gapped: Set<string>; at: number } | null = null
let navAnomalyIdsCache: { key: string; hits: Map<string, NavAnomalyHit>; at: number } | null = null
let teamDataProductsTableReady = false

type ManualTeamDataProduct = {
  beian_hao: string
  product_name: string
  created_at: string
}

function maxIsoTimestamp(a: string | null | undefined, b: string | null | undefined): string {
  const left = (a ?? "").trim()
  const right = (b ?? "").trim()
  if (!left) return right
  if (!right) return left
  return left.localeCompare(right) >= 0 ? left : right
}

function minIsoDay(a: string | null | undefined, b: string | null | undefined): string {
  const left = (a ?? "").trim().slice(0, 10)
  const right = (b ?? "").trim().slice(0, 10)
  if (!left) return right
  if (!right) return left
  return left.localeCompare(right) <= 0 ? left : right
}

export function invalidateTeamDataListCaches(): void {
  emailFundsCache = null
  identityCache = null
  resolvedListCache = null
  navGapIdsCache = null
  navAnomalyIdsCache = null
}

/** Resolve manually added 团队数据 products for fund detail API fallback. */
export async function lookupTeamDataProductFundInfo(identifier: string): Promise<{
  beian_hao: string
  product_name: string
  short_name: string | null
  strategy_l1: string | null
  strategy_l2: string | null
  strategy_l3: string | null
} | null> {
  const id = canonicalizeFundRouteId(identifier.trim())
  if (!id) return null

  await ensureTeamDataProductsTable()

  const rows = await query<{ beian_hao: string; product_name: string }>(
    `SELECT beian_hao, product_name
     FROM ops_team_data_products
     WHERE UPPER(BTRIM(beian_hao)) = UPPER(BTRIM($1))
        OR ${sqlFundNameMatch("product_name", "$1")}
     ORDER BY CASE WHEN UPPER(BTRIM(beian_hao)) = UPPER(BTRIM($1)) THEN 0 ELSE 1 END
     LIMIT 1`,
    [id],
  )
  const row = rows[0]
  if (!row?.beian_hao?.trim()) return null

  const beian_hao = row.beian_hao.trim()
  const product_name = row.product_name.trim()

  let strategy_l1: string | null = null
  let strategy_l2: string | null = null
  let strategy_l3: string | null = null
  let short_name: string | null = product_name
  try {
    const { indexes } = await loadIdentityTables()
    const bfl = indexes.bflByBeian.get(beian_hao)
    const t6 = indexes.t6ByRegister.get(beian_hao)
    const fromT6 = strategiesFromRow(t6 ?? null, "company")
    const fromBfl = strategiesFromRow(bfl ?? null, "company")
    strategy_l1 = fromT6.l1 ?? fromBfl.l1
    strategy_l2 = fromT6.l2 ?? fromBfl.l2
    strategy_l3 = fromT6.l3 ?? fromBfl.l3
    short_name = displayProductName(
      bfl?.product_name ?? null,
      bfl?.short_name ?? t6?.fund_short_name ?? null,
      product_name,
    )
  } catch {
    // optional metadata
  }

  return { beian_hao, product_name, short_name, strategy_l1, strategy_l2, strategy_l3 }
}

async function ensureTeamDataProductsTable(): Promise<void> {
  if (teamDataProductsTableReady) return
  await query(`
    CREATE TABLE IF NOT EXISTS ops_team_data_products (
      id           SERIAL PRIMARY KEY,
      beian_hao    VARCHAR(64) NOT NULL,
      product_name VARCHAR(512) NOT NULL,
      created_by   VARCHAR(255) NOT NULL DEFAULT '',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (beian_hao)
    )
  `)
  await query(`
    CREATE INDEX IF NOT EXISTS idx_ops_team_data_products_beian
      ON ops_team_data_products (beian_hao)
  `)
  teamDataProductsTableReady = true
}

async function loadManualTeamDataProducts(): Promise<ManualTeamDataProduct[]> {
  await ensureTeamDataProductsTable()
  return query<ManualTeamDataProduct>(
    `SELECT beian_hao, product_name, created_at::text AS created_at
     FROM ops_team_data_products
     ORDER BY created_at DESC, id DESC`,
  )
}

function collectSearchAliases(...names: Array<string | null | undefined>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const name of names) {
    const value = name?.trim()
    if (!value) continue
    const key = value.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(value)
  }
  return out
}

function collectSearchCodes(...codes: Array<string | null | undefined>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const code of codes) {
    const raw = code?.trim()
    if (!raw) continue
    for (const alias of [raw, ...beianCodeAliases(raw)]) {
      const key = alias.trim().toUpperCase()
      if (!key || seen.has(key)) continue
      seen.add(key)
      out.push(key)
    }
  }
  return out
}

function mergeResolvedSearchMeta(a: ResolvedFund, b?: ResolvedFund | null): Pick<ResolvedFund, "search_aliases" | "search_codes"> {
  return {
    search_aliases: collectSearchAliases(
      ...(a.search_aliases ?? []),
      ...(b?.search_aliases ?? []),
      a.product_name,
      b?.product_name,
    ),
    search_codes: collectSearchCodes(
      ...(a.search_codes ?? []),
      ...(b?.search_codes ?? []),
      a.beian_hao,
      b?.beian_hao,
      a.id,
      b?.id,
    ),
  }
}

function matchesTeamDataKeyword(row: ResolvedFund, keyword: string): boolean {
  const kw = keyword.trim()
  if (!kw) return true
  const kwLower = kw.toLowerCase()
  const names = collectSearchAliases(row.product_name, ...(row.search_aliases ?? []))
  if (names.some((name) => name.toLowerCase().includes(kwLower))) return true
  if (names.some((name) => fundDisplayNamesMatch(name, kw) || fundNicknameMatchesFullName(kw, name) || fundNicknameMatchesFullName(name, kw))) {
    return true
  }
  const codes = collectSearchCodes(row.beian_hao, row.id, ...(row.search_codes ?? []))
  if (codes.some((code) => code.toLowerCase().includes(kwLower) || kwLower === code.toLowerCase())) return true
  return false
}

/** Same visibility rule as the list: usable email / FOF NAV, not a bare product_code stub. */
async function teamDataProductVisibleInEmailOrFof(beian_hao: string): Promise<boolean> {
  const codes = [...new Set(beianCodeAliases(beian_hao).map((c) => c.toUpperCase()).filter(Boolean))]
  if (codes.length === 0) return false
  await ensureEmailNavTable()
  const email = await query<{ ok: number }>(
    `SELECT 1 AS ok
     FROM ops_email_nav_records e
     WHERE UPPER(BTRIM(e.product_code)) = ANY($1::text[])
       AND e.nav IS NOT NULL
       AND e.nav_date IS NOT NULL
     LIMIT 1`,
    [codes],
  )
  if (email.length > 0) return true
  const fof = await query<{ ok: number }>(
    `SELECT 1 AS ok
     FROM ops_fof_overview_list_cache
     WHERE UPPER(BTRIM(beian_hao)) = ANY($1::text[])
       AND unit_nav IS NOT NULL
       AND nav_date IS NOT NULL
     LIMIT 1`,
    [codes],
  ).catch(() => [] as Array<{ ok: number }>)
  return fof.length > 0
}

export async function addTeamDataProduct(params: {
  beian_hao: string
  product_name: string
  created_by?: string
}): Promise<{ ok: true } | { error: "missing_fields" | "already_exists" }> {
  const beian_hao = params.beian_hao.trim()
  const product_name = params.product_name.trim()
  if (!beian_hao || !product_name) return { error: "missing_fields" }

  await ensureTeamDataProductsTable()

  const existingManual = await query<{ ok: number }>(
    `SELECT 1 AS ok FROM ops_team_data_products WHERE UPPER(BTRIM(beian_hao)) = UPPER(BTRIM($1)) LIMIT 1`,
    [beian_hao],
  )
  if (existingManual.length > 0) return { error: "already_exists" }

  if (await teamDataProductVisibleInEmailOrFof(beian_hao)) {
    return { error: "already_exists" }
  }

  await query(
    `INSERT INTO ops_team_data_products (beian_hao, product_name, created_by)
     VALUES ($1, $2, $3)`,
    [beian_hao, product_name, params.created_by?.trim() || ""],
  )
  invalidateTeamDataListCaches()
  return { ok: true }
}

export async function removeTeamDataProduct(params: {
  beian_hao: string
}): Promise<{ ok: true } | { error: "missing_fields" | "not_found" | "not_removable" }> {
  const beian_hao = params.beian_hao.trim()
  if (!beian_hao) return { error: "missing_fields" }

  await ensureTeamDataProductsTable()

  const existing = await query<{ ok: number }>(
    `SELECT 1 AS ok FROM ops_team_data_products WHERE beian_hao = $1 LIMIT 1`,
    [beian_hao],
  )
  if (existing.length === 0) {
    if (await teamDataProductVisibleInEmailOrFof(beian_hao)) {
      return { error: "not_removable" }
    }
    return { error: "not_found" }
  }

  await query(`DELETE FROM ops_team_data_products WHERE beian_hao = $1`, [beian_hao])
  invalidateTeamDataListCaches()
  return { ok: true }
}

function resolveManualProduct(
  manual: ManualTeamDataProduct,
  indexes: IdentityIndexes,
  strategySource: "company" | "platform",
): ResolvedFund {
  const bfl = indexes.bflByBeian.get(manual.beian_hao)
  const t6 = indexes.t6ByRegister.get(manual.beian_hao)
  const amac = lookupAmacByFundNo(indexes, manual.beian_hao)
  const fromT6 = strategiesFromRow(t6 ?? null, strategySource)
  const fromBfl = strategiesFromRow(bfl ?? null, strategySource)
  const strategies = {
    l1: fromT6.l1 ?? fromBfl.l1,
    l2: fromT6.l2 ?? fromBfl.l2,
    l3: fromT6.l3 ?? fromBfl.l3,
  }

  const product_name = displayProductName(
    amacDisplayName(amac) ?? bfl?.product_name ?? null,
    bfl?.short_name ?? t6?.fund_short_name ?? null,
    manual.product_name,
  )
  return {
    id: manual.beian_hao,
    beian_hao: manual.beian_hao,
    product_name,
    team_nav_date: "",
    team_nav: "",
    strategy_l1: strategies.l1,
    strategy_l2: strategies.l2,
    strategy_l3: strategies.l3,
    product_source: "手动添加",
    team_nav_via: "",
    updated_at: manual.created_at?.trim() || "",
    first_entry_date: isoDay(manual.created_at),
    search_aliases: collectSearchAliases(
      product_name,
      manual.product_name,
      amac?.fund_name,
      bfl?.product_name,
      bfl?.short_name,
      t6?.fund_short_name,
    ),
    search_codes: collectSearchCodes(manual.beian_hao),
  }
}

function mergeManualTeamDataProducts(
  resolved: ResolvedFund[],
  manualProducts: ManualTeamDataProduct[],
  indexes: IdentityIndexes,
  strategySource: "company" | "platform",
): ResolvedFund[] {
  if (manualProducts.length === 0) return resolved
  const emailBeians = new Set(
    resolved.map((r) => r.beian_hao?.trim()).filter(Boolean) as string[],
  )
  const emailIds = new Set(resolved.map((r) => r.id))
  const extras: ResolvedFund[] = []
  for (const manual of manualProducts) {
    const beian = manual.beian_hao.trim()
    if (!beian || emailBeians.has(beian) || emailIds.has(beian)) continue
    extras.push(resolveManualProduct(manual, indexes, strategySource))
  }
  if (extras.length === 0) return resolved
  return dedupeResolvedByBeian([...resolved, ...extras])
}

const EMAIL_FUNDS_SORT: Record<string, string> = {
  product_name: "product_name",
  beian_hao: "beian_hao",
  team_nav: "team_nav",
  team_nav_date: "team_nav_date",
  platform_nav: "platform_nav",
  platform_nav_date: "platform_nav_date",
  unit_nav: "unit_nav",
  nav_date: "nav_date",
  inception_date: "inception_date",
  nav_start_date: "nav_start_date",
  nav_start_value: "nav_start_value",
  inception_nav_gap_days: "inception_nav_gap_days",
  valuation_date: "valuation_date",
  updated_at: "updated_at",
  first_entry_date: "first_entry_date",
}

function fundNameBase(name: string): string {
  return name
    .trim()
    .replace(/[ABC]类份额$/u, "")
    .replace(/[ABC]类$/u, "")
    .replace(/(私募证券投资基金|私募基金|证券投资基金|投资基金)$/u, "")
    .trim()
}

function serialSuffix(name: string): string {
  const m = fundNameBase(name).match(/[一二三四五六七八九十百千0-9]+号$/)
  return m?.[0] ?? ""
}

function pushNameIndex<T>(index: Map<string, T[]>, name: string, row: T) {
  const base = fundNameBase(name).toLowerCase()
  if (!base) return
  const bucket = index.get(base)
  if (bucket) bucket.push(row)
  else index.set(base, [row])
}

function buildIdentityIndexes(tables: IdentityTables): IdentityIndexes {
  const bflByBeian = new Map<string, BflRow>()
  const t6ByRegister = new Map<string, T6Row>()
  const amacByFundNo = new Map<string, AmacRow>()
  const bflByNameBase = new Map<string, BflRow[]>()
  const t6ByNameBase = new Map<string, T6Row[]>()
  const amacByNameBase = new Map<string, AmacRow[]>()
  const fofDetailByNameBase = new Map<string, NamedFundRow[]>()
  const fofTrackByNameBase = new Map<string, NamedFundRow[]>()

  for (const row of tables.bfl) {
    bflByBeian.set(row.beian_hao, row)
    pushNameIndex(bflByNameBase, row.product_name, row)
    if (row.short_name) pushNameIndex(bflByNameBase, row.short_name, row)
  }
  for (const row of tables.t6) {
    t6ByRegister.set(row.register_number, row)
    if (row.fund_short_name) pushNameIndex(t6ByNameBase, row.fund_short_name, row)
  }
  for (const row of tables.amac) {
    const no = row.fund_no.trim()
    if (!no) continue
    amacByFundNo.set(no, row)
    amacByFundNo.set(no.toUpperCase(), row)
    pushNameIndex(amacByNameBase, row.fund_name, row)
  }
  for (const row of tables.fofDetail) pushNameIndex(fofDetailByNameBase, row.product_name, row)
  for (const row of tables.fofTrack) pushNameIndex(fofTrackByNameBase, row.product_name, row)

  return {
    bflByBeian,
    t6ByRegister,
    amacByFundNo,
    bflByNameBase,
    t6ByNameBase,
    amacByNameBase,
    fofDetailByNameBase,
    fofTrackByNameBase,
  }
}

function collectByNameBase<T>(index: Map<string, T[]>, candidate: string): T[] {
  const base = fundNameBase(candidate).toLowerCase()
  if (!base) return []
  const out: T[] = []
  const seen = new Set<T>()
  const add = (rows: T[] | undefined) => {
    for (const row of rows ?? []) {
      if (seen.has(row)) continue
      seen.add(row)
      out.push(row)
    }
  }
  add(index.get(base))
  for (const [key, rows] of index) {
    if (key === base) continue
    if (key.startsWith(base) || base.startsWith(key)) add(rows)
  }
  return out
}

function fundNamesMatch(column: string, target: string): boolean {
  const col = column.trim()
  const tgt = target.trim()
  if (!col || !tgt) return false
  const guard = serialSuffix(col) === serialSuffix(tgt)
  const colBase = fundNameBase(col)
  const tgtBase = fundNameBase(tgt)
  if (col === tgt) return true
  if (col.startsWith(tgt) && guard) return true
  if (tgt.startsWith(col) && guard) return true
  if (colBase && tgtBase) {
    if (colBase === tgtBase) return true
    if (colBase.startsWith(tgtBase) && guard) return true
    if (tgtBase.startsWith(colBase) && guard) return true
  }
  return false
}

function matchPriority(column: string, target: string): number {
  const col = column.trim()
  const tgt = target.trim()
  if (col === tgt) return 0
  if (col.startsWith(tgt)) return 1
  if (tgt.startsWith(col)) return 2
  return 3
}

function shareClassCodeGuard(code: string | null | undefined, productName: string): boolean {
  const cls = shareClassFromFundName(productName)
  if (!cls) return true
  const c = (code ?? "").trim().toUpperCase()
  if (!c) return true
  if (c.endsWith(cls)) return true
  // Parent filing (SGT288) can back 卓尚天道1号A类; the code is tiered later.
  return !/[ABC]$/u.test(c)
}

/** SGT288 + A类 → GT288A. Leave codes that already end in A/B/C unchanged. */
function tierParentBeian(code: string | null, productName: string): string | null {
  if (!code) return null
  const cls = shareClassFromFundName(productName)
  const c = code.trim().toUpperCase()
  if (!cls || /[ABC]$/u.test(c)) return c
  return buildTieredBeianCode(c, cls as ShareClassLetter)
}

function cleanEmailFundName(raw: string | null): string | null {
  if (!raw?.trim()) return null
  const fromValuation = cleanValuationDerivedFundName(raw)
  if (fromValuation && fromValuation !== raw.trim()) {
    return normalizeFundDisplayName(fromValuation) || fromValuation
  }
  const stripped = raw.trim().replace(/^资产净值公告_[A-Z0-9]+_/, "")
  return normalizeFundDisplayName(stripped)
}

function nameCandidate(row: RawEmailFund): string {
  const rawName = (row.fund_name ?? "").trim()
  const fromValuation = cleanValuationDerivedFundName(row.fund_name)
  // cleanValuationDerivedFundName returns the input unchanged when it is not a 估值表 title.
  if (fromValuation && fromValuation !== rawName) {
    return normalizeFundDisplayName(fromValuation) || fromValuation
  }
  const fromName = rawName && !rawName.startsWith("资产净值公告_")
    ? normalizeFundDisplayName(rawName)
    : cleanEmailFundName(row.fund_name)
  return fromName ?? row.product_code ?? row.fund_key
}

function codeMatchesShareClass(code: string, name: string): boolean {
  const cls = shareClassFromFundName(name)
  if (!cls) return true
  return code.trim().toUpperCase().endsWith(cls)
}

function dedupeKey(row: RawEmailFund): string {
  const candidate = nameCandidate(row)
  if (row.product_code && codeMatchesShareClass(row.product_code, candidate)) {
    return row.product_code.trim().toUpperCase()
  }
  const cls = shareClassFromFundName(candidate)
  return `${fundNameBase(candidate).toLowerCase()}${cls}`
}

function displayProductName(
  lookupName: string | null | undefined,
  lookupShort: string | null | undefined,
  candidate: string,
): string {
  const canonical = lookupName?.trim() || candidate
  if (/[ABC]类/u.test(canonical)) return canonical
  const short = lookupShort?.trim()
  if (short && /[ABC]类/u.test(short)) return short
  const cls = shareClassFromFundName(candidate)
  if (cls && canonical && !/[ABC]类/u.test(canonical)) return `${canonical}${cls}类`
  return short || canonical
}

function bestNamedMatchFromRows(rows: NamedFundRow[], candidate: string): NamedFundRow | null {
  let best: NamedFundRow | null = null
  let bestScore = Infinity
  for (const row of rows) {
    if (!fundNamesMatch(row.product_name, candidate)) continue
    if (!shareClassCodeGuard(row.beian_hao, candidate)) continue
    const score = matchPriority(row.product_name, candidate)
    if (score < bestScore) {
      bestScore = score
      best = row
    }
  }
  return best
}

function bestNamedMatch(
  index: Map<string, NamedFundRow[]>,
  candidate: string,
): NamedFundRow | null {
  return bestNamedMatchFromRows(collectByNameBase(index, candidate), candidate)
}

function identityNamesMatch(
  identity: { product_name?: string | null; short_name?: string | null; fund_short_name?: string | null },
  candidate: string,
): boolean {
  const names = [identity.product_name, identity.short_name, identity.fund_short_name]
    .map((n) => (n ?? "").trim())
    .filter(Boolean)
  return names.some((n) => fundNamesMatch(n, candidate))
}

function lookupAmacByFundNo(indexes: IdentityIndexes, code: string): AmacRow | null {
  const trimmed = code.trim()
  if (!trimmed) return null
  return indexes.amacByFundNo.get(trimmed) ?? indexes.amacByFundNo.get(trimmed.toUpperCase()) ?? null
}

function amacDisplayName(row: AmacRow | null | undefined): string | null {
  const official = row?.fund_name?.trim()
  if (!official) return null
  return fundNameBase(official) || official
}

/** Official AMAC 备案号 wins over stale T6/BFL names for the same code. */
function amacCodeConflictsWithEmailName(
  code: string,
  candidate: string,
  indexes: IdentityIndexes,
): boolean {
  const normalized = code.trim().toUpperCase()
  if (!normalized || !candidate.trim()) return false
  const amac = lookupAmacByFundNo(indexes, normalized)
  if (amac) {
    return !identityNamesMatch({ product_name: amac.fund_name }, candidate)
  }
  const bfl = indexes.bflByBeian.get(normalized) ?? indexes.bflByBeian.get(code.trim())
  const t6 = indexes.t6ByRegister.get(normalized) ?? indexes.t6ByRegister.get(code.trim())
  if (!bfl && !t6) return false
  if (bfl && identityNamesMatch(bfl, candidate)) return false
  if (t6 && identityNamesMatch({ fund_short_name: t6.fund_short_name }, candidate)) return false
  return true
}

function bestAmacMatch(
  indexes: IdentityIndexes,
  candidate: string,
  productCode: string | null,
): AmacRow | null {
  if (productCode) {
    const byCode = lookupAmacByFundNo(indexes, productCode)
    if (
      byCode
      && shareClassCodeGuard(byCode.fund_no, candidate)
      && identityNamesMatch({ product_name: byCode.fund_name }, candidate)
    ) {
      return byCode
    }
  }
  let best: AmacRow | null = null
  let bestScore = Infinity
  for (const row of collectByNameBase(indexes.amacByNameBase, candidate)) {
    if (!fundNamesMatch(row.fund_name, candidate)) continue
    if (!shareClassCodeGuard(row.fund_no, candidate)) continue
    const score = matchPriority(row.fund_name, candidate)
    if (score < bestScore) {
      bestScore = score
      best = row
    }
  }
  return best
}

function bestBflMatch(
  indexes: IdentityIndexes,
  candidate: string,
  productCode: string | null,
): BflRow | null {
  if (productCode) {
    const byCode = indexes.bflByBeian.get(productCode)
    if (
      byCode
      && shareClassCodeGuard(byCode.beian_hao, candidate)
      && identityNamesMatch(byCode, candidate)
    ) {
      return byCode
    }
  }
  let best: BflRow | null = null
  let bestScore = Infinity
  for (const row of collectByNameBase(indexes.bflByNameBase, candidate)) {
    const names = [row.product_name, row.short_name].filter(Boolean) as string[]
    if (!names.some((n) => fundNamesMatch(n, candidate))) continue
    if (!shareClassCodeGuard(row.beian_hao, candidate)) continue
    const score = Math.min(...names.map((n) => matchPriority(n, candidate)))
    if (score < bestScore) {
      bestScore = score
      best = row
    }
  }
  return best
}

function bestT6Match(
  indexes: IdentityIndexes,
  candidate: string,
  productCode: string | null,
): T6Row | null {
  if (productCode) {
    const byCode = indexes.t6ByRegister.get(productCode)
    if (
      byCode
      && shareClassCodeGuard(byCode.register_number, candidate)
      && identityNamesMatch({ fund_short_name: byCode.fund_short_name }, candidate)
    ) {
      return byCode
    }
  }
  let best: T6Row | null = null
  let bestScore = Infinity
  for (const row of collectByNameBase(indexes.t6ByNameBase, candidate)) {
    const name = row.fund_short_name?.trim()
    if (!name || !fundNamesMatch(name, candidate)) continue
    if (!shareClassCodeGuard(row.register_number, candidate)) continue
    const score = matchPriority(name, candidate)
    if (score < bestScore) {
      bestScore = score
      best = row
    }
  }
  return best
}

function strategiesFromRow(
  row: T6Row | BflRow | null,
  strategySource: "company" | "platform",
): { l1: string | null; l2: string | null; l3: string | null } {
  if (!row) return { l1: null, l2: null, l3: null }
  if ("register_number" in row) {
    if (strategySource === "platform") {
      return {
        l1: row.platform_strategy_one?.trim() || null,
        l2: row.platform_strategy_two?.trim() || null,
        l3: row.platform_strategy_three?.trim() || null,
      }
    }
    return {
      l1: row.company_strategy_one?.trim() || null,
      l2: row.company_strategy_two?.trim() || null,
      l3: row.company_strategy_three?.trim() || null,
    }
  }
  const company = row.strategy_company?.trim()
  if (!company) return { l1: null, l2: null, l3: null }
  return { l1: company.split(/[,，]/)[0]?.trim() || null, l2: null, l3: null }
}

function matchesStrategyL3(stored: string | null, filter: string): boolean {
  if (!filter) return true
  if (!stored) return false
  return stored.toLowerCase().includes(filter.toLowerCase())
}

export type EmailPoolFund = {
  register_number: string
  product_name: string
}

async function loadRawEmailFundsFromValuation(): Promise<RawEmailFund[]> {
  await ensureEmailValuationTable()
  return query<RawEmailFund>(
    `WITH val_ranked AS (
       SELECT
         NULLIF(BTRIM(product_code), '') AS product_code,
         NULLIF(BTRIM(fund_name), '') AS fund_name,
         valuation_date,
         unit_nav,
         created_at,
         COALESCE(
           NULLIF(BTRIM(product_code), ''),
           NULLIF(BTRIM(fund_name), '')
         ) AS fund_key
       FROM ops_email_valuation_records
       WHERE unit_nav IS NOT NULL AND valuation_date IS NOT NULL
     ),
     first_seen AS (
       SELECT fund_key, MIN(created_at) AS first_seen_at
       FROM val_ranked
       GROUP BY fund_key
     )
     SELECT DISTINCT ON (v.fund_key)
       v.fund_key,
       v.product_code,
       v.fund_name,
       v.valuation_date::text AS team_nav_date,
       v.unit_nav::text AS team_nav,
       f.first_seen_at::text AS first_entry_date
     FROM val_ranked v
     JOIN first_seen f USING (fund_key)
     WHERE v.fund_key IS NOT NULL
     ORDER BY v.fund_key, v.valuation_date DESC`,
  )
}

async function loadRawEmailFundsFromSubjects(): Promise<RawEmailFund[]> {
  await Promise.all([ensureEmailNavTable(), ensureEmailValuationTable()])
  const rows = await query<{ subject: string }>(
    `SELECT DISTINCT subject FROM (
       SELECT subject FROM ops_email_nav_records
       WHERE NULLIF(BTRIM(subject), '') IS NOT NULL
       UNION ALL
       SELECT subject FROM ops_email_valuation_records
       WHERE NULLIF(BTRIM(subject), '') IS NOT NULL
     ) s`,
  )
  const subjects = new Set(rows.map((r) => r.subject.trim()).filter(Boolean))
  // Parse-record subjects are discovery-only. Skip failed non-NAV mail
  // (合同变更 / 信披月报 / 公告) that polluted 邮箱运维池 with junk names.
  for (const rec of getAllEmailParseRecords()) {
    const subject = rec.subject?.trim()
    if (!subject) continue
    const anySuccess =
      rec.tableNavStatus === "成功" ||
      rec.postTableNavStatus === "成功" ||
      rec.valuationStatus === "成功" ||
      rec.ledgerStatus === "成功"
    if (!anySuccess) continue
    subjects.add(subject)
  }

  const out: RawEmailFund[] = []
  for (const subject of subjects) {
    const meta = extractNavMetadata(subject, "")
    const productCode = meta.productCode?.trim() || null
    const fundName = meta.fundName?.trim() || null
    if (!productCode && !fundName) continue
    // Subject-only rows without a product code are name-only pool keys and
    // cannot join NAV cache — only keep them when the name looks product-like.
    if (!productCode && !/号|类/u.test(fundName!)) continue
    const fund_key = productCode ?? fundName!
    out.push({
      fund_key,
      product_code: productCode,
      fund_name: fundName,
      team_nav_date: "",
      team_nav: "",
      updated_at: "",
      first_entry_date: "",
    })
  }
  return out
}

async function loadRawEmailFundsFromFofUnderlying(): Promise<RawEmailFund[]> {
  const rows = await loadFofUnderlyingNavFunds()
  return rows.map((row) => ({
    fund_key: row.fund_key,
    product_code: row.product_code,
    fund_name: row.fund_name,
    team_nav_date: row.team_nav_date || "",
    team_nav: row.team_nav || "",
    updated_at: row.updated_at || "",
    first_entry_date: row.first_entry_date || "",
  }))
}

async function loadAllRawEmailFundRows(): Promise<RawEmailFund[]> {
  const [navRows, valRows, subjectRows, fofRows] = await Promise.all([
    loadRawEmailFunds(),
    loadRawEmailFundsFromValuation(),
    loadRawEmailFundsFromSubjects(),
    loadRawEmailFundsFromFofUnderlying(),
  ])
  return dedupeRawFunds([...navRows, ...valRows, ...subjectRows, ...fofRows])
}

function emailPoolRegisterNumber(
  resolved: ResolvedFund,
  raw: RawEmailFund,
  indexes: IdentityIndexes,
): string | null {
  const candidate = nameCandidate(raw)
  const fromFilename = [raw.fund_name, raw.fund_key, raw.product_code]
    .map((value) => parseValuationWorkbookFilename(value ?? ""))
    .find((parsed) => parsed?.code)
  const filenameCode = fromFilename?.code?.trim()
  if (filenameCode && !amacCodeConflictsWithEmailName(filenameCode, candidate, indexes)) {
    return filenameCode.toUpperCase()
  }
  const beian = resolved.beian_hao?.trim()
  if (
    beian
    && !isValuationReportTitle(beian)
    && !amacCodeConflictsWithEmailName(beian, candidate, indexes)
  ) {
    return beian
  }
  const code = raw.product_code?.trim()
  if (
    code
    && !isValuationReportTitle(code)
    && !amacCodeConflictsWithEmailName(code, candidate, indexes)
  ) {
    return code.toUpperCase()
  }
  const id = resolved.id?.trim()
  if (
    id
    && !isValuationReportTitle(id)
    && !amacCodeConflictsWithEmailName(id, candidate, indexes)
  ) {
    return id
  }
  if (isValuationReportTitle(candidate)) return filenameCode?.toUpperCase() || null
  return candidate || null
}

/** Manager names / parse noise that must never become 邮箱运维池 rows. */
const EMAIL_POOL_JUNK_DENYLIST = new Set(
  [
    "青岛立心",
    "泉州棕榈滩",
    "上海务扬",
    "上海众量",
    "上海诚奇",
    "上海奇盾世家",
    "国泰海通金舆基石一号",
    "2026年07月07日金舆基石一号",
    "aaa私募",
    "号",
    "上海务扬A类",
    "私募",
    "基金",
    "证券",
    "投资",
    "证券投资",
    "私募基金",
    "投资基金",
  ].map((s) => s.trim().toLowerCase()),
)

function isJunkTeamDataProductName(name: string | null | undefined): boolean {
  const n = (name ?? "").trim()
  if (!n) return true
  if (n.length < 3) return true
  if (EMAIL_POOL_JUNK_DENYLIST.has(n.toLowerCase())) return true
  if (/^(?:私募|基金|证券|投资|证券投资)$/u.test(n)) return true
  if (isValuationStockCostSubjectName(n)) return true
  if (isValuationReportTitle(n)) return true
  return false
}

/** Product-name tokens that distinguish a fund from a bare manager/company label. */
const EMAIL_POOL_FUND_NAME_MARKERS =
  /号|类|私募|证券|基金|专享|投资|对冲|CTA|量化|成长|精选|均衡|基石|轮动|文艺复兴/u

function isEmailPoolCompanyOrAnnouncementName(name: string): boolean {
  if (/^关于/u.test(name)) return true
  if (/管理有限公司|基金管理有限公司/u.test(name)) return true
  if (/^有限公司/u.test(name)) return true
  if (/有限公司/u.test(name) && !/号/u.test(name)) return true
  return false
}

/**
 * Valuation mail sometimes stores the 管理人 legal name as fund_name.
 * Those are not products. Kept off the junk-repair path so a subject parse
 * cannot turn the manager row back into a second copy of a fund already listed.
 * 申银万国期货8005166176 is a single-account book, not a manager company.
 */
const TEAM_DATA_MANAGER_NAME_ALLOWLIST = new Set(["申银万国期货8005166176"])

export function isBareManagerCompanyName(name: string | null | undefined): boolean {
  const n = (name ?? "").replace(/\s+/gu, "")
  if (!n || TEAM_DATA_MANAGER_NAME_ALLOWLIST.has(n)) return false
  if (/管理有限公司|基金管理有限公司/u.test(n)) return true
  if (/^有限公司/u.test(n)) return true
  if (/有限公司/u.test(n) && !/号/u.test(n)) return true
  return false
}

function isPlausibleEmailPoolFund(productName: string, registerNumber: string): boolean {
  const name = productName.trim()
  const reg = registerNumber.trim()
  if (!name || !reg) return false
  if (name.length < 4 || reg.length < 2) return false
  if (name === "号" || reg === "号") return false
  if (!/[\u4e00-\u9fffA-Za-z]/.test(name)) return false
  if (isJunkTeamDataProductName(name)) return false
  if (isValuationReportTitle(reg)) return false
  if (isEmailPoolCompanyOrAnnouncementName(name)) return false
  if (isEmailPoolCompanyOrAnnouncementName(reg)) return false

  const nameKey = name.toLowerCase()
  const regKey = reg.toLowerCase()
  if (EMAIL_POOL_JUNK_DENYLIST.has(nameKey) || EMAIL_POOL_JUNK_DENYLIST.has(regKey)) {
    return false
  }

  // Attachment parses sometimes yield a bare code with no fund_name (e.g. SAUY00).
  // Those are not real products for 邮箱运维池.
  if (
    isFundCodeRegisterNumber(name) &&
    name.toUpperCase() === reg.toUpperCase()
  ) {
    return false
  }
  if (!/[\u4e00-\u9fff]/u.test(name)) return false

  // Name-only pool keys (no 备案号) must look like fund products, not manager labels.
  if (!isFundCodeRegisterNumber(reg)) {
    if (reg === name && !EMAIL_POOL_FUND_NAME_MARKERS.test(name)) return false
    if (/^20\d{2}年/.test(name) || /^20\d{2}年/.test(reg)) return false
    // Short labels without 号/类 are almost always manager fragments (青岛立心…).
    if (!/号|类/u.test(name) && name.length <= 10) return false
  }

  return true
}

function isFundCodeRegisterNumber(reg: string): boolean {
  return /^[A-Z0-9]{4,10}$/i.test(reg.trim())
}

function upgradePoolRegisterNumber(fund: EmailPoolFund, indexes: IdentityIndexes): EmailPoolFund {
  const candidate = fund.product_name.trim()
  const amac = bestAmacMatch(indexes, candidate, null)
  if (
    amac?.fund_no?.trim()
    && !amacCodeConflictsWithEmailName(amac.fund_no, candidate, indexes)
  ) {
    return { ...fund, register_number: amac.fund_no.trim() }
  }
  if (isFundCodeRegisterNumber(fund.register_number)) return fund
  const bfl = bestBflMatch(indexes, candidate, null)
  if (
    bfl?.beian_hao?.trim()
    && !amacCodeConflictsWithEmailName(bfl.beian_hao, candidate, indexes)
  ) {
    return { ...fund, register_number: bfl.beian_hao.trim() }
  }
  const t6 = bestT6Match(indexes, candidate, null)
  if (
    t6?.register_number?.trim()
    && !amacCodeConflictsWithEmailName(t6.register_number, candidate, indexes)
  ) {
    return { ...fund, register_number: t6.register_number.trim() }
  }
  return fund
}

function isParentFundRegisterNumber(reg: string): boolean {
  const u = reg.trim().toUpperCase()
  if (!isFundCodeRegisterNumber(u) || /[ABC]$/.test(u)) return false
  // C + 5 digits is a share-class / 产品代码 (e.g. C41303), not the parent 备案号.
  if (/^C\d{5}$/.test(u)) return false
  return true
}

/** Stable display name per 备案号 — parent SBAH99 must not inherit A/C类 labels from email rows. */
function canonicalEmailPoolProductName(
  registerNumber: string,
  resolvedName: string,
  indexes: IdentityIndexes,
  emailNameByCode?: string,
): string {
  const reg = registerNumber.trim()
  const upper = reg.toUpperCase()
  const amacName = amacDisplayName(lookupAmacByFundNo(indexes, upper))
  if (amacName) return amacName
  const bfl = indexes.bflByBeian.get(reg) ?? indexes.bflByBeian.get(upper)
  const t6 = indexes.t6ByRegister.get(reg) ?? indexes.t6ByRegister.get(upper)
  const emailName = emailNameByCode?.trim() ?? ""
  const emailNameIsCode =
    isFundCodeRegisterNumber(emailName) &&
    (emailName.toUpperCase() === upper || !/[\u4e00-\u9fff]/u.test(emailName))
  if (emailName && !emailNameIsCode && bfl?.product_name?.trim()) {
    const bflDisplay = displayProductName(bfl.product_name, bfl.short_name, bfl.product_name)
    if (!fundNamesMatch(bflDisplay, emailName) && !fundNamesMatch(bfl.product_name, emailName)) {
      return normalizeFundDisplayName(emailName) ?? emailName
    }
  }
  if (bfl?.product_name?.trim()) {
    return displayProductName(bfl.product_name, bfl.short_name, bfl.product_name)
  }
  if (t6?.fund_short_name?.trim()) return t6.fund_short_name.trim()

  const name = resolvedName.trim()
  const suffix = upper.match(/([ABC])$/)?.[1]
  if (suffix) {
    if (!name.includes(`${suffix}类`)) {
      const base = fundNameBase(name)
      return base ? `${base}${suffix}类` : name
    }
    return name
  }
  if (isParentFundRegisterNumber(reg) && /[ABC]类/u.test(name)) {
    const base = fundNameBase(name)
    return base || name
  }
  return name
}

function emailPoolRowIdentityScore(
  raw: RawEmailFund,
  registerNumber: string,
  candidate: string,
): number {
  const reg = registerNumber.trim().toUpperCase()
  const code = raw.product_code?.trim().toUpperCase() ?? ""
  let score = 0
  if (code === reg) score += 20
  else if (code && shareClassProductCodesMatch(code, reg)) score += 2

  const regSuffix = reg.match(/([ABC])$/)?.[1]
  const nameSuffix = candidate.match(/([ABC])类/u)?.[1]
  if (regSuffix && nameSuffix === regSuffix) score += 10
  else if (!regSuffix && !nameSuffix) score += 10
  else if (!regSuffix && nameSuffix) score -= 15
  else if (regSuffix && !nameSuffix) score -= 5
  return score
}

/** One pool row per product — prefer parent 备案号 (S****) over share-class codes / A类 aliases. */
function dedupeEmailPoolFundsByDisplayName(funds: EmailPoolFund[]): EmailPoolFund[] {
  const rank = (reg: string): number => {
    const u = reg.trim().toUpperCase()
    if (/^S[A-Z][0-9]{4}$/.test(u)) return 0
    if (/^C\d{5}$/.test(u) || /[ABC]$/.test(u)) return 3
    if (isFundCodeRegisterNumber(u)) return 1
    return 2
  }
  const nameKey = (name: string): string =>
    (fundNameBase(name) || name).trim().toLowerCase()
  const byName = new Map<string, EmailPoolFund>()
  for (const fund of funds) {
    const key = nameKey(fund.product_name)
    if (!key) continue
    const prev = byName.get(key)
    if (!prev || rank(fund.register_number) < rank(prev.register_number)) {
      byName.set(key, fund)
    }
  }
  return [...byName.values()]
}

/** Every fund discovered from email NAV, valuation, or parse subjects — for 邮箱运维池 sync. */
export async function loadEmailPoolFunds(): Promise<EmailPoolFund[]> {
  const [{ indexes }, rawRows] = await Promise.all([
    loadIdentityTables(),
    loadAllRawEmailFundRows(),
  ])

  const byRegister = new Map<string, EmailPoolFund & { navDate: string; identityScore: number }>()
  const emailNameByRegister = new Map<string, { name: string; navDate: string; identityScore: number }>()
  for (const row of rawRows) {
    const resolved = resolveFund(row, indexes, "company")
    const register_number = emailPoolRegisterNumber(resolved, row, indexes)
    if (!register_number) continue
    const candidate = nameCandidate(row)
    const identityScore = emailPoolRowIdentityScore(row, register_number, candidate)
    const code = row.product_code?.trim().toUpperCase() ?? ""
    const regUpper = register_number.trim().toUpperCase()
    if (code && code === regUpper) {
      const prevEmail = emailNameByRegister.get(regUpper)
      if (
        !prevEmail
        || row.team_nav_date.localeCompare(prevEmail.navDate) > 0
        || (row.team_nav_date === prevEmail.navDate && identityScore > prevEmail.identityScore)
      ) {
        emailNameByRegister.set(regUpper, {
          name: candidate,
          navDate: row.team_nav_date,
          identityScore,
        })
      }
    }
    const prev = byRegister.get(register_number)
    if (
      !prev
      || row.team_nav_date.localeCompare(prev.navDate) > 0
      || (row.team_nav_date === prev.navDate && identityScore > prev.identityScore)
    ) {
      byRegister.set(register_number, {
        register_number,
        product_name: resolved.product_name,
        navDate: row.team_nav_date,
        identityScore,
      })
    }
  }

  const merged = new Map<string, EmailPoolFund>()
  for (const { register_number, product_name } of byRegister.values()) {
    const upgraded = upgradePoolRegisterNumber({ register_number, product_name }, indexes)
    const displayName = canonicalEmailPoolProductName(
      upgraded.register_number,
      upgraded.product_name,
      indexes,
      emailNameByRegister.get(upgraded.register_number.trim().toUpperCase())?.name,
    )
    if (!isPlausibleEmailPoolFund(displayName, upgraded.register_number)) continue
    merged.set(upgraded.register_number, {
      register_number: upgraded.register_number,
      product_name: displayName,
    })
  }
  return dedupeEmailPoolFundsByDisplayName(Array.from(merged.values()))
}

async function loadRawEmailFunds(): Promise<RawEmailFund[]> {
  if (emailFundsCache && Date.now() - emailFundsCache.at < EMAIL_FUNDS_CACHE_TTL_MS) {
    return emailFundsCache.rows
  }
  const rows = await query<RawEmailFund & { subject?: string | null }>(
    `WITH email_ranked AS (
       SELECT
         e.id,
         NULLIF(BTRIM(e.product_code), '') AS product_code,
         NULLIF(BTRIM(e.fund_name), '') AS fund_name,
         NULLIF(BTRIM(e.subject), '') AS subject,
         e.nav_date,
         e.nav,
         e.source,
         e.created_at,
         COALESCE(
           NULLIF(BTRIM(e.product_code), ''),
           NULLIF(BTRIM(e.fund_name), '')
         ) AS fund_key
       FROM ops_email_nav_records e
       WHERE e.nav IS NOT NULL AND e.nav_date IS NOT NULL
     ),
     latest_edit AS (
       SELECT fund_key, MAX(created_at) AS updated_at, MIN(created_at) AS first_seen_at
       FROM email_ranked
       GROUP BY fund_key
     ),
     latest_nav AS (
       SELECT DISTINCT ON (fund_key)
         fund_key,
         product_code,
         fund_name,
         subject,
         nav_date,
         nav
       FROM email_ranked
       -- Prefer the newest NAV date (same as fund-detail latest joins). Attachment-first
       -- ranking previously froze team_nav_date on older attachment_nav_table rows while
       -- newer post-investment virtual body emails (e.g. 虚拟业绩报酬_) were ignored.
       ORDER BY
         fund_key,
         nav_date DESC,
         CASE WHEN ${sqlPostInvestmentVirtualNavExpr("subject")} THEN 0 ELSE 1 END,
         ${EMAIL_NAV_SOURCE_PRIORITY.replace(/\be\./g, "")},
         CASE WHEN COALESCE(fund_name, '') NOT LIKE '资产净值公告_%' THEN 0 ELSE 1 END,
         id DESC
     )
     SELECT
       n.fund_key,
       n.product_code,
       n.fund_name,
       n.subject,
       n.nav_date::text AS team_nav_date,
       n.nav::text AS team_nav,
       e.updated_at::text AS updated_at,
       e.first_seen_at::text AS first_entry_date
     FROM latest_nav n
     JOIN latest_edit e USING (fund_key)`,
  )
  const repaired = rows.map((row) => {
    const { subject: _subject, ...rest } = row
    const fromFilename = parseValuationWorkbookFilename(row.fund_name ?? "")
    if (fromFilename?.fundName) {
      return {
        ...rest,
        fund_name: fromFilename.fundName,
        product_code: rest.product_code || fromFilename.code || null,
      }
    }
    if (!isJunkTeamDataProductName(row.fund_name) || !row.subject) {
      return rest
    }
    const meta = extractNavMetadata(row.subject, "")
    const fixedName = meta.fundName?.trim() || null
    if (!fixedName || isJunkTeamDataProductName(fixedName)) return rest
    return {
      ...rest,
      fund_name: fixedName,
      product_code: rest.product_code || meta.productCode || null,
    }
  })
  emailFundsCache = { rows: repaired, at: Date.now() }
  return repaired
}

function dedupeRawFunds(rows: RawEmailFund[]): RawEmailFund[] {
  const byKey = new Map<string, RawEmailFund>()
  for (const row of rows) {
    const key = dedupeKey(row)
    const prev = byKey.get(key)
    if (!prev) {
      byKey.set(key, row)
      continue
    }
    const prevJunk = isJunkTeamDataProductName(nameCandidate(prev))
    const nextJunk = isJunkTeamDataProductName(nameCandidate(row))
    if (prevJunk && !nextJunk) {
      byKey.set(key, {
        ...row,
        team_nav_date: row.team_nav_date || prev.team_nav_date,
        team_nav: row.team_nav || prev.team_nav,
        updated_at: maxIsoTimestamp(row.updated_at, prev.updated_at),
        first_entry_date: minIsoDay(row.first_entry_date, prev.first_entry_date),
      })
      continue
    }
    if (!prevJunk && nextJunk) {
      if (row.team_nav_date && row.team_nav_date.localeCompare(prev.team_nav_date || "") > 0) {
        byKey.set(key, {
          ...prev,
          team_nav_date: row.team_nav_date,
          team_nav: row.team_nav || prev.team_nav,
          product_code: prev.product_code || row.product_code,
          updated_at: maxIsoTimestamp(row.updated_at, prev.updated_at),
          first_entry_date: minIsoDay(row.first_entry_date, prev.first_entry_date),
        })
      } else {
        byKey.set(key, {
          ...prev,
          updated_at: maxIsoTimestamp(row.updated_at, prev.updated_at),
          first_entry_date: minIsoDay(row.first_entry_date, prev.first_entry_date),
        })
      }
      continue
    }
    if (row.team_nav_date.localeCompare(prev.team_nav_date) > 0) {
      byKey.set(key, {
        ...row,
        updated_at: maxIsoTimestamp(row.updated_at, prev.updated_at),
        first_entry_date: minIsoDay(row.first_entry_date, prev.first_entry_date),
      })
    } else if (row.team_nav_date === prev.team_nav_date && row.product_code && !prev.product_code) {
      byKey.set(key, {
        ...row,
        updated_at: maxIsoTimestamp(row.updated_at, prev.updated_at),
        first_entry_date: minIsoDay(row.first_entry_date, prev.first_entry_date),
      })
    } else {
      byKey.set(key, {
        ...prev,
        updated_at: maxIsoTimestamp(row.updated_at, prev.updated_at),
        first_entry_date: minIsoDay(row.first_entry_date, prev.first_entry_date),
      })
    }
  }
  return Array.from(byKey.values())
}

function beianPreferScore(code: string): number {
  const c = code.trim().toUpperCase()
  if (!c) return -1000
  if (/^[ABC](?:19|20)\d{2}$/.test(c)) return -100
  if (/^S[A-Z0-9]{5,}$/.test(c)) return 40
  if (/^[A-Z]{2,}\d{2,}[A-Z]?$/.test(c)) return 20
  return 0
}

function dedupeResolvedByBeian(rows: ResolvedFund[]): ResolvedFund[] {
  const byBeian = new Map<string, ResolvedFund>()
  const noBeian: ResolvedFund[] = []
  for (const row of rows) {
    if (!row.beian_hao?.trim()) {
      noBeian.push(row)
      continue
    }
    const key = row.beian_hao.trim().toUpperCase()
    const prev = byBeian.get(key)
    if (!prev || row.team_nav_date.localeCompare(prev.team_nav_date) > 0) {
      byBeian.set(key, {
        ...row,
        ...mergeResolvedSearchMeta(row, prev),
        updated_at: maxIsoTimestamp(row.updated_at, prev?.updated_at),
        first_entry_date: minIsoDay(row.first_entry_date, prev?.first_entry_date),
      })
    } else {
      byBeian.set(key, {
        ...prev,
        ...mergeResolvedSearchMeta(prev, row),
        updated_at: maxIsoTimestamp(row.updated_at, prev.updated_at),
        first_entry_date: minIsoDay(row.first_entry_date, prev.first_entry_date),
      })
    }
  }

  // Collapse same display-name under different codes (e.g. C2026 vs SBDU00).
  const byName = new Map<string, ResolvedFund>()
  for (const row of byBeian.values()) {
    const nameKey = productNameDedupeKey(row.product_name)
    const prev = byName.get(nameKey)
    if (!prev) {
      byName.set(nameKey, row)
      continue
    }
    const prevScore = beianPreferScore(prev.beian_hao || "")
    const nextScore = beianPreferScore(row.beian_hao || "")
    const preferNext =
      nextScore > prevScore
      || (nextScore === prevScore && row.team_nav_date.localeCompare(prev.team_nav_date) > 0)
    const winner = preferNext ? row : prev
    byName.set(nameKey, {
      ...winner,
      ...mergeResolvedSearchMeta(row, prev),
      updated_at: maxIsoTimestamp(row.updated_at, prev.updated_at),
      first_entry_date: minIsoDay(row.first_entry_date, prev.first_entry_date),
    })
  }

  // Drop name-only rows when the same product already resolved with a 备案号
  // (older emails / subject parses often omit product_code).
  const codedNameKeys = new Set([...byName.keys()])
  const keptNoBeian = noBeian.filter((r) => !codedNameKeys.has(productNameDedupeKey(r.product_name)))
  return [...byName.values(), ...keptNoBeian]
}

async function loadIdentityTables(): Promise<{ tables: IdentityTables; indexes: IdentityIndexes }> {
  if (identityCache && Date.now() - identityCache.at < IDENTITY_CACHE_TTL_MS) {
    return { tables: identityCache.tables, indexes: identityCache.indexes }
  }
  const [bfl, t6, fofDetail, fofTrack, amac] = await Promise.all([
    query<BflRow>(
      `SELECT beian_hao, product_name, short_name, strategy_company
       FROM private_fund_info_bfl
       WHERE NULLIF(BTRIM(beian_hao), '') IS NOT NULL`,
    ),
    query<T6Row>(
      `SELECT register_number, fund_short_name,
              company_strategy_one, company_strategy_two, company_strategy_three,
              platform_strategy_one, platform_strategy_two, platform_strategy_three
       FROM type6_ops_team_full
       WHERE NULLIF(BTRIM(register_number), '') IS NOT NULL`,
    ),
    query<NamedFundRow>(
      `SELECT beian_hao, product_name FROM fof_underlying_detail
       WHERE NULLIF(BTRIM(product_name), '') IS NOT NULL`,
    ),
    query<NamedFundRow>(
      `SELECT beian_hao, product_name FROM investment_tracking_fof_underlying
       WHERE NULLIF(BTRIM(product_name), '') IS NOT NULL`,
    ),
    query<AmacRow>(
      `SELECT fund_no, fund_name FROM amac_private_funds
       WHERE NULLIF(BTRIM(fund_no), '') IS NOT NULL
         AND NULLIF(BTRIM(fund_name), '') IS NOT NULL`,
    ).catch(() => [] as AmacRow[]),
  ])
  const tables = { bfl, t6, fofDetail, fofTrack, amac }
  const indexes = buildIdentityIndexes(tables)
  identityCache = { tables, indexes, at: Date.now() }
  return { tables, indexes }
}

function resolveFund(
  row: RawEmailFund,
  indexes: IdentityIndexes,
  strategySource: "company" | "platform",
): ResolvedFund {
  const candidate = nameCandidate(row)
  const code = canonicalizeEmailProductCode(row.product_code?.trim() || "") || null
  const amac = bestAmacMatch(indexes, candidate, code)
  const fd = bestNamedMatch(indexes.fofDetailByNameBase, candidate)
  const track = bestNamedMatch(indexes.fofTrackByNameBase, candidate)
  const bfl = bestBflMatch(indexes, candidate, code)
  const t6 = bestT6Match(indexes, candidate, code)

  const autoBeian = (() => {
    if (amac?.fund_no) return amac.fund_no
    if (code && isPlausibleEmailProductCode(code) && codeMatchesShareClass(code, candidate)) {
      if (!amacCodeConflictsWithEmailName(code, candidate, indexes)) return code
    }
    const fromIdentity = bfl?.beian_hao ?? t6?.register_number ?? fd?.beian_hao ?? track?.beian_hao ?? null
    if (fromIdentity) return fromIdentity
    if (code && isPlausibleEmailProductCode(code) && !amacCodeConflictsWithEmailName(code, candidate, indexes)) {
      return code
    }
    return null
  })()

  const product_name = displayProductName(
    amacDisplayName(amac) ?? fd?.product_name ?? track?.product_name ?? bfl?.product_name,
    bfl?.short_name ?? t6?.fund_short_name,
    candidate,
  )

  const overrideBeian = teamDataBeianOverride(product_name) ?? teamDataBeianOverride(candidate)
  let managedBeian = resolveManagedProductBeian(product_name, autoBeian) ?? autoBeian
  // Email often stores the parent 备案号 (SJM483) while BFL identity is the
  // share-class code (JM483B). Keep the code that matches the display name.
  const identityBeian = amac?.fund_no ?? bfl?.beian_hao ?? t6?.register_number ?? fd?.beian_hao ?? track?.beian_hao ?? null
  if (
    identityBeian
    && product_name
    && (!managedBeian || !shareClassCodeGuard(managedBeian, product_name))
    && shareClassCodeGuard(identityBeian, product_name)
  ) {
    managedBeian = identityBeian
  }
  const beian_hao = tierParentBeian(
    (overrideBeian ?? managedBeian)?.trim() || null,
    /[ABC]类/u.test(product_name) ? product_name : candidate,
  )

  const fromT6 = strategiesFromRow(t6, strategySource)
  const fromBfl = strategiesFromRow(bfl, strategySource)
  const strategies = {
    l1: fromT6.l1 ?? fromBfl.l1,
    l2: fromT6.l2 ?? fromBfl.l2,
    l3: fromT6.l3 ?? fromBfl.l3,
  }

  return {
    id: beian_hao ?? dedupeKey(row),
    beian_hao,
    product_name,
    team_nav_date: row.team_nav_date,
    team_nav: row.team_nav,
    strategy_l1: strategies.l1,
    strategy_l2: strategies.l2,
    strategy_l3: strategies.l3,
    product_source: "邮箱同步",
    team_nav_via: row.team_nav_date.trim() ? "email" : "",
    updated_at: row.updated_at?.trim() || "",
    first_entry_date: isoDay(row.first_entry_date),
    search_aliases: collectSearchAliases(
      product_name,
      candidate,
      row.fund_name,
      amac?.fund_name,
      bfl?.product_name,
      bfl?.short_name,
      t6?.fund_short_name,
      fd?.product_name,
      track?.product_name,
    ),
    search_codes: collectSearchCodes(beian_hao, code, row.product_code),
  }
}

function mergeLatestTeamNav(
  emailDate: string,
  emailNav: string,
  manualRows: Array<{ nav_date: string; unit_nav: string }> | undefined,
): { team_nav_date: string; team_nav: string } {
  let bestDate = emailDate.trim()
  let bestNav = emailNav.trim()
  for (const row of manualRows ?? []) {
    if (!bestDate || row.nav_date.localeCompare(bestDate) > 0) {
      bestDate = row.nav_date
      bestNav = row.unit_nav
    } else if (row.nav_date === bestDate) {
      bestNav = row.unit_nav
    }
  }
  return { team_nav_date: bestDate, team_nav: bestNav }
}

/** S-prefix / alias variants of one 备案号, keeping the same A/B/C suffix. */
function beianCodeAliases(code: string): string[] {
  const u = code.trim().toUpperCase()
  if (!u) return []
  const seeds = new Set<string>([u])
  const remapped = remapManagedProductBeianCode(u)
  if (remapped) seeds.add(remapped.toUpperCase())
  for (const alt of alternateBeianCodesFor(u)) seeds.add(alt.toUpperCase())
  const out = new Set<string>()
  for (const seed of seeds) {
    out.add(seed)
    if (seed.startsWith("S") && seed.length > 5) out.add(seed.slice(1))
    if (!seed.startsWith("S")) out.add(`S${seed}`)
    else if (!seed.startsWith("SS")) out.add(`S${seed}`)
  }
  return [...out]
}

/**
 * Main filing behind a tiered share class. SGT288 + A类 is stored as GT288A, so
 * the A类 chart can carry the parent 单位净值. The anomaly check has to see that
 * parent feed or it treats the parent's own step as a local 复权 calculation.
 */
export function parentFilingCodes(code: string): string[] {
  const u = code.trim().toUpperCase()
  const match = u.match(/^(.+?)([ABC])$/u)
  if (!match) return []
  const letter = match[2] as ShareClassLetter
  const base = match[1]
  const candidates = base.startsWith("S") ? [base, base.slice(1)] : [base, `S${base}`]
  const parents = new Set<string>()
  for (const candidate of candidates) {
    if (!candidate || candidate === u) continue
    if (buildTieredBeianCode(candidate, letter) === u) parents.add(candidate)
  }
  return [...parents]
}

function anomalyRawCodes(code: string): string[] {
  return [...new Set([...beianCodeAliases(code), ...parentFilingCodes(code)])]
}

/**
 * Cause diagnosis may also read A/B share-class feeds. A parent 复权 that is
 * a constant scale of the A-class 单位 is that email's return (SVP162), not a
 * calculated spike. C类 stays out: pasting LQ415C onto SLQ415 must not look
 * like a source print.
 */
function anomalyDiagnosisCodes(code: string): string[] {
  const own = anomalyRawCodes(code)
  const family = expandBeiansWithShareClassFamily(own).filter((item) => {
    const upper = item.trim().toUpperCase()
    if (isCShareClassBeian(upper)) return false
    if (upper.endsWith("(C类)")) return false
    return true
  })
  return [...new Set([...own, ...family])]
}

function shareClassFromCode(code: string): string {
  const m = code.trim().toUpperCase().match(/[ABC]$/u)
  return m ? m[0] : ""
}

/**
 * A classed tip (A/B/C) belongs only to that class. An unclassed parent tip can
 * still back a classed row whose filing code was not tiered. The reverse is not
 * safe: 自然红启程2号 must not inherit 2号B类's newer 1.0000.
 */
export function shareClassNavTipFits(rowCls: string, tipCls: string): boolean {
  if (!tipCls) return true
  return tipCls === rowCls
}

type UnderlyingRef = { name: string; code: string | null }

function teamRowAliases(beian: string): Set<string> {
  if (!beian) return new Set()
  return new Set(
    expandBeiansWithShareClassFamily(beianCodeAliases(beian)).map((c) => c.toUpperCase()),
  )
}

function teamMatchesUnderlying(
  rowName: string,
  rowBeian: string,
  rowAliases: Set<string>,
  und: UnderlyingRef,
): boolean {
  const undCode = (und.code || "").trim().toUpperCase()
  const rowCls = shareClassFromFundName(rowName) || shareClassFromCode(rowBeian)
  const undCls = shareClassFromFundName(und.name) || shareClassFromCode(undCode)
  if (rowCls && undCls && rowCls !== undCls) return false
  if (undCode && rowAliases.has(undCode)) return true
  return fundNamesMatch(rowName, und.name)
}

async function loadFofUnderlyingRedeemRefs(): Promise<{
  catalog: UnderlyingRef[]
  held: UnderlyingRef[]
}> {
  const empty = { catalog: [] as UnderlyingRef[], held: [] as UnderlyingRef[] }
  try {
    const [catalog, latest, market] = await Promise.all([
      query<{ name: string; code: string | null }>(
        `SELECT f.product_name AS name, NULLIF(BTRIM(c.beian_hao), '') AS code
         FROM fof_underlying_summary f
         LEFT JOIN ops_fof_overview_list_cache c ON c.fof_underlying_id = f.id
         WHERE f.product_name <> '合计'`,
      ).catch(() => [] as Array<{ name: string; code: string | null }>),
      query<{ name: string; code: string | null }>(
        `SELECT underlying_name AS name, NULLIF(BTRIM(underlying_product_code), '') AS code
         FROM ops_email_valuation_fof_underlying_latest
         WHERE COALESCE(quantity, 0) > 0 OR COALESCE(market_value, 0) > 0`,
      ).catch(() => [] as Array<{ name: string; code: string | null }>),
      query<{ name: string; code: string | null }>(
        `SELECT underlying_name AS name, NULLIF(BTRIM(underlying_product_code), '') AS code
         FROM ops_email_valuation_underlying_market_latest
         WHERE COALESCE(quantity, 0) > 0 OR COALESCE(market_value, 0) > 0`,
      ).catch(() => [] as Array<{ name: string; code: string | null }>),
    ])
    return { catalog, held: [...latest, ...market] }
  } catch {
    return empty
  }
}

function isRedeemedFofUnderlying(
  rowName: string,
  rowBeian: string,
  catalog: UnderlyingRef[],
  held: UnderlyingRef[],
): boolean {
  const aliases = teamRowAliases(rowBeian)
  const onCatalog = catalog.some((und) => teamMatchesUnderlying(rowName, rowBeian, aliases, und))
  if (!onCatalog) return false
  return !held.some((und) => teamMatchesUnderlying(rowName, rowBeian, aliases, und))
}

/** Parent + S-prefix + A/B/C family used when overlaying latest 团队净值 onto a list row. */
function teamNavFamilyLookupCodes(beian: string): string[] {
  const u = beian.trim().toUpperCase()
  if (!u) return []
  return [...new Set([...beianCodeAliases(u), ...expandBeiansWithShareClassFamily([u])])]
}

function emailTipFitsRow(
  tip: { code: string; fund_name: string | null },
  row: ResolvedFund,
): boolean {
  const beian = row.beian_hao?.trim() || ""
  if (!beian) return false
  const aliases = new Set(beianCodeAliases(beian))
  if (!shareClassProductCodesMatch(tip.code, beian) && !aliases.has(tip.code.trim().toUpperCase())) {
    return false
  }
  const rowCls = shareClassFromFundName(row.product_name) || shareClassFromCode(beian)
  const tipCls = shareClassFromFundName(tip.fund_name || "") || shareClassFromCode(tip.code)
  return shareClassNavTipFits(rowCls, tipCls)
}

function pickLatestFittingTip<T extends { code: string; fund_name: string | null; team_nav_date: string }>(
  row: ResolvedFund,
  tips: T[],
): T | null {
  let best: T | null = null
  for (const tip of tips) {
    if (!emailTipFitsRow(tip, row)) continue
    if (!best || isoDay(tip.team_nav_date).localeCompare(isoDay(best.team_nav_date)) > 0) {
      best = tip
    }
  }
  return best
}

/**
 * Emails often store an A/B/C share-class code (ASX73A) while the list row keeps
 * the parent 备案号 (SASX73). Load the whole family, then attach the newest tip
 * that matches the row — not only S-prefix aliases of the parent code.
 */
async function overlayEmailNavByProductCode(rows: ResolvedFund[]): Promise<ResolvedFund[]> {
  const beians = [...new Set(
    rows.map((r) => r.beian_hao?.trim().toUpperCase()).filter(Boolean) as string[],
  )]
  if (beians.length === 0) return rows
  const lookupCodes = expandBeiansWithShareClassFamily(beians)
  const emailRows = await query<{
    code: string
    fund_name: string | null
    team_nav_date: string
    team_nav: string
    updated_at: string | null
  }>(
    `SELECT DISTINCT ON (product_code)
       UPPER(BTRIM(product_code)) AS code,
       fund_name,
       nav_date::text AS team_nav_date,
       nav::text AS team_nav,
       created_at::text AS updated_at
     FROM ops_email_nav_records
     WHERE product_code = ANY($1::text[])
       AND nav IS NOT NULL
       AND nav_date IS NOT NULL
     ORDER BY product_code, nav_date DESC, id DESC`,
    [lookupCodes],
  ).catch(() => [] as Array<{
    code: string
    fund_name: string | null
    team_nav_date: string
    team_nav: string
    updated_at: string | null
  }>)
  if (emailRows.length === 0) return rows
  return rows.map((row) => {
    if (!row.beian_hao?.trim()) return row
    const best = pickLatestFittingTip(row, emailRows)
    if (!best) return row
    const merged = mergeLatestTeamNav(row.team_nav_date, row.team_nav, [{
      nav_date: isoDay(best.team_nav_date),
      unit_nav: best.team_nav,
    }])
    const emailDate = isoDay(best.team_nav_date)
    const prevDate = isoDay(row.team_nav_date)
    const team_nav_via = !prevDate || (emailDate && emailDate >= prevDate)
      ? "email" as const
      : (row.team_nav_via ?? "")
    return {
      ...row,
      ...merged,
      team_nav_via,
      updated_at: maxIsoTimestamp(row.updated_at, best.updated_at),
    }
  })
}

async function overlayManualTeamNav(rows: ResolvedFund[]): Promise<ResolvedFund[]> {
  const beians = [...new Set(rows.map((r) => r.beian_hao?.trim()).filter(Boolean) as string[])]
  if (beians.length === 0) return rows
  const lookupCodes = expandBeiansWithShareClassFamily(beians)
  const [manualLatest, manualEditRows] = await Promise.all([
    query<{ beian_hao: string; nav_date: string; unit_nav: string }>(
      `SELECT DISTINCT ON (beian_hao)
         UPPER(BTRIM(beian_hao)) AS beian_hao,
         nav_date::text AS nav_date,
         unit_nav::text AS unit_nav
       FROM ops_team_nav_manual
       WHERE beian_hao = ANY($1::text[]) AND nav_type = 'pre_fee'
       ORDER BY beian_hao, nav_date DESC`,
      [lookupCodes],
    ).catch(() => [] as Array<{ beian_hao: string; nav_date: string; unit_nav: string }>),
    query<{ beian_hao: string; updated_at: string }>(
      `SELECT UPPER(BTRIM(beian_hao)) AS beian_hao, MAX(created_at)::text AS updated_at
       FROM ops_team_nav_manual
       WHERE beian_hao = ANY($1::text[])
       GROUP BY UPPER(BTRIM(beian_hao))`,
      [lookupCodes],
    ).catch(() => [] as Array<{ beian_hao: string; updated_at: string }>),
  ])
  if (manualLatest.length === 0 && manualEditRows.length === 0) return rows
  return rows.map((row) => {
    if (!row.beian_hao) return row
    const family = new Set(teamNavFamilyLookupCodes(row.beian_hao))
    const rowCls = shareClassFromFundName(row.product_name) || shareClassFromCode(row.beian_hao)
    const manual = manualLatest.filter((tip) => {
      const code = tip.beian_hao.trim().toUpperCase()
      if (!family.has(code) && !shareClassProductCodesMatch(code, row.beian_hao!)) return false
      const codeCls = shareClassFromCode(code)
      return shareClassNavTipFits(rowCls, codeCls)
    })
    const manualEdit = manualEditRows
      .filter((tip) => {
        const code = tip.beian_hao.trim().toUpperCase()
        return family.has(code) || shareClassProductCodesMatch(code, row.beian_hao!)
      })
      .reduce((best, tip) => maxIsoTimestamp(best, tip.updated_at), "")
    const updated_at = maxIsoTimestamp(row.updated_at, manualEdit)
    if (manual.length === 0) {
      return updated_at === row.updated_at ? row : { ...row, updated_at }
    }
    let manualDate = ""
    for (const tip of manual) {
      const day = isoDay(tip.nav_date)
      if (day > manualDate) manualDate = day
    }
    const prevDate = isoDay(row.team_nav_date)
    const manualWon = Boolean(manualDate) && (!prevDate || manualDate >= prevDate)
    const merged = mergeLatestTeamNav(row.team_nav_date, row.team_nav, manual)
    return {
      ...row,
      ...merged,
      updated_at,
      team_nav_via: manualWon ? "manual" : (row.team_nav_via ?? (isoDay(merged.team_nav_date) ? "email" : "")),
    }
  })
}

type DatedCodeTip = { code: string; date: string; via?: "email" | "manual" }

/** Newest tip whose 备案号 / share class fits this list row. */
function latestDatedTipForRow(row: ResolvedFund, tips: DatedCodeTip[]): DatedCodeTip | null {
  const beian = row.beian_hao?.trim() || ""
  if (!beian || tips.length === 0) return null
  const family = new Set(teamNavFamilyLookupCodes(beian))
  const rowCls = shareClassFromFundName(row.product_name) || shareClassFromCode(beian)
  let best: DatedCodeTip | null = null
  for (const tip of tips) {
    const code = tip.code.trim().toUpperCase()
    if (!family.has(code) && !shareClassProductCodesMatch(code, beian)) continue
    const codeCls = shareClassFromCode(code)
    if (!shareClassNavTipFits(rowCls, codeCls)) continue
    const date = isoDay(tip.date)
    if (!date || date <= "1970-01-01") continue
    if (!best || date > isoDay(best.date)) best = { ...tip, date }
  }
  return best
}

function valuationUpdateVia(source: string, crawlAccount: string): "email" | "manual" {
  if (source.trim() === "manual_upload" || crawlAccount.trim() === "team_manual_upload") return "manual"
  return "email"
}

/**
 * 更新方式 is the pipeline that wrote the newest data point:
 * email NAV / 估值表 → 邮箱抓取, manual NAV / 估值表 upload → 手动更新,
 * fof99 FundMultiPrice → fof99. Same-day ties prefer a manual upload, then email.
 */
async function overlayLatestUpdateMethod(rows: ResolvedFund[]): Promise<ResolvedFund[]> {
  const beians = [...new Set(rows.map((r) => r.beian_hao?.trim()).filter(Boolean) as string[])]
  if (beians.length === 0) {
    return rows.map((row) => ({
      ...row,
      product_source: row.team_nav_date.trim()
        ? TEAM_DATA_UPDATE_METHOD.email
        : (row.product_source === "手动添加" ? TEAM_DATA_UPDATE_METHOD.manual : TEAM_DATA_UPDATE_METHOD.email),
    }))
  }
  const lookupCodes = expandBeiansWithShareClassFamily(beians)
  const officialCodes = [...new Set(beians.flatMap((code) => beianCodeAliases(code)))]
  const [fofRows, valuationRows, officialByCode, valuationNavByCode] = await Promise.all([
    query<{ code: string; price_date: string }>(
      `SELECT DISTINCT ON (code)
         code,
         price_date
       FROM (
         SELECT UPPER(BTRIM(reg_code)) AS code, price_date::text AS price_date
         FROM fof99_nav_fetch_log
         WHERE status = 'ok'
           AND price_date > DATE '1970-01-01'
           AND UPPER(BTRIM(reg_code)) = ANY($1::text[])
       ) l
       ORDER BY code, price_date DESC`,
      [lookupCodes],
    ).catch(() => [] as Array<{ code: string; price_date: string }>),
    query<{ code: string; valuation_date: string; source: string; crawl_email_account: string }>(
      `SELECT DISTINCT ON (code)
         code,
         valuation_date,
         source,
         crawl_email_account
       FROM (
         SELECT
           UPPER(BTRIM(product_code)) AS code,
           valuation_date::text AS valuation_date,
           COALESCE(source, '') AS source,
           COALESCE(crawl_email_account, '') AS crawl_email_account,
           id
         FROM ops_email_valuation_records
         WHERE product_code = ANY($1::text[])
           AND valuation_date IS NOT NULL
       ) v
       ORDER BY code, valuation_date DESC, id DESC`,
      [lookupCodes],
    ).catch(() => [] as Array<{ code: string; valuation_date: string; source: string; crawl_email_account: string }>),
    loadOfficialPlatformNavTips(officialCodes),
    loadValuationPlatformNavTips(lookupCodes),
  ])

  const fofTips: DatedCodeTip[] = fofRows.map((row) => ({ code: row.code, date: row.price_date }))
  const valuationTips: DatedCodeTip[] = valuationRows.map((row) => ({
    code: row.code,
    date: row.valuation_date,
    via: valuationUpdateVia(row.source, row.crawl_email_account),
  }))

  return rows.map((row) => {
    const cands: Array<{ date: string; method: string; rank: number }> = []
    const teamDate = isoDay(row.team_nav_date)
    if (teamDate && teamDate > "1970-01-01" && (row.team_nav_via === "manual" || row.team_nav_via === "email")) {
      const manual = row.team_nav_via === "manual"
      cands.push({
        date: teamDate,
        method: manual ? TEAM_DATA_UPDATE_METHOD.manual : TEAM_DATA_UPDATE_METHOD.email,
        rank: manual ? 30 : 20,
      })
    }
    const fof = latestDatedTipForRow(row, fofTips)
    if (fof) cands.push({ date: fof.date, method: TEAM_DATA_UPDATE_METHOD.fof99, rank: 10 })
    const valuation = latestDatedTipForRow(row, valuationTips)
    if (valuation) {
      const manual = valuation.via === "manual"
      cands.push({
        date: valuation.date,
        method: manual ? TEAM_DATA_UPDATE_METHOD.manual : TEAM_DATA_UPDATE_METHOD.email,
        rank: manual ? 30 : 20,
      })
    }
    let best: { date: string; method: string; rank: number } | null = null
    for (const cand of cands) {
      if (!best || cand.date > best.date || (cand.date === best.date && cand.rank > best.rank)) best = cand
    }
    const beian = row.beian_hao?.trim() || ""
    const official = officialTipForRow(beian, officialByCode)
    const valuationNav = valuationTipForRow(beian, row.product_name, valuationNavByCode)
    const plat = mergeOfficialWithValuationNav(official, valuationNav)
    const platformDate = isoDay(plat?.price_date)
    const fromValuation = Boolean(
      valuationNav?.price_date
      && platformDate
      && platformDate === isoDay(valuationNav.price_date)
      && (!official?.price_date || isoDay(valuationNav.price_date) > isoDay(official.price_date))
    )
    let method = best?.method ?? ""
    if (platformDate && platformDate > "1970-01-01" && (!best || platformDate > best.date)) {
      if (fof && fof.date === platformDate) method = TEAM_DATA_UPDATE_METHOD.fof99
      else if (fromValuation) {
        method = valuation?.via === "manual" ? TEAM_DATA_UPDATE_METHOD.manual : TEAM_DATA_UPDATE_METHOD.email
      }
    }
    // Every list row is one of the three update methods. A newer grouped 平台净值
    // date is not a fourth channel. With no email, manual, or fof99 point, a
    // hand-added product is 手动更新 and every other row is 邮箱抓取.
    if (!method) {
      method = row.product_source === "手动添加"
        ? TEAM_DATA_UPDATE_METHOD.manual
        : TEAM_DATA_UPDATE_METHOD.email
    }
    return { ...row, product_source: method }
  })
}

/**
 * Attach the earliest ingest date (email / valuation / manual NAV upload / fof99 / 手动添加).
 * NAV dates inside a file never move this — a 手动上传 uses MIN(created_at), the day the file was stored.
 */
async function overlayFirstEntryDate(rows: ResolvedFund[]): Promise<ResolvedFund[]> {
  const beians = [...new Set(rows.map((r) => r.beian_hao?.trim()).filter(Boolean) as string[])]
  if (beians.length === 0) {
    return rows.map((row) => ({ ...row, first_entry_date: isoDay(row.first_entry_date) }))
  }
  const lookupCodes = expandBeiansWithShareClassFamily(beians)
  const [emailFirst, valFirst, manualNavFirst, manualFirst, fofFirst] = await Promise.all([
    query<{ code: string; first_seen_at: string }>(
      `SELECT UPPER(BTRIM(product_code)) AS code,
              MIN((created_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS first_seen_at
       FROM ops_email_nav_records
       WHERE product_code = ANY($1::text[])
       GROUP BY UPPER(BTRIM(product_code))`,
      [lookupCodes],
    ).catch(() => [] as Array<{ code: string; first_seen_at: string }>),
    query<{ code: string; first_seen_at: string }>(
      `SELECT UPPER(BTRIM(product_code)) AS code,
              MIN((created_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS first_seen_at
       FROM ops_email_valuation_records
       WHERE product_code = ANY($1::text[])
       GROUP BY UPPER(BTRIM(product_code))`,
      [lookupCodes],
    ).catch(() => [] as Array<{ code: string; first_seen_at: string }>),
    query<{ code: string; first_seen_at: string }>(
      `SELECT UPPER(BTRIM(beian_hao)) AS code,
              MIN((created_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS first_seen_at
       FROM ops_team_nav_manual
       WHERE beian_hao = ANY($1::text[])
       GROUP BY UPPER(BTRIM(beian_hao))`,
      [lookupCodes],
    ).catch(() => [] as Array<{ code: string; first_seen_at: string }>),
    query<{ beian_hao: string; first_seen_at: string }>(
      `SELECT UPPER(BTRIM(beian_hao)) AS beian_hao,
              (created_at AT TIME ZONE 'Asia/Shanghai')::date::text AS first_seen_at
       FROM ops_team_data_products
       WHERE beian_hao = ANY($1::text[])`,
      [lookupCodes],
    ).catch(() => [] as Array<{ beian_hao: string; first_seen_at: string }>),
    query<{ code: string; first_seen_at: string }>(
      `SELECT UPPER(BTRIM(reg_code)) AS code,
              MIN((fetched_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS first_seen_at
       FROM fof99_nav_fetch_log
       WHERE status = 'ok'
         AND price_date > DATE '1970-01-01'
         AND reg_code = ANY($1::text[])
       GROUP BY UPPER(BTRIM(reg_code))`,
      [lookupCodes],
    ).catch(() => [] as Array<{ code: string; first_seen_at: string }>),
  ])

  const byCode = new Map<string, string>()
  const take = (code: string, date: string) => {
    const key = code.trim().toUpperCase()
    const day = isoDay(date)
    if (!key || !day) return
    byCode.set(key, minIsoDay(byCode.get(key), day))
  }
  for (const row of emailFirst) take(row.code, row.first_seen_at)
  for (const row of valFirst) take(row.code, row.first_seen_at)
  for (const row of manualNavFirst) take(row.code, row.first_seen_at)
  for (const row of manualFirst) take(row.beian_hao, row.first_seen_at)
  for (const row of fofFirst) take(row.code, row.first_seen_at)

  return rows.map((row) => {
    let first = isoDay(row.first_entry_date)
    const beian = row.beian_hao?.trim()
    if (beian) {
      const rowCls = shareClassFromFundName(row.product_name) || shareClassFromCode(beian)
      for (const code of teamNavFamilyLookupCodes(beian)) {
        const codeCls = shareClassFromCode(code)
        if (!shareClassNavTipFits(rowCls, codeCls)) continue
        first = minIsoDay(first, byCode.get(code))
      }
    }
    return first === row.first_entry_date ? row : { ...row, first_entry_date: first }
  })
}

/**
 * 更新方式 手动更新: 首次入表 is the day the file was uploaded
 * (manual NAV, manual 估值表, or the hand-added product row).
 * An older email / fof99 write, and the fund's 备案日, do not count.
 */
async function preferManualUploadEntryDate(rows: ResolvedFund[]): Promise<ResolvedFund[]> {
  const manualRows = rows.filter((row) => row.product_source === TEAM_DATA_UPDATE_METHOD.manual && row.beian_hao?.trim())
  if (manualRows.length === 0) return rows
  const lookupCodes = expandBeiansWithShareClassFamily(manualRows.map((row) => row.beian_hao!.trim()))
  const [navRows, valuationRows, addedRows] = await Promise.all([
    query<{ code: string; first_seen_at: string }>(
      `SELECT UPPER(BTRIM(beian_hao)) AS code,
              MIN((created_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS first_seen_at
       FROM ops_team_nav_manual
       WHERE beian_hao = ANY($1::text[])
       GROUP BY UPPER(BTRIM(beian_hao))`,
      [lookupCodes],
    ).catch(() => [] as Array<{ code: string; first_seen_at: string }>),
    query<{ code: string; first_seen_at: string }>(
      `SELECT UPPER(BTRIM(product_code)) AS code,
              MIN((created_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS first_seen_at
       FROM ops_email_valuation_records
       WHERE product_code = ANY($1::text[])
         AND (COALESCE(source, '') = 'manual_upload' OR COALESCE(crawl_email_account, '') = 'team_manual_upload')
       GROUP BY UPPER(BTRIM(product_code))`,
      [lookupCodes],
    ).catch(() => [] as Array<{ code: string; first_seen_at: string }>),
    query<{ code: string; first_seen_at: string }>(
      `SELECT UPPER(BTRIM(beian_hao)) AS code,
              (created_at AT TIME ZONE 'Asia/Shanghai')::date::text AS first_seen_at
       FROM ops_team_data_products
       WHERE beian_hao = ANY($1::text[])`,
      [lookupCodes],
    ).catch(() => [] as Array<{ code: string; first_seen_at: string }>),
  ])
  const byCode = new Map<string, string>()
  const take = (code: string, date: string) => {
    const key = code.trim().toUpperCase()
    const day = isoDay(date)
    if (!key || !day) return
    byCode.set(key, minIsoDay(byCode.get(key), day))
  }
  for (const row of navRows) take(row.code, row.first_seen_at)
  for (const row of valuationRows) take(row.code, row.first_seen_at)
  for (const row of addedRows) take(row.code, row.first_seen_at)

  return rows.map((row) => {
    if (row.product_source !== TEAM_DATA_UPDATE_METHOD.manual) return row
    const beian = row.beian_hao?.trim()
    if (!beian) return row
    let uploaded = ""
    const rowCls = shareClassFromFundName(row.product_name) || shareClassFromCode(beian)
    for (const code of teamNavFamilyLookupCodes(beian)) {
      const codeCls = shareClassFromCode(code)
      if (!shareClassNavTipFits(rowCls, codeCls)) continue
      uploaded = minIsoDay(uploaded, byCode.get(code))
    }
    return uploaded ? { ...row, first_entry_date: uploaded } : row
  })
}

type PlatformNavTip = { nav: string; price_date: string; code?: string }

/** Same threshold as fund-detail: only lead 平台净值 with FOF 估值表 市价 when official NAV lags. */
const PLATFORM_VALUATION_LEAD_MIN_DAYS = 5

function isoDay(raw: string | null | undefined): string {
  return (raw ?? "").trim().slice(0, 10)
}

function platformNavDaysBetween(later: string, earlier: string): number {
  const a = Date.parse(`${isoDay(later)}T00:00:00Z`)
  const b = Date.parse(`${isoDay(earlier)}T00:00:00Z`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.round((a - b) / 86_400_000)
}

function shanghaiToday(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" })
}

function teamNavLagDays(navDate: string, today: string): number | null {
  const day = isoDay(navDate)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  return platformNavDaysBetween(today, day)
}

function matchesNavLagFilter(navDate: string, filter: TeamDataNavLagFilter, today: string): boolean {
  if (filter === "all") return true
  const lag = teamNavLagDays(navDate, today)
  if (filter === "behind_2w") return lag == null || lag > TEAM_NAV_LAG_DAYS
  return lag != null && lag <= TEAM_NAV_LAG_DAYS
}

type DetailNavCacheIdentity = {
  code: string
  cache_key: string
  product_name: string
}

type DetailNavGapCacheRow = DetailNavCacheIdentity & {
  dates: string[]
}

function asDateList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((d) => String(d ?? ""))
}

function detailCacheFitsRowByCode(
  cache: DetailNavCacheIdentity,
  row: { beian_hao: string | null },
): boolean {
  const aliases = new Set(beianCodeAliases(row.beian_hao ?? "").map((c) => c.toUpperCase()))
  const code = cache.code.trim().toUpperCase()
  const key = cache.cache_key.trim().toUpperCase()
  return (!!code && aliases.has(code)) || (!!key && aliases.has(key))
}

function detailCacheFitsRow(
  cache: DetailNavCacheIdentity,
  row: { beian_hao: string | null; product_name: string },
): boolean {
  if (detailCacheFitsRowByCode(cache, row)) return true
  const name = cache.product_name.trim()
  if (!name || !fundNamesMatch(name, row.product_name)) return false
  // fundNamesMatch strips A/B/C类, so 青钱基石1号 would otherwise flag 1号B类.
  return shareClassFromFundName(name) === shareClassFromFundName(row.product_name)
}

/**
 * Code and name lookups stay separate so each one can use an index.
 * OR-ing product_name into the code predicate made Postgres scan the whole
 * cache and expand every NAV series.
 */
async function queryDetailNavCache<T extends { cache_key: string }>(
  codes: string[],
  names: string[],
  selectList: string,
): Promise<T[]> {
  if (codes.length === 0 && names.length === 0) return []
  const codeSql = `
    SELECT ${selectList}
    FROM ops_private_fund_detail_nav_cache c
    WHERE jsonb_typeof(c.nav_series) = 'array'
      AND (c.cache_key = ANY($1::text[]) OR c.beian_hao = ANY($1::text[]))`
  const nameSql = `
    SELECT ${selectList}
    FROM ops_private_fund_detail_nav_cache c
    WHERE jsonb_typeof(c.nav_series) = 'array'
      AND c.product_name = ANY($1::text[])`
  const [byCode, byName] = await Promise.all([
    codes.length
      ? query<T>(codeSql, [codes]).catch(() => [] as T[])
      : Promise.resolve([] as T[]),
    names.length
      ? query<T>(nameSql, [names]).catch(() => [] as T[])
      : Promise.resolve([] as T[]),
  ])
  const seen = new Set<string>()
  const out: T[] = []
  for (const row of [...byCode, ...byName]) {
    const key = String(row.cache_key ?? "").trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(row)
  }
  return out
}

const DETAIL_NAV_CACHE_SELECT_HEAD = `
  UPPER(BTRIM(COALESCE(NULLIF(beian_hao, ''), cache_key))) AS code,
  cache_key,
  product_name`

async function loadDetailNavGapCacheRows(codes: string[], names: string[]): Promise<DetailNavGapCacheRow[]> {
  const rows = await queryDetailNavCache<{
    code: string
    cache_key: string
    product_name: string
    dates: unknown
  }>(
    codes,
    names,
    `${DETAIL_NAV_CACHE_SELECT_HEAD},
       (
         SELECT COALESCE(array_agg(DISTINCT LEFT(elem->>'price_date', 10)), ARRAY[]::text[])
         FROM jsonb_array_elements(c.nav_series) AS elem
         WHERE (elem->>'price_date') ~ '^\\d{4}-\\d{2}-\\d{2}'
       ) AS dates`,
  )
  return rows.map((row) => ({
    code: row.code,
    cache_key: row.cache_key,
    product_name: row.product_name,
    dates: asDateList(row.dates),
  }))
}

type FundPageNavTip = DetailNavCacheIdentity & {
  nav_date: string
}

/** Last China trading day among candidate dates — same rule as the fund page header. */
function latestTradingNavDate(dates: Array<string | null | undefined>): string {
  let best = ""
  for (const raw of dates) {
    const day = isoDay(raw)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !isChinaTradingDay(day)) continue
    if (day > best) best = day
  }
  return best
}

/**
 * Tip dates from the detail NAV cache. That series is what the fund page draws,
 * and opening the page rewrites it via persistDetailNavSeries.
 */
async function loadFundPageNavTips(codes: string[], names: string[]): Promise<FundPageNavTip[]> {
  if (codes.length === 0 && names.length === 0) return []
  const rows = await query<{
    code: string
    cache_key: string
    product_name: string
    tip_nav_date: string | null
  }>(
    `SELECT
       UPPER(BTRIM(COALESCE(NULLIF(c.beian_hao, ''), c.cache_key))) AS code,
       c.cache_key,
       c.product_name,
       c.tip_nav_date::text AS tip_nav_date
     FROM ops_private_fund_detail_nav_cache c
     WHERE (cardinality($1::text[]) > 0 AND (
              c.cache_key = ANY($1::text[])
              OR UPPER(BTRIM(c.beian_hao)) = ANY($1::text[])
            ))
        OR (cardinality($2::text[]) > 0 AND c.product_name = ANY($2::text[]))`,
    [codes, names],
  ).catch(() => [] as Array<{
    code: string
    cache_key: string
    product_name: string
    tip_nav_date: string | null
  }>)

  const weekendKeys = rows
    .filter((row) => !latestTradingNavDate([row.tip_nav_date]))
    .map((row) => row.cache_key)
  const tailByKey = new Map<string, string[]>()
  if (weekendKeys.length > 0) {
    const tails = await query<{ cache_key: string; tail_dates: string[] | null }>(
      `SELECT
         c.cache_key,
         (
           SELECT COALESCE(array_agg(d ORDER BY d DESC), ARRAY[]::text[])
           FROM (
             SELECT LEFT(elem->>'price_date', 10) AS d
             FROM jsonb_array_elements(
               CASE WHEN jsonb_typeof(c.nav_series) = 'array' THEN c.nav_series ELSE '[]'::jsonb END
             ) AS elem
             WHERE (elem->>'price_date') ~ '^\\d{4}-\\d{2}-\\d{2}'
             ORDER BY 1 DESC
             LIMIT 20
           ) tail
         ) AS tail_dates
       FROM ops_private_fund_detail_nav_cache c
       WHERE c.cache_key = ANY($1::text[])`,
      [weekendKeys],
    ).catch(() => [] as Array<{ cache_key: string; tail_dates: string[] | null }>)
    for (const row of tails) tailByKey.set(row.cache_key, row.tail_dates ?? [])
  }

  const out: FundPageNavTip[] = []
  for (const row of rows) {
    const nav_date = latestTradingNavDate([
      row.tip_nav_date,
      ...(tailByKey.get(row.cache_key) ?? []),
    ])
    if (!nav_date) continue
    out.push({
      code: row.code,
      cache_key: row.cache_key,
      product_name: row.product_name,
      nav_date,
    })
  }
  return out
}

type ProductPageNavTip = DetailNavCacheIdentity & {
  nav_date: string
  unit_nav: string
}

function positiveNavText(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim()
  if (!text) return null
  const n = parseFloat(text)
  if (!Number.isFinite(n) || n <= 0) return null
  return text
}

function parseSeriesTail(value: unknown): Array<{ d: string; n: string }> {
  if (!Array.isArray(value)) return []
  const out: Array<{ d: string; n: string }> = []
  for (const item of value) {
    if (!item || typeof item !== "object") continue
    const rec = item as { d?: unknown; n?: unknown }
    const d = isoDay(String(rec.d ?? ""))
    const n = String(rec.n ?? "").trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !n) continue
    out.push({ d, n })
  }
  return out
}

function tradingTipFromTail(points: Array<{ d: string; n: string }>): { nav_date: string; unit_nav: string } | null {
  let bestDate = ""
  let bestNav = ""
  for (const point of points) {
    if (!isChinaTradingDay(point.d)) continue
    const unit = positiveNavText(point.n)
    if (!unit) continue
    if (point.d > bestDate) {
      bestDate = point.d
      bestNav = unit
    }
  }
  if (!bestDate) return null
  return { nav_date: bestDate, unit_nav: bestNav }
}

/**
 * Product-page header NAV: last trading-day point of the detail series
 * (单位净值 / 单位净值（date）). Same cache the product page opens from.
 */
async function loadProductPageNavTips(codes: string[], names: string[]): Promise<ProductPageNavTip[]> {
  if (codes.length === 0 && names.length === 0) return []
  const rows = await queryDetailNavCache<{
    code: string
    cache_key: string
    product_name: string
    tip_nav_date: string | null
    tip_unit_nav: string | null
  }>(
    codes,
    names,
    `${DETAIL_NAV_CACHE_SELECT_HEAD},
     tip_nav_date::text AS tip_nav_date,
     tip_unit_nav::text AS tip_unit_nav`,
  )
  const pending: typeof rows = []
  const out: ProductPageNavTip[] = []
  for (const row of rows) {
    const nav_date = latestTradingNavDate([row.tip_nav_date])
    const unit_nav = positiveNavText(row.tip_unit_nav)
    if (nav_date && unit_nav) {
      out.push({
        code: row.code,
        cache_key: row.cache_key,
        product_name: row.product_name,
        nav_date,
        unit_nav,
      })
    } else {
      pending.push(row)
    }
  }
  if (pending.length === 0) return out

  const tails = await query<{ cache_key: string; tail: unknown }>(
    `SELECT
       c.cache_key,
       (
         SELECT COALESCE(jsonb_agg(jsonb_build_object('d', d, 'n', n) ORDER BY d DESC), '[]'::jsonb)
         FROM (
           SELECT LEFT(elem->>'price_date', 10) AS d, elem->>'nav' AS n
           FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(c.nav_series) = 'array' THEN c.nav_series ELSE '[]'::jsonb END
           ) AS elem
           WHERE (elem->>'price_date') ~ '^\\d{4}-\\d{2}-\\d{2}'
           ORDER BY 1 DESC
           LIMIT 20
         ) tail
       ) AS tail
     FROM ops_private_fund_detail_nav_cache c
     WHERE c.cache_key = ANY($1::text[])`,
    [pending.map((row) => row.cache_key)],
  ).catch(() => [] as Array<{ cache_key: string; tail: unknown }>)
  const tailByKey = new Map(tails.map((row) => [row.cache_key, parseSeriesTail(row.tail)]))
  for (const row of pending) {
    const hit = tradingTipFromTail(tailByKey.get(row.cache_key) ?? [])
    if (!hit) continue
    out.push({
      code: row.code,
      cache_key: row.cache_key,
      product_name: row.product_name,
      nav_date: hit.nav_date,
      unit_nav: hit.unit_nav,
    })
  }
  return out
}

function productPageNavForRow(
  row: { beian_hao: string | null; product_name: string },
  tips: ProductPageNavTip[],
): ProductPageNavTip | null {
  const codeMatches = tips.filter((tip) => detailCacheFitsRowByCode(tip, row))
  const matches = codeMatches.length > 0
    ? codeMatches
    : tips.filter((tip) => detailCacheFitsRow(tip, row))
  if (matches.length === 0) return null
  const exact = (row.beian_hao ?? "").trim().toUpperCase()
  const exactHit = exact
    ? matches.find((tip) => tip.cache_key.trim().toUpperCase() === exact)
    : undefined
  if (exactHit) return exactHit
  return matches.reduce((best, tip) => (tip.nav_date > best.nav_date ? tip : best))
}

/** Later of team and platform. Used when the product page has not cached a series yet. */
function productPageNavFromSources(
  row: Pick<TeamDataListRow, "team_nav" | "team_nav_date" | "platform_nav" | "platform_nav_date">,
): { unit_nav: string | null; nav_date: string | null } {
  const teamDay = isoDay(row.team_nav_date)
  const platDay = isoDay(row.platform_nav_date)
  const teamDate = /^\d{4}-\d{2}-\d{2}$/.test(teamDay) ? teamDay : ""
  const platDate = /^\d{4}-\d{2}-\d{2}$/.test(platDay) ? platDay : ""
  const teamNav = positiveNavText(row.team_nav)
  const platNav = positiveNavText(row.platform_nav)

  if (teamDate && teamNav && (!platDate || teamDate > platDate)) {
    return { unit_nav: teamNav, nav_date: teamDate }
  }
  if (platDate && platNav && (!teamDate || platDate > teamDate)) {
    return { unit_nav: platNav, nav_date: platDate }
  }
  if (teamDate && platDate && teamDate === platDate) {
    return { unit_nav: teamNav ?? platNav, nav_date: teamDate }
  }
  if (platNav) return { unit_nav: platNav, nav_date: platDate || null }
  if (teamNav) return { unit_nav: teamNav, nav_date: teamDate || null }
  const nav_date = teamDate >= platDate ? teamDate : platDate
  return { unit_nav: null, nav_date: nav_date || null }
}

/** Fill 单位净值 / 净值日期 with the number the product page header shows. */
export async function attachProductPageNav(rows: TeamDataListRow[]): Promise<TeamDataListRow[]> {
  if (rows.length === 0) return rows
  const codes = [...new Set(rows.flatMap((row) => beianCodeAliases(row.beian_hao ?? "")).filter(Boolean))]
  const names = [...new Set(rows.map((row) => row.product_name.trim()).filter(Boolean))]
  const tips = await loadProductPageNavTips(codes, names)
  return rows.map((row) => {
    const cached = productPageNavForRow(row, tips)
    const fallback = productPageNavFromSources(row)
    // A stale detail cache is rebuilt on the product page when platform or team
    // NAV is newer. Keep the cache only when its tip is at least that new —
    // on the same day the cache unit is the header number.
    if (cached && (!fallback.nav_date || cached.nav_date >= fallback.nav_date)) {
      return { ...row, unit_nav: cached.unit_nav, nav_date: cached.nav_date }
    }
    return { ...row, unit_nav: fallback.unit_nav, nav_date: fallback.nav_date }
  })
}

function fundPageNavDateForRow(row: ResolvedFund, tips: FundPageNavTip[]): string {
  const codeMatches = tips.filter((tip) => detailCacheFitsRowByCode(tip, row))
  const matches = codeMatches.length > 0
    ? codeMatches
    : tips.filter((tip) => detailCacheFitsRow(tip, row))
  if (matches.length === 0) return ""
  const exact = (row.beian_hao ?? "").trim().toUpperCase()
  const exactHit = exact
    ? matches.find((tip) => tip.cache_key.trim().toUpperCase() === exact)
    : undefined
  if (exactHit?.nav_date) return exactHit.nav_date
  return matches.reduce((best, tip) => (tip.nav_date > best ? tip.nav_date : best), "")
}

/**
 * 团队净值日期 = the latest NAV date on the fund page (单位净值（date）).
 * That date is the last trading day of the detail NAV series, rewritten when the page is opened.
 */
async function overlayFundPageLatestNavDate(rows: ResolvedFund[]): Promise<ResolvedFund[]> {
  if (rows.length === 0) return rows
  const codes = [...new Set(rows.flatMap((row) => beianCodeAliases(row.beian_hao ?? "")).filter(Boolean))]
  const names = [...new Set(rows.map((row) => row.product_name.trim()).filter(Boolean))]
  const tips = await loadFundPageNavTips(codes, names)
  if (tips.length === 0) return rows
  return rows.map((row) => {
    const navDate = fundPageNavDateForRow(row, tips)
    if (!navDate || navDate === row.team_nav_date) return row
    return { ...row, team_nav_date: navDate }
  })
}

type ShareClassUnitPoint = { price_date: string; nav: number }

/** Family codes for A/B/C rows whose 缺失 chart can inherit a parent or sibling. */
function shareClassGapFamilyCodes(beians: Array<string | null | undefined>): string[] {
  const out = new Set<string>()
  for (const raw of beians) {
    const code = (raw ?? "").trim().toUpperCase()
    if (!/[ABC]$/u.test(code)) continue
    for (const family of shareClassFamilyBeianCodes(code)) out.add(family)
  }
  return [...out]
}

/**
 * Unit NAV for a share-class family. 火富牛 wins on the same day; Type6 / 分组净值
 * next; email last. Parent email fills A/B/C May–Sep holes (BCA56A←SBCA56);
 * Type6 fills VM590A←SVM590. Equality on beian_hao keeps the index.
 */
async function loadShareClassFamilyUnitPoints(codes: string[]): Promise<Map<string, ShareClassUnitPoint[]>> {
  const out = new Map<string, ShareClassUnitPoint[]>()
  if (codes.length === 0) return out
  const rows = await query<{ code: string; price_date: string; nav: string; rank: number }>(
    `SELECT UPPER(BTRIM(code)) AS code, price_date::text AS price_date, nav, rank
     FROM (
       SELECT beian_hao AS code, price_date, nav::text AS nav, 0 AS rank
       FROM private_fund_nav
       WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE AND nav IS NOT NULL
       UNION ALL
       SELECT beian_hao, price_date, nav::text, 1
       FROM private_fund_nav_group_type6
       WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE AND nav IS NOT NULL
       UNION ALL
       SELECT beian_hao, price_date, nav::text, 1
       FROM private_fund_nav_group
       WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE AND nav IS NOT NULL
       UNION ALL
       SELECT product_code, nav_date, nav::text, 2
       FROM ops_email_nav_records
       WHERE product_code = ANY($1::text[]) AND nav_date <= CURRENT_DATE AND nav IS NOT NULL
     ) t`,
    [codes],
  ).catch(() => [] as Array<{ code: string; price_date: string; nav: string; rank: number }>)
  const byCode = new Map<string, Map<string, { nav: number; rank: number }>>()
  for (const row of rows) {
    const code = row.code?.trim().toUpperCase()
    const date = isoDay(row.price_date)
    const nav = Number(row.nav)
    if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !(nav > 0)) continue
    let byDate = byCode.get(code)
    if (!byDate) {
      byDate = new Map()
      byCode.set(code, byDate)
    }
    const prev = byDate.get(date)
    if (!prev || row.rank < prev.rank) byDate.set(date, { nav, rank: row.rank })
  }
  for (const [code, byDate] of byCode) {
    out.set(code, [...byDate.entries()].map(([price_date, item]) => ({ price_date, nav: item.nav })))
  }
  return out
}

function unitPointsForCodes(
  pointsByCode: Map<string, ShareClassUnitPoint[]>,
  codes: string[],
): ShareClassUnitPoint[] {
  const byDate = new Map<string, number>()
  for (const code of codes) {
    for (const point of pointsByCode.get(code.trim().toUpperCase()) ?? []) {
      if (!byDate.has(point.price_date)) byDate.set(point.price_date, point.nav)
    }
  }
  return [...byDate.entries()].map(([price_date, nav]) => ({ price_date, nav }))
}

/**
 * Add parent / A·B dates to a share-class 缺失 chart when overlapping 单位净值
 * agrees. Same rule as the product page, so a class file that only has the
 * inception stub does not stay 缺失 while the parent is daily.
 */
function gapDatesWithShareClassFamily(
  beian: string | null | undefined,
  dates: Iterable<string>,
  pointsByCode: Map<string, ShareClassUnitPoint[]>,
): string[] {
  const self = (beian ?? "").trim().toUpperCase()
  if (!/[ABC]$/u.test(self) || pointsByCode.size === 0) return [...dates]
  const ownCodes = new Set(beianCodeAliases(self).map((code) => code.toUpperCase()))
  const ownPoints = unitPointsForCodes(pointsByCode, [...ownCodes])
  const donors = shareClassFamilyBeianCodes(self)
    .filter((code) => !ownCodes.has(code))
    .map((code) => ({ code, points: pointsByCode.get(code) ?? [] }))
    .filter((donor) => donor.points.length > 0)
  return gapDatesFilledFromShareClassFamily(self, dates, ownPoints, donors)
}

async function loadFallbackNavDatesByCode(codes: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  if (codes.length === 0) return out
  const rows = await query<{ code: string; price_date: string }>(
    `SELECT DISTINCT UPPER(BTRIM(code)) AS code, price_date::text AS price_date
     FROM (
       -- 火富牛. Equality on beian_hao keeps the index (this table is large).
       -- The product page unions this with 分组净值, one date each. Without it,
       -- a month-end 分组净值 tail is scored as 缺失 while weekly 火富牛 dates
       -- already cover those stretches.
       SELECT beian_hao AS code, price_date
       FROM private_fund_nav
       WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE AND nav IS NOT NULL
       UNION
       SELECT beian_hao AS code, price_date
       FROM private_fund_nav_group_type6
       WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE AND nav IS NOT NULL
       UNION
       SELECT beian_hao AS code, price_date
       FROM private_fund_nav_group
       WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE AND nav IS NOT NULL
       UNION
       SELECT beian_hao AS code, price_date
       FROM private_fund_nav_group_hy
       WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE AND nav IS NOT NULL
       UNION
       SELECT product_code AS code, nav_date AS price_date
       FROM ops_email_nav_records
       WHERE product_code = ANY($1::text[]) AND nav_date IS NOT NULL AND nav IS NOT NULL
     ) t`,
    [codes],
  ).catch(() => [] as Array<{ code: string; price_date: string }>)
  for (const row of rows) {
    const code = row.code?.trim().toUpperCase()
    const price_date = isoDay(row.price_date)
    if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(price_date)) continue
    const list = out.get(code) ?? []
    list.push(price_date)
    out.set(code, list)
  }
  return out
}

async function loadOperationDateByCode(codes: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (codes.length === 0) return out
  const stored = await loadOperationDatesByCodes(codes).catch(() => new Map<string, string>())
  for (const [code, day] of stored) {
    for (const alias of beianCodeAliases(code)) {
      const key = alias.toUpperCase()
      if (!out.has(key)) out.set(key, day)
    }
  }
  const rows = await query<{
    register_number: string | null
    record_key: string | null
    operation_date: string | null
  }>(
    `SELECT register_number, record_key, operation_date::text AS operation_date
     FROM basicinfo_bfl_track
     WHERE operation_date IS NOT NULL
       AND (register_number = ANY($1::text[]) OR record_key = ANY($1::text[]))`,
    [codes],
  ).catch(() => [] as Array<{
    register_number: string | null
    record_key: string | null
    operation_date: string | null
  }>)
  for (const row of rows) {
    const day = isoDay(row.operation_date)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
    for (const raw of [row.register_number, row.record_key]) {
      for (const alias of beianCodeAliases(raw ?? "")) {
        const key = alias.toUpperCase()
        if (!out.has(key)) out.set(key, day)
      }
    }
  }
  return out
}

function operationDateForRow(
  row: { beian_hao: string | null },
  byCode: Map<string, string>,
): string | null {
  for (const alias of beianCodeAliases(row.beian_hao ?? "")) {
    const day = byCode.get(alias.toUpperCase())
    if (day) return day
  }
  return null
}

/** 运作日期 by fund id. Prefers the manual date, then basicinfo_bfl_track. */
export async function operationDateByFundId(
  rows: Array<{ id: string; beian_hao: string | null }>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (rows.length === 0) return out
  const codes = [...new Set(rows.flatMap((row) => beianCodeAliases(row.beian_hao ?? "")).filter(Boolean))]
  const byCode = await loadOperationDateByCode(codes)
  for (const row of rows) {
    const day = operationDateForRow(row, byCode)
    if (day) out.set(row.id, day)
  }
  return out
}

/** Every 备案号 alias that has a 运作日期, for catalog-wide SQL filters. */
export async function loadBeianCodesWithOperationDate(): Promise<string[]> {
  await ensureOpsFundOperationDates()
  const [stored, tracked] = await Promise.all([
    query<{ code: string | null }>(
      `SELECT beian_hao AS code
       FROM ops_fund_operation_dates
       WHERE operation_date IS NOT NULL`,
    ).catch(() => [] as Array<{ code: string | null }>),
    query<{ register_number: string | null; record_key: string | null }>(
      `SELECT register_number, record_key
       FROM basicinfo_bfl_track
       WHERE operation_date IS NOT NULL`,
    ).catch(() => [] as Array<{ register_number: string | null; record_key: string | null }>),
  ])
  const codes = new Set<string>()
  for (const row of stored) {
    for (const alias of beianCodeAliases(row.code ?? "")) codes.add(alias.toUpperCase())
  }
  for (const row of tracked) {
    for (const raw of [row.register_number, row.record_key]) {
      for (const alias of beianCodeAliases(raw ?? "")) codes.add(alias.toUpperCase())
    }
  }
  return [...codes]
}

async function loadProductIdsWithInteriorNavGap(rows: ResolvedFund[]): Promise<Set<string>> {
  const cacheKey = `missing_10_op|${rows.map((r) => r.id).join("|")}`
  if (
    navGapIdsCache
    && navGapIdsCache.key === cacheKey
    && Date.now() - navGapIdsCache.at < RESOLVED_LIST_CACHE_TTL_MS
  ) {
    return navGapIdsCache.gapped
  }

  const gapped = new Set<string>()
  if (rows.length === 0) {
    navGapIdsCache = { key: cacheKey, gapped, at: Date.now() }
    return gapped
  }

  const codes = [...new Set(rows.flatMap((r) => beianCodeAliases(r.beian_hao ?? "")).filter(Boolean))]
  const names = [...new Set(rows.map((r) => r.product_name.trim()).filter(Boolean))]
  const [cacheRows, operationDateByCode, familyPoints] = await Promise.all([
    loadDetailNavGapCacheRows(codes, names),
    loadOperationDateByCode(codes),
    loadShareClassFamilyUnitPoints(shareClassGapFamilyCodes(rows.map((r) => r.beian_hao))),
  ])

  const cachedIds = new Set<string>()
  for (const row of rows) {
    const fromDate = operationDateForRow(row, operationDateByCode)
    const codeMatches = cacheRows.filter((c) => detailCacheFitsRowByCode(c, row))
    // Same-name caches can belong to a retired/wrong 备案号 (e.g. CESX2W vs SAGF75).
    // If this row has its own code cache, ignore name-only hits.
    const matches = codeMatches.length > 0
      ? codeMatches
      : cacheRows.filter((c) => detailCacheFitsRow(c, row))
    if (matches.length === 0) continue
    cachedIds.add(row.id)
    const preferred = preferredGapChartDates(row.beian_hao, matches, familyPoints, fromDate)
    if (preferred && hasInteriorNavGap(preferred, fromDate)) gapped.add(row.id)
  }

  const uncached = rows.filter((r) => !cachedIds.has(r.id))
  if (uncached.length > 0) {
    const fallbackCodes = [...new Set(uncached.flatMap((r) => anomalyRawCodes(r.beian_hao ?? "")).filter(Boolean))]
    const datesByCode = await loadFallbackNavDatesByCode(fallbackCodes)
    for (const row of uncached) {
      const fromDate = operationDateForRow(row, operationDateByCode)
      const dates = new Set<string>()
      for (const alias of anomalyRawCodes(row.beian_hao ?? "")) {
        for (const d of datesByCode.get(alias.toUpperCase()) ?? []) dates.add(d)
      }
      if (hasInteriorNavGap(gapDatesWithShareClassFamily(row.beian_hao, dates, familyPoints), fromDate)) {
        gapped.add(row.id)
      }
    }
  }

  navGapIdsCache = { key: cacheKey, gapped, at: Date.now() }
  return gapped
}

const NAV_FREQUENCY_BATCH = 400

function longestCachedDates(rows: DetailNavGapCacheRow[]): string[] {
  let best: string[] = []
  for (const row of rows) {
    if (row.dates.length > best.length) best = row.dates
  }
  return best
}

function cacheRowsForFund(
  row: { beian_hao: string | null; product_name: string },
  byCode: Map<string, DetailNavGapCacheRow[]>,
  cacheRows: DetailNavGapCacheRow[],
): DetailNavGapCacheRow[] {
  const seen = new Set<string>()
  const codeMatches: DetailNavGapCacheRow[] = []
  for (const alias of beianCodeAliases(row.beian_hao ?? "")) {
    for (const cache of byCode.get(alias.toUpperCase()) ?? []) {
      if (seen.has(cache.cache_key)) continue
      seen.add(cache.cache_key)
      codeMatches.push(cache)
    }
  }
  if (codeMatches.length > 0) return codeMatches
  return cacheRows.filter((cache) => detailCacheFitsRow(cache, row))
}

function indexNavGapCacheByCode(rows: DetailNavGapCacheRow[]): Map<string, DetailNavGapCacheRow[]> {
  const out = new Map<string, DetailNavGapCacheRow[]>()
  for (const row of rows) {
    for (const raw of [row.code, row.cache_key]) {
      const key = raw.trim().toUpperCase()
      if (!key) continue
      const list = out.get(key)
      if (list) {
        if (!list.includes(row)) list.push(row)
      } else {
        out.set(key, [row])
      }
    }
  }
  return out
}

async function loadNavFrequencyBatch(
  rows: Array<{ id: string; beian_hao: string | null; product_name: string }>,
): Promise<Map<string, NavFrequencyLabel>> {
  const out = new Map<string, NavFrequencyLabel>()
  if (rows.length === 0) return out
  const codes = [...new Set(rows.flatMap((row) => beianCodeAliases(row.beian_hao ?? "")).filter(Boolean))]
  const names = [...new Set(rows.map((row) => row.product_name.trim()).filter(Boolean))]
  const cacheRows = await loadDetailNavGapCacheRows(codes, names)
  const byCode = indexNavGapCacheByCode(cacheRows)
  const uncached: typeof rows = []
  for (const row of rows) {
    const best = longestCachedDates(cacheRowsForFund(row, byCode, cacheRows))
    if (best.length >= 2) out.set(row.id, classifyNavFrequency(best))
    else uncached.push(row)
  }
  if (uncached.length === 0) return out
  const fallbackCodes = [...new Set(uncached.flatMap((row) => beianCodeAliases(row.beian_hao ?? "")).filter(Boolean))]
  const [datesByCode, listedByCode] = await Promise.all([
    loadFallbackNavDatesByCode(fallbackCodes),
    loadListedNavDatesByCode(fallbackCodes),
  ])
  for (const row of uncached) {
    const fallback = new Set<string>()
    let listed: string[] = []
    for (const alias of beianCodeAliases(row.beian_hao ?? "")) {
      for (const day of datesByCode.get(alias.toUpperCase()) ?? []) fallback.add(day)
      const series = listedByCode.get(alias.toUpperCase()) ?? []
      if (series.length > listed.length) listed = series
    }
    const dates = listed.length > fallback.size ? listed : [...fallback]
    out.set(row.id, classifyNavFrequency(dates))
  }
  return out
}

/** Longest single series per code from 平台净值 or a manual upload. Not merged together. */
async function loadListedNavDatesByCode(codes: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  if (codes.length === 0) return out
  const rows = await query<{ src: string; code: string; price_date: string }>(
    `SELECT src, UPPER(BTRIM(code)) AS code, price_date::text AS price_date
     FROM (
       SELECT 'platform' AS src, beian_hao AS code, price_date
       FROM private_fund_nav
       WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE AND nav IS NOT NULL
       UNION ALL
       SELECT 'manual' AS src, beian_hao AS code, nav_date AS price_date
       FROM ops_team_nav_manual
       WHERE beian_hao = ANY($1::text[])
         AND nav_type = 'pre_fee'
         AND nav_date IS NOT NULL
         AND unit_nav IS NOT NULL
     ) t`,
    [codes],
  ).catch(() => [] as Array<{ src: string; code: string; price_date: string }>)
  const bySource = new Map<string, string[]>()
  for (const row of rows) {
    const code = row.code?.trim().toUpperCase()
    const day = isoDay(row.price_date)
    if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
    const key = `${row.src}|${code}`
    const list = bySource.get(key)
    if (list) list.push(day)
    else bySource.set(key, [day])
  }
  for (const [key, dates] of bySource) {
    const code = key.slice(key.indexOf("|") + 1)
    const prev = out.get(code)
    if (!prev || dates.length > prev.length) out.set(code, dates)
  }
  return out
}

/** Recent 净值频率 for each fund, from the charted series (detail cache, else raw NAV). */
export async function loadNavFrequencyByFundId(
  rows: Array<{ id: string; beian_hao: string | null; product_name: string }>,
): Promise<Map<string, NavFrequencyLabel>> {
  const out = new Map<string, NavFrequencyLabel>()
  const batches: Array<typeof rows> = []
  for (let i = 0; i < rows.length; i += NAV_FREQUENCY_BATCH) batches.push(rows.slice(i, i + NAV_FREQUENCY_BATCH))
  let cursor = 0
  async function worker() {
    while (cursor < batches.length) {
      const index = cursor
      cursor += 1
      const part = await loadNavFrequencyBatch(batches[index])
      for (const [id, label] of part) out.set(id, label)
    }
  }
  const workers = Math.min(3, batches.length)
  await Promise.all(Array.from({ length: workers }, () => worker()))
  // fof99's latest write is a weekly series. Extra mid-week stamps must not
  // label the product 日频 or 混合.
  const weeklyCodes = await fof99LatestSourceCodes(
    rows.map((row) => row.beian_hao ?? ""),
  )
  for (const row of rows) {
    const code = row.beian_hao?.trim().toUpperCase() ?? ""
    if (!code || !weeklyCodes.has(code)) continue
    const label = out.get(row.id)
    if (label && label !== "无净值") out.set(row.id, "周频")
  }
  return out
}

type DetailNavAnomalyCacheRow = DetailNavCacheIdentity & {
  points: NavAnomalyPoint[]
}

function asChartPoints(value: unknown): NavAnomalyPoint[] {
  let raw = value
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(raw)) return []
  const byDate = new Map<string, number>()
  for (const item of raw) {
    if (item == null || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const date = isoDay(String(rec.d ?? ""))
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    const level = chartNavLevel({ adjusted: rec.adj, cumulative: rec.cum, unit: rec.unit })
    if (level == null) continue
    byDate.set(date, level)
  }
  return [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, value]) => ({ date, value }))
}

async function loadDetailNavAnomalyCacheRows(codes: string[], names: string[]): Promise<DetailNavAnomalyCacheRow[]> {
  const rows = await queryDetailNavCache<{
    code: string
    cache_key: string
    product_name: string
    points: unknown
  }>(
    codes,
    names,
    `${DETAIL_NAV_CACHE_SELECT_HEAD},
       (
         SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'd', LEFT(elem->>'price_date', 10),
           'adj', elem->>'cumulative_nav',
           'cum', elem->>'cum_nav_withdrawal',
           'unit', elem->>'nav'
         )), '[]'::jsonb)
         FROM jsonb_array_elements(c.nav_series) AS elem
         WHERE (elem->>'price_date') ~ '^\\d{4}-\\d{2}-\\d{2}'
       ) AS points`,
  )
  return rows.map((row) => ({
    code: row.code,
    cache_key: row.cache_key,
    product_name: row.product_name,
    points: asChartPoints(row.points),
  }))
}

type FallbackNavLevelRow = {
  src: string
  code: string
  price_date: string
  adjusted: string | null
  cumulative: string | null
  unit: string | null
}

async function loadFallbackNavLevels(codes: string[]): Promise<FallbackNavLevelRow[]> {
  if (codes.length === 0) return []
  return query<FallbackNavLevelRow>(
    `SELECT src, UPPER(BTRIM(code)) AS code, price_date::text AS price_date,
            adjusted, cumulative, unit
     FROM (
       SELECT 'type6' AS src, beian_hao AS code, price_date,
              cumulative_nav::text AS adjusted, cum_nav_withdrawal::text AS cumulative, nav::text AS unit
       FROM private_fund_nav_group_type6
       WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE
         AND (nav IS NOT NULL OR cumulative_nav IS NOT NULL OR cum_nav_withdrawal IS NOT NULL)
       UNION ALL
       SELECT 'group' AS src, beian_hao AS code, price_date,
              cumulative_nav::text AS adjusted, cum_nav_withdrawal::text AS cumulative, nav::text AS unit
       FROM private_fund_nav_group
       WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE
         AND (nav IS NOT NULL OR cumulative_nav IS NOT NULL OR cum_nav_withdrawal IS NOT NULL)
       UNION ALL
       SELECT 'hy' AS src, beian_hao AS code, price_date,
              cumulative_nav::text AS adjusted, cum_nav_withdrawal::text AS cumulative, nav::text AS unit
       FROM private_fund_nav_group_hy
       WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE
         AND (nav IS NOT NULL OR cumulative_nav IS NOT NULL OR cum_nav_withdrawal IS NOT NULL)
       UNION ALL
       SELECT 'email' AS src, product_code AS code, nav_date AS price_date,
              cumulative_nav::text AS adjusted, NULL::text AS cumulative, nav::text AS unit
       FROM ops_email_nav_records
       WHERE product_code = ANY($1::text[]) AND nav_date IS NOT NULL
         AND (nav IS NOT NULL OR cumulative_nav IS NOT NULL)
     ) t`,
    [codes],
  ).catch(() => [] as FallbackNavLevelRow[])
}

const FALLBACK_NAV_SOURCE_RANK = ["email", "type6", "group", "hy"] as const

function indexFallbackNavLevels(rows: FallbackNavLevelRow[]): Map<string, FallbackNavLevelRow[]> {
  const out = new Map<string, FallbackNavLevelRow[]>()
  for (const row of rows) {
    const key = `${row.src}|${(row.code ?? "").trim().toUpperCase()}`
    const list = out.get(key)
    if (list) list.push(row)
    else out.set(key, [row])
  }
  return out
}

function longestFallbackChartSeries(
  index: Map<string, FallbackNavLevelRow[]>,
  aliases: string[],
): NavAnomalyPoint[] {
  const ranked = aliases.map((code) => code.toUpperCase())
  let best: NavAnomalyPoint[] = []
  for (const src of FALLBACK_NAV_SOURCE_RANK) {
    const byDate = new Map<string, { value: number; rank: number }>()
    ranked.forEach((code, codeRank) => {
      for (const row of index.get(`${src}|${code}`) ?? []) {
        const date = isoDay(row.price_date)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
        const value = chartNavLevel({
          adjusted: row.adjusted,
          cumulative: row.cumulative,
          unit: row.unit,
        })
        if (value == null) continue
        const prev = byDate.get(date)
        if (!prev || codeRank < prev.rank) byDate.set(date, { value, rank: codeRank })
      }
    })
    if (byDate.size > best.length) {
      best = [...byDate.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, item]) => ({ date, value: item.value }))
    }
  }
  return best
}

function preferNavAnomalyHit(
  current: { hit: NavAnomalyHit; count: number } | null,
  next: { hit: NavAnomalyHit; count: number } | null,
): { hit: NavAnomalyHit; count: number } | null {
  if (!next) return current
  if (!current) return next
  if (next.count !== current.count) return next.count > current.count ? next : current
  const nextMag = Math.abs(Math.log(next.hit.ratio))
  const currentMag = Math.abs(Math.log(current.hit.ratio))
  return nextMag > currentMag ? next : current
}

function scoredNavAnomaly(
  points: NavAnomalyPoint[],
  fromDate: string | null,
): { hit: NavAnomalyHit; count: number } | null {
  const hit = navAnomalyHit(points, fromDate)
  if (!hit) return null
  return { hit, count: points.length }
}

async function loadProductNavAnomalies(rows: ResolvedFund[]): Promise<Map<string, NavAnomalyHit>> {
  const cacheKey = `jump30_spike15_quiet5x8_snip|${rows.map((r) => r.id).join("|")}`
  if (
    navAnomalyIdsCache
    && navAnomalyIdsCache.key === cacheKey
    && Date.now() - navAnomalyIdsCache.at < RESOLVED_LIST_CACHE_TTL_MS
  ) {
    return navAnomalyIdsCache.hits
  }

  const hits = new Map<string, NavAnomalyHit>()
  if (rows.length === 0) {
    navAnomalyIdsCache = { key: cacheKey, hits, at: Date.now() }
    return hits
  }

  const codes = [...new Set(rows.flatMap((r) => beianCodeAliases(r.beian_hao ?? "")).filter(Boolean))]
  const names = [...new Set(rows.map((r) => r.product_name.trim()).filter(Boolean))]
  const inceptionCodes = [...new Set(rows.flatMap((r) => inceptionLookupCodes(r.beian_hao ?? "")).filter(Boolean))]
  const [cacheRows, operationDateByCode, inceptionSources] = await Promise.all([
    loadDetailNavAnomalyCacheRows(codes, names),
    loadOperationDateByCode(codes),
    loadInceptionDateSources(inceptionCodes),
  ])
  const scanStart = (row: { beian_hao: string | null }, points: NavAnomalyPoint[]) => anomalyScanStart(
    points,
    operationDateForRow(row, operationDateByCode),
    productInceptionDate(row.beian_hao, inceptionSources),
  )

  const cachedIds = new Set<string>()
  for (const row of rows) {
    const codeMatches = cacheRows.filter((c) => detailCacheFitsRowByCode(c, row))
    const matches = codeMatches.length > 0
      ? codeMatches
      : cacheRows.filter((c) => detailCacheFitsRow(c, row))
    if (matches.length === 0) continue
    cachedIds.add(row.id)
    let best: { hit: NavAnomalyHit; count: number } | null = null
    for (const match of matches) {
      best = preferNavAnomalyHit(best, scoredNavAnomaly(match.points, scanStart(row, match.points)))
    }
    if (best) hits.set(row.id, best.hit)
  }

  const uncached = rows.filter((r) => !cachedIds.has(r.id))
  if (uncached.length > 0) {
    const fallbackCodes = [...new Set(uncached.flatMap((r) => beianCodeAliases(r.beian_hao ?? "")).filter(Boolean))]
    const levelRows = await loadFallbackNavLevels(fallbackCodes)
    const levelIndex = indexFallbackNavLevels(levelRows)
    for (const row of uncached) {
      const series = longestFallbackChartSeries(levelIndex, beianCodeAliases(row.beian_hao ?? ""))
      const scored = scoredNavAnomaly(series, scanStart(row, series))
      if (scored) hits.set(row.id, scored.hit)
    }
  }

  navAnomalyIdsCache = { key: cacheKey, hits, at: Date.now() }
  return hits
}

type RawNavSourceRow = {
  src: string
  code: string
  price_date: string
  adjusted: string | null
  cumulative: string | null
  unit: string | null
}

/** Raw feed levels for the current page, before merge / 复权 rechain / correction. */
async function loadRawNavSourceLevels(codes: string[]): Promise<RawNavSourceRow[]> {
  if (codes.length === 0) return []
  const virtual = sqlPostInvestmentVirtualNavExpr("e.subject")
  const [legacy, email, manual] = await Promise.all([
    query<RawNavSourceRow>(
      `SELECT src, UPPER(BTRIM(code)) AS code, price_date::text AS price_date,
              adjusted, cumulative, unit
       FROM (
         SELECT 'fof99' AS src, beian_hao AS code, price_date,
                cumulative_nav::text AS adjusted, cum_nav_withdrawal::text AS cumulative, nav::text AS unit
         FROM private_fund_nav
         WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE
           AND (nav IS NOT NULL OR cumulative_nav IS NOT NULL OR cum_nav_withdrawal IS NOT NULL)
         UNION ALL
         SELECT 'type6' AS src, beian_hao AS code, price_date,
                cumulative_nav::text AS adjusted, cum_nav_withdrawal::text AS cumulative, nav::text AS unit
         FROM private_fund_nav_group_type6
         WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE
           AND (nav IS NOT NULL OR cumulative_nav IS NOT NULL OR cum_nav_withdrawal IS NOT NULL)
         UNION ALL
         SELECT 'group' AS src, beian_hao AS code, price_date,
                cumulative_nav::text AS adjusted, cum_nav_withdrawal::text AS cumulative, nav::text AS unit
         FROM private_fund_nav_group
         WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE
           AND (nav IS NOT NULL OR cumulative_nav IS NOT NULL OR cum_nav_withdrawal IS NOT NULL)
         UNION ALL
         SELECT 'hy' AS src, beian_hao AS code, price_date,
                cumulative_nav::text AS adjusted, cum_nav_withdrawal::text AS cumulative, nav::text AS unit
         FROM private_fund_nav_group_hy
         WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE
           AND (nav IS NOT NULL OR cumulative_nav IS NOT NULL OR cum_nav_withdrawal IS NOT NULL)
       ) t`,
      [codes],
    ).catch(() => [] as RawNavSourceRow[]),
    query<RawNavSourceRow>(
      `SELECT
         CASE
           WHEN ${virtual} THEN 'email_virtual'
           WHEN COALESCE(e.source, '') = 'attachment_nav_table' THEN 'email_nav_table'
           WHEN COALESCE(e.source, '') = 'attachment_valuation_table' THEN 'email_valuation'
           ELSE 'email_other'
         END AS src,
         UPPER(BTRIM(e.product_code)) AS code,
         e.nav_date::text AS price_date,
         e.adjusted_nav::text AS adjusted,
         e.cumulative_nav::text AS cumulative,
         e.nav::text AS unit
       FROM ops_email_nav_records e
       WHERE UPPER(BTRIM(e.product_code)) = ANY($1::text[])
         AND e.nav_date IS NOT NULL
         AND (e.nav IS NOT NULL OR e.cumulative_nav IS NOT NULL OR e.adjusted_nav IS NOT NULL)`,
      [codes],
    ).catch(() => [] as RawNavSourceRow[]),
    query<RawNavSourceRow>(
      `SELECT 'manual' AS src,
              UPPER(BTRIM(beian_hao)) AS code,
              nav_date::text AS price_date,
              adjusted_nav::text AS adjusted,
              cumulative_nav::text AS cumulative,
              unit_nav::text AS unit
       FROM ops_team_nav_manual
       WHERE UPPER(BTRIM(beian_hao)) = ANY($1::text[])
         AND nav_type = 'pre_fee'`,
      [codes],
    ).catch(() => [] as RawNavSourceRow[]),
  ])
  return [...legacy, ...email, ...manual]
}

function indexRawNavSources(rows: RawNavSourceRow[]): Map<string, RawNavSourceRow[]> {
  const out = new Map<string, RawNavSourceRow[]>()
  for (const row of rows) {
    const key = `${row.src}|${(row.code ?? "").trim().toUpperCase()}`
    const list = out.get(key)
    if (list) list.push(row)
    else out.set(key, [row])
  }
  return out
}

function pushRawLevel(
  points: NavSourcePoint[],
  date: string,
  field: NavSourceField,
  raw: string | null,
): void {
  if (raw == null) return
  const text = String(raw).trim()
  if (!text) return
  const value = Number(text)
  if (!Number.isFinite(value) || value <= 0) return
  points.push({ date, value, field })
}

function sourceSeriesForAliases(
  index: Map<string, RawNavSourceRow[]>,
  aliases: string[],
): NavSourceSeries[] {
  const ranked = aliases.map((code) => code.toUpperCase())
  const out: NavSourceSeries[] = []
  for (const src of NAV_SOURCE_RANK) {
    const points: NavSourcePoint[] = []
    for (const code of ranked) {
      for (const row of index.get(`${src}|${code}`) ?? []) {
        const date = isoDay(row.price_date)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
        pushRawLevel(points, date, "adjusted", row.adjusted)
        pushRawLevel(points, date, "cumulative", row.cumulative)
        pushRawLevel(points, date, "unit", row.unit)
      }
    }
    if (points.length === 0) continue
    out.push({ key: src, label: navSourceLabel(src), points })
  }
  return out
}

function chartSeriesForAnomalyRow(
  row: { beian_hao: string | null; product_name: string },
  cacheRows: DetailNavAnomalyCacheRow[],
  levelIndex: Map<string, FallbackNavLevelRow[]>,
  operationDate: string | null,
  inceptionDate: string | null,
  hit: NavAnomalyHit,
): NavAnomalyPoint[] {
  const identity = row as ResolvedFund
  const codeMatches = cacheRows.filter((cache) => detailCacheFitsRowByCode(cache, identity))
  const matches = codeMatches.length > 0
    ? codeMatches
    : cacheRows.filter((cache) => detailCacheFitsRow(cache, identity))
  let best: NavAnomalyPoint[] | null = null
  let bestCount = -1
  for (const match of matches) {
    const scored = scoredNavAnomaly(
      match.points,
      anomalyScanStart(match.points, operationDate, inceptionDate),
    )
    if (!scored || scored.hit.date !== hit.date || scored.hit.reason !== hit.reason) continue
    if (scored.count > bestCount) {
      bestCount = scored.count
      best = match.points
    }
  }
  if (best && best.length > 0) return best
  if (matches.length > 0) {
    return matches.reduce((left, right) => (left.points.length >= right.points.length ? left : right)).points
  }
  return longestFallbackChartSeries(levelIndex, beianCodeAliases(row.beian_hao ?? ""))
}

function windowChartPoints(points: NavAnomalyPoint[], fromDate: string | null): NavAnomalyPoint[] {
  const start = isoDay(fromDate)
  const byDate = new Map<string, number>()
  for (const point of points) {
    const date = isoDay(point.date)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !(point.value > 0)) continue
    if (start && date < start) continue
    byDate.set(date, point.value)
  }
  return [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, value]) => ({ date, value }))
}

type NavAnomalyDiagnosisRow = {
  id: string
  beian_hao: string | null
  product_name: string
  nav_anomaly?: NavAnomalyHit | null
}

/**
 * For the current 有异常 page, count feeds on the charted NAV and say whether
 * the flagged step is already in one feed or produced by our merge / correction.
 */
export async function attachNavAnomalyDiagnosis<T extends NavAnomalyDiagnosisRow>(rows: T[]): Promise<T[]> {
  const targets = rows.filter((row) => row.nav_anomaly && (row.beian_hao || row.product_name))
  if (targets.length === 0) return rows
  try {
    return await attachNavAnomalyDiagnosisInner(rows, targets)
  } catch (err) {
    console.error("[nav-anomaly-cause] diagnosis failed:", err)
    return rows.map((row) => (
      row.nav_anomaly
        ? {
          ...row,
          nav_anomaly: {
            ...row.nav_anomaly,
            source_count: 0,
            sources: [],
            cause: "unknown",
            cause_label: "未能判断",
            cause_detail: "没有读到原始净值",
          },
        }
        : row
    ))
  }
}

/** Keep 有异常 rows whose diagnosed cause matches the 异常成因 filter. */
export async function filterByNavAnomalyCause<T extends NavAnomalyDiagnosisRow>(
  rows: T[],
  anomalyHits: Map<string, NavAnomalyHit>,
  cause: TeamDataNavAnomalyCauseFilter,
): Promise<{ rows: T[]; hits: Map<string, NavAnomalyHit> }> {
  if (cause === "all" || rows.length === 0) return { rows, hits: anomalyHits }
  const diagnosed = await attachNavAnomalyDiagnosis(rows.map((row) => ({
    id: row.id,
    beian_hao: row.beian_hao,
    product_name: row.product_name,
    nav_anomaly: anomalyHits.get(row.id) ?? null,
  })))
  const hits = new Map(anomalyHits)
  for (const row of diagnosed) {
    if (row.nav_anomaly) hits.set(row.id, row.nav_anomaly)
  }
  return {
    rows: rows.filter((row) => hits.get(row.id)?.cause === cause),
    hits,
  }
}

async function attachNavAnomalyDiagnosisInner<T extends NavAnomalyDiagnosisRow>(
  rows: T[],
  targets: T[],
): Promise<T[]> {

  const codes = [...new Set(targets.flatMap((row) => beianCodeAliases(row.beian_hao ?? "")).filter(Boolean))]
  const rawCodes = [...new Set(targets.flatMap((row) => anomalyDiagnosisCodes(row.beian_hao ?? "")).filter(Boolean))]
  const names = [...new Set(targets.map((row) => row.product_name.trim()).filter(Boolean))]
  const inceptionCodes = [...new Set(targets.flatMap((row) => inceptionLookupCodes(row.beian_hao ?? "")).filter(Boolean))]
  const [cacheRows, rawRows, operationDateByCode, inceptionSources] = await Promise.all([
    loadDetailNavAnomalyCacheRows(codes, names),
    loadRawNavSourceLevels(rawCodes),
    loadOperationDateByCode(codes),
    loadInceptionDateSources(inceptionCodes),
  ])
  const rawIndex = indexRawNavSources(rawRows)
  const fallbackRows: FallbackNavLevelRow[] = rawRows
    .filter((row) => row.src === "type6" || row.src === "group" || row.src === "hy" || row.src.startsWith("email"))
    .map((row) => (
      row.src.startsWith("email")
        ? {
          // Same mapping as the uncached anomaly scan: email 累计 is the chart level.
          src: "email",
          code: row.code,
          price_date: row.price_date,
          adjusted: row.cumulative,
          cumulative: null,
          unit: row.unit,
        }
        : {
          src: row.src,
          code: row.code,
          price_date: row.price_date,
          adjusted: row.adjusted,
          cumulative: row.cumulative,
          unit: row.unit,
        }
    ))
  const levelIndex = indexFallbackNavLevels(fallbackRows)

  const diagnosisById = new Map<string, ReturnType<typeof diagnoseNavAnomaly>>()
  for (const row of targets) {
    const hit = row.nav_anomaly
    if (!hit) continue
    const operationDate = operationDateForRow(row, operationDateByCode)
    const inceptionDate = productInceptionDate(row.beian_hao, inceptionSources)
    const aliases = anomalyDiagnosisCodes(row.beian_hao ?? "")
    const chart = chartSeriesForAnomalyRow(row, cacheRows, levelIndex, operationDate, inceptionDate, hit)
    const fromDate = anomalyScanStart(chart, operationDate, inceptionDate)
    const windowed = windowChartPoints(chart, fromDate)
    diagnosisById.set(row.id, diagnoseNavAnomaly(windowed, sourceSeriesForAliases(rawIndex, aliases), hit))
  }

  return rows.map((row) => {
    const diagnosis = diagnosisById.get(row.id)
    if (!diagnosis || !row.nav_anomaly) return row
    return { ...row, nav_anomaly: { ...row.nav_anomaly, ...diagnosis } }
  })
}

type NavGapDiagnosisRow = {
  id: string
  beian_hao: string | null
  product_name: string
}

function gapSourceDatesForAliases(
  index: Map<string, RawNavSourceRow[]>,
  aliases: string[],
): Array<{ key: string; label: string; dates: string[] }> {
  return sourceSeriesForAliases(index, aliases).map((source) => ({
    key: source.key,
    label: source.label,
    dates: [...new Set(source.points.map((point) => point.date))],
  }))
}

/**
 * Feeds that can explain a hole. A parent or sibling whose 单位净值 failed the
 * overlap test is a different series, so its dates are not "未采用".
 */
function gapCauseSourceCodes(
  beian: string | null,
  familyPoints: Map<string, ShareClassUnitPoint[]>,
): string[] {
  const aliases = anomalyRawCodes(beian ?? "")
  const self = (beian ?? "").trim().toUpperCase()
  if (!/[ABC]$/u.test(self)) return aliases
  const ownCodes = new Set(beianCodeAliases(self).map((code) => code.toUpperCase()))
  const ownPoints = unitPointsForCodes(familyPoints, [...ownCodes])
  const kept = new Set<string>()
  for (const code of aliases) {
    const upper = code.toUpperCase()
    if (ownCodes.has(upper)) {
      kept.add(upper)
      continue
    }
    const donor = familyPoints.get(upper) ?? []
    if (!shareClassDonorExplainsGap(self, upper, ownPoints, donor)) continue
    kept.add(upper)
  }
  return [...kept]
}

/**
 * Pick the chart the product page would keep among alias-matched caches.
 * C2026 is an alias of SBDU00; preferring the *most* gapped cache painted a
 * stale March hole after SBDU00 itself was already daily. Prefer the primary
 * 备案号, then an ungapped / lower-ratio / longer series.
 */
function preferredGapChartDates(
  beian: string | null | undefined,
  matches: DetailNavGapCacheRow[],
  familyPoints: Map<string, ShareClassUnitPoint[]>,
  fromDate: string | null,
): string[] | null {
  if (matches.length === 0) return null
  const primary = (beian ?? "").trim().toUpperCase()
  const remapped = primary
    ? (remapManagedProductBeianCode(primary) ?? primary).trim().toUpperCase()
    : ""
  let bestDates: string[] | null = null
  let best: { gapped: boolean; ratio: number; primary: boolean; n: number } | null = null
  for (const match of matches) {
    const dates = gapDatesWithShareClassFamily(beian, match.dates, familyPoints)
    const stats = analyzeInteriorNavGap(dates, fromDate)
    const code = match.code.trim().toUpperCase()
    const key = match.cache_key.trim().toUpperCase()
    const isPrimary = !!primary && (
      code === primary || key === primary || (!!remapped && (code === remapped || key === remapped))
    )
    const prefer = !best
      || (isPrimary && !best.primary)
      || (isPrimary === best.primary && !stats.gapped && best.gapped)
      || (isPrimary === best.primary && stats.gapped === best.gapped && stats.ratio < best.ratio - 1e-12)
      || (
        isPrimary === best.primary
        && stats.gapped === best.gapped
        && Math.abs(stats.ratio - best.ratio) <= 1e-12
        && dates.length > best.n
      )
    if (!prefer) continue
    best = { gapped: stats.gapped, ratio: stats.ratio, primary: isPrimary, n: dates.length }
    bestDates = dates
  }
  return bestDates
}

function chartDatesForGapRow(
  row: { beian_hao: string | null; product_name: string },
  cacheRows: DetailNavGapCacheRow[],
  datesByCode: Map<string, string[]>,
  fromDate: string | null,
  familyPoints: Map<string, ShareClassUnitPoint[]>,
): string[] {
  const codeMatches = cacheRows.filter((cache) => detailCacheFitsRowByCode(cache, row))
  const matches = codeMatches.length > 0
    ? codeMatches
    : cacheRows.filter((cache) => detailCacheFitsRow(cache, row))
  const bestDates = preferredGapChartDates(row.beian_hao, matches, familyPoints, fromDate)
  if (bestDates) return bestDates
  const dates = new Set<string>()
  // Include parent filings so A类/B类/C类 fallback sees parent email / Type6 dates.
  for (const alias of anomalyRawCodes(row.beian_hao ?? "")) {
    for (const date of datesByCode.get(alias.toUpperCase()) ?? []) dates.add(date)
  }
  return gapDatesWithShareClassFamily(row.beian_hao, dates, familyPoints)
}

/**
 * For the current 中间缺失超1/10 page, name the hole and say whether a raw
 * feed already lacks those dates or the chart dropped dates a feed has.
 */
export async function attachNavGapDiagnosis<T extends NavGapDiagnosisRow>(rows: T[]): Promise<T[]> {
  const targets = rows.filter((row) => row.beian_hao || row.product_name)
  if (targets.length === 0) return rows
  try {
    return await attachNavGapDiagnosisInner(rows, targets)
  } catch (err) {
    console.error("[nav-gap-cause] diagnosis failed:", err)
    return rows.map((row) => ({
      ...row,
      nav_gap: {
        first: "",
        last: "",
        ratio: 0,
        missing: 0,
        expected: 0,
        holes: [],
        source_count: 0,
        sources: [],
        cause: "unknown" as const,
        cause_label: "未能判断",
        cause_detail: "没有读到原始净值",
      },
    }))
  }
}

async function attachNavGapDiagnosisInner<T extends NavGapDiagnosisRow>(
  rows: T[],
  targets: T[],
): Promise<T[]> {
  const codes = [...new Set(targets.flatMap((row) => beianCodeAliases(row.beian_hao ?? "")).filter(Boolean))]
  const rawCodes = [...new Set(targets.flatMap((row) => anomalyRawCodes(row.beian_hao ?? "")).filter(Boolean))]
  const names = [...new Set(targets.map((row) => row.product_name.trim()).filter(Boolean))]
  const [cacheRows, rawRows, operationDateByCode, datesByCode, familyPoints] = await Promise.all([
    loadDetailNavGapCacheRows(codes, names),
    loadRawNavSourceLevels(rawCodes),
    loadOperationDateByCode(codes),
    // Parents too: A类 fallback must see SBCA56 email / SVM590 Type6 dates.
    loadFallbackNavDatesByCode(rawCodes),
    loadShareClassFamilyUnitPoints(shareClassGapFamilyCodes(targets.map((row) => row.beian_hao))),
  ])
  const rawIndex = indexRawNavSources(rawRows)
  const diagnosisById = new Map<string, NavGapDiagnosis>()
  for (const row of targets) {
    const fromDate = operationDateForRow(row, operationDateByCode)
    const chart = chartDatesForGapRow(row, cacheRows, datesByCode, fromDate, familyPoints)
    const sources = gapSourceDatesForAliases(rawIndex, gapCauseSourceCodes(row.beian_hao, familyPoints))
    diagnosisById.set(row.id, diagnoseInteriorNavGap(chart, sources, fromDate))
  }
  return rows.map((row) => {
    const diagnosis = diagnosisById.get(row.id)
    if (!diagnosis) return row
    return { ...row, nav_gap: diagnosis }
  })
}

/** Keep 中间缺失超1/10 rows whose diagnosed cause matches the 断档成因 filter. */
export async function filterByNavGapCause<T extends NavGapDiagnosisRow>(
  rows: T[],
  cause: TeamDataNavGapCauseFilter,
): Promise<{ rows: T[]; diagnosis: Map<string, NavGapDiagnosis> }> {
  if (cause === "all" || rows.length === 0) return { rows, diagnosis: new Map() }
  const diagnosed = await attachNavGapDiagnosis(rows) as Array<T & { nav_gap?: NavGapDiagnosis | null }>
  const diagnosis = new Map<string, NavGapDiagnosis>()
  for (const row of diagnosed) {
    if (row.nav_gap) diagnosis.set(row.id, row.nav_gap)
  }
  return {
    rows: rows.filter((row) => diagnosis.get(row.id)?.cause === cause),
    diagnosis,
  }
}

function pickLatestPlatformTip(tips: Array<PlatformNavTip | undefined>): PlatformNavTip | undefined {
  let best: PlatformNavTip | undefined
  for (const tip of tips) {
    if (!tip?.nav || !tip.price_date) continue
    if (!best || tip.price_date.localeCompare(best.price_date) > 0) best = tip
  }
  return best
}

function mergeOfficialWithValuationNav(
  official: PlatformNavTip | undefined,
  valuation: PlatformNavTip | undefined,
): PlatformNavTip | undefined {
  if (!valuation) return official
  if (!official) return valuation
  if (valuation.price_date <= official.price_date) return official
  if (platformNavDaysBetween(valuation.price_date, official.price_date) >= PLATFORM_VALUATION_LEAD_MIN_DAYS) {
    return valuation
  }
  return official
}

function indexPlatformTips(
  rows: Array<{ beian_hao: string; nav: string; price_date: string }>,
): Map<string, PlatformNavTip> {
  const out = new Map<string, PlatformNavTip>()
  for (const row of rows) {
    const code = row.beian_hao?.trim().toUpperCase()
    const price_date = isoDay(row.price_date)
    const nav = row.nav?.trim()
    if (!code || !price_date || !nav) continue
    const tip = { nav, price_date, code }
    const prev = out.get(code)
    if (!prev || price_date.localeCompare(prev.price_date) > 0) out.set(code, tip)
  }
  return out
}

function officialTipForRow(
  beian: string,
  officialByCode: Map<string, PlatformNavTip>,
): PlatformNavTip | undefined {
  return pickLatestPlatformTip(beianCodeAliases(beian).map((code) => officialByCode.get(code)))
}

function valuationTipForRow(
  beian: string,
  productName: string,
  valuationByCode: Map<string, PlatformNavTip>,
): PlatformNavTip | undefined {
  const u = beian.trim().toUpperCase()
  if (!u) return undefined
  const aliases = new Set(beianCodeAliases(u))
  const rowCls = shareClassFromFundName(productName) || shareClassFromCode(u)
  const tips: PlatformNavTip[] = []
  for (const [code, tip] of valuationByCode) {
    if (!aliases.has(code) && !shareClassProductCodesMatch(code, u)) continue
    if (!shareClassNavTipFits(rowCls, shareClassFromCode(code))) continue
    tips.push(tip)
  }
  return pickLatestPlatformTip(tips)
}

async function loadLatestNavTipsFromTable(
  table:
    | "private_fund_nav_group_type6"
    | "private_fund_nav_group"
    | "private_fund_nav_group_hy"
    | "private_fund_nav",
  codes: string[],
): Promise<Array<{ beian_hao: string; nav: string; price_date: string }>> {
  if (codes.length === 0) return []
  return query<{ beian_hao: string; nav: string; price_date: string }>(
    `SELECT DISTINCT ON (beian_hao)
       beian_hao, nav::text AS nav, price_date::text AS price_date
     FROM ${table}
     WHERE beian_hao = ANY($1::text[]) AND price_date <= CURRENT_DATE AND nav IS NOT NULL
     ORDER BY beian_hao, price_date DESC`,
    [codes],
  ).catch(() => [] as Array<{ beian_hao: string; nav: string; price_date: string }>)
}

async function loadOfficialPlatformNavTips(codes: string[]): Promise<Map<string, PlatformNavTip>> {
  if (codes.length === 0) return new Map()
  const lookup = [...new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean))]
  // Equality (not UPPER/BTRIM) so idx_*_beian can be used. Scan order is pri:
  // type6, group, hy — same-date ties keep the first tip.
  // Skip private_fund_nav (3.7M rows) unless the grouped tables miss a code;
  // that fallback is what made this list take multiple seconds.
  const [type6, group, hy] = await Promise.all([
    loadLatestNavTipsFromTable("private_fund_nav_group_type6", lookup),
    loadLatestNavTipsFromTable("private_fund_nav_group", lookup),
    loadLatestNavTipsFromTable("private_fund_nav_group_hy", lookup),
  ])
  const found = new Set(
    [...type6, ...group, ...hy].map((row) => row.beian_hao.trim().toUpperCase()).filter(Boolean),
  )
  const missing = lookup.filter((code) => !found.has(code))
  const pfn = missing.length > 0
    ? await loadLatestNavTipsFromTable("private_fund_nav", missing)
    : []
  return indexPlatformTips([...type6, ...group, ...hy, ...pfn])
}

async function loadValuationPlatformNavTips(codes: string[]): Promise<Map<string, PlatformNavTip>> {
  if (codes.length === 0) return new Map()
  const lookup = [...new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean))]
  const rows = await query<{ beian_hao: string; nav: string; price_date: string }>(
    `SELECT DISTINCT ON (beian_hao)
       beian_hao,
       unit_nav::text AS nav,
       nav_date::text AS price_date
     FROM ops_fof_underlying_valuation_nav_history
     WHERE beian_hao = ANY($1::text[])
       AND unit_nav IS NOT NULL
       AND nav_date <= CURRENT_DATE
     ORDER BY beian_hao, nav_date DESC`,
    [lookup],
  ).catch(() => [] as Array<{ beian_hao: string; nav: string; price_date: string }>)
  return indexPlatformTips(rows)
}

async function enrichPageRows(rows: ResolvedFund[]): Promise<TeamDataListRow[]> {
  if (rows.length === 0) return []

  const beians = rows.map((r) => r.beian_hao).filter(Boolean) as string[]
  const names = [...new Set(rows.map((r) => r.product_name.trim()).filter(Boolean))]
  const officialCodes = [...new Set(beians.flatMap((b) => beianCodeAliases(b)))]
  const valuationCodes = expandBeiansWithShareClassFamily(beians)
  const [officialByCode, valuationByCode, vmRows, redeemRefs] = await Promise.all([
    loadOfficialPlatformNavTips(officialCodes),
    loadValuationPlatformNavTips(valuationCodes),
    valuationCodes.length > 0 || names.length > 0
      ? query<{ product_code: string | null; valuation_date: string; fund_name: string | null }>(
          // Raw 估值表 records are the source of truth. metrics_latest is a
          // snapshot that can lag (light IMAP polls abort before the rebuild).
          `SELECT product_code, valuation_date::text, fund_name
           FROM ops_email_valuation_records
           WHERE (cardinality($1::text[]) > 0 AND product_code = ANY($1::text[]))
              OR (cardinality($2::text[]) > 0 AND fund_name = ANY($2::text[]))
           UNION ALL
           SELECT product_code, valuation_date::text, fund_name
           FROM ops_email_valuation_fund_metrics_latest
           WHERE (cardinality($1::text[]) > 0 AND product_code = ANY($1::text[]))
              OR (cardinality($2::text[]) > 0 AND fund_name = ANY($2::text[]))`,
          [valuationCodes, names],
        ).catch(() => [] as Array<{ product_code: string | null; valuation_date: string; fund_name: string | null }>)
      : Promise.resolve([] as Array<{ product_code: string | null; valuation_date: string; fund_name: string | null }>),
    loadFofUnderlyingRedeemRefs(),
  ])

  const vmByCode = new Map<string, string>()
  for (const row of vmRows) {
    const code = row.product_code?.trim().toUpperCase()
    const date = isoDay(row.valuation_date)
    if (!code || !date) continue
    const prev = vmByCode.get(code)
    if (!prev || date.localeCompare(prev) > 0) vmByCode.set(code, date)
  }

  return rows.map((row) => {
    const beian = row.beian_hao?.trim() || ""
    const official = officialTipForRow(beian, officialByCode)
    const valuation = valuationTipForRow(beian, row.product_name, valuationByCode)
    const plat = mergeOfficialWithValuationNav(official, valuation)
    const ownValuationDate = pickLatestPlatformTip(
      beianCodeAliases(beian).map((code) => {
        const date = vmByCode.get(code)
        return date ? { nav: "1", price_date: date, code } : undefined
      }),
    )?.price_date ?? null
    const rowCls = shareClassFromFundName(row.product_name)
    const hasValuationByName = vmRows.some((vm) => {
      const name = vm.fund_name?.trim()
      if (!name || !fundNamesMatch(name, row.product_name)) return false
      return shareClassFromFundName(name) === rowCls
    })
    const teamNav = row.team_nav?.trim() || null
    const teamNavDate = row.team_nav_date?.trim() || null
    return {
      id: row.id,
      beian_hao: row.beian_hao,
      product_name: row.product_name,
      platform_nav: plat?.nav ?? null,
      platform_nav_date: plat?.price_date ?? null,
      team_nav: teamNav,
      team_nav_date: teamNavDate,
      valuation_date: ownValuationDate ?? valuation?.price_date ?? null,
      has_valuation: Boolean(ownValuationDate) || hasValuationByName,
      product_source: row.product_source,
      strategy_l1: row.strategy_l1,
      updated_at: row.updated_at?.trim() || null,
      first_entry_date: isoDay(row.first_entry_date) || null,
      redeemed: isRedeemedFofUnderlying(
        row.product_name,
        beian,
        redeemRefs.catalog,
        redeemRefs.held,
      ),
    }
  })
}

function compareRows(a: TeamDataListRow, b: TeamDataListRow, sort: string, dir: "ASC" | "DESC"): number {
  const col = EMAIL_FUNDS_SORT[sort] ?? "first_entry_date"
  const av = a[col as keyof TeamDataListRow]
  const bv = b[col as keyof TeamDataListRow]
  const mul = dir === "ASC" ? 1 : -1

  if (col === "team_nav" || col === "platform_nav" || col === "unit_nav" || col === "inception_nav_gap_days" || col === "nav_start_value") {
    const an = av == null ? null : parseFloat(String(av))
    const bn = bv == null ? null : parseFloat(String(bv))
    if (an == null && bn == null) return a.product_name.localeCompare(b.product_name, "zh")
    if (an == null) return 1
    if (bn == null) return -1
    return (an - bn) * mul || a.product_name.localeCompare(b.product_name, "zh")
  }

  const as = av == null ? "" : String(av)
  const bs = bv == null ? "" : String(bv)
  if (!as && !bs) return a.product_name.localeCompare(b.product_name, "zh")
  if (!as) return 1
  if (!bs) return -1
  return as.localeCompare(bs, "zh") * mul || a.product_name.localeCompare(b.product_name, "zh")
}

/** Beians that have usable 产品要素 (申赎) fields — matches 要素查询 dialog content. */
async function loadBeiansWithFundElements(beians: string[]): Promise<Set<string>> {
  const codes = [...new Set(beians.map((b) => b.trim()).filter(Boolean))]
  if (codes.length === 0) return new Set()
  const rows = await query<{ code: string }>(
    `SELECT DISTINCT COALESCE(NULLIF(BTRIM(register_number), ''), NULLIF(BTRIM(record_key), '')) AS code
     FROM basicinfo_bfl_track
     WHERE (register_number = ANY($1::text[]) OR record_key = ANY($1::text[]))
       AND (
         mandator_name IS NOT NULL
         OR open_day IS NOT NULL
         OR fee_manage_rate IS NOT NULL
         OR fee_trust IS NOT NULL
         OR fee_purchase IS NOT NULL
         OR fee_redeem IS NOT NULL
         OR closed_period IS NOT NULL
         OR precautious_line IS NOT NULL
         OR stop_line IS NOT NULL
         OR NULLIF(BTRIM(fee_manage), '') IS NOT NULL
         OR NULLIF(BTRIM(fee_admin_service), '') IS NOT NULL
         OR NULLIF(BTRIM(fee_pay), '') IS NOT NULL
       )`,
    [codes],
  ).catch(() => [] as { code: string }[])
  return new Set(rows.map((r) => (r.code || "").trim()).filter(Boolean))
}

/** Header search reads private_fund_info; team-data identity tables do not. */
async function fillBeianFromPrivateFundInfo(rows: ResolvedFund[]): Promise<ResolvedFund[]> {
  const missing = rows.filter((r) => !r.beian_hao?.trim() && fundNameBase(r.product_name).length >= 4)
  if (missing.length === 0) return rows
  const patterns = [...new Set(missing.map((r) => `%${fundNameBase(r.product_name)}%`))]
  const hits = await query<{ beian_hao: string; product_name: string }>(
    `SELECT beian_hao, product_name
     FROM private_fund_info
     WHERE NULLIF(BTRIM(beian_hao), '') IS NOT NULL
       AND NULLIF(BTRIM(product_name), '') IS NOT NULL
       AND product_name ILIKE ANY($1::text[])`,
    [patterns],
  ).catch(() => [] as Array<{ beian_hao: string; product_name: string }>)
  if (hits.length === 0) return rows

  return rows.map((row) => {
    if (row.beian_hao?.trim()) return row
    let best: { beian_hao: string; product_name: string } | null = null
    let bestScore = Infinity
    for (const hit of hits) {
      if (!fundNamesMatch(hit.product_name, row.product_name)) continue
      if (!shareClassCodeGuard(hit.beian_hao, row.product_name)) continue
      const score = matchPriority(hit.product_name, row.product_name)
      if (score < bestScore) {
        bestScore = score
        best = hit
      }
    }
    const beian = tierParentBeian(best?.beian_hao ?? null, row.product_name)
    if (!beian) return row
    return {
      ...row,
      id: beian,
      beian_hao: beian,
      search_codes: collectSearchCodes(beian, ...(row.search_codes ?? [])),
    }
  })
}

export type PlatformFundSeed = {
  id: string
  beian_hao: string
  product_name: string
  strategy_l1: string | null
  strategy_l2: string | null
  strategy_l3: string | null
  first_entry_date: string | null
}

/** Gap and anomaly for a platform-data batch, using the same rules as the live filters. */
export async function assessPlatformNavSeries(seeds: PlatformFundSeed[]): Promise<{
  gappedIds: Set<string>
  anomalyById: Map<string, NavAnomalyHit>
  operationDateById: Map<string, string>
}> {
  const resolved = seeds.map(platformSeedToResolved)
  const [gappedIds, anomalyById, operationDateById] = await Promise.all([
    loadProductIdsWithInteriorNavGap(resolved),
    loadProductNavAnomalies(resolved),
    operationDateByFundId(resolved),
  ])
  return { gappedIds, anomalyById, operationDateById }
}

function platformSeedToResolved(seed: PlatformFundSeed): ResolvedFund {
  return {
    id: seed.id,
    beian_hao: seed.beian_hao,
    product_name: seed.product_name,
    team_nav_date: "",
    team_nav: "",
    strategy_l1: seed.strategy_l1,
    strategy_l2: seed.strategy_l2,
    strategy_l3: seed.strategy_l3,
    product_source: "私募基金",
    team_nav_via: "",
    updated_at: "",
    first_entry_date: seed.first_entry_date ?? "",
  }
}

/** Drop 平台数据 rows that fail the same 净值断档 / 净值异常 rules as 团队数据. */
export async function filterPlatformSeedsByNavSeries(
  seeds: PlatformFundSeed[],
  navGapFilter: TeamDataNavGapFilter,
  navAnomalyFilter: TeamDataNavAnomalyFilter,
): Promise<{ seeds: PlatformFundSeed[]; anomalyById: Map<string, NavAnomalyHit> }> {
  let resolved = seeds.map(platformSeedToResolved)
  let anomalyHits = new Map<string, NavAnomalyHit>()
  if (navGapFilter === "interior_2w" || navGapFilter === "no_interior_2w") {
    const gapped = await loadProductIdsWithInteriorNavGap(resolved)
    resolved = resolved.filter((row) => (
      navGapFilter === "interior_2w" ? gapped.has(row.id) : !gapped.has(row.id)
    ))
  }
  if (navAnomalyFilter === "jump" || navAnomalyFilter === "no_jump") {
    anomalyHits = await loadProductNavAnomalies(resolved)
    resolved = resolved.filter((row) => (
      navAnomalyFilter === "jump" ? anomalyHits.has(row.id) : !anomalyHits.has(row.id)
    ))
  }
  const keep = new Set(resolved.map((row) => row.id))
  return {
    seeds: seeds.filter((seed) => keep.has(seed.id)),
    anomalyById: anomalyHits,
  }
}

/**
 * Fill one page of 私募基金 rows with the same 平台净值 / 团队净值 / 估值表 columns as 团队数据.
 */
export async function enrichPlatformFundPage(seeds: PlatformFundSeed[]): Promise<TeamDataListRow[]> {
  if (seeds.length === 0) return []
  let resolved = seeds.map(platformSeedToResolved)
  resolved = await overlayEmailNavByProductCode(resolved)
  resolved = await overlayManualTeamNav(resolved)
  resolved = await overlayFirstEntryDate(resolved)
  resolved = await overlayLatestUpdateMethod(resolved)
  resolved = await preferManualUploadEntryDate(resolved)
  return enrichPageRows(resolved)
}

export type InceptionNavAlignment = {
  inception_date: string | null
  nav_start_date: string | null
  nav_start_value: string | null
  status: InceptionNavMatchStatus
}

type NavStartPoint = { date: string; nav: string | null }

function navText(raw: string | null | undefined): string | null {
  const text = String(raw ?? "").trim()
  if (!text || !Number.isFinite(Number(text))) return null
  return text
}

/** 接近1 when the first unit NAV is within 5% of 1. Empty or non-numeric is 缺失. */
export function navStartValueBand(raw: string | null | undefined): NavStartValueBand {
  const text = navText(raw)
  if (!text) return "missing"
  const delta = Math.round(Math.abs(Number(text) - 1) * 1e6) / 1e6
  return delta <= NAV_START_NEAR_ONE ? "near_1" : "away_1"
}

/** Same day, both present. A missing date is not a match. */
export function inceptionNavAlignmentStatus(
  inception: string | null,
  navStart: string | null,
): InceptionNavMatchStatus {
  if (!inception || !navStart) return "missing"
  return inception === navStart ? "match" : "mismatch"
}

/** Absolute days between the two dates. Null when either date is missing or invalid. */
export function inceptionNavGapDays(inception: string | null, navStart: string | null): number | null {
  const left = isoDay(inception)
  const right = isoDay(navStart)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(left) || !/^\d{4}-\d{2}-\d{2}$/.test(right)) return null
  return Math.abs(platformNavDaysBetween(left, right))
}

function addCalendarMonths(iso: string, months: number): string {
  const [year, month, day] = iso.split("-").map(Number)
  const cursor = new Date(Date.UTC(year, month - 1, 1))
  cursor.setUTCMonth(cursor.getUTCMonth() + months)
  const lastDay = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0)).getUTCDate()
  const clamped = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), Math.min(day, lastDay)))
  return clamped.toISOString().slice(0, 10)
}

/** Exclusive ranges. 两周内 is 14 days; later ranges use calendar months and do not overlap. */
export function matchesInceptionNavGap(
  inception: string | null,
  navStart: string | null,
  filter: TeamDataInceptionNavGapFilter,
): boolean {
  if (filter === "all") return true
  const days = inceptionNavGapDays(inception, navStart)
  if (days == null || days <= 0 || !inception || !navStart) return false
  const earlier = inception <= navStart ? inception : navStart
  const later = inception <= navStart ? navStart : inception
  const past = (months: number) => later > addCalendarMonths(earlier, months)
  const by = (months: number) => later <= addCalendarMonths(earlier, months)
  if (filter === "w2") return days <= 14
  if (filter === "w2_m1") return days > 14 && by(1)
  if (filter === "m1_3") return past(1) && by(3)
  if (filter === "m3_6") return past(3) && by(6)
  if (filter === "m6_12") return past(6) && by(12)
  return past(12)
}

function rememberDateByCode(
  out: Map<string, string>,
  rawCode: string | null | undefined,
  rawDay: string | null | undefined,
) {
  const day = isoDay(rawDay)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return
  for (const alias of beianCodeAliases(rawCode ?? "")) {
    const key = alias.toUpperCase()
    if (!out.has(key)) out.set(key, day)
  }
}

type InceptionDateSources = {
  /** basicinfo_bfl_track.inception_date */
  track: Map<string, string>
  /** private_fund_info_bfl, then private_fund_info */
  info: Map<string, string>
  /** amac_private_funds / amac_futures_products establish_date */
  amac: Map<string, string>
}

/** Share-class code plus the parent filing (AZV51A → SAZV51). */
function inceptionLookupCodes(code: string): string[] {
  const out = new Set<string>()
  const add = (raw: string) => {
    for (const alias of beianCodeAliases(raw)) out.add(alias)
  }
  add(code)
  for (const parent of parentFilingCodes(code)) add(parent)
  return [...out]
}

function firstMappedDate(map: Map<string, string>, codes: string[]): string | null {
  for (const code of codes) {
    const day = map.get(code.toUpperCase())
    if (day) return day
  }
  return null
}

/**
 * Same order as the product page: 产品要素, then 私募基金库, then 协会成立日期.
 * An A/B/C code with no date of its own uses the parent filing.
 */
export function listedInceptionDate(
  beian: string | null | undefined,
  sources: InceptionDateSources,
): string | null {
  const own = beianCodeAliases(beian ?? "")
  const parents = parentFilingCodes(beian ?? "").flatMap((code) => beianCodeAliases(code))
  return firstMappedDate(sources.track, own)
    ?? firstMappedDate(sources.track, parents)
    ?? firstMappedDate(sources.info, own)
    ?? firstMappedDate(sources.info, parents)
    ?? firstMappedDate(sources.amac, own)
    ?? firstMappedDate(sources.amac, parents)
}

/**
 * 成立日 used by the product page: 私募基金库, then 产品要素, then 协会.
 * The chart and the anomaly scan both start here, so a prefix dated before
 * 成立日 cannot flash on the first paint or become a 跳变.
 */
export function productInceptionDate(
  beian: string | null | undefined,
  sources: InceptionDateSources,
): string | null {
  const own = beianCodeAliases(beian ?? "")
  const parents = parentFilingCodes(beian ?? "").flatMap((code) => beianCodeAliases(code))
  return firstMappedDate(sources.info, own)
    ?? firstMappedDate(sources.info, parents)
    ?? firstMappedDate(sources.track, own)
    ?? firstMappedDate(sources.track, parents)
    ?? firstMappedDate(sources.amac, own)
    ?? firstMappedDate(sources.amac, parents)
}

export async function lookupProductInceptionDate(
  beian: string | null | undefined,
): Promise<string | null> {
  const code = (beian ?? "").trim()
  if (!code) return null
  const codes = inceptionLookupCodes(code)
  if (codes.length === 0) return null
  const sources = await loadInceptionDateSources(codes)
  return productInceptionDate(code, sources)
}

/**
 * 产品成立日, same order as the product page: 产品要素, then BFL / 私募基金库, then 协会成立日期.
 * Codes include the parent filing so AZV51A can read SAZV51.
 */
async function loadInceptionDateSources(codes: string[]): Promise<InceptionDateSources> {
  const track = new Map<string, string>()
  const info = new Map<string, string>()
  const amac = new Map<string, string>()
  if (codes.length === 0) return { track, info, amac }
  const [trackRows, bflRows, pfiRows, amacRows, futuresRows] = await Promise.all([
    query<{ register_number: string | null; record_key: string | null; inception_date: string | null }>(
      `SELECT register_number, record_key, inception_date::text AS inception_date
       FROM basicinfo_bfl_track
       WHERE inception_date IS NOT NULL
         AND (register_number = ANY($1::text[]) OR record_key = ANY($1::text[]))`,
      [codes],
    ).catch(() => [] as Array<{ register_number: string | null; record_key: string | null; inception_date: string | null }>),
    query<{ beian_hao: string | null; inception_date: string | null }>(
      `SELECT beian_hao, inception_date::text AS inception_date
       FROM private_fund_info_bfl
       WHERE inception_date IS NOT NULL
         AND beian_hao = ANY($1::text[])`,
      [codes],
    ).catch(() => [] as Array<{ beian_hao: string | null; inception_date: string | null }>),
    query<{ beian_hao: string | null; inception_date: string | null }>(
      `SELECT beian_hao, inception_date::text AS inception_date
       FROM private_fund_info
       WHERE inception_date IS NOT NULL
         AND beian_hao = ANY($1::text[])`,
      [codes],
    ).catch(() => [] as Array<{ beian_hao: string | null; inception_date: string | null }>),
    query<{ fund_no: string | null; establish_date: string | null }>(
      `SELECT fund_no, establish_date::text AS establish_date
       FROM amac_private_funds
       WHERE establish_date IS NOT NULL
         AND UPPER(BTRIM(fund_no)) = ANY($1::text[])`,
      [codes],
    ).catch(() => [] as Array<{ fund_no: string | null; establish_date: string | null }>),
    query<{ fund_no: string | null; establish_date: string | null }>(
      `SELECT fund_no, establish_date::text AS establish_date
       FROM amac_futures_products
       WHERE establish_date IS NOT NULL
         AND UPPER(BTRIM(fund_no)) = ANY($1::text[])`,
      [codes],
    ).catch(() => [] as Array<{ fund_no: string | null; establish_date: string | null }>),
  ])
  for (const row of trackRows) {
    rememberDateByCode(track, row.register_number, row.inception_date)
    rememberDateByCode(track, row.record_key, row.inception_date)
  }
  for (const row of bflRows) rememberDateByCode(info, row.beian_hao, row.inception_date)
  for (const row of pfiRows) rememberDateByCode(info, row.beian_hao, row.inception_date)
  for (const row of amacRows) rememberDateByCode(amac, row.fund_no, row.establish_date)
  for (const row of futuresRows) rememberDateByCode(amac, row.fund_no, row.establish_date)
  return { track, info, amac }
}

/** 产品成立日 for the current page. Same source order as the product page. */
export async function attachInceptionDates(rows: TeamDataListRow[]): Promise<TeamDataListRow[]> {
  if (rows.length === 0) return rows
  const codes = [...new Set(rows.flatMap((row) => inceptionLookupCodes(row.beian_hao ?? "")).filter(Boolean))]
  const sources = await loadInceptionDateSources(codes)
  return rows.map((row) => ({
    ...row,
    inception_date: row.inception_date || listedInceptionDate(row.beian_hao, sources),
  }))
}

type DetailNavStartRow = DetailNavCacheIdentity & NavStartPoint

/** Earliest price_date on the fund-page NAV cache. Series is stored oldest-first, so the first point is the start. */
async function loadDetailNavStartRows(codes: string[], names: string[]): Promise<DetailNavStartRow[]> {
  const rows = await queryDetailNavCache<{
    code: string
    cache_key: string
    product_name: string
    nav_start_date: string | null
    nav_start_value: string | null
  }>(
    codes,
    names,
    `${DETAIL_NAV_CACHE_SELECT_HEAD},
     LEFT(c.nav_series->0->>'price_date', 10) AS nav_start_date,
     c.nav_series->0->>'nav' AS nav_start_value`,
  )
  const out: DetailNavStartRow[] = []
  for (const row of rows) {
    const date = isoDay(row.nav_start_date)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    out.push({
      code: row.code ?? "",
      cache_key: row.cache_key ?? "",
      product_name: row.product_name ?? "",
      date,
      nav: navText(row.nav_start_value),
    })
  }
  return out
}

function navStartFromCache(
  row: { beian_hao: string | null; product_name: string },
  cacheRows: DetailNavStartRow[],
): NavStartPoint | null {
  const codeMatches = cacheRows.filter((cache) => detailCacheFitsRowByCode(cache, row))
  const matches = codeMatches.length > 0
    ? codeMatches
    : cacheRows.filter((cache) => detailCacheFitsRow(cache, row))
  if (matches.length === 0) return null
  const exact = (row.beian_hao ?? "").trim().toUpperCase()
  const exactHit = exact
    ? matches.find((cache) => (
      cache.cache_key.trim().toUpperCase() === exact || cache.code.trim().toUpperCase() === exact
    ))
    : undefined
  if (exactHit) return { date: exactHit.date, nav: exactHit.nav }
  const best = matches.reduce(
    (picked, cache) => (cache.date < picked.date ? cache : picked),
    matches[0],
  )
  return { date: best.date, nav: best.nav }
}

/** Earliest raw NAV point when the fund page has not cached a series yet. */
async function loadFallbackNavStartByCode(codes: string[]): Promise<Map<string, NavStartPoint>> {
  const out = new Map<string, NavStartPoint>()
  if (codes.length === 0) return out
  const absorb = (rows: Array<{ code: string | null; nav_start_date: string | null; nav: string | null }>) => {
    for (const row of rows) {
      const code = row.code?.trim().toUpperCase()
      const date = isoDay(row.nav_start_date)
      if (!code || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
      const prev = out.get(code)
      if (prev && prev.date <= date) continue
      out.set(code, { date, nav: navText(row.nav) })
    }
  }
  const pointByCode = (sql: string) =>
    query<{ code: string; nav_start_date: string | null; nav: string | null }>(sql, [codes])
      .catch(() => [] as Array<{ code: string; nav_start_date: string | null; nav: string | null }>)
  const earliestNav = (table: string, codeCol: string, dateCol: string, navCol: string, extraWhere = "") =>
    pointByCode(
      `SELECT DISTINCT ON (UPPER(BTRIM(${codeCol})))
         UPPER(BTRIM(${codeCol})) AS code,
         ${dateCol}::text AS nav_start_date,
         ${navCol}::text AS nav
       FROM ${table}
       WHERE ${codeCol} = ANY($1::text[])
         AND ${dateCol} IS NOT NULL
         AND ${navCol} IS NOT NULL
         ${extraWhere}
       ORDER BY UPPER(BTRIM(${codeCol})), ${dateCol} ASC`,
    )
  const notAfterToday = "AND price_date <= CURRENT_DATE"
  const [type6, group, hy, email, manual] = await Promise.all([
    earliestNav("private_fund_nav_group_type6", "beian_hao", "price_date", "nav", notAfterToday),
    earliestNav("private_fund_nav_group", "beian_hao", "price_date", "nav", notAfterToday),
    earliestNav("private_fund_nav_group_hy", "beian_hao", "price_date", "nav", notAfterToday),
    earliestNav("ops_email_nav_records", "product_code", "nav_date", "nav"),
    earliestNav("ops_team_nav_manual", "beian_hao", "nav_date", "unit_nav"),
  ])
  absorb(type6)
  absorb(group)
  absorb(hy)
  absorb(email)
  absorb(manual)
  return out
}

function earliestAliasPoint(
  row: { beian_hao: string | null },
  byCode: Map<string, NavStartPoint>,
): NavStartPoint | null {
  let best: NavStartPoint | null = null
  for (const alias of beianCodeAliases(row.beian_hao ?? "")) {
    const point = byCode.get(alias.toUpperCase())
    if (point && (!best || point.date < best.date)) best = point
  }
  return best
}

/**
 * Product page copies the parent series when a share class has no points of its
 * own (金舆中国互联网B类 charts SJ5938 from 2016-05-13). Do not borrow a sibling class.
 */
export function parentNavStart(
  row: { beian_hao: string | null },
  cacheRows: DetailNavStartRow[],
  byCode: Map<string, NavStartPoint>,
): NavStartPoint | null {
  let best: NavStartPoint | null = null
  const consider = (point: NavStartPoint | null) => {
    if (point && (!best || point.date < best.date)) best = point
  }
  for (const parent of parentFilingCodes(row.beian_hao ?? "")) {
    const aliases = new Set(beianCodeAliases(parent).map((code) => code.toUpperCase()))
    for (const cache of cacheRows) {
      const code = cache.code.trim().toUpperCase()
      const key = cache.cache_key.trim().toUpperCase()
      if (!aliases.has(code) && !aliases.has(key)) continue
      consider({ date: cache.date, nav: cache.nav })
    }
    consider(earliestAliasPoint({ beian_hao: parent }, byCode))
  }
  return best
}

/** 产品成立日 and 净值起始日 for each fund id. */
export async function loadInceptionNavAlignment(
  rows: Array<{ id: string; beian_hao: string | null; product_name: string }>,
): Promise<Map<string, InceptionNavAlignment>> {
  const out = new Map<string, InceptionNavAlignment>()
  if (rows.length === 0) return out
  const navCodes = [...new Set(rows.flatMap((row) => [
    ...beianCodeAliases(row.beian_hao ?? ""),
    ...parentFilingCodes(row.beian_hao ?? "").flatMap((code) => beianCodeAliases(code)),
  ]).filter(Boolean))]
  const inceptionCodes = [...new Set(rows.flatMap((row) => inceptionLookupCodes(row.beian_hao ?? "")).filter(Boolean))]
  const names = [...new Set(rows.map((row) => row.product_name.trim()).filter(Boolean))]
  const [inceptionSources, cacheRows] = await Promise.all([
    loadInceptionDateSources(inceptionCodes),
    loadDetailNavStartRows(navCodes, names),
  ])
  const cachedStart = new Map<string, NavStartPoint | null>()
  const missingCodes = new Set<string>()
  for (const row of rows) {
    const start = navStartFromCache(row, cacheRows)
    cachedStart.set(row.id, start)
    if (!start) {
      for (const alias of beianCodeAliases(row.beian_hao ?? "")) missingCodes.add(alias)
      for (const parent of parentFilingCodes(row.beian_hao ?? "")) {
        for (const alias of beianCodeAliases(parent)) missingCodes.add(alias)
      }
    }
  }
  const fallback = missingCodes.size > 0
    ? await loadFallbackNavStartByCode([...missingCodes])
    : new Map<string, NavStartPoint>()
  for (const row of rows) {
    const inception_date = listedInceptionDate(row.beian_hao, inceptionSources)
    const own = cachedStart.get(row.id) || earliestAliasPoint(row, fallback)
    const point = own || parentNavStart(row, cacheRows, fallback)
    const nav_start_date = point?.date ?? null
    out.set(row.id, {
      inception_date,
      nav_start_date,
      nav_start_value: point?.nav ?? null,
      status: inceptionNavAlignmentStatus(inception_date, nav_start_date),
    })
  }
  return out
}

async function loadResolvedTeamFunds(strategySource: "company" | "platform"): Promise<ResolvedFund[]> {
  if (
    resolvedListCache
    && resolvedListCache.strategySource === strategySource
    && Date.now() - resolvedListCache.at < RESOLVED_LIST_CACHE_TTL_MS
  ) {
    return resolvedListCache.rows
  }
  const t0 = Date.now()
  const [rawRows, manualProducts, { indexes }] = await Promise.all([
    Promise.all([loadRawEmailFunds(), loadRawEmailFundsFromFofUnderlying()]).then(
      ([navRows, fofRows]) => dedupeRawFunds([...navRows, ...fofRows]),
    ),
    loadManualTeamDataProducts(),
    loadIdentityTables(),
  ])
  let resolved = dedupeResolvedByBeian(rawRows.map((row) => resolveFund(row, indexes, strategySource)))
  resolved = await fillBeianFromPrivateFundInfo(resolved)
  resolved = resolved.filter(
    (r) => !isJunkTeamDataProductName(r.product_name) && !isBareManagerCompanyName(r.product_name),
  )
  resolved = mergeManualTeamDataProducts(resolved, manualProducts, indexes, strategySource)
  resolved = await overlayEmailNavByProductCode(resolved)
  resolved = await overlayManualTeamNav(resolved)
  resolved = await overlayFirstEntryDate(resolved)
  resolved = await overlayLatestUpdateMethod(resolved)
  resolved = await preferManualUploadEntryDate(resolved)
  resolvedListCache = { strategySource, rows: resolved, at: Date.now() }
  return resolved
}

export type TeamUpdateCode = {
  code: string
  method: "email" | "manual" | "fof99" | "other"
}

/** 更新方式 for every 团队数据 row, using the same list as 筛选全部为不限. */
export async function listTeamUpdateCodes(): Promise<TeamUpdateCode[]> {
  const rows = await loadResolvedTeamFunds("company")
  return rows.map((row) => {
    const source = row.product_source
    const method = source === TEAM_DATA_UPDATE_METHOD.email
      ? "email"
      : source === TEAM_DATA_UPDATE_METHOD.manual
        ? "manual"
        : source === TEAM_DATA_UPDATE_METHOD.fof99
          ? "fof99"
          : "other"
    return { code: row.beian_hao?.trim().toUpperCase() || "", method }
  })
}

export type TeamPageNavRow = {
  code: string
  name: string
  /** Product-page team NAV date. Empty when that side has no date. */
  team_nav_date: string
}

/** Team-data rows with the same page date the 数据概览 freshness buckets use. */
export async function listTeamPageNavRows(): Promise<TeamPageNavRow[]> {
  const resolved = await loadResolvedTeamFunds("company")
  const rows = await overlayFundPageLatestNavDate(resolved)
  return rows.map((row) => ({
    code: row.beian_hao?.trim().toUpperCase() || "",
    name: row.product_name.trim(),
    team_nav_date: isoDay(row.team_nav_date),
  }))
}

/**
 * 中间缺失超1/10 and 有异常 for the current list.
 * Saved flags answer the click. Products with no 备案号 still use a live scan.
 */
async function navSeriesFlagsForRows(rows: ResolvedFund[]): Promise<{
  gapped: Set<string>
  anomalyById: Map<string, NavAnomalyHit>
}> {
  const gapped = new Set<string>()
  const anomalyById = new Map<string, NavAnomalyHit>()
  const flagged: ResolvedFund[] = []
  const unflagged: ResolvedFund[] = []
  for (const row of rows) {
    if (row.beian_hao?.trim()) flagged.push(row)
    else unflagged.push(row)
  }
  if (flagged.length > 0) {
    const { loadStoredOrFreshNavSeriesFlags } = await import("@/lib/server/nav-series-flags-pg")
    const flags = await loadStoredOrFreshNavSeriesFlags(flagged.map((row) => {
      const beian = row.beian_hao!.trim()
      return {
        id: beian,
        beian_hao: beian,
        product_name: row.product_name,
        strategy_l1: row.strategy_l1,
        strategy_l2: row.strategy_l2,
        strategy_l3: row.strategy_l3,
        first_entry_date: row.first_entry_date || null,
        tipDate: isoDay(row.team_nav_date),
      }
    }))
    for (const row of flagged) {
      const key = row.beian_hao!.trim()
      if (flags.gapped.has(key)) gapped.add(row.id)
      const hit = flags.anomalyById.get(key)
      if (hit) anomalyById.set(row.id, hit)
    }
  }
  if (unflagged.length > 0) {
    const [extraGap, extraHits] = await Promise.all([
      loadProductIdsWithInteriorNavGap(unflagged),
      loadProductNavAnomalies(unflagged),
    ])
    for (const id of extraGap) gapped.add(id)
    for (const [id, hit] of extraHits) anomalyById.set(id, hit)
  }
  return { gapped, anomalyById }
}

export async function listTeamData(params: TeamDataListParams): Promise<{
  data: TeamDataListRow[]
  total: number
}> {
  const {
    page,
    pageSize,
    keyword,
    strategySource,
    strategyL1,
    strategyL2,
    strategyL3,
    elementsFilter = "all",
    navLagFilter = "all",
    navGapFilter = "all",
    navGapCauseFilter = "all",
    navAnomalyFilter = "all",
    navAnomalyCauseFilter = "all",
    productSourceFilter = "all",
    operationDateFilter = "all",
    inceptionNavFilter = "all",
    inceptionNavGapFilter = "all",
    navStartValueFilter = "all",
    navFrequencyFilter = "all",
    sort,
    sortDir,
  } = params

  let resolved = await loadResolvedTeamFunds(strategySource)

  if (keyword) {
    resolved = resolved.filter((r) => matchesTeamDataKeyword(r, keyword))
  }
  if (strategyL1) {
    resolved = resolved.filter((r) => matchesStrategyLevelFilter(r.strategy_l1, strategyL1))
  }
  if (strategyL2) {
    resolved = resolved.filter((r) => matchesStrategyLevelFilter(r.strategy_l2, strategyL2))
  }
  if (strategyL3) {
    resolved = resolved.filter((r) => (
      isStrategyUnconfigured(strategyL3)
        ? !String(r.strategy_l3 || "").trim()
        : matchesStrategyL3(r.strategy_l3, strategyL3)
    ))
  }

  if (elementsFilter === "missing" || elementsFilter === "present") {
    const beians = resolved.map((r) => r.beian_hao?.trim() || "").filter(Boolean)
    const withElements = await loadBeiansWithFundElements(beians)
    resolved = resolved.filter((r) => {
      const beian = r.beian_hao?.trim() || ""
      const has = !!beian && withElements.has(beian)
      return elementsFilter === "present" ? has : !has
    })
  }

  resolved = await overlayFundPageLatestNavDate(resolved)

  if (navLagFilter === "behind_2w" || navLagFilter === "within_2w") {
    const today = shanghaiToday()
    resolved = resolved.filter((r) => matchesNavLagFilter(r.team_nav_date, navLagFilter, today))
  }

  let gapDiagnosis = new Map<string, NavGapDiagnosis>()
  let anomalyHits = new Map<string, NavAnomalyHit>()
  const needsGap = navGapFilter === "interior_2w" || navGapFilter === "no_interior_2w"
  const needsAnomaly = navAnomalyFilter === "jump" || navAnomalyFilter === "no_jump"
  if (needsGap || needsAnomaly) {
    const flags = await navSeriesFlagsForRows(resolved)
    if (needsGap) {
      resolved = resolved.filter((r) => (
        navGapFilter === "interior_2w" ? flags.gapped.has(r.id) : !flags.gapped.has(r.id)
      ))
    }
    anomalyHits = flags.anomalyById
  }
  if (navGapFilter === "interior_2w" && navGapCauseFilter !== "all") {
    const filtered = await filterByNavGapCause(resolved, navGapCauseFilter)
    resolved = filtered.rows
    gapDiagnosis = filtered.diagnosis
  }

  if (navFrequencyFilter !== "all") {
    const frequencyById = await loadNavFrequencyByFundId(resolved)
    resolved = resolved.filter((row) => (frequencyById.get(row.id) ?? "无净值") === navFrequencyFilter)
  }

  if (needsAnomaly) {
    resolved = resolved.filter((r) => (
      navAnomalyFilter === "jump" ? anomalyHits.has(r.id) : !anomalyHits.has(r.id)
    ))
  }
  if (navAnomalyFilter === "jump" && navAnomalyCauseFilter !== "all") {
    const filtered = await filterByNavAnomalyCause(resolved, anomalyHits, navAnomalyCauseFilter)
    resolved = filtered.rows
    anomalyHits = filtered.hits
  }

  if (productSourceFilter !== "all") {
    const wanted = TEAM_DATA_PRODUCT_SOURCE[productSourceFilter]
    resolved = resolved.filter((r) => r.product_source === wanted)
  }

  let operationDateById = new Map<string, string>()
  if (operationDateFilter === "present" || operationDateFilter === "absent") {
    operationDateById = await operationDateByFundId(resolved)
    resolved = resolved.filter((r) => (
      operationDateFilter === "present" ? operationDateById.has(r.id) : !operationDateById.has(r.id)
    ))
  }

  let inceptionNavById = new Map<string, InceptionNavAlignment>()
  const sortByAlignment = sort === "nav_start_date" || sort === "nav_start_value" || sort === "inception_nav_gap_days"
  if (inceptionNavFilter !== "all" || sortByAlignment) {
    inceptionNavById = await loadInceptionNavAlignment(resolved)
    if (inceptionNavFilter === "match") {
      resolved = resolved.filter((r) => inceptionNavById.get(r.id)?.status === "match")
    } else if (inceptionNavFilter === "missing") {
      resolved = resolved.filter((r) => inceptionNavById.get(r.id)?.status === "missing")
    } else if (inceptionNavFilter === "mismatch") {
      resolved = resolved.filter((r) => {
        const hit = inceptionNavById.get(r.id)
        if (hit?.status !== "mismatch") return false
        if (inceptionNavGapFilter === "all") return true
        return matchesInceptionNavGap(hit.inception_date, hit.nav_start_date, inceptionNavGapFilter)
      })
    }
    if (navStartValueFilter !== "all") {
      resolved = resolved.filter((row) => (
        navStartValueBand(inceptionNavById.get(row.id)?.nav_start_value) === navStartValueFilter
      ))
    }
  }

  const effectiveSort = sort || "first_entry_date"
  const effectiveDir = sort ? sortDir : "DESC"
  const sortByProductPageNav = sort === "unit_nav" || sort === "nav_date"
  const inceptionById = sort === "inception_date"
    ? new Map(
        (await attachInceptionDates(resolved.map((row) => ({
          id: row.id,
          beian_hao: row.beian_hao,
          product_name: row.product_name,
          platform_nav: null,
          platform_nav_date: null,
          team_nav: null,
          team_nav_date: null,
          valuation_date: null,
          has_valuation: false,
          product_source: row.product_source,
          strategy_l1: row.strategy_l1,
          updated_at: null,
          first_entry_date: null,
          redeemed: false,
        })))).map((row) => [row.id, row.inception_date ?? null]),
      )
    : null
  const productPageNavById = sortByProductPageNav
    ? new Map(
        (await attachProductPageNav(resolved.map((row) => ({
          id: row.id,
          beian_hao: row.beian_hao,
          product_name: row.product_name,
          platform_nav: null,
          platform_nav_date: null,
          team_nav: row.team_nav || null,
          team_nav_date: row.team_nav_date || null,
          valuation_date: null,
          has_valuation: false,
          product_source: row.product_source,
          strategy_l1: row.strategy_l1,
          updated_at: row.updated_at || null,
          first_entry_date: row.first_entry_date || null,
          redeemed: false,
        })))).map((row) => [row.id, { unit_nav: row.unit_nav ?? null, nav_date: row.nav_date ?? null }]),
      )
    : null
  const alignmentSortFields = (id: string) => {
    const hit = inceptionNavById.get(id)
    return {
      nav_start_date: hit?.nav_start_date ?? null,
      nav_start_value: hit?.nav_start_value ?? null,
      inception_nav_gap_days: inceptionNavGapDays(hit?.inception_date ?? null, hit?.nav_start_date ?? null),
    }
  }
  const sorted = [...resolved].sort((a, b) =>
    compareRows(
      {
        ...a,
        platform_nav: null,
        platform_nav_date: null,
        valuation_date: null,
        has_valuation: false,
        first_entry_date: a.first_entry_date || null,
        redeemed: false,
        unit_nav: productPageNavById?.get(a.id)?.unit_nav ?? null,
        nav_date: productPageNavById?.get(a.id)?.nav_date ?? null,
        inception_date: inceptionById?.get(a.id) ?? null,
        ...alignmentSortFields(a.id),
      },
      {
        ...b,
        platform_nav: null,
        platform_nav_date: null,
        valuation_date: null,
        has_valuation: false,
        first_entry_date: b.first_entry_date || null,
        redeemed: false,
        unit_nav: productPageNavById?.get(b.id)?.unit_nav ?? null,
        nav_date: productPageNavById?.get(b.id)?.nav_date ?? null,
        inception_date: inceptionById?.get(b.id) ?? null,
        ...alignmentSortFields(b.id),
      },
      effectiveSort,
      effectiveDir,
    ),
  )

  const total = sorted.length
  const pageRows = sorted.slice((page - 1) * pageSize, page * pageSize)
  let data = await enrichPageRows(pageRows)
  if (navAnomalyFilter === "jump") {
    data = data.map((row) => ({
      ...row,
      nav_anomaly: anomalyHits.get(row.id) ?? null,
    }))
    if (data.some((row) => row.nav_anomaly && !row.nav_anomaly.cause)) {
      data = await attachNavAnomalyDiagnosis(data)
    }
  }
  if (navGapFilter === "interior_2w") {
    data = navGapCauseFilter === "all"
      ? await attachNavGapDiagnosis(data)
      : data.map((row) => ({
        ...row,
        nav_gap: gapDiagnosis.get(row.id) ?? null,
      }))
  }
  if (operationDateFilter === "present") {
    data = data.map((row) => ({
      ...row,
      operation_date: operationDateById.get(row.id) ?? null,
    }))
  }
  if (inceptionNavFilter !== "all") {
    data = data.map((row) => {
      const hit = inceptionNavById.get(row.id)
      return {
        ...row,
        inception_date: hit?.inception_date ?? null,
        nav_start_date: hit?.nav_start_date ?? null,
        nav_start_value: hit?.nav_start_value ?? null,
        inception_nav_match: hit?.status ?? "missing",
        inception_nav_gap_days: inceptionNavGapDays(hit?.inception_date ?? null, hit?.nav_start_date ?? null),
      }
    })
  }

  data = await attachProductPageNav(data)
  data = await attachInceptionDates(data)
  if (
    sort === "platform_nav" || sort === "platform_nav_date" || sort === "valuation_date"
    || sort === "unit_nav" || sort === "nav_date" || sort === "inception_date"
  ) {
    data = [...data].sort((a, b) => compareRows(a, b, sort, sortDir))
  }

  return { data, total }
}

export type TeamDataStatusSnapshot = {
  total: number
  beians: string[]
  /** Product-page team NAV date, aligned with `beians`. Empty when that side has no date. */
  navDates: string[]
  updateMethod: { email: number; manual: number; fof99: number; other: number }
  elements: { present: number; missing: number }
  operationDate: { present: number; absent: number }
  inception: { match: number; mismatch: number; missing: number }
  inceptionGap: Record<InceptionGapBucket, number>
  navGap: { interior: number; clear: number }
  anomaly: { jump: number; clear: number; source: number; rules: number; unknown: number }
  /** Recent cadence, same labels as the 净值频率 list filter. */
  navFrequency: Record<NavFrequencyLabel, number>
}

/**
 * Counts for 团队数据 with every list filter left at 不限.
 * Gap, anomaly, elements, 运作日期 and 成立对齐 use the same helpers as the list.
 */
export async function summarizeTeamDataStatus(): Promise<TeamDataStatusSnapshot> {
  const resolved = await loadResolvedTeamFunds("company")
  const rows = await overlayFundPageLatestNavDate(resolved)
  const beians = rows.map((row) => row.beian_hao?.trim() || "")
  const navDates = rows.map((row) => isoDay(row.team_nav_date))
  const lookupBeians = beians.filter(Boolean)
  const [withElements, operationDates, inception, gapped, anomalies, frequencyById] = await Promise.all([
    loadBeiansWithFundElements(lookupBeians),
    operationDateByFundId(rows),
    loadInceptionNavAlignment(rows),
    loadProductIdsWithInteriorNavGap(rows),
    loadProductNavAnomalies(rows),
    loadNavFrequencyByFundId(rows),
  ])

  const updateMethod = { email: 0, manual: 0, fof99: 0, other: 0 }
  const navFrequency = Object.fromEntries(NAV_FREQUENCY_OPTIONS.map((label) => [label, 0])) as Record<NavFrequencyLabel, number>
  const elements = { present: 0, missing: 0 }
  const operationDate = { present: 0, absent: 0 }
  const inceptionCounts = { match: 0, mismatch: 0, missing: 0 }
  const inceptionGap = emptyInceptionGapCounts()
  let interior = 0
  let jump = 0

  for (const row of rows) {
    if (row.product_source === TEAM_DATA_UPDATE_METHOD.email) updateMethod.email += 1
    else if (row.product_source === TEAM_DATA_UPDATE_METHOD.manual) updateMethod.manual += 1
    else if (row.product_source === TEAM_DATA_UPDATE_METHOD.fof99) updateMethod.fof99 += 1
    else updateMethod.other += 1

    const beian = row.beian_hao?.trim() || ""
    if (beian && withElements.has(beian)) elements.present += 1
    else elements.missing += 1

    if (operationDates.has(row.id)) operationDate.present += 1
    else operationDate.absent += 1

    const aligned = inception.get(row.id)
    const status = aligned?.status ?? "missing"
    inceptionCounts[status] += 1
    if (status === "mismatch" && aligned) {
      const gaps: InceptionGapBucket[] = ["w2", "w2_m1", "m1_3", "m3_6", "m6_12", "over_y1"]
      for (const gap of gaps) {
        if (matchesInceptionNavGap(aligned.inception_date, aligned.nav_start_date, gap)) {
          inceptionGap[gap] += 1
          break
        }
      }
    }

    if (gapped.has(row.id)) interior += 1
    if (anomalies.has(row.id)) jump += 1
    navFrequency[frequencyById.get(row.id) ?? "无净值"] += 1
  }

  const anomaly = { jump, clear: rows.length - jump, source: 0, rules: 0, unknown: 0 }
  if (jump > 0) {
    const diagnosed = await attachNavAnomalyDiagnosis(rows.filter((row) => anomalies.has(row.id)).map((row) => ({
      id: row.id,
      beian_hao: row.beian_hao,
      product_name: row.product_name,
      nav_anomaly: anomalies.get(row.id) ?? null,
    })))
    for (const row of diagnosed) {
      const cause = row.nav_anomaly?.cause
      if (cause === "source") anomaly.source += 1
      else if (cause === "rules") anomaly.rules += 1
      else anomaly.unknown += 1
    }
  }

  return {
    total: rows.length,
    beians,
    navDates,
    updateMethod,
    elements,
    operationDate,
    inception: inceptionCounts,
    inceptionGap,
    navGap: { interior, clear: rows.length - interior },
    anomaly,
    navFrequency,
  }
}
