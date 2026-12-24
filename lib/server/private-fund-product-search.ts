import { query } from "@/lib/db"
import {
  collectFundSearchNameCandidates,
  fundNameCore,
  normalizeRegisterCode,
  type FundPickerSearchRow,
} from "@/lib/server/fund-picker-search"
import {
  sqlFundNameMatch,
  sqlFundNameMatchPriority,
  sqlShareClassProductNameGuard,
  shareClassCodeMatchesProduct,
  shareClassProductNamesMatch,
} from "@/lib/server/fund-name-match"
import {
  beianFamilyKey,
  buildTieredBeianCode,
  buildTieredFullName,
  buildTieredShortName,
  canonicalizeShareClassBeianCode,
  shareClassFromProductName,
  stripShareClassSuffix,
  type ShareClassLetter,
} from "@/lib/server/share-class-product"

export type PrivateFundPickerResult = FundPickerSearchRow & {
  strategy_one: string | null
}

function shareClassFromRegisterCode(code: string): ShareClassLetter | null {
  const m = String(code ?? "").trim().toUpperCase().match(/([ABC])$/u)
  return m ? (m[1] as ShareClassLetter) : null
}

function stripShareClassFromRegisterCode(code: string): string {
  return String(code ?? "").trim().toUpperCase().replace(/[ABC]$/u, "")
}

function isBaseProduct(row: Pick<FundPickerSearchRow, "beian_hao" | "product_name">): boolean {
  return !shareClassFromProductName(row.product_name)
    && !shareClassFromRegisterCode(row.beian_hao)
}

function baseNamesMatch(a: string, b: string): boolean {
  const na = fundNameCore(a).toLowerCase()
  const nb = fundNameCore(b).toLowerCase()
  if (!na || !nb) return false
  return na === nb || na.startsWith(nb) || nb.startsWith(na)
}

function synthesizeShareClass(
  row: PrivateFundPickerResult,
  letter: ShareClassLetter,
): PrivateFundPickerResult {
  return {
    beian_hao: buildTieredBeianCode(row.beian_hao, letter),
    product_name: buildTieredFullName(row.product_name, letter),
    short_name: buildTieredShortName(row.short_name, row.product_name, letter),
    strategy_one: row.strategy_one ?? null,
  }
}

/** 20950A and S20950A are one numeric AMAC code; letter codes stay on beianFamilyKey. */
function searchAliasKey(code: string): string {
  const family = beianFamilyKey(code) ?? code.trim().toUpperCase().replace(/[ABC]$/u, "")
  if (/^S\d{4,7}$/u.test(family)) return family.slice(1)
  return family
}

function shareLetterOf(row: Pick<FundPickerSearchRow, "beian_hao" | "product_name">): ShareClassLetter | "" {
  return shareClassFromProductName(row.product_name) ?? shareClassFromRegisterCode(row.beian_hao) ?? ""
}

function nameCores(row: Pick<FundPickerSearchRow, "product_name" | "short_name">): Set<string> {
  const out = new Set<string>()
  for (const name of [row.product_name, row.short_name]) {
    const core = fundNameCore(name ?? "").toLowerCase()
    if (core) out.add(core)
  }
  return out
}

function sameAliasFund(a: FundPickerSearchRow, b: FundPickerSearchRow): boolean {
  if (shareLetterOf(a) !== shareLetterOf(b)) return false
  if (searchAliasKey(a.beian_hao) !== searchAliasKey(b.beian_hao)) return false
  const coresA = nameCores(a)
  for (const core of nameCores(b)) {
    if (coresA.has(core)) return true
  }
  return false
}

/** Lower is better. Numeric AMAC codes keep the S prefix; letter codes drop a mistaken S. */
function aliasCodePreference(code: string): number {
  const upper = code.trim().toUpperCase()
  const canonical = canonicalizeShareClassBeianCode(upper) ?? upper
  let rank = canonical === upper ? 0 : 10
  const body = upper.replace(/[ABC]$/u, "")
  if (/^\d{4,7}$/u.test(body)) rank += 5
  return rank
}

