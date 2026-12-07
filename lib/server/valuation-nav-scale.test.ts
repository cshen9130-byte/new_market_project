/**
 *   npx tsx --test lib/server/valuation-nav-scale.test.ts
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  parentSeriesKeepsDividendGapOverUnitValuation,
  valuationScaleMismatchesSeries,
  valuationTipIsNotAfterSeries,
} from "./valuation-nav-scale"

describe("valuationTipIsNotAfterSeries", () => {
  it("treats an older custody mark as behind the platform tip", () => {
    const series = [
      { price_date: "2026-01-30", nav: "1.0713" },
      { price_date: "2026-09-24", nav: "1.1550" },
    ]
    const valuation = [{ price_date: "2026-02-02", nav: "1.0787" }]
    assert.equal(valuationTipIsNotAfterSeries(series, valuation), true)
    assert.equal(valuationScaleMismatchesSeries(series, valuation), false)
  })

  it("does not treat a newer valuation tip as behind", () => {
    const series = [{ price_date: "2026-07-03", nav: "1.7062" }]
    const valuation = [{ price_date: "2026-08-31", nav: "1.6153" }]
    assert.equal(valuationTipIsNotAfterSeries(series, valuation), false)
  })
})

describe("parentSeriesKeepsDividendGapOverUnitValuation", () => {
  it("keeps 俊丹鹰击一号 复权 when FOF holdings are unit-only", () => {
    assert.equal(parentSeriesKeepsDividendGapOverUnitValuation(
      "SBAK10",
      [{ nav: "1.0684", cumulative_nav: "1.3834", cum_nav_withdrawal: "1.3455" }],
      [{ nav: "1.0287", cumulative_nav: null }],
    ), true)
  })

  it("still lets a share-class page replace parent-scale type6", () => {
    assert.equal(parentSeriesKeepsDividendGapOverUnitValuation(
      "VN917B",
      [{ nav: "1.7854", cumulative_nav: "1.90", cum_nav_withdrawal: "1.85" }],
      [{ nav: "1.7034", cumulative_nav: null }],
    ), false)
  })

  it("does not protect a parent series that has no dividend gap", () => {
    assert.equal(parentSeriesKeepsDividendGapOverUnitValuation(
      "SBAK10",
      [{ nav: "1.0287", cumulative_nav: "1.0287", cum_nav_withdrawal: "1.0287" }],
      [{ nav: "1.0200", cumulative_nav: null }],
    ), false)
  })
})
