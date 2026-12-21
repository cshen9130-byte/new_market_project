import { existsSync, readFileSync } from "fs"
import path from "path"
import { isChinaTradingDay, shanghaiTodayIsoDate } from "@/lib/server/china-trading-calendar"
import {
  loadCi011001RebuildPrices,
  readRebuildModelName,
  resolveRebuildOutputDir,
  type Ci011001Point,
} from "@/lib/server/ci011001-rebuild"

const ASSET_KEYS = ["CASH", "CN_EQ", "US_EQ", "BOND", "GOLD", "CU", "OIL"] as const
const ASSET_LABELS: Record<(typeof ASSET_KEYS)[number], string> = {
  CASH: "现金",
  CN_EQ: "中国权益",
  US_EQ: "美国权益",
  BOND: "中国债券",
  GOLD: "黄金",
  CU: "有色金属",
  OIL: "能源",
}

type CsvTable = { header: string[]; rows: Record<string, string>[] }

type WeightRow = {
  date: string
  CASH: number
  CN_EQ: number
  US_EQ: number
  BOND: number
  GOLD: number
  CU: number
  OIL: number
}

type RebalanceRow = {
  date: string
  leverage: number | null
  predVol: number | null
  cash: number | null
  nAssets: number | null
  raw: Record<(typeof ASSET_KEYS)[number], number | null>
}

export type Ci011001ExportPayload = {
  model: string | null
  nav: Ci011001Point[]
  equity: Map<string, number>
  official: Map<string, number>
  weights: WeightRow[]
  rebalances: RebalanceRow[]
  refreshes: string[]
}

const REFRESH_EVERY_N = 10
const BOOK_CHANGE_EPS = 1e-8

function num(value: string | undefined): number | null {
  if (value == null || value === "") return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function parseCsv(text: string): CsvTable {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim())
  if (!lines.length) return { header: [], rows: [] }
  const header = lines[0]!.split(",").map((key) => key.trim())
  const rows: Record<string, string>[] = []
  for (const line of lines.slice(1)) {
    const parts = line.split(",")
    const row: Record<string, string> = {}
    header.forEach((key, i) => {
      row[key || "date"] = (parts[i] ?? "").trim()
    })
    if (!row.date && parts[0]) row.date = parts[0].trim()
    rows.push(row)
  }
  return { header, rows }
}

function readCsvFile(filePath: string): CsvTable {
  return parseCsv(readFileSync(filePath, "utf8"))
}

function seriesMap(table: CsvTable, valueKey: string): Map<string, number> {
  const out = new Map<string, number>()
  for (const row of table.rows) {
    const date = row.date || row["交易日期"] || ""
    const value = num(row[valueKey])
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && value != null) out.set(date, value)
  }
  return out
}

function parseWeights(table: CsvTable): WeightRow[] {
  const rows: WeightRow[] = []
  for (const row of table.rows) {
    const date = row.date || ""
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    rows.push({
      date,
      CASH: num(row.CASH) ?? 0,
      CN_EQ: num(row.CN_EQ) ?? 0,
      US_EQ: num(row.US_EQ) ?? 0,
      BOND: num(row.BOND) ?? 0,
      GOLD: num(row.GOLD) ?? 0,
      CU: num(row.CU) ?? 0,
      OIL: num(row.OIL) ?? 0,
    })
  }
  return rows
}

function parseRefreshDates(table: CsvTable): string[] {
  const dates: string[] = []
  for (const row of table.rows) {
    const date = row.date || ""
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) dates.push(date)
  }
  return dates
}

function parseRebalances(table: CsvTable): RebalanceRow[] {
  const rows: RebalanceRow[] = []
  for (const row of table.rows) {
    const date = row.date || ""
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    rows.push({
      date,
      leverage: num(row.leverage),
      predVol: num(row.pred_vol),
      cash: num(row.cash),
      nAssets: num(row.n_assets),
      raw: {
        CASH: num(row.cash),
        CN_EQ: num(row.raw_CN_EQ),
        US_EQ: num(row.raw_US_EQ),
        BOND: num(row.raw_BOND),
        GOLD: num(row.raw_GOLD),
        CU: num(row.raw_CU),
        OIL: num(row.raw_OIL),
      },
    })
  }
  return rows
}

