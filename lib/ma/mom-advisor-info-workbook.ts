/**
 * Parse a MOM advisor roster workbook.
 * Header wording, column order, and which sheet holds the table can vary.
 * Matching follows the email NAV cleaner: normalize the label, then score it
 * against known aliases and keep the header row that recognizes the most fields.
 */

export interface AdvisorImportRow {
  row_number: number
  sector: string | null
  advisor_name: string
  account_code: string
  equity_wan: number | null
  warning_stop_loss: string | null
  background: string | null
  style: string | null
  cycle: string | null
  is_arbitrage: boolean | null
  main_strength: string | null
  region: string | null
  company: string | null
  product_preference: string | null
  scale_change_raw: string | null
  scale_change_amount: number | null
  scale_change_effective_date: string | null
  entry_date: string | null
  recommender: string | null
  internal_rating: string | null
  internal_score: string | null
  sub_sector: string | null
  expression: string | null
  years_experience: string | null
  initial_cooperation: string | null
  scale_expected_raw: string | null
  scale_development: string | null
  account_status: string | null
}

export type AdvisorField = Exclude<keyof AdvisorImportRow, "row_number" | "scale_change_amount" | "scale_change_effective_date">

export interface AdvisorSheetParse {
  headerRow: number
  /** Raw header labels from the detected header row. */
  columns: string[]
  /** Canonical fields that were matched, including renamed headers. */
  recognized: AdvisorField[]
  /** Header labels that did not match a known field. */
  unrecognized: string[]
  rows: AdvisorImportRow[]
  skipped: number[]
}

export class AdvisorWorkbookError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AdvisorWorkbookError"
  }
}

const FIELD_ALIASES: { field: AdvisorField; aliases: string[] }[] = [
  { field: "advisor_name", aliases: ["投顾姓名", "投顾名称", "投顾名字", "顾问姓名", "顾问名称", "投顾", "顾问"] },
  { field: "account_code", aliases: ["资金账号", "资金账户", "资金帐户", "账户代码", "帐户代码", "账户编码", "交易账号", "交易账户", "账号", "帐户", "账户"] },
  { field: "sector", aliases: ["所属板块", "大板块", "行业板块", "板块"] },
  { field: "sub_sector", aliases: ["细分板块", "子板块", "二级板块"] },
  { field: "product_preference", aliases: ["品种偏好", "偏好品种", "交易品种", "主要品种", "品种"] },
  { field: "equity_wan", aliases: ["权益万元", "权益万", "权益规模", "规模万元", "管理规模", "客户权益", "权益"] },
  { field: "warning_stop_loss", aliases: ["预警止损", "止损预警", "预警线止损线", "止损线", "预警线"] },
  { field: "background", aliases: ["从业背景", "投顾背景", "背景"] },
  { field: "style", aliases: ["交易风格", "策略风格", "风格"] },
  { field: "cycle", aliases: ["交易周期", "持仓周期", "周期"] },
  { field: "is_arbitrage", aliases: ["是否套利", "是否为套利", "套利"] },
  { field: "main_strength", aliases: ["主要优势", "核心优势", "优势"] },
  { field: "region", aliases: ["所在地区", "所在地", "地区", "地域"] },
  { field: "company", aliases: ["所属公司", "公司名称", "任职公司", "公司", "机构"] },
  { field: "scale_change_raw", aliases: ["规模实际变动", "实际规模变动", "规模变动", "实际变动"] },
  { field: "scale_expected_raw", aliases: ["规模预计变动", "预计规模变动", "预计变动"] },
  { field: "entry_date", aliases: ["入池日期", "入池时间", "入库日期", "入池日", "入池"] },
  { field: "recommender", aliases: ["推荐人", "推荐"] },
  { field: "internal_rating", aliases: ["内部评级", "评级"] },
  { field: "internal_score", aliases: ["内部评分", "评分"] },
  { field: "expression", aliases: ["策略表达", "交易表达", "表达"] },
  { field: "years_experience", aliases: ["从业年限", "从业时间", "年限"] },
  { field: "initial_cooperation", aliases: ["初始合作日期", "初始合作时间", "合作开始日期", "初始合作"] },
  { field: "scale_development", aliases: ["规模发展", "发展情况"] },
  { field: "account_status", aliases: ["当前状态", "账户状态", "账号状态", "在投状态", "状态"] },
]

