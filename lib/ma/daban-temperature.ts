/**
 * Half-day 打板 temperature.
 *
 * Each trading day has two readings. 上午 is the tape at 11:30.
 * 下午 is the tape at 15:00, and during the afternoon session that
 * point keeps moving until the close.
 *
 * Scores compare a reading with the same half over the loaded window
 * (mornings with mornings, afternoons with afternoons). Weights are
 * renormalized, so 30/25/25/20 and 60/50/50/40 are the same model.
 */

export type DabanHalf = "am" | "pm"
export type DabanSlotSource = "snapshot" | "close" | "reconstructed"
export type SessionPhase = "before" | "morning" | "lunch" | "afternoon" | "after"

export type DabanWeights = {
  breadth: number
  height: number
  quality: number
  tape: number
}

export const DEFAULT_WEIGHTS: DabanWeights = {
  breadth: 0.3,
  height: 0.25,
  quality: 0.25,
  tape: 0.2,
}

export type SealRow = {
  code: string
  lbc: number
  fbt: number
  lbt: number
  zbc: number
}

export type TapeCounts = {
  sealed: number
  boards: number
  first: number
  height: number
  multi: number
  broken: number
  sealRate: number | null
  promo: number | null
  codes: string[]
}

export type DabanRawPoint = {
  date: string
  half: DabanHalf
  label: string
  live: boolean
  sealed: number
  boards: number
  first: number
  height: number
  multi: number
  broken: number
  sealRate: number | null
  promo: number | null
  amountYi: number | null
  indexPct: number | null
  source: DabanSlotSource
  asOf: string | null
}

export type DabanScoredPoint = DabanRawPoint & {
  breadth: number
  heightScore: number
  quality: number
  tape: number
  total: number
  tone: string
}

const NOON = 11 * 60 + 30

export function shanghaiClock(now = new Date()): { date: string; minutes: number; hhmm: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now)
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? ""
  let hour = Number(pick("hour"))
  const minute = Number(pick("minute"))
  if (hour === 24) hour = 0
  return {
    date: `${pick("year")}-${pick("month")}-${pick("day")}`,
    minutes: hour * 60 + minute,
    hhmm: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  }
}

export function sessionPhase(minutes: number): SessionPhase {
  if (minutes < 9 * 60 + 25) return "before"
  if (minutes < 11 * 60 + 31) return "morning"
  if (minutes < 13 * 60) return "lunch"
  if (minutes < 15 * 60 + 1) return "afternoon"
  return "after"
}

/** East Money seal stamps are HHMMSS integers: 92500 is 09:25, 113000 is 11:30. */
export function sealMinutes(raw: number | null | undefined): number | null {
  if (raw == null || !Number.isFinite(raw) || raw <= 0) return null
  const digits = String(Math.trunc(raw)).padStart(6, "0")
  if (digits.length !== 6) return null
  const hour = Number(digits.slice(0, 2))
  const minute = Number(digits.slice(2, 4))
  const second = Number(digits.slice(4, 6))
  if (hour > 23 || minute > 59 || second > 59) return null
  return hour * 60 + minute
}

/**
 * Still sealed at the morning close, judged from the end-of-day pool.
 * A stock that first sealed after 11:30 was not on the morning board.
 * A stock that re-sealed in the afternoon may have been open at 11:30, so it is left out.
 */
export function heldThroughMorning(row: { fbt: number; lbt?: number; zbc?: number }): boolean {
  const first = sealMinutes(row.fbt)
  if (first == null || first > NOON) return false
  if ((row.zbc ?? 0) <= 0) return true
  const last = sealMinutes(row.lbt)
  if (last == null) return false
  return last <= NOON
}

export function brokeInMorning(row: { fbt: number }): boolean {
  const first = sealMinutes(row.fbt)
  return first != null && first <= NOON
}

