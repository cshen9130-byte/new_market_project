import { NextResponse } from "next/server"
import * as XLSX from "xlsx"
import { AdvisorWorkbookError, advisorImportColumns, selectAdvisorSheet } from "@/lib/ma/mom-advisor-info-workbook"
import { replaceMomAdvisorInfo } from "@/lib/server/mom-advisor-info-import"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  try {
    const formData = await request.formData()
    const file = formData.get("file")

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "请上传一个 .xlsx 或 .xls 文件" }, { status: 400 })
    }
    if (!/\.xlsx?$/i.test(file.name)) {
      return NextResponse.json({ error: "仅支持 .xlsx 或 .xls 格式" }, { status: 400 })
    }

    const buffer = Buffer.from(await file.arrayBuffer())
    const workbook = XLSX.read(buffer, { type: "buffer", cellDates: false })
    const sheets = workbook.SheetNames.map((name) => ({
      name,
      rows: XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: null }) as unknown[][],
    }))
    const parsed = selectAdvisorSheet(sheets)
    const { inserted, backup } = await replaceMomAdvisorInfo(parsed.rows, parsed.sheetName, file.name, advisorImportColumns(parsed))
    const unused = parsed.unrecognized.slice(0, 8)
    const unusedNote = unused.length > 0
      ? `，未对上的列：${unused.join("、")}${parsed.unrecognized.length > 8 ? "等" : ""}`
      : ""
    const backupNote = backup
      ? `上一版已保留（${backup.rowCount} 条${backup.sourceFile ? `，${backup.sourceFile}` : ""}）。`
      : ""

    return NextResponse.json({
      success: true,
      inserted,
      backup,
      skipped: parsed.skipped.length,
      skippedRows: parsed.skipped,
      sheetName: parsed.sheetName,
      recognized: parsed.recognized,
      unrecognized: parsed.unrecognized,
      message: `成功导入 ${inserted} 条投顾记录（${parsed.sheetName}，识别 ${parsed.recognized.length} 列${unusedNote}，跳过 ${parsed.skipped.length} 行）。${backupNote}`,
    })
  } catch (error) {
    console.error("[advisor-info/import]", error)
    const message = error instanceof Error ? error.message : "导入失败"
    const status = error instanceof AdvisorWorkbookError || message.startsWith("文件") ? 400 : 500
    return NextResponse.json({ error: message }, { status })
  }
}
