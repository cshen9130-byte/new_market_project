import type { PoolClient } from "pg"
import { publicWithClient } from "@/lib/db"
import type { AdvisorImportRow } from "@/lib/ma/mom-advisor-info-workbook"

const INSERT_COLUMNS = [
  "sheet_name",
  "row_number",
  "sector",
  "advisor_name",
  "account_code",
  "equity_wan",
  "warning_stop_loss",
  "background",
  "style",
  "cycle",
  "is_arbitrage",
  "main_strength",
  "region",
  "company",
  "product_preference",
  "scale_change_raw",
  "scale_change_amount",
  "scale_change_effective_date",
  "entry_date",
  "recommender",
  "internal_rating",
  "internal_score",
  "sub_sector",
  "expression",
  "years_experience",
  "initial_cooperation",
  "scale_expected_raw",
  "scale_development",
  "account_status",
  "source_file",
] as const

async function ensureTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.mom_advisor_info (
      id                           SERIAL PRIMARY KEY,
      sheet_name                   VARCHAR(100)    NOT NULL,
      row_number                   INTEGER         NOT NULL,
      sector                       VARCHAR(100),
      advisor_name                 VARCHAR(100)    NOT NULL,
      account_code                 VARCHAR(50)     NOT NULL,
      equity_wan                   NUMERIC(20, 2),
      warning_stop_loss            VARCHAR(100),
      background                   VARCHAR(100),
      style                        VARCHAR(255),
      cycle                        VARCHAR(100),
      is_arbitrage                 BOOLEAN,
      main_strength                VARCHAR(255),
      region                       VARCHAR(100),
      company                      VARCHAR(255),
      product_preference           VARCHAR(255),
      scale_change_raw             VARCHAR(100),
      scale_change_amount          NUMERIC(20, 2),
      scale_change_effective_date  DATE,
      imported_at                  TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
      entry_date                   DATE,
      recommender                  VARCHAR(100),
      internal_rating              VARCHAR(50),
      internal_score               VARCHAR(50),
      sub_sector                   VARCHAR(100),
      expression                   VARCHAR(100),
      years_experience             VARCHAR(100),
      initial_cooperation          VARCHAR(255),
      scale_expected_raw           VARCHAR(100),
      scale_development            VARCHAR(100),
      account_status               VARCHAR(20),
      source_file                  VARCHAR(200)
    )
  `)
  await client.query(`
    ALTER TABLE public.mom_advisor_info
      ADD COLUMN IF NOT EXISTS entry_date DATE,
      ADD COLUMN IF NOT EXISTS recommender VARCHAR(100),
      ADD COLUMN IF NOT EXISTS internal_rating VARCHAR(50),
      ADD COLUMN IF NOT EXISTS internal_score VARCHAR(50),
      ADD COLUMN IF NOT EXISTS sub_sector VARCHAR(100),
      ADD COLUMN IF NOT EXISTS expression VARCHAR(100),
      ADD COLUMN IF NOT EXISTS years_experience VARCHAR(100),
      ADD COLUMN IF NOT EXISTS initial_cooperation VARCHAR(255),
      ADD COLUMN IF NOT EXISTS scale_expected_raw VARCHAR(100),
      ADD COLUMN IF NOT EXISTS scale_development VARCHAR(100),
      ADD COLUMN IF NOT EXISTS account_status VARCHAR(20),
      ADD COLUMN IF NOT EXISTS source_file VARCHAR(200)
  `)
}

function rowValues(row: AdvisorImportRow, sheetName: string, sourceFile: string): unknown[] {
  return [
    sheetName,
    row.row_number,
    row.sector,
    row.advisor_name,
    row.account_code,
    row.equity_wan,
    row.warning_stop_loss,
    row.background,
    row.style,
    row.cycle,
    row.is_arbitrage,
    row.main_strength,
    row.region,
    row.company,
    row.product_preference,
    row.scale_change_raw,
    row.scale_change_amount,
    row.scale_change_effective_date,
    row.entry_date,
    row.recommender,
    row.internal_rating,
    row.internal_score,
    row.sub_sector,
    row.expression,
    row.years_experience,
    row.initial_cooperation,
    row.scale_expected_raw,
    row.scale_development,
    row.account_status,
    sourceFile,
  ]
}

const VERSIONS_TO_KEEP = 5

const DATA_COLUMNS = [...INSERT_COLUMNS, "imported_at"] as const

export class AdvisorInfoBackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AdvisorInfoBackupError"
  }
}

export interface AdvisorInfoBackup {
  versionId: number
  backedUpAt: string
  sourceFile: string | null
  rowCount: number
}

export interface AdvisorBackupStatus {
  kept: number
  currentRowCount: number
  currentSourceFile: string | null
  previous: AdvisorInfoBackup | null
}

async function ensureVersionTables(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.mom_advisor_info_version (
      version_id    SERIAL PRIMARY KEY,
      backed_up_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
      source_file   VARCHAR(200),
      row_count     INTEGER      NOT NULL,
      kind          VARCHAR(20)  NOT NULL
    )
  `)
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.mom_advisor_info_version_row (
      version_id                   INTEGER         NOT NULL REFERENCES public.mom_advisor_info_version(version_id) ON DELETE CASCADE,
      sheet_name                   VARCHAR(100)    NOT NULL,
      row_number                   INTEGER         NOT NULL,
      sector                       VARCHAR(100),
      advisor_name                 VARCHAR(100)    NOT NULL,
      account_code                 VARCHAR(50)     NOT NULL,
      equity_wan                   NUMERIC(20, 2),
      warning_stop_loss            VARCHAR(100),
      background                   VARCHAR(100),
      style                        VARCHAR(255),
      cycle                        VARCHAR(100),
      is_arbitrage                 BOOLEAN,
      main_strength                VARCHAR(255),
      region                       VARCHAR(100),
      company                      VARCHAR(255),
      product_preference           VARCHAR(255),
      scale_change_raw             VARCHAR(100),
      scale_change_amount          NUMERIC(20, 2),
      scale_change_effective_date  DATE,
      entry_date                   DATE,
      recommender                  VARCHAR(100),
      internal_rating              VARCHAR(50),
      internal_score               VARCHAR(50),
      sub_sector                   VARCHAR(100),
      expression                   VARCHAR(100),
      years_experience             VARCHAR(100),
      initial_cooperation          VARCHAR(255),
      scale_expected_raw           VARCHAR(100),
      scale_development            VARCHAR(100),
      account_status               VARCHAR(20),
      source_file                  VARCHAR(200),
      imported_at                  TIMESTAMPTZ     NOT NULL
    )
  `)
}

function fingerprintSql(fromSql: string): string {
  return `
    SELECT md5(COALESCE(string_agg(line, E'\\n' ORDER BY line), '')) AS fp
    FROM (
      SELECT concat_ws('|',
        lower(btrim(account_code)),
        btrim(advisor_name),
        COALESCE(sector, ''),
        COALESCE(sub_sector, ''),
        COALESCE(style, ''),
        COALESCE(equity_wan::text, ''),
        COALESCE(account_status, ''),
        COALESCE(warning_stop_loss, ''),
        COALESCE(product_preference, ''),
        COALESCE(scale_change_raw, ''),
        COALESCE(scale_expected_raw, ''),
        COALESCE(entry_date::text, ''),
        COALESCE(company, ''),
        COALESCE(source_file, ''),
        row_number::text
      ) AS line
      FROM ${fromSql}
    ) lines
  `
}

async function tableFingerprint(client: PoolClient, fromSql: string, params: unknown[] = []): Promise<string> {
  const result = await client.query<{ fp: string }>(fingerprintSql(fromSql), params)
  return result.rows[0]?.fp ?? ""
}

async function pruneAdvisorVersions(client: PoolClient): Promise<void> {
  await client.query(
    `DELETE FROM public.mom_advisor_info_version
     WHERE version_id NOT IN (
       SELECT version_id FROM (
         SELECT version_id
         FROM public.mom_advisor_info_version
         ORDER BY backed_up_at DESC, version_id DESC
         LIMIT $1
       ) recent
       UNION
       SELECT version_id FROM (
         SELECT version_id
         FROM public.mom_advisor_info_version
         WHERE kind = 'import'
         ORDER BY backed_up_at DESC, version_id DESC
         LIMIT 1
       ) latest_import
     )`,
    [VERSIONS_TO_KEEP],
  )
}

/** Copy the live roster into a version. Skips an empty table and a copy identical to the newest import snapshot. */
async function snapshotLiveAdvisorInfo(
  client: PoolClient,
  kind: "import" | "displaced",
): Promise<AdvisorInfoBackup | null> {
  const countResult = await client.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM public.mom_advisor_info`)
  const rowCount = countResult.rows[0]?.n ?? 0
  if (rowCount === 0) return null

  const liveFp = await tableFingerprint(client, "public.mom_advisor_info")
  const newest = await client.query<{ version_id: number }>(
    `SELECT version_id
     FROM public.mom_advisor_info_version
     WHERE kind = 'import'
     ORDER BY backed_up_at DESC, version_id DESC
     LIMIT 1`,
  )
  const newestId = newest.rows[0]?.version_id
  if (newestId != null) {
    const newestFp = await tableFingerprint(
      client,
      "public.mom_advisor_info_version_row WHERE version_id = $1",
      [newestId],
    )
    if (newestFp === liveFp) return null
  }

  const header = await client.query<{
    version_id: number
    backed_up_at: string
    source_file: string | null
    row_count: number
  }>(
    `INSERT INTO public.mom_advisor_info_version (source_file, row_count, kind)
     SELECT MAX(source_file), $1, $2 FROM public.mom_advisor_info
     RETURNING version_id,
               to_char(backed_up_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') AS backed_up_at,
               source_file,
               row_count`,
    [rowCount, kind],
  )
  const saved = header.rows[0]
  if (!saved) return null
  await client.query(
    `INSERT INTO public.mom_advisor_info_version_row (version_id, ${DATA_COLUMNS.join(",")})
     SELECT $1, ${DATA_COLUMNS.join(",")} FROM public.mom_advisor_info`,
    [saved.version_id],
  )
  return {
    versionId: saved.version_id,
    backedUpAt: saved.backed_up_at,
    sourceFile: saved.source_file,
    rowCount: saved.row_count,
  }
}

