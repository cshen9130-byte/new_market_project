import assert from "node:assert/strict"
import test from "node:test"
import { acceptRegisterCode } from "./tracking-pool-membership"

test("acceptRegisterCode keeps a real 备案号 and rewrites custodian aliases", () => {
  assert.equal(acceptRegisterCode("SXP646", "前海安银6号"), "SXP646")
  assert.equal(acceptRegisterCode("sxp646"), "SXP646")
  assert.equal(acceptRegisterCode("ABFJ9A"), "BJN16A")
})

test("acceptRegisterCode rejects a product name used as 备案号", () => {
  assert.equal(acceptRegisterCode("前海安银6号", "前海安银6号"), null)
  assert.equal(acceptRegisterCode("资产净值公告_SNW169_星阔江月2号.xlsx"), "SNW169")
})
