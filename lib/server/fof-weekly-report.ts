import { execFile } from "child_process"
import { createHash, randomUUID } from "crypto"
import { existsSync, readFileSync, statSync } from "fs"
import { mkdir, readFile, readdir, writeFile } from "fs/promises"
import path from "path"
import { promisify } from "util"
import { query } from "@/lib/db"
import {
  getCustomFundByCode, type CustomFundRecord,
  listAllCustomFundRecords,
} from "@/lib/server/custom-funds"
import { loadResolvedFundStrategies } from "@/lib/server/fund-strategy-resolve"
import { listCustomFundNavRows } from "@/lib/server/custom-fund-nav"
import { generateCustomFundNavFromRule } from "@/lib/server/custom-fund-nav-generate"
import { getCustomFundNavGenerationRule } from "@/lib/server/custom-fund-nav-rules"
import type { LegacyNavRow } from "@/lib/server/email-nav-query"
import {
  loadBenchmarkForNavDates,
  resolveFofWeeklyBenchmark,
  type FofWeeklyBenchmarkKey,
} from "@/lib/server/fof-weekly-benchmark"
import { lookupAmacFundMetadata } from "@/lib/server/amac-fund-metadata"
import {
  loadBasicinfoTrackByBeianKeys,
  resolveFundElementsBeianKeys,
} from "@/lib/server/fund-elements-lookup"
import { loadFundNavRange, resolveFundNames } from "@/lib/server/fund-nav-series"
import { getFundValuationAllocation } from "@/lib/server/fund-valuation-allocation"
import { lookupManagedProductOverride, resolveManagedProductBeian } from "@/lib/server/managed-product-beian"
import { sanitizeBeianCode } from "@/lib/server/sanitize-beian-code"
import { analyzeNavWorkbook } from "@/lib/server/nav-cleaner"
import { isValuationCashHoldingName } from "@/lib/valuation-holding-display-name"

const execFileAsync = promisify(execFile)
const REPORT_TMP_ROOT = path.join(process.cwd(), ".tmp", "fof-weekly-reports")
const SCRIPT_DIR = path.join(process.cwd(), "haitai_week_report")
const SCRIPT_PATH = path.join(SCRIPT_DIR, "generate_fof_weekly_report.py")
const BUNDLED_CN_FONT = path.join(SCRIPT_DIR, "fonts", "NotoSansSC-Regular.otf")
const BUNDLED_FOF_NAV_BY_BEIAN: Record<string, string> = {
  SBPU97: "低波稳健FOF 1号合并净值.xlsx",
}

function isLikelyValidFontFile(filePath: string): boolean {
  try {
    const stat = statSync(filePath)
    return stat.isFile() && stat.size >= 100_000
  } catch {
    return false
  }
}

function resolveReportFontEnv(): Record<string, string> {
  const configured = process.env.FOF_REPORT_FONT_PATH?.trim()
  if (configured && isLikelyValidFontFile(configured)) {
    return { FOF_REPORT_FONT_PATH: configured }
  }
  if (isLikelyValidFontFile(BUNDLED_CN_FONT)) {
    return { FOF_REPORT_FONT_PATH: BUNDLED_CN_FONT }
  }
  return {}
}

export type FofWeeklyNavFrequency = "daily" | "weekly" | "monthly"

export const FOF_WEEKLY_NAV_FREQUENCY_OPTIONS: Array<{ value: FofWeeklyNavFrequency; label: string }> = [
  { value: "weekly", label: "周频" },
  { value: "daily", label: "日频" },
  { value: "monthly", label: "月频" },
]

export type FofWeeklyReportVariant = "curve" | "holdings" | "longview"
export type FofWeeklyReportKind = "weekly" | "holding" | "monthly"


export type FofWeeklyStrategySlice = {
  name: string
  value: number
}

export type FofWeeklyReportRequest = {
  product_name: string
  beian_hao?: string
  week_begin?: string
  week_end: string
  report_title?: string
  product_tagline?: string
  benchmark_key?: string
  nav_frequency?: FofWeeklyNavFrequency
  /** curve = 超额版. holdings = 持仓版. longview = 长观点版. */
  report_variant?: FofWeeklyReportVariant
  /** weekly = 产品周报 (default). holding = 持有期报告. monthly = 产品月报. */
  report_kind?: FofWeeklyReportKind
  /** Replaces 本周要点「市场环境」 on the holdings template. */
  manager_view?: string
  /** Pre-assigned id for async jobs (status polling). */
  reportId?: string
}

export type FofWeeklyJobPhase = "pending" | "running" | "done" | "error"

export type FofWeeklyJobStatus = {
  status: FofWeeklyJobPhase
  error?: string
  reportId: string
  updatedAt: string
  result?: FofWeeklyReportResult
}

function normalizeNavFrequency(value: string | undefined): FofWeeklyNavFrequency {
  const freq = (value ?? "weekly").trim().toLowerCase()
  if (freq === "daily" || freq === "monthly") return freq
  return "weekly"
}

function normalizeReportVariant(value: string | undefined): FofWeeklyReportVariant {
  const variant = (value ?? "").trim().toLowerCase()
  if (variant === "holdings" || variant === "longview") return variant
  return "curve"
}

function normalizeReportKind(value: string | undefined): FofWeeklyReportKind {
  const kind = (value ?? "").trim().toLowerCase()
  if (kind === "holding" || kind === "monthly") return kind
  return "weekly"
}

function managerViewLimit(variant: FofWeeklyReportVariant): number {
  return variant === "longview" ? 2400 : 800
}

function clipManagerView(value: string | undefined, variant: FofWeeklyReportVariant): string {
  return (value ?? "").replace(/\u0000/g, "").trim().slice(0, managerViewLimit(variant))
}

type PieHolding = {
  fundName: string
  rowKind: string
  valuationCode: string | null
  beianHao: string | null
  fundStrategy: string | null
  strategyL2: string | null
  marketValue: number
}

/** Same fund-row filter as the valuation page 二级策略 pie. */
function isPieStockRow(row: PieHolding): boolean {
  if (/ETF/u.test(row.fundName)) return false
  if (row.rowKind === "stock") return true
  if (row.rowKind === "fund_or_stock") {
    const code = (row.valuationCode ?? "").replace(/\.(SZ|SH|BJ)$/i, "").trim()
    if (/^\d{6}$/.test(code)) return true
    if (!row.valuationCode && !row.beianHao) return true
  }
  return false
}

