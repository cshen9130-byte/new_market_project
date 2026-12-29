import type {
  InvestmentNote,
  InvestmentNoteAssociation,
  InvestmentNoteExtractedProduct,
} from "@/lib/ma/investment-notes"
import { query } from "@/lib/db"
import { lookupAmacFundNoByName } from "@/lib/server/amac-fund-metadata"
import {
  fundDisplayNamesMatch,
  fundNameKey,
  fundNicknameMatchesFullName,
  sqlFundNameBase,
} from "@/lib/server/fund-name-match"

const CITY_PREFIX =
  /^(上海|北京|深圳|广州|杭州|南京|成都|重庆|天津|苏州|宁波|武汉|厦门|青岛|大连|香港)/

export type ResolvableFund = {
  beian_hao: string
  product_name: string
  short_name?: string | null
  former_names?: string[]
  manager_name?: string | null
}

function candidateNames(row: ResolvableFund): string[] {
  return [row.product_name, row.short_name ?? "", ...(row.former_names ?? [])]
    .map((name) => name.trim())
    .filter(Boolean)
}

/** Leading brand after an optional city, e.g. 上海江煦私募 → 江煦私募. */
export function brandKey(text: string): string {
  const stripped = text.trim().replace(CITY_PREFIX, "")
  const match = stripped.match(/^([\u4e00-\u9fff]{2,6})/)
  return match?.[1] ?? ""
}

export function managerBrandsAgree(hintText: string, managerName: string): boolean {
  const hint = brandKey(hintText)
  const manager = brandKey(managerName)
  if (!hint || !manager) return true
  if (hint.startsWith(manager) || manager.startsWith(hint)) return true
  return hint.slice(0, 2) === manager.slice(0, 2)
}

function namesExact(query: string, row: ResolvableFund): boolean {
  const queryKey = fundNameKey(query)
  return candidateNames(row).some((name) => {
    if (fundDisplayNamesMatch(name, query)) return true
    const key = fundNameKey(name)
    return Boolean(queryKey && key && queryKey === key)
  })
}

function namesNickname(query: string, row: ResolvableFund): boolean {
  return candidateNames(row).some(
    (name) => fundNicknameMatchesFullName(query, name) || fundNicknameMatchesFullName(name, query),
  )
}

/** Catalog name adds a manager prefix, e.g. 简繁CTA专享V2 → 明德简繁CTA专享V2. */
function nicknameAddsPrefix(query: string, row: ResolvableFund): boolean {
  const queryKey = fundNameKey(query) ?? ""
  if (queryKey.length < 4) return false
  return candidateNames(row).some((name) => {
    const key = fundNameKey(name) ?? ""
    return key.length > queryKey.length && key.endsWith(queryKey) && !key.startsWith(queryKey)
  })
}

function uniqueByBeian(rows: ResolvableFund[]): ResolvableFund[] {
  const map = new Map<string, ResolvableFund>()
  for (const row of rows) {
    const code = row.beian_hao.trim().toUpperCase()
    if (!code || map.has(code)) continue
    map.set(code, { ...row, beian_hao: row.beian_hao.trim() })
  }
  return Array.from(map.values())
}

/**
 * Pick one catalog fund for a note association name.
 * Exact names win. Nickname matches are kept only when the manager agrees,
 * so 简繁CTA专享V2 on a 江煦 note does not open 明德简繁CTA专享V2.
 */
export function pickUniqueFundForAssociation(
  query: string,
  rows: ResolvableFund[],
  hintText = "",
): ResolvableFund | null {
  const q = query.trim()
  if (q.length < 2 || !rows.length) return null

  const exact: ResolvableFund[] = []
  const nickname: ResolvableFund[] = []
  for (const row of rows) {
    if (!row.beian_hao.trim() || !row.product_name.trim()) continue
    if (namesExact(q, row)) {
      exact.push(row)
      continue
    }
    if (!namesNickname(q, row)) continue
    if (row.manager_name && hintText && !managerBrandsAgree(hintText, row.manager_name)) continue
    if ((!row.manager_name || !hintText) && nicknameAddsPrefix(q, row)) continue
    nickname.push(row)
  }

  const exactUnique = uniqueByBeian(exact)
  if (exactUnique.length === 1) return exactUnique[0]
  if (exactUnique.length > 1) return null

  const nickUnique = uniqueByBeian(nickname)
  return nickUnique.length === 1 ? nickUnique[0] : null
}

async function loadAmacRows(codes: string[]): Promise<ResolvableFund[]> {
  const unique = Array.from(new Set(codes.map((code) => code.trim().toUpperCase()).filter(Boolean)))
  if (!unique.length) return []
  try {
    return await query<ResolvableFund>(
      `SELECT BTRIM(fund_no) AS beian_hao,
              BTRIM(fund_name) AS product_name,
              NULL::text AS short_name,
              NULLIF(BTRIM(manager_name), '') AS manager_name
       FROM amac_private_funds
       WHERE UPPER(BTRIM(fund_no)) = ANY($1::text[])`,
      [unique],
    )
  } catch {
    return []
  }
}

