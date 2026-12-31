/**
 *   npx tsx --test lib/ma/national-team-fingerprints.test.ts
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildEtfSplit,
  buildFingerprintSeries,
  buildStackedSplit,
  indexFamily,
  type EtfShareRow,
} from "./national-team-fingerprints"
import {
  classifyNationalTeamHolder,
  isFundHolderReportDate,
  isHuijinHolder,
  isQuarterReportDate,
} from "./national-team-holders"

function row(date: string, tsCode: string, name: string, shares: number, px = 4): EtfShareRow {
  return { date, tsCode, name, shares, px }
}

describe("national-team fingerprints", () => {
  it("classifies index families and named holders", () => {
    assert.equal(indexFamily("沪深300ETF华泰柏瑞"), "沪深300")
    assert.equal(indexFamily("中证A500ETF南方"), "中证A500")
    assert.equal(indexFamily("中国A50ETF易方达"), "中证A50")
    assert.equal(classifyNationalTeamHolder("中央汇金投资有限责任公司")?.id, "huijin")
    assert.equal(classifyNationalTeamHolder("中央汇金资产管理有限责任公司")?.id, "huijin_am")
    assert.equal(isHuijinHolder("中央汇金投资有限责任公司"), true)
    assert.equal(classifyNationalTeamHolder("中国人寿保险股份有限公司"), null)
    assert.equal(isFundHolderReportDate("2025-12-31"), true)
    assert.equal(isFundHolderReportDate("2026-06-18"), false)
    assert.equal(isQuarterReportDate("2026-09-30"), true)
    assert.equal(isQuarterReportDate("2019-01-02"), false)
  })

  it("counts same-index creations and marks contra-trend days", () => {
    const rows: EtfShareRow[] = [
      row("2026-01-05", "510300.SH", "沪深300ETF华泰柏瑞", 100),
      row("2026-01-05", "510310.SH", "沪深300ETF易方达", 80),
      row("2026-01-05", "159919.SZ", "沪深300ETF嘉实", 70),
      row("2026-01-05", "510330.SH", "沪深300ETF华夏", 60),
      row("2026-01-05", "510050.SH", "上证50ETF华夏", 50),
      row("2026-01-06", "510300.SH", "沪深300ETF华泰柏瑞", 110),
      row("2026-01-06", "510310.SH", "沪深300ETF易方达", 88),
      row("2026-01-06", "159919.SZ", "沪深300ETF嘉实", 76),
      row("2026-01-06", "510330.SH", "沪深300ETF华夏", 66),
      row("2026-01-06", "510050.SH", "上证50ETF华夏", 49),
    ]
    const series = buildFingerprintSeries(rows, [
      { date: "2026-01-05", close: 4000 },
      { date: "2026-01-06", close: 3920 },
    ])
    assert.equal(series.length, 1)
    assert.equal(series[0].date, "2026-01-06")
    assert.equal(series[0].families["沪深300"].up, 4)
    assert.equal(series[0].families["沪深300"].n, 4)
    assert.equal(series[0].families["上证50"].down, 1)
    assert.equal(series[0].sync_csi300, true)
    assert.equal(series[0].contra, true)
    assert.ok((series[0].pool_net ?? 0) > 0)
  })

  it("splits one day by ETF and stacks the window", () => {
    const rows: EtfShareRow[] = [
      row("2026-01-05", "510300.SH", "沪深300ETF华泰柏瑞", 100, 4),
      row("2026-01-05", "510050.SH", "上证50ETF华夏", 50, 3),
      row("2026-01-06", "510300.SH", "沪深300ETF华泰柏瑞", 110, 4),
      row("2026-01-06", "510050.SH", "上证50ETF华夏", 48, 3),
    ]
    const split = buildEtfSplit(rows, "2026-01-06")
    assert.equal(split[0].ts_code, "510300.SH")
    assert.equal(split[0].share_chg, 10)
    assert.equal(split[1].ts_code, "510050.SH")
    const stacked = buildStackedSplit(rows, 1)
    assert.deepEqual(stacked.dates, ["2026-01-06"])
    assert.equal(stacked.series[0].key, "510300.SH")
    assert.equal(stacked.series.at(-1)?.key, "other")
  })

  it("ignores a share gap that skips a session", () => {
    const rows: EtfShareRow[] = [
      row("2026-01-05", "510300.SH", "沪深300ETF华泰柏瑞", 100),
      row("2026-01-06", "510050.SH", "上证50ETF华夏", 50),
      row("2026-01-07", "510300.SH", "沪深300ETF华泰柏瑞", 130),
      row("2026-01-07", "510050.SH", "上证50ETF华夏", 55),
    ]
    const series = buildFingerprintSeries(rows, [])
    const day = series.find((p) => p.date === "2026-01-07")
    assert.ok(day)
    assert.equal(day?.pool_n, 1)
    assert.equal(day?.families["上证50"].up, 1)
  })
})
