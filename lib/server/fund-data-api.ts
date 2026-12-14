/**
 * FOF99-shaped read API over our internal fund tables.
 * Used by /ma/api/fund-data/* and the fund-data MCP server.
 */

import { query } from "@/lib/db"
import {
  PRIVATE_FUND_TYPE_AMAC_VALUES,
  PRIVATE_FUND_TYPE_NAME_PATTERN,
  PRIVATE_FUND_TYPES_USING_FUTURES_TABLE,
  PRIVATE_FUND_WORKING_STATE_AMAC,
  type PrivateFundTypeLabel,
  type PrivateFundWorkingState,
} from "@/lib/ma/private-fund-type-filter"
import { lookupAmacFundMetadata } from "@/lib/server/amac-fund-metadata"
import {
  queryAmacFund,
  queryAmacFundSearch,
  queryAmacManager,
  queryAmacManagerFunds,
  type AmacCall,
} from "@/lib/server/fund-data-amac"
import {
  loadBasicinfoTrackByBeianKeys,
  resolveFundElementsBeianKeys,
} from "@/lib/server/fund-elements-lookup"
import { sqlPreferAmacOfficialName } from "@/lib/server/fund-name-match"
import {
  loadResolvedFundStrategies,
  sqlType6LatestStrategyJoin,
} from "@/lib/server/fund-strategy-resolve"
import {
  lookupManagerByRegistrationNo,
  lookupManagerForDetail,
} from "@/lib/server/private-fund-manager-query"
import { normalizeRegisterCode } from "@/lib/server/fund-picker-search"
import { searchPrivateFundProductsForFastPicker } from "@/lib/server/private-fund-product-search"
import type { ShareClassLetter } from "@/lib/server/share-class-product"
import {
  incompleteWindows,
  nameBindsToQuery,
  nameMatchScore,
  navScopeFor,
  parseCompareSubject,
  shareClassParentCandidates,
  teamStrategyLabel,
} from "@/lib/server/compare-funds"
import {
  PRICE_BULK_DEFAULT,
  PRICE_BULK_MAX,
  familySearchText,
  fundFamilyName,
  isTestFundProduct,
  listedPriceFields,
  nextPriceDate,
  nullFirstPriceChange,
  pagePricePoints,
  parsePriceBulkCursor,
  priceBulkCursor,
  priceChangePercent,
  priceCodeCandidates,
  sameFundFamily,
} from "@/lib/server/fund-price-identity"

export type FundDataOk<T> = { error_code: 0; msg: "success"; data: T }
export type FundDataErr = { error_code: number; msg: string; data: null }
export type FundDataEnvelope<T> = FundDataOk<T> | FundDataErr

export function fundDataOk<T>(data: T): FundDataOk<T> {
  return { error_code: 0, msg: "success", data }
}

export function fundDataErr(errorCode: number, msg: string): FundDataErr {
  return { error_code: errorCode, msg, data: null }
}

const FOF99_FUND_TYPE_TO_LABEL: Record<number, PrivateFundTypeLabel> = {
  2: "私募证券基金",
  3: "券商资管",
  12: "券商资管",
  5: "保险资管",
  6: "信托产品",
  13: "信托产品",
  8: "公募专户",
  16: "公募专户",
  9: "期货资管",
  17: "期货资管",
  14: "私募资产配置基金",
}

const AMAC_TYPE_TO_FOF99: Record<string, number> = {
  私募证券投资基金: 2,
  证券公司及其子公司的资产管理计划: 3,
  保险公司及其子公司的资产管理计划: 5,
  信托计划: 6,
  基金专户: 8,
  期货公司及其子公司的资产管理计划: 9,
  期货公司集合资管产品: 9,
  私募资产配置基金: 14,
}

const FOF99_STATE_TO_LABEL: Record<number, PrivateFundWorkingState> = {
  1: "正常运作",
  2: "正常清算",
  3: "提前清算",
  4: "延期清算",
  5: "投顾协议已终止",
  6: "非正常清算",
}

const AMAC_STATE_TO_FOF99: Record<string, number> = {
  正在运作: 1,
  正常运作: 1,
  正常清算: 2,
  提前清算: 3,
  延期清算: 4,
  投顾协议已终止: 5,
  已终止: 5,
  非正常清算: 6,
  已注销: 6,
}

const PRICE_ORDER_BY: Record<string, string> = {
  price_date: "price_date",
  nav: "nav",
  cumulative_nav: "cumulative_nav",
  cumulative_nav_withdrawal: "cum_nav_withdrawal",
  price_change: "price_change",
}

const LIST_ORDER_BY: Record<string, string> = {
  price_date: "latest_nav_date",
  inception_date: "inception_date",
  price_nav: "latest_nav",
  price_cnw: "latest_nav",
  price_cw_nav: "latest_nav",
  price_change: "ret_1w",
  product_name: "product_name",
  ret_1w: "ret_1w",
  ret_1m: "ret_1m",
  ret_3m: "ret_3m",
  ret_6m: "ret_6m",
  ret_1y: "ret_1y",
  sharpe_1y: "sharpe_1y",
  calmar_1y: "calmar_1y",
}

const UNLIMITED_STRATEGY = new Set(["", "不限", "全部", "*"])

function isUnlimited(value: string | null | undefined): boolean {
  return UNLIMITED_STRATEGY.has(String(value ?? "").trim())
}

function parseIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null
  const normalized = raw.trim().replace(/\//g, "-")
  const m = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (!m) return null
  const yyyy = m[1]
  const mm = m[2].padStart(2, "0")
  const dd = m[3].padStart(2, "0")
  return `${yyyy}-${mm}-${dd}`
}

function parseOrderAsc(order: string | number | null | undefined): boolean {
  return String(order ?? "1") === "1"
}

function toNum(value: unknown): number | null {
  if (value == null || value === "") return null
  const n = typeof value === "number" ? value : parseFloat(String(value))
  return Number.isFinite(n) ? n : null
}

function fmtDate(value: unknown): string {
  if (value == null) return ""
  return String(value).slice(0, 10)
}

function parseIntParam(raw: string | number | null | undefined, fallback: number): number {
  const n = typeof raw === "number" ? raw : parseInt(String(raw ?? ""), 10)
  return Number.isFinite(n) ? n : fallback
}

function splitRegCodes(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(/[,，;\s]+/)) {
    const code = part.trim()
    if (!code) continue
    const key = code.toUpperCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(code)
  }
  return out
}

function fof99FundType(amacType: string | null | undefined): number {
  const key = String(amacType ?? "").trim()
  return AMAC_TYPE_TO_FOF99[key] ?? 2
}

function fof99FundState(amacState: string | null | undefined): number {
  const key = String(amacState ?? "").trim()
  return AMAC_STATE_TO_FOF99[key] ?? 0
}

type ExactBeianRow = { beian_hao: string; product_name: string | null }

async function exactBeianRow(code: string): Promise<ExactBeianRow | null> {
  const rows = await query<ExactBeianRow>(
    `SELECT beian_hao, product_name FROM (
       SELECT beian_hao, product_name FROM private_fund_info WHERE UPPER(BTRIM(beian_hao)) = UPPER($1)
       UNION ALL
       SELECT beian_hao, product_name FROM private_fund_info_bfl WHERE UPPER(BTRIM(beian_hao)) = UPPER($1)
     ) t
     LIMIT 1`,
    [code],
  ).catch(() => [])
  const row = rows[0]
  if (!row?.beian_hao) return null
  return { beian_hao: row.beian_hao, product_name: row.product_name }
}

export type FundQueryLookup = {
  registerNumber: string
  shareClass: ShareClassLetter | null
  navScope: "self" | "parent"
  match: "exact_code" | "share_parent" | "name"
  matchScore: number
  fundName: string | null
}

function lookupFromRow(
  row: ExactBeianRow,
  shareClass: ShareClassLetter | null,
  match: FundQueryLookup["match"],
  matchScore: number,
  navScope: "self" | "parent",
): FundQueryLookup {
  return {
    registerNumber: row.beian_hao,
    shareClass,
    navScope,
    match,
    matchScore,
    fundName: row.product_name,
  }
}

