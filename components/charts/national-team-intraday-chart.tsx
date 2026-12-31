"use client"

import { useMemo, useState } from "react"
import ReactECharts from "echarts-for-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { useChartAutoRefresh } from "@/hooks/use-chart-auto-refresh"
import { cn } from "@/lib/utils"

type EventType =
  | "consecutive_large_buy"
  | "consecutive_volume"
  | "volume_surge"
  | "sync_buy"
  | "dip_support"
  | "late_session"

type IntradayEvent = {
  id: string
  type: EventType
  start: string
  end: string
  score: number
  title: string
  detail: string
  etfs: string[]
}

type MinutePoint = {
  time: string
  amount: number
  largeNet: number | null
  largeNetCum: number | null
  price: number | null
  pricePct: number | null
  indexClose: number | null
  indexPct: number | null
  hotEtfs: number
}

type Payload = {
  dates: string[]
  date: string | null
  asOfTime: string | null
  watchlist: Array<{ tsCode: string; name: string; group: string }>
  session: {
    date: string
    minutes: MinutePoint[]
    events: IntradayEvent[]
    summary: {
      score: number
      label: string
      eventCount: number
      largeNet: number | null
      amount: number
      hasFlow: boolean
    }
  } | null
  flowSource: "live" | "archive" | "none"
  note: string
  error?: string
}

const EVENT_COLOR: Record<EventType, string> = {
  consecutive_large_buy: "#ef4444",
  consecutive_volume: "#f97316",
  volume_surge: "#eab308",
  sync_buy: "#a855f7",
  dip_support: "#14b8a6",
  late_session: "#f43f5e",
}

function yi(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "—"
  return (v / 1e8).toFixed(digits)
}

function signedYi(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—"
  const n = v / 1e8
  const abs = Math.abs(n).toFixed(2)
  if (n > 0) return `+${abs}`
  if (n < 0) return `-${abs}`
  return abs
}

