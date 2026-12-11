/**
 * Half-day 打板 temperature.
 *
 * Each trading day has two readings. 上午 is the tape at 11:30.
 * 下午 is the tape at 15:00, and during the afternoon session that
 * point keeps moving until the close.
 *
 * Scores are logistic curves with fixed centers, not a rolling rank.
 * A center prints 50. For a count or a turnover, twice the center
 * prints about 82 and zero prints about 18. Rates move 12 percentage
 * points per step of that same curve. The index is centered on a flat
 * close, and 1.3 percentage points is one step.
 *
 * The afternoon centers are the close-of-day model: 60 limit-ups,
 * 15 continuations, a 4-board high, 12 names at 2 boards or more,
 * a 70% seal rate, a 20% promotion rate, and 1万亿 of turnover.
 * The morning uses the same curves with lower count and turnover
 * centers, because a normal 11:30 tape has not seen the afternoon
 * first-board rush. Dimension weights are renormalized, so 30/25/25/20
 * and 60/50/50/40 are the same model.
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

/** One step on a count or turnover curve. Twice the center is +1.5 steps, about 82. */
export const COUNT_STEEP = 1.5
/** Seal rate and promotion rate, in rate units. 0.12 is 12 percentage points. */
export const RATE_SCALE = 0.12
/** Index change in percentage points. Flat is 50, +1.3% is about 73. */
export const INDEX_SCALE = 1.3
/** Full-day two-market turnover that scores 50, in 亿元. */
export const CLOSE_AMOUNT_YI = 10000

export type DabanLevels = {
  sealed: number
  boards: number
  height: number
  multi: number
  seal: number
  promo: number
}

export const CLOSE_LEVELS: DabanLevels = {
  sealed: 60,
  boards: 15,
  height: 4,
  multi: 12,
  seal: 0.7,
  promo: 0.2,
}

