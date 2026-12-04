import assert from "node:assert/strict"
import {
  extractAddAmountFromText,
  extractClosedPeriodFromText,
  extractFeeAdminFromText,
  extractFeePayFormulaFromText,
  extractFeePurchaseFromText,
  extractFeeRedeemFromText,
  extractFeeTrustFromText,
  extractLockPeriodFromText,
  extractRiskLevelFromText,
  extractShareClassFeeOverrides,
  feeFieldsForShareClass,
  planShareClassesFromText,
  shareClassesDefinedInContract,
  splitClassLabeledField,
  extractOpenDayFromText,
  extractTemporaryOpenFromText,
  fillMissingElementsFromKeywords,
  isWeakFeeManage,
  isWeakFeePay,
  isWeakFormula,
  isWeakOpenDay,
  isWeakRiskLevel,
  isWeakShortFee,
  shouldUpgradeFeeManage,
  shouldUpgradeFeePay,
  shouldUpgradeFeeRedeem,
  shouldUpgradeFormula,
  shouldUpgradeOpenDay,
  summarizeFeeManageDesc,
  summarizeFeePayDesc,
} from "../../lib/server/fund-contract-element-keywords.ts"
import {
  buildFillEmptyWriteBody,
  buildOverwriteNonEmptyWriteBody,
} from "../../lib/server/fund-elements-write.ts"
import { formatTemporaryOpen } from "../../lib/ma/fund-elements-extra.ts"
import {
  combinePerfFeeText,
  mergePerfFeeFields,
  summarizeManageFee,
  summarizeOpenDay,
  summarizePerfFee,
  summarizeRedeemFee,
} from "../../lib/ma/product-field-config.ts"
import { fundNameKey } from "../../lib/server/fund-name-match.ts"

const guqu = `
12、以扣减基金份额方式提取业绩报酬的风险（若有）
基金管理人可能以扣减基金份额的方式提取业绩报酬。

（二）一般风险
1、本金损失风险
本基金属于 R4 (中高风险) 投资品种，适合风险承受能力为 C4 (或成长型) 及以上的合格投资者。

第七节 基金的申购、赎回与转让
（一）基金申购和赎回的开放日
本基金不设置临时开放日。
（二）基金份额的锁定期
基金份额持有人持有基金份额自份额确认日起不满【6】个月的不得赎回。

（2）业绩报酬的计算公式
本基金业绩报酬的提取比例（X）为【20】%。单个投资者单笔基金份额的业绩报酬计算公式为：
Y = F × (P_i - P_0) × W
其中：Y 为本次提取的业绩报酬金额；F 为参与计提的份额；P_i 为本次计提日的基金份额累计净值；P_0 为该笔投资的高水位。
（3）业绩报酬的支付
管理人向托管人发送支付指令，托管人于5个工作日内支付。
`

assert.equal(extractRiskLevelFromText(guqu), "R4（中高风险）")
assert.equal(extractLockPeriodFromText(guqu), "份额确认日起不满6个月不得赎回")
const formula = extractFeePayFormulaFromText(guqu)
assert.ok(formula && formula.includes("Y = F"), formula)
assert.ok(formula && formula.includes("20%"), formula)
assert.ok(formula && formula.length <= 220, formula)
assert.ok(formula && !formula.includes("业绩报酬的支付"), formula)

const filled = fillMissingElementsFromKeywords(guqu, {
  risk_level: null,
  lock_period_desc: "无",
  fee_pay_formula: "20%",
  fee_manage: null,
  is_temporary_open: "0",
})
assert.equal(filled.risk_level, "R4（中高风险）")
assert.equal(filled.lock_period_desc, "份额确认日起不满6个月不得赎回")
assert.ok(filled.fee_pay_formula?.includes("Y = F"))
assert.equal(filled.is_temporary_open, "否")
assert.equal(extractTemporaryOpenFromText(guqu), "否")
assert.equal(formatTemporaryOpen(0), "否")
assert.equal(formatTemporaryOpen("0"), "否")
assert.equal(formatTemporaryOpen("0.0"), "否")
assert.equal(formatTemporaryOpen(1), "可临开")
assert.equal(formatTemporaryOpen("1"), "可临开")
assert.equal(formatTemporaryOpen(2), "不可临开")

assert.equal(extractRiskLevelFromText("适合风险承受能力为 C4 (或成长型) 及以上的合格投资者。"), null)
assert.equal(extractRiskLevelFromText("本基金风险等级为R3，适合稳健型投资者。"), "R3（中风险）")
assert.equal(
  extractRiskLevelFromText("本基金属于【R3】级基金产品，适合专业投资者及风险承受能力为【C3 及以上】型的普通合格投资者。"),
  "R3（中风险）",
)
assert.equal(
  extractRiskLevelFromText("（八）风险收益特征 本基金属于【R4】级基金产品，适合专业投资者。"),
  "R4（中高风险）",
)
assert.equal(
  extractRiskLevelFromText("本基金风险收益特征：经管理人评定，本基金风险等级为【R4】级私募投资基金产品，适合专业投资者及风险承受能力为【C4、C5】型的普通合格投资者。"),
  "R4（中高风险）",
)
assert.equal(extractRiskLevelFromText("期货是一种高风险的投资工具，实行保证金交易制度"), null)
assert.ok(extractLockPeriodFromText("本基金锁定期为【12】个月，锁定期内不得赎回。")?.includes("12"))

const snf018 = `
份额锁定期 不设置
基金投资者首次净申购金额应不低于 100 万元人民币。
赎回后持有的基金资产净值不得低于 100 万元人民币。
本基金的管理费率为年费率 1%。每日计提，按自然季度支付。
十一、私募基金的投资
（一）投资目标 本基金在控制风险的前提下，实现基金资产的稳健增长。
（二）投资范围 证券交易所交易的股票（包括但不限于新股申购、优先股）、现金、银行存款、国债、可转换债券、证券交易所及期货交易所交易的衍生品（包括但不限于期货、期权）、公募基金、场外衍生品（包括但不限于收益互换及场外期权）。
4、 基金的业绩报酬
(1)本基金业绩报酬计提基准为年化 6%。
(3)业绩报酬的计算：年化收益率（R）大于业绩报酬计提基准时，差额收益按【40%】比例进行计提。
R=（Tn - T0）/ T1 × 365 / T ×100%；
当 R - B >0 时，E=K×T1×（R - B）×T/365×【40%】；
3）业绩报酬的支付
`

assert.equal(extractRiskLevelFromText(snf018), "R4（中高风险）")
assert.equal(extractLockPeriodFromText(snf018), "不设置")
assert.ok(extractAddAmountFromText(snf018)?.includes("100万元"))
const snfFormula = extractFeePayFormulaFromText(snf018)
assert.ok(snfFormula && snfFormula.includes("40%"), snfFormula)
assert.ok(snfFormula && /E\s*=\s*K|R\s*=/.test(snfFormula), snfFormula)
assert.ok(snfFormula && snfFormula.length <= 220, snfFormula)
assert.equal(summarizeFeeManageDesc(snf018), "年管理费率1%，每日计提，按自然季度支付。")