const ALIAS_SCORE = new Map<string, { field: AdvisorField; score: number }>()
const ALIASES_BY_FIELD = new Map<AdvisorField, Set<string>>()
for (const spec of FIELD_ALIASES) {
  const set = new Set<string>()
  for (const alias of spec.aliases) {
    const score = 100 + alias.length
    const existing = ALIAS_SCORE.get(alias)
    if (!existing || score > existing.score) ALIAS_SCORE.set(alias, { field: spec.field, score })
    set.add(alias)
  }
  ALIASES_BY_FIELD.set(spec.field, set)
}

const HEADER_SCAN_LIMIT = 40

function parseText(value: unknown): string | null {
  if (value == null) return null
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return formatLocalDate(value)
  }
  const text = String(value).replace(/\u00a0/g, " ").trim()
  return text ? text : null
}

function parseNumber(value: unknown): number | null {
  if (value == null || value instanceof Date) return null
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  const normalized = String(value).replace(/,/g, "").replace(/，/g, "").trim()
  if (!normalized) return null
  const parsed = Number.parseFloat(normalized)
  return Number.isFinite(parsed) ? parsed : null
}

function parseBoolean(value: unknown): boolean | null {
  const text = parseText(value)
  if (!text) return null
  const normalized = text.replace(/\s+/g, "").toLowerCase()
  if (["是", "套利", "y", "yes", "true", "1"].includes(normalized)) return true
  if (["否", "非套利", "不是", "n", "no", "false", "0"].includes(normalized)) return false
  return null
}

function formatLocalDate(value: Date): string {
  const year = value.getFullYear()
  const month = String(value.getMonth() + 1).padStart(2, "0")
  const day = String(value.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

/** Excel serial 46153 is 2026-05-11. Epoch is 1899-12-30, in UTC so the day does not shift. */
export function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial)) return null
  const rounded = Math.round(serial)
  if (rounded < 20_000 || rounded > 80_000) return null
  const ms = Date.UTC(1899, 11, 30) + rounded * 86_400_000
  const date = new Date(ms)
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, "0")
  const day = String(date.getUTCDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function isoDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null
  const candidate = new Date(Date.UTC(year, month - 1, day))
  if (
    candidate.getUTCFullYear() !== year
    || candidate.getUTCMonth() !== month - 1
    || candidate.getUTCDate() !== day
  ) return null
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

export function parseLooseDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return formatLocalDate(value)
  if (typeof value === "number") return excelSerialToIso(value)
  const text = parseText(value)
  if (!text) return null
  if (/^\d{5}(\.\d+)?$/.test(text)) return excelSerialToIso(Number(text))
  if (/^\d{8}$/.test(text)) {
    return isoDate(Number(text.slice(0, 4)), Number(text.slice(4, 6)), Number(text.slice(6, 8)))
  }
  const chinese = text.match(/^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?$/)
  if (chinese) return isoDate(Number(chinese[1]), Number(chinese[2]), Number(chinese[3]))
  const normalized = text.replace(/[.]/g, "/")
  const match = normalized.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/)
  if (!match) return null
  return isoDate(Number(match[1]), Number(match[2]), Number(match[3]))
}

function parseScaleChange(value: unknown): {
  raw: string | null
  amount: number | null
  effectiveDate: string | null
} {
  const raw = parseText(value)
  if (!raw) return { raw: null, amount: null, effectiveDate: null }
  const parts = raw.split(/[,，]/).map((part) => part.trim()).filter(Boolean)
  return {
    raw,
    amount: parts.length > 0 ? parseNumber(parts[0]) : null,
    effectiveDate: parts.length > 1 ? parseLooseDate(parts[1]) : null,
  }
}

