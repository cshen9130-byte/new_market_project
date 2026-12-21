import { NextResponse } from "next/server"
import { followChartPoints, loadCi011001FollowBook } from "@/lib/server/ci011001-follow"
import { requireLoggedIn } from "@/lib/server/require-cshen"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const user = await requireLoggedIn(req)
  if (!user) return NextResponse.json({ ok: false, error: "请先登录" }, { status: 401 })

  try {
    const book = await loadCi011001FollowBook()
    const last = book.nav[book.nav.length - 1]
    const first = book.nav[0]
    return NextResponse.json({
      ok: true,
      label: book.label,
      start: book.start,
      end: book.end,
      initialCapital: book.initialCapital,
      warning: book.warning,
      strategyReturn: first && last && first.equity > 0 ? last.equity / first.equity - 1 : null,
      indexReturn: first && last && first.index > 0 ? last.index / first.index - 1 : null,
      latestPositions: book.positions.filter((row) => row.date === book.end),
      data: followChartPoints(book),
    })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    return NextResponse.json({ ok: false, error: message }, { status: 500 })
  }
}
