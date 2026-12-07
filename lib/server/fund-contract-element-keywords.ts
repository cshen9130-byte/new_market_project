/** Compact keyword extractors. Never return contract-chapter dumps. */

const RISK_LABEL: Record<string, string> = {
  R1: "低风险",
  R2: "中低风险",
  R3: "中风险",
  R4: "中高风险",
  R5: "高风险",
}

const RISK_GRADE_FROM_LABEL: Record<string, string> = {
  低风险: "R1",
  中低风险: "R2",
  中风险: "R3",
  中高风险: "R4",
  高风险: "R5",
}

const LOCK_MAX = 80
const FEE_DESC_MAX = 90
const FORMULA_MAX = 220
const SHORT_MAX = 80

const DUMP_RE =
  /--\s*\d+\s*of\s*\d+\s*--|不可抗力|形式监督|费用的种类|基金费用的种类|划款指令|收费账户|计算方法如下|H\s*[=＝]\s*[E年]|代码：|申购申请及确认|洗钱风险|客户身份识别|可疑交易|强制赎回份额不受|可以在基金财产中列支|费用计提方法|私募办法/

function collapseWs(value: string): string {
  return value.replace(/\u0000/g, "").replace(/[ \t\u00a0]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()
}

function isDumpText(value: string, maxChars: number): boolean {
  const s = value.trim()
  if (!s) return true
  if (s.length > maxChars) return true
  if (DUMP_RE.test(s)) return true
  if ((s.match(/。/g) || []).length >= 3) return true
  if (/\(\s*\d+\s*\)|（\s*\d+\s*）/.test(s) && s.length > 60) return true
  return false
}

/** One line, fullwidth percent normalized. PDF extracts are full of newlines inside sentences. */
function flatten(text: string): string {
  return collapseWs(text.replace(/[\r\n]+/g, " ")).replace(/％/g, "%")
}

/** Table cells wrap mid-phrase: "赎回\\n费率" and "持有期\\n低于" become spaced CJK after flatten. */
function flattenCjk(text: string): string {
  return flatten(text).replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff\d（(])/g, "$1")
}

function nearby(text: string, index: number, before: number, after: number): string {
  return text.slice(Math.max(0, index - before), Math.min(text.length, index + after))
}

function looksLikeToc(text: string, index: number): boolean {
  const after = text.slice(index, Math.min(text.length, index + 60)).replace(/\s+/g, "")
  return /[.…·]{2,}\d{1,3}$/.test(after)
}

function looksLikeGlossary(text: string, index: number): boolean {
  const before = nearby(text, index, 12, 0)
  return /\d{1,3}[、.．]\s*$/.test(before) || /释义|定义/.test(nearby(text, index, 80, 20))
}

function pct(raw: string): string {
  const n = parseFloat(raw.replace(/[％%\s]/g, ""))
  if (!Number.isFinite(n)) return `${raw.replace(/％/g, "%")}%`.replace(/%%$/, "%")
  return `${n}%`
}

function payPhrase(text: string): string | null {
  if (/按自然季度支付|按季度支付|按季支付|每自然季结束后/.test(text)) return "按自然季度支付"
  if (/按月支付|按自然月支付/.test(text)) return "按月支付"
  if (/按年支付|按自然年支付/.test(text)) return "按年支付"
  return null
}

function compactFeeLine(rateLabel: string, rateRaw: string, scope: string): string {
  const bits = [`${rateLabel}${pct(rateRaw)}`]
  if (/每日计提/.test(scope)) bits.push("每日计提")
  const pay = payPhrase(scope)
  if (pay) bits.push(pay)
  return `${bits.join("，")}。`
}

export function isWeakRiskLevel(value: string | null | undefined): boolean {
  const s = (value ?? "").trim()
  if (!s) return true
  if (/^C[1-5]\b/.test(s)) return true
  if (/^—+$/.test(s) || s === "无" || s === "详见合同") return true
  if (/期货是一种高风险|私募基金风险评级标准/.test(s)) return true
  return isDumpText(s, 40)
}

export function isWeakLockPeriod(value: string | null | undefined): boolean {
  const s = (value ?? "").trim()
  if (!s || s === "—" || s === "无" || s === "无锁定期" || /^详见/.test(s)) return true
  if (/针对每一基金份额设有限制赎回的期限|不可抗力|形式监督|开放取消/.test(s)) return true
  if (/申购申请及确认|私募办法|风险揭示书|强制赎回份额不受/.test(s)) return true
  if (/临时开放|固定开放日/.test(s) && !/^(不设置|无|无锁定期)$/.test(s)) return true
  return isDumpText(s, LOCK_MAX)
}

export function isWeakFormula(value: string | null | undefined): boolean {
  const s = (value ?? "").trim()
  if (!s) return true
  if (/^详见|^见合同|^同上|^—+$/.test(s)) return true
  if (/与基金运作有关的费用|基金的管理费；|费用的种类|托管费年费率/.test(s)) return true
  if (/业绩报酬的计提基准日|申购和赎回的金额限制|私募基金合同\s*\d/.test(s) && s.length > 80) return true
  if (/PFij：|其中：E 为应计提|单个基金份额持有人单笔/.test(s) && s.length > 140) return true
  if (/其中[:：]/.test(s) && /应计提的业绩报酬|本计提日/.test(s) && s.length > 100) return true
  if (/^(商解决|划款|账册记录)/.test(s)) return true
  if (s.length < 12 && !/[=＝]/.test(s) && !/计提|提取|公式/.test(s)) return true
  // "基准0%" with no carry rate is a failed parse of R>0% excess sharing (A/B 20%/30%).
  if (isZeroBenchmarkWithoutCarry(s) && !hasNumericCarryRate(s)) return true
  if (isHurdleWithoutCarry(s)) return true
  // E=…×Q with Q never substituted for the contract's 计提比例.
  if (/[×x*]\s*[Qq]\b/.test(s) && !hasNumericCarryRate(s)) return true
  // Mixed leftover: 基准0% glued onto a different hurdle such as H=(R-6%)×30%.
  if (/基准\s*0\s*%/.test(s) && /R\s*[-－]\s*[1-9]/.test(s)) return true
  return isDumpText(s, FORMULA_MAX)
}

function shareClassLabelCount(s: string): number {
  return new Set(s.match(/[ABC]类/g) ?? []).size
}

/** How completely a 业绩报酬 string names classes, waivers, and distinct carry rates. */
function carryClassSpecificity(s: string): { labels: number; waivers: number; distinctRates: number } {
  const waiverClasses = new Set<string>()
  for (const match of s.matchAll(/([ABC])类[^；;。]{0,16}不(?:收取|计提|提取)/g)) {
    if (match[1]) waiverClasses.add(match[1])
  }
  const rateSet = new Set<string>()
  const addRate = (raw: string) => {
    const n = parseFloat(raw)
    if (Number.isFinite(n) && n >= 10 && n <= 100) rateSet.add(String(n))
  }
  for (const match of s.matchAll(/(?:计提比例|超额计提|提取比例)\s*[为是：:]*\s*[【\[]?\s*([\d.]+)\s*%/g)) {
    if (match[1]) addRate(match[1])
  }
  for (const match of s.matchAll(/[【\[]\s*([\d.]+)\s*(?:%\s*[】\]]|[】\]]\s*%)/g)) {
    if (match[1]) addRate(match[1])
  }
  return { labels: shareClassLabelCount(s), waivers: waiverClasses.size, distinctRates: rateSet.size }
}

/** Keyword class schedule is richer than a single carry rate or a copied class list. */
function carryScheduleIsRicher(current: string, next: string): boolean {
  const cur = carryClassSpecificity(current)
  const nxt = carryClassSpecificity(next)
  if (nxt.labels > cur.labels) return true
  if (nxt.waivers > cur.waivers && nxt.labels >= cur.labels) return true
  return nxt.distinctRates >= 2 && nxt.distinctRates > cur.distinctRates && nxt.labels >= cur.labels
}

function isUnlabeledMultiRuleFeePay(s: string): boolean {
  if (shareClassLabelCount(s) >= 2) return false
  if ((s.match(/按(?:超额|业绩基准)计提/g) || []).length >= 2) return true
  const benches = [...s.matchAll(/业绩基准\s*([\d.]+)\s*%/g)].map((m) => m[1])
  return new Set(benches).size >= 2
}

const FEE_PAY_MAX = 1600
const FEE_PAY_CHAPTER_DUMP_RE = /费用的种类|基金费用的种类|--\s*\d+\s*of\s*\d+\s*--|划款指令|收费账户|可以在基金财产中列支/

export function isWeakFeePay(value: string | null | undefined): boolean {
  const s = (value ?? "").trim()
  if (!s || s === "—" || /^-+$/.test(s) || /^详见/.test(s)) return true
  if (/^\d+(?:\.\d+)?$/.test(s)) return true
  // LLM-generated generic "couldn't extract" statements
  if (/未明确(?:说明|规定|披露)|按(?:基金)?合同约定收取/.test(s) && s.length < 60) return true
  if (isZeroBenchmarkWithoutCarry(s)) return true
  if (isHurdleWithoutCarry(s)) return true
  if (isUnlabeledMultiRuleFeePay(s)) return true
  // Combined 说明+公式 text is intentionally longer than a one-line summary.
  // Only reject chapter dumps / oversized blobs, not a complete 业报 write-up.
  if (FEE_PAY_CHAPTER_DUMP_RE.test(s)) return true
  if (s.length > FEE_PAY_MAX) return true
  return false
}

/** True when the text already names a 10%+ carry / 计提比例. */
function hasNumericCarryRate(s: string): boolean {
  if (/(?:计提比例|超额计提|提取比例)\s*[为是：:]*\s*[【[]?\s*[1-9]\d(?:\.\d+)?\s*%/.test(s)) return true
  if (/[ABC]类(?:超额)?计提\s*[1-9]\d/.test(s)) return true
  if (/[×x*]\s*[1-9]\d(?:\.\d+)?\s*%/.test(s)) return true
  if (/部分的\s*[1-9]\d(?:\.\d+)?\s*%/.test(s)) return true
  if (/全部收益的\s*[1-9]\d(?:\.\d+)?\s*%/.test(s)) return true
  return false
}

function isZeroBenchmarkWithoutCarry(s: string): boolean {
  if (!/业绩基准\s*0\s*%|^基准\s*0\s*%|基准\s*0\s*%[；;]/.test(s)) return false
  return !hasNumericCarryRate(s)
}

/** 「计提基准年化10%」with no 计提比例 — incomplete; the catch-up rate is the whole point. */
function isHurdleWithoutCarry(s: string): boolean {
  if (!/(?:计提|业绩)基准|年化\s*\d+(?:\.\d+)?\s*%/.test(s)) return false
  return !hasNumericCarryRate(s)
}

export function isWeakFeeManage(value: string | null | undefined): boolean {
  const s = (value ?? "").trim()
  if (!s || s === "—" || /^-+$/.test(s) || /^详见/.test(s)) return true
  if (/^\d+(?:\.\d+)?$/.test(s)) return true
  return isDumpText(s, FEE_DESC_MAX)
}

export function summarizeFeePayDesc(text: string): string | null {
  const classFees = extractShareClassPerfFees(text)
  const classBits = classFees.map(formatClassPerfPayLine)
  if (!classBits.length) {
    const floor = extractFullReturnFloorPerf(text)
    if (floor) return floor.desc
  }
  if (classBits.length) {
    const flat = flattenCjk(text)
    const hasBench = classFees.some((f) => f.hurdlePct != null && parseFloat(f.hurdlePct) > 0)
    const index = flat.match(/超过同期(中证\s*\d+\s*指数)/)
    const noLoss = /不得产生亏损/.test(flat)
    const prefix = index
      ? `超过${index[1].replace(/\s/g, "")}计提${noLoss ? "，计提后该笔份额不得亏损" : ""}；`
      : hasBench
        ? "按业绩基准计提，"
        : classBits.length > 1
          ? "按实际收益率计提，"
          : "按超额收益计提，"
    return `${prefix}${classBits.join("；")}。`.slice(0, 240)
  }
  const { bench, rate } = formulaBenchRate(text)
  if (!bench && !rate) return null
  const bits = ["按业绩基准计提"]
  if (bench) bits.push(`业绩基准${bench}`)
  if (rate) bits.push(`计提比例${rate}`)
  return `${bits.join("，")}。`.slice(0, 90)
}

export function isWeakAddAmount(value: string | null | undefined): boolean {
  const s = (value ?? "").trim()
  return !s || s === "—" || /^详见/.test(s) || isDumpText(s, 120)
}

export function isWeakShortFee(value: string | null | undefined): boolean {
  const s = (value ?? "").trim()
  if (!s || s === "—" || s === "无" || /^详见/.test(s)) return true
  if (/^\d+(?:\.\d+)?$/.test(s)) return true
  // Custody/admin fees are normally 0.05%-0.3%; ≥0.5% signals garbled extraction
  const high = s.match(/年(?:托管|运营服务|外包|基金服务)费率\s*([\d.]+)\s*%/)
  if (high?.[1] && parseFloat(high[1]) >= 0.5) return true
  return isDumpText(s, SHORT_MAX)
}

export function isWeakTemporaryOpen(value: string | number | null | undefined): boolean {
  const s = String(value ?? "").trim()
  if (!s) return true
  return /^-?\d+(?:\.0+)?$/.test(s)
}

const OPEN_DAY_MAX = 80

function uniqueOpenDays(days: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const day of days) {
    const d = day === "天" ? "日" : day
    if (!d || seen.has(d)) continue
    seen.add(d)
    out.push(d)
  }
  return out
}

function weekdaysInOpenDayText(text: string): string[] {
  const compact = text.replace(/\s+/g, "")
  const weeklyHits = uniqueOpenDays(
    [...compact.matchAll(/每(?:个自然)?周(?:的)?(?:周|星期)?([一二三四五六日天])/g)].map((m) => m[1]),
  )
  if (weeklyHits.length >= 2) return weeklyHits
  const listed = compact.match(
    /每(?:个自然)?周(?:的)?((?:周|星期)?[一二三四五六日天](?:[、,，和及与](?:每)?(?:周|星期)?[一二三四五六日天])*)/,
  )
  if (listed?.[1]) {
    return uniqueOpenDays([...listed[1].matchAll(/[一二三四五六日天]/g)].map((m) => m[0]))
  }
  if (weeklyHits.length === 1) return weeklyHits
  const abbreviated = compact.match(
    /周([一二三四五六日天])((?:[、,，和及][一二三四五六日天])+)/,
  )
  if (abbreviated) {
    return uniqueOpenDays([
      abbreviated[1],
      ...[...abbreviated[2].matchAll(/[一二三四五六日天]/g)].map((m) => m[0]),
    ])
  }
  if (!/(?:固定)?开放日|申购开放|赎回开放/.test(compact)) return []
  const found: string[] = []
  const pairs: Array<[RegExp, string]> = [
    [/周一|星期一/, "一"],
    [/周二|星期二/, "二"],
    [/周三|星期三/, "三"],
    [/周四|星期四/, "四"],
    [/周五|星期五/, "五"],
    [/周六|星期六/, "六"],
    [/周日|周天|星期日|星期天/, "日"],
  ]
  for (const [re, day] of pairs) {
    if (re.test(compact)) found.push(day)
  }
  return uniqueOpenDays(found)
}