/** Strip spaces, punctuation, and bracketed units so small header edits still match. */
export function normalizeHeaderLabel(value: unknown): string {
  const text = parseText(value)
  if (!text) return ""
  return text
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[（(【\[]/g, "")
    .replace(/[）)】\]]/g, "")
    .replace(/[／/\\|、,，.。:：;；*＊#＃\-—_]/g, "")
    .replace(/必填|选填/g, "")
}

function matchField(normalized: string): { field: AdvisorField; score: number } | null {
  if (!normalized) return null
  let current = normalized
  for (let attempt = 0; attempt < 4; attempt++) {
    const direct = ALIAS_SCORE.get(current)
    if (direct) return direct
    const next = current.replace(/(人民币|万元|万|元|列)$/u, "")
    if (next === current) return null
    current = next
  }
  return null
}

interface ColumnMatch {
  index: number
  label: string
  field: AdvisorField
  score: number
}

function scoreHeaderRow(row: unknown[]): { matches: Map<AdvisorField, ColumnMatch>; score: number } | null {
  const candidates: ColumnMatch[] = []
  row.forEach((cell, index) => {
    const label = parseText(cell)
    const hit = matchField(normalizeHeaderLabel(cell))
    if (!label || !hit) return
    candidates.push({ index, label, field: hit.field, score: hit.score })
  })
  candidates.sort((left, right) => right.score - left.score || left.index - right.index)
  const matches = new Map<AdvisorField, ColumnMatch>()
  const used = new Set<number>()
  for (const candidate of candidates) {
    if (used.has(candidate.index) || matches.has(candidate.field)) continue
    used.add(candidate.index)
    matches.set(candidate.field, candidate)
  }
  if (!matches.has("advisor_name") || !matches.has("account_code")) return null
  const score = matches.size * 10 + [...matches.values()].reduce((sum, match) => sum + match.score, 0)
  return { matches, score }
}

function isRepeatedHeader(advisorName: string, accountCode: string): boolean {
  const name = normalizeHeaderLabel(advisorName)
  const code = normalizeHeaderLabel(accountCode)
  return (ALIASES_BY_FIELD.get("advisor_name")?.has(name) ?? false)
    && (ALIASES_BY_FIELD.get("account_code")?.has(code) ?? false)
}

function cellValue(row: unknown[], matches: Map<AdvisorField, ColumnMatch>, field: AdvisorField): unknown {
  const match = matches.get(field)
  if (!match) return null
  const value = row[match.index]
  if (value == null || String(value).trim() === "") return null
  return value
}

export function parseAdvisorSheet(rows: unknown[][]): AdvisorSheetParse {
  let best: { index: number; matches: Map<AdvisorField, ColumnMatch>; score: number } | null = null
  const limit = Math.min(rows.length, HEADER_SCAN_LIMIT)
  for (let index = 0; index < limit; index++) {
    const scored = scoreHeaderRow(rows[index] ?? [])
    if (!scored) continue
    if (!best || scored.score > best.score) best = { index, ...scored }
  }
  if (!best) {
    throw new AdvisorWorkbookError("没有找到投顾和账号两列。表头可以写成「投顾名称」「资金账号」这类相近的词，列顺序不限。")
  }

  const header = rows[best.index] ?? []
  const columns: string[] = []
  const unrecognized: string[] = []
  const usedIndexes = new Set([...best.matches.values()].map((match) => match.index))
  header.forEach((cell, index) => {
    const label = parseText(cell)
    if (!label) return
    columns.push(label)
    if (!usedIndexes.has(index)) unrecognized.push(label)
  })

  const parsed: AdvisorImportRow[] = []
  const skipped: number[] = []
  let currentSector: string | null = null

  for (let rowIndex = best.index + 1; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex] ?? []
    const advisorName = parseText(cellValue(row, best.matches, "advisor_name"))
    const accountCode = parseText(cellValue(row, best.matches, "account_code"))
    if (advisorName && accountCode && isRepeatedHeader(advisorName, accountCode)) continue

    const sector = parseText(cellValue(row, best.matches, "sector"))
    if (sector) currentSector = sector
    if (!advisorName || !accountCode) {
      const anyValue = row.some((value) => parseText(value))
      if (anyValue) skipped.push(rowIndex + 1)
      continue
    }

    const scaleChange = parseScaleChange(cellValue(row, best.matches, "scale_change_raw"))
    const cooperation = cellValue(row, best.matches, "initial_cooperation")
    parsed.push({
      row_number: rowIndex + 1,
      sector: currentSector,
      advisor_name: advisorName,
      account_code: accountCode,
      equity_wan: parseNumber(cellValue(row, best.matches, "equity_wan")),
      warning_stop_loss: parseText(cellValue(row, best.matches, "warning_stop_loss")),
      background: parseText(cellValue(row, best.matches, "background")),
      style: parseText(cellValue(row, best.matches, "style")),
      cycle: parseText(cellValue(row, best.matches, "cycle")),
      is_arbitrage: parseBoolean(cellValue(row, best.matches, "is_arbitrage")),
      main_strength: parseText(cellValue(row, best.matches, "main_strength")),
      region: parseText(cellValue(row, best.matches, "region")),
      company: parseText(cellValue(row, best.matches, "company")),
      product_preference: parseText(cellValue(row, best.matches, "product_preference")),
      scale_change_raw: scaleChange.raw,
      scale_change_amount: scaleChange.amount,
      scale_change_effective_date: scaleChange.effectiveDate,
      entry_date: parseLooseDate(cellValue(row, best.matches, "entry_date")),
      recommender: parseText(cellValue(row, best.matches, "recommender")),
      internal_rating: parseText(cellValue(row, best.matches, "internal_rating")),
      internal_score: parseText(cellValue(row, best.matches, "internal_score")),
      sub_sector: parseText(cellValue(row, best.matches, "sub_sector")),
      expression: parseText(cellValue(row, best.matches, "expression")),
      years_experience: parseText(cellValue(row, best.matches, "years_experience")),
      initial_cooperation: parseLooseDate(cooperation) ?? parseText(cooperation),
      scale_expected_raw: parseText(cellValue(row, best.matches, "scale_expected_raw")),
      scale_development: parseText(cellValue(row, best.matches, "scale_development")),
      account_status: parseText(cellValue(row, best.matches, "account_status")),
    })
  }

  if (parsed.length === 0) {
    throw new AdvisorWorkbookError("文件中没有可导入的有效记录")
  }

  return {
    headerRow: best.index + 1,
    columns,
    recognized: [...best.matches.keys()],
    unrecognized,
    rows: parsed,
    skipped,
  }
}

/** Pass both raw headers and recognized field keys so a renamed 规模 column still counts as present. */
export function advisorImportColumns(parsed: AdvisorSheetParse): string[] {
  return [...parsed.columns, ...parsed.recognized]
}

export function selectAdvisorSheet(
  sheets: { name: string; rows: unknown[][] }[],
): AdvisorSheetParse & { sheetName: string } {
  if (sheets.length === 0) throw new AdvisorWorkbookError("文件中没有工作表")
  let best: (AdvisorSheetParse & { sheetName: string; rank: number }) | null = null
  let firstError: string | null = null
  for (const sheet of sheets) {
    try {
      const parsed = parseAdvisorSheet(sheet.rows)
      const rank = parsed.rows.length * 100 + parsed.recognized.length
      if (!best || rank > best.rank) best = { ...parsed, sheetName: sheet.name, rank }
    } catch (error) {
      if (!firstError) firstError = error instanceof Error ? error.message : "无法解析"
    }
  }
  if (!best) throw new AdvisorWorkbookError(firstError ?? "没有找到投顾花名册")
  const { rank, ...result } = best
  void rank
  return result
}
