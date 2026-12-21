import { mkdtempSync, writeFileSync } from "fs"
import os from "os"
import path from "path"
import { describe, expect, it } from "vitest"
import {
  buildCi011001ExportWorkbook,
  completedRebalanceDates,
  inferRefreshDates,
  loadCi011001ExportPayload,
  monthStillOpenAfter,
  positionEventLabel,
} from "@/lib/server/ci011001-export"

function writeFixture(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ci011001-export-"))
  writeFileSync(
    path.join(dir, "weights_daily.csv"),
    "date,CASH,CN_EQ,US_EQ,BOND,GOLD,CU,OIL\n2009-02-02,0.92,0.08,0,0,0.09,0.03,0.02\n2009-02-03,0.91,0.09,0,0,0.09,0.03,0.02\n",
  )
  writeFileSync(
    path.join(dir, "weights_rebalance.csv"),
    "date,leverage,pred_vol,cash,n_assets,raw_CN_EQ,raw_US_EQ,raw_BOND,raw_GOLD,raw_CU,raw_OIL\n2009-01-23,0.87,0.05,0.92,6,0.06,0.06,0.75,0.07,0.05,0.02\n",
  )
  writeFileSync(path.join(dir, "rebuild_equity.csv"), ",rebuild\n2009-02-02,1.0036\n2009-02-03,1.0064\n")
  writeFileSync(path.join(dir, "official_index.csv"), "交易日期,CI011001\n2021-11-10,2925.41\n")
  return dir
}

describe("ci011001 export workbook", () => {
  it("loads daily weights and rebalance rows from the rebuild output", () => {
    const dir = writeFixture()
    const payload = loadCi011001ExportPayload(
      dir,
      [
        { date: "2009-01-31", value: 970.18 },
        { date: "2009-02-02", value: 973.65 },
        { date: "2009-02-03", value: 976.43 },
      ],
      "quadrant_nowcast_cutcu",
    )
    expect(payload.weights).toHaveLength(2)
    expect(payload.rebalances[0]?.date).toBe("2009-01-23")
    expect(payload.equity.get("2009-02-02")).toBeCloseTo(1.0036)
    expect(payload.official.get("2021-11-10")).toBe(2925.41)
  })

  it("writes the four download sheets", async () => {
    const dir = writeFixture()
    const payload = loadCi011001ExportPayload(
      dir,
      [
        { date: "2009-01-31", value: 970.18 },
        { date: "2009-02-02", value: 973.65 },
      ],
      "quadrant_nowcast_cutcu",
    )
    const buffer = await buildCi011001ExportWorkbook(payload)
    const XLSX = await import("xlsx")
    const wb = XLSX.read(buffer, { type: "buffer" })
    expect(wb.SheetNames).toEqual(["说明", "每日净值", "每日仓位", "调仓"])
    const nav = XLSX.utils.sheet_to_json<Record<string, string>>(wb.Sheets["每日净值"]!)
    expect(nav[1]?.["指数点位"]).toBeTruthy()
  })

  it("does not treat an unfinished month as a rebalance day", () => {
    expect(monthStillOpenAfter("2026-12-18")).toBe(true)
    expect(monthStillOpenAfter("2026-11-30")).toBe(false)
    expect(monthStillOpenAfter("2026-10-30")).toBe(false)
    expect(completedRebalanceDates(["2026-10-30", "2026-11-30", "2026-12-18"], "2026-12-18")).toEqual([
      "2026-10-30",
      "2026-11-30",
    ])
  })

  it("marks mid-month restore days when the close book changed", () => {
    const dates = [
      "2026-10-30",
      "2026-11-02",
      "2026-11-03",
      "2026-11-04",
      "2026-11-05",
      "2026-11-06",
      "2026-11-09",
      "2026-11-10",
      "2026-11-11",
      "2026-11-12",
      "2026-11-13",
      "2026-12-18",
    ]
    expect(inferRefreshDates(dates, ["2026-10-30"])).toEqual(["2026-11-13"])
    const prev = { date: "2026-11-12", CASH: -0.50, CN_EQ: 0, US_EQ: 0, BOND: 1.51, GOLD: 0, CU: 0, OIL: 0.03 }
    const cur = { date: "2026-11-13", CASH: -0.54, CN_EQ: 0.039, US_EQ: 0, BOND: 1.50, GOLD: 0, CU: 0, OIL: 0.03 }
    expect(positionEventLabel("2026-11-13", new Set(["2026-10-30"]), new Set(["2026-11-13"]), prev, cur)).toBe("月中回补")
    expect(positionEventLabel("2026-12-18", new Set(["2026-11-30"]), new Set(["2026-12-14"]), cur, cur)).toBe("")
    expect(positionEventLabel("2026-11-30", new Set(["2026-11-30"]), new Set(), prev, cur)).toBe("是")
  })
})
