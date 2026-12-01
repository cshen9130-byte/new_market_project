import { fmtIso, n, publicQuery } from "@/lib/db"
import {
  INDEX_VALUATION_NOTE,
  INDEX_VALUATION_UNIVERSE,
  type ValuationIndexSeries,
  type ValuationPayload,
  type ValuationPoint,
} from "@/lib/ma/index-valuation"

export const INDEX_VALUATION_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS public.raw_index_valuation_monthly (
  trade_date date NOT NULL,
  index_code text NOT NULL,
  index_name text NOT NULL,
  close numeric,
  pe_ttm numeric,
  pe_equal numeric,
  pe_lyr numeric,
  pb numeric,
  pb_equal numeric,
  pb_median numeric,
  source text,
  fetched_at timestamptz DEFAULT now(),
  PRIMARY KEY (trade_date, index_code)
);
CREATE INDEX IF NOT EXISTS idx_raw_index_valuation_code
  ON public.raw_index_valuation_monthly (index_code, trade_date);
`

type ValuationRow = {
  trade_date: Date | string
  index_code: string
  index_name: string
  close: string | number | null
  pe_ttm: string | number | null
  pe_equal: string | number | null
  pb: string | number | null
  pb_equal: string | number | null
  fetched_at: Date | string | null
}

let tableReady = false

export async function ensureIndexValuationTable(): Promise<void> {
  if (tableReady) return
  await publicQuery(INDEX_VALUATION_TABLE_SQL)
  tableReady = true
}

function pointFrom(row: ValuationRow): ValuationPoint {
  return {
    date: fmtIso(row.trade_date),
    close: n(row.close),
    pe_ttm: n(row.pe_ttm),
    pe_equal: n(row.pe_equal),
    pb: n(row.pb),
    pb_equal: n(row.pb_equal),
  }
}

function fetchedAtIso(value: Date | string | null): string | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toISOString()
}

export async function getIndexValuationPayload(): Promise<ValuationPayload> {
  await ensureIndexValuationTable()
  const res = await publicQuery(
    `SELECT trade_date, index_code, index_name, close, pe_ttm, pe_equal, pb, pb_equal, fetched_at
     FROM public.raw_index_valuation_monthly
     ORDER BY index_code, trade_date`,
  )
  const grouped = new Map<string, ValuationIndexSeries>()
  let fetchedAt: string | null = null
  for (const row of res.rows as ValuationRow[]) {
    const code = row.index_code
    const known = INDEX_VALUATION_UNIVERSE.find((item) => item.code === code)
    let series = grouped.get(code)
    if (!series) {
      series = { code, name: known?.name || row.index_name, points: [] }
      grouped.set(code, series)
    }
    series.points.push(pointFrom(row))
    const stamp = fetchedAtIso(row.fetched_at)
    if (stamp && (!fetchedAt || stamp > fetchedAt)) fetchedAt = stamp
  }

  const indices: ValuationIndexSeries[] = []
  for (const item of INDEX_VALUATION_UNIVERSE) {
    const series = grouped.get(item.code)
    if (series && series.points.length) indices.push(series)
    grouped.delete(item.code)
  }
  for (const series of grouped.values()) {
    if (series.points.length) indices.push(series)
  }

  return {
    source: "legulegu",
    note: INDEX_VALUATION_NOTE,
    fetched_at: fetchedAt,
    indices,
  }
}
