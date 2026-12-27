/**
 * Query helpers for ops_email_nav_records with priority over legacy NAV tables.
 */

import { query } from "@/lib/db"
import { gapCrossesCnStatutoryHoliday, isChinaTradingDay } from "@/lib/server/china-trading-calendar"
import { ensureEmailNavTable } from "@/lib/server/email-nav-pg"
import {
  canonicalizeEmailProductCode,
  fundNameKey,
  isBogusYearProductCode,
  isPlausibleEmailProductCode,
  shareClassLetterFromName,
  shareClassProductCodesMatch,
  stripShareClassFromProductCode,
  sqlFundNameMatch,
  sqlShareClassParentCodeMatch,
} from "@/lib/server/fund-name-match"
import type { FundNavSeriesContext } from "@/lib/server/fund-nav-correction-rules"
import {
  applyFundNavCorrectionToLegacyRows,
  lookupFundNavCorrectionRule,
  shouldSkipReturnIndexSanitize,
} from "@/lib/server/fund-nav-correction-rules"
import { fundNameOverrideConflictsBeian } from "@/lib/server/fund-holding-code"
import {
  alternateBeianCodesFor,
  remapManagedProductBeianCode,
} from "@/lib/server/managed-product-beian"

export type { FundNavSeriesContext }

export type EmailNavPoint = {
  price_date: string
  nav: string | null
  cumulative_nav: string | null
  adjusted_nav?: string | null
  source?: string | null
  subject?: string | null
  attachment_filename?: string | null
  /**
   * Manual Excel / protected upload supplied cumulative and/or adjusted NAV.
   * Merge must keep those numbers (no high-cum drop, additive rebase, or finalize rewrite).
   */
  trust_file_nav?: boolean
}

type EmailNavRawRow = {
  nav_date: string
  nav: string
  cumulative_nav: string | null
  adjusted_nav: string | null
  product_code: string | null
  fund_name: string | null
  attachment_filename: string | null
  subject: string | null
  source: string | null
  /** When present, same-tier ties prefer lower id (matches detail ORDER BY id ASC). */
  id?: number | string | null
}


/** Post-investment TA / custody virtual NAV — highest-quality unit + cumulative after we hold the fund. */
export function isPostInvestmentVirtualNavEmail(
  subject: string | null | undefined,
): boolean {
  const subj = (subject ?? "").trim()
  if (!subj) return false
  if (/TA虚拟净值/u.test(subj)) return true
  // Citics Auto-Disclosure uses both 估算 and 估值 in the bracket tag.
  // （有更新） is the same Citics virtual-NAV mail after a same-day revision.
  // 俊丹鹰击一号 2026-09-28 resets 单位 to 1.0000 and leaves 累计 at 1.2771.
  if (/【基金虚拟净值表现估[算值](?:（[^】]{0,40}）)?】/u.test(subj)) return true
  if (/^虚拟业绩报酬_/u.test(subj)) return true
  if (/虚拟净值/u.test(subj) && !/虚拟净值表现/u.test(subj)) return true
  return false
}

/** SQL predicate matching {@link isPostInvestmentVirtualNavEmail} for a subject expression. */
export function sqlPostInvestmentVirtualNavExpr(subjectExpr: string): string {
  return `(
    COALESCE(${subjectExpr}, '') ILIKE '%TA虚拟净值%'
    OR COALESCE(${subjectExpr}, '') ~ '【基金虚拟净值表现估[算值](（[^】]{0,40}）)?】'
    OR COALESCE(${subjectExpr}, '') ILIKE '虚拟业绩报酬\_%'
    OR (
      COALESCE(${subjectExpr}, '') ILIKE '%虚拟净值%'
      AND COALESCE(${subjectExpr}, '') NOT ILIKE '%虚拟净值表现%'
    )
  )`
}

/** SQL guard matching {@link isPostInvestmentVirtualNavEmail}. */
export function sqlPostInvestmentVirtualNavFilter(recordAlias: string): string {
  return sqlPostInvestmentVirtualNavExpr(`${recordAlias}.subject`)
}

/**
 * When a fund has post-investment virtual NAV history, 资产净值公告 attachments often store
 * 累计净值 in the unit NAV column (nav == cumulative_nav). Infer unit from the virtual ratio.
 */
export function inferEmailUnitNav(
  nav: number,
  cumulativeNav: number | null | undefined,
  subject: string | null | undefined,
  virtualUnitRatio: number | null | undefined,
): number {
  if (!Number.isFinite(nav) || nav <= 0) return nav
  if (isPostInvestmentVirtualNavEmail(subject)) return nav
  if (virtualUnitRatio == null || !Number.isFinite(virtualUnitRatio) || virtualUnitRatio <= 0 || virtualUnitRatio >= 1) {
    return nav
  }
  const cum = cumulativeNav ?? nav
  if (Math.abs(nav - cum) >= 0.001) return nav
  const inferred = +(nav * virtualUnitRatio).toFixed(6)
  if (inferred >= 0.1 && inferred < nav) return inferred
  return nav
}

export function emailNavSourceTier(
  source: string | null | undefined,
  subject?: string | null,
): number {
  if (isPostInvestmentVirtualNavEmail(subject)) return -1
  const s = (source ?? "").trim()
  if (s === "attachment_nav_table") return 0
  if (s === "attachment_valuation_table") return 1
  return 2
}

/** Prefer dedicated NAV streams; exclude 估值表 only (post-investment virtual NAV is allowed). */
export const EMAIL_NAV_PRIMARY_SOURCE_FILTER = `(
  COALESCE(e.source, '') <> 'attachment_valuation_table'
  AND COALESCE(e.subject, '') NOT ILIKE '%估值表%'
  AND COALESCE(e.attachment_filename, '') NOT ILIKE '%估值表%'
)`

/** 估值表 fallback — used only when no primary NAV exists on or before cutoff. */
export const EMAIL_NAV_VALUATION_SOURCE_FILTER = `(
  COALESCE(e.source, '') = 'attachment_valuation_table'
  OR COALESCE(e.subject, '') ILIKE '%估值表%'
  OR COALESCE(e.attachment_filename, '') ILIKE '%估值表%'
)`

/** True when a merge point came from a 估值表, not a 净值表 / 试算 / 虚拟净值 mail. */
export function isValuationFallbackNavPoint(row: {
  source?: string | null
  subject?: string | null
  attachment_filename?: string | null
}): boolean {
  if ((row.source ?? "").trim() === "attachment_valuation_table") return true
  return /估值表/u.test(`${row.subject ?? ""}\n${row.attachment_filename ?? ""}`)
}

/**
 * True when there is no 火富牛 / type6 / 净值表 series, only 估值表 email NAV.
 * That short fallback must not hide a longer FOF-holding NAV history on the
 * product page (SEG576: 5 custody 估值表 days replaced 2026-09-01 onward).
 */
export function shouldPreferValuationHistoryOverEmailNav(
  legacyRowCount: number,
  emailRows: Array<{
    source?: string | null
    subject?: string | null
    attachment_filename?: string | null
  }>,
): boolean {
  return (
    legacyRowCount <= 0
    && emailRows.length > 0
    && emailRows.every((row) => isValuationFallbackNavPoint(row))
  )
}

/**
 * 托管净值邮件: 净值表 / 业绩报酬试算 from the custodian.
 * TA虚拟净值 and 估值表 are not this tier.
 */
export function isCustodianNavEmailPoint(row: {
  source?: string | null
  subject?: string | null
  attachment_filename?: string | null
}): boolean {
  if (isValuationFallbackNavPoint(row)) return false
  if (isPostInvestmentVirtualNavEmail(row.subject)) return false
  if ((row.source ?? "").trim() === "attachment_nav_table") return true
  const blob = `${row.subject ?? ""}\n${row.attachment_filename ?? ""}`
  return /托管/u.test(blob) && /净值|试算/u.test(blob)
}

/** @deprecated use EMAIL_NAV_PRIMARY_SOURCE_FILTER */
export const EMAIL_NAV_UNIT_NAV_SOURCE_FILTER = EMAIL_NAV_PRIMARY_SOURCE_FILTER

function sourceTier(source: string | null | undefined, subject?: string | null): number {
  return emailNavSourceTier(source, subject)
}

const MAX_PLAUSIBLE_EMAIL_UNIT_NAV = 50
/**
 * cum/unit above this starts the 火富牛 offset rebase and the stray-cell check.
 * It does not discard a whole series (R0423B sits near 3× because of a constant
 * custodian base; SQX078 virtual 累计 is about 2.06×).
 */
const MAX_PLAUSIBLE_EMAIL_CUM_UNIT_RATIO = 2
/** Frozen 累计 at this multiple is a wrong column even when 单位 is quiet (文艺复兴6号 ~16×). */
const EXTREME_FROZEN_CUM_UNIT_RATIO = 8

/** Reject share-count / cost columns mis-parsed as unit NAV (e.g. 虚拟计提净值表 holdings). */
export function isPlausibleEmailUnitNav(
  nav: number | null | undefined,
  cumulativeNav?: number | null,
): boolean {
  if (nav == null || !Number.isFinite(nav) || nav < 0.1 || nav > MAX_PLAUSIBLE_EMAIL_UNIT_NAV) {
    return false
  }
  const cum = cumulativeNav ?? null
  if (cum != null && Number.isFinite(cum) && cum > 0 && nav > cum * 10) return false
  return true
}

/**
 * Recover unit NAV when parsers store 基金资产净值 (total AUM) in `nav`.
 *
 * Priority when raw nav is implausible:
 * 1. Subject hint (e.g. SBPC20 净值信息: nav=AUM, cum=true 累计, subject has 单位净值)
 * 2. cumulative_nav as unit (SQU767 / BAH99A-style: cum column holds true per-unit NAV)
 *
 * Preferring subject before cum-as-unit is required so SBPC20 attachments keep
 * post-dividend 累计 (cum > unit) instead of collapsing unit to cum.
 */
export function recoverPlausibleEmailUnitNav(
  nav: number | null | undefined,
  cumulativeNav: number | null | undefined,
  subject?: string | null,
): number | null {
  if (nav != null && isPlausibleEmailUnitNav(nav, cumulativeNav)) return nav
  const subjectHint = extractSubjectUnitNavHint(subject)
  if (subjectHint != null) return subjectHint
  const cum = cumulativeNav ?? null
  if (cum != null && isPlausibleEmailUnitNav(cum, cum)) return cum
  return null
}

/** Parse unit NAV embedded in email subject (e.g. 单位净值为1.1386). */
export function extractSubjectUnitNavHint(subject: string | null | undefined): number | null {
  if (!subject) return null
  const m =
    subject.match(/单位净(?:值|价)\s*(?:为|[：:])\s*(\d+\.\d{3,8})/u)
    ?? subject.match(/单位净值\s*[：:]\s*(\d+\.\d{3,8})/u)
  if (!m) return null
  const n = parseFloat(m[1])
  return isPlausibleEmailUnitNav(n) ? n : null
}

function isVirtualAccrualNavTableRow(row: EmailNavRawRow): boolean {
  const meta = `${row.subject ?? ""}${row.attachment_filename ?? ""}`
  return /虚拟计提净值表/u.test(meta)
}

function productCodeMatchesBeian(row: EmailNavRawRow, beian: string): boolean {
  if (!beian || !isPlausibleEmailProductCode(beian)) return false
  const productCode = usableEmailProductCode(row.product_code)
  return embeddedCodeMatchesBeian(productCode, beian.trim().toUpperCase())
}

function productCodeExactlyMatchesBeian(row: EmailNavRawRow, beian: string): boolean {
  if (!beian || !isPlausibleEmailProductCode(beian)) return false
  const productCode = usableEmailProductCode(row.product_code)
  const target = canonicalizeEmailProductCode(beian.trim().toUpperCase())
  if (productCode && productCode === target) return true
  const remapped = remapManagedProductBeianCode(productCode)
  return remapped != null && remapped === target
}

/** Drop calendar-year product_codes (2026) so they cannot collide across funds. */
function usableEmailProductCode(code: string | null | undefined): string {
  const raw = canonicalizeEmailProductCode((code ?? "").trim().toUpperCase())
  if (!raw) return ""
  const remapped = remapManagedProductBeianCode(raw)
  if (remapped) return remapped
  if (isBogusYearProductCode(raw) || !isPlausibleEmailProductCode(raw)) return ""
  return raw
}

function emailCodeLookupKey(beian: string): string {
  const trimmed = (beian ?? "").trim()
  return isPlausibleEmailProductCode(trimmed) ? trimmed : ""
}

function embeddedCodeMatchesBeian(code: string, beian: string): boolean {
  if (code === beian || shareClassProductCodesMatch(code, beian)) return true
  const remapped = remapManagedProductBeianCode(code)
  return remapped != null && (remapped === beian || shareClassProductCodesMatch(remapped, beian))
}

function emailRowEffectiveUnitNav(row: EmailNavRawRow): number | null {
  return recoverPlausibleEmailUnitNav(
    parseOptionalNav(row.nav),
    parseOptionalNav(row.cumulative_nav),
    row.subject,
  )
}

function emailRowHasAttachmentDividendOffset(row: EmailNavRawRow): boolean {
  const nav = emailRowEffectiveUnitNav(row)
  const cum = parseOptionalNav(row.cumulative_nav)
  return (
    nav != null
    && cum != null
    && isPlausibleEmailUnitNav(nav, cum)
    && isPlausibleEmailCumulativeNav(nav, cum)
    && hasDividendOffset(nav, cum)
  )
}

export function preferEmailNavRow(current: EmailNavRawRow, candidate: EmailNavRawRow, beian: string): EmailNavRawRow {
  const currentTier = sourceTier(current.source, current.subject)
  const candidateTier = sourceTier(candidate.source, candidate.subject)
  if (currentTier !== candidateTier) {
    // When a virtual email (tier -1, e.g. "虚拟业绩报酬" from a FOF manager) would
    // override an attachment_nav_table row (tier 0) that already carries the correct
    // post-dividend structure (cum distinctly above unit), trust the attachment instead.
    // This prevents FOF-manager performance-fee emails — whose cumulative field tracks
    // a different accrual baseline, not the fund's actual 累计净值 — from overwriting
    // verified attachment NAV tables that already reflect the dividend offset.
    // (SNF018-style funds where attachment stores cum-as-unit are unaffected:
    //  their attachment has nav ≈ cum → no distinct cumulative → virtual still wins.)
    if (candidateTier < currentTier && candidateTier === -1 && currentTier === 0) {
      if (emailRowHasAttachmentDividendOffset(current)) return current
    }
    // Symmetric: virtual already stored as current, attachment arrives as candidate.
    if (currentTier < candidateTier && currentTier === -1 && candidateTier === 0) {
      if (emailRowHasAttachmentDividendOffset(candidate)) return candidate
    }
    return candidateTier < currentTier ? candidate : current
  }

  const currentPlausible = (() => {
    const unit = emailRowEffectiveUnitNav(current)
    return unit != null && isPlausibleEmailUnitNav(unit, parseOptionalNav(current.cumulative_nav))
  })()
  const candidatePlausible = (() => {
    const unit = emailRowEffectiveUnitNav(candidate)
    return unit != null && isPlausibleEmailUnitNav(unit, parseOptionalNav(candidate.cumulative_nav))
  })()
  if (currentPlausible !== candidatePlausible) {
    return candidatePlausible ? candidate : current
  }

  // Within the same source tier, prefer the row that carries a distinct cumulative
  // (unit ≠ cum, signalling a post-dividend or correction row) over one that does not.
  // This causes correction emails ("返账更正重发：净值更新") that supply the correct
  // ex-dividend unit + cum to win over earlier same-tier rows where nav == cum
  // (the original, pre-correction attachment data).
  const currNav = emailRowEffectiveUnitNav(current)
  const currCumField = parseOptionalNav(current.cumulative_nav)
  const candNav = emailRowEffectiveUnitNav(candidate)
  const candCumField = parseOptionalNav(candidate.cumulative_nav)
  const currentDistinct = currNav != null && currCumField != null
    && isPlausibleEmailUnitNav(currNav, currCumField)
    && isPlausibleEmailCumulativeNav(currNav, currCumField)
    && !emailCumUnitRatioExceedsCap(currNav, currCumField)
    && hasDividendOffset(currNav, currCumField)
  const candidateDistinct = candNav != null && candCumField != null
    && isPlausibleEmailUnitNav(candNav, candCumField)
    && isPlausibleEmailCumulativeNav(candNav, candCumField)
    && !emailCumUnitRatioExceedsCap(candNav, candCumField)
    && hasDividendOffset(candNav, candCumField)
  if (candidateDistinct && !currentDistinct) return candidate
  if (currentDistinct && !candidateDistinct) return current

  // Same date: prefer a normal 累计 over one cell sitting above 2× (SBFM35 cum=3
  // vs the 资产净值公告). A series that is entirely above 2× has no rival row.
  const currentBleed = currNav != null && currCumField != null && (
    !isPlausibleEmailCumulativeNav(currNav, currCumField)
    || emailCumUnitRatioExceedsCap(currNav, currCumField)
  )
  const candidateBleed = candNav != null && candCumField != null && (
    !isPlausibleEmailCumulativeNav(candNav, candCumField)
    || emailCumUnitRatioExceedsCap(candNav, candCumField)
  )
  if (currentBleed && !candidateBleed && candNav != null) return candidate
  if (candidateBleed && !currentBleed && currNav != null) return current

  if (beian) {
    const candCode = productCodeMatchesBeian(candidate, beian)
    const currCode = productCodeMatchesBeian(current, beian)
    if (candCode && !currCode) return candidate
    if (currCode && !candCode) return current
  }

  const candAccrual = isVirtualAccrualNavTableRow(candidate)
  const currAccrual = isVirtualAccrualNavTableRow(current)
  if (candAccrual !== currAccrual) {
    return currAccrual ? candidate : current
  }

  const rowHasBeian = beian && `${candidate.attachment_filename ?? ""}${candidate.subject ?? ""}`.toUpperCase().includes(beian)
  const prevHasBeian = beian && `${current.attachment_filename ?? ""}${current.subject ?? ""}`.toUpperCase().includes(beian)
  if (rowHasBeian && !prevHasBeian) return candidate

  // Same-day 【基金虚拟净值表现估算（有更新）】 replaces the first print.
  if (isVirtualNavRevision(candidate.subject) && !isVirtualNavRevision(current.subject)) return candidate
  if (isVirtualNavRevision(current.subject) && !isVirtualNavRevision(candidate.subject)) return current
  return current
}

function isVirtualNavRevision(subject: string | null | undefined): boolean {
  return /【基金虚拟净值表现估[算值]（[^】]*有更新[^】]*）】/u.test((subject ?? "").trim())
}

function metaDeclaresShareClass(meta: string): "A" | "B" | "C" | null {
  if (/A类/u.test(meta)) return "A"
  if (/B类/u.test(meta)) return "B"
  if (/C类/u.test(meta)) return "C"
  return null
}

/**
 * Share-class TA虚拟净值 often stores 累计 = 单位 (investor virtual unit only).
 * The parent 资产净值公告 on the same date can still have the real dividend gap
 * at the same unit (NW169B: virtual 1.063/1.063 vs 公告 1.063/1.436).
 *
 * Borrow that 累计 only when units match. SNF018 stays on virtual: its attachment
 * unit is the cumulative scale, so the units do not match and virtual keeps its
 * own separated cum.
 */
function borrowSameUnitParentCumulative(
  best: EmailNavRawRow,
  dayFiltered: EmailNavRawRow[],
  beian: string,
  aliases: string[],
): EmailNavRawRow {
  const unit = emailRowEffectiveUnitNav(best)
  const cum = parseOptionalNav(best.cumulative_nav)
  if (unit == null) return best
  if (cum != null && hasDividendOffset(unit, cum) && isPlausibleEmailCumulativeNav(unit, cum)) {
    return best
  }

  const targetLetter = targetShareClassLetter(beian, aliases)
  let donor: EmailNavRawRow | null = null
  for (const row of dayFiltered) {
    if (row === best) continue
    const donorUnit = emailRowEffectiveUnitNav(row)
    const donorCum = parseOptionalNav(row.cumulative_nav)
    if (donorUnit == null || donorCum == null) continue
    if (Math.abs(donorUnit - unit) > 0.0001) continue
    if (!hasDividendOffset(donorUnit, donorCum)) continue
    if (!isPlausibleEmailCumulativeNav(donorUnit, donorCum)) continue

    const meta = `${row.fund_name ?? ""} ${row.subject ?? ""} ${row.attachment_filename ?? ""}`
    const donorLetter = metaDeclaresShareClass(meta)
    if (targetLetter && donorLetter && donorLetter !== targetLetter) continue
    if (!targetLetter && donorLetter) continue

    const donorCode = (row.product_code ?? "").trim().toUpperCase()
    if (donorCode && beian && !shareClassProductCodesMatch(donorCode, beian)) continue

    if (!donor || (emailRowHasAttachmentDividendOffset(row) && !emailRowHasAttachmentDividendOffset(donor))) {
      donor = row
    }
  }
  if (!donor) return best
  return { ...best, cumulative_nav: donor.cumulative_nav, adjusted_nav: null }
}

/**
 * Citics 【基金净值】 history xlsx keeps the custody/TA name (信裕) next to the
 * current disclosure name (睿松). Matching must treat them as one product.
 */
const EMAIL_FUND_RENAME_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ["睿松量化选股进取1号", "信裕量化选股进取1号"],
  // Search / email nickname drops 选股; Citics disclosure uses the full name.
  ["磐松量化选股进取1号", "磐松量化进取1号"],
]

function expandFundRenameAliases(names: Iterable<string>): string[] {
  const out = new Set(names)
  for (const [left, right] of EMAIL_FUND_RENAME_ALIASES) {
    const values = [...out]
    if (values.some((n) => n.includes(left))) out.add(right)
    if (values.some((n) => n.includes(right))) out.add(left)
  }
  return Array.from(out)
}

/** Collect every name variant we know for a fund (for email matching). */
export function collectFundNameAliases(
  productName: string,
  shortName: string | null,
  extraNames: Array<string | null | undefined> = [],
): string[] {
  const out = new Set<string>()
  for (const raw of [productName, shortName, ...extraNames]) {
    const name = (raw ?? "").trim()
    if (name) out.add(name)
  }
  return expandFundRenameAliases(out)
}

function isAClassFund(beianHao: string, aliases: string[]): boolean {
  if (/A$/i.test(beianHao)) return true
  return aliases.some((name) => /A类/u.test(name))
}

/** Target A/B/C share class from beian suffix or alias names; null = unclassified parent. */
function targetShareClassLetter(beianHao: string, aliases: string[]): "A" | "B" | "C" | null {
  if (isAClassFund(beianHao, aliases)) return "A"
  if (/B$/i.test(beianHao) || aliases.some((name) => /B类/u.test(name))) return "B"
  if (/C$/i.test(beianHao) || aliases.some((name) => /C类/u.test(name))) return "C"
  return null
}

/** Whether email fund_name / attachment meta matches the target share class. */
function emailMetaMatchesShareClass(
  meta: string,
  beianHao: string,
  aliases: string[],
): boolean {
  const letter = targetShareClassLetter(beianHao, aliases)
  if (letter === "A") return /A类/u.test(meta)
  if (letter === "B") return /B类/u.test(meta)
  if (letter === "C") return /C类/u.test(meta)
  // Parent / unclassified: prefer rows that are not explicitly A/B/C share-class tagged.
  return !/[ABC]类/u.test(meta)
}

/** Extract product codes embedded in email metadata, e.g. 资产净值公告_SAVF39_… */
/** Investor/TA accounts that appear in Xingye 业绩报酬试算 subjects — not 备案号. */
function isLikelyTaAccountCode(code: string): boolean {
  const c = code.trim().toUpperCase()
  if (!c) return false
  // XY8002280517 / S18852474004 / QL8059373444 / NB8003591509
  if (/^(?:XY|QL|NB)\d{6,}$/u.test(c)) return true
  if (/^S\d{8,}$/u.test(c)) return true
  // Long digit tails are accounts; AMAC 备案号 is typically ≤8 alnum chars.
  if (/^[A-Z]{1,4}\d{8,}$/u.test(c)) return true
  return false
}

function extractEmbeddedProductCodes(...parts: Array<string | null | undefined>): string[] {
  const codes = new Set<string>()
  for (const part of parts) {
    const text = (part ?? "").trim()
    if (!text) continue
    for (const m of text.matchAll(/资产净值公告_([A-Z0-9]+)_/gi)) {
      if (m[1] && !isLikelyTaAccountCode(m[1])) codes.add(m[1].toUpperCase())
    }
    for (const m of text.matchAll(/_([A-Z]{1,6}\d+[A-Z]?)_/g)) {
      if (m[1] && !isLikelyTaAccountCode(m[1])) codes.add(m[1].toUpperCase())
    }
  }
  return Array.from(codes)
}

