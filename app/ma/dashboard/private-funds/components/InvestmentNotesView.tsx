"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import {
  Combine,
  Loader2,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Search,
  Share2,
  Sparkles,
  Tag,
  Trash2,
  Undo2,
} from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { ToastAction } from "@/components/ui/toast"
import { Checkbox } from "@/components/ma/ui/checkbox"
import { Switch } from "@/components/ma/ui/switch"
import { useToast } from "@/hooks/use-toast"
import type {
  InvestmentNote,
  InvestmentNoteAttachment,
  InvestmentNoteMaterial,
} from "@/lib/ma/investment-notes"
import {
  MAX_INVESTMENT_NOTE_CONTENT_CHARS,
  associationDisplayLabel,
  buildIntegratedInvestmentNoteDraft,
  canIntegrateInvestmentNote,
  compactRichNoteHtml,
  createInvestmentNote,
  deleteInvestmentNote,
  deleteInvestmentNoteMaterial,
  downloadInvestmentNoteAttachmentsZip,
  emptyInvestmentNoteTrash,
  getTrashedInvestmentNote,
  INVESTMENT_NOTE_TRASH_RETENTION_DAYS,
  investmentNoteListDateParts,
  investmentNoteTrashDaysLeft,
  linkInvestmentNoteMaterial,
  listInvestmentNoteMaterials,
  listInvestmentNotes,
  listTrashedInvestmentNotes,
  getInvestmentNote,
  peekInvestmentNotesCache,
  permanentlyDeleteInvestmentNote,
  noteMatchesKeyword,
  openInvestmentNoteMaterial,
  proofreadInvestmentNoteWithRoadshow,
  restoreInvestmentNote,
  summarizeInvestmentNotesForIntegration,
  roadshowAssociationDisplayLabel,
  selectNotesForIntegration,
  setInvestmentNoteAssociations,
  setInvestmentNoteRoadshowAssociations,
  setInvestmentNoteTags,
  setInvestmentNoteTeamShared,
  updateInvestmentNote,
  uploadInvestmentNoteMaterial,
} from "@/lib/ma/investment-notes"
import { investmentNotePlainText } from "@/lib/ma/investment-note-integration"
import type { DueDiligenceTableRow } from "@/lib/ma/due-diligence-table"
import { loadDueDiligenceTableFromServer } from "@/lib/ma/due-diligence-table"
import type { DdMaterialsDocument, DdMaterialsFolderIndex } from "@/lib/ma/due-diligence-materials"
import {
  buildDdMaterialsFileUrl,
  buildDdMaterialsFolderIndex,
  buildDdMaterialsPreviewUrl,
  collectDdMaterialsDocumentsForRows,
  parseRoadshowDdMaterialAttachmentId,
  roadshowDdMaterialAttachmentId,
} from "@/lib/ma/due-diligence-materials"
import { materialExtension, partitionDuplicateMaterialFiles } from "@/lib/ma/investment-note-material-filename"
import { AssociatedProductHoverCard } from "./AssociatedProductHoverCard"
import { InvestmentNoteAssociationDialog } from "./InvestmentNoteAssociationDialog"
import { InvestmentNoteMaterialsView } from "./InvestmentNoteMaterialsView"
import { InvestmentNoteRoadshowAssociationDialog } from "./InvestmentNoteRoadshowAssociationDialog"
import {
  NoteAttachmentPopover,
  NoteRichTextEditor,
  isRichHtmlContent,
  type NoteAttachmentListItem,
} from "./investment-note-editor-parts"

type NotesTab = "team" | "mine" | "uploads" | "trash"

const KB_HTML_PREVIEW_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".csv",
  ".log",
  ".tsv",
  ".xml",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
])

function NoteListDate({ note }: { note: InvestmentNote }) {
  const { date, source } = investmentNoteListDateParts(note)
  return (
    <>
      <span className="tabular-nums">{date}</span>
      {source ? (
        <span className="rounded bg-zinc-100 px-1 py-px text-[10px] leading-4 text-zinc-500">{source}</span>
      ) : null}
    </>
  )
}

function displayNoteTitle(title: string): string {
  return title.trim() || "无标题"
}

