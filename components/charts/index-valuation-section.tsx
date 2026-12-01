"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import ReactECharts from "echarts-for-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { useChartAutoRefresh } from "@/hooks/use-chart-auto-refresh"
import { cn } from "@/lib/utils"
import {
  INDEX_VALUATION_NOTE,
  VALUATION_WINDOWS,
  enrichValuation,
  valuationLabel,
  type EnrichedValuationPoint,
  type ValuationPayload,
  type ValuationWeighting,
  type ValuationWindow,
} from "@/lib/ma/index-valuation"

const INDEX_KEY = "ma-stock-valuation-index"
const WINDOW_KEY = "ma-stock-valuation-window"
const WEIGHT_KEY = "ma-stock-valuation-weight"

const tooltipStyle = {
  backgroundColor: "rgba(15,23,42,0.92)",
  borderColor: "transparent",
  textStyle: { color: "#f8fafc", fontSize: 12 },
}

function toneClass(pct: number | null): string {
  if (pct == null) return ""
  if (pct <= 20) return "text-emerald-600"
  if (pct >= 80) return "text-red-500"
  return "text-amber-600"
}

function barColor(pct: number | null, fallback: string): string {
  if (pct == null) return "#64748b"
  if (pct <= 20) return "#10b981"
  if (pct >= 80) return "#ef4444"
  return fallback
}

function fmtPct(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—"
  return `${value.toFixed(1)}%`
}

function fmtMultiple(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—"
  return value.toFixed(2)
}

function fmtClose(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—"
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function fmtFetched(iso: string | null): string {
  if (!iso) return ""
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" })
}

function latestRow(rows: EnrichedValuationPoint[]): EnrichedValuationPoint | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].pe != null || rows[i].pb_value != null) return rows[i]
  }
  return null
}

function blend(a: number | null, b: number | null): number | null {
  if (a == null && b == null) return null
  if (a == null) return b
  if (b == null) return a
  return (a + b) / 2
}