export function hasConcreteOpenSchedule(value: string | null | undefined): boolean {
  const compact = String(value ?? "").replace(/\s+/g, "")
  if (!compact) return false
  if (weekdaysInOpenDayText(compact).length) return true
  if (/每(?:个自然)?周的?最后/.test(compact) && /(?:工作|交易)日/.test(compact)) return true
  if (/每(?:个自然)?周的?前[0-9一二两三]+个工作日/.test(compact)) return true
  if (/每(?:个自然)?周的?第[0-9一二三四五六七八九十、,，和\-至到]+个(?:工作|交易)日/.test(compact)) return true
  if (/每(?:自然)?月/.test(compact) && /(?:工作|交易)日/.test(compact)) return true
  if (/每(?:自然)?季度|每季度/.test(compact) && /(?:开放|工作日|交易日)/.test(compact)) return true
  if (/每年/.test(compact) && /(?:工作|交易)日/.test(compact) && /开放/.test(compact)) return true
  if (/(?:每个交易日|每日开放|每个工作日)(?:开放)?(?:申赎)?/.test(compact) && !/每(?:个自然)?周/.test(compact)) return true
  return false
}

export function isWeakOpenDay(value: string | null | undefined): boolean {
  const raw = (value ?? "").trim()
  if (!raw || raw === "—" || raw === "无" || /^详见/.test(raw)) return true
  const s = raw.replace(/FOF投资产品池/g, "").replace(/^[；;、,\s]+|[；;、,\s]+$/g, "").trim()
  if (!s) return true
  if (hasConcreteOpenSchedule(s)) return false
  if (isDumpText(s, OPEN_DAY_MAX)) return true
  if (/开放日.{0,10}(?:包括|分为|含有?)(?:固定开放日|临时开放日)/.test(s)) return true
  if (/固定开放日[和与、]临时开放日/.test(s)) return true
  if (/开放日(?:是)?指|开放日[:：]/.test(s)) return true
  if (/办理基金(?:份额)?申购|申购[、,/和或]*赎回业务的(?:交易|工作)日/.test(s)) return true
  if (/私募基金管理人办理|基金管理人办理基金/.test(s) && /申购/.test(s)) return true
  if (!/开放|每周|每月|交易日|工作日|申购|赎回|预约/.test(s)) return true
  if (/^\d{4}[-./年]\d{1,2}[-./月]\d{1,2}日?$/.test(s)) return true
  return false
}

function summarizeConcreteOpenDay(window: string): string | null {
  const compact = flattenCjk(window)
  if (!compact) return null

  const sub = compact.match(/申购开放日[^。；;]{0,80}/)?.[0] ?? ""
  const red = compact.match(/赎回开放日[^。；;]{0,80}/)?.[0] ?? ""
  if (sub && red) {
    const subDays = weekdaysInOpenDayText(sub)
    const redDays = weekdaysInOpenDayText(red)
    if (subDays.length && redDays.length) {
      if (subDays.join() === redDays.join()) return `每周${subDays.join("、周")}`
      return `申购每周${subDays.join("、周")}；赎回每周${redDays.join("、周")}`
    }
  }

  if (/每个交易日|每日开放|每个工作日开放/.test(compact) && !/每周|每月|每自然周/.test(compact)) {
    return "每个交易日"
  }
  if (/每(?:个自然)?周的?最后(?:一个)?交易日|每周最后(?:一个)?交易日/.test(compact)) {
    return "每周最后一个交易日"
  }
  if (/每(?:个自然)?周的?最后(?:一个)?工作日|每周最后(?:一个)?工作日/.test(compact)) {
    return "每周最后一个工作日"
  }
  const leadingWork = compact.match(/每(?:个自然)?周的?前([0-9一二两三]+)个工作日/)
  if (leadingWork?.[1]) return `每个自然周的前${leadingWork[1]}个工作日`
  if (/每(?:个自然)?周的?周[一1]/.test(compact) && /非工作日/.test(compact) && /顺延/.test(compact)) {
    const noLater = /无下一个工作日/.test(compact) ? "，本周无下一个工作日则不开放" : ""
    return `每个自然周的周一，非工作日顺延至本周下一个工作日${noLater}`
  }
  const nthWork = compact.match(/每(?:个自然)?周的?第([0-9一二三四五六七八九十、,，和\-至到]+)个工作日/)
  if (nthWork?.[1]) return `每周第${nthWork[1].replace(/[和]/g, "、")}个工作日`
  const monthLast = compact.match(/每(?:自然)?月最后(?:一个)?(工作日|交易日)/)
  if (monthLast?.[1]) return `每月最后${monthLast[1]}`
  const monthNth = compact.match(/每月(?:的)?第([0-9一二三四五六七八九十、,，和\-至到]+)个(工作日|交易日)/)
  if (monthNth?.[1] && monthNth[2]) {
    return `每月第${monthNth[1].replace(/[和]/g, "、")}个${monthNth[2]}`
  }
  const days = weekdaysInOpenDayText(compact)
  if (days.length) return `每周${days.join("、周")}`
  return null
}

export function extractOpenDayFromText(text: string): string | null {
  const s = flattenCjk(text)
  const windows: Array<{ text: string; score: number }> = []
  const re = /固定开放日|申购开放日|赎回开放日|开放日/g
  let match: RegExpExecArray | null
  while ((match = re.exec(s)) !== null) {
    if (looksLikeToc(s, match.index)) continue
    const chunk = nearby(s, match.index, 24, 180)
    let score = 1
    if (/固定开放日/.test(match[0])) score += 4
    if (/申购开放日|赎回开放日/.test(match[0])) score += 2
    if (looksLikeGlossary(s, match.index) && !hasConcreteOpenSchedule(chunk)) continue
    windows.push({ text: chunk, score })
  }
  windows.sort((a, b) => b.score - a.score)
  for (const window of windows) {
    const summary = summarizeConcreteOpenDay(window.text)
    if (summary) return summary
  }
  if (!windows.length && /每个交易日|每日开放/.test(s)) {
    return summarizeConcreteOpenDay(s)
  }
  return null
}

export function shouldUpgradeOpenDay(
  current: string | null | undefined,
  next: string | null | undefined,
): boolean {
  const nxt = (next ?? "").trim()
  if (!nxt || isWeakOpenDay(nxt)) return false
  if (isWeakOpenDay(current)) return true
  const cur = (current ?? "").trim()
  const padded = /开放日包括|固定开放日和临时开放日|开放日(?:是)?指|办理基金(?:份额)?申购/.test(cur)
  return padded && !/开放日包括|固定开放日和临时开放日|开放日(?:是)?指|办理基金(?:份额)?申购/.test(nxt)
}

function formatRiskGrade(grade: string, label?: string): string | null {
  const g = grade.toUpperCase()
  if (!/^R[1-5]$/.test(g)) return null
  const lab = (label ?? "").replace(/[（）()\s]/g, "") || RISK_LABEL[g]
  return lab ? `${g}（${lab}）` : g
}

function skipRiskMatch(source: string, index: number): boolean {
  if (looksLikeToc(source, index)) return true
  const ctx = nearby(source, index, 36, 36)
  if (/洗钱|身份识别|可疑交易|反洗钱|客户洗钱风险等级/.test(ctx)) return true
  if (/高于本基金的?风险等级|标的产品风险等级|投资标的的风险等级/.test(ctx)) return true
  const productHit = /本基金|本产品|管理人评定|风险收益特征|基金产品/.test(nearby(source, index, 48, 20))
  if (!productHit && /期货是一种高风险|私募基金风险评级标准/.test(ctx)) return true
  return false
}

function classifyMandateScope(scope: string): string | null {
  const hasDeriv = /商品期货|股指期货|国债期货|期货|期权|收益互换|场外期权|权证/.test(scope)
  const hasEquity = /股票|存托凭证|融资融券/.test(scope)
  if (hasEquity || hasDeriv) return formatRiskGrade("R4")
  if (/债券|同业存单|逆回购/.test(scope) && !hasEquity && !hasDeriv) return formatRiskGrade("R3")
  if (/货币|现金管理|银行存款/.test(scope) && !hasEquity && !hasDeriv) return formatRiskGrade("R2")
  return null
}

/** Last resort: AMAC-style grade from the 投资范围 clause, not TOC pointers. */
export function inferRiskLevelFromMandate(text: string): string | null {
  const source = flatten(text)
  const re = /投资范围[：:]?\s*/g
  let match: RegExpExecArray | null
  while ((match = re.exec(source)) !== null) {
    const window = source.slice(match.index, match.index + 900)
    if (
      /具体详见|详见本合|详见本基金|详见“私募基金的投资”|同本基金合同|同本合同|约定的投资目标/.test(
        window.slice(0, 120),
      )
    ) {
      continue
    }
    if (/风险揭示章节|一般风险揭示|期货是一种高风险/.test(window.slice(0, 200))) continue
    if (!/(?:股票|债券|期货|期权|同业存单|收益互换)/.test(window)) continue
    const grade = classifyMandateScope(window)
    if (grade) return grade
  }
  return null
}