function formatDeletedAt(iso?: string): string {
  if (!iso) return ""
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function isDraftNote(note: InvestmentNote): boolean {
  return displayNoteTitle(note.title) === "无标题" && (
    note.contentPending ? !note.hasBody : !note.content.trim()
  )
}

function AnalysisChart() {
  return (
    <div className="my-4 overflow-hidden rounded-lg border border-zinc-200 bg-white">
      <div className="border-b border-zinc-100 px-4 py-2 text-sm font-medium text-zinc-700">组合复盘分析</div>
      <div className="relative h-64 bg-[#fafafa] px-6 py-4">
        <div className="absolute left-4 top-4 bottom-10 flex flex-col justify-between text-[10px] text-zinc-400">
          <span>一日收益(万元)</span>
          <span>0</span>
          <span>-50</span>
          <span>-100</span>
        </div>
        <div className="ml-10 h-full border-l border-b border-zinc-200">
          <svg viewBox="0 0 520 180" className="h-full w-full">
            <polyline fill="none" stroke="#ef4444" strokeWidth="2" points="0,120 60,100 120,110 180,80 240,90 300,60 360,70 420,40 480,50 520,30" />
            <polyline fill="none" stroke="#3b82f6" strokeWidth="2" points="0,140 60,130 120,125 180,115 240,100 300,95 360,85 420,75 480,70 520,65" />
            <polyline fill="none" stroke="#22c55e" strokeWidth="2" points="0,150 60,145 120,140 180,135 240,130 300,125 360,120 420,115 480,110 520,105" />
          </svg>
        </div>
        <div className="ml-10 mt-1 flex justify-between text-[10px] text-zinc-400">
          <span>3000</span>
          <span>3500</span>
          <span>4000</span>
          <span>4500</span>
          <span>5000</span>
        </div>
        <div className="ml-10 mt-1 text-center text-[10px] text-zinc-400">模拟策略价格(元/吨)</div>
        <div className="mt-2 flex flex-wrap gap-3 text-[10px] text-zinc-500">
          <span className="inline-flex items-center gap-1"><span className="h-2 w-4 rounded bg-red-500" />组合30%</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-4 rounded bg-blue-500" />看跌平仓</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-4 rounded bg-green-500" />基准</span>
        </div>
      </div>
    </div>
  )
}

function NoteAssociations({
  note,
  onManage,
  onManageRoadshows,
  readOnly = false,
}: {
  note: InvestmentNote
  onManage: () => void
  onManageRoadshows: () => void
  readOnly?: boolean
}) {
  const roadshowAssociations = note.roadshowAssociations ?? []
  return (
    <div className="border-b border-dashed border-zinc-200 px-8 py-4">
      <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-600">
        <span className="text-sky-600">关联产品：</span>
        {note.associations.map((item) => {
          const recordNo = (item.recordNo || "").trim()
          const label = associationDisplayLabel(item)
          const className =
            "inline-flex items-center rounded border border-red-200 bg-red-50 px-2 py-0.5 text-xs text-red-500"
          if (recordNo) {
            const chip = (
              <a
                href={`/ma/dashboard/private-funds/${encodeURIComponent(recordNo)}`}
                target="_blank"
                rel="noopener noreferrer"
                className={`${className} hover:bg-red-100 hover:underline`}
                title={item.name}
              >
                {label}
              </a>
            )
            // Profile + NAV hover uses private-fund APIs (recordNo = beian_hao)
            if (item.category === "私募基金") {
              return (
                <AssociatedProductHoverCard
                  key={`${item.category}-${recordNo}`}
                  beian_hao={recordNo}
                  productName={item.name}
                >
                  {chip}
                </AssociatedProductHoverCard>
              )
            }
            return <span key={`${item.category}-${recordNo}`}>{chip}</span>
          }
          return (
            <span
              key={`${item.category}-${item.name}`}
              className={className}
              title="未匹配到备案产品，暂时无法打开"
            >
              {label}
            </span>
          )
        })}
        {!readOnly ? (
        <button
          type="button"
          onClick={onManage}
          className="inline-flex items-center rounded border border-dashed border-zinc-300 px-3 py-1.5 text-sm text-zinc-500 hover:bg-zinc-50"
        >
          + 添加关联
        </button>
        ) : null}
        <span className="mx-1 text-zinc-300">|</span>
        <span className="text-sky-600">关联路演：</span>
        {roadshowAssociations.map((item) => (
          <span
            key={item.rowId}
            className="inline-flex items-center rounded border border-red-200 bg-red-50 px-2 py-0.5 text-xs text-red-500"
            title={item.ddDate || undefined}
          >
            {roadshowAssociationDisplayLabel(item)}
          </span>
        ))}
        {!readOnly ? (
        <button
          type="button"
          onClick={onManageRoadshows}
          className="inline-flex items-center rounded border border-dashed border-zinc-300 px-3 py-1.5 text-sm text-zinc-500 hover:bg-zinc-50"
        >
          + 添加关联
        </button>
        ) : null}
      </div>
    </div>
  )
}

function NoteContentBody({
  note,
  onManageAssociations,
  onManageRoadshowAssociations,
  readOnly = false,
}: {
  note: InvestmentNote
  onManageAssociations: () => void
  onManageRoadshowAssociations: () => void
  readOnly?: boolean
}) {
  const isMemo = note.contentVariant === "memo"
  const isAnalysis = note.contentVariant === "analysis"
  const isPlain = note.contentVariant === "plain"

  return (
    <div key={note.id} className="flex min-h-full flex-col">
      <NoteAssociations
        note={note}
        onManage={onManageAssociations}
        onManageRoadshows={onManageRoadshowAssociations}
        readOnly={readOnly}
      />
      <div className="flex-1 px-8 py-6">
        {isAnalysis && (
          <h1 className="mb-6 text-center text-lg font-semibold text-zinc-800">{displayNoteTitle(note.title)}</h1>
        )}
        {isMemo && (
          <h1 className="mb-6 text-xl font-semibold text-zinc-800">{displayNoteTitle(note.title)}</h1>
        )}
        {isAnalysis && <AnalysisChart />}
        {note.contentPending ? (
          <div className="py-10 text-sm text-zinc-400">加载正文...</div>
        ) : note.content.trim() ? (
          isRichHtmlContent(note.content) ? (
            <div
              className="investment-note-rich text-sm leading-7 text-zinc-700"
              dangerouslySetInnerHTML={{ __html: note.content }}
            />
          ) : (
            <div className="space-y-3 text-sm leading-7 text-zinc-700 whitespace-pre-wrap">
              {note.content.split("\n").map((line, index) => {
                if (/^[一二三四五六七八九十]、/.test(line)) {
                  return (
                    <p key={index} className="pt-2 font-semibold text-zinc-800">
                      {line}
                    </p>
                  )
                }
                if (/^[0-9]+\.\s/.test(line)) {
                  return (
                    <p key={index} className="font-medium text-zinc-800">
                      {line}
                    </p>
                  )
                }
                if (line === "风控报告") {
                  return (
                    <p key={index} className="font-semibold text-zinc-800">
                      {line}
                    </p>
                  )
                }
                return <p key={index}>{line || "\u00a0"}</p>
              })}
            </div>
          )
        ) : isPlain ? (
          <div className="min-h-[280px]" />
        ) : null}
      </div>
    </div>
  )
}

export function InvestmentNotesView() {
  const { toast } = useToast()
  const searchParams = useSearchParams()
  const deepLinkNoteId = (searchParams.get("noteId") || "").trim()
  const deepLinkScope: "team" | "mine" =
    searchParams.get("notesScope") === "mine" ? "mine" : "team"
  const [activeTab, setActiveTab] = useState<NotesTab>(() =>
    deepLinkNoteId ? deepLinkScope : "team",
  )
  const initialScope: "team" | "mine" = deepLinkNoteId ? deepLinkScope : "team"
  const [notes, setNotes] = useState<InvestmentNote[]>(
    () => peekInvestmentNotesCache(initialScope) ?? [],
  )
  const [selectedId, setSelectedId] = useState<string | null>(() => deepLinkNoteId || null)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [keyword, setKeyword] = useState("")
  const [draftTitle, setDraftTitle] = useState("")
  const [draftContent, setDraftContent] = useState("")
  const [shareOpen, setShareOpen] = useState(false)
  const [tagsOpen, setTagsOpen] = useState(false)
  const [teamSharedDraft, setTeamSharedDraft] = useState(false)
  const [tagsDraft, setTagsDraft] = useState("")
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameNote, setRenameNote] = useState<InvestmentNote | null>(null)
  const [renameTitleDraft, setRenameTitleDraft] = useState("")
  const [associationOpen, setAssociationOpen] = useState(false)
  const [roadshowAssociationOpen, setRoadshowAssociationOpen] = useState(false)
  const [draftAttachments, setDraftAttachments] = useState<InvestmentNoteAttachment[]>([])
  const [linkedMaterials, setLinkedMaterials] = useState<InvestmentNoteMaterial[]>([])
  const [ddRowsById, setDdRowsById] = useState<Map<string, DueDiligenceTableRow>>(new Map())
  const [materialsIndex, setMaterialsIndex] = useState<DdMaterialsFolderIndex | null>(null)
  const [loading, setLoading] = useState(() => peekInvestmentNotesCache(initialScope) == null)
  const [proofreading, setProofreading] = useState(false)
  const [integrating, setIntegrating] = useState(false)
  const [integrateSelectedIds, setIntegrateSelectedIds] = useState<Set<string>>(() => new Set())
  const integrateKeywordRef = useRef(keyword)
  const [uploadingAttachments, setUploadingAttachments] = useState(false)
  const [zippingAttachments, setZippingAttachments] = useState(false)
  const [purgeTarget, setPurgeTarget] = useState<InvestmentNote | null>(null)
  const [emptyTrashOpen, setEmptyTrashOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const notesListRef = useRef<HTMLDivElement>(null)
  const pendingDeepLinkRef = useRef<string | null>(deepLinkNoteId || null)
  const pendingScrollNoteIdRef = useRef<string | null>(deepLinkNoteId || null)

  useEffect(() => {
    if (!deepLinkNoteId) return
    pendingDeepLinkRef.current = deepLinkNoteId
    pendingScrollNoteIdRef.current = deepLinkNoteId
    setActiveTab(deepLinkScope)
    setSelectedId(deepLinkNoteId)
    setKeyword("")
    setEditing(false)
  }, [deepLinkNoteId, deepLinkScope])

  const notesScope: "team" | "mine" = activeTab === "mine" ? "mine" : "team"
  const isTrash = activeTab === "trash"
  const selectedIdRef = useRef(selectedId)
  selectedIdRef.current = selectedId

  const reloadNotes = useCallback(async () => {
    if (activeTab === "uploads") return
    try {
      const hydrateId = pendingDeepLinkRef.current || selectedIdRef.current || undefined
      const items =
        activeTab === "trash"
          ? await listTrashedInvestmentNotes({ hydrateId })
          : await listInvestmentNotes(notesScope, { hydrateId })
      setNotes(items)
      setSelectedId((prev) => {
        const pending = pendingDeepLinkRef.current
        if (pending) {
          if (items.some((n) => n.id === pending)) pendingDeepLinkRef.current = null
          return pending
        }
        if (prev && items.some((n) => n.id === prev)) return prev
        return items[0]?.id ?? null
      })
    } catch {
      setNotes([])
      setSelectedId(null)
    } finally {
      setLoading(false)
    }
  }, [activeTab, notesScope])

  const reloadLinkedMaterials = useCallback(async (noteId: string | null) => {
    if (!noteId) {
      setLinkedMaterials([])
      return
    }
    try {
      const items = await listInvestmentNoteMaterials()
      setLinkedMaterials(items.filter((m) => m.noteId === noteId && m.source !== "dd-table"))
    } catch {
      setLinkedMaterials([])
    }
  }, [])

  useEffect(() => {
    if (activeTab === "uploads") {
      setLoading(false)
      return
    }
    if (activeTab === "trash") {
      setNotes([])
      setLoading(true)
    } else {
      const cached = peekInvestmentNotesCache(notesScope)
      if (cached != null) {
        setNotes(cached)
        setLoading(false)
      } else {
        setNotes([])
        setLoading(true)
      }
    }
    void reloadNotes()
    function onRefresh() {
      void reloadNotes()
    }
    window.addEventListener("focus", onRefresh)
    document.addEventListener("visibilitychange", onRefresh)
    const timer = window.setInterval(onRefresh, 30_000)
    return () => {
      window.removeEventListener("focus", onRefresh)
      document.removeEventListener("visibilitychange", onRefresh)
      window.clearInterval(timer)
    }
  }, [activeTab, notesScope, reloadNotes])

  useEffect(() => {
    if (activeTab === "uploads" || activeTab === "trash") return
    void reloadLinkedMaterials(selectedId)
  }, [activeTab, selectedId, reloadLinkedMaterials])

  const filteredNotes = useMemo(() => {
    if (!keyword.trim()) return notes
    return notes.filter((n) => noteMatchesKeyword(n, keyword))
  }, [notes, keyword])

  const mergeableNotes = useMemo(
    () => selectNotesForIntegration(filteredNotes),
    [filteredNotes],
  )

  const selectedMergeableNotes = useMemo(
    () => selectNotesForIntegration(mergeableNotes, integrateSelectedIds),
    [mergeableNotes, integrateSelectedIds],
  )

  useEffect(() => {
    const ids = mergeableNotes.map((note) => note.id)
    const idSet = new Set(ids)
    const keywordChanged = integrateKeywordRef.current !== keyword
    integrateKeywordRef.current = keyword
    setIntegrateSelectedIds((prev) => {
      if (keywordChanged && keyword.trim()) return new Set(ids)
      const next = new Set<string>()
      for (const id of prev) {
        if (idSet.has(id)) next.add(id)
      }
      if (next.size === prev.size) {
        let same = true
        for (const id of next) {
          if (!prev.has(id)) {
            same = false
            break
          }
        }
        if (same) return prev
      }
      return next
    })
  }, [keyword, mergeableNotes])

  function toggleIntegrateNote(noteId: string, checked: boolean) {
    setIntegrateSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(noteId)
      else next.delete(noteId)
      return next
    })
  }

  function selectAllMergeableNotes() {
    setIntegrateSelectedIds(new Set(mergeableNotes.map((note) => note.id)))
  }

  function clearIntegrateSelection() {
    setIntegrateSelectedIds(new Set())
  }

  const selectedNote = useMemo(
    () => notes.find((n) => n.id === selectedId) ?? filteredNotes.find((n) => n.id === selectedId) ?? null,
    [notes, filteredNotes, selectedId],
  )

  useEffect(() => {
    const targetId = pendingScrollNoteIdRef.current
    if (!targetId || selectedId !== targetId) return
    if (!filteredNotes.some((n) => n.id === targetId)) return
    const container = notesListRef.current
    if (!container) return
    const escape =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape
        : (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
    const el = container.querySelector<HTMLElement>(`[data-note-id="${escape(targetId)}"]`)
    if (!el) return
    pendingScrollNoteIdRef.current = null
    el.scrollIntoView({ block: "center", behavior: "smooth" })
  }, [selectedId, filteredNotes, loading])

  useEffect(() => {
    if (!selectedId) return
    if (selectedNote && !selectedNote.contentPending) return
    let cancelled = false
    void (activeTab === "trash" ? getTrashedInvestmentNote(selectedId) : getInvestmentNote(selectedId)).then(
      (full) => {
        if (cancelled || !full) return
        setNotes((prev) => {
          if (prev.some((n) => n.id === full.id)) {
            return prev.map((n) => (n.id === full.id ? { ...n, ...full, contentPending: false } : n))
          }
          return [full, ...prev]
        })
      },
    )
    return () => {
      cancelled = true
    }
  }, [activeTab, selectedId, selectedNote])

  const roadshowRowIds = useMemo(
    () =>
      (selectedNote?.roadshowAssociations ?? [])
        .map((item) => item.rowId?.trim())
        .filter((id): id is string => Boolean(id)),
    [selectedNote],
  )
  const hasLinkedRoadshows = roadshowRowIds.length > 0

  useEffect(() => {
    if (!hasLinkedRoadshows) return
    let cancelled = false
    void (async () => {
      try {
        const data = await loadDueDiligenceTableFromServer()
        if (cancelled) return
        setDdRowsById(new Map(data.rows.map((row) => [row.id, row])))
      } catch {
        if (!cancelled) setDdRowsById(new Map())
      }
    })()
    return () => {
      cancelled = true
    }
  }, [hasLinkedRoadshows])

  useEffect(() => {
    if (!hasLinkedRoadshows) return
    let cancelled = false
    void (async () => {
      try {
        const headers: Record<string, string> = {}
        try {
          const raw = localStorage.getItem("currentUser")
          if (raw) {
            const user = JSON.parse(raw) as { id?: string }
            if (user.id?.trim()) headers["x-market-user-id"] = user.id.trim()
          }
        } catch {
          // ignore
        }
        const res = await fetch("/api/knowledge-base/tree", { headers })
        const data = await res.json()
        if (!res.ok || !data?.ok) throw new Error(data?.error || res.statusText)
        if (cancelled) return
        setMaterialsIndex(buildDdMaterialsFolderIndex(data.tree ?? null))
      } catch {
        if (!cancelled) setMaterialsIndex(buildDdMaterialsFolderIndex(null))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [hasLinkedRoadshows])

  const roadshowMaterials = useMemo((): DdMaterialsDocument[] => {
    if (!materialsIndex || roadshowRowIds.length === 0) return []
    const rows = roadshowRowIds
      .map((id) => ddRowsById.get(id))
      .filter((row): row is DueDiligenceTableRow => Boolean(row))
    if (rows.length === 0) return []
    return collectDdMaterialsDocumentsForRows(rows, materialsIndex)
  }, [ddRowsById, materialsIndex, roadshowRowIds])

  useEffect(() => {
    if (!selectedNote || editing) return
    setDraftTitle(selectedNote.title)
    setDraftContent(selectedNote.content)
    setDraftAttachments(selectedNote.attachments)
  }, [selectedNote, editing])

  const legacyAttachments = editing
    ? draftAttachments
    : (selectedNote?.attachments ?? [])

  const activeAttachments: NoteAttachmentListItem[] = useMemo(() => {
    const roadshowItems: NoteAttachmentListItem[] = roadshowMaterials.map((doc) => ({
      id: roadshowDdMaterialAttachmentId(doc.relativePath),
      name: doc.name,
      size: doc.size,
      openable: true,
      sourceLabel: "尽调材料",
    }))
    const materialItems: NoteAttachmentListItem[] = linkedMaterials.map((m) => ({
      id: m.id,
      name: m.name,
      size: m.size,
      openable: true,
    }))
    const seenIds = new Set([
      ...roadshowItems.map((m) => m.id),
      ...materialItems.map((m) => m.id),
    ])
    const seenNames = new Set(roadshowItems.map((m) => m.name.trim().toLowerCase()))
    const legacyItems: NoteAttachmentListItem[] = legacyAttachments
      .filter((a) => !seenIds.has(a.id) && !seenNames.has(a.name.trim().toLowerCase()))
      .map((a) => ({ ...a, openable: false }))
    return [...roadshowItems, ...materialItems, ...legacyItems]
  }, [linkedMaterials, legacyAttachments, roadshowMaterials])

  function triggerUpload() {
    if (!selectedNote || uploadingAttachments) return
    fileInputRef.current?.click()
  }

  async function handleUploadFiles(files: FileList) {
    if (!selectedNote || files.length === 0) return
    const list = Array.from(files)
    const { unique, duplicates: localDuplicates } = partitionDuplicateMaterialFiles(
      list,
      activeAttachments,
    )
    const skippedNames = localDuplicates.map((file) => file.name)
    if (unique.length === 0) {
      toast({
        title: "文件已存在",
        description: `该笔记已有相同附件，未重复上传：${skippedNames.join("、")}`,
      })
      return
    }
    setUploadingAttachments(true)
    try {
      let uploaded = 0
      for (const file of unique) {
        const result = await uploadInvestmentNoteMaterial(file, selectedNote.id)
        if (result.duplicate) {
          skippedNames.push(result.material.name || file.name)
          continue
        }
        uploaded += 1
      }
      if (uploaded > 0) await reloadLinkedMaterials(selectedNote.id)
      const skippedHint =
        skippedNames.length > 0 ? `；${skippedNames.length} 个重复文件已跳过：${skippedNames.join("、")}` : ""
      toast({
        title: uploaded === 0 ? "文件已存在" : skippedNames.length > 0 ? "部分文件已存在" : "上传成功",
        description:
          uploaded === 0
            ? `未重复上传：${skippedNames.join("、")}`
            : `已添加 ${uploaded} 个附件${skippedHint}`,
      })
    } catch (err) {
      toast({
        title: "上传失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        variant: "destructive",
      })
    } finally {
      setUploadingAttachments(false)
    }
  }

  async function handleRemoveAttachment(id: string) {
    const file = activeAttachments.find((item) => item.id === id)
    const label = file?.name?.trim() || "该附件"
    const kbPath = parseRoadshowDdMaterialAttachmentId(id)
    const confirmText = kbPath
      ? `确定删除尽调材料「${label}」？文件将从知识库中删除。`
      : `确定删除「${label}」？`
    if (!window.confirm(confirmText)) return

    if (kbPath) {
      try {
        const headers: Record<string, string> = {}
        try {
          const raw = localStorage.getItem("currentUser")
          if (raw) {
            const user = JSON.parse(raw) as { id?: string }
            if (user.id?.trim()) headers["x-market-user-id"] = user.id.trim()
          }
        } catch {
          // ignore
        }
        const res = await fetch(buildDdMaterialsFileUrl(kbPath), {
          method: "DELETE",
          headers,
        })
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
        if (!res.ok || !data?.ok) throw new Error(data?.error || res.statusText)
        setMaterialsIndex((prev) => {
          if (!prev) return prev
          const folders = new Map(prev.folders)
          for (const [key, folder] of folders) {
            const documents = folder.documents.filter((doc) => doc.relativePath !== kbPath)
            if (documents.length === folder.documents.length) continue
            if (documents.length === 0) folders.delete(key)
            else folders.set(key, { ...folder, documents })
          }
          return { folders }
        })
      } catch (err) {
        toast({
          title: "删除失败",
          description: err instanceof Error ? err.message : "请稍后重试",
          variant: "destructive",
        })
      }
      return
    }

    const isMaterial = linkedMaterials.some((m) => m.id === id)
    if (isMaterial) {
      try {
        await deleteInvestmentNoteMaterial(id)
        setLinkedMaterials((prev) => prev.filter((m) => m.id !== id))
      } catch (err) {
        const message = err instanceof Error ? err.message : ""
        if (message.includes("只能删除")) {
          try {
            await linkInvestmentNoteMaterial(id, null)
            setLinkedMaterials((prev) => prev.filter((m) => m.id !== id))
            return
          } catch {
            // fall through to the original error
          }
        }
        toast({
          title: "删除失败",
          description: message || "请稍后重试",
          variant: "destructive",
        })
      }
      return
    }
    const next = legacyAttachments.filter((item) => item.id !== id)
    setDraftAttachments(next)
    if (selectedNote && !editing) {
      try {
        await updateInvestmentNote(selectedNote.id, { attachments: next })
        await reloadNotes()
      } catch (err) {
        setDraftAttachments(legacyAttachments)
        toast({
          title: "删除失败",
          description: err instanceof Error ? err.message : "请稍后重试",
          variant: "destructive",
        })
      }
    }
  }

  async function handleOpenAttachment(id: string) {
    const kbPath = parseRoadshowDdMaterialAttachmentId(id)
    if (kbPath) {
      const ext = materialExtension(kbPath)
      const url = KB_HTML_PREVIEW_EXTENSIONS.has(ext)
        ? buildDdMaterialsPreviewUrl(kbPath)
        : buildDdMaterialsFileUrl(kbPath)
      const opened = window.open(url, "_blank", "noopener,noreferrer")
      if (!opened) {
        toast({
          title: "打开失败",
          description: "浏览器拦截了新窗口，请允许弹窗后重试",
          variant: "destructive",
        })
      }
      return
    }
    try {
      await openInvestmentNoteMaterial(id)
    } catch (err) {
      toast({
        title: "打开失败",
        description: err instanceof Error ? err.message : "无法打开文件",
        variant: "destructive",
      })
    }
  }

  async function handleDownloadAttachmentsZip() {
    if (zippingAttachments || uploadingAttachments) return
    const ids = activeAttachments.filter((item) => item.openable).map((item) => item.id)
    if (ids.length === 0) {
      toast({ title: "无法打包", description: "当前没有可下载的附件" })
      return
    }
    setZippingAttachments(true)
    try {
      const title = displayNoteTitle(selectedNote?.title || "笔记")
      await downloadInvestmentNoteAttachmentsZip(ids, `${title}-附件`)
    } catch (err) {
      toast({
        title: "打包失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        variant: "destructive",
      })
    } finally {
      setZippingAttachments(false)
    }
  }

  function selectNote(note: InvestmentNote) {
    setSelectedId(note.id)
    setEditing(false)
    setDraftTitle(note.title)
    setDraftContent(note.content)
    setDraftAttachments(note.attachments)
  }

  async function handleWriteNote() {
    const note = await createInvestmentNote({
      title: "无标题",
      content: "",
      teamShared: true,
    })
    await reloadNotes()
    setSelectedId(note.id)
    setDraftTitle("无标题")
    setDraftContent("")
    setDraftAttachments([])
    setTeamSharedDraft(true)
    setEditing(true)
  }

  async function handleIntegrateNotes() {
    if (integrating || saving) return
    const q = keyword.trim()
    const liteSources = selectedMergeableNotes
    if (liteSources.length < 2) {
      toast({
        title: "无法整合",
        description: "请勾选至少 2 条笔记（空草稿和已整合笔记不会计入）",
        variant: "destructive",
      })
      return
    }

    setIntegrating(true)
    try {
      const sources = await Promise.all(
        liteSources.map(async (note) => {
          if (!note.contentPending) return note
          return (await getInvestmentNote(note.id)) ?? note
        }),
      )
      let analysis: Awaited<ReturnType<typeof summarizeInvestmentNotesForIntegration>> | null = null
      let analysisError = ""
      try {
        analysis = await summarizeInvestmentNotesForIntegration({
          keyword: q,
          notes: sources.map((note) => ({
            title: note.title,
            date: note.createdDate,
            creator: note.creator,
            roadshows: (note.roadshowAssociations ?? []).map((item) =>
              [item.ddDate, item.label || item.fundCompany || item.ddTarget].filter(Boolean).join(" "),
            ),
            text: investmentNotePlainText(note.content || note.preview || ""),
          })),
        })
      } catch (err) {
        analysisError = err instanceof Error ? err.message : "综述生成失败"
      }
      const draft = buildIntegratedInvestmentNoteDraft(sources, q, analysis, {
        analysisError,
        selected: true,
      })
      if (draft.content.length > MAX_INVESTMENT_NOTE_CONTENT_CHARS) {
        toast({
          title: "无法整合",
          description: `合并后内容过长，请控制在 ${MAX_INVESTMENT_NOTE_CONTENT_CHARS.toLocaleString("zh-CN")} 字符以内（含格式代码，当前 ${draft.content.length.toLocaleString("zh-CN")}）`,
          variant: "destructive",
        })
        return
      }

      const note = await createInvestmentNote({
        title: draft.title,
        content: draft.content,
        teamShared: notesScope === "team",
        associations: draft.associations,
        roadshowAssociations: draft.roadshowAssociations,
      })
      await setInvestmentNoteTags(note.id, ["整合"])
      await reloadNotes()
      setIntegrateSelectedIds(new Set())
      setSelectedId(note.id)
      setDraftTitle(note.title)
      setDraftContent(note.content)
      setDraftAttachments(note.attachments)
      setEditing(false)
      toast({
        title: analysis ? "已整合为新笔记" : "已整合，综述未生成",
        description: analysis
          ? `已将 ${sources.length} 条笔记合并为「${displayNoteTitle(note.title)}」，含时间线、近期变化和关注点。原文仍保留`
          : `时间线与原文已写入「${displayNoteTitle(note.title)}」。${analysisError}`,
        variant: analysis ? "default" : "destructive",
      })
    } catch (err) {
      toast({
        title: "整合失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        variant: "destructive",
      })
    } finally {
      setIntegrating(false)
    }
  }

  async function handleEdit() {
    if (!selectedNote) return
    let note = selectedNote
    if (note.contentPending) {
      note = (await getInvestmentNote(note.id)) ?? note
      if (note.contentPending) return
      setNotes((prev) => prev.map((n) => (n.id === note.id ? { ...n, ...note, contentPending: false } : n)))
    }
    setDraftTitle(note.title)
    setDraftContent(note.content)
    setDraftAttachments(note.attachments)
    setEditing(true)
  }

  async function handleAiProofread() {
    if (!selectedNote || proofreading || saving) return
    const rowIds = (selectedNote.roadshowAssociations ?? [])
      .map((item) => item.rowId?.trim())
      .filter(Boolean)
    if (rowIds.length === 0) {
      toast({
        title: "无法校对",
        description: "请先为该笔记关联路演",
        variant: "destructive",
      })
      return
    }

    const sourceContent = editing ? draftContent : selectedNote.content
    if (!sourceContent.trim()) {
      toast({
        title: "无法校对",
        description: "笔记内容为空",
        variant: "destructive",
      })
      return
    }

    setProofreading(true)
    try {
      const result = await proofreadInvestmentNoteWithRoadshow({
        content: sourceContent,
        rowIds,
      })
      const nextContent = compactRichNoteHtml(result.content)
      await updateInvestmentNote(selectedNote.id, { content: nextContent })
      setDraftContent(nextContent)
      await reloadNotes()

      const changeCount = result.changes.length
      toast({
        title: changeCount > 0 ? "AI 校对完成" : "AI 校对完成，未发现需修正项",
        description:
          changeCount > 0
            ? `已按关联路演修正 ${changeCount} 处基础信息${result.roadshowLabel ? `（${result.roadshowLabel}）` : ""}`
            : result.roadshowLabel
              ? `已对照路演：${result.roadshowLabel}`
              : undefined,
      })
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "请稍后重试"
      toast({
        title: "AI 校对失败",
        description: message,
        variant: "destructive",
      })
    } finally {
      setProofreading(false)
    }
  }

  async function handleSave() {
    if (!selectedNote || saving) return

    const content = compactRichNoteHtml(draftContent)
    if (content.length > MAX_INVESTMENT_NOTE_CONTENT_CHARS) {
      toast({
        title: "保存失败",
        description: `笔记内容过长，请控制在 ${MAX_INVESTMENT_NOTE_CONTENT_CHARS.toLocaleString("zh-CN")} 字符以内（含格式代码，当前 ${content.length.toLocaleString("zh-CN")}）`,
        variant: "destructive",
      })
      return
    }

    setSaving(true)
    try {
      if (content !== draftContent) {
        setDraftContent(content)
      }
      await updateInvestmentNote(selectedNote.id, {
        title: draftTitle.trim() || "无标题",
        content,
        attachments: draftAttachments,
      })
      setEditing(false)
      await reloadNotes()
      toast({ title: "保存成功" })
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "请稍后重试"
      toast({
        title: "保存失败",
        description: message,
        variant: "destructive",
      })
    } finally {
      setSaving(false)
    }
  }

  function handleDelete() {
    if (!selectedNote || isTrash) return
    void handleDeleteNote(selectedNote)
  }

  async function handleDeleteNote(note: InvestmentNote) {
    try {
      await deleteInvestmentNote(note.id)
      setEditing(false)
      if (selectedId === note.id) setSelectedId(null)
      await reloadNotes()
      toast({
        title: "已移入回收站",
        description: `「${displayNoteTitle(note.title)}」可在 ${INVESTMENT_NOTE_TRASH_RETENTION_DAYS} 天内恢复`,
        action: (
          <ToastAction
            altText="撤销"
            onClick={() => {
              void handleRestoreNote(note, { stayOnTab: true })
            }}
          >
            撤销
          </ToastAction>
        ),
      })
    } catch (e: unknown) {
      toast({
        title: "删除失败",
        description: e instanceof Error ? e.message : "请稍后重试",
        variant: "destructive",
      })
    }
  }

  async function handleRestoreNote(
    note: InvestmentNote,
    options?: { stayOnTab?: boolean },
  ) {
    try {
      const restored = await restoreInvestmentNote(note.id)
      toast({
        title: "已恢复",
        description: `「${displayNoteTitle(note.title)}」已从回收站恢复`,
      })
      setSelectedId(note.id)
      if (!options?.stayOnTab) {
        setActiveTab(restored?.teamShared === false ? "mine" : "team")
      }
      await reloadNotes()
    } catch (e: unknown) {
      toast({
        title: "恢复失败",
        description: e instanceof Error ? e.message : "请稍后重试",
        variant: "destructive",
      })
    }
  }

  async function handlePurgeNote(note: InvestmentNote) {
    try {
      await permanentlyDeleteInvestmentNote(note.id)
      setPurgeTarget(null)
      if (selectedId === note.id) setSelectedId(null)
      await reloadNotes()
      toast({ title: "已彻底删除", description: `「${displayNoteTitle(note.title)}」无法再恢复` })
    } catch (e: unknown) {
      toast({
        title: "彻底删除失败",
        description: e instanceof Error ? e.message : "请稍后重试",
        variant: "destructive",
      })
    }
  }

  async function handleEmptyTrash() {
    try {
      const deleted = await emptyInvestmentNoteTrash()
      setEmptyTrashOpen(false)
      setSelectedId(null)
      await reloadNotes()
      toast({
        title: "回收站已清空",
        description: deleted > 0 ? `已彻底删除 ${deleted} 条笔记` : "回收站是空的",
      })
    } catch (e: unknown) {
      toast({
        title: "清空失败",
        description: e instanceof Error ? e.message : "请稍后重试",
        variant: "destructive",
      })
    }
  }

  function openRenameDialog(note: InvestmentNote) {
    setRenameNote(note)
    setRenameTitleDraft(displayNoteTitle(note.title))
    setRenameOpen(true)
  }

  async function confirmRename() {
    if (!renameNote) return
    await updateInvestmentNote(renameNote.id, {
      title: renameTitleDraft.trim() || "无标题",
    })
    if (selectedId === renameNote.id) {
      setDraftTitle(renameTitleDraft.trim() || "无标题")
    }
    setRenameOpen(false)
    setRenameNote(null)
    await reloadNotes()
  }

  function openShareDialog() {
    if (!selectedNote) return
    setTeamSharedDraft(selectedNote.teamShared)
    setShareOpen(true)
  }

  async function confirmShare() {
    if (!selectedNote) return
    await setInvestmentNoteTeamShared(selectedNote.id, teamSharedDraft)
    setShareOpen(false)
    await reloadNotes()
  }

  function openTagsDialog() {
    if (!selectedNote) return
    setTagsDraft(selectedNote.tags.join("，"))
    setTagsOpen(true)
  }

  async function confirmTags() {
    if (!selectedNote) return
    const tags = tagsDraft
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean)
    await setInvestmentNoteTags(selectedNote.id, tags)
    setTagsOpen(false)
    await reloadNotes()
  }

  function openAssociationDialog() {
    if (!selectedNote) return
    setAssociationOpen(true)
  }

  function openRoadshowAssociationDialog() {
    if (!selectedNote) return
    setRoadshowAssociationOpen(true)
  }

  async function confirmAssociations(associations: InvestmentNote["associations"]) {
    if (!selectedNote) return
    await setInvestmentNoteAssociations(selectedNote.id, associations)
    setAssociationOpen(false)
    await reloadNotes()
  }

  async function confirmRoadshowAssociations(
    roadshowAssociations: InvestmentNote["roadshowAssociations"],
  ) {
    if (!selectedNote) return
    await setInvestmentNoteRoadshowAssociations(selectedNote.id, roadshowAssociations)
    setRoadshowAssociationOpen(false)
    await reloadNotes()
  }

  return (
    <div className="flex flex-col h-full min-h-0 min-w-0">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleUploadFiles(e.target.files)
          }
          e.target.value = ""
        }}
      />
      <div className="flex items-center gap-0 border-b px-6 flex-shrink-0">
        {([
          { key: "team" as const, label: "团队笔记" },
          { key: "mine" as const, label: "我的笔记" },
          { key: "uploads" as const, label: "上传资料" },
          { key: "trash" as const, label: "回收站" },
        ]).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => {
              setActiveTab(tab.key)
              setEditing(false)
              setIntegrateSelectedIds(new Set())
              if (tab.key !== "uploads") setSelectedId(null)
            }}
            className={[
              "px-5 py-2.5 text-sm font-medium transition-colors border-b-2 -mb-px",
              activeTab === tab.key
                ? "border-red-500 text-red-600 dark:text-red-400"
                : "border-transparent text-muted-foreground hover:text-foreground",
            ].join(" ")}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === "uploads" ? (
        <InvestmentNoteMaterialsView />
      ) : (
      <div className="flex flex-1 min-h-0">
        <aside className="flex w-[300px] shrink-0 flex-col border-r bg-white">
          <div className="border-b px-4 py-4">
            {isTrash ? (
              <button
                type="button"
                onClick={() => setEmptyTrashOpen(true)}
                disabled={notes.length === 0}
                className="w-full rounded border border-red-300 bg-white py-2 text-sm font-medium text-red-600 hover:bg-red-50 transition-colors disabled:cursor-not-allowed disabled:border-zinc-200 disabled:text-zinc-400 disabled:hover:bg-white"
              >
                清空回收站
              </button>
            ) : (
              <>
            <button
              type="button"
              onClick={handleWriteNote}
              className="w-full rounded bg-red-500 py-2 text-sm font-medium text-white hover:bg-red-600 transition-colors"
            >
              写笔记
            </button>
            <button
              type="button"
              onClick={() => void handleIntegrateNotes()}
              disabled={integrating || selectedMergeableNotes.length < 2}
              title={
                selectedMergeableNotes.length < 2
                  ? "勾选至少 2 条笔记后再整合"
                  : `将勾选的 ${selectedMergeableNotes.length} 条笔记整理成综述、时间线和关注点`
              }
              className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded border border-red-300 bg-white py-2 text-sm font-medium text-red-600 hover:bg-red-50 transition-colors disabled:cursor-not-allowed disabled:border-zinc-200 disabled:text-zinc-400 disabled:hover:bg-white"
            >
              {integrating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Combine className="h-3.5 w-3.5" />
              )}
              {integrating
                ? "整合中..."
                : selectedMergeableNotes.length >= 2
                  ? `整合已选 ${selectedMergeableNotes.length} 条笔记`
                  : "整合笔记"}
            </button>
            {mergeableNotes.length > 0 ? (
              <div className="mt-2 flex items-center justify-between gap-2 text-xs text-zinc-500">
                <span>已选 {selectedMergeableNotes.length} / {mergeableNotes.length}</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={selectAllMergeableNotes}
                    disabled={selectedMergeableNotes.length === mergeableNotes.length}
                    className="text-red-600 hover:text-red-700 disabled:cursor-not-allowed disabled:text-zinc-400"
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    onClick={clearIntegrateSelection}
                    disabled={selectedMergeableNotes.length === 0}
                    className="hover:text-zinc-700 disabled:cursor-not-allowed disabled:text-zinc-400"
                  >
                    清空
                  </button>
                </div>
              </div>
            ) : null}
              </>
            )}
          </div>
          <div className="border-b px-4 py-3">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder={isTrash ? "搜索回收站" : "搜索管理人 / 路演 / 产品"}
                className="h-9 w-full rounded border border-zinc-200 bg-white pl-9 pr-3 text-sm placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>
          </div>
          <div ref={notesListRef} className="flex-1 overflow-auto">
            {loading && filteredNotes.length === 0 ? (
              <div className="px-4 py-10 text-center text-sm text-zinc-400">加载中...</div>
            ) : filteredNotes.length === 0 ? (
              <div className="px-4 py-10 text-center text-sm text-zinc-400">
                {isTrash ? "回收站是空的" : "暂无笔记"}
              </div>
            ) : (
              filteredNotes.map((note) => {
                const active = note.id === selectedId
                const canPick = !isTrash && canIntegrateInvestmentNote(note)
                const picked = canPick && integrateSelectedIds.has(note.id)
                return (
                  <ContextMenu key={note.id}>
                    <ContextMenuTrigger asChild>
                      <div
                        data-note-id={note.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => selectNote(note)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault()
                            selectNote(note)
                          }
                        }}
                        className={[
                          "group relative w-full border-b border-zinc-100 px-4 py-3 text-left transition-colors cursor-pointer",
                          active ? "bg-sky-50/80" : "hover:bg-zinc-50",
                        ].join(" ")}
                      >
                        {isTrash ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              void handleRestoreNote(note)
                            }}
                            className="absolute right-3 top-3 hidden rounded p-0.5 text-sky-500 hover:text-sky-700 group-hover:block"
                            aria-label="恢复"
                          >
                            <Undo2 className="h-3.5 w-3.5" />
                          </button>
                        ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleDeleteNote(note)
                          }}
                          className="absolute right-3 top-3 hidden rounded p-0.5 text-red-400 hover:text-red-600 group-hover:block"
                          aria-label="删除"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                        )}
                        <div className="flex items-start justify-between gap-2 pr-6">
                          {!isTrash ? (
                            <div
                              className="pt-0.5"
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => e.stopPropagation()}
                            >
                              <Checkbox
                                checked={picked}
                                disabled={!canPick}
                                aria-label={`选择整合 ${displayNoteTitle(note.title)}`}
                                onCheckedChange={(value) => {
                                  if (!canPick) return
                                  toggleIntegrateNote(note.id, value === true)
                                }}
                              />
                            </div>
                          ) : null}
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-medium truncate text-zinc-800">
                              {displayNoteTitle(note.title)}
                            </div>
                            <div className="mt-1 flex items-center gap-1.5 text-xs text-zinc-400">
                              {isTrash ? (
                                <span>
                                  {`${formatDeletedAt(note.deletedAt) || note.createdDate} · ${investmentNoteTrashDaysLeft(note.deletedAt)} 天后清除`}
                                </span>
                              ) : (
                                <NoteListDate note={note} />
                              )}
                            </div>
                          </div>
                          <span className="shrink-0 text-xs text-zinc-400 pt-0.5">
                            {isTrash
                              ? note.deletedBy || note.creator
                              : notesScope === "mine" || !isDraftNote(note)
                                ? note.creator
                                : "笔记"}
                          </span>
                        </div>
                        {note.preview ? (
                          <div className="mt-2 line-clamp-2 text-xs leading-5 text-zinc-500">{note.preview}</div>
                        ) : null}
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="w-28 min-w-28">
                      {isTrash ? (
                        <>
                          <ContextMenuItem onClick={() => void handleRestoreNote(note)}>恢复</ContextMenuItem>
                          <ContextMenuItem variant="destructive" onClick={() => setPurgeTarget(note)}>
                            彻底删除
                          </ContextMenuItem>
                        </>
                      ) : (
                        <>
                      <ContextMenuItem onClick={() => openRenameDialog(note)}>重命名</ContextMenuItem>
                      <ContextMenuItem variant="destructive" onClick={() => handleDeleteNote(note)}>
                        删除
                      </ContextMenuItem>
                        </>
                      )}
                    </ContextMenuContent>
                  </ContextMenu>
                )
              })
            )}
            {filteredNotes.length > 0 && (
              <div className="px-4 py-4 text-center text-xs text-zinc-400">没有更多了</div>
            )}
          </div>
        </aside>

        <section className="flex min-w-0 flex-1 flex-col bg-white">
          {selectedNote ? (
            <>
              <div className="flex items-center justify-between gap-3 border-b px-5 py-3">
                <div className="min-w-0 flex-1">
                  {editing ? (
                    <input
                      type="text"
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      placeholder="无标题"
                      className="h-10 w-full border-0 bg-transparent px-0 text-base text-zinc-800 placeholder:text-zinc-400 focus:outline-none"
                    />
                  ) : selectedNote.contentVariant === "plain" ? (
                    <h2 className="truncate text-xl font-semibold text-zinc-800">
                      {displayNoteTitle(selectedNote.title)}
                    </h2>
                  ) : (
                    <h2 className="truncate text-sm font-medium text-zinc-800">
                      {displayNoteTitle(selectedNote.title)}
                    </h2>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {isTrash ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleRestoreNote(selectedNote)}
                        className="inline-flex items-center gap-1 rounded border border-sky-300 bg-sky-50 px-3 py-1.5 text-sm text-sky-700 hover:bg-sky-100 transition-colors"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        恢复
                      </button>
                      <button
                        type="button"
                        onClick={() => setPurgeTarget(selectedNote)}
                        className="inline-flex items-center gap-1 rounded border border-red-300 px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        彻底删除
                      </button>
                    </>
                  ) : (
                    <>
                  {editing ? (
                    <button
                      type="button"
                      onClick={handleSave}
                      disabled={saving || proofreading}
                      className="inline-flex items-center rounded bg-red-500 px-4 py-1.5 text-sm text-white hover:bg-red-600 transition-colors disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {saving ? "保存中..." : "保存"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleEdit}
                      disabled={proofreading}
                      className="inline-flex items-center gap-1 rounded border border-red-400 px-3 py-1.5 text-sm text-red-500 hover:bg-red-50 transition-colors disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      编辑
                    </button>
                  )}

                  {(() => {
                    const hasRoadshow = (selectedNote.roadshowAssociations?.length ?? 0) > 0
                    return (
                      <button
                        type="button"
                        onClick={() => void handleAiProofread()}
                        disabled={!hasRoadshow || proofreading || saving}
                        title={hasRoadshow ? "按关联路演校对报告基础信息" : "请先关联路演"}
                        className={[
                          "inline-flex items-center gap-1 rounded border px-3 py-1.5 text-sm transition-colors",
                          hasRoadshow
                            ? "border-violet-300 text-violet-600 hover:bg-violet-50"
                            : "border-zinc-200 text-zinc-400 cursor-not-allowed",
                          proofreading ? "opacity-70" : "",
                        ].join(" ")}
                      >
                        {proofreading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                        {proofreading ? "校对中..." : "AI 校对"}
                      </button>
                    )
                  })()}

                  <NoteAttachmentPopover
                    attachments={activeAttachments}
                    onTriggerUpload={triggerUpload}
                    onDropFiles={(files) => void handleUploadFiles(files)}
                    uploading={uploadingAttachments}
                    zipping={zippingAttachments}
                    onRemove={(id) => void handleRemoveAttachment(id)}
                    onOpen={(id) => void handleOpenAttachment(id)}
                    onDownloadZip={() => void handleDownloadAttachmentsZip()}
                  />

                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        className="inline-flex h-8 w-8 items-center justify-center rounded border border-sky-200 bg-sky-50 text-sky-600 hover:bg-sky-100 transition-colors"
                      >
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                      <DropdownMenuItem onClick={openShareDialog}>
                        <Share2 className="h-4 w-4" />
                        团队共享
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={openTagsDialog}>
                        <Tag className="h-4 w-4" />
                        编辑标签
                      </DropdownMenuItem>
                      <DropdownMenuItem variant="destructive" onClick={handleDelete}>
                        <Trash2 className="h-4 w-4" />
                        移入回收站
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <div className="px-2 py-2 text-xs leading-5 text-zinc-400">
                        <div>创建人：{selectedNote.creator}</div>
                        <div>最近修改：{selectedNote.lastModifiedBy}</div>
                        <div>修改日期：{selectedNote.modifiedDate}</div>
                      </div>
                    </DropdownMenuContent>
                  </DropdownMenu>
                    </>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-auto" key={selectedNote.id}>
                {editing && !isTrash ? (
                  <NoteRichTextEditor
                    value={draftContent}
                    onChange={setDraftContent}
                    onUploadAttachment={triggerUpload}
                  />
                ) : (
                  <NoteContentBody
                    note={selectedNote}
                    onManageAssociations={openAssociationDialog}
                    onManageRoadshowAssociations={openRoadshowAssociationDialog}
                    readOnly={isTrash}
                  />
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-zinc-400">
              {isTrash ? "请选择要恢复的笔记" : "请选择笔记或点击写笔记"}
            </div>
          )}
        </section>
      </div>
      )}

      <AlertDialog open={Boolean(purgeTarget)} onOpenChange={(open) => { if (!open) setPurgeTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>彻底删除笔记？</AlertDialogTitle>
            <AlertDialogDescription>
              「{displayNoteTitle(purgeTarget?.title || "")}」将从回收站永久删除，无法再恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              onClick={() => {
                if (purgeTarget) void handlePurgeNote(purgeTarget)
              }}
            >
              彻底删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={emptyTrashOpen} onOpenChange={setEmptyTrashOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>清空回收站？</AlertDialogTitle>
            <AlertDialogDescription>
              将彻底删除回收站中的 {notes.length} 条笔记，无法再恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700"
              onClick={() => void handleEmptyTrash()}
            >
              清空回收站
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={shareOpen} onOpenChange={setShareOpen}>
        <DialogContent className="max-w-md gap-0 p-0" showCloseButton>
          <DialogHeader className="border-b px-6 py-4 text-left">
            <DialogTitle className="text-base font-semibold">团队共享</DialogTitle>
          </DialogHeader>
          <div className="px-6 py-5 space-y-4">
            <div className="flex items-center gap-2">
              <span className="h-4 w-1 rounded-full bg-red-500" />
              <span className="text-sm font-medium text-zinc-800">{selectedNote?.title}</span>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-sm text-zinc-600">团队共享：</span>
              <Switch checked={teamSharedDraft} onCheckedChange={setTeamSharedDraft} />
              <span className="text-sm text-zinc-500">{teamSharedDraft ? "共享" : "不共享"}</span>
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t px-6 py-4">
            <button
              type="button"
              onClick={() => setShareOpen(false)}
              className="rounded border border-zinc-200 bg-white px-5 py-2 text-sm text-zinc-700 hover:bg-zinc-50"
            >
              取消
            </button>
            <button
              type="button"
              onClick={confirmShare}
              className="rounded bg-red-500 px-5 py-2 text-sm text-white hover:bg-red-600"
            >
              确定
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={tagsOpen} onOpenChange={setTagsOpen}>
        <DialogContent className="max-w-md gap-0 p-0" showCloseButton>
          <DialogHeader className="border-b px-6 py-4 text-left">
            <DialogTitle className="text-base font-semibold">编辑标签</DialogTitle>
          </DialogHeader>
          <div className="px-6 py-5">
            <input
              type="text"
              value={tagsDraft}
              onChange={(e) => setTagsDraft(e.target.value)}
              placeholder="多个标签用逗号分隔"
              className="h-9 w-full rounded border border-zinc-200 px-3 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </div>
          <div className="flex justify-end gap-2 border-t px-6 py-4">
            <button
              type="button"
              onClick={() => setTagsOpen(false)}
              className="rounded border border-zinc-200 bg-white px-5 py-2 text-sm text-zinc-700 hover:bg-zinc-50"
            >
              取消
            </button>
            <button
              type="button"
              onClick={confirmTags}
              className="rounded bg-red-500 px-5 py-2 text-sm text-white hover:bg-red-600"
            >
              确定
            </button>
          </div>
        </DialogContent>
      </Dialog>

      <InvestmentNoteAssociationDialog
        open={associationOpen}
        onOpenChange={setAssociationOpen}
        initialAssociations={selectedNote?.associations ?? []}
        onConfirm={confirmAssociations}
        noteId={selectedNote?.id}
      />

      <InvestmentNoteRoadshowAssociationDialog
        open={roadshowAssociationOpen}
        onOpenChange={setRoadshowAssociationOpen}
        initialAssociations={selectedNote?.roadshowAssociations ?? []}
        onConfirm={confirmRoadshowAssociations}
      />

      <Dialog
        open={renameOpen}
        onOpenChange={(open) => {
          setRenameOpen(open)
          if (!open) setRenameNote(null)
        }}
      >
        <DialogContent className="max-w-md gap-0 p-0" showCloseButton>
          <DialogHeader className="border-b px-6 py-4 text-left">
            <DialogTitle className="text-base font-semibold">重命名</DialogTitle>
          </DialogHeader>
          <div className="px-6 py-5">
            <input
              type="text"
              value={renameTitleDraft}
              onChange={(e) => setRenameTitleDraft(e.target.value)}
              placeholder="请输入笔记名称"
              className="h-9 w-full rounded border border-zinc-200 px-3 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
            />
          </div>
          <div className="flex justify-end gap-2 border-t px-6 py-4">
            <button
              type="button"
              onClick={() => setRenameOpen(false)}
              className="rounded border border-zinc-200 bg-white px-5 py-2 text-sm text-zinc-700 hover:bg-zinc-50"
            >
              取消
            </button>
            <button
              type="button"
              onClick={confirmRename}
              className="rounded bg-red-500 px-5 py-2 text-sm text-white hover:bg-red-600"
            >
              确定
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