function fundSerialSuffix(name: string): string {
  const base = name
    .replace(/[ABC]类(?:份额)?$/u, "")
    .replace(/(私募证券投资基金|私募基金|证券投资基金|投资基金)$/u, "")
    .replace(/份额$/u, "")
    .replace(/\s+/g, "")
    .trim()
  return base.match(/[一二三四五六七八九十百千0-9]+号$/u)?.[0] ?? ""
}

function nameMatchesAlias(fundName: string | null, aliases: string[]): boolean {
  const name = (fundName ?? "").trim()
  if (!name) return false
  // AMAC / 跟踪 names keep the legal suffix and 份额
  // (`添禄投资添增2000二号私募证券投资基金C类份额`). Citics 【基金净值】
  // stores the short class name (`添禄投资添增2000二号C类`). Raw prefix
  // matching misses that pair, and the serial check then sees 二号 vs "".
  const nameKey = fundNameKey(name) ?? name
  const nameClass = shareClassLetterFromName(name)
  return aliases.some((alias) => {
    const a = alias.trim()
    if (!a) return false
    const aliasKey = fundNameKey(a) ?? a
    // 诚奇睿盈对冲 must not absorb 诚奇睿盈对冲2号.
    if (fundSerialSuffix(nameKey) !== fundSerialSuffix(aliasKey)) return false
    const aliasClass = shareClassLetterFromName(a)
    if (nameClass && aliasClass && nameClass !== aliasClass) return false
    return nameKey === aliasKey || nameKey.startsWith(aliasKey) || aliasKey.startsWith(nameKey)
      || name === a || name.startsWith(a) || a.startsWith(name)
  })
}

/** FOF multi-level 估值表 names the queried fund as an underlying holding, not the portfolio. */
export function isFofUnderlyingValuationEmailRow(row: EmailNavRawRow, beianHao: string): boolean {
  const beian = (beianHao ?? "").trim().toUpperCase()
  if (!beian) return false
  const meta = `${row.subject ?? ""}\0${row.attachment_filename ?? ""}`
  if (!/[_\s][1-9]级/u.test(meta)) return false
  const primary =
    meta.match(/【基金估值表】([A-Z0-9]+)_/u)?.[1]?.toUpperCase()
    ?? meta.match(/(?:^|[^A-Z0-9])([A-Z0-9]{4,8})_/u)?.[1]?.toUpperCase()
  return !!primary && primary !== beian
}

function isCustodyValuationEmailRow(row: EmailNavRawRow, beian: string): boolean {
  if (!beian) return false
  const meta = `${row.subject ?? ""} ${row.attachment_filename ?? ""}`.toUpperCase()
  return (
    row.source === "attachment_valuation_table"
    && meta.includes(beian)
    && /估值表/u.test(meta)
  )
}

/** Reject FOF multi-level 估值表 rows that name the queried fund as an underlying holding. */
export function buildEmailNavFofUnderlyingRejectFilter(
  recordAlias: string,
  beianHaoExpr: string,
): string {
  const e = recordAlias
  const meta = `COALESCE(${e}.subject, '') || E'\\n' || COALESCE(${e}.attachment_filename, '')`
  return `NOT (
    ${meta} ~ '[_[:space:]][1-9]级'
    AND ${beianHaoExpr} IS NOT NULL AND BTRIM(${beianHaoExpr}) <> ''
    AND COALESCE(
      (SELECT UPPER(m[1]) FROM regexp_matches(${meta}, '【基金估值表】([A-Z0-9]+)_', 'g') AS m LIMIT 1),
      (SELECT UPPER(m[1]) FROM regexp_matches(${meta}, '(?:^|[^A-Z0-9])([A-Z0-9]{4,8})_', 'g') AS m LIMIT 1)
    ) IS NOT NULL
    AND COALESCE(
      (SELECT UPPER(m[1]) FROM regexp_matches(${meta}, '【基金估值表】([A-Z0-9]+)_', 'g') AS m LIMIT 1),
      (SELECT UPPER(m[1]) FROM regexp_matches(${meta}, '(?:^|[^A-Z0-9])([A-Z0-9]{4,8})_', 'g') AS m LIMIT 1)
    ) <> UPPER(BTRIM(${beianHaoExpr}))
  )`
}

/**
 * One Citics workbook covering several funds.
 * `【基金净值】SAXN78等_九木套利1号…等_` and CMS `等N个产品` put the first
 * fund in the subject that every row shares. That subject is not the row's name.
 */
export function isCiticsBatchNavMail(
  subject: string | null | undefined,
  filename?: string | null,
): boolean {
  const text = `${subject ?? ""}\n${filename ?? ""}`
  if (/等\s*\d+\s*个产品/u.test(text)) return true
  return /【(?:基金净值|净值公告)】[A-Z0-9]+\s*等_/u.test(text)
}

/** Reject email rows that belong to a different share class / product code. */
export function emailRowMatchesFund(
  row: EmailNavRawRow,
  beianHao: string,
  aliases: string[],
): boolean {
  const beian = (beianHao ?? "").trim().toUpperCase()
  if (isFofUnderlyingValuationEmailRow(row, beianHao)) return false

  const productCode = usableEmailProductCode(row.product_code)
  const beianIsCode = isPlausibleEmailProductCode(beian)
  const batchMail = isCiticsBatchNavMail(row.subject, row.attachment_filename)
  // A batch workbook repeats the first fund in the subject and filename.
  // Only the row's own fund_name identifies it (SAXN78 must not take BHW97A).
  const metaForName = batchMail
    ? `${row.fund_name ?? ""}`
    : `${row.fund_name ?? ""} ${row.attachment_filename ?? ""} ${row.subject ?? ""}`
  const nameHit =
    nameMatchesAlias(row.fund_name, aliases)
    || aliases.some((alias) => alias.length >= 4 && metaForName.includes(alias))
  // Citics Auto-Disclosure is one product per mail; product_code (SAFFP4) can
  // differ from AMAC 备案号. A 等 batch is not that mail: a sibling row shares
  // the subject, and a code mismatch (or a code like BHW97A(A级)) stays a mismatch.
  const citicsSingleProduct = !batchMail && /【(?:基金净值|净值公告)】/u.test(`${row.subject ?? ""}\n${row.attachment_filename ?? ""}`)
  if (
    beianIsCode
    && productCode
    && !embeddedCodeMatchesBeian(productCode, beian)
    && !(citicsSingleProduct && nameHit)
  ) {
    return false
  }

  // Authoritative product_code match wins unless Citics reused that code for a
  // different product (SAFF24 进取 vs AMAC 金选500). Xingye 业绩报酬试算 subjects
  // embed investor TA accounts (…_XY8002280517_…) that must not override SBBC18.
  // Calendar years (2026) are not 备案号 — do not treat them as identity.
  if (beianIsCode && productCode && embeddedCodeMatchesBeian(productCode, beian)) {
    if (citicsSingleProduct && row.fund_name && aliases.length > 0 && !nameHit) {
      return false
    }
    // SJX860 交睿宏观配置1号 估值表 unit is the B-class holding, not JX860A.
    if (fundNameOverrideConflictsBeian(row.fund_name ?? "", beian)) return false
    return true
  }

  const embedded = extractEmbeddedProductCodes(row.fund_name, row.attachment_filename, row.subject)
    .filter((code) => isPlausibleEmailProductCode(code))
  const meta = `${row.attachment_filename ?? ""} ${row.subject ?? ""} ${row.fund_name ?? ""}`

  if (
    beianIsCode
    && embedded.length > 0
    && !embedded.some((code) => embeddedCodeMatchesBeian(code, beian))
    && !(citicsSingleProduct && nameHit)
  ) {
    return false
  }

  // Batch subjects name the first fund only. An empty fund_name must not
  // inherit that 备案号 (BHW97A(A级) is not a usable code, so the check above
  // never sees the mismatch).
  if (beianIsCode && meta.toUpperCase().includes(beian) && (nameHit || (!batchMail && !row.fund_name))) return true

  if (nameMatchesAlias(row.fund_name, aliases)) {
    if (
      embedded.length === 0
      || embedded.some((code) => embeddedCodeMatchesBeian(code, beian))
    ) {
      return true
    }
    // Name-based email-pool keys (no AMAC 备案号) still match Citics rows
    // whose 产品代码 collided with a different AMAC product.
    return citicsSingleProduct || !beianIsCode
  }

  return citicsSingleProduct && nameHit
}

/** SQL guard: keep rows whose embedded product code matches the fund beian_hao. */
export function buildEmailNavCodeGuard(
  recordAlias: string,
  beianHaoExpr: string,
): string {
  const e = recordAlias
  return `(
    ${beianHaoExpr} IS NULL OR BTRIM(${beianHaoExpr}) = ''
    OR COALESCE(${e}.fund_name, '') !~ '资产净值公告_[A-Z0-9]+_'
    OR COALESCE(${e}.fund_name, '') ILIKE '%资产净值公告\_' || BTRIM(${beianHaoExpr}) || '\_%'
  )`
}

/** Pick a single email source stream (one fund_name) instead of mixing per date. */
function selectEmailSourceStream(
  rows: EmailNavRawRow[],
  beianHao: string,
  aliases: string[],
): EmailNavRawRow[] {
  const filtered = rows.filter((row) => emailRowMatchesFund(row, beianHao, aliases))
  if (filtered.length === 0) return []

  const aClass = isAClassFund(beianHao, aliases)
  const classFiltered = filtered.filter((row) => {
    const meta = `${row.fund_name ?? ""} ${row.attachment_filename ?? ""}`
    return aClass ? /A类/u.test(meta) : !/A类/u.test(meta)
  })
  const pool = classFiltered.length > 0 ? classFiltered : filtered

  const byFundName = new Map<string, EmailNavRawRow[]>()
  for (const row of pool) {
    const key = (row.fund_name ?? "").trim() || "(unknown)"
    const list = byFundName.get(key) ?? []
    list.push(row)
    byFundName.set(key, list)
  }

  const beian = beianHao.trim().toUpperCase()
  let bestKey = ""
  let bestScore = -Infinity

  for (const [fundName, group] of byFundName) {
    let score = group.length
    const virtualCount = group.filter((row) => isPostInvestmentVirtualNavEmail(row.subject)).length
    if (virtualCount > 0) score += 1000 + virtualCount * 2
    const custodyValuation = beian
      ? group.filter((row) => isCustodyValuationEmailRow(row, beian)).length
      : 0
    if (custodyValuation > 0) score += 500 + custodyValuation * 2
    if (beian && group.some((row) => (row.product_code ?? "").trim().toUpperCase() === beian)) {
      score += 300
    }
    if (!fundName.startsWith("资产净值公告_")) score += 100
    if (beian && fundName.toUpperCase().includes(beian)) score += 50
    if (aliases.some((alias) => fundName === alias)) score += 40
    if (fundName.startsWith("资产净值公告_")) score -= 10
    if (score > bestScore) {
      bestScore = score
      bestKey = fundName
    }
  }

  const stream = byFundName.get(bestKey) ?? []
  const byDate = new Map<string, EmailNavRawRow>()
  for (const row of stream) {
    const prev = byDate.get(row.nav_date)
    if (!prev) {
      byDate.set(row.nav_date, row)
      continue
    }
    byDate.set(row.nav_date, preferEmailNavRow(prev, row, beian))
  }

  return Array.from(byDate.values()).sort((a, b) => a.nav_date.localeCompare(b.nav_date))
}

function isParentCodeEmailRow(row: EmailNavRawRow, beian: string): boolean {
  const code = (row.product_code ?? "").trim().toUpperCase()
  if (!code || !beian) return false
  if (code === beian) return false
  return shareClassProductCodesMatch(code, beian)
}

/** Same parent attachment publishing A/B share-class NAVs under one product_code (e.g. SBDW42 ~1.09 vs ~1.45). */
function collectMultiShareClassNavRows(dayRows: EmailNavRawRow[], beian: string): EmailNavRawRow[] {
  const beianU = beian.trim().toUpperCase()
  const related = dayRows.filter((row) => {
    const code = (row.product_code ?? "").trim().toUpperCase()
    if (!code) return false
    return embeddedCodeMatchesBeian(code, beianU)
  })
  const plausible = related.filter((row) => {
    const nav = emailRowEffectiveUnitNav(row)
    return nav != null && isPlausibleEmailUnitNav(nav, parseOptionalNav(row.cumulative_nav))
  })
  if (plausible.length <= 1) return plausible
  const navs = plausible
    .map((row) => emailRowEffectiveUnitNav(row))
    .filter((nav): nav is number => nav != null)
    .sort((a, b) => a - b)
  if (navs.length <= 1) return plausible
  if (navs[navs.length - 1] / navs[0] > 1.05) return plausible
  return plausible
}

/** When parent-code attachments publish multiple share-class NAVs on one date, keep the series-continuous point. */
function pickEmailNavRowWithContinuity(
  dayRows: EmailNavRawRow[],
  tierBest: EmailNavRawRow,
  beian: string,
  prevNav: number | null,
  aClass: boolean,
): EmailNavRawRow {
  // Attachment with real post-dividend 累计 must not lose to virtual fee rows whose
  // unit looks continuous but cum is wrong (SBPC20 AUM-as-nav attachments).
  if (emailRowHasAttachmentDividendOffset(tierBest)) return tierBest

  const plausible = collectMultiShareClassNavRows(dayRows, beian)
  if (plausible.length <= 1) return tierBest

  if (prevNav == null || prevNav <= 0) {
    const navs = plausible
      .map((row) => emailRowEffectiveUnitNav(row))
      .filter((nav): nav is number => nav != null)
      .sort((a, b) => a - b)
    if (navs.length > 1 && navs[navs.length - 1] / navs[0] > 1.05) {
      const targetNav = aClass ? navs[0] : navs[navs.length - 1]
      return plausible.find((row) => Math.abs(emailRowEffectiveUnitNav(row)! - targetNav) < 0.000001) ?? tierBest
    }
    const shareLetter = beian.slice(-1)
    if (!/[ABC]/.test(shareLetter)) return tierBest
    const targetNav = shareLetter === "A" ? navs[0] : navs[navs.length - 1]
    return plausible.find((row) => Math.abs(emailRowEffectiveUnitNav(row)! - targetNav) < 0.000001) ?? tierBest
  }

  const continuityPick = plausible.reduce((best, row) => {
    const nav = emailRowEffectiveUnitNav(row)!
    const bestNav = emailRowEffectiveUnitNav(best)!
    return Math.abs(nav / prevNav - 1) < Math.abs(bestNav / prevNav - 1) ? row : best
  })

  const tierNav = emailRowEffectiveUnitNav(tierBest)
  const contNav = emailRowEffectiveUnitNav(continuityPick)
  if (tierNav == null || contNav == null) return tierBest

  const tierMove = Math.abs(tierNav / prevNav - 1)
  const contMove = Math.abs(contNav / prevNav - 1)
  if (contMove <= 0.15 && tierMove > 0.15) return continuityPick
  return tierBest
}

/** Per-date best email row (virtual TA > attachment), with unit NAV correction for cum-as-unit rows. */
export function selectEmailNavSeriesRows(
  rows: EmailNavRawRow[],
  beianHao: string,
  aliases: string[],
): EmailNavRawRow[] {
  const filtered = rows.filter(
    (row) => !isFofUnderlyingValuationEmailRow(row, beianHao) && emailRowMatchesFund(row, beianHao, aliases),
  )
  if (filtered.length === 0) return []

  const aClass = isAClassFund(beianHao, aliases)
  const beian = beianHao.trim().toUpperCase()
  const correctionRule = lookupFundNavCorrectionRule(beianHao, aliases[0], aliases[1])
  const allowLargeNavJumps = correctionRule?.preserve_high_nav_scale === true
  const seriesStartDate = correctionRule?.series_start_date ?? null

  const filteredByDate = new Map<string, EmailNavRawRow[]>()
  for (const row of filtered) {
    const list = filteredByDate.get(row.nav_date) ?? []
    list.push(row)
    filteredByDate.set(row.nav_date, list)
  }

  const byDateGroups = new Map<string, EmailNavRawRow[]>()
  for (const [date, dayFiltered] of filteredByDate) {
    const dayPool = dayFiltered.filter((row) => {
      const meta = `${row.fund_name ?? ""} ${row.attachment_filename ?? ""}`
      return emailMetaMatchesShareClass(meta, beianHao, aliases)
    })
    const dayCodeFallback = dayFiltered.filter((row) => productCodeExactlyMatchesBeian(row, beian))
    const dayCandidates = dayPool.length > 0
      ? dayPool
      : (dayCodeFallback.length > 0 ? dayCodeFallback : dayFiltered)
    if (dayCandidates.length === 0) continue
    byDateGroups.set(date, dayCandidates)
  }

  const sortedDates = [...byDateGroups.keys()].sort()
  const selected: EmailNavRawRow[] = []
  let prevNav: number | null = null
  // Learned unit/cum from accepted rows. Attachment rows often store 累计 in both
  // columns (SGM870 2026-08-21); infer unit before the 15% jump skip so the date
  // is kept and applyEmailUnitNavCorrection is not starved of the row.
  let latestUnitCumRatio: number | null = null

  for (const date of sortedDates) {
    const dayFiltered = filteredByDate.get(date) ?? []
    const dayPool = dayFiltered.filter((row) => {
      const meta = `${row.fund_name ?? ""} ${row.attachment_filename ?? ""}`
      return emailMetaMatchesShareClass(meta, beianHao, aliases)
    })
    const dayCodeFallback = dayFiltered.filter((row) => productCodeExactlyMatchesBeian(row, beian))
    const usingShareClassFallback = dayPool.length === 0 && dayCodeFallback.length > 0
    const dayRows = [...(byDateGroups.get(date) ?? [])].sort((a, b) => {
      // PreferEmailNavRow keeps `current` on ties — match detail's ORDER BY id ASC
      // so multi-investor 【基金虚拟净值表现估算】 picks are not list/detail divergent.
      const aId = a.id != null && a.id !== "" ? Number(a.id) : NaN
      const bId = b.id != null && b.id !== "" ? Number(b.id) : NaN
      if (Number.isFinite(aId) && Number.isFinite(bId) && aId !== bId) return aId - bId
      return 0
    })
    let best = dayRows[0]
    for (let i = 1; i < dayRows.length; i++) {
      best = preferEmailNavRow(best, dayRows[i], beian)
    }
    best = pickEmailNavRowWithContinuity(dayRows, best, beian, prevNav, aClass)
    best = borrowSameUnitParentCumulative(best, dayFiltered, beian, aliases)
    let recovered = recoverPlausibleEmailUnitNav(
      parseOptionalNav(best.nav),
      parseOptionalNav(best.cumulative_nav),
      best.subject,
    )
    if (recovered == null) continue
    if (Math.abs(recovered - (parseOptionalNav(best.nav) ?? recovered)) >= 0.000001) {
      best = { ...best, nav: String(+recovered.toFixed(6)) }
    }
    let bestNav = recovered
    const looksLikeLargeJump =
      !allowLargeNavJumps
      && prevNav != null
      && bestNav != null
      && prevNav > 0
      && Math.abs(bestNav / prevNav - 1) > 0.15
      && collectMultiShareClassNavRows(dayRows, beian).length <= 1
    if (looksLikeLargeJump) {
      // Attachment rows often store 累计 in both columns (SGM870 2026-08-21).
      // Infer unit from the learned ratio before dropping the date as a spike.
      const unit0 = parseOptionalNav(best.nav)
      const cum0 = parseOptionalNav(best.cumulative_nav)
      const skipInfer =
        isCustodyValuationEmailRow(best, beian)
        || isPostInvestmentVirtualNavEmail(best.subject)
        || isParentCodeEmailRow(best, beian)
      let rescued = false
      if (
        !skipInfer
        && latestUnitCumRatio != null
        && unit0 != null
        && cum0 != null
        && Math.abs(unit0 - cum0) < 0.001
      ) {
        const inferred = inferEmailUnitNav(unit0, cum0, best.subject, latestUnitCumRatio)
        if (
          inferred < unit0 - 0.000001
          && prevNav != null
          && prevNav > 0
          && Math.abs(inferred / prevNav - 1) <= 0.15
        ) {
          bestNav = inferred
          best = {
            ...best,
            nav: String(+inferred.toFixed(6)),
            cumulative_nav: best.cumulative_nav ?? String(unit0),
          }
          rescued = true
        }
      }
      if (!rescued) {
        // Share-class / wrong-column spikes usually revert toward prevNav on later days.
        // Real volatile moves (墨雪鑫瑞 2023-11-08 +18%) stay near the new level — accept those,
        // otherwise skipping forever leaves prevNav stuck and drops the rest of the series.
        const dateIdx = sortedDates.indexOf(date)
        const aheadNavs: number[] = []
        for (let j = dateIdx + 1; j < sortedDates.length && aheadNavs.length < 5; j++) {
          const aheadRows = byDateGroups.get(sortedDates[j]) ?? []
          if (aheadRows.length === 0) continue
          let aheadBest = aheadRows[0]
          for (let k = 1; k < aheadRows.length; k++) {
            aheadBest = preferEmailNavRow(aheadBest, aheadRows[k], beian)
          }
          const aheadNav = recoverPlausibleEmailUnitNav(
            parseOptionalNav(aheadBest.nav),
            parseOptionalNav(aheadBest.cumulative_nav),
            aheadBest.subject,
          )
          if (aheadNav != null && aheadNav > 0) aheadNavs.push(aheadNav)
        }
        const nearNew = aheadNavs.filter((n) => Math.abs(n / bestNav - 1) <= 0.15).length
        const nearOld = aheadNavs.filter((n) => Math.abs(n / prevNav - 1) <= 0.15).length
        const sustainedNewScale = aheadNavs.length >= 2 && nearNew >= 2 && nearNew > nearOld
        if (!sustainedNewScale) {
          // One-off spike (or empty look-ahead) — keep prior date.
          continue
        }
      }
    }
    if (
      allowLargeNavJumps
      && seriesStartDate
      && date >= seriesStartDate
      && prevNav != null
      && bestNav != null
      && prevNav > 0
      && bestNav / prevNav >= 2
    ) {
      // Rebased NAV scale at correction-rule start — do not chain returns from old ~1 history.
      prevNav = null
    }
    selected.push(best)
    // Parent selecting an A/B/C sibling day must not move prevNav (SBHK26←BHK26A),
    // or the next custody print looks like a >15% spike and is dropped.
    const bestMeta = [best.fund_name, best.attachment_filename, best.subject].map((x) => x ?? "").join(" ")
    const offClassSibling =
      targetShareClassLetter(beianHao, aliases) == null
      && /[ABC]类/u.test(bestMeta)
    if (!usingShareClassFallback && !offClassSibling) {
      prevNav = bestNav
      const unit = bestNav
      const cum = parseOptionalNav(best.cumulative_nav)
      if (
        unit != null
        && cum != null
        && cum - unit > 0.05
        && isPlausibleEmailCumulativeNav(unit, cum)
        && !emailCumUnitRatioExceedsCap(unit, cum)
        && !isParentCodeEmailRow(best, beian)
      ) {
        latestUnitCumRatio = unit / cum
      }
    }
  }

  return applyEmailUnitNavCorrection(selected, beianHao)
}

function applyEmailUnitNavCorrection(rows: EmailNavRawRow[], beianHao: string): EmailNavRawRow[] {
  const beian = beianHao.trim().toUpperCase()
  let latestRatio: number | null = null
  return clearCorruptEmailCumulative(rows).map((row) => {
    let working = row
    let unit = parseOptionalNav(working.nav)
    let cum = parseOptionalNav(working.cumulative_nav)

    // Recover AUM / wrong-column unit BEFORE judging 累计. Otherwise SBPC20-style rows
    // (nav=基金资产净值, cum=true 累计) strip the good cum because cum << AUM.
    if (unit != null && !isPlausibleEmailUnitNav(unit, cum)) {
      const recovered = recoverPlausibleEmailUnitNav(unit, cum, working.subject)
      if (recovered != null) {
        working = { ...working, nav: String(+recovered.toFixed(6)) }
        unit = recovered
      }
    }

    if (unit != null && cum != null && !isPlausibleEmailCumulativeNav(unit, cum)) {
      working = { ...working, cumulative_nav: null }
      cum = null
    }

    if (
      unit != null && cum != null && cum - unit > 0.05 && !isParentCodeEmailRow(working, beian)
      && isPlausibleEmailCumulativeNav(unit, cum)
      && !emailCumUnitRatioExceedsCap(unit, cum)
    ) {
      latestRatio = unit / cum
    }
    if (isCustodyValuationEmailRow(working, beian)) {
      return working
    }
    if (isPostInvestmentVirtualNavEmail(working.subject)) {
      return working
    }
    if (isParentCodeEmailRow(working, beian)) {
      return working
    }
    if (unit == null || latestRatio == null) return working
    const corrected = inferEmailUnitNav(unit, cum, working.subject, latestRatio)
    if (Math.abs(corrected - unit) < 0.000001) return working
    return { ...working, nav: String(+corrected.toFixed(6)) }
  })
}

