"use client"

import { useEffect, useMemo, useState, type ComponentProps } from "react"
import ReactECharts from "echarts-for-react"
import { ChartCalcHelpButton, type ChartCalcHelpBlock } from "@/app/ma/dashboard/private-funds/[beian_hao]/valuation/ChartCalcHelpButton"
import { fetchDabanJson } from "./daban-fetch"
import {
  CLOSE_LEVELS,
  DEFAULT_WEIGHTS,
  MORNING_LEVELS,
  normalizeWeights,
  scorePoints,
  sessionAmountMid,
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
    const ctrl = new AbortController()
    const load = () => {
      fetchDabanJson<Payload>("/ma/api/private-funds/market/strategy-environment/daban-temperature", ctrl.signal, (json) => {
        if (ctrl.signal.aborted) return
        setData(json)
        setError(null)
      }).catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        setError(err instanceof Error ? err.message : "加载失败")
      })
    }
    load()
    const timer = window.setInterval(load, POLL_MS)
    return () => {
      ctrl.abort()
      window.clearInterval(timer)
    }
  }, [])

  const weights = useMemo(() => weightsFrom(percents), [percents])
  const scored = useMemo(() => (data ? scorePoints(data.points, weights) : []), [data, weights])
  const latest = scored[scored.length - 1] ?? null
  const levels = latest?.half === "am" ? MORNING_LEVELS : CLOSE_LEVELS
  const amountMid = sessionAmountMid(latest?.half === "am" ? "am" : "pm")
  const typedSum = percents.breadth + percents.height + percents.quality + percents.tape
  const options = useMemo(() => (scored.length ? buildOptions(scored, data?.indexName ?? "指数") : null), [scored, data?.indexName])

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
        <div className="grid items-stretch gap-3 lg:grid-cols-2">
          <div className="overflow-hidden rounded-xl border border-border/60 bg-white shadow-sm">
          <table className="w-full table-fixed text-sm">
            <colgroup>
              <col className="w-[22%]" />
              <col className="w-[18%]" />
              <col />
              <col className="w-[16%]" />
            </colgroup>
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
                detail={`涨停（${levels.sealed} 家）70% + 连板（${levels.boards} 家）30%`}
                reading={`涨停 ${latest.sealed} · 连板 ${latest.boards} · 首板 ${latest.first}`}
                score={latest.breadth}
              />
              <WeightRow
                name="B 情绪高度"
                value={percents.height}
                onChange={(raw) => setWeight("height", raw)}
                detail={`最高连板（${levels.height} 板）60% + 2板以上（${levels.multi} 家）40%`}
                reading={`最高 ${latest.height} 板 · 2板以上 ${latest.multi}`}
                score={latest.heightScore}
              />
              <WeightRow
                name="C 承接质量"
                value={percents.quality}
                onChange={(raw) => setWeight("quality", raw)}
                detail="封板率（70%）60% + 晋级率（20%）40%"
                reading={`封板率 ${ratePct(latest.sealRate)} · 晋级率 ${ratePct(latest.promo)} · 炸板 ${latest.broken}`}
                score={latest.quality}
              />
              <WeightRow
                name="D 市场温度"
                value={percents.tape}
                onChange={(raw) => setWeight("tape", raw)}
                detail={
                  latest.live
                    ? "成交额按钟点折算 60% + 指数 40%"
                    : `成交额（${amountMid >= 10000 ? "1 万亿" : `${amountMid} 亿`}）60% + 指数 40%`
                }
                reading={`成交额 ${fmt(latest.amountYi, 0)} 亿 · 指数 ${signedPct(latest.indexPct)}`}
                score={latest.tape}
              />
              <tr className="border-t border-zinc-200 font-medium">
                <td className="px-3 py-2">总分</td>
                <td className="px-3 py-2 text-right text-xs text-zinc-400">{typedSum === 100 ? "" : `合计 ${typedSum}%，已归一`}</td>
                <td className="px-3 py-2 text-xs text-zinc-400">{latest.label}{latest.asOf ? ` · 截至 ${latest.asOf}` : ""}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  {latest.total.toFixed(1)} <span className={toneClass(latest.tone)}>{latest.tone}</span>
                </td>
              </tr>
            </tbody>
          </table>
          </div>
          <div id="daban-radar" className="relative rounded-xl border border-border/60 bg-white p-2 shadow-sm">
            <div className="absolute right-2 top-2 z-10">
              <ChartCalcHelpButton heading={RADAR_HELP.heading} blocks={RADAR_HELP.blocks} align="end" />
            </div>
            <ReactECharts option={radarOption(latest)} style={{ height: "100%", minHeight: 280, width: "100%" }} notMerge lazyUpdate />
          </div>
        </div>
      )}

      {options && (
        <div className="space-y-3">
          <ChartCard option={options.temperature} height={320} help={TEMPERATURE_HELP} />
          <div className="grid gap-3 lg:grid-cols-2">
            <ChartCard option={options.breadth} height={280} help={BREADTH_HELP} />
            <ChartCard option={options.height} height={280} help={HEIGHT_HELP} />
            <ChartCard option={options.quality} height={280} help={QUALITY_HELP} />
            <ChartCard option={options.tape} height={280} help={TAPE_HELP} />
          </div>
          <p className="text-xs leading-5 text-zinc-500">
            每个交易日两个点。上午是 11:30 的涨停池和炸板池，下午是 15:00 的收盘池；上午盘中和下午盘中，当前这一档用最新行情重算，页面每分钟刷新。
            11:31 到 12:59 市场停着，这时记下的上午就是午盘实况。更早的上午若没有这份快照，则只计入 11:30 前已经封住、并且午后没有再封一次的股票，午后炸板的不在上午里，家数会少一些。
            连板家数和 2 板以上家数是同一口径。晋级率是这一档仍封板、且上一交易日收盘也封板的家数，除以昨日收盘涨停家数。封板率是封板家数除以封板加炸板。首板只展示，不进分数，因为它就是涨停减去连板。
            得分用固定中位的 S 型曲线，不跟近 40 个交易日比位置，同一天的分数不会被后来的交易日改写。家数和成交额落在中位是 50 分，到了中位的两倍大约 82 分，接近 0 大约 18 分。封板率和晋级率每离开中位 12 个百分点，大约移动 23 分。指数平盘是 50 分，涨 1.3% 大约 73 分，跌 1.3% 大约 27 分。
            下午中位是涨停 {CLOSE_LEVELS.sealed} 家、连板 {CLOSE_LEVELS.boards} 家、最高 {CLOSE_LEVELS.height} 板、2 板以上 {CLOSE_LEVELS.multi} 家、封板率 70%、晋级率 20%、两市成交额 1 万亿。上午中位是涨停 {MORNING_LEVELS.sealed} 家、连板 {MORNING_LEVELS.boards} 家、2 板以上 {MORNING_LEVELS.multi} 家、成交额 {sessionAmountMid("am")} 亿。最高连板、两个比率和指数，上午下午共用一把尺子。广度是涨停 70% 加连板 30%。高度是最高连板 60% 加 2 板以上 40%。承接是封板率 60% 加晋级率 40%。市场温度是成交额 60% 加指数 40%。指数是上证和深成指涨跌的平均，缺一边就用有的一边。
            当天成交额是沪市加深市的分时累计。更早的上午成交额，是把当日全 A 成交额按沪深 30 分钟成交量拆到 11:30。盘中这一档的成交额再按钟点折算，9:40 的成交对应该钟点通常已经走完的比例，不和 11:30 或收盘的全额比。权重改完四项会重新归一。75 分以上高温，60 分以上偏热，45 分以上中性，30 分以上偏冷，再低是冰点。
          </p>
        </div>
      )}
    </section>
  )
}

