/**
 * Daily 国家队 fingerprints from exchange ETF shares.
 * These are stronger than a pool total, and still short of a named filing.
 */

export type IndexFamily =
  | "沪深300"
  | "上证50"
  | "中证500"
  | "中证1000"
  | "科创50"
  | "中证A500"
  | "中证A50"
  | "其他"

export const INDEX_FAMILIES: IndexFamily[] = [
  "沪深300",
  "上证50",
  "中证500",
  "中证1000",
  "科创50",
  "中证A500",
  "中证A50",
]

export type EtfShareRow = {
  date: string
  tsCode: string
  name: string
  shares: number | null
  px: number | null
}

export type FamilyCount = {
  up: number
  down: number
  n: number
}

export type FingerprintPoint = {
  date: string
  pool_net: number | null
  pool_up: number
  pool_down: number
  pool_n: number
  families: Record<IndexFamily, FamilyCount>
  csi300: number | null
  csi300_ret: number | null
  contra: boolean
  sync_csi300: boolean
}

export type EtfSplitRow = {
  ts_code: string
  name: string
  family: IndexFamily
  share_chg: number | null
  net_flow: number | null
}

export type StackedSplit = {
  dates: string[]
  series: Array<{ key: string; name: string; data: Array<number | null> }>
}

const FAMILY_RULES: Array<{ family: IndexFamily; tokens: string[] }> = [
  { family: "沪深300", tokens: ["沪深300"] },
  { family: "上证50", tokens: ["上证50"] },
  { family: "中证1000", tokens: ["中证1000"] },
  { family: "中证500", tokens: ["中证500"] },
  { family: "科创50", tokens: ["科创50"] },
  { family: "中证A500", tokens: ["中证A500", "A500ETF"] },
  { family: "中证A50", tokens: ["中证A50", "A50ETF", "中国A50"] },
]

export function indexFamily(name: string | null | undefined): IndexFamily {
  const text = name || ""
  for (const rule of FAMILY_RULES) {
    if (rule.tokens.some((token) => text.includes(token))) return rule.family
  }
  return "其他"
}

function emptyFamilies(): Record<IndexFamily, FamilyCount> {
  return {
    沪深300: { up: 0, down: 0, n: 0 },
    上证50: { up: 0, down: 0, n: 0 },
    中证500: { up: 0, down: 0, n: 0 },
    中证1000: { up: 0, down: 0, n: 0 },
    科创50: { up: 0, down: 0, n: 0 },
    中证A500: { up: 0, down: 0, n: 0 },
    中证A50: { up: 0, down: 0, n: 0 },
    其他: { up: 0, down: 0, n: 0 },
  }
}

function yi(v: number): number {
  return v / 1e8
}

type DayMove = {
  tsCode: string
  name: string
  family: IndexFamily
  shareChg: number
  netFlow: number
}

function consecutiveMoves(rows: EtfShareRow[]): Map<string, DayMove[]> {
  const byCode = new Map<string, EtfShareRow[]>()
  for (const row of rows) {
    const list = byCode.get(row.tsCode) ?? []
    list.push(row)
    byCode.set(row.tsCode, list)
  }
  const sessions = [...new Set(rows.map((r) => r.date))].sort()
  const prevSession = new Map<string, string>()
  for (let i = 1; i < sessions.length; i++) prevSession.set(sessions[i], sessions[i - 1])

  const byDate = new Map<string, DayMove[]>()
  for (const series of byCode.values()) {
    series.sort((a, b) => a.date.localeCompare(b.date))
    for (let i = 1; i < series.length; i++) {
      const cur = series[i]
      const prev = series[i - 1]
      if (prevSession.get(cur.date) !== prev.date) continue
      if (cur.shares == null || prev.shares == null || cur.px == null) continue
      const shareChg = cur.shares - prev.shares
      const move: DayMove = {
        tsCode: cur.tsCode,
        name: cur.name,
        family: indexFamily(cur.name),
        shareChg,
        netFlow: shareChg * cur.px,
      }
      const list = byDate.get(cur.date) ?? []
      list.push(move)
      byDate.set(cur.date, list)
    }
  }
  return byDate
}

