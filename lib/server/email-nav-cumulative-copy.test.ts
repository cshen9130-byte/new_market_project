import assert from "node:assert/strict"
import test from "node:test"
import { planCopiedCumulativeRepairs } from "./email-nav-copied-cumulative"
import {
  mergeNavSeriesWithEmail,
  unitFromCopiedCumulative,
  type EmailNavPoint,
  type LegacyNavRow,
} from "./email-nav-query"

function legacy(date: string, unit: number, cum: number, adj: number): LegacyNavRow {
  return {
    price_date: date,
    nav: unit.toFixed(6),
    cum_nav_withdrawal: cum.toFixed(6),
    cumulative_nav: adj.toFixed(6),
    price_change: "",
    legacy_origin: "platform",
  }
}

function copiedCum(date: string, cum: number): EmailNavPoint {
  const text = cum.toFixed(4)
  return { price_date: date, nav: text, cumulative_nav: text, adjusted_nav: text }
}

test("SN3221 history file that repeats 累计 does not spike 复权 on a down week", () => {
  const platform = [
    legacy("2020-09-03", 1.2317, 1.7054, 1.842899),
    legacy("2020-09-04", 1.2076, 1.6813, 1.80684),
    legacy("2020-09-07", 1.2099, 1.6836, 1.810281),
    legacy("2020-10-09", 1.2051, 1.6788, 1.803099),
    legacy("2020-10-12", 1.2137, 1.6874, 1.815967),
    legacy("2021-05-13", 1.2164, 2.0124, 2.387691),
    legacy("2021-05-14", 1.1864, 1.9824, 2.328804),
    legacy("2021-05-17", 1.1897, 1.9857, 2.335281),
    legacy("2021-06-03", 1.1301, 1.9261, 2.218291),
    legacy("2021-06-04", 1.1071, 1.9031, 2.173144),
    legacy("2021-06-07", 1.0979, 1.8939, 2.155085),
  ]
  const email = [
    copiedCum("2020-09-04", 1.6813),
    copiedCum("2020-10-09", 1.6788),
    copiedCum("2021-05-14", 1.9824),
    copiedCum("2021-06-04", 1.9031),
  ]
  const merged = mergeNavSeriesWithEmail(platform, email)
  const byDate = new Map(merged.map((row) => [row.price_date.slice(0, 10), row]))
  const expectAdj: Record<string, number> = {
    "2020-09-04": 1.80684,
    "2020-10-09": 1.803099,
    "2021-05-14": 2.328804,
    "2021-06-04": 2.173144,
  }
  for (const [date, adj] of Object.entries(expectAdj)) {
    const row = byDate.get(date)
    assert.ok(row, date)
    assert.ok(Math.abs(parseFloat(row.cumulative_nav) - adj) < 0.001, `${date} adj ${row.cumulative_nav}`)
    assert.ok(parseFloat(row.nav) < 1.3, `${date} unit stayed on the platform scale, got ${row.nav}`)
  }
})

test("a real email with its own 单位 and 累计 still replaces the platform row", () => {
  const platform = [
    legacy("2026-12-04", 1.3513, 2.6335, 3.987871),
    legacy("2026-12-09", 1.3513, 2.6335, 3.987871),
  ]
  const email: EmailNavPoint[] = [{
    price_date: "2026-12-09",
    nav: "1.1574",
    cumulative_nav: "2.6396",
    adjusted_nav: "2.6396",
  }]
  const merged = mergeNavSeriesWithEmail(platform, email)
  const row = merged.find((item) => item.price_date.slice(0, 10) === "2026-12-09")
  assert.ok(row)
  assert.ok(Math.abs(parseFloat(row.nav) - 1.1574) < 0.001)
  assert.ok(Math.abs(parseFloat(row.cum_nav_withdrawal) - 2.6396) < 0.001)
})

test("SN3221 history that stored 累计 as 单位 fills the weeks the platform does not have", () => {
  const platform = [
    legacy("2026-05-22", 1.2301, 2.5123, 3.630194),
    legacy("2026-05-29", 1.2, 2.4822, 3.541365),
    legacy("2026-09-04", 1.256, 2.5382, 3.706629),
  ]
  const email: EmailNavPoint[] = [
    copiedCum("2026-06-05", 2.4871),
    copiedCum("2026-06-12", 2.4822),
    copiedCum("2026-08-21", 2.5321),
    copiedCum("2026-08-28", 2.5189),
  ]
  const merged = mergeNavSeriesWithEmail(platform, email)
  const byDate = new Map(merged.map((row) => [row.price_date.slice(0, 10), row]))
  const expectUnit: Record<string, number> = {
    "2026-05-29": 1.2,
    "2026-06-05": 1.2049,
    "2026-06-12": 1.2,
    "2026-08-21": 1.2499,
    "2026-08-28": 1.2367,
    "2026-09-04": 1.256,
  }
  for (const [date, unit] of Object.entries(expectUnit)) {
    const row = byDate.get(date)
    assert.ok(row, date)
    assert.ok(Math.abs(parseFloat(row.nav) - unit) < 0.001, `${date} unit ${row.nav}`)
  }
  const june = byDate.get("2026-06-05")
  assert.ok(june)
  assert.ok(Math.abs(parseFloat(june.cum_nav_withdrawal) - 2.4871) < 0.001)
  assert.ok(parseFloat(june.cumulative_nav) < 4.2, `复权 stayed chained, got ${june.cumulative_nav}`)
  assert.ok(parseFloat(june.cumulative_nav) > parseFloat(june.cum_nav_withdrawal))
})

test("stored history rows copy 累计 into 单位 only inside the dividend-gap window", () => {
  const planned = planCopiedCumulativeRepairs([
    {
      id: 1,
      product_code: "SN3221",
      fund_name: null,
      nav_date: "2026-09-04",
      nav: 1.256,
      cumulative_nav: 2.5382,
    },
    {
      id: 2,
      product_code: "SN3221",
      fund_name: null,
      nav_date: "2026-06-05",
      nav: 2.4871,
      cumulative_nav: 2.4871,
    },
    {
      id: 3,
      product_code: "SN3221",
      fund_name: null,
      nav_date: "2018-01-05",
      nav: 1.4,
      cumulative_nav: 1.4,
    },
  ])
  const june = planned.find((row) => row.id === 2)
  assert.ok(june)
  assert.ok(Math.abs(june.nav - 1.2049) < 0.001, `june unit ${june?.nav}`)
  assert.equal(planned.find((row) => row.id === 3), undefined)
})

test("a history value that is not the previous 累计 is not rewritten into a fake unit", () => {
  const prev = legacy("2026-05-29", 1.2, 2.4822, 3.541365)
  assert.equal(unitFromCopiedCumulative(prev, 1.22, 1.22), null)
  assert.equal(unitFromCopiedCumulative(prev, 9.5, 9.5), null)
})

test("an all-equal email that is not the platform 累计 still overlays", () => {
  const platform = [
    legacy("2024-06-25", 1.2, 1.68, 1.84),
    legacy("2024-06-26", 1.2, 1.68, 1.84),
  ]
  const email = [copiedCum("2024-06-26", 1.25)]
  const merged = mergeNavSeriesWithEmail(platform, email)
  const row = merged.find((item) => item.price_date.slice(0, 10) === "2024-06-26")
  assert.ok(row)
  assert.ok(Math.abs(parseFloat(row.nav) - 1.25) < 0.001, `unit ${row.nav}`)
})
