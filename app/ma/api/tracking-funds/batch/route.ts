import { NextResponse } from "next/server"
import { query } from "@/lib/db"
import {
  expandBeianHaosWithShareClassFamily,
  writeCompanyStrategyAcrossShareClasses,
} from "@/lib/server/company-strategy-share-class"
import { syncCompanyStrategyCaches } from "@/lib/server/company-strategy-sync"
import { syncFundTeamTagsToSource } from "@/lib/server/sync-fund-team-tags"
import { upsertTrackingFundListCacheEntry } from "@/lib/server/tracking-funds-list-cache-pg"
import { isCodeLikeProductName, resolveTrackingProductName } from "@/lib/server/tracking-product-name"
import { upsertTeamBenchmarks } from "@/lib/server/ops-team-benchmarks"
import {
  addFundToTrackingPool,
  invalidateTrackingPoolListCaches,
  isAggregateTrackingPool,
  isCustomTrackingPool,
  isWritableTrackingPool,
  REGISTER_POOL_TABLE,
  removeFundFromAggregateTrackingPool,
  removeFundFromTrackingPool,
} from "@/lib/server/tracking-pool-membership"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const POOL_TABLE = REGISTER_POOL_TABLE

async function ensureFundTagsTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS ops_fund_tags (
      id         SERIAL PRIMARY KEY,
      beian_hao  VARCHAR(64) NOT NULL,
      tag_name   VARCHAR(255) NOT NULL,
      created_by VARCHAR(255) NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (beian_hao, tag_name)
    )
  `)
}

function trimOrNull(value: unknown): string | null {
  if (value == null) return null
  const s = String(value).trim()
  return s ? s : null
}

async function getProductName(pool: string, bh: string): Promise<string> {
  let stored: string | undefined
  if (isCustomTrackingPool(pool)) {
    const rows = await query<{ product_name: string }>(
      `SELECT product_name FROM user_custom_pool WHERE pool_key = $1 AND register_number = $2 LIMIT 1`,
      [pool, bh]
    )
    stored = rows[0]?.product_name
  } else if (pool === "bfl") {
    const rows = await query<{ product_name: string }>(
      `SELECT product_name FROM private_fund_info_bfl WHERE beian_hao = $1 LIMIT 1`,
      [bh]
    )
    stored = rows[0]?.product_name
  } else {
    const table = POOL_TABLE[pool]
    if (table) {
      const rows = await query<{ product_name: string }>(
        `SELECT product_name FROM ${table} WHERE register_number = $1 LIMIT 1`,
        [bh]
      )
      stored = rows[0]?.product_name
    }
  }
  if (stored && !isCodeLikeProductName(stored, bh)) return stored
  return resolveTrackingProductName(bh, stored || bh)
}

export async function POST(req: Request) {
  let body: unknown
  try { body = await req.json() } catch { return NextResponse.json({ error: "bad_request" }, { status: 400 }) }

  const {
    action,
    beian_haos,
    pool,
    target_pool,
    tags,
    strategy_l1,
    strategy_l2,
    strategy_l3,
    benchmark,
    mode,
  } = body as Record<string, unknown>

  if (!action || !Array.isArray(beian_haos) || beian_haos.length === 0) {
    return NextResponse.json({ error: "missing_fields" }, { status: 400 })
  }

  const ids = beian_haos as string[]

  try {
    switch (action) {
      // ── Tags ──────────────────────────────────────────────────────────────
      case "add_tags": {
        if (!Array.isArray(tags) || (tags as string[]).length === 0) {
          return NextResponse.json({ error: "no_tags" }, { status: 400 })
        }
        await ensureFundTagsTable()
        for (const bh of ids) {
          for (const tag of tags as string[]) {
            await query(
              `INSERT INTO ops_fund_tags (beian_hao, tag_name)
               VALUES ($1, $2)
               ON CONFLICT (beian_hao, tag_name) DO NOTHING`,
              [bh, (tag as string).trim()]
            )
          }
          await syncFundTeamTagsToSource(bh)
        }
        invalidateTrackingPoolListCaches([])
        return NextResponse.json({ ok: true, count: ids.length })
      }

      case "remove_tags": {
        await ensureFundTagsTable()
        const ph = ids.map((_, i) => `$${i + 1}`).join(", ")
        await query(`DELETE FROM ops_fund_tags WHERE beian_hao IN (${ph})`, ids)
        invalidateTrackingPoolListCaches([])
        return NextResponse.json({ ok: true, count: ids.length })
      }

      // ── Strategy ──────────────────────────────────────────────────────────
      case "set_strategy": {
        const writeMode = mode === "benchmark" || mode === "strategy" || mode === "both" ? mode : "strategy"
        const writeStrategy = writeMode !== "benchmark"
        const writeBenchmark = writeMode !== "strategy"
        const l1 = trimOrNull(strategy_l1)
        const l2 = trimOrNull(strategy_l2)
        const l3 = trimOrNull(strategy_l3)
        const bench = trimOrNull(benchmark)

        if (writeStrategy && !l1) {
          return NextResponse.json({ error: "missing_strategy" }, { status: 400 })
        }
        if (writeBenchmark && !bench) {
          return NextResponse.json({ error: "missing_benchmark" }, { status: 400 })
        }

        if (writeStrategy) {
          const seenFamily = new Set<string>()
          for (const beian_hao of ids) {
            const key = beian_hao.trim().toUpperCase()
            if (seenFamily.has(key)) continue
            const result = await writeCompanyStrategyAcrossShareClasses({
              beian_hao,
              strategy_l1: l1,
              strategy_l2: l2,
              strategy_l3: l3,
            })
            seenFamily.add(key)
            for (const row of result.family) {
              seenFamily.add(row.beian_hao.trim().toUpperCase())
            }
          }
        }

        if (writeBenchmark && bench) {
          await upsertTeamBenchmarks(ids, bench)
        }

        return NextResponse.json({ ok: true, count: ids.length })
      }

      case "remove_strategy": {
        const targetIds = await expandBeianHaosWithShareClassFamily(ids)
        const ph = targetIds.map((_, i) => `$${i + 1}`).join(", ")
        await query(
          `UPDATE type6_ops_team_full
           SET company_strategy_one   = NULL,
               company_strategy_two   = NULL,
               company_strategy_three = NULL,
               updated_at = NOW()
           WHERE register_number IN (${ph})`,
          targetIds
        )
        await syncCompanyStrategyCaches(
          targetIds.map((beian_hao) => ({
            beian_hao,
            strategy_l1: null,
            strategy_l2: null,
            strategy_l3: null,
          })),
        )
        return NextResponse.json({ ok: true, count: targetIds.length })
      }

      // ── Move / Copy ───────────────────────────────────────────────────────
      case "move":
      case "copy": {
        if (!target_pool) return NextResponse.json({ error: "missing_target_pool" }, { status: 400 })
        if (!pool) return NextResponse.json({ error: "missing_pool" }, { status: 400 })
        if (isAggregateTrackingPool(pool as string)) {
          return NextResponse.json(
            { error: "请先在左侧选择具体产品池，再移动或复制产品" },
            { status: 400 },
          )
        }
        const tp = target_pool as string
        if (!isWritableTrackingPool(tp)) {
          return NextResponse.json(
            { error: `"${tp}" 不是可写入的产品池，请选择跟踪池、精选池、核心池等` },
            { status: 400 }
          )
        }
        const placed: { source: string; stored: string }[] = []
        const failed: string[] = []
        for (const bh of ids) {
          try {
            const productName = await getProductName(pool as string, bh)
            const added = await addFundToTrackingPool(tp, bh, productName)
            placed.push({ source: bh, stored: added.beian_hao })
            try {
              await upsertTrackingFundListCacheEntry(added.beian_hao, productName)
            } catch (err) {
              console.error("[tracking-funds/batch] cache upsert failed", bh, err)
            }
          } catch (err) {
            console.error("[tracking-funds/batch] add failed", bh, err)
            const reason = err instanceof Error ? err.message : String(err)
            failed.push(`${bh}：${reason}`)
          }
        }
        if (action === "move") {
          for (const item of placed) {
            await removeFundFromTrackingPool(pool as string, item.source)
            // Name-only 运维 rows share a product with the real 备案号 row.
            if (item.stored !== item.source) {
              await removeFundFromTrackingPool(pool as string, item.stored)
            }
          }
        }
        invalidateTrackingPoolListCaches([pool as string, tp])
        if (failed.length > 0) {
          const error = placed.length > 0
            ? `已处理 ${placed.length} 只，未处理：${failed.join("；")}`
            : failed.join("；")
          return NextResponse.json({ error }, { status: 500 })
        }
        return NextResponse.json({ ok: true, count: placed.length })
      }

      // ── Remove from pool (批量取消跟踪) ────────────────────────────────────
      case "remove": {
        if (!pool) return NextResponse.json({ error: "missing_pool" }, { status: 400 })
        const source = pool as string
        if (isAggregateTrackingPool(source)) {
          for (const bh of ids) {
            await removeFundFromAggregateTrackingPool(source, bh)
          }
          invalidateTrackingPoolListCaches([])
          return NextResponse.json({ ok: true, count: ids.length })
        }
        for (const bh of ids) {
          await removeFundFromTrackingPool(source, bh)
        }
        invalidateTrackingPoolListCaches([source])
        return NextResponse.json({ ok: true, count: ids.length })
      }

      default:
        return NextResponse.json({ error: "unknown_action" }, { status: 400 })
    }
  } catch (err) {
    console.error("[tracking-funds/batch]", err)
    const msg = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
