/**
 *   npx tsx --test lib/server/index-spot-realtime.test.ts
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { parseTencentIndexQuotes } from "./index-spot-realtime"

const SAMPLE = [
  'v_sh000016="1~上证50~000016~2820.38~2822.08~2822.20~43668114~0~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~~20261208153527~-1.70~-0.06~";',
  'v_sh000905="1~中证500~000905~6523.39~6354.94~6353.58~1~0~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~~20261208152948~168.45~2.65~";',
  'v_sh000852="1~中证1000~000852~6175.06~5980.25~5982.48~1~0~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~0.00~0~~20261208152945~194.81~3.26~";',
].join("\n")

describe("parseTencentIndexQuotes", () => {
  it("reads the last print, not the previous close", () => {
    const quotes = parseTencentIndexQuotes(SAMPLE)
    assert.equal(quotes.get("sh000016")?.last, 2820.38)
    assert.equal(quotes.get("sh000016")?.preClose, 2822.08)
    assert.equal(quotes.get("sh000016")?.date, "2026-12-08")
    assert.equal(quotes.get("sh000905")?.last, 6523.39)
    assert.equal(quotes.get("sh000905")?.preClose, 6354.94)
    assert.equal(quotes.get("sh000852")?.last, 6175.06)
    assert.equal(quotes.get("sh000852")?.date, "2026-12-08")
    assert.equal(quotes.get("sh000852")?.time, "15:29:45")
  })
})
