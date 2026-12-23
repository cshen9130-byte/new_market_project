import { NextResponse } from "next/server"
import { getUserById } from "@/lib/server/users"
import { streamKnowledgeTableFill, type TableFillRowMode } from "@/lib/server/knowledge-chat"
import { appendTokenUsage } from "@/lib/server/token-usage"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_COLUMNS = 24
const MAX_ROWS = 40

function parseNames(raw: unknown, max: number): string[] {
  if (!Array.isArray(raw)) return []
  const names: string[] = []
  for (const item of raw) {
    const name = String(item || "").trim()
    if (!name || names.includes(name)) continue
    names.push(name)
    if (names.length >= max) break
  }
  return names
}

function parseRowModes(raw: unknown): Record<string, TableFillRowMode> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out: Record<string, TableFillRowMode> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === "short" || value === "options" || value === "long") out[key] = value
  }
  return out
}

function parseRowOptions(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const text = String(value || "").trim()
    if (text) out[key] = text
  }
  return out
}

export async function POST(req: Request) {
  try {
    const userId = String(req.headers.get("x-market-user-id") || "").trim()
    const user = userId ? await getUserById(userId) : null
    if (!user) {
      return NextResponse.json({ ok: false, error: "请先登录" }, { status: 401 })
    }

    const body = await req.json().catch(() => ({}))
    const columns = parseNames(body?.columns, MAX_COLUMNS)
    const rows = parseNames(body?.rows, MAX_ROWS)
    if (columns.length === 0 || rows.length === 0) {
      return NextResponse.json({ ok: false, error: "请提供列名和行名" }, { status: 400 })
    }

    const title = String(body?.title || "比较表").trim().slice(0, 80)
    const textEncoder = new TextEncoder()
    const readableStream = new ReadableStream({
      async start(controller) {
        controller.enqueue(textEncoder.encode(": connected\n\n"))
        try {
          const gen = streamKnowledgeTableFill({
            title,
            columns,
            rows,
            rowLengths: parseRowModes(body?.rowLengths),
            rowOptions: parseRowOptions(body?.rowOptions),
            folderPath: body?.folderPath ?? null,
            deepSearch: body?.deepSearch === true,
            modelMode: body?.modelMode === "max" ? "max" : "plus",
          })
          for await (const event of gen) {
            if (event.type === "done" && (event.tokenUsage?.totalTokens ?? 0) > 0) {
              try {
                appendTokenUsage({
                  userId: user.id,
                  userName: user.name,
                  inputTokens: event.tokenUsage!.inputTokens,
                  outputTokens: event.tokenUsage!.outputTokens,
                  totalTokens: event.tokenUsage!.totalTokens,
                  model: event.model ?? "unknown",
                  questionPreview: `填表 ${title} ${columns.length}列×${rows.length}行`.slice(0, 80),
                  channel: "web",
                  tool: "kb_table_fill",
                })
              } catch {}
            }
            controller.enqueue(textEncoder.encode(`data: ${JSON.stringify(event)}\n\n`))
          }
          controller.enqueue(textEncoder.encode("data: [DONE]\n\n"))
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err)
          controller.enqueue(textEncoder.encode(`data: ${JSON.stringify({ type: "error", message })}\n\n`))
        } finally {
          controller.close()
        }
      },
    })

    return new Response(readableStream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    const isRateLimit = message.includes("429") || message.toLowerCase().includes("rate limit")
    return NextResponse.json({ ok: false, error: message }, { status: isRateLimit ? 429 : 500 })
  }
}