function isPieCashRow(row: PieHolding): boolean {
  if (["bank_deposit", "settlement_reserve", "margin_deposit", "payable", "clearing"].includes(row.rowKind)) {
    return true
  }
  return isValuationCashHoldingName(row.fundName)
}

export function aggregateStrategyL2Slices(rows: PieHolding[]): FofWeeklyStrategySlice[] {
  const totals = new Map<string, number>()
  for (const row of rows) {
    if (isPieStockRow(row) || isPieCashRow(row)) continue
    if (!(row.marketValue > 0)) continue
    const fromPath = (row.fundStrategy ?? "")
      .split("/")
      .map((part) => part.trim())
      .filter(Boolean)
    const name = row.strategyL2?.trim() || fromPath[1] || "未配置"
    totals.set(name, (totals.get(name) ?? 0) + row.marketValue)
  }
  return [...totals.entries()]
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value)
}

async function loadStrategyL2Pie(beianHao: string): Promise<{
  slices: FofWeeklyStrategySlice[]
  valuationDate: string | null
}> {
  const allocation = await getFundValuationAllocation(beianHao, "major")
  const slices = aggregateStrategyL2Slices(allocation.fund_holdings ?? [])
  const valuationDate = allocation.valuation_date?.slice(0, 10) ?? null
  return {
    slices,
    valuationDate: /^\d{4}-\d{2}-\d{2}$/.test(valuationDate ?? "") ? valuationDate : null,
  }
}

/** Old curve-report default. It labeled every product as 强势股, including FOF. */
const LEGACY_STRONG_STOCK_TAGLINE = "低波动 · 稳健运作 · 强势股策略"

/** Short phrase for the header tagline and 本周/本月要点. FOF products stay FOF. */
export function reportStrategyPhrase(
  productNames: Array<string | null | undefined>,
  levels: Array<string | null | undefined>,
): string {
  const names = productNames.map((value) => value?.trim() ?? "").filter(Boolean)
  const values = levels.map((value) => value?.trim() ?? "").filter((value) => value && value !== "未分类")
  if (names.some((name) => /fof/i.test(name)) || values.some((value) => /fof/i.test(value))) {
    return "FOF策略"
  }
  const specific = [...values].reverse().find(Boolean)
  if (!specific) return "策略"
  return specific.endsWith("策略") ? specific : `${specific}策略`
}

function isoInceptionDay(value: string | null | undefined): string | null {
  const day = value?.slice(0, 10) ?? ""
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null
}

/**
 * Same date the product page shows as 产品成立时间:
 * private_fund_info, then 产品要素, then the AMAC establish date.
 */
export async function resolveProductPageInceptionDate(
  beianHao: string,
  productName?: string | null,
): Promise<string | null> {
  const code = beianHao.trim()
  if (!code) return null

  try {
    const infoRows = await query<{ inception_date: string | null }>(
      `SELECT inception_date::text AS inception_date
       FROM private_fund_info
       WHERE UPPER(BTRIM(beian_hao)) = UPPER($1)
         AND inception_date IS NOT NULL
       LIMIT 1`,
      [code],
    )
    const infoDate = isoInceptionDay(infoRows[0]?.inception_date)
    if (infoDate) return infoDate
  } catch (err) {
    console.warn("[fof-weekly-report] private_fund_info inception lookup failed:", err)
  }

  try {
    const keys = await resolveFundElementsBeianKeys(code, productName)
    const trackRows = await loadBasicinfoTrackByBeianKeys<{ inception_date: string | null }>(
      keys,
      `SELECT inception_date::text AS inception_date FROM basicinfo_bfl_track`,
    )
    for (const row of trackRows) {
      const day = isoInceptionDay(row.inception_date)
      if (day) return day
    }
  } catch (err) {
    console.warn("[fof-weekly-report] product-element inception lookup failed:", err)
  }

  try {
    const amac = await lookupAmacFundMetadata(code)
    const amacDate = isoInceptionDay(amac?.establish_date)
    if (amacDate) return amacDate
  } catch (err) {
    console.warn("[fof-weekly-report] AMAC inception lookup failed:", err)
  }

  return null
}

/** 低波 / 中波 / 高波 → header slogan band. */
export type ReportVolBand = "低波动" | "中波动" | "高波动"

export const REPORT_VOL_BAND_OPTIONS: ReportVolBand[] = ["低波动", "中波动", "高波动"]

const VOL_TAG_TO_BAND: Record<string, ReportVolBand> = {
  低波: "低波动",
  低波动: "低波动",
  中波: "中波动",
  中波动: "中波动",
  高波: "高波动",
  高波动: "高波动",
}

export function volBandFromProductTags(tags: Array<string | null | undefined>): ReportVolBand | null {
  for (const raw of tags) {
    const key = (raw ?? "").trim()
    const band = VOL_TAG_TO_BAND[key]
    if (band) return band
  }
  return null
}

export function buildReportTagline(volBand: ReportVolBand, strategyPhrase: string): string {
  const phrase = (strategyPhrase || "策略").trim() || "策略"
  return `${volBand} · 稳健运作 · ${phrase}`
}

export function reportProductTagline(strategyPhrase: string, override?: string | null): string {
  const custom = override?.trim() ?? ""
  if (custom && custom !== LEGACY_STRONG_STOCK_TAGLINE) return custom
  return buildReportTagline("低波动", strategyPhrase)
}

/** Prefer explicit override, else ops_fund_tags 低/中/高波, else 低波动. */
export async function resolveReportProductTagline(
  beianHao: string,
  strategyPhrase: string,
  override?: string | null,
): Promise<string> {
  const custom = override?.trim() ?? ""
  if (custom && custom !== LEGACY_STRONG_STOCK_TAGLINE) return custom

  const code = beianHao.trim()
  if (code) {
    try {
      const rows = await query<{ tag_name: string }>(
        `SELECT tag_name
         FROM ops_fund_tags
         WHERE UPPER(BTRIM(beian_hao)) = UPPER($1)
         ORDER BY created_at ASC`,
        [code],
      )
      const fromTags = volBandFromProductTags(rows.map((r) => r.tag_name))
      if (fromTags) return buildReportTagline(fromTags, strategyPhrase)
    } catch (err) {
      console.warn("[fof-weekly-report] vol-band tag lookup failed:", err)
    }
    // Known product default when tags are missing (金舆凯玺二号).
    if (code.toUpperCase() === "SGM223") {
      return buildReportTagline("中波动", strategyPhrase)
    }
  }
  return buildReportTagline("低波动", strategyPhrase)
}

