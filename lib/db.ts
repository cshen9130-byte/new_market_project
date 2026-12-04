import { Pool, types, type PoolClient } from "pg"
import { parseMomBookId, type MomBookId } from "@/lib/ma/mom-book"
import { ensureDevPostgresTunnel } from "@/lib/server/dev-prod-db-tunnel"
import { getMomBookPrefix, momBookAlsRun, scopeMomAccountQuery } from "@/lib/server/mom-sub-account"
import { getRiskSource, type RiskDataSource } from "@/lib/server/risk-data-source"

// DATE columns (OID 1082) come back from pg as JavaScript Date objects set to local
// midnight. On UTC+8 servers this shifts every date back one day when .toISOString()
// is called. Override the parser to keep DATE values as raw "YYYY-MM-DD" strings.
types.setTypeParser(1082, (val: string) => val)

// Singleton pool — reused across Next.js hot reloads in dev and across requests in prod.
declare global {
  // eslint-disable-next-line no-var
  var _pgPool: Pool | undefined
}

function makePool(): Pool {
  // statement_timeout prevents hung queries from blocking the app indefinitely.
  // connectionTimeoutMillis limits how long we wait to acquire a pool connection.
  const sharedOpts = {
    max:                      parseInt(process.env.DB_POOL_MAX || "20", 10),
    statement_timeout:        parseInt(process.env.DB_STATEMENT_TIMEOUT || "60000", 10),
    connectionTimeoutMillis:  10_000,   // 10 s to get a connection from the pool
    idleTimeoutMillis:        30_000,
  }
  const url = process.env.DATABASE_URL
  if (url) return new Pool({ connectionString: url, ...sharedOpts })
  return new Pool({
    host:     process.env.DB_HOST     || "localhost",
    port:     parseInt(process.env.DB_PORT || "5432"),
    database: process.env.DB_NAME     || "market_data",
    user:     process.env.DB_USER     || "market_user",
    password: process.env.DB_PASSWORD || "",
    ...sharedOpts,
  })
}

const pool: Pool = global._pgPool ?? (global._pgPool = makePool())

async function db(): Promise<Pool> {
  await ensureDevPostgresTunnel()
  return pool
}

/** Header fallback for routes that do not enter withMomCache. ALS already set wins. */
async function runInMomBook<T>(fn: () => Promise<T>): Promise<T> {
  if (getMomBookPrefix()) return fn()
  if ((await resolveSource()) !== "mom") return fn()
  let book: MomBookId | null = null
  try {
    const { headers } = await import("next/headers")
    const h = await headers()
    const parsed = parseMomBookId(h.get("x-mom-book"))
    if (parsed && parsed !== false) book = parsed
  } catch {
    // scripts and workers have no request headers
  }
  if (!book) return fn()
  return momBookAlsRun(book, fn)
}

async function resolveSource(): Promise<RiskDataSource> {
  if (getRiskSource() === "account") return "account"
  try {
    const { headers } = await import("next/headers")
    const h = await headers()
    if (h.get("x-risk-source") === "account") return "account"
  } catch {
    // not in a Next.js request (scripts, workers)
  }
  return "mom"
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, "\"\"")}"`
}

let accountRiskSchemaReady = false

