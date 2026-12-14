import assert from "node:assert/strict"
import test from "node:test"
import {
  bareExchangeEtfCode,
  metricsFromAdjustedBars,
  parseSinaCloses,
  parseSuggestFunds,
} from "./listed-public-fund"

const SUGGEST_510880 = {
  Datas: [
    {
      CODE: "510880",
      NAME: "红利ETF华泰柏瑞",
      FundBaseInfo: {
        SHORTNAME: "红利ETF华泰柏瑞",
        JJGS: "华泰柏瑞基金",
        FSRQ: "2026-12-11",
        DWJZ: 3.41,
      },
    },
    {
      CODE: "000001",
      NAME: "华夏成长混合",
      FundBaseInfo: { SHORTNAME: "华夏成长混合", JJGS: "华夏基金", FSRQ: "2026-12-11" },
    },
  ],
}

test("510880 is an exchange ETF code, an open-end fund code is not", () => {
  assert.equal(bareExchangeEtfCode("510880"), "510880")
  assert.equal(bareExchangeEtfCode("510880.SH"), "510880")
  assert.equal(bareExchangeEtfCode(" 510880.sz "), "510880")
  assert.equal(bareExchangeEtfCode("000001"), null)
})

test("fund suggest keeps 红利ETF华泰柏瑞 and drops the open-end fund", () => {
  const hits = parseSuggestFunds(SUGGEST_510880, "510880")
  assert.equal(hits.length, 1)
  assert.equal(hits[0]?.code, "510880")
  assert.equal(hits[0]?.name, "红利ETF华泰柏瑞")
  assert.equal(hits[0]?.company, "华泰柏瑞基金")
  assert.equal(hits[0]?.navDate, "2026-12-11")
})

test("name search still matches 红利ETF华泰柏瑞", () => {
  const hits = parseSuggestFunds(SUGGEST_510880, "红利ETF")
  assert.equal(hits.length, 1)
  assert.equal(hits[0]?.name, "红利ETF华泰柏瑞")
})

test("sina closes parse date and close", () => {
  assert.deepEqual(parseSinaCloses([
    { day: "2026-12-14", close: "3.464" },
    { day: "2025-12-31", close: "3.100" },
    { day: "bad" },
  ]), [
    { date: "2025-12-31", close: 3.1 },
    { date: "2026-12-14", close: 3.464 },
  ])
})

test("picker metrics use the cutoff and the prior year-end close", () => {
  const metrics = metricsFromAdjustedBars(
    [
      { date: "2024-01-02", close: 2 },
      { date: "2025-12-31", close: 4 },
      { date: "2026-06-01", close: 5 },
      { date: "2026-12-14", close: 8 },
    ],
    "2026-06-01",
  )
  assert.equal(metrics.latest_nav_date, "2026-06-01")
  assert.equal(metrics.inception_date, "2024-01-02")
  assert.equal(metrics.ret_ytd, "25")
})
