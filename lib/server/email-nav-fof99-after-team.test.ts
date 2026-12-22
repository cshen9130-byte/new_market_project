import assert from "node:assert/strict"
import test from "node:test"
import {
  appendEmailAfterSeriesTip,
  appendFof99AfterSeriesTip,
  mergeLegacyWithTeamNav,
  seriesHasStrayTailHole,
  type EmailNavPoint,
  type LegacyNavRow,
} from "./email-nav-query"
import { mergeManagedProductDetailNav } from "./managed-product-nav-seed"

function row(
  date: string,
  unit: number,
  origin: LegacyNavRow["legacy_origin"] = "platform",
): LegacyNavRow {
  const text = unit.toFixed(4)
  return {
    price_date: date,
    nav: text,
    cum_nav_withdrawal: text,
    cumulative_nav: text,
    price_change: "",
    legacy_origin: origin,
  }
}

function email(date: string, unit: number): EmailNavPoint {
  const text = unit.toFixed(4)
  return { price_date: date, nav: text, cumulative_nav: text, adjusted_nav: text }
}

test("火富牛 fills dates after a stopped team series", () => {
  const team = [
    row("2026-10-09", 1.4069),
    row("2026-10-16", 1.4062),
  ]
  const fof = [
    row("2026-10-16", 1.4062, "fof99"),
    row("2026-10-23", 1.4083, "fof99"),
    row("2026-10-30", 1.4111, "fof99"),
    row("2026-12-11", 1.4281, "fof99"),
  ]
  const merged = appendFof99AfterSeriesTip(team, fof)
  assert.deepEqual(
    merged.map((item) => `${item.price_date.slice(0, 10)}=${parseFloat(item.nav).toFixed(4)}`),
    ["2026-10-09=1.4069", "2026-10-16=1.4062", "2026-10-23=1.4083", "2026-10-30=1.4111", "2026-12-11=1.4281"],
  )
})

test("火富牛 does not fill dates inside the team window", () => {
  const team = mergeLegacyWithTeamNav(
    [row("2026-10-02", 1.4, "fof99")],
    [row("2026-10-09", 1.4069), row("2026-10-16", 1.4062)],
  )
  const fof = [
    row("2026-10-12", 1.407, "fof99"),
    row("2026-10-23", 1.4083, "fof99"),
  ]
  const merged = appendFof99AfterSeriesTip(team, fof)
  const dates = merged.map((item) => item.price_date.slice(0, 10))
  assert.equal(dates.includes("2026-10-12"), false)
  assert.equal(dates.includes("2026-10-23"), true)
})

test("email after the team tip still wins over 火富牛 on the same later date", () => {
  const team = [row("2026-10-16", 1.4062)]
  const withEmail = appendEmailAfterSeriesTip(team, [email("2026-10-30", 1.42)])
  const merged = appendFof99AfterSeriesTip(
    withEmail,
    [
      row("2026-10-23", 1.4083, "fof99"),
      row("2026-10-30", 1.4111, "fof99"),
      row("2026-11-06", 1.4127, "fof99"),
    ],
    null,
    "2026-10-16",
  )
  const byDate = new Map(merged.map((item) => [item.price_date.slice(0, 10), parseFloat(item.nav)]))
  assert.equal(byDate.get("2026-10-23"), 1.4083)
  assert.equal(byDate.get("2026-10-30"), 1.42)
  assert.equal(byDate.get("2026-11-06"), 1.4127)
})

test("a stray later tip does not hide 火富牛 weeks inside the hole", () => {
  const series = [
    row("2026-10-09", 1.4069),
    row("2026-10-16", 1.4062),
    row("2026-12-11", 1.4281),
  ]
  assert.equal(seriesHasStrayTailHole(series), true)
  const merged = appendFof99AfterSeriesTip(series, [
    row("2026-10-23", 1.4083, "fof99"),
    row("2026-10-30", 1.4111, "fof99"),
    row("2026-12-11", 1.4281, "fof99"),
  ])
  const dates = merged.map((item) => item.price_date.slice(0, 10))
  assert.deepEqual(dates, ["2026-10-09", "2026-10-16", "2026-10-23", "2026-10-30", "2026-12-11"])
})

test("a later 火富牛 unit far from the team tip is left off", () => {
  const team = [row("2026-10-16", 1.4062)]
  const merged = appendFof99AfterSeriesTip(team, [row("2026-10-23", 0.7, "fof99")])
  assert.deepEqual(merged.map((item) => item.price_date.slice(0, 10)), ["2026-10-16"])
})

test("seed-path funds also take 火富牛 after the seed and team tip", () => {
  const seed = [row("2026-09-04", 1.52), row("2026-09-10", 1.521)]
  const team = [
    {
      price_date: "2026-10-13",
      nav: "1.5300",
      cumulative_nav: "1.5300",
      adjusted_nav: "1.5300",
    },
  ]
  const merged = mergeManagedProductDetailNav(seed, team, [
    row("2026-09-10", 1.521, "fof99"),
    row("2026-10-13", 1.53, "fof99"),
    row("2026-12-09", 1.5224, "fof99"),
    row("2026-12-21", 1.53, "fof99"),
  ])
  const dates = merged.map((item) => item.price_date.slice(0, 10))
  assert.equal(dates.includes("2026-12-09"), true)
  assert.equal(dates.includes("2026-12-21"), true)
  assert.equal(dates.at(-1), "2026-12-21")
})