export function loadCi011001ExportPayload(outputDir: string, nav: Ci011001Point[], model: string | null): Ci011001ExportPayload {
  const weightsPath = path.join(outputDir, "weights_daily.csv")
  const rebalancePath = path.join(outputDir, "weights_rebalance.csv")
  if (!existsSync(weightsPath) || !existsSync(rebalancePath)) {
    throw new Error("重建仓位或调仓文件不存在")
  }
  const refreshPath = path.join(outputDir, "weights_refresh.csv")
  const equityPath = path.join(outputDir, "rebuild_equity.csv")
  const officialPath = path.join(outputDir, "official_index.csv")
  return {
    model,
    nav,
    equity: existsSync(equityPath) ? seriesMap(readCsvFile(equityPath), "rebuild") : new Map(),
    official: existsSync(officialPath) ? seriesMap(readCsvFile(officialPath), "CI011001") : new Map(),
    weights: parseWeights(readCsvFile(weightsPath)),
    rebalances: parseRebalances(readCsvFile(rebalancePath)),
    refreshes: existsSync(refreshPath) ? parseRefreshDates(readCsvFile(refreshPath)) : [],
  }
}

function addUtcDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number)
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10)
}

/** True when a later A-share session still remains in the same calendar month. */
export function monthStillOpenAfter(isoDate: string): boolean {
  const day = isoDate.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const [y, m] = day.split("-").map(Number)
  const lastCalendarDay = new Date(Date.UTC(y!, m!, 0)).getUTCDate()
  for (let cursor = addUtcDays(day, 1); cursor.slice(0, 7) === day.slice(0, 7); cursor = addUtcDays(cursor, 1)) {
    if (Number(cursor.slice(8, 10)) > lastCalendarDay) break
    if (isChinaTradingDay(cursor)) return true
  }
  return false
}

export function completedRebalanceDates(rebalanceDates: string[], lastWeightDate: string | undefined): string[] {
  if (!rebalanceDates.length) return []
  const lastReb = rebalanceDates[rebalanceDates.length - 1]
  if (lastWeightDate && lastReb === lastWeightDate && monthStillOpenAfter(lastReb)) {
    return rebalanceDates.slice(0, -1)
  }
  return rebalanceDates
}

export function inferRefreshDates(weightDates: string[], rebalanceDates: Iterable<string>, everyN = REFRESH_EVERY_N): string[] {
  const reb = new Set(rebalanceDates)
  const out: string[] = []
  let since = 0
  for (const date of weightDates) {
    if (reb.has(date)) {
      since = 0
      continue
    }
    since += 1
    if (since >= everyN) {
      out.push(date)
      since = 0
    }
  }
  return out
}

function closeBookChanged(prev: WeightRow | undefined, cur: WeightRow): boolean {
  if (!prev) return true
  return ASSET_KEYS.some((key) => Math.abs((prev[key] ?? 0) - (cur[key] ?? 0)) > BOOK_CHANGE_EPS)
}

export function positionEventLabel(
  date: string,
  rebDates: Set<string>,
  refreshDates: Set<string>,
  prev: WeightRow | undefined,
  cur: WeightRow,
): string {
  if (rebDates.has(date)) return "是"
  if (refreshDates.has(date) && closeBookChanged(prev, cur)) return "月中回补"
  return ""
}

function headerStyle() {
  return {
    font: { bold: true, color: { rgb: "FFFFFF" }, name: "Microsoft YaHei", sz: 10 },
    fill: { fgColor: { rgb: "9F2D2D" } },
    alignment: { horizontal: "center", vertical: "center", wrapText: true },
  }
}

function bodyStyle(kind: "text" | "date" | "num" | "num4" | "pct" | "int") {
  const style: Record<string, unknown> = {
    font: { name: "Microsoft YaHei", sz: 10 },
    alignment: { vertical: "center", horizontal: kind === "date" ? "center" : "right" },
  }
  if (kind === "num") style.numFmt = "#,##0.00"
  if (kind === "num4") style.numFmt = "0.0000"
  if (kind === "pct") style.numFmt = "0.00%"
  if (kind === "int") style.numFmt = "0"
  if (kind === "date") style.numFmt = "yyyy-mm-dd"
  if (kind === "text") style.alignment = { vertical: "center", horizontal: "left" }
  return style
}

