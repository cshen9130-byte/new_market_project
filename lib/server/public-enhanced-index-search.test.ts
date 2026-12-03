import assert from "node:assert/strict"
import test from "node:test"
import {
  mergePublicEnhancedPickerRows,
  publicEnhancedHitIsSearchable,
  searchListSourceWithPublicFunds,
  type PublicEnhancedSearchHit,
} from "./public-enhanced-index-fund"

function hit(partial: Partial<PublicEnhancedSearchHit>): PublicEnhancedSearchHit {
  return {
    beian_hao: "000311.OF",
    product_name: "景顺长城沪深300指数增强型证券投资基金",
    short_name: "景顺长城沪深300指数增强A",
    share_short_name: "景顺长城沪深300指数增强A",
    strategy_one: "公募指增",
    has_nav: true,
    ...partial,
  }
}

test("公募指增 short name and code are searchable, a bare 基金 is not", () => {
  const row = hit({})
  assert.equal(publicEnhancedHitIsSearchable(row, "景顺长城"), true)
  assert.equal(publicEnhancedHitIsSearchable(row, "000311"), true)
  assert.equal(publicEnhancedHitIsSearchable(row, "证券投资基金"), true)
  assert.equal(publicEnhancedHitIsSearchable(row, "基金"), false)
  assert.equal(publicEnhancedHitIsSearchable(row, "指"), false)
})

test("picker merge keeps private hits and still shows 公募 matches", () => {
  const primary = Array.from({ length: 20 }, (_, i) => ({ beian_hao: `S${i}`, product_name: `私募${i}` }))
  const extra = [{ beian_hao: "000311.OF", product_name: "景顺长城沪深300指数增强A" }]
  const merged = mergePublicEnhancedPickerRows(primary, extra, 20)
  assert.equal(merged.length, 20)
  assert.equal(merged[0]?.beian_hao, "S0")
  assert.equal(merged.at(-1)?.beian_hao, "000311.OF")
})

test("keyword list source unions the 公募指增 table", () => {
  const source = searchListSourceWithPublicFunds("( SELECT 1 ) i")
  assert.match(source, /public_enhanced_index_share/)
  assert.match(source, /\) i$/)
})
