import { NextResponse } from "next/server"
import { readDabanHotThemes } from "@/lib/server/daban-hot-themes"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  try {
    const { data, stale } = await readDabanHotThemes()
    return NextResponse.json(data, { headers: stale ? { "x-daban-stale": "1" } : undefined })
  } catch (err) {
    console.error("[daban-themes]", err)
    return NextResponse.json({ error: "热点题材计算失败" }, { status: 500 })
  }
}