function mergeAliasDisplay(
  keep: PrivateFundPickerResult,
  drop: PrivateFundPickerResult,
): PrivateFundPickerResult {
  if (keep.short_name?.trim()) return keep
  const keepCores = nameCores(keep)
  const dropShort = drop.short_name?.trim()
  if (dropShort && keepCores.has(fundNameCore(dropShort).toLowerCase())) {
    return { ...keep, short_name: dropShort }
  }
  const dropName = drop.product_name.trim()
  if (dropName.length < keep.product_name.trim().length && keepCores.has(fundNameCore(dropName).toLowerCase())) {
    return { ...keep, short_name: dropName }
  }
  return keep
}

function scoredHasShareClass(
  scored: Map<string, { row: PrivateFundPickerResult; score: number }>,
  base: PrivateFundPickerResult,
  letter: ShareClassLetter,
): boolean {
  const baseCores = nameCores(base)
  const alias = searchAliasKey(buildTieredBeianCode(base.beian_hao, letter))
  for (const { row } of scored.values()) {
    if (shareLetterOf(row) !== letter) continue
    if (searchAliasKey(row.beian_hao) === alias) return true
    for (const core of nameCores(row)) {
      if (baseCores.has(core)) return true
    }
  }
  return false
}

function collapseAliasFundHits(
  entries: { row: PrivateFundPickerResult; score: number }[],
): { row: PrivateFundPickerResult; score: number }[] {
  const kept: { row: PrivateFundPickerResult; score: number }[] = []
  for (const entry of entries) {
    const idx = kept.findIndex((prev) => sameAliasFund(prev.row, entry.row))
    if (idx < 0) {
      kept.push(entry)
      continue
    }
    const prev = kept[idx]
    const takeNext = aliasCodePreference(entry.row.beian_hao) < aliasCodePreference(prev.row.beian_hao)
      || (
        aliasCodePreference(entry.row.beian_hao) === aliasCodePreference(prev.row.beian_hao)
        && entry.score < prev.score
      )
    kept[idx] = takeNext
      ? { row: mergeAliasDisplay(entry.row, prev.row), score: Math.min(entry.score, prev.score) }
      : { row: mergeAliasDisplay(prev.row, entry.row), score: Math.min(entry.score, prev.score) }
  }
  return kept
}

function passesShareClassFilters(
  beian: string,
  name: string,
  queryShareClass: ShareClassLetter | null,
  originalQuery: string,
): boolean {
  if (queryShareClass) {
    if (!shareClassProductNamesMatch(name, originalQuery)) return false
    return shareClassCodeMatchesProduct(beian, name)
  }
  if (shareClassFromProductName(name) || shareClassFromRegisterCode(beian)) {
    return baseNamesMatch(name, originalQuery)
  }
  return true
}

async function searchProductsByRegister(codes: string[], limit = 10): Promise<PrivateFundPickerResult[]> {
  if (!codes.length) return []
  return query<PrivateFundPickerResult>(
    `SELECT beian_hao, product_name, short_name, strategy_one
     FROM (
       SELECT beian_hao, product_name, NULL::text AS short_name, strategy_l1 AS strategy_one
       FROM private_fund_info
       WHERE beian_hao = ANY($1::text[])
       UNION
       SELECT beian_hao, product_name, short_name, strategy_one
       FROM private_fund_info_bfl
       WHERE beian_hao = ANY($1::text[])
       UNION
       SELECT register_number AS beian_hao,
              COALESCE(NULLIF(BTRIM(fund_short_name), ''), fund_name) AS product_name,
              fund_name AS short_name,
              company_strategy_one AS strategy_one
       FROM type6_ops_team_full
       WHERE register_number = ANY($1::text[])
       UNION
       SELECT COALESCE(NULLIF(BTRIM(register_number), ''), record_key) AS beian_hao,
              fund_name AS product_name,
              NULL::text AS short_name,
              NULL::text AS strategy_one
       FROM basicinfo_bfl_track
       WHERE register_number = ANY($1::text[]) OR record_key = ANY($1::text[])
     ) t
     WHERE beian_hao IS NOT NULL AND product_name IS NOT NULL
     ORDER BY product_name ASC
     LIMIT $2`,
    [codes, limit],
  ).catch((err) => {
    console.error("[private-fund-product-search] searchProductsByRegister", err)
    return []
  })
}

