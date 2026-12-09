/**
 * 金舆锡泰一号 holds 象上容成多策略A类 under Huatai code SAMR32.
 * 底层汇总 / 持仓 keys the same share as AMR32A.
 *
 * Usage: npx tsx scripts/ma/_fix_samr32_holdings.ts
 */
import { ensureScriptDatabaseEnv } from "../../lib/server/load-project-env"

async function main() {
  ensureScriptDatabaseEnv()
  const { query } = await import("../../lib/db")
  const { listUnderlyingHoldings } = await import("../../lib/server/managed-fof-underlying-pg")

  const updatedHoldings = await query<{ n: string }>(
    `WITH updated AS (
       UPDATE ops_email_valuation_holdings
       SET symbol = 'AMR32A'
       WHERE UPPER(BTRIM(symbol)) IN ('SAMR32', 'SAMR32A')
         AND subject_name LIKE '%象上容成%'
       RETURNING 1
     )
     SELECT COUNT(*)::text AS n FROM updated`,
  )
  console.log("updated valuation holdings.symbol:", updatedHoldings[0]?.n)

  const updatedLatest = await query<{ n: string }>(
    `WITH updated AS (
       UPDATE ops_email_valuation_fund_holdings_latest
       SET symbol = 'AMR32A'
       WHERE UPPER(BTRIM(symbol)) IN ('SAMR32', 'SAMR32A')
         AND subject_name LIKE '%象上容成%'
       RETURNING 1
     )
     SELECT COUNT(*)::text AS n FROM updated`,
  )
  console.log("updated latest holdings.symbol:", updatedLatest[0]?.n)

  const updatedManaged = await query<{ n: string }>(
    `WITH updated AS (
       UPDATE ops_managed_fof_underlying
       SET
         underlying_product_code = 'AMR32A',
         underlying_name = CASE
           WHEN underlying_name LIKE '场外%' AND STRPOS(underlying_name, '.') > 0
             THEN SUBSTRING(underlying_name FROM '([^.]+)$')
           ELSE underlying_name
         END
       WHERE UPPER(BTRIM(underlying_product_code)) IN ('SAMR32', 'SAMR32A')
         AND underlying_name LIKE '%象上容成%'
       RETURNING 1
     )
     SELECT COUNT(*)::text AS n FROM updated`,
  )
  console.log("updated managed underlying rows:", updatedManaged[0]?.n)

  const modal = await listUnderlyingHoldings({
    beianHao: "AMR32A",
    productName: "象上容成多策略私募证券投资基金A类",
  })
  console.log("持仓 modal:", JSON.stringify(modal, null, 2))

  const totalMv = modal.totalMarketValue ?? "0"
  const cache = await query<{ n: string }>(
    `WITH updated AS (
       UPDATE ops_fof_overview_list_cache
       SET market_value = $1::numeric, refreshed_at = NOW()
       WHERE UPPER(BTRIM(beian_hao)) = 'AMR32A'
          OR product_name = '象上容成多策略私募证券投资基金A类'
       RETURNING 1
     )
     SELECT COUNT(*)::text AS n FROM updated`,
    [totalMv],
  )
  console.log("updated list cache rows:", cache[0]?.n, "mv", totalMv)

  const summary = await query<{ n: string }>(
    `WITH updated AS (
       UPDATE fof_underlying_summary
       SET market_value = $1::numeric, updated_at = NOW()
       WHERE product_name = '象上容成多策略私募证券投资基金A类'
       RETURNING 1
     )
     SELECT COUNT(*)::text AS n FROM updated`,
    [totalMv],
  )
  console.log("updated summary rows:", summary[0]?.n)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