const sbpv73 = `
基金的业绩报酬
(1)业绩报酬的计提基准日：投资者赎回日、分红权益登记日、基金清算日。本基金连续两次成功计提业绩报酬基准日的间隔不应短于 6 个月。
(2)业绩报酬的计算：对超过上次成功计提基准日基金份额累计净值部分按 35% 比例进行计提。
当 NAVn>NAVh 时，对收益提取 35%的业绩报酬，即 E=（NAVn-NAVh）×S×R。
其中：E 为应计提的业绩报酬；
-- 60 of 102 --
赢仕木盛 1 号私募证券投资基金私募基金合同
R= 35%，为业绩报酬提取比例；
`
const sbpvFormula = extractFeePayFormulaFromText(sbpv73)
assert.ok(sbpvFormula && sbpvFormula.includes("35%"), sbpvFormula)
assert.ok(sbpvFormula && /E\s*=/.test(sbpvFormula) && /NAVn/.test(sbpvFormula), sbpvFormula)
assert.ok(sbpvFormula && sbpvFormula.length <= 220, sbpvFormula)
assert.ok(!sbpvFormula.includes("计提基准日"), sbpvFormula)
assert.ok(!sbpvFormula.includes("of 102"), sbpvFormula)

const pfij = extractFeePayFormulaFromText("②业绩报酬提取的方法 单个基金份额持有人单笔投资基金份额业绩报酬计算公式如下： PFij＝Fij×(NAV1′－HWMij)×20%")
assert.ok(pfij && pfij.includes("PFij") && pfij.includes("20%"), pfij)
assert.ok(pfij && pfij.length <= 220, pfij)
const hwm = extractFeePayFormulaFromText("业绩报酬计算公式如下：A类：H＝F×(NAV1－HWM)×20%；其中H为本计提日该类第i个基金份额持有人第j笔投资的业绩报酬；F为基金份额。")
assert.ok(hwm && /H\s*=/.test(hwm) && hwm.includes("20%"), hwm)
assert.ok(hwm && !hwm.includes("其中H"), hwm)

assert.ok(
  summarizeFeeManageDesc("本基金 A 类份额不计提管理费 本基金 B 类份额按照以下规则计提管理费：基金管理费按前一日 B 类份额基金资产净值 1%的年费率计提。每日计提，按自然季度支付。")
    ?.includes("B类"),
)
assert.ok(
  extractAddAmountFromText("基金投资者首次净申购该类份额的金额不低于 100 万元（不含申购费用），已持有该类份额的基金委托人每次追加净申购该类份额的金额不设限制。")
    ?.includes("100万元"),
)

const sbbc18 = `
43、份额锁定期：针对每一基金份额设有限制赎回的期限。44、不可抗力：自然灾害。
(七)私募基金的风险等级
本基金风险等级为[R5]，适合风险承受能力[C5]的普通投资者。
2、赎回费用
本基金依据基金份额持有人所持有的每笔基金份额的时间收取赎回费，持有时间
小于 90 个自然日赎回费率为 0.5%，持有时间大于 90 个自然日（含）赎回费率为 0%。
2、托管费
本基金的托管费年费率为 0.015％。每日计提，按自然季度支付。
3、运营服务费
本基金的运营服务费年费率为 0.015%。每日计提，按自然季度支付。
1、管理费
本基金的管理费按基金资产净值的 1％年费率计提。每日计提，按自然季度支付。
（2）业绩报酬计提方法
若基金单位份额年化收益率 R 小于或等于 6%时，管理人不提取业绩报酬；若 R 大于 6%，管理人对全部正收益提取 40%。
A＝为本次业绩报酬基准日基金份额累计净值；
R = (A - B) / C × 365 / N ×100%
封闭期（如有）内可设置临时开放日。
`

assert.equal(extractRiskLevelFromText(sbbc18), "R5（高风险）")
assert.ok(extractLockPeriodFromText(sbbc18)?.includes("90"), extractLockPeriodFromText(sbbc18))
assert.ok(extractLockPeriodFromText(sbbc18) && extractLockPeriodFromText(sbbc18).length <= 80)
assert.equal(extractFeeRedeemFromText(sbbc18), "持有不足90天赎回费0.5%，满90天0%。")
assert.equal(extractFeeTrustFromText(sbbc18), "年托管费率0.015%，每日计提，按自然季度支付。")
assert.equal(extractFeeAdminFromText(sbbc18), "年运营服务费率0.015%，每日计提，按自然季度支付。")
assert.equal(
  extractFeeAdminFromText("3、基金服务机构的服务费 基金服务费按前一日基金资产净值 0.025%的年费率计提。每日计提，按自然季度支付。"),
  "年基金服务费率0.025%，每日计提，按自然季度支付。",
)
assert.equal(
  extractFeeTrustFromText("（5）法律法规规定及基金合同约定的其他权利。 基金托管人按照本基金合同的约定及时、足额获得基金托管费用。"),
  null,
)
assert.equal(
  extractFeeTrustFromText("基金托管人及时获得基金托管费用。托管费按前一日基金资产净值5%的年费率计提。本基金的托管费按前一日基金资产净值0.02%的年费率计提。每日计提。"),
  "年托管费率0.02%，每日计提。",
)
assert.equal(extractClosedPeriodFromText(sbbc18), "不设置")
assert.equal(summarizeFeeManageDesc(sbbc18), "年管理费率1%，每日计提，按自然季度支付。")
const sbbcFormula = extractFeePayFormulaFromText(sbbc18)
assert.ok(sbbcFormula && sbbcFormula.includes("40%"), sbbcFormula)
assert.ok(sbbcFormula && !sbbcFormula.includes("托管费"), sbbcFormula)
assert.ok((sbbcFormula ?? "").length <= 220)

const sbbcFilled = fillMissingElementsFromKeywords(sbbc18, {
  lock_period_desc: "放日（如有），基金份额持有人...43、份额锁定期：针对每一基金份额设有限制赎回的期限...44、不可抗力",
  fee_manage: "代码：...5、银行账户...16、报告要求 " + "x".repeat(400),
  fee_pay_formula: "十六、私募基金的费用与税收（一）基金费用的种类 1、管理费；2、托管费； -- 74 of 95 --",
  fee_redeem: null,
  fee_trust: null,
  fee_admin_service: null,
  closed_period: null,
  risk_level: null,
})
assert.equal(sbbcFilled.risk_level, "R5（高风险）")
assert.ok((sbbcFilled.lock_period_desc ?? "").length <= 80)
assert.ok((sbbcFilled.fee_manage ?? "").length <= 90)
assert.ok(sbbcFilled.fee_redeem?.includes("0.5%"))
assert.ok(sbbcFilled.fee_trust?.includes("0.015%"))
assert.ok(sbbcFilled.fee_admin_service?.includes("0.015%"))
assert.equal(sbbcFilled.closed_period, "不设置")
assert.ok((sbbcFilled.fee_pay_formula ?? "").length <= 220)
assert.ok(!sbbcFilled.fee_pay_formula?.includes("费用的种类"))

