/**
 *   npx tsx --test lib/ma/risk-report-source.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import { appendMomBookParam, rewriteRiskFetchUrl } from "./risk-report-source"

test("监控中心 selection still rewrites mom-analysis onto account-risk", () => {
  const out = rewriteRiskFetchUrl("/ma/api/mom-analysis/product-nav?product_code=AU", "", "book:abc")
  assert.equal(out.accountSource, true)
  assert.equal(out.url, "/ma/api/account-risk/product-nav?product_code=AU&book=abc")
})

test("a MOM sub-account stays on mom-analysis and adds account", () => {
  const out = rewriteRiskFetchUrl(
    "/ma/api/mom-analysis/category-pnl?product_code=AU",
    "rx319",
    "book:abc",
  )
  assert.equal(out.accountSource, false)
  assert.equal(out.url, "/ma/api/mom-analysis/category-pnl?product_code=AU&account=rx319")
})

test("MOM book param is added on analysis calls and skipped on import", () => {
  const nav = appendMomBookParam("/ma/api/mom-analysis/product-nav?product_code=AU", "rc")
  assert.equal(nav.scoped, true)
  assert.equal(nav.url, "/ma/api/mom-analysis/product-nav?product_code=AU&book=rc")

  const again = appendMomBookParam(nav.url, "rx")
  assert.equal(again.url, "/ma/api/mom-analysis/product-nav?product_code=AU&book=rx")

  const imported = appendMomBookParam("/ma/api/mom-analysis/data-import/list", "rc")
  assert.equal(imported.scoped, false)
  assert.equal(imported.url, "/ma/api/mom-analysis/data-import/list")
})

test("the sub-account list is not rewritten or filtered", () => {
  const out = rewriteRiskFetchUrl("/ma/api/mom-analysis/sub-accounts", "rx000", "book:abc")
  assert.equal(out.accountSource, false)
  assert.equal(out.url, "/ma/api/mom-analysis/sub-accounts")
})
