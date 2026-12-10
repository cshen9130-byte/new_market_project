import { NextResponse } from "next/server"
import { loadDabanLimitUpDaily } from "@/lib/server/daban-limit-up-daily"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** Daily sealed limit-up count and the industry / concept most of those stocks belong to.
 *  History is data/daban_daily_limit_up.json; later trading days are computed from raw_ashare_daily. */
export async function GET() {
  try {
    const data = await loadDabanLimitUpDaily()
    return NextResponse.json(data)
  } catch (err) {
    console.error("[daban-limit-up-daily]", err)
    return NextResponse.json({ error: "每日涨停数据读取失败" }, { status: 500 })
  }
}
