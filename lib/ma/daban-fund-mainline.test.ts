/**
 *   npx tsx --test lib/ma/daban-fund-mainline.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import { buildClimaxBands, buildMainlineBands, rallyCounts, type MainlineSeal } from "./daban-fund-mainline"

const dates = Array.from({ length: 16 }, (_, index) => `2025-01-${String(index + 1).padStart(2, "0")}`)

function crowd(theme: string, from: number, to: number, count: number): MainlineSeal[] {
  const rows: MainlineSeal[] = []
  for (let day = from; day <= to; day++) {
    for (let n = 0; n < count; n++) {
      rows.push({
        date: dates[day] ?? "",
        code: `${theme}-${day}-${n}`,
        name: `${theme}${n}`,
        streak: 1,
        themes: [theme],
      })
    }
  }
  return rows
}

test("a crowded theme with an 8-board leader becomes one band", () => {
  const seals = crowd("机器人概念", 2, 10, 10)
  seals.push({ date: dates[7] ?? "", code: "L", name: "冀东装备", streak: 12, themes: ["机器人概念"] })
  const bands = buildMainlineBands(dates, seals)
  assert.equal(bands.length, 1)
  assert.equal(bands[0]?.name, "机器人")
  assert.equal(bands[0]?.maxBoards, 12)
  const day = bands[0]?.days.find((item) => item.date === dates[7])
  assert.equal(day?.leaders[0]?.name, "冀东装备")
  assert.equal(day?.leaders[0]?.boards, 12)
})

test("an 8-board stock in a thin theme is left out", () => {
  const seals: MainlineSeal[] = [
    { date: dates[4] ?? "", code: "L", name: "冷门票", streak: 9, themes: ["冷门概念"] },
    { date: dates[4] ?? "", code: "A", name: "甲", streak: 1, themes: ["冷门概念"] },
  ]
  assert.equal(buildMainlineBands(dates, seals).length, 0)
})

test("a crowded theme that never reaches 5 boards is left out", () => {
  const seals = crowd("光伏概念", 1, 12, 12)
  seals.push({ date: dates[6] ?? "", code: "L", name: "四板股", streak: 4, themes: ["光伏概念"] })
  assert.equal(buildMainlineBands(dates, seals).length, 0)
})

test("a height stock is credited only to the crowded theme", () => {
  const seals = crowd("机器人概念", 2, 10, 10)
  seals.push({
    date: dates[7] ?? "",
    code: "L",
    name: "冀东装备",
    streak: 12,
    themes: ["机器人概念", "冷门概念"],
  })
  const bands = buildMainlineBands(dates, seals)
  assert.equal(bands.length, 1)
  assert.equal(bands[0]?.name, "机器人")
})

test("a height stock in two hot main lines is counted in both", () => {
  const seals = [...crowd("机器人概念", 2, 10, 10), ...crowd("军工", 2, 10, 10)]
  seals.push({
    date: dates[7] ?? "",
    code: "L",
    name: "双主线",
    streak: 8,
    themes: ["机器人概念", "军工"],
  })
  const names = buildMainlineBands(dates, seals).map((band) => band.name).sort()
  assert.deepEqual(names, ["军工·航天", "机器人"])
})

test("a multi-day surge keeps the lines that rose together", () => {
  const bands = buildClimaxBands(
    [
      { date: "2025-02-05", themes: [{ name: "AI算力", count: 35 }, { name: "信创·软件", count: 28 }] },
      { date: "2025-02-06", themes: [{ name: "AI算力", count: 27 }, { name: "信创·软件", count: 20 }] },
      { date: "2025-02-07", themes: [{ name: "AI算力", count: 24 }, { name: "华为链", count: 22 }] },
      { date: "2025-02-10", themes: [{ name: "AI算力", count: 45 }, { name: "信创·软件", count: 27 }, { name: "华为链", count: 37 }] },
    ],
    [
      { date: "2025-02-10", code: "L", name: "新炬网络", streak: 8, themes: ["人工智能"] },
      { date: "2025-02-10", code: "S", name: "中国软件", streak: 8, themes: ["信创"] },
    ],
  )
  const names = bands.map((band) => band.name)
  assert.ok(names.includes("AI算力"))
  assert.ok(names.includes("信创·软件"))
  const ai = bands.find((band) => band.name === "AI算力")
  assert.equal(ai?.days[0]?.leaders[0]?.name, "新炬网络")
})

test("one isolated surge day is left out", () => {
  assert.equal(buildClimaxBands([{ date: "2025-03-01", themes: [{ name: "新能源", count: 40 }] }], []).length, 0)
})

test("a short burst stays only when the limit-up count is large", () => {
  const mild = buildClimaxBands(
    [
      { date: "2026-02-03", themes: [{ name: "新能源", count: 19 }] },
      { date: "2026-02-04", themes: [{ name: "新能源", count: 19 }] },
    ],
    [],
  )
  assert.equal(mild.length, 0)
  const huge = buildClimaxBands(
    [
      { date: "2024-09-27", themes: [{ name: "金融科技", count: 29 }] },
      { date: "2024-09-30", themes: [{ name: "金融科技", count: 113 }] },
    ],
    [],
  )
  assert.equal(huge.length, 1)
  assert.equal(huge[0]?.name, "金融科技")
})

test("a long run keeps the climax fortnight", () => {
  const bands = buildClimaxBands(
    [
      { date: "2025-02-01", themes: [{ name: "机器人", count: 18 }] },
      { date: "2025-02-08", themes: [{ name: "机器人", count: 20 }] },
      { date: "2025-02-16", themes: [{ name: "机器人", count: 48 }] },
      { date: "2025-02-24", themes: [{ name: "机器人", count: 22 }] },
      { date: "2025-03-04", themes: [{ name: "机器人", count: 20 }] },
      { date: "2025-03-12", themes: [{ name: "机器人", count: 19 }] },
    ],
    [],
  )
  assert.equal(bands.length, 1)
  assert.equal(bands[0]?.start, "2025-02-08")
  assert.equal(bands[0]?.end, "2025-02-24")
})

test("a weaker surge beside a stronger one is left out", () => {
  const bands = buildClimaxBands(
    [
      { date: "2025-02-05", themes: [{ name: "机器人", count: 40 }, { name: "AI算力", count: 30 }] },
      { date: "2025-02-06", themes: [{ name: "机器人", count: 42 }, { name: "AI算力", count: 28 }] },
      { date: "2025-02-10", themes: [{ name: "机器人", count: 36 }, { name: "AI算力", count: 26 }] },
      { date: "2025-02-21", themes: [{ name: "机器人", count: 22 }] },
      { date: "2025-02-24", themes: [{ name: "机器人", count: 24 }] },
      { date: "2025-02-25", themes: [{ name: "机器人", count: 21 }] },
    ],
    [],
  )
  assert.equal(bands.filter((band) => band.name === "机器人").length, 1)
  assert.equal(bands[0]?.end, "2025-02-10")
  assert.ok(bands.some((band) => band.name === "AI算力"))
})

test("three modest surge days become one band", () => {
  const bands = buildClimaxBands(
    [
      { date: "2025-05-07", themes: [{ name: "军工·航天", count: 16 }] },
      { date: "2025-05-08", themes: [{ name: "军工·航天", count: 19 }] },
      { date: "2025-05-12", themes: [{ name: "军工·航天", count: 21 }] },
    ],
    [],
  )
  assert.equal(bands.length, 1)
  assert.equal(bands[0]?.name, "军工·航天")
  assert.equal(bands[0]?.start, "2025-05-07")
  assert.equal(bands[0]?.end, "2025-05-12")
})

test("a 20% drop ends the rally count", () => {
  const up = (close: number, limited: boolean) => ({ date: "", close, limited })
  const days = [
    up(10, true),
    up(11, true),
    up(12.1, true),
    up(9, false),
    up(10, true),
  ]
  days.forEach((day, index) => {
    day.date = `2025-01-${String(index + 1).padStart(2, "0")}`
  })
  const counts = rallyCounts(days)
  assert.equal(counts.get("2025-01-03"), 3)
  assert.equal(counts.get("2025-01-05"), 1)
})

test("a height run is drawn even when another concept had more limit-ups", () => {
  const bands = buildClimaxBands(
    [
      { date: "2026-01-07", themes: [{ name: "军工·航天", count: 20 }, { name: "AI算力", count: 27 }] },
      { date: "2026-01-08", themes: [{ name: "军工·航天", count: 22 }, { name: "AI算力", count: 27 }] },
      { date: "2026-01-09", themes: [{ name: "军工·航天", count: 19 }, { name: "AI算力", count: 27 }] },
      { date: "2026-01-12", themes: [{ name: "军工·航天", count: 21 }, { name: "AI算力", count: 22 }] },
    ],
    [
      { date: "2026-01-08", code: "F", name: "锋龙股份", streak: 9, themes: ["机器人概念"] },
      { date: "2026-01-09", code: "F", name: "锋龙股份", streak: 10, themes: ["机器人概念"] },
      { date: "2026-01-08", code: "C", name: "铖昌科技", streak: 22, themes: ["商业航天"] },
      { date: "2026-01-09", code: "C", name: "铖昌科技", streak: 23, themes: ["商业航天"] },
      { date: "2026-01-12", code: "C", name: "铖昌科技", streak: 23, themes: ["商业航天"] },
      { date: "2026-01-09", code: "H", name: "合锻智能", streak: 5, themes: ["人工智能"] },
    ],
  )
  const robot = bands.find((band) => band.name === "机器人")
  const military = bands.find((band) => band.name === "军工·航天")
  assert.ok(robot && robot.start <= "2026-01-09" && robot.end >= "2026-01-09")
  assert.equal(robot?.days.find((day) => day.date === "2026-01-09")?.leaders[0]?.name, "锋龙股份")
  assert.equal(robot?.days.find((day) => day.date === "2026-01-09")?.leaders[0]?.boards, 10)
  assert.ok(military && military.start <= "2026-01-09" && military.end >= "2026-01-09")
  assert.equal(military?.days.find((day) => day.date === "2026-01-09")?.leaders[0]?.name, "铖昌科技")
  assert.equal(military?.days.find((day) => day.date === "2026-01-09")?.leaders[0]?.boards, 23)
  assert.equal(bands.some((band) => band.name === "AI算力" && band.start <= "2026-01-09" && band.end >= "2026-01-09"), false)
})

test("overlapping family concepts collapse into one label", () => {
  const seals = [
    ...crowd("机器人概念", 2, 8, 10),
    ...crowd("人形机器人", 5, 12, 10),
  ]
  seals.push({ date: dates[6] ?? "", code: "L1", name: "锋龙股份", streak: 9, themes: ["机器人概念"] })
  seals.push({ date: dates[9] ?? "", code: "L2", name: "泰尔股份", streak: 8, themes: ["人形机器人"] })
  const bands = buildMainlineBands(dates, seals)
  assert.equal(bands.length, 1)
  assert.equal(bands[0]?.name, "机器人")
  assert.ok((bands[0]?.start ?? "") <= (dates[6] ?? ""))
  assert.ok((bands[0]?.end ?? "") >= (dates[9] ?? ""))
})