/** A label-only workbook omits 规模变动. Keep the figures already stored for the same account. */
async function keepScaleWhenColumnMissing(
  client: PoolClient,
  rows: AdvisorImportRow[],
  columns: readonly string[],
): Promise<void> {
  const present = new Set(columns)
  const hasActual = ["规模实际变动", "实际规模变动", "规模变动", "实际变动", "scale_change_raw"].some((name) => present.has(name))
  const hasExpected = ["规模预计变动", "预计规模变动", "预计变动", "scale_expected_raw"].some((name) => present.has(name))
  if (hasActual && hasExpected) return
  const previous = await client.query<{
    account_code: string
    scale_change_raw: string | null
    scale_change_amount: string | null
    scale_change_effective_date: string | null
    scale_expected_raw: string | null
  }>(
    `SELECT account_code, scale_change_raw, scale_change_amount::text AS scale_change_amount,
            scale_change_effective_date::text AS scale_change_effective_date, scale_expected_raw
     FROM public.mom_advisor_info`,
  )
  const byAccount = new Map(previous.rows.map((row) => [row.account_code.trim().toLowerCase(), row]))
  for (const row of rows) {
    const old = byAccount.get(row.account_code.trim().toLowerCase())
    if (!old) continue
    if (!hasActual) {
      row.scale_change_raw = old.scale_change_raw
      row.scale_change_amount = old.scale_change_amount == null ? null : Number(old.scale_change_amount)
      row.scale_change_effective_date = old.scale_change_effective_date
    }
    if (!hasExpected) row.scale_expected_raw = old.scale_expected_raw
  }
}