const stw344 = `
反洗钱职责（包括客户身份识别、客户洗钱风险等级划分、可疑交易报告）。
管理人发起的强制赎回份额不受份额锁定期（如有）限制。《私募办法》第十三条列明的投资者不适用本项。
2、申购申请及确认（1）申购申请
因本基金持有流通受限证券、投资的产品封闭期（含限售期、锁定期）超过本基金存续期等原因导致本基金财产无法及时变现的。
（一）基金管理费
本基金的年管理费率为【1】%，计算方法如下：
-- 58 of 97 --
H＝E×年管理费率÷365
本基金的管理费自基金成立日起，每日计提，按季支付。
每周周五为开放日。
`
assert.equal(extractRiskLevelFromText(stw344), null)
assert.equal(
  extractRiskLevelFromText("投资范围 同本基金合同第十一部分“私募基金的投资”约定的投资目标、投资范围。 五、基金的存续期限"),
  null,
)
assert.equal(
  extractRiskLevelFromText("投资范围 详见本基金合同“十一、私募基金的投资”章节。 投资范围 （1）股票(A股)；（5）期货(商品期货、股指期货)；（6）期权。"),
  "R4（中高风险）",
)
assert.equal(extractLockPeriodFromText(stw344), "不设置")
assert.equal(extractClosedPeriodFromText(stw344), "不设置")
assert.equal(summarizeFeeManageDesc(stw344), "年管理费率1%，每日计提，按自然季度支付。")
const stwFilled = fillMissingElementsFromKeywords(stw344, {
  lock_period_desc: "情况。管理人需要对投资者持有的份额发起全部赎回的，管理人发起的强制赎回份额不受份额锁定期 (如有) 限制。《私募办法》第十三条列明的投资者不适用本项。 2、申购申请及确认 (1) 申购申请...",
  fee_manage: "可以在基金财产中列支的其他费用。二、费用计提方法、计提标准和支付方式 （一）基金管理费 本基金的年管理费率为【1】%，计算方法如下： -- 58 of 97 -- H＝E×年管理费率÷365 " + "x".repeat(200),
  closed_period: null,
  risk_level: "客户洗钱风险等级划分、可疑交易报告",
})
assert.equal(stwFilled.lock_period_desc, "不设置")
assert.equal(stwFilled.closed_period, "不设置")
assert.equal(stwFilled.fee_manage, "年管理费率1%，每日计提，按自然季度支付。")
assert.ok(isWeakRiskLevel(stwFilled.risk_level) || !stwFilled.risk_level)
assert.ok((stwFilled.lock_period_desc ?? "").length <= 80)
assert.ok((stwFilled.fee_manage ?? "").length <= 90)

const sxnManageDump = "当年天数 H 为每日应计提的管理费 E 为前一日的基金资产净值 R 为本基金的年管理费率 本基金的管理费自基金成立日起，每日计提，按季支付。" + "x".repeat(400)
assert.equal(
  summarizeFeeManageDesc(sxnManageDump, sxnManageDump, "1.00%"),
  "年管理费率1%，每日计提，按自然季度支付。",
)
const sxnFilled = fillMissingElementsFromKeywords(sxnManageDump, {
  fee_manage: sxnManageDump,
  fee_manage_rate: "1.00%",
  closed_period: "无",
})
assert.equal(sxnFilled.fee_manage, "年管理费率1%，每日计提，按自然季度支付。")
assert.equal(sxnFilled.closed_period, "不设置")
assert.ok((sxnFilled.fee_manage ?? "").length <= 90)

// ── extractShareClassFeeOverrides ──────────────────────────────────────────
const multiClassContract = `
第五条  基金份额

本基金设置A类和B类两类份额：

A类份额：年管理费率为1%，适用于2026年1月16日（不含）前参与的合格投资者。
B类份额：年管理费率为0%，适用于2026年1月16日（含）后参与的合格投资者。

管理费按前一日基金资产净值每日计提，按自然季度支付。

业绩报酬：
A份额：超额收益的30%，每满6个月计提一次。
B份额：收益率小于20%收取30%，超出部分收取60%。
`

const scOverrides = extractShareClassFeeOverrides(multiClassContract)
assert.ok(scOverrides.A, "should have A override")
assert.ok(scOverrides.B, "should have B override")
assert.equal(scOverrides.A?.fee_manage_rate, "1%")
assert.equal(scOverrides.B?.fee_manage_rate, "0%")
assert.ok(scOverrides.A?.fee_manage?.includes("1%"), scOverrides.A?.fee_manage)
assert.ok(scOverrides.B?.fee_manage?.includes("0%"), scOverrides.B?.fee_manage)
assert.ok((scOverrides.A?.fee_manage ?? "").length <= 90)

// No overrides when all classes have the same rate
const singleRateContract = `
A类份额：年管理费率为1%。
B类份额：年管理费率为1%。
`
const scSingle = extractShareClassFeeOverrides(singleRateContract)
assert.ok(!scSingle.A && !scSingle.B, "same rate should not generate overrides")

// No overrides when contract has only one class
const oneClassContract = `本基金年管理费率为1%，每日计提。`
const scOne = extractShareClassFeeOverrides(oneClassContract)
assert.ok(Object.keys(scOne).length === 0, "single-class contract should not generate overrides")

// 金时信星际风云一号：R>0% is the excess trigger, not 业绩基准0%。A 30% / B 20% / C 不收取。
const azh88 = `
4、业绩报酬
本基金对 C 类基金份额不收取业绩报酬。其他类别基金份额将按照如下约定计提业绩报酬。

（1）业绩报酬计提原则
当条件满足时，以赎回申请日、基金清算日或财产分配权益登记日为业绩报酬计提日，采用实际收益率方法计提。同一基金份额连续两次计提日间隔不得少于 6 个月，赎回、清算或合同另有约定除外。

（2）业绩报酬计提方法
基金份额累计净值。计提期间实际收益率 R 的计算公式为：
R = (A - B) / C × 100%
A 为本次业绩报酬计提日的基金份额累计净值；
B 为上次业绩报酬计提日（若无则为份额参与本基金之日）的基金份额累计净值；
C 为上次业绩报酬计提日（若无则为份额参与本基金之日）的基金份额净值。
计提基准日为赎回申请日、基金清算日或财产分配权益登记日。

A类基金份额：
若 R ≤ 0%，不计提业绩报酬。
若 R > 0%，基金管理人提取超过 0% 部分的 30% 作为业绩报酬。
实际收益率（R） 计提比例 业绩报酬（H）计算方法
R ≤ 0% 0 H = 0
0% < R 30% H = (R - 0%) × 30% × C × F

B类基金份额：
若 R ≤ 0%，不计提业绩报酬。
若 R > 0%，基金管理人提取超过 0% 部分的 20% 作为业绩报酬。
实际收益率（R） 计提比例 业绩报酬（H）计算方法
R ≤ 0% 0 H = 0
0% < R 20% H = (R - 0%) × 20% × C × F

F 为基准日投资者持有份额（清算或分配）或退出份额（赎回）。

（3）业绩报酬的支付
管理人或受托服务机构计算，管理人复核后通知托管人于 5 个工作日内支付。
`

assert.ok(isWeakFeePay("按业绩基准计提，业绩基准0%"))
assert.ok(isWeakFeePay("按超额计提，业绩基准0%；按超额计提，业绩基准6%，计提比例40%。"))
assert.ok(isWeakFormula("基准0%"))
assert.ok(isWeakFormula("基准0%；C类不收取；H=(R-6%)×30%×C×F"))