async function searchProductsByName(
  candidate: string,
  guardQuery: string | undefined,
  limit = 10,
): Promise<PrivateFundPickerResult[]> {
  const trimmed = candidate.trim()
  if (!trimmed) return []
  const ilike = `%${trimmed.slice(0, Math.min(trimmed.length, 16))}%`
  const core = fundNameCore(trimmed)
  const coreIlike = core ? `%${core.slice(0, Math.min(core.length, 12))}%` : ilike
  const usesShareClassGuard = guardQuery !== undefined
  const shareClassGuard = usesShareClassGuard
    ? sqlShareClassProductNameGuard("product_name", "$5")
    : "TRUE"
  const type6ShareClassGuard = usesShareClassGuard
    ? sqlShareClassProductNameGuard("COALESCE(NULLIF(BTRIM(fund_short_name), ''), fund_name)", "$5")
    : "TRUE"
  const basicinfoShareClassGuard = usesShareClassGuard
    ? sqlShareClassProductNameGuard("fund_name", "$5")
    : "TRUE"

  return query<PrivateFundPickerResult>(
    `SELECT beian_hao, product_name, short_name, strategy_one
     FROM (
       SELECT beian_hao, product_name, NULL::text AS short_name, strategy_l1 AS strategy_one
       FROM private_fund_info
       WHERE TRIM(product_name) <> ''
         AND (
           ${sqlFundNameMatch("product_name", "$1")}
           OR product_name ILIKE $2
           OR product_name ILIKE $3
           OR beian_hao ILIKE $2
         )
         AND ${shareClassGuard}
       UNION
       SELECT beian_hao, product_name, short_name, strategy_one
       FROM private_fund_info_bfl
       WHERE TRIM(product_name) <> ''
         AND (
           ${sqlFundNameMatch("product_name", "$1")}
           OR ${sqlFundNameMatch("short_name", "$1")}
           OR product_name ILIKE $2
           OR short_name ILIKE $2
           OR product_name ILIKE $3
           OR beian_hao ILIKE $2
         )
         AND ${shareClassGuard}
       UNION
       SELECT register_number AS beian_hao,
              COALESCE(NULLIF(BTRIM(fund_short_name), ''), fund_name) AS product_name,
              fund_name AS short_name,
              company_strategy_one AS strategy_one
       FROM type6_ops_team_full
       WHERE TRIM(COALESCE(NULLIF(BTRIM(fund_short_name), ''), fund_name)) <> ''
         AND (
           ${sqlFundNameMatch("COALESCE(NULLIF(BTRIM(fund_short_name), ''), fund_name)", "$1")}
           OR ${sqlFundNameMatch("fund_name", "$1")}
           OR ${sqlFundNameMatch("fund_short_name", "$1")}
           OR COALESCE(NULLIF(BTRIM(fund_short_name), ''), fund_name) ILIKE $2
           OR fund_name ILIKE $2
           OR fund_short_name ILIKE $2
           OR COALESCE(NULLIF(BTRIM(fund_short_name), ''), fund_name) ILIKE $3
           OR register_number ILIKE $2
         )
         AND ${type6ShareClassGuard}
       UNION
       SELECT COALESCE(NULLIF(BTRIM(register_number), ''), record_key) AS beian_hao,
              fund_name AS product_name,
              NULL::text AS short_name,
              NULL::text AS strategy_one
       FROM basicinfo_bfl_track
       WHERE TRIM(fund_name) <> ''
         AND (
           ${sqlFundNameMatch("fund_name", "$1")}
           OR fund_name ILIKE $2
           OR fund_name ILIKE $3
           OR register_number ILIKE $2
           OR record_key ILIKE $2
         )
         AND ${basicinfoShareClassGuard}
       UNION
       SELECT fund_no AS beian_hao, fund_name AS product_name, NULL::text AS short_name, NULL::text AS strategy_one
       FROM amac_private_funds
       WHERE TRIM(fund_name) <> ''
         AND (
           ${sqlFundNameMatch("fund_name", "$1")}
           OR fund_name ILIKE $2
           OR fund_name ILIKE $3
           OR fund_no ILIKE $2
         )
         AND ${shareClassGuard}
     ) t
     WHERE beian_hao IS NOT NULL AND product_name IS NOT NULL
     ORDER BY ${sqlFundNameMatchPriority("product_name", "$1")}, product_name ASC
     LIMIT $4`,
    usesShareClassGuard
      ? [trimmed, ilike, coreIlike, limit, guardQuery]
      : [trimmed, ilike, coreIlike, limit],
  ).catch((err) => {
    console.error("[private-fund-product-search] searchProductsByName", err)
    return []
  })
}