export async function replaceMomAdvisorInfo(
  rows: AdvisorImportRow[],
  sheetName: string,
  sourceFile: string,
  columns: readonly string[] = [],
): Promise<{ inserted: number; backup: AdvisorInfoBackup | null }> {
  return publicWithClient(async (client) => {
    await client.query("BEGIN")
    try {
      await ensureTable(client)
      await ensureVersionTables(client)
      await keepScaleWhenColumnMissing(client, rows, columns)
      const backup = await snapshotLiveAdvisorInfo(client, "import")
      await client.query("TRUNCATE TABLE public.mom_advisor_info")
      const chunkSize = 40
      let inserted = 0
      for (let start = 0; start < rows.length; start += chunkSize) {
        const chunk = rows.slice(start, start + chunkSize)
        const placeholders: string[] = []
        const values: unknown[] = []
        let parameterIndex = 1
        for (const row of chunk) {
          const slots = INSERT_COLUMNS.map(() => `$${parameterIndex++}`)
          placeholders.push(`(${slots.join(",")})`)
          values.push(...rowValues(row, sheetName, sourceFile))
        }
        await client.query(
          `INSERT INTO public.mom_advisor_info (${INSERT_COLUMNS.join(",")}) VALUES ${placeholders.join(",")}`,
          values,
        )
        inserted += chunk.length
      }
      await pruneAdvisorVersions(client)
      await client.query("COMMIT")
      return { inserted, backup }
    } catch (error) {
      try {
        await client.query("ROLLBACK")
      } catch {
        // ignore
      }
      throw error
    }
  })
}

