import { NextResponse } from "next/server"
import { getNationalTeamIntradayPayload } from "@/lib/server/national-team-intraday"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const date = searchParams.get("date") || undefined
  try {
    const payload = await getNationalTeamIntradayPayload(date)
    return NextResponse.json(payload)
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Unknown error"
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
