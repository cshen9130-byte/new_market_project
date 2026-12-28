import { NextResponse } from "next/server"

import { extractNavFromChart, isAcceptedNavChartFile, NAV_CHART_MAX_BYTES } from "@/lib/server/nav-chart-extract"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 120

export async function POST(request: Request) {
  try {
    const formData = await request.formData()
    const file = formData.get("file")
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "请先拖入一张净值图。" }, { status: 400 })
    }
    if (!isAcceptedNavChartFile(file.name)) {
      return NextResponse.json({ error: "仅支持 png / jpg / jpeg / webp / gif / bmp / pdf。" }, { status: 400 })
    }
    const buffer = Buffer.from(await file.arrayBuffer())
    if (buffer.length > NAV_CHART_MAX_BYTES) {
      return NextResponse.json({ error: "文件不能超过 20MB。" }, { status: 400 })
    }
    const result = await extractNavFromChart(buffer, file.name)
    return NextResponse.json(result)
  } catch (error) {
    const message = error instanceof Error ? error.message : "净值图识别失败。"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
