/**
 *   npx tsx --test lib/server/fund-detail-response-memory-cache.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import {
  getDetailResponseMemoryCache,
  rememberDetailResponseMemoryCache,
} from "./fund-detail-response-memory-cache"

test("fund detail memory cache keeps at most 40 bodies", () => {
  for (let i = 0; i < 41; i += 1) {
    rememberDetailResponseMemoryCache(`fund-${i}`, { i })
  }
  assert.equal(getDetailResponseMemoryCache("fund-0"), null)
  assert.deepEqual(getDetailResponseMemoryCache("fund-1"), { i: 1 })
  assert.deepEqual(getDetailResponseMemoryCache("fund-40"), { i: 40 })
})
