import { execFile } from "node:child_process"
import { promises as fs } from "fs"
import os from "os"
import path from "path"
import { promisify } from "node:util"

import * as XLSX from "xlsx"

import { isChinaTradingDay } from "@/lib/server/china-trading-calendar"
import { resolveDashScopeVisionModel } from "@/lib/server/dashscope-vision-model"

const execFileP = promisify(execFile)

export const NAV_CHART_MAX_BYTES = 20 * 1024 * 1024
export const NAV_CHART_ACCEPT_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".pdf"] as const

export type NavChartAxis = "nav" | "return_pct"

export type NavChartPoint = {
  date: string
  value: number
  nav: number
  returnPct: number
  isChinaTradingDay: boolean
}

export type NavChartSeries = {
  id: string
  name: string
  color: string
  points: NavChartPoint[]
}

export type NavChartExtractResult = {
  sourceFileName: string
  axis: NavChartAxis
  method: "digitize" | "vision"
  productName: string | null
  xFirst: string | null
  xLast: string | null
  yMin: number | null
  yMax: number | null
  previewDataUrl: string | null
  series: NavChartSeries[]
  warnings: string[]
}

type DigitizeSeries = {
  id: string
  color: number[]
  pixelCount: number
  pointCount: number
  points: Array<[string, number, number, number]>
}

type DigitizePayload = {
  series?: DigitizeSeries[]
  error?: string
}

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const raw = (fenced ? fenced[1] : text).trim()
  const start = raw.indexOf("{")
  const end = raw.lastIndexOf("}")
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1))
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function asNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(String(value ?? "").replace("%", "").trim())
  return Number.isFinite(n) ? n : null
}

function asIsoDate(value: unknown): string | null {
  const text = String(value ?? "").trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  if (/^\d{4}-\d{2}$/.test(text)) return `${text}-01`
  if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(text)) {
    const [y, m, d] = text.split("/")
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`
  }
  return null
}

function rgbToHex(color: number[] | undefined): string {
  const [r, g, b] = color && color.length >= 3 ? color : [37, 99, 235]
  return `#${[r, g, b].map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0")).join("")}`
}

