/**
 *   npx tsx --test lib/server/eastmoney-futures-book.test.ts
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { eastmoneyQuoteIds, parseEastmoneyFuturesQt } from "./eastmoney-futures-book"

const CFFEX_QT = {
  p: 2739.8,
  o: 2754.6,
  h: 2756.8,
  l: 2739.0,
  vol: 6020,
  ccl: 20925,
  fzjsj: 2753.4,
  rzjsj: 2753.4,
  j: 2746.1,
  jysj: 113000,
  utime: 1798083000,
  mrj: 2739.4,
  mrl: 1,
  mcj: 2739.6,
  mcl: 2,
  mmpjg: [0.0, 0.0, 0.0, 0.0, 2739.6, 2739.4, 0.0, 0.0, 0.0, 0.0],
  mmpl: [0, 0, 0, 0, 2, 1, 0, 0, 0, 0],
}

describe("eastmoneyQuoteIds", () => {
  it("maps Sina continuous IH0 to Eastmoney main contract IHM", () => {
    assert.deepEqual(eastmoneyQuoteIds("IH0"), ["ihm", "ih0"])
    assert.deepEqual(eastmoneyQuoteIds("if0"), ["ifm", "if0"])
  })

  it("keeps listed CFFEX months", () => {
    assert.deepEqual(eastmoneyQuoteIds("IH2701"), ["ih2701", "ih701"])
  })
})

describe("parseEastmoneyFuturesQt", () => {
  it("reads a CFFEX last print, volume, and L1 book", () => {
    const tick = parseEastmoneyFuturesQt(CFFEX_QT, "IH2701")
    assert.equal(tick?.last, 2739.8)
    assert.equal(tick?.volume, 6020)
    assert.equal(tick?.open, 2754.6)
    assert.equal(tick?.pre_settlement, 2753.4)
    assert.equal(tick?.bid, 2739.4)
    assert.equal(tick?.ask, 2739.6)
    assert.equal(tick?.update_time, "11:30:00")
    assert.equal(tick?.trade_date, "2026-12-24")
  })
})
