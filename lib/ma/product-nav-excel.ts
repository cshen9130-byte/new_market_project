/**
 * 产品总览净值 Excel，口径与页面净值明细、上次导出的工作簿相同。
 */

export type ProductNavExcelPoint = {
  date: string
  navNorm: number
  dailyReturn: number
  cumCapital: number
  pnl: number
  cumPnl?: number
  netFlow: number
}

export type ProductNavExcelMeta = {
  productName: string
  accountLabel: string
  accountNo: string
  includeEquity: boolean
  exportedAt?: string
}

export type ProductNavExcelStats = {
  from: string
  to: string
  tradingDays: number
  latestEquity: number
  latestNav: number
  totalReturn: number
  annReturn: number | null
  maxDrawdown: number
  cumPnl: number
}

const DETAIL_HEADERS_ACCOUNT = [
  "日期",
  "客户权益",
  "单位净值",
  "累计净值",
  "复权净值",
  "涨跌幅",
  "当日盈亏",
  "累计盈亏",
  "出入金",
] as const

const DETAIL_HEADERS_MOM = [
  "日期",
  "单位净值",
  "累计净值",
  "复权净值",
  "涨跌幅",
  "当日盈亏",
  "累计盈亏",
  "出入金",
] as const

export function productNavExcelStats(points: ProductNavExcelPoint[]): ProductNavExcelStats | null {
  if (points.length === 0) return null
  const last = points[points.length - 1]!
  let peak = 1
  let maxDrawdown = 0
  for (const point of points) {
    if (point.navNorm > peak) peak = point.navNorm
    const dd = peak > 0 ? (peak - point.navNorm) / peak : 0
    if (dd > maxDrawdown) maxDrawdown = dd
  }
  const years = points.length / 252
  return {
    from: points[0]!.date,
    to: last.date,
    tradingDays: points.length,
    latestEquity: last.cumCapital,
    latestNav: last.navNorm,
    totalReturn: last.navNorm - 1,
    annReturn: points.length >= 2 ? last.navNorm ** (1 / years) - 1 : null,
    maxDrawdown,
    cumPnl: last.cumPnl ?? 0,
  }
}

export function productNavExcelFilename(meta: ProductNavExcelMeta, stats: ProductNavExcelStats): string {
  const product = sanitizeFilename(meta.productName) || "产品"
  const account = sanitizeFilename(meta.accountLabel || meta.accountNo)
  const stem = account ? `${product}_${account}_净值` : `${product}_净值`
  return `${stem}_${stats.from.replace(/-/g, "")}-${stats.to.replace(/-/g, "")}.xlsx`
}

export function buildProductNavExcelSheets(
  points: ProductNavExcelPoint[],
  meta: ProductNavExcelMeta,
): { overview: Array<Array<string | number>>; detail: Array<Array<string | number>> } {
  const stats = productNavExcelStats(points)
  if (!stats) throw new Error("暂无净值数据")

  const overview: Array<Array<string | number>> = [
    ["项目", "内容"],
    ["产品名称", meta.productName || "—"],
    ["账户", meta.accountLabel || "—"],
    ["资金账号", meta.accountNo || "—"],
    ["报告周期", `${stats.from} ~ ${stats.to}`],
    ["交易日数", stats.tradingDays],
    ["当前规模（元）", stats.latestEquity],
    ["当前规模（万）", Number((stats.latestEquity / 10000).toFixed(2))],
    ["最新净值", Number(stats.latestNav.toFixed(4))],
    ["累计收益", stats.totalReturn],
    ["年化收益", stats.annReturn ?? ""],
    ["最大回撤", -stats.maxDrawdown],
    ["累计盈亏（元）", stats.cumPnl],
    [
      "口径",
      "与产品总览净值曲线、净值明细同一口径；单位净值/累计净值/复权净值均为区间起点归一后的复权净值",
    ],
    ["导出时间", meta.exportedAt || ""],
  ]

  const headers = meta.includeEquity ? [...DETAIL_HEADERS_ACCOUNT] : [...DETAIL_HEADERS_MOM]
  const detail: Array<Array<string | number>> = [headers]
  for (const point of points) {
    const nav = point.navNorm
    const row: Array<string | number> = [point.date]
    if (meta.includeEquity) row.push(point.cumCapital)
    row.push(nav, nav, nav, point.dailyReturn, point.pnl, point.cumPnl ?? 0, point.netFlow)
    detail.push(row)
  }
  return { overview, detail }
}

export async function downloadProductNavExcel(
  points: ProductNavExcelPoint[],
  meta: ProductNavExcelMeta,
): Promise<string> {
  const stats = productNavExcelStats(points)
  if (!stats) throw new Error("暂无净值数据")
  const sheets = buildProductNavExcelSheets(points, {
    ...meta,
    exportedAt: meta.exportedAt || formatExportTime(new Date()),
  })
  const filename = productNavExcelFilename(meta, stats)

  const xlsxMod = (await import("xlsx-js-style")) as typeof import("xlsx") & {
    default?: typeof import("xlsx")
  }
  const XLSX = xlsxMod.utils ? xlsxMod : xlsxMod.default
  if (!XLSX?.utils) throw new Error("无法加载 Excel 导出模块")

  const wb = XLSX.utils.book_new()
  const overviewSheet = XLSX.utils.aoa_to_sheet(sheets.overview)
  const detailSheet = XLSX.utils.aoa_to_sheet(sheets.detail)
  styleOverviewSheet(XLSX, overviewSheet, sheets.overview.length)
  styleDetailSheet(XLSX, detailSheet, sheets.detail.length, meta.includeEquity)
  XLSX.utils.book_append_sheet(wb, overviewSheet, "概览")
  XLSX.utils.book_append_sheet(wb, detailSheet, "净值明细")
  XLSX.writeFile(wb, filename, { cellStyles: true })
  return filename
}