/** Exact 备案号, or the parent fund when the code is that parent's A/B/C share. No prefix match. */
async function lookupExactOrParent(code: string): Promise<FundQueryLookup | null> {
  const exact = await exactBeianRow(code)
  if (exact) return lookupFromRow(exact, null, "exact_code", 1, "self")

  const parents = shareClassParentCandidates(code)
  if (!parents) return null
  for (const parent of parents.parents) {
    const hit = await exactBeianRow(parent)
    if (!hit) continue
    return lookupFromRow(hit, parents.letter, "share_parent", 1, "parent")
  }
  return null
}

async function bindPickerHit(
  hit: { beian_hao?: string | null; product_name?: string | null; short_name?: string | null },
  searchName: string,
  shareClass: ShareClassLetter | null,
): Promise<FundQueryLookup | null> {
  const beian = hit.beian_hao?.trim()
  const name = hit.product_name?.trim()
  if (!beian || !name) return null
  if (!nameBindsToQuery(searchName, name, hit.short_name)) return null
  const score = nameMatchScore(searchName, name, hit.short_name) ?? 0.85

  const exact = await exactBeianRow(beian)
  if (exact) {
    const productName = exact.product_name || name
    if (!nameBindsToQuery(searchName, productName, hit.short_name)) return null
    return lookupFromRow(
      { beian_hao: exact.beian_hao, product_name: productName },
      shareClass,
      "name",
      score,
      navScopeFor(shareClass, productName),
    )
  }

  const normalized = normalizeRegisterCode(beian)
  const parents = normalized ? shareClassParentCandidates(normalized) : null
  if (!parents) return null
  for (const parent of parents.parents) {
    const row = await exactBeianRow(parent)
    if (!row) continue
    const productName = row.product_name || name
    if (!nameBindsToQuery(searchName, productName, hit.short_name)) continue
    return lookupFromRow(
      { beian_hao: row.beian_hao, product_name: productName },
      shareClass ?? parents.letter,
      "name",
      score,
      "parent",
    )
  }
  return null
}

/** Same resolver fund/search and fund/info use. A code never falls through to a prefix search. */
export async function lookupFundQueryHits(raw: string): Promise<FundQueryLookup[]> {
  const queryText = raw.trim()
  if (!queryText) return []
  const code = normalizeRegisterCode(queryText)
  if (code) {
    const one = await lookupExactOrParent(code)
    return one ? [one] : []
  }

  const parsed = parseCompareSubject(queryText)
  const searchName = parsed.baseName || queryText
  const hits = await searchPrivateFundProductsForFastPicker(searchName, 8).catch(() => [])
  const out: FundQueryLookup[] = []
  const seen = new Set<string>()
  for (const hit of hits) {
    const resolved = await bindPickerHit(hit, searchName, parsed.shareClass)
    if (!resolved) continue
    const key = resolved.registerNumber.toUpperCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(resolved)
  }
  return out
}

export async function lookupFundQuery(raw: string): Promise<FundQueryLookup | null> {
  const hits = await lookupFundQueryHits(raw)
  return hits[0] ?? null
}

export async function resolveFundRegCode(raw: string): Promise<string | null> {
  const identity = await resolvePriceIdentity(raw)
  return identity?.priceRegCode ?? null
}

export type PriceIdentity = {
  queried: string
  registerNumber: string
  fundName: string
  priceRegCode: string
  parentRegCode: string
  shareClass: ShareClassLetter | null
  navScope: "self" | "parent"
}

async function codesWithNav(codes: string[]): Promise<Set<string>> {
  const unique = Array.from(new Set(codes.map((code) => code.trim().toUpperCase()).filter(Boolean)))
  if (unique.length === 0) return new Set()
  const rows = await query<{ beian_hao: string }>(
    `SELECT UPPER(BTRIM(beian_hao)) AS beian_hao
     FROM private_fund_info
     WHERE UPPER(BTRIM(beian_hao)) = ANY($1::text[])
       AND latest_nav IS NOT NULL`,
    [unique],
  ).catch(() => [] as { beian_hao: string }[])
  return new Set(rows.map((row) => row.beian_hao.toUpperCase()))
}

async function siblingSeriesCode(fundName: string, candidates: string[]): Promise<string | null> {
  if (fundFamilyName(fundName).length < 4) return null
  const hits = await searchPrivateFundProductsForFastPicker(fundName, 12).catch(() => [])
  const codes: string[] = []
  const seen = new Set<string>()
  for (const hit of hits) {
    const name = hit.product_name?.trim()
    const code = hit.beian_hao?.trim().toUpperCase()
    if (!name || !code || seen.has(code)) continue
    if (!sameFundFamily(fundName, name)) continue
    seen.add(code)
    codes.push(code)
  }
  if (codes.length === 0) return null
  const withNav = await codesWithNav(codes)
  const navCodes = codes.filter((code) => withNav.has(code))
  const preferred = candidates.map((code) => code.toUpperCase()).filter((code) => withNav.has(code))
  if (preferred.length > 0) return preferred[0]
  if (navCodes.length === 1) return navCodes[0]
  const sPrefixed = navCodes.filter((code) => code.startsWith("S"))
  if (sPrefixed.length === 1) return sPrefixed[0]
  return null
}

function shareClassForPrice(
  queryCode: string,
  lookup: FundQueryLookup,
  priceRegCode: string,
): ShareClassLetter | null {
  if (lookup.shareClass) return lookup.shareClass
  const normalized = normalizeRegisterCode(queryCode) || queryCode.trim().toUpperCase()
  const parents = shareClassParentCandidates(normalized)
  if (!parents) return null
  if (parents.parents.some((parent) => parent.toUpperCase() === priceRegCode.toUpperCase())) return parents.letter
  return null
}

/** Code /price will accept, including share-class parents and a same-name sibling series. */
export async function resolvePriceIdentity(raw: string): Promise<PriceIdentity | null> {
  const queryText = raw.trim()
  if (!queryText || isTestFundProduct(queryText, queryText)) return null
  const lookup = await lookupFundQuery(queryText)
  if (!lookup) return null
  if (isTestFundProduct(lookup.fundName, lookup.registerNumber) || isTestFundProduct(lookup.fundName, queryText)) {
    return null
  }

  const candidates: string[] = []
  const add = (code: string) => {
    const next = code.trim().toUpperCase()
    if (next && !candidates.includes(next)) candidates.push(next)
  }
  for (const code of priceCodeCandidates(queryText)) add(code)
  for (const code of priceCodeCandidates(lookup.registerNumber)) add(code)

  const withNav = await codesWithNav(candidates)
  let series = candidates.find((code) => withNav.has(code)) ?? null
  if (!series) {
    const probe = Array.from(new Set([candidates[0], lookup.registerNumber.toUpperCase()].filter(Boolean)))
    for (const code of probe.slice(0, 2)) {
      const rows = await loadPublishedNavSeries(code)
      if (publishedRowsToPoints(rows).length > 0) {
        series = code
        break
      }
    }
  }
  if (!series && lookup.fundName) series = await siblingSeriesCode(lookup.fundName, candidates)

  const priceRegCode = (series ?? lookup.registerNumber).toUpperCase()
  const shareClass = shareClassForPrice(queryText, lookup, priceRegCode)
  const normalized = normalizeRegisterCode(queryText) || queryText.toUpperCase()
  const parents = shareClassParentCandidates(normalized)
  const parentFromTier = parents?.parents.find((parent) => parent.toUpperCase() === priceRegCode) ?? parents?.parents[0]
  const parentRegCode = shareClass && parentFromTier
    ? parentFromTier
    : priceRegCode === lookup.registerNumber.toUpperCase()
      ? lookup.registerNumber.toUpperCase()
      : priceRegCode
  const navScope: "self" | "parent" =
    priceRegCode !== lookup.registerNumber.toUpperCase() || lookup.navScope === "parent" ? "parent" : "self"

  return {
    queried: queryText,
    registerNumber: lookup.registerNumber,
    fundName: lookup.fundName || lookup.registerNumber,
    priceRegCode,
    parentRegCode,
    shareClass,
    navScope,
  }
}

type InfoCoreRow = {
  beian_hao: string
  product_name: string | null
  short_name: string | null
  manager: string | null
  inception_date: string | null
  latest_nav: string | null
  latest_nav_date: string | null
  ret_1w: string | null
  ret_1m: string | null
  ret_3m: string | null
  ret_6m: string | null
  ret_1y: string | null
  sharpe_1y: string | null
  calmar_1y: string | null
  amac_fund_name: string | null
  amac_manager: string | null
  amac_mandator: string | null
  amac_establish: string | null
  amac_puton: string | null
  amac_fund_type: string | null
  amac_working_state: string | null
}