function applySheet(
  XLSX: typeof import("xlsx"),
  ws: import("xlsx").WorkSheet,
  kinds: Array<"text" | "date" | "num" | "num4" | "pct" | "int">,
  widths: number[],
) {
  const ref = ws["!ref"]
  if (!ref) return
  const range = XLSX.utils.decode_range(ref)
  for (let c = range.s.c; c <= range.e.c; c++) {
    const addr = XLSX.utils.encode_cell({ r: 0, c })
    if (ws[addr]) ws[addr].s = headerStyle()
  }
  for (let r = 1; r <= range.e.r; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c })
      const cell = ws[addr]
      if (!cell) continue
      const kind = kinds[c] ?? "text"
      cell.s = bodyStyle(kind)
      if (kind === "date" && typeof cell.v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cell.v)) {
        const [y, m, d] = cell.v.split("-").map(Number)
        cell.v = new Date(Date.UTC(y!, m! - 1, d!))
        cell.t = "d"
        cell.z = "yyyy-mm-dd"
      }
    }
  }
  ws["!cols"] = widths.map((wch) => ({ wch }))
  ws["!autofilter"] = { ref }
}

async function loadXlsx() {
  const xlsxMod = (await import("xlsx-js-style")) as {
    default?: typeof import("xlsx")
    utils?: typeof import("xlsx")["utils"]
    write?: (wb: unknown, opts: { bookType: string; type: string; cellStyles?: boolean }) => Buffer
  }
  return (xlsxMod.utils ? xlsxMod : xlsxMod.default) as typeof import("xlsx") & {
    write: (wb: unknown, opts: { bookType: string; type: string; cellStyles?: boolean }) => Buffer
  }
}