function rowsToEmailPoints(rows: EmailNavRawRow[]): EmailNavPoint[] {
  return rows.map((row) => ({
    price_date: row.nav_date,
    nav: row.nav,
    cumulative_nav: row.cumulative_nav,
    adjusted_nav: row.adjusted_nav,
    source: row.source,
    subject: row.subject,
    attachment_filename: row.attachment_filename,
  }))
}

/** SQL predicate matching an ops_email_nav_records row to a fund. */
export function buildEmailNavMatchCondition(
  recordAlias: string,
  beianHaoExpr: string,
  productNameExpr: string,
  shortNameExpr: string,
): string {
  const e = recordAlias
  const codeGuard = buildEmailNavCodeGuard(e, beianHaoExpr)
  return `(
    ${codeGuard}
    AND (
      (${beianHaoExpr} IS NOT NULL AND BTRIM(${beianHaoExpr}) <> '' AND (
        ${e}.product_code = BTRIM(${beianHaoExpr})
        OR ${sqlShareClassParentCodeMatch(`${e}.product_code`, beianHaoExpr)}
        OR COALESCE(${e}.attachment_filename, '') ILIKE '%' || BTRIM(${beianHaoExpr}) || '%'
        OR COALESCE(${e}.subject, '') ILIKE '%' || BTRIM(${beianHaoExpr}) || '%'
      ))
      OR ${sqlFundNameMatch(`${e}.fund_name`, productNameExpr)}
      OR (${shortNameExpr} IS NOT NULL AND BTRIM(${shortNameExpr}) <> '' AND ${sqlFundNameMatch(`${e}.fund_name`, shortNameExpr)})
      OR (
        BTRIM(COALESCE(${e}.product_code, '')) <> ''
        AND (
          COALESCE(${e}.subject, '') ILIKE '%' || BTRIM(${e}.product_code) || '%'
          OR COALESCE(${e}.attachment_filename, '') ILIKE '%' || BTRIM(${e}.product_code) || '%'
        )
        AND ${sqlFundNameMatch(`${e}.subject`, productNameExpr)}
      )
    )
  )`
}

/** Prefer 净值表 attachment, then 估值表 attachment, then body/subject fallbacks. */
export const EMAIL_NAV_SOURCE_PRIORITY = `CASE COALESCE(e.source, '')
  WHEN 'attachment_nav_table' THEN 0
  WHEN 'attachment_valuation_table' THEN 1
  ELSE 2
END`

/** Latest email NAV on or before cutoff, plus the prior point for return pct. */
export function buildEmailNavLatestJoins(
  beianHaoExpr: string,
  productNameExpr: string,
  shortNameExpr: string,
  cutoffExpr: string,
): string {
  const match = buildEmailNavMatchCondition("e", beianHaoExpr, productNameExpr, shortNameExpr)
  const fofReject = buildEmailNavFofUnderlyingRejectFilter("e", beianHaoExpr)
  const aClassGuard = `(
    CASE
      WHEN ${shortNameExpr} IS NOT NULL AND (${shortNameExpr} ILIKE '%A类%' OR ${productNameExpr} ILIKE '%A类%')
        OR ${beianHaoExpr} ~ 'A$'
        THEN COALESCE(e.fund_name, '') ILIKE '%A类%'
          OR COALESCE(e.attachment_filename, '') ILIKE '%A类%'
          OR (
            COALESCE(e.fund_name, '') NOT ILIKE '%B类%'
            AND COALESCE(e.fund_name, '') NOT ILIKE '%C类%'
            AND NOT (COALESCE(e.product_code, '') ~ '[BC]$')
          )
      ELSE COALESCE(e.fund_name, '') NOT ILIKE '%A类%' AND COALESCE(e.attachment_filename, '') NOT ILIKE '%A类%'
    END
  )`
  const virtualFilter = sqlPostInvestmentVirtualNavFilter("e")
  const virtualRatioSubquery = `
    SELECT (ev.nav / NULLIF(ev.cumulative_nav, 0))::numeric AS ratio
    FROM ops_email_nav_records ev
    WHERE ${buildEmailNavMatchCondition("ev", beianHaoExpr, productNameExpr, shortNameExpr)}
      AND ${buildEmailNavFofUnderlyingRejectFilter("ev", beianHaoExpr)}
      AND ${sqlPostInvestmentVirtualNavFilter("ev")}
      AND ev.nav_date <= ${cutoffExpr}
      AND ev.nav IS NOT NULL
      AND ev.cumulative_nav IS NOT NULL
      AND ev.cumulative_nav - ev.nav > 0.05
    ORDER BY ev.nav_date DESC, ev.id DESC
    LIMIT 1`
  const correctedNavExpr = `CASE
    WHEN ${virtualFilter} THEN e.nav::numeric
    WHEN e.cumulative_nav IS NOT NULL
      AND ABS(e.nav - e.cumulative_nav) < 0.001
      AND vr.ratio IS NOT NULL
      AND (e.nav * vr.ratio) >= 0.1
      AND (e.nav * vr.ratio) < e.nav
      THEN (e.nav * vr.ratio)::numeric
    ELSE e.nav::numeric
  END`
  const emailNavOrder = `
        e.nav_date DESC,
        CASE WHEN ${virtualFilter} THEN 0 ELSE 1 END,
        ${EMAIL_NAV_SOURCE_PRIORITY},
        CASE
          WHEN e.nav::numeric >= 0.1
            AND e.nav::numeric <= ${MAX_PLAUSIBLE_EMAIL_UNIT_NAV}
            AND (
              e.cumulative_nav IS NULL
              OR e.nav::numeric <= e.cumulative_nav::numeric * 10
            )
          THEN 0 ELSE 1 END,
        CASE WHEN ${beianHaoExpr} IS NOT NULL AND BTRIM(${beianHaoExpr}) <> ''
          AND BTRIM(COALESCE(e.product_code, '')) = BTRIM(${beianHaoExpr})
          THEN 0 ELSE 1 END,
        CASE WHEN COALESCE(e.subject, '') ILIKE '%虚拟计提净值表%'
          OR COALESCE(e.attachment_filename, '') ILIKE '%虚拟计提净值表%'
          THEN 1 ELSE 0 END,
        CASE WHEN COALESCE(e.fund_name, '') NOT LIKE '资产净值公告_%' THEN 0 ELSE 1 END,
        CASE WHEN ${beianHaoExpr} IS NOT NULL AND BTRIM(${beianHaoExpr}) <> ''
          AND (
            COALESCE(e.attachment_filename, '') ILIKE '%' || BTRIM(${beianHaoExpr}) || '%'
            OR COALESCE(e.subject, '') ILIKE '%' || BTRIM(${beianHaoExpr}) || '%'
            OR COALESCE(e.fund_name, '') ILIKE '%' || BTRIM(${beianHaoExpr}) || '%'
          )
          THEN 0 ELSE 1 END,
        e.id DESC`

  return `
    LEFT JOIN LATERAL (
      SELECT ${correctedNavExpr} AS nav, e.nav_date
      FROM ops_email_nav_records e
      LEFT JOIN LATERAL (${virtualRatioSubquery}) vr ON true
      WHERE ${match}
        AND ${fofReject}
        AND ${aClassGuard}
        AND ${EMAIL_NAV_PRIMARY_SOURCE_FILTER}
        AND e.nav_date <= ${cutoffExpr}
        AND e.nav IS NOT NULL
      ORDER BY ${emailNavOrder}
      LIMIT 1
    ) en ON true
    LEFT JOIN LATERAL (
      SELECT e.nav::numeric AS nav, e.nav_date
      FROM ops_email_nav_records e
      WHERE ${match}
        AND ${fofReject}
        AND ${aClassGuard}
        AND ${EMAIL_NAV_VALUATION_SOURCE_FILTER}
        AND e.nav_date <= ${cutoffExpr}
        AND e.nav IS NOT NULL
      ORDER BY
        e.nav_date DESC,
        CASE WHEN ${beianHaoExpr} IS NOT NULL AND BTRIM(${beianHaoExpr}) <> ''
          AND (
            COALESCE(e.attachment_filename, '') ILIKE '%' || BTRIM(${beianHaoExpr}) || '%'
            OR COALESCE(e.subject, '') ILIKE '%' || BTRIM(${beianHaoExpr}) || '%'
          )
          THEN 0 ELSE 1 END,
        e.id DESC
      LIMIT 1
    ) en_val ON true
    LEFT JOIN LATERAL (
      SELECT e.nav::numeric AS nav
      FROM ops_email_nav_records e
      WHERE ${match}
        AND ${fofReject}
        AND ${aClassGuard}
        AND (
          en.nav_date IS NOT NULL
          OR en_val.nav_date IS NOT NULL
        )
        AND e.nav_date < CASE
          WHEN en.nav_date IS NULL THEN en_val.nav_date
          WHEN en_val.nav_date IS NULL THEN en.nav_date
          WHEN en_val.nav_date > en.nav_date THEN en_val.nav_date
          ELSE en.nav_date
        END
        AND e.nav IS NOT NULL
        AND (
          (${EMAIL_NAV_PRIMARY_SOURCE_FILTER})
          OR ${EMAIL_NAV_VALUATION_SOURCE_FILTER}
        )
      ORDER BY ${emailNavOrder}
      LIMIT 1
    ) en_prev ON true
  `
}

export function buildEmailNavLatestExprs(
  fallbackNavExpr: string,
  fallbackDateExpr: string,
  fallbackPctExpr: string,
  legacyNavExpr?: string,
  legacyDateExpr?: string,
) {
  const legacyNav = legacyNavExpr ?? "NULL::numeric"
  const legacyDate = legacyDateExpr ?? "NULL::date"
  const currentNav = `CASE
    WHEN en.nav IS NULL THEN en_val.nav
    WHEN en_val.nav IS NULL THEN en.nav
    WHEN en_val.nav_date > en.nav_date THEN en_val.nav
    ELSE en.nav
  END`
  const currentDate = `CASE
    WHEN en.nav_date IS NULL THEN en_val.nav_date
    WHEN en_val.nav_date IS NULL THEN en.nav_date
    WHEN en_val.nav_date > en.nav_date THEN en_val.nav_date
    ELSE en.nav_date
  END`
  return {
    navExpr: `COALESCE(${currentNav}, ${legacyNav}, ${fallbackNavExpr})`,
    dateExpr: `COALESCE(${currentDate}, ${legacyDate}, CASE WHEN (${fallbackNavExpr}) IS NOT NULL THEN ${fallbackDateExpr} END)`,
    pctExpr: `CASE
      WHEN ${currentNav} IS NOT NULL AND en_prev.nav IS NOT NULL AND en_prev.nav <> 0
        THEN (${currentNav} / en_prev.nav - 1)
      ELSE ${fallbackPctExpr}
    END`,
  }
}

export type EmailNavManageRow = {
  id: string
  nav_date: string
  nav: string
  cumulative_nav: string | null
  source: string | null
}

function isVirtualNavRow(row: EmailNavRawRow): boolean {
  const subject = row.subject ?? ""
  // Xingye 业绩报酬试算表 xlsx is often named *_虚拟净值试算结果.xlsx but stores
  // official 单位净值 (not investor virtual NAV). Keep it on the pre_fee stream.
  if (/业绩报酬试算表/u.test(subject)) return false
  // Citics 【基金虚拟净值表现估算】 parses 实际净值 / 实际累计净值 into nav, not the
  // per-investor 虚拟净值 column. The subject still contains 虚拟, but the stored
  // series is the fund's official unit NAV and must stay on pre_fee. Otherwise a
  // manual upload that ends mid-month (STX591 through 2026-09-10) hides every later
  // trading day until the next non-virtual point.
  const meta = `${subject}\n${row.attachment_filename ?? ""}`
  if (/【基金虚拟净值表现估[算值](?:（[^】]{0,40}）)?】/u.test(meta)) return false
  return /虚拟/u.test(`${meta}${row.fund_name ?? ""}`)
}

type EmailNavRawRowWithId = EmailNavRawRow & { id: string }

async function queryEmailNavManageRawRows(
  beianHao: string,
  productName: string,
  shortName: string | null,
  extraNames: Array<string | null | undefined> = [],
): Promise<EmailNavRawRowWithId[]> {
  await ensureEmailNavTable()
  const aliases = collectFundNameAliases(productName, shortName, extraNames)
  const beian = emailCodeLookupKey(beianHao ?? "")
  const codeAliases = beian
    ? [...new Set([...alternateBeianCodesFor(beian), ...shareClassParentLookupCodes(beian)])]
    : []

  return query<EmailNavRawRowWithId>(
    `SELECT e.id::text AS id, e.nav_date::text AS nav_date, e.nav::text, e.cumulative_nav::text,
            e.adjusted_nav::text, e.product_code,
            e.fund_name, e.attachment_filename, e.subject, e.source
     FROM ops_email_nav_records e
     WHERE e.nav_date IS NOT NULL
       AND e.nav IS NOT NULL
       AND (
         ($1 <> '' AND (
           e.product_code = $1
           OR ($3::text[] IS NOT NULL AND cardinality($3::text[]) > 0 AND e.product_code = ANY($3::text[]))
           OR COALESCE(e.attachment_filename, '') ILIKE '%' || $1 || '%'
           OR COALESCE(e.subject, '') ILIKE '%' || $1 || '%'
         ))
         OR EXISTS (
           SELECT 1 FROM unnest($2::text[]) AS alias(name)
           WHERE name <> ''
             AND (
               BTRIM(e.fund_name) = alias.name
               OR BTRIM(e.fund_name) LIKE alias.name || '%'
             )
         )
       )
     ORDER BY e.nav_date ASC, e.id ASC`,
    [beian, aliases, codeAliases],
  )
}

function filterEmailNavManageStream(
  rows: EmailNavRawRowWithId[],
  beianHao: string,
  productName: string,
  shortName: string | null,
  navType: "pre_fee" | "virtual",
  extraNames: Array<string | null | undefined> = [],
): EmailNavRawRowWithId[] {
  const aliases = collectFundNameAliases(productName, shortName, extraNames)
  const beian = (beianHao ?? "").trim()
  const typeFiltered = rows.filter((row) =>
    navType === "virtual" ? isVirtualNavRow(row) : !isVirtualNavRow(row),
  )
  return selectEmailNavSeriesRows(typeFiltered, beian, aliases).map((row) => {
    const nav = row.nav
    const match =
      typeFiltered.find(
        (r) =>
          r.nav_date === row.nav_date
          && r.nav === nav
          && (r.fund_name ?? "") === (row.fund_name ?? ""),
      )
      ?? typeFiltered.find((r) => r.nav_date === row.nav_date && r.nav === nav)
      ?? typeFiltered.find((r) => r.nav_date === row.nav_date && r.fund_name === row.fund_name)
    return {
      ...(match ?? row),
      ...row,
      id: match?.id ?? row.nav_date,
    } as EmailNavRawRowWithId
  })
}

export async function loadEmailNavManagePoints(
  beianHao: string,
  productName: string,
  shortName: string | null,
  navType: "pre_fee" | "virtual",
  extraNames: Array<string | null | undefined> = [],
): Promise<EmailNavPoint[]> {
  const rows = await queryEmailNavManageRawRows(beianHao, productName, shortName, extraNames)
  const stream = filterEmailNavManageStream(rows, beianHao, productName, shortName, navType, extraNames)
  return stream.map((row) => ({
    price_date: row.nav_date,
    nav: row.nav,
    cumulative_nav: row.cumulative_nav,
    adjusted_nav: row.adjusted_nav,
    source: row.source,
    subject: row.subject,
    attachment_filename: row.attachment_filename,
  }))
}

export async function loadEmailNavManageRows(
  beianHao: string,
  productName: string,
  shortName: string | null,
  navType: "pre_fee" | "virtual",
  extraNames: Array<string | null | undefined> = [],
): Promise<EmailNavManageRow[]> {
  const rows = await queryEmailNavManageRawRows(beianHao, productName, shortName, extraNames)
  const stream = filterEmailNavManageStream(rows, beianHao, productName, shortName, navType, extraNames)
  return stream.map((row) => ({
    id: row.id ?? row.nav_date,
    nav_date: row.nav_date,
    nav: row.nav,
    cumulative_nav: row.cumulative_nav,
    source: row.source,
  }))
}

/** Parent 备案号 variants for an A/B/C code (NW169B → NW169, SNW169). */
function shareClassParentLookupCodes(beian: string): string[] {
  const code = beian.trim().toUpperCase()
  if (!/[ABC]$/u.test(code)) return []
  const stripped = stripShareClassFromProductCode(code)
  if (!stripped || stripped === code) return []
  const baseNoS = stripped.startsWith("S") ? stripped.slice(1) : stripped
  const baseWithS = stripped.startsWith("S") ? stripped : `S${stripped}`
  return [...new Set([baseNoS, baseWithS].filter((c) => c && c !== code))]
}

export async function loadEmailNavSeries(
  beianHao: string,
  productName: string,
  shortName: string | null,
  extraNames: Array<string | null | undefined> = [],
): Promise<EmailNavPoint[]> {
  await ensureEmailNavTable()
  const aliases = collectFundNameAliases(productName, shortName, extraNames)
  const beian = emailCodeLookupKey(beianHao ?? "")
  const codeAliases = beian
    ? [...new Set([...alternateBeianCodesFor(beian), ...shareClassParentLookupCodes(beian)])]
    : []

  const rows = await query<EmailNavRawRow>(
    `SELECT e.nav_date::text AS nav_date, e.nav::text, e.cumulative_nav::text,
            e.adjusted_nav::text, e.product_code,
            e.fund_name, e.attachment_filename, e.subject, e.source, e.id
     FROM ops_email_nav_records e
     WHERE e.nav_date IS NOT NULL
       AND e.nav IS NOT NULL
       AND (
         ($1 <> '' AND (
           e.product_code = $1
           OR ($3::text[] IS NOT NULL AND cardinality($3::text[]) > 0 AND e.product_code = ANY($3::text[]))
           OR COALESCE(e.attachment_filename, '') ILIKE '%' || $1 || '%'
           OR COALESCE(e.subject, '') ILIKE '%' || $1 || '%'
         ))
         OR EXISTS (
           SELECT 1 FROM unnest($2::text[]) AS alias(name)
           WHERE name <> ''
             AND (
               BTRIM(e.fund_name) = alias.name
               OR BTRIM(e.fund_name) LIKE alias.name || '%'
             )
         )
       )
     ORDER BY e.nav_date ASC, e.id ASC`,
    [beian, aliases, codeAliases],
  )

  const stream = selectEmailNavSeriesRows(rows, beian, aliases)
  return rowsToEmailPoints(stream)
}

const TYPE6_LEGACY_NAV_UNIONS = `
         SELECT price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change, 3 AS pri, 'platform' AS legacy_origin
         FROM private_fund_nav_group_type6
         WHERE beian_hao = $1

         UNION ALL

         SELECT price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change, 4 AS pri, 'platform' AS legacy_origin
         FROM private_fund_nav_group_type6
         WHERE $2 <> '' AND product_name = $2

         UNION ALL

         SELECT price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change, 5 AS pri, 'platform' AS legacy_origin
         FROM private_fund_nav_group_type6
         WHERE $3 <> '' AND product_name = $3

         UNION ALL
`

export type LegacyNavRowWithPri = LegacyNavRow & { pri: number }

/**
 * When group + per-fund tables disagree on the same date, prefer the row whose
 * 累计净值 stayed near the prior level through an ex-dividend unit drop (SLA063 pattern).
 */
export function preferLegacyNavRow(
  current: LegacyNavRow,
  candidate: LegacyNavRow,
  prev: LegacyNavRow | null,
  currentPri: number,
  candidatePri: number,
): LegacyNavRow {
  const currUnit = parseOptionalNav(current.nav)
  const candUnit = parseOptionalNav(candidate.nav)
  const currCum = parseOptionalNav(current.cum_nav_withdrawal) ?? parseOptionalNav(current.cumulative_nav)
  const candCum = parseOptionalNav(candidate.cum_nav_withdrawal) ?? parseOptionalNav(candidate.cumulative_nav)

  if (prev) {
    const prevUnit = parseOptionalNav(prev.nav)
    const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
    if (
      prevUnit != null && prevUnit > 0 && prevCum != null && prevCum > 0 &&
      currUnit != null && candUnit != null
    ) {
      const unitDrop = Math.max(
        currUnit < prevUnit ? (prevUnit - currUnit) / prevUnit : 0,
        candUnit < prevUnit ? (prevUnit - candUnit) / prevUnit : 0,
      )
      if (unitDrop > 0.015 && currCum != null && candCum != null) {
        const currGap = Math.abs(currCum - prevCum) / prevCum
        const candGap = Math.abs(candCum - prevCum) / prevCum
        if (candGap + 0.005 < currGap) return candidate
        if (currGap + 0.005 < candGap) return current
      }

      if (unitDrop > 0.015 && currCum != null && candCum != null && currUnit != null && candUnit != null) {
        const prevOffset = prevCum - prevUnit
        const currOffset = currCum - currUnit
        const candOffset = candCum - candUnit
        if (Math.abs(candOffset - prevOffset) + 0.02 < Math.abs(currOffset - prevOffset)) return candidate
        if (Math.abs(currOffset - prevOffset) + 0.02 < Math.abs(candOffset - prevOffset)) return current
      }
    }

    if (
      currUnit != null && candUnit != null && currCum != null && candCum != null &&
      prevUnit != null && prevCum != null && hasDividendOffset(prevUnit, prevCum)
    ) {
      const currDistinct = hasDistinctCumulative(currUnit, currCum)
      const candDistinct = hasDistinctCumulative(candUnit, candCum)
      if (candDistinct && !currDistinct) return candidate
      if (currDistinct && !candDistinct) return current
    }

    // Two feeds on one day. Keep the 复权 that still follows the previous
    // 复权 at the unit return. 火富牛 on a higher scale must not replace a
    // continuous Type6 复权 (SLN974 2025-03-28). A lone 火富牛 premium, with
    // no second feed within 10% of that return, still wins on priority.
    const prevAdj = parseOptionalNav(prev.cumulative_nav)
    const currAdj = parseOptionalNav(current.cumulative_nav)
    const candAdj = parseOptionalNav(candidate.cumulative_nav)
    if (
      prevAdj != null && prevAdj > 0 && prevUnit != null && prevUnit > 0
      && currUnit != null && currUnit > 0 && candUnit != null && candUnit > 0
      && currAdj != null && candAdj != null
      && isReasonableNav(prevAdj) && isReasonableNav(currAdj) && isReasonableNav(candAdj)
    ) {
      const currExpected = prevAdj * (currUnit / prevUnit)
      const candExpected = prevAdj * (candUnit / prevUnit)
      if (currExpected > 0 && candExpected > 0) {
        const currMiss = Math.abs(currAdj / currExpected - 1)
        const candMiss = Math.abs(candAdj / candExpected - 1)
        if (candMiss + 0.04 < currMiss && candMiss < 0.1) return candidate
        if (currMiss + 0.04 < candMiss && currMiss < 0.1) return current
      }
    }
  }

  return candidatePri < currentPri ? candidate : current
}

export function dedupeLegacyNavRowsByDate(rows: LegacyNavRowWithPri[]): LegacyNavRow[] {
  if (rows.length === 0) return []
  const sorted = [...rows].sort((a, b) => {
    const byDate = a.price_date.localeCompare(b.price_date)
    return byDate !== 0 ? byDate : a.pri - b.pri
  })
  const out: LegacyNavRow[] = []
  let i = 0
  while (i < sorted.length) {
    const date = sorted[i].price_date
    const group: LegacyNavRowWithPri[] = []
    while (i < sorted.length && sorted[i].price_date === date) {
      group.push(sorted[i])
      i += 1
    }
    let bestIdx = 0
    const prev = out[out.length - 1] ?? null
    for (let j = 1; j < group.length; j += 1) {
      const picked = preferLegacyNavRow(
        group[bestIdx],
        group[j],
        prev,
        group[bestIdx].pri,
        group[j].pri,
      )
      if (picked === group[j]) bestIdx = j
    }
    const { pri: _pri, ...row } = group[bestIdx]
    out.push(row)
  }
  return out
}