export function buildFingerprintSeries(
  rows: EtfShareRow[],
  indexCloses: Array<{ date: string; close: number }>,
): FingerprintPoint[] {
  const moves = consecutiveMoves(rows)
  const closeByDate = new Map(indexCloses.map((p) => [p.date, p.close]))
  const dates = [...new Set(rows.map((r) => r.date))].sort()
  const out: FingerprintPoint[] = []

  for (let i = 0; i < dates.length; i++) {
    const date = dates[i]
    const dayMoves = moves.get(date) ?? []
    if (!dayMoves.length) continue
    const families = emptyFamilies()
    let poolNet = 0
    let poolUp = 0
    let poolDown = 0
    for (const move of dayMoves) {
      poolNet += move.netFlow
      const bucket = families[move.family]
      bucket.n += 1
      if (move.shareChg > 0) {
        poolUp += 1
        bucket.up += 1
      } else if (move.shareChg < 0) {
        poolDown += 1
        bucket.down += 1
      }
    }
    const prevDate = i > 0 ? dates[i - 1] : null
    const csi300 = closeByDate.get(date) ?? null
    const prevClose = prevDate ? closeByDate.get(prevDate) ?? null : null
    const csi300Ret =
      csi300 != null && prevClose != null && prevClose !== 0 ? ((csi300 / prevClose) - 1) * 100 : null
    const csi = families["沪深300"]
    out.push({
      date,
      pool_net: yi(poolNet),
      pool_up: poolUp,
      pool_down: poolDown,
      pool_n: dayMoves.length,
      families,
      csi300,
      csi300_ret: csi300Ret,
      contra: poolNet > 0 && csi300Ret != null && csi300Ret < 0,
      sync_csi300: csi.n >= 4 && csi.up >= Math.ceil(csi.n * 0.6),
    })
  }
  return out
}

export function buildEtfSplit(rows: EtfShareRow[], date: string): EtfSplitRow[] {
  const moves = consecutiveMoves(rows).get(date) ?? []
  return moves
    .map((move) => ({
      ts_code: move.tsCode,
      name: move.name,
      family: move.family,
      share_chg: move.shareChg,
      net_flow: yi(move.netFlow),
    }))
    .sort((a, b) => Math.abs(b.net_flow ?? 0) - Math.abs(a.net_flow ?? 0))
}

export function buildStackedSplit(rows: EtfShareRow[], topN = 8): StackedSplit {
  const moves = consecutiveMoves(rows)
  const dates = [...moves.keys()].sort()
  const absByCode = new Map<string, { name: string; abs: number }>()
  for (const dayMoves of moves.values()) {
    for (const move of dayMoves) {
      const rec = absByCode.get(move.tsCode) ?? { name: move.name, abs: 0 }
      rec.abs += Math.abs(move.netFlow)
      rec.name = move.name || rec.name
      absByCode.set(move.tsCode, rec)
    }
  }
  const top = [...absByCode.entries()]
    .sort((a, b) => b[1].abs - a[1].abs)
    .slice(0, topN)
  const topCodes = new Set(top.map(([code]) => code))
  const series = top.map(([code, rec]) => ({
    key: code,
    name: rec.name || code,
    data: dates.map((date) => {
      const hit = (moves.get(date) ?? []).find((m) => m.tsCode === code)
      return hit ? yi(hit.netFlow) : 0
    }),
  }))
  series.push({
    key: "other",
    name: "其他",
    data: dates.map((date) => {
      let sum = 0
      for (const move of moves.get(date) ?? []) {
        if (!topCodes.has(move.tsCode)) sum += move.netFlow
      }
      return yi(sum)
    }),
  })
  return { dates, series }
}