async function searchProductsBroad(name: string, limit = 10): Promise<PrivateFundPickerResult[]> {
  const trimmed = name.trim()
  if (!trimmed) return []
  const pattern = `%${trimmed}%`
  const prefix = `${trimmed}%`

  return query<PrivateFundPickerResult>(
    `SELECT beian_hao, product_name, short_name, strategy_one
     FROM (
       SELECT beian_hao, product_name, NULL::text AS short_name, strategy_l1 AS strategy_one
       FROM private_fund_info
       WHERE product_name ILIKE $1 OR beian_hao ILIKE $1
       UNION
       SELECT beian_hao, product_name, short_name, strategy_one
       FROM private_fund_info_bfl
       WHERE product_name ILIKE $1 OR short_name ILIKE $1 OR beian_hao ILIKE $1
       UNION
       SELECT register_number AS beian_hao,
              COALESCE(NULLIF(BTRIM(fund_short_name), ''), fund_name) AS product_name,
              fund_name AS short_name,
              company_strategy_one AS strategy_one
       FROM type6_ops_team_full
       WHERE COALESCE(NULLIF(BTRIM(fund_short_name), ''), fund_name) ILIKE $1
          OR fund_name ILIKE $1
          OR fund_short_name ILIKE $1
          OR register_number ILIKE $1
       UNION
       SELECT COALESCE(NULLIF(BTRIM(register_number), ''), record_key) AS beian_hao,
              fund_name AS product_name,
              NULL::text AS short_name,
              NULL::text AS strategy_one
       FROM basicinfo_bfl_track
       WHERE fund_name ILIKE $1
          OR register_number ILIKE $1
          OR record_key ILIKE $1
       UNION
       SELECT fund_no AS beian_hao, fund_name AS product_name, NULL::text AS short_name, NULL::text AS strategy_one
       FROM amac_private_funds
       WHERE fund_name ILIKE $1 OR fund_no ILIKE $1
     ) t
     WHERE beian_hao IS NOT NULL AND product_name IS NOT NULL
     ORDER BY
       CASE
         WHEN beian_hao ILIKE $2 THEN 0
         WHEN product_name ILIKE $2 THEN 1
         ELSE 2
       END,
       product_name ASC
     LIMIT $3`,
    [pattern, prefix, limit],
  ).catch((err) => {
    console.error("[private-fund-product-search] searchProductsBroad", err)
    return []
  })
}

