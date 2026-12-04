/**
 *   npx tsx --test lib/server/mom-data-standardize-names.test.ts
 */
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import {
  isExcludedMomAccount,
  isExcludedMomWorkbookName,
  relocateRcWorkbooks,
} from "./mom-data-standardize-names"

test("rc workbook names are the 如川 files", () => {
  assert.equal(isExcludedMomWorkbookName("rc12_20261203.xls"), true)
  assert.equal(isExcludedMomWorkbookName("核算信息_rc12_20261203_逐日盯市.xlsx"), true)
  assert.equal(isExcludedMomWorkbookName("RC12_20261203.xls"), true)
  assert.equal(isExcludedMomWorkbookName("rx12_20261203.xls"), false)
  assert.equal(isExcludedMomAccount("rc12"), true)
  assert.equal(isExcludedMomAccount("rx12"), false)
})

test("relocate moves rc workbooks into the sibling day folder and leaves rx files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mom-rc-"))
  const rx = path.join(root, "rx")
  const rc = path.join(root, "rc")
  const day = path.join(rx, "day1")
  fs.mkdirSync(day, { recursive: true })
  fs.writeFileSync(path.join(day, "rc12_20261203.xls"), "rc")
  fs.writeFileSync(path.join(day, "rx12_20261203.xls"), "rx")

  const moved = relocateRcWorkbooks(rx, rc)

  assert.deepEqual(moved, ["day1/rc12_20261203.xls"])
  assert.equal(fs.existsSync(path.join(rc, "day1", "rc12_20261203.xls")), true)
  assert.equal(fs.readFileSync(path.join(day, "rx12_20261203.xls"), "utf8"), "rx")
  assert.equal(fs.existsSync(path.join(day, "rc12_20261203.xls")), false)
  fs.rmSync(root, { recursive: true, force: true })
})

test("relocate removes a day folder that only held rc files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mom-rc-"))
  const rx = path.join(root, "rx")
  const rc = path.join(root, "rc")
  const day = path.join(rx, "day1")
  fs.mkdirSync(day, { recursive: true })
  fs.writeFileSync(path.join(day, "rc9_20261203.xlsx"), "rc")

  relocateRcWorkbooks(rx, rc)

  assert.equal(fs.existsSync(day), false)
  assert.equal(fs.existsSync(path.join(rc, "day1", "rc9_20261203.xlsx")), true)
  fs.rmSync(root, { recursive: true, force: true })
})