const azhPay = summarizeFeePayDesc(azh88)
assert.ok(azhPay && azhPay.includes("A类") && azhPay.includes("30%"), azhPay)
assert.ok(azhPay && azhPay.includes("B类") && azhPay.includes("20%"), azhPay)
assert.ok(azhPay && /C类不收取/.test(azhPay), azhPay)
assert.ok(azhPay && !azhPay.includes("业绩基准0%"), azhPay)

const azhFormula = extractFeePayFormulaFromText(azh88)
assert.ok(azhFormula && azhFormula.includes("30%"), azhFormula)
assert.ok(azhFormula && azhFormula.includes("20%"), azhFormula)
assert.ok(azhFormula && /C类不收取/.test(azhFormula), azhFormula)
assert.ok(azhFormula && /R\s*=/.test(azhFormula), azhFormula)
assert.ok(azhFormula && !azhFormula.includes("基准0%"), azhFormula)

const azhFilled = fillMissingElementsFromKeywords(azh88, {
  fee_pay: "按业绩基准计提，业绩基准0%",
  fee_pay_formula: "基准0%",
})
assert.ok(azhFilled.fee_pay?.includes("20%"), azhFilled.fee_pay)
assert.ok(azhFilled.fee_pay?.includes("30%"), azhFilled.fee_pay)
assert.ok(!azhFilled.fee_pay?.includes("业绩基准0%"), azhFilled.fee_pay)
assert.ok(azhFilled.fee_pay_formula?.includes("20%"), azhFilled.fee_pay_formula)
assert.ok(azhFilled.fee_pay_formula?.includes("30%"), azhFilled.fee_pay_formula)

const azhGlued = fillMissingElementsFromKeywords(azh88, {
  fee_pay: "按超额计提，业绩基准0%；按超额计提，业绩基准6%，计提比例40%。",
  fee_pay_formula: "基准0%；C类不收取；H=(R-6%)×30%×C×F",
})
assert.ok(azhGlued.fee_pay?.includes("A类") && azhGlued.fee_pay.includes("B类"), azhGlued.fee_pay)
assert.ok(azhGlued.fee_pay?.includes("C类"), azhGlued.fee_pay)
assert.ok(!azhGlued.fee_pay?.includes("业绩基准6%"), azhGlued.fee_pay)
assert.ok(azhGlued.fee_pay_formula?.includes("A类") && azhGlued.fee_pay_formula.includes("B类"), azhGlued.fee_pay_formula)
assert.ok(!azhGlued.fee_pay_formula?.includes("基准0%"), azhGlued.fee_pay_formula)

const azhSc = extractShareClassFeeOverrides(azh88)
assert.ok(azhSc.A?.fee_pay?.includes("30%"), azhSc.A?.fee_pay)
assert.ok(azhSc.B?.fee_pay?.includes("20%"), azhSc.B?.fee_pay)
assert.ok(azhSc.C?.fee_pay?.includes("不收取"), azhSc.C?.fee_pay)

// 棕榈滩泰来四号：分类表「计提基准：年化10%；计提比例：50%」/ B类不计提。禁止只写10% hurdle.
const agt37a = `
本基金对 A 类份额和 B 类份额的部分分类约定如下：
A类份额 B类份额
分类标准 向除 B 类份额投资者以外的其它合格投资者募集的基金份额 向本基金管理人管理的其他私募基金募集的基金份额
认购费率 0% 0%
申购费率 0% 0%
年管理费率 1% 1%
业绩报酬（计算方式详见“私募基金的费用与税收”章节之“基金的业绩报酬”）
计提基准：年化 10%；
计提比例：50%；
不计提业绩报酬；
4、基金的业绩报酬
R=（Tn - T0）/ T1 × 365 / T ×100%；
当 R - B >0 时，E=K×T1×（R - B）×T/365×Q；
`
assert.ok(isWeakFeePay("A类份额计提基准：年化10%"))
assert.ok(isWeakFormula("R= (Tn - T0) / T1 × 365 / T × 100%; E=K×T1× (R - B) ×T/365×Q"))

const agtPay = summarizeFeePayDesc(agt37a)
assert.ok(agtPay && agtPay.includes("10%"), agtPay)
assert.ok(agtPay && agtPay.includes("50%"), agtPay)
assert.ok(agtPay && /B类不收取/.test(agtPay), agtPay)
assert.ok(agtPay && agtPay.indexOf("A类") < agtPay.indexOf("B类"), agtPay)

const agtFormula = extractFeePayFormulaFromText(agt37a)
assert.ok(agtFormula && agtFormula.includes("50%"), agtFormula)
assert.ok(agtFormula && /R\s*=/.test(agtFormula), agtFormula)
assert.ok(agtFormula && !/[×x*]Q/.test(agtFormula.replace(/\s/g, "")), agtFormula)

const agtFilled = fillMissingElementsFromKeywords(agt37a, {
  fee_pay: "A类份额计提基准：年化10%",
  fee_pay_formula: "R= (Tn - T0) / T1 × 365 / T × 100%; E=K×T1× (R - B) ×T/365×Q",
})
assert.ok(agtFilled.fee_pay?.includes("50%"), agtFilled.fee_pay)
assert.ok(agtFilled.fee_pay?.includes("10%"), agtFilled.fee_pay)
assert.ok(agtFilled.fee_pay_formula?.includes("50%"), agtFilled.fee_pay_formula)
assert.ok(!isWeakFeePay("A类份额计提基准：年化10%；计提比例：50%；B类份额不计提业绩报酬"))