/** Legacy NAV tables (group / hy / per-fund). Optionally skip type6 — sparse for some 在管产品. */
export async function loadPrivateFundLegacyNavRows(
  beianHao: string,
  productName: string,
  shortName: string,
  options?: { excludeType6?: boolean },
): Promise<LegacyNavRow[]> {
  const excludeType6 = options?.excludeType6 ?? false
  const type6Block = excludeType6 ? "" : TYPE6_LEGACY_NAV_UNIONS
  try {
    const raw = await query<LegacyNavRowWithPri>(
      `       SELECT
          price_date::text AS price_date,
          nav::text,
          cumulative_nav::text,
          cum_nav_withdrawal::text,
          price_change::text,
          pri,
          legacy_origin
       FROM (
         SELECT price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change, 0 AS pri, 'fof99' AS legacy_origin
         FROM private_fund_nav
         WHERE beian_hao = $1

         UNION ALL

         SELECT price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change, 1 AS pri, 'fof99' AS legacy_origin
         FROM private_fund_nav
         WHERE $2 <> '' AND product_name = $2

         UNION ALL

         SELECT price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change, 2 AS pri, 'fof99' AS legacy_origin
         FROM private_fund_nav
         WHERE $3 <> '' AND product_name = $3

         UNION ALL

         ${type6Block}
         SELECT price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change, 6 AS pri, 'platform' AS legacy_origin
         FROM private_fund_nav_group
         WHERE beian_hao = $1

         UNION ALL

         SELECT price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change, 7 AS pri, 'platform' AS legacy_origin
         FROM private_fund_nav_group
         WHERE $2 <> '' AND product_name = $2

         UNION ALL

         SELECT price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change, 8 AS pri, 'platform' AS legacy_origin
         FROM private_fund_nav_group
         WHERE $3 <> '' AND product_name = $3

         UNION ALL

         SELECT price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change, 9 AS pri, 'platform' AS legacy_origin
         FROM private_fund_nav_group_hy
         WHERE beian_hao = $1

         UNION ALL

         SELECT price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change, 10 AS pri, 'platform' AS legacy_origin
         FROM private_fund_nav_group_hy
         WHERE $2 <> '' AND product_name = $2

         UNION ALL

         SELECT price_date, nav, cumulative_nav, cum_nav_withdrawal, price_change, 11 AS pri, 'platform' AS legacy_origin
         FROM private_fund_nav_group_hy
         WHERE $3 <> '' AND product_name = $3
       ) nav_union
       ORDER BY price_date ASC, pri ASC`,
      [beianHao, productName, shortName],
    )
    return dedupeLegacyNavRowsByDate(raw)
  } catch (err) {
    console.error("[loadPrivateFundLegacyNavRows]", err)
    return []
  }
}

export type LegacyNavRow = {
  price_date: string
  nav: string
  cumulative_nav: string
  cum_nav_withdrawal: string
  price_change: string
  /** Set by loadPrivateFundLegacyNavRows. fof99 rows yield only to 托管净值邮件. */
  legacy_origin?: "fof99" | "platform" | null
}

function hasDistinctCumulative(nav: number, cumulative: number | null): boolean {
  if (cumulative === null || !Number.isFinite(cumulative)) return false
  if (!Number.isFinite(nav) || nav <= 0) return false
  return Math.abs(cumulative - nav) / nav > 0.001
}

/** Reject a 累计 outside 0.1–100 or below 单位. A high cum/unit is not itself corrupt. */
function isPlausibleEmailCumulativeNav(
  unit: number,
  cum: number,
  _fundContext?: FundNavSeriesContext | null,
): boolean {
  if (!isReasonableNav(unit) || !isReasonableNav(cum)) return false
  if (cum < unit - 0.001) return false
  return true
}

function emailCumUnitRatioExceedsCap(unit: number, cum: number): boolean {
  return unit > 0 && cum / unit > MAX_PLAUSIBLE_EMAIL_CUM_UNIT_RATIO
}

/**
 * A manager reset of 单位净值 lands on 1.0000 after the fund has already traded
 * away from 1. The launch print is also 1.0000, so that opening cluster does not
 * count. Confirm with the dividend rule: 单位 drops sharply and 累计 stays put.
 */
function isConfirmedMidSeriesUnitReset(
  rows: Array<{ nav: string | null; cumulative_nav: string | null }>,
  index: number,
): boolean {
  const unit = parseOptionalNav(rows[index]?.nav)
  const cum = parseOptionalNav(rows[index]?.cumulative_nav)
  if (unit == null || cum == null || Math.abs(unit - 1) > 0.0001) return false

  let prevUnit: number | null = null
  let prevCum: number | null = null
  let sawUnitAwayFromReset = false
  for (let i = 0; i < index; i += 1) {
    const earlierUnit = parseOptionalNav(rows[i]?.nav)
    const earlierCum = parseOptionalNav(rows[i]?.cumulative_nav)
    if (earlierUnit == null) continue
    if (Math.abs(earlierUnit - 1) > 0.05) sawUnitAwayFromReset = true
    if (earlierCum != null) {
      prevUnit = earlierUnit
      prevCum = earlierCum
    }
  }
  if (!sawUnitAwayFromReset || prevUnit == null || prevCum == null) return false
  return isLikelyDividendExDate(prevUnit, unit, prevCum, cum)
}

/**
 * Drop a 累计 column that is not a series.
 *
 * - One or two dates above 2× inside an otherwise normal series (SBFM35 cum=3).
 *   Those cells taught unit inference a ratio near 0.34 and scaled later 单位.
 * - A column that does not move while 单位 does, and still sits above 2×
 *   (文艺复兴26号 累计 stuck near 6.3). A frozen column above about 8× is
 *   cleared even when 单位 is quiet (文艺复兴6号 ~16, a parse named 日期 ~12).
 *
 * A whole series above 2× whose 累计 moves with 单位 is kept so merge can
 * rebase a constant custodian offset, or use the 累计 as-is when it already
 * matches 火富牛 (SQX078).
 */
function seriesNavDate(row: { price_date?: string | null; nav_date?: string | null }): string {
  return String(row.price_date ?? row.nav_date ?? "").slice(0, 10)
}

/**
 * A dividend can push 累计/单位 just over 2 while 累计 itself keeps moving with
 * the previous 累计 (AVF39A 2026-10-26: unit 1.277 → 0.9774, 累计 1.9808 → 1.9582).
 * That cell is not the stray integer or a frozen column. Keep it, and keep the
 * following days whose 累计−单位 gap stays on the new level.
 *
 * A series that is already above 2× on the first row is not this case (R0423B,
 * the list sparkline). A one-off cell that jumps away from the prior gap
 * (SBFM35 cum=3) is not either.
 */
