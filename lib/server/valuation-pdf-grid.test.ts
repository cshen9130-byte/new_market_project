import assert from "node:assert/strict"
import test from "node:test"
import { parseValuationRows } from "./valuation-analyzer"
import { buildValuationGrid, type PdfWord } from "./valuation-pdf-grid"

function word(text: string, x0: number, x1: number, y: number): PdfWord {
  return { text, x0, x1, y }
}

test("merged 原币/本币 headers stay above the numbers they label", () => {
  const page: PdfWord[] = [
    word("日期：2026-11-30", 10, 80, 120),
    word("单位净值:1.2500", 400, 480, 120),
    word("成本", 250, 270, 100),
    word("市值", 380, 400, 100),
    word("科目代码", 10, 40, 90),
    word("科目名称", 80, 110, 90),
    word("数量", 140, 160, 90),
    word("单位成本", 180, 210, 90),
    word("原币", 230, 250, 90),
    word("本币", 270, 290, 90),
    word("行情", 320, 340, 90),
    word("原币", 360, 380, 90),
    word("本币", 400, 420, 90),
    word("1102.01.01.600186", 10, 48, 70),
    word("SH", 50, 58, 70),
    word("莲花控股", 80, 120, 70),
    word("1,500.00", 125, 165, 70),
    word("10.0000", 175, 215, 70),
    word("15,000.00", 220, 255, 70),
    word("15,000.00", 260, 295, 70),
    word("11.0000", 305, 345, 70),
    word("16,500.00", 350, 385, 70),
    word("16,500.00", 395, 430, 70),
    word("资产净值", 10, 40, 50),
    word("100,000.00", 395, 430, 50),
  ]

  const rows = buildValuationGrid([page])
  assert.ok(rows)
  const analysis = parseValuationRows(rows, "SEG576_示例_产品估值表_日报_20261130.pdf")
  const stock = analysis.portfolio_data.find((row) => String(row.name).includes("莲花控股"))
  assert.ok(stock)
  assert.equal(stock.quantity, 1500)
  assert.equal(stock.price, 11)
  assert.equal(stock.market_value, 16500)
  assert.equal(stock.cost, 15000)
  assert.equal(analysis.summary.nav, 100000)
})
