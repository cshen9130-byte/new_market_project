"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import ReactECharts from "echarts-for-react"
import { ChartCalcHelpButton } from "@/app/ma/dashboard/private-funds/[beian_hao]/valuation/ChartCalcHelpButton"
import { fetchDabanJson } from "./daban-fetch"
import { THEME_TIER_NOTE } from "@/lib/ma/daban-hot-themes"
import type { DabanHotThemesPayload } from "@/lib/server/daban-hot-themes"

const HOT_THEME_HELP = [
  {
    title: "上面的累计线",
    paragraphs: [
      "打板等权是周频。每一周，把当周和上一周都有净值、且两次净值相隔不超过 12 天的产品，算出各自的周收益，再取平均。当周这样的产品不足 8 只时，该周收益记 0。累计线从 1 连乘这些周收益。",
      "全部策略改成每只产品一条线：从它第一次有净值的那周起归一为 1，缺净值的周把线断开。虚线是中证1000，从同一起点归一。",
    ],
  },
  {
    title: "下面的主线条",
    paragraphs: [
      "热度不是涨停家数。一个概念指数的日涨幅进入当天前 10，记一天热度；近 20 个交易日里至少 3 天热，才算一段活动。条上的数字是领涨概念指数在该段的涨幅。",
      "绝对主线：同一产业链至少 3 个概念的热度片段互相重叠，且领涨的那条不少于 30 个交易日、涨幅不少于 25%，合成一行。次级主线：没有这组联动，但单段不少于 25 个交易日且涨幅不少于 30%。涨幅不到 30% 的脉冲不画。全样本累计为负的记成假主线。",
    ],
  },
]

const ABSOLUTE = "#c62828"
const SECONDARY = "#f06292"
const FAKE = "#b8860b"
const INDEX = "#3d6f9c"
const TIER_COLOR = { absolute: ABSOLUTE, secondary: SECONDARY, fake: FAKE } as const
const LINE_TOP = 64
const LINE_HEIGHT = 400
const THEME_TOP = LINE_TOP + LINE_HEIGHT + 24
const CHART_BOTTOM = 104

type LineMode = "average" | "funds"

function modeClass(on: boolean, disabled = false): string {
  return [
    "rounded border px-2 py-1 text-xs transition-colors",
    on
      ? "border-red-400 bg-red-50 text-zinc-900 dark:border-red-700 dark:bg-red-950/40 dark:text-zinc-50"
      : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300",
    disabled ? "cursor-not-allowed opacity-40 hover:border-zinc-200" : "",
  ].join(" ")
}

function fundColor(index: number): string {
  const hue = Math.round((index * 137.508) % 360)
  return `hsl(${hue} 52% 40%)`
}

type AxisTipRow = {
  seriesName?: string
  marker?: string
  value?: unknown
  axisValue?: string | number
  axisValueLabel?: string
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char] ?? char)
}

function tipLevel(value: unknown): number | null {
  const level = Array.isArray(value) ? value[1] : value
  return typeof level === "number" && Number.isFinite(level) ? level : null
}

function tipDate(row: AxisTipRow): string {
  const raw = Array.isArray(row.value) ? row.value[0] : (row.axisValueLabel ?? row.axisValue)
  if (typeof raw === "string") {
    const match = raw.match(/\d{4}-\d{2}-\d{2}/)
    return match ? match[0] : raw.slice(0, 10)
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const date = new Date(raw)
    const month = String(date.getMonth() + 1).padStart(2, "0")
    const day = String(date.getDate()).padStart(2, "0")
    return `${date.getFullYear()}-${month}-${day}`
  }
  return ""
}

