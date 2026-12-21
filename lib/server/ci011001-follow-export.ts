import { existsSync, readFileSync } from "fs"
import path from "path"
import {
  CI011001_FOLLOW_CAPITAL,
  CI011001_FOLLOW_LABEL,
  FOLLOW_PRODUCTS,
  FOLLOW_SLEEVES,
  loadCi011001FollowBook,
  type FollowBook,
  type FollowSleeve,
} from "@/lib/server/ci011001-follow"
import {
  completedRebalanceDates,
  inferRefreshDates,
  positionEventLabel,
} from "@/lib/server/ci011001-export"
import { resolveRebuildOutputDir } from "@/lib/server/ci011001-rebuild"

const WIDE_SLEEVE_COLUMNS: Array<{ sleeve: FollowSleeve; label: string }> = [
  { sleeve: "CN_EQ", label: "中国权益" },
  { sleeve: "US_EQ", label: "美国权益" },
  { sleeve: "BOND", label: "中国债券" },
  { sleeve: "GOLD", label: "黄金" },
  { sleeve: "CU", label: "有色金属" },
  { sleeve: "OIL", label: "能源" },
]

type WideWeightRow = {
  date: string
  CASH: number
  CN_EQ: number
  US_EQ: number
  BOND: number
  GOLD: number
  CU: number
  OIL: number
}

function headerStyle() {
  return {
    font: { bold: true, color: { rgb: "FFFFFF" }, name: "Microsoft YaHei", sz: 10 },
    fill: { fgColor: { rgb: "1D4ED8" } },
    alignment: { horizontal: "center", vertical: "center", wrapText: true },
  }
}

function bodyStyle(kind: "text" | "date" | "num" | "num4" | "pct" | "int") {
  const style: Record<string, unknown> = {
    font: { name: "Microsoft YaHei", sz: 10 },
    alignment: { vertical: "center", horizontal: kind === "date" || kind === "text" ? "left" : "right" },
  }
  if (kind === "num") style.numFmt = "#,##0.00"
  if (kind === "num4") style.numFmt = "0.0000"
  if (kind === "pct") style.numFmt = "0.00%"
  if (kind === "int") style.numFmt = "#,##0"
  if (kind === "date") {
    style.numFmt = "yyyy-mm-dd"
    style.alignment = { vertical: "center", horizontal: "center" }
  }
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

function readDateColumn(filePath: string): string[] {
  if (!existsSync(filePath)) return []
  const dates: string[] = []
  for (const raw of readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).slice(1)) {
    const date = raw.split(",")[0]?.trim() ?? ""
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) dates.push(date)
  }
  return dates
}

function loadFollowEventDates(weightDates: string[]): { rebDates: Set<string>; refreshDates: Set<string> } {
  const outputDir = resolveRebuildOutputDir()
  const lastDate = weightDates[weightDates.length - 1]
  const rebDates = new Set(
    completedRebalanceDates(outputDir ? readDateColumn(path.join(outputDir, "weights_rebalance.csv")) : [], lastDate),
  )
  const refreshPath = outputDir ? path.join(outputDir, "weights_refresh.csv") : ""
  const refreshSource = refreshPath && existsSync(refreshPath)
    ? readDateColumn(refreshPath)
    : inferRefreshDates(weightDates, rebDates)
  return {
    rebDates,
    refreshDates: new Set(refreshSource.filter((date) => !rebDates.has(date))),
  }
}

