/**
 * Huatai masks 六妙星九紫一号 stock lines as ***.
 * The 2026-11-30 book was matched to that day's limit-up closes.
 * Names stay on the holding row so the 估值表 page can show them, and so a
 * later re-parse does not collapse every masked line into one row.
 *
 * Symbol is left unset. A 6-digit symbol is classified as a direct stock and
 * dropped from the fund-holding list that renders Top50 股票持仓.
 */

export type InferredStockHolding = {
  tsCode: string
  name: string
  confidence: number
  note: string
}

const SBPC20_20261130_BY_QTY: Readonly<Record<number, InferredStockHolding>> = {
  3548100: { tsCode: "600467.SH", name: "好当家", confidence: 0.75, note: "同价封板还有长园集团 600525.SH；按换手和成交量取好当家" },
  1983400: { tsCode: "600797.SH", name: "浙大网新", confidence: 0.93, note: "同价还有未涨停的梅花生物" },
  378300: { tsCode: "603040.SH", name: "新坐标", confidence: 0.98, note: "当日唯一收在 39.20 的沪市主板，二板" },
  714400: { tsCode: "603496.SH", name: "恒为科技", confidence: 0.98, note: "当日唯一收在 20.76 的沪市主板，二板" },
  520900: { tsCode: "603626.SH", name: "科森科技", confidence: 0.98, note: "当日唯一收在 28.47 的沪市主板，二板" },
  370300: { tsCode: "605168.SH", name: "三人行", confidence: 0.98, note: "当日唯一收在 40.05 的沪市主板，二板" },
  732700: { tsCode: "000062.SZ", name: "深圳华强", confidence: 0.93, note: "同价还有未涨停的伊戈尔、洽洽食品" },
  744100: { tsCode: "002119.SZ", name: "康强电子", confidence: 0.98, note: "当日唯一收在 19.93 的深市主板，二板" },
  127400: { tsCode: "002281.SZ", name: "光迅科技", confidence: 0.98, note: "收盘唯一；成本 88.49 是更早的持仓，当日最低价 93.00" },
  775600: { tsCode: "002368.SZ", name: "太极股份", confidence: 0.93, note: "同价还有未涨停的漫步者" },
  317300: { tsCode: "002947.SZ", name: "恒铭达", confidence: 0.98, note: "当日唯一收在 46.73 的深市主板，二板" },
  507500: { tsCode: "300115.SZ", name: "长盈精密", confidence: 0.98, note: "当日唯一收在 29.22 的创业板，首板" },
  350000: { tsCode: "300285.SZ", name: "国瓷材料", confidence: 0.98, note: "收盘唯一；当天未封板" },
  356200: { tsCode: "300339.SZ", name: "润和软件", confidence: 0.98, note: "当日唯一收在 41.63 的创业板，二板" },
  123000: { tsCode: "300567.SZ", name: "精测电子", confidence: 0.98, note: "当日唯一收在 120.53 的创业板，二板" },
  406600: { tsCode: "300652.SZ", name: "雷迪克", confidence: 0.98, note: "当日唯一收在 36.47 的创业板，首板" },
  134900: { tsCode: "300843.SZ", name: "胜蓝股份", confidence: 0.98, note: "当日唯一收在 109.87 的创业板，二板" },
  319700: { tsCode: "301316.SZ", name: "慧博云通", confidence: 0.98, note: "当日唯一收在 46.38 的创业板，二板" },
  48950: { tsCode: "301516.SZ", name: "中远通", confidence: 0.98, note: "收盘唯一；当天摸到涨停后炸板" },
  300000: { tsCode: "688825.SH", name: "长鑫科技", confidence: 0.98, note: "科创板当日唯一收在 39.82；当天未封板" },
}

export function lookupSbpc20InferredHolding(input: {
  productCode: string | null
  fundName: string | null
  valuationDate: string | null
  subjectCode: string | null
  subjectName: string | null
  quantity: number | null
}): InferredStockHolding | null {
  const code = (input.productCode ?? "").trim().toUpperCase()
  const fund = input.fundName ?? ""
  if (code !== "SBPC20" && !fund.includes("九紫")) return null
  const day = (input.valuationDate ?? "").slice(0, 10)
  if (day !== "2026-11-30") return null
  const subject = (input.subjectCode ?? "").replace(/[\s.]/g, "")
  if (!subject.startsWith("1102")) return null
  const name = (input.subjectName ?? "").trim()
  if (name !== "***" && name !== "") return null
  if (input.quantity == null || !Number.isFinite(input.quantity)) return null
  return SBPC20_20261130_BY_QTY[Math.round(input.quantity)] ?? null
}