type TrackRow = {
  fund_name: string | null
  fund_short_name: string | null
  advisor: string | null
  inception_date: string | null
  puton_date: string | null
  mandator_name: string | null
  open_day: string | null
  is_temporary_open: number | null
  fee_purchase: string | null
  add_amount: string | null
  fee_redeem: string | null
  precautious_line: string | null
  closed_period: string | null
  stop_line: string | null
  fee_manage_rate: string | null
  fee_trust: string | null
  fee_manage: string | null
  fee_admin_service: string | null
  fee_pay: string | null
  manager_names: string | null
}

async function loadInfoCore(beianHao: string): Promise<InfoCoreRow | null> {
  const nameExpr = sqlPreferAmacOfficialName("i.product_name", "a.fund_name")
  const rows = await query<InfoCoreRow>(
    `SELECT
       i.beian_hao,
       ${nameExpr} AS product_name,
       b.short_name,
       COALESCE(NULLIF(BTRIM(i.manager), ''), NULLIF(BTRIM(a.manager_name), '')) AS manager,
       i.inception_date::text AS inception_date,
       i.latest_nav::text AS latest_nav,
       i.latest_nav_date::text AS latest_nav_date,
       i.ret_1w::text AS ret_1w,
       i.ret_1m::text AS ret_1m,
       i.ret_3m::text AS ret_3m,
       i.ret_6m::text AS ret_6m,
       i.ret_1y::text AS ret_1y,
       i.sharpe_1y::text AS sharpe_1y,
       i.calmar_1y::text AS calmar_1y,
       NULLIF(BTRIM(a.fund_name), '') AS amac_fund_name,
       NULLIF(BTRIM(a.manager_name), '') AS amac_manager,
       NULLIF(BTRIM(a.mandator_name), '') AS amac_mandator,
       a.establish_date::text AS amac_establish,
       a.put_on_record_date::text AS amac_puton,
       NULLIF(BTRIM(a.fund_type), '') AS amac_fund_type,
       NULLIF(BTRIM(a.working_state), '') AS amac_working_state
     FROM private_fund_info i
     LEFT JOIN amac_private_funds a ON UPPER(BTRIM(a.fund_no)) = UPPER(BTRIM(i.beian_hao))
     LEFT JOIN private_fund_info_bfl b ON UPPER(BTRIM(b.beian_hao)) = UPPER(BTRIM(i.beian_hao))
     WHERE UPPER(BTRIM(i.beian_hao)) = UPPER($1)
     LIMIT 1`,
    [beianHao],
  ).catch(() => [])
  if (rows[0]) return rows[0]

  const bfl = await query<InfoCoreRow>(
    `SELECT
       b.beian_hao,
       b.product_name,
       b.short_name,
       NULLIF(BTRIM(b.investment_advisor), '') AS manager,
       b.inception_date::text AS inception_date,
       NULL::text AS latest_nav,
       NULL::text AS latest_nav_date,
       NULL::text AS ret_1w,
       NULL::text AS ret_1m,
       NULL::text AS ret_3m,
       NULL::text AS ret_6m,
       NULL::text AS ret_1y,
       NULL::text AS sharpe_1y,
       NULL::text AS calmar_1y,
       NULLIF(BTRIM(a.fund_name), '') AS amac_fund_name,
       NULLIF(BTRIM(a.manager_name), '') AS amac_manager,
       NULLIF(BTRIM(a.mandator_name), '') AS amac_mandator,
       a.establish_date::text AS amac_establish,
       a.put_on_record_date::text AS amac_puton,
       NULLIF(BTRIM(a.fund_type), '') AS amac_fund_type,
       NULLIF(BTRIM(a.working_state), '') AS amac_working_state
     FROM private_fund_info_bfl b
     LEFT JOIN amac_private_funds a ON UPPER(BTRIM(a.fund_no)) = UPPER(BTRIM(b.beian_hao))
     WHERE UPPER(BTRIM(b.beian_hao)) = UPPER($1)
     LIMIT 1`,
    [beianHao],
  ).catch(() => [])
  return bfl[0] ?? null
}

async function loadTrackRow(beianHao: string): Promise<TrackRow | null> {
  try {
    const keys = await resolveFundElementsBeianKeys(beianHao)
    const rows = await loadBasicinfoTrackByBeianKeys<TrackRow>(
      keys,
      `SELECT fund_name, fund_short_name, advisor,
              inception_date::text, puton_date::text, mandator_name,
              open_day, is_temporary_open,
              fee_purchase, add_amount, fee_redeem,
              precautious_line, closed_period, stop_line,
              fee_manage_rate::text, fee_trust, fee_manage,
              fee_admin_service, fee_pay, manager_names
       FROM basicinfo_bfl_track`,
    )
    return rows[0] ?? null
  } catch {
    return null
  }
}

function parseManagerNames(raw: string | null | undefined): { name: string; id: string }[] {
  const text = String(raw ?? "").trim()
  if (!text) return []
  return text
    .split(/[,，;；、|/]+/)
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => ({ name, id: "" }))
}

export type CompareFundRecord = {
  register_number: string
  fund_name: string
  manager: string
  inception_date: string | null
  latest_nav: number | null
  latest_nav_date: string | null
  ret_1w: number | null
  ret_1m: number | null
  ret_3m: number | null
  ret_6m: number | null
  ret_1y: number | null
  sharpe_1y: number | null
  calmar_1y: number | null
  strategy_l1: string | null
  strategy_l2: string | null
  strategy_l3: string | null
}

/** fund/view metrics plus the team strategy fields. Empty team strategy stays empty. */
export async function loadCompareFundRecord(registerNumber: string): Promise<CompareFundRecord | null> {
  const [core, strategies] = await Promise.all([
    loadInfoCore(registerNumber),
    loadResolvedFundStrategies(registerNumber).catch(() => null),
  ])
  if (!core && !strategies) return null
  const team = strategies?.team
  return {
    register_number: core?.beian_hao || strategies?.beian_hao || registerNumber,
    fund_name: core?.product_name?.trim() || strategies?.product_name?.trim() || registerNumber,
    manager: core?.manager?.trim() || "",
    inception_date: fmtDate(core?.inception_date) || null,
    latest_nav: toNum(core?.latest_nav),
    latest_nav_date: fmtDate(core?.latest_nav_date) || null,
    ret_1w: toNum(core?.ret_1w),
    ret_1m: toNum(core?.ret_1m),
    ret_3m: toNum(core?.ret_3m),
    ret_6m: toNum(core?.ret_6m),
    ret_1y: toNum(core?.ret_1y),
    sharpe_1y: toNum(core?.sharpe_1y),
    calmar_1y: toNum(core?.calmar_1y),
    strategy_l1: team?.l1 ?? null,
    strategy_l2: team?.l2 ?? null,
    strategy_l3: team?.l3 ?? null,
  }
}

