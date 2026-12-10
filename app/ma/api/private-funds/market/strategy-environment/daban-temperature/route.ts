import { NextResponse } from "next/server"
import { loadDabanTemperature } from "@/lib/server/daban-temperature"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 120

/** Half-day 打板 tape: morning locked at 11:30, afternoon updating until 15:00. */
export async function GET() {
  try {
    const data = await loadDabanTemperature()
    return NextResponse.json(data)
  } catch (err) {
    console.error("[daban-temperature]", err)
    return NextResponse.json({ error: "打板温度读取失败" }, { status: 500 })
  }
}