const zhongliang19 = `
认购费率 0% 0% 0%
申购费率 0% 0% 0%
赎回费率（赎回费（含短期赎回费）全部归入整体基金资产且不得减免。）
本基金A类份额：持有期低于90天（不含）的，赎回费率为1%，持有期在90天及以上的，赎回费率为0%。
本基金B类份额：持有期
低于90天（不含）的，赎回
费率为1%，持有期在90天及
以上的，赎回费率为0%。
本基金C类份额：持有期低于90天（不含）的，赎回费率为1%，持有期在90天及以上的，赎回费率为0%。
年管理费率 0% 1% 1%
`
assert.equal(extractFeeRedeemFromText(zhongliang19), "持有不足90天赎回费1%，满90天0%。")
const laixiRedeem = `
2、赎回费率
本基金赎回采用差异化赎回费率：A类份额投资者所赎回份额持有时间小于91天的为0.3%;大于等于91天的为0.00%;；B类份额投资者所赎回份额持有时间小于91天的为0.05%;大于等于91天的为0.00%;C类份额投资者所赎回份额持有时间小于91天的为0.3%;大于等于91天的为0.00%。
本基金全体份额持有人申请赎回所持有的基金份额，致使本基金所有基金份额被赎回，且无在途申购申请的，按照本合同的约定，本基金应进入清算程序，此情况下按照清算处理，不收取赎回费。
`
assert.equal(
  extractFeeRedeemFromText(laixiRedeem),
  "A类持有不足91天赎回费0.3%，满91天0%；B类持有不足91天赎回费0.05%，满91天0%；C类持有不足91天赎回费0.3%，满91天0%。",
)
const laixiPlan = planShareClassesFromText(laixiRedeem)
assert.equal(laixiPlan.shareClassOverrides.A?.fee_redeem, "持有不足91天赎回费0.3%，满91天0%。")
assert.equal(laixiPlan.shareClassOverrides.B?.fee_redeem, "持有不足91天赎回费0.05%，满91天0%。")
assert.equal(laixiPlan.shareClassOverrides.C?.fee_redeem, "持有不足91天赎回费0.3%，满91天0%。")
const laixiFilled = fillMissingElementsFromKeywords(laixiRedeem, { fee_redeem: "0%" })
assert.equal(laixiFilled.fee_redeem, extractFeeRedeemFromText(laixiRedeem))
assert.ok(shouldUpgradeFeeRedeem(
  "持有不足91天赎回费0.3%，满91天0%。",
  laixiFilled.fee_redeem,
))
const laixiRedeemFromOneClass = fillMissingElementsFromKeywords(laixiRedeem, {
  fee_redeem: "持有不足91天赎回费0.3%，满91天0%。",
})
assert.equal(laixiRedeemFromOneClass.fee_redeem, extractFeeRedeemFromText(laixiRedeem))
assert.equal(extractFeeRedeemFromText("本基金的赎回费率为0%。不收取其他费用。"), "0%")
assert.equal(
  extractFeeRedeemFromText("本基金持有期限低于90天（不含）的赎回费率为0.5%，基金份额持有期在90天及以上的赎回费率为0%。"),
  "持有不足90天赎回费0.5%，满90天0%。",
)
const zhongliangFilled = fillMissingElementsFromKeywords(zhongliang19, { fee_redeem: "0%" })
assert.equal(zhongliangFilled.fee_redeem, "持有不足90天赎回费1%，满90天0%。")
const xinanFilled = fillMissingElementsFromKeywords(
  "2、赎回费率 本基金持有期限低于90天（不含）的赎回费率为0.5%，基金份额持有期在90天及以上的赎回费率为0%。",
  { fee_redeem: "90天内赎回费0.5%，90天以上无赎回费" },
)
assert.equal(xinanFilled.fee_redeem, "持有不足90天赎回费0.5%，满90天0%。")
assert.equal(summarizeRedeemFee("90天内赎回费0.5%，90天以上无赎回费"), "0.5%/0%")
assert.equal(summarizeRedeemFee("持有不足90天赎回费0.5%，满90天0%。"), "0.5%/0%")
assert.equal(summarizeRedeemFee("不收取赎回费"), "0%")

const openDayGlossaryThenFixed = `
第十二条 释义
开放日：指本基金开放申购、赎回等业务的日期。开放日包括固定开放日和临时开放日。
第十三条 基金的申购与赎回
（一）开放日
本基金的固定开放日为每周二、周四（如遇非交易日则顺延至下一个交易日）。
基金管理人可设置临时开放日。
`
assert.equal(extractOpenDayFromText(openDayGlossaryThenFixed), "每周二、周四")
assert.ok(isWeakOpenDay("开放日包括固定开放日和临时开放日"))
assert.ok(isWeakOpenDay("开放日包括固定开放日和临时开放日。"))
assert.ok(!isWeakOpenDay("每周二、周四"))
assert.ok(shouldUpgradeOpenDay("开放日包括固定开放日和临时开放日", "每周二、周四"))
assert.ok(shouldUpgradeOpenDay(
  "周一、三、五为固定开放日，如开放日遇节假日则顺延至下一工作日；指管理人正式受理基金申购或赎回业务的工作日，包括固定开放日和临时开放日。",
  "每周一、周三、周五",
))
const openDayFilled = fillMissingElementsFromKeywords(openDayGlossaryThenFixed, {
  open_day: "开放日包括固定开放日和临时开放日",
})
assert.equal(openDayFilled.open_day, "每周二、周四")
assert.equal(
  extractOpenDayFromText("本基金固定开放日为每个自然周的最后一个交易日，接受申购和赎回申请。"),
  "每周最后一个交易日",
)
assert.equal(
  extractOpenDayFromText("本基金固定开放日为每个自然周的周三，接受申购和赎回申请。"),
  "每周三",
)
assert.equal(
  extractOpenDayFromText("开放日为每周的第3、4个工作日，无对应工作日的，则不开放。"),
  "每周第3、4个工作日",
)
assert.equal(
  extractOpenDayFromText("周一、三、五为固定开放日，如开放日遇节假日则顺延至下一工作日。"),
  "每周一、周三、周五",
)
assert.equal(
  extractOpenDayFromText("开放日：指本基金开放申购、赎回等业务的日期。开放日包括固定开放日和临时开放日。"),
  null,
)
assert.ok(isWeakOpenDay("私募基金管理人办理基金份额申购、赎回业务的交易日。"))
assert.ok(isWeakOpenDay("开放日（如有）：私募基金管理人办理基金份额申购、赎回业务的交易日。"))
assert.ok(isWeakOpenDay("基金管理人办理基金申购和/或赎回业务的工作日。"))
assert.ok(!isWeakOpenDay("本基金开放日为每自然月最后一个工作日。管理人可根据实际情况增设临时开放日。"))
assert.ok(!isWeakOpenDay("每年2月、5月、8月、11月的最后五个工作日为固定开放日；临时开放日仅可办理赎回。"))
assert.ok(shouldUpgradeOpenDay(
  "私募基金管理人办理基金份额申购、赎回业务的交易日。",
  "每周三、周四",
))
const zhenCai = fillMissingElementsFromKeywords(
  "本基金的固定开放日为每周三、每周四，开放申购和赎回。",
  { open_day: "私募基金管理人办理基金份额申购、赎回业务的交易日。" },
)
assert.equal(zhenCai.open_day, "每周三、周四")
const zhenCaiLlm = fillMissingElementsFromKeywords("无关文本", {
  open_day: "每周三,每周四开放申购和赎回",
})
assert.equal(zhenCaiLlm.open_day, "每周三、周四")

const huafuOpen = "本基金存续期内申购和赎回开放日为本基金成立之日后【每周第一个交易日】。私募基金投资者可在本基金开放日申购或赎回本基金。基金管理人有权根据基金运作需求设置临时开放日。临时开放日具体以基金管理人公告或函件为准，原则上不得利用临时开放日安排继续申购。"
assert.equal(summarizeOpenDay(huafuOpen), "每周一")
assert.equal(summarizeOpenDay("每个自然周的第一个工作日开放申购赎回"), "每周一")
assert.equal(summarizeOpenDay("每周第2个交易日"), "每周二")
assert.equal(summarizeOpenDay("每个自然周的最后一个工作日"), "每周五")
assert.equal(summarizeOpenDay("每周最后一个交易日"), "每周五")
assert.equal(
  summarizeOpenDay("（2025年5月调整）基金的申购赎回开放日为【每月15号（如遇非交易日，则顺延至下一个交易日）和每月最后一个交易日】"),
  "每月15，31日",
)
assert.equal(summarizeOpenDay("每自然月份的 1 号和 15 号，非工作日顺延"), "每月1，15日")
assert.equal(summarizeOpenDay("每月的1号和15号"), "每月1，15日")
assert.equal(summarizeOpenDay("FOF投资产品池"), null)
assert.equal(summarizeOpenDay("FOF投资产品池；每个工作日"), "每个交易日")
assert.equal(summarizeOpenDay("2025-07-11"), null)
assert.ok(isWeakOpenDay("FOF投资产品池"))
assert.ok(isWeakOpenDay("2025-07-11"))
assert.ok(!isWeakOpenDay("FOF投资产品池；每个工作日"))

