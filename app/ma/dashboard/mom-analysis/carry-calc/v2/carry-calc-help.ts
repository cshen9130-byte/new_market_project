import type { CarryCalcHelpBlock } from "./CarryCalcHelpButton"

function pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`
}

export function dailyPnlHelpBlocks(childRate: number): CarryCalcHelpBlock[] {
  return [
    {
      title: "每一行怎么来",
      paragraphs: [
        "按开始日期到结束日期筛选交易日，表中按日期从新到旧列出。年份、季度按钮会改这两个日期；也可以直接改日期。页面默认只汇总 rx 账户，也可以改成 rc 账户。每一行都按该日当天及之前的核算单，汇总所选账户的累计净盈亏，不从开始日期重新起算。",
        "累计盈、累计亏按调整前口径计算，不扣已计提盈。",
        "右侧折线按所选日期从早到晚画出每日成本占比，与表中同一列数字一致。红色虚线是当前母层报酬率，默认 35%。",
        "紫点标出母层分红日 2026-05-07，并写出该日成本占比。表中该日也会标出母层分红日。该日不在所选日期范围内时不显示。",
      ],
    },
    {
      title: "各列公式",
      bullets: [
        "累计盈：该日累计净盈亏大于 0 的账户加总。",
        "累计亏：该日累计净盈亏小于 0 的账户加总，表中以负数显示。",
        "盈亏比 = |累计盈 ÷ 累计亏|。当天没有亏损账户时显示 —。",
        `成本占比 = 累计盈 × 子层报酬率 ÷（累计盈 − |累计亏|）。分母就是该日调整前净盈亏。净盈亏不大于 0 时显示 —。当前子层报酬率 ${pct(childRate)}。`,
      ],
      formula:
        "累计净盈亏 = 累计期货盈亏 − 累计手续费 + 累计期权盈亏\n盈亏比 = |累计盈 ÷ 累计亏|\n成本占比 = 累计盈 × 子层报酬率 ÷ (累计盈 − |累计亏|)\n例如累计盈 = 50、累计亏 = 10、子层报酬率 = 20% 时，成本占比 = 50 × 20% ÷ (50 − 10) = 25%",
    },
  ]
}

export function motherMinusChildHelpBlocks(
  motherRate: number,
  childRate: number,
): CarryCalcHelpBlock[] {
  const threshold = motherRate > childRate ? motherRate / (motherRate - childRate) : null
  return [
    {
      title: "这张图怎么读",
      paragraphs: [
        `按当前母层报酬率 ${pct(motherRate)}、子层报酬率 ${pct(childRate)}，画出不同盈亏比下，（母层−子层）占净盈亏的百分比。`,
        "盈亏比变化时，累计盈 = 盈亏比 × |累计亏|，净盈亏 = 累计盈 − |累计亏|。母层按净盈亏计提，子层只对累计盈计提。",
        threshold !== null
          ? `母层−子层等于 0 时，盈亏比 = 母层报酬率 ÷（母层报酬率 − 子层报酬率）= ${pct(motherRate)} ÷ ${pct(motherRate - childRate)} = ${threshold.toFixed(2)}。盈亏比继续升高时，该比例趋近 ${pct(motherRate - childRate)}。`
          : "母层报酬率不高于子层报酬率时，没有盈亏平衡点。",
        "红点是当前筛选结束日的调整前盈亏比。紫点是母层分红日 2026-05-07 的调整前盈亏比，并写出该日盈亏比和母层−子层占比。",
      ],
    },
    {
      title: "公式",
      formula:
        "盈亏比 = 累计盈 ÷ |累计亏|\n母层 / 净盈亏 = 母层报酬率\n子层 / 净盈亏 = 子层报酬率 × 盈亏比 ÷ (盈亏比 − 1)\n母层−子层 / 净盈亏 = 母层报酬率 − 子层报酬率 × 盈亏比 ÷ (盈亏比 − 1)",
    },
  ]
}

export function ratioHistoryHelpBlocks(motherRate: number, childRate: number): CarryCalcHelpBlock[] {
  const threshold = motherRate > childRate ? motherRate / (motherRate - childRate) : null
  return [
    {
      title: "这张图怎么读",
      paragraphs: [
        "按每日盈亏里的开始日期到结束日期，从早到晚画出每日调整前盈亏比，与表中盈亏比列一致。",
        "纵轴按大多数交易日的范围显示。少数盈亏比特别高的日期，折线会贴在图顶，悬停仍显示实际数值。",
        "紫点标出母层分红日 2026-05-07，并写出该日盈亏比。该日不在所选日期范围内时不显示。",
        threshold !== null
          ? `橙色虚线是母层与子层持平的盈亏比 ${threshold.toFixed(2)}。线在虚线上方时，母层−子层占净盈亏为正。`
          : "母层报酬率不高于子层报酬率时，没有盈亏平衡线。",
      ],
    },
    {
      title: "公式",
      formula: "盈亏比 = |累计盈 ÷ 累计亏|",
    },
  ]
}

export function dailyCarryHelpBlocks(
  motherRate: number,
  childRate: number,
  frequency: "daily" | "weekly" | "monthly" | "quarterly" = "daily",
): CarryCalcHelpBlock[] {
  return [
    {
      title: "这张图怎么读",
      paragraphs: [
        frequency === "daily"
          ? "默认按每日结算。每个交易日记录已经支付过的利润，只对新增利润计提。利润回撤的那天报酬记 0，已经支付的报酬不退回。纵轴是累计母层报酬减累计子层报酬，这条差额可以回撤。"
          : `当前按${frequencyName(frequency)}结算。已结束周期按该周期最后一个交易日的累计结果结算。周期内先亏后赚，按结算日结果计算。只对超过已支付高点的新增利润计提，回撤不退回。还没结束的周期按截至最新交易日的累计结果暂计。纵轴是累计母层报酬减累计子层报酬，这条差额可以回撤。`,
        "母层和子层的累计报酬线在新增利润时上升，在没有新增利润时走平。结算频率改变结算日，所以各频率的期末累计报酬可以不同。",
        "筛选日期只决定图上显示哪一段，累计值不从开始日期重新起算。",
        "紫点标出母层分红日 2026-05-07，并写出该日累计母层−子层。该日不在所选日期范围内时不显示。",
        "点「显示产品净值」后，右侧纵轴画出同一日期的产品净值，用来和累计报酬对照。再点一次可隐藏。",
      ],
    },
    {
      title: "公式",
      bullets: [
        `母层当日报酬 = max(0, 当日累计净盈亏 − 已支付净盈亏高点) × 母层报酬率。当前母层报酬率 ${pct(motherRate)}。`,
        `子层当日报酬 = 各盈利账户 max(0, 当日累计净盈亏 − 该账户已支付盈利高点) 之和 × 子层报酬率。当前子层报酬率 ${pct(childRate)}。`,
        "累计母层报酬、累计子层报酬分别等于从第一天到该日的当日报酬之和。已支付利润不重复计提。",
        "累计母层−子层 = 累计母层报酬 − 累计子层报酬。",
      ],
      formula:
        "净盈亏 = 累计盈 + 累计亏\n母层当日报酬 = max(0, 累计净盈亏 − 已支付净盈亏高点) × 母层报酬率\n子层当日报酬 = 各账户新增盈利 × 子层报酬率\n累计母层−子层 = 累计母层报酬 − 累计子层报酬",
    },
  ]
}

function frequencyName(frequency: "weekly" | "monthly" | "quarterly"): string {
  if (frequency === "weekly") return "每周"
  if (frequency === "monthly") return "每月"
  return "每季"
}

export function motherChildCarryHelpBlocks(
  motherRate: number,
  childRate: number,
  frequency: "daily" | "weekly" | "monthly" | "quarterly" = "daily",
): CarryCalcHelpBlock[] {
  return [
    {
      title: "这张图怎么读",
      paragraphs: [
        frequency === "daily"
          ? "按每日结算画出累计母层报酬和累计子层报酬。两条线只升或走平。左边累计母层−子层，就是这两条线的差额，可以回撤。"
          : `按${frequencyName(frequency)}结算画出累计母层报酬和累计子层报酬。已结束周期只在结算日对新增利润计提，其余交易日走平。最新交易日按未结束周期的累计结果暂计。左边累计母层−子层就是这两条线的差额，可以回撤。`,
        "累计子层报酬高于累计母层报酬时，左边的累计母层−子层为负。已经支付的报酬不因后来回撤而退回。",
        "紫点标出母层分红日 2026-05-07，并写出该日母层报酬和子层报酬。该日不在所选日期范围内时不显示。",
      ],
    },
    {
      title: "公式",
      bullets: [
        `累计母层报酬按已支付净盈亏高点计提，新增部分 × 母层报酬率。当前母层报酬率 ${pct(motherRate)}。`,
        `累计子层报酬按各账户已支付盈利高点计提，新增部分 × 子层报酬率。当前子层报酬率 ${pct(childRate)}。`,
      ],
      formula: "母层当日报酬 = max(0, 累计净盈亏 − 已支付净盈亏高点) × 母层报酬率\n子层当日报酬 = 各账户新增盈利 × 子层报酬率\n累计报酬 = 当日报酬之和",
    },
  ]
}

export function ratesHelpBlocks(motherRate: number, childRate: number): CarryCalcHelpBlock[] {
  return [
    {
      title: "报酬率",
      paragraphs: [
        `母层报酬率当前为 ${pct(motherRate)}，子层报酬率当前为 ${pct(childRate)}。修改后，成本占比、母层−子层曲线，以及累计母层报酬、累计子层报酬会立刻按新比例重算。`,
        "点「保存」后写入系统设置，下次打开仍用保存值。未保存前只影响当前页面显示。",
      ],
    },
    {
      title: "默认值",
      formula: "母层默认 35%\n子层默认 20%",
    },
  ]
}

export function payoffGuideHelpBlocks(): CarryCalcHelpBlock[] {
  return [
    {
      title: "这组图看什么",
      paragraphs: [
        "上面的结算频率图是情景：假设母层和子层都按同一频率结算。实际支付可以分开选日期，子层还可以按账户选择。已经支付的子层报酬不退回。",
        "这组图用实际支付记录对照每日高点情景，用来判断现在该不该付某个子账户，以及母层是否已经回到可支付的高点。",
        "筛选结束日期会截到该日。累计值仍从最早交易日起算。",
      ],
    },
  ]
}

export function actualVsScenarioHelpBlocks(motherRate: number, childRate: number): CarryCalcHelpBlock[] {
  return [
    {
      title: "这张图怎么读",
      paragraphs: [
        "实线是每日高点情景下的累计母层报酬和累计子层报酬。虚线是账上已经支付的累计报酬。",
        "情景线高于已付线的部分，是按当前高点规则尚未支付的报酬。子层已付后，即使该账户后来亏损，虚线也不下降。",
        "母层已付来自母层支付记录。rx 账户才有这些记录。rc 账户只画子层。",
      ],
    },
    {
      title: "公式",
      bullets: [
        `情景母层按累计净盈亏高点计提，当前母层报酬率 ${pct(motherRate)}。`,
        `情景子层按各账户累计盈利高点计提，当前子层报酬率 ${pct(childRate)}。`,
        "已付母层、已付子层按支付记录的支付金额累加。支付日不是交易日时，计入其后第一个交易日。",
      ],
    },
  ]
}

export function motherTimingHelpBlocks(motherRate: number): CarryCalcHelpBlock[] {
  return [
    {
      title: "这张图怎么读",
      paragraphs: [
        "蓝线是所选账户的累计净盈亏。灰线是到该日为止的净盈亏高点。母层报酬只在净盈亏创新高时增加。",
        "净盈亏低于高点时，母层情景报酬走平。这时支付母层，锁住的是较低的净盈亏，后面若再创新高，只能再付新增部分。",
        "橙点是母层支付记录的确认日。紫点是母层分红日 2026-05-07。",
      ],
    },
    {
      title: "公式",
      formula: `净盈亏 = 累计盈 + 累计亏\n母层新增报酬 = max(0, 累计净盈亏 − 已达到的净盈亏高点) × ${pct(motherRate)}`,
    },
  ]
}

export function navSpreadHelpBlocks(): CarryCalcHelpBlock[] {
  return [
    {
      title: "这张图怎么读",
      paragraphs: [
        "蓝线是每日高点情景下的累计母层−子层。橙线是同一天的产品净值。",
        "产品净值跟随净盈亏。净盈亏从低点回升时，净值可以回升。",
        "累计母层−子层还要看子层。盈利账户继续创新高时，子层报酬继续增加。若净盈亏仍低于此前高点，母层报酬不加，差额会继续下降。",
      ],
    },
    {
      title: "公式",
      formula: "累计母层−子层 = 情景累计母层报酬 − 情景累计子层报酬",
    },
  ]
}

export function childGivebackHelpBlocks(): CarryCalcHelpBlock[] {
  return [
    {
      title: "这张图怎么读",
      paragraphs: [
        "只列出已经支付过子层报酬的账户。横轴是已支付利润里，当前累计盈亏已经覆盖不住的部分所对应的子层报酬。",
        "已付子层报酬不退回。账户从盈利回到已计提盈之下，或转为亏损时，这部分就是已经付出、但当前利润不再支撑的报酬。",
        "回吐为 0 表示当前累计盈亏仍不低于已计提盈合计。",
      ],
    },
    {
      title: "公式",
      formula: "未覆盖利润 = max(0, 已计提盈合计 − max(当前累计盈亏, 0))\n回吐子层报酬 = 未覆盖利润 × 该账户已付子层报酬 ÷ 已计提盈合计",
    },
  ]
}

export function childWindowHelpBlocks(childRate: number): CarryCalcHelpBlock[] {
  return [
    {
      title: "这张图怎么读",
      paragraphs: [
        "每个点是一个当前仍有待付子层报酬的账户。横轴是当前累计盈亏相对该账户高点的回撤。纵轴是待付子层报酬。",
        "越靠左，账户越接近自己的高点。越靠右，利润已经离开高点，这时支付后更容易遇到回撤。",
        "绿色为距高点不超过 10%，橙色不超过 25%，红色超过 25%。",
      ],
    },
    {
      title: "公式",
      formula: `待付盈利 = max(0, 当前累计盈亏 − 已计提盈合计)\n待付子层报酬 = 待付盈利 × ${pct(childRate)}\n距高点回撤 = max(0, 高点 − 当前累计盈亏) ÷ 高点`,
    },
  ]
}

export function accountPayPlanHelpBlocks(): CarryCalcHelpBlock[] {
  return [
    {
      title: "这张表怎么读",
      paragraphs: [
        "列出已付过子层报酬，或当前待付子层报酬大于 0 的账户。",
        "建议按当前数字给出：已付利润未被当前盈亏覆盖时暂缓；待付且距高点不超过 10% 时可考虑支付；其余待付账户先观察。",
        "已计提盈按该账户支付记录的利润部分加总。同一账户短时间内两笔相同记录会加总两次。",
      ],
    },
  ]
}