export async function resolveReportStrategyPhrase(
  beianHao: string,
  productNames: Array<string | null | undefined>,
  customFund?: CustomFundRecord | null,
): Promise<string> {
  if (customFund) {
    const team = [customFund.team_strategy_l1, customFund.team_strategy_l2, customFund.team_strategy_l3]
    const platform = [
      customFund.platform_strategy_l1,
      customFund.platform_strategy_l2,
      customFund.platform_strategy_l3,
    ]
    const levels = team.some((value) => value?.trim()) ? team : platform
    return reportStrategyPhrase([...productNames, customFund.product_name], levels)
  }
  try {
    const resolved = await loadResolvedFundStrategies(beianHao)
    return reportStrategyPhrase(
      [...productNames, resolved.product_name],
      [resolved.team.l1, resolved.team.l2, resolved.team.l3],
    )
  } catch (err) {
    console.warn("[fof-weekly-report] strategy lookup failed:", err)
    return reportStrategyPhrase(productNames, [])
  }
}

export type FofWeeklyReportResult = {
  reportId: string
  reportTitle: string
  weekStart: string
  weekEnd: string
  dataEnd: string
  pngFileName: string
  pdfFileName: string
}

type PythonInvocation = {
  executable: string
  prefixArgs: string[]
}

function pushPythonCandidate(out: PythonInvocation[], executable: string, prefixArgs: string[] = []) {
  if (!executable) return
  // Allow bare names like "python3" / "py" (resolved via PATH) without existsSync.
  if (executable.includes("/") || executable.includes("\\") || executable.endsWith(".exe")) {
    if (!existsSync(executable)) return
  }
  if (out.some((item) => item.executable === executable && item.prefixArgs.join(" ") === prefixArgs.join(" "))) {
    return
  }
  out.push({ executable, prefixArgs })
}

/**
 * Candidate order matches settlement reports + PM2 config:
 *   1. PYTHON_EXE / PYTHON_EXECUTABLE (ecosystem.config.js)
 *   2. Project root .venv
 *   3. Script-local haitai_week_report/.venv (often missing)
 */
function listPythonCandidates(scriptDir: string): PythonInvocation[] {
  const cwd = process.cwd()
  const out: PythonInvocation[] = []

  for (const key of ["PYTHON_EXE", "PYTHON_EXECUTABLE"] as const) {
    pushPythonCandidate(out, process.env[key] ?? "")
  }

  if (process.platform === "win32") {
    pushPythonCandidate(out, path.join(cwd, ".venv", "Scripts", "python.exe"))
    pushPythonCandidate(out, path.join(scriptDir, ".venv", "Scripts", "python.exe"))
    const localAppData = process.env.LOCALAPPDATA ?? ""
    pushPythonCandidate(out, path.join(localAppData, "Programs", "Python", "Launcher", "py.exe"), ["-3"])
    pushPythonCandidate(out, path.join(process.env.SystemRoot ?? "C:\\Windows", "py.exe"), ["-3"])
  } else {
    pushPythonCandidate(out, path.join(cwd, ".venv", "bin", "python3"))
    pushPythonCandidate(out, path.join(cwd, ".venv", "bin", "python"))
    pushPythonCandidate(out, path.join(scriptDir, ".venv", "bin", "python3"))
    pushPythonCandidate(out, path.join(scriptDir, ".venv", "bin", "python"))
  }

  return out
}

async function appendPathPythonCandidates(out: PythonInvocation[]): Promise<void> {
  if (process.platform !== "win32") return
  try {
    const { stdout } = await execFileAsync("where.exe", ["py"], { timeout: 5000 })
    for (const line of stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      pushPythonCandidate(out, line, ["-3"])
    }
  } catch {
    /* ignore */
  }
  try {
    const { stdout } = await execFileAsync("where.exe", ["python"], { timeout: 5000 })
    for (const line of stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
      if (line.toLowerCase().includes("windowsapps")) continue
      pushPythonCandidate(out, line)
    }
  } catch {
    /* ignore */
  }
}

/** Cold matplotlib import can be slow under load; akshare must not gate generation. */
const PYTHON_DEPS_PROBE_TIMEOUT_MS = 60_000

let cachedPython: PythonInvocation | null = null
const PYTHON_CACHE_FILE = path.join(process.cwd(), ".tmp", "fof-weekly-python.json")

function loadCachedPythonFromDisk(): PythonInvocation | null {
  try {
    if (!existsSync(PYTHON_CACHE_FILE)) return null
    const parsed = JSON.parse(readFileSync(PYTHON_CACHE_FILE, "utf8")) as PythonInvocation
    if (!parsed?.executable || !existsSync(parsed.executable)) return null
    return {
      executable: parsed.executable,
      prefixArgs: Array.isArray(parsed.prefixArgs) ? parsed.prefixArgs : [],
    }
  } catch {
    return null
  }
}

async function persistPythonCache(invocation: PythonInvocation): Promise<void> {
  try {
    await mkdir(path.dirname(PYTHON_CACHE_FILE), { recursive: true })
    await writeFile(PYTHON_CACHE_FILE, JSON.stringify(invocation), "utf8")
  } catch {
    /* ignore cache write failures */
  }
}

async function pythonHasReportDeps(invocation: PythonInvocation): Promise<boolean> {
  try {
    // Do NOT import akshare here — its cold import + optional network init often stalls
    // report generation for minutes. Benchmark data is injected from Node/DB into the CSV.
    await execFileAsync(
      invocation.executable,
      [...invocation.prefixArgs, "-c", "import pandas, matplotlib, openpyxl"],
      { timeout: PYTHON_DEPS_PROBE_TIMEOUT_MS },
    )
    return true
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const stderr = typeof (err as { stderr?: string }).stderr === "string" ? (err as { stderr: string }).stderr : ""
    console.warn(
      "[fof-weekly-report] Python deps probe failed:",
      invocation.executable,
      (stderr || msg).slice(0, 500),
    )
    return false
  }
}

function pythonDepsInstallHint(): string {
  if (process.platform === "win32") {
    return "py -3 -m pip install -r haitai_week_report/requirements.txt"
  }
  return "bash scripts/deploy/setup-haitai-week-report.sh"
}

