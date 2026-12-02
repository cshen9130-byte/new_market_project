/**
 *   npx tsx --test lib/ma/daban-hot-themes.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import { buildDabanWeeklyIndex, isoWeekKey, selectMajorThemes } from "./daban-hot-themes"

test("iso week keeps Friday 2024-09-20 with the days before it", () => {
  assert.equal(isoWeekKey("2024-09-20"), isoWeekKey("2024-09-16"))
  assert.notEqual(isoWeekKey("2024-09-20"), isoWeekKey("2024-09-23"))
})

test("a week with fewer than 8 continuous reporters is filled with zero", () => {
  const tradingDays = ["2024-09-20", "2024-09-27", "2024-10-04"]
  const indexClose = new Map([
    ["2024-09-20", 100],
    ["2024-09-27", 110],
    ["2024-10-04", 120],
  ])
  const funds = Array.from({ length: 8 }, (_, index) => [
    { date: "2024-09-20", nav: 1 },
    { date: "2024-09-27", nav: index < 7 ? 1.1 : 1.1 },
    { date: "2024-10-11", nav: 1.5 },
  ])
  const points = buildDabanWeeklyIndex({ start: "2024-09-20", tradingDays, indexClose, funds })
  assert.equal(points[0].level, 1)
  assert.equal(points[1].reporters, 8)
  assert.ok(Math.abs(points[1].level - 1.1) < 1e-9)
  assert.equal(points[2].reporters, 0)
  assert.ok(Math.abs(points[2].level - 1.1) < 1e-9)
  assert.ok(Math.abs((points[2].indexLevel ?? 0) - 1.2) < 1e-9)
})

test("a nav jump across a survival gap is not a weekly return", () => {
  const tradingDays = ["2024-09-20", "2024-09-27"]
  const indexClose = new Map([
    ["2024-09-20", 100],
    ["2024-09-27", 100],
  ])
  const funds = Array.from({ length: 8 }, () => [
    { date: "2024-09-06", nav: 1 },
    { date: "2024-09-27", nav: 2 },
  ])
  const points = buildDabanWeeklyIndex({ start: "2024-09-20", tradingDays, indexClose, funds })
  assert.equal(points[1].reporters, 0)
  assert.equal(points[1].level, 1)
})

test("a concept needs 15 heat days and 15 percent before it is a major theme", () => {
  const dates: string[] = []
  for (let i = 0; i < 40; i++) {
    const date = new Date(Date.UTC(2024, 8, 2 + i))
    dates.push(date.toISOString().slice(0, 10))
  }
  const flat = dates.map((date) => ({ date, close: 100 }))
  const winner = dates.map((date, index) => ({ date, close: 100 * 1.01 ** index }))
  const themes = selectMajorThemes({
    dates,
    series: [
      { name: "主线", closes: winner },
      ...Array.from({ length: 12 }, (_, index) => ({ name: `其他${index}`, closes: flat })),
    ],
    heatMinHits: 4,
    minSegmentDays: 15,
    minSegmentReturn: 0.15,
  })
  assert.equal(themes.length, 1)
  assert.equal(themes[0].name, "主线")
  assert.equal(themes[0].kind, "real")
  assert.ok(themes[0].bestReturn >= 0.15)
})
