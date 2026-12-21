"use client"

import { useEffect, useState } from "react"
import { ArrowDownToLine, ChevronDown, ChevronRight, FileSpreadsheet, FolderOpen, RefreshCw } from "lucide-react"

import { useToast } from "@/hooks/use-toast"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

type FolderEntry = { name: string; fileCount: number }

function readError(payload: unknown, fallback: string) {
  if (payload && typeof payload === "object" && "error" in payload)
    return String((payload as Record<string, unknown>).error)
  return fallback
}

/** Day-folder explorer for 03.投顾逐日-如川, the rc settlement workbooks. */
export function MomRcImportFolderTree({ refreshKey }: { refreshKey: number }) {
  const { toast } = useToast()
  const [folders, setFolders] = useState<FolderEntry[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [expandedFolder, setExpandedFolder] = useState<string | null>(null)
  const [folderFiles, setFolderFiles] = useState<Record<string, string[]>>({})
  const [loadingFolder, setLoadingFolder] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    setIsLoading(true)
    ;(async () => {
      try {
        const res = await fetch("/ma/api/mom-analysis/data-import/list?root=rc")
        const data = await res.json()
        if (cancelled) return
        if (!res.ok) throw new Error(readError(data, "加载如川目录失败"))
        setFolders(data.folders ?? [])
        setExpandedFolder(null)
        setFolderFiles({})
      } catch (e) {
        if (cancelled) return
        toast({
          title: "加载失败",
          description: e instanceof Error ? e.message : "加载如川目录失败",
          variant: "destructive",
        })
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [refreshKey, toast])

  async function toggleFolder(name: string) {
    if (expandedFolder === name) {
      setExpandedFolder(null)
      return
    }
    setExpandedFolder(name)
    if (folderFiles[name]) return
    setLoadingFolder(name)
    try {
      const res = await fetch(`/ma/api/mom-analysis/data-import/list?root=rc&folder=${encodeURIComponent(name)}`)
      const data = await res.json()
      if (!res.ok) throw new Error(readError(data, "加载文件列表失败"))
      setFolderFiles((prev) => ({ ...prev, [name]: data.files }))
    } catch (e) {
      toast({
        title: "加载失败",
        description: e instanceof Error ? e.message : "加载文件列表失败",
        variant: "destructive",
      })
    } finally {
      setLoadingFolder(null)
    }
  }

  return (
    <Card className="border-border/60">
      <CardHeader
        className="pb-3 cursor-pointer select-none"
        onClick={() => setOpen((v) => !v)}
      >
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <FolderOpen className="h-4 w-4 text-amber-500" />
          03.投顾逐日-如川
          <span className="text-xs font-normal text-muted-foreground">如川套利</span>
          <div className="ml-auto flex items-center gap-2">
            {folders.length > 0 && (
              <a
                href="/ma/api/mom-analysis/data-import/download-folder?root=rc&all=1"
                download="03.投顾逐日-如川.zip"
                className="text-muted-foreground hover:text-foreground transition-colors"
                title="下载全部文件 (.zip)"
                onClick={(e) => e.stopPropagation()}
              >
                <ArrowDownToLine className="h-3.5 w-3.5" />
              </a>
            )}
            <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
          </div>
        </CardTitle>
      </CardHeader>
      {open && (
      <CardContent className="p-0">
        <div>
          {isLoading ? (
            <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
              <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
              加载中…
            </div>
          ) : folders.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              还没有如川套利的核算文件。压缩包里 rc 开头的文件会保存在这里。
            </div>
          ) : (
            <div className="max-h-[calc(2.625rem*10+9px)] divide-y divide-border/50 overflow-y-auto overscroll-contain">
              {folders.map((folder) => {
                const isExpanded = expandedFolder === folder.name
                const files = folderFiles[folder.name] ?? []
                const isLoadingFiles = loadingFolder === folder.name

                return (
                  <div key={folder.name}>
                    <div className="flex items-center hover:bg-muted/50 transition-colors">
                      <button
                        onClick={() => toggleFolder(folder.name)}
                        className="flex-1 flex items-center gap-3 px-4 py-2.5 text-sm text-left"
                      >
                        {isExpanded
                          ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                        <FolderOpen className="h-4 w-4 shrink-0 text-amber-500" />
                        <span className="flex-1 font-medium">{folder.name}</span>
                        <Badge variant="secondary" className="text-xs">{folder.fileCount}</Badge>
                      </button>
                      <a
                        href={`/ma/api/mom-analysis/data-import/download-folder?root=rc&folder=${encodeURIComponent(folder.name)}`}
                        download={`${folder.name}.zip`}
                        className="px-3 text-muted-foreground hover:text-foreground transition-colors"
                        title={`下载 ${folder.name} 整个文件夹 (.zip)`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <ArrowDownToLine className="h-3.5 w-3.5" />
                      </a>
                    </div>

                    {isExpanded && (
                      <div className="bg-muted/20">
                        {isLoadingFiles ? (
                          <div className="py-3 pl-12 text-xs text-muted-foreground flex items-center gap-2">
                            <RefreshCw className="h-3 w-3 animate-spin" /> 加载中…
                          </div>
                        ) : files.length === 0 ? (
                          <div className="py-3 pl-12 text-xs text-muted-foreground">（空文件夹）</div>
                        ) : (
                          files.map((f) => (
                            <div key={f} className="flex items-center gap-3 px-4 py-1.5 pl-12 text-xs text-muted-foreground">
                              <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                              <span className="flex-1">{f}</span>
                              <a
                                href={`/ma/api/mom-analysis/data-import/download?root=rc&folder=${encodeURIComponent(folder.name)}&file=${encodeURIComponent(f)}`}
                                download={f}
                                className="hover:text-foreground transition-colors"
                                title="下载"
                              >
                                <ArrowDownToLine className="h-3 w-3" />
                              </a>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </CardContent>
      )}
    </Card>
  )
}
