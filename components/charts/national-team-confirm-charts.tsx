"use client"

import { useEffect, useMemo, useState } from "react"
import ReactECharts from "echarts-for-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { DateInput } from "@/components/ui/date-input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { holderGroupLabel } from "@/lib/ma/national-team-holders"

type FamilyCount = { up: number; down: number; n: number }

type FingerprintPoint = {
  date: string
  pool_net: number | null
  pool_up: number
  pool_down: number
  pool_n: number
  families: Record<string, FamilyCount>
  csi300: number | null
  csi300_ret: number | null
  contra: boolean
  sync_csi300: boolean
}

type SplitRow = {
  ts_code: string
  name: string
  family: string
  share_chg: number | null
  net_flow: number | null
}

type FingerprintPayload = {
  bounds: { min: string | null; max: string | null }
  start?: string
  end?: string
  series: FingerprintPoint[]
  split_date: string | null
  split: SplitRow[]
  stacked: { dates: string[]; series: Array<{ key: string; name: string; data: Array<number | null> }> }
  error?: string
}

type HolderPayload = {
  pending: boolean
  fund: string
  flagships: Array<{ tsCode: string; name: string }>
  groups: Array<{ id: string; label: string }>
  etf: {
    reports: string[]
    series: Array<{ date: string; huijin: number | null; huijin_am: number | null; total: number | null; funds: number }>
    latest: Array<{
      ts_code: string
      name: string
      report_date: string
      huijin_shares: number | null
      huijin_am_shares: number | null
      huijin_ratio: number | null
      huijin_am_ratio: number | null
      combined_ratio: number | null
      present: boolean
    }>
    latest_date: string | null
  }
  stocks: {
    reports: string[]
    series: Array<Record<string, string | number | null>>
    latest: Array<{
      ts_code: string
      name: string
      holder_group: string
      market_cap: number | null
      ratio: number | null
      hold_change: string | null
    }>
    latest_date: string | null
  }
  overlay: {
    fund: string
    fund_name: string
    daily: Array<{ date: string; shares: number | null }>
    disclosed: Array<{ date: string; shares: number }>
    pool_daily: Array<{ date: string; shares: number | null }>
    pool_disclosed: Array<{ date: string; shares: number | null }>
  }
  error?: string
}

