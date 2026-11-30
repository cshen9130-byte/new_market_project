"use client"

import { useEffect, useState } from "react"

import { fetchApiJson } from "@/lib/client/read-api-json"

export type TurnoverConcentrationPoint = {
  date: string
  top1: number
  top5: number
  top10: number
  top25: number
}

type ApiResponse = {
  ok?: boolean
  error?: string
  points?: TurnoverConcentrationPoint[]
}

type HookState = {
  points: TurnoverConcentrationPoint[]
  error: string | null
}

let cached: HookState | null = null
let inflight: Promise<HookState> | null = null

async function load(): Promise<HookState> {
  if (cached) return cached
  if (!inflight) {
    inflight = fetchApiJson<ApiResponse>("/ma/api/realtime-quotes/turnover-concentration")
      .then((json) => {
        cached = { points: json.points || [], error: null }
        return cached
      })
      .catch((err) => {
        const error = err instanceof Error ? err.message : "成交集中度加载失败"
        return { points: [], error }
      })
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}

export function useAshareTurnoverConcentration() {
  const [points, setPoints] = useState<TurnoverConcentrationPoint[]>(cached?.points ?? [])
  const [error, setError] = useState<string | null>(cached?.error ?? null)
  const [loading, setLoading] = useState(!cached)

  useEffect(() => {
    let cancelled = false
    void load().then((state) => {
      if (cancelled) return
      setPoints(state.points)
      setError(state.error)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [])

  return { points, error, loading }
}