async function findPython(scriptDir: string): Promise<PythonInvocation> {
  // Reuse a successful probe for this process / across restarts via disk cache.
  if (cachedPython) return cachedPython
  const fromDisk = loadCachedPythonFromDisk()
  if (fromDisk && (await pythonHasReportDeps(fromDisk))) {
    cachedPython = fromDisk
    return fromDisk
  }

  const candidates = listPythonCandidates(scriptDir)
  await appendPathPythonCandidates(candidates)

  const tried: string[] = []
  for (const candidate of candidates) {
    tried.push(
      candidate.prefixArgs.length
        ? `${candidate.executable} ${candidate.prefixArgs.join(" ")}`
        : candidate.executable,
    )
    if (await pythonHasReportDeps(candidate)) {
      cachedPython = candidate
      void persistPythonCache(candidate)
      return candidate
    }
  }

  // PATH fallback must not go through existsSync("python3") — that always fails.
  const pathFallback: PythonInvocation =
    process.platform === "win32"
      ? { executable: "py", prefixArgs: ["-3"] }
      : { executable: "python3", prefixArgs: [] }
  tried.push(
    pathFallback.prefixArgs.length
      ? `${pathFallback.executable} ${pathFallback.prefixArgs.join(" ")}`
      : pathFallback.executable,
  )
  if (await pythonHasReportDeps(pathFallback)) {
    cachedPython = pathFallback
    void persistPythonCache(pathFallback)
    return pathFallback
  }

  cachedPython = null
  throw new Error(
    `Python 报告依赖未安装，请在项目目录执行: ${pythonDepsInstallHint()}${tried.length ? `（已尝试: ${[...new Set(tried)].join(", ")}）` : ""}`,
  )
}


/** Exact custom-fund match only — soft includes would map 荣熙共赢 → 荣熙共赢同策略. */
function resolveReportCustomFund(
  beianHao: string | null | undefined,
  productName: string,
): CustomFundRecord | null {
  const byCode = beianHao ? getCustomFundByCode(beianHao) : null
  if (byCode) return byCode
  const name = productName.trim()
  if (!name) return null
  return listAllCustomFundRecords().find((f) => f.product_name.trim() === name) ?? null
}

export async function resolveProductBeianHao(product_name: string, beian_hao?: string): Promise<string> {
  const name = product_name.trim()
  const hintRaw = (beian_hao || "").trim()

  // Custom-fund serials (380001…) must win before managed name overrides, otherwise
  // extras like 荣熙共赢同策略 get collapsed into 荣熙共赢 → SBNX55.
  if (hintRaw) {
    const byHintCode = getCustomFundByCode(hintRaw)
    if (byHintCode?.product_code) return byHintCode.product_code
  }

  // Exact managed override only (no soft includes).
  const exactManaged = lookupManagedProductOverride(name)
  if (exactManaged && exactManaged.product_name.replace(/\s+/g, "") === name.replace(/\s+/g, "")) {
    return exactManaged.beian_hao
  }

  const sanitizedHint = sanitizeBeianCode(beian_hao, name)
  if (sanitizedHint) {
    if (getCustomFundByCode(sanitizedHint)) return sanitizedHint
    return sanitizedHint
  }

  // Exact custom-fund name (avoid soft includes stealing managed short names).
  const exactCustom = listAllCustomFundRecords().find((f) => f.product_name.trim() === name)
  if (exactCustom?.product_code?.trim()) return exactCustom.product_code.trim()

  const managed = await query<{ beian_hao: string | null }>(
    `SELECT cache.beian_hao
     FROM managed_products m
     LEFT JOIN ops_managed_products_list_cache cache ON cache.managed_product_id = m.id
     WHERE m.product_name = $1
     LIMIT 1`,
    [name],
  ).catch(() => [] as { beian_hao: string | null }[])

  const managedCode = sanitizeBeianCode(managed[0]?.beian_hao, name)
  if (managedCode) return managedCode

  const info = await query<{ beian_hao: string }>(
    `SELECT beian_hao FROM private_fund_info WHERE product_name = $1 LIMIT 1`,
    [name],
  ).catch(() => [] as { beian_hao: string }[])

  const infoCode = sanitizeBeianCode(info[0]?.beian_hao, name)
  if (infoCode) return infoCode

  if (hintRaw) return hintRaw

  throw new Error(`未找到产品「${product_name}」的备案号`)
}

function resolveBundledFofWeeklyNavPath(
  beian_hao: string,
  product_name: string,
): { navPath: string; seedCode: string } | null {
  const override = lookupManagedProductOverride(beian_hao) ?? lookupManagedProductOverride(product_name)
  const codes = new Set<string>()
  const normalized = beian_hao.trim().toUpperCase()
  if (normalized) codes.add(normalized)
  if (override?.beian_hao) codes.add(override.beian_hao.toUpperCase())

  for (const code of codes) {
    const filename = BUNDLED_FOF_NAV_BY_BEIAN[code]
    if (!filename) continue
    const candidate = path.join(SCRIPT_DIR, filename)
    if (existsSync(candidate)) return { navPath: candidate, seedCode: code }
  }

  if (/低波稳健FOF\s*1号/u.test(product_name.trim())) {
    const candidate = path.join(SCRIPT_DIR, "低波稳健FOF 1号合并净值.xlsx")
    if (existsSync(candidate)) {
      const canonicalCode = Object.entries(BUNDLED_FOF_NAV_BY_BEIAN).find(
        ([, fname]) => fname === "低波稳健FOF 1号合并净值.xlsx",
      )?.[0] ?? normalized
      return { navPath: candidate, seedCode: canonicalCode }
    }
  }

  return null
}

function legacyRowsToNavCsvInput(rows: LegacyNavRow[]): Array<{
  date: string
  unit: string
  cum: string
  adj: string
  pct: string | null | undefined
}> {
  return rows.map((row) => ({
    date: row.price_date.slice(0, 10),
    unit: row.nav,
    cum: row.cum_nav_withdrawal || row.cumulative_nav || row.nav,
    adj: row.cumulative_nav || row.cum_nav_withdrawal || row.nav,
    pct: row.price_change,
  }))
}

function resolveNavDateRangeFromRows(rows: Array<{ date: string }>): {
  earliestNavDate: string
  latestNavDate: string
} | null {
  const earliestNavDate = rows[0]?.date
  const latestNavDate = rows.at(-1)?.date
  if (!earliestNavDate || !latestNavDate) return null
  return { earliestNavDate, latestNavDate }
}

/** listCustomFundNavRows is newest-first; never use .at(-1) as "latest". */
function latestCustomFundNavDate(rows: Array<{ nav_date: string }>): string | null {
  let latest: string | null = null
  for (const row of rows) {
    const date = row.nav_date?.slice(0, 10)
    if (!date) continue
    if (!latest || date > latest) latest = date
  }
  return latest
}