function toneClass(tone: string): string {
  if (tone === "高温" || tone === "偏热") return "text-red-700"
  if (tone === "偏冷" || tone === "冰点") return "text-sky-800"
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
      <td className="whitespace-nowrap px-3 py-2 text-right">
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
        <div className="break-words leading-5">{detail}</div>
        <div className="break-words text-xs leading-5 text-zinc-400">{reading}</div>
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right font-medium">{score.toFixed(1)}</td>
    </tr>
  )
}

function radarOption(point: DabanScoredPoint) {
  const axes = [
    { name: "情绪广度", value: point.breadth },
    { name: "情绪高度", value: point.heightScore },
    { name: "承接质量", value: point.quality },
    { name: "市场温度", value: point.tape },
  ]
  return {
    tooltip: {
      trigger: "item" as const,
      formatter: () => axes.map((axis) => `${escapeHtml(axis.name)}　${axis.value.toFixed(1)}`).join("<br/>"),
    },
    radar: {
      indicator: axes.map((axis) => ({ name: axis.name, max: 100 })),
      center: ["50%", "50%"],
      radius: "62%",
      startAngle: 90,
      splitNumber: 4,
      shape: "polygon" as const,
      axisName: { color: "#71717a", fontSize: 12 },
      splitLine: { lineStyle: { color: "#e4e4e7" } },
      splitArea: { areaStyle: { color: ["#ffffff", "#fafafa"] } },
      axisLine: { lineStyle: { color: "#e4e4e7" } },
    },
    series: [
      {
        type: "radar" as const,
        data: [{ value: axes.map((axis) => axis.value) }],
        symbol: "circle",
        symbolSize: 7,
        lineStyle: { width: 1.6, color: "#e07a3d" },
        itemStyle: { color: "#e07a3d" },
        areaStyle: { color: "rgba(224, 122, 61, 0.28)" },
      },
    ],
  }
}

