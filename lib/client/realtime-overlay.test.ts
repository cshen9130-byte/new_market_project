/**
 *   npx tsx --test lib/client/realtime-overlay.test.ts lib/server/index-spot-realtime.test.ts
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { chartAnnualizedBasisPct } from "./cffex-expiry"
import { shanghaiWallDay, spotCloseForBasis } from "./realtime-overlay"

function wall(ymd: string, hm = "00:00:00") {
  const [year, month, date] = ymd.split("-").map(Number)
  const [hour, minute] = hm.split(":").map(Number)
  return Math.floor(Date.UTC(year, month - 1, date, hour, minute, 0) / 1000)
}

describe("spotCloseForBasis", () => {
  const yesterday = wall("2026-12-07")
  const today = wall("2026-12-08", "15:00:00")

  it("does not annualize today's futures against yesterday's index close", () => {
    const spot = spotCloseForBasis({ price: null }, [{ time: yesterday, close: 6354.942 }], "2026-12-08")
    assert.equal(spot, null)
    const falsePremium = chartAnnualizedBasisPct(6441, 6354.942, 38)
    assert.ok(falsePremium != null && falsePremium > 13 && falsePremium < 13.1)
  })

  it("keeps a same-session index print", () => {
    const fromLive = spotCloseForBasis(
      { price: 6523.392, date: "2026-12-08" },
      [{ time: yesterday, close: 6354.942 }],
      "2026-12-08",
    )
    assert.equal(fromLive, 6523.392)
    const fromBar = spotCloseForBasis({ price: null }, [{ time: today, close: 6523.392 }], "2026-12-08")
    assert.equal(fromBar, 6523.392)
    assert.equal(shanghaiWallDay(today), "2026-12-08")
  })

  it("matches the 2026-12-08 far-month close, not the false premium", () => {
    const ic = chartAnnualizedBasisPct(6441, 6523.392, 38)
    const im = chartAnnualizedBasisPct(6119.8, 6175.0593, 38)
    assert.ok(ic != null && ic < -12 && ic > -12.2, `IC ${ic}`)
    assert.ok(im != null && im < -8.5 && im > -8.7, `IM ${im}`)
  })
})
