"use client"

import { useEffect, useMemo, useState } from "react"
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import { Download, GitCompare, Loader2 } from "lucide-react"
import { authService } from "@/lib/auth"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"

type IndexPoint = { date: string; value: number }
type ChartPoint = IndexPoint & { dailyChg: number; dailyPct: number }
type FollowPoint = {
  date: string
  index: number
  strategy: number
  indexLevel: number
  equity: number
}
type FollowPosition = {
  date: string
  label: string
  contract: string
  qty: number
  targetWeight: number
}

type RangeId = "1y" | "3y" | "ytd" | "all"

const RANGES: Array<{ id: RangeId; label: string }> = [
  { id: "ytd", label: "今年" },
  { id: "1y", label: "近1年" },
  { id: "3y", label: "近3年" },
  { id: "all", label: "全部" },
]

function authHeaders(): Record<string, string> {
  const user = authService.getCurrentUser()
  return user ? { "x-market-user-id": user.id } : {}
}

function addYears(iso: string, years: number): string {
  const [y, m, d] = iso.split("-").map(Number)
  return `${String(y + years).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
}

function filterRange(points: IndexPoint[], range: RangeId): IndexPoint[] {
  if (!points.length || range === "all") return points
  const end = points[points.length - 1]!.date
  let start = points[0]!.date
  if (range === "ytd") start = `${end.slice(0, 4)}-01-01`
  else if (range === "1y") start = addYears(end, -1)
  else if (range === "3y") start = addYears(end, -3)
  return points.filter((p) => p.date >= start)
}

function withDailyMoves(points: IndexPoint[]): ChartPoint[] {
  return points.map((p, i) => {
    const prev = i > 0 ? points[i - 1]!.value : p.value
    const dailyChg = p.value - prev
    const dailyPct = prev > 0 ? dailyChg / prev : 0
    return { ...p, dailyChg, dailyPct }
  })
}

function axisDomain(values: number[]): [number, number] {
  const min = Math.min(...values)
  const max = Math.max(...values)
  const mid = (min + max) / 2 || 1
  const span = Math.max(max - min, Math.abs(mid) * 0.004, 1)
  const pad = span * 0.12
  return [min - pad, max + pad]
}

function formatLevel(v: number, digits = 2): string {
  return v.toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

function formatPct(v: number): string {
  const sign = v > 0 ? "+" : ""
  return `${sign}${(v * 100).toFixed(2)}%`
}

function pnlClass(n: number): string {
  if (n > 0) return "text-red-600"
  if (n < 0) return "text-emerald-600"
  return "text-slate-600"
}

function IndexTooltip({
  active,
  payload,
}: {
  active?: boolean
  payload?: Array<{ payload: ChartPoint }>
}) {
  if (!active || !payload?.length) return null
  const row = payload[0]!.payload
  return (
    <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs shadow-sm">
      <div className="mb-1 font-medium text-slate-700">{row.date}</div>
      <div>指数点位 : {formatLevel(row.value)}</div>
      <div className={pnlClass(row.dailyChg)}>
        当日涨跌 : {row.dailyChg > 0 ? "+" : ""}
        {formatLevel(row.dailyChg)}（{formatPct(row.dailyPct)}）
      </div>
    </div>
  )
}

function FollowTooltip({
  active,
  payload,
}: {
  active?: boolean
  payload?: Array<{ payload: FollowPoint }>
}) {
  if (!active || !payload?.length) return null
  const row = payload[0]!.payload
  const gap = row.strategy - row.index
  return (
    <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs shadow-sm">
      <div className="mb-1 font-medium text-slate-700">{row.date}</div>
      <div>重建指数 : {formatLevel(row.index)}（点位 {formatLevel(row.indexLevel)}）</div>
      <div>实盘跟踪 : {formatLevel(row.strategy)}（权益 {formatLevel(row.equity)}）</div>
      <div className={pnlClass(gap)}>差距 : {gap > 0 ? "+" : ""}{formatLevel(gap)}</div>
    </div>
  )
}

export function AllWeatherIndexChart() {
  const [points, setPoints] = useState<IndexPoint[]>([])
  const [label, setLabel] = useState("全天候指数")
  const [range, setRange] = useState<RangeId>("all")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [compare, setCompare] = useState(false)
  const [followPoints, setFollowPoints] = useState<FollowPoint[]>([])
  const [followPositions, setFollowPositions] = useState<FollowPosition[]>([])
  const [followLoading, setFollowLoading] = useState(false)
  const [followError, setFollowError] = useState<string | null>(null)
  const [followDownloading, setFollowDownloading] = useState(false)

  async function downloadFollowWorkbook() {
    setFollowDownloading(true)
    setDownloadError(null)
    try {
      const res = await fetch("/api/all-weather/index-follow-export", {
        headers: authHeaders(),
        cache: "no-store",
      })
      if (!res.ok) {
        const payload = await res.json().catch(() => null)
        throw new Error(payload?.error || "下载失败")
      }
      const blob = await res.blob()
      const disposition = res.headers.get("Content-Disposition") || ""
      const utfName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
      const fileName = utfName ? decodeURIComponent(utfName) : "全天候指数_实盘跟踪策略_品种仓位净值.xlsx"
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = fileName
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "下载失败")
    } finally {
      setFollowDownloading(false)
    }
  }

  async function loadFollow() {
    setFollowLoading(true)
    setFollowError(null)
    try {
      const res = await fetch("/api/all-weather/index-follow", {
        headers: authHeaders(),
        cache: "no-store",
      })
      const payload = await res.json()
      if (!res.ok || !payload?.ok) throw new Error(payload?.error || "实盘跟踪策略加载失败")
      const data = Array.isArray(payload.data)
        ? (payload.data as FollowPoint[]).filter(
            (row) => typeof row?.date === "string" && Number.isFinite(Number(row.index)) && Number.isFinite(Number(row.strategy)),
          )
        : []
      setFollowPoints(data)
      setFollowPositions(Array.isArray(payload.latestPositions) ? payload.latestPositions : [])
    } catch (e) {
      setFollowError(e instanceof Error ? e.message : "实盘跟踪策略加载失败")
    } finally {
      setFollowLoading(false)
    }
  }

  async function downloadWorkbook() {
    setDownloading(true)
    setDownloadError(null)
    try {
      const res = await fetch("/api/all-weather/index-export", {
        headers: authHeaders(),
        cache: "no-store",
      })
      if (!res.ok) {
        const payload = await res.json().catch(() => null)
        throw new Error(payload?.error || "下载失败")
      }
      const blob = await res.blob()
      const disposition = res.headers.get("Content-Disposition") || ""
      const utfName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
      const fileName = utfName ? decodeURIComponent(utfName) : "全天候指数_CI011001_每日仓位调仓与净值.xlsx"
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = fileName
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
    } catch (e) {
      setDownloadError(e instanceof Error ? e.message : "下载失败")
    } finally {
      setDownloading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      setError(null)
      try {
        const res = await fetch("/api/all-weather/index", {
          headers: authHeaders(),
          cache: "no-store",
        })
        const payload = await res.json()
        if (!res.ok || !payload?.ok) throw new Error(payload?.error || "重建指数加载失败")
        const data = Array.isArray(payload.data)
          ? (payload.data as IndexPoint[]).filter(
              (row) => typeof row?.date === "string" && Number.isFinite(Number(row.value)) && Number(row.value) > 0,
            )
          : []
        if (!cancelled) {
          setPoints(data)
          if (typeof payload.label === "string" && payload.label.trim()) setLabel(payload.label.trim())
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "加载失败")
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  const chartData = useMemo(() => withDailyMoves(filterRange(points, range)), [points, range])
  const followChart = useMemo(() => {
    if (!followPoints.length) return []
    const end = followPoints[followPoints.length - 1]!.date
    let start = followPoints[0]!.date
    if (range === "ytd") start = `${end.slice(0, 4)}-01-01`
    else if (range === "1y") start = addYears(end, -1)
    else if (range === "3y") start = addYears(end, -3)
    const sliced = range === "all" ? followPoints : followPoints.filter((row) => row.date >= start)
    if (sliced.length < 2) return sliced
    const index0 = sliced[0]!.index
    const strategy0 = sliced[0]!.strategy
    return sliced.map((row) => ({
      ...row,
      index: index0 > 0 ? (row.index / index0) * 100 : row.index,
      strategy: strategy0 > 0 ? (row.strategy / strategy0) * 100 : row.strategy,
    }))
  }, [followPoints, range])
  const latest = chartData[chartData.length - 1]
  const first = chartData[0]
  const rangeReturn = first && latest && first.value > 0 ? latest.value / first.value - 1 : null
  const followLatest = followChart[followChart.length - 1]
  const followFirst = followChart[0]
  const followReturn =
    followFirst && followLatest && followFirst.strategy > 0 ? followLatest.strategy / followFirst.strategy - 1 : null
  const followIndexReturn =
    followFirst && followLatest && followFirst.index > 0 ? followLatest.index / followFirst.index - 1 : null
  const heldNow = followPositions.filter((row) => row.qty > 0)

  return (
    <Card className="border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-sm font-medium text-slate-800">{compare ? `${label}与实盘跟踪` : `${label}（重建）`}</div>
          <div className="text-xs text-slate-500">
            {compare
              ? "2025-01-02 起重定为 100 · IF / 513500 / T / AU / CU / SC 按重建权重交易"
              : "CI011001.WI · 国泰海通全天候指数重建序列"}
          </div>
        </div>
        {compare && followLatest ? (
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <div className="text-2xl font-semibold tabular-nums text-slate-900">{formatLevel(followLatest.strategy)}</div>
            {followReturn != null && (
              <div className={`text-sm font-medium tabular-nums ${pnlClass(followReturn)}`}>
                策略 {formatPct(followReturn)}
              </div>
            )}
            {followIndexReturn != null && (
              <div className={`text-sm font-medium tabular-nums ${pnlClass(followIndexReturn)}`}>
                指数 {formatPct(followIndexReturn)}
              </div>
            )}
            <div className="text-xs text-slate-400">{followLatest.date}</div>
          </div>
        ) : latest && (
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <div className="text-2xl font-semibold tabular-nums text-slate-900">{formatLevel(latest.value)}</div>
            {rangeReturn != null && (
              <div className={`text-sm font-medium tabular-nums ${pnlClass(rangeReturn)}`}>
                区间 {formatPct(rangeReturn)}
              </div>
            )}
            <div className="text-xs text-slate-400">{latest.date}</div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={compare ? "default" : "outline"}
            size="sm"
            onClick={() => {
              const next = !compare
              setCompare(next)
              if (next && followPoints.length < 2 && !followLoading) void loadFollow()
            }}
            disabled={loading || points.length < 2}
          >
            {followLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <GitCompare className="h-4 w-4" />}
            {compare ? "返回重建指数" : "对照实盘策略"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void downloadFollowWorkbook()}
            disabled={followDownloading || loading || points.length < 2}
          >
            {followDownloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {followDownloading ? "正在导出…" : "下载实盘策略"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void downloadWorkbook()}
            disabled={downloading || loading || points.length < 2}
          >
            {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {downloading ? "正在导出…" : "下载 Excel"}
          </Button>
          <div className="flex rounded-md border border-slate-200 bg-slate-50 p-0.5">
            {RANGES.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setRange(item.id)}
                className={`rounded px-2.5 py-1 text-xs ${
                  range === item.id ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      {downloadError && (
        <div className="mb-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {downloadError}
        </div>
      )}

      {loading ? (
        <div className="flex h-[calc(100vh-14rem)] min-h-[28rem] items-center justify-center text-sm text-slate-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          正在加载重建指数…
        </div>
      ) : error ? (
        <div className="flex h-[calc(100vh-14rem)] min-h-[28rem] items-center justify-center">
          <div className="max-w-md rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        </div>
      ) : chartData.length < 2 ? (
        <div className="flex h-[calc(100vh-14rem)] min-h-[28rem] items-center justify-center text-sm text-slate-500">
          暂无重建指数数据。请确认 CI011001 重建序列已导入（raw_ci011001_rebuild_daily 或 rebuild_index_levels.csv）。
        </div>
      ) : compare ? (
        followLoading ? (
          <div className="flex h-[calc(100vh-14rem)] min-h-[28rem] items-center justify-center text-sm text-slate-500">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            正在生成实盘跟踪策略…
          </div>
        ) : followError ? (
          <div className="flex h-[calc(100vh-14rem)] min-h-[28rem] items-center justify-center">
            <div className="max-w-md rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {followError}
            </div>
          </div>
        ) : followChart.length < 2 ? (
          <div className="flex h-[calc(100vh-14rem)] min-h-[28rem] items-center justify-center text-sm text-slate-500">
            暂无实盘跟踪策略曲线。
          </div>
        ) : (
          <div>
            <div className="h-[calc(100vh-18rem)] min-h-[24rem]">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={followChart} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} minTickGap={40} />
                  <YAxis
                    tick={{ fontSize: 11 }}
                    width={64}
                    domain={axisDomain(followChart.flatMap((row) => [row.index, row.strategy]))}
                    tickFormatter={(v: number) => formatLevel(Number(v), 0)}
                    allowDataOverflow
                  />
                  <Tooltip content={<FollowTooltip />} />
                  <Legend />
                  <Line type="linear" dataKey="index" name="重建指数" stroke="#b91c1c" dot={false} isAnimationActive={false} />
                  <Line type="linear" dataKey="strategy" name="实盘跟踪策略" stroke="#1d4ed8" dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            {heldNow.length > 0 && (
              <div className="mt-3 text-xs text-slate-500">
                最新持仓：
                {heldNow.map((row) => `${row.label} ${row.contract} × ${row.qty}`).join(" · ")}
              </div>
            )}
          </div>
        )
      ) : (
        <div className="h-[calc(100vh-14rem)] min-h-[28rem]">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="date" tick={{ fontSize: 11 }} minTickGap={40} />
              <YAxis
                tick={{ fontSize: 11 }}
                width={64}
                domain={axisDomain(chartData.map((d) => d.value))}
                tickFormatter={(v: number) => formatLevel(Number(v), 0)}
                allowDataOverflow
              />
              <Tooltip content={<IndexTooltip />} />
              <Area
                type="linear"
                dataKey="value"
                stroke="#b91c1c"
                fill="#fecaca"
                baseValue="dataMin"
                dot={false}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  )
}