const CURVE_NOTE =
  "家数和成交额用同一条 S 型曲线：100 / (1 + e^(-(数值 − 中位) / 尺度))。中位打 50 分。家数和成交额的尺度是中位除以 1.5，所以中位的两倍大约 82 分，接近 0 大约 18 分。"

const TEMPERATURE_HELP = {
  heading: "温度分",
  blocks: [
    {
      title: "每个点是半天",
      paragraphs: [
        "上午是 11:30 的涨停池和炸板池，下午是 15:00 的收盘池。上午盘中和下午盘中，当前这一档用最新行情重算。",
        "更早的上午若没有当时的快照，只计入 11:30 前已经封住、并且午后没有再封一次的股票，家数会少一些。涨停池和炸板池都是空的日期不画。",
      ],
    },
    {
      title: "总分",
      formula: "总分 = 广度×权重 + 高度×权重 + 承接×权重 + 温度×权重",
      paragraphs: [
        "默认权重是 30%、25%、25%、20%。改完四项会重新归一。某一档缺了的分项不进这一项的加权。",
        "四条细线是下面四张图各自算出的 0–100 分，不是家数。75 分以上高温，60 分以上偏热，45 分以上中性，30 分以上偏冷，再低是冰点。虚线标在 75、60、45。",
      ],
    },
  ] satisfies ChartCalcHelpBlock[],
}

const BREADTH_HELP = {
  heading: "情绪广度",
  blocks: [
    {
      title: "这张图画家数",
      bullets: [
        "涨停：这一档仍封住的家数。",
        "连板：连板数大于等于 2 的家数。",
        "首板：涨停减去连板。首板只展示，不进得分。",
      ],
    },
    {
      title: "广度得分",
      formula: "广度 = 涨停曲线 × 70% + 连板曲线 × 30%",
      paragraphs: [
        CURVE_NOTE,
        "下午中位是涨停 60 家、连板 15 家。上午中位是涨停 40 家、连板 12 家，因为午前还没有下午那批首板。",
      ],
    },
  ] satisfies ChartCalcHelpBlock[],
}

const HEIGHT_HELP = {
  heading: "情绪高度",
  blocks: [
    {
      title: "这张图画高度",
      bullets: [
        "2 板以上：连板数大于等于 2 的家数，和广度图里的连板是同一口径，画在左轴。",
        "最高连板：这一档里最大的连板数，画在右轴。",
      ],
    },
    {
      title: "高度得分",
      formula: "高度 = 最高连板曲线 × 60% + 2板以上曲线 × 40%",
      paragraphs: [
        CURVE_NOTE,
        "最高连板上午下午都用中位 4 板。2 板以上下午中位 12 家，上午中位 10 家。",
      ],
    },
  ] satisfies ChartCalcHelpBlock[],
}

