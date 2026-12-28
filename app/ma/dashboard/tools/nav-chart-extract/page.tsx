"use client"

import Link from "next/link"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowLeft, Download, LineChart, ScanSearch, UploadCloud } from "lucide-react"

import { useToast } from "@/hooks/use-toast"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

type NavChartAxis = "nav" | "return_pct"

type NavChartPoint = {
  date: string
  value: number
  nav: number
  returnPct: number
  isChinaTradingDay: boolean
}

type NavChartSeries = {
  id: string
  name: string
  color: string
  points: NavChartPoint[]
}

type NavChartExtractResult = {
  sourceFileName: string
  axis: NavChartAxis
  method: "digitize" | "vision"
  productName: string | null
  xFirst: string | null
  xLast: string | null
  yMin: number | null
  yMax: number | null
  previewDataUrl: string | null
  series: NavChartSeries[]
  warnings: string[]
}

const ACCEPTED_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".pdf"]

function isAcceptedFile(file: File) {
  const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase()
  return ACCEPTED_EXTENSIONS.includes(ext)
}

function readErrorMessage(payload: unknown, fallback: string) {
  if (payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string") {
    return payload.error
  }
  return fallback
}

function formatNav(value: number) {
  return value.toFixed(4)
}

function formatPct(value: number) {
  return `${value.toFixed(2)}%`
}

function Sparkline({ points, color }: { points: NavChartPoint[]; color: string }) {
  const path = useMemo(() => {
    if (points.length < 2) return ""
    const values = points.map((p) => p.nav)
    const min = Math.min(...values)
    const max = Math.max(...values)
    const span = Math.max(max - min, 1e-6)
    return points
      .map((point, index) => {
        const x = (index / (points.length - 1)) * 100
        const y = 36 - ((point.nav - min) / span) * 32
        return `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`
      })
      .join(" ")
  }, [points])

  if (!path) return null
  return (
    <svg viewBox="0 0 100 40" className="h-24 w-full rounded-md border bg-muted/20" preserveAspectRatio="none">
      <path d={path} fill="none" stroke={color} strokeWidth="1.4" />
    </svg>
  )
}

