/**
 * 首次入表 for 跟踪产品.
 *
 * The earliest Shanghai day this 备案号 was added to a tracking table, or
 * first fetched from email. See docs/tracking-pool-rules.md.
 *
 * Not ops_tracking_funds_list_cache.refreshed_at, and not the imported_at of
 * a later pool-sync insert when an older add or email row already exists.
 *
 * The page joins `ops_tracking_first_entry`, a snapshot of
 * {@link sqlTrackingFirstEntryByCode}. Recomputing that MIN on every list
 * request seq-scans email NAV (hundreds of thousands of rows) and, when the
 * planner nested-loops it, took ~17s. Refresh the snapshot from this SQL only.
 */

import { query, publicWithClient } from "@/lib/db"

const SHANGHAI_DAY = (col: string) => `(${col} AT TIME ZONE 'Asia/Shanghai')::date`

const MEMBERSHIP_SOURCES: Array<[table: string, code: string]> = [
  ["tracking_pool", "register_number"],
  ["selected_pool", "register_number"],
  ["core_pool", "register_number"],
  ["hy_tracking_pool", "register_number"],
  ["fof_mom_tracking", "register_number"],
  ["user_custom_pool", "register_number"],
  // Date source only. type6 stays off the 全部 membership union.
  ["type6_ops_team_full", "register_number"],
]

function membershipMin(table: string, code: string): string {
  return `
    SELECT UPPER(BTRIM(${code})) AS code,
           MIN(${SHANGHAI_DAY("imported_at")}) AS day
    FROM ${table}
    WHERE NULLIF(BTRIM(${code}), '') IS NOT NULL
    GROUP BY 1`
}

function emailMin(table: string): string {
  return `
    SELECT UPPER(BTRIM(product_code)) AS code,
           MIN(${SHANGHAI_DAY("created_at")}) AS day
    FROM ${table}
    WHERE NULLIF(BTRIM(product_code), '') IS NOT NULL
    GROUP BY 1`
}

/** One row per 备案号: MIN(day) across real adds and first email fetches. */
export function sqlTrackingFirstEntryByCode(): string {
  const parts = [
    ...MEMBERSHIP_SOURCES.map(([table, code]) => membershipMin(table, code)),
    emailMin("ops_email_nav_records"),
    emailMin("ops_email_valuation_records"),
  ]
  return `
    SELECT code, MIN(day) AS first_entry_date
    FROM (
      ${parts.join("\nUNION ALL\n")}
    ) first_entry_src
    WHERE code <> ''
    GROUP BY code`
}

const FIRST_ENTRY_TABLE = "ops_tracking_first_entry"
const REFRESH_TTL_MS = 10 * 60 * 1000

declare global {
  // eslint-disable-next-line no-var
  var _trackingFirstEntryTableReady: boolean | undefined
  // eslint-disable-next-line no-var
  var _trackingFirstEntryRefreshedAt: number | undefined
  // eslint-disable-next-line no-var
  var _trackingFirstEntryRefresh: Promise<void> | undefined
}

export async function ensureTrackingFirstEntryTable(): Promise<void> {
  if (global._trackingFirstEntryTableReady) return
  await query(`
    CREATE TABLE IF NOT EXISTS ${FIRST_ENTRY_TABLE} (
      code TEXT PRIMARY KEY,
      first_entry_date DATE NOT NULL
    )
  `)
  global._trackingFirstEntryTableReady = true
}

/** Replace the snapshot with the current MIN. Safe to run while the list is reading. */
export async function refreshTrackingFirstEntry(): Promise<void> {
  await ensureTrackingFirstEntryTable()
  await publicWithClient(async (client) => {
    await client.query("BEGIN")
    try {
      await client.query(
        `CREATE TEMP TABLE _fe_src ON COMMIT DROP AS ${sqlTrackingFirstEntryByCode()}`,
      )
      await client.query(`DELETE FROM _fe_src WHERE code = '' OR first_entry_date IS NULL`)
      await client.query(`
        INSERT INTO ${FIRST_ENTRY_TABLE} (code, first_entry_date)
        SELECT code, first_entry_date FROM _fe_src
        ON CONFLICT (code) DO UPDATE
          SET first_entry_date = EXCLUDED.first_entry_date
          WHERE ${FIRST_ENTRY_TABLE}.first_entry_date IS DISTINCT FROM EXCLUDED.first_entry_date
      `)
      await client.query(`
        DELETE FROM ${FIRST_ENTRY_TABLE} e
        WHERE NOT EXISTS (SELECT 1 FROM _fe_src s WHERE s.code = e.code)
      `)
      await client.query("COMMIT")
    } catch (err) {
      await client.query("ROLLBACK")
      throw err
    }
  })
  global._trackingFirstEntryRefreshedAt = Date.now()
}

export function scheduleTrackingFirstEntryRefresh(force = false): void {
  const refreshedAt = global._trackingFirstEntryRefreshedAt ?? 0
  if (!force && refreshedAt !== 0 && Date.now() - refreshedAt < REFRESH_TTL_MS) return
  if (global._trackingFirstEntryRefresh) return
  global._trackingFirstEntryRefresh = refreshTrackingFirstEntry()
    .catch((err) => {
      console.warn("[tracking-first-entry] refresh skipped:", err)
    })
    .finally(() => {
      global._trackingFirstEntryRefresh = undefined
    })
}

/**
 * List requests join the snapshot. Build it once when empty; otherwise refresh
 * in the background so a page view does not wait on the email scan.
 */
export async function ensureTrackingFirstEntryReady(): Promise<void> {
  await ensureTrackingFirstEntryTable()
  if (global._trackingFirstEntryRefreshedAt) {
    scheduleTrackingFirstEntryRefresh()
    return
  }
  const rows = await query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM ${FIRST_ENTRY_TABLE}`,
  )
  if (parseInt(rows[0]?.n ?? "0", 10) === 0) {
    if (global._trackingFirstEntryRefresh) {
      await global._trackingFirstEntryRefresh
      return
    }
    await refreshTrackingFirstEntry()
    return
  }
  global._trackingFirstEntryRefreshedAt = Date.now()
  scheduleTrackingFirstEntryRefresh(true)
}