function dividendGapCumulativeIndexes<T extends {
  nav: string | null
  cumulative_nav: string | null
  price_date?: string | null
  nav_date?: string | null
}>(rows: T[]): Set<number> {
  const keep = new Set<number>()
  const order = rows
    .map((row, index) => ({ index, date: seriesNavDate(row) }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.index - b.index)

  let anchor: { unit: number; cum: number } | null = null
  for (const { index } of order) {
    const unit = parseOptionalNav(rows[index]?.nav)
    const cum = parseOptionalNav(rows[index]?.cumulative_nav)
    if (
      unit == null || cum == null
      || cum < unit - 0.001
      || !isReasonableNav(unit)
      || !isReasonableNav(cum)
    ) {
      anchor = null
      continue
    }
    if (!emailCumUnitRatioExceedsCap(unit, cum)) {
      anchor = hasDividendOffset(unit, cum) ? { unit, cum } : null
      continue
    }
    if (anchor == null) continue
    const gapHeld = Math.abs((cum - unit) - (anchor.cum - anchor.unit)) <= 0.01
    const continues = isLikelyDividendExDate(anchor.unit, unit, anchor.cum, cum)
      || (gapHeld && hasDividendOffset(unit, cum))
    if (!continues) {
      anchor = null
      continue
    }
    keep.add(index)
    anchor = { unit, cum }
  }
  return keep
}

function clearCorruptEmailCumulative<T extends {
  nav: string | null
  cumulative_nav: string | null
  adjusted_nav?: string | null
  price_date?: string | null
  nav_date?: string | null
}>(rows: T[]): T[] {
  if (rows.length === 0) return rows

  const parsed = rows.map((row) => {
    const unit = parseOptionalNav(row.nav)
    const cum = parseOptionalNav(row.cumulative_nav)
    const bounded = unit != null && cum != null
      && isReasonableNav(unit) && isReasonableNav(cum)
      && cum >= unit - 0.001
    const high = unit != null && cum != null && bounded && emailCumUnitRatioExceedsCap(unit, cum)
    return { unit, cum, bounded, high }
  })

  const clear = new Set<number>()
  const highIndexes = parsed.flatMap((row, index) => (row.high ? [index] : []))
  const normalCumCount = parsed.filter((row) => row.bounded && !row.high).length
  if (highIndexes.length >= 1 && highIndexes.length <= 2 && normalCumCount >= 1) {
    const dividendGap = dividendGapCumulativeIndexes(rows)
    for (const index of highIndexes) {
      if (isConfirmedMidSeriesUnitReset(rows, index)) continue
      if (dividendGap.has(index)) continue
      clear.add(index)
    }
  }

  const both = parsed.filter((row): row is { unit: number; cum: number; bounded: true; high: boolean } => (
    row.bounded && row.unit != null && row.cum != null
  ))
  if (both.length >= 8) {
    const unitRange = Math.max(...both.map((row) => row.unit)) - Math.min(...both.map((row) => row.unit))
    const cumRange = Math.max(...both.map((row) => row.cum)) - Math.min(...both.map((row) => row.cum))
    const ratios = both.map((row) => row.cum / row.unit).sort((a, b) => a - b)
    const medRatio = ratios[Math.floor(ratios.length / 2)] ?? 0
    const unitMovesCumStuck = medRatio > MAX_PLAUSIBLE_EMAIL_CUM_UNIT_RATIO
      && unitRange > 0.05
      && cumRange <= 0.10
      && cumRange < unitRange * 0.25
    const extremeFrozen = medRatio > EXTREME_FROZEN_CUM_UNIT_RATIO && cumRange <= 0.05
    if (unitMovesCumStuck || extremeFrozen) {
      for (let index = 0; index < parsed.length; index += 1) {
        if (parsed[index]?.cum != null) clear.add(index)
      }
    }
  }

  if (clear.size === 0) return rows
  return rows.map((row, index) => {
    if (!clear.has(index)) return row
    const cum = parsed[index]?.cum
    const adj = parseOptionalNav(row.adjusted_nav)
    const adjustedNav = cum != null && adj != null && Math.abs(adj - cum) < 0.001 ? null : row.adjusted_nav
    return { ...row, cumulative_nav: null, adjusted_nav: adjustedNav }
  })
}

/** Reject FOF virtual performance-fee rows whose cum sits below unit (not fund 累计净值). */
function isUsableEmailCumulativeNav(
  unit: number,
  cum: number | null,
  fundContext?: FundNavSeriesContext | null,
): boolean {
  if (cum == null || !isReasonableNav(cum)) return false
  if (!hasDistinctCumulative(unit, cum)) return false
  if (!isPlausibleEmailCumulativeNav(unit, cum, fundContext)) return false
  return cum >= unit - 0.001
}

/** Cumulative NAV materially above unit NAV — post-dividend structure.
 *
 * Threshold is 0.03/unit (common small cash dividend). Use a 1e-6 epsilon so float
 * subtraction on exact round gaps still counts:
 * - 0.05: 1.2328 − 1.1828 → 0.049999… (九鞅禾禧五号B类 2023-12-21)
 * - 0.03: 1.0459 − 1.0159 → 0.03 (九鞅禾瑞十号C类 2023-12-20)
 *
 * If the gate stays at 0.05, a later larger dividend makes `alignPreDividendNavRows`
 * treat the earlier 0.03 era as pre-dividend and collapse 累计→单位, then jump on the
 * next ex-div (禾瑞十号C类 chart step-up around 2024-12-20).
 *
 * Email unit/cum *ratio learning* still uses a separate raw `> 0.05` check — do not
 * conflate that with this post-dividend regime gate.
 */
function hasDividendOffset(unit: number, cum: number): boolean {
  return cum - unit > 0.03 - 1e-6
}

/** Email 复权 is meaningful only when strictly above 累计 (attachments often copy cum into adj). */
function isPlausibleEmailAdjustedNav(cum: number | null, adj: number | null): boolean {
  if (adj == null || cum == null || !isReasonableNav(adj) || !isReasonableNav(cum)) return false
  return adj > cum + 0.001
}

function findFirstDividendRowIndex(rows: LegacyNavRow[]): number {
  for (let i = 0; i < rows.length; i += 1) {
    const unit = parseOptionalNav(rows[i].nav)
    const cum = parseOptionalNav(rows[i].cum_nav_withdrawal) ?? parseOptionalNav(rows[i].cumulative_nav)
    if (unit != null && cum != null && hasDividendOffset(unit, cum)) return i
  }
  return rows.length
}

/** Before the first dividend date, 单位/累计/复权 should all equal unit NAV. */
function alignPreDividendNavRows(rows: LegacyNavRow[]): LegacyNavRow[] {
  const sorted = rows.map((row) => ({ ...row }))
  const firstDiv = findFirstDividendRowIndex(sorted)
  for (let i = 0; i < firstDiv; i += 1) {
    const unit = parseOptionalNav(sorted[i].nav)
    if (unit == null || !isReasonableNav(unit)) continue
    const v = String(+unit.toFixed(6))
    sorted[i].cum_nav_withdrawal = v
    sorted[i].cumulative_nav = v
  }
  return sorted
}

function parseOptionalNav(value: string | null | undefined): number | null {
  if (value == null || value === "") return null
  const n = parseFloat(value)
  return Number.isFinite(n) ? n : null
}

/** Unit NAV drop while cumulative NAV stays near/above its prior level — likely ex-dividend. */
function isLikelyDividendExDate(
  prevUnit: number,
  unit: number,
  prevCum: number,
  currCum?: number | null,
): boolean {
  if (prevUnit <= 0 || unit <= 0 || prevCum <= 0) return false
  const unitDrop = (prevUnit - unit) / prevUnit
  if (unitDrop < 0.015) return false
  const cumRef = currCum ?? unit
  if (!(unit < prevUnit * 0.985)) return false

  // Classic: unit drops sharply while cumulative NAV stays near its prior level.
  if (cumRef >= prevCum * 0.995 && cumRef <= prevCum * 1.05) return true

  // Soft first ex-div (SBPC20 2026-06-11): unit collapses (~20%) while cum only dips a little
  // and a post-dividend gap (cum > unit) appears. Without this, daily change uses the unit
  // ratio (−19%) and syncExDivAdjustedNav never seeds adj > cum.
  if (currCum == null) return false
  const cumDrop = (prevCum - cumRef) / prevCum
  return (
    unitDrop >= 0.10
    && cumDrop < unitDrop * 0.35
    && cumRef >= unit - 0.001
    && hasDividendOffset(unit, cumRef)
  )
}

function chainCumulative(
  prevCum: number,
  prevUnit: number,
  unit: number,
  currCum?: number | null,
): number {
  if (isLikelyDividendExDate(prevUnit, unit, prevCum, currCum)) {
    return currCum ?? prevCum
  }
  return prevCum * (unit / prevUnit)
}

function isReasonableNav(n: number): boolean {
  return Number.isFinite(n) && n >= 0.1 && n <= 100
}

/**
 * The stored 累计 already sits on the new 单位, so the dividend gap is closed.
 * `unit + old gap` would open it again and spike 复权 for one day.
 */
function sourceAlreadyClosedDividendGap(
  unit: number,
  currCum: number | null | undefined,
  cumUnitGap: number,
  currAdj: number | null | undefined,
): boolean {
  if (currAdj == null || currCum == null || !(cumUnitGap > 0.05)) return false
  if (Math.abs(currCum - unit) > Math.max(0.01, unit * 0.005)) return false
  // 复权 copied from 单位 is not a published level (SBPC20 2026-07-02). Rechain that.
  if (Math.abs(currAdj - unit) <= Math.max(0.01, unit * 0.005)) return false
  return Math.abs(currCum - (unit + cumUnitGap)) >= 0.05
}

/**
 * Rechain 累计 / 复权 from the prior row when email refreshed unit NAV only.
 *
 * @param currCum - Current row's cum_nav_withdrawal if already set (e.g. email provided it).
 *   When supplied and the dividend check passes, this value is used directly as the output cum
 *   instead of estimating from the unit-ratio. This prevents refreshDerivedForUnitOnlyEmailRows
 *   from discarding a correctly set cumulative NAV on ex-dividend dates.
 */
function rechainDerivedFromPrev(
  prev: LegacyNavRow,
  unit: number,
  currCum?: number | null,
  currAdj?: number | null,
): { cum: string; adj: string } | null {
  const prevUnit = parseOptionalNav(prev.nav)
  const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
  let prevAdj = parseOptionalNav(prev.cumulative_nav) ?? parseOptionalNav(prev.cum_nav_withdrawal)
  if (prevAdj != null && !isReasonableNav(prevAdj)) {
    prevAdj = parseOptionalNav(prev.cum_nav_withdrawal) ?? prevCum
  }
  if (prevUnit == null || prevUnit <= 0 || prevCum == null || prevAdj == null) return null
  if (!isReasonableNav(unit) || !isReasonableNav(prevUnit) || !isReasonableNav(prevCum) || !isReasonableNav(prevAdj)) {
    return null
  }

  const unitRatio = unit / prevUnit
  const prevCumW = parseOptionalNav(prev.cum_nav_withdrawal) ?? prevCum
  const prevPostDiv = hasDividendOffset(prevUnit, prevCumW)

  // Email corrected a legacy halved unit (large jump) — preserve cum-unit gap from prior post-div row.
  // A unit that merely returns to the stored 累计 (SEM163 2020-05-11, SVC066 2024-02-23)
  // has already closed that gap. Adding it again writes a one-day 复权 jump.
  if ((unitRatio <= 0.5 || unitRatio >= 1.5) && prevPostDiv) {
    const cumUnitGap = prevCumW - prevUnit
    // Unit rebound (>=1.5) or rebase/halving (<=0.5) that already sits on 单位
    // for 累计 must not reopen the old gap (SEM163 rebound; SCB622 2020-04-10).
    if (sourceAlreadyClosedDividendGap(unit, currCum, cumUnitGap, currAdj)) return null
    if (cumUnitGap > 0.05) {
      const cum = unit + cumUnitGap
      const adj = prevCumW > 0 ? prevAdj * cum / prevCumW : cum
      if (isReasonableNav(adj) && isReasonableNav(cum)) {
        return { cum: String(+cum.toFixed(6)), adj: String(+adj.toFixed(6)) }
      }
    }
    return null
  }

  if (unitRatio <= 0.5 || unitRatio >= 1.5) return null

  // Ex-dividend day: unit dropped while cumulative NAV stays near its prior level.
  // When currCum is available (set by email), pass it to the dividend check so the
  // new cumulative level (not the dropped unit) is used for comparison.
  if (isLikelyDividendExDate(prevUnit, unit, prevCumW, currCum ?? undefined)) {
    const cumUnitGap = prevCumW - prevUnit
    // Prefer the already-known currCum; fall back to estimation only when absent.
    const cum = currCum ?? (cumUnitGap > 0.01 ? unit + cumUnitGap : prevCumW * unitRatio)
    if (!isReasonableNav(cum)) return null
    // Match syncExDivAdjustedNav: on first ex-div use unit-drop D so adj keeps a
    // reinvestment premium above cum (gap-only D collapses adj to cum when cum dipped).
    const gapD = (cum - unit) - (prevCumW - prevUnit)
    const unitDropD = prevUnit - unit
    const D_new =
      !hasDividendOffset(prevUnit, prevCumW) && unitDropD > gapD + 0.001
        ? unitDropD
        : gapD
    const adjFromReinvest = prevAdj * (unit + D_new) / prevUnit
    const adjFromCumRatio = prevCumW > 0 ? prevAdj * cum / prevCumW : prevAdj * unitRatio
    const adj = Math.max(adjFromReinvest, adjFromCumRatio, cum)
    if (!isReasonableNav(adj)) return null
    return { cum: String(+cum.toFixed(6)), adj: String(+adj.toFixed(6)) }
  }

  if (!prevPostDiv) {
    // Unit-only email on a different scale from the legacy row still on this date
    // (凡二量化中证500增强4号1期 SQX646). After 2021-10-15 the custodian file
    // stores 单位=累计=复权 about 6% below Type6, so the usable-cum check leaves
    // the Type6 累计 in place. Copying that lower unit into 复权 is a one-day
    // spike (2022-01-07 −7.9%) that the next Type6 day reverses. Keep the legacy
    // 累计 when it still continues the previous day and the new unit is off that
    // 累计. A frozen 累计 (unit moved, 累计 did not) is still replaced.
    const cumStep = currCum != null && prevCumW > 0 ? Math.abs(currCum / prevCumW - 1) : null
    if (
      currCum != null
      && cumStep != null
      && isReasonableNav(currCum)
      && cumStep <= 0.08
      && cumStep > 0.0001
      && Math.abs(unit / currCum - 1) >= 0.03
    ) {
      const adj = prevAdj * currCum / prevCumW
      if (isReasonableNav(adj) && adj >= currCum - 0.001) {
        return { cum: String(+currCum.toFixed(6)), adj: String(+adj.toFixed(6)) }
      }
    }
    const v = String(+unit.toFixed(6))
    return { cum: v, adj: v }
  }

  const cumUnitGap = prevCum - prevUnit
  // Unit caught up to a flat 累计 (SST556 2024-09-02, ratio just under 1/0.7).
  // The stored 复权 did not move. Carrying the old gap makes a one-day spike.
  if (unit > prevUnit && sourceAlreadyClosedDividendGap(unit, currCum, prevCumW - prevUnit, currAdj)) return null
  const cum = cumUnitGap > 0.01 ? unit + cumUnitGap : prevCum * unitRatio
  // Email-confirmed 累计 on a normal post-div day (constant cum-unit gap): grow 复权 at
  // the unit return. Cum-ratio adj understates returns when the dividend gap is large
  // (SQX078). SBAH99-style rows where currCum drifts from the gap keep cum-ratio adj.
  if (
    currCum != null
    && cumUnitGap > 0.05
    && !isLikelyDividendExDate(prevUnit, unit, prevCumW, currCum)
  ) {
    const emailGapCum = unit + (prevCumW - prevUnit)
    if (Math.abs(currCum - emailGapCum) < 0.003) {
      const adjFromUnit = prevAdj * unitRatio
      // A real reinvestment premium (复权 at or above 累计) follows the unit
      // return, even when a down week then puts 复权 under 累计. A large
      // cash-dividend gap makes 累计 an arithmetic sum (AWM31C 2026-07-17
      // −15.8%, 2026-10-30 −9.0%). Cum-ratio 复权 hides that loss. Once that
      // has happened, later weeks with the same gap keep the unit return.
      // A legacy row already slightly under 累计 (SBAH99, about 0.5%) keeps
      // the cum-ratio so the adj/cum scale does not change.
      const prevAboveCum = prevAdj + 0.001 >= prevCumW
      const prevAlreadyBelow = prevAdj < prevCumW * 0.99
      if (
        isReasonableNav(adjFromUnit)
        && adjFromUnit + 0.001 >= unit
        && (adjFromUnit + 0.001 >= currCum || prevAboveCum || prevAlreadyBelow)
      ) {
        return { cum: String(+currCum.toFixed(6)), adj: String(+adjFromUnit.toFixed(6)) }
      }
    }
    // The row's own 累计 left the old dividend gap and sits on 单位, and 单位
    // itself jumped by 30% or more (SBGS17 2026-07-24 1.863/2.355 → 2026-07-31
    // 1.113/1.113). That is a second series, not a stale 累计. Keep it.
    // A smaller week still falls through and carries the gap.
    const levelBreak =
      (unitRatio <= 0.7 || unitRatio >= 1 / 0.7)
      && Math.abs(currCum - unit) <= Math.max(0.01, unit * 0.005)
      && Math.abs(currCum - emailGapCum) >= 0.05
    if (levelBreak) {
      const v = String(+currCum.toFixed(6))
      return { cum: v, adj: v }
    }
  }
  // Grow adj at the cumulative rate to maintain adj/cum ratio constant (≥ 1 after ex-div).
  let adj = prevCum > 0 ? prevAdj * cum / prevCum : prevAdj * unitRatio
  // Prior row may already have adj slightly below cum (SVL369). Do not emit adj < cum.
  if (adj < cum) adj = cum
  if (!isReasonableNav(adj) || !isReasonableNav(cum)) return null

  return { cum: String(+cum.toFixed(6)), adj: String(+adj.toFixed(6)) }
}

/**
 * Refresh derived NAV only on dates where email supplied unit NAV without cumulative.
 *
 * When the row already has a cum_nav_withdrawal (set by mergeNavSeriesWithEmail from the email),
 * pass it to rechainDerivedFromPrev so ex-dividend dates are correctly detected even when the
 * previous row had unit == cum (no prior dividend history).  Without this, a fund receiving its
 * first dividend would have its correctly-sourced cumulative NAV overwritten with unit NAV.
 */
function refreshDerivedForEmailRows(
  rows: LegacyNavRow[],
  unitOnlyEmailDates: Set<string>,
  adjOnlyEmailDates: Set<string>,
): LegacyNavRow[] {
  if (unitOnlyEmailDates.size === 0 && adjOnlyEmailDates.size === 0) return rows

  const sorted = rows.map((row) => ({ ...row }))
  for (let i = 0; i < sorted.length; i += 1) {
    const date = sorted[i].price_date
    const adjOnly = adjOnlyEmailDates.has(date)
    const unitOnly = unitOnlyEmailDates.has(date)
    if ((!adjOnly && !unitOnly) || i === 0) continue
    const unit = parseOptionalNav(sorted[i].nav)
    if (unit == null) continue
    const currCum = parseOptionalNav(sorted[i].cum_nav_withdrawal)
    const rechained = rechainDerivedFromPrev(
      sorted[i - 1],
      unit,
      currCum,
      parseOptionalNav(sorted[i].cumulative_nav),
    )
    if (rechained) {
      if (!adjOnly) {
        sorted[i].cum_nav_withdrawal = rechained.cum
      }
      sorted[i].cumulative_nav = rechained.adj
    }
  }
  return sorted
}

/** After ex-div unit fix, align 复权 with the reinvestment factor on that date.
 *
 * Uses the dividend-reinvestment formula: prevAdj × (unit + D_new) / prevUnit,
 * where D_new = new dividend paid = (cum - unit) - (prevCum - prevUnit).
 * This ensures adj > cum on the ex-div date so that subsequent rechaining
 * (which maintains the adj/cum ratio) always keeps adj ≥ cum.
 */
function syncExDivAdjustedNav(rows: LegacyNavRow[]): LegacyNavRow[] {
  const sorted = rows.map((row) => ({ ...row }))
  for (let i = 1; i < sorted.length; i += 1) {
    const curr = sorted[i]
    const prev = sorted[i - 1]
    const unit = parseOptionalNav(curr.nav)
    const cum = parseOptionalNav(curr.cum_nav_withdrawal) ?? parseOptionalNav(curr.cumulative_nav)
    const prevUnit = parseOptionalNav(prev.nav)
    const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
    const prevAdj = parseOptionalNav(prev.cumulative_nav) ?? parseOptionalNav(prev.cum_nav_withdrawal)
    if (
      unit == null || cum == null || prevUnit == null || prevCum == null || prevAdj == null
      || !isLikelyDividendExDate(prevUnit, unit, prevCum, cum)
    ) {
      continue
    }
    // Skip only when adj already has a true reinvestment premium above cum.
    // Email often copies cum into adj (adj == cum) — that must not block the formula.
    const existingAdj = parseOptionalNav(curr.cumulative_nav)
    if (existingAdj != null && existingAdj > cum + 0.001) continue

    // D_new = newly distributed dividend per unit = increase in (cum - unit) gap.
    // On the *first* ex-div (prev had unit ≈ cum), gap-based D understates the cash
    // dividend when cum also dips slightly — use the unit drop so adj stays near prevAdj
    // (reinvested), producing adj > cum (SBPC20 Jun 11 → reference adj/cum ≈ 1.025).
    const gapD = (cum - unit) - (prevCum - prevUnit)
    const unitDropD = prevUnit - unit
    const D_new =
      !hasDividendOffset(prevUnit, prevCum) && unitDropD > gapD + 0.001
        ? unitDropD
        : gapD
    const newAdj = +(prevAdj * (unit + D_new) / prevUnit).toFixed(6)
    if (isReasonableNav(newAdj) && newAdj >= cum) {
      curr.cumulative_nav = String(newAdj)
    }
  }
  return sorted
}

/** Forward-chain 复权净值 from the previous row for dates where it is missing (null/empty).
 *
 * This fills in the adj series for managed-product rows that come from ops_team_nav_manual
 * (which stores unit + cumulative only), after syncExDivAdjustedNav has anchored the ex-div
 * date's adj value.
 *
 * Also fills in cum_nav_withdrawal when absent, so that subsequent rechaining steps can
 * correctly distinguish cum from adj and preserve the adj/cum ratio (> 1) across chains
 * of unit-only email rows.
 */
function propagateMissingAdjRows(rows: LegacyNavRow[]): LegacyNavRow[] {
  const sorted = rows.map((row) => ({ ...row }))
  for (let i = 1; i < sorted.length; i += 1) {
    if (parseOptionalNav(sorted[i].cumulative_nav) != null) continue
    const unit = parseOptionalNav(sorted[i].nav)
    if (unit == null) continue
    const rechained = rechainDerivedFromPrev(sorted[i - 1], unit)
    if (rechained) {
      sorted[i].cumulative_nav = rechained.adj
      // If cum_nav_withdrawal is absent, set it from the rechained value so the next
      // iteration can use it as prevCum (not prevAdj as fallback), preserving adj > cum.
      if (!parseOptionalNav(sorted[i].cum_nav_withdrawal)) {
        sorted[i].cum_nav_withdrawal = rechained.cum
      }
    }
  }
  return sorted
}

/** Guard against corrupt legacy values blowing up charts/metrics. */
function inferUnitNavFromTrustedFields(sorted: LegacyNavRow[], i: number): number | null {
  const row = sorted[i]
  const prev = i > 0 ? sorted[i - 1] : null
  const cum = parseOptionalNav(row.cum_nav_withdrawal)
  const adj = parseOptionalNav(row.cumulative_nav)

  if (cum != null && isReasonableNav(cum) && adj != null && isReasonableNav(adj)) {
    const gap = cum - adj
    if (Math.abs(gap) < 0.005) return cum
    if (gap > 0.005 && gap < 0.5) return cum - gap
  }

  const trusted = cum != null && isReasonableNav(cum)
    ? cum
    : adj != null && isReasonableNav(adj)
      ? adj
      : null
  if (trusted == null) return null

  if (prev) {
    const prevUnit = parseOptionalNav(prev.nav)
    const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
    if (prevUnit != null && isReasonableNav(prevUnit) && prevCum != null && isReasonableNav(prevCum) && prevCum > 0) {
      return prevUnit * (trusted / prevCum)
    }
  }

  return trusted
}

/** Replace corrupt unit NAV (e.g. legacy DB spikes) when 累计/复权 on the row are sane. */
function repairCorruptUnitNavRows(rows: LegacyNavRow[]): LegacyNavRow[] {
  const sorted = rows.map((row) => ({ ...row }))

  for (let i = 0; i < sorted.length; i += 1) {
    const unit = parseOptionalNav(sorted[i].nav)
    if (unit == null || isReasonableNav(unit)) continue

    const repaired = inferUnitNavFromTrustedFields(sorted, i)
    if (repaired != null && isReasonableNav(repaired)) {
      sorted[i].nav = String(+repaired.toFixed(6))
    }
  }

  return sorted
}

function clampSanityNavRows(rows: LegacyNavRow[]): LegacyNavRow[] {
  const sorted = rows.map((row) => ({ ...row }))

  for (let i = 0; i < sorted.length; i += 1) {
    let unit = parseOptionalNav(sorted[i].nav)
    if (unit != null && !isReasonableNav(unit)) {
      const repaired = inferUnitNavFromTrustedFields(sorted, i)
      if (repaired != null && isReasonableNav(repaired)) {
        sorted[i].nav = String(+repaired.toFixed(6))
        unit = repaired
      }
    }
    if (unit != null && !isReasonableNav(unit)) continue

    for (const field of ["cum_nav_withdrawal", "cumulative_nav"] as const) {
      const value = parseOptionalNav(sorted[i][field])
      if (value != null && isReasonableNav(value)) continue
      if (i === 0 || unit == null) {
        sorted[i][field] = unit != null ? String(unit) : sorted[i][field]
        continue
      }
      const rechained = rechainDerivedFromPrev(sorted[i - 1], unit)
      if (rechained) {
        sorted[i][field] = field === "cum_nav_withdrawal" ? rechained.cum : rechained.adj
        // A negative 复权 is replaced from the prior dividend gap, but the
        // collapsed 累计 was still reasonable so the loop left it on 单位.
        // The next day then sees no gap and the carried 复权 cliffs (SVL369 2023-08-14).
        if (field === "cumulative_nav" && unit != null) {
          const cumNow = parseOptionalNav(sorted[i].cum_nav_withdrawal)
          const carriedCum = parseFloat(rechained.cum)
          if (
            cumNow != null
            && Math.abs(cumNow - unit) <= Math.max(0.01, unit * 0.005)
            && carriedCum - unit > 0.03
          ) {
            sorted[i].cum_nav_withdrawal = rechained.cum
          }
        }
      } else if (unit != null) {
        sorted[i][field] = String(unit)
      }
    }
  }

  return sorted
}

/**
 * History workbooks sometimes store 累计净值 in 单位, 累计, and 复权.
 * SN3221 宏锡量化CTA7号 2026-06-05 is stored as 2.4871 / 2.4871. The real row is
 * 单位 1.2049 and 累计 2.4871 (the same cash-dividend gap as 2026-05-29).
 * The return-index filter then deletes June–August and leaves a hole before
 * the September mail, which already has a separate 单位.
 *
 * When this value sits on the previous 累计, recover 单位 by keeping that gap.
 * A print that is already near 单位, or that is not near 累计, is left alone.
 */
export function unitFromCopiedCumulative(
  prev: LegacyNavRow | null,
  emailNav: number,
  emailCum: number | null,
): number | null {
  if (!prev) return null
  if (!Number.isFinite(emailNav) || emailNav <= 0) return null
  if (emailCum != null && hasDistinctCumulative(emailNav, emailCum)) return null

  const prevUnit = parseOptionalNav(prev.nav)
  const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
  if (prevUnit == null || prevUnit <= 0 || prevCum == null || prevCum <= 0) return null
  if (!hasDividendOffset(prevUnit, prevCum)) return null
  // Above 4× is a wrong column (文艺复兴6号 sits near 16×), not a dividend gap to copy.
  if (prevCum / prevUnit > 4) return null

  const distCum = Math.abs(emailNav / prevCum - 1)
  const distUnit = Math.abs(emailNav / prevUnit - 1)
  // A quiet unit print, or a number that is not the continuing 累计, is not this case.
  if (distUnit <= 0.15) return null
  if (distCum > 0.2 || distCum >= distUnit) return null

  const inferred = +(emailNav - (prevCum - prevUnit)).toFixed(6)
  if (!isReasonableNav(inferred) || inferred >= emailNav - 0.01) return null

  // A large move versus the anchor is a different regime (a split, or 累计 from
  // before this dividend). Week-to-week fill still chains in the merge, where
  // each step uses the previous kept row.
  if (Math.abs(inferred / prevUnit - 1) > 0.25) return null
  return inferred
}

function emailNavLooksLikeCumulativeNotUnit(
  prev: LegacyNavRow | null,
  emailNav: number,
  emailCum: number | null,
): boolean {
  if (!prev) return false
  if (emailCum != null && hasDistinctCumulative(emailNav, emailCum)) return false

  const prevUnit = parseOptionalNav(prev.nav)
  const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
  if (prevUnit == null || prevUnit <= 0 || prevCum == null || prevCum <= 0) return false

  const navToPrevUnit = emailNav / prevUnit
  const navToPrevCum = emailNav / prevCum

  // Email value continued from cumulative level (+/- a few %) while unit NAV should have dropped.
  return navToPrevCum > 0.99 && navToPrevCum < 1.05 && navToPrevUnit > 1.05
}

/**
 * Fix rows where unit NAV was stored as cumulative NAV on an ex-dividend date
 * (unit == cum on the row, but the next row already has unit < cum).
 */
export function sanitizeMisassignedUnitNavRows(rows: LegacyNavRow[]): LegacyNavRow[] {
  if (rows.length < 2) return rows

  const sorted = rows.map((row) => ({ ...row }))
  for (let i = 0; i < sorted.length; i += 1) {
    const curr = sorted[i]
    const currUnit = parseOptionalNav(curr.nav)
    const currCum = parseOptionalNav(curr.cum_nav_withdrawal) ?? parseOptionalNav(curr.cumulative_nav)
    if (currUnit == null || currCum == null || currCum <= 0) continue
    if (Math.abs(currUnit - currCum) / currCum > 0.001) continue

    const prev = i > 0 ? sorted[i - 1] : null
    const next = i < sorted.length - 1 ? sorted[i + 1] : null
    if (!prev || !next) continue

    const prevUnit = parseOptionalNav(prev.nav)
    const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
    const nextUnit = parseOptionalNav(next.nav)
    const nextCum = parseOptionalNav(next.cum_nav_withdrawal) ?? parseOptionalNav(next.cumulative_nav)
    const nextAdj = parseOptionalNav(next.cumulative_nav)
    if (prevUnit == null || prevUnit <= 0 || nextUnit == null || nextUnit <= 0 || nextCum == null) continue

    // Post-dividend neighbors with a mild unit bridge and no middle spike —
    // middle row needs cum rechain, not unit reassignment (SBPC20 Jul 2 regression).
    if (
      prevCum != null &&
      hasDividendOffset(prevUnit, prevCum) &&
      hasDividendOffset(nextUnit, nextCum) &&
      Math.abs(nextUnit / prevUnit - 1) <= 0.02 &&
      Math.abs(currUnit / prevUnit - 1) < 0.05 &&
      Math.abs(currUnit / nextUnit - 1) < 0.05
    ) {
      continue
    }

    const nextRatio = nextAdj != null && nextAdj > nextUnit * 1.001
      ? nextAdj / nextUnit
      : nextCum / nextUnit
    if (nextRatio < 1.02) continue
    if (Math.abs(nextUnit - nextCum) / nextCum <= 0.001) continue

    const currVsPrev = currUnit / prevUnit
    const tracksPrevCum = prevCum != null && currUnit >= prevCum * 0.99 && currUnit <= prevCum * 1.05
    // Only the ex-div row itself stores cum as unit (sharp jump to cum level), not the prior equal unit==cum day.
    if (!tracksPrevCum && (currVsPrev <= 0.995 || currVsPrev >= 1.05)) continue
    if (tracksPrevCum && currVsPrev < 1.01) continue
    // A pre-dividend run keeps 单位 = 累计 on every day, then the next row is the
    // real unit reset (GT288A 2025-06-09 → 2025-06-10, unit 1.1871 → 1.0000 while
    // 累计 stays ~1.19). That prior day is the real unit. A misassigned ex-div
    // row sits after a day that already has 累计 > 单位.
    // A unit-only previous day has not shown a dividend gap either. 汇融CTA增强13号B类
    // 2026-12-08 is unit-only 1.088, 2026-12-09 is 单位=累计 1.0876, and 2026-12-11
    // is the first ex-div (单位 1.0067 / 累计 1.0867). Dividing 12-09 by that next
    // ratio rewrote it to 1.0075 and the following 复权 spiked.
    if (prevCum == null) continue
    if (
      Math.abs(prevUnit - prevCum) / prevCum <= 0.001
      && currVsPrev > 0.9
      && currVsPrev < 1.1
    ) {
      continue
    }

    const fixedUnit = currCum / nextRatio
    if (!Number.isFinite(fixedUnit) || fixedUnit <= 0 || fixedUnit >= currCum) continue
    curr.nav = String(+fixedUnit.toFixed(6))
  }

  return sorted
}

/**
 * Remove single-day V-shaped NAV outliers (bad legacy row dips/spikes while neighbors agree).
 * Catches ~7–15% one-day moves that immediately revert — below the 30% spike threshold in
 * refreshStaleDerivedFields but enough to distort max-drawdown and period returns.
 */
function sanitizeVShapeNavOutliers(rows: LegacyNavRow[]): LegacyNavRow[] {
  if (rows.length < 3) return rows

  const sorted = rows.map((row) => ({ ...row }))
  const OUTLIER_THRESHOLD = 0.07
  const NEIGHBOR_TOLERANCE = 0.06

  for (let i = 1; i < sorted.length - 1; i += 1) {
    const prev = sorted[i - 1]
    const curr = sorted[i]
    const next = sorted[i + 1]

    const prevUnit = parseOptionalNav(prev.nav)
    const currUnit = parseOptionalNav(curr.nav)
    const nextUnit = parseOptionalNav(next.nav)
    if (
      prevUnit == null || currUnit == null || nextUnit == null ||
      !isReasonableNav(prevUnit) || !isReasonableNav(currUnit) || !isReasonableNav(nextUnit)
    ) {
      continue
    }

    const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
    const currCum = parseOptionalNav(curr.cum_nav_withdrawal) ?? parseOptionalNav(curr.cumulative_nav)
    const nextCum = parseOptionalNav(next.cum_nav_withdrawal) ?? parseOptionalNav(next.cumulative_nav)
    const unitBridge = Math.abs(nextUnit / prevUnit - 1)
    if (
      prevCum != null && currCum != null &&
      isLikelyDividendExDate(prevUnit, currUnit, prevCum, currCum)
    ) {
      continue
    }

    const isCollapsedCumBetweenPostDiv =
      prevCum != null && currCum != null && nextCum != null &&
      hasDividendOffset(prevUnit, prevCum) &&
      hasDividendOffset(nextUnit, nextCum) &&
      !hasDividendOffset(currUnit, currCum) &&
      unitBridge <= 0.02 &&
      Math.abs(currUnit / prevUnit - 1) < OUTLIER_THRESHOLD &&
      Math.abs(currUnit / nextUnit - 1) < OUTLIER_THRESHOLD
    if (isCollapsedCumBetweenPostDiv) {
      const rechained = rechainDerivedFromPrev(prev, currUnit, currCum)
      if (rechained) {
        curr.cum_nav_withdrawal = rechained.cum
        curr.cumulative_nav = rechained.adj
      }
      continue
    }

    const unitDevPrev = Math.abs(currUnit / prevUnit - 1)
    const unitDevNext = Math.abs(currUnit / nextUnit - 1)
    const isUnitVShape =
      unitDevPrev >= OUTLIER_THRESHOLD &&
      unitDevNext >= OUTLIER_THRESHOLD &&
      unitBridge <= NEIGHBOR_TOLERANCE

    // Missing 复权 must not fall back to 累计. An email row that only has 累计 yet
    // would make a real adj/cum premium on the middle date look like a one-day
    // spike (R0423B 2026-02-13 复权 2.878 between two 累计-only neighbors).
    const prevAdj = parseOptionalNav(prev.cumulative_nav)
    const currAdj = parseOptionalNav(curr.cumulative_nav)
    const nextAdj = parseOptionalNav(next.cumulative_nav)
    // Consecutive rows split by 春节 / 国庆 / 劳动节 / 清明 / 端午 / 中秋 / 元旦
    // are not one session. A real 复权 premium must not be flattened across that
    // closure (R0423B 2026-02-13 → 2026-02-24). A plain weekend still counts as
    // one step, so a Friday-to-Friday corrupt print is still repaired (SLA033).
    const holidayClosure =
      gapCrossesCnStatutoryHoliday(prev.price_date, curr.price_date)
      || gapCrossesCnStatutoryHoliday(curr.price_date, next.price_date)
    const isAdjVShape =
      !holidayClosure &&
      prevAdj != null && currAdj != null && nextAdj != null &&
      isReasonableNav(prevAdj) && isReasonableNav(currAdj) && isReasonableNav(nextAdj) &&
      unitBridge <= 0.02 &&
      Math.abs(currAdj / prevAdj - 1) >= OUTLIER_THRESHOLD &&
      Math.abs(currAdj / nextAdj - 1) >= OUTLIER_THRESHOLD &&
      Math.abs(nextAdj / prevAdj - 1) <= NEIGHBOR_TOLERANCE

    if (!isUnitVShape && !isAdjVShape) continue

    // 单位, 累计, and 复权 all stepped and came back together. That is the
    // vendor print (SCY439 2024-06-26), not a bad unit cell. Flattening 单位
    // and rechaining 复权 from the previous 累计 invents a larger jump.
    const columnConfirmsMove = (prevValue: number | null, currValue: number | null, nextValue: number | null) =>
      prevValue != null && currValue != null && nextValue != null
      && isReasonableNav(prevValue) && isReasonableNav(currValue) && isReasonableNav(nextValue)
      && Math.abs(currValue / prevValue - 1) >= OUTLIER_THRESHOLD
      && Math.abs(currValue / nextValue - 1) >= OUTLIER_THRESHOLD
      && Math.abs(nextValue / prevValue - 1) <= NEIGHBOR_TOLERANCE
    // 累计 − 单位 held still across the dip. Both columns moved by the same
    // cash amount, so this is the vendor print. A large dividend gap makes the
    // 累计 percentage smaller than the 单位 percentage, and the 7% test then
    // misses a real week (AWM31C 2026-11-20: 单位 −13.2%, 累计 −6.3%, gap
    // stayed 0.8018). Averaging the neighbors invented a unit NAV.
    const gapOf = (unitValue: number | null, cumValue: number | null) =>
      unitValue != null && cumValue != null ? cumValue - unitValue : null
    const prevGap = gapOf(prevUnit, prevCum)
    const currGap = gapOf(currUnit, currCum)
    const nextGap = gapOf(nextUnit, nextCum)
    const gapConfirmsMove =
      prevGap != null && currGap != null && nextGap != null
      && prevGap > 0.03
      && Math.abs(currGap - prevGap) <= 0.003
      && Math.abs(nextGap - prevGap) <= 0.003
    if (
      isUnitVShape
      && (
        columnConfirmsMove(prevCum, currCum, nextCum)
        || columnConfirmsMove(prevAdj, currAdj, nextAdj)
        || gapConfirmsMove
      )
    ) {
      continue
    }

    if (isUnitVShape) {
      // 托管净值表 often prints 累计 = 单位. Merge drops that 累计 as "not
      // distinct", so the row arrives here with only 单位. Neighbors a few
      // percent apart then make a real week look like a V, and the average
      // replaces the print (SH1956 量锐7号 2026-11-20: 4.9896 between 5.6296
      // and 5.4069 became 5.51825). A filled 累计 that did not move is still
      // repaired below. A filled 累计 that moved with 单位 was kept above.
      if (currCum == null && currAdj == null) continue
      const fixedUnit = unitBridge <= 0.02
        ? prevUnit
        : +((prevUnit + nextUnit) / 2).toFixed(6)
      curr.nav = String(fixedUnit)
      const rechained = rechainDerivedFromPrev(prev, fixedUnit, prevCum ?? undefined)
      if (rechained) {
        curr.cum_nav_withdrawal = rechained.cum
        curr.cumulative_nav = rechained.adj
      }
      continue
    }

    // 复权 wiggles while 累计 already carries the dividend gap (SLN974
    // 2025-06-30, type6 复权 1.419 → 1.533 → 1.419). Replacing both columns
    // with unit + the old gap writes a larger one-day jump.
    if (currCum != null && hasDividendOffset(currUnit, currCum)) continue

    const unit = currUnit
    const rechained = rechainDerivedFromPrev(prev, unit, currCum ?? undefined)
    if (rechained) {
      curr.cum_nav_withdrawal = rechained.cum
      curr.cumulative_nav = rechained.adj
    }
  }

  return sorted
}

const ISOLATED_SPIKE_RATIO = 2

function navFieldsAllEqual(row: LegacyNavRow): boolean {
  const unit = parseOptionalNav(row.nav)
  if (unit == null || unit <= 0) return false
  const cum = parseOptionalNav(row.cum_nav_withdrawal) ?? parseOptionalNav(row.cumulative_nav)
  const adj = parseOptionalNav(row.cumulative_nav)
  if (cum != null && Math.abs(unit - cum) / unit > 0.001) return false
  if (adj != null && Math.abs(unit - adj) / unit > 0.001) return false
  return true
}

function isReturnIndexLikeRow(row: LegacyNavRow, baselineUnit: number): boolean {
  if (!navFieldsAllEqual(row)) return false
  const unit = parseOptionalNav(row.nav)
  if (unit == null || baselineUnit <= 0) return false
  return unit / baselineUnit >= ISOLATED_SPIKE_RATIO
}

/** Typical unit NAV from recent rows before index `i` (excludes already-inflated values). */
function typicalUnitNavBefore(rows: LegacyNavRow[], i: number): number | null {
  const window = rows.slice(Math.max(0, i - 30), i)
  const units = window
    .map((row) => parseOptionalNav(row.nav))
    .filter((u): u is number => u != null && u > 0 && u < 2.5)
  if (units.length === 0) return null
  units.sort((a, b) => a - b)
  return units[Math.floor(units.length / 2)]
}

function isReturnIndexLikeVsHistory(row: LegacyNavRow, rows: LegacyNavRow[], index: number): boolean {
  if (!navFieldsAllEqual(row)) return false
  const unit = parseOptionalNav(row.nav)
  if (unit == null) return false
  const typical = typicalUnitNavBefore(rows, index)
  if (typical != null && typical > 0 && unit / typical >= ISOLATED_SPIKE_RATIO) {
    return true
  }
  if (index > 0) {
    const prevUnit = parseOptionalNav(rows[index - 1].nav)
    if (prevUnit != null && prevUnit > 0 && unit / prevUnit >= ISOLATED_SPIKE_RATIO) {
      return true
    }
  }
  return false
}

/** Last row before `beforeIdx` whose unit NAV is not a return-index spike vs recent history. */
function findLastSaneNavIndex(rows: LegacyNavRow[], beforeIdx: number): number {
  for (let i = Math.min(beforeIdx - 1, rows.length - 1); i >= 0; i -= 1) {
    const unit = parseOptionalNav(rows[i].nav)
    if (unit == null || !isReasonableNav(unit)) continue
    if (isReturnIndexLikeVsHistory(rows[i], rows, i)) continue
    return i
  }
  return -1
}

/**
 * Drop trailing run of return-index rows (unit=cum=adj at ~成立以来倍数) after a sane baseline.
 * Handles multi-day tails where only the first row spiked vs baseline (SBDF95 2026-07-07/08).
 */
function sanitizeReturnIndexTail(rows: LegacyNavRow[]): LegacyNavRow[] {
  if (rows.length < 2) return rows

  const baselineIdx = findLastSaneNavIndex(rows, rows.length)
  if (baselineIdx < 0) return rows

  const baselineUnit = parseOptionalNav(rows[baselineIdx].nav)
  if (baselineUnit == null || baselineUnit <= 0) return rows

  let cutFrom = rows.length
  for (let i = rows.length - 1; i > baselineIdx; i -= 1) {
    if (!isReturnIndexLikeRow(rows[i], baselineUnit)) break
    cutFrom = i
  }

  if (cutFrom >= rows.length) return rows
  return rows.slice(0, cutFrom)
}

/** True when an adjacent unit step inside [from, toExclusive) at least doubles. */
function runHasDoublingStep(rows: LegacyNavRow[], from: number, toExclusive: number): boolean {
  for (let k = Math.max(1, from); k < toExclusive; k += 1) {
    const prev = parseOptionalNav(rows[k - 1]?.nav)
    const cur = parseOptionalNav(rows[k]?.nav)
    if (prev != null && prev > 0 && cur != null && cur / prev >= ISOLATED_SPIKE_RATIO) return true
  }
  return false
}

/**
 * Drop a mid-series return-index burst (vendor stored 累计收益指数 as 单位净值)
 * and strip the leftover fake ex-div 累计/复权 once unit NAV resumes the old scale.
 *
 * SXK911 擎丰1号3期 2023-04/05: 1.006 → 1.62 → 12.19 (all-equal) → unit reset
 * to 1.00 while 累计 stayed ~12.2, so 复权 locked in a 12× factor (+1328%).
 * Tail-only sanitizers miss this because the corrupt run is not at the end.
 * A grind with no 2× week is kept even when unit later rebases (SAAL90).
 */
function sanitizeReturnIndexBurst(rows: LegacyNavRow[]): LegacyNavRow[] {
  if (rows.length < 3) return rows

  const START_RATIO = 1.5
  const drop = new Set<number>()
  const reset = new Set<number>()

  let i = 1
  while (i < rows.length) {
    const typical = typicalUnitNavBefore(rows, i) ?? parseOptionalNav(rows[i - 1]?.nav)
    const unit = parseOptionalNav(rows[i].nav)
    if (
      typical == null || typical <= 0 ||
      unit == null ||
      !navFieldsAllEqual(rows[i]) ||
      unit / typical < START_RATIO
    ) {
      i += 1
      continue
    }

    let j = i
    let peak = unit
    while (j < rows.length) {
      const u = parseOptionalNav(rows[j].nav)
      if (u == null || u / typical < START_RATIO) break
      if (!navFieldsAllEqual(rows[j]) && u < peak * 0.8) break
      peak = Math.max(peak, u)
      j += 1
    }

    if (peak / typical < ISOLATED_SPIKE_RATIO) {
      i += 1
      continue
    }

    if (j >= rows.length) {
      // The elevated run never mean-reverts. Drop it only when some step at
      // least doubles (SBDF95 1.02 → 4.66 stored 成立以来倍数 as 单位净值).
      // A grind that stays high is the fund's own NAV (SQU767 0.57 → 2.81,
      // largest week +17%) and must be kept, including later 净值表 points.
      let jumpAt = -1
      const entryPrev = parseOptionalNav(rows[i - 1]?.nav)
      if (entryPrev != null && entryPrev > 0 && unit != null && unit / entryPrev >= ISOLATED_SPIKE_RATIO) {
        jumpAt = i
      } else {
        for (let k = i + 1; k < rows.length; k += 1) {
          const prev = parseOptionalNav(rows[k - 1].nav)
          const cur = parseOptionalNav(rows[k].nav)
          if (prev != null && prev > 0 && cur != null && cur / prev >= ISOLATED_SPIKE_RATIO) {
            jumpAt = k
            break
          }
        }
      }
      if (jumpAt >= 0) {
        for (let k = jumpAt; k < rows.length; k += 1) drop.add(k)
      }
      break
    }

    const afterUnit = parseOptionalNav(rows[j].nav)
    if (afterUnit == null || afterUnit / typical >= START_RATIO) {
      i += 1
      continue
    }

    // The unit came back down. Drop the run only when some week at least
    // doubles (SXK911 1.62 → 12.19). A grind that later rebases is the fund's
    // own NAV (SAAL90 1.32 → 3.85 over 39 weeks, then unit 1.00 while 累计
    // continues); deleting it leaves a 中间缺失 hole.
    if (!runHasDoublingStep(rows, i, j)) {
      i = j
      continue
    }

    for (let k = i; k < j; k += 1) drop.add(k)
    for (let k = j; k < rows.length; k += 1) {
      const u = parseOptionalNav(rows[k].nav)
      const c = parseOptionalNav(rows[k].cum_nav_withdrawal) ?? parseOptionalNav(rows[k].cumulative_nav)
      if (u == null || u / typical >= START_RATIO) break
      if (c != null && c / Math.max(u, typical) >= ISOLATED_SPIKE_RATIO) {
        reset.add(k)
        continue
      }
      break
    }
    i = j
  }

  if (drop.size === 0 && reset.size === 0) return rows
  return rows.flatMap((row, idx) => {
    if (drop.has(idx)) return []
    if (!reset.has(idx)) return [row]
    const unit = parseOptionalNav(row.nav)
    if (unit == null) return [row]
    const v = String(+unit.toFixed(6))
    return [{ ...row, nav: v, cumulative_nav: v, cum_nav_withdrawal: v }]
  })
}

/**
 * Drop terminal (or gap) rows where unit/cum/adj collapsed to one value that jumped
 * >100% from the prior row — e.g. legacy platform storing cumulative-return index as NAV.
 * V-shaped middle outliers are left for sanitizeVShapeNavOutliers.
 */
function sanitizeIsolatedNavSpikes(rows: LegacyNavRow[]): LegacyNavRow[] {
  if (rows.length < 2) return rows

  return rows.filter((row, i, sorted) => {
    if (i === 0) return true
    const prev = sorted[i - 1]
    const next = i < sorted.length - 1 ? sorted[i + 1] : null

    const currUnit = parseOptionalNav(row.nav)
    const prevUnit = parseOptionalNav(prev.nav)
    if (currUnit == null || prevUnit == null || prevUnit <= 0) return true

    const ratio = currUnit / prevUnit
    if (ratio < ISOLATED_SPIKE_RATIO && ratio > 1 / ISOLATED_SPIKE_RATIO) return true

    const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
    const currCum = parseOptionalNav(row.cum_nav_withdrawal) ?? parseOptionalNav(row.cumulative_nav)
    if (
      prevCum != null && currCum != null &&
      isLikelyDividendExDate(prevUnit, currUnit, prevCum, currCum)
    ) {
      return true
    }

    if (!navFieldsAllEqual(row)) return true

    if (next) {
      const nextUnit = parseOptionalNav(next.nav)
      if (nextUnit != null && Math.abs(nextUnit / prevUnit - 1) <= 0.06) {
        return true
      }
    }

    return false
  })
}

/** Fix stale/spike 累计/复权 when unit moved but derived fields did not. */
function refreshStaleDerivedFields(rows: LegacyNavRow[]): LegacyNavRow[] {
  const sorted = rows.map((row) => ({ ...row }))

  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]
    const curr = sorted[i]
    const unit = parseOptionalNav(curr.nav)
    const prevUnit = parseOptionalNav(prev.nav)
    const adj = parseOptionalNav(curr.cumulative_nav)
    const prevAdj = parseOptionalNav(prev.cumulative_nav)
    const cum = parseOptionalNav(curr.cum_nav_withdrawal)
    const prevCum = parseOptionalNav(prev.cum_nav_withdrawal)
    if (unit == null || prevUnit == null || prevUnit <= 0) continue

    const unitRet = Math.abs(unit / prevUnit - 1)
    const adjRet = adj != null && prevAdj != null ? Math.abs(adj / prevAdj - 1) : 0
    const cumRet = cum != null && prevCum != null ? Math.abs(cum / prevCum - 1) : 0

    const staleAdj = adj != null && prevAdj != null && unitRet > 0.001 && adjRet < 0.0001
    const staleCum = cum != null && prevCum != null && unitRet > 0.001 && cumRet < 0.0001
    const spikeAdj = adj != null && prevAdj != null && (adj / prevAdj > 1.3 || adj / prevAdj < 0.7)
    let spikeCum = cum != null && prevCum != null && (cum / prevCum > 1.3 || cum / prevCum < 0.7)
    // A collapsed prior cum (unit == cum) makes the next real dividend gap look like a spike.
    // Keep the gap (NW169B 1.024 / 1.397 after a 1.023 / 1.023 legacy row).
    if (
      spikeCum
      && unit != null
      && cum != null
      && prevUnit != null
      && prevCum != null
      && !hasDividendOffset(prevUnit, prevCum)
      && hasDividendOffset(unit, cum)
    ) {
      spikeCum = false
    }
    const unreasonableAdj = adj != null && !isReasonableNav(adj)
    const unreasonableCum = cum != null && !isReasonableNav(cum)

    if (!staleAdj && !staleCum && !spikeAdj && !spikeCum && !unreasonableAdj && !unreasonableCum) {
      continue
    }

    // 复权 crashed while 累计 also stepped to a new reasonable level
    // (SGK119 2021-03-19). That is a restatement, not a one-field spike to rechain.
    if (
      spikeAdj
      && !spikeCum
      && adj != null
      && cum != null
      && prevCum != null
      && isReasonableNav(adj)
      && isReasonableNav(cum)
      && Math.abs(cum / prevCum - 1) > 0.05
    ) {
      continue
    }

    // A sub-2% 单位 wiggle with flat 累计/复权 is noise on series that do not
    // track 单位 day-to-day (SJE164 2020-07-21). Collapsing them to 单位 for one
    // day creates a spike the next print reverses.
    if (
      (staleAdj || staleCum)
      && !spikeAdj
      && !spikeCum
      && unitRet < 0.02
    ) {
      continue
    }

    // Unit recovering toward 累计 after an ex-div while 累计/复权 stay put
    // is not a stale freeze (SEM163 2019-01-14: unit 1.075 → 1.175, adj flat).
    // Rechain would reopen the dividend gap for one day and spike 复权.
    if (
      staleAdj
      && staleCum
      && cum != null
      && prevCum != null
      && prevUnit != null
      && hasDividendOffset(prevUnit, prevCum)
      && Math.abs(cum - unit) <= Math.max(0.01, unit * 0.005)
      && Math.abs(cum - prevCum) / prevCum < 0.001
    ) {
      continue
    }

    // Ex-div with adj already carrying a reinvestment premium — do not treat flat adj as stale.
    if (
      prevCum != null && cum != null &&
      isLikelyDividendExDate(prevUnit, unit, prevCum, cum) &&
      adj != null && adj > cum + 0.001
    ) {
      continue
    }

    // Pass cum_nav_withdrawal as currCum so that on ex-dividend dates (unit dropped while
    // cumulative correctly stayed flat) isLikelyDividendExDate detects the event and preserves
    // the cumulative NAV instead of overwriting it with the dropped unit NAV.
    const rechained = rechainDerivedFromPrev(
      prev,
      unit,
      cum ?? undefined,
      parseOptionalNav(curr.cumulative_nav),
    )
    if (rechained) {
      curr.cum_nav_withdrawal = rechained.cum
      curr.cumulative_nav = rechained.adj
    }
  }

  return sorted
}