async function readBackupStatus(client: PoolClient): Promise<AdvisorBackupStatus> {
  await ensureTable(client)
  await ensureVersionTables(client)
  const current = await client.query<{ n: number; source_file: string | null }>(
    `SELECT COUNT(*)::int AS n, MAX(source_file) AS source_file FROM public.mom_advisor_info`,
  )
  const liveFp = await tableFingerprint(client, "public.mom_advisor_info")
  const versions = await client.query<{
    version_id: number
    backed_up_at: string
    source_file: string | null
    row_count: number
  }>(
    `SELECT version_id,
            to_char(backed_up_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI') AS backed_up_at,
            source_file,
            row_count
     FROM public.mom_advisor_info_version
     WHERE kind = 'import'
     ORDER BY backed_up_at DESC, version_id DESC
     LIMIT $1`,
    [VERSIONS_TO_KEEP],
  )
  let previous: AdvisorInfoBackup | null = null
  for (const version of versions.rows) {
    const fp = await tableFingerprint(
      client,
      "public.mom_advisor_info_version_row WHERE version_id = $1",
      [version.version_id],
    )
    if (fp === liveFp) continue
    previous = {
      versionId: version.version_id,
      backedUpAt: version.backed_up_at,
      sourceFile: version.source_file,
      rowCount: version.row_count,
    }
    break
  }
  const kept = await client.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM public.mom_advisor_info_version`)
  return {
    kept: kept.rows[0]?.n ?? 0,
    currentRowCount: current.rows[0]?.n ?? 0,
    currentSourceFile: current.rows[0]?.source_file ?? null,
    previous,
  }
}

export async function getAdvisorInfoBackupStatus(): Promise<AdvisorBackupStatus> {
  return publicWithClient(async (client) => readBackupStatus(client))
}

/** Save the current live roster if it is not already the newest backup. */
export async function keepCurrentAdvisorInfoBackup(): Promise<AdvisorInfoBackup | null> {
  return publicWithClient(async (client) => {
    await client.query("BEGIN")
    try {
      await ensureTable(client)
      await ensureVersionTables(client)
      const backup = await snapshotLiveAdvisorInfo(client, "import")
      await pruneAdvisorVersions(client)
      await client.query("COMMIT")
      return backup
    } catch (error) {
      try {
        await client.query("ROLLBACK")
      } catch {
        // ignore
      }
      throw error
    }
  })
}

export async function restorePreviousAdvisorInfo(): Promise<AdvisorInfoBackup> {
  return publicWithClient(async (client) => {
    await client.query("BEGIN")
    try {
      await ensureTable(client)
      await ensureVersionTables(client)
      const status = await readBackupStatus(client)
      const target = status.previous
      if (!target) {
        throw new AdvisorInfoBackupError("当前已经是最近的备份，没有需要恢复的上一版")
      }
      await snapshotLiveAdvisorInfo(client, "displaced")
      await client.query("TRUNCATE TABLE public.mom_advisor_info")
      await client.query(
        `INSERT INTO public.mom_advisor_info (${DATA_COLUMNS.join(",")})
         SELECT ${DATA_COLUMNS.join(",")}
         FROM public.mom_advisor_info_version_row
         WHERE version_id = $1`,
        [target.versionId],
      )
      await pruneAdvisorVersions(client)
      await client.query("COMMIT")
      return target
    } catch (error) {
      try {
        await client.query("ROLLBACK")
      } catch {
        // ignore
      }
      throw error
    }
  })
}
