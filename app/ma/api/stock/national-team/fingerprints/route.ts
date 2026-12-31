import { NextResponse } from "next/server"
import { getNationalTeamFingerprintPayload } from "@/lib/server/national-team-confirm"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  try {
    const payload = await getNationalTeamFingerprintPayload({
      start: searchParams.get("start") || undefined,
      end: searchParams.get("end") || undefined,
      date: searchParams.get("date") || undefined,
    })
    return NextResponse.json(payload)
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Unknown error"
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
