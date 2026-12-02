import { NextResponse } from "next/server"
import { loadDabanHotThemes } from "@/lib/server/daban-hot-themes"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  try {
    const data = await loadDabanHotThemes()
    return NextResponse.json(data)
  } catch (err) {
    console.error("[daban-themes]", err)
    return NextResponse.json({ error: "热点题材计算失败" }, { status: 500 })
  }
}