async function searchProductsByPrefixFast(
  prefixes: string[],
  limit: number,
): Promise<PrivateFundPickerResult[]> {
  const patterns = Array.from(
    new Set(
      prefixes
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => `${p}%`),
    ),
  )
  if (!patterns.length) return []

  return query<PrivateFundPickerResult>(
    `SELECT beian_hao, product_name, short_name, strategy_one
     FROM (
       SELECT beian_hao, product_name, NULL::text AS short_name, strategy_l1 AS strategy_one
       FROM private_fund_info
       WHERE product_name ILIKE ANY($1::text[]) OR beian_hao ILIKE ANY($1::text[])
       UNION
       SELECT beian_hao, product_name, short_name, strategy_one
       FROM private_fund_info_bfl
       WHERE product_name ILIKE ANY($1::text[])
          OR short_name ILIKE ANY($1::text[])
          OR beian_hao ILIKE ANY($1::text[])
       UNION
       SELECT fund_no AS beian_hao, fund_name AS product_name, NULL::text AS short_name, NULL::text AS strategy_one
       FROM amac_private_funds
       WHERE fund_name ILIKE ANY($1::text[]) OR fund_no ILIKE ANY($1::text[])
     ) t
     WHERE beian_hao IS NOT NULL AND product_name IS NOT NULL
     ORDER BY product_name ASC
     LIMIT $2`,
    [patterns, limit],
  ).catch((err) => {
    console.error("[private-fund-product-search] searchProductsByPrefixFast", err)
    return []
  })
}

/** Contains match used only when prefix search misses renamed AMAC names. */
async function searchProductsContainsFast(
  name: string,
  limit: number,
): Promise<PrivateFundPickerResult[]> {
  const trimmed = name.trim()
  if (!trimmed) return []
  const pattern = `%${trimmed}%`

  return query<PrivateFundPickerResult>(
    `SELECT beian_hao, product_name, short_name, strategy_one
     FROM (
       SELECT beian_hao, product_name, NULL::text AS short_name, strategy_l1 AS strategy_one
       FROM private_fund_info
       WHERE product_name ILIKE $1 OR beian_hao ILIKE $1
       UNION
       SELECT beian_hao, product_name, short_name, strategy_one
       FROM private_fund_info_bfl
       WHERE product_name ILIKE $1 OR short_name ILIKE $1 OR beian_hao ILIKE $1
       UNION
       SELECT fund_no AS beian_hao, fund_name AS product_name, NULL::text AS short_name, NULL::text AS strategy_one
       FROM amac_private_funds
       WHERE fund_name ILIKE $1 OR fund_no ILIKE $1
     ) t
     WHERE beian_hao IS NOT NULL AND product_name IS NOT NULL
     ORDER BY product_name ASC
     LIMIT $2`,
    [pattern, limit],
  ).catch((err) => {
    console.error("[private-fund-product-search] searchProductsContainsFast", err)
    return []
  })
}

/**
 * Autocomplete for UI pickers — same speed as fund keyword search.
 * Single-table prefix match only; never runs the multi-table fuzzy path.
 */
export async function searchPrivateFundProductsForAutocomplete(
  q: string,
  limit = 20,
): Promise<PrivateFundPickerResult[]> {
  const trimmed = q.trim()
  if (!trimmed) return []

  const registerCode = normalizeRegisterCode(trimmed)
  if (registerCode) {
    return query<PrivateFundPickerResult>(
      `SELECT beian_hao, product_name, NULL::text AS short_name, strategy_l1 AS strategy_one
       FROM private_fund_info
       WHERE beian_hao = $1 OR beian_hao ILIKE $2
       ORDER BY product_name ASC
       LIMIT $3`,
      [registerCode, `${registerCode}%`, limit],
    ).catch((err) => {
      console.error("[private-fund-product-search] autocomplete by register", err)
      return []
    })
  }

  // Match fund keyword autocomplete exactly (prefix on private_fund_info).
  const prefix = `${trimmed}%`
  return query<PrivateFundPickerResult>(
    `SELECT beian_hao, product_name, NULL::text AS short_name, strategy_l1 AS strategy_one
     FROM private_fund_info
     WHERE product_name ILIKE $1 OR beian_hao ILIKE $1
     ORDER BY product_name ASC
     LIMIT $2`,
    [prefix, limit],
  ).catch((err) => {
    console.error("[private-fund-product-search] autocomplete by name", err)
    return []
  })
}

