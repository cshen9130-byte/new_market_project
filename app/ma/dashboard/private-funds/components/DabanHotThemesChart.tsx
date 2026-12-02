"use client"

import { useEffect, useMemo, useState } from "react"
import ReactECharts from "echarts-for-react"
import { THEME_TIER_NOTE } from "@/lib/ma/daban-hot-themes"
import type { DabanHotThemesPayload } from "@/lib/server/daban-hot-themes"

const ABSOLUTE = "#c62828"
const SECONDARY = "#f06292"
const FAKE = "#b8860b"
const INDEX = "#3d6f9c"
const TIER_COLOR = { absolute: ABSOLUTE, secondary: SECONDARY, fake: FAKE } as const

function pct(value: number): string {
  return `${Math.round(value * 100)}%`
}

export function DabanHotThemesChart() {
  const [data, setData] = useState<DabanHotThemesPayload | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    fetch("/ma/api/private-funds/market/strategy-environment/daban-themes", { signal: ctrl.signal, cache: "no-store" })
      .then(async (res) => {
        const json = await res.json()
        if (!res.ok) throw new Error(typeof json?.error === "string" ? json.error : "加载失败")
        setData(json as DabanHotThemesPayload)
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return
        setError(err instanceof Error ? err.message : "加载失败")
      })
    return () => ctrl.abort()
  }, [])

  const option = useMemo(() => (data ? buildOption(data) : null), [data])
  const height = 280 + Math.max(data?.themes.length ?? 0, 1) * 22 + 92

  return (
    <section className="space-y-2">
      <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">热点题材</h2>
      {error && <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
      {!data && !error && <div className="flex h-40 items-center text-sm text-zinc-500">正在计算打板等权和题材主线…</div>}
      {data && option && (
        <div className="rounded-xl border border-border/60 bg-white p-3 shadow-sm">
          <ReactECharts option={option} style={{ height, width: "100%" }} notMerge lazyUpdate />
          <p className="mt-2 text-xs leading-5 text-zinc-500">
            {THEME_TIER_NOTE}打板是周频等权，当周连续有净值的产品不足 8 只时该周收益记 0。样本 {data.fundCount} 只。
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

function buildOption(data: DabanHotThemesPayload) {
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
      bottom: 28,
      itemWidth: 16,
      itemHeight: 8,
      textStyle: { fontSize: 11, color: "#3f3f46" },
      data: [
        { name: "绝对主线", icon: "roundRect", itemStyle: { color: ABSOLUTE } },
        { name: "次级主线", icon: "roundRect", itemStyle: { color: SECONDARY } },
        { name: "假主线", icon: "roundRect", itemStyle: { color: FAKE } },
        { name: "打板等权累计" },
        { name: "中证1000累计" },
      ],
    },
    grid: [
      { left: 118, right: 56, top: 64, height: 180 },
      { left: 118, right: 56, top: 268, bottom: 78 },
    ],
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "line" },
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
      {
        name: "打板等权累计",
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        showSymbol: false,
        data: data.line.map((point) => [point.date, Number(point.level.toFixed(4))]),
        lineStyle: { color: ABSOLUTE, width: 2 },
        itemStyle: { color: ABSOLUTE },
        endLabel: {
          show: true,
          formatter: (params: { value: [string, number] }) => Number(params.value[1]).toFixed(2),
          color: ABSOLUTE,
          fontSize: 11,
        },
      },
      {
        name: "中证1000累计",
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        showSymbol: false,
        data: data.line.flatMap((point) => (point.indexLevel == null ? [] : [[point.date, Number(point.indexLevel.toFixed(4))]])),
        lineStyle: { color: INDEX, width: 1.5, type: "dashed" },
        itemStyle: { color: INDEX },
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
