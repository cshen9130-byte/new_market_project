import { NextResponse } from "next/server"

import {
  buildNavChartWorkbook,
  type NavChartAxis,
  type NavChartSeries,
} from "@/lib/server/nav-chart-extract"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type DownloadPayload = {
  sourceFileName?: string
  axis?: NavChartAxis
  tradingDaysOnly?: boolean
  series?: NavChartSeries
}

function sanitizeBaseName(fileName: string | undefined) {
  const resolved = (fileName || "nav_chart")
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
  return resolved || "nav_chart"
}

function isValidSeries(series: NavChartSeries | undefined): series is NavChartSeries {
  return !!series && Array.isArray(series.points) && series.points.some((row) => row?.date && Number.isFinite(row.nav))
}

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as DownloadPayload
    if (!isValidSeries(payload.series)) {
      return NextResponse.json({ error: "没有可下载的数据。" }, { status: 400 })
    }
    const axis: NavChartAxis = payload.axis === "return_pct" ? "return_pct" : "nav"
    const workbookBuffer = buildNavChartWorkbook(
      payload.series,
      payload.sourceFileName || "nav_chart",
      axis,
      payload.tradingDaysOnly !== false,
    )
    const fileName = `${sanitizeBaseName(payload.sourceFileName)}_nav.xlsx`
    return new NextResponse(workbookBuffer, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        "Cache-Control": "no-store",
      },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "导出净值失败。"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
