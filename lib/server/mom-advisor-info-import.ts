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

/** A label-only workbook omits 规模变动. Keep the figures already stored for the same account. */
async function keepScaleWhenColumnMissing(
  client: PoolClient,
  rows: AdvisorImportRow[],
  columns: readonly string[],
): Promise<void> {
  const hasActual = columns.includes("规模实际变动") || columns.includes("规模变动")
  const hasExpected = columns.includes("规模预计变动")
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
): Promise<number> {
  return publicWithClient(async (client) => {
    await client.query("BEGIN")
    try {
      await ensureTable(client)
      await keepScaleWhenColumnMissing(client, rows, columns)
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
      await client.query("COMMIT")
      return inserted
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
