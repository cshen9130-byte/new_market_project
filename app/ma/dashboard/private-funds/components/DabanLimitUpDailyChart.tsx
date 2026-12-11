"use client"

import { useEffect, useMemo, useState } from "react"
import ReactECharts from "echarts-for-react"
import { ChartCalcHelpButton } from "@/app/ma/dashboard/private-funds/[beian_hao]/valuation/ChartCalcHelpButton"
import { fetchDabanJson } from "./daban-fetch"

const LIMIT_UP_HELP = [
  {
    title: "上栏",
    paragraphs: [
      "每个交易日收盘仍封在涨停的 A 股家数，按东财涨停池的收盘口径。没有涨停名单的日期画成灰色竖带，不补数。之后的交易日按同样口径每天补上。",
    ],
  },
  {
    title: "中栏题材",
    paragraphs: [
      "把当天涨停股按东财概念的静态归属计数。一只股票可以属于多个概念，各概念分别加。去掉股东户数增减、增减持计划、微盘股这类风格或事件标签。",
      "当天家数最多的概念画在它自己的行上。并列第一的都标出。出现不足 3 个交易日的概念并进「其他题材」。",
    ],
  },
  {
    title: "下栏行业",
    paragraphs: ["同一天的涨停股再按申万一级行业计数，画出家数最多的行业。并列第一的都标出。"],
  },
]

const BAR = "#c62828"
const THEME = "#d84343"
const INDUSTRY = "#3d6f9c"
const OTHER = "#bdbdbd"
const GAP = "rgba(113,113,122,0.10)"
const MIN_LEADER_DAYS = 3
const COUNT_TOP = 56
const COUNT_HEIGHT = 220
const THEME_TOP = COUNT_TOP + COUNT_HEIGHT + 36
const THEME_ROW = 20
const INDUSTRY_ROW = 20
const PANEL_GAP = 40
const BOTTOM = 64
const OTHER_LABEL = "其他题材"

type Day = {
  date: string
  count: number
  industry: string[]
  industryCount: number | null
  theme: string[]
  themeCount: number | null
  theme2: string[]
  theme2Count: number | null
  theme3: string[]
  theme3Count: number | null
}

type Payload = {
  start: string
  chartEnd: string
  days: Day[]
  themeOrder: string[]
  industryOrder: string[]
  gaps: [string, string][]
}

type TipRow = { seriesName?: string; marker?: string; value?: unknown; axisValueLabel?: string; axisValue?: string | number }

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char] ?? char)
}

function dayMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`)
}

function addDays(date: string | number, n: number): number {
  const base = typeof date === "number" ? date : dayMs(date.slice(0, 10))
  return base + n * 86400000
}

function axisDate(row: TipRow): string {
  const raw = row.axisValueLabel ?? row.axisValue
  if (typeof raw === "number") return new Date(raw).toISOString().slice(0, 10)
  if (typeof raw === "string") {
    const m = raw.match(/\d{4}-\d{2}-\d{2}/)
    if (m) return m[0]
  }
  return ""
}

function joinNames(names: string[], count: number | null): string {
  if (!names.length) return "—"
  return `${names.join(" / ")}${count == null ? "" : `（${count} 家）`}`
}

export function DabanLimitUpDailyChart() {
  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    fetchDabanJson<Payload>("/ma/api/private-funds/market/strategy-environment/daban-limit-up-daily", ctrl.signal, (json) => {
      if (ctrl.signal.aborted) return
      setData(json)
      setError(null)
    }).catch((err: unknown) => {
      if (ctrl.signal.aborted) return
      setError(err instanceof Error ? err.message : "加载失败")
    })
    return () => ctrl.abort()
  }, [])

  const built = useMemo(() => (data ? buildOption(data) : null), [data])

  return (
    <section className="space-y-2">
      {error && <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
      {!data && !error && <div className="flex h-24 items-center text-sm text-zinc-500">正在读取每日涨停与题材归属…</div>}
      {built && (
        <div className="relative rounded-xl border border-border/60 bg-white p-3 shadow-sm">
          <div className="absolute right-3 top-3 z-10">
            <ChartCalcHelpButton heading="每日涨停" align="end" blocks={LIMIT_UP_HELP} />
          </div>
          <ReactECharts option={built.option} style={{ height: built.height, width: "100%" }} notMerge lazyUpdate />
          <p className="mt-2 text-xs leading-5 text-zinc-500">
            上栏是每天收盘涨停的 A 股家数。中栏标出当天涨停股最集中的概念题材，下栏标出最集中的申万一级行业；一只股票可以属于多个题材，各题材分别计数，并列第一的都标出。
            题材用东财概念的静态归属，已去掉股东户数增减、增减持计划、微盘股这类风格或事件标签。
            {data.gaps.length
              ? `灰色竖带是没有涨停名单的日期：${data.gaps.map(([a, b]) => (a === b ? a : `${a} 至 ${b}`)).join("、")}，没有补数。`
              : "灰色竖带表示没有涨停名单的日期。"}
            之后的交易日会从日行情里按同样的收盘封板口径补上，每天更新。
          </p>
        </div>
      )}
    </section>
  )
}

function leaderRows(order: string[], pick: (day: Day) => string[], days: Day[], minDays: number) {
  const counts = new Map<string, number>()
  for (const day of days) for (const name of new Set(pick(day))) counts.set(name, (counts.get(name) ?? 0) + 1)
  const kept = order.filter((name) => (counts.get(name) ?? 0) >= minDays)
  const keptSet = new Set(kept)
  const hasOther = order.some((name) => !keptSet.has(name) && (counts.get(name) ?? 0) > 0)
  return { rows: hasOther ? [...kept, OTHER_LABEL] : kept, kept: keptSet }
}

function buildOption(data: Payload) {
  const days = [...data.days].sort((a, b) => a.date.localeCompare(b.date))
  const byDate = new Map(days.map((day) => [day.date, day]))
  const themes = leaderRows(data.themeOrder, (d) => d.theme, days, MIN_LEADER_DAYS)
  const industries = leaderRows(data.industryOrder, (d) => d.industry, days, 1)
  industries.rows = industries.rows.filter((name) => name !== OTHER_LABEL)

  const themeTop = THEME_TOP
  const themeHeight = Math.max(themes.rows.length, 1) * THEME_ROW
  const industryTop = themeTop + themeHeight + PANEL_GAP
  const industryHeight = Math.max(industries.rows.length, 1) * INDUSTRY_ROW
  const height = industryTop + industryHeight + BOTTOM

  const blocks = (rows: string[], kept: Set<string>, pick: (day: Day) => string[]) => {
    const out: { value: [string, string, number]; itemStyle: { color: string } }[] = []
    for (const day of days) {
      const names = new Set(pick(day))
      const placed = new Set<string>()
      for (const name of names) {
        const row = kept.has(name) ? name : OTHER_LABEL
        if (!rows.includes(row) || placed.has(row)) continue
        placed.add(row)
        out.push({ value: [day.date, row, day.count], itemStyle: { color: row === OTHER_LABEL ? OTHER : THEME } })
      }
    }
    return out
  }

  const gapAreas = data.gaps.map(([a, b]) => [{ xAxis: a, itemStyle: { color: GAP } }, { xAxis: addDays(b, 1) }])

  const xAxis = (gridIndex: number, showLabel: boolean) => ({
    type: "time" as const,
    gridIndex,
    min: data.start,
    max: addDays(data.chartEnd, 1),
    axisLabel: { show: showLabel, color: "#71717a", hideOverlap: true },
    axisTick: { show: showLabel },
    splitLine: { show: true, lineStyle: { color: "#f4f4f5" } },
  })

  const categoryAxis = (gridIndex: number, rows: string[], name: string) => ({
    type: "category" as const,
    gridIndex,
    data: rows.length ? rows : [" "],
    inverse: true,
    axisLabel: { fontSize: 11, color: "#3f3f46", interval: 0 },
    axisTick: { show: false },
    splitLine: { show: true, lineStyle: { color: "#f4f4f5" } },
    name,
    nameLocation: "end" as const,
    nameTextStyle: { color: "#a1a1aa", fontSize: 11, align: "right" as const },
  })

  const option = {
    animation: false,
    backgroundColor: "#fff",
    title: [
      {
        text: "每日涨停家数与涨停股最集中的题材、行业",
        left: "center",
        top: 4,
        textStyle: { fontSize: 16, fontWeight: 600, color: "#18181b" },
        subtext: `${days[0]?.date ?? data.start} 至 ${days[days.length - 1]?.date ?? data.chartEnd}`,
        subtextStyle: { fontSize: 11, color: "#71717a" },
        itemGap: 6,
      },
    ],
    grid: [
      { left: 118, right: 56, top: COUNT_TOP, height: COUNT_HEIGHT },
      { left: 118, right: 56, top: themeTop, height: themeHeight },
      { left: 118, right: 56, top: industryTop, height: industryHeight },
    ],
    axisPointer: { link: [{ xAxisIndex: [0, 1, 2] }] },
    tooltip: {
      trigger: "axis" as const,
      axisPointer: { type: "line" as const },
      confine: true,
      formatter: (params: TipRow | TipRow[]) => {
        const rows = Array.isArray(params) ? params : [params]
        const date = axisDate(rows[0] ?? {})
        const day = byDate.get(date)
        if (!day) return `${date}<br/>当日无涨停名单`
        return [
          date,
          `涨停家数　${day.count}`,
          `最多题材　${escapeHtml(joinNames(day.theme, day.themeCount))}`,
          `第二题材　${escapeHtml(joinNames(day.theme2, day.theme2Count))}`,
          `第三题材　${escapeHtml(joinNames(day.theme3, day.theme3Count))}`,
          `最多行业　${escapeHtml(joinNames(day.industry, day.industryCount))}`,
        ].join("<br/>")
      },
    },
    dataZoom: [
      { type: "inside", xAxisIndex: [0, 1, 2], filterMode: "none", zoomOnMouseWheel: true, moveOnMouseMove: true, moveOnMouseWheel: false },
      {
        type: "slider",
        xAxisIndex: [0, 1, 2],
        filterMode: "none",
        height: 18,
        bottom: 8,
        borderColor: "#e4e4e7",
        backgroundColor: "#f4f4f5",
        fillerColor: "rgba(24,24,27,0.08)",
        handleStyle: { color: "#3f3f46" },
        textStyle: { color: "#71717a", fontSize: 10 },
      },
    ],
    xAxis: [xAxis(0, false), xAxis(1, false), xAxis(2, true)],
    yAxis: [
      {
        type: "value" as const,
        gridIndex: 0,
        min: 0,
        axisLabel: { color: "#71717a" },
        splitLine: { lineStyle: { color: "#f4f4f5" } },
        name: "涨停家数",
        nameTextStyle: { color: "#a1a1aa", fontSize: 11 },
      },
      categoryAxis(1, themes.rows, "题材"),
      categoryAxis(2, industries.rows, "行业"),
    ],
    series: [
      {
        name: "涨停家数",
        type: "bar" as const,
        xAxisIndex: 0,
        yAxisIndex: 0,
        barMaxWidth: 6,
        data: days.map((day) => [day.date, day.count]),
        itemStyle: { color: BAR },
        markArea: { silent: true, data: gapAreas },
      },
      {
        name: "当日涨停最多的题材",
        type: "custom" as const,
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: blocks(themes.rows, themes.kept, (d) => d.theme),
        renderItem,
        encode: { x: 0, y: 1 },
        markArea: { silent: true, data: gapAreas },
      },
      {
        name: "当日涨停最多的行业",
        type: "custom" as const,
        xAxisIndex: 2,
        yAxisIndex: 2,
        data: blocks(industries.rows, industries.kept, (d) => d.industry).map((b) => ({
          ...b,
          itemStyle: { color: INDUSTRY },
        })),
        renderItem,
        encode: { x: 0, y: 1 },
        markArea: { silent: true, data: gapAreas },
      },
    ],
  }
  return { option, height }
}

function renderItem(
  _params: unknown,
  api: {
    value: (dim: number) => string | number
    coord: (val: [string | number, string | number]) => number[]
    size: (val: [number, number]) => number[]
    visual: (key: string) => string
  },
) {
  const date = api.value(0)
  const row = api.value(1)
  const center = api.coord([date, row])
  const dayWidth = Math.abs(api.coord([addDays(date, 1), row])[0] - center[0])
  const width = Math.max(2, dayWidth * 0.9)
  const rowHeight = Math.max(4, api.size([0, 1])[1] * 0.62)
  return {
    type: "rect",
    shape: { x: center[0] - width / 2, y: center[1] - rowHeight / 2, width, height: rowHeight },
    style: { fill: api.visual("color") },
  }
}