const QUALITY_HELP = {
  heading: "承接质量",
  blocks: [
    {
      title: "两条比率",
      formula: "封板率 = 仍封住的家数 / (仍封住 + 炸开)\n晋级率 = 仍封住且昨日收盘也封住的家数 / 昨日收盘涨停家数",
      paragraphs: [
        "没有人碰到涨停时，封板率不画。昨天没有涨停时，晋级率不画。",
      ],
    },
    {
      title: "承接得分",
      formula: "承接 = 封板率曲线 × 60% + 晋级率曲线 × 40%",
      paragraphs: [
        "两条曲线的中位是封板率 70%、晋级率 20%，尺度都是 12 个百分点。离开中位 12 个百分点，大约移动 23 分。上午下午用同一把尺子。",
      ],
    },
  ] satisfies ChartCalcHelpBlock[],
}

const TAPE_HELP = {
  heading: "市场温度",
  blocks: [
    {
      title: "两市成交额",
      paragraphs: [
        "沪市成交额加深市成交额，单位亿元。当天用分时累计。更早的上午，把当日全市场成交额按沪深 30 分钟成交量拆到 11:30。",
        "盘中这一档再按钟点折算：拿当前成交和这个钟点通常已经走完的全天比例比。收盘的中位是 1 万亿，11:30 完成档的中位是 6200 亿。尺度是中位除以 1.5。",
      ],
    },
    {
      title: "指数",
      paragraphs: [
        "指数是上证和深成指相对前收涨跌的平均，缺一边就用有的一边。平盘是 50 分，尺度是 1.3 个百分点，涨 1.3% 大约 73 分，跌 1.3% 大约 27 分。",
      ],
    },
    {
      title: "温度得分",
      formula: "市场温度 = 成交额曲线 × 60% + 指数曲线 × 40%",
    },
  ] satisfies ChartCalcHelpBlock[],
}

const RADAR_HELP = {
  heading: "四维雷达",
  blocks: [
    {
      title: "四个角",
      paragraphs: [
        "四个角是最新一档的广度、高度、承接、市场温度得分，和左边表格是同一组数。外圈是 100，中心是 0，格子是 25、50、75、100。",
        "情绪广度在上，情绪高度在左，承接质量在下，市场温度在右。",
      ],
    },
  ] satisfies ChartCalcHelpBlock[],
}

function ChartCard({
  option,
  height,
  help,
}: {
  option: ComponentProps<typeof ReactECharts>["option"]
  height: number
  help: { heading: string; blocks: ChartCalcHelpBlock[] }
}) {
  return (
    <div className="relative rounded-xl border border-border/60 bg-white p-2 shadow-sm">
      <div className="absolute right-2 top-2 z-10">
        <ChartCalcHelpButton heading={help.heading} blocks={help.blocks} align="end" />
      </div>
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
      legend: { top: 8, right: 36, textStyle: { fontSize: 11 } },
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
              { yAxis: 75, label: { formatter: "高温", color: "#a1a1aa", fontSize: 10 }, lineStyle: { color: "#f0c2be", type: "dashed" } },
              { yAxis: 60, label: { formatter: "偏热", color: "#a1a1aa", fontSize: 10 }, lineStyle: { color: "#f0c2be", type: "dashed" } },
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
      legend: { top: 8, right: 36, textStyle: { fontSize: 11 } },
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
      legend: { top: 8, right: 36, textStyle: { fontSize: 11 } },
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
      legend: { top: 8, right: 36, textStyle: { fontSize: 11 } },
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
          tip(params, (name, value) => (name === "指数涨跌" ? `${value > 0 ? "+" : ""}${value.toFixed(2)}%` : `${Math.round(value)} 亿`)),
      },
      legend: { top: 8, right: 36, textStyle: { fontSize: 11 } },
      grid,
      xAxis: axis,
      yAxis: [
        valueAxis("亿元"),
        valueAxis(`${indexName} %`, { splitLine: { show: false }, axisLabel: { color: "#71717a", fontSize: 10, formatter: (value: number) => `${value > 0 ? "+" : ""}${value}` } }),
      ],
      series: [
        line("两市成交额", RED, points.map((point) => point.amountYi)),
        line("指数涨跌", BLUE, points.map((point) => point.indexPct), 1),
      ],
    },
  }
}
