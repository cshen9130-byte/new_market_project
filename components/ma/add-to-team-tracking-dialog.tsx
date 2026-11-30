"use client"

import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { ChevronDown } from "lucide-react"
import { invalidateTrackingListCache } from "@/lib/client/tracking-list-cache"
import { fetchTeamPoolOptions, isHiddenTeamPoolKey, splitFundPoolMemberships } from "@/lib/client/tracking-pools"

const DEFAULT_MINE_POOLS = [
  { key: "", label: "不添加个人池" },
  { key: "mine_default", label: "默认我的跟踪" },
]

function mergePoolOptions(
  base: { key: string; label: string }[],
  incoming: { pool_key: string; label: string }[],
): { key: string; label: string }[] {
  const byKey = new Map(base.map((p) => [p.key, p]))
  for (const p of incoming) {
    if (!p?.pool_key || String(p.pool_key).startsWith("__")) continue
    byKey.set(p.pool_key, { key: p.pool_key, label: p.label })
  }
  return Array.from(byKey.values())
}

function currentUserId(): string {
  try {
    const u = JSON.parse(localStorage.getItem("currentUser") || "null")
    return u?.id ?? ""
  } catch {
    return ""
  }
}

function currentUserName(): string {
  try {
    const u = JSON.parse(localStorage.getItem("currentUser") || "null")
    return u?.name || u?.email || ""
  } catch {
    return ""
  }
}

function userFetchHeaders(): Record<string, string> {
  const id = currentUserId()
  return id ? { "x-market-user-id": id } : {}
}

function personalTagsSettingsUrl() {
  return "/ma/dashboard/settings?section=personal-tags&category=fund"
}

