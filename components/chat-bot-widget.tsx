"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { ArrowUpRight, BookOpen, Bot, Camera, ChevronDown, Crosshair, FileText, Loader2, PanelLeftClose, PanelLeftOpen, Send, Square, Trash2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ChatBotDocPanel } from "@/components/chat-bot-doc-panel"
import { CHAT_DOC_READER_WIDTH, computeMaChatOpenLayout, getChatDocPanelWidth, MA_CHAT_OPEN_DOCUMENTS_EVENT, consumePendingMaChatDocuments, type MaChatKbDocumentPayload } from "@/lib/ma/chat-documents"
import { getActiveDocumentContext, useChatDocuments } from "@/hooks/use-chat-documents"
import { authService } from "@/lib/auth"
import {
  ensureKnowledgeConversation,
  formatKnowledgeScopeLabel,
  getKnowledgeBaseAuthHeaders,
  resolveKnowledgeChatScope,
  streamKnowledgeBaseChat,
} from "@/lib/knowledge-base-chat-client"
import { isSafeChatHref, listAccessibleChatPages } from "@/lib/ma/chat-site-map"
import { canAccessAiKnowledge } from "@/lib/permissions"
import { cn } from "@/lib/utils"

// ── Page context mapping ──────────────────────────────────────────────────────
function getPageContext(path: string, search = ""): string {
  // ── sub-pages first (most specific) ──────────────────────────────────────
  if (path.includes("/tools/send-email"))
    return "当前页面：【自动发邮件】小工具。功能：为每位投顾配置定时发送任务，每天自动将最新逐日核算单 xlsx 附件发送至指定邮箱。支持多发送配置管理（可分别配置收件人、发送时间、邮件主题/正文、附件占位符[日期]/[投顾代码]/[文件名]）以及 SMTP 发件账号管理（支持腾讯企业邮箱/QQ/163/126/Gmail/Outlook 等）。"
  if (path.includes("/tools/nav-cleaner"))
    return "当前页面：【NAV 净值清洗】小工具。功能：上传基金净值 Excel/CSV 文件，自动检测异常数据、修正格式并导出标准化净值表。"
  if (path.includes("/tools/nav-chart-extract"))
    return "当前页面：【净值图提取】小工具。功能：拖入净值或收益曲线图（截图或 PDF），自动还原日期与净值序列，预览后下载 Excel。"
  if (path.includes("/tools/valuation-table-analysis"))
    return "当前页面：【估值表分析】小工具。功能：搜索并选择产品后，上传估值表（xls/xlsx）解析入库，与「私募基金 → 运维 → 估值表管理」一致，支持打开估值表页核对。"
  if (path.includes("/tools/valuation"))
    return "当前页面：【估值分析】小工具。功能：上传持仓估值表，自动解析持仓结构，输出多空分布、行业集中度、策略标签等分析结果。"
  if (path.includes("/tools/settlement-analysis"))
    return "当前页面：【结算单分析】小工具。功能：上传交易结算单(盯市)，自动分析持仓敞口、板块分布、多空结构，并推断可能的交易风格。"
  if (path.includes("/tools/pdf-to-excel"))
    return "当前页面：【PDF 转 Excel】小工具。功能：上传基金估值表 PDF 或业绩 PDF（含业绩排名长图截图），提取表格并下载 Excel。估值表识别科目代码、科目名称等明细；业绩表识别基金简称、管理人、策略与收益列。纯图片截图会用 OCR，耗时更长。"
  if (path.includes("/tools"))
    return "当前页面：【小工具集合】。包含：①自动发邮件（定时将投顾逐日核算单 xlsx 发送给指定收件人）；②NAV 净值清洗（上传并标准化基金净值数据）；③净值图提取（拖入净值曲线图还原净值并下载）；④估值分析（上传估值表并输出持仓结构分析）；⑤结算单分析（上传结算单并输出持仓与策略分析）；⑥估值表分析（搜索产品后上传估值表解析入库）；⑦PDF 转 Excel（估值表或业绩 PDF 提取为 Excel）。"
  if (path.includes("/mom-analysis/carry-calc/v2"))
    return "当前页面：【业绩报酬测算 · 新版】。根据最新交易日累计盈亏，计算母层与子层业绩报酬及私募基金净业绩报酬。"
  if (path.includes("/mom-analysis/carry-calc"))
    return "当前页面：【业绩报酬测算 · 旧版】。根据最新交易日累计盈亏，计算母层与子层业绩报酬及私募基金净业绩报酬。"
  if (path.includes("/mom-analysis/trader-analysis")) {
    const tab = new URLSearchParams(search).get("tab")
    if (tab === "quant-vs-subjective")
      return "当前页面：【量化vs主观】（位于 MOM分析 → 盘手历史交易复盘）。对比量化账户与主观账户的持仓与风险敞口。"
    if (tab === "quant-strategy")
      return "当前页面：【量化策略分析】（位于 MOM分析 → 盘手历史交易复盘）。可按账户看策略画像，或点「横向对比」对照各量化账户的绩效、权益曲线与画像。"
    if (tab === "equity-curve")
      return "当前页面：【盘手收益曲线】（位于 MOM分析 → 盘手历史交易复盘）。"
    if (tab === "variety-review")
      return "当前页面：【品种交易回顾】（位于 MOM分析 → 盘手历史交易复盘）。"
    if (tab === "pnl-rank")
      return "当前页面：【盈亏排名】（位于 MOM分析 → 盘手历史交易复盘）。"
    return "当前页面：【盘手历史交易复盘】。基于客户交易核算日报，按账户汇总期间盈亏、手续费、权益等绩效指标。子标签：盈亏排名、品种交易回顾、盘手收益曲线、量化vs主观、量化策略分析。"
  }
  if (path.includes("/mom-analysis/account-risk-report"))
    return "当前页面：【单账户每日风控】。与 MOM 每日风控相同的风控看板，数据来自独立的单账户数据源。数据导入支持三种方式：①拖入 xls/xlsx 文件；②按日程从邮箱拉取附件；③登录中国期货市场监控中心（investorservice.cfmmc.com）按账户列表在设定时间自动下载客户交易结算日报。"
  if (path.includes("/mom-analysis/anomaly-detection"))
    return "当前页面：【异常监测】。监测 MOM 账户异常交易与风险信号。"
  if (path.includes("/mom-analysis/data-import"))
    return "当前页面：【数据导入】。上传逐日核算 ZIP 包，自动解压、标准化命名并检查交易日覆盖情况。"
  if (path.includes("/mom-analysis"))
    return "当前页面：【MOM分析】总览。包含：①MOM 每日风控；②单账户每日风控；③数据导入；④盘手历史交易复盘（含盈亏排名、品种交易回顾、盘手收益曲线、量化vs主观、量化策略分析）；⑤业绩报酬测算；⑥异常监测。"
  if (path.includes("/futures-market"))
    return "当前页面：【期货市场分析】。主要图表与模块：①南华商品指数走势图；②南华板块指数走势（农产品/金属/能化/软商品等板块）；③南华板块指数滚动波动率；④南华板块截面波动率柱状图；⑤南华板块滚动相关性矩阵（热力图）；⑥南华板块滚动相关性走势折线图；⑦【商品期货波动率 vs 南华商品指数相关性】散点图（可选板块、波动率/相关性窗口，每个点代表一个品种，横轴为波动率、纵轴为与 NHCI 的滚动相关性，气泡大小代表成交量，还有相关性分布直方图和滚动相关性走势面板）。"
  if (path.includes("/macro-market"))
    return "当前页面：【宏观市场分析】。国内三个模块：①PCA 聚类模型 — 基于宏观因子（CPI、PMI、M1、信贷等）的主成分分析双标图；②经济体制相似性模型 — 当前宏观与历史时期的欧氏距离及对应资产表现；③货币+信用 周期模型 — 货币与信用四象限轮动。全球 → 美国：FOMC / CPI 每日跟踪 — 按日更新下次决议定价、委员会当日已有的 CPI 同比/环比、一致预期、FedWatch 加息概率、非农、失业率（U-3/U-6、Sahm 规则、劳动参与率）与核心分项。"
  if (path.includes("/stock-market"))
    return "当前页面：【股票市场分析】。展示 A 股拥挤度、Top 5% 成交额占比、主题成交额占比 vs 全A拥挤度、板块资金流向、全市场板块表现（全部行业/概念涨跌与净流入散点及完整排名）、交易所板块成交额占比、个股 Top15、热点板块 Top15 与持续性。"
  if (path.includes("/options-market"))
    return "当前页面：【期权市场分析】。目前展示：隐含波动率 vs 已实现波动率走势、期权 Put/Call 比率、期权到期持仓分布。（数据部分为示例占位数据，实际功能开发中）"
  if (path.includes("/realtime-quotes"))
    return "当前页面：【实时行情】。展示股指期货 IH/IF/IC/IM 的 1 分钟 K 线。浏览器经同源 API 读取服务端 ctp_market（SimNow CTP MdApi 聚合成 1 分钟 OHLCV）。K 线从行情进程启动后开始累计。"
  if (path.includes("/private-funds/") && path.includes("/settlement"))
    return "当前页面：【结算单分析】。功能：为当前产品拖入结算单（国信盯市或监控中心/期货公司日报）解析持仓敞口、板块与策略；也可关联中国期货市场监控中心投资者查询服务系统自动获取结算日报后再分析。"
  if (path.includes("/private-funds"))
    return "当前页面：【私募基金 / 尽调表格】。功能：管理私募产品尽调记录，包含代表产品、尽调材料（可拖入 AI 助手问答）、策略标签等字段。支持导出 Excel、添加记录。页面 AI 助手已接入团队策略标签体系，可在阅读路演/尽调文档后询问基金应归入哪一类团队策略（一级/二级/三级）。"
  if (path.includes("/ai-knowledge"))
    return "当前页面：【AI 知识库】。整理了与系统相关的市场分析方法论、指标解释、模型说明等知识文档，支持检索与问答。"
  // ── dashboard root / fallback ─────────────────────────────────────────────
  if (path.includes("/event-calendar"))
    return "当前页面：【事件日历】。展示华尔街见闻财经日历中可能影响股债汇商的宏观数据、央行决议与休市安排，含今值、预期与前值，支持按日期筛选与查看详情。"
  if (path.includes("/ma/dashboard"))
    return "当前页面：【市场总览】仪表盘首页。展示快速导航卡片，入口包括：期货市场、宏观市场、股票市场、期权市场、私募基金、MOM分析、小工具、AI知识库。"
  return "当前页面：母基金AI投研系统（MOM 市场监控看板）。"
}
// ── Identify element under cursor (for pin tool) ─────────────────────────────
function identifyElementAt(x: number, y: number): { label: string; el: HTMLElement | null } {
  const all = document.elementsFromPoint(x, y) as HTMLElement[]
  const target = all.find(
    (el) =>
      !el.closest("[data-pinning-overlay]") &&
      !el.closest("[data-chat-box]") &&
      el.tagName !== "HTML" &&
      el.tagName !== "BODY",
  )
  if (!target) return { label: "页面区域", el: null }

  // Walk up to find a meaningful container (card, section, canvas wrapper)
  const container: HTMLElement =
    (target.closest("canvas")?.closest("[class]") as HTMLElement) ??
    (target.closest("[class*='card' i], [class*='Card']") as HTMLElement) ??
    (target.closest("section, article") as HTMLElement) ??
    target

  // Extract label from heading or first non-empty text line
  const heading = container.querySelector("h1,h2,h3,h4")
  if (heading?.textContent?.trim()) return { label: heading.textContent.trim(), el: container }

  const lines = (container.innerText ?? "").split("\n").map((s) => s.trim()).filter(Boolean)
  const label = lines[0]?.slice(0, 60) ?? "页面区域"
  return { label, el: container }
}
// ── Types ─────────────────────────────────────────────────────────────────────
type Message = { role: "user" | "assistant"; content: string; sources?: string[]; navigate?: { href: string; title: string; trail?: string } }
type AiMode = "assistant" | "knowledge"
type Pos = { x: number; y: number }

