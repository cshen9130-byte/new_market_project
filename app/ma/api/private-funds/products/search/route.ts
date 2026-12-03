import { NextResponse } from "next/server"
import { query } from "@/lib/db"
import {
  mergePublicEnhancedPickerRows,
  searchPublicEnhancedPickerRows,
} from "@/lib/server/public-enhanced-index-fund"
import { searchPrivateFundProductsForFastPicker } from "@/lib/server/private-fund-product-search"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const q = (searchParams.get("q") || "").trim()
  if (!q) {
    return NextResponse.json([])
  }

  const format = (searchParams.get("format") || "").trim()

  try {
    if (format === "picker") {
      // Fast prefix search + in-memory A/B/C synthesis (no multi-table fuzzy path).
      const [rows, publicRows] = await Promise.all([
        searchPrivateFundProductsForFastPicker(q, 20),
        searchPublicEnhancedPickerRows(q, 8),
      ])
      return NextResponse.json(mergePublicEnhancedPickerRows(rows, publicRows, 20))
    }

    const [rows, publicRows] = await Promise.all([
      query<{ product_name: string }>(
        `SELECT DISTINCT TRIM(product_name) AS product_name
         FROM private_fund_info
         WHERE product_name ILIKE $1 OR beian_hao ILIKE $1
         ORDER BY product_name ASC
         LIMIT 20`,
        [`${q}%`],
      ),
      searchPublicEnhancedPickerRows(q, 8),
    ])
    const privateNames = rows.map((r) => r.product_name).filter(Boolean)
    const publicNames = publicRows.map((row) => row.product_name).filter(Boolean)
    return NextResponse.json(mergePublicEnhancedPickerRows(
      privateNames.map((product_name) => ({ beian_hao: product_name, product_name })),
      publicNames.map((product_name) => ({ beian_hao: product_name, product_name })),
      20,
    ).map((row) => row.product_name))
  } catch (err) {
    console.error("[private-funds/products/search]", err)
    return NextResponse.json({ error: "db_error" }, { status: 500 })
  }
}
