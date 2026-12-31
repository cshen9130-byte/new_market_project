import type { CarryCalcHelpBlock } from "./CarryCalcHelpButton"

export type CarryHelpContext = {
  selectedDate: string | null
  motherRate: number
  childRate: number
  accountCount: number
  positiveAccountCount: number
  totalCumNetPnl: number
  totalAdjustedPnl: number
  rawProfit: number
  rawLoss: number
  totalProfit: number
  totalLoss: number
  profitLossRatio: number | null
  profitLossThreshold: number | null
  totalProfitPortion: number
  totalPositiveAdjustedPnl: number
  childCarry: number
  totalMotherPaid: number
  childPaid: number
  motherPending: number
}

function fmt(n: number | null | undefined, decimals = 2): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—"
  return new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(n)
}

function pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`
}

function asOf(ctx: CarryHelpContext): string {
  return ctx.selectedDate ? `截至 ${ctx.selectedDate}` : "截至所选交易日"
}

export function pageHelpBlocks(ctx: CarryHelpContext): CarryCalcHelpBlock[] {
  return [
    {
      title: "这页在算什么",
      paragraphs: [
        `${asOf(ctx)}，用各投顾账户的累计净盈亏、子层已计提盈记录、母层已付业报，测算母层待付、子层待付和净业绩报酬。`,
        "所有累计数都只统计所选交易日当天及之前的核算单。切换「筛选日期」后，账户盈亏、已付记录和待付结果会一起重算。",
      ],
    },
    {
      title: "两层报酬怎么分开",
      bullets: [
        `母层：按当前所选账户的累计净盈亏合计计提，当前报酬率 ${pct(ctx.motherRate)}。已计提盈不会从母层基数里扣掉。页面默认只计入 rx 账户，也可以改成 rc 账户。`,
        `子层：只对「调整后盈亏 > 0」的账户计提，当前报酬率 ${pct(ctx.childRate)}。亏损账户不计提、也不冲减其他账户。`,
        "净业绩报酬 = 母层 − 子层。",
      ],
    },
  ]
}

export function ratesHelpBlocks(ctx: CarryHelpContext): CarryCalcHelpBlock[] {
  return [
    {
      title: "报酬率",
      paragraphs: [
        `母层报酬率当前为 ${pct(ctx.motherRate)}，子层报酬率当前为 ${pct(ctx.childRate)}。修改后，本页所有待付、汇总和盈亏比阈值会立刻按新比例重算。`,
        "点「保存」后写入系统设置，下次打开仍用保存值。未保存前只影响当前页面显示。",
      ],
    },
    {
      title: "默认值",
      formula: "母层默认 35%\n子层默认 20%",
    },
  ]
}

export function childPaymentsHelpBlocks(ctx: CarryHelpContext): CarryCalcHelpBlock[] {
  return [
    {
      title: "这些记录从哪来",
      paragraphs: [
        "手工维护的子层历史提盈台账。只列出提盈日不晚于所选交易日的记录。",
      ],
    },
    {
      title: "哪些字段参与计算",
      bullets: [
        "提盈部分：从该账户累计净盈亏中扣除，得到调整后盈亏。同一账户多笔提盈会加总。",
        "实付carry：计入报酬汇总里的子层已付，不改变待付子层报酬。",
        "起始日、提盈日、运作天数、当日结存、总盈亏：台账展示用，不进入待付公式。",
      ],
      formula: `当前已计提盈合计 = ${fmt(ctx.totalProfitPortion)}\n当前子层已付合计 = ${fmt(ctx.childPaid)}`,
    },
  ]
}

export function fundFlowHelpBlocks(ctx: CarryHelpContext): CarryCalcHelpBlock[] {
  return [
    {
      title: "这张表核对什么",
      paragraphs: [
        "从出入金明细自动找出真实提盈转出，用来核对上方手工台账的「提盈部分」是否一致。差额绝对值小于 1 视为匹配。",
      ],
    },
    {
      title: "各列怎么来",
      bullets: [
        "提盈日：该笔转出的交易日期。",
        "起始日：该账户在核算单中的最早交易日。",
        "运作天数：提盈日 − 起始日的日历天数。",
        "当日结存：提盈日当天或之前最近一份核算单的客户权益。",
        "总盈亏：截至提盈日的累计净盈亏（累计期货盈亏 − 累计手续费 + 累计期权盈亏）。",
        "提盈部分：该笔转出金额。",
        `实付carry：提盈部分 × 子层报酬率 ${pct(ctx.childRate)}。`,
      ],
    },
    {
      title: "哪些转出会被排除",
      bullets: [
        "说明正好是「【出入金】」的转出，视为结构性出入金。",
        "同一账户同一天存在金额完全相同的转入时，该笔转出视为规模对倒，不计入提盈。",
        "金额不超过 1,000 的转出不列入本表。",
      ],
    },
  ]
}

export function accountTableHelpBlocks(ctx: CarryHelpContext): CarryCalcHelpBlock[] {
  return [
    {
      title: "数据范围",
      paragraphs: [
        `${asOf(ctx)}，每个账户汇总该日及之前的 MOM 每日核算单。当前共 ${ctx.accountCount} 个账户。`,
      ],
    },
    {
      title: "各列公式",
      bullets: [
        "最新客户权益：该账户在所选日期及之前最近一份核算单的客户权益。",
        "累计期货盈亏：当日盈亏逐日加总。",
        "累计手续费：当日手续费逐日加总。",
        "累计期权盈亏：权利金收入合计 − 权利金支出合计。",
        "累计净盈亏 = 累计期货盈亏 − 累计手续费 + 累计期权盈亏。",
        "累计存入 / 累计取出：优先用出入金明细。同一天既有转入又有转出时，按逐笔拆开，避免被「当日存取合计」轧差。说明为「【出入金】」的转出会冲减当日转入；同日同金额的标注转出视为规模对倒。没有出入金明细时，回退为当日存取合计的正数合计、负数合计。",
        "已计提盈：该账户在子层历史已付记录中的提盈部分合计，表中以负数显示。",
        "调整后盈亏 = 累计净盈亏 − 已计提盈。",
        "计入子层：调整后盈亏大于 0 时打勾，该账户的调整后盈亏进入子层待付基数。",
      ],
      formula:
        "累计净盈亏 = 累计期货盈亏 − 累计手续费 + 累计期权盈亏\n调整后盈亏 = 累计净盈亏 − 已计提盈",
    },
    {
      title: "合计行",
      paragraphs: [
        `合计是各账户对应列的加总。当前累计净盈亏合计 ${fmt(ctx.totalCumNetPnl)}，已计提盈合计 ${fmt(ctx.totalProfitPortion)}，调整后盈亏合计 ${fmt(ctx.totalAdjustedPnl)}。计入子层一栏显示调整后盈利账户个数，当前 ${ctx.positiveAccountCount} 个。`,
      ],
    },
  ]
}

export function pnlStatsHelpBlocks(ctx: CarryHelpContext): CarryCalcHelpBlock[] {
  const rawNet = ctx.rawProfit + ctx.rawLoss
  return [
    {
      title: "调整前",
      paragraphs: [
        "按各账户「累计净盈亏」分组，尚未扣除已计提盈。",
      ],
      bullets: [
        `总盈利：累计净盈亏 > 0 的账户加总，当前 ${fmt(ctx.rawProfit)}。`,
        `总亏损：累计净盈亏 < 0 的账户加总，当前 ${fmt(ctx.rawLoss)}。`,
        `净盈亏 = 总盈利 + 总亏损，当前 ${fmt(rawNet)}。这也等于当前所选账户累计净盈亏合计。`,
      ],
      formula: "调整前净盈亏 = 调整前总盈利 + 调整前总亏损",
    },
    {
      title: "调整后",
      paragraphs: [
        "按各账户「调整后盈亏 = 累计净盈亏 − 已计提盈」重新分组。",
      ],
      bullets: [
        `总盈利：调整后盈亏 > 0 的账户加总，当前 ${fmt(ctx.totalProfit)}。子层待付就用这个数。`,
        `总亏损：调整后盈亏 < 0 的账户加总，当前 ${fmt(ctx.totalLoss)}。`,
        `净盈亏 = 当前所选账户调整后盈亏加总，当前 ${fmt(ctx.totalAdjustedPnl)}。`,
      ],
      formula: "调整后盈亏 = 累计净盈亏 − 已计提盈",
    },
    {
      title: "盈亏比与平衡阈值",
      paragraphs: [
        "盈亏比只用调整后数字。没有亏损账户时显示 —。",
        `平衡阈值假设：母层按调整后净盈亏计提，且子层只对调整后盈利计提。当两边报酬相等时，盈亏比等于母层报酬率 ÷（母层报酬率 − 子层报酬率）。当前 ${pct(ctx.motherRate)} ÷ ${pct(ctx.motherRate - ctx.childRate)} = ${ctx.profitLossThreshold !== null ? ctx.profitLossThreshold.toFixed(2) : "—"}。`,
        "页面上的母层待付实际按调整前累计净盈亏合计计提，所以这个阈值是参考线，用来看调整后盈亏结构是否足以覆盖子层分成。",
      ],
      formula:
        `盈亏比 = |调整后总盈利 ÷ 调整后总亏损|\n当前 = |${fmt(ctx.totalProfit)} ÷ ${fmt(ctx.totalLoss)}| = ${ctx.profitLossRatio !== null ? ctx.profitLossRatio.toFixed(2) : "—"}\n平衡阈值 = ${pct(ctx.motherRate)} ÷ (${pct(ctx.motherRate)} − ${pct(ctx.childRate)}) = ${ctx.profitLossThreshold !== null ? ctx.profitLossThreshold.toFixed(2) : "—"}`,
    },
  ]
}

export function pendingHelpBlocks(ctx: CarryHelpContext): CarryCalcHelpBlock[] {
  const impliedMotherProfit = ctx.motherRate !== 0 ? ctx.totalMotherPaid / ctx.motherRate : null
  const remainingMotherBase = impliedMotherProfit === null ? null : ctx.totalCumNetPnl - impliedMotherProfit
  return [
    {
      title: "母层业绩报酬（待付）",
      paragraphs: [
        "先把已付母层业报还原成对应的已计提利润，再对剩余累计净盈亏按母层报酬率计提。已计提盈不从母层基数中扣除。",
      ],
      formula:
        `母层待付 = (累计净盈亏 − 母层已付 ÷ 母层报酬率) × 母层报酬率\n= (${fmt(ctx.totalCumNetPnl)} − ${fmt(ctx.totalMotherPaid)} ÷ ${pct(ctx.motherRate)}) × ${pct(ctx.motherRate)}\n= (${fmt(ctx.totalCumNetPnl)} − ${fmt(impliedMotherProfit)}) × ${pct(ctx.motherRate)}\n= ${fmt(remainingMotherBase)} × ${pct(ctx.motherRate)}\n= ${fmt(ctx.motherPending)}\n等价写法：累计净盈亏 × 母层报酬率 − 母层已付`,
    },
    {
      title: "子层业绩报酬（待付）",
      paragraphs: [
        `只加总调整后盈亏大于 0 的账户，亏损账户不计入。当前 ${ctx.positiveAccountCount} 个盈利账户，调整后总盈利 ${fmt(ctx.totalPositiveAdjustedPnl)}。`,
      ],
      formula:
        `子层待付 = 盈利账户调整后总盈利 × 子层报酬率\n= ${fmt(ctx.totalPositiveAdjustedPnl)} × ${pct(ctx.childRate)}\n= ${fmt(ctx.childCarry)}`,
    },
    {
      title: "净业绩报酬（待付）",
      formula:
        `净待付 = 母层待付 − 子层待付\n= ${fmt(ctx.motherPending)} − ${fmt(ctx.childCarry)}\n= ${fmt(ctx.motherPending - ctx.childCarry)}`,
    },
  ]
}

export function summaryHelpBlocks(ctx: CarryHelpContext): CarryCalcHelpBlock[] {
  const motherTotal = ctx.totalMotherPaid + ctx.motherPending
  const childTotal = ctx.childPaid + ctx.childCarry
  return [
    {
      title: "已付",
      bullets: [
        `母层已付：母层历史已付记录中，申请确认日不晚于所选交易日的「已提业报」合计；确认日为空的记录也计入。当前 ${fmt(ctx.totalMotherPaid)}。`,
        `子层已付：子层历史已付记录中「实付carry」合计。当前 ${fmt(ctx.childPaid)}。`,
        `净业报已付 = 母层已付 − 子层已付 = ${fmt(ctx.totalMotherPaid - ctx.childPaid)}。`,
      ],
    },
    {
      title: "待付",
      bullets: [
        `母层待付与「待付计算结果」相同，当前 ${fmt(ctx.motherPending)}。`,
        `子层待付与「待付计算结果」相同，当前 ${fmt(ctx.childCarry)}。`,
        `净业报待付 = 母层待付 − 子层待付 = ${fmt(ctx.motherPending - ctx.childCarry)}。`,
      ],
    },
    {
      title: "总计",
      paragraphs: [
        "总计 = 已付 + 待付。它表示按当前累计盈亏应付的全部业绩报酬，其中一部分已经支付。",
      ],
      formula:
        `母层总计 = ${fmt(ctx.totalMotherPaid)} + ${fmt(ctx.motherPending)} = ${fmt(motherTotal)}\n子层总计 = ${fmt(ctx.childPaid)} + ${fmt(ctx.childCarry)} = ${fmt(childTotal)}\n净业报总计 = ${fmt(motherTotal)} − ${fmt(childTotal)} = ${fmt(motherTotal - childTotal)}`,
    },
  ]
}

export function motherPaymentsHelpBlocks(ctx: CarryHelpContext): CarryCalcHelpBlock[] {
  return [
    {
      title: "这些记录从哪来",
      paragraphs: [
        "手工维护的母层已提业绩报酬台账。只列出申请确认日不晚于所选交易日的记录。",
      ],
    },
    {
      title: "合计怎么用",
      paragraphs: [
        "表底合计是当前列出记录的「已提业报」加总。待付计算使用的母层已付，还会把确认日为空的记录算进去，因此个别情况下可能与表底合计不完全相同。",
        `当前待付计算采用的母层已付为 ${fmt(ctx.totalMotherPaid)}。客户名称、客户类别、认购/赎回、备注只作台账展示。`,
      ],
    },
  ]
}
