"use client"

import { useEffect, useMemo, useState } from "react"
import ReactECharts from "echarts-for-react"
import { ChartCalcHelpButton, type ChartCalcHelpBlock } from "@/app/ma/dashboard/private-funds/[beian_hao]/valuation/ChartCalcHelpButton"
import type { DabanFundMainlinePayload, FundMainlineFund } from "@/lib/server/daban-fund-mainline"
import type { MainlineBand } from "@/lib/ma/daban-fund-mainline"
import { fetchDabanJson } from "./daban-fetch"

const HELP: ChartCalcHelpBlock[] = [
  {
    title: "每张图一只产品",
    paragraphs: [
      "累计净值从这只产品自己的第一条净值归一到 1。色块是全市场的主线时段，不是这只产品的持仓。",
    ],
  },
  {
    title: "主线怎么筛出来",
    paragraphs: [
      "色块只留涨停家数冲得高、或者连板高度够的主线，并且只盖住冲得最高的那一两周。九条主线是信创·软件、金融科技、华为链、机器人、AI算力、内需消费、军工·航天、半导体、新能源。某一天主线里涨停达到 16 家算一天冲高，一段里最高要到 20 家；这样的日子至少连着 3 天，只有 2 天的要当天超过 28 家。某条主线里出现连着多天的 8 板龙头，也会单独盖上这几天，哪怕当天别的题材涨停家数更多。已经有连板数据的日子里，最高不到 6 板的冲高不再铺色块。涨停按收盘封板计，包含 5%、10%、20%、30% 四档。2024 年 9 月之后才有每天的涨停题材，更早画不出来。",
    ],
  },
  {
    title: "悬停",
    paragraphs: [
      "停在某一天，列出这段主线里高度达到 8 的股票，最多 5 只。高度是这一轮行情里收盘刚好打在涨停价上的天数，一轮到收盘从最高价回撤 20% 结束。5%、10%、20%、30% 都算。",
    ],
  },
]

type PaintedBand = MainlineBand & { color: string }

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char] ?? char)
}

function signed(value: number): string {
  const pct = value * 100
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`
}

function dayKey(raw: string | number | undefined): string {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const date = new Date(raw)
    const month = String(date.getMonth() + 1).padStart(2, "0")
    const day = String(date.getDate()).padStart(2, "0")
    return `${date.getFullYear()}-${month}-${day}`
  }
  if (typeof raw === "string") {
    const match = raw.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
    if (match) return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`
  }
  return ""
}

function nextDay(ymd: string): string {
  const time = Date.parse(`${ymd}T00:00:00Z`)
  if (!Number.isFinite(time)) return ymd
  return new Date(time + 86_400_000).toISOString().slice(0, 10)
}

function clipBands(bands: PaintedBand[], start: string, end: string): PaintedBand[] {
  return bands.flatMap((band) => {
    if (band.end < start || band.start > end) return []
    const from = band.start < start ? start : band.start
    const to = band.end > end ? end : band.end
    const days = band.days.filter((day) => day.date >= start && day.date <= end)
    return [{ ...band, start: from, end: to, days }]
  })
}

function buildOption(fund: FundMainlineFund, bands: PaintedBand[]) {
  const clipped = clipBands(bands, fund.start, fund.end)
  const bandKey = (band: PaintedBand) => `${band.name}|${band.start}|${band.end}`
  const leaders = new Map(clipped.map((band) => [bandKey(band), new Map(band.days.map((day) => [day.date, day.leaders]))]))
  return {
    animation: false,
    backgroundColor: "#fff",
    grid: { left: 52, right: 18, top: 28, bottom: 36 },
    tooltip: {
      trigger: "axis" as const,
      confine: true,
      enterable: true,
      extraCssText: "max-width: 28rem; max-height: 280px; overflow-y: auto; white-space: normal;",
      formatter: (params: { axisValueLabel?: string; axisValue?: string | number; value?: unknown } | { axisValueLabel?: string; axisValue?: string | number; value?: unknown }[]) => {
        const row = Array.isArray(params) ? params[0] : params
        const date = dayKey(row?.axisValueLabel) || dayKey(row?.axisValue)
        const value = Array.isArray(row?.value) ? Number(row.value[1]) : Number.NaN
        const lines = [`<div style="font-weight:600;color:#18181b">${escapeHtml(date)}</div>`]
        if (Number.isFinite(value)) lines.push(`累计净值 ${value.toFixed(4)}`)
        for (const band of clipped) {
          if (date < band.start || date > band.end) continue
          const byDate = leaders.get(bandKey(band))
          let dayLeaders = byDate?.get(date) ?? []
          if (!dayLeaders.length && byDate) {
            let nearest: typeof dayLeaders = []
            for (const [day, items] of byDate) {
              if (day > date) break
              if (items.length) nearest = items
            }
            dayLeaders = nearest.length ? nearest : [...byDate.values()][0] ?? []
          }
          const text = dayLeaders.length
            ? dayLeaders.map((item) => `${item.name}(${item.boards}板)`).join("、")
            : band.maxBoards >= 4
              ? `最高 ${band.maxBoards} 板`
              : "当天涨停家数靠前"
          lines.push(`<div style="margin-top:4px"><span style="color:${band.color}">${escapeHtml(band.name)}</span>：${escapeHtml(text)}</div>`)
        }
        return lines.join("")
      },
    },
    xAxis: {
      type: "time" as const,
      axisLabel: { color: "#71717a", fontSize: 10 },
      axisLine: { lineStyle: { color: "#e4e4e7" } },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value" as const,
      scale: true,
      axisLabel: { color: "#71717a", fontSize: 10 },
      splitLine: { lineStyle: { color: "#f4f4f5" } },
    },
    dataZoom: [{ type: "inside", filterMode: "none" }],
    series: [
      {
        name: "累计净值",
        type: "line",
        showSymbol: false,
        z: 4,
        data: fund.points.map((point) => [point.date, point.level]),
        lineStyle: { color: "#c62828", width: 2 },
        itemStyle: { color: "#c62828" },
        markArea: {
          silent: true,
          data: clipped.map((band) => [
            {
              name: band.name,
              xAxis: band.start,
              itemStyle: { color: hexAlpha(band.color, 0.36) },
              label: {
                show: true,
                position: "inside",
                offset: [0, (labelSlot(band.name) - 4) * 24],
                color: "#18181b",
                fontSize: 11,
                formatter: band.name,
              },
            },
            { xAxis: band.start === band.end ? nextDay(band.end) : band.end },
          ]),
        },
      },
    ],
  }
}

