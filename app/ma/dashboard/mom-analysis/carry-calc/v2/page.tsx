"use client"

import Link from "next/link"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import dynamic from "next/dynamic"
import { ArrowLeft, Check } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { DEFAULT_MOM_BOOK, type MomBookId } from "@/lib/ma/mom-book"
import { CarryCalcHelpButton } from "./CarryCalcHelpButton"
import { CarryCalcVersionSwitch } from "../CarryCalcVersionSwitch"
import { CarryCalcAccountFilter, accountMatchesBook, readCarryCalcBook, writeCarryCalcBook } from "../CarryCalcAccountFilter"
import { accountPayPlanHelpBlocks, actualVsScenarioHelpBlocks, childGivebackHelpBlocks, childWindowHelpBlocks, dailyCarryHelpBlocks, dailyPnlHelpBlocks, motherChildCarryHelpBlocks, motherMinusChildHelpBlocks, motherTimingHelpBlocks, navSpreadHelpBlocks, payoffGuideHelpBlocks, ratesHelpBlocks, ratioHistoryHelpBlocks } from "./carry-calc-help"
import { adviceLabel, buildPayoffModel, type ChildPayment, type MotherPayment } from "./carry-payoff"

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false })
const MOTHER_DIVIDEND_DATE = "2026-05-07"
const MOTHER_DIVIDEND_COLOR = "#7c3aed"

type ChartInstance = {
  dispatchAction: (payload: Record<string, unknown>) => void
  getOption: () => { series?: Array<{ name?: string; data?: unknown[] }> }
  convertToPixel?: (finder: Record<string, number>, value: number[]) => number[]
}

function showSeriesTip(chart: ChartInstance | null, seriesName: string, dataIndex: number) {
  if (!chart || dataIndex < 0) return
  const seriesIndex = chart.getOption().series?.findIndex((series) => series.name === seriesName) ?? -1
  if (seriesIndex < 0) return
  chart.dispatchAction({ type: "showTip", seriesIndex, dataIndex })
}

function hideChartTip(chart: ChartInstance | null) {
  chart?.dispatchAction({ type: "hideTip" })
  chart?.dispatchAction({ type: "updateAxisPointer", currTrigger: "leave" })
}

interface DailyPnlRow {
  date: string
  profit: number
  loss: number
}

interface AccountDayRow {
  date: string
  account: string
  dayNet: number
}

interface DailyPnlData {
  ok: boolean
  rows?: DailyPnlRow[]
  accountDays?: AccountDayRow[]
  notYetRun?: boolean
  error?: string
}

type SettlementFrequency = "daily" | "weekly" | "monthly" | "quarterly"

const SETTLEMENT_FREQUENCIES: Array<{ id: SettlementFrequency; label: string }> = [
  { id: "daily", label: "每日" },
  { id: "weekly", label: "每周" },
  { id: "monthly", label: "每月" },
  { id: "quarterly", label: "每季" },
]

function settlementPeriodKey(date: string, frequency: Exclude<SettlementFrequency, "daily">): string {
  const [yearText, monthText, dayText] = date.split("-")
  const year = Number(yearText)
  const month = Number(monthText)
  if (frequency === "monthly") return `${yearText}-${monthText}`
  if (frequency === "quarterly") return `${yearText}-Q${Math.ceil(month / 3)}`
  const utc = new Date(Date.UTC(year, month - 1, Number(dayText)))
  const weekday = utc.getUTCDay() || 7
  utc.setUTCDate(utc.getUTCDate() + 4 - weekday)
  const weekYear = utc.getUTCFullYear()
  const yearStart = new Date(Date.UTC(weekYear, 0, 1))
  const week = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86400000) + 1) / 7)
  return `${weekYear}-W${String(week).padStart(2, "0")}`
}

function completedSettlementDates(dates: string[], frequency: SettlementFrequency) {
  if (frequency === "daily") return new Set(dates)
  const periodEnd = new Map<string, string>()
  for (const date of dates) periodEnd.set(settlementPeriodKey(date, frequency), date)
  const latestPeriod = dates.length > 0 ? settlementPeriodKey(dates[dates.length - 1], frequency) : ""
  const settled = new Set<string>()
  for (const [key, date] of periodEnd) {
    if (key !== latestPeriod) settled.add(date)
  }
  if (dates.length > 0) settled.add(dates[dates.length - 1])
  return settled
}

function buildFrequencyCarryRows(
  dailyRows: DailyPnlRow[],
  accountDays: AccountDayRow[],
  frequency: SettlementFrequency,
  motherRate: number,
  childRate: number,
) {
  const byDate = new Map<string, AccountDayRow[]>()
  for (const row of accountDays) {
    const list = byDate.get(row.date) ?? []
    list.push(row)
    byDate.set(row.date, list)
  }
  const dates = (byDate.size > 0 ? Array.from(byDate.keys()) : dailyRows.map((row) => row.date)).sort()
  const settleOn = completedSettlementDates(dates, frequency)
  const lifetime = new Map<string, number>()
  const childHigh = new Map<string, number>()
  let net = 0
  let motherHigh = 0
  let mother = 0
  let child = 0
  let prevSpread = 0
  const rows: Array<{ date: string; mother: number; child: number; daily: number; cumulative: number }> = []

  for (const date of dates) {
    for (const row of byDate.get(date) ?? []) {
      net += row.dayNet
      lifetime.set(row.account, (lifetime.get(row.account) ?? 0) + row.dayNet)
    }
    if (settleOn.has(date)) {
      if (net > motherHigh) {
        mother += (net - motherHigh) * motherRate
        motherHigh = net
      }
      for (const [account, pnl] of lifetime) {
        const high = childHigh.get(account) ?? 0
        if (pnl > high) {
          child += (pnl - high) * childRate
          childHigh.set(account, pnl)
        }
      }
    }
    const spread = mother - child
    const daily = spread - prevSpread
    prevSpread = spread
    rows.push({ date, mother, child, daily, cumulative: spread })
  }
  return rows
}

interface RatesData {
  ok: boolean
  motherRate?: number
  childRate?: number
  error?: string
}

interface ProductNavData {
  ok: boolean
  data?: Array<{ date: string; nav: number }>
  error?: string
}

interface ChildPaymentsData {
  ok: boolean
  payments?: ChildPayment[]
  error?: string
}

interface MotherPaymentsData {
  ok: boolean
  payments?: MotherPayment[]
  error?: string
}

type DateChartSource = "cost" | "ratio" | "carry" | "legs" | "paid" | "timing" | "navspread"

function fmt(n: number | null | undefined, decimals = 2): string {
  if (n === null || n === undefined || isNaN(n)) return "—"
  return new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(n)
}

function fmtMoney(n: number): string {
  return new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)
}

function pctInput(rate: number): string { return (rate * 100).toFixed(1) }
function parsePct(s: string): number | null {
  const v = parseFloat(s)
  if (isNaN(v) || v < 0 || v > 100) return null
  return v / 100
}

const SEASONS = [
  { id: 1, label: "一季度", start: "01-01", end: "03-31" },
  { id: 2, label: "二季度", start: "04-01", end: "06-30" },
  { id: 3, label: "三季度", start: "07-01", end: "09-30" },
  { id: 4, label: "四季度", start: "10-01", end: "12-31" },
] as const

function tradingBounds(rows: DailyPnlRow[], start: string, end: string): { start: string; end: string } | null {
  let first = ""
  let last = ""
  for (const row of rows) {
    if (row.date < start || row.date > end) continue
    if (!last || row.date > last) last = row.date
    if (!first || row.date < first) first = row.date
  }
  return first && last ? { start: first, end: last } : null
}

function periodBounds(
  rows: DailyPnlRow[],
  year: number | null,
  season: number | null,
): { start: string; end: string } | null {
  if (rows.length === 0) return null
  const earliest = rows.reduce((min, row) => (row.date < min ? row.date : min), rows[0].date)
  const latest = rows.reduce((max, row) => (row.date > max ? row.date : max), rows[0].date)
  if (year == null && season == null) return { start: earliest, end: latest }
  const seasonDef = season == null ? null : SEASONS.find((item) => item.id === season)
  if (season != null && !seasonDef) return null
  if (year != null) {
    const start = seasonDef ? `${year}-${seasonDef.start}` : `${year}-01-01`
    const end = seasonDef ? `${year}-${seasonDef.end}` : `${year}-12-31`
    return tradingBounds(rows, start, end)
  }
  if (!seasonDef) return { start: earliest, end: latest }
  const years = Array.from(new Set(rows.map((row) => Number(row.date.slice(0, 4))))).sort((a, b) => b - a)
  for (const candidate of years) {
    const bounds = tradingBounds(rows, `${candidate}-${seasonDef.start}`, `${candidate}-${seasonDef.end}`)
    if (bounds) return bounds
  }
  return null
}

function RateInput({
  label, value, onChange,
}: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground whitespace-nowrap">{label}</span>
      <Input
        type="number" min={0} max={100} step={0.1}
        className="h-7 w-20 text-sm"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="text-muted-foreground">%</span>
    </label>
  )
}