assert.equal(summarizeRedeemFee("0.000000"), "0%")
assert.equal(summarizeManageFee("0.010000", "0.0"), "1%")
assert.equal(summarizeManageFee("0.010000", "0.00%"), "1%")
assert.equal(summarizeManageFee(null, "0.01"), "1%")
assert.equal(summarizePerfFee("0.200000"), "20%")
assert.equal(summarizeManageFee("年管理费率1%，每日计提", "0"), "1%")
assert.equal(
  summarizeOpenDay("封闭期结束之后的每自然季度首月（即1、4、7、10月）第5个自然日，如遇非交易日，则顺延至下一交易日。"),
  "每季首月第5日",
)
assert.ok(isWeakFeeManage("0.010000"))
assert.ok(isWeakFeePay("0.200000"))
assert.ok(isWeakShortFee("0.001000"))
assert.equal(fundNameKey("六妙星豪鑫3号私募证券投资基金A类"), "六妙星豪鑫3号")
assert.equal(fundNameKey("六妙星豪鑫3号私募证券投资基金A类份额"), "六妙星豪鑫3号")
assert.equal(fundNameKey("六妙星豪鑫3号A类"), "六妙星豪鑫3号")
assert.equal(fundNameKey("诚奇睿盈对冲2号私募证券投资基金A类"), "诚奇睿盈对冲2号")
assert.notEqual(fundNameKey("六妙星豪鑫3号A类"), fundNameKey("六妙星豪鑫6号A类"))

assert.equal(
  splitClassLabeledField("A类超额计提30%；B类超额计提20%；R=(A-B)/C×100%", "B"),
  "B类超额计提20%；R=(A-B)/C×100%",
)
assert.equal(splitClassLabeledField("A类超额计提30%；B类超额计提20%；R=(A-B)/C×100%", "C"), null)
assert.equal(
  splitClassLabeledField("A类计提基准：年化10%；计提比例：50%；B类不计提", "A"),
  "A类计提基准：年化10%；计提比例：50%",
)

const sameFeeClasses = `
本基金设置A类和B类两类份额。
A类份额年管理费率为1%，每日计提。
B类份额年管理费率为1%，每日计提。
开放日为每周三。预警线0.8。
`
assert.deepEqual(shareClassesDefinedInContract(sameFeeClasses), ["A", "B"])
assert.deepEqual(planShareClassesFromText(sameFeeClasses).shareClassOverrides, {})
assert.deepEqual(
  shareClassesDefinedInContract("本基金可投资于其他私募基金A类份额和B类份额。本基金年管理费率为1%。"),
  [],
)

const classFees = feeFieldsForShareClass(
  {
    fee_manage_rate: "1%",
    fee_manage: "A类年管理费率1%；B类年管理费率0%",
    fee_pay: "A类超额计提30%；B类超额计提20%；C类不收取",
    fee_pay_formula: "A类超额计提30%；B类超额计提20%；R=(A-B)/C×100%",
  },
  extractShareClassFeeOverrides(multiClassContract),
  "B",
)
assert.ok(classFees.fee_manage_rate === "0%" || classFees.fee_manage?.includes("0%"), JSON.stringify(classFees))
assert.ok(!classFees.fee_manage?.includes("A类"), classFees.fee_manage)
assert.ok(classFees.fee_pay?.includes("20%") || classFees.fee_pay?.includes("60%"), classFees.fee_pay)
assert.ok(!classFees.fee_pay?.includes("A类"), classFees.fee_pay)
assert.equal(
  feeFieldsForShareClass(
    { fee_manage: "年管理费率1%，每日计提，按自然季度支付。", fee_trust: "年托管费率0.02%" },
    {},
    "A",
  ).fee_manage,
  "年管理费率1%，每日计提，按自然季度支付。",
)
assert.equal(
  feeFieldsForShareClass(
    { fee_pay: "A类超额计提30%；B类超额计提20%" },
    {},
    "C",
  ).fee_pay,
  undefined,
)

const purchaseSplit = `
本基金设置A类份额和B类份额。
A类份额申购费率为0%，首次净申购金额应不低于100万元。
B类份额申购费率为1%，首次净申购金额应不低于500万元。
`
const purchasePlan = planShareClassesFromText(purchaseSplit)
assert.equal(purchasePlan.shareClassOverrides.A?.fee_purchase, "0%")
assert.equal(purchasePlan.shareClassOverrides.B?.fee_purchase, "1%")
assert.ok(purchasePlan.shareClassOverrides.A?.add_amount?.includes("100"), purchasePlan.shareClassOverrides.A?.add_amount)
assert.ok(purchasePlan.shareClassOverrides.B?.add_amount?.includes("500"), purchasePlan.shareClassOverrides.B?.add_amount)
assert.deepEqual(purchasePlan.shareClasses, ["A", "B"])

// 全额收益计提 + 计提后年化不低于基准。PDF 常把 MIN 括号拆开，比例写在「提取比例（以P代表）为50%」。
const fullReturnFloor = `
4、业绩报酬
（1）业绩报酬的计提原则：
基金业绩报酬提取比例（计算公式中以P代表）为50%。
基金份额持有人每笔所持份额在持有期的年化收益率大于业绩报酬计提基准（计算公式中以B代表）（6%）时，对持有期全额收益按【50%】比例进行计提，但计提后基金份额持有人年化收益率不低于业绩报酬计提基准。
（2）业绩报酬的计算公式
PFij = 0，当 R < 6%
MIN R ∗ 50% ∗ HWMij' ∗ Tij / 365 ∗ Fij， (R − 6%) ∗ HWMij' ∗ Tij / 365 ∗ Fij ，当 6% ≤ R
`
const floorPay = summarizeFeePayDesc(fullReturnFloor)
assert.equal(
  floorPay,
  "按业绩基准计提，业绩基准6%，全额收益计提比例50%，计提后年化不低于基准。",
)
assert.ok(floorPay && !isWeakFeePay(floorPay), floorPay)
const floorFormula = extractFeePayFormulaFromText(fullReturnFloor)
assert.ok(floorFormula && floorFormula.includes("基准6%"), floorFormula)
assert.ok(floorFormula && floorFormula.includes("50%"), floorFormula)
assert.ok(floorFormula && /MIN\(R×50%,R-6%\)/.test(floorFormula), floorFormula)
assert.ok(floorFormula && !floorFormula.includes("超额计提"), floorFormula)
assert.ok(floorFormula && !isWeakFormula(floorFormula), floorFormula)
const floorFilled = fillMissingElementsFromKeywords(fullReturnFloor, {
  fee_pay: "基金业绩报酬提取比例（计算公式中以P代表）为50%。业绩报酬提取时点为固定计提确认日、分红确认日、赎回确认日和基金终止确认日。对持有期全额收益按50%比例进行计提，但计提后不低于基准。",
  fee_pay_formula: null,
})
assert.equal(floorFilled.fee_pay, floorPay)
assert.equal(floorFilled.fee_pay_formula, floorFormula)

