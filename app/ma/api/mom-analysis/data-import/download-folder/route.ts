import fs from "fs"
import path from "path"
import AdmZip from "adm-zip"
import { isInsideMomImportDir, resolveMomImportDir } from "@/lib/server/mom-data-standardize-names"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const folder = searchParams.get("folder") ?? ""
  const all = searchParams.get("all") === "1"
  const { dir: BASE_DIR, label } = resolveMomImportDir(searchParams.get("root"))

  if (!fs.existsSync(BASE_DIR)) {
    return new Response("目录不存在", { status: 404 })
  }

  const zip = new AdmZip()

  if (all) {
    zip.addLocalFolder(BASE_DIR, label)
    const buf = zip.toBuffer()
    return new Response(buf, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${label}.zip`)}`,
        "Cache-Control": "no-store",
      },
    })
  }

  if (!folder) {
    return new Response("缺少 folder 参数", { status: 400 })
  }

  const folderPath = path.resolve(BASE_DIR, folder)

  if (!isInsideMomImportDir(folderPath, BASE_DIR)) {
    return new Response("非法路径", { status: 403 })
  }

  if (!fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) {
    return new Response("文件夹不存在", { status: 404 })
  }

  const files = fs.readdirSync(folderPath).filter((f) => !f.startsWith("~$"))
  for (const file of files) {
    const filePath = path.join(folderPath, file)
    if (fs.statSync(filePath).isFile()) {
      zip.addLocalFile(filePath)
    }
  }

  const buf = zip.toBuffer()
  const zipName = `${folder}.zip`

  return new Response(buf, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`,
      "Cache-Control": "no-store",
    },
  })
}
