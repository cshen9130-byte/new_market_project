/**
 * Rebuild a 估值表 grid from PDF glyph positions.
 *
 * Custody PDFs draw 成本 / 市值 as merged headers over 原币 / 本币 / 占比.
 * pdf.js getTable() keeps the numbers but left-packs those sub-headers, so the
 * column-label parser then reads 行情 as 市值. Placing each word by its x
 * position restores the grid the spreadsheet parser already understands.
 */

import { loadPdfjsDocument } from "@/lib/server/pdf-text"
import { parseValuationRows } from "@/lib/server/valuation-analyzer"

export type PdfWord = { x0: number; x1: number; y: number; text: string }

const ROW_Y_TOLERANCE = 2
const TIGHT_GAP = 1.2
const RIGHT_EDGE_CLUSTER = 3
const RIGHT_EDGE_MATCH = 8
const GROUP_LABELS = new Set(["成本", "市值", "估值增值", "浮动盈亏"])

function compact(text: string): string {
  return text.replace(/[\s\u3000]/g, "")
}

function isNumericToken(text: string): boolean {
  return /^-?\(?\d[\d,]*(\.\d+)?%?\)?$/.test(compact(text))
}

function isGroupLabel(text: string): boolean {
  return GROUP_LABELS.has(compact(text))
}

function isRulerRow(row: PdfWord[]): boolean {
  const texts = row.map((word) => compact(word.text)).filter(Boolean)
  return texts.length > 0 && texts.every((text) => /十亿千百|元角分/.test(text))
}

function isPageMark(row: PdfWord[]): boolean {
  const text = compact(row.map((word) => word.text).join(""))
  return /第\d+页/.test(text) || /--\d+of\d+--/.test(text)
}

function isAnchorRow(row: PdfWord[]): boolean {
  const texts = row.map((word) => compact(word.text))
  const hasCode = texts.some((text) => /^(科目代码|科目编号|证券代码)$/.test(text))
  const hasName = texts.some((text) => /^(科目名称|证券名称|名称)$/.test(text))
  return hasCode && hasName
}

function isSubHeaderRow(row: PdfWord[]): boolean {
  if (isRulerRow(row) || isAnchorRow(row)) return false
  const texts = row.map((word) => compact(word.text))
  if (texts.some((text) => /^\d{3,4}(\.|$)/.test(text))) return false
  const hits = texts.filter((text) => text === "原币" || text === "本币" || /占比/.test(text)).length
  return hits >= 2
}

function isGroupOnlyRow(row: PdfWord[]): boolean {
  const texts = row.map((word) => compact(word.text)).filter(Boolean)
  return texts.length > 0 && texts.every((text) => isGroupLabel(text))
}

export function clusterPdfRows(words: PdfWord[]): PdfWord[][] {
  const sorted = words
    .filter((word) => compact(word.text).length > 0)
    .sort((a, b) => b.y - a.y || a.x0 - b.x0)
  const rows: PdfWord[][] = []
  for (const word of sorted) {
    const row = rows.find((candidate) => Math.abs(candidate[0].y - word.y) <= ROW_Y_TOLERANCE)
    if (row) row.push(word)
    else rows.push([word])
  }
  for (const row of rows) {
    row.sort((a, b) => a.x0 - b.x0)
    mergeTightWords(row)
  }
  return rows.filter((row) => row.length > 0)
}

function mergeTightWords(row: PdfWord[]): void {
  for (let i = row.length - 1; i > 0; i -= 1) {
    const prev = row[i - 1]
    const word = row[i]
    if (word.x0 - prev.x1 >= TIGHT_GAP) continue
    prev.text = `${prev.text}${word.text}`
    prev.x1 = Math.max(prev.x1, word.x1)
    row.splice(i, 1)
  }
}

type ColumnSlot = { x: number; base: string; sub: string }

function nearestGroup(center: number, groups: PdfWord[]): string | null {
  let best: PdfWord | null = null
  let bestDist = Number.POSITIVE_INFINITY
  for (const group of groups) {
    const groupCenter = (group.x0 + group.x1) / 2
    const dist = Math.abs(groupCenter - center)
    if (dist < bestDist) {
      bestDist = dist
      best = group
    }
  }
  if (!best || bestDist > 90) return null
  return compact(best.text)
}