export async function getFundInfo(regCode: string): Promise<FundDataEnvelope<Record<string, unknown>>> {
  const identity = await resolvePriceIdentity(regCode)
  if (!identity) return fundDataErr(2, `fund not found: ${regCode}`)
  const resolved = identity.registerNumber

  const [core, track, strategies, amac] = await Promise.all([
    loadInfoCore(resolved),
    loadTrackRow(resolved),
    loadResolvedFundStrategies(resolved).catch(() => null),
    lookupAmacFundMetadata(resolved).catch(() => null),
  ])
  if (!core && !track && !amac) return fundDataErr(2, `fund not found: ${regCode}`)

  const fundName =
    track?.fund_name?.trim() ||
    amac?.fund_name?.trim() ||
    core?.amac_fund_name?.trim() ||
    core?.product_name?.trim() ||
    resolved
  const advisor =
    track?.advisor?.trim() ||
    core?.manager?.trim() ||
    amac?.manager_name?.trim() ||
    core?.amac_manager?.trim() ||
    ""
  const mandator =
    track?.mandator_name?.trim() ||
    amac?.mandator_name?.trim() ||
    core?.amac_mandator?.trim() ||
    ""

  return fundDataOk({
    fund_name: fundName,
    fund_short_name: track?.fund_short_name?.trim() || core?.short_name?.trim() || "",
    fund_type: fof99FundType(core?.amac_fund_type),
    fund_type_name: core?.amac_fund_type || "",
    advisor,
    advisor2: advisor,
    register_number: resolved,
    share_class: identity.shareClass,
    nav_scope: identity.navScope,
    price_reg_code: identity.priceRegCode,
    parent_reg_code: identity.parentRegCode,
    inception_date: fmtDate(track?.inception_date || core?.inception_date || amac?.establish_date || core?.amac_establish),
    puton_date: fmtDate(track?.puton_date || amac?.put_on_record_date || core?.amac_puton),
    mandator_name: mandator,
    managers: parseManagerNames(track?.manager_names),
    FundsBase: {
      open_day: track?.open_day ?? "",
      is_temporary_open: track?.is_temporary_open ?? 0,
      fee_purchase: track?.fee_purchase ?? "",
      add_amount: track?.add_amount ?? "",
      fee_redeem: track?.fee_redeem ?? "",
      precautious_line: track?.precautious_line ?? "",
      closed_period: track?.closed_period ?? "",
      stop_line: track?.stop_line ?? "",
      fee_manage_rate: toNum(track?.fee_manage_rate) ?? 0,
      fee_trust: track?.fee_trust ?? "",
      fee_manage: track?.fee_manage ?? "",
      fee_admin_service: track?.fee_admin_service ?? "",
      fee_pay: track?.fee_pay ?? "",
      scale: amac?.mgmt_scale ?? "",
      register_code: amac?.registration_no ?? "",
    },
    strategy: {
      company: {
        strategy_one: strategies?.company.l1 ?? "",
        strategy_two: strategies?.company.l2 ?? "",
        strategy_three: strategies?.company.l3 ?? "",
      },
      platform: {
        strategy_one: strategies?.platform.l1 ?? "",
        strategy_two: strategies?.platform.l2 ?? "",
        strategy_three: strategies?.platform.l3 ?? "",
      },
    },
    latest_nav: toNum(core?.latest_nav),
    latest_nav_date: fmtDate(core?.latest_nav_date),
    fund_state: fof99FundState(core?.amac_working_state),
    fund_state_name: core?.amac_working_state || "",
  })
}

export type FundPricePoint = {
  nav: number | null
  cumulative_nav_withdrawal: number | null
  cumulative_nav: number | null
  price_change: number | null
  price_date: string
  reg_code?: string
}

type PublishedNavRow = {
  price_date: string
  nav: string | null
  cumulative_nav: string | null
  cum_nav_withdrawal: string | null
  price_change: string | null
}

/**
 * Same series as the product page: 火富牛, 分组/好买, 托管邮件, and the detail cache.
 * `private_fund_nav` alone is empty for products such as SQX078 (特夫郁金香全量化).
 */
async function loadPublishedNavSeries(beianHao: string): Promise<PublishedNavRow[]> {
  const { getDetailNavCache, isDetailNavCacheFresh } = await import(
    "@/lib/server/fund-detail-nav-cache-pg"
  )
  const [cached, tipRows] = await Promise.all([
    getDetailNavCache(beianHao).catch(() => null),
    query<{ latest_nav_date: string | null }>(
      `SELECT latest_nav_date::text AS latest_nav_date
       FROM private_fund_info
       WHERE UPPER(BTRIM(beian_hao)) = UPPER($1)
       LIMIT 1`,
      [beianHao],
    ).catch(() => [] as { latest_nav_date: string | null }[]),
  ])
  const infoTip = tipRows[0]?.latest_nav_date?.slice(0, 10) ?? null
  const cacheBeian = (cached?.beian_hao ?? "").trim().toUpperCase()
  if (
    cached
    && cacheBeian === beianHao.trim().toUpperCase()
    && isDetailNavCacheFresh(cached, null, infoTip)
  ) {
    return presentPublishedNav(beianHao, cached.nav_series)
  }

  const { resolveFundNames } = await import("@/lib/server/fund-nav-series")
  const { loadDetailNavSeriesFast } = await import("@/lib/server/fund-detail-fast-path")
  const names = await resolveFundNames(beianHao)
  return presentPublishedNav(
    beianHao,
    await loadDetailNavSeriesFast({
      beian_hao: beianHao,
      product_name: names.product_name,
      short_name: names.short_name,
    }),
  )
}

async function presentPublishedNav(beianHao: string, rows: PublishedNavRow[]): Promise<PublishedNavRow[]> {
  const { collapseSeriesIfFof99Weekly } = await import("@/lib/server/fof99-weekly-nav")
  const shown = await collapseSeriesIfFof99Weekly(beianHao, rows)
  return shown.rows
}

function publishedRowsToPoints(rows: PublishedNavRow[], regCode?: string): FundPricePoint[] {
  const out: FundPricePoint[] = []
  for (const row of rows) {
    const nav = toNum(row.nav)
    const priceDate = fmtDate(row.price_date)
    if (nav == null || nav <= 0 || !priceDate) continue
    out.push({
      nav,
      cumulative_nav_withdrawal: toNum(row.cum_nav_withdrawal),
      cumulative_nav: toNum(row.cumulative_nav),
      price_change: priceChangePercent(row.price_change),
      price_date: priceDate,
      ...(regCode ? { reg_code: regCode } : {}),
    })
  }
  return out
}

function priceSortValue(point: FundPricePoint, orderBy: string): number | string {
  if (orderBy === "price_date") return point.price_date
  if (orderBy === "cumulative_nav") return point.cumulative_nav ?? 0
  if (orderBy === "cum_nav_withdrawal") return point.cumulative_nav_withdrawal ?? 0
  if (orderBy === "price_change") return point.price_change ?? 0
  return point.nav ?? 0
}

function sortPricePoints(points: FundPricePoint[], orderBy: string, asc: boolean): FundPricePoint[] {
  return [...points].sort((a, b) => {
    const av = priceSortValue(a, orderBy)
    const bv = priceSortValue(b, orderBy)
    if (av < bv) return asc ? -1 : 1
    if (av > bv) return asc ? 1 : -1
    if (a.price_date < b.price_date) return asc ? -1 : 1
    if (a.price_date > b.price_date) return asc ? 1 : -1
    return 0
  })
}