/**
 * Legacy/platform rows sometimes store 单位净值 in the 复权 column while 累计 stays correct
 * (cum >> unit). Metrics then treat adj ≈ unit as the series start → absurd annualized returns.
 */
function repairAdjCollapsedToUnitRows(rows: LegacyNavRow[]): LegacyNavRow[] {
  const flatEps = 0.001
  const sorted = rows.map((row) => ({ ...row }))

  for (let i = 0; i < sorted.length; i += 1) {
    const unit = parseOptionalNav(sorted[i].nav)
    const cum = parseOptionalNav(sorted[i].cum_nav_withdrawal) ?? parseOptionalNav(sorted[i].cumulative_nav)
    const adj = parseOptionalNav(sorted[i].cumulative_nav)
    if (unit == null || cum == null || adj == null) continue

    // Classic: 累计 still has the dividend gap but 复权 fell back to 单位 (AVM354).
    if (hasDividendOffset(unit, cum) && Math.abs(adj - cum) > flatEps && Math.abs(adj - unit) <= flatEps) {
      if (i > 0) {
        const prev = sorted[i - 1]
        const prevAdj = parseOptionalNav(prev.cumulative_nav) ?? parseOptionalNav(prev.cum_nav_withdrawal)
        const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
        if (
          prevAdj != null && prevCum != null && prevCum > 0 &&
          isReasonableNav(prevAdj) && prevAdj >= prevCum - flatEps
        ) {
          const rechained = +(prevAdj * cum / prevCum).toFixed(6)
          if (isReasonableNav(rechained) && rechained >= cum - flatEps) {
            sorted[i].cumulative_nav = String(rechained)
            continue
          }
        }
      }
      if (isReasonableNav(cum)) {
        sorted[i].cumulative_nav = String(+cum.toFixed(6))
      }
      continue
    }

    // Full collapse (单位 ≈ 累计 ≈ 复权) right after a row that still carries the
    // dividend gap. Share-class fills and unit-only Type6 tails do this
    // (LC571B after parent history, SVL369 after the 2023-07 unit rebase).
    if (
      i > 0
      && Math.abs(cum - unit) <= Math.max(0.01, unit * 0.005)
      && Math.abs(adj - unit) <= Math.max(0.01, unit * 0.005)
    ) {
      const prev = sorted[i - 1]
      const prevUnit = parseOptionalNav(prev.nav)
      const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
      const prevAdj = parseOptionalNav(prev.cumulative_nav) ?? prevCum
      if (
        prevUnit == null || prevUnit <= 0 || prevCum == null || prevAdj == null
        || !hasDividendOffset(prevUnit, prevCum)
        || !isReasonableNav(prevAdj)
      ) continue
      // Unit recovered onto the prior 累计 after an ex-div (SEM163 2019-01-14
      // exact, 2019-06-24 within about 1%). Reopening that gap spikes 复权
      // until the next raw print.
      if (Math.abs(unit - prevCum) <= Math.max(0.02, prevCum * 0.02)) continue
      const unitRatio = unit / prevUnit
      if (unitRatio <= 0.7 || unitRatio >= 1 / 0.7) continue
      const nextCum = unit + (prevCum - prevUnit)
      // Prefer cum-ratio so a prior adj slightly below cum (SVL369) does not
      // write adj < cum. Floor at nextCum to keep adj >= cum.
      const ratioAdj = prevCum > 0 ? prevAdj * nextCum / prevCum : nextCum
      const nextAdj = Math.max(ratioAdj, nextCum)
      if (!isReasonableNav(nextCum) || !isReasonableNav(nextAdj)) continue
      sorted[i].cum_nav_withdrawal = String(+nextCum.toFixed(6))
      sorted[i].cumulative_nav = String(+nextAdj.toFixed(6))
    }
  }

  return sorted
}

/** When 复权 drifted below 累计 (stale legacy adj), rechain from neighbors. */
function repairAdjBelowCumRows(rows: LegacyNavRow[]): LegacyNavRow[] {
  const original = rows.map((row) => ({ ...row }))
  const sorted = rows.map((row) => ({ ...row }))

  for (let i = 1; i < sorted.length; i += 1) {
    const cum = parseOptionalNav(sorted[i].cum_nav_withdrawal) ?? parseOptionalNav(sorted[i].cumulative_nav)
    const adj = parseOptionalNav(sorted[i].cumulative_nav)
    if (cum == null || adj == null || adj >= cum) continue
    if (storedCumAndAdjContinue(original[i - 1], original[i])) continue
    if (adjContinuesAtUnitReturn(original[i - 1], original[i])) continue
    if (rawAdjContinuesForward(original[i], original[i + 1])) continue

    const prev = sorted[i - 1]
    const prevAdj = parseOptionalNav(prev.cumulative_nav) ?? parseOptionalNav(prev.cum_nav_withdrawal)
    const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
    if (prevAdj == null || prevCum == null || prevCum <= 0 || prevAdj < prevCum - 0.001) continue

    const rechained = +(prevAdj * cum / prevCum).toFixed(6)
    if (isReasonableNav(rechained) && rechained >= cum) {
      sorted[i].cumulative_nav = String(rechained)
    }
  }

  const flatAdjEps = 0.001
  const minAdjCumRatio = 1.001
  let lastGoodRatio: number | null = null
  for (let i = 0; i < sorted.length; i += 1) {
    const cum = parseOptionalNav(sorted[i].cum_nav_withdrawal) ?? parseOptionalNav(sorted[i].cumulative_nav)
    const adj = parseOptionalNav(sorted[i].cumulative_nav)
    if (cum == null || cum <= 0 || adj == null) continue
    if (adj > cum + flatAdjEps) {
      lastGoodRatio = adj / cum
      continue
    }
    if (i > 0 && (
      storedCumAndAdjContinue(original[i - 1], original[i])
      || adjContinuesAtCumReturn(original[i - 1], original[i])
      || adjContinuesAtUnitReturn(original[i - 1], original[i])
    )) continue
    if (rawAdjContinuesForward(original[i], original[i + 1])) continue
    // Stored 复权 already took a real step. Being below 累计 is a scale choice
    // (SGK119 / SXV381 / SEM163), not a frozen field to paint over.
    if (i > 0) {
      const prevAdj0 = parseOptionalNav(original[i - 1].cumulative_nav)
      if (
        prevAdj0 != null
        && adj != null
        && Math.abs(adj / prevAdj0 - 1) > 0.001
      ) continue
    }
    const unit = parseOptionalNav(sorted[i].nav)
    const prevUnit = i > 0 ? parseOptionalNav(sorted[i - 1].nav) : null
    const prevCum = i > 0
      ? parseOptionalNav(sorted[i - 1].cum_nav_withdrawal) ?? parseOptionalNav(sorted[i - 1].cumulative_nav)
      : null
    if (
      unit != null && prevUnit != null && prevUnit > 0 && prevCum != null
      && (unit / prevUnit <= 0.7 || unit / prevUnit >= 1 / 0.7)
      && prevCum - prevUnit > 0.03
      && Math.abs(cum - unit) <= Math.max(0.01, unit * 0.005)
    ) {
      lastGoodRatio = null
      continue
    }
    if (lastGoodRatio != null && lastGoodRatio >= minAdjCumRatio && adj <= cum + flatAdjEps) {
      const filled = +(cum * lastGoodRatio).toFixed(6)
      if (isReasonableNav(filled) && filled >= cum + flatAdjEps) {
        sorted[i].cumulative_nav = String(filled)
        lastGoodRatio = filled / cum
      }
    }
  }

  let trailingRatio: number | null = null
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const cum = parseOptionalNav(sorted[i].cum_nav_withdrawal) ?? parseOptionalNav(sorted[i].cumulative_nav)
    const adj = parseOptionalNav(sorted[i].cumulative_nav)
    if (cum == null || cum <= 0) continue
    if (adj != null && adj > cum + flatAdjEps) {
      trailingRatio = adj / cum
      continue
    }
    if (i > 0 && (
      storedCumAndAdjContinue(original[i - 1], original[i])
      || adjContinuesAtCumReturn(original[i - 1], original[i])
      || adjContinuesAtUnitReturn(original[i - 1], original[i])
    )) continue
    if (rawAdjContinuesForward(original[i], original[i + 1])) continue
    // Stored 复权 already took a real step. Being below 累计 is a scale choice
    // (SGK119 / SXV381 / SEM163), not a frozen field to paint over.
    if (i > 0) {
      const prevAdj0 = parseOptionalNav(original[i - 1].cumulative_nav)
      if (
        prevAdj0 != null
        && adj != null
        && Math.abs(adj / prevAdj0 - 1) > 0.001
      ) continue
    }
    if (trailingRatio == null || trailingRatio < minAdjCumRatio) continue
    const filled = +(cum * trailingRatio).toFixed(6)
    if (isReasonableNav(filled) && filled >= cum + flatAdjEps) {
      sorted[i].cumulative_nav = String(filled)
    }
  }

  return sorted
}

/**
 * A row already stores 累计 in cum_nav_withdrawal and 复权 in cumulative_nav
 * when 累计 continues unit + prior gap and 复权 continues prior 复权 × unit ratio.
 * 博孚利颂恩一号 (SSL258) keeps that shape with 累计 above 复权: cash dividends
 * were large and unit NAV later fell, so the additive 累计 is the higher column.
 * That is not an import swap. SQX078's swapped days fail this test.
 */
const STORED_ORIENTATION_ABS = 0.002

/**
 * 复权 already moved with 累计 from the previous day.
 * A later adj/cum premium must not be painted onto that day.
 * 鼎锋海川新三板山海关1号 (S29263) 2019-02-01: 火富牛 复权 is
 * 1.000163 × 0.6976 = 0.697714, the same −30.24% as 累计. The next
 * premium is 2019-04-04 (0.741060 / 0.724600). Borrowing it wrote 0.713447.
 */
function adjContinuesAtCumReturn(prev: LegacyNavRow, curr: LegacyNavRow): boolean {
  const prevAdj = parseOptionalNav(prev.cumulative_nav)
  const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
  const cum = parseOptionalNav(curr.cum_nav_withdrawal) ?? parseOptionalNav(curr.cumulative_nav)
  const adj = parseOptionalNav(curr.cumulative_nav)
  if (
    prevAdj == null || prevCum == null || prevCum <= 0 || cum == null || cum <= 0 || adj == null
  ) return false
  if (!isReasonableNav(prevAdj) || !isReasonableNav(cum) || !isReasonableNav(adj)) return false
  return Math.abs(adj - prevAdj * cum / prevCum) <= STORED_ORIENTATION_ABS
}


/**
 * 复权 already moved with 单位 from the previous day.
 * A later adj/cum premium must not overwrite that chain (S39917 / SD9197):
 * those feeds keep 复权 on the unit return while 累计 sits above on a
 * dividend gap, so adj < cum is intentional.
 */
/** The next stored 复权 already continues this one. Do not lift this day alone (SCB622 2020-04-13). */
function rawAdjContinuesForward(curr: LegacyNavRow, next: LegacyNavRow | undefined): boolean {
  if (!next) return false
  return adjContinuesAtUnitReturn(curr, next) || adjContinuesAtCumReturn(curr, next)
}

function adjContinuesAtUnitReturn(prev: LegacyNavRow, curr: LegacyNavRow): boolean {
  const prevAdj = parseOptionalNav(prev.cumulative_nav)
  const prevUnit = parseOptionalNav(prev.nav)
  const unit = parseOptionalNav(curr.nav)
  const adj = parseOptionalNav(curr.cumulative_nav)
  if (
    prevAdj == null || prevUnit == null || prevUnit <= 0 || unit == null || unit <= 0 || adj == null
  ) return false
  if (!isReasonableNav(prevAdj) || !isReasonableNav(unit) || !isReasonableNav(adj)) return false
  const expected = prevAdj * unit / prevUnit
  return Math.abs(adj - expected) <= STORED_ORIENTATION_ABS
    || Math.abs(adj - expected) / Math.max(adj, expected) <= 0.002
}

function storedCumAndAdjContinue(prev: LegacyNavRow, curr: LegacyNavRow): boolean {
  const unit = parseOptionalNav(curr.nav)
  const cum = parseOptionalNav(curr.cum_nav_withdrawal)
  const adj = parseOptionalNav(curr.cumulative_nav)
  const prevUnit = parseOptionalNav(prev.nav)
  const prevCum = parseOptionalNav(prev.cum_nav_withdrawal)
  const prevAdj = parseOptionalNav(prev.cumulative_nav)
  if (
    unit == null || cum == null || adj == null
    || prevUnit == null || prevCum == null || prevAdj == null
    || prevUnit <= 0 || unit <= 0
  ) return false
  const unitRatio = unit / prevUnit
  if (unitRatio <= 0.5 || unitRatio >= 2) return false
  const gap = prevCum - prevUnit
  const expectedCum = gap > 0.01 ? unit + gap : prevCum * unitRatio
  const expectedAdj = prevAdj * unitRatio
  const correct = Math.abs(cum - expectedCum) + Math.abs(adj - expectedAdj)
  const swapped = Math.abs(adj - (unit + (prevAdj - prevUnit))) + Math.abs(cum - prevCum * unitRatio)
  // A flat day fits both readings. Keep the stored columns instead of rewriting 复权.
  return correct <= STORED_ORIENTATION_ABS && correct * 5 <= swapped + 1e-12
}

