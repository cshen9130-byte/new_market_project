/**
 *   npx tsx --test lib/ma/index-valuation.test.ts
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { enrichValuation, valuationLabel, type ValuationPoint } from "./index-valuation"

function monthEnds(count: number, startYear: number): string[] {
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    const year = startYear + Math.floor(i / 12)
    const month = (i % 12) + 1
    out.push(new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10))
  }
  return out
}

function point(date: string, pe: number | null, extra: Partial<ValuationPoint> = {}): ValuationPoint {
  return {
    date,
    close: null,
    pe_ttm: pe,
    pe_equal: null,
    pb: pe == null ? null : pe / 10,
    pb_equal: null,
    ...extra,
  }
}

describe("valuationLabel", () => {
  it("maps percentile bands, with 20 and 80 on the outer labels", () => {
    assert.equal(valuationLabel(null), "—")
    assert.equal(valuationLabel(20), "低估")
    assert.equal(valuationLabel(20.1), "偏低")
    assert.equal(valuationLabel(50), "适中")
    assert.equal(valuationLabel(79.9), "偏高")
    assert.equal(valuationLabel(80), "高估")
  })
})

describe("enrichValuation", () => {
  it("needs 12 observations and ranks the latest point inside the sample", () => {
    const short = monthEnds(11, 2020).map((date, i) => point(date, i + 1))
    const shortLast = enrichValuation(short, "weighted", "all").at(-1)
    assert.equal(shortLast?.pe_pct, null)
    assert.equal(shortLast?.pe_n, 11)

    const rising = monthEnds(12, 2020).map((date, i) => point(date, i + 1))
    const top = enrichValuation(rising, "weighted", "all").at(-1)
    assert.equal(top?.pe_pct, 100)
    assert.equal(top?.pb_pct, 100)

    const trough = monthEnds(12, 2020).map((date, i) => point(date, i === 11 ? 1 : 10))
    const bottom = enrichValuation(trough, "weighted", "all").at(-1)
    assert.ok(bottom?.pe_pct != null && Math.abs(bottom.pe_pct - (1 / 12) * 100) < 1e-9)
  })

  it("drops observations outside the trailing window and ignores input order", () => {
    const recent = monthEnds(12, 2020).map((date) => point(date, 10))
    const rows = [point("2005-01-31", 50), ...recent].reverse()
    const all = enrichValuation(rows, "weighted", "all").at(-1)
    const five = enrichValuation(rows, "weighted", "5y").at(-1)
    assert.equal(all?.date, "2020-12-31")
    assert.ok(all?.pe_pct != null && Math.abs(all.pe_pct - (12 / 13) * 100) < 1e-9)
    assert.equal(all?.pe_n, 13)
    assert.equal(five?.pe_pct, 100)
    assert.equal(five?.pe_n, 12)
  })

  it("uses the equal-weight series when that weighting is selected", () => {
    const rows = monthEnds(12, 2020).map((date, i) =>
      point(date, 10, { pe_equal: i + 1, pb_equal: i + 1 }),
    )
    const last = enrichValuation(rows, "equal", "all").at(-1)
    assert.equal(last?.pe, 12)
    assert.equal(last?.pe_pct, 100)
    assert.equal(enrichValuation(rows, "weighted", "all").at(-1)?.pe, 10)
  })
})