function latestPointOnOrBefore(points: FundPricePoint[], onDate: string | null): FundPricePoint | null {
  let best: FundPricePoint | null = null
  for (const point of points) {
    if (onDate && point.price_date > onDate) continue
    if (!best || point.price_date >= best.price_date) best = point
  }
  return best
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      out[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return out
}

export type PriceSeriesMeta = {
  series_reg_code: string
  queried_reg_code: string
  price_reg_code: string
  parent_reg_code: string
  share_class: ShareClassLetter | null
  fund_name: string
  truncated: boolean
  next_start_date: string | null
}

export type PriceSeriesEnvelope = FundDataOk<FundPricePoint[]> & PriceSeriesMeta

async function chronologicalPricePoints(
  identity: PriceIdentity,
  start: string | null,
  end: string | null,
): Promise<FundPricePoint[]> {
  const rows = await loadPublishedNavSeries(identity.priceRegCode)
  const stamped = nullFirstPriceChange(publishedRowsToPoints(rows, identity.priceRegCode))
  return stamped.filter((point) => {
    if (start && point.price_date < start) return false
    if (end && point.price_date > end) return false
    return true
  })
}

function priceSeriesSummary(points: FundPricePoint[]) {
  const rows = points.filter((point) => point.nav != null && point.nav > 0 && point.price_date)
  if (rows.length === 0) {
    return {
      points: 0,
      start_date: null,
      end_date: null,
      start_nav: null,
      latest_nav: null,
      max_nav: null,
      max_nav_date: null,
      max_drawdown_pct: null,
      max_drawdown_peak_date: null,
      max_drawdown_trough_date: null,
      return_pct: null,
    }
  }
  const first = rows[0]
  const last = rows[rows.length - 1]
  let peak = first.nav as number
  let peakDate = first.price_date
  let maxNav = peak
  let maxDate = peakDate
  let maxDd = 0
  let ddPeakDate = peakDate
  let ddTroughDate = peakDate
  for (const row of rows) {
    const nav = row.nav as number
    if (nav > maxNav) {
      maxNav = nav
      maxDate = row.price_date
    }
    if (nav >= peak) {
      peak = nav
      peakDate = row.price_date
    }
    const dd = peak > 0 ? (peak - nav) / peak : 0
    if (dd > maxDd) {
      maxDd = dd
      ddPeakDate = peakDate
      ddTroughDate = row.price_date
    }
  }
  const startNav = first.nav as number
  const latest = last.nav as number
  return {
    points: rows.length,
    start_date: first.price_date,
    end_date: last.price_date,
    start_nav: startNav,
    latest_nav: latest,
    max_nav: maxNav,
    max_nav_date: maxDate,
    max_drawdown_pct: Math.round(maxDd * 10000) / 100,
    max_drawdown_peak_date: ddPeakDate,
    max_drawdown_trough_date: ddTroughDate,
    return_pct: startNav > 0 ? Math.round(((latest / startNav) - 1) * 10000) / 100 : null,
  }
}

function seriesMeta(identity: PriceIdentity, truncated: boolean, nextStart: string | null): PriceSeriesMeta {
  return {
    series_reg_code: identity.priceRegCode,
    queried_reg_code: identity.queried,
    price_reg_code: identity.priceRegCode,
    parent_reg_code: identity.parentRegCode,
    share_class: identity.shareClass,
    fund_name: identity.fundName,
    truncated,
    next_start_date: nextStart,
  }
}

export async function getFundPrice(options: {
  reg_code: string
  start_date?: string | null
  end_date?: string | null
  order?: string | number | null
  order_by?: string | null
}): Promise<PriceSeriesEnvelope | FundDataErr> {
  const identity = await resolvePriceIdentity(options.reg_code)
  if (!identity) return fundDataErr(2, `fund not found: ${options.reg_code}`)

  const start = parseIsoDate(options.start_date)
  const end = parseIsoDate(options.end_date)
  const orderBy = PRICE_ORDER_BY[String(options.order_by ?? "price_date")] ?? "price_date"
  const asc = parseOrderAsc(options.order)
  const points = await chronologicalPricePoints(identity, start, end)
  const sorted = sortPricePoints(points, orderBy, asc)
  const page = sorted.slice(0, 5000)
  const truncated = sorted.length > 5000
  let nextStart: string | null = null
  if (truncated && asc && orderBy === "price_date") {
    const last = page[page.length - 1]?.price_date
    nextStart = last ? nextPriceDate(last) : null
    if (end && nextStart && nextStart > end) nextStart = null
  }
  return { ...fundDataOk(page), ...seriesMeta(identity, truncated, nextStart), summary: priceSeriesSummary(points) }
}

export type PriceBulkSeries = PriceSeriesMeta & {
  reg_code: string
  points: FundPricePoint[]
  error_code: number
  msg: string
}

export async function getFundPriceBulk(options: {
  reg_code?: string | null
  start_date?: string | null
  end_date?: string | null
  cursor?: string | null
  batch?: string | number | null
}): Promise<FundDataEnvelope<{ series: PriceBulkSeries[]; next_cursor: string | null }>> {
  const codes = splitRegCodes(options.reg_code || "")
  if (codes.length === 0) return fundDataErr(1, "reg_code is required")
  const parsed = parsePriceBulkCursor(options.cursor)
  const batch = Math.min(PRICE_BULK_MAX, Math.max(1, parseIntParam(options.batch, PRICE_BULK_DEFAULT)))
  const end = parseIsoDate(options.end_date)
  const rangeStart = parseIsoDate(options.start_date)
  const series: PriceBulkSeries[] = []
  const cursorIndex = Math.min(parsed.index, codes.length)
  let index = cursorIndex

  while (index < codes.length && series.length < batch) {
    const code = codes[index]
    const cursorStart = index === cursorIndex ? parsed.start : null
    const start = cursorStart && rangeStart
      ? (cursorStart > rangeStart ? cursorStart : rangeStart)
      : cursorStart || rangeStart
    const identity = await resolvePriceIdentity(code)
    if (!identity) {
      series.push({
        reg_code: code,
        points: [],
        error_code: 2,
        msg: `fund not found: ${code}`,
        series_reg_code: "",
        queried_reg_code: code,
        price_reg_code: "",
        parent_reg_code: "",
        share_class: null,
        fund_name: "",
        truncated: false,
        next_start_date: null,
      })
      index += 1
      continue
    }
    const points = await chronologicalPricePoints(identity, start, end)
    const page = pagePricePoints(points, null, null)
    let nextStart = page.next_start_date
    if (end && nextStart && nextStart > end) nextStart = null
    const truncated = page.truncated && nextStart != null
    series.push({
      reg_code: code,
      points: page.points,
      error_code: 0,
      msg: "success",
      ...seriesMeta(identity, truncated, truncated ? nextStart : null),
    })
    if (truncated && nextStart) {
      return fundDataOk({ series, next_cursor: priceBulkCursor(index, nextStart) })
    }
    index += 1
  }

  return fundDataOk({
    series,
    next_cursor: index < codes.length ? priceBulkCursor(index, null) : null,
  })
}

export async function getFundMultiPrice(options: {
  reg_code: string
  date?: string | null
  order?: string | number | null
  order_by?: string | null
}): Promise<FundDataEnvelope<FundPricePoint[]>> {
  const codes = splitRegCodes(options.reg_code)
  if (codes.length === 0) return fundDataErr(1, "reg_code is required")
  if (codes.length > 40) return fundDataErr(1, "reg_code supports at most 40 funds")

  const identities = (
    await Promise.all(codes.map(async (code) => ({ code, identity: await resolvePriceIdentity(code) })))
  ).filter((row): row is { code: string; identity: PriceIdentity } => row.identity != null)
  if (identities.length === 0) return fundDataErr(2, "no matching funds")

  const onDate = parseIsoDate(options.date)
  const orderBy = PRICE_ORDER_BY[String(options.order_by ?? "nav")] ?? "nav"
  const asc = parseOrderAsc(options.order ?? "0")

  const points = await mapWithConcurrency(identities, 4, async ({ identity }) => {
    const rows = await chronologicalPricePoints(identity, null, null)
    const latest = latestPointOnOrBefore(rows, onDate)
    return latest ? { ...latest, reg_code: identity.priceRegCode } : null
  })
  const present = points.filter((point): point is FundPricePoint => point != null)
  return fundDataOk(sortPricePoints(present, orderBy, asc))
}

export async function getFundView(regCode: string): Promise<FundDataEnvelope<Record<string, unknown>>> {
  const info = await getFundInfo(regCode)
  if (info.error_code !== 0) return info
  const core = await loadInfoCore(String(info.data.register_number))
  return fundDataOk({
    register_number: info.data.register_number,
    fund_name: info.data.fund_name,
    latest_nav: toNum(core?.latest_nav),
    latest_nav_date: fmtDate(core?.latest_nav_date),
    ret_1w: toNum(core?.ret_1w),
    ret_1m: toNum(core?.ret_1m),
    ret_3m: toNum(core?.ret_3m),
    ret_6m: toNum(core?.ret_6m),
    ret_1y: toNum(core?.ret_1y),
    sharpe_1y: toNum(core?.sharpe_1y),
    calmar_1y: toNum(core?.calmar_1y),
    strategy: info.data.strategy,
    share_class: info.data.share_class ?? null,
    nav_scope: info.data.nav_scope ?? "self",
    price_reg_code: info.data.price_reg_code ?? info.data.register_number,
    parent_reg_code: info.data.parent_reg_code ?? info.data.register_number,
    incomplete_windows: incompleteWindows(
      fmtDate(info.data.inception_date) || null,
      fmtDate(core?.latest_nav_date) || null,
    ),
  })
}

type SearchProduct = {
  register_number: string
  fund_name: string
  fund_short_name: string
  strategy_one: string
  price_reg_code: string
  parent_reg_code: string
  share_class: ShareClassLetter | null
}

async function decorateSearchProduct(product: {
  register_number: string
  fund_name: string
  fund_short_name: string
  strategy_one: string
}): Promise<SearchProduct | null> {
  if (isTestFundProduct(product.fund_name, product.register_number)) return null
  const identity = await resolvePriceIdentity(product.register_number)
  if (!identity || isTestFundProduct(identity.fundName, identity.registerNumber)) return null
  return {
    ...product,
    fund_name: product.fund_name || identity.fundName,
    price_reg_code: identity.priceRegCode,
    parent_reg_code: identity.parentRegCode,
    share_class: identity.shareClass,
  }
}

async function withParentProducts(products: SearchProduct[]): Promise<SearchProduct[]> {
  const seen = new Set(products.map((product) => product.register_number.toUpperCase()))
  const parents: SearchProduct[] = []
  for (const product of products) {
    const parent = product.parent_reg_code.toUpperCase()
    if (!parent || parent === product.register_number.toUpperCase() || seen.has(parent)) continue
    seen.add(parent)
    const record = await loadCompareFundRecord(parent)
    if (!record || isTestFundProduct(record.fund_name, parent)) continue
    parents.push({
      register_number: record.register_number || parent,
      fund_name: record.fund_name,
      fund_short_name: "",
      strategy_one: teamStrategyLabel(record.strategy_l1, record.strategy_l2, record.strategy_l3),
      price_reg_code: parent,
      parent_reg_code: parent,
      share_class: null,
    })
  }
  return [...parents, ...products]
}

export async function searchFunds(q: string, limit = 8): Promise<FundDataEnvelope<{
  products: SearchProduct[]
  managers: Array<{ registration_no: string; manager_name: string }>
}>> {
  const keyword = q.trim()
  if (!keyword || isTestFundProduct(keyword, keyword)) return fundDataOk({ products: [], managers: [] })
  const take = Math.min(Math.max(parseIntParam(limit, 8), 1), 40)

  if (normalizeRegisterCode(keyword)) {
    const hits = await lookupFundQueryHits(keyword)
    const products: SearchProduct[] = []
    for (const hit of hits.slice(0, take)) {
      const record = await loadCompareFundRecord(hit.registerNumber)
      const decorated = await decorateSearchProduct({
        register_number: hit.registerNumber,
        fund_name: record?.fund_name || hit.fundName || hit.registerNumber,
        fund_short_name: "",
        strategy_one: record
          ? teamStrategyLabel(record.strategy_l1, record.strategy_l2, record.strategy_l3)
          : "",
      })
      if (decorated) products.push(decorated)
    }
    return fundDataOk({ products: await withParentProducts(products), managers: [] })
  }

  const cleaned = familySearchText(keyword)
  const nameQueries = cleaned && cleaned !== keyword ? [keyword, cleaned] : [keyword]
  const picked: Awaited<ReturnType<typeof searchPrivateFundProductsForFastPicker>> = []
  const seenBeian = new Set<string>()
  for (const nameQuery of nameQueries) {
    const hits = await searchPrivateFundProductsForFastPicker(nameQuery, take).catch(() => [])
    for (const hit of hits) {
      const key = (hit.beian_hao || "").trim().toUpperCase()
      if (!key || seenBeian.has(key)) continue
      seenBeian.add(key)
      picked.push(hit)
    }
  }

  const managers = await query<{ registration_no: string; manager_name: string }>(
      `SELECT registration_no, manager_name
       FROM (
         SELECT registration_no, manager_name
         FROM amac_managers
         WHERE TRIM(COALESCE(manager_name, '')) <> ''
           AND (manager_name ILIKE $1 OR registration_no ILIKE $1)
         UNION
         SELECT registration_no, manager_name
         FROM private_fund_managers_list
         WHERE TRIM(COALESCE(manager_name, '')) <> ''
           AND TRIM(COALESCE(registration_no, '')) <> ''
           AND (manager_name ILIKE $1 OR registration_no ILIKE $1)
       ) t
       ORDER BY
         CASE
           WHEN registration_no ILIKE $2 THEN 0
           WHEN manager_name ILIKE $2 THEN 1
           ELSE 2
         END,
         LENGTH(manager_name) ASC
       LIMIT $3`,
      [`%${keyword}%`, `${keyword}%`, take],
  ).catch(() => [] as { registration_no: string; manager_name: string }[])

  const products: SearchProduct[] = []
  for (const hit of picked.slice(0, take)) {
    const decorated = await decorateSearchProduct({
      register_number: hit.beian_hao,
      fund_name: hit.product_name,
      fund_short_name: hit.short_name ?? "",
      strategy_one: hit.strategy_one ?? "",
    })
    if (decorated) products.push(decorated)
  }

  return fundDataOk({
    products: await withParentProducts(products),
    managers,
  })
}

const SQL_EXCLUDE_TEST_FUND = `COALESCE(i.beian_hao, '') !~* '_test_'
  AND COALESCE(i.product_name, '') !~* '^test fund\\b'
  AND COALESCE(i.product_name, '') !~ '测试基金|测试产品'`

export async function getFundAdvancedList(options: {
  strategy_one?: string | null
  strategy_two?: string | null
  strategy_three?: string | null
  type?: string | number | null
  page?: string | number | null
  pagesize?: string | number | null
  order?: string | number | null
  order_by?: string | null
  fund_state?: string | number | null
  fund_type?: string | number | null
  keyword?: string | null
}): Promise<FundDataEnvelope<{ list: Record<string, unknown>[]; total: number; page: number; pagesize: number }>> {
  const page = Math.max(1, parseIntParam(options.page, 1))
  const pagesize = Math.min(1000, Math.max(1, parseIntParam(options.pagesize, 10)))
  const offset = (page - 1) * pagesize
  const strategySource = String(options.type ?? "1") === "2" ? "company" : "platform"
  const orderByCol = LIST_ORDER_BY[String(options.order_by ?? "price_date")] ?? "latest_nav_date"
  const asc = parseOrderAsc(options.order ?? "0")
  const l1 = String(options.strategy_one ?? "").trim()
  const l2 = String(options.strategy_two ?? "").trim()
  const l3 = String(options.strategy_three ?? "").trim()
  const keyword = String(options.keyword ?? "").trim()

  const nameExpr = sqlPreferAmacOfficialName("i.product_name", "a.fund_name")
  const teamJoin = sqlType6LatestStrategyJoin("i.beian_hao", "t6")
  const amacL1 = `NULLIF(NULLIF(BTRIM(i.strategy_l1), ''), '-')`
  const amacL2 = `NULLIF(NULLIF(BTRIM(i.strategy_l2), ''), '-')`
  const l1Expr = strategySource === "platform"
    ? `COALESCE(t6.platform_l1, ${amacL1})`
    : `t6.company_l1`
  const l2Expr = strategySource === "platform"
    ? `COALESCE(t6.platform_l2, ${amacL2})`
    : `t6.company_l2`
  const l3Expr = strategySource === "platform" ? `t6.platform_l3` : `t6.company_l3`

  const where: string[] = [SQL_EXCLUDE_TEST_FUND]
  const params: unknown[] = []

  if (!isUnlimited(l1)) {
    params.push(l1)
    where.push(`${l1Expr} = $${params.length}`)
  }
  if (!isUnlimited(l2)) {
    params.push(l2)
    where.push(`${l2Expr} = $${params.length}`)
  }
  if (!isUnlimited(l3)) {
    params.push(`%${l3}%`)
    where.push(`COALESCE(${l3Expr}, '') ILIKE $${params.length}`)
  }
  if (keyword) {
    params.push(`%${keyword}%`)
    where.push(`(
      i.product_name ILIKE $${params.length}
      OR i.beian_hao ILIKE $${params.length}
      OR COALESCE(a.fund_name, '') ILIKE $${params.length}
      OR COALESCE(i.manager, '') ILIKE $${params.length}
    )`)
  }

  const fundTypeNum = options.fund_type == null || options.fund_type === ""
    ? null
    : parseIntParam(options.fund_type, NaN)
  if (Number.isFinite(fundTypeNum) && FOF99_FUND_TYPE_TO_LABEL[fundTypeNum as number]) {
    const label = FOF99_FUND_TYPE_TO_LABEL[fundTypeNum as number]
    const typeParts: string[] = []
    const amacValues = PRIVATE_FUND_TYPE_AMAC_VALUES[label]
    if (amacValues.length > 0) {
      params.push(amacValues)
      typeParts.push(`a.fund_type = ANY($${params.length})`)
    }
    const namePat = PRIVATE_FUND_TYPE_NAME_PATTERN[label]
    if (namePat) {
      params.push(`%${namePat}%`)
      typeParts.push(`i.product_name ILIKE $${params.length}`)
    }
    if (PRIVATE_FUND_TYPES_USING_FUTURES_TABLE.has(label)) {
      typeParts.push(`EXISTS (
        SELECT 1 FROM amac_futures_products _fut
        WHERE _fut.fund_no = i.beian_hao
      )`)
    }
    if (typeParts.length > 0) where.push(`(${typeParts.join(" OR ")})`)
  }

  const stateNum = options.fund_state == null || options.fund_state === ""
    ? null
    : parseIntParam(options.fund_state, NaN)
  if (Number.isFinite(stateNum) && FOF99_STATE_TO_LABEL[stateNum as number]) {
    const label = FOF99_STATE_TO_LABEL[stateNum as number]
    const amacStates = PRIVATE_FUND_WORKING_STATE_AMAC[label]
    if (amacStates.length > 0) {
      params.push(amacStates)
      where.push(`(
        a.working_state = ANY($${params.length})
        OR EXISTS (
          SELECT 1 FROM amac_futures_products _wsf
          WHERE _wsf.fund_no = i.beian_hao
            AND _wsf.working_state = ANY($${params.length})
        )
      )`)
    }
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""
  const fromSql = `
    FROM private_fund_info i
    LEFT JOIN amac_private_funds a ON a.fund_no = i.beian_hao
    ${teamJoin}
    LEFT JOIN LATERAL (
      SELECT short_name FROM private_fund_info_bfl bfl
      WHERE bfl.beian_hao = i.beian_hao
      LIMIT 1
    ) b ON true
    ${whereSql}
  `

  const countRows = await query<{ n: string }>(`SELECT COUNT(*)::text AS n ${fromSql}`, params)
  const total = parseInt(countRows[0]?.n ?? "0", 10) || 0

  params.push(pagesize, offset)
  const rows = await query<{
    beian_hao: string
    product_name: string
    short_name: string | null
    manager: string | null
    inception_date: string | null
    latest_nav: string | null
    latest_nav_date: string | null
    ret_1w: string | null
    puton_date: string | null
    mandator_name: string | null
    fund_type: string | null
    working_state: string | null
    amac_scale: string | null
    register_code: string | null
    strategy_one: string | null
    strategy_two: string | null
    strategy_three: string | null
  }>(
    `SELECT
       i.beian_hao,
       ${nameExpr} AS product_name,
       b.short_name,
       COALESCE(NULLIF(BTRIM(i.manager), ''), NULLIF(BTRIM(a.manager_name), '')) AS manager,
       i.inception_date::text AS inception_date,
       i.latest_nav::text AS latest_nav,
       i.latest_nav_date::text AS latest_nav_date,
       i.ret_1w::text AS ret_1w,
       a.put_on_record_date::text AS puton_date,
       NULLIF(BTRIM(a.mandator_name), '') AS mandator_name,
       NULLIF(BTRIM(a.fund_type), '') AS fund_type,
       NULLIF(BTRIM(a.working_state), '') AS working_state,
       NULL::text AS amac_scale,
       NULL::text AS register_code,
       ${l1Expr} AS strategy_one,
       ${l2Expr} AS strategy_two,
       ${l3Expr} AS strategy_three
     ${fromSql}
     ORDER BY i.${orderByCol} ${asc ? "ASC NULLS LAST" : "DESC NULLS LAST"}, i.beian_hao
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  )

  const list = rows.map((row) => ({
    fund_name: row.product_name,
    fund_short_name: row.short_name ?? "",
    register_number: row.beian_hao,
    advisor: row.manager ?? "",
    advisor2: row.manager ?? "",
    inception_date: fmtDate(row.inception_date),
    liquidate_date: "",
    price_cw_nav: toNum(row.latest_nav) ?? 0,
    price_nav: toNum(row.latest_nav) ?? 0,
    price_cnw: toNum(row.latest_nav) ?? 0,
    price_change: toNum(row.ret_1w) ?? 0,
    price_date: fmtDate(row.latest_nav_date),
    puton_date: fmtDate(row.puton_date),
    fund_type: fof99FundType(row.fund_type),
    fund_state: fof99FundState(row.working_state),
    cycle_type: 0,
    mandator_name: row.mandator_name ?? "",
    strategy_one: row.strategy_one ?? "",
    strategy_two: row.strategy_two ?? "",
    strategy_three: row.strategy_three ?? "",
    strategy_verify: 0,
    amac_scale: row.amac_scale ?? "",
    register_code: row.register_code ?? "",
    ...listedPriceFields(row.beian_hao, row.product_name),
  }))

  return fundDataOk({ list, total, page, pagesize })
}

export async function getCompanyInfo(options: {
  code?: string | null
  name_cn?: string | null
  name_short?: string | null
}): Promise<FundDataEnvelope<Record<string, unknown>>> {
  const code = String(options.code ?? "").trim()
  const name = String(options.name_cn || options.name_short || "").trim()
  if (!code && !name) return fundDataErr(1, "code or name_cn is required")

  const manager = code
    ? await lookupManagerByRegistrationNo(code)
    : await lookupManagerForDetail("", name)

  if (!manager) return fundDataErr(2, `company not found: ${code || name}`)

  return fundDataOk({
    name_cn: manager.manager_name,
    register_code: manager.registration_no,
    found_date: manager.inception_date ?? "",
    scale: manager.mgmt_scale ?? "",
    member_type: manager.member_type ?? "",
    core_strategy: manager.core_strategy ?? "",
    active_product_count: manager.active_product_count ?? 0,
  })
}

export async function getCompanyFundList(options: {
  code?: string | null
  page?: string | number | null
  pagesize?: string | number | null
  fund_state?: string | number | null
}): Promise<FundDataEnvelope<{ list: Record<string, unknown>[]; total: number; page: number; pagesize: number }>> {
  const code = String(options.code ?? "").trim()
  if (!code) return fundDataErr(1, "code is required")

  const manager = await lookupManagerByRegistrationNo(code)
  if (!manager) return fundDataErr(2, `company not found: ${code}`)

  const page = Math.max(1, parseIntParam(options.page, 1))
  const pagesize = Math.min(200, Math.max(1, parseIntParam(options.pagesize, 20)))
  const offset = (page - 1) * pagesize
  const nameLike = `%${manager.manager_name}%`

  const stateNum = options.fund_state == null || options.fund_state === "" || String(options.fund_state) === "0"
    ? null
    : parseIntParam(options.fund_state, NaN)
  const stateValues = Number.isFinite(stateNum) && FOF99_STATE_TO_LABEL[stateNum as number]
    ? PRIVATE_FUND_WORKING_STATE_AMAC[FOF99_STATE_TO_LABEL[stateNum as number]]
    : null
  const stateClause = stateValues
    ? `AND a.working_state = ANY($3::text[])`
    : ""

  const baseParams: unknown[] = [manager.manager_name, nameLike]
  if (stateValues) baseParams.push(stateValues)

  const countRows = await query<{ n: string }>(
    `SELECT COUNT(*)::text AS n
     FROM private_fund_info i
     LEFT JOIN amac_private_funds a ON a.fund_no = i.beian_hao
     WHERE (
       i.manager = $1
       OR i.manager ILIKE $2
       OR a.manager_name = $1
       OR UPPER(BTRIM(COALESCE(a.fund_no, ''))) IN (
         SELECT UPPER(BTRIM(fund_no)) FROM amac_private_funds
         WHERE manager_name = $1
       )
     )
     AND ${SQL_EXCLUDE_TEST_FUND}
     ${stateClause}`,
    baseParams,
  )
  const total = parseInt(countRows[0]?.n ?? "0", 10) || 0

  const listParams: unknown[] = [...baseParams, pagesize, offset]
  const limitIdx = listParams.length - 1
  const offsetIdx = listParams.length

  const rows = await query<{
    beian_hao: string
    product_name: string
    inception_date: string | null
    latest_nav: string | null
    latest_nav_date: string | null
    working_state: string | null
    fund_type: string | null
  }>(
    `SELECT
       i.beian_hao,
       ${sqlPreferAmacOfficialName("i.product_name", "a.fund_name")} AS product_name,
       i.inception_date::text AS inception_date,
       i.latest_nav::text AS latest_nav,
       i.latest_nav_date::text AS latest_nav_date,
       NULLIF(BTRIM(a.working_state), '') AS working_state,
       NULLIF(BTRIM(a.fund_type), '') AS fund_type
     FROM private_fund_info i
     LEFT JOIN amac_private_funds a ON a.fund_no = i.beian_hao
     WHERE (
       i.manager = $1
       OR i.manager ILIKE $2
       OR a.manager_name = $1
       OR UPPER(BTRIM(COALESCE(a.fund_no, ''))) IN (
         SELECT UPPER(BTRIM(fund_no)) FROM amac_private_funds
         WHERE manager_name = $1
       )
     )
     AND ${SQL_EXCLUDE_TEST_FUND}
     ${stateClause}
     ORDER BY i.latest_nav_date DESC NULLS LAST, i.beian_hao
     LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    listParams,
  )

  return fundDataOk({
    list: rows.map((row) => ({
      fund_name: row.product_name,
      register_number: row.beian_hao,
      inception_date: fmtDate(row.inception_date),
      price_nav: toNum(row.latest_nav) ?? 0,
      price_date: fmtDate(row.latest_nav_date),
      fund_type: fof99FundType(row.fund_type),
      fund_state: fof99FundState(row.working_state),
      ...listedPriceFields(row.beian_hao, row.product_name),
    })),
    total,
    page,
    pagesize,
  })
}

export const FUND_DATA_CATALOG = {
  endpoints: [
    { path: "/fund/info", tool: "fund_info", desc: "私募基金基本信息" },
    { path: "/price", tool: "fund_price", desc: "单基金净值序列。份额代码会解析到 price_reg_code" },
    { path: "/price/bulk", tool: "fund_price_bulk", desc: "多基金历史净值。POST 体可带整本跟踪池备案号，cursor 续页" },
    { path: "/fund/price", tool: "fund_multi_price", desc: "多基金净值，最多 40 只，同一日" },
    { path: "/fund/advancedlist", tool: "fund_advanced_list", desc: "按策略筛选基金列表" },
    { path: "/fund/view", tool: "fund_view", desc: "业绩指标" },
    { path: "/fund/search", tool: "fund_search", desc: "按名称/备案号搜索基金与管理人" },
    { path: "/company/info", tool: "company_info", desc: "管理人信息" },
    { path: "/company/fund/list", tool: "company_fund_list", desc: "管理人旗下基金" },
    { path: "/amac/fund", tool: "amac_fund", desc: "协会备案产品（私募 + 期货资管）" },
    { path: "/amac/fund/search", tool: "amac_fund_search", desc: "按名称、备案号或管理人搜索协会备案产品" },
    { path: "/amac/manager", tool: "amac_manager", desc: "协会管理人登记信息、高管与出资人" },
    { path: "/amac/manager/funds", tool: "amac_manager_funds", desc: "某管理人在协会披露的产品" },
    { path: "/valuation/products", tool: "valuation_products", desc: "已入库估值表的全部产品" },
    { path: "/valuation/dates", tool: "valuation_dates", desc: "一只产品的估值表日期" },
    { path: "/valuation/sheet", tool: "valuation_sheet", desc: "某一天的估值表净值与持仓" },
    { path: "/account-link", tool: "account_links", desc: "产品与对比账户、单账户的已保存关联" },
    { path: "/account-link/compare", tool: "account_link_compare", desc: "产品净值与关联账户的重叠区间收益、超额、相关性和跟踪误差" },
    { path: "/fund/compare", tool: "fund_compare", desc: "投资分析基金对比：区间收益、年化、波动、夏普、回撤。需投资页权限" },
    { path: "/fof/underlying", tool: "fof_underlying", desc: "投资分析 FOF底层汇总：净值、涨跌幅、市值、区间收益。需投资池权限" },
    { path: "/weekly-review", tool: "weekly_review", desc: "周度回顾预览、近三周数据状态，以及生成周报 Excel 的任务。需投资页权限" },
    { path: "/external-rank", tool: "external_rank", desc: "外部私募业绩排行：小荷公众号、ima点睛或盈米代销。需投资页权限" },
  ],
}

function fromAmac<T>(result: AmacCall<T>): FundDataEnvelope<T> {
  if (result.error_code === 0) return fundDataOk(result.data)
  return fundDataErr(result.error_code, result.msg)
}

export async function getAmacFund(regCode: string): Promise<FundDataEnvelope<unknown>> {
  return fromAmac(await queryAmacFund(regCode))
}

export async function searchAmacFunds(params: Record<string, string | undefined>): Promise<FundDataEnvelope<unknown>> {
  return fromAmac(await queryAmacFundSearch({
    q: params.q || params.keyword,
    fund_type: params.fund_type,
    working_state: params.working_state,
    page: params.page,
    pagesize: params.pagesize,
  }))
}

export async function getAmacManager(params: Record<string, string | undefined>): Promise<FundDataEnvelope<unknown>> {
  return fromAmac(await queryAmacManager({
    code: params.code,
    name_cn: params.name_cn || params.name,
  }))
}

export async function listAmacManagerFunds(params: Record<string, string | undefined>): Promise<FundDataEnvelope<unknown>> {
  return fromAmac(await queryAmacManagerFunds({
    code: params.code,
    name_cn: params.name_cn || params.name,
    working_state: params.working_state,
    page: params.page,
    pagesize: params.pagesize,
  }))
}

export async function handleFundDataRequest(
  path: string,
  params: Record<string, string | undefined>,
): Promise<FundDataEnvelope<unknown>> {
  const key = path.replace(/^\/+|\/+$/g, "")
  switch (key) {
    case "":
    case "catalog":
      return fundDataOk(FUND_DATA_CATALOG)
    case "fund/info":
      if (!params.reg_code) return fundDataErr(1, "reg_code is required")
      return getFundInfo(params.reg_code)
    case "price":
      if (!params.reg_code) return fundDataErr(1, "reg_code is required")
      return getFundPrice({
        reg_code: params.reg_code,
        start_date: params.start_date,
        end_date: params.end_date,
        order: params.order,
        order_by: params.order_by,
      })
    case "price/bulk":
      if (!params.reg_code) return fundDataErr(1, "reg_code is required")
      return getFundPriceBulk({
        reg_code: params.reg_code,
        start_date: params.start_date,
        end_date: params.end_date,
        cursor: params.cursor,
        batch: params.batch,
      })
    case "fund/price":
      if (!params.reg_code) return fundDataErr(1, "reg_code is required")
      return getFundMultiPrice({
        reg_code: params.reg_code,
        date: params.date,
        order: params.order,
        order_by: params.order_by,
      })
    case "fund/advancedlist":
      return getFundAdvancedList(params)
    case "fund/view":
      if (!params.reg_code) return fundDataErr(1, "reg_code is required")
      return getFundView(params.reg_code)
    case "fund/search":
      return searchFunds(params.q || params.keyword || "", parseIntParam(params.limit, 8))
    case "company/info":
      return getCompanyInfo(params)
    case "company/fund/list":
      return getCompanyFundList(params)
    case "amac/fund":
      return getAmacFund(params.reg_code || "")
    case "amac/fund/search":
      return searchAmacFunds(params)
    case "amac/manager":
      return getAmacManager(params)
    case "amac/manager/funds":
      return listAmacManagerFunds(params)
    case "valuation/products":
      return (await import("@/lib/server/fund-data-valuation")).listMcpValuationProducts({
        q: params.q,
        page: params.page,
        pagesize: params.pagesize,
      })
    case "valuation/dates":
      return (await import("@/lib/server/fund-data-valuation")).listMcpValuationDates({
        reg_code: params.reg_code,
        q: params.q,
        page: params.page,
        pagesize: params.pagesize,
      })
    case "valuation/sheet":
      return (await import("@/lib/server/fund-data-valuation")).getMcpValuationSheet({
        reg_code: params.reg_code,
        q: params.q,
        date: params.date,
        record_id: params.record_id,
        page: params.page,
        pagesize: params.pagesize,
        detail_only: params.detail_only,
      })
    case "account-link":
      return (await import("@/lib/server/account-link-data")).listAccountLinks(params)
    case "account-link/compare":
      return (await import("@/lib/server/account-link-data")).compareAccountLink(params)
    case "fund/compare":
      return (await import("@/lib/server/fund-compare-data")).compareFunds(params)
    case "fof/underlying":
      return (await import("@/lib/server/investment-review-api")).getFofUnderlyingTable(params)
    case "weekly-review":
      return (await import("@/lib/server/investment-review-api")).getWeeklyReview(params)
    case "external-rank":
      return (await import("@/lib/server/investment-review-api")).getExternalRank(params)
    default:
      return fundDataErr(1, `unknown endpoint: /${key}`)
  }
}

export function searchParamsToRecord(searchParams: URLSearchParams): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  searchParams.forEach((value, key) => {
    out[key] = value
  })
  if (!out.reg_code && out.register_number) out.reg_code = out.register_number
  if (!out.pagesize && out.page_size) out.pagesize = out.page_size
  if (!out.code && (out.registration_no || out.register_code || out.reg_code)) {
    out.code = out.registration_no || out.register_code || out.reg_code
  }
  delete out.api_key
  return out
}
