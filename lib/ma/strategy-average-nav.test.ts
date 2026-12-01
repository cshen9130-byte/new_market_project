/**
 *   npx tsx --test lib/ma/strategy-average-nav.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import {
  STRATEGY_NAV_UNCLASSIFIED,
  STRATEGY_NAV_UNCLASSIFIED_KEY,
  groupFundsByStrategyLevel,
  parseStrategyNavGrouping,
  sortStrategyNavLevelSeries,
  strategyNavGroupingLabel,
} from "./strategy-average-nav"

test("grouping parser keeps the current chart as the default", () => {
  assert.equal(parseStrategyNavGrouping(null), "current")
  assert.equal(parseStrategyNavGrouping(""), "current")
  assert.equal(parseStrategyNavGrouping("other"), "current")
  assert.equal(parseStrategyNavGrouping("l1"), "l1")
  assert.equal(parseStrategyNavGrouping("l2"), "l2")
  assert.equal(parseStrategyNavGrouping(" l3 "), "l3")
  assert.equal(strategyNavGroupingLabel("current"), "当前")
  assert.equal(strategyNavGroupingLabel("l1"), "一级策略")
})

test("missing labels go to 未分类 instead of being dropped", () => {
  const funds = [
    { beian: "A1", l1: "股票多头", l2: "指数增强", l3: "500指增" },
    { beian: "A2", l1: "", l2: "", l3: "" },
    { beian: "A3", l1: "-", l2: "-", l3: "-" },
    { beian: "A4", l1: "期货策略", l2: "", l3: "" },
  ]
  const l1 = groupFundsByStrategyLevel(funds, "l1")
  assert.deepEqual(membersOf(l1, "股票多头"), ["A1"])
  assert.deepEqual(membersOf(l1, "期货策略"), ["A4"])
  assert.deepEqual(membersOf(l1, STRATEGY_NAV_UNCLASSIFIED), ["A2", "A3"])

  const l2 = groupFundsByStrategyLevel(funds, "l2")
  assert.deepEqual(membersOf(l2, "指数增强"), ["A1"])
  assert.deepEqual(membersOf(l2, STRATEGY_NAV_UNCLASSIFIED), ["A2", "A3", "A4"])

  const l3 = groupFundsByStrategyLevel(funds, "l3")
  assert.deepEqual(membersOf(l3, "500指增"), ["A1"])
  assert.deepEqual(membersOf(l3, STRATEGY_NAV_UNCLASSIFIED), ["A2", "A3", "A4"])
})

test("maps platform L1 aliases onto official 团队策略 names", () => {
  const funds = [
    { beian: "S1", l1: "股票策略", l2: "指数增强", l3: "300指增" },
    { beian: "S2", l1: "股票多头", l2: "指数增强", l3: "500指增" },
    { beian: "F1", l1: "管理期货", l2: "量化期货", l3: "" },
  ]
  const l1 = groupFundsByStrategyLevel(funds, "l1")
  assert.deepEqual(membersOf(l1, "股票多头"), ["S1", "S2"])
  assert.deepEqual(membersOf(l1, "期货策略"), ["F1"])
  assert.equal(l1.some((group) => group.name === "股票策略" || group.name === "管理期货"), false)
})

test("a product with several 三级策略 tags is counted in each group once", () => {
  const funds = [
    { beian: "M1", l1: "股票多头", l2: "指数增强", l3: "300指增、高频,300指增" },
    { beian: "M2", l1: "股票多头", l2: "指数增强", l3: "高频" },
  ]
  const l3 = groupFundsByStrategyLevel(funds, "l3")
  assert.deepEqual(membersOf(l3, "300指增"), ["M1"])
  assert.deepEqual(membersOf(l3, "高频"), ["M1", "M2"])
  assert.equal(l3.find((group) => group.name === "300指增")?.members.length, 1)
})

test("duplicate L2 or L3 names under different parents stay separate and get qualified labels", () => {
  const funds = [
    { beian: "E1", l1: "股票多头", l2: "量化选股", l3: "高频" },
    { beian: "H1", l1: "股票对冲", l2: "量化选股", l3: "中性" },
    { beian: "E2", l1: "股票多头", l2: "指数增强", l3: "高频" },
  ]
  const l2 = groupFundsByStrategyLevel(funds, "l2")
  const quant = l2.filter((group) => group.name.includes("量化选股"))
  assert.equal(quant.length, 2)
  assert.deepEqual(new Set(quant.map((group) => group.name)), new Set(["股票多头 / 量化选股", "股票对冲 / 量化选股"]))

  const l3 = groupFundsByStrategyLevel(funds, "l3")
  const high = l3.filter((group) => group.name.includes("高频"))
  assert.equal(high.length, 2)
  assert.deepEqual(membersOf(l3, "量化选股 / 高频"), ["E1"])
  assert.deepEqual(membersOf(l3, "指数增强 / 高频"), ["E2"])
  assert.deepEqual(membersOf(l3, "中性"), ["H1"])
})

test("level series put 未分类 last and sort the rest by product count", () => {
  const sorted = sortStrategyNavLevelSeries([
    { key: STRATEGY_NAV_UNCLASSIFIED_KEY, name: STRATEGY_NAV_UNCLASSIFIED, count: 90 },
    { key: "l1:债券策略", name: "债券策略", count: 10 },
    { key: "l1:股票多头", name: "股票多头", count: 40 },
    { key: "l1:期货策略", name: "期货策略", count: 30 },
  ])
  assert.deepEqual(sorted.map((row) => row.name), ["股票多头", "期货策略", "债券策略", STRATEGY_NAV_UNCLASSIFIED])
})

function membersOf(groups: Array<{ name: string; members: string[] }>, name: string): string[] {
  return [...(groups.find((group) => group.name === name)?.members ?? [])].sort()
}
