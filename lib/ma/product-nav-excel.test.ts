/**
 *   npx tsx --test lib/ma/product-nav-excel.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import {
  buildProductNavExcelSheets,
  productNavExcelFilename,
  productNavExcelStats,
  type ProductNavExcelPoint,
} from "./product-nav-excel"

const POINTS: ProductNavExcelPoint[] = [
  { date: "2026-08-17", navNorm: 1, dailyReturn: 0, cumCapital: 0, pnl: 0, cumPnl: 0, netFlow: 0 },
  { date: "2026-08-18", navNorm: 1, dailyReturn: 0, cumCapital: 10000000, pnl: 0, cumPnl: 0, netFlow: 10000000 },
  { date: "2026-12-28", navNorm: 1.079277, dailyReturn: 0.001478, cumCapital: 10540062, pnl: 15553, cumPnl: 1027562, netFlow: 0 },
]

test("stats match the product overview NAV figures", () => {
  const stats = productNavExcelStats(POINTS)
  assert.ok(stats)
  assert.equal(stats.from, "2026-08-17")
  assert.equal(stats.to, "2026-12-28")
  assert.equal(stats.tradingDays, 3)
  assert.equal(stats.latestEquity, 10540062)
  assert.equal(Number(stats.latestNav.toFixed(4)), 1.0793)
  assert.equal(Number((stats.totalReturn * 100).toFixed(3)), 7.928)
  assert.equal(stats.cumPnl, 1027562)
})

test("account workbook keeps the same NAV columns as the page table", () => {
  const sheets = buildProductNavExcelSheets(POINTS, {
    productName: "衡颐海宸1号私募证券投资基金",
    accountLabel: "国投期货 8010101763",
    accountNo: "02188010101763",
    includeEquity: true,
    exportedAt: "2026-12-28 18:36",
  })
  assert.deepEqual(sheets.detail[0], [
    "日期",
    "客户权益",
    "单位净值",
    "累计净值",
    "复权净值",
    "涨跌幅",
    "当日盈亏",
    "累计盈亏",
    "出入金",
  ])
  assert.deepEqual(sheets.detail[3], [
    "2026-12-28",
    10540062,
    1.079277,
    1.079277,
    1.079277,
    0.001478,
    15553,
    1027562,
    0,
  ])
  assert.equal(sheets.overview[1]?.[1], "衡颐海宸1号私募证券投资基金")
  assert.equal(sheets.overview[7]?.[1], 1054.01)
  assert.equal(sheets.overview[8]?.[1], 1.0793)
})

test("filename uses product, account, and period", () => {
  const stats = productNavExcelStats(POINTS)!
  assert.equal(
    productNavExcelFilename(
      {
        productName: "衡颐海宸1号私募证券投资基金",
        accountLabel: "国投期货 8010101763",
        accountNo: "02188010101763",
        includeEquity: true,
      },
      stats,
    ),
    "衡颐海宸1号私募证券投资基金_国投期货8010101763_净值_20260817-20261228.xlsx",
  )
})
