/**
 *   npx tsx --test lib/ma/mom-advisor-info-workbook.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import { excelSerialToIso, parseAdvisorSheet, parseLooseDate, selectAdvisorSheet } from "./mom-advisor-info-workbook"

const LEGACY = [
  "板块", "投顾", "账号", "权益（万元）", "预警/止损", "背景", "风格", "周期",
  "是否套利", "主要优势", "地区", "公司", "品种偏好", "规模变动",
]

test("excel serial 46153 is 2026-05-11", () => {
  assert.equal(excelSerialToIso(46153), "2026-05-11")
  assert.equal(excelSerialToIso(1000), null)
})

test("legacy header still maps 品种偏好 and 规模变动", () => {
  const parsed = parseAdvisorSheet([
    LEGACY,
    ["能化", "岑楠", "rx051", 1000, "92/90", "产业", "小单边", "中长", "是", "产业深度", "杭州", "从石", "化工", "+1000,2026/1/21"],
    [null, null, null],
  ])
  assert.equal(parsed.rows.length, 1)
  assert.equal(parsed.skipped.length, 0)
  const row = parsed.rows[0]
  assert.equal(row.account_code, "rx051")
  assert.equal(row.product_preference, "化工")
  assert.equal(row.scale_change_amount, 1000)
  assert.equal(row.scale_change_effective_date, "2026-01-21")
  assert.equal(row.entry_date, null)
})

test("已投小M header can sit on row 2 and keeps the new fields", () => {
  const header = [
    "入池日期", "推荐人", "内部评级", "内部评分", "板块", "细分板块", "品种", "投顾", "账号",
    "权益（万元）", "预警/止损", "背景", "地区", "公司", "从业年限", "风格", "是否套利", "表达",
    "周期", "主要优势", "规模发展", "初始合作", "规模实际变动", "规模预计变动",
  ]
  const parsed = parseAdvisorSheet([
    [null, null],
    header,
    [46112, "孙州", "B", null, "能化", "有色", "化工", "岑楠", "rx051", 1000, "92/90", "产业", "杭州", "从石", null, "小单边", "是", "跨期", "中长", "产业深度", "控制规模", 46153, "+2000，2026/3/2", "+1000（五一之后）"],
    [null, null, null, null, null, null, null, null, "rx"],
    [null, null, "A", null, null, null, "粕类", "何宸枫", "rx116", 500],
  ])
  assert.equal(parsed.headerRow, 2)
  assert.deepEqual(parsed.skipped, [4])
  assert.equal(parsed.rows.length, 2)
  const first = parsed.rows[0]
  assert.equal(first.entry_date, "2026-03-31")
  assert.equal(first.recommender, "孙州")
  assert.equal(first.sub_sector, "有色")
  assert.equal(first.product_preference, "化工")
  assert.equal(first.initial_cooperation, "2026-05-11")
  assert.equal(first.scale_change_amount, 2000)
  assert.equal(first.scale_change_effective_date, "2026-03-02")
  assert.equal(first.scale_expected_raw, "+1000（五一之后）")
  assert.equal(first.scale_development, "控制规模")
  assert.equal(first.is_arbitrage, true)
  assert.equal(parsed.rows[1].sector, "能化")
  assert.equal(parsed.rows[1].account_code, "rx116")
  assert.equal(parsed.rows[0].account_status, null)
})

test("标签表 reads 当前状态 and the 量化 style mix", () => {
  const header = [
    "入池日期", "推荐人", "内部评级", "板块", "品种", "投顾", "账号", "当前状态",
    "权益（万元）", "预警/止损", "背景", "地区", "公司", "风格", "是否套利", "表达",
    "周期", "主要优势", "规模发展", "初始合作",
  ]
  const parsed = parseAdvisorSheet([
    header,
    ["2025-12-31", "BEN", "B", "量化", "多品种", "余浩", "rx319", null, 1000, "92/90", "私募", "深圳", "九木", "时序50+截面20+另类30", "否", null, "中长", "调仓较快", "控制规模"],
    ["2026-07-20", null, "B", "量化", "多品种", "远澜", "rx349", "未开始", 1000, "92/90"],
    ["2025-06-30", null, "B", "能化", "化工", "文习聪", "rx052", "已终止", 4000],
  ])
  assert.equal(parsed.columns.includes("当前状态"), true)
  assert.equal(parsed.columns.includes("规模实际变动"), false)
  assert.equal(parsed.rows[0].style, "时序50+截面20+另类30")
  assert.equal(parsed.rows[0].account_status, null)
  assert.equal(parsed.rows[1].account_status, "未开始")
  assert.equal(parsed.rows[1].style, null)
  assert.equal(parsed.rows[2].account_status, "已终止")
})

test("renamed headers, punctuation, and a deep title row still map", () => {
  const padding = Array.from({ length: 12 }, () => ["已投小M标签", null])
  const header = [
    "序号", "投顾\n名称", "资金账号 ", "权 益(万元)", "预警／止损", "账户状态",
    "实际规模变动", "预计规模变动", "入池日期", "备注说明",
  ]
  const parsed = parseAdvisorSheet([
    ...padding,
    header,
    [null, "投顾名称", "资金账号", null, null, null, null, null, null, null],
    [1, "岑楠", "rx051", "1,000", "92/90", "暂停", "+2000，2026年3月2日", "+1000", "20260511", "忽略"],
    [2, "何宸枫", "rx116", 500, null, null, null, null, "2026年7月20日", null],
  ])
  assert.equal(parsed.headerRow, 13)
  assert.deepEqual(parsed.unrecognized, ["序号", "备注说明"])
  assert.equal(parsed.recognized.includes("advisor_name"), true)
  assert.equal(parsed.recognized.includes("scale_change_raw"), true)
  assert.equal(parsed.rows.length, 2)
  assert.equal(parsed.skipped.length, 0)
  const first = parsed.rows[0]
  assert.equal(first.advisor_name, "岑楠")
  assert.equal(first.account_code, "rx051")
  assert.equal(first.equity_wan, 1000)
  assert.equal(first.warning_stop_loss, "92/90")
  assert.equal(first.account_status, "暂停")
  assert.equal(first.scale_change_amount, 2000)
  assert.equal(first.scale_change_effective_date, "2026-03-02")
  assert.equal(first.scale_expected_raw, "+1000")
  assert.equal(first.entry_date, "2026-05-11")
  assert.equal(parsed.rows[1].entry_date, "2026-07-20")
})

test("column order does not matter and 细分板块 stays off 板块", () => {
  const parsed = parseAdvisorSheet([
    ["账号", "细分板块", "投顾", "板块"],
    ["rx051", "有色", "岑楠", "能化"],
    ["rx116", null, "何宸枫", null],
  ])
  assert.equal(parsed.rows[0].sub_sector, "有色")
  assert.equal(parsed.rows[0].sector, "能化")
  assert.equal(parsed.rows[1].sector, "能化")
  assert.equal(parsed.rows[1].sub_sector, null)
})

test("selectAdvisorSheet skips a cover sheet and keeps the roster", () => {
  const selected = selectAdvisorSheet([
    { name: "封面", rows: [["投顾信息"], ["说明"]] },
    { name: "花名册", rows: [["投顾名称", "账户"], ["岑楠", "rx051"]] },
  ])
  assert.equal(selected.sheetName, "花名册")
  assert.equal(selected.rows[0].account_code, "rx051")
})

test("loose dates accept 年月日 and yyyymmdd", () => {
  assert.equal(parseLooseDate("2026年5月11日"), "2026-05-11")
  assert.equal(parseLooseDate("20260511"), "2026-05-11")
  assert.equal(parseLooseDate("2026-02-31"), null)
})