/** Clone empty `mom_*` tables into `account_risk` so search_path does not fall through to MOM data. */
export async function ensureAccountRiskSchema(): Promise<void> {
  if (accountRiskSchemaReady) return
  await (await db()).query("CREATE SCHEMA IF NOT EXISTS account_risk")
  const tables = await (await db()).query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'mom_%'`,
  )
  for (const { tablename } of tables.rows) {
    const ident = quoteIdent(tablename)
    try {
      await (await db()).query(
        `CREATE TABLE IF NOT EXISTS account_risk.${ident} (LIKE public.${ident} INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)`,
      )
    } catch {
      // skip tables whose LIKE clone is unsupported; queries will error until import
    }
  }
  accountRiskSchemaReady = true
}

async function withSearchPathClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  if ((await resolveSource()) !== "account") {
    const client = await (await db()).connect()
    try {
      return await fn(client)
    } finally {
      client.release()
    }
  }
  await ensureAccountRiskSchema()
  const client = await (await db()).connect()
  try {
    await client.query("SET search_path TO account_risk, public")
    return await fn(client)
  } finally {
    try {
      await client.query("RESET search_path")
    } catch {
      // ignore
    }
    client.release()
  }
}

export async function query<T = Record<string, unknown>>(
  sql: string,
  params?: unknown[],
): Promise<T[]> {
  return runInMomBook(async () => {
    const scoped = scopeMomAccountQuery(sql, params)
    if ((await resolveSource()) !== "account") {
      const res = await (await db()).query(scoped.sql, scoped.params)
      return res.rows as T[]
    }
    return withSearchPathClient(async (client) => {
      const res = await client.query(scoped.sql, scoped.params)
      return res.rows as T[]
    })
  })
}

/** Like query() but returns the full QueryResult (rows, fields, rowCount, command). */
export async function rawQuery(
  sql: string,
  params?: unknown[],
) {
  return runInMomBook(async () => {
    const scoped = scopeMomAccountQuery(sql, params)
    if ((await resolveSource()) !== "account") {
      return (await db()).query(scoped.sql, scoped.params)
    }
    return withSearchPathClient((client) => client.query(scoped.sql, scoped.params))
  })
}

/**
 * Run a query directly against the pool, ALWAYS in the public schema.
 * Use this for DDL and DML that must never be affected by search_path overrides
 * (e.g. the CFMMC ETL which should always read/write public.cfmmc_* tables).
 */

/**
 * Borrow a pool client always targeting the public schema (no search_path override).
 * Optional statementTimeoutMs: 0 disables the pool-level timeout for long exports.
 */
export async function publicWithClient<T>(
  fn: (client: import("pg").PoolClient) => Promise<T>,
  opts?: { statementTimeoutMs?: number },
): Promise<T> {
  const client = await (await db()).connect()
  try {
    if (opts?.statementTimeoutMs === 0) {
      await client.query("SET statement_timeout = 0")
    } else if (opts?.statementTimeoutMs != null && Number.isFinite(opts.statementTimeoutMs)) {
      await client.query("SET statement_timeout = " + Math.max(0, Math.floor(opts.statementTimeoutMs)))
    }
    return await fn(client)
  } finally {
    try {
      await client.query("RESET statement_timeout")
    } catch {
      // ignore
    }
    client.release()
  }
}

export async function publicQuery(
  sql: string,
  params?: unknown[],
) {
  return (await db()).query(sql, params)
}

/**
 * Run a query with no statement timeout (bypasses the pool-level statement_timeout).
 * Use only for known long-running ETL queries that should not be bounded.
 */
export async function queryUnbounded<T = Record<string, unknown>>(
  sql: string,
  params?: unknown[],
): Promise<T[]> {
  const client = await (await db()).connect()
  try {
    if ((await resolveSource()) === "account") {
      await ensureAccountRiskSchema()
      await client.query("SET search_path TO account_risk, public")
    }
    await client.query("SET statement_timeout = 0")
    return runInMomBook(async () => {
      const scoped = scopeMomAccountQuery(sql, params)
      const res = await client.query(scoped.sql, scoped.params)
      return res.rows as T[]
    })
  } finally {
    try {
      await client.query("RESET search_path")
      await client.query("RESET statement_timeout")
    } catch {
      // ignore
    }
    client.release()
  }
}

/** Run work in a single Postgres transaction (BEGIN / COMMIT / ROLLBACK). */
export async function withTransaction<T>(
  fn: (txQuery: typeof query) => Promise<T>,
): Promise<T> {
  const client = await (await db()).connect()
  const txQuery = (async <R = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<R[]> => {
    return runInMomBook(async () => {
      const scoped = scopeMomAccountQuery(sql, params)
      const res = await client.query(scoped.sql, scoped.params)
      return res.rows as R[]
    })
  }) as typeof query
  try {
    await client.query("BEGIN")
    if ((await resolveSource()) === "account") {
      await ensureAccountRiskSchema()
      await client.query("SET LOCAL search_path TO account_risk, public")
    }
    const result = await fn(txQuery)
    await client.query("COMMIT")
    return result
  } catch (err) {
    try {
      await client.query("ROLLBACK")
    } catch {
      // ignore rollback errors
    }
    throw err
  } finally {
    try {
      await client.query("RESET search_path")
    } catch {
      // ignore
    }
    client.release()
  }
}

/** Format a pg DATE value (string "YYYY-MM-DD" or JS Date) to "YYYY-MM-DD" */
export function fmtIso(d: Date | string): string {
  if (typeof d === "string") return d.slice(0, 10)
  return d.toISOString().slice(0, 10)
}

/** Format a pg DATE value (string "YYYY-MM-DD" or JS Date) to "YYYYMMDD" */
export function fmtYmd(d: Date | string): string {
  if (typeof d === "string") return d.slice(0, 10).replace(/-/g, "")
  return d.toISOString().slice(0, 10).replace(/-/g, "")
}

/** pg returns NUMERIC columns as strings; parse to number or null safely */
export function n(v: unknown): number | null {
  if (v == null) return null
  const f = parseFloat(v as string)
  return isFinite(f) ? f : null
}
