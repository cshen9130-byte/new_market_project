import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { fillMissingElementsFromKeywords } from "./fund-contract-element-keywords"

const CONTRACT = `
本基金固定开放日为成立后每个自然周的前两个工作日，接受申购和赎回申请。
本基金在出现以下情形时，管理人可设置临时开放日，临时开放日仅接受赎回，不接受申购。
本基金针对除基金管理人及其员工之外的基金委托人不设置份额锁定期。
本基金私募基金管理人及其员工跟投的份额设有锁定期6个月（每个月按30天计）。
本基金A类份额申购费率为0%；B类份额申购费率为0%；C类份额申购费率为1%。基金管理人有权减免基金委托人的申购费用。
赎回费率如下表：份额持有天数（D）赎回费率 D＜3个月 0.5% D≥3个月 0% 基金终止或清算 0%
本基金赎回费全额归入基金整体资产，其中3个月以内的赎回费为短期赎回费，短期赎回费不得以任何形式减免。
备注：份额持有天数如以月表示，则1个月为30天。
本基金A类份额的年管理费率为0%，B类份额的年管理费率R为0.6%，C类
份额的年管理费率R为1%。本基金的管理费自基金成立日起，每日计提，按季支付。
本基金仅针对B类份额、C类份额计提业绩报酬，A类份额不计提业绩报酬。
管理人将根据委托人每笔投资的期间年化收益率（R）超过同期中证2000指数收益率（Rzs）的部分与0%进行比较，当R-Rzs大于0%且R>0%时计提业绩报酬，且计提业绩报酬之后该笔份额不得产生亏损。
其中，B类份额业绩报酬的计提比例（Y）为12%，C类份额业绩报酬的计提比例（Y）为18%。
R = [（P1-P0）÷P0x]×（365÷T）×100%
Rzs=[（H1-H0）÷H0]×（365÷T）×100%
`

const TENGCHUANG = `
本基金固定开放日为成立后每个自然周的周一，接受申购和赎回申请，如对应日为非工作日，则顺延至本周下一个工作日。
管理人可设置临时开放日，临时开放日仅接受赎回，不接受申购。
本基金针对除基金管理人及其员工之外的基金委托人持有的每一笔基金份额设有锁定期3个月，对本基金私募基金管理人及其员工跟投的份额设有锁定期6个月。
基金投资者首次净申购该类份额的金额不低于100万元，已持有该类份额的基金委托人每次追加净申购该类份额的金额应当不少于1万元。
本基金不收取申购费用，申购费率为0%。
赎回费率如下表：D＜3个月 0.5% D≥3个月 0% 基金终止或清算 0%
本基金赎回费全额归入基金整体资产，短期赎回费不得以任何形式减免。
本基金不收取管理费。
本基金仅针对A类份额计提业绩报酬，B类份额不计提业绩报酬。
本基金A类份额业绩报酬按照以下方式计提：当期间年化收益率大于6%时，对所有收益按照50%的比例收取业绩报酬，且计提后该笔份额的期间年化收益率不低于6%。
R = [（P1-P0）/P0x] ×（365÷T）×100%
`