function swapCumAdjFields(row: LegacyNavRow): LegacyNavRow {
  const cum = parseOptionalNav(row.cum_nav_withdrawal)
  const adj = parseOptionalNav(row.cumulative_nav)
  if (cum == null || adj == null) return row
  return {
    ...row,
    cum_nav_withdrawal: String(+adj.toFixed(6)),
    cumulative_nav: String(+cum.toFixed(6)),
  }
}

/**
 * Small inversion where `cumulative_nav` continues the prior 累计 (unit + gap)
 * and `cum_nav_withdrawal` continues the prior 复权 (unit ratio). One isolated
 * date is stale 复权 (STE102) and must not swap. Two or more dates in a row
 * are a persistent column swap (SCX154 from 2026-09-04).
 */
function isContinuationColumnSwap(prev: LegacyNavRow, curr: LegacyNavRow): boolean {
  const unit = parseOptionalNav(curr.nav)
  const storedCum = parseOptionalNav(curr.cum_nav_withdrawal)
  const storedAdj = parseOptionalNav(curr.cumulative_nav)
  const prevUnit = parseOptionalNav(prev.nav)
  const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
  const prevAdj = parseOptionalNav(prev.cumulative_nav) ?? parseOptionalNav(prev.cum_nav_withdrawal)
  if (
    unit == null || storedCum == null || storedAdj == null
    || prevUnit == null || prevUnit <= 0 || prevCum == null || prevAdj == null
    || unit <= 0
  ) return false
  if (
    !isReasonableNav(unit) || !isReasonableNav(storedCum) || !isReasonableNav(storedAdj)
    || !isReasonableNav(prevUnit) || !isReasonableNav(prevCum) || !isReasonableNav(prevAdj)
  ) return false
  if (storedCum <= storedAdj) return false
  if (prevAdj + 0.001 < prevCum) return false
  if (!hasDistinctCumulative(unit, storedCum) || !hasDistinctCumulative(unit, storedAdj)) return false
  // Large inversions are the SQX078 absolute swap, already handled above.
  if ((storedCum - storedAdj) / unit >= 0.15) return false

  const unitRatio = unit / prevUnit
  if (unitRatio <= 0.5 || unitRatio >= 1.5) return false
  const gap = prevCum - prevUnit
  const expectedCum = gap > 0.01 ? unit + gap : prevCum * unitRatio
  const expectedAdj = prevAdj * unitRatio
  return Math.abs(storedAdj - expectedCum) <= 0.0005 && Math.abs(storedCum - expectedAdj) <= 0.0005
}

/**
 * Legacy platform rows sometimes store 累计净值 and 复权净值 in swapped DB columns
 * (cum_nav_withdrawal > cumulative_nav while both sit above unit). Restores adj >= cum >= unit.
 */
function repairSwappedCumAdjRows(rows: LegacyNavRow[]): LegacyNavRow[] {
  const sorted = rows.map((row) => ({ ...row }))
  for (let i = 0; i < sorted.length; i += 1) {
    const row = sorted[i]
    const unit = parseOptionalNav(row.nav)
    const cum = parseOptionalNav(row.cum_nav_withdrawal)
    const adj = parseOptionalNav(row.cumulative_nav)
    if (unit == null || cum == null || adj == null) continue
    if (!isReasonableNav(unit) || !isReasonableNav(cum) || !isReasonableNav(adj)) continue
    if (cum <= adj) continue
    if (!hasDistinctCumulative(unit, cum) || !hasDistinctCumulative(unit, adj)) continue

    // Small cum > adj gaps are stale-ratio drift — repairAdjBelowCumRows handles those.
    // Large gaps are the SQX078 column swap, unless 累计 and 复权 already continue
    // (SSL258: 累计 above 复权 is the real series, not a swapped import).
    if ((cum - adj) / unit < 0.15) continue
    // 复权 near 单位, with 累计 carrying the dividend gap, is not SQX078's
    // two-high-column swap (SLN974 2024-11-12). Swapping puts 累计 on the chart
    // for one day and the next near-unit 复权 looks like a jump.
    if (adj <= unit * 1.08 && cum >= unit * 1.08) continue
    const prev = i > 0 ? sorted[i - 1] : null
    if (prev) {
      const prevAdj = parseOptionalNav(prev.cumulative_nav)
      // Keep the column that already continues the previous 复权.
      // SLN974 2024-12-13 stores 复权 1.535 next to 1.473; swapping in 累计
      // 1.772 is the spike. SQX078's previous 复权 is the high column, so the
      // swap still wins there.
      if (prevAdj != null && prevAdj > 0 && isReasonableNav(prevAdj)) {
        const keepMiss = Math.abs(adj / prevAdj - 1)
        const swapMiss = Math.abs(cum / prevAdj - 1)
        if (keepMiss + 0.05 < swapMiss) continue
      }
    }
    const next = i + 1 < sorted.length ? sorted[i + 1] : null
    if (
      (prev && (storedCumAndAdjContinue(prev, row) || adjContinuesAtUnitReturn(prev, row)))
      || (next && (storedCumAndAdjContinue(row, next) || adjContinuesAtUnitReturn(row, next)))
    ) continue

    const swappedCum = adj
    const swappedAdj = cum
    if (swappedAdj >= swappedCum && swappedCum >= unit) sorted[i] = swapCumAdjFields(row)
  }

  let i = 1
  while (i < sorted.length) {
    if (!isContinuationColumnSwap(sorted[i - 1], sorted[i])) {
      i += 1
      continue
    }
    const run = [i]
    let prev = swapCumAdjFields(sorted[i])
    let j = i + 1
    while (j < sorted.length && isContinuationColumnSwap(prev, sorted[j])) {
      run.push(j)
      prev = swapCumAdjFields(sorted[j])
      j += 1
    }
    if (run.length >= 2) {
      for (const idx of run) sorted[idx] = swapCumAdjFields(sorted[idx])
    }
    i = j
  }
  return sorted
}

/** Strip return-index spikes/tails for list-cache batch paths (no full finalize pipeline). */
export function sanitizeReturnIndexNavSeries(
  rows: LegacyNavRow[],
  fundContext?: FundNavSeriesContext | null,
): LegacyNavRow[] {
  if (shouldSkipReturnIndexSanitize(fundContext)) return rows
  let out = sanitizeIsolatedNavSpikes(rows)
  out = sanitizeReturnIndexBurst(out)
  out = sanitizeReturnIndexTail(out)
  return out
}

/**
 * 火富牛 复权 on its own scale must not be spliced onto a series that already
 * has a different 复权 premium.
 *
 * 青蚨万德3号 (SJA874) 2026-09-04: email 复权 is only a copy of 累计, so the
 * chart chain sits near 5.54. The first 火富牛 row that day is 6.445257.
 * `propagateMissingAdjRows` has not been restored yet, so the spike repair
 * sees 6.445 against a temporary ~3.95 and writes 3.992501 (−27.9%). Email
 * rebuild then puts 2026-09-03 back to 5.540714 and leaves that cliff.
 *
 * After the email rebuild, an ordinary day (dividend gap unchanged) whose
 * 火富牛 复权 misses the unit return by 10% or more is rechained from the
 * restored previous 复权. The following days that were chained off the bad
 * value follow. A day that already continues the chain, an ex-dividend day,
 * and a 火富牛 复权 that sits above a previous row with no premium are left
 * alone (SND951, R0423B, a series whose only 复权 is 火富牛).
 */
function repairFof99AdjScaleBreak(rows: LegacyNavRow[]): LegacyNavRow[] {
  const sorted = rows.map((row) => ({ ...row }))
  const BREAK = 0.10
  let repairing = false
  for (let i = 1; i < sorted.length; i += 1) {
    const curr = sorted[i]
    const prev = sorted[i - 1]
    const unit = parseOptionalNav(curr.nav)
    const cum = parseOptionalNav(curr.cum_nav_withdrawal)
    const adj = parseOptionalNav(curr.cumulative_nav)
    const prevUnit = parseOptionalNav(prev.nav)
    const prevCum = parseOptionalNav(prev.cum_nav_withdrawal) ?? parseOptionalNav(prev.cumulative_nav)
    const prevAdj = parseOptionalNav(prev.cumulative_nav)
    if (
      unit == null || cum == null || adj == null
      || prevUnit == null || prevUnit <= 0 || prevCum == null || prevAdj == null
    ) {
      repairing = false
      continue
    }

    const gapSteady = Math.abs((cum - unit) - (prevCum - prevUnit)) <= 0.02
    const ordinary = gapSteady && !isLikelyDividendExDate(prevUnit, unit, prevCum, cum)
    const prevPremium = prevAdj > prevCum * 1.02
    const canStart = curr.legacy_origin === "fof99" && prevPremium && ordinary
    if (!ordinary || (!repairing && !canStart)) {
      repairing = false
      continue
    }

    const rechained = rechainDerivedFromPrev(prev, unit, cum)
    const expected = rechained ? Number(rechained.adj) : NaN
    if (!rechained || !(expected > 0) || expected + 0.001 < cum) {
      repairing = false
      continue
    }
    if (Math.abs(adj / expected - 1) < BREAK) {
      repairing = false
      continue
    }
    curr.cumulative_nav = rechained.adj
    repairing = true
  }
  return sorted
}

function finalizeNavSeries(
  rows: LegacyNavRow[],
  unitOnlyEmailDates: Set<string> = new Set(),
  adjOnlyEmailDates: Set<string> = new Set(),
  fundContext?: FundNavSeriesContext | null,
): LegacyNavRow[] {
  let out = sanitizeMisassignedUnitNavRows(rows)
  out = repairSwappedCumAdjRows(out)
  out = sanitizeVShapeNavOutliers(out)
  if (!shouldSkipReturnIndexSanitize(fundContext)) {
    out = sanitizeIsolatedNavSpikes(out)
    out = sanitizeReturnIndexBurst(out)
    out = sanitizeReturnIndexTail(out)
  }
  out = repairCorruptUnitNavRows(out)
  out = syncExDivAdjustedNav(out)
  out = propagateMissingAdjRows(out)
  out = refreshStaleDerivedFields(out)
  out = refreshDerivedForEmailRows(out, unitOnlyEmailDates, adjOnlyEmailDates)
  out = repairFof99AdjScaleBreak(out)
  out = clampSanityNavRows(out)
  out = repairAdjCollapsedToUnitRows(out)
  out = repairAdjBelowCumRows(out)
  out = alignPreDividendNavRows(out)
  out = applyFundNavCorrectionToLegacyRows(out, fundContext)
  // Custody 净值表 / 估值表 often forward-fill Fri NAV onto Sat/Sun; drop non-trading days
  // so list "最新净值日期" and detail 平台数据 only show A-share trading days.
  out = out.filter((row) => isChinaTradingDay(row.price_date.slice(0, 10)))
  return recomputeNavPriceChanges(out)
}

function legacyCumCollapsedButAdjShowsPostDiv(
  unit: number,
  cumNavWithdrawal: number | null,
  cumulativeNav: number | null,
): boolean {
  if (cumNavWithdrawal == null || cumulativeNav == null) return false
  if (!isReasonableNav(unit) || !isReasonableNav(cumNavWithdrawal) || !isReasonableNav(cumulativeNav)) {
    return false
  }
  return !hasDistinctCumulative(unit, cumNavWithdrawal) && hasDividendOffset(unit, cumulativeNav)
}

function emailUnitOnlyNeedsRechain(
  existing: LegacyNavRow,
  resolvedUnitNav: number,
  prevRow: LegacyNavRow | null,
): boolean {
  const existingUnit = parseOptionalNav(existing.nav)
  const unitChanged =
    existingUnit == null ||
    Math.abs(existingUnit - resolvedUnitNav) / Math.max(existingUnit, resolvedUnitNav, 1) > 0.0001
  if (unitChanged) return true
  if (!prevRow) return false

  const existingCum = parseOptionalNav(existing.cum_nav_withdrawal)
  const existingAdj = parseOptionalNav(existing.cumulative_nav)
  if (legacyCumCollapsedButAdjShowsPostDiv(resolvedUnitNav, existingCum, existingAdj)) {
    return true
  }

  const expected = rechainDerivedFromPrev(prevRow, resolvedUnitNav)
  if (!expected) return false

  const expectedCum = parseFloat(expected.cum)
  const expectedAdj = parseFloat(expected.adj)
  const cumOk = existingCum != null && Math.abs(existingCum - expectedCum) < 0.001
  const adjOk = existingAdj != null && Math.abs(existingAdj - expectedAdj) < 0.001
  if (cumOk && adjOk) return false

  const legacyPostDiv =
    existingCum != null &&
    isReasonableNav(existingCum) &&
    hasDistinctCumulative(resolvedUnitNav, existingCum)

  // Email reaffirmed unit NAV on a post-div legacy row — keep it unless derived fields drifted.
  if (legacyPostDiv && hasDistinctCumulative(resolvedUnitNav, expectedCum)) {
    return true
  }
  if (legacyPostDiv) return false

  return !cumOk || !adjOk
}

/**
 * Custodian 净值表 sometimes stores 累计净值 = 火富牛累计 + a constant
 * (R0423B: +2.5943, so cum/unit > 2 and the absolute level is rejected).
 * The dividend still shows up as a jump in that gap. Subtract the constant
 * learned from same-date, same-unit overlaps so the ex-date keeps 累计 and 复权.
 * A growing wrong column (成立以来倍数) is not a stable offset and is left alone.
 */
function rebaseAdditiveEmailCumulative(
  legacyRows: LegacyNavRow[],
  emailRows: EmailNavPoint[],
): EmailNavPoint[] {
  if (legacyRows.length === 0 || emailRows.length === 0) return emailRows

  const legacyByDate = new Map<string, LegacyNavRow>()
  for (const row of legacyRows) {
    legacyByDate.set(row.price_date.slice(0, 10), row)
  }

  const offsets: number[] = []
  for (const row of emailRows) {
    const legacy = legacyByDate.get(row.price_date.slice(0, 10))
    if (!legacy) continue
    const unit = parseOptionalNav(row.nav)
    const emailCum = parseOptionalNav(row.cumulative_nav)
    const legacyUnit = parseOptionalNav(legacy.nav)
    const legacyCum = parseOptionalNav(legacy.cum_nav_withdrawal)
      ?? parseOptionalNav(legacy.cumulative_nav)
    if (
      unit == null || emailCum == null || legacyUnit == null || legacyCum == null
      || legacyUnit <= 0 || unit <= 0
    ) continue
    if (Math.abs(unit - legacyUnit) > 0.0005) continue
    if (!(emailCum / unit > MAX_PLAUSIBLE_EMAIL_CUM_UNIT_RATIO)) continue
    if (!isPlausibleEmailCumulativeNav(legacyUnit, legacyCum)) continue
    if (emailCum <= legacyCum + 0.05) continue
    offsets.push(emailCum - legacyCum)
  }

  if (offsets.length < 3) return emailRows
  offsets.sort((a, b) => a - b)
  const median = offsets[Math.floor(offsets.length / 2)]!
  if (median < 0.05) return emailRows
  if (offsets[offsets.length - 1]! - offsets[0]! > 0.005) return emailRows

  const shifted: EmailNavPoint[] = []
  for (const row of emailRows) {
    const unit = parseOptionalNav(row.nav)
    const emailCum = parseOptionalNav(row.cumulative_nav)
    if (unit == null || emailCum == null || !(emailCum / unit > MAX_PLAUSIBLE_EMAIL_CUM_UNIT_RATIO)) {
      shifted.push(row)
      continue
    }
    const nextCum = emailCum - median
    if (nextCum < unit - 0.001 || !isReasonableNav(nextCum)) return emailRows
    const emailAdj = parseOptionalNav(row.adjusted_nav)
    const nextAdj = emailAdj != null && Math.abs(emailAdj - emailCum) < 0.001
      ? nextCum
      : emailAdj
    shifted.push({
      ...row,
      cumulative_nav: String(+nextCum.toFixed(6)),
      adjusted_nav: nextAdj != null ? String(+nextAdj.toFixed(6)) : row.adjusted_nav,
    })
  }
  return shifted
}

/** A legacy 累计 above 单位 means this fund already publishes a dividend gap. */
function legacyConfirmsHighCumulative(rows: LegacyNavRow[]): boolean {
  for (const row of rows) {
    const unit = parseOptionalNav(row.nav)
    const cum = parseOptionalNav(row.cum_nav_withdrawal) ?? parseOptionalNav(row.cumulative_nav)
    if (unit != null && cum != null && hasDividendOffset(unit, cum)) return true
  }
  return false
}

/**
 * Drop an email 累计 above 2× 单位 when nothing has confirmed that scale.
 * A copied 复权 (equal to that 累计) is cleared with it.
 */
function dropUnconfirmedHighEmailCumulative(emailRows: EmailNavPoint[]): EmailNavPoint[] {
  const dividendGap = dividendGapCumulativeIndexes(emailRows)
  return emailRows.map((row, index) => {
    const unit = parseOptionalNav(row.nav)
    const cum = parseOptionalNav(row.cumulative_nav)
    if (unit == null || cum == null || !emailCumUnitRatioExceedsCap(unit, cum)) return row
    // A later 单位净值 of 1.0000, with 累计 unchanged, is a reset. Keep that 累计
    // so 复权 follows the 累计 change. The opening 1.0000 is not this case.
    if (isConfirmedMidSeriesUnitReset(emailRows, index)) return row
    // Dividend widened the gap until 累计/单位 crossed 2. The 累计 still
    // continues the previous day (AVF39A 2026-10-26). Do not rebuild it as
    // 单位 + the old gap.
    if (dividendGap.has(index)) return row
    const adj = parseOptionalNav(row.adjusted_nav)
    const adjustedNav = adj != null && Math.abs(adj - cum) < 0.001 ? null : row.adjusted_nav
    return { ...row, cumulative_nav: null, adjusted_nav: adjustedNav }
  })
}

/**
 * Re-apply file-trusted cumulative/adjusted NAV after finalizeNavSeries so sanitizers cannot rewrite them.
 * LegacyNavRow: cumulative_nav = adjusted, cum_nav_withdrawal = cumulative.
 */
function restoreTrustedFileNavColumns(
  rows: LegacyNavRow[],
  trusted: EmailNavPoint[],
): LegacyNavRow[] {
  if (trusted.length === 0) return rows
  const byDate = new Map<string, EmailNavPoint>()
  for (const point of trusted) byDate.set(point.price_date.slice(0, 10), point)
  return rows.map((row) => {
    const point = byDate.get(row.price_date.slice(0, 10))
    if (!point) return row
    const next = { ...row }
    const fileCum = parseOptionalNav(point.cumulative_nav)
    const fileAdj = parseOptionalNav(point.adjusted_nav ?? null)
    const unit = parseOptionalNav(point.nav) ?? parseOptionalNav(row.nav)
    // Always re-apply file 累计/复权 for trusted uploads, including when equal to 单位.
    if (fileCum != null && isReasonableNav(fileCum)) {
      next.cum_nav_withdrawal = String(fileCum)
    }
    if (fileAdj != null && isReasonableNav(fileAdj)) {
      next.cumulative_nav = String(fileAdj)
    } else if (
      fileCum != null
      && isReasonableNav(fileCum)
      && (point.adjusted_nav == null || point.adjusted_nav === "")
      && unit != null
      && Math.abs(fileCum - unit) / Math.max(Math.abs(unit), 1e-9) <= 0.001
    ) {
      // File had 累计=单位 and no separate 复权: keep adj collapsed to the same level.
      next.cumulative_nav = String(fileCum)
    }
    return next
  })
}

/**
 * A history workbook sometimes writes 累计净值 into 单位, 累计, and 复权.
 * SN3221 宏锡量化CTA7号 2020-09-04 is 1.6813 in every email column, while the
 * daily platform row is unit 1.2076, cum 1.6813, adj 1.8068.
 *
 * That copy matches this date's platform 累计. A down week of more than 1%
 * misses emailNavLooksLikeCumulativeNotUnit, so the merge used to replace the
 * unit and rechain a one-day spike that the next session reversed.
 * Keep the platform row. A manual upload (trust_file_nav) is not this case.
 */
function emailCopiesPlatformCumulative(
  existing: LegacyNavRow,
  emailNav: number,
  emailCum: number | null,
): boolean {
  if (emailCum == null || hasDistinctCumulative(emailNav, emailCum)) return false
  const existingUnit = parseOptionalNav(existing.nav)
  const existingCum = parseOptionalNav(existing.cum_nav_withdrawal)
  if (
    existingUnit == null || existingCum == null
    || existingUnit <= 0 || existingCum <= 0
    || !isReasonableNav(existingUnit) || !isReasonableNav(existingCum)
  ) return false
  if (!hasDividendOffset(existingUnit, existingCum)) return false
  if (Math.abs(emailNav - existingCum) / existingCum > 0.001) return false
  if (Math.abs(emailNav - existingUnit) / existingUnit <= 0.02) return false
  return true
}

