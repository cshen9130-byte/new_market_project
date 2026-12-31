"use client"

import { useEffect, useState } from "react"
import dynamic from "next/dynamic"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

function ChartFallback() {
  return (
    <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
      加载中...
    </div>
  )
}

const AshareCrowdingChart = dynamic(
  () => import("@/components/charts/ashare-crowding-chart"),
  { ssr: false, loading: ChartFallback },
)

const NationalTeamSection = dynamic(
  () => import("@/components/charts/national-team-section"),
  { ssr: false, loading: ChartFallback },
)

const IndexValuationSection = dynamic(
  () => import("@/components/charts/index-valuation-section"),
  { ssr: false, loading: ChartFallback },
)

const TAB_KEY = "ma-stock-market-tab"
type StockMarketTab = "sentiment" | "national-team" | "valuation"

const SUBTITLE: Record<StockMarketTab, string> = {
  "sentiment": "A股市场情绪、成交额集中度与热点板块",
  "national-team": "泛国家队观察池净申赎、日内行为识别、同步申购与汇金持仓披露",
  "valuation": "宽基指数滚动市盈率、市净率与历史分位",
}

function isStockMarketTab(value: string | null): value is StockMarketTab {
  return value === "sentiment" || value === "national-team" || value === "valuation"
}

function readInitialTab(): StockMarketTab {
  try {
    const query = new URLSearchParams(window.location.search).get("tab")
    const saved = localStorage.getItem(TAB_KEY)
    const raw = query || saved
    if (isStockMarketTab(raw)) return raw
  } catch { /* ignore */ }
  return "sentiment"
}

export default function StockMarketPage() {
  // Wait until the saved/query tab is known so the heavy sentiment charts
  // are not mounted and fetched only to be thrown away a moment later.
  const [tab, setTab] = useState<StockMarketTab | null>(null)

  useEffect(() => {
    setTab(readInitialTab())
  }, [])

  function onTabChange(value: string) {
    const next: StockMarketTab = isStockMarketTab(value) ? value : "sentiment"
    setTab(next)
    try {
      localStorage.setItem(TAB_KEY, next)
      const url = new URL(window.location.href)
      if (next === "sentiment") url.searchParams.delete("tab")
      else url.searchParams.set("tab", next)
      window.history.replaceState({}, "", url.toString())
    } catch { /* ignore */ }
  }

  return (
    <div className="space-y-6 pt-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">股票市场分析</h1>
        <p className="text-muted-foreground mt-2">{tab ? SUBTITLE[tab] : "A股市场情绪、成交额集中度与热点板块"}</p>
      </div>

      {!tab ? (
        <ChartFallback />
      ) : (
        <Tabs value={tab} onValueChange={onTabChange} className="space-y-6">
          <TabsList>
            <TabsTrigger value="sentiment">市场情绪</TabsTrigger>
            <TabsTrigger value="national-team">国家队</TabsTrigger>
            <TabsTrigger value="valuation">估值</TabsTrigger>
          </TabsList>

          <TabsContent value="sentiment" className="space-y-6">
            <AshareCrowdingChart />
          </TabsContent>

          <TabsContent value="national-team" className="space-y-6">
            <NationalTeamSection />
          </TabsContent>

          <TabsContent value="valuation" className="space-y-6">
            <IndexValuationSection />
          </TabsContent>
        </Tabs>
      )}
    </div>
  )
}