describe("藤创1号 contract terms", () => {
  it("charges A above 6% and does not call that class exempt", () => {
    const filled = fillMissingElementsFromKeywords(TENGCHUANG, {
      lock_period_desc: "3个月",
      fee_pay: "A类不收取",
      fee_pay_formula: "基准6%；R = [（P1-P0）/P0x] ×（365÷T）×100%",
      fee_redeem: "持有期限<3个月：费率【0.5%】；持有期限≥3个月：费率【0%】",
      add_amount: "追加不低于1万元。",
      is_temporary_open: "可临开",
      open_day: "成立后每个自然周的周一，接受申购与赎回。",
    })
    assert.match(filled.lock_period_desc ?? "", /锁定期3个月/)
    assert.match(filled.lock_period_desc ?? "", /跟投份额锁定期6个月/)
    assert.equal(filled.is_temporary_open, "可临开回")
    assert.match(filled.open_day ?? "", /周一/)
    assert.match(filled.open_day ?? "", /顺延/)
    assert.match(filled.add_amount ?? "", /首次净申购不低于100万元/)
    assert.match(filled.add_amount ?? "", /追加不低于1万元/)
    assert.equal(filled.fee_manage, "不收取")
    assert.match(filled.fee_pay ?? "", /A类年化收益率6%以下不计提/)
    assert.match(filled.fee_pay ?? "", /50%/)
    assert.match(filled.fee_pay ?? "", /B类不收取/)
    assert.doesNotMatch(filled.fee_pay ?? "", /^A类不收取/)
    assert.match(filled.fee_pay_formula ?? "", /50%/)
    assert.match(filled.fee_pay_formula ?? "", /P0x/)
    assert.match(filled.fee_redeem ?? "", /不得减免/)
  })

  it("reads bracketed all-return wording and replaces a wrong class exemption", () => {
    const text = `
本基金仅针对A类份额计提业绩报酬，B类份额不计提业绩报酬。
A类份额在期间年化收益率不高于【6】%时不计提业绩报酬。
当期间年化收益率高于【6】%时，收取全部收益的【50】%，且计提后该笔份额的期间年化收益率不得低于【6】%。
`
    const filled = fillMissingElementsFromKeywords(text, {
      fee_pay: "A类不收取；计提比例12%。",
      fee_pay_formula: "基准6%；计提比例12%。",
    })
    assert.match(filled.fee_pay ?? "", /A类年化收益率6%以下不计提/)
    assert.match(filled.fee_pay ?? "", /全部收益的50%/)
    assert.match(filled.fee_pay ?? "", /B类不收取/)
    assert.doesNotMatch(filled.fee_pay ?? "", /A类不收取/)
    assert.match(filled.fee_pay_formula ?? "", /50%/)
    assert.doesNotMatch(filled.fee_pay_formula ?? "", /计提比例12%/)
  })
})

describe("添增2000二号 contract terms", () => {
  it("keeps class fees, staff-only lock, and redemption-only temporary open", () => {
    const filled = fillMissingElementsFromKeywords(CONTRACT, {
      lock_period_desc: "6个月",
      fee_manage: "年管理费率0%，按基金资产净值，每日计提，按自然季度支付。",
      fee_pay: "针对每笔份额收益率（R）超过对标指数收益率（Rzs）的相对收益率（R-Rzs）部分计提业绩报酬",
      fee_pay_formula: "基准0%；R = [（P1-P0）÷P0x]×（365÷T）×100%",
      fee_redeem: "持有不足90天赎回费0.5%，满90天0%。",
      is_temporary_open: "可临开",
    })

    assert.equal(
      filled.lock_period_desc,
      "除基金管理人及其员工跟投份额锁定期6个月外，不设置份额锁定期",
    )
    assert.equal(filled.is_temporary_open, "可临开回")
    assert.equal(filled.open_day, "每个自然周的前两个工作日")
    assert.match(filled.fee_manage ?? "", /A类年管理费率0%/)
    assert.match(filled.fee_manage ?? "", /B类年管理费率0\.6%/)
    assert.match(filled.fee_manage ?? "", /C类年管理费率1%/)
    assert.equal(filled.fee_purchase, "A类0%；B类0%；C类1%（管理人可减免）。")
    assert.match(filled.fee_pay ?? "", /中证2000指数/)
    assert.match(filled.fee_pay ?? "", /A类不收取/)
    assert.match(filled.fee_pay ?? "", /B类超额计提12%/)
    assert.match(filled.fee_pay ?? "", /C类超额计提18%/)
    assert.doesNotMatch(filled.fee_pay_formula ?? "", /基准0%/)
    assert.match(filled.fee_pay_formula ?? "", /P0x/)
    assert.match(filled.fee_pay_formula ?? "", /12%/)
    assert.match(filled.fee_pay_formula ?? "", /18%/)
    assert.match(filled.fee_redeem ?? "", /持有不足90天赎回费0\.5%/)
    assert.match(filled.fee_redeem ?? "", /基金终止或清算0%/)
    assert.match(filled.fee_redeem ?? "", /不得减免/)
  })
})
