import { describe, expect, it } from "vitest"
import { buildFollowWideWeightRows } from "@/lib/server/ci011001-follow-export"
import type { FollowBook } from "@/lib/server/ci011001-follow"

function book(): FollowBook {
  return {
    version: 2,
    label: "实盘跟踪策略",
    start: "2025-01-02",
    end: "2025-01-02",
    initialCapital: 20_000_000,
    cacheKey: "test",
    warning: null,
    nav: [
      {
        date: "2025-01-02",
        equity: 20_000_000,
        nav: 1,
        dailyPnl: 0,
        index: 4000,
        indexRebase: 100,
        strategyRebase: 100,
      },
    ],
    positions: [
      { date: "2025-01-02", sleeve: "CN_EQ", product: "IF", label: "沪深300 IF", contract: "IF2503", qty: 0, price: 3817.8, multiplier: 300, notional: 0, weight: 0, targetWeight: 0 },
      { date: "2025-01-02", sleeve: "US_EQ", product: "513500", label: "标普500ETF 513500", contract: "513500", qty: 0, price: 2.18, multiplier: 1, notional: 0, weight: 0, targetWeight: 0 },
      { date: "2025-01-02", sleeve: "BOND", product: "T", label: "10年国债 T", contract: "T2503", qty: 20, price: 109.18, multiplier: 10000, notional: 21_836_000, weight: 1.0918, targetWeight: 1.0966 },
      { date: "2025-01-02", sleeve: "GOLD", product: "AU", label: "黄金 AU", contract: "AU2504", qty: 5, price: 624.14, multiplier: 1000, notional: 3_120_700, weight: 0.156, targetWeight: 0.1695 },
      { date: "2025-01-02", sleeve: "CU", product: "CU", label: "铜 CU", contract: "CU2502", qty: 4, price: 73280, multiplier: 5, notional: 1_465_600, weight: 0.0733, targetWeight: 0.0737 },
      { date: "2025-01-02", sleeve: "OIL", product: "SC", label: "原油 SC", contract: "SC2502", qty: 2, price: 560.7, multiplier: 1000, notional: 1_121_400, weight: 0.0561, targetWeight: 0.0522 },
    ],
    trades: [],
  }
}

describe("ci011001 follow export wide weights", () => {
  it("pivots the strategy book into the index daily-weight columns", () => {
    const rows = buildFollowWideWeightRows(book())
    expect(rows).toHaveLength(1)
    expect(rows[0]?.BOND).toBeCloseTo(1.0918)
    expect(rows[0]?.GOLD).toBeCloseTo(0.156)
    expect(rows[0]?.CASH).toBeCloseTo(1 - 1.0918)
    expect((rows[0]?.CN_EQ ?? 0) + (rows[0]?.US_EQ ?? 0) + (rows[0]?.BOND ?? 0) + (rows[0]?.GOLD ?? 0) + (rows[0]?.CU ?? 0) + (rows[0]?.OIL ?? 0)).toBeCloseTo(1.3772)
  })
})
