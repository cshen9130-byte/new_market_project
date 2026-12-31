/**
 *   npx tsx --test lib/ma/national-team-intraday.test.ts
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildNationalTeamIntradaySession,
  isAdjacentSessionTime,
  sessionTimes,
  type IntradayEtfSession,
  type IntradayMinuteBar,
} from "./national-team-intraday"

function bar(time: string, close: number, amount: number, largeNet: number | null = null): IntradayMinuteBar {
  return { time, close, amount, volume: amount / Math.max(close, 0.01), largeNet, mainNet: largeNet }
}

function fillSession(
  overrides: Record<string, Partial<IntradayMinuteBar> & { amount?: number; close?: number; largeNet?: number | null }>,
  baseAmount = 8_000_000,
  baseClose = 4,
): IntradayMinuteBar[] {
  return sessionTimes().map((time) => {
    const extra = overrides[time] ?? {}
    return bar(
      time,
      extra.close ?? baseClose,
      extra.amount ?? baseAmount,
      extra.largeNet === undefined ? null : extra.largeNet,
    )
  })
}

function etf(tsCode: string, name: string, group: string, bars: IntradayMinuteBar[]): IntradayEtfSession {
  return { tsCode, name, group, prevClose: 4, bars }
}

describe("session clock", () => {
  it("breaks a consecutive streak across the lunch close", () => {
    assert.equal(isAdjacentSessionTime("10:12", "10:13"), true)
    assert.equal(isAdjacentSessionTime("11:30", "13:00"), false)
  })
})

describe("buildNationalTeamIntradaySession", () => {
  it("flags consecutive large-order buying after the open", () => {
    const overrides: Record<string, { largeNet: number; amount: number; close: number }> = {}
    for (const time of ["10:12", "10:13", "10:14", "10:15", "10:16", "10:17"]) {
      overrides[time] = { largeNet: 6_000_000, amount: 20_000_000, close: 4.01 }
    }
    const bars = fillSession(overrides).map((row) => ({ ...row, largeNet: row.largeNet ?? 0, mainNet: row.mainNet ?? 0 }))
    const session = buildNationalTeamIntradaySession({
      date: "2026-12-30",
      etfs: [etf("510300.SH", "沪深300ETF华泰柏瑞", "沪深300", bars)],
      indexBars: sessionTimes().map((time) => ({ time, close: 3900 })),
      indexPrevClose: 3900,
    })
    const hit = session.events.find((e) => e.type === "consecutive_large_buy")
    assert.ok(hit)
    assert.equal(hit?.start, "10:12")
    assert.equal(hit?.end, "10:17")
    assert.equal(session.summary.hasFlow, true)
  })

  it("flags a volume surge around 14:00 across several 宽基 ETFs", () => {
    const surge: Record<string, { amount: number; close: number }> = {}
    for (const time of sessionTimes()) {
      if (time >= "13:50" && time <= "14:15") surge[time] = { amount: 20_000_000, close: 4.02 }
    }
    const names = [
      ["510300.SH", "沪深300ETF华泰柏瑞", "沪深300"],
      ["510050.SH", "上证50ETF华夏", "上证50"],
      ["510500.SH", "中证500ETF南方", "中证500"],
      ["512100.SH", "中证1000ETF南方", "中证1000"],
      ["588000.SH", "科创50ETF华夏", "科创50"],
    ] as const
    const session = buildNationalTeamIntradaySession({
      date: "2026-12-30",
      etfs: names.map(([ts, name, group]) => etf(ts, name, group, fillSession(surge))),
      indexBars: sessionTimes().map((time) => ({ time, close: 3900 })),
      indexPrevClose: 3900,
    })
    const hit = session.events.find((e) => e.type === "volume_surge")
    assert.ok(hit)
    assert.ok((hit?.end ?? "") >= "13:50" && (hit?.start ?? "") <= "14:15")
  })

  it("flags a volume surge away from 14:00", () => {
    const surge: Record<string, { amount: number; close: number }> = {}
    for (const time of sessionTimes()) {
      if (time >= "10:20" && time <= "10:35") surge[time] = { amount: 20_000_000, close: 4.02 }
    }
    const names = [
      ["510300.SH", "沪深300ETF华泰柏瑞", "沪深300"],
      ["510050.SH", "上证50ETF华夏", "上证50"],
      ["510500.SH", "中证500ETF南方", "中证500"],
      ["512100.SH", "中证1000ETF南方", "中证1000"],
      ["588000.SH", "科创50ETF华夏", "科创50"],
    ] as const
    const session = buildNationalTeamIntradaySession({
      date: "2026-12-30",
      etfs: names.map(([ts, name, group]) => etf(ts, name, group, fillSession(surge))),
      indexBars: sessionTimes().map((time) => ({ time, close: 3900 })),
      indexPrevClose: 3900,
    })
    const hit = session.events.find((e) => e.type === "volume_surge")
    assert.ok(hit)
    assert.ok((hit?.end ?? "") >= "10:20" && (hit?.start ?? "") <= "10:35")
  })

  it("stays quiet on a flat low-volume day", () => {
    const session = buildNationalTeamIntradaySession({
      date: "2026-12-30",
      etfs: [
        etf("510300.SH", "沪深300ETF华泰柏瑞", "沪深300", fillSession({})),
        etf("510050.SH", "上证50ETF华夏", "上证50", fillSession({})),
      ],
      indexBars: sessionTimes().map((time) => ({ time, close: 3900 })),
      indexPrevClose: 3900,
    })
    assert.equal(session.events.length, 0)
    assert.equal(session.summary.label, "未见明显特征")
  })
})