console.log("fund-contract-element-keywords: ok")

// ── segmented / tiered redeem and purchase fee tables ──────────────────────
const jundanRedeemTable = `
（七）申购、赎回的费用
1、申购费
本基金不收取申购费用，申购费率为0%。
2、赎回费
本基金的赎回费率如下表：
份额持有天数（D）
赎回费率
D＜3个月
0.5%
D≥3个月
0%
基金终止或清算
0%
本基金红利再投份额不收取赎回费（含短期赎回费）；本基金赎回费（含短期赎回费）全额归入整体基金资产。
`
assert.equal(extractFeeRedeemFromText(jundanRedeemTable), "持有不足90天赎回费0.5%，满90天0%。")
assert.equal(extractFeePurchaseFromText(jundanRedeemTable), "0%")
const jundanFilledZero = fillMissingElementsFromKeywords(jundanRedeemTable, { fee_redeem: "0%", fee_purchase: null })
assert.equal(jundanFilledZero.fee_redeem, "持有不足90天赎回费0.5%，满90天0%。")
assert.equal(jundanFilledZero.fee_purchase, "0%")

const yaosuFourTier = `
2、赎回费用
持有天数（天） 赎回费率
【0】天-【90】天 【1】%
【90】天（含）-【180】天 【0.5】%
【180】天（含）-【365】天 【0.25】%
【365】天（含）以上 【0】%
`
assert.equal(
  extractFeeRedeemFromText(yaosuFourTier),
  "持有不足90天赎回费1%，90天（含）至180天0.5%，180天（含）至365天0.25%，满365天0%。",
)
const fourTierFilled = fillMissingElementsFromKeywords(yaosuFourTier, { fee_redeem: "0%" })
assert.equal(
  fourTierFilled.fee_redeem,
  "持有不足90天赎回费1%，90天（含）至180天0.5%，180天（含）至365天0.25%，满365天0%。",
)

const purchaseAmountTiers = `
认购费
认购金额 认购费率
100万以下 1%
100万-300万 0.5%
300万以上 0%
`
assert.equal(extractFeePurchaseFromText(purchaseAmountTiers), "100万元以下1%，100万-300万元0.5%，300万元及以上0%。")

const laixiPerf = `
本基金B类份额不收取业绩报酬；
本基金A和C类份额业绩报酬采取以下计提方式：
R=（Tn- T0）/ T1 ×365/ T ×100%
A 类份额：当收益率在3.5%之内时，不计提;当收益率大于3.5%时，超出部分计提比例为 32%，即 E=K*（R-【3.5】%）* T/365 * 【32】%；
C 类份额：当收益率在3.5%之内时，不计提;当收益率大于3.5%时，超出部分计提比例为 40%，即 E=K*（R-【3.5】%）* T/365 * 【40】%。
`
assert.equal(
  summarizeFeePayDesc(laixiPerf),
  "按业绩基准计提，A类计提基准年化3.5%，计提比例32%；B类不收取；C类计提基准年化3.5%，计提比例40%。",
)
const laixiPerfFormula = extractFeePayFormulaFromText(laixiPerf)
assert.ok(laixiPerfFormula?.includes("【32】"), laixiPerfFormula)
assert.ok(laixiPerfFormula?.includes("【40】"), laixiPerfFormula)
assert.ok(laixiPerfFormula?.includes("B类不收取"), laixiPerfFormula)
const laixiPerfFilled = fillMissingElementsFromKeywords(laixiPerf, {
  fee_pay: "年化收益率超过1.8%以上部分，按30%比例提取。",
  fee_pay_formula: "E=K* (R-【3.5】%) * T/365 * 【32】%; R= (Tn- T0) / T1 ×365/ T ×100%",
})
assert.equal(laixiPerfFilled.fee_pay, summarizeFeePayDesc(laixiPerf))
assert.ok(laixiPerfFilled.fee_pay_formula?.includes("40%"), laixiPerfFilled.fee_pay_formula)
assert.ok(shouldUpgradeFeePay("计提比例30%。", laixiPerfFilled.fee_pay))
assert.ok(shouldUpgradeFeePay(
  "A类计提比例30%；B类计提比例30%；C类计提比例30%。",
  laixiPerfFilled.fee_pay,
))
assert.ok(shouldUpgradeFormula(
  "E=K* (R-【3.5】%) * T/365 * 【32】%",
  laixiPerfFilled.fee_pay_formula,
))
const laixiPerfCopied = fillMissingElementsFromKeywords(laixiPerf, {
  fee_pay: "A类计提比例30%；B类计提比例30%；C类计提比例30%。",
  fee_pay_formula: "E=K* (R-【3.5】%) * T/365 * 【32】%",
})
assert.equal(laixiPerfCopied.fee_pay, summarizeFeePayDesc(laixiPerf))
assert.ok(laixiPerfCopied.fee_pay_formula?.includes("【40】"), laixiPerfCopied.fee_pay_formula)

const laixiManage = `
本基金 A类份额的管理费率为年费率 0.48%，按前一自然日 A类份额基金资产净值的年费率计提，自基金成立日起，每日计提，逐日累计。
本基金 B类份额的管理费率为年费率 0.1%，按前一自然日 B类份额基金资产净值的年费率计提，自基金成立日起，每日计提，逐日累计。
本基金 C类份额的管理费率为年费率 0.6%，按前一自然日 C类份额基金资产净值的年费率计提，自基金成立日起，每日计提，逐日累计。
于每自然季结束后的十五个工作日之内，将管理费从基金财产中支付至私募基金管理人账户。
`
assert.equal(
  summarizeFeeManageDesc(laixiManage),
  "A类年管理费率0.48%；B类年管理费率0.1%；C类年管理费率0.6%，每日计提，按自然季度支付。",
)
const laixiManagePlan = planShareClassesFromText(laixiManage)
assert.equal(laixiManagePlan.shareClassOverrides.A?.fee_manage_rate, "0.48%")
assert.equal(laixiManagePlan.shareClassOverrides.B?.fee_manage_rate, "0.1%")
assert.equal(laixiManagePlan.shareClassOverrides.C?.fee_manage_rate, "0.6%")
const laixiManageFilled = fillMissingElementsFromKeywords(laixiManage, {
  fee_manage: "年管理费率0.48%，每日计提。",
  fee_manage_rate: "0.48%",
})
assert.equal(laixiManageFilled.fee_manage, summarizeFeeManageDesc(laixiManage))
assert.equal(laixiManageFilled.fee_manage_rate, null)
assert.equal(summarizeManageFee(laixiManageFilled.fee_manage, laixiManageFilled.fee_manage_rate), "A0.48%/B0.1%/C0.6%")
assert.ok(shouldUpgradeFeeManage(
  "年管理费率0.48%，每日计提。",
  laixiManageFilled.fee_manage,
))
assert.ok(shouldUpgradeFeeManage(
  "A类年管理费率0.48%；B类年管理费率0.48%；C类年管理费率0.48%。",
  laixiManageFilled.fee_manage,
))
assert.equal(shouldUpgradeFeeManage(
  laixiManageFilled.fee_manage,
  "A类年管理费率1%；B类年管理费率0.5%。",
), false)
const laixiManageCopied = fillMissingElementsFromKeywords(laixiManage, {
  fee_manage: "A类年管理费率0.48%；B类年管理费率0.48%；C类年管理费率0.48%，每日计提。",
  fee_manage_rate: "0.48%",
})
assert.equal(laixiManageCopied.fee_manage, summarizeFeeManageDesc(laixiManage))
assert.equal(laixiManageCopied.fee_manage_rate, null)

