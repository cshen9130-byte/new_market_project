"use client"

import { useEffect, useMemo, useState, type ComponentProps } from "react"
import ReactECharts from "echarts-for-react"
import {
  DEFAULT_WEIGHTS,
  normalizeWeights,
  scorePoints,
  type DabanRawPoint,
  type DabanScoredPoint,
  type DabanWeights,
  type SessionPhase,
} from "@/lib/ma/daban-temperature"

const RED = "#c62828"
const BLUE = "#3d6f9c"
const GOLD = "#b8860b"
const GREEN = "#5f7d4a"
const WEIGHT_KEY = "daban-temperature-weights"
const POLL_MS = 60_000

type Payload = {
  clock: string
  phase: SessionPhase
  indexName: string
  points: DabanRawPoint[]
}

type Percents = Record<keyof DabanWeights, number>

const DEFAULT_PERCENTS: Percents = {
  breadth: DEFAULT_WEIGHTS.breadth * 100,
  height: DEFAULT_WEIGHTS.height * 100,
  quality: DEFAULT_WEIGHTS.quality * 100,
  tape: DEFAULT_WEIGHTS.tape * 100,
}

type TipRow = { seriesName?: string; marker?: string; value?: unknown; axisValue?: string }

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char] ?? char)
}

function readPercents(): Percents {
  try {
    const parsed = JSON.parse(localStorage.getItem(WEIGHT_KEY) ?? "") as Partial<Percents>
    const num = (key: keyof Percents) => {
      const value = Number(parsed[key])
      return Number.isFinite(value) && value >= 0 && value <= 100 ? value : DEFAULT_PERCENTS[key]
    }
    return { breadth: num("breadth"), height: num("height"), quality: num("quality"), tape: num("tape") }
  } catch {
    return { ...DEFAULT_PERCENTS }
  }
}

function weightsFrom(percents: Percents): DabanWeights {
  return normalizeWeights({
    breadth: percents.breadth,
    height: percents.height,
    quality: percents.quality,
    tape: percents.tape,
  })
}

function phaseText(phase: SessionPhase): string {
  if (phase === "morning") return "上午档随行情更新，11:31 固定"
  if (phase === "lunch") return "上午档已固定在午盘"
  if (phase === "afternoon") return "下午档随行情更新，15:02 固定"
  if (phase === "after") return "今日上午和下午都已记入"
  return "盘前，图上收到上一个交易日"
}

function fmt(value: number | null | undefined, digits: number): string {
  if (value == null || !Number.isFinite(value)) return "—"
  return value.toFixed(digits)
}

function signedPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—"
  const text = `${value > 0 ? "+" : ""}${value.toFixed(2)}%`
  return text
}

function ratePct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—"
  return `${(value * 100).toFixed(1)}%`
}

function tip(params: TipRow | TipRow[], format: (name: string, value: number) => string): string {
  const rows = Array.isArray(params) ? params : [params]
  const lines = [escapeHtml(rows[0]?.axisValue ?? "")]
  for (const row of rows) {
    const value = typeof row.value === "number" ? row.value : null
    const text = value == null ? "—" : format(row.seriesName ?? "", value)
    lines.push(`${row.marker ?? ""}${escapeHtml(row.seriesName ?? "")}　${text}`)
  }
  return lines.join("<br/>")
}

function categoryAxis(labels: string[]) {
  return {
    type: "category" as const,
    data: labels,
    boundaryGap: false,
    axisLabel: {
      fontSize: 10,
      color: "#71717a",
      interval: 0,
      formatter: (value: string, index: number) => (index % 4 === 0 ? value.replace(" ", "\n") : ""),
    },
    axisTick: { show: false },
    axisLine: { lineStyle: { color: "#e4e4e7" } },
  }
}

function line(name: string, color: string, data: Array<number | null>, yAxisIndex = 0) {
  return {
    name,
    type: "line" as const,
    yAxisIndex,
    data,
    smooth: 0,
    showSymbol: false,
    connectNulls: false,
    lineStyle: { width: 1.6, color },
    itemStyle: { color },
  }
}

