"use client"

import { useEffect, useMemo, useState } from "react"
import type { TeamStrategyNode } from "@/lib/ma/team-strategy-tree"
import { DabanFundMainlineCharts } from "./DabanFundMainlineCharts"
import { DabanHotThemesChart } from "./DabanHotThemesChart"
import { DabanLimitUpDailyChart } from "./DabanLimitUpDailyChart"
import { DabanTemperatureCharts } from "./DabanTemperatureCharts"

function LevelRow({
  label,
  options,
  value,
  emptyText,
  onChange,
}: {
  label: string
  options: string[]
  value: string
  emptyText: string
  onChange: (next: string) => void
}) {
  return (
    <div className="flex items-start gap-3 px-4 py-2.5">
      <span className="w-[4.5rem] shrink-0 pt-1 text-right text-xs text-zinc-400 select-none">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
        {options.length === 0 ? (
          <span className="pt-1 text-xs text-zinc-400">{emptyText}</span>
        ) : (
          options.map((name) => {
            const on = name === value
            return (
              <button
                key={name}
                type="button"
                aria-pressed={on}
                onClick={() => onChange(on ? "" : name)}
                className={[
                  "rounded border px-2 py-1 text-xs transition-colors",
                  on
                    ? "border-red-400 bg-red-50 text-zinc-900 dark:border-red-700 dark:bg-red-950/40 dark:text-zinc-50"
                    : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300",
                ].join(" ")}
              >
                {name}
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}

export function StrategyEnvironmentSingleView() {
  const [tree, setTree] = useState<TeamStrategyNode[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [l1, setL1] = useState("")
  const [l2, setL2] = useState("")
  const [l3, setL3] = useState("")

  useEffect(() => {
    const ctrl = new AbortController()
    fetch("/ma/api/tracking-funds/strategies?strategy_source=company&pool=all", {
      signal: ctrl.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        const json = await res.json()
        if (!res.ok) throw new Error(typeof json?.error === "string" ? json.error : "加载失败")
        if (!Array.isArray(json)) throw new Error("策略列表格式不正确")
        setTree(json as TeamStrategyNode[])
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return
        setError(err instanceof Error ? err.message : "加载失败")
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false)
      })
    return () => ctrl.abort()
  }, [])

  const l2Options = useMemo(() => tree.find((node) => node.l1 === l1)?.l2s.map((item) => item.l2) ?? [], [tree, l1])
  const l3Options = useMemo(() => {
    const node = tree.find((item) => item.l1 === l1)
    return node?.l2s.find((item) => item.l2 === l2)?.l3s ?? []
  }, [tree, l1, l2])

  const picked = [l1, l2, l3].filter(Boolean).join(" / ")

  return (
    <div className="flex min-h-[32rem] w-full flex-1 flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">策略环境(单策略)</h1>
        <p className="mt-1 text-sm text-zinc-500">{picked ? `当前：${picked}` : "选择一级、二级或三级策略。"}</p>
      </div>

      {error && (
        <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>
      )}

      {loading && !error && (
        <div className="flex h-24 items-center text-sm text-zinc-500">正在读取策略列表…</div>
      )}

      {!loading && !error && (
        <div className="divide-y rounded-xl border border-border/60 bg-background text-xs shadow-sm">
          <LevelRow
            label="一级策略："
            options={tree.map((node) => node.l1)}
            value={l1}
            emptyText="暂无一级策略"
            onChange={(next) => {
              setL1(next)
              setL2("")
              setL3("")
            }}
          />
          <LevelRow
            label="二级策略："
            options={l2Options}
            value={l2}
            emptyText={l1 ? "该一级策略下暂无二级策略" : "请先选择一级策略"}
            onChange={(next) => {
              setL2(next)
              setL3("")
            }}
          />
          <LevelRow
            label="三级策略："
            options={l3Options}
            value={l3}
            emptyText={l2 ? "该二级策略下暂无三级策略" : "请先选择二级策略"}
            onChange={setL3}
          />
        </div>
      )}

      {l2 === "打板" && !l3 && (
        <>
          <DabanTemperatureCharts />
          <DabanHotThemesChart />
          <DabanLimitUpDailyChart />
        </>
      )}
      {l2 === "打板" && l3 && <DabanFundMainlineCharts l1={l1} l2={l2} l3={l3} />}
    </div>
  )
}
