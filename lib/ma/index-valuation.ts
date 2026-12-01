/** Month-end index valuation shared by the 估值 tab and its tests. */

export const INDEX_VALUATION_UNIVERSE = [
  { code: "000016.SH", name: "上证50" },
  { code: "000300.SH", name: "沪深300" },
  { code: "000905.SH", name: "中证500" },
  { code: "000852.SH", name: "中证1000" },
  { code: "000906.SH", name: "中证800" },
  { code: "000903.SH", name: "中证100" },
  { code: "000015.SH", name: "上证红利" },
  { code: "399673.SZ", name: "创业板50" },
] as const

export const INDEX_VALUATION_NOTE =
  "月末加权滚动市盈率与加权市净率来自乐咕乐股。历史分位是所选窗口内小于等于当期数值的期数占比；样本少于 12 期时不显示分位。20% 及以下为低估，80% 及以上为高估。"

export const INDEX_VALUATION_MIN_SAMPLE = 12

export type ValuationWeighting = "weighted" | "equal"
export type ValuationWindow = "all" | "10y" | "5y"

export const VALUATION_WINDOWS: Array<{ id: ValuationWindow; label: string; years: number | null }> = [
  { id: "all", label: "全部历史", years: null },
  { id: "10y", label: "近10年", years: 10 },
  { id: "5y", label: "近5年", years: 5 },
]

export type ValuationPoint = {
  date: string
  close: number | null
  pe_ttm: number | null
  pe_equal: number | null
  pb: number | null
  pb_equal: number | null
}

export type ValuationIndexSeries = {
  code: string
  name: string
  points: ValuationPoint[]
}

export type ValuationPayload = {
  source: string
  note: string
  fetched_at: string | null
  indices: ValuationIndexSeries[]
}

export type EnrichedValuationPoint = ValuationPoint & {
  pe: number | null
  pb_value: number | null
  pe_pct: number | null
  pb_pct: number | null
  pe_n: number
  pb_n: number
}

export function valuationLabel(pct: number | null): string {
  if (pct == null || !Number.isFinite(pct)) return "—"
  if (pct <= 20) return "低估"
  if (pct < 40) return "偏低"
  if (pct < 60) return "适中"
  if (pct < 80) return "偏高"
  return "高估"
}

function yearsAgo(iso: string, years: number): string {
  const [y, m, d] = iso.split("-").map(Number)
  return new Date(Date.UTC(y - years, m - 1, d)).toISOString().slice(0, 10)
}

function inWindow(date: string, end: string, years: number | null): boolean {
  if (date > end) return false
  if (years == null) return true
  return date >= yearsAgo(end, years)
}

function rankPct(
  dates: string[],
  values: Array<number | null>,
  index: number,
  years: number | null,
): { pct: number | null; n: number } {
  const current = values[index]
  if (current == null || !Number.isFinite(current)) return { pct: null, n: 0 }
  const end = dates[index]
  let n = 0
  let le = 0
  for (let i = 0; i <= index; i++) {
    const value = values[i]
    if (value == null || !Number.isFinite(value)) continue
    if (!inWindow(dates[i], end, years)) continue
    n += 1
    if (value <= current) le += 1
  }
  if (n < INDEX_VALUATION_MIN_SAMPLE) return { pct: null, n }
  return { pct: (le / n) * 100, n }
}

export function enrichValuation(
  points: ValuationPoint[],
  weighting: ValuationWeighting,
  window: ValuationWindow,
): EnrichedValuationPoint[] {
  const years = VALUATION_WINDOWS.find((item) => item.id === window)?.years ?? null
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date))
  const dates = sorted.map((point) => point.date)
  const peVals = sorted.map((point) => (weighting === "equal" ? point.pe_equal : point.pe_ttm))
  const pbVals = sorted.map((point) => (weighting === "equal" ? point.pb_equal : point.pb))
  return sorted.map((point, index) => {
    const peRank = rankPct(dates, peVals, index, years)
    const pbRank = rankPct(dates, pbVals, index, years)
    return {
      ...point,
      pe: peVals[index],
      pb_value: pbVals[index],
      pe_pct: peRank.pct,
      pb_pct: pbRank.pct,
      pe_n: peRank.n,
      pb_n: pbRank.n,
    }
  })
}
