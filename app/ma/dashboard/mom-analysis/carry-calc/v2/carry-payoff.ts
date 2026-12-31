export interface ChildPayment {
  account: string
  carryDate: string
  profitPortion: number
  paidChildCarry: number
}

export interface MotherPayment {
  confirmDate: string | null
  paidCarry: number
}

export interface AccountDayInput {
  date: string
  account: string
  dayNet: number
}

export interface DailyNetInput {
  date: string
  profit: number
  loss: number
}

export interface PayoffDayRow {
  date: string
  net: number
  netHigh: number
  scenarioMother: number
  scenarioChild: number
  scenarioSpread: number
  paidChild: number
  paidMother: number
  nav: number | null
}

export type AccountAdvice = "hold-giveback" | "pay" | "watch" | "none"

export interface AccountPayoffRow {
  account: string
  pnl: number
  peak: number
  peakDate: string
  drawdown: number
  paidProfit: number
  paidCarry: number
  givebackCarry: number
  unpaidCarry: number
  minAfterPay: number | null
  lastPayDate: string | null
  advice: AccountAdvice
}

export interface PayoffModel {
  days: PayoffDayRow[]
  accounts: AccountPayoffRow[]
  paidChildTotal: number
  paidMotherTotal: number
  undatedMotherPaid: number
  givebackCarryTotal: number
  unpaidCarryTotal: number
  unpaidNearPeak: number
  unpaidFarFromPeak: number
  netPeakDate: string
  netPeak: number
  netTroughDate: string
  netTrough: number
  latestDate: string
  latestNet: number
  latestSpread: number
  motherPaymentsByDate: Map<string, number>
  motherPaidByTradeDate: Map<string, number>
  childPaymentsByDate: Map<string, number>
}

const NEAR_PEAK = 0.10

function mapToTradingDate(date: string, tradingDates: string[]): string | null {
  if (tradingDates.length === 0) return null
  if (date <= tradingDates[0]) return tradingDates[0]
  for (const tradingDate of tradingDates) {
    if (tradingDate >= date) return tradingDate
  }
  return tradingDates[tradingDates.length - 1]
}