export default function NationalTeamIntradayChart() {
  const [payload, setPayload] = useState<Payload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [date, setDate] = useState<string>("")
  const [showHelp, setShowHelp] = useState(false)

  async function load(showLoading: boolean) {
    if (showLoading) setLoading(true)
    try {
      const qs = date ? `?date=${encodeURIComponent(date)}` : ""
      const res = await fetch(`/ma/api/stock/national-team/intraday${qs}`, { cache: "no-store" })
      const data = (await res.json()) as Payload
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      setPayload(data)
      setError(null)
      if (!date && data.date) setDate(data.date)
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败")
    } finally {
      setLoading(false)
    }
  }

  useChartAutoRefresh(load, [date], 60_000)

  const session = payload?.session
  const minutes = session?.minutes ?? []
  const events = session?.events ?? []

  const option = useMemo(() => {
    const times = minutes.map((m) => m.time)
    const amount = minutes.map((m) => m.amount / 1e4)
    const largeCum = minutes.map((m) => (m.largeNetCum == null ? null : m.largeNetCum / 1e4))
    const pricePct = minutes.map((m) => m.pricePct)
    const indexPct = minutes.map((m) => m.indexPct)
    const markPoints = events.map((event) => {
      const idx = times.indexOf(event.start)
      const y = idx >= 0 ? amount[idx] ?? 0 : 0
      return {
        name: event.title,
        coord: [event.start, y],
        value: event.title,
        itemStyle: { color: EVENT_COLOR[event.type] },
      }
    })
    const hasFlow = Boolean(session?.summary.hasFlow)

    return {
      animation: false,
      color: ["#94a3b8", "#ef4444", "#14b8a6", "#f59e0b"],
      legend: {
        top: 4,
        textStyle: { color: "#94a3b8", fontSize: 11 },
        data: hasFlow
          ? ["观察池分钟成交额", "大单净流入累计", "沪深300ETF涨跌", "沪深300涨跌"]
          : ["观察池分钟成交额", "沪深300ETF涨跌", "沪深300涨跌"],
      },
      tooltip: {
        trigger: "axis",
        backgroundColor: "rgba(15,23,42,0.92)",
        borderColor: "transparent",
        textStyle: { color: "#f8fafc", fontSize: 12 },
        formatter: (params: Array<{ seriesName: string; data: unknown; axisValue: string; marker: string }>) => {
          if (!params?.length) return ""
          const time = params[0].axisValue
          const row = minutes.find((m) => m.time === time)
          const lines = [`<b>${payload?.date ?? ""} ${time}</b>`]
          for (const p of params) {
            const num = typeof p.data === "number" ? p.data : null
            if (num == null || !Number.isFinite(num)) continue
            const val = p.seriesName.includes("涨跌") ? `${num.toFixed(2)}%` : `${num.toFixed(0)} 万`
            lines.push(`${p.marker}${p.seriesName} <b>${val}</b>`)
          }
          if (row) lines.push(`同步放量 ETF <b>${row.hotEtfs}</b> 只`)
          const hits = events.filter((e) => time >= e.start && time <= e.end)
          for (const hit of hits) lines.push(`<span style="color:${EVENT_COLOR[hit.type]}">● ${hit.title}</span>`)
          return lines.join("<br/>")
        },
      },
      grid: { top: 48, right: hasFlow ? 96 : 64, bottom: 36, left: 64 },
      xAxis: {
        type: "category",
        data: times,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: "#334155" } },
        axisLabel: { color: "#64748b", fontSize: 10, hideOverlap: true },
      },
      yAxis: [
        {
          type: "value",
          name: "成交额(万元)",
          nameTextStyle: { color: "#64748b", fontSize: 11 },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: "#64748b", fontSize: 10 },
          splitLine: { lineStyle: { color: "#1e293b", type: "dashed" } },
        },
        {
          type: "value",
          name: hasFlow ? "大单累计(万元)" : "涨跌(%)",
          nameTextStyle: { color: "#64748b", fontSize: 11 },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: "#64748b", fontSize: 10 },
          splitLine: { show: false },
        },
        ...(hasFlow
          ? [{
              type: "value" as const,
              name: "涨跌(%)",
              offset: 52,
              nameTextStyle: { color: "#64748b", fontSize: 11 },
              axisLine: { show: false },
              axisTick: { show: false },
              axisLabel: { color: "#64748b", fontSize: 10 },
              splitLine: { show: false },
            }]
          : []),
      ],
      series: [
        {
          name: "观察池分钟成交额",
          type: "bar",
          yAxisIndex: 0,
          data: amount,
          barMaxWidth: 8,
          itemStyle: { color: "#64748b", opacity: 0.85 },
          markPoint: {
            symbol: "pin",
            symbolSize: 36,
            label: { show: false },
            data: markPoints,
          },
        },
        ...(hasFlow
          ? [{
              name: "大单净流入累计",
              type: "line" as const,
              yAxisIndex: 1,
              data: largeCum,
              showSymbol: false,
              lineStyle: { width: 1.8, color: "#ef4444" },
              itemStyle: { color: "#ef4444" },
            }]
          : []),
        {
          name: "沪深300ETF涨跌",
          type: "line",
          yAxisIndex: hasFlow ? 2 : 1,
          data: pricePct,
          showSymbol: false,
          lineStyle: { width: 1.4, color: "#14b8a6" },
          itemStyle: { color: "#14b8a6" },
        },
        {
          name: "沪深300涨跌",
          type: "line",
          yAxisIndex: hasFlow ? 2 : 1,
          data: indexPct,
          showSymbol: false,
          lineStyle: { width: 1.2, type: "dashed", color: "#f59e0b" },
          itemStyle: { color: "#f59e0b" },
        },
      ],
    }
  }, [minutes, events, payload?.date, session?.summary.hasFlow])

  return (
    <Card>
      {showHelp && <IntradayHelpDialog onClose={() => setShowHelp(false)} />}
      <CardHeader className="space-y-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <CardTitle className="text-xl">日内国家队行为识别</CardTitle>
              <button
                type="button"
                onClick={() => setShowHelp(true)}
                className="w-5 h-5 rounded-full border border-border text-muted-foreground hover:text-foreground text-xs leading-none flex items-center justify-center flex-shrink-0"
                title="识别方法说明"
                aria-label="识别方法说明"
              >
                ?
              </button>
            </div>
            <CardDescription className="mt-1">
              跟踪流动性最好的宽基ETF分钟成交与大单，识别连续大单、任意时段放量、多只宽基同步买入、下跌托底和尾盘集中买入。
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(payload?.dates ?? []).map((d) => (
              <Button
                key={d}
                type="button"
                size="sm"
                variant={date === d ? "default" : "outline"}
                className="h-8"
                onClick={() => setDate(d)}
              >
                {d.slice(5)}
              </Button>
            ))}
          </div>
        </div>
        {session && (
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-5">
            <MiniStat label="识别结论" value={session.summary.label} hint={`强度 ${session.summary.score} / 100`} />
            <MiniStat label="事件数" value={String(session.summary.eventCount)} hint={payload?.asOfTime ? `截至 ${payload.asOfTime}` : "—"} />
            <MiniStat
              label="大单净额"
              value={session.summary.hasFlow ? `${signedYi(session.summary.largeNet)} 亿元` : "暂无"}
              hint={session.summary.hasFlow ? "大单+超大单合计" : "当日无分钟大单"}
              valueClass={session.summary.largeNet == null ? undefined : session.summary.largeNet >= 0 ? "text-red-500" : "text-emerald-600"}
            />
            <MiniStat label="观察池成交" value={`${yi(session.summary.amount, 1)} 亿元`} hint={`${payload?.watchlist.length ?? 0} 只流动性宽基`} />
            <MiniStat
              label="大单来源"
              value={payload?.flowSource === "live" ? "当日分时" : payload?.flowSource === "archive" ? "已存档" : "仅成交额"}
              hint={payload?.date ?? "—"}
            />
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {loading && !payload ? (
          <div className="h-[420px] flex items-center justify-center text-sm text-muted-foreground">加载日内识别…</div>
        ) : error ? (
          <div className="h-[420px] flex items-center justify-center text-sm text-red-500">{error}</div>
        ) : !minutes.length ? (
          <div className="h-[420px] flex items-center justify-center text-sm text-muted-foreground border border-dashed rounded-lg">
            暂无分钟行情
          </div>
        ) : minutes.length < 15 ? (
          <div className="h-[420px] flex items-center justify-center text-sm text-muted-foreground border border-dashed rounded-lg">
            当日分钟线尚未形成，开盘后会自动刷新。
          </div>
        ) : (
          <ReactECharts option={option} style={{ height: 440 }} opts={{ renderer: "canvas" }} notMerge />
        )}

        {events.length ? (
          <div className="space-y-2">
            {events.map((event) => (
              <div key={event.id} className="rounded-lg border px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="inline-block h-2 w-2 rounded-full"
                    style={{ backgroundColor: EVENT_COLOR[event.type] }}
                  />
                  <span className="text-sm font-medium">{event.title}</span>
                  <span className="text-xs text-muted-foreground">{event.start}{event.end !== event.start ? `–${event.end}` : ""}</span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground leading-relaxed">{event.detail}</p>
              </div>
            ))}
          </div>
        ) : minutes.length >= 15 ? (
          <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            这一天没有识别到明显的国家队式盘口特征。
          </div>
        ) : null}

        {payload?.note && <p className="text-xs text-muted-foreground leading-relaxed">{payload.note}</p>}
      </CardContent>
    </Card>
  )
}

