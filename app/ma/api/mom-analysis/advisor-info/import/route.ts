import { NextResponse } from "next/server"
import * as XLSX from "xlsx"
import { parseAdvisorSheet } from "@/lib/ma/mom-advisor-info-workbook"
import { replaceMomAdvisorInfo } from "@/lib/server/mom-advisor-info-import"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  try {
    const formData = await request.formData()
    const file = formData.get("file")

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "请上传一个 .xlsx 文件" }, { status: 400 })
    }
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      return NextResponse.json({ error: "仅支持 .xlsx 格式" }, { status: 400 })
    }

    const buffer = Buffer.from(await file.arrayBuffer())
    const workbook = XLSX.read(buffer, { type: "buffer", cellDates: false })
    if (workbook.SheetNames.length === 0) {
      return NextResponse.json({ error: "文件中没有工作表" }, { status: 400 })
    }

    const sheetName = workbook.SheetNames[0]
    const worksheet = workbook.Sheets[sheetName]
    const rows: unknown[][] = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: null })
    const parsed = parseAdvisorSheet(rows)
    const inserted = await replaceMomAdvisorInfo(parsed.rows, sheetName, file.name, parsed.columns)

    return NextResponse.json({
      success: true,
      inserted,
      skipped: parsed.skipped.length,
      skippedRows: parsed.skipped,
      sheetName,
      message: `成功导入 ${inserted} 条投顾记录（跳过 ${parsed.skipped.length} 行空白或不完整记录）`,
    })
  } catch (error) {
    console.error("[advisor-info/import]", error)
    const message = error instanceof Error ? error.message : "导入失败"
    const status = message.startsWith("文件") ? 400 : 500
    return NextResponse.json({ error: message }, { status })
  }
}
