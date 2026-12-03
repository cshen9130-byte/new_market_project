/**
 *   npx tsx --test lib/ma/daban-hot-themes.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import { buildDabanFundLines, buildDabanWeeklyIndex, classifyThemeTiers, isoWeekKey, selectMajorThemes, type MajorTheme } from "./daban-hot-themes"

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

test("each product line rebases to 1 and stays aligned with the weekly index", () => {
  const tradingDays = ["2024-09-20", "2024-09-27", "2024-10-04"]
  const indexClose = new Map([
    ["2024-09-20", 100],
    ["2024-09-27", 100],
    ["2024-10-04", 100],
  ])
  const funds = [
    {
      name: "甲",
      id: "A",
      points: [
        { date: "2024-09-20", nav: 2 },
        { date: "2024-09-27", nav: 2.2 },
        { date: "2024-10-04", nav: 2 },
      ],
    },
    {
      name: "乙",
      id: "B",
      points: [
        { date: "2024-09-20", nav: 1 },
        { date: "2024-10-04", nav: 1.5 },
      ],
    },
    {
      name: "甲",
      id: "C",
      points: [
        { date: "2024-09-20", nav: 1 },
        { date: "2024-09-27", nav: 1 },
      ],
    },
    {
      name: "丙",
      points: [{ date: "2024-09-20", nav: 1 }],
    },
  ]
  const index = buildDabanWeeklyIndex({
    start: "2024-09-20",
    tradingDays,
    indexClose,
    funds: funds.map((fund) => fund.points),
    minFunds: 1,
  })
  const lines = buildDabanFundLines({ start: "2024-09-20", tradingDays, funds })
  assert.equal(lines.length, 3)
  assert.deepEqual(lines[0].levels, [1, 1.1, 1])
  assert.deepEqual(lines[1].levels, [1, null, 1.5])
  assert.equal(lines[0].name, "甲（A）")
  assert.equal(lines[2].name, "甲（C）")
  assert.equal(lines[1].name, "乙")
  for (const line of lines) assert.equal(line.levels.length, index.length)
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

function board(name: string, start: string, end: string, days: number, ret: number, full = 0.4): MajorTheme {
  return {
    name,
    kind: full < 0 ? "fake" : "real",
    bestReturn: ret,
    fullReturn: full,
    segments: [{ start, end, days, ret, role: "best" }],
  }
}

test("three overlapping related boards become one absolute row", () => {
  const rows = classifyThemeTiers([
    board("华为欧拉", "2024-09-03", "2024-11-13", 45, 1.05),
    board("华为昇腾", "2024-09-10", "2024-11-01", 32, 0.55),
    board("华为鲲鹏", "2024-09-03", "2024-11-01", 37, 0.58),
    board("商业航天", "2025-12-05", "2026-01-23", 34, 0.33),
    board("卫星导航", "2025-12-24", "2026-01-23", 21, 0.2),
    board("大飞机", "2025-12-24", "2026-01-27", 23, 0.17),
    board("人形机器人", "2025-01-09", "2025-03-19", 44, 0.46),
    board("毛发医疗", "2025-05-28", "2025-07-28", 43, 0.18),
    board("金属铅", "2025-11-13", "2026-01-15", 44, 0.17),
    board("兵装重组概念", "2025-05-19", "2025-09-05", 79, 0.48, -0.2),
  ])
  const names = rows.map((row) => `${row.tier}:${row.name}`)
  assert.deepEqual(names, ["absolute:AI", "secondary:人形机器人", "fake:兵装重组概念", "absolute:商业航天"])
  assert.equal(rows[0].segments.length, 1)
  assert.equal(rows[0].segments[0].ret, 1.05)
  assert.match(rows[0].detail ?? "", /华为欧拉/)
  assert.equal(rows[3].segments[0].ret, 0.33)
})

test("two related boards stay separate and a short pop is dropped", () => {
  const rows = classifyThemeTiers([
    board("华为欧拉", "2024-09-03", "2024-11-13", 45, 1.05),
    board("华为昇腾", "2024-09-10", "2024-11-01", 32, 0.55),
    board("数据安全", "2024-09-19", "2024-10-25", 22, 0.52),
  ])
  assert.deepEqual(rows.map((row) => row.name), ["华为欧拉", "华为昇腾"])
  assert.ok(rows.every((row) => row.tier === "secondary"))
})