function columnsFromAnchor(rows: PdfWord[][], anchorIdx: number): ColumnSlot[] | null {
  const anchor = rows[anchorIdx]
  const above = anchorIdx > 0 ? rows[anchorIdx - 1] : []
  const below = rows[anchorIdx + 1]
  const sub = below && isSubHeaderRow(below) ? below : null
  const groups = [...above, ...anchor].filter((word) => isGroupLabel(word.text))

  const slots = (sub
    ? [...anchor.filter((word) => !isGroupLabel(word.text)), ...sub]
    : anchor
  ).filter((word) => !/十亿千百|元角分/.test(compact(word.text)))

  slots.sort((a, b) => a.x0 - b.x0)
  const columns: ColumnSlot[] = []
  for (const slot of slots) {
    const token = compact(slot.text)
    if (!token) continue
    const center = (slot.x0 + slot.x1) / 2
    const group = token === "原币" || token === "本币" ? nearestGroup(center, groups) : null
    if (group) columns.push({ x: center, base: group, sub: token })
    else columns.push({ x: center, base: token, sub: "" })
  }

  const distinct = columns.filter((column, index) => index === 0 || column.x - columns[index - 1].x > 4)
  if (distinct.length < 6) return null
  if (!distinct.some((column) => /科目代码|科目编号|证券代码/.test(column.base))) return null
  return distinct
}

function learnRightEdges(rows: PdfWord[][], columns: ColumnSlot[]): Array<number | null> {
  const raw: number[] = []
  for (const row of rows) {
    for (const word of row) {
      if (isNumericToken(word.text)) raw.push(word.x1)
    }
  }
  raw.sort((a, b) => a - b)
  const clusters: number[] = []
  for (const edge of raw) {
    const last = clusters[clusters.length - 1]
    if (last != null && edge - last <= RIGHT_EDGE_CLUSTER) clusters[clusters.length - 1] = edge
    else clusters.push(edge)
  }

  const assigned: Array<number | null> = columns.map(() => null)
  const taken = new Set<number>()
  for (const edge of clusters) {
    let best = -1
    for (let i = 0; i < columns.length; i += 1) {
      if (taken.has(i)) continue
      if (columns[i].x <= edge + 2 && edge - columns[i].x < 60) best = i
    }
    if (best >= 0) {
      taken.add(best)
      assigned[best] = edge
    }
  }
  return assigned
}

function columnSpans(columns: ColumnSlot[]): Array<{ left: number; right: number }> {
  return columns.map((column, index) => ({
    left: index === 0 ? Number.NEGATIVE_INFINITY : (columns[index - 1].x + column.x) / 2,
    right: index === columns.length - 1 ? Number.POSITIVE_INFINITY : (column.x + columns[index + 1].x) / 2,
  }))
}

function assignColumn(word: PdfWord, columns: ColumnSlot[], edges: Array<number | null>, spans: Array<{ left: number; right: number }>): number {
  if (isNumericToken(word.text)) {
    let best = -1
    let bestDist = RIGHT_EDGE_MATCH
    for (let i = 0; i < edges.length; i += 1) {
      const edge = edges[i]
      if (edge == null) continue
      const dist = Math.abs(word.x1 - edge)
      if (dist < bestDist) {
        bestDist = dist
        best = i
      }
    }
    if (best >= 0) return best
  }
  const center = (word.x0 + word.x1) / 2
  for (let i = 0; i < spans.length; i += 1) {
    if (center >= spans[i].left && center < spans[i].right) return i
  }
  return Math.max(0, columns.length - 1)
}

function rowToCells(
  row: PdfWord[],
  columns: ColumnSlot[],
  edges: Array<number | null>,
  spans: Array<{ left: number; right: number }>,
): string[] {
  const cells = columns.map(() => "")
  for (const word of row) {
    const index = assignColumn(word, columns, edges, spans)
    cells[index] = cells[index] ? `${cells[index]} ${word.text}` : word.text
  }
  const codeIdx = columns.findIndex((column) => /科目代码|科目编号|证券代码/.test(column.base))
  const nameIdx = columns.findIndex((column) => /科目名称|证券名称|^名称$/.test(column.base))
  if (codeIdx >= 0 && nameIdx >= 0 && cells[codeIdx] && !cells[nameIdx] && /[\u4e00-\u9fff]/.test(cells[codeIdx])) {
    cells[nameIdx] = cells[codeIdx]
    cells[codeIdx] = ""
  }
  return cells
}