export function extractRiskLevelFromText(text: string): string | null {
  const source = flatten(text)
    .replace(/[Ｒｒ]/g, "R")
    .replace(/[１]/g, "1")
    .replace(/[２]/g, "2")
    .replace(/[３]/g, "3")
    .replace(/[４]/g, "4")
    .replace(/[５]/g, "5")
    .replace(/R\s*([1-5])/g, "R$1")
  const patterns: Array<{ re: RegExp; grade: number; label?: number }> = [
    { re: /经管理人评定.{0,48}风险等级为\s*[\[【（(]?\s*(R[1-5])/g, grade: 1 },
    { re: /本基金风险收益特征.{0,80}风险等级为\s*[\[【（(]?\s*(R[1-5])/g, grade: 1 },
    { re: /本基金的?风险等级为\s*[\[【（(]?\s*(R[1-5])/g, grade: 1 },
    { re: /本产品的?风险等级为\s*[\[【（(]?\s*(R[1-5])/g, grade: 1 },
    { re: /本基金属于\s*[\[【（(]?\s*(R[1-5])\s*[\]】）)]?\s*级/g, grade: 1 },
    { re: /本基金属于\s*(R[1-5])\s*[（(]([^)）]{1,16})[)）]/g, grade: 1, label: 2 },
    { re: /属于\s*(R[1-5])\s*[（(]([^)）]{0,16}风险[^)）]*)[)）]/g, grade: 1, label: 2 },
    { re: /风险等级为\s*[\[【（(]?\s*(R[1-5])\s*[\]】）)]?\s*级?/gi, grade: 1 },
    { re: /风险等级[为是：:\s]*[（(\[【]?(R[1-5])[)）\]】]?/g, grade: 1 },
    { re: /风险评级[为是：:\s]*[\[【（(]?(R[1-5])[\]】）)]?/g, grade: 1 },
    { re: /(R[1-5])\s*级\s*[（(](中高风险|中低风险|高风险|低风险|中风险)[)）]/g, grade: 1, label: 2 },
    { re: /(R[1-5])\s*[（(](中高风险|中低风险|高风险|低风险|中风险)[)）]/g, grade: 1, label: 2 },
    { re: /本基金.{0,40}?(R[1-5]).{0,16}?投资品种/g, grade: 1 },
    { re: /(?:本基金为|本基金风险为)\s*[\[【（(]?\s*(R[1-5])/g, grade: 1 },
    { re: /[【\[]\s*(R[1-5])\s*[】\]]\s*级(?:私募|基金产品|产品)/g, grade: 1 },
  ]

  for (const pattern of patterns) {
    const re = new RegExp(pattern.re.source, "gi")
    let match: RegExpExecArray | null
    while ((match = re.exec(source)) !== null) {
      if (skipRiskMatch(source, match.index)) continue
      const formatted = formatRiskGrade(
        match[pattern.grade] ?? "",
        pattern.label ? match[pattern.label] : undefined,
      )
      if (formatted) return formatted
    }
  }

  const named = source.match(/本基金的?风险等级为\s*[\[【（(]?(中高风险|中低风险|高风险|低风险|中风险)/)
    || source.match(/本基金属于\s*(中高风险|中低风险|高风险|低风险|中风险)/)
    || source.match(/本基金为\s*(中高风险|中低风险|高风险|低风险|中风险)\s*投资/)
    || source.match(/本基金风险收益特征[：:].{0,60}?(中高风险|中低风险|高风险|低风险|中风险)/)
    || source.match(/(?<!洗钱)风险等级[为是：:\s]*[\[【]?(中高风险|中低风险|高风险|低风险|中风险)/)
  if (named?.[1]) {
    const label = named[1]
    const grade = RISK_GRADE_FROM_LABEL[label]
    const idx = named.index ?? source.indexOf(named[0])
    if (!skipRiskMatch(source, idx) && grade) return `${grade}（${label}）`
  }

  const suitability = source.match(
    /(?:本基金|本产品).{0,80}?适合.{0,40}?风险承受能力为\s*[\[【]?\s*C([1-5])/,
  )
  if (suitability?.[1]) {
    const formatted = formatRiskGrade(`R${suitability[1]}`)
    if (formatted) return formatted
  }

  return inferRiskLevelFromMandate(source)
}

export function extractLockPeriodFromText(text: string): string | null {
  const s = flatten(text)
  const staffMonths = s.match(/(?:跟投的份额设有锁定期|管理人及其员工跟投[^。]{0,24}?锁定期)\s*(\d+)\s*个?月/)
  const investorMonths = s.match(/除基金管理人及其员工之外[^。]{0,80}?锁定期\s*(\d+)\s*个?月/)
  if (investorMonths?.[1] && staffMonths?.[1]) {
    return `基金份额锁定期${investorMonths[1]}个月；基金管理人及其员工跟投份额锁定期${staffMonths[1]}个月`
  }
  if (staffMonths?.[1] && /不设置份额锁定期/.test(s)) {
    return `除基金管理人及其员工跟投份额锁定期${staffMonths[1]}个月外，不设置份额锁定期`
  }
  if (/份额锁定期\s*[:：]?\s*(不设置|无|无锁定期)/.test(s)) return "不设置"

  const soft = s.match(/软锁\s*(\d+)\s*个?月/)
  if (soft) return `软锁${soft[1]}个月`

  const hold = s.match(
    /(?:基金份额持有人)?持有基金份额自份额确认日起不满\s*[【\[［]?\s*(\d+)\s*[】\]］]?\s*个?月的不得赎回/,
  ) || s.match(/自(?:份额)?(?:申购)?确认日[起始]?不满\s*[【\[［]?\s*(\d+)\s*[】\]］]?\s*个?月的不得赎回/)
  if (hold?.[1]) return `份额确认日起不满${hold[1].replace(/\s/g, "")}个月不得赎回`

  const months = s.match(/锁定[期限][^。]{0,24}?[为是：:]\s*[【\[［]?\s*(\d+)\s*[】\]］]?\s*个?月/)
    || s.match(/锁定期[限]?\s*[为是：:]?\s*[【\[［]?\s*(\d+)\s*[】\]］]?\s*个?月/)
  if (months?.[1] && !/流通受限|限售|股票|估值/.test(nearby(s, months.index ?? 0, 40, 40))) {
    const idx = months.index ?? 0
    const around = nearby(s, idx, 40, 24)
    const staffOnly = /跟投|管理人及其员工/.test(around) && !/员工之外/.test(around)
    if (!staffOnly && !looksLikeGlossary(s, idx) && !/针对每一基金份额设有限制赎回/.test(nearby(s, idx, 20, 40))) {
      return `${months[1].replace(/\s/g, "")}个月`
    }
  }

  const redeemSoft = s.match(
    /持有时间\s*(?:小于|不足|少于)\s*(\d+)\s*个?(?:自然日|天)赎回费率[为是]?\s*([\d.]+)\s*%/,
  )
  if (redeemSoft) {
    return `不设置硬锁；持有不足${redeemSoft[1]}天赎回费${pct(redeemSoft[2])}`
  }

  if (/不(?:设|设置|设定)\s*锁定期|无锁定期/.test(s)) return "不设置"
  if (/锁定期\s*[（(]如有[)）]/.test(s)) return "不设置"
  return null
}

function parseCarryPct(raw: string | undefined): string | null {
  if (!raw) return null
  const n = parseFloat(raw)
  if (!Number.isFinite(n) || n < 10 || n > 100) return null
  return pct(raw)
}

function formulaBenchRate(scope: string): { bench: string | null; rate: string | null } {
  const s = flattenCjk(scope)
  const explicit =
    s.match(/计提基准为年化\s*([\d.]+)\s*%/)
    || s.match(/计提基准[为是：:]\s*年化\s*([\d.]+)\s*%/)
    || s.match(/业绩(?:报酬)?(?:计提)?基准[为是：:]\s*(?:年化\s*)?([\d.]+)\s*%/)
  const hurdle =
    s.match(/年化收益率\s*R\s*(?:小于或等于|小于等于|不高于|不超过|≤|<=|<)\s*([\d.]+)\s*%/)
    || s.match(/R\s*(?:小于或等于|小于等于|≤|<=)\s*([\d.]+)\s*%/)
    || s.match(/R\s*(?:大于|高于|>)\s*([\d.]+)\s*%/)
  const hurdleN = hurdle?.[1] ? parseFloat(hurdle[1]) : NaN
  // R>0% / R≤0% is the excess-sharing trigger, not a 业绩基准. Keep R>6% as 基准.
  const benchRaw = explicit?.[1] ?? (Number.isFinite(hurdleN) && hurdleN > 0 ? hurdle![1] : null)
  const rate =
    s.match(/(?:超过|高出)\s*[\d.]+%\s*部分的\s*([\d.]+)\s*%/)
    || s.match(/(?:收取|提取)[^。]{0,40}?([\d.]+)\s*%\s*作为业绩报酬/)
    || s.match(/部分的\s*([\d.]+)\s*%\s*(?:作为)?业绩报酬/)
    || s.match(/H\s*[=＝][^。;；]{0,60}[×x*]\s*([\d.]+)\s*%\s*[×x*]\s*C/)
    || s.match(/(?:提取比例|计提比例)\s*[（(]?\s*X?\s*[)）]?\s*[为是：:]*\s*[【[]?\s*([\d.]+)\s*[】]]?\s*%/)
    || s.match(/差额收益按\s*[【[]?\s*([\d.]+)\s*[】]]?\s*%/)
    || s.match(/按\s*[【[]?\s*([\d.]+)\s*[】]]?\s*%\s*比例/)
    || s.match(/(?:超额|正收益|全部正收益)[^。]{0,12}提取\s*[【[]?\s*([\d.]+)\s*[】]]?\s*%/)
    || s.match(/提取\s*[【[]?\s*([\d.]+)\s*[】]]?\s*%/)
    || s.match(/全部正收益提取\s*([\d.]+)/)
  return {
    bench: benchRaw ? pct(benchRaw) : null,
    rate: parseCarryPct(rate?.[1]),
  }
}

type ClassPerfFee = {
  cls: "A" | "B" | "C"
  exempt: boolean
  ratePct: string | null
  hurdlePct: string | null
  formula: string | null
}

function classSectionWindow(text: string, cls: string): string | null {
  const re = new RegExp(`${cls}\\s*类(?:基金)?份额|${cls}\\s*份额(?!持有)`, "g")
  const others = ["A", "B", "C"].filter((x) => x !== cls).join("")
  const boundaryRe = new RegExp(
    `[${others}]\\s*类(?:基金)?份额|[${others}]\\s*份额(?!持有)|业绩报酬的支付`,
  )
  let fallback: string | null = null
  let best: { window: string; score: number } | null = null
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    if (looksLikeToc(text, match.index) || looksLikeGlossary(text, match.index)) continue
    const start = match.index
    const rest = text.slice(start + match[0].length)
    const boundary = rest.search(boundaryRe)
    const span = boundary >= 0 ? match[0].length + boundary : Math.min(rest.length, 1800)
    const window = text.slice(start, Math.min(start + span, start + 2000))
    const before = text.slice(Math.max(0, match.index - 2), match.index)
    if (/除/.test(before)) continue
    const afterHead = text.slice(match.index + match[0].length).replace(/\s/g, "").slice(0, 6)
    if (afterHead.startsWith("投资者以外")) continue
    const compact = window.replace(/\s/g, "")
    // A/B table headers sit next to each other ("A类份额 B类份额") — skip that stub.
    if (compact.length < 24 && !/计提比例|不(?:收取|计提|提取)业绩报酬/.test(compact)) continue
    if (/业绩报酬|计提比例|作为业绩报酬|超额收益|收益率\s*R|H\s*[=＝]|计提基准/.test(window)) {
      const head = compact.slice(0, 80)
      const hasCarry = /计提比例[^。]{0,24}\d|(?:所有|全部|全额)收益[^。]{0,16}\d+(?:\.\d+)?\s*%/.test(compact)
      let score = 1
      if (hasCarry) score += 6
      else if (/计提比例[^。]{0,16}\d/.test(head)) score += 5
      if (/不(?:收取|计提|提取)业绩报酬/.test(head) && !hasCarry && !/计提比例/.test(head)) score += 3
      if (!best || score > best.score) best = { window, score }
    }
    if (!fallback) fallback = window
  }
  return best?.window ?? fallback
}

function carryRatesFromWindow(window: string): string[] {
  const found: string[] = []
  const patterns = [
    /(?:超过|高出)\s*[\d.]+%\s*部分的\s*([\d.]+)\s*%/g,
    /(?:收取|提取)[^。]{0,40}?([\d.]+)\s*%\s*作为业绩报酬/g,
    /部分的\s*([\d.]+)\s*%\s*(?:作为)?业绩报酬/g,
    /超额收益的\s*([\d.]+)\s*%/g,
    /H\s*[=＝][^。;；]{0,60}[×x*]\s*([\d.]+)\s*%\s*[×x*]\s*C/g,
    /(?:提取比例|计提比例)\s*(?:[（(]\s*[A-Za-z]\s*[)）])?\s*[为是：:]*\s*(?:[【[]\s*)?([\d.]+)\s*(?:[】\]]\s*)?%/g,
    /对(?:所有|全部|全额)收益按照?\s*[【\[［]?\s*([\d.]+)\s*[】\]］]?\s*%/g,
    /(?:收取|计提|提取)(?:所有|全部|全额)收益的?\s*[【\[［]?\s*([\d.]+)\s*[】\]］]?\s*%/g,
  ]
  for (const re of patterns) {
    const global = new RegExp(re.source, "g")
    let m: RegExpExecArray | null
    while ((m = global.exec(window)) !== null) {
      const p = parseCarryPct(m[1])
      if (p && !found.includes(p)) found.push(p)
    }
  }
  return found
}

function hurdleFromWindow(window: string): string | null {
  const bench =
    window.match(/计提基准为年化\s*([\d.]+)\s*%/)
    || window.match(/计提基准[为是：:]\s*年化\s*([\d.]+)\s*%/)
  if (bench?.[1]) {
    const n = parseFloat(bench[1])
    if (Number.isFinite(n) && n > 0) return pct(bench[1])
  }
  const m =
    window.match(/年化收益率[^。%]{0,40}(?:大于|高于|超过)\s*[【\[［]?\s*([\d.]+)\s*[】\]］]?\s*%/)
    || window.match(/超过\s*([\d.]+)\s*%\s*部分/)
    || window.match(/收益率(?:大于|高于|超过)\s*([\d.]+)\s*%/)
    || window.match(/R\s*(?:>|大于)\s*([\d.]+)\s*%/)
    || window.match(/R\s*[-－]\s*[【\[]\s*([\d.]+)\s*%/)
  if (m?.[1]) return pct(m[1])
  if (/0%\s*<\s*R|R\s*>\s*0\s*%/.test(window)) return "0%"
  return null
}

function hFormulaFromWindow(window: string): string | null {
  const m = window.match(
    /H\s*[=＝]\s*[（(]?\s*R\s*[-－]\s*[\d.]+%\s*[)）]?\s*[×x*]\s*[\d.]+%\s*[×x*]\s*C(?:\s*[×x*]\s*F)?/,
  )
  return m ? cleanEquation(m[0]) : null
}

/** A/B 份额分类表: A cell is 计提基准+计提比例, B cell is 不计提业绩报酬. */
function extractDiffTablePerfFees(text: string): ClassPerfFee[] {
  const s = flattenCjk(text)
  const pair = s.match(
    /计提基准[为是：:\s]*年化\s*([\d.]+)\s*%[^。]{0,160}计提比例[为是：:\s]*([\d.]+)\s*%/,
  )
  if (!pair?.[1] || !pair[2]) return []
  const hurdleN = parseFloat(pair[1])
  const rate = parseCarryPct(pair[2])
  if (!rate || !Number.isFinite(hurdleN) || hurdleN <= 0) return []
  if (!/A\s*类(?:基金)?份额/.test(s) || !/B\s*类(?:基金)?份额/.test(s)) return []
  const named = s.match(/([ABC])\s*类(?:基金)?份额不(?:收取|计提|提取)业绩报酬/)
  const pairIdx = pair.index ?? 0
  const exemptIdx = s.search(/不(?:收取|计提|提取)业绩报酬/)
  let exemptCls: "A" | "B" | "C" | null = null
  if (named?.[1] === "A" || named?.[1] === "B" || named?.[1] === "C") {
    exemptCls = named[1]
  } else if (exemptIdx > pairIdx) {
    exemptCls = "B"
  }
  if (!exemptCls || exemptCls === "A") return []
  return [
    {
      cls: "A",
      exempt: false,
      ratePct: rate,
      hurdlePct: pct(pair[1]),
      formula: null,
    },
    { cls: exemptCls, exempt: true, ratePct: null, hurdlePct: null, formula: null },
  ]
}

/** 「A类份额：收益率大于3.5%时，超出部分计提比例为32%」. */
function extractThresholdClassPerfFees(text: string): ClassPerfFee[] {
  const s = flattenCjk(text)
  const out: ClassPerfFee[] = []
  const seen = new Set<string>()
  const re = /([ABC])\s*类份额[：:][^。]{0,160}?收益率(?:大于|超过|高于)\s*([\d.]+)\s*%[^。]{0,80}?计提比例为\s*([\d.]+)\s*%/g
  let match: RegExpExecArray | null
  while ((match = re.exec(s)) !== null) {
    const cls = match[1] as "A" | "B" | "C"
    if (seen.has(cls)) continue
    const rate = parseCarryPct(match[3])
    const hurdleN = parseFloat(match[2])
    if (!rate || !Number.isFinite(hurdleN) || hurdleN <= 0 || hurdleN >= 50) continue
    seen.add(cls)
    out.push({ cls, exempt: false, ratePct: rate, hurdlePct: pct(match[2]), formula: null })
  }
  const exemptRe = /([ABC])\s*类份额不(?:收取|计提|提取)业绩报酬/g
  while ((match = exemptRe.exec(s)) !== null) {
    const cls = match[1] as "A" | "B" | "C"
    if (seen.has(cls)) continue
    seen.add(cls)
    out.push({ cls, exempt: true, ratePct: null, hurdlePct: null, formula: null })
  }
  return out
}

function collectBracketCarryEquations(scope: string): string[] {
  const s = flatten(scope)
  const bracketPct = String.raw`[【\[]\s*[\d.]+\s*(?:%\s*[】\]]|[】\]]\s*%)`
  const re = new RegExp(
    String.raw`E\s*[=＝]\s*K\s*[*×x]\s*[（(]\s*R\s*[-－]\s*${bracketPct}\s*[)）]\s*[*×x]\s*T\s*/\s*365\s*[*×x]\s*${bracketPct}`,
    "g",
  )
  const out: string[] = []
  let match: RegExpExecArray | null
  while ((match = re.exec(s)) !== null) {
    const eq = cleanEquation(match[0])
    if (eq && !out.some((item) => item.replace(/\s/g, "") === eq.replace(/\s/g, ""))) out.push(eq)
  }
  return out
}

function allReturnRateFromWindow(window: string): string | null {
  const match =
    window.match(/对(?:所有|全部|全额)收益按照?\s*[【\[［]?\s*([\d.]+)\s*[】\]］]?\s*%/)
    || window.match(/(?:收取|计提|提取)(?:所有|全部|全额)收益的?\s*[【\[［]?\s*([\d.]+)\s*[】\]］]?\s*%/)
  return parseCarryPct(match?.[1])
}

function classIsWhollyExempt(text: string, cls: string): boolean {
  return new RegExp(`${cls}类(?:份额)?不(?:收取|计提|提取)`).test(text)
}

/** Current text says a class is not charged, while the contract line gives that class a rate. */
function classChargeContradicts(current: string, next: string): boolean {
  for (const cls of ["A", "B", "C"]) {
    if (!classIsWhollyExempt(current, cls) || classIsWhollyExempt(next, cls)) continue
    if (new RegExp(`${cls}类[^；;]{0,80}?\\d+(?:\\.\\d+)?\\s*%`).test(next)) return true
  }
  return false
}

function extractShareClassPerfFees(text: string): ClassPerfFee[] {
  const s = flattenCjk(text)
  const out: ClassPerfFee[] = []
  const seen = new Set<string>()
  const push = (fee: ClassPerfFee) => {
    if (seen.has(fee.cls)) return
    seen.add(fee.cls)
    out.push(fee)
  }
  for (const fee of extractThresholdClassPerfFees(s)) push(fee)
  for (const cls of ["A", "B", "C"] as const) {
    const window = classSectionWindow(s, cls)
    if (!window) continue
    const head = window.slice(0, 120)
    const rates = carryRatesFromWindow(window)
    const conditionalExempt = /若.{0,24}不(?:收取|计提|提取)业绩报酬|R\s*[≤<=].{0,16}不(?:收取|计提|提取)/.test(head)
    const wholeReturnRate = allReturnRateFromWindow(window)
    const hasExemptPhrase =
      /不收取业绩报酬|不计提业绩报酬|不提取业绩报酬/.test(head) && !/所有收益|全部收益|计提比例/.test(head)
    // Paying cell + exempt cell linearized into one window — leave it for the table parser.
    // A hurdle that charges all return above it is one rule, not two classes squeezed together.
    if (rates.length && hasExemptPhrase && !conditionalExempt && !wholeReturnRate) continue
    const exempt = !rates.length && hasExemptPhrase
    if (!exempt && !rates.length) continue
    const hurdlePct = exempt ? null : hurdleFromWindow(window)
    const allReturn = Boolean(wholeReturnRate) && /不低于|不得低于/.test(window)
    const ratePct = wholeReturnRate ?? rates[0] ?? null
    const formula = exempt
      ? null
      : allReturn && hurdlePct && ratePct
        ? `${cls}类年化收益率${hurdlePct}以下不计提，以上计提全部收益的${ratePct}且计提后不低于${hurdlePct}`
        : hFormulaFromWindow(window)
    push({
      cls,
      exempt,
      ratePct: exempt ? null : ratePct,
      hurdlePct,
      formula,
    })
  }
  const namedPayer = s.match(/仅针对\s*([ABC])\s*类(?:基金)?份额计提业绩报酬/)
  const namedCls = namedPayer?.[1] === "A" || namedPayer?.[1] === "B" || namedPayer?.[1] === "C" ? namedPayer[1] : null
  const namedScope = namedPayer?.index != null ? s.slice(namedPayer.index, namedPayer.index + 1800) : ""
  const namedRate = allReturnRateFromWindow(namedScope)
  const namedHurdle = namedScope.match(/年化收益率[^。%]{0,40}(?:大于|高于|超过)\s*[【\[［]?\s*([\d.]+)\s*[】\]］]?\s*%/)
  const namedHurdlePct = namedHurdle ? pct(namedHurdle[1]) : null
  const namedHurdleN = namedHurdlePct ? parseFloat(namedHurdlePct) : NaN
  if (
    namedCls
    && namedRate
    && namedHurdlePct
    && Number.isFinite(namedHurdleN)
    && namedHurdleN > 0
    && namedHurdleN < 50
    && /不低于|不得低于/.test(namedScope)
  ) {
    const existing = out.find((fee) => fee.cls === namedCls)
    const line = `${namedCls}类年化收益率${namedHurdlePct}以下不计提，以上计提全部收益的${namedRate}且计提后不低于${namedHurdlePct}`
    if (!existing || existing.exempt || !existing.ratePct) {
      if (existing) {
        existing.exempt = false
        existing.ratePct = namedRate
        existing.hurdlePct = namedHurdlePct
        existing.formula = line
      } else {
        push({ cls: namedCls, exempt: false, ratePct: namedRate, hurdlePct: namedHurdlePct, formula: line })
      }
    }
  }
  for (const fee of extractDiffTablePerfFees(s)) push(fee)
  if (
    !seen.has("C")
    && /[对将]?\s*C\s*类(?:基金)?份额不(?:收取|计提|提取)业绩报酬/.test(s)
  ) {
    push({ cls: "C", exempt: true, ratePct: null, hurdlePct: null, formula: null })
  }
  const rank = { A: 0, B: 1, C: 2 }
  return out.sort((a, b) => rank[a.cls] - rank[b.cls])
}

function formatClassPerfPayLine(fee: ClassPerfFee): string {
  if (fee.exempt) return `${fee.cls}类不收取`
  if (fee.formula && /全部收益|所有收益/.test(fee.formula)) return fee.formula
  const hurdleN = fee.hurdlePct ? parseFloat(fee.hurdlePct) : 0
  if (fee.ratePct && Number.isFinite(hurdleN) && hurdleN > 0) {
    return `${fee.cls}类计提基准年化${fee.hurdlePct}，计提比例${fee.ratePct}`
  }
  if (fee.ratePct) return `${fee.cls}类超额计提${fee.ratePct}`
  return `${fee.cls}类`
}

function cleanEquation(eq: string): string | null {
  const s = collapseWs(eq).replace(/％/g, "%").replace(/＝/g, "=")
  if (!s || /[\uFFFD]/.test(s)) return null
  if (s.length > 96) return null
  if (!/=/.test(s)) return null
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length
  if (cjk > 6) return null
  if (/实际业绩报酬提取值|计算方法如下|托管费|管理费年|费用的种类/.test(s)) return null
  if (/^R\s*=\s*[\d.]+\s*%$/.test(s.replace(/\s/g, ""))) return null
  return s
}

function pickEquation(scope: string, pattern: RegExp): string | null {
  const m = scope.match(pattern)
  if (!m) return null
  return cleanEquation(m[0].split(/其中|PFij[:：]|∆Sij|ΔSij/)[0])
}

const PERF_EQUATION_PATTERNS = [
  /Rzs\s*[=＝]\s*\[[^\]]{4,48}\][^。；;]{0,36}100\s*%/,
  /R\s*[=＝]\s*\[[^\]]{4,48}\][^。；;]{0,36}100\s*%/,
  /PFij\s*[=＝]\s*Fij\s*[×x*]\s*[（(][^)）]{3,48}[)）]\s*[×x*]\s*[\d.]+\s*%/,
  /H\s*[=＝]\s*[（(]?\s*R\s*[-－]\s*[\d.]+%\s*[)）]?\s*[×x*]\s*[\d.]+%\s*[×x*]\s*C(?:\s*[×x*]\s*F)?/,
  /H\s*[=＝]\s*F\s*[×x*]\s*[（(]NAV1[^)）]{0,28}[)）]\s*[×x*]\s*[\d.]+\s*%/,
  /E\s*[=＝]\s*[（(]\s*NAVn\s*[-－]\s*NAVh\s*[)）]\s*[×x*]\s*S\s*[×x*]\s*(?:R|[\d.]+\s*%)/,
  /E\s*[=＝]\s*N\s*[×x*]\s*[（(]P1\s*[-－]\s*P0[)）]\s*[×x*]\s*[\d.]+\s*%/,
  /E\s*[=＝]\s*K[^。；;]{0,72}/,
  /Y\s*[=＝]\s*F\s*[×x*][^。；;]{8,72}/,
  /R\s*[=＝]\s*[（(][^。；;\u4e00-\u9fff]{6,64}100\s*%/,
]

function collectEquations(scope: string): string[] {
  const s = flatten(scope)
  const parts: string[] = []
  for (const re of PERF_EQUATION_PATTERNS) {
    const got = pickEquation(s, re)
    if (got && !parts.some((p) => p.replace(/\s/g, "") === got.replace(/\s/g, ""))) parts.push(got)
  }
  return parts
}

/**
 * Full-return carry with a hurdle floor:
 * R < B → 0; R ≥ B → MIN(R × P, R − B) × time-weighted high-water capital.
 * Prose is usually 「对持有期全额收益按 P 计提，但计提后年化不低于计提基准」.
 * PDF text often breaks the MIN braces, so the words are enough.
 */
function extractFullReturnFloorPerf(text: string): { desc: string; formula: string } | null {
  const s = flattenCjk(text).replace(/∗/g, "*").replace(/[−－]/g, "-")
  const eq =
    s.match(/R\s*<\s*([\d.]+)\s*%[^。]{0,180}?MIN[^。]{0,100}?R\s*[*×x]\s*([\d.]+)\s*%[^。]{0,140}?R\s*-\s*\1\s*%/i)
    || s.match(/R\s*<\s*([\d.]+)\s*%[^。]{0,180}?MIN[^。]{0,120}?R\s*-\s*\1\s*%[^。]{0,140}?R\s*[*×x]\s*([\d.]+)\s*%/i)
  const hasAllReturn = /全额收益|所有收益|全部收益/.test(s)
  const hasFloor = /不低于/.test(s)
  const prose = hasAllReturn && hasFloor && /计提基准|年化收益率/.test(s)
  if (!prose && !eq) return null

  const rate = parseCarryPct(
    s.match(/提取比例[^。]{0,48}?为\s*[【[]?\s*([\d.]+)\s*%/)?.[1]
    || s.match(/全额收益按\s*[【[]?\s*([\d.]+)\s*%/)?.[1]
    || s.match(/对(?:所有|全部|全额)收益按照?\s*[【\[［]?\s*([\d.]+)\s*[】\]］]?\s*%/)?.[1]
    || s.match(/按照?\s*[【\[［]?\s*([\d.]+)\s*[】\]］]?\s*%\s*的?比例收取(?:业绩报酬)?/)?.[1]
    || s.match(/按\s*[【[]\s*([\d.]+)\s*%\s*[】]]\s*比例/)?.[1]
    || eq?.[2],
  )
  const benchRaw =
    s.match(/计提基准[^。]{0,60}?[（(]\s*([\d.]+)\s*%\s*[)）]/)?.[1]
    || s.match(/当\s*R\s*<\s*([\d.]+)\s*%/)?.[1]
    || s.match(/年化收益率大于\s*[【\[［]?\s*([\d.]+)\s*[】\]］]?\s*%/)?.[1]
    || s.match(/不低于\s*[【\[［]?\s*([\d.]+)\s*[】\]］]?\s*%/)?.[1]
    || eq?.[1]
  const benchN = benchRaw ? parseFloat(benchRaw) : NaN
  if (!rate || !Number.isFinite(benchN) || benchN <= 0 || benchN > 50) return null
  const bench = pct(benchRaw!)
  const desc = `按业绩基准计提，业绩基准${bench}，全额收益计提比例${rate}，计提后年化不低于基准。`
  const p0xR = s.match(/R\s*[=＝]\s*\[[^\]]{0,60}P0x[^\]]{0,40}\][^。]{0,48}100\s*%/)
  const eMinN = s.match(/E\s*[=＝]\s*min\s*[\[【][^\]】]{0,220}P0x[^\]】]{0,220}[\]】]/i)
  let formula: string
  if (p0xR || eMinN) {
    const bits = [`基准${bench}`, `全额收益计提比例${rate}，计提后不低于基准`]
    if (p0xR) bits.push(collapseWs(p0xR[0]).replace(/＝/g, "="))
    if (eMinN) bits.push(collapseWs(eMinN[0]).replace(/＝/g, "="))
    formula = bits.join("；")
  } else {
    formula = `基准${bench}；全额收益计提比例${rate}，计提后不低于基准；R<${bench}为0，R≥${bench}取MIN(R×${rate},R-${bench})×HWM'×T/365×F；R=(NAVe-HWM)×365/(HWM'×T)。`
  }
  if (desc.length > FEE_DESC_MAX || formula.length > FORMULA_MAX) return null
  return { desc, formula }
}
function formulaHeadFromScope(scope: string): string[] {
  const s = flatten(scope)
  const { bench, rate } = formulaBenchRate(s)
  const hwRate =
    rate
    || parseCarryPct(s.match(/PFij\s*[=＝][^。]{0,80}[×x*]\s*([\d.]+)\s*%/)?.[1])
    || parseCarryPct(s.match(/提取\s*([\d.]+)\s*%的业绩报酬/)?.[1])
  const head: string[] = []
  if (bench) head.push(`基准${bench}`)
  if (hwRate) head.push(`超额计提${hwRate}`)
  return head
}

function singlePayingCarryRate(classFees: ClassPerfFee[], benchHead: string[]): string | null {
  const rates = classFees.filter((f) => !f.exempt && f.ratePct).map((f) => f.ratePct!)
  if (rates.length && new Set(rates).size === 1) return rates[0]
  return benchHead.join("").match(/超额计提([\d.]+%)/)?.[1] ?? null
}

function substituteCarryPlaceholder(eq: string, rate: string | null): string {
  if (!rate) return eq
  return eq.replace(/([×x*])\s*[Qq]\b/g, `$1${rate}`)
}

function composePerfFormula(eqParts: string[], classFees: ClassPerfFee[], benchHead: string[]): string | null {
  const classHead = classFees.map(formatClassPerfPayLine)
  const hForms = classFees.map((f) => f.formula).filter((x): x is string => Boolean(x))
  const rate = singlePayingCarryRate(classFees, benchHead)
  const parts: string[] = []
  const seen = new Set<string>()
  const push = (item: string | null | undefined) => {
    const v = (item ?? "").trim()
    if (!v) return
    const key = v.replace(/\s/g, "")
    if (seen.has(key)) return
    seen.add(key)
    parts.push(v)
  }
  if (classHead.length) classHead.forEach(push)
  else benchHead.forEach(push)
  eqParts.map((eq) => substituteCarryPlaceholder(eq, rate)).forEach(push)
  hForms.forEach(push)
  if (!parts.length) return null
  return parts.join("；").slice(0, FORMULA_MAX)
}

export function extractFeePayFormulaFromText(text: string): string | null {
  const s = flatten(text)
  const classFees = extractShareClassPerfFees(s)
  if (!classFees.length) {
    const floor = extractFullReturnFloorPerf(s)
    if (floor) return floor.formula
  }
  const starts: number[] = []
  const re = /业绩报酬计提方法|业绩报酬的计算|业绩报酬的?计算公式|业绩报酬计提基准为|基金的业绩报酬(?!；)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(s)) !== null) {
    if (looksLikeToc(s, match.index) || looksLikeGlossary(s, match.index)) continue
    const ctx = nearby(s, match.index, 30, 40)
    if (/临时开放|费用的种类|基金的管理费；/.test(ctx)) continue
    starts.push(match.index)
  }

  let eqParts: string[] = []
  let benchHead: string[] = []
  for (const start of starts) {
    const scope = s.slice(start, start + 4800)
    if (/托管费年费率|运营服务费年费率/.test(scope.slice(0, 120)) && !/年化收益率/.test(scope.slice(0, 400))) {
      continue
    }
    const cut = scope.split(/业绩报酬的支付|5[、.]\s*本基金的证券账户/)[0]
    if (
      /基金费用的种类|（一）基金费用/.test(cut.slice(0, 180))
      && !/PFij|NAVn|HWMij|年化收益率|实际收益率/.test(cut.slice(0, 500))
    ) {
      continue
    }
    const eqs = collectEquations(cut)
    const head = formulaHeadFromScope(cut)
    if (eqs.length || head.length) {
      eqParts = eqs
      benchHead = head
      break
    }
  }
  for (const eq of collectBracketCarryEquations(s)) {
    if (!eqParts.some((item) => item.replace(/\s/g, "") === eq.replace(/\s/g, ""))) eqParts.push(eq)
  }

  for (const eq of collectEquations(s)) {
    if (!/P0x|Rzs\s*=/.test(eq)) continue
    if (!eqParts.some((item) => item.replace(/\s/g, "") === eq.replace(/\s/g, ""))) eqParts.push(eq)
  }

  if (!eqParts.length && !benchHead.length) {
    const y = s.match(/Y\s*[=＝]\s*F\s*[×x*]\s*\([^)]{3,40}\)\s*[×x*]\s*W/)
    if (y) {
      const around = nearby(s, y.index ?? 0, 80, 120)
      const x = around.match(/提取比例[^。]{0,12}[【\[]?(\d+)[】\]]?\s*%/)
      eqParts = [collapseWs(y[0])]
      if (x?.[1]) benchHead = [`提取比例${x[1]}%`]
    } else {
      const fallbackIdx = s.search(
        /年化收益率\s*R|Y\s*[=＝]\s*F|E\s*[=＝]\s*K|PFij\s*[=＝]|H\s*[=＝]\s*F|H\s*[=＝]\s*[（(]?\s*R|NAVn\s*[-－]\s*NAVh/,
      )
      if (fallbackIdx >= 0) {
        const window = s.slice(Math.max(0, fallbackIdx - 240), fallbackIdx + 1600)
        eqParts = collectEquations(window)
        benchHead = formulaHeadFromScope(window)
      }
    }
  }

  return composePerfFormula(eqParts, classFees, benchHead)
}

function shareClassManageRates(text: string): string | null {
  const s = flattenCjk(text)
  const parts: string[] = []
  for (const cls of ["A", "B", "C", "D"]) {
    if (new RegExp(`${cls}\\s*类份额不计提管理费`).test(s)) {
      parts.push(`${cls}类不计提`)
      continue
    }
    const found =
      s.match(new RegExp(`${cls}\\s*类(?:基金)?份额的?管理费率\\s*为\\s*年费率\\s*([\\d.]+)\\s*%`))
      || s.match(new RegExp(`${cls}\\s*类年(?:化)?管理费率\\s*([\\d.]+)\\s*%`))
      || s.match(new RegExp(`${cls}\\s*类(?:基金)?份额的?年(?:化)?管理费率\\s*R?\\s*[为是：:]*\\s*([\\d.]+)\\s*%`))
      || s.match(new RegExp(`${cls}\\s*类(?:基金)?份额[^。]{0,40}?年(?:化)?管理费率\\s*R?\\s*[为是：:]*\\s*([\\d.]+)\\s*%`))
      || s.match(new RegExp(`${cls}\\s*类份额[^。]{0,90}?([\\d.]+)\\s*%的年费率`))
      || s.match(new RegExp(`${cls}\\s*类份额\\s+([\\d.]+)\\s*%`))
    if (found?.[1] && parseFloat(found[1]) <= 5) {
      const line = `${cls}类年管理费率${pct(found[1])}`
      if (!parts.includes(line)) parts.push(line)
    }
  }
  return parts.length ? parts.join("；") : null
}

/** Per-class fee overrides extracted from a multi-share-class contract. */
export type ShareClassLetterKey = "A" | "B" | "C"

export type ShareClassFeeFields = {
  /** Percentage string, e.g. "1%" — written via encodeManageRate which handles % → decimal. */
  fee_manage_rate?: string
  /** Compact fee description, e.g. "年管理费率1%，每日计提，按自然季度支付。" */
  fee_manage?: string
  /** Performance fee short description specific to this class, e.g. "超额计提30%" */
  fee_pay?: string
  /** Class formula: this class's计提 line plus the shared equation. */
  fee_pay_formula?: string
  /** Subscription / purchase fee for this class, e.g. "0%". */
  fee_purchase?: string
  /** Redemption fee for this class. */
  fee_redeem?: string
  /** Subscription minimums when the contract sets them per class. */
  add_amount?: string
}

/** Fields that can differ by A/B/C share class. Everything else is common to the whole product. */
export const SHARE_CLASS_VARYING_KEYS = [
  "fee_manage_rate",
  "fee_manage",
  "fee_pay",
  "fee_pay_formula",
  "fee_purchase",
  "fee_redeem",
  "add_amount",
] as const

export type ShareClassVaryingKey = (typeof SHARE_CLASS_VARYING_KEYS)[number]

export type ShareClassFeeOverrides = Partial<Record<ShareClassLetterKey, ShareClassFeeFields>>

export type ShareClassWritePlan = {
  shareClassOverrides: ShareClassFeeOverrides
  shareClasses: ShareClassLetterKey[]
}

function distinctClassValues(values: Array<string | undefined>): boolean {
  const present = values.filter((value): value is string => Boolean(value?.trim()))
  if (present.length < 2) return false
  const norm = (value: string) => value.replace(/[ABC]类/g, "").replace(/\s/g, "")
  return new Set(present.map(norm)).size > 1
}

function percentTokens(value: string): string[] {
  return [...value.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((match) => String(parseFloat(match[1])))
}

/** True when the contract text still contains the rates this class override was built from. */
function overrideAgrees(shared: string, overrideValue: string): boolean {
  const rates = percentTokens(overrideValue)
  if (!rates.length) {
    if (/不收取|不计提/.test(overrideValue)) return /不收取|不计提/.test(shared)
    return true
  }
  const sharedRates = new Set(percentTokens(shared))
  return rates.every((rate) => sharedRates.has(rate))
}

function leadingClass(part: string): ShareClassLetterKey | null {
  const match = part.trim().match(/^(?:赎回费|申购费|认购费|管理费|业绩报酬)?\s*([ABC])\s*(?:类|份额|份)/)
  if (match?.[1] === "A" || match?.[1] === "B" || match?.[1] === "C") return match[1]
  return null
}

/**
 * Pull one class out of 「A类…；B类…；R=…」.
 * Equation fragments (they contain "=") stay on every class. Returns null when this class is absent.
 */
export function splitClassLabeledField(value: string | null | undefined, cls: string): string | null {
  const source = (value ?? "").trim()
  if (!source || shareClassLabelCount(source) < 2) return null
  if (cls !== "A" && cls !== "B" && cls !== "C") return null

  const partition = (parts: string[]) => {
    const buckets: Partial<Record<ShareClassLetterKey, string[]>> = {}
    const shared: string[] = []
    let current: ShareClassLetterKey | null = null
    let classCount = 0
    for (const part of parts) {
      const head = leadingClass(part)
      if (head) {
        current = head
        classCount += 1
        ;(buckets[head] ??= []).push(part)
        continue
      }
      if (/=/.test(part)) {
        shared.push(part)
        continue
      }
      if (current) (buckets[current] ??= []).push(part)
      else shared.push(part)
    }
    return { buckets, shared, classCount }
  }

  const semi = source.split(/[;；]/).map((part) => part.trim()).filter(Boolean)
  let grouped = partition(semi)
  if (grouped.classCount < 2) {
    const commas = source.split(/[，,]/).map((part) => part.trim()).filter(Boolean)
    const retry = partition(commas)
    if (retry.classCount >= 2) grouped = retry
    else return null
  }
  const mine = grouped.buckets[cls]
  if (!mine?.length) return null
  return [...mine, ...grouped.shared].join("；")
}

export function shareClassTextOmitsClass(value: string | null | undefined, cls: ShareClassLetterKey): boolean {
  if (!value || shareClassLabelCount(value) < 2) return false
  return !splitClassLabeledField(value, cls)
}

/**
 * Fee fields to store on one share.
 * Class-specific text wins; a combined 「A类…；B类…」 string is sliced; unlabeled values are common.
 */
export function feeFieldsForShareClass(
  shared: Partial<Record<ShareClassVaryingKey, string | null | undefined>>,
  overrides: ShareClassFeeOverrides,
  cls: ShareClassLetterKey | null,
): Partial<Record<ShareClassVaryingKey, string>> {
  if (!cls) {
    const out: Partial<Record<ShareClassVaryingKey, string>> = {}
    for (const key of SHARE_CLASS_VARYING_KEYS) {
      const raw = shared[key]?.trim()
      if (raw) out[key] = raw
    }
    return out
  }
  const override = overrides[cls] ?? {}
  const out: Partial<Record<ShareClassVaryingKey, string>> = {}
  for (const key of SHARE_CLASS_VARYING_KEYS) {
    const raw = shared[key]?.trim() || ""
    const slice = raw ? splitClassLabeledField(raw, cls) : null
    const classOverride = override[key]?.trim()
    if (slice && classOverride) {
      out[key] = overrideAgrees(raw, classOverride) ? classOverride : slice
      continue
    }
    if (slice) {
      out[key] = slice
      continue
    }
    if (raw && shareClassLabelCount(raw) >= 2) continue
    if (classOverride) {
      out[key] = classOverride
      continue
    }
    if (raw) out[key] = raw
  }
  if (shareClassLabelCount(shared.fee_manage ?? "") >= 2 && out.fee_manage) {
    if (/不计提|不收取/.test(out.fee_manage) && !/[\d.]+\s*%/.test(out.fee_manage)) {
      out.fee_manage_rate = "0%"
    } else {
      const rate = out.fee_manage.match(/([\d.]+)\s*%/)
      if (rate?.[1]) out.fee_manage_rate = `${parseFloat(rate[1])}%`
    }
  }
  return out
}

function ownClassWindow(text: string, cls: string): string | null {
  const re = new RegExp(`${cls}\\s*类(?:基金)?份额`, "g")
  const others = ["A", "B", "C"].filter((letter) => letter !== cls).join("")
  const boundary = new RegExp(`[${others}]\\s*类(?:基金)?份额`)
  let match: RegExpExecArray | null
  let best: string | null = null
  while ((match = re.exec(text)) !== null) {
    const before = text.slice(Math.max(0, match.index - 16), match.index)
    if (/投资于|其他|标的|底层|除\s*$/.test(before)) continue
    const rest = text.slice(match.index + match[0].length)
    const cut = rest.search(boundary)
    const span = cut >= 0 ? cut : Math.min(rest.length, 400)
    const window = text.slice(match.index, match.index + match[0].length + span)
    if (!best || window.length > best.length) best = window
  }
  return best
}

function perClassPurchaseRate(text: string, cls: string): string | null {
  const window = ownClassWindow(text, cls)
  if (!window) return null
  const match = window.match(/申购\s*费\s*率[为是：:\s]*([\d.]+)\s*%/)
    || window.match(/认购\s*费\s*率[为是：:\s]*([\d.]+)\s*%/)
  return match?.[1] ? pct(match[1]) : null
}

function perClassRedeemText(text: string, cls: string): string | null {
  const window = ownClassWindow(text, cls)
  if (!window) return null
  return extractFeeRedeemFromText(window)
}

function perClassAddAmount(text: string, cls: string): string | null {
  const window = ownClassWindow(text, cls)
  if (!window) return null
  return extractAddAmountFromText(window)
}

function perClassFormulaText(
  text: string,
  cls: ShareClassLetterKey,
  fullFormula: string | null,
): string | null {
  const mine = extractShareClassPerfFees(text).find((fee) => fee.cls === cls)
  if (!mine) return null
  const line = formatClassPerfPayLine(mine)
  const shared = (fullFormula ?? "")
    .split(/[;；]/)
    .map((part) => part.trim())
    .filter((part) => part && !/^[ABC]\s*类/.test(part) && part !== line)
  const out = [line, ...shared].join("；").slice(0, FORMULA_MAX)
  return out || null
}

function addSetupClasses(text: string, found: Set<ShareClassLetterKey>) {
  const patterns = [
    /本基金[^。]{0,40}(?:设置|分为|包括)\s*([ABC])\s*类[^。]{0,24}([ABC])\s*类(?:[^。]{0,16}([ABC])\s*类)?/,
    /份额分类[^。]{0,80}([ABC])\s*类(?:基金)?份额[^。]{0,40}([ABC])\s*类(?:基金)?份额(?:[^。]{0,40}([ABC])\s*类(?:基金)?份额)?/,
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (!match) continue
    for (const group of [match[1], match[2], match[3]]) {
      if (group === "A" || group === "B" || group === "C") found.add(group)
    }
  }
}

function ownShareClassMentions(text: string): ShareClassLetterKey[] {
  const found = new Set<ShareClassLetterKey>()
  const re = /([ABC])\s*类(?:基金)?份额/g
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const before = text.slice(Math.max(0, match.index - 16), match.index)
    if (/投资于|其他|标的|底层|除\s*$/.test(before)) continue
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 8).replace(/\s/g, "")
    if (after.startsWith("投资者以外")) continue
    if (match[1] === "A" || match[1] === "B" || match[1] === "C") found.add(match[1])
  }
  if (found.size < 2) return []
  return [...found]
}

/**
 * Share classes this contract actually sets up.
 * Underlying-fund mentions (投资于某基金A类份额) do not count.
 * One class alone does not create siblings; two or more do.
 */
export function shareClassesDefinedInContract(
  text: string,
  overrides?: ShareClassFeeOverrides,
): ShareClassLetterKey[] {
  const source = flattenCjk(text.slice(0, 200_000))
  const found = new Set<ShareClassLetterKey>()
  const known = overrides ?? extractShareClassFeeOverrides(source)
  for (const cls of ["A", "B", "C"] as const) {
    if (known[cls]) found.add(cls)
  }
  addSetupClasses(source, found)
  for (const cls of ownShareClassMentions(source)) found.add(cls)
  const rank: Record<ShareClassLetterKey, number> = { A: 0, B: 1, C: 2 }
  return [...found].sort((a, b) => rank[a] - rank[b])
}

export function planShareClassesFromText(text: string): ShareClassWritePlan {
  const shareClassOverrides = extractShareClassFeeOverrides(text)
  return {
    shareClassOverrides,
    shareClasses: shareClassesDefinedInContract(text, shareClassOverrides),
  }
}

export function normalizeShareClassPlan(raw: {
  shareClasses?: unknown
  shareClassFees?: unknown
} | null | undefined): ShareClassWritePlan {
  const shareClasses: ShareClassLetterKey[] = []
  if (Array.isArray(raw?.shareClasses)) {
    for (const item of raw.shareClasses) {
      if ((item === "A" || item === "B" || item === "C") && !shareClasses.includes(item)) {
        shareClasses.push(item)
      }
    }
  }
  const allowed = new Set<string>(SHARE_CLASS_VARYING_KEYS)
  const shareClassOverrides: ShareClassFeeOverrides = {}
  const fees = raw?.shareClassFees
  if (fees && typeof fees === "object") {
    for (const cls of ["A", "B", "C"] as const) {
      const row = (fees as Record<string, unknown>)[cls]
      if (!row || typeof row !== "object") continue
      const fields: ShareClassFeeFields = {}
      for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
        if (!allowed.has(key) || typeof value !== "string" || !value.trim()) continue
        fields[key as ShareClassVaryingKey] = value.trim()
      }
      if (Object.keys(fields).length) shareClassOverrides[cls] = fields
    }
  }
  return { shareClasses, shareClassOverrides }
}

/**
 * Search text for segments that start with the class letter and contain "管理费率" within a short
 * window that cannot cross another class-letter boundary.
 * Using [^A-C。%]{0,20} prevents matching across "A类...B类..." boundaries.
 */
function perClassManageInfo(
  text: string,
  cls: string,
): { ratePct: string; rateN: number } | "exempt" | null {
  // Exempt check: "A类不计提管理费"
  if (new RegExp(`${cls}\\s*类(?:份额)?不计提管理费|${cls}\\s*类不收取管理费`).test(text)) {
    return "exempt"
  }
  // Patterns ordered from most to least specific.
  // [^A-C。%]{0,20} keeps the gap short and prevents crossing another share-class header.
  const found =
    text.match(new RegExp(`${cls}\\s*类(?:基金)?份额的?管理费率\\s*为\\s*年费率\\s*([\\d.]+)\\s*%`))
    || text.match(new RegExp(`${cls}\\s*类年(?:化)?管理费率\\s*([\\d.]+)\\s*%`))
    || text.match(new RegExp(`${cls}\\s*类(?:份额)?[^A-C。%]{0,20}年(?:化)?管理费率[为：:\\s]*([\\d.]+)\\s*%`))
    || text.match(new RegExp(`${cls}\\s*类(?:份额)[^A-C。%]{0,90}?([\\d.]+)\\s*%的年费率`))
    || text.match(new RegExp(`${cls}\\s*类份额\\s+([\\d.]+)\\s*%`))
  if (!found?.[1]) return null
  const n = parseFloat(found[1])
  if (!Number.isFinite(n) || n < 0 || n > 8) return null
  return { ratePct: `${n}%`, rateN: n }
}

function perClassFeePayText(text: string, cls: string): string | null {
  const fromTable = extractShareClassPerfFees(text).find((f) => f.cls === cls)
  if (fromTable) return formatClassPerfPayLine(fromTable)
  // Find a segment starting with the class letter and containing performance fee terms.
  const re = new RegExp(
    `${cls}(?:类|份额|份)[^;；。\\n]{3,200}(?:业绩报酬|超额计提|计提比例|超额收益|收益率)[^;；。\\n]{0,100}`,
    "i",
  )
  const m = re.exec(text)
  if (m?.[0]) {
    return m[0].trim().slice(0, 80)
  }
  // Fallback: class letter followed directly by a high percentage (≥10%) indicating carry rate
  // (deliberately excludes management-fee-sized rates which are ≤8%)
  const simple = text.match(new RegExp(`${cls}(?:类|份额)[^;；。%\\n]{0,8}([\\d.]+)\\s*%`))
  if (simple?.[1]) {
    const n = parseFloat(simple[1])
    if (Number.isFinite(n) && n >= 10 && n <= 100) {
      return `${cls}类超额计提${n}%`
    }
  }
  return null
}

/**
 * Extracts per-share-class fee overrides from a fund contract.
 * Returns non-empty only when A/B/C classes have detectably different rates/terms.
 */
export function extractShareClassFeeOverrides(text: string): ShareClassFeeOverrides {
  const s = flatten(text.slice(0, 200_000))

  // Only proceed if there are clear multi-class markers (A类份额 / A类基金份额 / A类年管理)
  if (!/[AB]类(?:基金)?(?:份额|年管理|份)/.test(s)) return {}

  // Collect per-class manage rates
  type ManageInfo = { ratePct: string; rateN: number } | "exempt"
  const manageMap: Partial<Record<ShareClassLetterKey, ManageInfo>> = {}
  for (const cls of ["A", "B", "C"] as const) {
    const info = perClassManageInfo(s, cls)
    if (info) manageMap[cls] = info
  }

  // Only generate overrides if the detected classes have DIFFERENT rates
  const rateKeys = (Object.values(manageMap) as ManageInfo[]).map((v) =>
    v === "exempt" ? "0%" : v.ratePct,
  )
  const allSameManage = rateKeys.length < 2 || new Set(rateKeys).size === 1

  // Collect per-class fee_pay
  const payMap: Partial<Record<ShareClassLetterKey, string>> = {}
  for (const cls of ["A", "B", "C"] as const) {
    const t = perClassFeePayText(s, cls)
    if (t) payMap[cls] = t
  }
  const payValues = Object.values(payMap)
  const allSamePay = payValues.length < 2 || new Set(payValues).size === 1

  const fullFormula = extractFeePayFormulaFromText(s)
  const formulaMap: Partial<Record<ShareClassLetterKey, string>> = {}
  const purchaseMap: Partial<Record<ShareClassLetterKey, string>> = {}
  const redeemMap: Partial<Record<ShareClassLetterKey, string>> = {}
  const addMap: Partial<Record<ShareClassLetterKey, string>> = {}
  for (const cls of ["A", "B", "C"] as const) {
    const formula = perClassFormulaText(s, cls, fullFormula)
    if (formula) formulaMap[cls] = formula
    const purchase = perClassPurchaseRate(s, cls)
    if (purchase) purchaseMap[cls] = purchase
    const redeem = perClassRedeemText(s, cls)
    if (redeem) redeemMap[cls] = redeem
    const add = perClassAddAmount(s, cls)
    if (add) addMap[cls] = add
  }
  const formulasDiffer = distinctClassValues(Object.values(formulaMap))
  const purchaseDiffers = distinctClassValues(Object.values(purchaseMap))
  const redeemDiffers = distinctClassValues(Object.values(redeemMap))
  const addDiffers = distinctClassValues(Object.values(addMap))

  const result: ShareClassFeeOverrides = {}

  for (const cls of ["A", "B", "C"] as const) {
    const override: ShareClassFeeFields = {}

    if (!allSameManage && cls in manageMap) {
      const info = manageMap[cls]!
      if (info === "exempt") {
        override.fee_manage_rate = "0%"
        const bits = ["年管理费率0%，不计提"]
        override.fee_manage = `${bits.join("，")}。`.slice(0, FEE_DESC_MAX)
      } else {
        override.fee_manage_rate = info.ratePct
        const bits = [`年管理费率${info.ratePct}`]
        if (/每日计提/.test(s)) bits.push("每日计提")
        const pay = payPhrase(s)
        if (pay) bits.push(pay)
        override.fee_manage = `${bits.join("，")}。`.slice(0, FEE_DESC_MAX)
      }
    }

    if (!allSamePay && cls in payMap) {
      override.fee_pay = payMap[cls]
    }
    if (formulasDiffer && formulaMap[cls]) override.fee_pay_formula = formulaMap[cls]
    if (purchaseDiffers && purchaseMap[cls]) override.fee_purchase = purchaseMap[cls]
    if (redeemDiffers && redeemMap[cls]) override.fee_redeem = redeemMap[cls]
    if (addDiffers && addMap[cls]) override.add_amount = addMap[cls]

    if (Object.keys(override).length) {
      result[cls] = override
    }
  }

  return result
}

function rateFromHint(hint: string | null | undefined): string | null {
  const s = String(hint ?? "").trim()
  if (!s) return null
  const pctMatch = s.match(/([\d.]+)\s*%/)
  if (pctMatch) return `年管理费率${pct(pctMatch[1])}`
  const n = parseFloat(s)
  if (!Number.isFinite(n) || n === 0) return null
  const pctVal = n > 0 && n <= 1 ? n * 100 : n
  if (pctVal > 10) return null
  return `年管理费率${pctVal}%`
}

export function summarizeFeeManageDesc(
  text: string,
  existing?: string | null,
  rateHint?: string | null,
): string | null {
  const source = flatten(`${text}\n${existing ?? ""}`)
  const classRates = shareClassManageRates(source)
  const found = matchAnnualFeeRate(source, ["管理费"])
  const loose = source.match(/年(?:化)?管理费率[^。%]{0,48}?(\d+(?:\.\d+)?)\s*%/)
    || source.match(/(\d+(?:\.\d+)?)\s*%[^。]{0,20}年(?:化)?管理费率/)
  const looseOk = loose?.[1] && parseFloat(loose[1]) <= 5 ? `年管理费率${pct(loose[1])}` : null
  if (!classRates && /本基金不收取管理费/.test(flattenCjk(text))) return "不收取"
  const rate = classRates || (found ? `年管理费率${pct(found.raw)}` : null) || looseOk || rateFromHint(rateHint)
  if (!rate) return null
  const schedule: string[] = []
  if (/每日计提/.test(source)) schedule.push("每日计提")
  const pay = payPhrase(source)
  if (pay) schedule.push(pay)
  if (classRates && schedule.length) {
    return `${schedule.join("，")}；${classRates}。`.slice(0, FEE_DESC_MAX)
  }
  return `${[rate, ...schedule].join("，")}。`.slice(0, FEE_DESC_MAX)
}

export function extractFeeManageDescFromText(text: string): string | null {
  return summarizeFeeManageDesc(text)
}

function eachMatch(re: RegExp, source: string): RegExpExecArray[] {
  const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`)
  const out: RegExpExecArray[] = []
  let m: RegExpExecArray | null
  while ((m = global.exec(source))) {
    out.push(m)
    if (!m[0]) global.lastIndex += 1
  }
  return out
}

function matchAnnualFeeRate(
  text: string,
  names: string[],
  maxPct = 8,
): { raw: string; index: number; matched: string } | null {
  const s = flatten(text)
  const num = `[【\\[［]?\\s*([\\d.]+)\\s*[】\\]］]?\\s*%`
  for (const name of names) {
    const patterns = [
      new RegExp(`年(?:化)?${name}率[为是：:\\s]*${num}`),
      new RegExp(`${name}年费率[为是：:\\s]*${num}`),
      new RegExp(`${name}的年费率[为是：:\\s]*${num}`),
      new RegExp(`${name}率为年费率\\s*${num}`),
      new RegExp(`${name}按基金资产净值的\\s*${num}`),
      new RegExp(`${name}按前一[日天][^\\d%]{0,48}${num}的年费率`),
      new RegExp(`${name}[^。\\d%]{0,48}${num}的年费率`),
    ]
    for (const re of patterns) {
      for (const m of eachMatch(re, s)) {
        if (!m[1]) continue
        const n = parseFloat(m[1])
        if (!Number.isFinite(n) || n <= 0 || n > maxPct) continue
        const around = nearby(s, m.index ?? 0, 36, 36)
        if (/权利|义务|不承担|业绩报酬|违约金/.test(around)) continue
        return { raw: m[1], index: m.index ?? 0, matched: m[0] }
      }
    }
  }
  return null
}

export function extractFeeTrustFromText(text: string): string | null {
  const m = matchAnnualFeeRate(text, ["基金托管费", "托管费"], 2)
  if (!m) return null
  const scope = flatten(text).slice(Math.max(0, m.index), m.index + 1200)
  return compactFeeLine("年托管费率", m.raw, scope)
}

export function extractFeeAdminFromText(text: string): string | null {
  const m = matchAnnualFeeRate(text, ["运营服务费", "外包服务费", "外包费", "行政服务费", "基金服务费"], 2)
  if (!m) return null
  const scope = flatten(text).slice(Math.max(0, m.index), m.index + 1200)
  const label = /外包/.test(m.matched)
    ? "年外包费率"
    : /行政/.test(m.matched)
      ? "年行政服务费率"
      : /基金服务费/.test(m.matched)
        ? "年基金服务费率"
        : "年运营服务费率"
  return compactFeeLine(label, m.raw, scope)
}

const HOLD_LT_RE = /持有(?:时间|期限|期)?\s*(?:低于|小于|不足|少于|不满)/
const REDEEM_RATE_RE = /赎回\s*费\s*率[为是]?\s*([\d.]+)\s*%/
const BRACKET_NUM = `[【\\[［]?\\s*([\\d.]+)\\s*[】\\]］]?`
const HOLD_UNIT = `(?:个?(?:自然)?(?:日|天)|个?月|年)`

type RedeemTier = {
  fromDays: number | null
  toDays: number | null
  fromInclusive: boolean
  toInclusive: boolean
  rate: string
}

function holdUnitToDays(raw: string, unit: string): number | null {
  const n = parseFloat(raw)
  if (!Number.isFinite(n) || n < 0) return null
  if (/年/.test(unit)) return Math.round(n * 365)
  if (/月/.test(unit)) return Math.round(n * 30)
  return Math.round(n)
}

function rateToken(raw: string | undefined): string | null {
  if (!raw) return null
  const n = parseFloat(raw)
  if (!Number.isFinite(n) || n < 0 || n > 100) return null
  return pct(raw)
}

function isSpecialRedeemRow(label: string): boolean {
  return /基金终止|清算|清盘|红利再投|强制赎回/.test(label)
}

function looksLikePurchaseRatePrefix(before: string): boolean {
  return /(?:申购|认购)\s*费\s*率[为是]?$/.test(before) || /不收取(?:申购|认购)费/.test(before.slice(-24))
}

/** Slice the contract around each 赎回费 heading so nearby 管理费 / 业绩报酬 percents are ignored. */
function redeemFeeWindows(s: string): string[] {
  const windows: string[] = []
  const re = /赎回\s*费/g
  let match: RegExpExecArray | null
  while ((match = re.exec(s)) !== null) {
    const start = Math.max(0, match.index - 60)
    let end = Math.min(s.length, match.index + 1800)
    const rest = s.slice(match.index + match[0].length, end)
    const cut = rest.search(
      /(?:[（(][八九十]|[八九]、|十、|（九）|拒绝或暂停申购|基金份额的转让|基金份额的转托管|基金转换|基金当事人|托管费的计算公式|管理费的计算公式)/,
    )
    if (cut >= 80) end = match.index + match[0].length + cut
    windows.push(s.slice(start, end))
  }
  if (!windows.length && /持有/.test(s) && REDEEM_RATE_RE.test(s)) windows.push(s)
  return windows
}

function tierFromPrefix(before: string, rate: string): RedeemTier | null {
  if (isSpecialRedeemRow(before.slice(-30))) return null
  if (looksLikePurchaseRatePrefix(before.replace(/\s+/g, ""))) return null

  const range = before.match(
    new RegExp(
      `${BRACKET_NUM}\\s*(${HOLD_UNIT})\\s*(?:（含）)?\\s*[-–—~～至到]+\\s*${BRACKET_NUM}\\s*(?:（含）)?\\s*(?:${HOLD_UNIT})?\\s*(?:（含）)?\\s*(?:赎回\\s*费\\s*率[为是]?)?\\s*$`,
    ),
  )
  if (range) {
    const unit = range[2] || "天"
    const fromDays = holdUnitToDays(range[1], unit)
    const toDays = holdUnitToDays(range[3], range[4] || unit)
    if (fromDays != null && toDays != null) {
      const fromInclusive = fromDays > 0
      return { fromDays, toDays, fromInclusive, toInclusive: false, rate }
    }
  }

  const openEnd = before.match(
    new RegExp(
      `${BRACKET_NUM}\\s*(${HOLD_UNIT})\\s*(?:（含）)?\\s*(?:以上|及以上|及以后)\\s*(?:赎回\\s*费\\s*率[为是]?)?\\s*$`,
    ),
  )
  if (openEnd) {
    const fromDays = holdUnitToDays(openEnd[1], openEnd[2])
    if (fromDays != null) {
      return { fromDays, toDays: null, fromInclusive: true, toInclusive: true, rate }
    }
  }

  const dLt = before.match(new RegExp(`D\\s*[＜<]\\s*(\\d+(?:\\.\\d+)?)\\s*(${HOLD_UNIT})\\s*(?:赎回\\s*费\\s*率[为是]?)?\\s*$`))
  if (dLt) {
    const toDays = holdUnitToDays(dLt[1], dLt[2])
    if (toDays != null) return { fromDays: 0, toDays, fromInclusive: true, toInclusive: false, rate }
  }
  const dLe = before.match(new RegExp(`D\\s*[≤≦]\\s*(\\d+(?:\\.\\d+)?)\\s*(${HOLD_UNIT})\\s*(?:赎回\\s*费\\s*率[为是]?)?\\s*$`))
  if (dLe) {
    const toDays = holdUnitToDays(dLe[1], dLe[2])
    if (toDays != null) return { fromDays: 0, toDays, fromInclusive: true, toInclusive: true, rate }
  }
  const dGe = before.match(new RegExp(`D\\s*[≥>=]\\s*(\\d+(?:\\.\\d+)?)\\s*(${HOLD_UNIT})\\s*(?:赎回\\s*费\\s*率[为是]?)?\\s*$`))
  if (dGe) {
    const fromDays = holdUnitToDays(dGe[1], dGe[2])
    if (fromDays != null) return { fromDays, toDays: null, fromInclusive: true, toInclusive: true, rate }
  }
  const dGt = before.match(new RegExp(`D\\s*[＞>]\\s*(\\d+(?:\\.\\d+)?)\\s*(${HOLD_UNIT})\\s*(?:赎回\\s*费\\s*率[为是]?)?\\s*$`))
  if (dGt) {
    const fromDays = holdUnitToDays(dGt[1], dGt[2])
    if (fromDays != null) return { fromDays, toDays: null, fromInclusive: false, toInclusive: true, rate }
  }

  const holdLt = before.match(
    new RegExp(
      `持有(?:时间|期限|期)?\\s*(?:低于|小于|不足|少于|不满)\\s*(\\d+(?:\\.\\d+)?)\\s*(${HOLD_UNIT})(?:（不含）)?(?:[^%]{0,24}赎回\\s*费\\s*率[为是]?)?\\s*$`,
    ),
  )
  if (holdLt) {
    const toDays = holdUnitToDays(holdLt[1], holdLt[2])
    if (toDays != null) return { fromDays: 0, toDays, fromInclusive: true, toInclusive: false, rate }
  }
  const holdGe = before.match(
    new RegExp(
      `持有(?:时间|期限|期)?(?:在)?\\s*(\\d+(?:\\.\\d+)?)\\s*(${HOLD_UNIT})\\s*(?:（含）)?\\s*(?:及以上|以上|及以后)(?:[^%]{0,24}赎回\\s*费\\s*率[为是]?)?\\s*$`,
    ),
  )
  if (holdGe) {
    const fromDays = holdUnitToDays(holdGe[1], holdGe[2])
    if (fromDays != null) return { fromDays, toDays: null, fromInclusive: true, toInclusive: true, rate }
  }
  const holdGt = before.match(
    new RegExp(
      `(?:持有(?:时间|期限|期)?\\s*)?(?:大于|满|不少于)\\s*(\\d+(?:\\.\\d+)?)\\s*(${HOLD_UNIT})(?:（含）)?(?:[^%]{0,24}赎回\\s*费\\s*率[为是]?)?\\s*$`,
    ),
  )
  if (holdGt) {
    const fromDays = holdUnitToDays(holdGt[1], holdGt[2])
    if (fromDays != null) return { fromDays, toDays: null, fromInclusive: true, toInclusive: true, rate }
  }
  return null
}

function collectRedeemTiersFromPairs(s: string): RedeemTier[] {
  const tiers: RedeemTier[] = []
  const rateRe = new RegExp(`${BRACKET_NUM}\\s*%`, "g")
  let match: RegExpExecArray | null
  while ((match = rateRe.exec(s)) !== null) {
    const rate = rateToken(match[1])
    if (!rate) continue
    const before = s.slice(Math.max(0, match.index - 90), match.index)
    const tier = tierFromPrefix(before, rate)
    if (tier) tiers.push(tier)
  }
  return tiers
}

function parseHoldBound(token: string): Omit<RedeemTier, "rate"> | "skip" | null {
  const t = token.replace(/\s+/g, "")
  if (isSpecialRedeemRow(t)) return "skip"
  const range = t.match(new RegExp(`^${BRACKET_NUM}(${HOLD_UNIT})(?:（含）)?[-–—~～至到]+${BRACKET_NUM}(?:（含）)?(?:${HOLD_UNIT})?(?:（含）)?$`))
  if (range) {
    const unit = range[2] || "天"
    const fromDays = holdUnitToDays(range[1], unit)
    const toDays = holdUnitToDays(range[3], range[4] || unit)
    if (fromDays != null && toDays != null) {
      return { fromDays, toDays, fromInclusive: fromDays > 0, toInclusive: false }
    }
  }
  const openEnd = t.match(new RegExp(`^${BRACKET_NUM}(${HOLD_UNIT})(?:（含）)?(?:以上|及以上|及以后)$`))
  if (openEnd) {
    const fromDays = holdUnitToDays(openEnd[1], openEnd[2])
    if (fromDays != null) return { fromDays, toDays: null, fromInclusive: true, toInclusive: true }
  }
  const dLt = t.match(new RegExp(`^D[＜<](\\d+(?:\\.\\d+)?)(${HOLD_UNIT})$`))
  if (dLt) {
    const toDays = holdUnitToDays(dLt[1], dLt[2])
    if (toDays != null) return { fromDays: 0, toDays, fromInclusive: true, toInclusive: false }
  }
  const dLe = t.match(new RegExp(`^D[≤≦](\\d+(?:\\.\\d+)?)(${HOLD_UNIT})$`))
  if (dLe) {
    const toDays = holdUnitToDays(dLe[1], dLe[2])
    if (toDays != null) return { fromDays: 0, toDays, fromInclusive: true, toInclusive: true }
  }
  const dGe = t.match(new RegExp(`^D[≥>=](\\d+(?:\\.\\d+)?)(${HOLD_UNIT})$`))
  if (dGe) {
    const fromDays = holdUnitToDays(dGe[1], dGe[2])
    if (fromDays != null) return { fromDays, toDays: null, fromInclusive: true, toInclusive: true }
  }
  const dGt = t.match(new RegExp(`^D[＞>](\\d+(?:\\.\\d+)?)(${HOLD_UNIT})$`))
  if (dGt) {
    const fromDays = holdUnitToDays(dGt[1], dGt[2])
    if (fromDays != null) return { fromDays, toDays: null, fromInclusive: false, toInclusive: true }
  }
  return null
}

function collectColumnMajorRedeemTiers(s: string): RedeemTier[] {
  const header = s.search(/(?:份额)?持有(?:天数|期限|时间|期)/)
  const rateHdr = s.search(/赎回\s*费\s*率/)
  if (header < 0 || rateHdr < 0 || header >= rateHdr) return []
  const periodSlice = s.slice(header, rateHdr)
  if (/%/.test(periodSlice)) return []
  const rateSlice = s.slice(rateHdr, Math.min(s.length, rateHdr + 400))
  const tokenRe = new RegExp(
    `D\\s*[＜<≤≦≥>=＞>]\\s*\\d+(?:\\.\\d+)?\\s*${HOLD_UNIT}|${BRACKET_NUM}\\s*${HOLD_UNIT}\\s*(?:（含）)?\\s*[-–—~～至到]+\\s*${BRACKET_NUM}\\s*(?:${HOLD_UNIT})?\\s*(?:（含）)?|${BRACKET_NUM}\\s*${HOLD_UNIT}\\s*(?:（含）)?\\s*(?:以上|及以上|及以后)|基金终止或清算|基金清算`,
    "g",
  )
  const periods = [...periodSlice.matchAll(tokenRe)].map((m) => m[0])
  const rates = [...rateSlice.matchAll(new RegExp(`${BRACKET_NUM}\\s*%`, "g"))].map((m) => rateToken(m[1]))
  if (periods.length < 2 || rates.length < 2) return []
  const tiers: RedeemTier[] = []
  const n = Math.min(periods.length, rates.length)
  for (let i = 0; i < n; i++) {
    const rate = rates[i]
    if (!rate) continue
    const bound = parseHoldBound(periods[i])
    if (bound === "skip" || !bound) continue
    tiers.push({ ...bound, rate })
  }
  return tiers
}

function dedupeRedeemTiers(tiers: RedeemTier[]): RedeemTier[] {
  const out: RedeemTier[] = []
  for (const tier of tiers) {
    const key = `${tier.fromDays}:${tier.toDays}:${tier.rate}`
    if (!out.some((item) => `${item.fromDays}:${item.toDays}:${item.rate}` === key)) out.push(tier)
  }
  out.sort((a, b) => (a.fromDays ?? 0) - (b.fromDays ?? 0) || (a.toDays ?? 99_999) - (b.toDays ?? 99_999))
  return out
}

function formatRedeemTiers(tiers: RedeemTier[]): string | null {
  const uniq = dedupeRedeemTiers(tiers)
  if (uniq.length === 2) {
    const [first, second] = uniq
    const threshold = first.toDays ?? second.fromDays
    const firstIsLower = (first.fromDays == null || first.fromDays === 0) && first.toDays != null
    const secondIsOpen = second.toDays == null && (second.fromDays === threshold || second.fromDays == null)
    if (threshold && firstIsLower && first.toDays === threshold && secondIsOpen) {
      return `持有不足${threshold}天赎回费${first.rate}，满${threshold}天${second.rate}。`
    }
  }
  if (uniq.length < 2) return null
  const parts: string[] = []
  for (const tier of uniq) {
    if ((tier.fromDays == null || tier.fromDays === 0) && tier.toDays != null) {
      parts.push(parts.length === 0 ? `持有不足${tier.toDays}天赎回费${tier.rate}` : `不足${tier.toDays}天${tier.rate}`)
      continue
    }
    if (tier.toDays == null && tier.fromDays != null) {
      parts.push(`满${tier.fromDays}天${tier.rate}`)
      continue
    }
    if (tier.fromDays != null && tier.toDays != null) {
      const incl = tier.fromInclusive ? "（含）" : ""
      parts.push(`${tier.fromDays}天${incl}至${tier.toDays}天${tier.rate}`)
    }
  }
  if (parts.length < 2) return null
  if (!parts.some((part) => /赎回费/.test(part))) parts[0] = `赎回费${parts[0]}`
  return `${parts.join("，")}。`
}

function extractRedeemSchedule(text: string): string | null {
  const windows = redeemFeeWindows(text)
  let best: RedeemTier[] = []
  for (const window of windows.length ? windows : [text]) {
    const tiers = [...collectRedeemTiersFromPairs(window), ...collectColumnMajorRedeemTiers(window)]
    if (dedupeRedeemTiers(tiers).length > dedupeRedeemTiers(best).length) best = tiers
  }
  return formatRedeemTiers(best)
}

function purchaseFeeWindows(s: string): string[] {
  const windows: string[] = []
  const re = /(?:认购|申购)\s*费/g
  let match: RegExpExecArray | null
  while ((match = re.exec(s)) !== null) {
    const start = Math.max(0, match.index - 40)
    let end = Math.min(s.length, match.index + 1200)
    const rest = s.slice(match.index + match[0].length, end)
    const cut = rest.search(/(?:2、\s*赎回费|赎回费|（八）|管理费的计算公式)/)
    if (cut >= 40) end = match.index + match[0].length + cut
    windows.push(s.slice(start, end))
  }
  return windows
}

type PurchaseTier = { fromWan: number | null; toWan: number | null; rate: string }

function collectPurchaseTiers(s: string): PurchaseTier[] {
  const tiers: PurchaseTier[] = []
  const rateRe = new RegExp(`${BRACKET_NUM}\\s*%`, "g")
  let match: RegExpExecArray | null
  while ((match = rateRe.exec(s)) !== null) {
    const rate = rateToken(match[1])
    if (!rate) continue
    const before = s.slice(Math.max(0, match.index - 60), match.index)
    if (/赎回/.test(before.slice(-24))) continue
    const range = before.match(/(\d+(?:\.\d+)?)\s*万(?:元)?\s*[-–—~～至到]+\s*(\d+(?:\.\d+)?)\s*万(?:元)?\s*(?:（含）)?(?:认购\s*费\s*率|申购\s*费\s*率)?[为是]?\s*$/)
    if (range) {
      tiers.push({ fromWan: parseFloat(range[1]), toWan: parseFloat(range[2]), rate })
      continue
    }
    const lower = before.match(/(\d+(?:\.\d+)?)\s*万(?:元)?\s*(?:以下|以内|及以下|不超过)\s*(?:认购\s*费\s*率|申购\s*费\s*率)?[为是]?\s*$/)
    if (lower) {
      tiers.push({ fromWan: 0, toWan: parseFloat(lower[1]), rate })
      continue
    }
    const upper = before.match(/(\d+(?:\.\d+)?)\s*万(?:元)?\s*(?:以上|及以上|（含）以上)\s*(?:认购\s*费\s*率|申购\s*费\s*率)?[为是]?\s*$/)
    if (upper) {
      tiers.push({ fromWan: parseFloat(upper[1]), toWan: null, rate })
    }
  }
  return tiers
}

function formatPurchaseTiers(tiers: PurchaseTier[]): string | null {
  const uniq: PurchaseTier[] = []
  for (const tier of tiers) {
    const key = `${tier.fromWan}:${tier.toWan}:${tier.rate}`
    if (!uniq.some((item) => `${item.fromWan}:${item.toWan}:${item.rate}` === key)) uniq.push(tier)
  }
  uniq.sort((a, b) => (a.fromWan ?? 0) - (b.fromWan ?? 0))
  if (uniq.length < 2) return null
  const parts = uniq.map((tier) => {
    if ((tier.fromWan == null || tier.fromWan === 0) && tier.toWan != null) return `${tier.toWan}万元以下${tier.rate}`
    if (tier.toWan == null && tier.fromWan != null) return `${tier.fromWan}万元及以上${tier.rate}`
    if (tier.fromWan != null && tier.toWan != null) return `${tier.fromWan}万-${tier.toWan}万元${tier.rate}`
    return `${tier.rate}`
  })
  return `${parts.join("，")}。`
}

export function extractFeePurchaseFromText(text: string): string | null {
  const s = flattenCjk(text)
  const classRates: string[] = []
  const classRe = /([ABC])\s*类(?:基金)?份额(?:的)?(?:申购|认购)\s*费\s*率[为是：:\s]*([\d.]+)\s*%/g
  let classMatch: RegExpExecArray | null
  while ((classMatch = classRe.exec(s)) !== null && classRates.length < 3) {
    const line = `${classMatch[1]}类${pct(classMatch[2])}`
    if (!classRates.includes(line)) classRates.push(line)
  }
  if (classRates.length >= 2) {
    const waiver = /有权减免[^。]{0,12}申购费/.test(s) ? "（管理人可减免）" : ""
    return `${classRates.join("；")}${waiver}。`
  }
  const scopes = purchaseFeeWindows(s)
  const windows = scopes.length ? scopes : [s]
  let best: PurchaseTier[] = []
  let flat: string | null = null
  for (const window of windows) {
    const tiers = collectPurchaseTiers(window)
    if (tiers.length > best.length) best = tiers
    if (/(?:本基金)?不收取(?:申购|认购)费|(?:申购|认购)费率为零|不设置(?:申购|认购)费|本基金不收取申购费用/.test(window)) {
      flat = flat ?? "0%"
    }
    const single =
      window.match(/本基金(?:不收取申购费用，)?(?:申购|认购)\s*费\s*率[为是]?\s*([\d.]+)\s*%/)
      || window.match(/(?:申购|认购)\s*费\s*率[为是]?\s*([\d.]+)\s*%/)
    if (single?.[1]) flat = pct(single[1])
  }
  const schedule = formatPurchaseTiers(best)
  if (schedule) return schedule
  return flat
}

const HOLD_RATE_TAIL = String.raw`(?:（不含）|（含）)?(?:的)?(?:[，,]\s*)?(?:赎回\s*费\s*率)?[为是：:]?\s*`

/** "A类…持有时间小于91天的为0.3%；大于等于91天的为0%" — the rate is not labeled 赎回费率. */
function classHoldRedeemLine(window: string): string | null {
  const band = window.match(
    new RegExp(
      String.raw`持有(?:时间|期限|期)?\s*(?:低于|小于|不足|少于|不满)\s*(\d+)\s*个?(?:自然日|天)${HOLD_RATE_TAIL}([\d.]+)\s*%[\s\S]{0,80}?(?:(?:大于等于|不低于|不少于|满)\s*\1\s*个?(?:自然日|天)(?:（含）)?|持有(?:时间|期限|期)?(?:在)?\s*\1\s*个?(?:自然日|天)\s*(?:（含）)?(?:及以上|以上|及以后))${HOLD_RATE_TAIL}([\d.]+)\s*%`,
    ),
  )
  if (!band) return null
  return `持有不足${band[1]}天赎回费${pct(band[2])}，满${band[1]}天${pct(band[3])}。`
}

function collectClassHoldRedeem(window: string, found: Map<"A" | "B" | "C", string>) {
  const re = /([ABC])\s*类(?:基金)?份额/g
  let match: RegExpExecArray | null
  while ((match = re.exec(window)) !== null) {
    const cls = match[1] as "A" | "B" | "C"
    if (found.has(cls)) continue
    const before = window.slice(Math.max(0, match.index - 16), match.index)
    if (/投资于|其他|标的|底层|除\s*$/.test(before)) continue
    const line = classHoldRedeemLine(window.slice(match.index, match.index + 220))
    if (line) found.set(cls, line)
  }
}

function extractClassHoldRedeem(text: string): Array<{ cls: "A" | "B" | "C"; line: string }> {
  const found = new Map<"A" | "B" | "C", string>()
  const windows = redeemFeeWindows(text)
  for (const window of windows) collectClassHoldRedeem(window, found)
  // A share-class slice can start at 「C类份额」, so the only 赎回费 hit is a later 清算 waiver.
  if (found.size === 0) collectClassHoldRedeem(text, found)
  return (["A", "B", "C"] as const)
    .filter((cls) => found.has(cls))
    .map((cls) => ({ cls, line: found.get(cls)! }))
}

function formatClassHoldRedeem(items: Array<{ cls: "A" | "B" | "C"; line: string }>): string | null {
  if (!items.length) return null
  const lines = new Set(items.map((item) => item.line))
  if (items.length === 1 || lines.size === 1) return items[0].line
  return `${items.map((item) => `${item.cls}类${item.line.replace(/。$/, "")}`).join("；")}。`
}

function withRedeemNotes(base: string, source: string): string {
  if (!/持有|天/.test(base)) return base
  const s = flattenCjk(source)
  const idx = s.search(/赎回费率如下表|2、\s*赎回费|赎回费\s*率如下/)
  const window = idx >= 0 ? s.slice(idx, idx + 420) : ""
  if (!window) return base
  const bits = [base.replace(/。$/, "")]
  if (/基金终止或清算/.test(window) && !/终止|清算/.test(base)) bits.push("基金终止或清算0%")
  let out = `${bits.join("；")}。`
  const tails: string[] = []
  if (/不得以任何形式减免|短期赎回费不得/.test(window) && !/不得减免/.test(out)) tails.push("短期赎回费不得减免")
  if (/全额归入基金/.test(window) && !/归入/.test(out)) tails.push("全部归入基金资产")
  if (tails.length) out = `${out.replace(/。$/, "")}。${tails.join("，")}。`
  return out.length > 160 ? base : out
}

export function extractFeeRedeemFromText(text: string): string | null {
  const s = flattenCjk(text)
  const classSchedule = formatClassHoldRedeem(extractClassHoldRedeem(s))
  if (classSchedule) return withRedeemNotes(classSchedule, s)
  const schedule = extractRedeemSchedule(s)
  if (schedule) return withRedeemNotes(schedule, s)
  const band = s.match(
    /持有(?:时间|期限|期)?\s*(?:低于|小于|不足|少于|不满)\s*(\d+)\s*个?(?:自然日|天)[^。]{0,48}赎回\s*费\s*率[为是]?\s*([\d.]+)\s*%[^。]{0,160}赎回\s*费\s*率[为是]?\s*([\d.]+)\s*%/,
  ) || s.match(
    /持有(?:时间|期限|期)?\s*(?:低于|小于|不足|少于|不满)\s*(\d+)\s*个?(?:自然日|天)[^。]{0,48}([\d.]+)\s*%[^。]{0,80}(?:大于|满|不少于|及以上)\s*\1[^。]{0,40}([\d.]+)\s*%/,
  )
  if (band) {
    return withRedeemNotes(`持有不足${band[1]}天赎回费${pct(band[2])}，满${band[1]}天${pct(band[3])}。`, s)
  }
  const classes: string[] = []
  const classRe = /([ABC])类份额[^。]{0,80}赎回\s*费\s*率[^。]{0,40}?([\d.]+)\s*%/g
  let cm: RegExpExecArray | null
  while ((cm = classRe.exec(s)) !== null && classes.length < 3) {
    classes.push(`${cm[1]}类${pct(cm[2])}`)
  }
  if (classes.length) return `赎回费${classes.join("，")}。`
  const timed = HOLD_LT_RE.test(s) && REDEEM_RATE_RE.test(s)
  const scheduleHint = /赎回费率如下表|份额持有天数|持有天数（天）|D\s*[＜<≥>=]/.test(s)
  if (!timed && !scheduleHint) {
    const waiver = [...s.matchAll(/不收取赎回费|免赎回费|不设置赎回费|赎回费率为零/g)]
    const genuineWaiver = waiver.some((item) => {
      const ctx = nearby(s, item.index ?? 0, 18, 8)
      return !/红利再投|再投资|临时开放|清算|清盘|基金终止/.test(ctx)
    })
    if (genuineWaiver || /本基金的?赎回\s*费\s*率为\s*0\s*%/.test(s)) return "0%"
  }
  const single = s.match(/本基金的?赎回\s*费\s*率[为是]?\s*([\d.]+)\s*%/)
  if (single && !timed && !scheduleHint) return pct(single[1])
  return null
}

function isFlatFeePercent(value: string | null | undefined): boolean {
  return /^\s*\d+(?:\.\d+)?\s*%\s*$/.test(value ?? "")
}

function isTimedRedeemFee(value: string | null | undefined): boolean {
  const s = value ?? ""
  return /持有/.test(s) && /赎回?费/.test(s)
}

function isTieredFeeText(value: string | null | undefined): boolean {
  const s = value ?? ""
  const pctCount = (s.match(/%/g) ?? []).length
  if (pctCount >= 2 && /持有|不足|以上|以下|满\d+|万元/.test(s)) return true
  return isTimedRedeemFee(s)
}

/** "90天以上无赎回费" names the zero band but drops 「低于 / 不含 / 及以上」. */
function isLooseRedeemWaiver(value: string | null | undefined): boolean {
  const s = value ?? ""
  if (!/无赎回费|不收取赎回费|不设置赎回费|免赎回费/.test(s)) return false
  if (/持有不足|持有期低于|低于\s*\d+\s*天/.test(s)) return false
  return true
}

/** A flat percent, a liquidation waiver, or one class's rate should yield to the class schedule. */
export function shouldUpgradeFeeRedeem(
  current: string | null | undefined,
  next: string | null | undefined,
): boolean {
  if (!isTimedRedeemFee(next) && !isTieredFeeText(next)) return false
  if (isFlatFeePercent(current) || isLooseRedeemWaiver(current)) return true
  if (!isTimedRedeemFee(next)) return false
  return shareClassLabelCount(next ?? "") >= 2
    && shareClassLabelCount(next ?? "") > shareClassLabelCount(current ?? "")
}

function preferFeeRedeem(
  current: string | null | undefined,
  next: string | null,
): string | null | undefined {
  const compact = next && !isWeakShortFee(next) ? next : null
  if (isWeakShortFee(current)) return compact
  if (!compact) return current
  if (shouldUpgradeFeeRedeem(current, compact)) return compact
  const holdSchedule = (value: string) => /持有/.test(value) && /%/.test(value)
  if (
    holdSchedule(current ?? "") &&
    holdSchedule(compact) &&
    /终止|清算|不得减免|归入基金/.test(compact) &&
    !/不得减免|归入基金/.test(current ?? "")
  ) {
    return compact
  }
  if ((current ?? "").length > compact.length + 20) return compact
  return current
}

function preferFeePurchase(
  current: string | null | undefined,
  next: string | null,
): string | null | undefined {
  const compact = next && !isWeakShortFee(next) ? next : null
  if (isWeakShortFee(current)) return compact
  if (!compact) return current
  if (isFlatFeePercent(current) && isTieredFeeText(compact)) return compact
  if ((current ?? "").length > compact.length + 20) return compact
  return current
}

function classManageRateMap(value: string | null | undefined): Record<string, string> {
  const s = value ?? ""
  const out: Record<string, string> = {}
  for (const cls of ["A", "B", "C", "D"]) {
    if (new RegExp(`${cls}\\s*类不计提`).test(s)) {
      out[cls] = "0%"
      continue
    }
    const found = s.match(new RegExp(`${cls}\\s*类[^；;。]{0,24}?([\\d.]+)\\s*%`))
    if (found?.[1]) out[cls] = pct(found[1])
  }
  return out
}

/** True when the description lists two or more share classes at different management rates. */
export function hasDistinctClassManageRates(value: string | null | undefined): boolean {
  const map = classManageRateMap(value)
  const rates = Object.values(map)
  return Object.keys(map).length >= 2 && new Set(rates).size >= 2
}

export function shouldUpgradeFeeManage(
  current: string | null | undefined,
  next: string | null | undefined,
): boolean {
  const nxt = (next ?? "").trim()
  if (!nxt || isWeakFeeManage(nxt)) return false
  if (isWeakFeeManage(current)) return true
  if (!hasDistinctClassManageRates(nxt)) return false
  const curRates = Object.values(classManageRateMap(current))
  return curRates.length < 2 || new Set(curRates).size < 2
}

function preferFeeManage(
  current: string | null | undefined,
  next: string | null,
): string | null | undefined {
  const compact = next && !isWeakFeeManage(next) ? next : null
  if (isWeakFeeManage(current)) return compact
  if (!compact) return current
  if (shouldUpgradeFeeManage(current, compact)) return compact
  if ((current ?? "").length > compact.length + 20) return compact
  return current
}

export function extractClosedPeriodFromText(text: string): string | null {
  const s = flatten(text)
  if (/封闭期\s*[:：]?\s*(不设置|无)|不设置封闭期|无封闭期|不设封闭期/.test(s)) return "不设置"
  const months = s.match(/封闭期[为是：:\s]*[【\[［]?\s*(\d+)\s*[】\]］]?\s*个?月/)
  if (months?.[1]) {
    const ctx = nearby(s, months.index ?? 0, 48, 48)
    if (!/超过基金存续期|流通受限|投资的产品封闭期|限售期/.test(ctx)) {
      return `${months[1]}个月`
    }
  }
  if (/封闭期[（(]如有[)）]/.test(s) && !/封闭期为\s*\d+/.test(s)) return "不设置"
  if (/投资的产品封闭期/.test(s) && !/本基金.{0,20}封闭期为/.test(s)) return "不设置"
  return null
}

export function extractAddAmountFromText(text: string): string | null {
  const s = flattenCjk(text)
  const first =
    s.match(/首次净(?:申购|认购)(?:该类份额的)?金额(?:应)?不低于\s*([\d.]+)\s*万元/)
    || s.match(/首次(?:净)?申购该类份额的金额不低于\s*([\d.]+)\s*万元/)
    || s.match(/首次申购本基金的金额不低于\s*([\d.]+)\s*万元/)
    || s.match(/首次净申购金额应不低于\s*([\d.]+)\s*万元/)
  const append =
    s.match(/每次追加(?:净)?(?:认购|申购)(?:该类份额的)?金额(?:应当)?不少于\s*([\d.]+)\s*万元/)
    || s.match(/追加(?:申购)?(?:金额)?[^。]{0,24}不低于\s*([\d.]+)\s*万元/)
    || s.match(/每次(?:追加)?申购金额应不低于\s*([\d.]+)\s*万元/)
  const remain = s.match(/赎回后持有的基金资产净值不得低于\s*([\d.]+)\s*万元/)
  const parts: string[] = []
  if (first) parts.push(`首次净申购不低于${first[1]}万元`)
  if (append) parts.push(`追加不低于${append[1]}万元`)
  else if (/追加(?:净)?申购该类份额的金额不设限制|每次追加.{0,12}不设限制/.test(s)) parts.push("追加不设限制")
  if (remain) parts.push(`赎回后持有净值不得低于${remain[1]}万元`)
  if (parts.length) return `${parts.join("；")}。`.slice(0, 120)
  return null
}

export function extractTemporaryOpenFromText(text: string): string | null {
  const compact = text.replace(/\s+/g, "")
  if (/不(?:设|设置|设定)临时开放|无临时开放|不设临时开放日/.test(compact)) return "否"
  if (/临时开放日仅接受赎回|临时开放[^。]{0,16}不接受申购/.test(compact)) return "可临开回"
  if (/可(?:以)?临时开放|设置临时开放日|增设临时开放日/.test(compact)) return "可临开"
  return null
}

export type KeywordFillable = {
  risk_level?: string | null
  lock_period_desc?: string | null
  fee_pay_formula?: string | null
  fee_manage?: string | null
  is_temporary_open?: string | null
  add_amount?: string | null
  fee_pay?: string | null
  fee_redeem?: string | null
  closed_period?: string | null
  fee_trust?: string | null
  fee_admin_service?: string | null
  fee_manage_rate?: string | null
  open_day?: string | null
}

function preferCompact<T extends string>(
  current: string | null | undefined,
  next: string | null,
  isWeak: (v: string | null | undefined) => boolean,
): string | null | undefined {
  const compact = next && !isWeak(next) ? next : null
  if (isWeak(current)) return compact
  if (!compact) return current
  if ((current ?? "").length > compact.length + 20) return compact
  return current
}

/** Prefer the text that actually names A/B/C when both sides are otherwise usable. */
function preferClassLabeled(
  current: string | null | undefined,
  next: string | null,
  isWeak: (v: string | null | undefined) => boolean,
): string | null | undefined {
  const compact = next && !isWeak(next) ? next : null
  if (compact && shareClassLabelCount(compact) > shareClassLabelCount(current ?? "")) return compact
  return preferCompact(current, next, isWeak)
}

export function shouldUpgradeFeePay(
  current: string | null | undefined,
  next: string | null | undefined,
): boolean {
  const nxt = (next ?? "").trim()
  if (!nxt || isWeakFeePay(nxt)) return false
  if (hasNumericCarryRate(nxt) && !hasNumericCarryRate(current ?? "")) return true
  return carryScheduleIsRicher(current ?? "", nxt)
}

export function shouldUpgradeFormula(
  current: string | null | undefined,
  next: string | null | undefined,
): boolean {
  const nxt = (next ?? "").trim()
  if (!nxt || isWeakFormula(nxt)) return false
  if (hasNumericCarryRate(nxt) && !hasNumericCarryRate(current ?? "")) return true
  return carryScheduleIsRicher(current ?? "", nxt)
}

/** Keep a complete long 业绩报酬 write-up; only upgrade if current is weak, missing carry, or missing class labels. */
function preferFeePay(
  current: string | null | undefined,
  next: string | null,
): string | null | undefined {
  const compact = next && !isWeakFeePay(next) ? next : null
  if (compact && classChargeContradicts(current ?? "", compact)) return compact
  if (compact && hasNumericCarryRate(compact) && !hasNumericCarryRate(current ?? "")) return compact
  if (compact && carryScheduleIsRicher(current ?? "", compact)) return compact
  if (isWeakFeePay(current)) return compact
  return current
}

function preferCarryComplete(
  current: string | null | undefined,
  next: string | null,
  isWeak: (v: string | null | undefined) => boolean,
): string | null | undefined {
  const compact = next && !isWeak(next) ? next : null
  if (compact && classChargeContradicts(current ?? "", compact)) return compact
  if (compact && hasNumericCarryRate(compact) && !hasNumericCarryRate(current ?? "")) return compact
  if (compact && carryScheduleIsRicher(current ?? "", compact)) return compact
  return preferClassLabeled(current, next, isWeak)
}

export function fillMissingElementsFromKeywords<T extends KeywordFillable>(
  text: string,
  extracted: T,
): T {
  const source = text.slice(0, 200_000)
  const out = { ...extracted }

  out.risk_level = preferCompact(out.risk_level, extractRiskLevelFromText(source), isWeakRiskLevel)
  const nextLock = extractLockPeriodFromText(source)
  out.lock_period_desc = preferCompact(out.lock_period_desc, nextLock, isWeakLockPeriod)
  if (
    nextLock &&
    (/除.+外，不设置份额锁定期/.test(nextLock) || /跟投份额锁定期/.test(nextLock)) &&
    /^\d+\s*个?月$/.test(String(out.lock_period_desc ?? "").trim())
  ) {
    out.lock_period_desc = nextLock
  }
  if (isWeakLockPeriod(out.lock_period_desc)) out.lock_period_desc = "不设置"
  out.fee_pay_formula = preferCarryComplete(out.fee_pay_formula, extractFeePayFormulaFromText(source), isWeakFormula)
  out.fee_manage = preferFeeManage(
    out.fee_manage,
    summarizeFeeManageDesc(source, out.fee_manage, out.fee_manage_rate),
  )
  // Derive fee_manage_rate from fee_manage text when the rate field is missing.
  // Distinct A/B/C rates have no single number, so the description stays the source.
  if (!out.fee_manage_rate || parseFloat(String(out.fee_manage_rate)) === 0) {
    const rateMatch = (out.fee_manage ?? "").match(/年管理费率(\d+\.?\d*)\s*%/)
    if (rateMatch?.[1]) {
      const n = parseFloat(rateMatch[1])
      if (Number.isFinite(n) && n > 0 && n <= 10) out.fee_manage_rate = `${n}%`
    }
  }
  const classManage = shareClassManageRates(`${source}\n${out.fee_manage ?? ""}`)
  if (classManage) {
    const classNums = [...classManage.matchAll(/([\d.]+)\s*%/g)].map((match) => match[1])
    if (new Set(classNums).size > 1) out.fee_manage_rate = null
  }
  out.fee_pay = preferFeePay(out.fee_pay, summarizeFeePayDesc(source))
  const nextAdd = extractAddAmountFromText(source)
  out.add_amount = preferCompact(out.add_amount, nextAdd, isWeakAddAmount)
  if (nextAdd && /首次/.test(nextAdd) && !/首次/.test(String(out.add_amount ?? ""))) {
    out.add_amount = nextAdd
  }
  out.fee_redeem = preferFeeRedeem(out.fee_redeem, extractFeeRedeemFromText(source))
  out.fee_purchase = preferFeePurchase(out.fee_purchase, extractFeePurchaseFromText(source))
  out.closed_period = preferCompact(out.closed_period, extractClosedPeriodFromText(source), isWeakShortFee)
  if (isWeakShortFee(out.closed_period)) out.closed_period = "不设置"
  out.fee_trust = preferCompact(out.fee_trust, extractFeeTrustFromText(source), isWeakShortFee)
  out.fee_admin_service = preferCompact(out.fee_admin_service, extractFeeAdminFromText(source), isWeakShortFee)
  const nextOpen = extractOpenDayFromText(source)
  out.open_day = preferCompact(out.open_day, nextOpen, isWeakOpenDay)
  if (nextOpen && /顺延/.test(nextOpen) && !/顺延/.test(String(out.open_day ?? ""))) {
    out.open_day = nextOpen
  }
  if (out.open_day) {
    const compactDay = summarizeConcreteOpenDay(out.open_day)
    if (compactDay) out.open_day = compactDay
  }
  const temporaryOpen = extractTemporaryOpenFromText(source)
  if (
    temporaryOpen &&
    (isWeakTemporaryOpen(out.is_temporary_open) ||
      (temporaryOpen === "可临开回" && out.is_temporary_open === "可临开"))
  ) {
    out.is_temporary_open = temporaryOpen
  }
  return out
}