/** 11:30 centers. Height and the two rates stay on the close ruler. */
export const MORNING_LEVELS: DabanLevels = {
  sealed: 40,
  boards: 12,
  height: 4,
  multi: 10,
  seal: 0.7,
  promo: 0.2,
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

/**
 * Share of a full day's turnover done by this Shanghai clock time.
 * Knots are the mean of Shanghai plus Shenzhen 30-minute volume over
 * the sessions ending 2026-12-10. The open to 10:00 is front-loaded
 * inside that first bar, so 09:35 and 09:45 are approximate.
 */
const TURNOVER_CURVE: Array<[number, number]> = [
  [9 * 60 + 30, 0],
  [9 * 60 + 35, 0.08],
  [9 * 60 + 45, 0.15],
  [10 * 60, 0.3],
  [10 * 60 + 30, 0.43],
  [11 * 60, 0.53],
  [11 * 60 + 30, 0.62],
  [13 * 60, 0.62],
  [13 * 60 + 30, 0.72],
  [14 * 60, 0.8],
  [14 * 60 + 30, 0.88],
  [15 * 60, 1],
]

export function dayTurnoverFraction(minutes: number): number {
  const first = TURNOVER_CURVE[0]
  const last = TURNOVER_CURVE[TURNOVER_CURVE.length - 1]
  if (!first || !last) return 0
  if (minutes <= first[0]) return first[1]
  if (minutes >= last[0]) return last[1]
  for (let i = 1; i < TURNOVER_CURVE.length; i += 1) {
    const right = TURNOVER_CURVE[i]
    const left = TURNOVER_CURVE[i - 1]
    if (!right || !left || minutes > right[0]) continue
    const span = right[0] - left[0]
    const t = span > 0 ? (minutes - left[0]) / span : 0
    return left[1] + (right[1] - left[1]) * t
  }
  return last[1]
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

/** An empty pool is not a reading. East Money returns no rows for older dates, and a stored zero would score as a fake ice day. */
export function hasLimitTape(point: { sealed: number; broken: number }): boolean {
  return point.sealed > 0 || point.broken > 0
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

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

/** 100 at +infinity, 50 at `mid`, about 27 one `scale` below the center. */
export function sigmoidScore(value: number, mid: number, scale: number): number {
  if (!Number.isFinite(value) || !(scale > 0)) return 50
  const z = Math.max(-12, Math.min(12, (value - mid) / scale))
  return 100 / (1 + Math.exp(-z))
}

function countScore(value: number, mid: number): number {
  return sigmoidScore(value, mid, mid / COUNT_STEEP)
}

function parseHhmm(value: string | null): number | null {
  if (!value) return null
  const match = /^(\d{1,2}):(\d{2})$/.exec(value)
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return null
  return hour * 60 + minute
}

/** Turnover center for a finished half: 6200亿 at 11:30, 1万亿 at the close. */
export function sessionAmountMid(half: DabanHalf): number {
  const end = half === "am" ? NOON : 15 * 60
  return Math.round(CLOSE_AMOUNT_YI * dayTurnoverFraction(end))
}

/**
 * Live prints are still accumulating. Compare them with the turnover
 * usually done by this clock, so 09:40 is not scored against the 11:30 total.
 * The first minutes use a 4% floor so the center cannot collapse to zero.
 */
export function amountAnchor(point: { half: DabanHalf; live: boolean; asOf: string | null }): number {
  const end = point.half === "am" ? NOON : 15 * 60
  const endFrac = dayTurnoverFraction(end)
  const full = CLOSE_AMOUNT_YI * endFrac
  if (!point.live || !(endFrac > 0)) return full
  const now = parseHhmm(point.asOf)
  if (now == null) return full
  const nowFrac = Math.max(dayTurnoverFraction(Math.min(now, end)), 0.04)
  return full * (nowFrac / endFrac)
}

export function averageChange(a: number | null, b: number | null): number | null {
  const xs = [a, b].filter((value): value is number => value != null && Number.isFinite(value))
  if (!xs.length) return null
  return Math.round((xs.reduce((sum, value) => sum + value, 0) / xs.length) * 100) / 100
}

function blend(parts: Array<{ score: number | null; weight: number }>): number {
  let weight = 0
  let sum = 0
  for (const part of parts) {
    if (part.score == null || !Number.isFinite(part.score) || !(part.weight > 0)) continue
    weight += part.weight
    sum += part.score * part.weight
  }
  if (!(weight > 0)) return 50
  return sum / weight
}

export function toneOf(score: number): string {
  if (score >= 75) return "高温"
  if (score >= 60) return "偏热"
  if (score >= 45) return "中性"
  if (score >= 30) return "偏冷"
  return "冰点"
}

export function scorePoints(points: DabanRawPoint[], weights: DabanWeights = DEFAULT_WEIGHTS): DabanScoredPoint[] {
  const model = normalizeWeights(weights)
  return points.map((point) => {
    const levels = point.half === "am" ? MORNING_LEVELS : CLOSE_LEVELS
    const amountMid = amountAnchor(point)
    const breadth = blend([
      { score: countScore(point.sealed, levels.sealed), weight: 0.7 },
      { score: countScore(point.boards, levels.boards), weight: 0.3 },
    ])
    const heightScore = blend([
      { score: countScore(point.height, levels.height), weight: 0.6 },
      { score: countScore(point.multi, levels.multi), weight: 0.4 },
    ])
    const quality = blend([
      { score: point.sealRate == null ? null : sigmoidScore(point.sealRate, levels.seal, RATE_SCALE), weight: 0.6 },
      { score: point.promo == null ? null : sigmoidScore(point.promo, levels.promo, RATE_SCALE), weight: 0.4 },
    ])
    const tape = blend([
      { score: point.amountYi == null ? null : sigmoidScore(point.amountYi, amountMid, amountMid / COUNT_STEEP), weight: 0.6 },
      { score: point.indexPct == null ? null : sigmoidScore(point.indexPct, 0, INDEX_SCALE), weight: 0.4 },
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