export default function CarryCalcPage() {
  const [accountBook, setAccountBook] = useState<MomBookId>(DEFAULT_MOM_BOOK)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notYetRun, setNotYetRun] = useState(false)
  const [dailyRows, setDailyRows] = useState<DailyPnlRow[]>([])
  const [accountDays, setAccountDays] = useState<AccountDayRow[]>([])
  const [settlementFrequency, setSettlementFrequency] = useState<SettlementFrequency>("daily")
  const [dailyError, setDailyError] = useState<string | null>(null)
  const [dailyStartDate, setDailyStartDate] = useState("")
  const [dailyEndDate, setDailyEndDate] = useState("")
  const [productNav, setProductNav] = useState<Array<{ date: string; nav: number }>>([])
  const [childPayments, setChildPayments] = useState<ChildPayment[]>([])
  const [motherPayments, setMotherPayments] = useState<MotherPayment[]>([])
  const [paymentsError, setPaymentsError] = useState<string | null>(null)
  const [showProductNav, setShowProductNav] = useState(false)
  const [navError, setNavError] = useState<string | null>(null)

  const [motherRateStr, setMotherRateStr] = useState("35.0")
  const [childRateStr, setChildRateStr] = useState("20.0")
  const [savingRates, setSavingRates] = useState(false)
  const [ratesSaved, setRatesSaved] = useState(false)
  const [ratesError, setRatesError] = useState<string | null>(null)
  const [activeDate, setActiveDate] = useState<string | null>(null)
  const tableScrollRef = useRef<HTMLDivElement | null>(null)
  const costChartRef = useRef<ChartInstance | null>(null)
  const motherChartRef = useRef<ChartInstance | null>(null)
  const ratioChartRef = useRef<ChartInstance | null>(null)
  const carryChartRef = useRef<ChartInstance | null>(null)
  const carryLegsChartRef = useRef<ChartInstance | null>(null)
  const paidChartRef = useRef<ChartInstance | null>(null)
  const timingChartRef = useRef<ChartInstance | null>(null)
  const navSpreadChartRef = useRef<ChartInstance | null>(null)
  const syncingPointerRef = useRef(false)
  const clearPointerTimerRef = useRef<number | null>(null)
  const syncDateRef = useRef<(date: string, source?: "mother" | DateChartSource) => void>(() => {})
  const syncRatioRef = useRef<(ratio: number) => void>(() => {})
  const clearPointersRef = useRef<() => void>(() => {})

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    setDailyError(null)
    setPaymentsError(null)
    try {
      const bookQuery = `book=${encodeURIComponent(accountBook)}`
      const [dailyRes, ratesRes, navRes, childPayRes, motherPayRes] = await Promise.all([
        fetch(`/ma/api/mom-analysis/carry-daily?${bookQuery}&accountDays=1`),
        fetch("/ma/api/mom-analysis/carry-rates"),
        fetch(`/ma/api/mom-analysis/product-nav?${bookQuery}`),
        fetch("/ma/api/mom-analysis/carry-payments"),
        fetch("/ma/api/mom-analysis/carry-mother-payments"),
      ])
      const dailyData = (await dailyRes.json()) as DailyPnlData
      const ratesData = (await ratesRes.json()) as RatesData
      const navData = (await navRes.json()) as ProductNavData
      const childPayData = (await childPayRes.json()) as ChildPaymentsData
      const motherPayData = (await motherPayRes.json()) as MotherPaymentsData
      if (childPayData.ok) setChildPayments(childPayData.payments ?? [])
      else {
        setChildPayments([])
        setPaymentsError(childPayData.error ?? "子层支付记录加载失败")
      }
      if (motherPayData.ok) setMotherPayments(motherPayData.payments ?? [])
      else {
        setMotherPayments([])
        setPaymentsError(motherPayData.error ?? "母层支付记录加载失败")
      }
      if (childPayData.ok && motherPayData.ok) setPaymentsError(null)
      if (navData.ok) {
        setProductNav(navData.data ?? [])
        setNavError(null)
      } else {
        setProductNav([])
        setNavError(navData.error ?? "产品净值加载失败")
      }
      if (!dailyData.ok) {
        setLoadError(dailyData.error ?? "每日盈亏加载失败")
        return
      }
      if (dailyData.notYetRun) {
        setNotYetRun(true)
        setDailyRows([])
        setAccountDays([])
        return
      }
      setNotYetRun(false)
      const rows = dailyData.rows ?? []
      setDailyRows(rows)
      setAccountDays(dailyData.accountDays ?? [])
      if (rows.length > 0) {
        setDailyStartDate(rows[rows.length - 1].date)
        setDailyEndDate(rows[0].date)
      } else {
        setDailyStartDate("")
        setDailyEndDate("")
      }
      if (ratesData.ok) {
        if (ratesData.motherRate != null) setMotherRateStr(pctInput(ratesData.motherRate))
        if (ratesData.childRate != null) setChildRateStr(pctInput(ratesData.childRate))
      } else {
        setRatesError(ratesData.error ?? "报酬率加载失败")
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "网络错误")
    } finally {
      setLoading(false)
    }
  }, [accountBook])
  useEffect(() => { load() }, [load])
  useEffect(() => { setAccountBook(readCarryCalcBook()) }, [])

  const chooseAccountBook = (book: MomBookId) => {
    setLoading(true)
    setAccountBook(book)
    writeCarryCalcBook(book)
  }

  const motherRate = useMemo(() => parsePct(motherRateStr) ?? 0.35, [motherRateStr])
  const childRate = useMemo(() => parsePct(childRateStr) ?? 0.20, [childRateStr])
  const dailyEarliest = dailyRows.length > 0 ? dailyRows[dailyRows.length - 1].date : ""
  const dailyLatest = dailyRows.length > 0 ? dailyRows[0].date : ""
  const filteredDailyRows = useMemo(() => {
    const start = dailyStartDate && dailyEndDate && dailyStartDate > dailyEndDate ? dailyEndDate : dailyStartDate
    const end = dailyStartDate && dailyEndDate && dailyStartDate > dailyEndDate ? dailyStartDate : dailyEndDate
    return dailyRows.filter((row) => (!start || row.date >= start) && (!end || row.date <= end))
  }, [dailyRows, dailyStartDate, dailyEndDate])
  const dividendRow = useMemo(
    () => (accountBook === "rx" ? dailyRows.find((row) => row.date === MOTHER_DIVIDEND_DATE) ?? null : null),
    [dailyRows, accountBook],
  )
  const dividendRatio = dividendRow && dividendRow.loss !== 0 ? Math.abs(dividendRow.profit / dividendRow.loss) : null
  const dividendCostShare = dividendRow && dividendRow.profit + dividendRow.loss > 0
    ? (dividendRow.profit * childRate) / (dividendRow.profit + dividendRow.loss) * 100
    : null
  const dividendInFilter = filteredDailyRows.some((row) => row.date === MOTHER_DIVIDEND_DATE)
  const dailyYears = useMemo(
    () => Array.from(new Set(dailyRows.map((row) => Number(row.date.slice(0, 4))))).sort((a, b) => a - b),
    [dailyRows],
  )
  const selectedPeriod = useMemo(() => {
    if (!dailyStartDate || !dailyEndDate) return { year: null as number | null, season: null as number | null }
    const full = periodBounds(dailyRows, null, null)
    if (full && full.start === dailyStartDate && full.end === dailyEndDate) return { year: null, season: null }
    for (const year of dailyYears) {
      for (const season of SEASONS) {
        const bounds = periodBounds(dailyRows, year, season.id)
        if (bounds && bounds.start === dailyStartDate && bounds.end === dailyEndDate) return { year, season: season.id }
      }
      const yearBounds = periodBounds(dailyRows, year, null)
      if (yearBounds && yearBounds.start === dailyStartDate && yearBounds.end === dailyEndDate) return { year, season: null }
    }
    return { year: null, season: null }
  }, [dailyRows, dailyYears, dailyStartDate, dailyEndDate])
  const applyPeriod = (year: number | null, season: number | null) => {
    const bounds = periodBounds(dailyRows, year, season)
    if (!bounds) return
    setDailyStartDate(bounds.start)
    setDailyEndDate(bounds.end)
  }
  const costShareChartOption = useMemo(() => {
    const chronological = [...filteredDailyRows].reverse()
    const data = chronological.map((row) => {
      const net = row.profit + row.loss
      return net > 0 ? Number(((row.profit * childRate) / net * 100).toFixed(2)) : null
    })
    const finite = data.filter((value): value is number => value != null).sort((a, b) => a - b)
    const p95 = finite.length > 0 ? finite[Math.floor((finite.length - 1) * 0.95)] : 50
    const motherPct = Number((motherRate * 100).toFixed(2))
    const yMax = Math.ceil(Math.max(p95 * 1.1, 50, motherPct) / 10) * 10
    return {
      animation: false,
      grid: { left: 48, right: 16, top: 24, bottom: 36 },
      tooltip: {
        trigger: "axis",
        formatter: (params: Array<{ axisValue: string; value: number | null }>) => {
          const point = params[0]
          const value = point?.value
          return `${point?.axisValue ?? ""}<br/>成本占比 ${value == null || Number.isNaN(value) ? "—" : `${Number(value).toFixed(2)}%`}`
        },
      },
      xAxis: {
        type: "category",
        data: chronological.map((row) => row.date),
        axisLabel: { fontSize: 10, hideOverlap: true },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: yMax,
        axisLabel: { formatter: "{value}%", fontSize: 10 },
        splitLine: { lineStyle: { type: "dashed" } },
      },
      series: [{
        name: "成本占比",
        type: "line",
        showSymbol: false,
        data,
        lineStyle: { width: 2, color: "#2563eb" },
        itemStyle: { color: "#2563eb" },
        markLine: {
          silent: true,
          symbol: "none",
          data: [{
            yAxis: motherPct,
            label: { formatter: `${motherPct % 1 === 0 ? motherPct.toFixed(0) : motherPct.toFixed(1)}%`, fontSize: 10, position: "insideEndTop" },
            lineStyle: { color: "#dc2626", type: "dashed" },
          }],
        },
        markPoint: dividendInFilter && dividendCostShare != null ? {
          silent: true,
          symbol: "circle",
          symbolSize: 10,
          itemStyle: { color: MOTHER_DIVIDEND_COLOR },
          label: {
            formatter: `母层分红日\n${dividendCostShare.toFixed(2)}%`,
            color: MOTHER_DIVIDEND_COLOR,
            fontSize: 10,
            position: "bottom",
          },
          data: [{ name: "母层分红日", coord: [MOTHER_DIVIDEND_DATE, Number(dividendCostShare.toFixed(2))] }],
        } : undefined,
      }],
    }
  }, [filteredDailyRows, childRate, motherRate, dividendInFilter, dividendCostShare])
  const ratioHistoryChartOption = useMemo(() => {
    const chronological = [...filteredDailyRows].reverse()
    const data = chronological.map((row) => {
      if (row.loss === 0) return null
      return Number(Math.abs(row.profit / row.loss).toFixed(2))
    })
    const finite = data.filter((value): value is number => value != null).sort((a, b) => a - b)
    const p95 = finite.length > 0 ? finite[Math.floor((finite.length - 1) * 0.95)] : 4
    const threshold = motherRate > childRate ? motherRate / (motherRate - childRate) : null
    const yMax = Math.ceil(Math.max(p95 * 1.1, threshold ?? 0, 2) * 2) / 2
    return {
      animation: false,
      legend: {
        bottom: 0,
        itemWidth: 18,
        itemHeight: 8,
        textStyle: { fontSize: 10 },
        data: ["盈亏比", ...(threshold !== null ? [`平衡 ${threshold.toFixed(2)}`] : [])],
      },
      grid: { left: 44, right: 16, top: 24, bottom: 56 },
      tooltip: {
        trigger: "axis",
        formatter: (params: Array<{ seriesName?: string; axisValue: string; value: number | null }>) => {
          const point = params.find((item) => item.seriesName === "盈亏比") ?? params[0]
          const value = point?.value
          return `${point?.axisValue ?? ""}<br/>盈亏比 ${value == null || Number.isNaN(value) ? "—" : Number(value).toFixed(2)}`
        },
      },
      xAxis: {
        type: "category",
        data: chronological.map((row) => row.date),
        axisLabel: { fontSize: 10, hideOverlap: true },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: yMax,
        axisLabel: { fontSize: 10 },
        splitLine: { lineStyle: { type: "dashed" } },
      },
      series: [
        {
          name: "盈亏比",
          type: "line",
          showSymbol: false,
          data,
          lineStyle: { width: 2, color: "#2563eb" },
          itemStyle: { color: "#2563eb" },
          markLine: threshold !== null ? {
            silent: true,
            symbol: "none",
            data: [{
              yAxis: Number(threshold.toFixed(4)),
              label: { formatter: `平衡 ${threshold.toFixed(2)}`, fontSize: 10, position: "insideEndTop" },
              lineStyle: { color: "#f59e0b", type: "dashed" },
            }],
          } : undefined,
          markPoint: dividendInFilter && dividendRatio != null ? {
            silent: true,
            symbol: "circle",
            symbolSize: 10,
            itemStyle: { color: MOTHER_DIVIDEND_COLOR },
            label: {
              formatter: `母层分红日\n${dividendRatio.toFixed(2)}`,
              color: MOTHER_DIVIDEND_COLOR,
              fontSize: 10,
              lineHeight: 14,
              position: "top",
              distance: 8,
              backgroundColor: "rgba(255,255,255,0.92)",
              padding: [2, 4],
              borderRadius: 2,
            },
            data: [{ name: "母层分红日", coord: [MOTHER_DIVIDEND_DATE, Number(dividendRatio.toFixed(2))] }],
          } : undefined,
        },
        ...(threshold !== null ? [{
          name: `平衡 ${threshold.toFixed(2)}`,
          type: "line" as const,
          data: [] as number[],
          lineStyle: { color: "#f59e0b", type: "dashed" as const },
          itemStyle: { color: "#f59e0b" },
        }] : []),
      ],
    }
  }, [filteredDailyRows, motherRate, childRate, dividendInFilter, dividendRatio])
  const chronologicalDailyRows = useMemo(() => [...filteredDailyRows].reverse(), [filteredDailyRows])
  const chronologicalDailyRowsRef = useRef(chronologicalDailyRows)
  chronologicalDailyRowsRef.current = chronologicalDailyRows
  const dailyCarryRows = useMemo(
    () => buildFrequencyCarryRows(dailyRows, accountDays, settlementFrequency, motherRate, childRate),
    [dailyRows, accountDays, settlementFrequency, motherRate, childRate],
  )
  const filteredCarryRows = useMemo(() => {
    const dates = new Set(filteredDailyRows.map((row) => row.date))
    return dailyCarryRows.filter((row) => dates.has(row.date))
  }, [dailyCarryRows, filteredDailyRows])
  const dividendCarry = dailyCarryRows.find((row) => row.date === MOTHER_DIVIDEND_DATE)?.cumulative ?? null
  const navByDate = useMemo(() => {
    const map = new Map<string, number>()
    for (const point of productNav) map.set(point.date, point.nav)
    return map
  }, [productNav])
  const bookChildPayments = useMemo(
    () => childPayments.filter((payment) => accountMatchesBook(payment.account, accountBook)),
    [childPayments, accountBook],
  )
  const payoffEndDate = dailyStartDate && dailyEndDate && dailyStartDate > dailyEndDate ? dailyStartDate : dailyEndDate
  const payoff = useMemo(
    () => buildPayoffModel({
      dailyRows,
      accountDays,
      childPayments: bookChildPayments,
      motherPayments,
      navByDate,
      motherRate,
      childRate,
      includeMotherPayments: accountBook === "rx",
      endDate: payoffEndDate,
    }),
    [dailyRows, accountDays, bookChildPayments, motherPayments, navByDate, motherRate, childRate, accountBook, payoffEndDate],
  )
  const filteredPayoffDays = useMemo(() => {
    const start = dailyStartDate && dailyEndDate && dailyStartDate > dailyEndDate ? dailyEndDate : dailyStartDate
    const end = payoffEndDate
    return payoff.days.filter((row) => (!start || row.date >= start) && (!end || row.date <= end))
  }, [payoff.days, dailyStartDate, dailyEndDate, payoffEndDate])
  const payoffAccounts = useMemo(
    () => payoff.accounts.filter((row) => row.paidCarry > 0 || row.unpaidCarry > 1),
    [payoff.accounts],
  )
  const givebackAccounts = useMemo(
    () => payoff.accounts.filter((row) => row.paidCarry > 0).sort((a, b) => b.givebackCarry - a.givebackCarry || a.account.localeCompare(b.account)),
    [payoff.accounts],
  )
  const windowAccounts = useMemo(
    () => payoff.accounts.filter((row) => row.unpaidCarry > 1),
    [payoff.accounts],
  )
  const carryChartOption = useMemo(() => {
    const chronological = filteredCarryRows
    const navSeries = chronological.map((row) => {
      const nav = navByDate.get(row.date)
      return nav == null ? null : Number(nav.toFixed(4))
    })
    return {
      animation: false,
      legend: showProductNav ? {
        bottom: 0,
        itemWidth: 18,
        itemHeight: 8,
        textStyle: { fontSize: 10 },
        data: ["累计母层−子层", "产品净值"],
      } : undefined,
      grid: { left: 64, right: showProductNav ? 48 : 20, top: 28, bottom: showProductNav ? 52 : 36 },
      tooltip: {
        trigger: "axis",
        formatter: (params: Array<{ axisValue: string; dataIndex: number }>) => {
          const point = chronological[params[0]?.dataIndex ?? -1]
          if (!point) return ""
          const nav = navByDate.get(point.date)
          const navText = showProductNav ? `<br/>产品净值 ${nav == null ? "—" : nav.toFixed(4)}` : ""
          return `${point.date}<br/>母层报酬 ${fmtMoney(point.mother)}<br/>子层报酬 ${fmtMoney(point.child)}<br/>当日母层−子层 ${fmtMoney(point.daily)}<br/>累计母层−子层 ${fmtMoney(point.cumulative)}${navText}`
        },
      },
      xAxis: {
        type: "category",
        data: chronological.map((row) => row.date),
        axisLabel: { fontSize: 10, hideOverlap: true },
      },
      yAxis: showProductNav ? [
        {
          type: "value",
          axisLabel: {
            fontSize: 10,
            formatter: (value: number) => `${(value / 10000).toFixed(0)}万`,
          },
          splitLine: { lineStyle: { type: "dashed" } },
        },
        {
          type: "value",
          scale: true,
          axisLabel: { fontSize: 10, formatter: (value: number) => value.toFixed(2) },
          splitLine: { show: false },
        },
      ] : {
        type: "value",
        axisLabel: {
          fontSize: 10,
          formatter: (value: number) => `${(value / 10000).toFixed(0)}万`,
        },
        splitLine: { lineStyle: { type: "dashed" } },
      },
      series: [
        {
          name: "累计母层−子层",
          type: "line",
          showSymbol: false,
          data: chronological.map((row) => Number(row.cumulative.toFixed(2))),
          lineStyle: { width: 2, color: "#2563eb" },
          itemStyle: { color: "#2563eb" },
          markLine: {
            silent: true,
            symbol: "none",
            data: [{ yAxis: 0, lineStyle: { color: "#94a3b8", type: "dashed" } }],
          },
          markPoint: dividendInFilter && dividendCarry != null ? {
            silent: true,
            symbol: "circle",
            symbolSize: 10,
            itemStyle: { color: MOTHER_DIVIDEND_COLOR },
            label: {
              formatter: `母层分红日\n${fmtMoney(dividendCarry)}`,
              color: MOTHER_DIVIDEND_COLOR,
              fontSize: 10,
              lineHeight: 14,
              position: "top",
              distance: 8,
              backgroundColor: "rgba(255,255,255,0.92)",
              padding: [2, 4],
              borderRadius: 2,
            },
            data: [{ name: "母层分红日", coord: [MOTHER_DIVIDEND_DATE, Number(dividendCarry.toFixed(2))] }],
          } : undefined,
        },
        ...(showProductNav ? [{
          name: "产品净值",
          type: "line" as const,
          yAxisIndex: 1,
          showSymbol: false,
          data: navSeries,
          lineStyle: { width: 2, color: "#ea580c" },
          itemStyle: { color: "#ea580c" },
        }] : []),
      ],
    }
  }, [filteredCarryRows, dividendInFilter, dividendCarry, navByDate, showProductNav])
  const dividendCarryRow = dailyCarryRows.find((row) => row.date === MOTHER_DIVIDEND_DATE) ?? null
  const carryLegsChartOption = useMemo(() => {
    const chronological = filteredCarryRows
    return {
      animation: false,
      legend: {
        bottom: 0,
        itemWidth: 18,
        itemHeight: 8,
        textStyle: { fontSize: 10 },
        data: ["母层报酬", "子层报酬"],
      },
      grid: { left: 64, right: 20, top: 28, bottom: 52 },
      tooltip: {
        trigger: "axis",
        formatter: (params: Array<{ dataIndex: number }>) => {
          const point = chronological[params[0]?.dataIndex ?? -1]
          if (!point) return ""
          return `${point.date}<br/>母层报酬 ${fmtMoney(point.mother)}<br/>子层报酬 ${fmtMoney(point.child)}<br/>母层−子层 ${fmtMoney(point.cumulative)}`
        },
      },
      xAxis: {
        type: "category",
        data: chronological.map((row) => row.date),
        axisLabel: { fontSize: 10, hideOverlap: true },
      },
      yAxis: {
        type: "value",
        axisLabel: {
          fontSize: 10,
          formatter: (value: number) => `${(value / 10000).toFixed(0)}万`,
        },
        splitLine: { lineStyle: { type: "dashed" } },
      },
      series: [
        {
          name: "母层报酬",
          type: "line",
          showSymbol: false,
          data: chronological.map((row) => Number(row.mother.toFixed(2))),
          lineStyle: { width: 2, color: "#2563eb" },
          itemStyle: { color: "#2563eb" },
          markPoint: dividendInFilter && dividendCarryRow ? {
            silent: true,
            symbol: "circle",
            symbolSize: 10,
            itemStyle: { color: MOTHER_DIVIDEND_COLOR },
            label: {
              formatter: `母层分红日\n母层 ${fmtMoney(dividendCarryRow.mother)}\n子层 ${fmtMoney(dividendCarryRow.child)}`,
              color: MOTHER_DIVIDEND_COLOR,
              fontSize: 10,
              lineHeight: 14,
              position: "top",
              distance: 8,
              backgroundColor: "rgba(255,255,255,0.92)",
              padding: [2, 4],
              borderRadius: 2,
            },
            data: [{ name: "母层分红日", coord: [MOTHER_DIVIDEND_DATE, Number(dividendCarryRow.mother.toFixed(2))] }],
          } : undefined,
        },
        {
          name: "子层报酬",
          type: "line",
          showSymbol: false,
          data: chronological.map((row) => Number(row.child.toFixed(2))),
          lineStyle: { width: 2, color: "#0f766e" },
          itemStyle: { color: "#0f766e" },
          markPoint: dividendInFilter && dividendCarryRow ? {
            silent: true,
            symbol: "circle",
            symbolSize: 10,
            itemStyle: { color: MOTHER_DIVIDEND_COLOR },
            label: { show: false },
            data: [{ name: "母层分红日", coord: [MOTHER_DIVIDEND_DATE, Number(dividendCarryRow.child.toFixed(2))] }],
          } : undefined,
        },
      ],
    }
  }, [filteredCarryRows, dividendInFilter, dividendCarryRow])
  const filteredPayoffDaysRef = useRef(filteredPayoffDays)
  filteredPayoffDaysRef.current = filteredPayoffDays
  const actualVsScenarioChartOption = useMemo(() => {
    const chronological = filteredPayoffDays
    const showMother = accountBook === "rx"
    return {
      animation: false,
      legend: {
        bottom: 0,
        itemWidth: 18,
        itemHeight: 8,
        textStyle: { fontSize: 10 },
        data: showMother
          ? ["情景母层报酬", "情景子层报酬", "已付母层报酬", "已付子层报酬"]
          : ["情景母层报酬", "情景子层报酬", "已付子层报酬"],
      },
      grid: { left: 64, right: 16, top: 24, bottom: 56 },
      tooltip: {
        trigger: "axis",
        formatter: (params: Array<{ dataIndex: number }>) => {
          const point = chronological[params[0]?.dataIndex ?? -1]
          if (!point) return ""
          const motherPaid = showMother ? `<br/>已付母层报酬 ${fmtMoney(point.paidMother)}` : ""
          return `${point.date}<br/>情景母层报酬 ${fmtMoney(point.scenarioMother)}<br/>情景子层报酬 ${fmtMoney(point.scenarioChild)}${motherPaid}<br/>已付子层报酬 ${fmtMoney(point.paidChild)}`
        },
      },
      xAxis: { type: "category", data: chronological.map((row) => row.date), axisLabel: { fontSize: 10, hideOverlap: true } },
      yAxis: {
        type: "value",
        axisLabel: { fontSize: 10, formatter: (value: number) => `${(value / 10000).toFixed(0)}万` },
        splitLine: { lineStyle: { type: "dashed" } },
      },
      series: [
        { name: "情景母层报酬", type: "line", showSymbol: false, data: chronological.map((row) => Number(row.scenarioMother.toFixed(2))), lineStyle: { width: 2, color: "#2563eb" }, itemStyle: { color: "#2563eb" } },
        { name: "情景子层报酬", type: "line", showSymbol: false, data: chronological.map((row) => Number(row.scenarioChild.toFixed(2))), lineStyle: { width: 2, color: "#0f766e" }, itemStyle: { color: "#0f766e" } },
        ...(showMother ? [{ name: "已付母层报酬", type: "line" as const, showSymbol: false, data: chronological.map((row) => Number(row.paidMother.toFixed(2))), lineStyle: { width: 2, color: "#2563eb", type: "dashed" as const }, itemStyle: { color: "#2563eb" } }] : []),
        { name: "已付子层报酬", type: "line", showSymbol: false, data: chronological.map((row) => Number(row.paidChild.toFixed(2))), lineStyle: { width: 2, color: "#0f766e", type: "dashed" }, itemStyle: { color: "#0f766e" } },
      ],
    }
  }, [filteredPayoffDays, accountBook])
  const motherTimingChartOption = useMemo(() => {
    const chronological = filteredPayoffDays
    const paymentMarks = chronological.flatMap((row) => {
      const paid = payoff.motherPaidByTradeDate.get(row.date)
      if (paid == null || accountBook !== "rx") return []
      return [{ name: "母层支付", coord: [row.date, Number(row.net.toFixed(2))], value: paid }]
    })
    const dividendNet = chronological.find((row) => row.date === MOTHER_DIVIDEND_DATE)?.net
    return {
      animation: false,
      legend: { bottom: 0, itemWidth: 18, itemHeight: 8, textStyle: { fontSize: 10 }, data: ["累计净盈亏", "净盈亏高点"] },
      grid: { left: 64, right: 16, top: 28, bottom: 56 },
      tooltip: {
        trigger: "axis",
        formatter: (params: Array<{ dataIndex: number }>) => {
          const point = chronological[params[0]?.dataIndex ?? -1]
          if (!point) return ""
          const paid = payoff.motherPaidByTradeDate.get(point.date)
          const paidText = paid != null && accountBook === "rx" ? `<br/>当日母层支付 ${fmtMoney(paid)}` : ""
          return `${point.date}<br/>累计净盈亏 ${fmtMoney(point.net)}<br/>净盈亏高点 ${fmtMoney(point.netHigh)}${paidText}`
        },
      },
      xAxis: { type: "category", data: chronological.map((row) => row.date), axisLabel: { fontSize: 10, hideOverlap: true } },
      yAxis: {
        type: "value",
        axisLabel: { fontSize: 10, formatter: (value: number) => `${(value / 10000).toFixed(0)}万` },
        splitLine: { lineStyle: { type: "dashed" } },
      },
      series: [
        {
          name: "累计净盈亏",
          type: "line",
          showSymbol: false,
          data: chronological.map((row) => Number(row.net.toFixed(2))),
          lineStyle: { width: 2, color: "#2563eb" },
          itemStyle: { color: "#2563eb" },
          markPoint: {
            silent: true,
            symbol: "circle",
            symbolSize: 8,
            data: [
              ...paymentMarks.map((mark) => ({
                ...mark,
                itemStyle: { color: "#ea580c" },
                label: { show: false },
              })),
              ...(accountBook === "rx" && dividendInFilter && dividendNet != null ? [{
                name: "母层分红日",
                coord: [MOTHER_DIVIDEND_DATE, Number(dividendNet.toFixed(2))],
                itemStyle: { color: MOTHER_DIVIDEND_COLOR },
                label: {
                  formatter: "母层分红日",
                  color: MOTHER_DIVIDEND_COLOR,
                  fontSize: 10,
                  position: "bottom" as const,
                },
              }] : []),
            ],
          },
        },
        {
          name: "净盈亏高点",
          type: "line",
          showSymbol: false,
          data: chronological.map((row) => Number(row.netHigh.toFixed(2))),
          lineStyle: { width: 2, color: "#94a3b8", type: "dashed" },
          itemStyle: { color: "#94a3b8" },
        },
      ],
    }
  }, [filteredPayoffDays, payoff.motherPaidByTradeDate, accountBook, dividendInFilter])
  const navSpreadChartOption = useMemo(() => {
    const chronological = filteredPayoffDays
    return {
      animation: false,
      legend: { bottom: 0, itemWidth: 18, itemHeight: 8, textStyle: { fontSize: 10 }, data: ["累计母层−子层", "产品净值"] },
      grid: { left: 64, right: 48, top: 28, bottom: 52 },
      tooltip: {
        trigger: "axis",
        formatter: (params: Array<{ dataIndex: number }>) => {
          const point = chronological[params[0]?.dataIndex ?? -1]
          if (!point) return ""
          return `${point.date}<br/>累计母层−子层 ${fmtMoney(point.scenarioSpread)}<br/>产品净值 ${point.nav == null ? "—" : point.nav.toFixed(4)}`
        },
      },
      xAxis: { type: "category", data: chronological.map((row) => row.date), axisLabel: { fontSize: 10, hideOverlap: true } },
      yAxis: [
        { type: "value", axisLabel: { fontSize: 10, formatter: (value: number) => `${(value / 10000).toFixed(0)}万` }, splitLine: { lineStyle: { type: "dashed" } } },
        { type: "value", scale: true, axisLabel: { fontSize: 10, formatter: (value: number) => value.toFixed(2) }, splitLine: { show: false } },
      ],
      series: [
        {
          name: "累计母层−子层",
          type: "line",
          showSymbol: false,
          data: chronological.map((row) => Number(row.scenarioSpread.toFixed(2))),
          lineStyle: { width: 2, color: "#2563eb" },
          itemStyle: { color: "#2563eb" },
          markLine: { silent: true, symbol: "none", data: [{ yAxis: 0, lineStyle: { color: "#94a3b8", type: "dashed" } }] },
        },
        {
          name: "产品净值",
          type: "line",
          yAxisIndex: 1,
          showSymbol: false,
          data: chronological.map((row) => (row.nav == null ? null : Number(row.nav.toFixed(4)))),
          lineStyle: { width: 2, color: "#ea580c" },
          itemStyle: { color: "#ea580c" },
        },
      ],
    }
  }, [filteredPayoffDays])
  const childGivebackChartOption = useMemo(() => {
    const rows = [...givebackAccounts].reverse()
    return {
      animation: false,
      grid: { left: 64, right: 24, top: 16, bottom: 28 },
      tooltip: {
        trigger: "axis",
        formatter: (params: Array<{ dataIndex: number }>) => {
          const point = rows[params[0]?.dataIndex ?? -1]
          if (!point) return ""
          return `${point.account}<br/>已付子层 ${fmtMoney(point.paidCarry)}<br/>回吐子层 ${fmtMoney(point.givebackCarry)}<br/>当前盈亏 ${fmtMoney(point.pnl)}<br/>已计提盈 ${fmtMoney(point.paidProfit)}`
        },
      },
      xAxis: { type: "value", axisLabel: { fontSize: 10, formatter: (value: number) => `${(value / 10000).toFixed(0)}万` }, splitLine: { lineStyle: { type: "dashed" } } },
      yAxis: { type: "category", data: rows.map((row) => row.account), axisLabel: { fontSize: 10 } },
      series: [{
        name: "回吐子层报酬",
        type: "bar",
        data: rows.map((row) => Number(row.givebackCarry.toFixed(2))),
        itemStyle: { color: "#dc2626" },
      }],
    }
  }, [givebackAccounts])
  const childWindowChartOption = useMemo(() => {
    const colorOf = (drawdown: number) => (drawdown <= 0.10 ? "#16a34a" : drawdown <= 0.25 ? "#f59e0b" : "#dc2626")
    return {
      animation: false,
      grid: { left: 64, right: 24, top: 24, bottom: 40 },
      tooltip: {
        trigger: "item",
        formatter: (params: { data?: { account: string; pnl: number; peak: number; unpaid: number; drawdown: number } }) => {
          const point = params.data
          if (!point) return ""
          return `${point.account}<br/>待付子层 ${fmtMoney(point.unpaid)}<br/>当前盈亏 ${fmtMoney(point.pnl)}<br/>高点 ${fmtMoney(point.peak)}<br/>距高点 ${(point.drawdown * 100).toFixed(1)}%`
        },
      },
      xAxis: {
        type: "value",
        name: "距高点回撤",
        nameTextStyle: { fontSize: 10 },
        axisLabel: { fontSize: 10, formatter: (value: number) => `${(value * 100).toFixed(0)}%` },
        splitLine: { lineStyle: { type: "dashed" } },
      },
      yAxis: {
        type: "value",
        axisLabel: { fontSize: 10, formatter: (value: number) => `${(value / 10000).toFixed(0)}万` },
        splitLine: { lineStyle: { type: "dashed" } },
      },
      series: [{
        name: "待付子层报酬",
        type: "scatter",
        symbolSize: 10,
        data: windowAccounts.map((row) => ({
          value: [Number(row.drawdown.toFixed(4)), Number(row.unpaidCarry.toFixed(2))],
          account: row.account,
          pnl: row.pnl,
          peak: row.peak,
          unpaid: row.unpaidCarry,
          drawdown: row.drawdown,
          itemStyle: { color: colorOf(row.drawdown) },
        })),
      }],
    }
  }, [windowAccounts])
  const syncChartsToDate = useCallback((date: string, source: "cost" | "ratio" | "mother" | DateChartSource = "cost") => {
    if (syncingPointerRef.current) return
    if (clearPointerTimerRef.current != null) {
      window.clearTimeout(clearPointerTimerRef.current)
      clearPointerTimerRef.current = null
    }
    const dataIndex = chronologicalDailyRows.findIndex((row) => row.date === date)
    if (dataIndex < 0) return
    const row = chronologicalDailyRows[dataIndex]
    syncingPointerRef.current = true
    setActiveDate(date)
    if (source !== "cost") showSeriesTip(costChartRef.current, "成本占比", dataIndex)
    if (source !== "ratio") showSeriesTip(ratioChartRef.current, "盈亏比", dataIndex)
    if (source !== "carry") showSeriesTip(carryChartRef.current, "累计母层−子层", dataIndex)
    if (source !== "legs") showSeriesTip(carryLegsChartRef.current, "母层报酬", dataIndex)
    const payoffIndex = filteredPayoffDays.findIndex((item) => item.date === date)
    if (payoffIndex >= 0) {
      if (source !== "paid") showSeriesTip(paidChartRef.current, "情景母层报酬", payoffIndex)
      if (source !== "timing") showSeriesTip(timingChartRef.current, "累计净盈亏", payoffIndex)
      if (source !== "navspread") showSeriesTip(navSpreadChartRef.current, "累计母层−子层", payoffIndex)
    }
    if (source !== "mother" && row.loss !== 0 && Math.abs(row.profit / row.loss) > 1) {
      const ratio = Math.abs(row.profit / row.loss)
      const netPct = (motherRate - childRate * ratio / (ratio - 1)) * 100
      const pixel = motherChartRef.current?.convertToPixel?.({ xAxisIndex: 0, yAxisIndex: 0 }, [ratio, netPct])
      if (pixel && pixel.length >= 2) {
        motherChartRef.current?.dispatchAction({ type: "showTip", x: pixel[0], y: pixel[1] })
      }
    }
    requestAnimationFrame(() => { syncingPointerRef.current = false })
  }, [chronologicalDailyRows, filteredPayoffDays, motherRate, childRate])
  const syncChartsToRatio = useCallback((ratio: number) => {
    if (syncingPointerRef.current || !Number.isFinite(ratio)) return
    let nearestDate: string | null = null
    let nearestGap = Number.POSITIVE_INFINITY
    for (let index = chronologicalDailyRows.length - 1; index >= 0; index -= 1) {
      const row = chronologicalDailyRows[index]
      if (row.loss === 0) continue
      const gap = Math.abs(Math.abs(row.profit / row.loss) - ratio)
      if (gap < nearestGap) {
        nearestGap = gap
        nearestDate = row.date
      }
    }
    if (nearestDate) syncChartsToDate(nearestDate, "mother")
  }, [chronologicalDailyRows, syncChartsToDate])
  const clearChartPointers = useCallback(() => {
    if (syncingPointerRef.current) return
    if (clearPointerTimerRef.current != null) window.clearTimeout(clearPointerTimerRef.current)
    clearPointerTimerRef.current = window.setTimeout(() => {
      clearPointerTimerRef.current = null
      setActiveDate(null)
      hideChartTip(costChartRef.current)
      hideChartTip(motherChartRef.current)
      hideChartTip(ratioChartRef.current)
      hideChartTip(carryChartRef.current)
      hideChartTip(carryLegsChartRef.current)
      hideChartTip(paidChartRef.current)
      hideChartTip(timingChartRef.current)
      hideChartTip(navSpreadChartRef.current)
    }, 80)
  }, [])
  useEffect(() => {
    if (!activeDate) return
    const container = tableScrollRef.current
    const row = container?.querySelector<HTMLElement>(`[data-date="${activeDate}"]`)
    if (!container || !row) return
    const headerHeight = container.querySelector("thead")?.getBoundingClientRect().height ?? 0
    const containerRect = container.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    const visibleTop = containerRect.top + headerHeight
    if (rowRect.top < visibleTop) container.scrollTop -= visibleTop - rowRect.top
    else if (rowRect.bottom > containerRect.bottom) container.scrollTop += rowRect.bottom - containerRect.bottom
  }, [activeDate])
  useEffect(() => { setActiveDate(null) }, [dailyStartDate, dailyEndDate])
  syncDateRef.current = syncChartsToDate
  syncRatioRef.current = syncChartsToRatio
  clearPointersRef.current = clearChartPointers
  const bindDateChart = useCallback((chart: ChartInstance, source: DateChartSource) => {
    const instance = chart as ChartInstance & {
      off: (event: string) => void
      on: (event: string, handler: (payload: { axesInfo?: Array<{ value?: string | number }> }) => void) => void
    }
    if (source === "cost") costChartRef.current = chart
    else if (source === "ratio") ratioChartRef.current = chart
    else if (source === "carry") carryChartRef.current = chart
    else if (source === "legs") carryLegsChartRef.current = chart
    else if (source === "paid") paidChartRef.current = chart
    else if (source === "timing") timingChartRef.current = chart
    else navSpreadChartRef.current = chart
    instance.off("updateAxisPointer")
    instance.off("globalout")
    instance.on("updateAxisPointer", (event) => {
      const value = event.axesInfo?.[0]?.value
      const payoffSource = source === "paid" || source === "timing" || source === "navspread"
      const date = typeof value === "string"
        ? value
          : typeof value === "number"
          ? (payoffSource ? filteredPayoffDaysRef.current[value]?.date : chronologicalDailyRowsRef.current[value]?.date)
          : undefined
      if (date) syncDateRef.current(date, source)
    })
    instance.on("globalout", () => { clearPointersRef.current() })
  }, [])
  const bindMotherChart = useCallback((chart: ChartInstance) => {
    const instance = chart as ChartInstance & {
      off: (event: string) => void
      on: (event: string, handler: (payload: { axesInfo?: Array<{ value?: string | number }> }) => void) => void
    }
    motherChartRef.current = chart
    instance.off("updateAxisPointer")
    instance.off("globalout")
    instance.on("updateAxisPointer", (event) => {
      const value = event.axesInfo?.[0]?.value
      if (typeof value === "number") syncRatioRef.current(value)
    })
    instance.on("globalout", () => { clearPointersRef.current() })
  }, [])
  const referenceLossRow = useMemo(
    () => filteredDailyRows.find((row) => row.loss !== 0) ?? null,
    [filteredDailyRows],
  )
  const motherMinusChildChartOption = useMemo(() => {
    const threshold = motherRate > childRate ? motherRate / (motherRate - childRate) : null
    const currentRatio = referenceLossRow ? Math.abs(referenceLossRow.profit / referenceLossRow.loss) : null
    const netCarryOverNet = (ratio: number) => motherRate - childRate * ratio / (ratio - 1)
    const asymptotePct = (motherRate - childRate) * 100
    const xMinCandidates = [1.45]
    if (threshold != null && threshold > 1) xMinCandidates.push(Math.max(1.15, Number((threshold - 0.2).toFixed(2))))
    if (currentRatio != null && currentRatio > 1) xMinCandidates.push(Math.max(1.15, Number((currentRatio - 0.25).toFixed(2))))
    const xMin = Math.min(...xMinCandidates)
    const xMax = Math.max(12, currentRatio != null ? Math.ceil(currentRatio + 2) : 12)
    const currentPct = currentRatio != null && currentRatio > 1 ? netCarryOverNet(currentRatio) * 100 : null
    const leftPct = netCarryOverNet(xMin) * 100
    const yMin = Math.floor(Math.min(leftPct, currentPct ?? 0, -5) / 5) * 5
    const yMax = Math.ceil(Math.max(asymptotePct + 2, currentPct ?? 0, 5) / 5) * 5
    const ratios: number[] = []
    for (let ratio = xMin; ratio <= xMax + 1e-9; ratio = Number((ratio + 0.02).toFixed(2))) {
      ratios.push(ratio)
    }
    if (threshold != null && threshold > xMin && threshold < xMax) ratios.push(Number(threshold.toFixed(4)))
    if (currentRatio != null && currentRatio > xMin && currentRatio < xMax) ratios.push(Number(currentRatio.toFixed(4)))
    ratios.sort((a, b) => a - b)
    const data = ratios.map((ratio) => {
      const netPct = netCarryOverNet(ratio) * 100
      const motherPct = motherRate * 100
      const childPct = childRate * ratio / (ratio - 1) * 100
      return { ratio, motherPct, childPct, netPct }
    })
    const lineData = data.map((point) => [point.ratio, Number(point.netPct.toFixed(4))])
    const posArea = data.map((point) => [point.ratio, point.netPct > 0 ? Number(point.netPct.toFixed(4)) : 0])
    const negArea = data.map((point) => [point.ratio, point.netPct < 0 ? Number(point.netPct.toFixed(4)) : 0])
    return {
      animation: false,
      legend: {
        bottom: 0,
        itemWidth: 18,
        itemHeight: 8,
        textStyle: { fontSize: 10 },
        data: [
          "母层−子层 / 净盈亏",
          `渐近线 ${asymptotePct.toFixed(1)}%`,
          ...(threshold !== null ? [`平衡 ${threshold.toFixed(2)}`] : []),
        ],
      },
      grid: { left: 72, right: 36, top: 36, bottom: 72 },
      tooltip: {
        trigger: "axis",
        formatter: (params: Array<{ data: number[] | { ratio: number; motherPct: number; childPct: number; netPct: number } }>) => {
          const raw = params.find((item) => Array.isArray(item.data) && item.data.length >= 2)?.data
          const ratio = Array.isArray(raw) ? raw[0] : null
          if (ratio == null || ratio <= 1) return ""
          const netPct = netCarryOverNet(ratio) * 100
          const motherPct = motherRate * 100
          const childPct = childRate * ratio / (ratio - 1) * 100
          return `盈亏比 ${ratio.toFixed(2)}<br/>母层 / 净盈亏 ${motherPct.toFixed(2)}%<br/>子层 / 净盈亏 ${childPct.toFixed(2)}%<br/>母层−子层 / 净盈亏 ${netPct.toFixed(2)}%`
        },
      },
      xAxis: {
        type: "value",
        name: "盈亏比",
        nameLocation: "middle",
        nameGap: 28,
        min: xMin,
        max: xMax,
        axisPointer: { snap: false },
        axisLabel: { fontSize: 10 },
        splitLine: { lineStyle: { type: "dashed" } },
      },
      yAxis: {
        type: "value",
        name: "母层−子层 / 净盈亏 (%)",
        nameLocation: "middle",
        nameRotate: 90,
        nameGap: 48,
        min: yMin,
        max: yMax,
        axisLabel: {
          fontSize: 10,
          formatter: "{value}%",
        },
        splitLine: { lineStyle: { type: "dashed" } },
      },
      series: [
        {
          name: "正区间",
          type: "line",
          showSymbol: false,
          silent: true,
          tooltip: { show: false },
          data: posArea,
          lineStyle: { width: 0, opacity: 0 },
          areaStyle: { color: "rgba(37, 99, 235, 0.12)" },
          z: 1,
        },
        {
          name: "负区间",
          type: "line",
          showSymbol: false,
          silent: true,
          tooltip: { show: false },
          data: negArea,
          lineStyle: { width: 0, opacity: 0 },
          areaStyle: { color: "rgba(239, 68, 68, 0.12)" },
          z: 1,
        },
        {
          name: "母层−子层 / 净盈亏",
          type: "line",
          showSymbol: false,
          data: lineData,
          lineStyle: { width: 2, color: "#2563eb" },
          itemStyle: { color: "#2563eb" },
          z: 3,
          markLine: {
            silent: true,
            symbol: "none",
            data: [
              { yAxis: 0, lineStyle: { color: "#94a3b8", type: "dashed" } },
              {
                yAxis: Number(asymptotePct.toFixed(4)),
                label: { formatter: `渐近线 ${asymptotePct.toFixed(1)}%`, fontSize: 10, position: "insideEndTop" },
                lineStyle: { color: "#64748b", type: "dashed" },
              },
              ...(threshold !== null ? [{
                xAxis: Number(threshold.toFixed(4)),
                label: { formatter: `平衡 ${threshold.toFixed(2)}`, fontSize: 10, position: "insideStartBottom", rotate: 0 },
                lineStyle: { color: "#f59e0b", type: "dashed" },
              }] : []),
            ],
          },
        },
        {
          name: `渐近线 ${asymptotePct.toFixed(1)}%`,
          type: "line",
          data: [],
          lineStyle: { color: "#64748b", type: "dashed" },
          itemStyle: { color: "#64748b" },
        },
        ...(threshold !== null ? [{
          name: `平衡 ${threshold.toFixed(2)}`,
          type: "line" as const,
          data: [],
          lineStyle: { color: "#f59e0b", type: "dashed" as const },
          itemStyle: { color: "#f59e0b" },
        }] : []),
        ...(currentRatio != null && currentPct != null ? [{
          name: "当前盈亏比",
          type: "scatter" as const,
          symbolSize: 10,
          data: [[Number(currentRatio.toFixed(4)), Number(currentPct.toFixed(4))]],
          itemStyle: { color: "#dc2626" },
          z: 4,
          label: {
            show: true,
            formatter: `当前 ${currentRatio.toFixed(2)}\n${currentPct.toFixed(1)}%`,
            color: "#b91c1c",
            fontSize: 10,
            position: "right" as const,
          },
        }] : []),
        ...(dividendRatio != null && dividendRatio > 1 && dividendRatio >= xMin && dividendRatio <= xMax ? [{
          name: "母层分红日",
          type: "scatter" as const,
          silent: true,
          symbolSize: 10,
          data: [[Number(dividendRatio.toFixed(4)), Number((netCarryOverNet(dividendRatio) * 100).toFixed(4))]],
          itemStyle: { color: MOTHER_DIVIDEND_COLOR },
          z: 5,
          label: {
            show: true,
            formatter: `母层分红日\n${dividendRatio.toFixed(2)}  ${(netCarryOverNet(dividendRatio) * 100).toFixed(2)}%`,
            color: MOTHER_DIVIDEND_COLOR,
            fontSize: 10,
            position: "bottom" as const,
          },
        }] : []),
      ],
    }
  }, [referenceLossRow, motherRate, childRate, dividendRatio])

  const saveRates = async () => {
    const mr = parsePct(motherRateStr)
    const cr = parsePct(childRateStr)
    if (mr === null) { setRatesError("母层报酬率格式错误（0–100）"); return }
    if (cr === null) { setRatesError("子层报酬率格式错误（0–100）"); return }
    setSavingRates(true); setRatesError(null)
    try {
      const res = await fetch("/ma/api/mom-analysis/carry-rates", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ motherRate: mr, childRate: cr }),
      })
      if (!res.ok) throw new Error("保存失败")
      setRatesSaved(true); setTimeout(() => setRatesSaved(false), 2000)
    } catch (e) {
      setRatesError(e instanceof Error ? e.message : "保存失败")
    } finally {
      setSavingRates(false)
    }
  }

  return (
    <div className="space-y-4 sm:space-y-6 pt-4 sm:pt-6 min-w-0">
      <div className="flex items-start gap-3">
        <Link href="/ma/dashboard/mom-analysis">
          <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 mt-0.5">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">业绩报酬测算</h1>
            <CarryCalcVersionSwitch version="new" book={accountBook} />
            <CarryCalcAccountFilter book={accountBook} onChange={chooseAccountBook} />
          </div>
        </div>
      </div>

      {loading && <p className="text-sm text-muted-foreground py-4">加载中…</p>}
      {!loading && loadError && <p className="text-sm text-destructive">{loadError}</p>}
      {!loading && notYetRun && <p className="text-sm text-muted-foreground">暂无数据，请先完成数据导入。</p>}

      {!loading && !loadError && !notYetRun && (
        <>
          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center gap-1.5">
                <CardTitle className="text-sm font-semibold">报酬率设置</CardTitle>
                <CarryCalcHelpButton heading="报酬率设置 · 计算说明" blocks={ratesHelpBlocks(motherRate, childRate)} />
              </div>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap items-center gap-4">
                <RateInput label="母层报酬率" value={motherRateStr} onChange={(v) => { setMotherRateStr(v); setRatesSaved(false) }} />
                <RateInput label="子层报酬率" value={childRateStr} onChange={(v) => { setChildRateStr(v); setRatesSaved(false) }} />
                <Button size="sm" className="h-8" onClick={saveRates} disabled={savingRates}>
                  {ratesSaved ? <><Check className="h-3.5 w-3.5 mr-1" />已保存</> : "保存"}
                </Button>
                {ratesError && <span className="text-xs text-destructive">{ratesError}</span>}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <CardTitle className="text-sm font-semibold">每日盈亏</CardTitle>
                  <CarryCalcHelpButton heading="每日盈亏 · 计算说明" blocks={dailyPnlHelpBlocks(childRate)} contentClassName="w-[28rem]" />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">开始日期</span>
                  <Input
                    type="date"
                    className="h-8 w-[9.5rem] text-xs"
                    value={dailyStartDate}
                    min={dailyEarliest || undefined}
                    max={dailyEndDate || dailyLatest || undefined}
                    disabled={!dailyEarliest}
                    onChange={(e) => {
                      const next = e.target.value
                      setDailyStartDate(next)
                      if (next && dailyEndDate && next > dailyEndDate) setDailyEndDate(next)
                    }}
                  />
                  <span className="text-xs text-muted-foreground whitespace-nowrap">结束日期</span>
                  <Input
                    type="date"
                    className="h-8 w-[9.5rem] text-xs"
                    value={dailyEndDate}
                    min={dailyStartDate || dailyEarliest || undefined}
                    max={dailyLatest || undefined}
                    disabled={!dailyLatest}
                    onChange={(e) => {
                      const next = e.target.value
                      setDailyEndDate(next)
                      if (next && dailyStartDate && next < dailyStartDate) setDailyStartDate(next)
                    }}
                  />
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">年份</span>
                  <Button
                    type="button"
                    size="sm"
                    variant={selectedPeriod.year == null && selectedPeriod.season == null && dailyStartDate === dailyEarliest && dailyEndDate === dailyLatest ? "default" : "outline"}
                    className="h-7 px-2 text-xs"
                    disabled={!dailyEarliest}
                    onClick={() => applyPeriod(null, null)}
                  >
                    全部
                  </Button>
                  {dailyYears.map((year) => (
                    <Button
                      key={year}
                      type="button"
                      size="sm"
                      variant={selectedPeriod.year === year ? "default" : "outline"}
                      className="h-7 px-2 text-xs"
                      onClick={() => {
                        const season = selectedPeriod.season
                        if (season != null && periodBounds(dailyRows, year, season)) applyPeriod(year, season)
                        else applyPeriod(year, null)
                      }}
                    >
                      {year}
                    </Button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">季度</span>
                  <Button
                    type="button"
                    size="sm"
                    variant={selectedPeriod.season == null && ((dailyStartDate === dailyEarliest && dailyEndDate === dailyLatest) || selectedPeriod.year != null) ? "default" : "outline"}
                    className="h-7 px-2 text-xs"
                    disabled={!dailyEarliest}
                    onClick={() => applyPeriod(selectedPeriod.year, null)}
                  >
                    全部
                  </Button>
                  {SEASONS.map((season) => {
                    const yearForSeason = selectedPeriod.year
                    const enabled = yearForSeason != null
                      ? periodBounds(dailyRows, yearForSeason, season.id) != null
                      : dailyYears.some((year) => periodBounds(dailyRows, year, season.id) != null)
                    return (
                      <Button
                        key={season.id}
                        type="button"
                        size="sm"
                        variant={selectedPeriod.season === season.id ? "default" : "outline"}
                        className="h-7 px-2 text-xs"
                        disabled={!enabled}
                        onClick={() => applyPeriod(yearForSeason, season.id)}
                      >
                        {season.label}
                      </Button>
                    )
                  })}
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {dailyError && <p className="px-4 pb-3 text-xs text-destructive">{dailyError}</p>}
              <div className="grid min-w-0 grid-cols-2 gap-4">
                <div className="min-w-0 border-r">
                  <div ref={tableScrollRef} className="max-h-[362px] overflow-auto">
                    <table className="w-full text-sm">
                      <thead className="sticky top-0 z-10 bg-muted/95">
                        <tr className="border-b">
                          <th className="px-1.5 py-2 text-left text-xs font-medium text-muted-foreground whitespace-nowrap">日期</th>
                          <th className="px-1.5 py-2 text-right text-xs font-medium text-muted-foreground whitespace-nowrap">累计盈</th>
                          <th className="px-1.5 py-2 text-right text-xs font-medium text-muted-foreground whitespace-nowrap">累计亏</th>
                          <th className="px-1.5 py-2 text-right text-xs font-medium text-muted-foreground whitespace-nowrap">盈亏比</th>
                          <th className="px-1.5 py-2 text-right text-xs font-medium text-muted-foreground whitespace-nowrap">成本占比</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {filteredDailyRows.map((row) => {
                          const net = row.profit + row.loss
                          const ratio = row.loss !== 0 ? Math.abs(row.profit / row.loss) : null
                          const costShare = net > 0 ? (row.profit * childRate) / net : null
                          const isDividend = accountBook === "rx" && row.date === MOTHER_DIVIDEND_DATE
                          return (
                            <tr
                              key={row.date}
                              data-date={row.date}
                              className={
                                row.date === activeDate
                                  ? "bg-muted/70 transition-colors"
                                  : isDividend
                                    ? "bg-violet-50 transition-colors dark:bg-violet-950/40"
                                    : "hover:bg-muted/30 transition-colors"
                              }
                            >
                              <td className="px-1.5 py-2 text-xs whitespace-nowrap">
                                <span className={isDividend ? "font-medium text-violet-700 dark:text-violet-300" : "text-muted-foreground"}>{row.date}</span>
                                {isDividend ? <span className="ml-1 text-[10px] text-violet-700 dark:text-violet-300">母层分红日</span> : null}
                              </td>
                              <td className="px-1.5 py-2 text-right tabular-nums text-xs font-medium text-red-600 dark:text-red-400 whitespace-nowrap">{fmt(row.profit)}</td>
                              <td className="px-1.5 py-2 text-right tabular-nums text-xs font-medium text-emerald-600 dark:text-emerald-400 whitespace-nowrap">{fmt(row.loss)}</td>
                              <td className="px-1.5 py-2 text-right tabular-nums text-xs whitespace-nowrap">{ratio !== null ? ratio.toFixed(2) : "—"}</td>
                              <td className="px-1.5 py-2 text-right tabular-nums text-xs whitespace-nowrap">{costShare !== null ? `${(costShare * 100).toFixed(2)}%` : "—"}</td>
                            </tr>
                          )
                        })}
                        {filteredDailyRows.length === 0 && !dailyError && (
                          <tr><td colSpan={5} className="px-1.5 py-4 text-center text-xs text-muted-foreground">该日期范围内暂无每日盈亏</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
                <div className="min-w-0 px-1 py-2">
                  <p className="px-2 text-xs font-medium text-muted-foreground">成本占比</p>
                  {filteredDailyRows.length > 0 ? (
                    <ReactECharts
                      option={costShareChartOption}
                      style={{ height: 330, width: "100%" }}
                      notMerge
                      opts={{ renderer: "svg" }}
                      onChartReady={(chart: ChartInstance) => { bindDateChart(chart, "cost") }}
                    />
                  ) : (
                    <p className="px-2 py-8 text-center text-xs text-muted-foreground">暂无成本占比曲线</p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="grid grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardTitle className="text-sm font-semibold">母层−子层</CardTitle>
                  <CarryCalcHelpButton
                    heading="母层−子层 · 计算说明"
                    blocks={motherMinusChildHelpBlocks(motherRate, childRate)}
                    contentClassName="w-[28rem]"
                  />
                </div>
              </CardHeader>
              <CardContent className="px-2 pb-3">
                <ReactECharts
                  option={motherMinusChildChartOption}
                  style={{ height: 400, width: "100%" }}
                  notMerge
                  opts={{ renderer: "svg" }}
                  onChartReady={(chart: ChartInstance) => { bindMotherChart(chart) }}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardTitle className="text-sm font-semibold">盈亏比</CardTitle>
                  <CarryCalcHelpButton
                    heading="盈亏比 · 计算说明"
                    blocks={ratioHistoryHelpBlocks(motherRate, childRate)}
                    contentClassName="w-[28rem]"
                  />
                </div>
              </CardHeader>
              <CardContent className="px-2 pb-3">
                {filteredDailyRows.length > 0 ? (
                  <ReactECharts
                    option={ratioHistoryChartOption}
                    style={{ height: 400, width: "100%" }}
                    notMerge
                    opts={{ renderer: "svg" }}
                    onChartReady={(chart: ChartInstance) => { bindDateChart(chart, "ratio") }}
                  />
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">该日期范围内暂无盈亏比</p>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground whitespace-nowrap">结算频率</span>
            {SETTLEMENT_FREQUENCIES.map((item) => (
              <Button
                key={item.id}
                type="button"
                size="sm"
                variant={settlementFrequency === item.id ? "default" : "outline"}
                className="h-7 px-2 text-xs"
                disabled={accountDays.length === 0}
                onClick={() => setSettlementFrequency(item.id)}
              >
                {item.label}
              </Button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <CardTitle className="text-sm font-semibold">{SETTLEMENT_FREQUENCIES.find((item) => item.id === settlementFrequency)?.label}支付母层−子层累计报酬</CardTitle>
                    <CarryCalcHelpButton
                      heading="支付母层−子层累计报酬 · 计算说明"
                      blocks={dailyCarryHelpBlocks(motherRate, childRate, settlementFrequency)}
                      contentClassName="w-[28rem]"
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={showProductNav ? "default" : "outline"}
                    className="h-7 px-2 text-xs"
                    disabled={productNav.length === 0}
                    onClick={() => setShowProductNav((prev) => !prev)}
                  >
                    {showProductNav ? "隐藏产品净值" : "显示产品净值"}
                  </Button>
                </div>
                {navError && <p className="mt-1 text-xs text-destructive">{navError}</p>}
              </CardHeader>
              <CardContent className="px-2 pb-3">
                {filteredCarryRows.length > 0 ? (
                  <ReactECharts
                    option={carryChartOption}
                    style={{ height: 400, width: "100%" }}
                    notMerge
                    opts={{ renderer: "svg" }}
                    onChartReady={(chart: ChartInstance) => { bindDateChart(chart, "carry") }}
                  />
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">该日期范围内暂无累计报酬</p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardTitle className="text-sm font-semibold">母层报酬与子层报酬</CardTitle>
                  <CarryCalcHelpButton
                    heading="母层报酬与子层报酬 · 计算说明"
                    blocks={motherChildCarryHelpBlocks(motherRate, childRate, settlementFrequency)}
                    contentClassName="w-[28rem]"
                  />
                </div>
              </CardHeader>
              <CardContent className="px-2 pb-3">
                {filteredCarryRows.length > 0 ? (
                  <ReactECharts
                    option={carryLegsChartOption}
                    style={{ height: 400, width: "100%" }}
                    notMerge
                    opts={{ renderer: "svg" }}
                    onChartReady={(chart: ChartInstance) => { bindDateChart(chart, "legs") }}
                  />
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">该日期范围内暂无母层与子层报酬</p>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center gap-1.5">
                <CardTitle className="text-sm font-semibold">实际支付与账户选择</CardTitle>
                <CarryCalcHelpButton
                  heading="实际支付与账户选择 · 计算说明"
                  blocks={payoffGuideHelpBlocks()}
                  contentClassName="w-[28rem]"
                />
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {paymentsError && <p className="text-xs text-destructive">{paymentsError}</p>}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <p className="text-xs text-muted-foreground">已付子层报酬</p>
                  <p className="text-sm font-medium tabular-nums">{fmtMoney(payoff.paidChildTotal)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">已付母层报酬</p>
                  <p className="text-sm font-medium tabular-nums">{accountBook === "rx" ? fmtMoney(payoff.paidMotherTotal) : "—"}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">已付后回吐子层</p>
                  <p className="text-sm font-medium tabular-nums text-red-600">{fmtMoney(payoff.givebackCarryTotal)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">当前待付子层</p>
                  <p className="text-sm font-medium tabular-nums">{fmtMoney(payoff.unpaidCarryTotal)}</p>
                </div>
              </div>
              <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
                <p>
                  截至 {payoff.latestDate || "—"}，累计净盈亏 {fmtMoney(payoff.latestNet)}，高点 {fmtMoney(payoff.netPeak)}（{payoff.netPeakDate || "—"}）。
                  {accountBook !== "rx"
                    ? " rc 账户没有母层支付记录。净盈亏相对高点只用来对照情景母层报酬。"
                    : payoff.latestNet + 1 < payoff.netPeak
                      ? ` 净盈亏仍低于高点 ${fmtMoney(payoff.netPeak - payoff.latestNet)}，母层情景报酬在回到高点前不再增加。`
                      : " 净盈亏已回到高点，母层可以按新增利润支付。"}
                </p>
                <p>
                  待付子层里，距高点不超过 10% 的有 {fmtMoney(payoff.unpaidNearPeak)}，离开高点更远的有 {fmtMoney(payoff.unpaidFarFromPeak)}。
                  先看接近高点的账户；已经支付且当前利润盖不住已计提盈的账户，先不要再付。
                </p>
                {accountBook === "rx" && payoff.undatedMotherPaid > 0 ? (
                  <p>另有未填确认日的母层支付 {fmtMoney(payoff.undatedMotherPaid)}，计入已付合计，不标在日期图上。</p>
                ) : null}
              </div>
            </CardContent>
          </Card>

          <div className="grid grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardTitle className="text-sm font-semibold">实际已付与情景累计报酬</CardTitle>
                  <CarryCalcHelpButton
                    heading="实际已付与情景累计报酬 · 计算说明"
                    blocks={actualVsScenarioHelpBlocks(motherRate, childRate)}
                    contentClassName="w-[28rem]"
                  />
                </div>
              </CardHeader>
              <CardContent className="px-2 pb-3">
                {filteredPayoffDays.length > 0 ? (
                  <ReactECharts
                    option={actualVsScenarioChartOption}
                    style={{ height: 400, width: "100%" }}
                    notMerge
                    opts={{ renderer: "svg" }}
                    onChartReady={(chart: ChartInstance) => { bindDateChart(chart, "paid") }}
                  />
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">该日期范围内暂无报酬对照</p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardTitle className="text-sm font-semibold">母层支付时机</CardTitle>
                  <CarryCalcHelpButton
                    heading="母层支付时机 · 计算说明"
                    blocks={motherTimingHelpBlocks(motherRate)}
                    contentClassName="w-[28rem]"
                  />
                </div>
              </CardHeader>
              <CardContent className="px-2 pb-3">
                {filteredPayoffDays.length > 0 ? (
                  <ReactECharts
                    option={motherTimingChartOption}
                    style={{ height: 400, width: "100%" }}
                    notMerge
                    opts={{ renderer: "svg" }}
                    onChartReady={(chart: ChartInstance) => { bindDateChart(chart, "timing") }}
                  />
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">该日期范围内暂无净盈亏</p>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardTitle className="text-sm font-semibold">产品净值与管理人报酬</CardTitle>
                  <CarryCalcHelpButton
                    heading="产品净值与管理人报酬 · 计算说明"
                    blocks={navSpreadHelpBlocks()}
                    contentClassName="w-[28rem]"
                  />
                </div>
              </CardHeader>
              <CardContent className="px-2 pb-3">
                {filteredPayoffDays.length > 0 ? (
                  <ReactECharts
                    option={navSpreadChartOption}
                    style={{ height: 400, width: "100%" }}
                    notMerge
                    opts={{ renderer: "svg" }}
                    onChartReady={(chart: ChartInstance) => { bindDateChart(chart, "navspread") }}
                  />
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">该日期范围内暂无对照曲线</p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardTitle className="text-sm font-semibold">子层支付后回吐</CardTitle>
                  <CarryCalcHelpButton
                    heading="子层支付后回吐 · 计算说明"
                    blocks={childGivebackHelpBlocks()}
                    contentClassName="w-[28rem]"
                  />
                </div>
              </CardHeader>
              <CardContent className="px-2 pb-3">
                {givebackAccounts.length > 0 ? (
                  <ReactECharts
                    option={childGivebackChartOption}
                    style={{ height: Math.max(280, givebackAccounts.length * 28 + 48), width: "100%" }}
                    notMerge
                    opts={{ renderer: "svg" }}
                  />
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">暂无子层支付记录</p>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardTitle className="text-sm font-semibold">当前子层支付窗口</CardTitle>
                  <CarryCalcHelpButton
                    heading="当前子层支付窗口 · 计算说明"
                    blocks={childWindowHelpBlocks(childRate)}
                    contentClassName="w-[28rem]"
                  />
                </div>
              </CardHeader>
              <CardContent className="px-2 pb-3">
                {windowAccounts.length > 0 ? (
                  <ReactECharts
                    option={childWindowChartOption}
                    style={{ height: 400, width: "100%" }}
                    notMerge
                    opts={{ renderer: "svg" }}
                  />
                ) : (
                  <p className="py-8 text-center text-xs text-muted-foreground">当前没有待付子层报酬</p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center gap-1.5">
                  <CardTitle className="text-sm font-semibold">先观察的待付账户</CardTitle>
                  <CarryCalcHelpButton
                    heading="先观察的待付账户 · 计算说明"
                    blocks={childWindowHelpBlocks(childRate)}
                    contentClassName="w-[28rem]"
                  />
                </div>
              </CardHeader>
              <CardContent className="p-0">
                <div className="max-h-[400px] overflow-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 z-10 bg-muted/95">
                      <tr className="border-b">
                        <th className="px-2 py-2 text-left text-xs font-medium text-muted-foreground whitespace-nowrap">账户</th>
                        <th className="px-2 py-2 text-right text-xs font-medium text-muted-foreground whitespace-nowrap">距高点</th>
                        <th className="px-2 py-2 text-right text-xs font-medium text-muted-foreground whitespace-nowrap">待付子层</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {windowAccounts.filter((row) => row.advice === "watch").sort((a, b) => b.unpaidCarry - a.unpaidCarry).map((row) => (
                        <tr key={row.account} className="hover:bg-muted/30">
                          <td className="px-2 py-2 text-xs whitespace-nowrap">{row.account}</td>
                          <td className="px-2 py-2 text-right tabular-nums text-xs whitespace-nowrap">{(row.drawdown * 100).toFixed(1)}%</td>
                          <td className="px-2 py-2 text-right tabular-nums text-xs whitespace-nowrap">{fmt(row.unpaidCarry)}</td>
                        </tr>
                      ))}
                      {windowAccounts.filter((row) => row.advice === "watch").length === 0 && (
                        <tr><td colSpan={3} className="px-2 py-4 text-center text-xs text-muted-foreground">当前没有需要先观察的待付账户</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center gap-1.5">
                <CardTitle className="text-sm font-semibold">账户支付一览</CardTitle>
                <CarryCalcHelpButton
                  heading="账户支付一览 · 计算说明"
                  blocks={accountPayPlanHelpBlocks()}
                  contentClassName="w-[28rem]"
                />
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <div className="max-h-[400px] overflow-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 z-10 bg-muted/95">
                      <tr className="border-b">
                        <th className="px-2 py-2 text-left text-xs font-medium text-muted-foreground whitespace-nowrap">账户</th>
                        <th className="px-2 py-2 text-right text-xs font-medium text-muted-foreground whitespace-nowrap">当前盈亏</th>
                        <th className="px-2 py-2 text-right text-xs font-medium text-muted-foreground whitespace-nowrap">距高点</th>
                        <th className="px-2 py-2 text-right text-xs font-medium text-muted-foreground whitespace-nowrap">回吐子层</th>
                        <th className="px-2 py-2 text-right text-xs font-medium text-muted-foreground whitespace-nowrap">待付子层</th>
                        <th className="px-2 py-2 text-left text-xs font-medium text-muted-foreground whitespace-nowrap">建议</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {payoffAccounts.map((row) => (
                        <tr key={row.account} className="hover:bg-muted/30">
                          <td className="px-2 py-2 text-xs whitespace-nowrap">{row.account}</td>
                          <td className="px-2 py-2 text-right tabular-nums text-xs whitespace-nowrap">{fmt(row.pnl)}</td>
                          <td className="px-2 py-2 text-right tabular-nums text-xs whitespace-nowrap">{(row.drawdown * 100).toFixed(1)}%</td>
                          <td className="px-2 py-2 text-right tabular-nums text-xs whitespace-nowrap">{row.givebackCarry > 0 ? fmt(row.givebackCarry) : "—"}</td>
                          <td className="px-2 py-2 text-right tabular-nums text-xs whitespace-nowrap">{row.unpaidCarry > 0 ? fmt(row.unpaidCarry) : "—"}</td>
                          <td className="px-2 py-2 text-xs whitespace-nowrap">{adviceLabel(row.advice)}</td>
                        </tr>
                      ))}
                      {payoffAccounts.length === 0 && (
                        <tr><td colSpan={6} className="px-2 py-4 text-center text-xs text-muted-foreground">暂无需要处理的账户</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
        </>
      )}
    </div>
  )
}