function valueAxis(name: string, extra?: Record<string, unknown>) {
  return {
    type: "value" as const,
    name,
    nameTextStyle: { color: "#71717a", fontSize: 11 },
    axisLabel: { color: "#71717a", fontSize: 10 },
    splitLine: { lineStyle: { color: "#f4f4f5" } },
    ...extra,
  }
}

function chartTitle(text: string) {
  return { text, left: 8, top: 4, textStyle: { fontSize: 13, fontWeight: 600, color: "#27272a" } }
}

export function DabanTemperatureCharts() {
  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [percents, setPercents] = useState<Percents>(DEFAULT_PERCENTS)

  useEffect(() => {
    setPercents(readPercents())
  }, [])

  useEffect(() => {
    let cancelled = false
    const load = () => {
      fetch("/ma/api/private-funds/market/strategy-environment/daban-temperature", { cache: "no-store" })
        .then(async (res) => {
          const json = (await res.json()) as Payload & { error?: string }
          if (!res.ok) throw new Error(json.error || "加载失败")
          if (!cancelled) {
            setData(json)
            setError(null)
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return
          setError(err instanceof Error ? err.message : "加载失败")
        })
    }
    load()
    const timer = window.setInterval(load, POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [])

  const weights = useMemo(() => weightsFrom(percents), [percents])
  const scored = useMemo(() => (data ? scorePoints(data.points, weights) : []), [data, weights])
  const latest = scored[scored.length - 1] ?? null
  const typedSum = percents.breadth + percents.height + percents.quality + percents.tape
  const options = useMemo(() => (scored.length ? buildOptions(scored, data?.indexName ?? "上证指数") : null), [scored, data?.indexName])

  function setWeight(key: keyof Percents, raw: string) {
    const value = raw === "" ? 0 : Number(raw)
    if (!Number.isFinite(value) || value < 0 || value > 100) return
    const next = { ...percents, [key]: value }
    setPercents(next)
    localStorage.setItem(WEIGHT_KEY, JSON.stringify(next))
  }

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">四维打板温度</h2>
        <p className="mt-1 text-xs text-zinc-500">
          {data ? `${data.clock} · ${phaseText(data.phase)}` : "每个交易日两个读数：上午截至 11:30，下午截至 15:00。"}
          {latest?.live ? " 当前这一档每分钟重算。" : ""}
        </p>
      </div>

      {error && !data && (
        <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>
      )}
      {!data && !error && <div className="flex h-24 items-center text-sm text-zinc-500">正在读取半日打板温度…</div>}

      {latest && (
        <div className="overflow-x-auto rounded-xl border border-border/60 bg-white shadow-sm">
          <table className="w-full min-w-[40rem] text-sm">
            <thead className="bg-zinc-50 text-xs text-zinc-500">
              <tr>
                <th className="px-3 py-2 text-left font-medium">维度</th>
                <th className="px-3 py-2 text-right font-medium">权重</th>
                <th className="px-3 py-2 text-left font-medium">指标</th>
                <th className="px-3 py-2 text-right font-medium">最新得分</th>
              </tr>
            </thead>
            <tbody className="text-zinc-800">
              <WeightRow
                name="A 情绪广度"
                value={percents.breadth}
                onChange={(raw) => setWeight("breadth", raw)}
                detail="涨停 / 连板 / 首板家数"
                reading={`涨停 ${latest.sealed} · 连板 ${latest.boards} · 首板 ${latest.first}`}
                score={latest.breadth}
              />
              <WeightRow
                name="B 情绪高度"
                value={percents.height}
                onChange={(raw) => setWeight("height", raw)}
                detail="最高连板数 + 2板以上家数"
                reading={`最高 ${latest.height} 板 · 2板以上 ${latest.multi}`}
                score={latest.heightScore}
              />
              <WeightRow
                name="C 承接质量"
                value={percents.quality}
                onChange={(raw) => setWeight("quality", raw)}
                detail="封板率 + 晋级率"
                reading={`封板率 ${ratePct(latest.sealRate)} · 晋级率 ${ratePct(latest.promo)} · 炸板 ${latest.broken}`}
                score={latest.quality}
              />
              <WeightRow
                name="D 市场温度"
                value={percents.tape}
                onChange={(raw) => setWeight("tape", raw)}
                detail={`两市成交额 + ${data?.indexName ?? "上证指数"}涨跌`}
                reading={`成交额 ${fmt(latest.amountYi, 0)} 亿 · 上证 ${signedPct(latest.indexPct)}`}
                score={latest.tape}
              />
              <tr className="border-t border-zinc-200 font-medium">
                <td className="px-3 py-2">总分</td>
                <td className="px-3 py-2 text-right text-xs text-zinc-400">{typedSum === 100 ? "" : `合计 ${typedSum}%，已归一`}</td>
                <td className="px-3 py-2 text-xs text-zinc-400">{latest.label}{latest.asOf ? ` · 截至 ${latest.asOf}` : ""}</td>
                <td className="px-3 py-2 text-right">
                  {latest.total.toFixed(1)} <span className={toneClass(latest.tone)}>{latest.tone}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {options && (
        <div className="space-y-3">
          <ChartCard option={options.temperature} height={320} />
          <div className="grid gap-3 lg:grid-cols-2">
            <ChartCard option={options.breadth} height={280} />
            <ChartCard option={options.height} height={280} />
            <ChartCard option={options.quality} height={280} />
            <ChartCard option={options.tape} height={280} />
          </div>
          <p className="text-xs leading-5 text-zinc-500">
            每个交易日两个点。上午是 11:30 的涨停池和炸板池，下午是 15:00 的收盘池；上午盘中和下午盘中，当前这一档用最新行情重算，页面每分钟刷新。
            11:31 到 12:59 市场停着，这时记下的上午就是午盘实况。更早的上午若没有这份快照，则只计入 11:30 前已经封住、并且午后没有再封一次的股票，午后炸板的不在上午里，家数会少一些。
            连板家数和 2 板以上家数是同一口径。晋级率是这一档仍封板、且上一交易日收盘也封板的家数，除以昨日收盘涨停家数。封板率是封板家数除以封板加炸板。
            得分拿同一档（上午对上午、下午对下午）近 40 个交易日比位置。广度是涨停、连板、首板三家数的分位平均。高度是最高连板（7 板记 100）和 2 板以上家数分位的平均。承接是封板率，加上晋级率从 8% 到 50% 映射到 0–100。市场温度是成交额分位，加上上证涨跌（涨 2% 记 100，跌 2% 记 0）。
            当天成交额是沪市加深市的分时累计。更早的上午成交额，是把当日全 A 成交额按沪深 30 分钟成交量拆到 11:30。权重改完四项会重新归一。80 分以上过热，65 分以上偏热，45 分以上中性，30 分以上偏冷，再低是退潮。
          </p>
        </div>
      )}
    </section>
  )
}

function toneClass(tone: string): string {
  if (tone === "过热" || tone === "偏热") return "text-red-700"
  if (tone === "偏冷" || tone === "退潮") return "text-sky-800"
  return "text-zinc-500"
}

function WeightRow({
  name,
  value,
  onChange,
  detail,
  reading,
  score,
}: {
  name: string
  value: number
  onChange: (raw: string) => void
  detail: string
  reading: string
  score: number
}) {
  return (
    <tr className="border-t border-zinc-100">
      <td className="px-3 py-2">{name}</td>
      <td className="px-3 py-2 text-right">
        <input
          aria-label={`${name}权重`}
          type="number"
          min={0}
          max={100}
          step={1}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="w-14 rounded border border-zinc-200 px-1 py-0.5 text-right text-xs"
        />
        <span className="ml-1 text-xs text-zinc-400">%</span>
      </td>
      <td className="px-3 py-2">
        <div>{detail}</div>
        <div className="text-xs text-zinc-400">{reading}</div>
      </td>
      <td className="px-3 py-2 text-right font-medium">{score.toFixed(1)}</td>
    </tr>
  )
}

function ChartCard({ option, height }: { option: ComponentProps<typeof ReactECharts>["option"]; height: number }) {
  return (
    <div className="rounded-xl border border-border/60 bg-white p-2 shadow-sm">
      <ReactECharts option={option} style={{ height, width: "100%" }} notMerge lazyUpdate />
    </div>
  )
}

function buildOptions(points: DabanScoredPoint[], indexName: string) {
  const labels = points.map((point) => point.label)
  const axis = categoryAxis(labels)
  const grid = { left: 52, right: 52, top: 48, bottom: 46 }
  const tipBase = { trigger: "axis" as const, axisPointer: { type: "line" as const } }
  return {
    temperature: {
      title: chartTitle("温度分"),
      tooltip: { ...tipBase, formatter: (params: TipRow | TipRow[]) => tip(params, (_name, value) => value.toFixed(1)) },
      legend: { top: 8, right: 12, textStyle: { fontSize: 11 } },
      grid,
      xAxis: axis,
      yAxis: valueAxis("分", { min: 0, max: 100 }),
      series: [
        {
          ...line("总分", RED, points.map((point) => point.total)),
          lineStyle: { width: 2.2, color: RED },
          markLine: {
            silent: true,
            symbol: "none",
            data: [
              { yAxis: 65, label: { formatter: "偏热", color: "#a1a1aa", fontSize: 10 }, lineStyle: { color: "#f0c2be", type: "dashed" } },
              { yAxis: 45, label: { formatter: "中性", color: "#a1a1aa", fontSize: 10 }, lineStyle: { color: "#e4e4e7", type: "dashed" } },
            ],
          },
        },
        line("广度", GOLD, points.map((point) => point.breadth)),
        line("高度", BLUE, points.map((point) => point.heightScore)),
        line("承接", GREEN, points.map((point) => point.quality)),
        line("温度", "#7a6a58", points.map((point) => point.tape)),
      ],
    },
    breadth: {
      title: chartTitle("情绪广度"),
      tooltip: { ...tipBase, formatter: (params: TipRow | TipRow[]) => tip(params, (_name, value) => `${Math.round(value)} 家`) },
      legend: { top: 8, right: 12, textStyle: { fontSize: 11 } },
      grid,
      xAxis: axis,
      yAxis: valueAxis("家"),
      series: [
        line("涨停", RED, points.map((point) => point.sealed)),
        line("连板", BLUE, points.map((point) => point.boards)),
        line("首板", GOLD, points.map((point) => point.first)),
      ],
    },
    height: {
      title: chartTitle("情绪高度"),
      tooltip: {
        ...tipBase,
        formatter: (params: TipRow | TipRow[]) =>
          tip(params, (name, value) => (name === "最高连板" ? `${Math.round(value)} 板` : `${Math.round(value)} 家`)),
      },
      legend: { top: 8, right: 12, textStyle: { fontSize: 11 } },
      grid,
      xAxis: axis,
      yAxis: [valueAxis("家"), valueAxis("板", { splitLine: { show: false } })],
      series: [
        line("2板以上", RED, points.map((point) => point.multi)),
        line("最高连板", BLUE, points.map((point) => point.height), 1),
      ],
    },
    quality: {
      title: chartTitle("承接质量"),
      tooltip: { ...tipBase, formatter: (params: TipRow | TipRow[]) => tip(params, (_name, value) => `${value.toFixed(1)}%`) },
      legend: { top: 8, right: 12, textStyle: { fontSize: 11 } },
      grid,
      xAxis: axis,
      yAxis: valueAxis("%", { min: 0, max: 100, axisLabel: { color: "#71717a", fontSize: 10, formatter: "{value}" } }),
      series: [
        line("封板率", RED, points.map((point) => (point.sealRate == null ? null : point.sealRate * 100))),
        line("晋级率", BLUE, points.map((point) => (point.promo == null ? null : point.promo * 100))),
      ],
    },
    tape: {
      title: chartTitle("市场温度"),
      tooltip: {
        ...tipBase,
        formatter: (params: TipRow | TipRow[]) =>
          tip(params, (name, value) => (name === "上证涨跌" ? `${value > 0 ? "+" : ""}${value.toFixed(2)}%` : `${Math.round(value)} 亿`)),
      },
      legend: { top: 8, right: 12, textStyle: { fontSize: 11 } },
      grid,
      xAxis: axis,
      yAxis: [
        valueAxis("亿元"),
        valueAxis(`${indexName} %`, { splitLine: { show: false }, axisLabel: { color: "#71717a", fontSize: 10, formatter: (value: number) => `${value > 0 ? "+" : ""}${value}` } }),
      ],
      series: [
        line("两市成交额", RED, points.map((point) => point.amountYi)),
        line("上证涨跌", BLUE, points.map((point) => point.indexPct), 1),
      ],
    },
  }
}