/**
 * Fast picker for typing UIs: prefix search + in-memory A/B/C synthesis.
 * Avoids the multi-table fuzzy path used by searchPrivateFundProductsForPicker.
 */
export async function searchPrivateFundProductsForFastPicker(
  q: string,
  limit = 20,
): Promise<PrivateFundPickerResult[]> {
  const trimmed = q.trim()
  if (!trimmed) return []

  const queryShareClass = shareClassFromProductName(trimmed)
  const baseQuery = queryShareClass ? stripShareClassSuffix(trimmed) : trimmed
  const coreQuery = fundNameCore(baseQuery)

  const registerCode = normalizeRegisterCode(trimmed)
  const registerBase = registerCode
    ? (shareClassFromRegisterCode(registerCode)
      ? stripShareClassFromRegisterCode(registerCode)
      : registerCode)
    : null

  const prefixes = [trimmed, baseQuery, coreQuery, registerCode, registerBase]
    .filter((v): v is string => Boolean(v && v.trim()))

  // Fetch a bit more than limit so synthesis still has room after filtering.
  const fetchLimit = Math.min(Math.max(limit * 2, 20), 40)
  const rows = await searchProductsByPrefixFast(prefixes, fetchLimit)

  const scored = new Map<string, { row: PrivateFundPickerResult; score: number }>()
  const queryLower = trimmed.toLowerCase()
  const nameMatchesQuery = (name: string) => {
    const lower = name.toLowerCase()
    return lower.startsWith(queryLower) || lower.includes(queryLower)
  }
  const addRow = (row: PrivateFundPickerResult, score: number) => {
    const beian = row.beian_hao?.trim()
    const name = row.product_name?.trim()
    if (!beian || !name) return
    if (!passesShareClassFilters(beian, name, queryShareClass, trimmed)) return
    const existing = scored.get(beian)
    const next = { row: { ...row, beian_hao: beian, product_name: name }, score }
    if (!existing || score < existing.score) {
      scored.set(beian, next)
      return
    }
    if (score === existing.score && nameMatchesQuery(name) && !nameMatchesQuery(existing.row.product_name)) {
      scored.set(beian, next)
    }
  }

  const collectRows = (hits: PrivateFundPickerResult[]) => {
    const bases: PrivateFundPickerResult[] = []
    for (const row of hits) {
      const name = row.product_name?.trim() || ""
      const beian = row.beian_hao?.trim() || ""
      const prefixHit =
        name.toLowerCase().startsWith(queryLower)
        || beian.toUpperCase().startsWith(trimmed.toUpperCase())
      const containsHit = name.toLowerCase().includes(queryLower)
      addRow(row, prefixHit ? 0 : containsHit ? 1 : 2)
      if (isBaseProduct(row)) bases.push(row)
    }
    const wanted = queryShareClass ?? (registerCode ? shareClassFromRegisterCode(registerCode) : null)
    if (!wanted) return
    for (const row of bases) {
      if (scoredHasShareClass(scored, row, wanted)) continue
      addRow(synthesizeShareClass(row, wanted), 1)
    }
  }

  const sourceRows = [...rows]
  collectRows(sourceRows)
  if (scored.size === 0) {
    const containsRows = await searchProductsContainsFast(trimmed, fetchLimit)
    sourceRows.push(...containsRows)
    collectRows(containsRows)
  }

  if (queryShareClass) {
    const hasWanted = Array.from(scored.values()).some(
      ({ row }) => shareClassFromProductName(row.product_name) === queryShareClass,
    )
    if (!hasWanted) {
      for (const row of sourceRows) {
        if (!isBaseProduct(row)) continue
        if (!baseNamesMatch(row.product_name, trimmed) && !(row.short_name && baseNamesMatch(row.short_name, trimmed))) {
          continue
        }
        if (scoredHasShareClass(scored, row, queryShareClass)) continue
        addRow(synthesizeShareClass(row, queryShareClass), 3)
      }
    }
  } else if (!registerCode || !shareClassFromRegisterCode(registerCode)) {
    const baseRows = Array.from(scored.values()).filter(({ row }) => isBaseProduct(row))
    for (const { row: base, score: baseScore } of baseRows) {
      for (const letter of ["A", "B", "C"] as ShareClassLetter[]) {
        const alreadyHas = Array.from(scored.values()).some(
          ({ row }) =>
            (shareClassFromProductName(row.product_name) === letter
              || shareClassFromRegisterCode(row.beian_hao) === letter)
            && baseNamesMatch(row.product_name, base.product_name),
        )
        if (!alreadyHas && !scoredHasShareClass(scored, base, letter)) {
          addRow(synthesizeShareClass(base, letter), baseScore + 4)
        }
      }
    }
  }

  return collapseAliasFundHits(Array.from(scored.values()))
    .sort((a, b) => a.score - b.score || a.row.product_name.localeCompare(b.row.product_name, "zh-CN"))
    .slice(0, limit)
    .map((entry) => entry.row)
}

