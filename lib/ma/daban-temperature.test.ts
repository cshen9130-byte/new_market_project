/**
 *   npx tsx --test lib/ma/daban-temperature.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import {
  amountToYi,
  heldThroughMorning,
  normalizeWeights,
  scorePoints,
  sealMinutes,
  sessionPhase,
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

test("weights renormalize and a hot print reads 偏热", () => {
  const model = normalizeWeights({ breadth: 60, height: 50, quality: 50, tape: 40 })
  assert.ok(Math.abs(model.breadth - 0.3) < 1e-9)
  assert.equal(toneOf(74.3), "偏热")
  assert.equal(toneOf(80), "过热")
  assert.equal(toneOf(29), "退潮")
})

test("same-half percentile does not mix the smaller morning turnover into the afternoon", () => {
  const point = (half: "am" | "pm", amount: number, sealed: number): DabanRawPoint => ({
    date: "2026-12-01",
    half,
    label: "",
    live: false,
    sealed,
    boards: 1,
    first: sealed - 1,
    height: 2,
    multi: 1,
    broken: 1,
    sealRate: 0.5,
    promo: 0.2,
    amountYi: amount,
    indexPct: 0,
    source: "close",
    asOf: null,
  })
  const points = [
    point("am", 4000, 20),
    point("pm", 12000, 80),
    { ...point("am", 8000, 40), date: "2026-12-02" },
    { ...point("pm", 16000, 100), date: "2026-12-02" },
  ]
  const scored = scorePoints(points)
  const afternoon = scored.filter((item) => item.half === "pm")
  assert.ok(afternoon[1].tape > afternoon[0].tape)
  assert.equal(scored[0].breadth <= scored[2].breadth, true)
})

test("amount units land in 亿元", () => {
  assert.equal(amountToYi(1.6e12), 16000)
  assert.equal(amountToYi(1.6e9), 16000)
  assert.equal(amountToYi(16000), 16000)
  assert.equal(splitCumulative(16000, 25, 100), 4000)
})
