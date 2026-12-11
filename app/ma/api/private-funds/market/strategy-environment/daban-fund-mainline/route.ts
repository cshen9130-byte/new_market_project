import { NextResponse } from "next/server"
import { readDabanFundMainline } from "@/lib/server/daban-fund-mainline"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 120

/** One rebased net-value chart per fund, with main-theme bands from limit-up height. */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url)
    const l1 = url.searchParams.get("l1")?.trim() ?? ""
    const l2 = url.searchParams.get("l2")?.trim() ?? ""
    const l3 = url.searchParams.get("l3")?.trim() ?? ""
    if (!l1 || !l2 || !l3 || l1.length > 40 || l2.length > 40 || l3.length > 40) {
      return NextResponse.json({ error: "请选择三级策略" }, { status: 400 })
    }
    const { data, stale } = await readDabanFundMainline(l1, l2, l3)
    return NextResponse.json(data, { headers: stale ? { "x-daban-stale": "1" } : undefined })
  } catch (err) {
    console.error("[daban-fund-mainline]", err)
    return NextResponse.json({ error: "主线叠加读取失败" }, { status: 500 })
  }
}
