/**
 * Replace public.mom_advisor_info from a 投顾信息 / 已投小M workbook.
 * Usage: npx tsx scripts/ma/import-mom-advisor-info.ts <xlsx-path>
 */
import fs from "fs"
import path from "path"
import { ensureScriptDatabaseEnv } from "../../lib/server/load-project-env"

ensureScriptDatabaseEnv()

const filePath = process.argv[2]
if (!filePath) {
  console.error("Usage: npx tsx scripts/ma/import-mom-advisor-info.ts <xlsx-path>")
  process.exit(1)
}

async function main() {
  const abs = path.resolve(filePath)
  if (!fs.existsSync(abs)) throw new Error(`文件不存在: ${abs}`)

  const XLSX = await import("xlsx")
  const { advisorImportColumns, selectAdvisorSheet } = await import("../../lib/ma/mom-advisor-info-workbook")
  const { publicQuery } = await import("../../lib/db")
  const { replaceMomAdvisorInfo } = await import("../../lib/server/mom-advisor-info-import")

  const beforeResult = await publicQuery(
    `SELECT account_code, advisor_name, sector, style, equity_wan::text AS equity_wan
     FROM public.mom_advisor_info`,
  )
  const before = beforeResult.rows as Array<{
    account_code: string
    advisor_name: string
    sector: string | null
    style: string | null
    account_status?: string | null
    equity_wan: string | null
  }>
  const beforeByAccount = new Map(before.map((row) => [row.account_code.trim().toLowerCase(), row]))

  const buffer = fs.readFileSync(abs)
  const workbook = XLSX.read(buffer, { type: "buffer", cellDates: false })
  const sheets = workbook.SheetNames.map((name) => ({
    name,
    rows: XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: null }) as unknown[][],
  }))
  const parsed = selectAdvisorSheet(sheets)
  const sourceFile = path.basename(abs)
  const { inserted, backup } = await replaceMomAdvisorInfo(parsed.rows, parsed.sheetName, sourceFile, advisorImportColumns(parsed))

  const afterAccounts = new Set(parsed.rows.map((row) => row.account_code.trim().toLowerCase()))
  const added = parsed.rows.filter((row) => !beforeByAccount.has(row.account_code.trim().toLowerCase()))
  const removed = before.filter((row) => !afterAccounts.has(row.account_code.trim().toLowerCase()))
  const changed = parsed.rows.flatMap((row) => {
    const prev = beforeByAccount.get(row.account_code.trim().toLowerCase())
    if (!prev) return []
    const notes: string[] = []
    if ((prev.advisor_name ?? "") !== row.advisor_name) notes.push(`投顾 ${prev.advisor_name} → ${row.advisor_name}`)
    if ((prev.sector ?? "") !== (row.sector ?? "")) notes.push(`板块 ${prev.sector ?? "空"} → ${row.sector ?? "空"}`)
    if ((prev.style ?? "") !== (row.style ?? "")) notes.push(`风格 ${prev.style || "空"} → ${row.style || "空"}`)
    if ((prev.account_status ?? "") !== (row.account_status ?? "")) notes.push(`状态 ${prev.account_status || "在投"} → ${row.account_status || "在投"}`)
    const prevEquity = prev.equity_wan == null ? null : Number(prev.equity_wan)
    if (prevEquity !== row.equity_wan) notes.push(`权益 ${prevEquity ?? "空"} → ${row.equity_wan ?? "空"}`)
    return notes.length ? [`${row.account_code} ${notes.join("；")}`] : []
  })

  console.log(JSON.stringify({
    inserted,
    backup,
    skippedRows: parsed.skipped,
    added: added.map((row) => `${row.account_code} ${row.advisor_name} ${row.sector ?? ""} ${row.equity_wan ?? ""}`),
    removed: removed.map((row) => `${row.account_code} ${row.advisor_name}`),
    changed,
  }, null, 2))
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