function MiniStat({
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
      <div className="text-[11px] text-muted-foreground leading-none">{label}</div>
      <div className={cn("mt-1 truncate text-lg font-semibold tracking-tight", valueClass)}>{value}</div>
      <div className="mt-1 text-[11px] text-muted-foreground leading-snug">{hint}</div>
    </div>
  )
}

function IntradayHelpDialog({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={onClose}>
      <div
        className="bg-background border border-border rounded-lg shadow-xl p-5 max-w-2xl w-full mx-4 text-sm max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-labelledby="national-team-intraday-title"
      >
        <div className="flex items-center justify-between mb-3 gap-3">
          <h3 id="national-team-intraday-title" className="font-semibold text-base">日内国家队行为识别：方法</h3>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground text-xl leading-none" aria-label="关闭">×</button>
        </div>
        <div className="space-y-3 text-muted-foreground leading-relaxed">
          <p>
            公开行情看不到汇金账户。这里用宽基ETF的分钟成交额，以及东方财富的大单+超大单净额，去匹配市场上常见的国家队盘口特征。结论是疑似提示，收盘后仍要用上方的份额净申赎核对。
          </p>
          <ul className="list-disc list-inside text-xs space-y-1">
            <li>连续大单买入：同一只ETF开盘噪音过后，大单净买入连续至少 5 分钟，且价格没有明显回落。</li>
            <li>连续放量上攻：沪深300、上证50、中证500 等主力 ETF，分钟成交额连续至少 8 分钟高于自身中位数 2.6 倍，价格没有回落。</li>
            <li>宽基放量：全天扫描约 10 分钟窗口。成交额明显高于当日中位数、且至少 4 只宽基同步时记为放量，出现在 14:00 或其他时段都可以。</li>
            <li>多只宽基同步放量：10:00 之后的 5 分钟窗口内至少 6 只，覆盖三个以上宽基品种，且包含沪深300、上证50或中证500。</li>
            <li>下跌中放量托底：沪深300ETF 自高点回撤超过 0.6% 后出现放量，随后价格回升。</li>
            <li>尾盘集中买入：14:30–14:57 至少 5 只宽基放量，且价格没有继续下跌。</li>
          </ul>
          <p className="text-xs">
            分钟大单只有当日能从行情源取到。交易时段打开本页后会写入存档，之后几天可以回看。观察池取成交最活跃的沪深300、上证50、中证500、中证1000、科创50、中证A500 ETF，用来代表国家队常用通道。
          </p>
        </div>
      </div>
    </div>
  )
}
