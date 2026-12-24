import { NextResponse } from "next/server"
import { lookupBeianCodesWithNav } from "@/lib/server/fund-nav-presence"
import { searchPublicEnhancedIndexFunds } from "@/lib/server/public-enhanced-index-fund"
import { searchPrivateFundProductsForAssociation } from "@/lib/server/private-fund-product-search"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const q = (searchParams.get("q") || "").trim()
  if (!q) {
    return NextResponse.json({ products: [] })
  }

  const parsedLimit = Number.parseInt(searchParams.get("limit") || "40", 10)
  const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 40) : 40

  try {
    const [products, publicFunds] = await Promise.all([
      searchPrivateFundProductsForAssociation(q, limit).catch((err) => {
        console.error("[private-funds/association-search] products", err)
        return []
      }),
      searchPublicEnhancedIndexFunds(q, 8).catch((err) => {
        console.error("[private-funds/association-search] public enhanced", err)
        return []
      }),
    ])
    const present = await lookupBeianCodesWithNav(products.map((row) => row.beian_hao))
    const annotated = products.map((row) => ({
      beian_hao: row.beian_hao,
      product_name: row.product_name,
      has_nav: present ? present.has(row.beian_hao.trim().toUpperCase()) : null,
    }))
    annotated.sort((a, b) => {
      const rank = (hasNav: boolean | null) => (hasNav === true ? 0 : hasNav === false ? 1 : 2)
      return rank(a.has_nav) - rank(b.has_nav)
    })
    const seen = new Set(annotated.map((row) => row.beian_hao.trim().toUpperCase()))
    const publicHits = publicFunds
      .filter((row) => row.beian_hao && row.product_name && !seen.has(row.beian_hao.trim().toUpperCase()))
      .map((row) => ({
        beian_hao: row.beian_hao,
        product_name: row.product_name,
        has_nav: row.has_nav === true ? true : row.has_nav === false ? false : null,
      }))
    return NextResponse.json({ products: [...annotated, ...publicHits].slice(0, limit) })
  } catch (err) {
    console.error("[private-funds/association-search]", err)
    return NextResponse.json({ error: "db_error" }, { status: 500 })
  }
}
