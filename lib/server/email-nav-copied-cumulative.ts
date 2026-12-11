/**
 * History mails sometimes stored 累计净值 in the 单位 column (nav = cumulative_nav).
 * A later mail with a real dividend gap shows the same number was 累计.
 * Rewrite those 单位 values so the missing weeks stay in the product series
 * instead of being dropped as a return-index spike.
 */

import { query } from "@/lib/db"
import { unitFromCopiedCumulative, type LegacyNavRow } from "@/lib/server/email-nav-query"

const ANCHOR_WINDOW_DAYS = 200

type StoredNavRow = {
  id: number
  product_code: string
  fund_name: string | null
  nav_date: string
  nav: number
  cumulative_nav: number
}

export type CopiedCumulativeRepair = {
  updated: number
  productCodes: string[]
}

function isCollapsed(row: StoredNavRow): boolean {
  if (!(row.nav > 0) || !(row.cumulative_nav > 0)) return false
  return Math.abs(row.nav - row.cumulative_nav) / row.nav < 0.001
}

function isGapped(row: StoredNavRow): boolean {
  return row.cumulative_nav - row.nav > 0.03
}

function dayDistance(left: string, right: string): number {
  return Math.abs(Date.parse(left.slice(0, 10)) - Date.parse(right.slice(0, 10))) / 86_400_000
}

function lowerBound(rows: StoredNavRow[], date: string): number {
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid].nav_date < date) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Nearest original dividend-gap row. A row before this date wins over a later one. */
function pickGapAnchor(row: StoredNavRow, gappedSorted: StoredNavRow[]): StoredNavRow | null {
  if (gappedSorted.length === 0) return null
  const date = row.nav_date.slice(0, 10)
  const idx = lowerBound(gappedSorted, date)
  let sameDay: StoredNavRow | null = null
  for (let i = idx; i < gappedSorted.length && gappedSorted[i].nav_date.slice(0, 10) === date; i += 1) {
    if (gappedSorted[i].id !== row.id) {
      sameDay = gappedSorted[i]
      break
    }
  }
  if (sameDay) return sameDay

  let previous: StoredNavRow | null = null
  for (let i = idx - 1; i >= 0; i -= 1) {
    const candidate = gappedSorted[i]
    if (candidate.id === row.id) continue
    if (dayDistance(date, candidate.nav_date) > ANCHOR_WINDOW_DAYS) break
    previous = candidate
    break
  }

  let next: StoredNavRow | null = null
  for (let i = idx; i < gappedSorted.length; i += 1) {
    const candidate = gappedSorted[i]
    if (candidate.nav_date.slice(0, 10) === date) continue
    if (candidate.id === row.id) continue
    if (dayDistance(date, candidate.nav_date) > ANCHOR_WINDOW_DAYS) break
    next = candidate
    break
  }
  return previous ?? next
}

function anchorLegacy(row: StoredNavRow): LegacyNavRow {
  const cum = String(row.cumulative_nav)
  return {
    price_date: row.nav_date.slice(0, 10),
    nav: String(row.nav),
    cum_nav_withdrawal: cum,
    cumulative_nav: cum,
    price_change: "",
  }
}

export function planCopiedCumulativeRepairs(rows: StoredNavRow[]): Array<{ id: number; nav: number; productCode: string }> {
  const byCode = new Map<string, StoredNavRow[]>()
  for (const row of rows) {
    const code = row.product_code.trim().toUpperCase()
    if (!code) continue
    const list = byCode.get(code)
    if (list) list.push(row)
    else byCode.set(code, [row])
  }

  const planned: Array<{ id: number; nav: number; productCode: string }> = []
  for (const [code, group] of byCode) {
    const gapped = group.filter(isGapped).sort((a, b) => a.nav_date.localeCompare(b.nav_date) || a.id - b.id)
    if (gapped.length === 0) continue
    for (const row of group) {
      if (!isCollapsed(row)) continue
      const anchor = pickGapAnchor(row, gapped)
      if (!anchor) continue
      const inferred = unitFromCopiedCumulative(
        anchorLegacy(anchor),
        row.nav,
        row.cumulative_nav,
      )
      if (inferred == null) continue
      if (Math.abs(inferred - row.nav) < 0.0001) continue
      planned.push({ id: row.id, nav: inferred, productCode: code })
    }
  }
  return planned
}