export default function IndexValuationSection() {
  const [payload, setPayload] = useState<ValuationPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [code, setCode] = useState("000300.SH")
  const [windowId, setWindowId] = useState<ValuationWindow>("all")
  const [weighting, setWeighting] = useState<ValuationWeighting>("weighted")

  useEffect(() => {
    try {
      const savedCode = localStorage.getItem(INDEX_KEY)
      if (savedCode) setCode(savedCode)
      const savedWindow = localStorage.getItem(WINDOW_KEY)
      if (savedWindow === "all" || savedWindow === "10y" || savedWindow === "5y") setWindowId(savedWindow)
      const savedWeight = localStorage.getItem(WEIGHT_KEY)
      if (savedWeight === "weighted" || savedWeight === "equal") setWeighting(savedWeight)
    } catch { /* ignore */ }
  }, [])

  const load = useCallback(async (showLoading: boolean) => {
    if (showLoading) setLoading(true)
    try {
      const res = await fetch("/ma/api/stock/valuation", { cache: "no-store" })
      const json = await res.json() as ValuationPayload & { error?: string }
      if (!res.ok) throw new Error(json.error || "加载估值数据失败")
      setPayload(json)
      setError(null)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "加载估值数据失败")
    } finally {
      setLoading(false)
      setReady(true)
    }
  }, [])

  useChartAutoRefresh(load, [])

  function selectCode(next: string) {
    setCode(next)
    try { localStorage.setItem(INDEX_KEY, next) } catch { /* ignore */ }
  }

  function selectWindow(next: ValuationWindow) {
    setWindowId(next)
    try { localStorage.setItem(WINDOW_KEY, next) } catch { /* ignore */ }
  }

  function selectWeight(next: ValuationWeighting) {
    setWeighting(next)
    try { localStorage.setItem(WEIGHT_KEY, next) } catch { /* ignore */ }
  }

  const snapshots = useMemo(() => {
    return (payload?.indices ?? []).map((series) => {
      const rows = enrichValuation(series.points, weighting, windowId)
      return { code: series.code, name: series.name, latest: latestRow(rows) }
    })
  }, [payload, weighting, windowId])

  const selected = useMemo(() => {
    const list = payload?.indices ?? []
    return list.find((item) => item.code === code)
      ?? list.find((item) => item.code === "000300.SH")
      ?? list[0]
      ?? null
  }, [payload, code])

  const enriched = useMemo(
    () => (selected ? enrichValuation(selected.points, weighting, windowId) : []),
    [selected, weighting, windowId],
  )
  const latest = latestRow(enriched)
  const peName = weighting === "equal" ? "等权滚动市盈率" : "加权滚动市盈率"
  const pbName = weighting === "equal" ? "等权市净率" : "加权市净率"
  const windowLabel = VALUATION_WINDOWS.find((item) => item.id === windowId)?.label ?? "全部历史"
  const combined = blend(latest?.pe_pct ?? null, latest?.pb_pct ?? null)

  const barOption = useMemo(() => {
    const names = snapshots.map((item) => item.name)
    const pe = snapshots.map((item) => item.latest?.pe_pct ?? null)
    const pb = snapshots.map((item) => item.latest?.pb_pct ?? null)
    const byName = new Map(snapshots.map((item) => [item.name, item]))
    return {
      animation: false,
      legend: {
        top: 4,
        textStyle: { color: "#94a3b8", fontSize: 11 },
        data: ["PE历史分位", "PB历史分位"],
      },
      tooltip: {
        trigger: "axis",
        ...tooltipStyle,
        formatter: (params: Array<{ axisValue: string; marker: string; seriesName: string; data: number | null }>) => {
          const name = params?.[0]?.axisValue
          const row = name ? byName.get(name) : undefined
          if (!row?.latest) return name || ""
          const point = row.latest
          return [
            `<b>${row.name}</b> · ${point.date}`,
            `${peName} <b>${fmtMultiple(point.pe)}</b> · 分位 <b>${fmtPct(point.pe_pct)}</b>（${point.pe_n}期）`,
            `${pbName} <b>${fmtMultiple(point.pb_value)}</b> · 分位 <b>${fmtPct(point.pb_pct)}</b>（${point.pb_n}期）`,
          ].join("<br/>")
        },
      },
      grid: { top: 42, right: 24, bottom: 28, left: 48 },
      xAxis: {
        type: "category",
        data: names,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: "#334155" } },
        axisLabel: {
          color: "#94a3b8",
          fontSize: 11,
          formatter: (name: string) => (name === selected?.name ? `{on|${name}}` : name),
          rich: { on: { color: "#f8fafc", fontWeight: 700 } },
        },
      },
      yAxis: {
        type: "value",
        name: "分位(%)",
        min: 0,
        max: 100,
        nameTextStyle: { color: "#64748b", fontSize: 11 },
        axisLabel: { color: "#64748b", fontSize: 10 },
        splitLine: { lineStyle: { color: "#1e293b", type: "dashed" } },
      },
      series: [
        {
          name: "PE历史分位",
          type: "bar",
          data: pe.map((value, index) => ({
            value: value == null ? null : Number(value.toFixed(1)),
            itemStyle: {
              color: barColor(value, "#f59e0b"),
              borderColor: snapshots[index]?.code === selected?.code ? "#f8fafc" : "transparent",
              borderWidth: snapshots[index]?.code === selected?.code ? 1.5 : 0,
            },
          })),
          barMaxWidth: 18,
          markLine: {
            symbol: "none",
            silent: true,
            data: [
              { yAxis: 20, label: { formatter: "20%", color: "#10b981", fontSize: 10 }, lineStyle: { color: "#10b981", type: "dashed" } },
              { yAxis: 80, label: { formatter: "80%", color: "#ef4444", fontSize: 10 }, lineStyle: { color: "#ef4444", type: "dashed" } },
            ],
          },
        },
        {
          name: "PB历史分位",
          type: "bar",
          data: pb.map((value, index) => ({
            value: value == null ? null : Number(value.toFixed(1)),
            itemStyle: {
              color: barColor(value, "#38bdf8"),
              borderColor: snapshots[index]?.code === selected?.code ? "#f8fafc" : "transparent",
              borderWidth: snapshots[index]?.code === selected?.code ? 1.5 : 0,
            },
          })),
          barMaxWidth: 18,
        },
      ],
    }
  }, [snapshots, selected, peName, pbName])

  const peOption = useMemo(
    () => buildLevelOption(enriched, peName, "pe", "pe_pct", "pe_n"),
    [enriched, peName],
  )
  const pbOption = useMemo(
    () => buildLevelOption(enriched, pbName, "pb_value", "pb_pct", "pb_n"),
    [enriched, pbName],
  )

  const empty = ready && !error && !snapshots.length

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <CardTitle className="text-xl">宽基指数估值</CardTitle>
              <CardDescription className="mt-1 max-w-3xl">
                {payload?.note || INDEX_VALUATION_NOTE}
                {payload?.fetched_at ? ` 最近拉取 ${fmtFetched(payload.fetched_at)}。` : ""}
              </CardDescription>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={weighting === "weighted" ? "default" : "outline"}
                className="h-8"
                onClick={() => selectWeight("weighted")}
              >
                加权
              </Button>
              <Button
                type="button"
                size="sm"
                variant={weighting === "equal" ? "default" : "outline"}
                className="h-8"
                onClick={() => selectWeight("equal")}
              >
                等权
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(payload?.indices ?? []).map((item) => (
              <Button
                key={item.code}
                type="button"
                size="sm"
                variant={selected?.code === item.code ? "default" : "outline"}
                className="h-8"
                onClick={() => selectCode(item.code)}
              >
                {item.name}
              </Button>
            ))}
            <span className="mx-1 hidden h-4 w-px bg-border sm:inline-block" />
            {VALUATION_WINDOWS.map((item) => (
              <Button
                key={item.id}
                type="button"
                size="sm"
                variant={windowId === item.id ? "default" : "outline"}
                className="h-8"
                onClick={() => selectWindow(item.id)}
              >
                {item.label}
              </Button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="px-6">
          {loading && !ready ? (
            <div className="py-10 text-center text-sm text-muted-foreground">加载估值数据…</div>
          ) : error ? (
            <div className="py-10 text-center text-sm text-red-500">{error}</div>
          ) : empty ? (
            <div className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
              暂无指数估值。请在项目根目录运行
              <code className="mx-1 rounded bg-muted px-1.5 py-0.5 text-xs">
                python scripts/ma/fetch_index_valuation.py
              </code>
              后刷新本页。
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
              <SummaryCard
                label="最新月末"
                value={latest?.date ?? "—"}
                hint={selected ? `${selected.name} · ${windowLabel}` : "—"}
              />
              <SummaryCard
                label={peName}
                value={fmtMultiple(latest?.pe ?? null)}
                valueClass={toneClass(latest?.pe_pct ?? null)}
                hint={`${valuationLabel(latest?.pe_pct ?? null)} · 分位 ${fmtPct(latest?.pe_pct ?? null)}`}
              />
              <SummaryCard
                label={pbName}
                value={fmtMultiple(latest?.pb_value ?? null)}
                valueClass={toneClass(latest?.pb_pct ?? null)}
                hint={`${valuationLabel(latest?.pb_pct ?? null)} · 分位 ${fmtPct(latest?.pb_pct ?? null)}`}
              />
              <SummaryCard
                label="PE与PB分位均值"
                value={fmtPct(combined)}
                valueClass={toneClass(combined)}
                hint={valuationLabel(combined)}
              />
              <SummaryCard
                label="收盘点位"
                value={fmtClose(latest?.close ?? null)}
                hint="与估值同一月末"
              />
              <SummaryCard
                label="分位样本"
                value={`${latest?.pe_n || latest?.pb_n || 0} 期`}
                hint={`${windowLabel} · 月末`}
              />
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-xl">各指数最新历史分位</CardTitle>
          <CardDescription>
            绿色为 20% 及以下，红色为 80% 及以上。点击柱子切换下方走势图。当前分位窗口：{windowLabel}。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading && !ready ? (
            <div className="flex h-[320px] items-center justify-center text-sm text-muted-foreground">加载图表…</div>
          ) : empty || !snapshots.length ? (
            <div className="flex h-[320px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
              所选条件暂无数据
            </div>
          ) : (
            <ReactECharts
              option={barOption}
              style={{ height: 340 }}
              opts={{ renderer: "canvas" }}
              notMerge
              onEvents={{
                click: (params: { name?: string }) => {
                  const hit = snapshots.find((item) => item.name === params.name)
                  if (hit) selectCode(hit.code)
                },
              }}
            />
          )}
        </CardContent>
      </Card>

      <LevelCard
        title={`${selected?.name ?? "指数"} ${peName}与历史分位`}
        description={`左轴为${peName}（倍），右轴为${windowLabel}分位。`}
        option={peOption}
        loading={loading && !ready}
        empty={ready && !enriched.length}
      />
      <LevelCard
        title={`${selected?.name ?? "指数"} ${pbName}与历史分位`}
        description={`左轴为${pbName}（倍），右轴为${windowLabel}分位。`}
        option={pbOption}
        loading={loading && !ready}
        empty={ready && !enriched.length}
      />
    </div>
  )
}

const AXIS_TEXT = "#64748b"
const SPLIT = "#e2e8f0"

function buildLevelOption(
  rows: EnrichedValuationPoint[],
  levelName: string,
  levelKey: "pe" | "pb_value",
  pctKey: "pe_pct" | "pb_pct",
  nKey: "pe_n" | "pb_n",
) {
  const dates = rows.map((row) => row.date)
  const byDate = new Map(rows.map((row) => [row.date, row]))
  const axisLabel = { color: AXIS_TEXT, fontSize: 10, margin: 10, hideOverlap: true }
  return {
    animation: false,
    legend: {
      top: 0,
      textStyle: { color: AXIS_TEXT, fontSize: 11 },
      data: [levelName, "历史分位"],
    },
    tooltip: {
      trigger: "axis",
      ...tooltipStyle,
      formatter: (params: Array<{ axisValue: string }>) => {
        const date = params?.[0]?.axisValue
        const row = date ? byDate.get(date) : undefined
        if (!row) return date || ""
        const pct = row[pctKey]
        const sample = row[nKey]
        return [
          `<b>${date}</b>`,
          `${levelName} <b>${fmtMultiple(row[levelKey])}</b>`,
          `历史分位 <b>${fmtPct(pct)}</b>${pct == null ? "" : ` · ${valuationLabel(pct)}`}`,
          `样本 ${sample} 期 · 收盘 ${fmtClose(row.close)}`,
        ].join("<br/>")
      },
    },
    grid: { top: 58, right: 64, bottom: 48, left: 56 },
    dataZoom: [
      { type: "inside" },
      {
        type: "slider",
        height: 16,
        bottom: 6,
        showDetail: false,
        borderColor: "#e2e8f0",
        backgroundColor: "#f8fafc",
        fillerColor: "rgba(56,189,248,0.18)",
        handleStyle: { color: "#38bdf8" },
        dataBackground: {
          lineStyle: { color: "#cbd5e1" },
          areaStyle: { color: "#e2e8f0" },
        },
      },
    ],
    xAxis: {
      type: "category",
      data: dates,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: "#cbd5e1" } },
      axisLabel: { color: AXIS_TEXT, fontSize: 10, hideOverlap: true },
    },
    yAxis: [
      {
        type: "value",
        name: "倍",
        nameGap: 16,
        nameRotate: 0,
        nameTextStyle: { color: "#b45309", fontSize: 11, align: "right", padding: [0, 8, 0, 0] },
        axisLabel,
        splitLine: { lineStyle: { color: SPLIT, type: "dashed" } },
        scale: true,
      },
      {
        type: "value",
        name: "分位(%)",
        nameGap: 16,
        nameRotate: 0,
        nameTextStyle: { color: "#0284c7", fontSize: 11, align: "left", padding: [0, 0, 0, 8] },
        min: 0,
        max: 100,
        interval: 20,
        axisLabel,
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: levelName,
        type: "line",
        yAxisIndex: 0,
        data: rows.map((row) => row[levelKey]),
        showSymbol: false,
        lineStyle: { width: 1.8, color: "#f59e0b" },
        itemStyle: { color: "#f59e0b" },
      },
      {
        name: "历史分位",
        type: "line",
        yAxisIndex: 1,
        data: rows.map((row) => (row[pctKey] == null ? null : Number(row[pctKey].toFixed(1)))),
        showSymbol: false,
        lineStyle: { width: 1.4, color: "#38bdf8" },
        itemStyle: { color: "#38bdf8" },
        areaStyle: { color: "rgba(56,189,248,0.08)" },
        markLine: {
          symbol: "none",
          silent: true,
          label: { show: false },
          data: [
            { yAxis: 20, lineStyle: { color: "#10b981", type: "dashed" } },
            { yAxis: 80, lineStyle: { color: "#ef4444", type: "dashed" } },
          ],
        },
        markArea: {
          silent: true,
          data: [
            [{ yAxis: 0, itemStyle: { color: "rgba(16,185,129,0.07)" } }, { yAxis: 20 }],
            [{ yAxis: 80, itemStyle: { color: "rgba(239,68,68,0.07)" } }, { yAxis: 100 }],
          ],
        },
      },
    ],
  }
}

function LevelCard({
  title,
  description,
  option,
  loading,
  empty,
}: {
  title: string
  description: string
  option: ReturnType<typeof buildLevelOption>
  loading: boolean
  empty: boolean
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex h-[440px] items-center justify-center text-sm text-muted-foreground">加载图表…</div>
        ) : empty ? (
          <div className="flex h-[440px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
            所选区间暂无数据
          </div>
        ) : (
          <ReactECharts option={option} style={{ height: 440 }} opts={{ renderer: "canvas" }} notMerge />
        )}
      </CardContent>
    </Card>
  )
}

function SummaryCard({
  label,
  value,
  hint,
  valueClass,
}: {
  label: string
  value: string
  hint: string
  valueClass?: string
}) {
  return (
    <div className="min-w-0 rounded-lg border bg-card px-3 py-2.5 shadow-sm">
      <div className="text-[11px] leading-none text-muted-foreground">{label}</div>
      <div className={cn("mt-1 truncate text-lg font-semibold tracking-tight", valueClass)}>{value}</div>
      <div className="mt-1 text-[11px] leading-snug text-muted-foreground">{hint}</div>
    </div>
  )
}
