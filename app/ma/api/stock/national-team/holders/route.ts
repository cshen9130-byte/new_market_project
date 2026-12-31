import { NextResponse } from "next/server"
import {
  getNationalTeamHolderPayload,
  spawnNationalTeamHolderRefresh,
} from "@/lib/server/national-team-confirm"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  try {
    const payload = await getNationalTeamHolderPayload({
      fund: searchParams.get("fund") || undefined,
    })
    return NextResponse.json(payload)
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Unknown error"
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

export async function POST() {
  try {
    spawnNationalTeamHolderRefresh([])
    return NextResponse.json({ ok: true, started: true })
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Unknown error"
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