/**
 * Association dialog search: same fast picker as the header box, plus exact
 * register-code hits so share-class codes like BLF14C stay findable.
 */
export async function searchPrivateFundProductsForAssociation(
  q: string,
  limit = 40,
): Promise<PrivateFundPickerResult[]> {
  const trimmed = q.trim()
  if (!trimmed) return []

  const code = normalizeRegisterCode(trimmed)
  const codes = new Set<string>()
  if (code) {
    codes.add(code)
    const shareClass = shareClassFromRegisterCode(code)
    const base = shareClass ? stripShareClassFromRegisterCode(code) : code
    if (base) {
      codes.add(base)
      if (base.startsWith("S") && base.length > 1) codes.add(base.slice(1))
      else codes.add(`S${base}`)
    }
  }

  const [pickerHits, registerHits] = await Promise.all([
    searchPrivateFundProductsForFastPicker(trimmed, limit),
    codes.size > 0 ? searchProductsByRegister(Array.from(codes), 20) : Promise.resolve([]),
  ])
  if (!code) return pickerHits
  const exact: PrivateFundPickerResult[] = []
  const related: PrivateFundPickerResult[] = []
  for (const row of registerHits) {
    const beian = row.beian_hao?.trim()
    const name = row.product_name?.trim()
    if (!beian || !name) continue
    const next = { ...row, beian_hao: beian, product_name: name }
    if (beian.toUpperCase() === code) exact.push(next)
    else related.push(next)
  }

  const merged: PrivateFundPickerResult[] = []
  const seen = new Set<string>()
  for (const row of [...exact, ...pickerHits, ...related]) {
    const key = row.beian_hao.trim().toUpperCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    merged.push(row)
    if (merged.length >= limit) break
  }
  return merged
}

/**
 * Picker search for private fund products.
 * Keeps A/B/C share classes separate; synthesizes tiered variants when only the base fund exists.
 * Prefer searchPrivateFundProductsForAutocomplete for typing UIs.
 */