/** One row per day, same columns as the index 每日仓位 sheet. Weights are the strategy's actual notionals. */
export function buildFollowWideWeightRows(book: FollowBook): WideWeightRow[] {
  const byDate = new Map<string, Partial<Record<FollowSleeve, number>>>()
  for (const row of book.positions) {
    const current = byDate.get(row.date) ?? {}
    current[row.sleeve] = row.weight
    byDate.set(row.date, current)
  }
  return book.nav.map((point) => {
    const weights = byDate.get(point.date) ?? {}
    const CN_EQ = weights.CN_EQ ?? 0
    const US_EQ = weights.US_EQ ?? 0
    const BOND = weights.BOND ?? 0
    const GOLD = weights.GOLD ?? 0
    const CU = weights.CU ?? 0
    const OIL = weights.OIL ?? 0
    return {
      date: point.date,
      // Same residual as the index sheet: cash is what remains after the equity and bond sleeves.
      CASH: 1 - CN_EQ - US_EQ - BOND,
      CN_EQ,
      US_EQ,
      BOND,
      GOLD,
      CU,
      OIL,
    }
  })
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

export async function buildCi011001FollowWorkbook(book: FollowBook): Promise<Buffer> {
  if (!book.nav.length) throw new Error("实盘跟踪策略净值为空")
  const XLSX = await loadXlsx()
  const wb = XLSX.utils.book_new()
  const first = book.nav[0]!
  const last = book.nav[book.nav.length - 1]!
  const latest = book.positions.filter((row) => row.date === last.date && row.qty > 0)

  const noteRows: Array<Array<string | number>> = [
    ["项目", "内容"],
    ["策略", CI011001_FOLLOW_LABEL],
    ["跟踪对象", "全天候指数 CI011001.WI 重建序列"],
    ["起点", `${first.date}  账户权益 ${first.equity.toFixed(2)}`],
    ["终点", `${last.date}  账户权益 ${last.equity.toFixed(2)}`],
    ["初始资金", CI011001_FOLLOW_CAPITAL],
    ["交易日数", book.nav.length],
    ["品种", FOLLOW_SLEEVES.map((sleeve) => FOLLOW_PRODUCTS[sleeve].label).join("、")],
    ["中国权益", "沪深300股指期货 IF，持有当日持仓量最大且有收盘价的合约"],
    ["美国权益", "标普500ETF 513500，按 100 份一手取整"],
    ["中国债券", "10年国债期货 T，持有当日持仓量最大且有收盘价的合约"],
    ["黄金 / 铜 / 原油", "沪金 AU、沪铜 CU、原油 SC，持有当日持仓量最大且有收盘价的合约"],
    ["仓位来源", "使用重建指数上一交易日收盘后的目标权重，在下一交易日按可交易合约换算成手数或份额"],
    ["收益口径", "期货和 ETF 都按收盘价盯市。现金收益按重建指数的现金权重计息，现金权重为负时计融资成本。"],
    ["调仓", "目标手数因权重或价格变化而改变时调整；主力合约切换时移仓。开仓费用计入当日权益。"],
    ["每日仓位", "按品种列出当日合约、手数、名义本金、实际权重和目标权重。"],
    ["每日仓位权重", "与指数文件「每日仓位」相同的列。权重取策略当日实际名义本金 / 账户权益。现金 = 1 − 中国权益 − 美国权益 − 中国债券。"],
    ["是否调仓日", "「是」表示当月最后一个交易日的完整调仓。当月尚未结束时，最后一个已有交易日不算调仓日。"],
    ["月中回补", "月末完整调仓之外，每 10 个交易日做一次回补。把近期走强、之前被清掉的资产补回战略仓位。策略实际仓位因此变化时，「每日仓位权重」记为月中回补。"],
    ["对照曲线", "页面对照图把重建指数和策略净值都重定到起点 100"],
    ["最新持仓", latest.map((row) => `${row.label} ${row.contract} ${row.qty}`).join("；") || "空仓"],
  ]

  const navRows: Array<Array<string | number | null>> = [[
    "日期",
    "账户权益",
    "单位净值",
    "当日盈亏",
    "策略起点100",
    "重建指数点位",
    "重建指数起点100",
  ]]
  for (const row of book.nav) {
    navRows.push([
      row.date,
      row.equity,
      row.nav,
      row.dailyPnl,
      row.strategyRebase,
      row.index,
      row.indexRebase,
    ])
  }

  const posRows: Array<Array<string | number>> = [[
    "日期",
    "品种",
    "产品代码",
    "合约或基金",
    "数量",
    "价格",
    "乘数",
    "名义本金",
    "实际权重",
    "目标权重",
  ]]
  for (const row of book.positions) {
    posRows.push([
      row.date,
      row.label,
      row.product,
      row.contract,
      row.qty,
      row.price,
      row.multiplier,
      row.notional,
      row.weight,
      row.targetWeight,
    ])
  }

  const tradeRows: Array<Array<string | number>> = [[
    "日期",
    "品种",
    "产品代码",
    "合约或基金",
    "方向",
    "数量",
    "价格",
    "费用",
  ]]
  for (const row of book.trades) {
    tradeRows.push([
      row.date,
      row.label,
      row.product,
      row.contract,
      row.side,
      row.qty,
      row.price,
      row.fee,
    ])
  }

  const wsNote = XLSX.utils.aoa_to_sheet(noteRows)
  applySheet(XLSX, wsNote, ["text", "text"], [18, 110])
  XLSX.utils.book_append_sheet(wb, wsNote, "说明")

  const wsNav = XLSX.utils.aoa_to_sheet(navRows)
  applySheet(XLSX, wsNav, ["date", "num", "num4", "num", "num", "num", "num"], [14, 16, 12, 14, 14, 14, 16])
  XLSX.utils.book_append_sheet(wb, wsNav, "每日净值")

  const wsPos = XLSX.utils.aoa_to_sheet(posRows)
  applySheet(XLSX, wsPos, ["date", "text", "text", "text", "int", "num", "int", "num", "pct", "pct"], [14, 18, 12, 16, 10, 12, 10, 16, 12, 12])
  XLSX.utils.book_append_sheet(wb, wsPos, "每日仓位")

  const wideRows = buildFollowWideWeightRows(book)
  const { rebDates, refreshDates } = loadFollowEventDates(wideRows.map((row) => row.date))
  const wideSheet: Array<Array<string | number>> = [[
    "日期",
    "现金",
    ...WIDE_SLEEVE_COLUMNS.map((col) => col.label),
    "风险资产合计",
    "是否调仓日",
  ]]
  let prevWide: WideWeightRow | undefined
  for (const row of wideRows) {
    const risk = row.CN_EQ + row.US_EQ + row.BOND + row.GOLD + row.CU + row.OIL
    wideSheet.push([
      row.date,
      row.CASH,
      row.CN_EQ,
      row.US_EQ,
      row.BOND,
      row.GOLD,
      row.CU,
      row.OIL,
      risk,
      positionEventLabel(row.date, rebDates, refreshDates, prevWide, row),
    ])
    prevWide = row
  }
  const wsWide = XLSX.utils.aoa_to_sheet(wideSheet)
  applySheet(XLSX, wsWide, ["date", "pct", "pct", "pct", "pct", "pct", "pct", "pct", "pct", "text"], [14, 12, 12, 12, 12, 12, 12, 12, 14, 12])
  XLSX.utils.book_append_sheet(wb, wsWide, "每日仓位权重")

  const wsTrade = XLSX.utils.aoa_to_sheet(tradeRows)
  applySheet(XLSX, wsTrade, ["date", "text", "text", "text", "text", "int", "num", "num"], [14, 18, 12, 16, 10, 10, 12, 12])
  XLSX.utils.book_append_sheet(wb, wsTrade, "成交")

  return XLSX.write(wb, { bookType: "xlsx", type: "buffer", cellStyles: true })
}

export async function buildCi011001FollowExportFile(): Promise<{ buffer: Buffer; filename: string; endDate: string }> {
  const book = await loadCi011001FollowBook()
  const buffer = await buildCi011001FollowWorkbook(book)
  return {
    buffer,
    filename: `全天候指数_实盘跟踪策略_品种仓位净值_${book.end}.xlsx`,
    endDate: book.end,
  }
}
