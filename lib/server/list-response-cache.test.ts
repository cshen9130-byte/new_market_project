/**
 *   npx tsx --test lib/server/list-response-cache.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import {
  getListResponseCache,
  invalidateListResponseCache,
  setListResponseCache,
} from "./list-response-cache"

test("list response cache drops the oldest entry after 64 keys", () => {
  invalidateListResponseCache()
  for (let i = 0; i < 65; i += 1) {
    setListResponseCache(`k${i}`, { i })
  }
  assert.equal(getListResponseCache("k0"), null)
  assert.deepEqual(getListResponseCache("k1"), { i: 1 })
  assert.deepEqual(getListResponseCache("k64"), { i: 64 })
  invalidateListResponseCache()
})