export async function searchPrivateFundProductsForPicker(
  q: string,
  limit = 20,
): Promise<PrivateFundPickerResult[]> {
  const trimmed = q.trim()
  if (!trimmed) return []

  const queryShareClass = shareClassFromProductName(trimmed)
  const baseGuardQuery = queryShareClass ? stripShareClassSuffix(trimmed) : trimmed

  const scored = new Map<string, { row: PrivateFundPickerResult; score: number }>()
  const addRow = (row: PrivateFundPickerResult, score: number) => {
    const beian = row.beian_hao?.trim()
    const name = row.product_name?.trim()
    if (!beian || !name) return
    if (!passesShareClassFilters(beian, name, queryShareClass, trimmed)) return
    const existing = scored.get(beian)
    if (!existing || score < existing.score) {
      scored.set(beian, { row: { ...row, beian_hao: beian, product_name: name }, score })
    }
  }

  const registerCodes = new Set<string>()
  const directCode = normalizeRegisterCode(trimmed)
  if (directCode) registerCodes.add(directCode)
  const directShareClass = directCode ? shareClassFromRegisterCode(directCode) : null
  if (directCode && directShareClass) {
    registerCodes.add(stripShareClassFromRegisterCode(directCode))
  }

  if (registerCodes.size > 0) {
    const registerRows = await searchProductsByRegister(Array.from(registerCodes), limit)
    for (const row of registerRows) addRow(row, 0)
    const wantedShareClass = queryShareClass ?? directShareClass
    if (wantedShareClass) {
      for (const row of registerRows) {
        if (!isBaseProduct(row)) continue
        if (scoredHasShareClass(scored, row, wantedShareClass)) continue
        addRow(synthesizeShareClass(row, wantedShareClass), 1)
      }
    }
  }

  const candidates = collectFundSearchNameCandidates(trimmed)
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i]
    if (normalizeRegisterCode(candidate)) continue
    for (const row of await searchProductsByName(candidate, undefined, limit)) {
      addRow(row, 5 + i)
    }
  }

  if (scored.size === 0) {
    for (const row of await searchProductsBroad(trimmed, limit)) {
      addRow(row, 20)
    }
    for (const candidate of [fundNameCore(trimmed), baseGuardQuery].filter(Boolean)) {
      if (candidate === trimmed) continue
      for (const row of await searchProductsBroad(candidate, limit)) {
        addRow(row, 25)
      }
    }
  }

  if (queryShareClass) {
    const existingShareClass = Array.from(scored.values()).some(
      ({ row }) => shareClassFromProductName(row.product_name) === queryShareClass,
    )
    if (!existingShareClass) {
      const baseScored = new Map<string, { row: PrivateFundPickerResult; score: number }>()
      for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i]
        if (normalizeRegisterCode(candidate)) continue
        for (const row of await searchProductsByName(candidate, baseGuardQuery, limit)) {
          if (!isBaseProduct(row)) continue
          if (!baseNamesMatch(row.product_name, trimmed) && !(row.short_name && baseNamesMatch(row.short_name, trimmed))) {
            continue
          }
          const beian = row.beian_hao.trim()
          const existing = baseScored.get(beian)
          if (!existing || 5 + i < existing.score) {
            baseScored.set(beian, { row, score: 5 + i })
          }
        }
      }
      for (const { row, score } of baseScored.values()) {
        addRow(synthesizeShareClass(row, queryShareClass), 10 + score)
      }
      if (!Array.from(scored.values()).some(({ row }) => shareClassFromProductName(row.product_name) === queryShareClass)) {
        for (const row of await searchProductsBroad(baseGuardQuery, limit)) {
          if (!isBaseProduct(row)) continue
          if (!baseNamesMatch(row.product_name, trimmed) && !(row.short_name && baseNamesMatch(row.short_name, trimmed))) {
            continue
          }
          addRow(synthesizeShareClass(row, queryShareClass), 30)
        }
      }
    }
  }

  if (!queryShareClass) {
    const baseRows = Array.from(scored.values()).filter(({ row }) => isBaseProduct(row))
    for (const { row: base, score: baseScore } of baseRows) {
      for (const letter of ["A", "B", "C"] as ShareClassLetter[]) {
        const alreadyHas = Array.from(scored.values()).some(
          ({ row }) =>
            (shareClassFromProductName(row.product_name) === letter
              || shareClassFromRegisterCode(row.beian_hao) === letter)
            && baseNamesMatch(row.product_name, base.product_name),
        )
        if (!alreadyHas && !scoredHasShareClass(scored, base, letter)) {
          addRow(synthesizeShareClass(base, letter), baseScore + 8)
        }
      }
    }
  }

  return collapseAliasFundHits(Array.from(scored.values()))
    .sort((a, b) => a.score - b.score || a.row.product_name.localeCompare(b.row.product_name, "zh-CN"))
    .slice(0, limit)
    .map((entry) => entry.row)
}
