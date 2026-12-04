/**
 *   npx tsx --test lib/ma/mom-book.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import { momBookName, momBookUsesMotherFundNav, parseMomBookId } from "./mom-book"

test("parseMomBookId accepts the two product prefixes", () => {
  assert.equal(parseMomBookId("rx"), "rx")
  assert.equal(parseMomBookId("RC"), "rc")
  assert.equal(parseMomBookId("  Rx "), "rx")
  assert.equal(parseMomBookId(""), null)
  assert.equal(parseMomBookId("all"), null)
  assert.equal(parseMomBookId(null), null)
  assert.equal(parseMomBookId("rx311"), false)
})

test("mother-fund NAV stays on 荣熙恒盈2号", () => {
  assert.equal(momBookUsesMotherFundNav(null), true)
  assert.equal(momBookUsesMotherFundNav("rx"), true)
  assert.equal(momBookUsesMotherFundNav("rc"), false)
  assert.equal(momBookName("rx"), "荣熙恒盈2号")
  assert.equal(momBookName("rc"), "如川套利")
})