async function loadRepairRows(productCodes?: string[]): Promise<StoredNavRow[]> {
  const codes = (productCodes ?? []).map((code) => code.trim().toUpperCase()).filter(Boolean)
  const filtered = codes.length > 0
  const rows = await query<{
    id: number
    product_code: string
    fund_name: string | null
    nav_date: string
    nav: string
    cumulative_nav: string
  }>(
    `SELECT id,
            UPPER(BTRIM(product_code)) AS product_code,
            fund_name,
            nav_date::text AS nav_date,
            nav::text AS nav,
            cumulative_nav::text AS cumulative_nav
     FROM ops_email_nav_records
     WHERE nav IS NOT NULL
       AND cumulative_nav IS NOT NULL
       AND NULLIF(BTRIM(product_code), '') IS NOT NULL
       AND (
         ABS(nav - cumulative_nav) < 0.001
         OR cumulative_nav - nav > 0.03
       )
       AND (
         NOT $2::boolean
         OR UPPER(BTRIM(product_code)) = ANY($1::text[])
       )`,
    [codes, filtered],
  )
  return rows.flatMap((row) => {
    const nav = Number(row.nav)
    const cumulative = Number(row.cumulative_nav)
    if (!Number.isFinite(nav) || !Number.isFinite(cumulative)) return []
    return [{
      id: Number(row.id),
      product_code: row.product_code,
      fund_name: row.fund_name,
      nav_date: row.nav_date.slice(0, 10),
      nav,
      cumulative_nav: cumulative,
    }]
  })
}

export async function repairCopiedCumulativeEmailNav(options?: {
  productCodes?: string[]
  dryRun?: boolean
}): Promise<CopiedCumulativeRepair> {
  const rows = await loadRepairRows(options?.productCodes)
  const planned = planCopiedCumulativeRepairs(rows)
  if (planned.length === 0 || options?.dryRun) {
    return {
      updated: options?.dryRun ? planned.length : 0,
      productCodes: [...new Set(planned.map((row) => row.productCode))],
    }
  }

  const updated = await query<{ id: number }>(
    `UPDATE ops_email_nav_records AS e
     SET nav = v.nav
     FROM unnest($1::int[], $2::numeric[]) AS v(id, nav)
     WHERE e.id = v.id
       AND ABS(e.nav - e.cumulative_nav) < 0.001
     RETURNING e.id`,
    [planned.map((row) => row.id), planned.map((row) => row.nav)],
  )
  const updatedIds = new Set(updated.map((row) => Number(row.id)))
  const productCodes = [...new Set(
    planned.filter((row) => updatedIds.has(row.id)).map((row) => row.productCode),
  )]
  return { updated: updated.length, productCodes }
}

/** Rebuild detail caches so a fresh cache does not keep the hole these rows used to leave. */
export async function refreshDetailCachesAfterNavRepair(productCodes: string[]): Promise<number> {
  const codes = [...new Set(productCodes.map((code) => code.trim().toUpperCase()).filter(Boolean))]
  if (codes.length === 0) return 0
  const names = await query<{ beian_hao: string; product_name: string }>(
    `SELECT DISTINCT ON (UPPER(BTRIM(beian_hao)))
            UPPER(BTRIM(beian_hao)) AS beian_hao,
            BTRIM(product_name) AS product_name
     FROM (
       SELECT beian_hao, product_name FROM private_fund_info
       UNION ALL
       SELECT beian_hao, product_name FROM private_fund_info_bfl
     ) src
     WHERE UPPER(BTRIM(beian_hao)) = ANY($1::text[])
       AND NULLIF(BTRIM(product_name), '') IS NOT NULL
     ORDER BY UPPER(BTRIM(beian_hao)), product_name`,
    [codes],
  )
  const nameByCode = new Map(names.map((row) => [row.beian_hao, row.product_name]))
  const emailNames = await query<{ product_code: string; fund_name: string }>(
    `SELECT DISTINCT ON (UPPER(BTRIM(product_code)))
            UPPER(BTRIM(product_code)) AS product_code,
            BTRIM(fund_name) AS fund_name
     FROM ops_email_nav_records
     WHERE UPPER(BTRIM(product_code)) = ANY($1::text[])
       AND NULLIF(BTRIM(fund_name), '') IS NOT NULL
     ORDER BY UPPER(BTRIM(product_code)), id DESC`,
    [codes],
  )
  for (const row of emailNames) {
    if (!nameByCode.has(row.product_code)) nameByCode.set(row.product_code, row.fund_name)
  }

  const { refreshDetailNavCacheForFunds } = await import("@/lib/server/fund-detail-nav-cache-pg")
  const identities = codes.flatMap((code) => {
    const productName = nameByCode.get(code)
    if (!productName) return []
    return [{ beian_hao: code, product_name: productName }]
  })
  if (identities.length === 0) return 0
  const result = await refreshDetailNavCacheForFunds(identities, {
    concurrency: 3,
    label: "copied-cumulative-nav",
  })
  return result.updated
}