/** Date span from a bundled FOF weekly xlsx (merged portfolio NAV, not product seed). */
function resolveBundledNavDateRange(navPath: string): {
  earliestNavDate: string
  latestNavDate: string
} | null {
  try {
    const analysis = analyzeNavWorkbook(readFileSync(navPath), path.basename(navPath))
    const sorted = [...analysis.rows].sort((a, b) => a.date.localeCompare(b.date))
    return resolveNavDateRangeFromRows(sorted.map((row) => ({ date: row.date })))
  } catch {
    return null
  }
}

type NavRow = {
  date: string
  unit: string
  cum: string
  adj: string
  pct: string | null | undefined
}

/**
 * Load historical nav rows from a bundled Excel file.
 * Returns rows sorted ascending by date, or null if the file cannot be parsed.
 */
function loadBundledNavRows(bundledPath: string): NavRow[] | null {
  try {
    const analysis = analyzeNavWorkbook(readFileSync(bundledPath), path.basename(bundledPath))
    const seen = new Set<string>()
    const rows: NavRow[] = []
    for (const r of [...analysis.rows].sort((a, b) => a.date.localeCompare(b.date))) {
      if (!r.date || r.adjustedNav == null || seen.has(r.date)) continue
      seen.add(r.date)
      rows.push({
        date: r.date,
        unit: r.unitNav.toFixed(4),
        cum: r.cumulativeNav.toFixed(4),
        adj: r.adjustedNav.toFixed(4),
        pct: null,
      })
    }
    return rows.length > 0 ? rows : null
  } catch {
    return null
  }
}

/**
 * Extend a set of (bundled) nav rows with newer rows from the database,
 * applying the DB percentage-changes onto the last bundled adj_nav.
 * This preserves the original historical scale while adding new trading days.
 */
function extendNavRowsWithDatabase(
  bundledRows: NavRow[],
  dbRows: Array<{ nav_date: string; adjusted_nav: string | null | undefined; unit_nav: string }>,
): NavRow[] {
  if (bundledRows.length === 0) return bundledRows

  const bundledLastDate = bundledRows[bundledRows.length - 1].date
  const bundledLastAdj = parseFloat(bundledRows[bundledRows.length - 1].adj)
  if (!isFinite(bundledLastAdj) || bundledLastAdj <= 0) return bundledRows

  const sortedDb = [...dbRows].sort((a, b) => a.nav_date.localeCompare(b.nav_date))

  // Find anchor: the DB row at or just before bundled's last date (used as pct-change base)
  const anchorRow = sortedDb.filter((r) => r.nav_date <= bundledLastDate).at(-1)
  if (!anchorRow) return bundledRows

  const anchorAdj = parseFloat(anchorRow.adjusted_nav ?? anchorRow.unit_nav)
  if (!isFinite(anchorAdj) || anchorAdj <= 0) return bundledRows

  // Walk DB rows that are strictly after the bundled last date
  const newDbRows = sortedDb.filter((r) => r.nav_date > bundledLastDate)
  if (newDbRows.length === 0) return bundledRows

  const extensionRows: NavRow[] = []
  let prevDbAdj = anchorAdj
  let prevExtAdj = bundledLastAdj

  for (const dbRow of newDbRows) {
    const currDbAdj = parseFloat(dbRow.adjusted_nav ?? dbRow.unit_nav)
    if (!isFinite(currDbAdj) || currDbAdj <= 0 || prevDbAdj <= 0) {
      prevDbAdj = isFinite(currDbAdj) ? currDbAdj : prevDbAdj
      continue
    }
    const pctChange = currDbAdj / prevDbAdj
    const extAdj = prevExtAdj * pctChange
    const extStr = extAdj.toFixed(4)
    extensionRows.push({
      date: dbRow.nav_date,
      unit: extStr,
      cum: extStr,
      adj: extStr,
      pct: `${((pctChange - 1) * 100).toFixed(4)}%`,
    })
    prevDbAdj = currDbAdj
    prevExtAdj = extAdj
  }

  return [...bundledRows, ...extensionRows]
}

function formatPct(value: string | null | undefined): string {
  const raw = (value ?? "").trim()
  if (!raw || raw === "--") return ""
  if (raw.includes("%")) return raw
  const n = parseFloat(raw.replace("+", ""))
  if (!Number.isFinite(n)) return ""
  if (Math.abs(n) <= 100) {
    const sign = n > 0 ? "+" : ""
    return `${sign}${n.toFixed(2)}%`
  }
  return `${(n * 100).toFixed(2)}%`
}

function navRowsToCsv(
  rows: Array<{
    date: string
    unit: string
    cum: string
    adj: string
    pct: string | null | undefined
  }>,
  benchLabel: string,
  benchByNavDate: Map<string, number>,
): string {
  const lines = [`日期,单位净值,累计净值,复权净值,涨跌幅,${benchLabel}`]
  for (const row of rows) {
    const pct = formatPct(row.pct)
    const bench = benchByNavDate.get(row.date)
    lines.push([
      row.date,
      row.unit,
      row.cum,
      row.adj,
      pct || "--",
      bench != null ? bench.toFixed(4) : "",
    ].join(","))
  }
  return lines.join("\n")
}

async function buildNavRowsWithBenchmark(
  rows: Array<{
    date: string
    unit: string
    cum: string
    adj: string
    pct: string | null | undefined
  }>,
  benchmarkKey: FofWeeklyBenchmarkKey,
): Promise<{ csv: string; benchLabel: string }> {
  if (rows.length === 0) {
    throw new Error("该产品暂无净值数据")
  }

  const benchMeta = resolveFofWeeklyBenchmark(benchmarkKey)
  const navDates = rows.map((row) => row.date)
  const benchByNavDate = await loadBenchmarkForNavDates(benchMeta.key, navDates)
  const missing = navDates.filter((date) => !benchByNavDate.has(date))
  if (missing.length > 0) {
    throw new Error(`无法获取基准「${benchMeta.label}」数据，缺失日期: ${missing.slice(0, 3).join(", ")}`)
  }

  return {
    csv: navRowsToCsv(rows, benchMeta.label, benchByNavDate),
    benchLabel: benchMeta.label,
  }
}

function isCustomFundNavFreshEnough(latest: string): boolean {
  // Allow a few calendar days of lag for weekends / delayed custody NAV.
  const cutoff = new Date()
  cutoff.setDate(cutoff.getDate() - 5)
  return latest >= cutoff.toISOString().slice(0, 10)
}

