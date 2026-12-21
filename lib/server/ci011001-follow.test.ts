import { describe, expect, it } from "vitest"
import {
  normalizeFollowContract,
  parseCashLevels,
  parseFollowWeights,
  pickMainContract,
  simulateFollowBook,
  type FollowSleeve,
  type FollowWeight,
} from "@/lib/server/ci011001-follow"

function weight(date: string, partial: Partial<FollowWeight>): FollowWeight {
  return {
    date,
    CASH: 1,
    CN_EQ: 0,
    US_EQ: 0,
    BOND: 0,
    GOLD: 0,
    CU: 0,
    OIL: 0,
    ...partial,
  }
}

describe("ci011001 follow strategy", () => {
  it("reads rebuild weights and cash levels", () => {
    const weights = parseFollowWeights("date,CASH,CN_EQ,US_EQ,BOND,GOLD,CU,OIL\n2025-01-02,0.9,0.1,0,0,0,0,0\n")
    expect(weights).toHaveLength(1)
    expect(weights[0]?.CN_EQ).toBeCloseTo(0.1)
    const cash = parseCashLevels(",CN_EQ,US_EQ,BOND,GOLD,CU,OIL,CASH\n2025-01-02,1,1,1,1,1,1,100\n2025-01-03,1,1,1,1,1,1,100.1\n")
    expect(cash.get("2025-01-03")).toBeCloseTo(100.1)
  })

  it("picks the listed contract with the largest open interest", () => {
    expect(normalizeFollowContract("IF2612.CFE")).toEqual({ product: "IF", contract: "IF2612" })
    expect(normalizeFollowContract("TF2612.CFE")).toBeNull()
    const picked = pickMainContract([
      { date: "2026-12-18", product: "IF", contract: "IF2612", price: 3983, oi: 24000 },
      { date: "2026-12-18", product: "IF", contract: "IF2703", price: 3900, oi: 145000 },
    ])
    expect(picked?.contract).toBe("IF2703")
  })

  it("marks the held contract and records lots, product and nav", () => {
    const dates = ["2025-01-02", "2025-01-03", "2025-01-06"]
    const weights = new Map(dates.map((date) => [date, weight(date, { CASH: 0.9, CN_EQ: 0.1 })]))
    const marks = new Map(
      dates.map((date, i) => [
        date,
        new Map<FollowSleeve, { contract: string; price: number }>([
          ["CN_EQ", { contract: i < 2 ? "IF2503" : "IF2506", price: i < 2 ? 4000 : 4040 }],
        ]),
      ]),
    )
    const contractPrices = new Map<string, number>([
      ["2025-01-02|IF2503", 4000],
      ["2025-01-03|IF2503", 4040],
      ["2025-01-06|IF2503", 4080],
      ["2025-01-06|IF2506", 4040],
    ])
    const book = simulateFollowBook({
      dates,
      weights,
      marks,
      contractPrices,
      cash: new Map(dates.map((date) => [date, 100])),
      index: new Map([
        ["2025-01-02", 4000],
        ["2025-01-03", 4040],
        ["2025-01-06", 4080],
      ]),
      initialCapital: 20_000_000,
    })
    expect(book.nav).toHaveLength(3)
    expect(book.nav[1]!.equity).toBeGreaterThan(book.nav[0]!.equity)
    const held = book.positions.find((row) => row.date === "2025-01-03" && row.product === "IF")
    expect(held?.contract).toBe("IF2503")
    expect(held?.qty).toBeGreaterThan(0)
    expect(book.trades.some((row) => row.side === "移仓" && row.contract === "IF2506")).toBe(true)
    expect(book.nav[2]!.strategyRebase).toBeGreaterThan(100)
  })
})