async function lookupExactCatalogFunds(name: string): Promise<ResolvableFund[]> {
  const rows: ResolvableFund[] = []
  const amacCode = await lookupAmacFundNoByName(name)
  if (amacCode) rows.push(...(await loadAmacRows([amacCode])))

  try {
    const catalog = await query<ResolvableFund>(
      `SELECT beian_hao, product_name, NULL::text AS short_name, NULL::text AS manager_name
       FROM private_fund_info
       WHERE product_name = $1
          OR ${sqlFundNameBase("product_name")} = ${sqlFundNameBase("$1")}
       LIMIT 5`,
      [name],
    )
    rows.push(...catalog)
  } catch {
    // Catalog table may be unavailable in a partial environment.
  }

  const merged = uniqueByBeian(rows)
  const missingManager = merged.filter((row) => !row.manager_name).map((row) => row.beian_hao)
  if (!missingManager.length) return merged
  const managers = await loadAmacRows(missingManager)
  const byCode = new Map(managers.map((row) => [row.beian_hao.trim().toUpperCase(), row]))
  return merged.map((row) => {
    const amac = byCode.get(row.beian_hao.trim().toUpperCase())
    if (!amac) return row
    return {
      ...row,
      product_name: amac.product_name || row.product_name,
      manager_name: amac.manager_name || row.manager_name,
      former_names: row.product_name && amac.product_name && row.product_name !== amac.product_name
        ? [row.product_name]
        : row.former_names,
    }
  })
}

const resolveCache = new Map<string, { recordNo: string; productName: string } | null>()

export async function resolveAssociationCatalogMatch(
  name: string,
  hintText = "",
): Promise<{ recordNo: string; productName: string } | null> {
  const queryName = name.trim()
  if (queryName.length < 2) return null
  const cacheKey = `${hintText}::${queryName}`
  if (resolveCache.has(cacheKey)) return resolveCache.get(cacheKey) ?? null
  const resolved = await resolveAssociationCatalogMatchUncached(queryName, hintText)
  resolveCache.set(cacheKey, resolved)
  return resolved
}

async function resolveAssociationCatalogMatchUncached(
  queryName: string,
  hintText: string,
): Promise<{ recordNo: string; productName: string } | null> {

  const exact = pickUniqueFundForAssociation(queryName, await lookupExactCatalogFunds(queryName), hintText)
  if (exact) return { recordNo: exact.beian_hao, productName: exact.product_name }

  const baseName = queryName
    .replace(/[（(][ABC]类(?:份额)?[）)]/gu, "")
    .replace(/[ABC]类(?:份额)?$/u, "")
    .trim()
  if (baseName && baseName !== queryName) {
    const base = pickUniqueFundForAssociation(baseName, await lookupExactCatalogFunds(baseName), hintText)
    if (base) return { recordNo: base.beian_hao, productName: base.product_name }
  }
  return null
}

export async function attachResolvedAssociationRecordNos(
  associations: InvestmentNoteAssociation[],
  hintText = "",
): Promise<InvestmentNoteAssociation[]> {
  const cache = new Map<string, string | null>()
  const out: InvestmentNoteAssociation[] = []
  for (const item of associations) {
    const recordNo = (item.recordNo || "").trim()
    const name = (item.name || "").trim()
    if (recordNo || item.category !== "私募基金" || !name) {
      out.push(item)
      continue
    }
    const cacheKey = `${hintText}::${name}`
    if (!cache.has(cacheKey)) {
      const resolved = await resolveAssociationCatalogMatch(name, hintText)
      cache.set(cacheKey, resolved?.recordNo ?? null)
    }
    const filled = cache.get(cacheKey)
    out.push(filled ? { ...item, recordNo: filled } : item)
  }
  return out
}

export async function attachResolvedExtractedRecordNos(
  products: InvestmentNoteExtractedProduct[],
  hintText = "",
): Promise<InvestmentNoteExtractedProduct[]> {
  const cache = new Map<string, { recordNo: string; productName: string } | null>()
  const out: InvestmentNoteExtractedProduct[] = []
  for (const item of products) {
    const recordNo = (item.recordNo || "").trim()
    const confidence = item.confidence || "extracted"
    if (recordNo && (confidence === "matched" || confidence === "applied")) {
      out.push(item)
      continue
    }
    const name = (item.name || recordNo).trim()
    if (!name) {
      out.push(item)
      continue
    }
    const cacheKey = `${hintText}::${name}`
    if (!cache.has(cacheKey)) {
      cache.set(cacheKey, await resolveAssociationCatalogMatch(name, hintText))
    }
    const resolved = cache.get(cacheKey)
    if (!resolved) {
      out.push(item)
      continue
    }
    out.push({
      ...item,
      name: item.name || resolved.productName,
      recordNo: resolved.recordNo,
      confidence: confidence === "applied" ? "applied" : "matched",
    })
  }
  return out
}

export async function enrichInvestmentNoteRecordNos<T extends Pick<InvestmentNote, "title" | "associations" | "extractedProducts">>(
  note: T,
): Promise<T> {
  const hint = note.title || ""
  const associations = await attachResolvedAssociationRecordNos(note.associations ?? [], hint)
  const extractedProducts = note.extractedProducts
    ? await attachResolvedExtractedRecordNos(note.extractedProducts, hint)
    : note.extractedProducts
  return { ...note, associations, extractedProducts }
}

export async function enrichInvestmentNotesRecordNos<T extends Pick<InvestmentNote, "title" | "associations" | "extractedProducts">>(
  notes: T[],
): Promise<T[]> {
  const out: T[] = []
  for (const note of notes) {
    const needsAssoc = (note.associations ?? []).some(
      (item) => item.category === "私募基金" && !(item.recordNo || "").trim() && (item.name || "").trim(),
    )
    const needsExtract = (note.extractedProducts ?? []).some((item) => !(item.recordNo || "").trim())
    out.push(needsAssoc || needsExtract ? await enrichInvestmentNoteRecordNos(note) : note)
  }
  return out
}