const classManage = laixiManageFilled.fee_manage
const classPay = laixiPerfFilled.fee_pay
const classFormula = laixiPerfFilled.fee_pay_formula
const classRedeem = extractFeeRedeemFromText(laixiRedeem)
const stored = {
  fee_redeem: "0%",
  fee_manage: "年管理费率0.48%，每日计提。",
  fee_manage_rate: "0.48%",
  fee_pay: "年化收益率超过1.8%以上部分，按30%比例提取。",
  fee_pay_formula: "E=K* (R-【3.5】%) * T/365 * 【32】%",
}
const fetched = {
  fee_redeem: classRedeem,
  fee_manage: classManage,
  fee_manage_rate: null,
  fee_pay: classPay,
  fee_pay_formula: classFormula,
}
const filledBody = buildFillEmptyWriteBody("SGH169", fetched, stored)
assert.equal(filledBody.fee_redeem, classRedeem)
assert.equal(filledBody.fee_manage, classManage)
assert.equal(filledBody.fee_manage_rate, null)
assert.equal(filledBody.fee_pay, classPay)
assert.equal(filledBody.fee_pay_formula, classFormula)
const overwriteBody = buildOverwriteNonEmptyWriteBody("SGH169", fetched, [])
assert.equal(overwriteBody.fee_manage, classManage)
assert.equal(overwriteBody.fee_manage_rate, null)
assert.equal(overwriteBody.fee_pay, classPay)
const shareBody = buildOverwriteNonEmptyWriteBody("SGH169B", {
  ...fetched,
  fee_manage: "年管理费率0.1%，每日计提，按自然季度支付。",
  fee_manage_rate: "0.1%",
}, [])
assert.equal(shareBody.fee_manage_rate, "0.1%")

const jundanManage = "本基金A 类份额的年管理费率R 为1%，B 类份额的年管理费率R 为0.5%。每日计提，按季支付。"
assert.ok(summarizeFeeManageDesc(jundanManage)?.includes("A类"), summarizeFeeManageDesc(jundanManage))
assert.ok(summarizeFeeManageDesc(jundanManage)?.includes("0.5%"), summarizeFeeManageDesc(jundanManage))
const jundanManageFilled = fillMissingElementsFromKeywords(jundanManage, { fee_manage: "年管理费率1%，每日计提，按自然季度支付。" })
assert.ok(jundanManageFilled.fee_manage?.includes("B类"), jundanManageFilled.fee_manage)
assert.ok(jundanManageFilled.fee_manage?.includes("0.5%"), jundanManageFilled.fee_manage)

const jundanPerf = `
3、基金管理人收取的业绩报酬
管理人将根据委托人每笔投资的期间年化收益率（R），当期间年化收益率大
于【8】%时，对所有收益按照【50】%的比例收取业绩报酬，且计提后该笔份额
的期间年化收益率不低于【8】%。
①期间年化收益率计算
R = [（P1-P0）/P0x] ×（365÷T）×100%
②管理人以超额比例的方式提取业绩报酬，具体计算公式如下：
E = min[N×P0x×R×50%×( T÷365 ), N×P0x×( R-8%)×( T÷365 )]
`
const jundanPay = summarizeFeePayDesc(jundanPerf)
assert.ok(jundanPay && jundanPay.includes("8%") && jundanPay.includes("50%"), jundanPay)
const jundanFormula = extractFeePayFormulaFromText(jundanPerf)
assert.ok(jundanFormula && jundanFormula.includes("50%") && jundanFormula.includes("P0x"), jundanFormula)
const jundanPayFilled = fillMissingElementsFromKeywords(jundanPerf, {
  fee_pay: "按业绩基准计提，业绩基准8%。",
  fee_pay_formula: "基准8%；R = [（P1-P0）/P0x] ×（365÷T）×100%",
})
assert.ok(jundanPayFilled.fee_pay?.includes("50%"), jundanPayFilled.fee_pay)
assert.ok(jundanPayFilled.fee_pay_formula?.includes("50%"), jundanPayFilled.fee_pay_formula)

const combinedFromParts = combinePerfFeeText(
  "本基金对所有收益按照50%的比例收取业绩报酬，且计提后该笔份额年化收益率不低于8%。",
  "基准8%；全额收益计提比例50%，计提后不低于基准；R = [（P1-P0）/P0x] ×（365÷T）×100%；R≥8%取MIN(R×50%,R-8%)。",
)
assert.ok(combinedFromParts?.includes("50%"), combinedFromParts)
assert.ok(combinedFromParts?.includes("8%"), combinedFromParts)
assert.ok(combinedFromParts?.includes("P0x"), combinedFromParts)
assert.ok(combinedFromParts?.includes("MIN"), combinedFromParts)
assert.equal(combinePerfFeeText("全额收益计提50%，计提后不低于8%。", "—"), "全额收益计提50%，计提后不低于8%。")
assert.equal(combinePerfFeeText("—", "R = (P1-P0)/P0x"), "R = (P1-P0)/P0x")
assert.equal(
  combinePerfFeeText("计提比例50%；R=(A-B)/C×100%", "R=(A-B)/C×100%"),
  "计提比例50%；R=(A-B)/C×100%",
)

const longPay = "本基金业绩报酬计提基准日为除息日（若有）、赎回申请日和基金终止日。对持有期全额收益按50%比例进行计提，但计提后年化收益率不低于8%。基准8%；R = [（P1-P0）/P0x] ×（365÷T）×100%；R≥8%取MIN(R×50%,R-8%)。"
assert.ok(!isWeakFeePay(longPay), longPay)
assert.ok(isWeakFeePay("按业绩基准计提，业绩基准0%"))

const mergedJundan = mergePerfFeeFields({
  fee_pay: "对所有收益按照50%的比例收取业绩报酬，计提后年化不低于8%。",
  fee_pay_formula: "R = [（P1-P0）/P0x] ×（365÷T）×100%；MIN(R×50%,R-8%)",
})
assert.ok(mergedJundan.fee_pay.includes("50%"), mergedJundan.fee_pay)
assert.ok(mergedJundan.fee_pay.includes("P0x"), mergedJundan.fee_pay)
assert.ok(mergedJundan.fee_pay.includes("8%"), mergedJundan.fee_pay)
assert.equal(mergedJundan.fee_pay_formula, "R = [（P1-P0）/P0x] ×（365÷T）×100%；MIN(R×50%,R-8%)")

const keepLong = fillMissingElementsFromKeywords(jundanPerf, { fee_pay: longPay })
assert.ok(keepLong.fee_pay?.includes("P0x"), keepLong.fee_pay)
