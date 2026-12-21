/**
 *   npx tsx --test lib/ma/excess-cumulative.test.ts
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { buildExcessPctChangesByDate, geometricExcessPct } from "../../app/ma/dashboard/private-funds/[beian_hao]/components/performanceChartUtils"
import { filterNavRowsByFrequency, type BenchmarkPoint, type NavRow } from "../../app/ma/dashboard/private-funds/[beian_hao]/components/shared"

function navRow(date: string, nav: number): NavRow {
  const text = String(nav)
  return {
    price_date: date,
    nav: text,
    cumulative_nav: text,
    cum_nav_withdrawal: text,
    price_change: "",
  }
}

describe("geometricExcessPct", () => {
  it("rises when the fund beats the benchmark that period", () => {
    const fund0 = 96.29
    const bench0 = 15.08
    const before = geometricExcessPct(fund0, bench0)
    const fund1 = ((1 + fund0 / 100) * (1 - 0.0177) - 1) * 100
    const bench1 = ((1 + bench0 / 100) * (1 - 0.024) - 1) * 100
    const after = geometricExcessPct(fund1, bench1)
    assert.ok(before != null && after != null && after > before)
    const arithmeticBefore = fund0 - bench0
    const arithmeticAfter = fund1 - bench1
    assert.ok(arithmeticAfter < arithmeticBefore)
  })
})

describe("buildExcessPctChangesByDate", () => {
  const rows: NavRow[] = [
    navRow("2026-12-11", 1.0826),
    navRow("2026-12-14", 1.0884),
    navRow("2026-12-15", 1.0852),
    navRow("2026-12-16", 1.0794),
    navRow("2026-12-17", 1.0849),
    navRow("2026-12-18", 1.0760),
  ]
  const bench: BenchmarkPoint[] = [
    { date: "2026-12-11", value: 2597.74 },
    { date: "2026-12-14", value: 2622.41 },
    { date: "2026-12-15", value: 2612.92 },
    { date: "2026-12-16", value: 2596.99 },
    { date: "2026-12-17", value: 2613.16 },
    { date: "2026-12-18", value: 2592.21 },
  ]

  it("keeps a daily excess on every NAV date after the first", () => {
    const excess = buildExcessPctChangesByDate(rows, "复权净值", bench)
    assert.equal(excess.get("2026-12-11"), null)
    for (const date of ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]) {
      assert.equal(typeof excess.get(date), "number")
    }
    const daily = excess.get("2026-12-18")
    assert.ok(daily != null)
    assert.ok(Math.abs(daily - (-0.02)) < 0.02)
  })

  it("follows weekly NAV rows when that frequency is selected", () => {
    const weekly = filterNavRowsByFrequency(rows, "周频")
    const excess = buildExcessPctChangesByDate(weekly, "复权净值", bench)
    assert.deepEqual(weekly.map((row) => row.price_date), ["2026-12-11", "2026-12-18"])
    assert.equal(excess.get("2026-12-14"), undefined)
    const weeklyExcess = excess.get("2026-12-18")
    assert.ok(weeklyExcess != null)
    assert.ok(Math.abs(weeklyExcess - (-0.4)) < 0.02)
  })
})