function formatAxisTip(params: AxisTipRow | AxisTipRow[]): string {
  const rows = (Array.isArray(params) ? params : [params]).filter((row) => row.seriesName)
  const bars = rows.filter((row) => Array.isArray(row.value) && row.value.length >= 4 && typeof row.value[3] === "string")
  if (bars.length && bars.length === rows.length) {
    return bars
      .map((row) => {
        const value = row.value as [string, number, string, string]
        return `${row.marker ?? ""}${escapeHtml(row.seriesName ?? "")}<br/>${value[0]} 至 ${value[2]}　${value[3]}`
      })
      .join("<br/>")
  }
  const ranked = rows
    .flatMap((row) => {
      const level = tipLevel(row.value)
      return level == null ? [] : [{ name: row.seriesName ?? "", marker: row.marker ?? "", level }]
    })
    .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name, "zh"))
  const lines = [tipDate(rows[0] ?? {})]
  for (const item of ranked) lines.push(`${item.marker}${escapeHtml(item.name)}　${item.level.toFixed(2)}`)
  return lines.filter(Boolean).join("<br/>")
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`
}

export function DabanHotThemesChart() {
  const [data, setData] = useState<DabanHotThemesPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<LineMode>("average")
  const chartRef = useRef<ReactECharts>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    fetchDabanJson<DabanHotThemesPayload>(
      "/ma/api/private-funds/market/strategy-environment/daban-themes",
      ctrl.signal,
      (json) => {
        if (ctrl.signal.aborted) return
        setData(json)
        setError(null)
      },
    ).catch((err: unknown) => {
      if (ctrl.signal.aborted) return
      setError(err instanceof Error ? err.message : "加载失败")
    })
    return () => ctrl.abort()
  }, [])

  const option = useMemo(() => (data ? buildOption(data, mode) : null), [data, mode])
  const height = THEME_TOP + Math.max(data?.themes.length ?? 0, 1) * 22 + 28 + CHART_BOTTOM

  function resetZoom() {
    const chart = chartRef.current?.getEchartsInstance()
    if (!chart) return
    chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 0, start: 0, end: 100 })
    chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 1, start: 0, end: 100 })
    chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 2, start: 0, end: 100 })
  }

  return (
    <section className="space-y-2">
      <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">热点题材</h2>
      {error && <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
      {!data && !error && <div className="flex h-40 items-center text-sm text-zinc-500">正在计算打板等权和题材主线…</div>}
      {data && option && (
        <div className="rounded-xl border border-border/60 bg-white p-3 shadow-sm">
          <div className="mb-2 flex items-center justify-end gap-1.5">
            <ChartCalcHelpButton heading="热点题材" align="end" blocks={HOT_THEME_HELP} />
            <span className="text-xs text-zinc-400">曲线</span>
            <button type="button" aria-pressed={mode === "average"} onClick={() => setMode("average")} className={modeClass(mode === "average")}>
              平均线
            </button>
            <button
              type="button"
              aria-pressed={mode === "funds"}
              disabled={!data.funds?.length}
              title={data.funds?.length ? "每只打板产品一条累计线" : "没有足够的单产品净值"}
              onClick={() => setMode("funds")}
              className={modeClass(mode === "funds", !data.funds?.length)}
            >
              全部策略
            </button>
            <button
              type="button"
              onClick={resetZoom}
              title="滚轮缩放时间，拖动底部滑块移动窗口，按住 Shift 再滚轮缩放净值"
              className={modeClass(false)}
            >
              还原
            </button>
          </div>
          <ReactECharts ref={chartRef} key={mode} option={option} style={{ height, width: "100%" }} notMerge lazyUpdate />
          <p className="mt-2 text-xs leading-5 text-zinc-500">
            {THEME_TIER_NOTE}
            {mode === "average"
              ? `打板是周频等权，当周连续有净值的产品不足 8 只时该周收益记 0。样本 ${data.fundCount} 只。`
              : `每条线是一只打板产品的周频累计净值，从它第一次有净值的那周起归一为 1。缺净值的周把线断开。共 ${data.funds?.length ?? 0} 只。悬停按净值从高到低列出产品名。中证1000仍是虚线。`}
          </p>
          {data.themes
            .filter((theme) => theme.tier === "absolute" && theme.detail)
            .map((theme) => (
              <p key={theme.name} className="text-xs leading-5 text-zinc-500">
                {theme.name} 的联动概念：{theme.detail}
              </p>
            ))}
          {data.themeNote && <p className="mt-1 text-xs text-zinc-500">{data.themeNote}</p>}
        </div>
      )}
    </section>
  )
}

function averageLineSeries(data: DabanHotThemesPayload) {
  return {
    name: "打板等权累计",
    type: "line" as const,
    xAxisIndex: 0,
    yAxisIndex: 0,
    showSymbol: false,
    z: 3,
    data: data.line.map((point) => [point.date, Number(point.level.toFixed(4))]),
    lineStyle: { color: ABSOLUTE, width: 2 },
    itemStyle: { color: ABSOLUTE },
    endLabel: {
      show: true,
      formatter: (params: { value: [string, number] }) => Number(params.value[1]).toFixed(2),
      color: ABSOLUTE,
      fontSize: 11,
    },
  }
}

function fundLineSeries(data: DabanHotThemesPayload) {
  const dates = data.line.map((point) => point.date)
  return (data.funds ?? []).flatMap((fund, index) => {
    if (fund.levels.length !== dates.length) return []
    const color = fundColor(index)
    return [
      {
        name: fund.name,
        type: "line" as const,
        xAxisIndex: 0,
        yAxisIndex: 0,
        showSymbol: false,
        connectNulls: false,
        z: 2,
        data: fund.levels.map((level, i) => [dates[i], level]),
        lineStyle: { color, width: 1, opacity: 0.85 },
        itemStyle: { color },
        emphasis: { focus: "none" as const, lineStyle: { width: 1.6, opacity: 1 } },
      },
    ]
  })
}

function buildOption(data: DabanHotThemesPayload, mode: LineMode) {
  const themes = data.themes
  const names = themes.map((theme) => theme.name)
  const hasThemes = names.length > 0
  const bars: { value: [string, number, string, string]; itemStyle: { color: string } }[] = []
  themes.forEach((theme, index) => {
    for (const segment of theme.segments) {
      bars.push({
        value: [segment.start, index, segment.end, pct(segment.ret)],
        itemStyle: { color: TIER_COLOR[theme.tier] },
      })
    }
  })

  return {
    animation: false,
    backgroundColor: "#fff",
    title: {
      text: "全部大题材主线片段与打板累计收益",
      left: "center",
      top: 4,
      textStyle: { fontSize: 16, fontWeight: 600, color: "#18181b" },
      subtext: `${data.start} 至 ${data.end}`,
      subtextStyle: { fontSize: 11, color: "#71717a" },
      itemGap: 6,
    },
    legend: {
      bottom: 52,
      itemWidth: 16,
      itemHeight: 8,
      textStyle: { fontSize: 11, color: "#3f3f46" },
      data: [
        { name: "绝对主线", icon: "roundRect", itemStyle: { color: ABSOLUTE } },
        { name: "次级主线", icon: "roundRect", itemStyle: { color: SECONDARY } },
        { name: "假主线", icon: "roundRect", itemStyle: { color: FAKE } },
        ...(mode === "average" ? [{ name: "打板等权累计" }] : []),
        { name: "中证1000累计" },
      ],
    },
    dataZoom: [
      {
        type: "inside",
        xAxisIndex: [0, 1],
        filterMode: "none",
        zoomOnMouseWheel: true,
        moveOnMouseMove: true,
        moveOnMouseWheel: false,
      },
      {
        type: "inside",
        yAxisIndex: 0,
        filterMode: "none",
        zoomOnMouseWheel: "shift",
        moveOnMouseMove: false,
        moveOnMouseWheel: false,
      },
      {
        type: "slider",
        xAxisIndex: [0, 1],
        filterMode: "none",
        height: 18,
        bottom: 8,
        borderColor: "#e4e4e7",
        backgroundColor: "#f4f4f5",
        fillerColor: "rgba(24,24,27,0.08)",
        handleStyle: { color: "#3f3f46" },
        textStyle: { color: "#71717a", fontSize: 10 },
        dataBackground: {
          lineStyle: { color: ABSOLUTE, width: 1 },
          areaStyle: { color: "rgba(198,40,40,0.12)" },
        },
      },
    ],
    grid: [
      { left: 118, right: 56, top: LINE_TOP, height: LINE_HEIGHT },
      { left: 118, right: 56, top: THEME_TOP, bottom: CHART_BOTTOM },
    ],
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "line" },
      confine: true,
      enterable: true,
      extraCssText: "max-height: 320px; overflow-y: auto;",
      formatter: formatAxisTip,
    },
    xAxis: [
      {
        type: "time",
        gridIndex: 0,
        min: data.start,
        max: data.end,
        axisLabel: { color: "#71717a", hideOverlap: true },
        splitLine: { show: true, lineStyle: { color: "#f4f4f5" } },
      },
      {
        type: "time",
        gridIndex: 1,
        min: data.start,
        max: data.end,
        axisLabel: { color: "#71717a", hideOverlap: true },
        splitLine: { show: true, lineStyle: { color: "#f4f4f5" } },
      },
    ],
    yAxis: [
      {
        type: "value",
        gridIndex: 0,
        scale: true,
        axisLabel: { color: "#71717a" },
        splitLine: { lineStyle: { color: "#f4f4f5" } },
        name: "累计净值",
        nameTextStyle: { color: "#a1a1aa", fontSize: 11 },
      },
      {
        type: "category",
        gridIndex: 1,
        data: hasThemes ? names : [" "],
        inverse: true,
        axisLabel: {
          fontSize: 11,
          color: (name: string) => TIER_COLOR[themes.find((theme) => theme.name === name)?.tier ?? "secondary"],
        },
        axisTick: { show: false },
        splitLine: { show: true, lineStyle: { color: "#f4f4f5" } },
      },
    ],
    series: [
      ...(mode === "funds" ? fundLineSeries(data) : [averageLineSeries(data)]),
      {
        name: "中证1000累计",
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        showSymbol: false,
        z: 4,
        data: data.line.flatMap((point) => (point.indexLevel == null ? [] : [[point.date, Number(point.indexLevel.toFixed(4))]])),
        lineStyle: { color: INDEX, width: 1.5, type: "dashed" },
        itemStyle: { color: INDEX },
        emphasis: { focus: "none" as const },
        endLabel: {
          show: true,
          formatter: (params: { value: [string, number] }) => Number(params.value[1]).toFixed(2),
          color: INDEX,
          fontSize: 11,
        },
      },
      {
        name: "绝对主线",
        type: "custom",
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: bars.filter((bar) => bar.itemStyle.color === ABSOLUTE),
        renderItem,
        encode: { x: [0, 2], y: 1 },
      },
      {
        name: "次级主线",
        type: "custom",
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: bars.filter((bar) => bar.itemStyle.color === SECONDARY),
        renderItem,
        encode: { x: [0, 2], y: 1 },
      },
      {
        name: "假主线",
        type: "custom",
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: bars.filter((bar) => bar.itemStyle.color === FAKE),
        renderItem,
        encode: { x: [0, 2], y: 1 },
      },
    ],
  }
}

function renderItem(
  params: { coordSys: { x: number; y: number; width: number; height: number } },
  api: {
    value: (dim: number) => string | number
    coord: (val: [string | number, number]) => number[]
    size: (val: [number, number]) => number[]
    style: (extra?: object) => object
  },
) {
  const start = api.coord([api.value(0), api.value(1) as number])
  const end = api.coord([api.value(2) as string, api.value(1) as number])
  const height = Math.max(6, api.size([0, 1])[1] * 0.55)
  const x = start[0]
  const width = Math.max(end[0] - start[0], 2)
  const y = start[1] - height / 2
  const clipped = clipRect(x, y, width, height, params.coordSys)
  if (!clipped) return
  return {
    type: "group",
    children: [
      { type: "rect", shape: clipped, style: api.style() },
      {
        type: "text",
        style: {
          text: String(api.value(3) ?? ""),
          x: Math.min(clipped.x + clipped.width + 4, params.coordSys.x + params.coordSys.width - 28),
          y: start[1],
          fill: "#3f3f46",
          fontSize: 10,
          align: "left",
          verticalAlign: "middle",
        },
      },
    ],
  }
}

function clipRect(
  x: number,
  y: number,
  width: number,
  height: number,
  box: { x: number; y: number; width: number; height: number },
) {
  const x2 = Math.min(x + width, box.x + box.width)
  const y2 = Math.min(y + height, box.y + box.height)
  const x1 = Math.max(x, box.x)
  const y1 = Math.max(y, box.y)
  if (x2 <= x1 || y2 <= y1) return null
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
}