const STACK_COLORS = ["#ef4444", "#f97316", "#eab308", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899", "#64748b", "#94a3b8"]
const GROUP_COLORS: Record<string, string> = {
  huijin: "#dc2626",
  huijin_am: "#f97316",
  zhengjin: "#2563eb",
  wutongshu: "#7c3aed",
  fengshan: "#0f766e",
  kunteng: "#a16207",
}

function fmtYi(v: number | null | undefined, digits = 1, signed = false): string {
  if (v == null || !Number.isFinite(v)) return "—"
  const abs = Math.abs(v).toFixed(digits)
  if (!signed) return abs
  if (v > 0) return `+${abs}`
  if (v < 0) return `-${abs}`
  return abs
}

function fmtShares(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—"
  return `${v.toFixed(1)} 亿份`
}

function shiftMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number)
  const dt = new Date(y, m - 1 + months, d)
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`
}

export default function NationalTeamConfirmCharts() {
  const [fp, setFp] = useState<FingerprintPayload | null>(null)
  const [holders, setHolders] = useState<HolderPayload | null>(null)
  const [fpError, setFpError] = useState<string | null>(null)
  const [holderError, setHolderError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [start, setStart] = useState("")
  const [end, setEnd] = useState("")
  const [splitDate, setSplitDate] = useState("")
  const [fund, setFund] = useState("510300.SH")

  async function loadFingerprints(nextStart = start, nextEnd = end, nextDate = splitDate) {
    const qs = new URLSearchParams()
    if (nextStart) qs.set("start", nextStart)
    if (nextEnd) qs.set("end", nextEnd)
    if (nextDate) qs.set("date", nextDate)
    const res = await fetch(`/ma/api/stock/national-team/fingerprints?${qs}`, { cache: "no-store" })
    const data = (await res.json()) as FingerprintPayload
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
    setFp(data)
    if (!nextStart && data.start) setStart(data.start)
    if (!nextEnd && data.end) setEnd(data.end)
    if (!nextDate && data.split_date) setSplitDate(data.split_date)
  }

  async function loadHolders(nextFund = fund) {
    const qs = nextFund ? `?fund=${encodeURIComponent(nextFund)}` : ""
    const res = await fetch(`/ma/api/stock/national-team/holders${qs}`, { cache: "no-store" })
    const data = (await res.json()) as HolderPayload
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
    setHolders(data)
  }

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      try {
        await Promise.all([loadFingerprints("", "", ""), loadHolders(fund)])
        if (!cancelled) {
          setFpError(null)
          setHolderError(null)
        }
      } catch (e) {
        if (!cancelled) setFpError(e instanceof Error ? e.message : "加载失败")
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
    // initial load only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!holders?.pending) return
    const timer = window.setInterval(() => {
      void loadHolders(fund).catch((e) => setHolderError(e instanceof Error ? e.message : "加载失败"))
    }, 15_000)
    return () => window.clearInterval(timer)
  }, [holders?.pending, fund])

  const series = fp?.series ?? []
  const latest = series.at(-1)
  const lastContra = [...series].reverse().find((p) => p.contra)
  const lastSync = [...series].reverse().find((p) => p.sync_csi300)

  const syncOption = useMemo(() => {
    const dates = series.map((p) => p.date)
    const families = ["沪深300", "上证50", "中证500"]
    return {
      tooltip: { trigger: "axis" },
      legend: { top: 0 },
      grid: { left: 48, right: 24, top: 36, bottom: 32 },
      xAxis: { type: "category", data: dates, axisLabel: { fontSize: 10 } },
      yAxis: { type: "value", name: "份额增加只数", minInterval: 1 },
      series: families.map((family, i) => ({
        name: family,
        type: "line",
        showSymbol: false,
        data: series.map((p) => p.families[family]?.up ?? 0),
        lineStyle: { width: 1.8 },
        itemStyle: { color: ["#ef4444", "#f59e0b", "#3b82f6"][i] },
      })),
    }
  }, [series])

  const contraOption = useMemo(() => {
    const dates = series.map((p) => p.date)
    return {
      tooltip: { trigger: "axis" },
      legend: { top: 0 },
      grid: { left: 52, right: 48, top: 36, bottom: 32 },
      xAxis: { type: "category", data: dates, axisLabel: { fontSize: 10 } },
      yAxis: [
        { type: "value", name: "净申赎 亿元" },
        { type: "value", name: "沪深300 %", splitLine: { show: false } },
      ],
      series: [
        {
          name: "观察池净申赎",
          type: "bar",
          itemStyle: { color: "#fca5a5" },
          data: series.map((p) => ({
            value: p.pool_net,
            itemStyle: { color: p.contra ? "#dc2626" : (p.pool_net ?? 0) >= 0 ? "#fca5a5" : "#6ee7b7" },
          })),
        },
        {
          name: "沪深300涨跌",
          type: "line",
          yAxisIndex: 1,
          showSymbol: false,
          data: series.map((p) => p.csi300_ret),
          lineStyle: { width: 1.4, color: "#64748b" },
        },
      ],
    }
  }, [series])

  const stackedOption = useMemo(() => {
    const stacked = fp?.stacked
    if (!stacked) return null
    return {
      tooltip: { trigger: "axis" },
      legend: { top: 0, type: "scroll" },
      grid: { left: 52, right: 24, top: 48, bottom: 32 },
      xAxis: { type: "category", data: stacked.dates, axisLabel: { fontSize: 10 } },
      yAxis: { type: "value", name: "净申赎 亿元" },
      series: stacked.series.map((s, i) => ({
        name: s.name,
        type: "bar",
        stack: "flow",
        data: s.data,
        itemStyle: { color: STACK_COLORS[i % STACK_COLORS.length] },
      })),
    }
  }, [fp?.stacked])

  const etfHolderOption = useMemo(() => {
    const rows = holders?.etf.series ?? []
    return {
      tooltip: { trigger: "axis" },
      legend: { top: 0 },
      grid: { left: 52, right: 24, top: 36, bottom: 32 },
      xAxis: { type: "category", data: rows.map((r) => r.date) },
      yAxis: { type: "value", name: "亿份" },
      series: [
        { name: "汇金投资", type: "line", data: rows.map((r) => r.huijin), showSymbol: true, itemStyle: { color: "#dc2626" } },
        { name: "汇金资管", type: "line", data: rows.map((r) => r.huijin_am), showSymbol: true, itemStyle: { color: "#f97316" } },
        { name: "合计", type: "line", data: rows.map((r) => r.total), showSymbol: true, itemStyle: { color: "#7f1d1d" } },
      ],
    }
  }, [holders?.etf.series])

  const stockOption = useMemo(() => {
    const rows = holders?.stocks.series ?? []
    const groups = holders?.groups ?? []
    return {
      tooltip: { trigger: "axis" },
      legend: { top: 0 },
      grid: { left: 56, right: 24, top: 36, bottom: 32 },
      xAxis: { type: "category", data: rows.map((r) => String(r.date)) },
      yAxis: { type: "value", name: "持股市值 亿元" },
      series: groups.map((g) => ({
        name: g.label,
        type: "line",
        showSymbol: false,
        data: rows.map((r) => r[`${g.id}_cap`]),
        itemStyle: { color: GROUP_COLORS[g.id] },
      })),
    }
  }, [holders?.groups, holders?.stocks.series])

  const overlayOption = useMemo(() => {
    const daily = holders?.overlay.daily ?? []
    const disclosed = [...(holders?.overlay.disclosed ?? [])].sort((a, b) => a.date.localeCompare(b.date))
    let idx = 0
    let last: number | null = null
    const step = daily.map((p) => {
      while (idx < disclosed.length && disclosed[idx].date <= p.date) {
        last = disclosed[idx].shares
        idx += 1
      }
      return last
    })
    return {
      tooltip: { trigger: "axis" },
      legend: { top: 0 },
      grid: { left: 52, right: 24, top: 36, bottom: 32 },
      xAxis: { type: "category", data: daily.map((p) => p.date), axisLabel: { fontSize: 10 } },
      yAxis: { type: "value", name: "亿份" },
      series: [
        { name: "日频总份额", type: "line", showSymbol: false, data: daily.map((p) => p.shares), itemStyle: { color: "#0f766e" } },
        { name: "披露汇金合计", type: "line", step: "end", showSymbol: true, data: step, itemStyle: { color: "#dc2626" } },
      ],
    }
  }, [holders?.overlay])

  async function applyRange() {
    setLoading(true)
    try {
      await loadFingerprints(start, end, splitDate)
      setFpError(null)
    } catch (e) {
      setFpError(e instanceof Error ? e.message : "加载失败")
    } finally {
      setLoading(false)
    }
  }

  async function applySplitDate(value: string) {
    setSplitDate(value)
    try {
      await loadFingerprints(start, end, value)
    } catch (e) {
      setFpError(e instanceof Error ? e.message : "加载失败")
    }
  }

  async function applyFund(value: string) {
    setFund(value)
    try {
      await loadHolders(value)
      setHolderError(null)
    } catch (e) {
      setHolderError(e instanceof Error ? e.message : "加载失败")
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>国家队确认层</CardTitle>
          <CardDescription>
            日频份额指纹用已入库的观察池数据。汇金 / 证金持仓来自基金中报年报和十大流通股东，用来核对净申赎图上的买家是不是披露里的那些账户。
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Summary label="最近交易日" value={latest?.date ?? "—"} hint={latest ? `沪深300 ${fmtYi(latest.csi300_ret, 2, true)}%` : "等待份额"} />
          <Summary
            label="最近逆市申购"
            value={lastContra?.date ?? "—"}
            hint={lastContra ? `净申赎 ${fmtYi(lastContra.pool_net, 1, true)} 亿元` : "区间内暂无"}
          />
          <Summary
            label="最近沪深300同步申购"
            value={lastSync?.date ?? "—"}
            hint={lastSync ? `${lastSync.families["沪深300"]?.up ?? 0}/${lastSync.families["沪深300"]?.n ?? 0} 只份额增加` : "区间内暂无"}
          />
          <Summary
            label="最近汇金 ETF 披露"
            value={holders?.etf.latest_date ?? (holders?.pending ? "拉取中" : "—")}
            hint={holders?.etf.series.at(-1) ? `合计 ${fmtShares(holders.etf.series.at(-1)?.total)}` : "中报 / 年报"}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="gap-3">
          <div>
            <CardTitle>宽基 ETF 前十大持有人里的汇金份额</CardTitle>
            <CardDescription>
              中央汇金投资、中央汇金资产管理在观察池 ETF 中报 / 年报前十大持有人中的份额合计。报告期末持仓，不是当日买卖。
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {holderError ? (
            <Empty text={holderError} />
          ) : holders?.pending && !holders.etf.series.length ? (
            <Empty text="正在拉取基金持有人披露…" />
          ) : !holders?.etf.series.length ? (
            <Empty text="暂无汇金 ETF 持有人数据" />
          ) : (
            <>
              <ReactECharts option={etfHolderOption} style={{ height: 320 }} opts={{ renderer: "canvas" }} notMerge />
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="py-2 pr-3 font-medium">ETF</th>
                      <th className="py-2 pr-3 font-medium">汇金投资</th>
                      <th className="py-2 pr-3 font-medium">汇金资管</th>
                      <th className="py-2 font-medium">合计占比</th>
                    </tr>
                  </thead>
                  <tbody>
                    {holders.etf.latest.map((row) => (
                      <tr key={row.ts_code} className="border-b last:border-0">
                        <td className="py-2 pr-3">{row.name}</td>
                        <td className="py-2 pr-3">{row.present ? `${fmtShares(row.huijin_shares)} / ${fmtYi(row.huijin_ratio, 2)}%` : "未进入前十大"}</td>
                        <td className="py-2 pr-3">{row.huijin_am_shares != null ? `${fmtShares(row.huijin_am_shares)} / ${fmtYi(row.huijin_am_ratio, 2)}%` : "—"}</td>
                        <td className="py-2">{row.combined_ratio != null ? `${row.combined_ratio.toFixed(2)}%` : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>股票层面的国家队股东</CardTitle>
          <CardDescription>
            十大流通股东中的汇金投资、汇金资管、证金、梧桐树、凤山、坤藤，按机构分开统计持股市值。梧桐树等平台近年较少出现在前十大。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {holderError ? (
            <Empty text={holderError} />
          ) : holders?.pending && !holders.stocks.series.length ? (
            <Empty text="正在拉取股票国家队股东…" />
          ) : !holders?.stocks.series.length ? (
            <Empty text="暂无股票国家队股东数据" />
          ) : (
            <>
              <ReactECharts option={stockOption} style={{ height: 340 }} opts={{ renderer: "canvas" }} notMerge />
              <p className="mt-2 text-xs text-muted-foreground">
                最近报告期 {holders.stocks.latest_date ?? "—"}。下表按该期持股市值列出前 40 条。
              </p>
              <div className="mt-3 max-h-72 overflow-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="py-2 pr-3 font-medium">股票</th>
                      <th className="py-2 pr-3 font-medium">机构</th>
                      <th className="py-2 pr-3 font-medium">市值 亿元</th>
                      <th className="py-2 pr-3 font-medium">占比</th>
                      <th className="py-2 font-medium">变动</th>
                    </tr>
                  </thead>
                  <tbody>
                    {holders.stocks.latest.map((row) => (
                      <tr key={`${row.ts_code}-${row.holder_group}`} className="border-b last:border-0">
                        <td className="py-1.5 pr-3">{row.name}</td>
                        <td className="py-1.5 pr-3">{holderGroupLabel(row.holder_group)}</td>
                        <td className="py-1.5 pr-3">{fmtYi(row.market_cap, 1)}</td>
                        <td className="py-1.5 pr-3">{row.ratio != null ? `${row.ratio.toFixed(2)}%` : "—"}</td>
                        <td className="py-1.5">{row.hold_change ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <CardTitle>同一指数多只 ETF 同步申购</CardTitle>
              <CardDescription>
                每个交易日统计沪深300、上证50、中证500 观察池里份额增加的只数。同一指数多只一起增加，比单只 ETF 流入更接近篮子买入。
              </CardDescription>
            </div>
            <RangeControls
              start={start}
              end={end}
              min={fp?.bounds.min}
              max={fp?.bounds.max}
              onStart={setStart}
              onEnd={setEnd}
              onApply={() => void applyRange()}
              onYear={() => {
                if (!fp?.bounds.max) return
                const nextStart = shiftMonths(fp.bounds.max, -12)
                setStart(nextStart)
                setEnd(fp.bounds.max)
                void loadFingerprints(nextStart, fp.bounds.max, splitDate)
              }}
            />
          </div>
        </CardHeader>
        <CardContent>
          {fpError ? <Empty text={fpError} /> : loading && !series.length ? <Empty text="加载同步申购…" /> : !series.length ? <Empty text="所选区间暂无数据" /> : (
            <ReactECharts option={syncOption} style={{ height: 320 }} opts={{ renderer: "canvas" }} notMerge />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>逆市申购</CardTitle>
          <CardDescription>
            红柱是观察池净申赎为正、且沪深300当日下跌的交易日。国家队买入在下跌日更有辨识度。灰线是沪深300涨跌幅。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {fpError ? <Empty text={fpError} /> : !series.length ? <Empty text="所选区间暂无数据" /> : (
            <ReactECharts option={contraOption} style={{ height: 320 }} opts={{ renderer: "canvas" }} notMerge />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <CardTitle>单只 ETF 净申赎拆分</CardTitle>
              <CardDescription>
                把观察池当日净申赎拆到单只 ETF。堆叠图保留区间内绝对净申赎最大的 8 只，其余合并为其他。
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <DateInput value={splitDate} onChange={(v) => void applySplitDate(v)} min={fp?.bounds.min ?? undefined} max={fp?.bounds.max ?? undefined} />
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {fpError ? <Empty text={fpError} /> : !stackedOption ? <Empty text="所选区间暂无数据" /> : (
            <>
              <ReactECharts option={stackedOption} style={{ height: 340 }} opts={{ renderer: "canvas" }} notMerge />
              <div className="mt-4 max-h-72 overflow-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="py-2 pr-3 font-medium">ETF</th>
                      <th className="py-2 pr-3 font-medium">指数</th>
                      <th className="py-2 pr-3 font-medium">份额变动</th>
                      <th className="py-2 font-medium">净申赎 亿元</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(fp?.split ?? []).slice(0, 20).map((row) => (
                      <tr key={row.ts_code} className="border-b last:border-0">
                        <td className="py-1.5 pr-3">{row.name}</td>
                        <td className="py-1.5 pr-3">{row.family}</td>
                        <td className="py-1.5 pr-3">{row.share_chg != null ? row.share_chg.toLocaleString("zh-CN") : "—"}</td>
                        <td className={cn("py-1.5", (row.net_flow ?? 0) > 0 ? "text-red-500" : (row.net_flow ?? 0) < 0 ? "text-emerald-600" : "")}>
                          {fmtYi(row.net_flow, 2, true)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <CardTitle>披露持仓 vs 日频份额</CardTitle>
              <CardDescription>
                把报告期披露的汇金合计份额叠在该 ETF 的日频总份额上。报告日后若日频份额和披露持仓同向变动，观察池代理更可信。
              </CardDescription>
            </div>
            <Select value={fund} onValueChange={(v) => void applyFund(v)}>
              <SelectTrigger className="w-[240px]">
                <SelectValue placeholder="选择 ETF" />
              </SelectTrigger>
              <SelectContent>
                {(holders?.flagships ?? [{ tsCode: "510300.SH", name: "沪深300ETF华泰柏瑞" }]).map((item) => (
                  <SelectItem key={item.tsCode} value={item.tsCode}>{item.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          {holderError ? (
            <Empty text={holderError} />
          ) : holders?.pending && !holders.overlay.daily.length ? (
            <Empty text="正在对齐披露持仓和日频份额…" />
          ) : !holders?.overlay.daily.length ? (
            <Empty text="暂无对照数据" />
          ) : (
            <ReactECharts option={overlayOption} style={{ height: 340 }} opts={{ renderer: "canvas" }} notMerge />
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function Summary({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="min-w-0 rounded-lg border bg-card px-3 py-2.5 shadow-sm">
      <div className="text-[11px] text-muted-foreground leading-none">{label}</div>
      <div className="mt-1 truncate text-lg font-semibold tracking-tight">{value}</div>
      <div className="mt-1 text-[11px] text-muted-foreground leading-snug">{hint}</div>
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return (
    <div className="flex h-[240px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
      {text}
    </div>
  )
}

function RangeControls({
  start,
  end,
  min,
  max,
  onStart,
  onEnd,
  onApply,
  onYear,
}: {
  start: string
  end: string
  min?: string | null
  max?: string | null
  onStart: (v: string) => void
  onEnd: (v: string) => void
  onApply: () => void
  onYear: () => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <DateInput value={start} onChange={onStart} min={min ?? undefined} max={max ?? undefined} />
      <span className="text-xs text-muted-foreground">至</span>
      <DateInput value={end} onChange={onEnd} min={min ?? undefined} max={max ?? undefined} />
      <Button size="sm" variant="outline" onClick={onApply}>应用</Button>
      <Button size="sm" variant="ghost" onClick={onYear}>近1年</Button>
    </div>
  )
}