export function AddToTeamTrackingDialog({
  open,
  beian_hao,
  product_name,
  initialTeamPoolKey,
  onClose,
  onSaved,
}: {
  open: boolean
  beian_hao: string
  product_name: string
  /** Pre-select a team pool tab (e.g. the active sidebar pool). */
  initialTeamPoolKey?: string
  onClose: () => void
  onSaved?: () => void
}) {
  const [teamPoolsSelected, setTeamPoolsSelected] = useState<string[]>([])
  const [teamPoolOptions, setTeamPoolOptions] = useState<{ key: string; label: string }[]>([])

  const [minePool, setMinePool] = useState("")
  const [minePools, setMinePools] = useState(DEFAULT_MINE_POOLS)

  const [teamTagsSelected, setTeamTagsSelected] = useState<string[]>([])
  const [teamTagOptions, setTeamTagOptions] = useState<string[]>([])
  const [showTagPicker, setShowTagPicker] = useState(false)
  const [tagPickerPos, setTagPickerPos] = useState<{ top: number; left: number; width: number } | null>(null)
  const tagFieldRef = useRef<HTMLDivElement>(null)

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mounted, setMounted] = useState(false)

  useEffect(() => { setMounted(true) }, [])

  useEffect(() => {
    if (!open) return
    setTeamPoolsSelected(initialTeamPoolKey && !isHiddenTeamPoolKey(initialTeamPoolKey) ? [initialTeamPoolKey] : [])
    setMinePool("")
    setTeamTagsSelected([])
    setError(null)
    setShowTagPicker(false)

    fetchTeamPoolOptions().then(setTeamPoolOptions).catch(() => {})

    fetch("/ma/api/tracking-funds/pools?scope=mine", { cache: "no-store", headers: userFetchHeaders() })
      .then((r) => r.json())
      .then((d) => {
        if (!Array.isArray(d?.data)) return
        setMinePools(mergePoolOptions(
          DEFAULT_MINE_POOLS,
          d.data.filter((p: { pool_key: string }) => p.pool_key !== "mine_all"),
        ))
      })
      .catch(() => {})

    fetch("/ma/api/ops/team-tags?category=fund")
      .then((r) => r.json())
      .then((d) => Array.isArray(d) ? setTeamTagOptions(d.map((t: { name: string }) => t.name)) : null)
      .catch(() => {})

    fetch(`/ma/api/ops/fund-tags?beian_hao=${encodeURIComponent(beian_hao)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (!Array.isArray(d?.pools)) return
        const { teamPools } = splitFundPoolMemberships(
          d.pools.map((p: { pool_key: string; pool_label: string }) => ({
            pool_key: p.pool_key,
            pool_label: p.pool_label,
          })),
        )
        const teamKeys = teamPools.map((p) => p.pool_key)
        if (teamKeys.length > 0) {
          setTeamPoolsSelected((prev) => {
            const merged = new Set([...prev, ...teamKeys])
            return [...merged]
          })
        }
      })
      .catch(() => {})

    // fund-tags is team-scoped only; personal membership comes from tracked-ids.
    fetch("/ma/api/tracking-funds/tracked-ids", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d?.mine) && d.mine.includes(beian_hao)) setMinePool("mine_default")
      })
      .catch(() => {})
  }, [open, beian_hao, initialTeamPoolKey])

  function openTagPicker(e: React.MouseEvent) {
    e.stopPropagation()
    const el = tagFieldRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    setTagPickerPos({ top: rect.bottom + 2, left: rect.left, width: rect.width })
    // Defer so the picker overlay is not mounted before the opening click finishes
    window.setTimeout(() => setShowTagPicker(true), 0)
  }

  async function handleConfirm() {
    if (teamPoolsSelected.length === 0 && !minePool) {
      setError("请至少选择一个团队产品池或个人产品池")
      return
    }
    setSaving(true)
    setError(null)
    try {
      const poolsToAdd = [...teamPoolsSelected]
      if (minePool) poolsToAdd.push(minePool)

      const addResults = await Promise.all(
        poolsToAdd.map(async (pool) => {
          const res = await fetch("/ma/api/tracking-funds/add", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...userFetchHeaders() },
            body: JSON.stringify({ pool, beian_hao, product_name }),
          })
          const body = await res.json().catch(() => ({}))
          return { pool, ok: res.ok || body?.error === "already_exists", body, status: res.status }
        }),
      )

      const failed = addResults.filter((r) => !r.ok)
      if (failed.length > 0) {
        const codes = failed.map((r) => r.body?.error ?? `HTTP ${r.status}`)
        if (codes.every((c) => c === "permission_denied")) {
          setError("添加失败：数据库账号无写入权限（bfl运维池），请联系管理员执行 scripts/db/019_grant_type6_ops_team_full_write.sql")
        } else {
          setError(`添加失败: ${codes.join(", ")}`)
        }
        return
      }

      if (teamTagsSelected.length > 0) {
        const tagRes = await fetch("/ma/api/tracking-funds/fund-tags", {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...userFetchHeaders() },
          body: JSON.stringify({ beian_hao, tags: teamTagsSelected }),
        })
        if (!tagRes.ok) {
          setError("产品已加入产品池，但标签保存失败，请稍后在团队跟踪中重试")
          invalidateTrackingListCache(poolsToAdd)
          onSaved?.()
          return
        }
      }

      invalidateTrackingListCache(poolsToAdd)
      onSaved?.()
      onClose()
    } catch {
      setError("网络错误，请重试")
    } finally {
      setSaving(false)
    }
  }

  if (!open) return null

  const labelW = "w-24 shrink-0 text-right text-sm whitespace-nowrap"

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="bg-background rounded-lg shadow-xl w-[560px] flex flex-col" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b flex-shrink-0">
          <span className="font-semibold text-base">添加跟踪产品</span>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground transition-colors text-xl leading-none">×</button>
        </div>

        <div className="px-6 py-5 flex flex-col gap-4">
          {/* Fund name */}
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-red-500 flex-shrink-0" />
            <span className="font-semibold text-sm">{product_name}</span>
          </div>

          {/* 个人产品池 */}
          <div className="flex items-center gap-3">
            <span className={labelW}>个人产品池：</span>
            <div className="relative flex-1">
              <select
                value={minePool}
                onChange={(e) => setMinePool(e.target.value)}
                className="w-full appearance-none rounded border border-border bg-background pl-3 pr-8 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring text-zinc-600 dark:text-zinc-300"
              >
                {minePools.map((p) => (
                  <option key={p.key} value={p.key}>{p.label}</option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-400" />
            </div>
          </div>

          {/* 团队产品池 — always-visible team pool pills */}
          <div className="flex items-start gap-3">
            <span className={`${labelW} pt-1.5`}>团队产品池：</span>
            <div className="flex flex-1 flex-wrap items-center gap-1.5 bg-muted/30 rounded px-3 py-2 min-w-0">
              {teamPoolOptions.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() =>
                    setTeamPoolsSelected((prev) =>
                      prev.includes(p.key) ? prev.filter((k) => k !== p.key) : [...prev, p.key],
                    )
                  }
                  className={[
                    "inline-flex shrink-0 items-center px-2.5 py-0.5 rounded border text-xs transition-all",
                    teamPoolsSelected.includes(p.key)
                      ? "bg-red-50 text-red-500 border-red-300"
                      : "bg-background border-border text-zinc-600 hover:border-red-300 hover:text-red-500",
                  ].join(" ")}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* 标签 — click-to-open tag picker */}
          <div className="flex items-center gap-3">
            <span className={labelW}>标签：</span>
            <div
              ref={tagFieldRef}
              className="flex flex-1 items-center border rounded px-3 min-h-[36px] gap-1.5 flex-wrap py-1 cursor-pointer bg-background"
              onClick={openTagPicker}
            >
              {teamTagsSelected.length === 0
                ? <span className="text-sm text-muted-foreground/50 pointer-events-none">请选择标签</span>
                : teamTagsSelected.map((t) => (
                  <span key={t} className="inline-flex items-center gap-1 bg-muted text-zinc-700 dark:text-zinc-200 rounded px-2 py-0.5 text-xs">
                    {t}
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setTeamTagsSelected((p) => p.filter((x) => x !== t)) }}
                      className="hover:text-red-500 leading-none"
                    >×</button>
                  </span>
                ))
              }
            </div>
            <button
              type="button"
              onClick={() => setTeamTagsSelected([])}
              className="text-sm text-blue-500 hover:text-blue-600 transition-colors shrink-0"
            >清空</button>
          </div>

          {/* 团队标签 — always-visible pills or empty state */}
          <div className="flex items-start gap-3">
            <span className={`${labelW} pt-1.5`}>团队标签：</span>
            <div className="flex flex-1 flex-wrap items-center gap-1.5 bg-muted/30 rounded px-3 py-2">
              {teamTagOptions.length === 0 && (
                <span className="text-sm text-muted-foreground flex-shrink-0">
                  暂无标签，可点击「设置」添加后刷新
                </span>
              )}
              {teamTagOptions.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setTeamTagsSelected((p) => p.includes(tag) ? p.filter((t) => t !== tag) : [...p, tag])}
                  className={[
                    "inline-flex shrink-0 items-center px-2.5 py-0.5 rounded border text-xs transition-all",
                    teamTagsSelected.includes(tag)
                      ? "bg-red-50 text-red-500 border-red-300"
                      : "bg-background border-border text-zinc-600 hover:border-red-300 hover:text-red-500",
                  ].join(" ")}
                >
                  {tag}
                </button>
              ))}
              <button
                type="button"
                onClick={() => window.open("/ma/dashboard/settings?section=team-tags&category=fund", "_blank")}
                className="inline-flex items-center gap-1 border border-red-400 text-red-500 rounded px-2 py-0.5 text-xs hover:bg-red-50 transition-colors"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/>
                  <circle cx="12" cy="12" r="3"/>
                </svg>
                设置
              </button>
              <button
                type="button"
                onClick={() => {
                  fetch("/ma/api/ops/team-tags?category=fund")
                    .then((r) => r.json())
                    .then((d) => Array.isArray(d) ? setTeamTagOptions(d.map((t: { name: string }) => t.name)) : null)
                    .catch(() => {})
                }}
                className="inline-flex items-center gap-1 border border-red-400 text-red-500 rounded px-2 py-0.5 text-xs hover:bg-red-50 transition-colors"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/>
                  <path d="M21 3v5h-5"/>
                  <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/>
                  <path d="M8 16H3v5"/>
                </svg>
                刷新
              </button>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-col gap-2 px-6 py-3 border-t flex-shrink-0">
          {error && <p className="text-xs text-red-500 text-right">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-1.5 rounded border text-sm hover:bg-muted transition-colors disabled:opacity-50"
            >
              取 消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleConfirm()}
              className="px-4 py-1.5 rounded bg-red-500 hover:bg-red-600 text-white text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? "保存中…" : "确 定"}
            </button>
          </div>
        </div>
      </div>

      {/* Tag picker portal */}
      {mounted && showTagPicker && tagPickerPos && teamTagOptions.length > 0 && createPortal(
        <>
          <div
            className="fixed inset-0 z-[200]"
            onClick={(e) => { e.stopPropagation(); setShowTagPicker(false) }}
          />
          <div
            className="fixed z-[201] bg-background border rounded-lg shadow-lg p-2 flex flex-wrap gap-1.5"
            style={{ top: tagPickerPos.top, left: tagPickerPos.left, width: tagPickerPos.width }}
            onClick={(e) => e.stopPropagation()}
          >
            {teamTagOptions.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setTeamTagsSelected((p) => p.includes(tag) ? p.filter((t) => t !== tag) : [...p, tag])
                }}
                className={[
                  "inline-flex items-center px-2.5 py-0.5 rounded border text-xs transition-all",
                  teamTagsSelected.includes(tag)
                    ? "bg-red-50 text-red-500 border-red-300"
                    : "bg-background border-border text-zinc-600 hover:border-red-300 hover:text-red-500",
                ].join(" ")}
              >
                {tag}
              </button>
            ))}
          </div>
        </>,
        document.body,
      )}
    </div>
  )
}
