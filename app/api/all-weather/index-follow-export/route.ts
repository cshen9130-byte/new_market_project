import { NextResponse } from "next/server"
import { buildCi011001FollowExportFile } from "@/lib/server/ci011001-follow-export"
import { requireLoggedIn } from "@/lib/server/require-cshen"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const user = await requireLoggedIn(req)
  if (!user) return NextResponse.json({ ok: false, error: "请先登录" }, { status: 401 })

  try {
    const file = await buildCi011001FollowExportFile()
    const encoded = encodeURIComponent(file.filename)
    return new NextResponse(new Uint8Array(file.buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="CI011001_follow.xlsx"; filename*=UTF-8''${encoded}`,
        "Cache-Control": "no-store",
      },
    })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    return NextResponse.json({ ok: false, error: message }, { status: 500 })
  }
}