async function ensureCustomFundNavRows(
  productCode: string,
  rule: Parameters<typeof generateCustomFundNavFromRule>[1],
  minDate?: string,
) {
  const existing = listCustomFundNavRows(productCode)
  const latest = latestCustomFundNavDate(existing)
  if (latest) {
    // Generate path: skip when cache already covers the selected week end.
    if (minDate && latest >= minDate) return existing
    // Nav-range path: skip when cache is recent enough.
    if (!minDate && isCustomFundNavFreshEnough(latest)) return existing
  }
  await generateCustomFundNavFromRule(productCode, rule)
  return listCustomFundNavRows(productCode)
}

export async function buildFofWeeklyNavCsv(
  beian_hao: string,
  product_name: string,
  short_name: string,
  benchmarkKey: FofWeeklyBenchmarkKey = "IF",
  options?: { minNavDate?: string },
): Promise<{ csv: string; benchLabel: string }> {
  const customFund = resolveReportCustomFund(beian_hao, product_name)
  if (customFund) {
    const rule = getCustomFundNavGenerationRule(customFund.product_code)
    if (rule && rule.rule_type === "splice") {
      // Prefer the bundled Excel as the authoritative historical series.
      // It was carefully curated and yields the correct Sharpe / scale.
      // Only the dates AFTER the bundled file are fetched fresh from the DB.
      // Resolve by SBPU97 / product name — customFund.product_code (e.g. "380001") is not the map key.
      const bundled = resolveBundledFofWeeklyNavPath(beian_hao, product_name)
        ?? resolveBundledFofWeeklyNavPath(beian_hao, customFund.product_name)

      if (bundled) {
        const bundledRows = loadBundledNavRows(bundled.navPath)
        if (bundledRows) {
          const dbRows = await ensureCustomFundNavRows(
            customFund.product_code,
            rule,
            options?.minNavDate,
          )
          const mergedRows = extendNavRowsWithDatabase(
            bundledRows,
            dbRows.map((r) => ({
              nav_date: r.nav_date,
              adjusted_nav: r.adjusted_nav ?? r.unit_nav,
              unit_nav: r.unit_nav,
            })),
          )
          return buildNavRowsWithBenchmark(mergedRows, benchmarkKey)
        }
      }

      // No bundled file (or unreadable) – fall back to pure DB regeneration
      await ensureCustomFundNavRows(customFund.product_code, rule, options?.minNavDate)
    }
    const rows = listCustomFundNavRows(customFund.product_code).slice().reverse()
    return buildNavRowsWithBenchmark(
      rows.map((row) => ({
        date: row.nav_date,
        unit: row.unit_nav,
        cum: row.cumulative_nav,
        adj: row.adjusted_nav ?? row.cumulative_nav,
        pct: row.price_change,
      })),
      benchmarkKey,
    )
  }

  // Same tip as the fund detail page (platform/email merge + valuation/FOF extend).
  // Raw loadMergedFundNavRows alone can freeze behind the detail tip (e.g. SGM223).
  const { loadDetailNavSeriesFast } = await import("@/lib/server/fund-detail-fast-path")
  const { collapseSeriesIfFof99Weekly } = await import("@/lib/server/fof99-weekly-nav")
  const legacyRows = await loadDetailNavSeriesFast({ beian_hao, product_name, short_name })
  const shown = await collapseSeriesIfFof99Weekly(beian_hao, legacyRows)
  return buildNavRowsWithBenchmark(legacyRowsToNavCsvInput(shown.rows), benchmarkKey)
}

export async function resolveFofWeeklyProductNavRange(
  product_name: string,
  beian_hao?: string,
): Promise<{
  beian_hao: string
  product_name: string
  nav_start_date: string | null
  latest_nav_date: string | null
}> {
  const resolvedBeian = await resolveProductBeianHao(product_name, beian_hao)
  // Exact custom-fund match only — soft includes would map 荣熙共赢 → 荣熙共赢同策略 (380004).
  const customFund = resolveReportCustomFund(resolvedBeian, product_name)
  if (customFund) {
    const rule = getCustomFundNavGenerationRule(customFund.product_code)
    if (rule && rule.rule_type === "splice") {
      const bundled = resolveBundledFofWeeklyNavPath(resolvedBeian, product_name.trim())
        ?? resolveBundledFofWeeklyNavPath(resolvedBeian, customFund.product_name)

      if (bundled) {
        const bundledRange = resolveBundledNavDateRange(bundled.navPath)
        if (bundledRange) {
          // Refresh only when cache is empty/stale; avoid re-splicing on every dialog open.
          const dbRows = await ensureCustomFundNavRows(customFund.product_code, rule)
          const dbLatest = latestCustomFundNavDate(dbRows) ?? bundledRange.latestNavDate
          return {
            beian_hao: customFund.product_code,
            product_name: customFund.product_name,
            nav_start_date: bundledRange.earliestNavDate,
            latest_nav_date: dbLatest > bundledRange.latestNavDate ? dbLatest : bundledRange.latestNavDate,
          }
        }
      }

      // Fallback: pure DB
      await ensureCustomFundNavRows(customFund.product_code, rule)
    }
    const rows = listCustomFundNavRows(customFund.product_code)
    const latest = latestCustomFundNavDate(rows)
    const earliest = rows.length
      ? rows.reduce((min, row) => (row.nav_date < min ? row.nav_date : min), rows[0].nav_date)
      : null
    return {
      beian_hao: customFund.product_code,
      product_name: customFund.product_name,
      nav_start_date: earliest,
      latest_nav_date: latest,
    }
  }

  const names = await resolveFundNames(resolvedBeian, product_name)
  // Match fund detail: seed + live team/email (not seed end date alone).
  const range = await loadFundNavRange(resolvedBeian, names.product_name, names.short_name)
  return {
    beian_hao: resolvedBeian,
    product_name: names.product_name,
    nav_start_date: range.nav_start_date,
    latest_nav_date: range.latest_nav_date,
  }
}

function reportDir(reportId: string): string {
  return path.join(REPORT_TMP_ROOT, reportId)
}

function jobStatusPath(reportId: string): string {
  return path.join(reportDir(reportId), "status.json")
}

export function isValidReportId(reportId: string): boolean {
  return /^[0-9a-f-]{36}$/i.test(reportId)
}

async function writeJobStatus(status: FofWeeklyJobStatus): Promise<void> {
  const dir = reportDir(status.reportId)
  await mkdir(dir, { recursive: true })
  await writeFile(jobStatusPath(status.reportId), JSON.stringify(status), "utf8")
}

