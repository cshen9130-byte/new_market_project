"use client"

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ChevronDown, ChevronRight, Inbox, Search, X } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { NavPresenceBadge } from "@/components/ma/nav-presence-badge"
import { Checkbox } from "@/components/ma/ui/checkbox"
import {
  ASSOCIATION_CATEGORIES,
  type AssociationCategory,
  type InvestmentNoteAssociation,
  type InvestmentNoteExtractedProduct,
  associationDisplayLabel,
  associationKey,
  listInvestmentNoteExtractedProducts,
} from "@/lib/ma/investment-notes"

type FundRow = {
  beian_hao: string
  product_name: string
}

type ShareClassRow = {
  beian_hao: string
  product_name: string
  /** True when this entry was synthesized from the parent beian code — not yet a real DB row. */
  synthetic: boolean
}

const EXTRACTED_SOURCE = "资料提取" as const
type ListSource = AssociationCategory | typeof EXTRACTED_SOURCE

const CONFIDENCE_LABEL: Record<NonNullable<InvestmentNoteExtractedProduct["confidence"]>, string> = {
  applied: "已写入要素",
  matched: "已匹配产品",
  extracted: "文件提取",
}

export function InvestmentNoteAssociationDialog({
  open,
  onOpenChange,
  initialAssociations,
  onConfirm,
  noteId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialAssociations: InvestmentNoteAssociation[]
  onConfirm: (associations: InvestmentNoteAssociation[]) => void
  noteId?: string | null
}) {
  const [category, setCategory] = useState<ListSource>("私募基金")
  const [keyword, setKeyword] = useState("")
  const [searchKeyword, setSearchKeyword] = useState("")
  const [selected, setSelected] = useState<InvestmentNoteAssociation[]>([])
  const [fundRows, setFundRows] = useState<FundRow[]>([])
  const [loading, setLoading] = useState(false)
  /** A/B/C share-class children keyed by parent beian_hao */
  const [shareClassMap, setShareClassMap] = useState<Record<string, ShareClassRow[]>>({})
  /** Which parent rows are expanded to show A/B/C children */
  const [expandedParents, setExpandedParents] = useState<Set<string>>(new Set())
  const [extractedProducts, setExtractedProducts] = useState<InvestmentNoteExtractedProduct[]>([])
  const [extractedPending, setExtractedPending] = useState(0)
  const [extractedLoading, setExtractedLoading] = useState(false)
  const [navPresence, setNavPresence] = useState<Record<string, boolean> | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const searchSeqRef = useRef(0)

  /**
   * Keep a ref that always holds the latest initialAssociations without adding it
   * as a dep on the open-effect. This prevents the effect from re-running (and
   * wiping the search keyword) whenever the parent re-renders with a fresh array
   * reference while the dialog is already open.
   */
  const initialAssociationsRef = useRef(initialAssociations)
  useEffect(() => { initialAssociationsRef.current = initialAssociations })

  // Reset dialog state when it opens or closes so leftover keywords cannot retrigger search.
  useEffect(() => {
    abortRef.current?.abort()
    setKeyword("")
    setSearchKeyword("")
    if (!open) return
    setCategory("私募基金")
    setSelected(initialAssociationsRef.current.map((item) => ({ ...item })))
    setShareClassMap({})
    setExpandedParents(new Set())
    setExtractedProducts([])
    setExtractedPending(0)
    setNavPresence(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const extractedPendingRef = useRef(0)
  extractedPendingRef.current = extractedPending

  useEffect(() => {
    if (!open) return
    const id = (noteId || "").trim()
    if (!id) {
      setExtractedLoading(false)
      return
    }
    let cancelled = false

    async function loadExtracted(initial: boolean) {
      if (initial) setExtractedLoading(true)
      try {
        const result = await listInvestmentNoteExtractedProducts(id)
        if (cancelled) return
        setExtractedProducts(result.products)
        setExtractedPending(result.pendingCount)
        // Keep category on 私募基金 by default; user opens 资料提取 via the button.
      } catch {
        if (cancelled) return
        if (initial) {
          setExtractedProducts([])
          setExtractedPending(0)
        }
      } finally {
        if (!cancelled && initial) setExtractedLoading(false)
      }
    }

    void loadExtracted(true)
    const timer = window.setInterval(() => {
      if (cancelled || extractedPendingRef.current <= 0) return
      void loadExtracted(false)
    }, 3000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [open, noteId])

  const loadFunds = useCallback(
    async (q: string) => {
      if (category !== "私募基金") {
        setFundRows([])
        setShareClassMap({})
        setExpandedParents(new Set())
        return
      }

      // Cancel any in-flight request
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const seq = ++searchSeqRef.current

      setLoading(true)
      try {
        const keyword = q.trim()
        // Keyword search uses the same fast picker as the header search box.
        // Empty keyword still browses the AMAC list so the dialog has a default page.
        if (keyword) {
          const res = await fetch(
            `/ma/api/private-funds/association-search?q=${encodeURIComponent(keyword)}&limit=40`,
            { signal: controller.signal },
          )
          if (controller.signal.aborted || seq !== searchSeqRef.current) return
          if (!res.ok) {
            setFundRows([])
            setShareClassMap({})
            return
          }
          const payload = (await res.json()) as {
            products?: Array<{
              beian_hao?: string
              product_name?: string
              has_nav?: boolean | null
            }>
          }
          if (controller.signal.aborted || seq !== searchSeqRef.current) return

          const rows: FundRow[] = []
          const seen = new Set<string>()
          const navPatch: Record<string, boolean> = {}
          for (const row of payload.products ?? []) {
            const beian = (row.beian_hao || "").trim()
            const name = (row.product_name || "").trim()
            if (!beian || !name) continue
            const key = beian.toUpperCase()
            if (seen.has(key)) continue
            seen.add(key)
            rows.push({ beian_hao: beian, product_name: name })
            if (row.has_nav === true || row.has_nav === false) navPatch[key] = row.has_nav
          }
          setFundRows(rows)
          setShareClassMap({})
          setExpandedParents(new Set())
          if (Object.keys(navPatch).length > 0) {
            setNavPresence((prev) => ({ ...(prev ?? {}), ...navPatch }))
          }
          // Show hits immediately; fill A/B/C expanders afterwards so typing stays fast.
          if (!controller.signal.aborted && seq === searchSeqRef.current) setLoading(false)
          if (rows.length > 0) {
            const parents = rows.map((r) => r.beian_hao).join(",")
            const scRes = await fetch(
              `/ma/api/private-funds/share-classes?parents=${encodeURIComponent(parents)}`,
              { signal: controller.signal },
            )
            if (!controller.signal.aborted && seq === searchSeqRef.current && scRes.ok) {
              const scPayload = (await scRes.json()) as {
                data?: Record<string, ShareClassRow[]>
              }
              setShareClassMap(scPayload.data ?? {})
            }
          }
          return
        }

        const res = await fetch(
          `/ma/api/private-funds/list?page=1&pageSize=50&keyword=`,
          { signal: controller.signal },
        )

        if (controller.signal.aborted || seq !== searchSeqRef.current) return

        if (!res.ok) {
          setFundRows([])
          setShareClassMap({})
          return
        }

        const payload = (await res.json()) as { data?: FundRow[] }
        if (controller.signal.aborted || seq !== searchSeqRef.current) return

        const rows: FundRow[] = Array.isArray(payload.data) ? [...payload.data] : []
        setFundRows(rows)
        setExpandedParents(new Set())

        // Fetch A/B/C share-class children (from BFL / team-data-products / email)
        if (rows.length > 0) {
          const parents = rows.map((r) => r.beian_hao).join(",")
          const scRes = await fetch(
            `/ma/api/private-funds/share-classes?parents=${encodeURIComponent(parents)}`,
            { signal: controller.signal },
          )
          if (!controller.signal.aborted && seq === searchSeqRef.current && scRes.ok) {
            const scPayload = (await scRes.json()) as {
              data?: Record<string, ShareClassRow[]>
            }
            setShareClassMap(scPayload.data ?? {})
          }
        } else {
          setShareClassMap({})
        }
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") return
        if (seq !== searchSeqRef.current) return
        setFundRows([])
        setShareClassMap({})
      } finally {
        if (!controller.signal.aborted && seq === searchSeqRef.current) setLoading(false)
      }
    },
    [category],
  )

  // Search as the user types, matching the header search debounce.
  useEffect(() => {
    if (!open) return
    const next = keyword.trim()
    if (category === EXTRACTED_SOURCE) {
      setSearchKeyword(next)
      return
    }
    const timer = window.setTimeout(() => {
      setSearchKeyword(next)
    }, 220)
    return () => window.clearTimeout(timer)
  }, [open, keyword, category])

  useEffect(() => {
    if (!open) return
    loadFunds(searchKeyword)
  }, [open, category, searchKeyword, loadFunds])

  const navLookupKey = useMemo(() => {
    const codes = new Set<string>()
    for (const row of fundRows) {
      const code = row.beian_hao.trim()
      if (code) codes.add(code)
    }
    for (const children of Object.values(shareClassMap)) {
      for (const child of children) {
        const code = child.beian_hao.trim()
        if (code) codes.add(code)
      }
    }
    for (const item of extractedProducts) {
      const code = (item.recordNo || "").trim()
      if (code) codes.add(code)
    }
    for (const item of selected) {
      const code = (item.recordNo || "").trim()
      if (code) codes.add(code)
    }
    return [...codes].sort().join(",")
  }, [fundRows, shareClassMap, extractedProducts, selected])

  useEffect(() => {
    if (!open || !navLookupKey) {
      return
    }
    const controller = new AbortController()
    fetch(`/ma/api/private-funds/nav-presence?codes=${encodeURIComponent(navLookupKey)}`, {
      signal: controller.signal,
    })
      .then((res) => res.json())
      .then((json: { has_nav?: Record<string, boolean> | null }) => {
        if (controller.signal.aborted) return
        if (!json.has_nav) return
        setNavPresence((prev) => ({ ...(prev ?? {}), ...json.has_nav }))
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return
      })
    return () => controller.abort()
  }, [open, navLookupKey])

  function navFlag(code: string | null | undefined): boolean | undefined {
    const key = (code || "").trim().toUpperCase()
    if (!key || !navPresence || !(key in navPresence)) return undefined
    return navPresence[key]
  }

  const selectedKeys = useMemo(() => new Set(selected.map(associationKey)), [selected])

  const filteredExtracted = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    if (!q) return extractedProducts
    return extractedProducts.filter((item) =>
      [item.name, item.recordNo, item.sourceFile]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q),
    )
  }, [extractedProducts, keyword])

  function associationFromExtracted(item: InvestmentNoteExtractedProduct): InvestmentNoteAssociation {
    return {
      category: "私募基金",
      name: item.name.trim() || item.recordNo,
      recordNo: (item.recordNo || "").trim(),
    }
  }

  /** All visible rows (parents + any expanded children, or 资料提取 results) */
  const allVisibleItems = useMemo<InvestmentNoteAssociation[]>(() => {
    if (category === EXTRACTED_SOURCE) {
      return filteredExtracted.map((item) => ({
        category: "私募基金",
        name: item.name.trim() || item.recordNo,
        recordNo: (item.recordNo || "").trim(),
      }))
    }
    const items: InvestmentNoteAssociation[] = []
    for (const row of fundRows) {
      items.push({ category, name: row.product_name, recordNo: row.beian_hao })
      if (expandedParents.has(row.beian_hao)) {
        for (const child of shareClassMap[row.beian_hao] ?? []) {
          items.push({ category, name: child.product_name, recordNo: child.beian_hao })
        }
      }
    }
    return items
  }, [category, filteredExtracted, fundRows, shareClassMap, expandedParents])

  const allVisibleSelected = useMemo(
    () => allVisibleItems.length > 0 && allVisibleItems.every((item) => selectedKeys.has(associationKey(item))),
    [allVisibleItems, selectedKeys],
  )

  function toggleItem(item: InvestmentNoteAssociation, checked: boolean) {
    const key = associationKey(item)
    setSelected((prev) => {
      if (checked) {
        if (prev.some((entry) => associationKey(entry) === key)) return prev
        return [...prev, item]
      }
      return prev.filter((entry) => associationKey(entry) !== key)
    })
  }

  function toggleRow(row: FundRow, checked: boolean) {
    toggleItem(
      {
        category: category === EXTRACTED_SOURCE ? "私募基金" : category,
        name: row.product_name,
        recordNo: row.beian_hao,
      },
      checked,
    )
  }

  function toggleAllVisible(checked: boolean) {
    if (!checked) {
      const visibleKeys = new Set(allVisibleItems.map(associationKey))
      setSelected((prev) => prev.filter((entry) => !visibleKeys.has(associationKey(entry))))
      return
    }
    setSelected((prev) => {
      const next = [...prev]
      for (const item of allVisibleItems) {
        const key = associationKey(item)
        if (!next.some((entry) => associationKey(entry) === key)) next.push(item)
      }
      return next
    })
  }

  function removeSelected(item: InvestmentNoteAssociation) {
    const key = associationKey(item)
    setSelected((prev) => prev.filter((entry) => associationKey(entry) !== key))
  }

  function toggleExpand(beianHao: string) {
    setExpandedParents((prev) => {
      const next = new Set(prev)
      if (next.has(beianHao)) next.delete(beianHao)
      else next.add(beianHao)
      return next
    })
  }

  function handleSearchSubmit() {
    setSearchKeyword(keyword.trim())
  }

  function handleConfirm() {
    onConfirm(selected)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] w-[860px] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[860px]" showCloseButton>
        <DialogHeader className="border-b px-6 py-4 text-left">
          <DialogTitle className="text-base font-semibold">关联管理</DialogTitle>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-[1fr_280px]">
          <div className="flex min-h-0 flex-col border-r">
            <div className="flex items-center gap-3 border-b px-4 py-3">
              <div className="relative w-40 shrink-0">
                <select
                  value={category === EXTRACTED_SOURCE ? "" : category}
                  onChange={(e) => setCategory(e.target.value as AssociationCategory)}
                  className="h-9 w-full appearance-none rounded border border-zinc-200 bg-white pl-3 pr-8 text-sm text-zinc-700 focus:border-red-400 focus:outline-none focus:ring-1 focus:ring-red-200"
                >
                  {category === EXTRACTED_SOURCE ? (
                    <option value="" disabled hidden>
                      资料提取
                    </option>
                  ) : null}
                  {ASSOCIATION_CATEGORIES.map((item) => (
                    <option key={item} value={item}>{item}</option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
              </div>
              <button
                type="button"
                onClick={() => setCategory(EXTRACTED_SOURCE)}
                disabled={!noteId}
                title={
                  !noteId
                    ? "请先打开具体笔记"
                    : extractedPending > 0 && extractedProducts.length === 0
                      ? `资料提取中（${extractedPending}）`
                      : extractedProducts.length > 0
                        ? `查看资料提取结果（${extractedProducts.length}）`
                        : "查看资料提取结果"
                }
                className={`h-9 shrink-0 rounded border px-3 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  category === EXTRACTED_SOURCE
                    ? "border-amber-400 bg-amber-50 text-amber-900"
                    : "border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50"
                }`}
              >
                资料提取
                {extractedLoading ? (
                  <span className="ml-1 text-zinc-400">…</span>
                ) : extractedProducts.length > 0 ? (
                  <span className="ml-1 tabular-nums text-amber-700">({extractedProducts.length})</span>
                ) : extractedPending > 0 ? (
                  <span className="ml-1 tabular-nums text-zinc-400">({extractedPending})</span>
                ) : null}
              </button>
              <div className="relative min-w-0 flex-1">
                <input
                  type="text"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSearchSubmit()
                  }}
                  placeholder="请输入名称搜索"
                  className="h-9 w-full rounded border border-zinc-200 bg-white pl-3 pr-9 text-sm placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-ring"
                />
                <button
                  type="button"
                  onClick={handleSearchSubmit}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600"
                  aria-label="搜索"
                >
                  <Search className="h-4 w-4" />
                </button>
              </div>
            </div>

            {category === EXTRACTED_SOURCE && extractedPending > 0 && extractedProducts.length > 0 ? (
              <div className="border-b bg-amber-50 px-4 py-1.5 text-xs text-amber-800">
                另有 {extractedPending} 个文件仍在提取
              </div>
            ) : null}

            {/* Keep rows visible while loading (no flash); only show spinner when truly empty */}
            <div className={`min-h-0 flex-1 overflow-auto transition-opacity duration-150 ${loading && fundRows.length > 0 ? "opacity-50 pointer-events-none" : ""}`}>
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-zinc-50">
                  <tr className="border-b border-zinc-200 text-xs text-zinc-500">
                    <th className="w-10 px-3 py-2">
                      <Checkbox
                        checked={allVisibleSelected}
                        onCheckedChange={(checked) => toggleAllVisible(checked === true)}
                        disabled={
                          allVisibleItems.length === 0
                          || (category !== "私募基金" && category !== EXTRACTED_SOURCE)
                        }
                      />
                    </th>
                    <th className="px-3 py-2 text-left font-medium">产品名称</th>
                    <th className="px-3 py-2 text-left font-medium">备案号</th>
                  </tr>
                </thead>
                <tbody>
                  {category === EXTRACTED_SOURCE ? (
                    extractedLoading ? (
                      <tr>
                        <td colSpan={3} className="h-56 text-center text-sm text-zinc-400">正在读取资料提取结果...</td>
                      </tr>
                    ) : filteredExtracted.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="h-56">
                          <div className="flex flex-col items-center justify-center text-zinc-400 gap-2 px-6 text-center">
                            <Inbox className="h-10 w-10 text-zinc-300" strokeWidth={1} />
                            <span className="text-sm">
                              {extractedPending > 0
                                ? `资料仍在提取中（${extractedPending}）`
                                : extractedProducts.length > 0
                                  ? "没有匹配的提取产品"
                                  : "未从资料中识别到产品"}
                            </span>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      filteredExtracted.map((row, index) => {
                        const item = associationFromExtracted(row)
                        const checked = selectedKeys.has(associationKey(item))
                        const recordNo = item.recordNo
                        const confidence = row.confidence && CONFIDENCE_LABEL[row.confidence]
                        const hasNav = navFlag(recordNo)
                        return (
                          <tr
                            key={`${associationKey(item)}-${row.sourceFile || index}`}
                            className="border-b border-zinc-100 bg-amber-50/40 hover:bg-amber-50/80"
                          >
                            <td className="px-3 py-2.5">
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(value) => toggleItem(item, value === true)}
                              />
                            </td>
                            <td className="px-3 py-2.5 text-zinc-700">
                              <div className="min-w-0">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  {recordNo ? (
                                    <a
                                      href={`/ma/dashboard/private-funds/${encodeURIComponent(recordNo)}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className={`truncate hover:underline ${hasNav === false ? "text-zinc-400" : "text-sky-600"}`}
                                      title={item.name}
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      {associationDisplayLabel(item)}
                                    </a>
                                  ) : (
                                    <span className="truncate" title={item.name}>{associationDisplayLabel(item)}</span>
                                  )}
                                  {hasNav === true || hasNav === false ? <NavPresenceBadge hasNav={hasNav} /> : null}
                                </div>
                                <div className="mt-0.5 text-[11px] text-zinc-400">
                                  {confidence || "文件提取"}
                                  {row.sourceFile ? ` · ${row.sourceFile}` : ""}
                                </div>
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-zinc-500 tabular-nums">{recordNo || "—"}</td>
                          </tr>
                        )
                      })
                    )
                  ) : category !== "私募基金" ? (
                    <tr>
                      <td colSpan={3} className="h-56">
                        <div className="flex flex-col items-center justify-center text-zinc-400 gap-2">
                          <Inbox className="h-10 w-10 text-zinc-300" strokeWidth={1} />
                          <span className="text-sm">暂无数据</span>
                        </div>
                      </td>
                    </tr>
                  ) : loading && fundRows.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="h-56 text-center text-sm text-zinc-400">加载中...</td>
                    </tr>
                  ) : fundRows.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="h-56">
                        <div className="flex flex-col items-center justify-center text-zinc-400 gap-2">
                          <Inbox className="h-10 w-10 text-zinc-300" strokeWidth={1} />
                          <span className="text-sm">暂无数据</span>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    fundRows.map((row) => {
                      const item: InvestmentNoteAssociation = { category, name: row.product_name, recordNo: row.beian_hao }
                      const checked = selectedKeys.has(associationKey(item))
                      const children = shareClassMap[row.beian_hao] ?? []
                      const hasChildren = children.length > 0
                      const isExpanded = expandedParents.has(row.beian_hao)
                      const hasNav = navFlag(row.beian_hao)

                      return (
                        <Fragment key={row.beian_hao}>
                          <tr className="border-b border-zinc-100 hover:bg-zinc-50/80">
                            <td className="px-3 py-2.5">
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(value) => toggleRow(row, value === true)}
                              />
                            </td>
                            <td className="px-3 py-2.5 text-zinc-700">
                              <div className="flex items-center gap-1">
                                {hasChildren ? (
                                  <button
                                    type="button"
                                    onClick={() => toggleExpand(row.beian_hao)}
                                    className="shrink-0 rounded p-0.5 text-zinc-400 hover:text-zinc-600"
                                    aria-label={isExpanded ? "收起分级" : "展开分级"}
                                  >
                                    <ChevronRight className={`h-3.5 w-3.5 transition-transform ${isExpanded ? "rotate-90" : ""}`} />
                                  </button>
                                ) : (
                                  <span className="w-5 shrink-0" />
                                )}
                                <a
                                  href={`/ma/dashboard/private-funds/${encodeURIComponent(row.beian_hao)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className={`min-w-0 truncate hover:underline ${hasNav === false ? "text-zinc-400" : "text-sky-600"}`}
                                  title={row.product_name}
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {associationDisplayLabel(item)}
                                </a>
                                {hasNav === true || hasNav === false ? <NavPresenceBadge hasNav={hasNav} /> : null}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-zinc-500 tabular-nums">{row.beian_hao}</td>
                          </tr>

                          {/* A/B/C share-class child rows */}
                          {hasChildren && isExpanded && children.map((child) => {
                            const childItem: InvestmentNoteAssociation = {
                              category,
                              name: child.product_name,
                              recordNo: child.beian_hao,
                            }
                            const childChecked = selectedKeys.has(associationKey(childItem))
                            const childHasNav = navFlag(child.beian_hao)
                            return (
                              <tr key={child.beian_hao} className={`border-b border-zinc-100 hover:bg-sky-50/70 ${child.synthetic ? "bg-zinc-50/60" : "bg-sky-50/40"}`}>
                                <td className="px-3 py-2">
                                  <div className="flex justify-center">
                                    <Checkbox
                                      checked={childChecked}
                                      onCheckedChange={(value) => toggleRow(child, value === true)}
                                    />
                                  </div>
                                </td>
                                <td className="py-2 pr-3 pl-8">
                                  <div className="flex items-center gap-1.5">
                                    <span className="shrink-0 text-xs text-zinc-300">└</span>
                                    {child.synthetic ? (
                                      <span className={`min-w-0 truncate italic ${childHasNav === false ? "text-zinc-400" : "text-zinc-500"}`} title={child.product_name}>
                                        {child.product_name}
                                      </span>
                                    ) : (
                                      <a
                                        href={`/ma/dashboard/private-funds/${encodeURIComponent(child.beian_hao)}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className={`min-w-0 truncate hover:underline ${childHasNav === false ? "text-zinc-400" : "text-sky-600"}`}
                                        title={child.product_name}
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        {child.product_name}
                                      </a>
                                    )}
                                    {childHasNav === true || childHasNav === false ? <NavPresenceBadge hasNav={childHasNav} /> : null}
                                  </div>
                                </td>
                                <td className={`py-2 pr-3 tabular-nums ${child.synthetic ? "italic text-zinc-400" : "text-zinc-500"}`}>
                                  {child.beian_hao}
                                </td>
                              </tr>
                            )
                          })}
                        </Fragment>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex min-h-0 flex-col bg-zinc-50/40">
            <div className="border-b px-4 py-3 text-sm font-medium text-zinc-700">当前关联</div>
            <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
              {selected.length === 0 ? (
                <div className="flex h-full min-h-[240px] items-center justify-center text-sm text-zinc-400">
                  暂无关联
                </div>
              ) : (
                <div className="space-y-2">
                  {selected.map((item) => {
                    const recordNo = (item.recordNo || "").trim()
                    const label = associationDisplayLabel(item)
                    const hasNav = navFlag(recordNo)
                    return (
                      <div
                        key={associationKey(item)}
                        className="flex items-start justify-between gap-2 rounded border border-zinc-200 bg-white px-3 py-2"
                      >
                        <div className="min-w-0">
                          {recordNo ? (
                            <a
                              href={`/ma/dashboard/private-funds/${encodeURIComponent(recordNo)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={`block truncate text-sm hover:underline ${hasNav === false ? "text-zinc-400" : "text-sky-600"}`}
                              title={item.name}
                            >
                              {label}
                            </a>
                          ) : (
                            <div className="truncate text-sm text-zinc-800">{label}</div>
                          )}
                          {recordNo || hasNav === true || hasNav === false ? (
                            <div className="mt-0.5 flex items-center gap-1.5">
                              {recordNo ? (
                                <span className="text-xs text-zinc-400 tabular-nums">{recordNo}</span>
                              ) : null}
                              {hasNav === true || hasNav === false ? <NavPresenceBadge hasNav={hasNav} /> : null}
                            </div>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          onClick={() => removeSelected(item)}
                          className="shrink-0 rounded p-0.5 text-zinc-400 hover:text-zinc-600"
                          aria-label="移除"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t px-6 py-4">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="rounded border border-zinc-200 bg-white px-5 py-2 text-sm text-zinc-700 hover:bg-zinc-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            className="rounded bg-red-500 px-5 py-2 text-sm text-white hover:bg-red-600"
          >
            确定
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
