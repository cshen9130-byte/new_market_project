/**
 *   npx tsx --test lib/ma/weekly-review-ytd.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import { ytdAnchorDate, ytdReturnFromValues, ytdReturnOnSeries, type YtdNavPoint } from "./weekly-review-ytd"

const point = (nav_date: string, value: number): YtdNavPoint => ({ nav_date, value })

test("anchor is 31 Dec of the previous calendar year", () => {
  assert.equal(ytdAnchorDate("2026-11-27"), "2025-12-31")
  assert.equal(ytdAnchorDate("2026-01-05"), "2025-12-31")
})

test("今年以来 uses the last value on or before year-end, not 近一年", () => {
  const points = [
    point("2025-11-27", 0.8),
    point("2025-12-26", 1),
    point("2026-06-30", 1.1),
    point("2026-11-27", 1.2),
  ]
  const ytd = ytdReturnFromValues(points, "2026-11-27")
  assert.ok(ytd != null && Math.abs(ytd - 0.2) < 1e-12)
  assert.ok(Math.abs(ytd - (1.2 / 0.8 - 1)) > 0.1)
})

test("a product with no NAV before this year stays empty", () => {
  assert.equal(ytdReturnFromValues([
    point("2026-03-02", 1),
    point("2026-11-27", 1.1),
  ], "2026-11-27"), null)
})

test("a year-end hole longer than 45 days stays empty", () => {
  assert.equal(ytdReturnFromValues([
    point("2025-10-01", 1),
    point("2026-11-27", 1.1),
  ], "2026-11-27"), null)
})

test("a share-class jump does not become 今年以来", () => {
  assert.equal(ytdReturnFromValues([
    point("2025-12-31", 1),
    point("2026-01-05", 1.8),
    point("2026-11-27", 1.9),
  ], "2026-11-27"), null)
})

test("early January still measures from the previous year-end", () => {
  const ytd = ytdReturnFromValues([
    point("2025-12-31", 1),
    point("2026-01-06", 1.01),
  ], "2026-01-06")
  assert.ok(ytd != null && Math.abs(ytd - 0.01) < 1e-12)
})

test("excess series uses the same year-end window", () => {
  const ytd = ytdReturnOnSeries(
    ["2025-11-27", "2025-12-31", "2026-11-27"],
    [1, 1.1, 1.32],
    "2026-11-27",
  )
  assert.ok(ytd != null && Math.abs(ytd - 0.2) < 1e-12)
})