export async function getFofWeeklyReportJobStatus(reportId: string): Promise<FofWeeklyJobStatus> {
  if (!isValidReportId(reportId)) throw new Error("无效的报告 ID")
  const statusFile = jobStatusPath(reportId)
  if (existsSync(statusFile)) {
    return JSON.parse(await readFile(statusFile, "utf8")) as FofWeeklyJobStatus
  }
  // Backward compatible: completed reports may only have meta.json
  const metaPath = path.join(reportDir(reportId), "meta.json")
  if (existsSync(metaPath)) {
    const meta = JSON.parse(await readFile(metaPath, "utf8")) as {
      reportTitle?: string
      weekEnd?: string
      pngFileName?: string
      pdfFileName?: string
    }
    return {
      status: "done",
      reportId,
      updatedAt: new Date().toISOString(),
      result: {
        reportId,
        reportTitle: meta.reportTitle || "",
        weekStart: "",
        weekEnd: meta.weekEnd || "",
        dataEnd: meta.weekEnd || "",
        pngFileName: meta.pngFileName || "",
        pdfFileName: meta.pdfFileName || "",
      },
    }
  }
  throw new Error("报告任务不存在或已过期")
}

/** Create a pending job record and return its id (does not render yet). */
export async function prepareFofWeeklyReportJob(input?: { reportId?: string }): Promise<string> {
  const reportId = input?.reportId?.trim() && isValidReportId(input.reportId.trim())
    ? input.reportId.trim()
    : randomUUID()

  await writeJobStatus({
    status: "pending",
    reportId,
    updatedAt: new Date().toISOString(),
  })
  return reportId
}

/** Run report generation for an existing job id and persist status transitions. */
export async function runFofWeeklyReportJob(
  reportId: string,
  input: FofWeeklyReportRequest,
): Promise<void> {
  try {
    await writeJobStatus({
      status: "running",
      reportId,
      updatedAt: new Date().toISOString(),
    })
    const result = await generateFofWeeklyReport({ ...input, reportId })
    await writeJobStatus({
      status: "done",
      reportId,
      updatedAt: new Date().toISOString(),
      result,
    })
    if ((input.report_kind || "weekly") === "holding") {
      const { tryRegisterHoldingOfficialReport } = await import("@/lib/server/official-shared-reports")
      tryRegisterHoldingOfficialReport(reportId, input, result)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "报告生成失败"
    console.error("[fof-weekly-report] async job failed:", message)
    await writeJobStatus({
      status: "error",
      reportId,
      error: message,
      updatedAt: new Date().toISOString(),
    })
  }
}


/** Drop duplicated 「周报（week range）」 suffixes from the canvas title. */
function stripWeeklyTitleRangeSuffix(title: string, productName: string): string {
  const raw = (title || "").trim()
  if (!raw) return (productName || "").trim()
  const stripped = raw
    .replace(/\s*周报[（(][^）)]*[）)]\s*$/u, "")
    .replace(/\s*[（(]\d{4}-\d{2}-\d{2}\s*[~～\-—]+\s*\d{4}-\d{2}-\d{2}[）)]\s*$/u, "")
    .trim()
  return stripped || (productName || "").trim() || raw
}

