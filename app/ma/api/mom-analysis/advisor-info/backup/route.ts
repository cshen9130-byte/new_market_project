import { NextResponse } from "next/server"
import {
  AdvisorInfoBackupError,
  getAdvisorInfoBackupStatus,
  restorePreviousAdvisorInfo,
} from "@/lib/server/mom-advisor-info-import"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  try {
    const status = await getAdvisorInfoBackupStatus()
    return NextResponse.json({ success: true, ...status })
  } catch (error) {
    console.error("[advisor-info/backup]", error)
    const message = error instanceof Error ? error.message : "读取备份失败"
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST() {
  try {
    const restored = await restorePreviousAdvisorInfo()
    const status = await getAdvisorInfoBackupStatus()
    return NextResponse.json({
      success: true,
      restored,
      ...status,
      message: `已恢复上一版（${restored.rowCount} 条${restored.sourceFile ? `，${restored.sourceFile}` : ""}，${restored.backedUpAt}）`,
    })
  } catch (error) {
    console.error("[advisor-info/backup] restore", error)
    const message = error instanceof Error ? error.message : "恢复失败"
    const status = error instanceof AdvisorInfoBackupError ? 400 : 500
    return NextResponse.json({ error: message }, { status })
  }
}
