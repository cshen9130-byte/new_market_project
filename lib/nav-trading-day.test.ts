import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { countChinaTradingDaysInclusive, sinceInceptionTradingDays } from "./nav-trading-day"

describe("since-inception annualization window", () => {
  it("keeps the observed span when the series already starts at 成立日", () => {
    assert.equal(
      sinceInceptionTradingDays("2026-09-01", "2026-12-10", "2026-09-01"),
      countChinaTradingDaysInclusive("2026-09-01", "2026-12-10"),
    )
  })

  it("does not annualize a late stub as if the fund were only two weeks old", () => {
    // 铭泓泰德日立 SEG576: 成立 2026-09-01, first stored NAV 2026-11-23, +9.56% by 2026-12-10.
    const observed = countChinaTradingDaysInclusive("2026-11-23", "2026-12-10")
    const life = sinceInceptionTradingDays("2026-11-23", "2026-12-10", "2026-09-01")
    assert.equal(observed, 14)
    assert.ok(life > observed)

    const ret = 1.0961 / 1.0005 - 1
    const stubAnn = Math.pow(1 + ret, 252 / observed) - 1
    const lifeAnn = Math.pow(1 + ret, 252 / life) - 1
    assert.ok(stubAnn > 4)
    assert.ok(lifeAnn < 0.6)
    assert.ok(lifeAnn > 0.2)
  })

  it("ignores a 成立日 that is not before the first NAV", () => {
    assert.equal(
      sinceInceptionTradingDays("2026-11-23", "2026-12-10", "2026-12-01"),
      countChinaTradingDaysInclusive("2026-11-23", "2026-12-10"),
    )
    assert.equal(
      sinceInceptionTradingDays("2026-11-23", "2026-12-10", null),
      countChinaTradingDaysInclusive("2026-11-23", "2026-12-10"),
    )
  })
})