export async function generateFofWeeklyReport(
  input: FofWeeklyReportRequest,
): Promise<FofWeeklyReportResult> {
  const product_name = input.product_name.trim()
  const week_end = input.week_end.trim()
  const week_begin = input.week_begin?.trim() ?? ""
  const reportKind = normalizeReportKind(input.report_kind)
  const periodLabel = reportKind === "holding" ? "持有期" : reportKind === "monthly" ? "报告月" : "报告周"
  if (!product_name) throw new Error("请选择产品")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week_end)) throw new Error(`请选择有效的${periodLabel}结束日期`)
  if (reportKind === "holding" && !week_begin) {
    throw new Error("请选择持有期开始日期")
  }
  if (reportKind === "monthly" && !week_begin) {
    throw new Error("请选择报告月开始日期")
  }
  if (week_begin && !/^\d{4}-\d{2}-\d{2}$/.test(week_begin)) {
    throw new Error(`请选择有效的${periodLabel}开始日期`)
  }
  if (week_begin && week_begin > week_end) {
    throw new Error(`${periodLabel}开始日期不能晚于结束日期`)
  }

  const startedAt = Date.now()
  const benchmark = resolveFofWeeklyBenchmark(input.benchmark_key)
  const navFrequency = normalizeNavFrequency(input.nav_frequency)
  const beian_hao = await resolveProductBeianHao(product_name, input.beian_hao)
  const customFund = resolveReportCustomFund(beian_hao, product_name)
  const names = customFund
    ? { product_name: customFund.product_name, short_name: "" }
    : await resolveFundNames(beian_hao, product_name)
  // Prefer cached custom-fund NAV when it already covers week_end (nav-range usually refreshed it).
  const built = await buildFofWeeklyNavCsv(
    beian_hao,
    names.product_name,
    names.short_name,
    benchmark.key,
    { minNavDate: week_end },
  )
  const navCsv = built.csv
  const benchLabel = built.benchLabel
  console.log(`[fof-weekly-report] nav csv ready in ${Date.now() - startedAt}ms`)

  const navRows = navCsv.split("\n").slice(1).map((line) => line.split(",")[0]).filter(Boolean)
  const latestNavDate = navRows.at(-1) ?? ""
  const earliestNavDate = navRows[0] ?? ""
  if (!latestNavDate || !earliestNavDate) throw new Error("净值数据为空")

  if (week_end < earliestNavDate || week_end > latestNavDate) {
    throw new Error(`${periodLabel}结束日期需在 ${earliestNavDate} ~ ${latestNavDate} 之间`)
  }
  if (week_begin && week_begin < earliestNavDate) {
    throw new Error(`${periodLabel}开始日期不能早于 ${earliestNavDate}`)
  }

  if (!existsSync(SCRIPT_PATH)) {
    throw new Error("周报生成脚本不存在")
  }

  const reportId = input.reportId && isValidReportId(input.reportId) ? input.reportId : randomUUID()
  const outDir = reportDir(reportId)
  await mkdir(outDir, { recursive: true })

  const navFile = path.join(outDir, "nav.csv")
  await writeFile(navFile, `\uFEFF${navCsv}`, "utf8")

  const reportTitle = stripWeeklyTitleRangeSuffix(
    (input.report_title || names.product_name).trim(),
    names.product_name,
  )
  const productInception = await resolveProductPageInceptionDate(beian_hao, names.product_name)
  const strategyPhrase = await resolveReportStrategyPhrase(
    beian_hao,
    [names.product_name, names.short_name, product_name, reportTitle],
    customFund,
  )
  const productTagline = await resolveReportProductTagline(
    beian_hao,
    strategyPhrase,
    input.product_tagline,
  )
  const reportVariant = normalizeReportVariant(input.report_variant)
  const usesManagerView = reportVariant === "holdings" || reportVariant === "longview"
  let variantFile: string | null = null
  if (usesManagerView) {
    let slices: FofWeeklyStrategySlice[] = []
    let valuationDate: string | null = null
    if (beian_hao) {
      try {
        const pie = await loadStrategyL2Pie(beian_hao)
        slices = pie.slices
        valuationDate = pie.valuationDate
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        console.warn(`[fof-weekly-report] 二级策略持仓饼图不可用，报告仍会生成: ${message}`)
      }
    }
    variantFile = path.join(outDir, "variant.json")
    await writeFile(
      variantFile,
      JSON.stringify({
        manager_view: clipManagerView(input.manager_view, reportVariant),
        valuation_date: valuationDate,
        slices,
      }),
      "utf8",
    )
  }

  const pythonStartedAt = Date.now()
  const { executable: pythonExe, prefixArgs } = await findPython(SCRIPT_DIR)
  console.log(
    `[fof-weekly-report] Using Python: ${pythonExe} ${prefixArgs.join(" ")} (probe ${Date.now() - pythonStartedAt}ms)`,
  )

  const args = [
    ...prefixArgs,
    "-u",
    SCRIPT_PATH,
    navFile,
    "-o",
    outDir,
    "--week-end",
    week_end,
    ...(week_begin ? ["--week-begin", week_begin] : []),
    "--product-name",
    // Prefer the selected/header name. BFL short_name can be a different
    // product (e.g. 荣熙共赢 → short_name 荣熙共赢同策略) and would leak into
    // the chart legend and 区间收益率 table.
    reportTitle || names.product_name || names.short_name,
    "--report-title",
    reportTitle,
    "--product-tagline",
    productTagline,
    "--strategy-label",
    strategyPhrase,
    "--benchmark-label",
    benchLabel,
    "--nav-frequency",
    navFrequency,
    "--report-kind",
    reportKind,
    // Holdings and long-view (incl. monthly) stay on the portrait pie layout, not monthly review.
    ...(usesManagerView || reportKind === "monthly"
      ? ["--report-layout", "curve"]
      : []),
    ...(productInception ? ["--inception-date", productInception] : []),
    ...(usesManagerView && variantFile
      ? ["--report-variant", reportVariant, "--variant-file", variantFile]
      : []),
  ]

  const renderStartedAt = Date.now()
  try {
    const { stdout, stderr } = await execFileAsync(pythonExe, args, {
      cwd: SCRIPT_DIR,
      env: {
        ...process.env,
        ...resolveReportFontEnv(),
        // Benchmark is already in the CSV from DB; avoid remote akshare hangs.
        FOF_REPORT_DISABLE_AKSHARE: process.env.FOF_REPORT_DISABLE_AKSHARE ?? "1",
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
      },
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      timeout: 180_000,
    })
    console.log(`[fof-weekly-report] python render done in ${Date.now() - renderStartedAt}ms`)
    if (stdout) console.log("[fof-weekly-report] stdout:", stdout.slice(0, 1000))
    if (stderr) console.warn("[fof-weekly-report] stderr:", stderr.slice(0, 1000))
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const errStderr = (err as { stderr?: string }).stderr ?? ""
    const errStdout = (err as { stdout?: string }).stdout ?? ""
    const detail = [errStderr, errStdout].filter(Boolean).join("\n").trim()
    console.error("[fof-weekly-report] Python failed:", detail || msg)
    if (detail.includes("No module named") || detail.includes("ModuleNotFoundError")) {
      throw new Error(`Python 报告依赖未安装，请在项目目录执行: ${pythonDepsInstallHint()}`)
    }
    const userMessage = detail.replace(/^错误:\s*/m, "").trim()
    throw new Error(userMessage || msg || "报告生成失败")
  }

  const files = await readdir(outDir)
  const pngFile = files.find((f) => f.endsWith(".png"))
  const pdfFile = files.find((f) => f.endsWith(".pdf"))
  if (!pngFile || !pdfFile) {
    throw new Error("脚本执行完毕但未找到输出文件")
  }

  const meta = {
    reportTitle,
    weekEnd: week_end,
    dataEnd: week_end,
    generatedAt: new Date().toISOString(),
    pngFileName: pngFile,
    pdfFileName: pdfFile,
  }
  await writeFile(path.join(outDir, "meta.json"), JSON.stringify(meta), "utf8")

  const weekStart = week_begin || getIsoWeekStart(week_end)
  return {
    reportId,
    reportTitle,
    weekStart,
    weekEnd: week_end,
    dataEnd: week_end,
    pngFileName: pngFile,
    pdfFileName: pdfFile,
  }
}

function getIsoWeekStart(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00`)
  const day = d.getDay() || 7
  d.setDate(d.getDate() - day + 1)
  return d.toISOString().slice(0, 10)
}

export async function readFofWeeklyReportFile(
  reportId: string,
  format: "png" | "pdf",
): Promise<{ buffer: Buffer; fileName: string; contentType: string }> {
  if (!isValidReportId(reportId)) {
    throw new Error("无效的报告 ID")
  }

  const dir = reportDir(reportId)
  const metaPath = path.join(dir, "meta.json")
  if (!existsSync(metaPath)) {
    throw new Error("报告不存在或已过期")
  }

  const meta = JSON.parse(await readFile(metaPath, "utf8")) as {
    pngFileName?: string
    pdfFileName?: string
  }

  const fileName = format === "png" ? meta.pngFileName : meta.pdfFileName
  if (!fileName) throw new Error("报告文件不存在")

  const filePath = path.join(dir, fileName)
  if (!existsSync(filePath)) throw new Error("报告文件不存在")

  const buffer = await readFile(filePath)
  return {
    buffer,
    fileName,
    contentType: format === "png" ? "image/png" : "application/pdf",
  }
}

export async function readFofWeeklyReportPreview(reportId: string): Promise<Buffer> {
  const { buffer } = await readFofWeeklyReportFile(reportId, "png")
  return buffer
}

export function buildReportDownloadToken(reportId: string, format: "png" | "pdf"): string {
  const secret = process.env.REPORT_DOWNLOAD_SECRET || process.env.DATABASE_URL || "fof-weekly-local"
  return createHash("sha256").update(`${reportId}:${format}:${secret}`).digest("hex").slice(0, 16)
}

export function verifyReportDownloadToken(
  reportId: string,
  format: "png" | "pdf",
  token: string,
): boolean {
  return token === buildReportDownloadToken(reportId, format)
}