/** Email NAV wins on overlapping dates; chain cumulative NAV to stay consistent with legacy series. */
export function mergeNavSeriesWithEmail(
  legacyRows: LegacyNavRow[],
  emailRows: EmailNavPoint[],
  fundContext?: FundNavSeriesContext | null,
): LegacyNavRow[] {
  // Unswap 累计/复权 before email overlay. A 资产净值公告 confirms 累计 and copies
  // it into 复权; if the columns are still swapped, that overlay replaces the real
  // 复权 (sitting in cum_nav_withdrawal) and finalize can no longer recover it.
  const legacyPrepared = repairSwappedCumAdjRows(legacyRows)
  // Manual Excel uploads that supplied cumulative/adjusted NAV must keep those numbers.
  // clearCorrupt / additive rebase / dropUnconfirmedHigh would otherwise rewrite
  // a real high cumulative (e.g. 2.7260) down to unit+legacy-gap (~2.0698).
  const trustedFileRows = emailRows.filter((row) => row.trust_file_nav)
  const untrustedEmailRows = emailRows.filter((row) => !row.trust_file_nav)
  let sanitizedUntrusted = clearCorruptEmailCumulative(untrustedEmailRows)
  sanitizedUntrusted = rebaseAdditiveEmailCumulative(legacyPrepared, sanitizedUntrusted)
  if (!legacyConfirmsHighCumulative(legacyPrepared)) {
    sanitizedUntrusted = dropUnconfirmedHighEmailCumulative(sanitizedUntrusted)
  }
  emailRows = [...trustedFileRows, ...sanitizedUntrusted].sort((a, b) =>
    a.price_date.localeCompare(b.price_date),
  )
  if (emailRows.length === 0) return finalizeNavSeries(legacyPrepared, new Set(), new Set(), fundContext)

  const byDate = new Map<string, LegacyNavRow>()
  for (const row of legacyPrepared) {
    byDate.set(row.price_date, { ...row })
  }

  const sortedLegacyDates = legacyPrepared.map((row) => row.price_date).sort()
  const unitOnlyEmailDates = new Set<string>()
  const adjOnlyEmailDates = new Set<string>()

  for (const row of emailRows) {
    const nav = row.nav ?? row.cumulative_nav
    if (!nav) continue
    const unitNav = parseFloat(String(nav))
    if (!Number.isFinite(unitNav)) continue

    const emailCum = parseOptionalNav(row.cumulative_nav)
    const emailAdjRaw = parseOptionalNav(row.adjusted_nav)
    const hasEmailCum = row.trust_file_nav
      ? emailCum != null && isReasonableNav(emailCum)
      : isUsableEmailCumulativeNav(unitNav, emailCum, fundContext)
    const existing = byDate.get(row.price_date)
    if (
      existing
      && !row.trust_file_nav
      && emailCopiesPlatformCumulative(existing, unitNav, emailCum)
    ) {
      continue
    }
    const anchorDate = [...byDate.keys()]
      .filter((d) => d.slice(0, 10) < row.price_date.slice(0, 10))
      .sort()
      .at(-1)
    const anchorRow = anchorDate ? byDate.get(anchorDate) ?? null : null
    // Missing dates only. An overlapping platform row keeps its own 单位
    // (emailCopiesPlatformCumulative above, or the cumOnlyEmail branch).
    const recoveredUnit =
      !existing && !row.trust_file_nav
        ? unitFromCopiedCumulative(anchorRow, unitNav, emailCum)
        : null
    const prevDate = sortedLegacyDates.filter((d) => d < row.price_date).at(-1)
      ?? anchorDate
    const prevRow = prevDate ? byDate.get(prevDate) ?? null : null
    const cumOnlyEmail =
      emailNavLooksLikeCumulativeNotUnit(prevRow, unitNav, emailCum) || recoveredUnit != null
    const resolvedUnitNav = recoveredUnit
      ?? (cumOnlyEmail && existing ? parseOptionalNav(existing.nav) ?? unitNav : unitNav)
    const resolvedCum = hasEmailCum && emailCum != null
      ? emailCum
      : cumOnlyEmail
        ? unitNav
        : null
    const emailAdj = row.trust_file_nav
      ? (emailAdjRaw != null && isReasonableNav(emailAdjRaw) ? emailAdjRaw : null)
      : (isPlausibleEmailAdjustedNav(resolvedCum, emailAdjRaw) ? emailAdjRaw : null)

    // FOF parent 估值表 holdings (守安/锡泰 listing 贞元 as underlying) only have 市价.
    // Across a sparse hole they collapse cum→unit (SBBC18: June 1.1459 → Aug 0.9832 / −14%).
    // Judge by source, not by “missing 累计”: a 净值表 with 累计=单位 is still a 净值表.
    // Xingye 业绩报酬试算 / HTSC 净值表 / 虚拟净值 never hit this.
    // The old “after legacy tip” exemption was for ABG50B virtual NAV; that source
    // is not 估值表, so it no longer needs an exception here.
    const lastKeptDate = Array.from(byDate.keys())
      .filter((d) => d < row.price_date)
      .sort()
      .at(-1)
    const lastKeptRow = lastKeptDate ? byDate.get(lastKeptDate) ?? null : null
    const gapDays =
      lastKeptDate != null
        ? (Date.parse(row.price_date.slice(0, 10)) - Date.parse(lastKeptDate.slice(0, 10))) / 86_400_000
        : 0
    if (
      !existing
      && isValuationFallbackNavPoint(row)
      && lastKeptRow != null
      && gapDays > 21
      && (() => {
        const prevUnit = parseOptionalNav(lastKeptRow.nav)
        const prevCum =
          parseOptionalNav(lastKeptRow.cum_nav_withdrawal) ?? parseOptionalNav(lastKeptRow.cumulative_nav)
        if (prevUnit == null || prevUnit <= 0 || prevCum == null) return false
        if (hasDividendOffset(prevUnit, prevCum)) return false
        return resolvedUnitNav < prevUnit * 0.95
      })()
    ) {
      continue
    }

    // Trust order: 托管净值邮件, then 火富牛 (private_fund_nav). Other email
    // fills dates fof99 does not have, and still overwrites untagged platform rows.
    if (existing?.legacy_origin === "fof99" && !isCustodianNavEmailPoint(row)) {
      continue
    }

    if (existing) {
      const updated: LegacyNavRow = {
        ...existing,
        nav: String(resolvedUnitNav),
      }
      if (resolvedCum != null) {
        updated.cum_nav_withdrawal = String(resolvedCum)
      }
      const existingUnit = parseOptionalNav(existing.nav)
      const unitJump =
        existingUnit != null &&
        resolvedUnitNav > 0 &&
        Math.abs(resolvedUnitNav - existingUnit) / Math.max(existingUnit, resolvedUnitNav) > 0.25
      if (emailAdj != null) {
        updated.cumulative_nav = String(emailAdj)
      } else if (resolvedCum != null) {
        const existingAdj = parseOptionalNav(existing.cumulative_nav)
        const keepLegacyAdj =
          existingAdj != null && isPlausibleEmailAdjustedNav(resolvedCum, existingAdj)
        if (keepLegacyAdj) {
          // Email confirms unit+cum only; legacy 复权 is still valid — do not wipe and rechain.
          updated.cumulative_nav = existing.cumulative_nav
        } else {
          // Email refreshed unit + cum — drop stale legacy 复权 so finalizeNavSeries rechains adj.
          updated.cumulative_nav = ""
          adjOnlyEmailDates.add(row.price_date)
        }
      } else if (unitJump) {
        // Custody email corrected a legacy halved unit — drop stale cum/adj for gap rechain.
        updated.cum_nav_withdrawal = ""
        updated.cumulative_nav = ""
        unitOnlyEmailDates.add(row.price_date)
      } else if (
        resolvedCum == null
        && prevRow != null
        && (() => {
          const prevUnit = parseOptionalNav(prevRow.nav)
          const prevCum = parseOptionalNav(prevRow.cum_nav_withdrawal) ?? parseOptionalNav(prevRow.cumulative_nav)
          return prevUnit != null && prevCum != null && hasDividendOffset(prevUnit, prevCum)
        })()
      ) {
        // Post-dividend email confirmed unit only — legacy cum/adj may be collapsed or stale.
        updated.cumulative_nav = ""
        unitOnlyEmailDates.add(row.price_date)
      } else if (
        resolvedCum == null
        && (() => {
          const existingCum = parseOptionalNav(existing.cum_nav_withdrawal)
          if (existingCum != null && hasDividendOffset(resolvedUnitNav, existingCum)) return false
          return Array.from(byDate.values()).some((prior) => {
            if (prior.price_date >= row.price_date) return false
            const priorUnit = parseOptionalNav(prior.nav)
            const priorCum = parseOptionalNav(prior.cum_nav_withdrawal)
            return priorUnit != null && priorCum != null && hasDividendOffset(priorUnit, priorCum)
          })
        })()
      ) {
        // Earlier row still has the dividend gap, but this legacy cum was copied from unit
        // (NW169B HY / virtual). Clear it so the forward rechain restores the gap. Do not
        // do this when this row's own cum is already a real gap.
        updated.cum_nav_withdrawal = ""
        updated.cumulative_nav = ""
        unitOnlyEmailDates.add(row.price_date)
      } else if (emailUnitOnlyNeedsRechain(existing, resolvedUnitNav, prevRow)) {
        if (legacyCumCollapsedButAdjShowsPostDiv(
          resolvedUnitNav,
          parseOptionalNav(updated.cum_nav_withdrawal),
          parseOptionalNav(updated.cumulative_nav),
        )) {
          updated.cumulative_nav = ""
        }
        unitOnlyEmailDates.add(row.price_date)
      }
      byDate.set(row.price_date, updated)
    } else {
      if (emailAdj == null) {
        if (resolvedCum != null) adjOnlyEmailDates.add(row.price_date)
        else unitOnlyEmailDates.add(row.price_date)
      }
      byDate.set(row.price_date, {
        price_date: row.price_date,
        nav: String(resolvedUnitNav),
        cumulative_nav: emailAdj != null ? String(emailAdj) : "",
        cum_nav_withdrawal: resolvedCum != null ? String(resolvedCum) : "",
        price_change: "",
      })
    }
  }

  const merged = Array.from(byDate.values()).sort((a, b) => a.price_date.localeCompare(b.price_date))
  const finalized = finalizeNavSeries(merged, unitOnlyEmailDates, adjOnlyEmailDates, fundContext)
  const restored = restoreTrustedFileNavColumns(finalized, trustedFileRows)
  // Price change may depend on restored adjusted NAV; recompute once after restore.
  return trustedFileRows.length > 0 ? recomputeNavPriceChanges(restored) : restored
}

/**
 * 在管产品 team points, with 火富牛 available for the 2× 累计 check.
 *
 * An empty legacy list drops 累计 whenever 累计/单位 > 2. That is correct for the
 * list sparkline (an unshifted custodian base such as R0423B +2.5943). It is wrong
 * for a real dividend history: 草本致远1号 累计 sits near 3× after 2024-11-25, so
 * the 2025-12-22 cash dividend was rebuilt as 单位 + the old gap and 复权 fell 29.5%.
 *
 * Pass 火富牛 here. A matching 累计 is kept and the dividend formula runs. A stable
 * additive offset is still rebased. Returned rows are only the team dates, so a
 * weekly manual window does not gain interior 火富牛 days (SZJ909).
 */
export function mergeManagedTeamPointsWithLegacy(
  legacyRows: LegacyNavRow[],
  points: EmailNavPoint[],
  fundContext?: FundNavSeriesContext | null,
): LegacyNavRow[] {
  const merged = mergeNavSeriesWithEmail(legacyRows, points, fundContext)
  if (legacyRows.length === 0 || points.length === 0) return merged
  const teamDates = new Set(points.map((point) => point.price_date.slice(0, 10)))
  const teamOnly = merged.filter((row) => teamDates.has(row.price_date.slice(0, 10)))
  return teamOnly.length > 0 ? teamOnly : merged
}

/**
 * Team / managed NAV wins for its whole coverage window.
 * Legacy may only backfill dates *before* the first team point — never intercalate
 * inside [teamStart, teamEnd], or sparse corrupt rows create sawtooth charts between
 * weekly team/manual points (SZJ909).
 */
export function mergeLegacyWithTeamNav(
  legacyRows: LegacyNavRow[],
  teamRows: LegacyNavRow[],
  fundContext?: FundNavSeriesContext | null,
): LegacyNavRow[] {
  if (teamRows.length === 0) return finalizeNavSeries(legacyRows, new Set(), new Set(), fundContext)
  const sortedTeam = [...teamRows].sort((a, b) => a.price_date.localeCompare(b.price_date))
  const teamStart = sortedTeam[0]?.price_date ?? ""
  const legacyFill = teamStart
    ? legacyRows.filter((row) => row.price_date < teamStart)
    : []
  // Manual Excel uploads often omit 复权. Isolated team finalize then leaves adj≈cum or a
  // tiny within-window premium. Pasting that after a legacy tip with a real adj/cum ratio
  // (~1.31) cliffs 复权 (GA681A: 3.30→2.52 at 2026-05-29→06-05, then again when later
  // team rows keep a wrong ~1.01 ratio). Clear collapsed / under-premium adj so finalize
  // rechains from the legacy tip. Keep rows that already match the tip premium.
  const legacyTip = legacyFill.length > 0 ? legacyFill[legacyFill.length - 1] : null
  const tipCum = legacyTip ? parseOptionalNav(legacyTip.cum_nav_withdrawal) : null
  const tipAdj = legacyTip ? parseOptionalNav(legacyTip.cumulative_nav) : null
  const tipRatio =
    tipCum != null && tipCum > 0 && tipAdj != null && tipAdj > tipCum + 0.05
      ? tipAdj / tipCum
      : null
  const preparedTeam = sortedTeam.map((row) => {
    const unit = parseOptionalNav(row.nav)
    const cum = parseOptionalNav(row.cum_nav_withdrawal)
    const adj = parseOptionalNav(row.cumulative_nav)
    if (adj == null) return { ...row, cumulative_nav: "" }
    if (
      unit != null
      && cum != null
      && hasDividendOffset(unit, cum)
      && adj <= cum + 0.005
    ) {
      return { ...row, cumulative_nav: "" }
    }
    if (tipRatio != null && cum != null && cum > 0 && adj / cum < tipRatio - 0.05) {
      return { ...row, cumulative_nav: "" }
    }
    return { ...row }
  })
  const merged = [
    ...legacyFill,
    ...preparedTeam,
  ].sort((a, b) => a.price_date.localeCompare(b.price_date))
  return finalizeNavSeries(merged, new Set(), new Set(), fundContext)
}

/**
 * Manual team NAV stays authoritative through its last date.
 * Email after that tip still extends the series (BUK40A: team stops 2026-08-03,
 * 虚拟计提净值表 continues through the 2026-08-28 dividend). 火富牛 after that
 * tip fills dates email does not have (SZX461 weekly FundMultiPrice). Dates
 * inside the team window are not replaced.
 */
export function seriesTipBeforeLongHole(series: LegacyNavRow[]): string {
  const dates = [...new Set(series.map((row) => row.price_date.slice(0, 10)))].sort()
  if (dates.length === 0) return ""
  const gaps: Array<{ index: number; days: number }> = []
  for (let i = 1; i < dates.length; i += 1) {
    gaps.push({
      index: i,
      days: (Date.parse(dates[i]) - Date.parse(dates[i - 1])) / 86_400_000,
    })
  }
  // A parent 估值表 can append one later point after the team series has ended.
  // That point must not become the tip, or email inside the hole is hidden
  // (BUK40A 2026-08-31). An interior pause followed by the real history
  // (GT288A: 33 days in Aug–Sep 2023, then years of points) stays intact.
  const STRAY_TAIL_POINTS = 3
  for (const gap of gaps) {
    if (gap.days <= 21) continue
    const tailCount = dates.length - gap.index
    if (tailCount > STRAY_TAIL_POINTS) continue
    const earlier = gaps.filter((item) => item.index < gap.index).map((item) => item.days)
    if (earlier.length === 0) return dates[gap.index - 1]
    const sorted = [...earlier].sort((a, b) => a - b)
    const median = sorted[Math.floor((sorted.length - 1) / 2)] ?? 0
    if (gap.days > median * 2 && gap.days > median + 14) return dates[gap.index - 1]
  }
  return dates[dates.length - 1]
}

/** True when 1–3 points sit after a long hole and must not count as a continuous tip. */
export function seriesHasStrayTailHole(series: LegacyNavRow[]): boolean {
  if (series.length < 2) return false
  const tip = seriesTipBeforeLongHole(series)
  const last = series[series.length - 1]?.price_date.slice(0, 10) ?? ""
  return Boolean(tip && last && tip < last)
}

/**
 * A manual upload that only stored 单位净值 copies that number into 累计净值 and
 * leaves 复权净值 empty (or equal to 单位). When custodian email covers most of
 * those same dates with a real 累计 gap, keep the email unit, 累计, and 复权
 * (GT288A). A series that already has its own 累计 (GA681A) is left alone. A
 * handful of email gaps (VW787B, SAYP39) is not enough to rewrite the upload.
 */
export function preferCustodianEmailOverUnitOnlyManual<T extends {
  nav_date: string
  unit_nav: string
  cumulative_nav: string | null
  adjusted_nav: string | null
  /** Manual/import fills must not be dropped or overwritten by custodian email merge. */
  is_protected?: boolean
}>(manual: T[], emailPoints: EmailNavPoint[]): T[] {
  if (manual.length < 5) return manual
  const unitOnly = (row: T) => {
    const unit = Number(row.unit_nav)
    if (!Number.isFinite(unit) || unit <= 0) return false
    const cum =
      row.cumulative_nav == null || row.cumulative_nav === "" ? null : Number(row.cumulative_nav)
    const adj =
      row.adjusted_nav == null || row.adjusted_nav === "" ? null : Number(row.adjusted_nav)
    const cumMissing = cum == null || !Number.isFinite(cum) || Math.abs(cum - unit) < 0.0005
    const adjMissing = adj == null || !Number.isFinite(adj) || Math.abs(adj - unit) < 0.0005
    return cumMissing && adjMissing
  }
  if (!manual.every(unitOnly)) return manual

  const emailByDate = new Map<string, EmailNavPoint>()
  for (const point of emailPoints) {
    const date = point.price_date.slice(0, 10)
    const unit = point.nav == null || point.nav === "" ? NaN : Number(point.nav)
    const cum =
      point.cumulative_nav == null || point.cumulative_nav === ""
        ? null
        : Number(point.cumulative_nav)
    if (!Number.isFinite(unit) || unit <= 0 || cum == null || !Number.isFinite(cum)) continue
    if (Math.abs(cum - unit) < 0.01) continue
    emailByDate.set(date, point)
  }

  let hits = 0
  for (const row of manual) {
    if (emailByDate.has(row.nav_date.slice(0, 10))) hits += 1
  }
  if (hits < 20 || hits < manual.length * 0.5) return manual

  const replaced = manual.map((row) => {
    if (row.is_protected) return row
    const email = emailByDate.get(row.nav_date.slice(0, 10))
    if (
      !email ||
      email.nav == null ||
      email.nav === "" ||
      email.cumulative_nav == null ||
      email.cumulative_nav === ""
    ) {
      return row
    }
    const adj =
      email.adjusted_nav == null || email.adjusted_nav === ""
        ? email.cumulative_nav
        : email.adjusted_nav
    return {
      ...row,
      unit_nav: String(email.nav),
      cumulative_nav: String(email.cumulative_nav),
      adjusted_nav: String(adj),
    }
  })

  // One leading day the email does not cover (GT288A 2025-06-19, unit 1.0) would
  // still chart a cliff into the first official 累计. Copy that next day's 累计
  // and 复权 only when the units match. Do not carry across a unit change.
  let carriedLeadIn = false
  const order = replaced
    .map((row, index) => ({ row, index, date: row.nav_date.slice(0, 10) }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.index - b.index)
  if (order.length >= 2 && !emailByDate.has(order[0].date)) {
    const first = order[0].row
    const second = order[1].row
    const unit0 = Number(first.unit_nav)
    const unit1 = Number(second.unit_nav)
    const cum1 = second.cumulative_nav == null ? NaN : Number(second.cumulative_nav)
    if (
      Number.isFinite(unit0) &&
      Number.isFinite(unit1) &&
      Math.abs(unit0 - unit1) < 0.0005 &&
      Number.isFinite(cum1) &&
      Math.abs(cum1 - unit1) >= 0.01
    ) {
      replaced[order[0].index] = {
        ...first,
        cumulative_nav: second.cumulative_nav,
        adjusted_nav: second.adjusted_nav,
      }
      carriedLeadIn = true
    }
  }

  // Email did not publish these dates. Keeping a unit-only interior point
  // (GT288A 2026-06-01, unit 1.116 between custodian units 1.0445 and 1.0499)
  // spikes the chart. Drop every uncovered date except the one carried lead-in.
  return replaced.filter((row, index) => {
    if (row.is_protected) return true
    if (emailByDate.has(row.nav_date.slice(0, 10))) return true
    return carriedLeadIn && index === order[0].index
  })
}

const DISJOINT_MANUAL_MIN_OVERLAP = 8
const DISJOINT_MANUAL_MEDIAN_GAP = 0.2
const DISJOINT_MANUAL_POINT_GAP = 0.1
const DISJOINT_MANUAL_POINT_SHARE = 0.8

function positiveUnitNav(raw: string | null | undefined): number | null {
  if (raw == null || raw.trim() === "") return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return null
  return n
}

/**
 * Drop a manual upload when shared dates show it is a different fund from the
 * custodian 净值表 (SBGS17: manual stays near 1.86 from a 2022 history, email
 * stays near 1.11 from the 2025-09-24 launch). A few-percent fee gap, or a
 * handful of mismatched dates, keeps the upload. The whole series yields,
 * including dates before the email starts, so the old history cannot cliff
 * into the custodian's first 1.00.
 */
export function dropManualSeriesDisjointFromCustodian<T extends {
  nav_date: string
  unit_nav: string
  is_protected?: boolean
}>(
  manual: T[],
  emailPoints: Array<{ price_date: string; nav: string | null }>,
): T[] {
  if (manual.length === 0 || emailPoints.length === 0) return manual
  // Protected manual/import rows must survive custodian-disjoint wipe.
  if (manual.some((row) => row.is_protected)) return manual
  const emailUnit = new Map<string, number>()
  for (const point of emailPoints) {
    const unit = positiveUnitNav(point.nav)
    if (unit == null) continue
    emailUnit.set(point.price_date.slice(0, 10), unit)
  }
  const gaps: number[] = []
  for (const row of manual) {
    const email = emailUnit.get(row.nav_date.slice(0, 10))
    const unit = positiveUnitNav(row.unit_nav)
    if (email == null || unit == null) continue
    gaps.push(Math.abs(unit / email - 1))
  }
  if (gaps.length < DISJOINT_MANUAL_MIN_OVERLAP) return manual
  const wide = gaps.filter((gap) => gap >= DISJOINT_MANUAL_POINT_GAP).length
  if (wide < gaps.length * DISJOINT_MANUAL_POINT_SHARE) return manual
  const sorted = [...gaps].sort((a, b) => a - b)
  const median = sorted[Math.floor((sorted.length - 1) / 2)] ?? 0
  if (median < DISJOINT_MANUAL_MEDIAN_GAP) return manual
  return []
}

export function appendEmailAfterSeriesTip(
  series: LegacyNavRow[],
  emailRows: EmailNavPoint[],
  fundContext?: FundNavSeriesContext | null,
): LegacyNavRow[] {
  if (emailRows.length === 0) return series
  if (series.length === 0) return mergeNavSeriesWithEmail([], emailRows, fundContext)
  // A stray later point (parent 估值表) must not hide email that belongs in the hole.
  // Weekly team gaps stay inside the team window (SZJ909).
  const tip = seriesTipBeforeLongHole(series)
  const later = emailRows.filter((row) => row.price_date.slice(0, 10) > tip)
  if (later.length === 0) return series
  const kept = series.filter((row) => row.price_date.slice(0, 10) <= tip)
  return mergeNavSeriesWithEmail(kept, later, fundContext)
}

/**
 * 火富牛 after a stopped team / email tip fills the chart.
 * Team and email dates already on the series stay. 火富牛 is not written into
 * the team window (SZJ909). A later unit that is far from the tip is another
 * share class and is left off.
 */
export function appendFof99AfterSeriesTip(
  series: LegacyNavRow[],
  legacyRows: LegacyNavRow[],
  fundContext?: FundNavSeriesContext | null,
  afterDate?: string | null,
): LegacyNavRow[] {
  const fofRows = legacyRows.filter((row) => row.legacy_origin === "fof99")
  if (fofRows.length === 0 || series.length === 0) return series
  const tip = (afterDate ?? "").slice(0, 10) || seriesTipBeforeLongHole(series)
  if (!tip) return series
  const have = new Set(series.map((row) => row.price_date.slice(0, 10)))
  const later = fofRows
    .filter((row) => {
      const date = row.price_date.slice(0, 10)
      return date > tip && !have.has(date)
    })
    .sort((a, b) => a.price_date.localeCompare(b.price_date))
  if (later.length === 0) return series

  const tipRow = [...series]
    .filter((row) => row.price_date.slice(0, 10) <= tip)
    .sort((a, b) => a.price_date.localeCompare(b.price_date))
    .at(-1)
  const tipUnit = tipRow ? parseOptionalNav(tipRow.nav) : null
  const firstUnit = parseOptionalNav(later[0]?.nav)
  if (
    tipUnit != null
    && tipUnit > 0
    && firstUnit != null
    && (firstUnit < tipUnit * 0.85 || firstUnit > tipUnit * 1.15)
  ) {
    return series
  }

  const points: EmailNavPoint[] = later.map((row) => ({
    price_date: row.price_date.slice(0, 10),
    nav: row.nav,
    cumulative_nav: row.cum_nav_withdrawal || row.nav,
    adjusted_nav: row.cumulative_nav || row.cum_nav_withdrawal || row.nav,
    trust_file_nav: true,
    source: "fof99",
  }))
  return mergeNavSeriesWithEmail(series, points, fundContext)
}

/** Return rows where adj >= cum >= unit is violated (empty = OK). */
export function findNavInvariantViolations(rows: LegacyNavRow[]): Array<{
  price_date: string
  nav: number
  cum_nav_withdrawal: number
  cumulative_nav: number
}> {
  const out: Array<{
    price_date: string
    nav: number
    cum_nav_withdrawal: number
    cumulative_nav: number
  }> = []
  for (const row of rows) {
    const unit = parseOptionalNav(row.nav)
    const cum = parseOptionalNav(row.cum_nav_withdrawal) ?? parseOptionalNav(row.cumulative_nav)
    const adj = parseOptionalNav(row.cumulative_nav)
    if (unit == null || cum == null || adj == null) continue
    if (adj + 0.0005 >= cum && cum + 0.0005 >= unit) continue
    out.push({
      price_date: row.price_date,
      nav: unit,
      cum_nav_withdrawal: cum,
      cumulative_nav: adj,
    })
  }
  return out
}

/** Recompute 涨跌幅 as percentage points from consecutive unit NAV (matches legacy DB + UI). */
export function recomputeNavPriceChanges(rows: LegacyNavRow[]): LegacyNavRow[] {
  if (rows.length === 0) return rows
  const sorted = [...rows].sort((a, b) => a.price_date.localeCompare(b.price_date))
  return sorted.map((row, i) => {
    if (i === 0) return { ...row, price_change: "" }
    const prevRow = sorted[i - 1]
    const prevUnit = parseFloat(prevRow.nav)
    const unit = parseFloat(row.nav)
    if (!Number.isFinite(prevUnit) || prevUnit <= 0 || !Number.isFinite(unit)) return row

    // On dividend ex-dates, unit drops sharply while cumulative NAV stays flat.
    // Use the cumulative NAV ratio for the economic return (matches what investors see).
    const prevCum = parseOptionalNav(prevRow.cum_nav_withdrawal) ?? parseOptionalNav(prevRow.cumulative_nav) ?? prevUnit
    const currCum = parseOptionalNav(row.cum_nav_withdrawal) ?? parseOptionalNav(row.cumulative_nav) ?? unit
    if (isLikelyDividendExDate(prevUnit, unit, prevCum, currCum)) {
      if (prevCum > 0 && Number.isFinite(currCum)) {
        return { ...row, price_change: String(((currCum / prevCum - 1) * 100)) }
      }
    }

    return { ...row, price_change: String(((unit / prevUnit - 1) * 100)) }
  })
}