export default function NavChartExtractToolPage() {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const { toast } = useToast()
  const [pendingFile, setPendingFile] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [result, setResult] = useState<NavChartExtractResult | null>(null)
  const [seriesId, setSeriesId] = useState("")
  const [tradingDaysOnly, setTradingDaysOnly] = useState(true)
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [isDownloading, setIsDownloading] = useState(false)
  const [isDragOver, setIsDragOver] = useState(false)
  const [errorMessage, setErrorMessage] = useState("")

  const activeSeries = result?.series.find((item) => item.id === seriesId) ?? result?.series[0] ?? null
  const visibleRows = useMemo(() => {
    if (!activeSeries) return []
    return tradingDaysOnly ? activeSeries.points.filter((row) => row.isChinaTradingDay) : activeSeries.points
  }, [activeSeries, tradingDaysOnly])

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  const analyzeFile = useCallback(
    async (file: File) => {
      if (!isAcceptedFile(file)) {
        toast({
          title: "文件格式不支持",
          description: `仅支持 ${ACCEPTED_EXTENSIONS.join(" / ")}。`,
          variant: "destructive",
        })
        return
      }

      setPendingFile(file)
      setResult(null)
      setErrorMessage("")
      setIsAnalyzing(true)
      setPreviewUrl((current) => {
        if (current) URL.revokeObjectURL(current)
        return file.type.startsWith("image/") ? URL.createObjectURL(file) : null
      })

      try {
        const formData = new FormData()
        formData.append("file", file)
        const response = await fetch("/ma/api/tools/nav-chart-extract/analyze", {
          method: "POST",
          body: formData,
        })
        const payload = (await response.json()) as NavChartExtractResult | { error: string }
        if (!response.ok) {
          throw new Error(readErrorMessage(payload, "净值图识别失败。"))
        }
        const extracted = payload as NavChartExtractResult
        setResult(extracted)
        setSeriesId(extracted.series[0]?.id || "")
        toast({
          title: "识别完成",
          description: `已还原 ${extracted.series[0]?.points.length ?? 0} 个净值点，可下载 Excel。`,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : "净值图识别失败。"
        setErrorMessage(message)
        toast({
          title: "识别失败",
          description: message,
          variant: "destructive",
        })
      } finally {
        setIsAnalyzing(false)
        if (fileInputRef.current) fileInputRef.current.value = ""
      }
    },
    [toast],
  )

  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      const file = [...(event.clipboardData?.files ?? [])][0]
      if (file) {
        event.preventDefault()
        void analyzeFile(file)
      }
    }
    window.addEventListener("paste", onPaste)
    return () => window.removeEventListener("paste", onPaste)
  }, [analyzeFile])

  function takeFile(file: File | undefined) {
    if (!file) return
    void analyzeFile(file)
  }

  function clearAll() {
    setPendingFile(null)
    setResult(null)
    setSeriesId("")
    setErrorMessage("")
    setPreviewUrl((current) => {
      if (current) URL.revokeObjectURL(current)
      return null
    })
    if (fileInputRef.current) fileInputRef.current.value = ""
  }

  async function handleDownload() {
    if (!result || !activeSeries || visibleRows.length === 0) return
    setIsDownloading(true)
    try {
      const response = await fetch("/ma/api/tools/nav-chart-extract/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceFileName: result.sourceFileName,
          axis: result.axis,
          tradingDaysOnly,
          series: { ...activeSeries, points: visibleRows },
        }),
      })
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null
        throw new Error(readErrorMessage(payload, "下载失败。"))
      }
      const blob = await response.blob()
      const downloadUrl = URL.createObjectURL(blob)
      const contentDisposition = response.headers.get("content-disposition") || ""
      const matchedFileName = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
      const fileName = matchedFileName ? decodeURIComponent(matchedFileName) : "nav_chart.xlsx"
      const anchor = document.createElement("a")
      anchor.href = downloadUrl
      anchor.download = fileName
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(downloadUrl)
      toast({ title: "下载完成", description: "净值 Excel 已生成。原始图片不会保存在服务器上。" })
    } catch (error) {
      toast({
        title: "下载失败",
        description: error instanceof Error ? error.message : "净值文件下载失败。",
        variant: "destructive",
      })
    } finally {
      setIsDownloading(false)
    }
  }

  const shownPreview = previewUrl || result?.previewDataUrl || null

  return (
    <div className="space-y-6 pt-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-2">
          <Link href="/ma/dashboard/tools" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-4 w-4" />
            返回小工具
          </Link>
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">净值图提取</h1>
            <p className="mt-2 text-muted-foreground">拖入净值或收益曲线图，自动还原日期与净值，并下载 Excel。</p>
          </div>
        </div>
        <div className="w-full max-w-sm space-y-2 rounded-lg border bg-card p-4">
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">处理进度</span>
            <span>{result ? "100%" : isAnalyzing ? "识别中" : "0%"}</span>
          </div>
          <Progress value={result ? 100 : isAnalyzing ? 55 : 0} />
        </div>
      </div>

      <Alert>
        <LineChart className="h-4 w-4" />
        <AlertTitle>支持格式</AlertTitle>
        <AlertDescription>
          支持 png、jpg、webp、gif、bmp 截图，以及单页净值图 PDF。可直接拖入、点击选择或粘贴图片。还原结果是近似值，下载前请对照原图核对。
        </AlertDescription>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle>1. 拖入净值图</CardTitle>
          <CardDescription>放入图片后立即识别坐标轴并还原曲线。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div
            className={`relative flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed p-10 text-center transition-colors cursor-pointer ${
              isDragOver ? "border-primary bg-primary/5" : "border-border/60 hover:border-primary/60 hover:bg-muted/30"
            } ${isAnalyzing ? "pointer-events-none opacity-60" : ""}`}
            onDragOver={(event) => {
              event.preventDefault()
              event.stopPropagation()
              setIsDragOver(true)
            }}
            onDragEnter={(event) => {
              event.preventDefault()
              event.stopPropagation()
              setIsDragOver(true)
            }}
            onDragLeave={(event) => {
              event.preventDefault()
              event.stopPropagation()
              setIsDragOver(false)
            }}
            onDrop={(event) => {
              event.preventDefault()
              event.stopPropagation()
              setIsDragOver(false)
              takeFile(event.dataTransfer.files?.[0])
            }}
            onClick={() => !isAnalyzing && fileInputRef.current?.click()}
          >
            <input
              ref={fileInputRef}
              id="nav-chart-extract-file"
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.gif,.bmp,.pdf,image/*"
              disabled={isAnalyzing}
              className="sr-only"
              onChange={(event) => takeFile(event.target.files?.[0])}
            />
            <UploadCloud className={`h-10 w-10 transition-colors ${isDragOver ? "text-primary" : pendingFile ? "text-green-500" : "text-muted-foreground"}`} />
            <div>
              <p className="text-sm font-medium">
                {isDragOver ? "松开鼠标以识别" : pendingFile ? pendingFile.name : "拖拽净值图到此处，或点击选择文件"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {isAnalyzing ? "正在读取坐标轴并还原曲线…" : "支持截图、导出图和 PDF，也可 Ctrl+V 粘贴"}
              </p>
            </div>
            <Button type="button" variant={pendingFile ? "default" : "outline"} size="sm" disabled={isAnalyzing}>
              <ScanSearch className="h-4 w-4" />
              {isAnalyzing ? "识别中..." : "选择文件"}
            </Button>
          </div>

          {errorMessage ? (
            <Alert variant="destructive">
              <AlertTitle>识别失败</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>2. 预览并下载</CardTitle>
              <CardDescription>导出列为日期、单位净值、累计净值、累计收益。</CardDescription>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={clearAll} disabled={!pendingFile && !result}>
                清空
              </Button>
              <Button onClick={() => void handleDownload()} disabled={!result || visibleRows.length === 0 || isDownloading}>
                <Download className="h-4 w-4" />
                {isDownloading ? "下载中..." : "下载 Excel"}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {result ? (
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline">文件：{result.sourceFileName}</Badge>
              <Badge variant="outline">纵轴：{result.axis === "return_pct" ? "累计收益" : "净值"}</Badge>
              <Badge variant="outline">方式：{result.method === "digitize" ? "曲线描点" : "视觉读点"}</Badge>
              {result.productName ? <Badge variant="outline">产品：{result.productName}</Badge> : null}
              {result.xFirst && result.xLast ? (
                <Badge variant="outline">
                  区间：{result.xFirst} ~ {result.xLast}
                </Badge>
              ) : null}
            </div>
          ) : null}

          {result?.series.length ? (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <div className="text-sm text-muted-foreground">曲线</div>
                <Select value={activeSeries?.id || ""} onValueChange={setSeriesId}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {result.series.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.name}（{item.points.length} 点）
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <div className="text-sm text-muted-foreground">日期</div>
                <Select value={tradingDaysOnly ? "trading" : "all"} onValueChange={(value) => setTradingDaysOnly(value === "trading")}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="trading">仅保留中国交易日</SelectItem>
                    <SelectItem value="all">保留全部还原日期</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          ) : null}

          {shownPreview || activeSeries ? (
            <div className="grid gap-4 xl:grid-cols-2">
              {shownPreview ? (
                <div className="rounded-lg border p-3">
                  <div className="mb-2 text-sm text-muted-foreground">原图</div>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={shownPreview} alt="上传的净值图" className="max-h-72 w-full object-contain" />
                </div>
              ) : null}
              {activeSeries ? (
                <div className="rounded-lg border p-3">
                  <div className="mb-2 text-sm text-muted-foreground">还原曲线</div>
                  <Sparkline points={visibleRows} color={activeSeries.color} />
                  <div className="mt-3 grid grid-cols-3 gap-3 text-sm">
                    <div>
                      <div className="text-muted-foreground">点数</div>
                      <div className="text-lg font-semibold">{visibleRows.length}</div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">起点净值</div>
                      <div className="text-lg font-semibold">{visibleRows[0] ? formatNav(visibleRows[0].nav) : "-"}</div>
                    </div>
                    <div>
                      <div className="text-muted-foreground">终点净值</div>
                      <div className="text-lg font-semibold">{visibleRows.at(-1) ? formatNav(visibleRows.at(-1)!.nav) : "-"}</div>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {result?.warnings.length ? (
            <Alert>
              <AlertTitle>提取说明</AlertTitle>
              <AlertDescription>
                {result.warnings.map((warning) => (
                  <p key={warning}>{warning}</p>
                ))}
              </AlertDescription>
            </Alert>
          ) : null}

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>日期</TableHead>
                <TableHead className="text-right">单位净值</TableHead>
                <TableHead className="text-right">累计净值</TableHead>
                <TableHead className="text-right">累计收益</TableHead>
                <TableHead>交易日</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleRows.slice(0, 16).map((row) => (
                <TableRow key={`${row.date}-${row.nav}`}>
                  <TableCell>{row.date}</TableCell>
                  <TableCell className="text-right">{formatNav(row.nav)}</TableCell>
                  <TableCell className="text-right">{formatNav(row.nav)}</TableCell>
                  <TableCell className="text-right">{formatPct(row.returnPct)}</TableCell>
                  <TableCell>{row.isChinaTradingDay ? "是" : "否"}</TableCell>
                </TableRow>
              ))}
              {visibleRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                    拖入净值图后，这里会显示还原出的日期和净值。
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