interface ChatBotWidgetProps {
  visible: boolean
  onClose: () => void
}

// ── Component ─────────────────────────────────────────────────────────────────
export function ChatBotWidget({ visible, onClose }: ChatBotWidgetProps) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const router = useRouter()
  const navigateIfAllowed = useCallback((href: string) => {
    if (!isSafeChatHref(href)) return false
    const allowed = listAccessibleChatPages(authService.getCurrentUser())
    if (!allowed.some((page) => page.href === href)) return false
    router.push(href)
    return true
  }, [router])
  const [mode, setMode] = useState<"ball" | "chat">("ball")
  const [aiMode, setAiMode] = useState<AiMode>("assistant")
  const [canUseKnowledge, setCanUseKnowledge] = useState(false)
  const [pos, setPos] = useState<Pos | null>(null)
  const [chatPos, setChatPos] = useState<Pos | null>(null)
  const [chatSize, setChatSize] = useState({ w: 360, h: 500 })
  const [assistantMessages, setAssistantMessages] = useState<Message[]>([])
  const [knowledgeMessages, setKnowledgeMessages] = useState<Message[]>([])
  const [input, setInput] = useState("")
  const [streaming, setStreaming] = useState(false)
  const [streamContent, setStreamContent] = useState("")

  const [pendingScreenshot, setPendingScreenshot] = useState<string | null>(null)
  const [capturingScreen, setCapturingScreen] = useState(false)

  const [docsPanelOpen, setDocsPanelOpen] = useState(false)
  const [docReaderWidth, setDocReaderWidth] = useState(CHAT_DOC_READER_WIDTH)
  const {
    documents,
    activeDocId,
    setActiveDocId,
    addKbDocument,
    addLocalFile,
    handleDataTransfer,
    removeDocument,
    clearAllDocuments,
  } = useChatDocuments()
  const [chatDragOver, setChatDragOver] = useState(false)

  // ── Pin-to-chart tool state
  const [pinningMode, setPinningMode] = useState(false)
  const [pinLineStart, setPinLineStart] = useState<Pos | null>(null)
  const [pinCursorPos, setPinCursorPos] = useState<Pos | null>(null)
  const [pinnedTarget, setPinnedTarget] = useState<{ label: string; screenshot?: string } | null>(null)
  const [kbScopeMode, setKbScopeMode] = useState<"current" | "sidebar" | "whole">("current")

  const messagesEndRef = useRef<HTMLDivElement>(null)
  const messagesBoxRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const dragStartRef = useRef<{ px: number; py: number; bx: number; by: number } | null>(null)
  const dragMovedRef = useRef(false)
  const chatDragStartRef = useRef<{ px: number; py: number; bx: number; by: number } | null>(null)
  const chatDragMovedRef = useRef(false)
  const resizeStartRef = useRef<{ px: number; py: number; w: number; h: number } | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const kbConversationIdRef = useRef<string | null>(null)
  const userScrolledUpRef = useRef(false)
  const pinBtnRef = useRef<HTMLButtonElement>(null)
  const chatBoxRef = useRef<HTMLDivElement>(null)

  const docPanelWidth = getChatDocPanelWidth(docReaderWidth)
  const totalChatWidth = chatSize.w + (docsPanelOpen ? docPanelWidth : 0)
  const messages = aiMode === "knowledge" ? knowledgeMessages : assistantMessages
  const setMessages = aiMode === "knowledge" ? setKnowledgeMessages : setAssistantMessages

  const sidebarKbPaths = useMemo(
    () => documents.filter((d) => d.source === "kb" && d.relativePath).map((d) => d.relativePath!),
    [documents],
  )
  const sidebarInlineDocs = useMemo(
    () =>
      documents
        .filter((d) => d.source === "local" && d.textContent?.trim())
        .map((d) => ({ name: d.name, text: d.textContent!.trim() })),
    [documents],
  )
  const canToggleSidebarScope = documents.length >= 2
  const naturalKbScope = useMemo(
    () =>
      resolveKnowledgeChatScope({
        pathname,
        folderFromUrl: searchParams.get("folder"),
        activeKbRelativePath: activeDocId
          ? documents.find((d) => d.id === activeDocId && d.source === "kb")?.relativePath
          : null,
        activeKbName: activeDocId
          ? documents.find((d) => d.id === activeDocId && d.source === "kb")?.name
          : null,
      }),
    [pathname, searchParams, activeDocId, documents],
  )
  const kbScope = useMemo(() => {
    if (kbScopeMode === "whole") {
      return resolveKnowledgeChatScope({ pathname, searchWholeLibrary: true })
    }
    if (kbScopeMode === "sidebar" && canToggleSidebarScope) {
      return {
        filePaths: sidebarKbPaths,
        inlineDocuments: sidebarInlineDocs.length > 0 ? sidebarInlineDocs : undefined,
        title: `侧栏 ${documents.length} 个文件`,
      }
    }
    return naturalKbScope
  }, [
    kbScopeMode,
    pathname,
    naturalKbScope,
    canToggleSidebarScope,
    sidebarKbPaths,
    sidebarInlineDocs,
    documents.length,
  ])
  const kbScopeLabel = formatKnowledgeScopeLabel(kbScope)
  const canToggleWholeScope = Boolean(naturalKbScope.filePath || naturalKbScope.folderPath)

  useEffect(() => {
    authService.init()
    setCanUseKnowledge(canAccessAiKnowledge(authService.getCurrentUser()))
  }, [])

  const loadKbDocumentsIntoPanel = useCallback(
    (payloads: MaChatKbDocumentPayload[]) => {
      if (payloads.length === 0) return
      const layout = computeMaChatOpenLayout()
      setChatSize(layout.chatSize)
      setDocReaderWidth(layout.docReaderWidth)
      setChatPos(layout.chatPos)
      for (const payload of payloads) addKbDocument(payload)
      setDocsPanelOpen(true)
      setMode("chat")
    },
    [addKbDocument],
  )

  useEffect(() => {
    function onOpenDocuments(event: Event) {
      const detail = (event as CustomEvent<{ documents?: MaChatKbDocumentPayload[] }>).detail
      if (detail?.documents?.length) loadKbDocumentsIntoPanel(detail.documents)
    }
    window.addEventListener(MA_CHAT_OPEN_DOCUMENTS_EVENT, onOpenDocuments)
    return () => window.removeEventListener(MA_CHAT_OPEN_DOCUMENTS_EVENT, onOpenDocuments)
  }, [loadKbDocumentsIntoPanel])

  useEffect(() => {
    if (!visible) return
    const pending = consumePendingMaChatDocuments()
    if (pending?.length) loadKbDocumentsIntoPanel(pending)
  }, [visible, loadKbDocumentsIntoPanel])

  useEffect(() => {
    setKbScopeMode("current")
  }, [naturalKbScope.filePath, naturalKbScope.folderPath, documents.length])

  useEffect(() => {
    kbConversationIdRef.current = null
  }, [kbScope.filePath, kbScope.folderPath, kbScope.filePaths?.join("|"), kbScopeMode])

  // Set default ball position on first render (client-only)
  useEffect(() => {
    if (pos === null) {
      setPos({ x: window.innerWidth - 72, y: window.innerHeight - 96 })
    }
  }, [pos])

  // Scroll messages to bottom (only when user hasn't scrolled up)
  useEffect(() => {
    if (!userScrolledUpRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })
    }
  }, [messages, streamContent])

  // Reset userScrolledUp when new user message is sent (handled in sendMessage)
  // Focus textarea when chat opens
  useEffect(() => {
    if (mode === "chat") {
      setTimeout(() => textareaRef.current?.focus(), 80)
    }
  }, [mode])

  // ── Drag handlers ────────────────────────────────────────────────────────
  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!pos) return
      e.currentTarget.setPointerCapture(e.pointerId)
      dragStartRef.current = { px: e.clientX, py: e.clientY, bx: pos.x, by: pos.y }
      dragMovedRef.current = false
    },
    [pos],
  )

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragStartRef.current) return
      const dx = e.clientX - dragStartRef.current.px
      const dy = e.clientY - dragStartRef.current.py
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) dragMovedRef.current = true
      const newX = Math.max(28, Math.min(window.innerWidth - 28, dragStartRef.current.bx + dx))
      const newY = Math.max(28, Math.min(window.innerHeight - 28, dragStartRef.current.by + dy))
      setPos({ x: newX, y: newY })
    },
    [],
  )

  const onPointerUp = useCallback(() => {
    if (!dragMovedRef.current) {
      const W = chatSize.w + (docsPanelOpen ? docPanelWidth : 0)
      const H = chatSize.h
      const bx = pos?.x ?? window.innerWidth - 72
      const by = pos?.y ?? window.innerHeight - 96
      const left = Math.max(8, Math.min(window.innerWidth - W - 8, bx - W / 2))
      const top = Math.max(8, Math.min(window.innerHeight - H - 8, by - H))
      setChatPos({ x: left, y: top })
      setMode("chat")
    }
    dragStartRef.current = null
    dragMovedRef.current = false
  }, [pos, chatSize, docsPanelOpen, docPanelWidth])

  // ── Chat header drag handlers ────────────────────────────────────────
  const onChatHeaderPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault()
      e.stopPropagation()
      const W = chatSize.w + (docsPanelOpen ? getChatDocPanelWidth(docReaderWidth) : 0)
      const H = chatSize.h
      const startPos = chatPos ?? {
        x: Math.max(8, Math.round((window.innerWidth - W) / 2)),
        y: Math.max(8, Math.round((window.innerHeight - H) / 2)),
      }
      if (!chatPos) setChatPos(startPos)
      e.currentTarget.setPointerCapture(e.pointerId)
      chatDragStartRef.current = { px: e.clientX, py: e.clientY, bx: startPos.x, by: startPos.y }
      chatDragMovedRef.current = false
    },
    [chatPos, chatSize, docsPanelOpen, docReaderWidth],
  )

  const onChatHeaderPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!chatDragStartRef.current) return
      e.preventDefault()
      e.stopPropagation()
      const dx = e.clientX - chatDragStartRef.current.px
      const dy = e.clientY - chatDragStartRef.current.py
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) chatDragMovedRef.current = true
      const W = chatSize.w + (docsPanelOpen ? getChatDocPanelWidth(docReaderWidth) : 0)
      const H = chatSize.h
      const newX = Math.max(8, Math.min(window.innerWidth - W - 8, chatDragStartRef.current.bx + dx))
      const newY = Math.max(8, Math.min(window.innerHeight - H - 8, chatDragStartRef.current.by + dy))
      setChatPos({ x: newX, y: newY })
    },
    [chatSize, docsPanelOpen, docReaderWidth],
  )

  const onChatHeaderPointerUp = useCallback(() => {
    chatDragStartRef.current = null
    chatDragMovedRef.current = false
  }, [])

  // ── Resize handlers ────────────────────────────────────────────────────
  const onResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, dir: "se" | "s" | "e") => {
      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.setPointerCapture(e.pointerId)
      resizeStartRef.current = { px: e.clientX, py: e.clientY, w: chatSize.w, h: chatSize.h }
      const onMove = (ev: PointerEvent) => {
        if (!resizeStartRef.current) return
        const dx = ev.clientX - resizeStartRef.current.px
        const dy = ev.clientY - resizeStartRef.current.py
        setChatSize({
          w: dir === "s" ? resizeStartRef.current.w : Math.max(300, resizeStartRef.current.w + dx),
          h: dir === "e" ? resizeStartRef.current.h : Math.max(300, resizeStartRef.current.h + dy),
        })
      }
      const onUp = () => {
        resizeStartRef.current = null
        window.removeEventListener("pointermove", onMove)
        window.removeEventListener("pointerup", onUp)
      }
      window.addEventListener("pointermove", onMove)
      window.addEventListener("pointerup", onUp)
    },
    [chatSize],
  )

  function stopGeneration() {
    abortRef.current?.abort()
  }

  // ── Pin-to-chart ────────────────────────────────────────────────────────────
  function startPinning() {
    if (!pinBtnRef.current) return
    const r = pinBtnRef.current.getBoundingClientRect()
    setPinLineStart({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
    setPinCursorPos({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
    setPinningMode(true)
  }

  async function commitPin(x: number, y: number) {
    setPinningMode(false)
    const { label, el } = identifyElementAt(x, y)
    if (!el) { setPinnedTarget({ label }); return }
    try {
      const { toJpeg } = await import("html-to-image")
      const ss = await toJpeg(el, { quality: 0.85, pixelRatio: 0.8, cacheBust: true })
      setPinnedTarget({ label, screenshot: ss })
    } catch {
      setPinnedTarget({ label })
    }
  }

  // ── Screenshot capture ────────────────────────────────────────────────────
  async function captureScreen() {
    setCapturingScreen(true)
    try {
      const { toJpeg } = await import("html-to-image")
      const mainEl = document.querySelector("main") as HTMLElement
      if (!mainEl) return
      const dataUrl = await toJpeg(mainEl, {
        quality: 0.75,
        pixelRatio: 0.6,
        cacheBust: true,
      })
      setPendingScreenshot(dataUrl)
    } catch (e) {
      console.error("Screenshot failed", e)
    } finally {
      setCapturingScreen(false)
    }
  }

  // ── Send message ─────────────────────────────────────────────────────────
  function handleClearDocuments() {
    if (documents.length === 0) return
    clearAllDocuments()
  }

  function handleClearChat() {
    if (streaming) {
      abortRef.current?.abort()
      setStreaming(false)
      setStreamContent("")
    }
    setInput("")
    userScrolledUpRef.current = false
    if (aiMode === "knowledge") {
      setKnowledgeMessages([])
      kbConversationIdRef.current = null
    } else {
      setAssistantMessages([])
    }
  }

  async function sendMessage() {
    const text = input.trim()
    if (!text || streaming) return

    userScrolledUpRef.current = false

    const userMsg: Message = { role: "user", content: text }
    const nextMessages = [...messages, userMsg]
    setMessages(nextMessages)
    setInput("")
    setStreaming(true)
    setStreamContent("")

    const abort = new AbortController()
    abortRef.current = abort
    let accumulated = ""

    if (aiMode === "knowledge") {
      try {
        if (!canUseKnowledge) {
          throw new Error("您暂无 AI 知识库访问权限")
        }

        let convId = kbConversationIdRef.current
        if (!convId) {
          convId = await ensureKnowledgeConversation(kbScope)
          kbConversationIdRef.current = convId
        }

        const result = await streamKnowledgeBaseChat({
          question: text,
          scope: kbScope,
          conversationId: convId,
          history: messages
            .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim())
            .map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
          signal: abort.signal,
          onDelta: (content) => {
            accumulated = content
            setStreamContent(content)
          },
        })

        kbConversationIdRef.current = result.conversationId ?? convId
        setMessages([
          ...nextMessages,
          { role: "assistant", content: result.content, sources: result.sources },
        ])
        setStreamContent("")
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          if (accumulated) {
            setMessages([...nextMessages, { role: "assistant", content: accumulated + " \u25a0" }])
          }
          setStreamContent("")
          setStreaming(false)
          return
        }
        const msg = err instanceof Error ? err.message : "未知错误"
        setMessages([...nextMessages, { role: "assistant", content: `⚠️ ${msg}` }])
        setStreamContent("")
      } finally {
        setStreaming(false)
      }
      return
    }

    const screenshot = pendingScreenshot ?? pinnedTarget?.screenshot ?? null
    setPendingScreenshot(null)
    const pinLabel = pinnedTarget?.label ?? null
    setPinnedTarget(null)

    const pageCtx = pinLabel
      ? `${getPageContext(pathname, searchParams.toString())}。用户正在指向页面中的【${pinLabel}】`
      : getPageContext(pathname, searchParams.toString())

    const documentContext = getActiveDocumentContext(documents, activeDocId)

    try {
      const res = await fetch("/ma/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getKnowledgeBaseAuthHeaders() },
        body: JSON.stringify({
          messages: nextMessages,
          pageContext: pageCtx,
          screenshot: screenshot ?? undefined,
          documentContext: documentContext ?? undefined,
        }),
        signal: abort.signal,
      })

      if (!res.ok) {
        let errMsg = `请求失败 (${res.status})`
        try {
          const body = await res.json()
          if (body?.error) errMsg = body.error
        } catch { /* ignore parse error */ }
        throw new Error(errMsg)
      }
      if (!res.body) throw new Error("无响应体")

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      accumulated = ""
      let sseBuf = ""
      let pendingNav: Message["navigate"]

      const applyNavigate = (nav: { href?: string; title?: string; trail?: string }) => {
        if (!nav.href || !navigateIfAllowed(nav.href)) return
        pendingNav = { href: nav.href, title: nav.title || "打开页面", trail: nav.trail }
      }

      const consumeSseLine = (line: string) => {
        if (!line.startsWith("data: ")) return
        const data = line.slice(6).trim()
        if (!data || data === "[DONE]") return
        try {
          const parsed = JSON.parse(data) as {
            choices?: Array<{ delta?: { content?: string } }>
            navigate?: { href?: string; title?: string; trail?: string }
          }
          if (parsed.navigate) applyNavigate(parsed.navigate)
          const delta = parsed.choices?.[0]?.delta?.content
          if (delta) {
            accumulated += delta
            setStreamContent(accumulated)
          }
        } catch {
          // skip malformed SSE line
        }
      }

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (abort.signal.aborted) break
        sseBuf += decoder.decode(value, { stream: true })
        const lines = sseBuf.split("\n")
        sseBuf = lines.pop() ?? ""
        for (const line of lines) consumeSseLine(line)
      }
      if (sseBuf) consumeSseLine(sseBuf)

      const fallback = pendingNav ? `已打开「${pendingNav.title}」。` : ""
      setMessages([
        ...nextMessages,
        { role: "assistant", content: accumulated || fallback, navigate: pendingNav },
      ])
      setStreamContent("")
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        if (accumulated) {
          setMessages([...nextMessages, { role: "assistant", content: accumulated + " \u25a0" }])
        }
        setStreamContent("")
        setStreaming(false)
        return
      }
      const msg = err instanceof Error ? err.message : "未知错误"
      setMessages([...nextMessages, { role: "assistant", content: `⚠️ ${msg}` }])
      setStreamContent("")
    } finally {
      setStreaming(false)
    }
  }

  function toggleAiMode() {
    setAiMode((current) => (current === "assistant" ? "knowledge" : "assistant"))
    setStreamContent("")
    setStreaming(false)
    abortRef.current?.abort()
  }

  if (!visible || pos === null) return null

  // ── Ball mode ─────────────────────────────────────────────────────────────
  if (mode === "ball") {
    return (
      <>
        <style>{`
          @keyframes ai-ball-pulse {
            0%, 100% { box-shadow: 0 0 0 0 rgba(99,102,241,0.55), 0 0 32px 8px rgba(99,102,241,0.30), inset 0 -6px 16px rgba(0,0,0,0.35), inset 0 4px 10px rgba(255,255,255,0.25); }
            50%       { box-shadow: 0 0 0 10px rgba(99,102,241,0), 0 0 48px 14px rgba(139,92,246,0.40), inset 0 -6px 16px rgba(0,0,0,0.35), inset 0 4px 10px rgba(255,255,255,0.25); }
          }
          @keyframes ai-ball-orbit {
            from { transform: rotate(0deg) translateX(12px) rotate(0deg); opacity: 0.7; }
            to   { transform: rotate(360deg) translateX(12px) rotate(-360deg); opacity: 0.7; }
          }
          .ai-ball-root:hover .ai-ball-inner { transform: scale(1.08); }
          .ai-ball-root:active { cursor: grabbing !important; }
        `}</style>
        <div
          className="ai-ball-root fixed z-[9999] select-none cursor-grab"
          style={{ left: pos.x - 28, top: pos.y - 28, width: 56, height: 56 }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          title="AI 助手（点击展开，拖拽移位）"
        >
          {/* outer glow ring */}
          <div style={{
            position: "absolute", inset: 0, borderRadius: "50%",
            background: "radial-gradient(circle at 38% 35%, #818cf8 0%, #6366f1 40%, #4f46e5 70%, #3730a3 100%)",
            animation: "ai-ball-pulse 2.8s ease-in-out infinite",
          }} />
          {/* shiny highlight */}
          <div style={{
            position: "absolute", top: 7, left: 12, width: 16, height: 9, borderRadius: "50%",
            background: "radial-gradient(ellipse, rgba(255,255,255,0.75) 0%, rgba(255,255,255,0) 100%)",
            pointerEvents: "none",
          }} />
          {/* inner content */}
          <div
            className="ai-ball-inner"
            style={{
              position: "absolute", inset: 0, borderRadius: "50%",
              display: "flex", alignItems: "center", justifyContent: "center",
              transition: "transform 0.18s ease",
            }}
          >
            <Bot style={{ width: 22, height: 22, color: "#fff", filter: "drop-shadow(0 1px 4px rgba(0,0,0,0.4))", pointerEvents: "none" }} />
          </div>
          {/* orbiting dot */}
          <div style={{
            position: "absolute", top: "50%", left: "50%",
            width: 7, height: 7, marginTop: -3.5, marginLeft: -3.5,
            borderRadius: "50%",
            background: "radial-gradient(circle, #c7d2fe, #818cf8)",
            boxShadow: "0 0 6px 2px rgba(165,180,252,0.8)",
            animation: "ai-ball-orbit 3.2s linear infinite",
            pointerEvents: "none",
          }} />
        </div>
      </>
    )
  }

  // ── Chat mode ─────────────────────────────────────────────────────────────
  const cp = chatPos ?? { x: window.innerWidth - totalChatWidth - 8, y: window.innerHeight - chatSize.h - 8 }
  const activeDoc = documents.find((d) => d.id === activeDocId) ?? null
  return (
    <>
      {/* ── Pinning overlay: full-screen crosshair layer ── */}
      {pinningMode && (
        <>
          <div
            data-pinning-overlay=""
            style={{ position: "fixed", inset: 0, zIndex: 10000, cursor: "crosshair" }}
            onPointerMove={(e) => setPinCursorPos({ x: e.clientX, y: e.clientY })}
            onClick={(e) => { e.stopPropagation(); commitPin(e.clientX, e.clientY) }}
            onKeyDown={(e) => { if (e.key === "Escape") setPinningMode(false) }}
          />
          {pinLineStart && pinCursorPos && (
            <svg
              style={{ position: "fixed", inset: 0, width: "100vw", height: "100vh", pointerEvents: "none", zIndex: 10001 }}
            >
              <defs>
                <marker id="ai-pin-arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
                  <path d="M0,0 L0,6 L9,3 z" fill="#6366f1" />
                </marker>
              </defs>
              <line
                x1={pinLineStart.x} y1={pinLineStart.y}
                x2={pinCursorPos.x} y2={pinCursorPos.y}
                stroke="#6366f1" strokeWidth="2" strokeDasharray="6 3"
                markerEnd="url(#ai-pin-arrow)"
              />
              <circle cx={pinLineStart.x} cy={pinLineStart.y} r="5" fill="#6366f1" />
              <circle cx={pinCursorPos.x} cy={pinCursorPos.y} r="5" fill="none" stroke="#6366f1" strokeWidth="2" />
              <circle cx={pinCursorPos.x} cy={pinCursorPos.y} r="12" fill="none" stroke="rgba(99,102,241,0.35)" strokeWidth="1" />
            </svg>
          )}
        </>
      )}

      <div
        ref={chatBoxRef}
        data-chat-box=""
        className={cn(
          "fixed z-[9999] flex flex-col overflow-hidden rounded-2xl border bg-card shadow-2xl",
          chatDragOver && "ring-2 ring-primary/50",
        )}
        style={{ width: totalChatWidth, height: chatSize.h, left: cp.x, top: cp.y, pointerEvents: pinningMode ? "none" : undefined }}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files") && !e.dataTransfer.types.includes("application/x-ma-chat-document")) return
          e.preventDefault()
          setChatDragOver(true)
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) return
          setChatDragOver(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setChatDragOver(false)
          if (handleDataTransfer(e.dataTransfer)) setDocsPanelOpen(true)
        }}
      >
      {/* Header — drag handle only on left portion, buttons on right stay clickable */}
      <div
        className="flex shrink-0 select-none items-center justify-between bg-primary px-4 py-3"
      >
        <div
          className="flex flex-1 cursor-grab items-center gap-2 text-primary-foreground active:cursor-grabbing"
          onPointerDown={onChatHeaderPointerDown}
          onPointerMove={onChatHeaderPointerMove}
          onPointerUp={onChatHeaderPointerUp}
        >
          <Bot className="h-4 w-4 pointer-events-none" />
          <span className="text-sm font-semibold pointer-events-none">
            {aiMode === "knowledge" ? "AI 知识库" : "AI 助手"}
          </span>
          {aiMode === "knowledge" && (
            <span className="rounded bg-primary-foreground/15 px-1.5 py-0.5 text-[10px] font-medium pointer-events-none">
              知识库
            </span>
          )}
        </div>
        <div className="flex items-center gap-0.5" onPointerDown={(e) => e.stopPropagation()}>
          {canUseKnowledge && (
            <button
              className={cn(
                "rounded p-1.5 transition-colors hover:bg-primary-foreground/10",
                aiMode === "knowledge"
                  ? "text-primary-foreground"
                  : "text-primary-foreground/70 hover:text-primary-foreground",
              )}
              onClick={toggleAiMode}
              title={aiMode === "knowledge" ? "切换为页面助手模式" : "切换为知识库模式"}
            >
              <BookOpen className="h-4 w-4" />
            </button>
          )}
          <button
            className={cn(
              "rounded p-1.5 transition-colors hover:bg-primary-foreground/10",
              docsPanelOpen ? "text-primary-foreground" : "text-primary-foreground/70 hover:text-primary-foreground",
            )}
            onClick={() => setDocsPanelOpen((v) => !v)}
            title={docsPanelOpen ? "收起资料暂存区" : "展开资料暂存区"}
          >
            {docsPanelOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
          </button>
          <button
            className="rounded p-1.5 text-primary-foreground/70 transition-colors hover:bg-primary-foreground/10 hover:text-primary-foreground disabled:opacity-40"
            onClick={handleClearChat}
            disabled={messages.length === 0 && !streaming}
            title="清空对话"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <button
            className="rounded p-1.5 text-primary-foreground/70 transition-colors hover:bg-primary-foreground/10 hover:text-primary-foreground"
            onClick={() => setMode("ball")}
            title="最小化"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
          <button
            className="rounded p-1.5 text-primary-foreground/70 transition-colors hover:bg-primary-foreground/10 hover:text-primary-foreground"
            onClick={onClose}
            title="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {docsPanelOpen && (
          <ChatBotDocPanel
            documents={documents}
            activeDocId={activeDocId}
            readerWidth={docReaderWidth}
            onReaderWidthChange={setDocReaderWidth}
            onActiveDocChange={setActiveDocId}
            onAddLocalFiles={(files) => Array.from(files).forEach(addLocalFile)}
            onDataTransfer={handleDataTransfer}
            onRemoveDocument={removeDocument}
            onClearAllDocuments={handleClearDocuments}
          />
        )}

        <div className="flex min-w-0 flex-1 flex-col">
      {/* Messages */}
      <div
        ref={messagesBoxRef}
        className="flex-1 overflow-y-auto space-y-3 px-3 py-3"
        onScroll={() => {
          const el = messagesBoxRef.current
          if (!el) return
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60
          userScrolledUpRef.current = !atBottom
        }}
      >
        {messages.length === 0 && !streaming && (
          <p className="mt-10 text-center text-xs text-muted-foreground px-4">
            {aiMode === "knowledge"
              ? "知识库模式：基于 AI 知识库资料检索作答，对话会同步保存到知识库历史。"
              : "你好！可以问当前页面的数据，也可以问某个功能页面在哪，我会帮你打开。"}
          </p>
        )}

        {messages.map((m, i) => (
          <div key={i} className={cn("flex flex-col gap-1", m.role === "user" ? "items-end" : "items-start")}>
            <div
              className={cn(
                "max-w-[85%] rounded-2xl px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap break-words",
                m.role === "user"
                  ? "bg-primary text-primary-foreground rounded-br-sm"
                  : "bg-muted text-foreground rounded-bl-sm",
              )}
            >
              {m.content}
            </div>
            {m.role === "assistant" && m.sources && m.sources.length > 0 && (
              <div className="max-w-[85%] px-1 text-[10px] leading-snug text-muted-foreground">
                来源：{m.sources.slice(0, 3).map((s) => s.split("/").pop() || s).join("、")}
                {m.sources.length > 3 ? ` 等 ${m.sources.length} 个文件` : ""}
              </div>
            )}
            {m.role === "assistant" && m.navigate && isSafeChatHref(m.navigate.href) && (
              <button
                type="button"
                onClick={() => navigateIfAllowed(m.navigate!.href)}
                className="max-w-[85%] inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-700 dark:bg-indigo-950 dark:text-indigo-300"
              >
                <ArrowUpRight className="h-3 w-3" />
                打开 {m.navigate.title}
                {m.navigate.trail ? `（${m.navigate.trail}）` : ""}
              </button>
            )}
          </div>
        ))}

        {/* Streaming bubble */}
        {streaming && (
          <div className="flex justify-start">
            <div className="max-w-[85%] rounded-2xl rounded-bl-sm bg-muted px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap break-words text-foreground">
              {streamContent ? (
                <>
                  {streamContent}
                  <span className="ml-0.5 inline-block h-3 w-0.5 animate-pulse rounded-full bg-foreground align-middle" />
                </>
              ) : (
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              )}
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="shrink-0 border-t p-3">
        {/* Screenshot preview */}
        {pendingScreenshot && (
          <div className="relative mb-2 inline-block">
            <img src={pendingScreenshot} alt="截图" className="h-16 rounded-md border object-cover shadow-sm" />
            <button
              onClick={() => setPendingScreenshot(null)}
              className="absolute -right-1.5 -top-1.5 rounded-full bg-destructive p-0.5 text-destructive-foreground shadow"
            >
              <X className="h-3 w-3" />
            </button>
            <span className="absolute bottom-0.5 left-1 text-[9px] font-medium text-white drop-shadow">当前页面截图</span>
          </div>
        )}

        {/* Pinned target chip */}
        {pinnedTarget && (
          <div className="mb-2 flex items-center gap-2 overflow-hidden rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1.5 text-xs dark:border-indigo-700 dark:bg-indigo-950">
            <Crosshair className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
            <span className="flex-1 truncate font-medium text-indigo-700 dark:text-indigo-300">{pinnedTarget.label}</span>
            {pinnedTarget.screenshot && (
              <img src={pinnedTarget.screenshot} alt="指向区域" className="h-8 w-12 shrink-0 rounded object-cover" />
            )}
            <button onClick={() => setPinnedTarget(null)} className="shrink-0 text-indigo-400 hover:text-indigo-600">
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Knowledge base scope */}
        {aiMode === "knowledge" && (
          <div className="mb-2 flex items-center gap-2 overflow-hidden rounded-lg border border-cyan-300 bg-cyan-50 px-2.5 py-1.5 text-xs dark:border-cyan-700 dark:bg-cyan-950">
            <BookOpen className="h-3.5 w-3.5 shrink-0 text-cyan-600" />
            <span className="flex-1 truncate font-medium text-cyan-700 dark:text-cyan-300" title={kbScopeLabel}>
              检索范围：{kbScopeLabel}
            </span>
            {canToggleSidebarScope && kbScopeMode !== "sidebar" && (
              <button
                type="button"
                onClick={() => setKbScopeMode("sidebar")}
                className="shrink-0 text-cyan-600 hover:underline"
                title={`检索侧栏全部 ${documents.length} 个文件`}
              >
                侧栏全部
              </button>
            )}
            {kbScopeMode === "sidebar" && (
              <button
                type="button"
                onClick={() => setKbScopeMode("current")}
                className="shrink-0 text-cyan-600 hover:underline"
                title="切换为当前文件"
              >
                当前文件
              </button>
            )}
            {canToggleWholeScope && kbScopeMode !== "whole" && (
              <button
                type="button"
                onClick={() => setKbScopeMode("whole")}
                className="shrink-0 text-cyan-600 hover:underline"
                title="切换为全部资料"
              >
                全部资料
              </button>
            )}
            {kbScopeMode === "whole" && (
              <button
                type="button"
                onClick={() => setKbScopeMode("current")}
                className="shrink-0 text-cyan-600 hover:underline"
                title="切换为当前文件/文件夹"
              >
                当前范围
              </button>
            )}
            <a
              href="/ma/dashboard/ai-knowledge"
              className="shrink-0 text-cyan-600 hover:underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              打开
            </a>
          </div>
        )}

        {/* Active document chip */}
        {aiMode === "assistant" && activeDoc && (
          <div className="mb-2 flex items-center gap-2 overflow-hidden rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs dark:border-emerald-700 dark:bg-emerald-950">
            <FileText className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span className="flex-1 truncate font-medium text-emerald-700 dark:text-emerald-300" title={activeDoc.name}>
              正在阅读：{activeDoc.name}
            </span>
            {activeDoc.textLoading && <Loader2 className="h-3 w-3 animate-spin text-emerald-500" />}
            <button onClick={() => setActiveDocId(null)} className="shrink-0 text-emerald-400 hover:text-emerald-600">
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={1}
            placeholder={aiMode === "knowledge" ? "向知识库提问… Enter 发送" : "输入问题… Enter 发送，Shift+Enter 换行"}
            value={input}
            onChange={(e) => {
              setInput(e.target.value)
              e.target.style.height = "auto"
              e.target.style.height = Math.min(e.target.scrollHeight, 100) + "px"
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault()
                sendMessage()
              }
            }}
            disabled={streaming}
            className="flex-1 resize-none overflow-y-auto rounded-xl border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50"
            style={{ minHeight: 36, maxHeight: 100 }}
          />
          {aiMode === "assistant" && (
            <>
          <Button
            ref={pinBtnRef}
            size="icon"
            variant={pinningMode ? "default" : "outline"}
            className="h-9 w-9 shrink-0 rounded-xl"
            onClick={startPinning}
            disabled={streaming}
            title="指向图表—点击后在页面上点击任意图表/区域"
          >
            <Crosshair className="h-4 w-4" />
          </Button>
          <Button
            size="icon"
            variant="outline"
            className="h-9 w-9 shrink-0 rounded-xl"
            onClick={captureScreen}
            disabled={streaming || capturingScreen}
            title="截取当前页面图表发给 AI"
          >
            {capturingScreen
              ? <Loader2 className="h-4 w-4 animate-spin" />
              : <Camera className="h-4 w-4" />}
          </Button>
            </>
          )}
          {streaming ? (
            <Button
              size="icon"
              variant="destructive"
              className="h-9 w-9 shrink-0 rounded-xl"
              onClick={stopGeneration}
              title="停止生成"
            >
              <Square className="h-4 w-4" />
            </Button>
          ) : (
            <Button
              size="icon"
              className="h-9 w-9 shrink-0 rounded-xl"
              onClick={sendMessage}
              disabled={!input.trim()}
            >
              <Send className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
        </div>
      </div>

      {/* Resize handles */}
      {/* bottom-right corner */}
      <div className="absolute bottom-0 right-0 h-4 w-4 cursor-se-resize" onPointerDown={(e) => onResizePointerDown(e, "se")} />
      {/* right edge */}
      <div className="absolute right-0 top-12 bottom-4 w-1.5 cursor-e-resize" onPointerDown={(e) => onResizePointerDown(e, "e")} />
      {/* bottom edge */}
      <div className="absolute bottom-0 left-4 right-4 h-1.5 cursor-s-resize" onPointerDown={(e) => onResizePointerDown(e, "s")} />
    </div>
    </>
  )
}