export async function buildCi011001ExportWorkbook(payload: Ci011001ExportPayload): Promise<Buffer> {
  if (!payload.nav.length) throw new Error("重建指数序列为空")
  if (!payload.weights.length) throw new Error("每日仓位为空")
  if (!payload.rebalances.length) throw new Error("调仓记录为空")

  const XLSX = await loadXlsx()
  const wb = XLSX.utils.book_new()
  const first = payload.nav[0]!
  const last = payload.nav[payload.nav.length - 1]!
  const lastWeight = payload.weights[payload.weights.length - 1]!
  const completedRebDates = completedRebalanceDates(
    payload.rebalances.map((row) => row.date),
    lastWeight.date,
  )
  const rebDates = new Set(completedRebDates)
  const refreshSource = payload.refreshes.length
    ? payload.refreshes
    : inferRefreshDates(
        payload.weights.map((row) => row.date),
        rebDates,
      )
  const refreshDates = new Set(refreshSource.filter((date) => !rebDates.has(date)))
  const weightByDate = new Map(payload.weights.map((row) => [row.date, row]))
  const completedRebalances = payload.rebalances.filter((row) => rebDates.has(row.date))

  const noteRows: Array<Array<string | number>> = [
    ["项目", "内容"],
    ["指数", "全天候指数 CI011001.WI 重建序列"],
    ["模型", payload.model || ""],
    ["页面曲线", "每日净值表里的指数点位，与网站图表同一条线"],
    ["起点", `${first.date}  ${first.value.toFixed(2)}`],
    ["终点", `${last.date}  ${last.value.toFixed(2)}`],
    ["交易日数", payload.nav.length],
    ["每日仓位行数", payload.weights.length],
    ["调仓次数", completedRebalances.length],
    ["是否调仓日", "「是」表示当月最后一个交易日的完整调仓。当月尚未结束时，最后一个已有交易日不算调仓日。"],
    ["月中回补", "月末完整调仓之外，每 10 个交易日做一次回补。收盘仓位因此变化时，「每日仓位」记为月中回补。"],
    ["资产", "现金、中国权益、美国权益、中国债券、黄金、有色金属、能源"],
    ["每日仓位口径", "当日收盘后的实际持仓权重。风险资产权重合计可以大于 1，现金可以为负，表示使用了杠杆。"],
    ["收益对应关系", "当日收益由上一交易日收盘仓位产生。调仓发生在当日收益结算之后，所以调仓日当天的收益仍按调仓前仓位计算。"],
    ["调仓表口径", "战略权重是当次风险平价原始配置；收盘仓位是叠加风控之后的实际持仓。"],
    ["最新收盘仓位", `${lastWeight.date}  现金 ${(lastWeight.CASH * 100).toFixed(2)}%  中国权益 ${(lastWeight.CN_EQ * 100).toFixed(2)}%`],
  ]

  const navRows: Array<Array<string | number | null>> = [["日期", "指数点位", "日涨跌", "日收益率", "累计净值", "官方CI011001"]]
  let prev: number | null = null
  for (const point of payload.nav) {
    const dailyChg = prev != null ? point.value - prev : null
    const dailyRet = prev != null && prev > 0 ? point.value / prev - 1 : null
    navRows.push([
      point.date,
      point.value,
      dailyChg,
      dailyRet,
      payload.equity.get(point.date) ?? null,
      payload.official.get(point.date) ?? null,
    ])
    prev = point.value
  }

  const posRows: Array<Array<string | number>> = [[
    "日期",
    ...ASSET_KEYS.map((key) => ASSET_LABELS[key]),
    "风险资产合计",
    "是否调仓日",
  ]]
  let prevWeight: WeightRow | undefined
  for (const row of payload.weights) {
    const risk = row.CN_EQ + row.US_EQ + row.BOND + row.GOLD + row.CU + row.OIL
    posRows.push([
      row.date,
      row.CASH,
      row.CN_EQ,
      row.US_EQ,
      row.BOND,
      row.GOLD,
      row.CU,
      row.OIL,
      risk,
      positionEventLabel(row.date, rebDates, refreshDates, prevWeight, row),
    ])
    prevWeight = row
  }

  const rebRows: Array<Array<string | number | null>> = [[
    "调仓日",
    "杠杆",
    "预测波动",
    "现金",
    "资产数",
    "战略_中国权益",
    "战略_美国权益",
    "战略_中国债券",
    "战略_黄金",
    "战略_有色金属",
    "战略_能源",
    "收盘_现金",
    "收盘_中国权益",
    "收盘_美国权益",
    "收盘_中国债券",
    "收盘_黄金",
    "收盘_有色金属",
    "收盘_能源",
  ]]
  for (const row of completedRebalances) {
    const live = weightByDate.get(row.date)
    rebRows.push([
      row.date,
      row.leverage,
      row.predVol,
      row.cash,
      row.nAssets,
      row.raw.CN_EQ,
      row.raw.US_EQ,
      row.raw.BOND,
      row.raw.GOLD,
      row.raw.CU,
      row.raw.OIL,
      live?.CASH ?? null,
      live?.CN_EQ ?? null,
      live?.US_EQ ?? null,
      live?.BOND ?? null,
      live?.GOLD ?? null,
      live?.CU ?? null,
      live?.OIL ?? null,
    ])
  }

  const wsNote = XLSX.utils.aoa_to_sheet(noteRows)
  applySheet(XLSX, wsNote, ["text", "text"], [18, 110])
  XLSX.utils.book_append_sheet(wb, wsNote, "说明")

  const wsNav = XLSX.utils.aoa_to_sheet(navRows)
  applySheet(XLSX, wsNav, ["date", "num", "num", "pct", "num4", "num"], [14, 14, 12, 12, 12, 14])
  XLSX.utils.book_append_sheet(wb, wsNav, "每日净值")

  const wsPos = XLSX.utils.aoa_to_sheet(posRows)
  applySheet(XLSX, wsPos, ["date", "pct", "pct", "pct", "pct", "pct", "pct", "pct", "pct", "text"], [14, 12, 12, 12, 12, 12, 12, 12, 14, 12])
  XLSX.utils.book_append_sheet(wb, wsPos, "每日仓位")

  const wsReb = XLSX.utils.aoa_to_sheet(rebRows)
  applySheet(
    XLSX,
    wsReb,
    ["date", "num4", "pct", "pct", "int", "pct", "pct", "pct", "pct", "pct", "pct", "pct", "pct", "pct", "pct", "pct", "pct", "pct"],
    [14, 10, 12, 12, 10, 14, 14, 14, 12, 14, 12, 12, 14, 14, 14, 12, 14, 12],
  )
  XLSX.utils.book_append_sheet(wb, wsReb, "调仓")

  return XLSX.write(wb, { bookType: "xlsx", type: "buffer", cellStyles: true })
}

export async function buildCi011001ExportFile(): Promise<{ buffer: Buffer; filename: string; endDate: string }> {
  const outputDir = resolveRebuildOutputDir()
  if (!outputDir) throw new Error("找不到全天候指数重建输出目录")
  const nav = await loadCi011001RebuildPrices("2009-01-01", shanghaiTodayIsoDate())
  if (!nav.length) throw new Error("重建指数序列为空")
  const payload = loadCi011001ExportPayload(outputDir, nav, readRebuildModelName())
  const buffer = await buildCi011001ExportWorkbook(payload)
  const endDate = nav[nav.length - 1]!.date
  return {
    buffer,
    filename: `全天候指数_CI011001_每日仓位调仓与净值_${endDate}.xlsx`,
    endDate,
  }
}
