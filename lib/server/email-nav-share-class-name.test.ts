/**
 *   npx tsx --test lib/server/email-nav-share-class-name.test.ts
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  collectFundNameAliases,
  emailRowMatchesFund,
} from "./email-nav-query"

const WEEKLY = {
  nav_date: "2026-11-27",
  nav: "0.819000",
  cumulative_nav: "0.819000",
  product_code: "AAK83C",
  fund_name: "添禄投资添增2000二号C类",
  source: "body_table",
  subject: "【基金净值】AAK83C(C级)_添禄投资添增2000二号私募证券投资基金C类_2026-11-27",
  attachment_filename: "",
}

const VIRTUAL = {
  ...WEEKLY,
  nav_date: "2026-11-24",
  nav: "0.788000",
  subject:
    "【基金虚拟净值表现估算】AAK83C_添禄投资添增2000二号私募证券投资基金C类_2026-11-24_金舆基石一号私募证券投资基金",
}

describe("Citics weekly NAV vs AMAC 份额 names", () => {
  it("keeps 【基金净值】 rows when the catalog name is C类份额", () => {
    const aliases = collectFundNameAliases(
      "添禄投资添增2000二号私募证券投资基金C类份额",
      "添禄投资添增2000二号私募证券投资基金C类份额",
    )
    assert.equal(emailRowMatchesFund(WEEKLY, "AAK83C", aliases), true)
    assert.equal(emailRowMatchesFund(VIRTUAL, "AAK83C", aliases), true)
  })

  it("still rejects a reused Citics code whose fund name is a different product", () => {
    const saff24 = {
      nav: "2.1235",
      nav_date: "2026-09-21",
      cumulative_nav: "2.1235",
      product_code: "SAFF24",
      fund_name: "磐松量化选股进取1号",
      subject: "【基金净值】SAFF24_磐松量化选股进取1号私募证券投资基金_20240102-20260918",
      attachment_filename:
        "【基金净值】磐松量化选股进取1号私募证券投资基金_磐松量化选股进取1号私募证券投资基金(总)等__20240102-20260918.xlsx",
      source: "attachment_nav_table",
    }
    assert.equal(
      emailRowMatchesFund(
        saff24,
        "SAFF24",
        collectFundNameAliases("磐松金选500指数增强1号", null),
      ),
      false,
    )
  })
})
