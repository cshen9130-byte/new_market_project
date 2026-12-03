"use client"

import { useMemo } from "react"
import ReactECharts from "echarts-for-react"
import { Download } from "lucide-react"
import { ChartCalcHelpButton } from "./ChartCalcHelpButton"

export type ProductScaleTrendData = {
  dates: string[]
  values: number[]
  has_data: boolean
  point_count: number
}

type Props = {
  data: ProductScaleTrendData | null
  displayName: string
  fromDate?: string
  toDate?: string
  loading?: boolean
}

const LINE_COLOR = "#ef4444"

function fmtYuan(n: number): string {
  return `${n.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} 元`
}

function axisScale(maxAbs: number): { divisor: number; unit: string } {
  if (maxAbs >= 100_000_000) return { divisor: 100_000_000, unit: "亿元" }
  if (maxAbs >= 10_000) return { divisor: 10_000, unit: "万元" }
  return { divisor: 1, unit: "元" }
}

export function ProductScaleTrendPanel({
  data,
  displayName,
  fromDate,
  toDate,
  loading,
}: Props) {
  const dates = data?.dates ?? []
  const values = data?.values ?? []
  const points = useMemo(() => {
    const rows: Array<{ date: string; value: number }> = []
    const n = Math.min(dates.length, values.length)
    for (let i = 0; i < n; i++) {
      const value = values[i]
      if (value > 1000) rows.push({ date: dates[i], value })
    }
    return rows
  }, [dates, values])

  const option = useMemo(() => {
    if (points.length === 0) return {}
    const maxAbs = Math.max(...points.map((p) => p.value))
    const { divisor, unit } = axisScale(maxAbs)
    return {
      color: [LINE_COLOR],
      tooltip: {
        trigger: "axis",
        formatter: (params: Array<{ axisValue: string; value: number }>) => {
          const p = Array.isArray(params) ? params[0] : null
          if (!p) return ""
          const yuan = typeof p.value === "number" ? p.value * divisor : 0
          return `${p.axisValue}<br/>产品总规模: ${fmtYuan(yuan)}`
        },
      },
      legend: {
        top: 0,
        itemWidth: 14,
        itemHeight: 8,
        textStyle: { fontSize: 12, color: "#666" },
        data: ["产品总规模"],
      },
      grid: { left: 64, right: 16, top: 40, bottom: 28 },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: points.map((p) => p.date),
        axisLabel: { fontSize: 11, color: "#888" },
        axisLine: { lineStyle: { color: "#e4e4e7" } },
      },
      yAxis: {
        type: "value",
        name: unit,
        nameTextStyle: { fontSize: 11, color: "#888" },
        scale: true,
        axisLabel: {
          formatter: (v: number) =>
            divisor === 1
              ? v.toLocaleString("zh-CN", { maximumFractionDigits: 0 })
              : v.toLocaleString("zh-CN", { maximumFractionDigits: 2 }),
          fontSize: 11,
          color: "#888",
        },
        splitLine: { lineStyle: { color: "#f4f4f5" } },
      },
      series: [
        {
          type: "line" as const,
          name: "产品总规模",
          smooth: true,
          showSymbol: points.length < 24,
          symbolSize: 6,
          lineStyle: { width: 2, color: LINE_COLOR },
          itemStyle: { color: LINE_COLOR },
          areaStyle: { color: LINE_COLOR, opacity: 0.08 },
          data: points.map((p) => +(p.value / divisor).toFixed(4)),
        },
      ],
    }
  }, [points])

  function handleExportCsv() {
    if (points.length === 0) return
    const lines = [
      "日期,产品总规模(元)",
      ...points.map((p) => `${p.date},${p.value.toFixed(2)}`),
    ]
    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" })
    const a = document.createElement("a")
    a.href = URL.createObjectURL(blob)
    a.download = `${displayName}_产品总规模变化_${fromDate ?? points[0].date}_${toDate ?? points.at(-1)?.date}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const showChart = points.length > 0

  return (
    <div className="bg-white rounded-lg border border-zinc-100 shadow-sm overflow-hidden mb-4">
      <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-50">
        <div>
          <div className="flex items-center gap-1">
            <div className="text-red-500 font-semibold text-sm">产品总规模变化</div>
            <ChartCalcHelpButton
              heading="产品总规模变化 · 计算说明"
              blocks={[
                {
                  title: "每个点",
                  paragraphs: [
                    "取该产品自己估值表上的基金资产净值，也就是产品总规模。同一估值日有多份表时用较新的一份。",
                  ],
                  formula: "产品总规模 = 估值表基金资产净值",
                },
                {
                  title: "不含持仓规模",
                  paragraphs: [
                    "不是上层组合里这笔持仓的市值，也不是持仓明细市值加总。",
                  ],
                },
              ]}
            />
          </div>
          {fromDate && toDate && (
            <div className="text-zinc-400 text-xs mt-0.5">
              {fromDate} ～ {toDate}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={handleExportCsv}
          disabled={!showChart}
          className="p-1.5 rounded text-zinc-400 hover:text-zinc-600 hover:bg-zinc-50 transition-colors disabled:opacity-40"
          title="导出"
        >
          <Download className="h-4 w-4" />
        </button>
      </div>

      {loading && (
        <div className="h-[300px] flex items-center justify-center text-sm text-zinc-400">
          加载产品总规模…
        </div>
      )}

      {!loading && !showChart && (
        <div className="h-[300px] flex flex-col items-center justify-center text-sm text-zinc-500 gap-2 px-6 text-center">
          <p className="font-medium text-zinc-700">暂无产品总规模</p>
          <p className="text-xs text-zinc-400 leading-relaxed max-w-lg">
            所选区间内没有该产品自身估值表的基金资产净值。总规模不取持仓市值。
          </p>
        </div>
      )}

      {!loading && showChart && (
        <div className="px-2 pb-2">
          <ReactECharts option={option} style={{ height: 300 }} notMerge />
        </div>
      )}
    </div>
  )
}