async function runPython(args: string[], timeoutMs = 30_000): Promise<string> {
  const attempts: Array<{ cmd: string; prefix: string[] }> = [
    { cmd: "python", prefix: [] },
    { cmd: "py", prefix: ["-3"] },
    { cmd: "python3", prefix: [] },
  ]
  let lastErr: unknown
  for (const { cmd, prefix } of attempts) {
    try {
      const { stdout } = await execFileP(cmd, [...prefix, ...args], {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 20 * 1024 * 1024,
      })
      return String(stdout || "").trim()
    } catch (err) {
      lastErr = err
      if ((err as { code?: string }).code === "ENOENT") continue
      throw err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("未找到 Python，无法识别净值图。")
}

async function visionJson(dataUrl: string, prompt: string): Promise<Record<string, unknown>> {
  const apiKey = process.env.DASHSCOPE_API_KEY
  if (!apiKey) throw new Error("未配置视觉模型，无法读取净值图坐标轴。")
  const baseURL = process.env.DASHSCOPE_BASE_URL || "https://dashscope.aliyuncs.com/compatible-mode/v1"
  const model = resolveDashScopeVisionModel()
  const res = await fetch(`${baseURL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      enable_thinking: false,
      max_tokens: 2500,
      messages: [
        {
          role: "user",
          content: [
            { type: "image_url", image_url: { url: dataUrl } },
            { type: "text", text: prompt },
          ],
        },
      ],
    }),
  })
  if (!res.ok) throw new Error(`视觉模型读取失败（HTTP ${res.status}）。`)
  const parsed = await res.json()
  const content = parsed?.choices?.[0]?.message?.content
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((part: { text?: string }) => part?.text || "").join("\n")
        : JSON.stringify(content ?? "")
  return parseJsonObject(text) ?? {}
}

function inferAxis(axisRaw: unknown, yMin: number | null, yMax: number | null, values: number[]): NavChartAxis {
  const hint = String(axisRaw || "").toLowerCase()
  if (hint.includes("return") || hint.includes("pct") || hint.includes("收益")) return "return_pct"
  if (hint.includes("nav") || hint.includes("净值")) return "nav"
  const sample = values.length ? values : [yMin ?? 0, yMax ?? 1]
  const min = Math.min(...sample)
  const max = Math.max(...sample)
  if (min >= 0.4 && max <= 8 && max - min < 6) return "nav"
  return "return_pct"
}

function toNav(value: number, axis: NavChartAxis): { nav: number; returnPct: number } {
  if (axis === "return_pct") {
    const nav = 1 + value / 100
    return { nav, returnPct: value }
  }
  return { nav: value, returnPct: (value - 1) * 100 }
}

function cleanSeriesPoints(raw: Array<{ date: string; value: number }>, axis: NavChartAxis): NavChartPoint[] {
  const byDate = new Map<string, number>()
  for (const row of raw) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !Number.isFinite(row.value)) continue
    byDate.set(row.date, row.value)
  }
  const points = [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, value]) => {
      const converted = toNav(value, axis)
      return {
        date,
        value,
        nav: converted.nav,
        returnPct: converted.returnPct,
        isChinaTradingDay: isChinaTradingDay(date),
      }
    })
    .filter((row) => Number.isFinite(row.nav) && row.nav > 0)
  if (points.length < 3) return points
  const navs = points.map((p) => p.nav).sort((a, b) => a - b)
  const median = navs[Math.floor(navs.length / 2)]
  const cleaned = points.filter((p) => p.nav >= median * 0.2 && p.nav <= median * 5)
  return cleaned.length >= 3 ? cleaned : points
}

function visionPoints(obj: Record<string, unknown>): Array<{ date: string; value: number }> {
  const raw = Array.isArray(obj.pts) ? obj.pts : Array.isArray(obj.points) ? obj.points : []
  const out: Array<{ date: string; value: number }> = []
  for (const row of raw) {
    if (Array.isArray(row) && row.length >= 2) {
      const date = asIsoDate(row[0])
      const value = asNumber(row[1])
      if (date && value != null) out.push({ date, value })
      continue
    }
    if (!row || typeof row !== "object") continue
    const rec = row as Record<string, unknown>
    const date = asIsoDate(rec.date)
    const value = asNumber(rec.value ?? rec.nav ?? rec.return_pct)
    if (date && value != null) out.push({ date, value })
  }
  return out
}

export function isAcceptedNavChartFile(fileName: string): boolean {
  const ext = path.extname(fileName).toLowerCase()
  return (NAV_CHART_ACCEPT_EXTS as readonly string[]).includes(ext)
}

export async function extractNavFromChart(buffer: Buffer, fileName: string): Promise<NavChartExtractResult> {
  const ext = path.extname(fileName).toLowerCase()
  if (!isAcceptedNavChartFile(fileName)) {
    throw new Error("仅支持 png / jpg / jpeg / webp / gif / bmp / pdf 净值图。")
  }
  if (buffer.length === 0) throw new Error("上传文件是空的。")
  if (buffer.length > NAV_CHART_MAX_BYTES) throw new Error("文件不能超过 20MB。")

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "nav-chart-"))
  const sourcePath = path.join(tmpDir, `source${ext || ".png"}`)
  const imagePath = ext === ".pdf" ? path.join(tmpDir, "preview.png") : sourcePath
  const calibPath = path.join(tmpDir, "calib.json")
  const warnings: string[] = []

  try {
    await fs.writeFile(sourcePath, buffer)
    if (ext === ".pdf") {
      await runPython([path.join(process.cwd(), "scripts", "digitize-nav-chart.py"), sourcePath, "--render-png", imagePath])
    }

    const imageBuffer = await fs.readFile(imagePath)
    const mime = ext === ".pdf" ? "image/png" : MIME_BY_EXT[ext] || "image/png"
    const dataUrl = `data:${mime};base64,${imageBuffer.toString("base64")}`
    const previewDataUrl = dataUrl.length < 1_800_000 ? dataUrl : null

    const axisInfo = await visionJson(
      dataUrl,
      `只读这张基金净值/收益曲线图的坐标轴和图例。只输出 JSON：
{"axis":"return_pct","y_min":-2,"y_max":12,"y_ticks":[12,10,8,6,4,2,0,-2],"x_first":"2025-12-01","x_last":"2026-09-19","x_ticks":["2025-12-31","2026-01-31"],"series":["产品"],"product_name":""}
规则：
1. axis=return_pct 表示纵轴是累计收益百分比；axis=nav 表示纵轴是单位净值或累计净值。
2. y_min/y_max 必须是纵轴最下/最上刻度的真实数字。百分比不要带 % 号。
3. y_ticks 按图上从上到下或从大到小列出全部纵轴刻度。
4. x_first/x_last 是曲线真正的起点和终点日期，格式 YYYY-MM-DD。
5. series 是图例中的曲线名称，主产品曲线放第一。
6. 看不清的字段用空字符串或空数组，不要编造产品名。
7. 不要输出 JSON 以外的文字。`,
    )

    const yMin = asNumber(axisInfo.y_min)
    const yMax = asNumber(axisInfo.y_max)
    const yTicks = Array.isArray(axisInfo.y_ticks)
      ? axisInfo.y_ticks.map(asNumber).filter((n): n is number => n != null)
      : []
    const xFirst = asIsoDate(axisInfo.x_first)
    const xLast = asIsoDate(axisInfo.x_last)
    const seriesNames = Array.isArray(axisInfo.series) ? axisInfo.series.map((s) => String(s || "").trim()).filter(Boolean) : []
    const productName = String(axisInfo.product_name || "").trim() || null

    if (!xFirst || !xLast) warnings.push("未能完整读出横轴起止日期，日期可能有偏差。")
    if (yMin == null || yMax == null) warnings.push("未能完整读出纵轴刻度，净值读数可能有偏差。")

    await fs.writeFile(
      calibPath,
      JSON.stringify({
        x_first: xFirst,
        x_last: xLast,
        y_min: yMin,
        y_max: yMax,
        y_ticks: yTicks,
        axis: axisInfo.axis || "",
      }),
      "utf8",
    )

    let digitized: DigitizePayload = {}
    try {
      const stdout = await runPython([
        path.join(process.cwd(), "scripts", "digitize-nav-chart.py"),
        imagePath,
        calibPath,
      ])
      digitized = JSON.parse(stdout || "{}") as DigitizePayload
    } catch (error) {
      warnings.push(`曲线描点失败：${error instanceof Error ? error.message : "未知错误"}`)
    }

    const digitizedSeries = (digitized.series ?? []).filter((s) => Array.isArray(s.points) && s.points.length >= 8)
    let method: NavChartExtractResult["method"] = "digitize"
    let rawSeries: Array<{ id: string; name: string; color: string; raw: Array<{ date: string; value: number }> }> = []

    if (digitizedSeries.length > 0) {
      rawSeries = digitizedSeries.map((item, index) => ({
        id: item.id || `series-${index + 1}`,
        name: seriesNames[index] || (index === 0 ? productName || "主曲线" : `曲线 ${index + 1}`),
        color: rgbToHex(item.color),
        raw: item.points.map((p) => ({ date: String(p[0]), value: Number(p[1]) })),
      }))
    }

    if (rawSeries.length === 0) {
      method = "vision"
      const fallback = await visionJson(
        dataUrl,
        `这是同一张基金净值/收益曲线图。对照坐标轴读取曲线。只输出 JSON：
{"axis":"${String(axisInfo.axis || "nav")}","pts":[["2025-12-31",1.02],["2026-01-31",1.05]]}
规则：
1. pts 为 [日期, 纵轴读数]。收益图用百分比数字，净值图用净值。
2. 读取可见刻度附近和真正终点，不要超过 24 个点。
3. 不要输出 JSON 以外的文字。`,
      )
      const pts = visionPoints(fallback)
      if (pts.length < 3) {
        throw new Error("未能从这张图提取出净值曲线。请换一张坐标轴清晰的净值图再试。")
      }
      rawSeries = [
        {
          id: "series-1",
          name: seriesNames[0] || productName || "主曲线",
          color: "#2563eb",
          raw: pts,
        },
      ]
      if (fallback.axis) axisInfo.axis = fallback.axis
      warnings.push("像素描点不足，已改用视觉模型读取少量关键点，精度低于完整曲线还原。")
    }

    const sampleValues = rawSeries[0]?.raw.map((p) => p.value).filter((n) => Number.isFinite(n)) ?? []
    const axis = inferAxis(axisInfo.axis, yMin, yMax, sampleValues)
    const series: NavChartSeries[] = rawSeries
      .map((item) => ({
        id: item.id,
        name: item.name,
        color: item.color,
        points: cleanSeriesPoints(item.raw, axis),
      }))
      .filter((item) => item.points.length >= 3)
    if (series.length === 0) {
      throw new Error("未能从这张图提取出净值曲线。请换一张坐标轴清晰的净值图再试。")
    }
    warnings.push("从图上还原的净值是近似值，下载前请对照原图核对起点、终点和关键高低点。")

    return {
      sourceFileName: fileName,
      axis,
      method,
      productName,
      xFirst: xFirst || series[0]?.points[0]?.date || null,
      xLast: xLast || series[0]?.points.at(-1)?.date || null,
      yMin,
      yMax,
      previewDataUrl,
      series,
      warnings,
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export function buildNavChartWorkbook(series: NavChartSeries, sourceFileName: string, axis: NavChartAxis, tradingDaysOnly: boolean) {
  const rows = tradingDaysOnly ? series.points.filter((p) => p.isChinaTradingDay) : series.points
  if (rows.length === 0) throw new Error("没有可下载的数据。")
  const workbook = XLSX.utils.book_new()
  const navSheet = XLSX.utils.aoa_to_sheet([
    ["日期", "单位净值", "累计净值", "累计收益"],
    ...rows.map((row) => [row.date, Number(row.nav.toFixed(6)), Number(row.nav.toFixed(6)), Number((row.returnPct / 100).toFixed(6))]),
  ])
  navSheet["!cols"] = [{ wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 12 }]
  XLSX.utils.book_append_sheet(workbook, navSheet, "净值")

  const meta = XLSX.utils.aoa_to_sheet([
    ["字段", "值"],
    ["来源文件", sourceFileName],
    ["曲线", series.name],
    ["纵轴", axis === "return_pct" ? "累计收益" : "净值"],
    ["点数", rows.length],
    ["起始日期", rows[0]?.date || ""],
    ["结束日期", rows.at(-1)?.date || ""],
    ["说明", "由图上曲线还原，数值为近似值"],
  ])
  meta["!cols"] = [{ wch: 12 }, { wch: 40 }]
  XLSX.utils.book_append_sheet(workbook, meta, "说明")
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer
}
