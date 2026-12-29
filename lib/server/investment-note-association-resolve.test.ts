/**
 *   npx tsx --test lib/server/investment-note-association-resolve.test.ts
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  managerBrandsAgree,
  pickUniqueFundForAssociation,
} from "./investment-note-association-resolve"

describe("investment-note-association-resolve", () => {
  it("matches a renamed AMAC product by its official name", () => {
    const picked = pickUniqueFundForAssociation(
      "江煦中证1000指数增强一号私募证券投资基金",
      [
        {
          beian_hao: "SBML48",
          product_name: "江煦中证1000指数增强一号私募证券投资基金",
          former_names: ["江煦千帆股票精选一号私募证券投资基金"],
          manager_name: "上海江煦私募基金管理有限公司",
        },
      ],
      "上海江煦私募：量化CTA与指数增强策略投资笔记",
    )
    assert.equal(picked?.beian_hao, "SBML48")
  })

  it("does not link a 江煦 note to another manager's similarly named fund", () => {
    const picked = pickUniqueFundForAssociation(
      "简繁CTA专享V2私募证券投资基金",
      [
        {
          beian_hao: "SBEH90",
          product_name: "明德简繁CTA专享V2私募证券投资基金",
          manager_name: "上海明德厚泽私募基金管理有限公司",
        },
      ],
      "上海江煦私募：量化CTA与指数增强策略投资笔记",
    )
    assert.equal(picked, null)
  })

  it("keeps an exact legal name even when the manager brand has a prefix", () => {
    const picked = pickUniqueFundForAssociation(
      "联海丰源1号私募证券投资基金",
      [
        {
          beian_hao: "SCJ958",
          product_name: "联海丰源1号私募证券投资基金",
          manager_name: "北京星鹏联海私募基金管理有限公司",
        },
      ],
      "联海资产CTA策略投资笔记（2026年8月）",
    )
    assert.equal(picked?.beian_hao, "SCJ958")
  })

  it("keeps an exact short name", () => {
    const picked = pickUniqueFundForAssociation(
      "研几十号",
      [{ beian_hao: "SAYB54", product_name: "研几十号", manager_name: "上海研几私募基金管理有限公司" }],
      "研几资本量化套利产品投资笔记",
    )
    assert.equal(picked?.beian_hao, "SAYB54")
  })

  it("agrees when the note title and manager share a brand", () => {
    assert.equal(
      managerBrandsAgree("上海江煦私募：量化CTA", "上海江煦私募基金管理有限公司"),
      true,
    )
    assert.equal(
      managerBrandsAgree("上海江煦私募：量化CTA", "上海明德厚泽私募基金管理有限公司"),
      false,
    )
  })
})