function isSkippableBody(row: PdfWord[]): boolean {
  return isAnchorRow(row) || isRulerRow(row) || isSubHeaderRow(row) || isPageMark(row) || isGroupOnlyRow(row)
}

/** Turn per-page glyph lists into header-aligned rows for parseValuationRows. */
export function buildValuationGrid(pages: PdfWord[][]): unknown[][] | null {
  const clustered = pages.map((page) => clusterPdfRows(page))
  let columns: ColumnSlot[] | null = null
  let anchorPage = -1
  let anchorIdx = -1
  for (let pageIdx = 0; pageIdx < clustered.length; pageIdx += 1) {
    const found = clustered[pageIdx].findIndex(isAnchorRow)
    if (found >= 0) {
      columns = columnsFromAnchor(clustered[pageIdx], found)
      anchorPage = pageIdx
      anchorIdx = found
      if (columns) break
    }
  }
  if (!columns || anchorPage < 0) return null

  const preamble = clustered[anchorPage]
    .slice(0, anchorIdx)
    .filter((row) => !isGroupOnlyRow(row) && !isPageMark(row) && !isRulerRow(row))
    .map((row) => [row.map((word) => word.text).join(" ").replace(/\s+/g, " ").trim()])
    .filter((row) => row[0])

  const body: PdfWord[][] = []
  for (let pageIdx = 0; pageIdx < clustered.length; pageIdx += 1) {
    const start = pageIdx === anchorPage ? anchorIdx + 1 : 0
    for (const row of clustered[pageIdx].slice(start)) {
      if (isSkippableBody(row)) continue
      body.push(row)
    }
  }
  if (body.length === 0) return null

  const edges = learnRightEdges(body, columns)
  const spans = columnSpans(columns)
  const header: unknown[][] = [columns.map((column) => column.base)]
  if (columns.some((column) => column.sub)) header.push(columns.map((column) => column.sub))
  const data = body.map((row) => rowToCells(row, columns, edges, spans))
  return [...preamble, ...header, ...data]
}

/** Higher when 数量 × 行情 lines up with 市值 and the footer NAV is a fund-sized amount. */
export function scoreValuationAlignment(rows: unknown[][]): number {
  try {
    const analysis = parseValuationRows(rows, "valuation.pdf")
    let aligned = 0
    let misaligned = 0
    for (const row of analysis.portfolio_data) {
      const qty = Number(row.quantity || 0)
      const price = Number(row.price || row.current_price || 0)
      const marketValue = Math.abs(Number(row.market_value || 0))
      if (!(qty > 0 && price > 0 && marketValue > 0)) continue
      const expected = qty * price
      if (!(expected > 0)) continue
      const error = Math.abs(marketValue - expected) / expected
      if (error <= 0.03) aligned += 1
      else if (error >= 0.2) misaligned += 1
    }
    const detail = analysis.portfolio_data.filter((row) => row.include_in_detail).length
    return aligned * 5 - misaligned * 3
      + (analysis.summary.nav > 10_000 ? 8 : 0)
      + (analysis.summary.total_asset > 10_000 ? 4 : 0)
      + Math.min(detail, 40)
  } catch {
    return Number.NEGATIVE_INFINITY
  }
}

export async function readPositionedValuationRows(buffer: Buffer): Promise<unknown[][] | null> {
  const doc = await loadPdfjsDocument(buffer)
  try {
    const pages: PdfWord[][] = []
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber)
      const content = await page.getTextContent()
      const words: PdfWord[] = []
      for (const item of content.items) {
        if (!item || typeof item !== "object" || !("str" in item)) continue
        const text = String(item.str ?? "").trim()
        if (!text) continue
        const transform = item.transform
        const x0 = Number(transform?.[4] ?? 0)
        const width = Number(item.width ?? 0)
        const y = Number(transform?.[5] ?? 0)
        words.push({
          x0,
          x1: x0 + (width > 0 ? width : Math.max(4, text.length * 6)),
          y,
          text,
        })
      }
      pages.push(words)
    }
    return buildValuationGrid(pages)
  } finally {
    await doc.destroy?.()
  }
}
