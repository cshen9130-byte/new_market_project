/**
 *   npx tsx --test lib/ma/daban-temperature.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import {
  amountAnchor,
  amountToYi,
  averageChange,
  dayTurnoverFraction,
  heldThroughMorning,
  normalizeWeights,
  scorePoints,
  sealMinutes,
  sessionAmountMid,
  hasLimitTape,
  sessionPhase,
  sigmoidScore,
  splitCumulative,
  tapeCounts,
  toneOf,
  type DabanRawPoint,
  type SealRow,
} from "./daban-temperature"

test("seal stamps parse to minutes", () => {
  assert.equal(sealMinutes(92500), 9 * 60 + 25)
  assert.equal(sealMinutes(113000), 11 * 60 + 30)
  assert.equal(sealMinutes(93002), 9 * 60 + 30)
  assert.equal(sealMinutes(0), null)
})

test("morning hold keeps an unbroken early seal and drops an afternoon re-seal", () => {
  assert.equal(heldThroughMorning({ fbt: 92500, lbt: 92500, zbc: 0 }), true)
  assert.equal(heldThroughMorning({ fbt: 130500, lbt: 130500, zbc: 0 }), false)
  assert.equal(heldThroughMorning({ fbt: 93000, lbt: 103000, zbc: 2 }), true)
  assert.equal(heldThroughMorning({ fbt: 93000, lbt: 140000, zbc: 2 }), false)
  assert.equal(heldThroughMorning({ fbt: 93000, lbt: 0, zbc: 2 }), false)
})

test("session phase locks the morning at 11:31 and the close at 15:01", () => {
  assert.equal(sessionPhase(9 * 60 + 24), "before")
  assert.equal(sessionPhase(9 * 60 + 25), "morning")
  assert.equal(sessionPhase(11 * 60 + 30), "morning")
  assert.equal(sessionPhase(11 * 60 + 31), "lunch")
  assert.equal(sessionPhase(13 * 60), "afternoon")
  assert.equal(sessionPhase(15 * 60), "afternoon")
  assert.equal(sessionPhase(15 * 60 + 1), "after")
})

test("tape counts split first boards from continuations and score promotion against yesterday", () => {
  const sealed: SealRow[] = [
    { code: "000001", lbc: 1, fbt: 93000, lbt: 93000, zbc: 0 },
    { code: "000002", lbc: 3, fbt: 92500, lbt: 92500, zbc: 0 },
    { code: "000003", lbc: 2, fbt: 100000, lbt: 140000, zbc: 1 },
  ]
  const counts = tapeCounts(sealed, 1, new Set(["000002", "999999"]))
  assert.equal(counts.sealed, 3)
  assert.equal(counts.boards, 2)
  assert.equal(counts.first, 1)
  assert.equal(counts.height, 3)
  assert.equal(counts.sealRate, 0.75)
  assert.equal(counts.promo, 0.5)
})

test("weights renormalize and the temperature bands follow the fixed curve", () => {
  const model = normalizeWeights({ breadth: 60, height: 50, quality: 50, tape: 40 })
  assert.ok(Math.abs(model.breadth - 0.3) < 1e-9)
  assert.equal(toneOf(75), "高温")
  assert.equal(toneOf(74.3), "偏热")
  assert.equal(toneOf(60), "偏热")
  assert.equal(toneOf(45), "中性")
  assert.equal(toneOf(30), "偏冷")
  assert.equal(toneOf(29), "冰点")
})

test("a center prints 50 and twice the center prints about 82", () => {
  assert.equal(sigmoidScore(60, 60, 40), 50)
  assert.ok(Math.abs(sigmoidScore(120, 60, 40) - 81.8) < 0.1)
  assert.ok(Math.abs(sigmoidScore(0, 60, 40) - 18.2) < 0.1)
})

test("close centers score 50 and a normal morning is not graded on the close ruler", () => {
  const point = (half: "am" | "pm", patch: Partial<DabanRawPoint>): DabanRawPoint => ({
    date: "2026-12-10",
    half,
    label: "",
    live: false,
    sealed: 60,
    boards: 15,
    first: 45,
    height: 4,
    multi: 12,
    broken: 20,
    sealRate: 0.7,
    promo: 0.2,
    amountYi: 10000,
    indexPct: 0,
    source: "close",
    asOf: half === "am" ? "11:30" : "15:00",
    ...patch,
  })
  const close = scorePoints([point("pm", {})])[0]
  assert.ok(close)
  assert.equal(close.breadth, 50)
  assert.equal(close.heightScore, 50)
  assert.equal(close.quality, 50)
  assert.equal(close.tape, 50)
  assert.equal(close.total, 50)
  assert.equal(close.tone, "中性")

  const morning = scorePoints([
    point("am", { sealed: 40, boards: 12, first: 28, height: 4, multi: 10, amountYi: sessionAmountMid("am") }),
  ])[0]
  assert.ok(morning)
  assert.equal(morning.breadth, 50)
  assert.equal(morning.heightScore, 50)
  assert.equal(morning.tape, 50)

  const sameCount = scorePoints([
    point("am", { sealed: 40, boards: 12, multi: 10, amountYi: sessionAmountMid("am") }),
    point("pm", { sealed: 40, boards: 12, multi: 10, amountYi: sessionAmountMid("am") }),
  ])
  assert.ok(sameCount[0] && sameCount[1])
  assert.ok(sameCount[0].breadth > sameCount[1].breadth)
})

test("2026-12-10 close matches the published seal, promotion, turnover and index curve", () => {
  const scored = scorePoints([
    {
      date: "2026-12-10",
      half: "pm",
      label: "",
      live: false,
      sealed: 59,
      boards: 13,
      first: 46,
      height: 4,
      multi: 13,
      broken: 30,
      sealRate: 59 / 89,
      promo: 13 / 53,
      amountYi: 16673,
      indexPct: 0.84,
      source: "close",
      asOf: "15:00",
    },
  ])[0]
  assert.ok(scored)
  assert.ok(Math.abs(scored.quality - 49.1) < 0.15)
  assert.ok(Math.abs(scored.tape - 70.1) < 0.15)
})

test("live turnover is scored against the clock, and the index is the average of the two markets", () => {
  assert.equal(dayTurnoverFraction(11 * 60 + 30), 0.62)
  assert.equal(dayTurnoverFraction(15 * 60), 1)
  assert.equal(dayTurnoverFraction(12 * 60), 0.62)
  assert.equal(sessionAmountMid("am"), 6200)
  assert.equal(sessionAmountMid("pm"), 10000)
  const pace = amountAnchor({ half: "am", live: true, asOf: "09:45" })
  assert.ok(Math.abs(pace - 10000 * 0.15) < 1)
  const atNoon = amountAnchor({ half: "am", live: true, asOf: "11:30" })
  assert.ok(Math.abs(atNoon - 6200) < 1)
  assert.equal(averageChange(0.49, 1.19), 0.84)
  assert.equal(averageChange(1, null), 1)
  assert.equal(averageChange(null, null), null)
})

test("an empty limit-up pool is not a tape", () => {
  assert.equal(hasLimitTape({ sealed: 0, broken: 0 }), false)
  assert.equal(hasLimitTape({ sealed: 0, broken: 3 }), true)
  assert.equal(hasLimitTape({ sealed: 2, broken: 0 }), true)
})

test("amount units land in 亿元", () => {
  assert.equal(amountToYi(1.6e12), 16000)
  assert.equal(amountToYi(1.6e9), 16000)
  assert.equal(amountToYi(16000), 16000)
  assert.equal(splitCumulative(16000, 25, 100), 4000)
})
