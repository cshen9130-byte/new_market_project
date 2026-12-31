/**
 *   npx tsx --test lib/fund-compare-drawdown.test.ts
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { computeExcessReturnSeries } from "./fund-compare-drawdown"

describe("computeExcessReturnSeries", () => {
  it("subtracts the benchmark on matching dates", () => {
    const excess = computeExcessReturnSeries(
      [{ d: "2026-06-05", v: 1.2 }, { d: "2026-06-12", v: 2.0 }],
      [{ d: "2026-06-05", v: 0.5 }, { d: "2026-06-12", v: 0.8 }],
    )
    assert.deepEqual(excess, [
      { d: "2026-06-05", v: 0.7 },
      { d: "2026-06-12", v: 1.2 },
    ])
  })

  it("uses the latest benchmark on or before a fund date when weekly samples land on different days", () => {
    const excess = computeExcessReturnSeries(
      [{ d: "2026-06-04", v: 1.0 }, { d: "2026-06-11", v: 1.5 }],
      [{ d: "2026-06-05", v: 0.4 }, { d: "2026-06-12", v: 0.9 }],
    )
    assert.deepEqual(excess, [
      { d: "2026-06-11", v: 1.1 },
    ])
  })
})