const LABEL_SLOT = ["信创·软件", "金融科技", "华为链", "机器人", "AI算力", "内需消费", "军工·航天", "半导体", "新能源"]

function labelSlot(name: string): number {
  const slot = LABEL_SLOT.indexOf(name)
  return slot < 0 ? 4 : slot
}

function hexAlpha(hex: string, alpha: number): string {
  const value = hex.replace("#", "")
  if (value.length !== 6) return hex
  const r = Number.parseInt(value.slice(0, 2), 16)
  const g = Number.parseInt(value.slice(2, 4), 16)
  const b = Number.parseInt(value.slice(4, 6), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

export function DabanFundMainlineCharts({ l1, l2, l3 }: { l1: string; l2: string; l3: string }) {
  const [data, setData] = useState<DabanFundMainlinePayload | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    setData(null)
    setError(null)
    const params = new URLSearchParams({ l1, l2, l3 })
    fetchDabanJson<DabanFundMainlinePayload>(
      `/ma/api/private-funds/market/strategy-environment/daban-fund-mainline?${params}`,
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
  }, [l1, l2, l3])

  const charts = useMemo(() => {
    if (!data) return []
    return data.funds.map((fund) => ({ fund, option: buildOption(fund, data.bands) }))
  }, [data])

  return (
    <section className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">主线题材叠加</h2>
          <p className="mt-1 text-xs text-zinc-500">
            {l3} 的每只产品单独一条累计净值。色块是有高度板的市场主线，悬停看当天的龙头。
          </p>
        </div>
        <ChartCalcHelpButton heading="主线题材叠加" align="end" blocks={HELP} />
      </div>

      {data?.themes.length ? (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-600">
          {data.themes.map((theme) => (
            <span key={theme.name} className="inline-flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: theme.color }} />
              {theme.name}
            </span>
          ))}
        </div>
      ) : null}

      {error && !data && (
        <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>
      )}
      {!data && !error && <div className="flex h-24 items-center text-sm text-zinc-500">正在计算各产品净值上的主线色块…</div>}

      {data && !data.funds.length && (
        <div className="rounded border border-border/60 bg-white px-3 py-2 text-sm text-zinc-500">这个三级策略下还没有可画的净值。</div>
      )}

      {charts.map(({ fund, option }) => (
        <div key={fund.beian} className="overflow-x-auto rounded-xl border border-border/60 bg-white p-3 shadow-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-zinc-900">{fund.name}</h3>
            <p className="text-xs text-zinc-500">
              累计净值起点归一到 1，{fund.points[0]?.level.toFixed(4)} → {fund.points[fund.points.length - 1]?.level.toFixed(4)}，区间 {signed(fund.change)}
            </p>
          </div>
          <ReactECharts option={option} style={{ height: 420, width: "100%", minWidth: 1080 }} notMerge lazyUpdate />
        </div>
      ))}

      {data && data.missing.length > 0 && data.missing.length <= 8 && (
        <p className="text-xs text-zinc-400">净值不足两条，没有画：{data.missing.join("、")}</p>
      )}
      {data && data.missing.length > 8 && (
        <p className="text-xs text-zinc-400">另有 {data.missing.length} 只没有足够净值，没有画。</p>
      )}
    </section>
  )
}