export function tapeCounts(sealed: SealRow[], broken: number, yesterday: ReadonlySet<string>): TapeCounts {
  const boards = sealed.filter((row) => row.lbc >= 2).length
  const height = sealed.reduce((max, row) => Math.max(max, row.lbc), 0)
  let promoted = 0
  for (const row of sealed) if (yesterday.has(row.code)) promoted += 1
  const denom = sealed.length + broken
  return {
    sealed: sealed.length,
    boards,
    first: sealed.length - boards,
    height,
    multi: boards,
    broken,
    sealRate: denom > 0 ? sealed.length / denom : null,
    promo: yesterday.size > 0 ? promoted / yesterday.size : null,
    codes: sealed.map((row) => row.code),
  }
}

export function slotLabel(date: string, half: DabanHalf): string {
  return `${date.slice(5)} ${half === "am" ? "上午" : "下午"}`
}

export function normalizeWeights(weights: DabanWeights): DabanWeights {
  const sum = weights.breadth + weights.height + weights.quality + weights.tape
  if (!(sum > 0) || [weights.breadth, weights.height, weights.quality, weights.tape].some((value) => !Number.isFinite(value) || value < 0)) {
    return { ...DEFAULT_WEIGHTS }
  }
  return {
    breadth: weights.breadth / sum,
    height: weights.height / sum,
    quality: weights.quality / sum,
    tape: weights.tape / sum,
  }
}

export function percentile(values: number[], value: number): number {
  const finite = values.filter((item) => Number.isFinite(item))
  if (!finite.length || !Number.isFinite(value)) return 50
  const rank = finite.filter((item) => item <= value).length
  return (rank / finite.length) * 100
}

export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 50
  return Math.min(100, Math.max(0, value))
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function mean(values: Array<number | null>): number {
  const finite = values.filter((value): value is number => value != null && Number.isFinite(value))
  if (!finite.length) return 50
  return finite.reduce((sum, value) => sum + value, 0) / finite.length
}

export function toneOf(score: number): string {
  if (score >= 80) return "过热"
  if (score >= 65) return "偏热"
  if (score >= 45) return "中性"
  if (score >= 30) return "偏冷"
  return "退潮"
}

export function scorePoints(points: DabanRawPoint[], weights: DabanWeights = DEFAULT_WEIGHTS): DabanScoredPoint[] {
  const model = normalizeWeights(weights)
  const peersOf = (half: DabanHalf) => points.filter((point) => point.half === half)
  return points.map((point) => {
    const peers = peersOf(point.half)
    const breadth = mean([
      percentile(peers.map((item) => item.sealed), point.sealed),
      percentile(peers.map((item) => item.boards), point.boards),
      percentile(peers.map((item) => item.first), point.first),
    ])
    const heightScore = mean([
      clampScore((point.height / 7) * 100),
      percentile(peers.map((item) => item.multi), point.multi),
    ])
    const quality = mean([
      point.sealRate == null ? null : clampScore(point.sealRate * 100),
      point.promo == null ? null : clampScore(((point.promo - 0.08) / 0.42) * 100),
    ])
    const amounts = peers.flatMap((item) => (item.amountYi == null ? [] : [item.amountYi]))
    const tape = mean([
      point.amountYi == null ? null : percentile(amounts, point.amountYi),
      point.indexPct == null ? null : clampScore(50 + point.indexPct * 25),
    ])
    const total = breadth * model.breadth + heightScore * model.height + quality * model.quality + tape * model.tape
    return {
      ...point,
      breadth: round1(breadth),
      heightScore: round1(heightScore),
      quality: round1(quality),
      tape: round1(tape),
      total: round1(total),
      tone: toneOf(total),
    }
  })
}

/** Full-day yuan / 千元 / 万元 / 亿元 amounts, returned in 亿元 when the result is a market-sized print. */
export function amountToYi(amount: number): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null
  for (const divisor of [1e8, 1e5, 1e4, 1]) {
    const yi = amount / divisor
    if (yi >= 1500 && yi <= 80000) return Math.round(yi * 10) / 10
  }
  return null
}

export function splitCumulative(totalYi: number, partVol: number, allVol: number): number | null {
  if (!Number.isFinite(totalYi) || !(allVol > 0) || !(partVol >= 0)) return null
  return Math.round(totalYi * (partVol / allVol) * 10) / 10
}