export function buildPayoffModel(input: {
  dailyRows: DailyNetInput[]
  accountDays: AccountDayInput[]
  childPayments: ChildPayment[]
  motherPayments: MotherPayment[]
  navByDate: Map<string, number>
  motherRate: number
  childRate: number
  includeMotherPayments: boolean
  endDate?: string
}): PayoffModel {
  const endDate = input.endDate || ""
  const byDate = new Map<string, AccountDayInput[]>()
  for (const row of input.accountDays) {
    if (endDate && row.date > endDate) continue
    const list = byDate.get(row.date) ?? []
    list.push(row)
    byDate.set(row.date, list)
  }
  const tradingDates = (byDate.size > 0
    ? Array.from(byDate.keys())
    : input.dailyRows.map((row) => row.date).filter((date) => !endDate || date <= endDate)
  ).sort()

  const childByTradeDate = new Map<string, number>()
  const childPaymentsByDate = new Map<string, number>()
  for (const payment of input.childPayments) {
    if (endDate && payment.carryDate > endDate) continue
    const tradeDate = mapToTradingDate(payment.carryDate, tradingDates)
    if (!tradeDate) continue
    childByTradeDate.set(tradeDate, (childByTradeDate.get(tradeDate) ?? 0) + payment.paidChildCarry)
    childPaymentsByDate.set(payment.carryDate, (childPaymentsByDate.get(payment.carryDate) ?? 0) + payment.paidChildCarry)
  }

  const motherByTradeDate = new Map<string, number>()
  const motherPaymentsByDate = new Map<string, number>()
  let undatedMotherPaid = 0
  if (input.includeMotherPayments) {
    for (const payment of input.motherPayments) {
      if (!payment.confirmDate) {
        undatedMotherPaid += payment.paidCarry
        continue
      }
      if (endDate && payment.confirmDate > endDate) continue
      const tradeDate = mapToTradingDate(payment.confirmDate, tradingDates)
      if (!tradeDate) continue
      motherByTradeDate.set(tradeDate, (motherByTradeDate.get(tradeDate) ?? 0) + payment.paidCarry)
      motherPaymentsByDate.set(payment.confirmDate, (motherPaymentsByDate.get(payment.confirmDate) ?? 0) + payment.paidCarry)
    }
  }

  const lifetime = new Map<string, number>()
  const peak = new Map<string, number>()
  const peakDate = new Map<string, string>()
  const childHigh = new Map<string, number>()
  let net = 0
  let motherHigh = 0
  let scenarioMother = 0
  let scenarioChild = 0
  let paidChild = 0
  let paidMother = 0
  let netPeak = Number.NEGATIVE_INFINITY
  let netPeakDate = ""
  let netTrough = Number.POSITIVE_INFINITY
  let netTroughDate = ""
  const days: PayoffDayRow[] = []
  const pnlPath = new Map<string, Array<{ date: string; pnl: number }>>()

  for (const date of tradingDates) {
    for (const row of byDate.get(date) ?? []) {
      net += row.dayNet
      const next = (lifetime.get(row.account) ?? 0) + row.dayNet
      lifetime.set(row.account, next)
      if (!peak.has(row.account) || next > (peak.get(row.account) ?? 0)) {
        peak.set(row.account, next)
        peakDate.set(row.account, date)
      }
      const path = pnlPath.get(row.account) ?? []
      path.push({ date, pnl: next })
      pnlPath.set(row.account, path)
    }
    if (net > motherHigh) {
      scenarioMother += (net - motherHigh) * input.motherRate
      motherHigh = net
    }
    for (const [account, pnl] of lifetime) {
      const high = childHigh.get(account) ?? 0
      if (pnl > high) {
        scenarioChild += (pnl - high) * input.childRate
        childHigh.set(account, pnl)
      }
    }
    paidChild += childByTradeDate.get(date) ?? 0
    paidMother += motherByTradeDate.get(date) ?? 0
    if (net > netPeak) {
      netPeak = net
      netPeakDate = date
    }
    if (date >= "2026-05-07" && net < netTrough) {
      netTrough = net
      netTroughDate = date
    }
    days.push({
      date,
      net,
      netHigh: motherHigh,
      scenarioMother,
      scenarioChild,
      scenarioSpread: scenarioMother - scenarioChild,
      paidChild,
      paidMother,
      nav: input.navByDate.get(date) ?? null,
    })
  }

  const paidProfit = new Map<string, number>()
  const paidCarry = new Map<string, number>()
  const lastPayDate = new Map<string, string>()
  for (const payment of input.childPayments) {
    if (endDate && payment.carryDate > endDate) continue
    paidProfit.set(payment.account, (paidProfit.get(payment.account) ?? 0) + payment.profitPortion)
    paidCarry.set(payment.account, (paidCarry.get(payment.account) ?? 0) + payment.paidChildCarry)
    const prev = lastPayDate.get(payment.account)
    if (!prev || payment.carryDate > prev) lastPayDate.set(payment.account, payment.carryDate)
  }

  const accounts: AccountPayoffRow[] = []
  let givebackCarryTotal = 0
  let unpaidCarryTotal = 0
  let unpaidNearPeak = 0
  let unpaidFarFromPeak = 0
  const accountIds = new Set<string>([...lifetime.keys(), ...paidProfit.keys()])
  for (const account of accountIds) {
    const pnl = lifetime.get(account) ?? 0
    const accountPeak = peak.get(account) ?? Math.max(pnl, 0)
    const paid = paidProfit.get(account) ?? 0
    const carry = paidCarry.get(account) ?? 0
    const uncovered = Math.max(0, paid - Math.max(pnl, 0))
    const rate = paid > 0 ? carry / paid : input.childRate
    const givebackCarry = uncovered * rate
    const unpaidCarry = Math.max(0, pnl - paid) * input.childRate
    const drawdown = accountPeak > 0 ? Math.max(0, (accountPeak - pnl) / accountPeak) : 0
    const payDate = lastPayDate.get(account) ?? null
    let minAfterPay: number | null = null
    if (payDate) {
      for (const point of pnlPath.get(account) ?? []) {
        if (point.date < payDate) continue
        if (minAfterPay == null || point.pnl < minAfterPay) minAfterPay = point.pnl
      }
    }
    let advice: AccountAdvice = "none"
    if (givebackCarry > 1) advice = "hold-giveback"
    else if (unpaidCarry > 1 && pnl > 0 && drawdown <= NEAR_PEAK) advice = "pay"
    else if (unpaidCarry > 1) advice = "watch"
    givebackCarryTotal += givebackCarry
    unpaidCarryTotal += unpaidCarry
    if (unpaidCarry > 1) {
      if (drawdown <= NEAR_PEAK) unpaidNearPeak += unpaidCarry
      else unpaidFarFromPeak += unpaidCarry
    }
    accounts.push({
      account,
      pnl,
      peak: accountPeak,
      peakDate: peakDate.get(account) ?? "",
      drawdown,
      paidProfit: paid,
      paidCarry: carry,
      givebackCarry,
      unpaidCarry,
      minAfterPay,
      lastPayDate: payDate,
      advice,
    })
  }
  accounts.sort((a, b) => b.givebackCarry - a.givebackCarry || b.unpaidCarry - a.unpaidCarry || a.account.localeCompare(b.account))

  const latest = days[days.length - 1]
  return {
    days,
    accounts,
    paidChildTotal: paidChild,
    paidMotherTotal: paidMother + undatedMotherPaid,
    undatedMotherPaid,
    givebackCarryTotal,
    unpaidCarryTotal,
    unpaidNearPeak,
    unpaidFarFromPeak,
    netPeakDate,
    netPeak: Number.isFinite(netPeak) ? netPeak : 0,
    netTroughDate,
    netTrough: Number.isFinite(netTrough) ? netTrough : 0,
    latestDate: latest?.date ?? "",
    latestNet: latest?.net ?? 0,
    latestSpread: latest?.scenarioSpread ?? 0,
    motherPaymentsByDate,
    motherPaidByTradeDate: motherByTradeDate,
    childPaymentsByDate,
  }
}

export function adviceLabel(advice: AccountAdvice): string {
  if (advice === "hold-giveback") return "暂缓，已付利润未覆盖"
  if (advice === "pay") return "可考虑支付"
  if (advice === "watch") return "先观察"
  return "—"
}