function sanitizeFilename(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, "").trim()
}

function formatExportTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

type XlsxModule = typeof import("xlsx")
type StyledCell = {
  t?: string
  v?: unknown
  z?: string
  s?: Record<string, unknown>
}

function styleOverviewSheet(XLSX: XlsxModule, sheet: import("xlsx").WorkSheet, rowCount: number) {
  const headerFill = { patternType: "solid", fgColor: { rgb: "1F4E79" } }
  const labelFill = { patternType: "solid", fgColor: { rgb: "EEF3F8" } }
  const border = thinBorder()
  for (let r = 0; r < rowCount; r++) {
    for (let c = 0; c < 2; c++) {
      const addr = XLSX.utils.encode_cell({ r, c })
      const cell = ensureCell(sheet, addr)
      cell.s = {
        font: r === 0
          ? { name: "Microsoft YaHei", bold: true, color: { rgb: "FFFFFF" }, sz: 10 }
          : { name: "Microsoft YaHei", sz: 10, color: { rgb: c === 0 ? "666666" : "000000" } },
        fill: r === 0 ? headerFill : c === 0 ? labelFill : undefined,
        alignment: { vertical: "center", wrapText: c === 1 },
        border,
      }
    }
  }
  setNumberFormat(sheet, "B7", "#,##0")
  setNumberFormat(sheet, "B8", "0.00")
  setNumberFormat(sheet, "B9", "0.0000")
  setNumberFormat(sheet, "B10", "+0.000%;-0.000%;0.000%")
  setNumberFormat(sheet, "B11", "+0.000%;-0.000%;0.000%")
  setNumberFormat(sheet, "B12", "+0.00%;-0.00%;0.00%")
  setNumberFormat(sheet, "B13", "#,##0")
  sheet["!cols"] = [{ wch: 18 }, { wch: 78 }]
}

function styleDetailSheet(
  XLSX: XlsxModule,
  sheet: import("xlsx").WorkSheet,
  rowCount: number,
  includeEquity: boolean,
) {
  const colCount = includeEquity ? 9 : 8
  const headerFill = { patternType: "solid", fgColor: { rgb: "1F4E79" } }
  const altFill = { patternType: "solid", fgColor: { rgb: "F5F8FB" } }
  const border = thinBorder()
  const navCols = includeEquity ? [2, 3, 4] : [1, 2, 3]
  const pctCol = includeEquity ? 5 : 4
  const moneyCols = includeEquity ? [1, 6, 7, 8] : [5, 6, 7]

  for (let r = 0; r < rowCount; r++) {
    for (let c = 0; c < colCount; c++) {
      const addr = XLSX.utils.encode_cell({ r, c })
      const cell = ensureCell(sheet, addr)
      const isHeader = r === 0
      cell.s = {
        font: {
          name: "Microsoft YaHei",
          sz: 10,
          bold: isHeader,
          color: { rgb: isHeader ? "FFFFFF" : "000000" },
        },
        fill: isHeader ? headerFill : r % 2 === 0 ? altFill : undefined,
        alignment: { horizontal: c === 0 || isHeader ? "center" : "right", vertical: "center" },
        border,
      }
      if (!isHeader && navCols.includes(c)) cell.z = "0.0000"
      if (!isHeader && c === pctCol) {
        cell.z = "+0.000%;-0.000%;0.000%"
        const value = typeof cell.v === "number" ? cell.v : 0
        if (value > 0) cell.s = { ...cell.s, font: { ...(cell.s.font as object), color: { rgb: "C00000" } } }
        if (value < 0) cell.s = { ...cell.s, font: { ...(cell.s.font as object), color: { rgb: "008000" } } }
      }
      if (!isHeader && moneyCols.includes(c)) cell.z = "#,##0"
    }
  }

  sheet["!cols"] = includeEquity
    ? [{ wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }]
    : [{ wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }]
  sheet["!autofilter"] = { ref: `A1:${XLSX.utils.encode_col(colCount - 1)}${rowCount}` }
  sheet["!freeze"] = { xSplit: 0, ySplit: 1 }
}

function thinBorder() {
  const edge = { style: "thin", color: { rgb: "D9D9D9" } }
  return { top: edge, bottom: edge, left: edge, right: edge }
}

function ensureCell(sheet: import("xlsx").WorkSheet, addr: string): StyledCell {
  if (!sheet[addr]) sheet[addr] = { t: "s", v: "" }
  return sheet[addr] as StyledCell
}

function setNumberFormat(sheet: import("xlsx").WorkSheet, addr: string, format: string) {
  const cell = sheet[addr] as StyledCell | undefined
  if (cell && typeof cell.v === "number") cell.z = format
}
