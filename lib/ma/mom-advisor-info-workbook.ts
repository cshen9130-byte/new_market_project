/**
 * Parse a MOM advisor roster workbook.
 * Accepts the original 投顾信息.xlsx header and the later 已投小M layout
 * (header may sit below a blank title row).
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

export interface AdvisorSheetParse {
  headerRow: number
  columns: string[]
  rows: AdvisorImportRow[]
  skipped: number[]
}

const REQUIRED_HEADERS = ["投顾", "账号"] as const

function parseText(value: unknown): string | null {
  if (value == null) return null
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return formatLocalDate(value)
  }
  const text = String(value).trim()
  return text ? text : null
}

function parseNumber(value: unknown): number | null {
  if (value == null || value instanceof Date) return null
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  const normalized = String(value).replace(/,/g, "").trim()
  if (!normalized) return null
  const parsed = Number.parseFloat(normalized)
  return Number.isFinite(parsed) ? parsed : null
}

function parseBoolean(value: unknown): boolean | null {
  const text = parseText(value)
  if (!text) return null
  if (text === "是") return true
  if (text === "否") return false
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

export function parseLooseDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return formatLocalDate(value)
  if (typeof value === "number") return excelSerialToIso(value)
  const text = parseText(value)
  if (!text) return null
  if (/^\d{5}(\.\d+)?$/.test(text)) return excelSerialToIso(Number(text))
  const normalized = text.replace(/[.]/g, "/")
  const match = normalized.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/)
  if (!match) return null
  const [, year, month, day] = match
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`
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

function headerIndex(rows: unknown[][]): number {
  const limit = Math.min(rows.length, 8)
  for (let index = 0; index < limit; index++) {
    const labels = new Set((rows[index] ?? []).map((cell) => parseText(cell)).filter((cell): cell is string => !!cell))
    if (REQUIRED_HEADERS.every((name) => labels.has(name))) return index
  }
  return -1
}

function columnMap(header: unknown[]): Map<string, number> {
  const map = new Map<string, number>()
  header.forEach((cell, index) => {
    const label = parseText(cell)
    if (label && !map.has(label)) map.set(label, index)
  })
  return map
}

function cell(row: unknown[], columns: Map<string, number>, ...names: string[]): unknown {
  for (const name of names) {
    const index = columns.get(name)
    if (index == null) continue
    const value = row[index]
    if (value != null && String(value).trim() !== "") return value
  }
  return null
}

export function parseAdvisorSheet(rows: unknown[][]): AdvisorSheetParse {
  const headerRow = headerIndex(rows)
  if (headerRow < 0) {
    throw new Error("文件格式不匹配：前几行里需要有「投顾」和「账号」列表头")
  }

  const columns = columnMap(rows[headerRow] ?? [])
  const parsed: AdvisorImportRow[] = []
  const skipped: number[] = []
  let currentSector: string | null = null

  for (let rowIndex = headerRow + 1; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex] ?? []
    const sector = parseText(cell(row, columns, "板块"))
    if (sector) currentSector = sector

    const advisorName = parseText(cell(row, columns, "投顾"))
    const accountCode = parseText(cell(row, columns, "账号"))
    if (!advisorName || !accountCode) {
      const anyValue = row.some((value) => parseText(value))
      if (anyValue) skipped.push(rowIndex + 1)
      continue
    }

    const scaleChange = parseScaleChange(cell(row, columns, "规模实际变动", "规模变动"))
    const cooperation = cell(row, columns, "初始合作")
    parsed.push({
      row_number: rowIndex + 1,
      sector: currentSector,
      advisor_name: advisorName,
      account_code: accountCode,
      equity_wan: parseNumber(cell(row, columns, "权益（万元）")),
      warning_stop_loss: parseText(cell(row, columns, "预警/止损")),
      background: parseText(cell(row, columns, "背景")),
      style: parseText(cell(row, columns, "风格")),
      cycle: parseText(cell(row, columns, "周期")),
      is_arbitrage: parseBoolean(cell(row, columns, "是否套利")),
      main_strength: parseText(cell(row, columns, "主要优势")),
      region: parseText(cell(row, columns, "地区")),
      company: parseText(cell(row, columns, "公司")),
      product_preference: parseText(cell(row, columns, "品种", "品种偏好")),
      scale_change_raw: scaleChange.raw,
      scale_change_amount: scaleChange.amount,
      scale_change_effective_date: scaleChange.effectiveDate,
      entry_date: parseLooseDate(cell(row, columns, "入池日期")),
      recommender: parseText(cell(row, columns, "推荐人")),
      internal_rating: parseText(cell(row, columns, "内部评级")),
      internal_score: parseText(cell(row, columns, "内部评分")),
      sub_sector: parseText(cell(row, columns, "细分板块")),
      expression: parseText(cell(row, columns, "表达")),
      years_experience: parseText(cell(row, columns, "从业年限")),
      initial_cooperation: parseLooseDate(cooperation) ?? parseText(cooperation),
      scale_expected_raw: parseText(cell(row, columns, "规模预计变动")),
      scale_development: parseText(cell(row, columns, "规模发展")),
      account_status: parseText(cell(row, columns, "当前状态")),
    })
  }

  if (parsed.length === 0) {
    throw new Error("文件中没有可导入的有效记录")
  }

  return { headerRow: headerRow + 1, columns: [...columns.keys()], rows: parsed, skipped }
}
