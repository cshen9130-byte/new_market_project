import { execFile } from "child_process"
import { existsSync } from "fs"
import path from "path"
import { promisify } from "util"
import { configureEtlDbTimeout, loadProjectEnvFiles } from "@/lib/server/load-project-env"

const execFileAsync = promisify(execFile)

const JOB_KEY = "__nationalTeamEtl"
/** Share backfill plus one kline pass for the observation pool. */
const JOB_TIMEOUT_MS = 40 * 60 * 1000
/** Evening run is once a day; the 03:00 stock group is a separate catch-up. */
const MIN_RERUN_MS = 10 * 60 * 60 * 1000

export type NationalTeamEtlJobStatus = {
  status: "queued" | "running" | "done" | "error"
  message: string
  startedAt: number
  finishedAt?: number
  exitCode?: number
}

type PythonInvocation = {
  executable: string
  prefixArgs: string[]
}

function getJobMap(): Map<string, NationalTeamEtlJobStatus> {
  const g = globalThis as typeof globalThis & {
    __nationalTeamEtlJobs?: Map<string, NationalTeamEtlJobStatus>
  }
  if (!g.__nationalTeamEtlJobs) g.__nationalTeamEtlJobs = new Map()
  return g.__nationalTeamEtlJobs
}

function getLastSuccessAt(): number | undefined {
  return (globalThis as typeof globalThis & { __nationalTeamEtlLastSuccessAt?: number })
    .__nationalTeamEtlLastSuccessAt
}

function setLastSuccessAt(ts: number): void {
  ;(globalThis as typeof globalThis & { __nationalTeamEtlLastSuccessAt?: number }).__nationalTeamEtlLastSuccessAt =
    ts
}

function pushPythonCandidate(out: PythonInvocation[], executable: string, prefixArgs: string[] = []) {
  if (!executable || (executable.includes(path.sep) && !existsSync(executable))) return
  if (out.some((item) => item.executable === executable && item.prefixArgs.join(" ") === prefixArgs.join(" "))) {
    return
  }
  out.push({ executable, prefixArgs })
}

function listPythonCandidates(): PythonInvocation[] {
  const cwd = process.cwd()
  const out: PythonInvocation[] = []

  for (const key of ["PYTHON_EXE", "PYTHON_EXECUTABLE"] as const) {
    pushPythonCandidate(out, process.env[key] ?? "")
  }

  if (process.platform === "win32") {
    pushPythonCandidate(out, path.join(cwd, ".venv", "Scripts", "python.exe"))
    pushPythonCandidate(out, "py", ["-3"])
  } else {
    pushPythonCandidate(out, path.join(cwd, ".venv", "bin", "python3"))
    pushPythonCandidate(out, path.join(cwd, ".venv", "bin", "python"))
    pushPythonCandidate(out, "python3")
  }

  return out
}

async function pythonHasDeps(invocation: PythonInvocation): Promise<boolean> {
  try {
    await execFileAsync(
      invocation.executable,
      [...invocation.prefixArgs, "-c", "import akshare, pandas, psycopg2"],
      { timeout: 15_000 },
    )
    return true
  } catch {
    return false
  }
}

async function findPython(): Promise<PythonInvocation> {
  for (const candidate of listPythonCandidates()) {
    if (await pythonHasDeps(candidate)) return candidate
  }
  throw new Error(
    "National-team ETL Python deps missing (akshare, pandas, psycopg2). " +
      "Run: pip install -r scripts/ma/requirements.txt",
  )
}

function pythonExecEnv(): NodeJS.ProcessEnv {
  loadProjectEnvFiles()
  configureEtlDbTimeout()

  const pathKey = process.platform === "win32" ? "Path" : "PATH"
  const existing = process.env[pathKey] ?? ""
  const augmentedPath =
    process.platform === "win32" || existing.includes("/usr/bin")
      ? existing
      : `${existing}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`

  return {
    ...process.env,
    [pathKey]: augmentedPath,
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
  }
}

export function getNationalTeamEtlJobStatus(): NationalTeamEtlJobStatus | null {
  return getJobMap().get(JOB_KEY) ?? null
}

export function startNationalTeamEtlJob(options?: {
  /** Skip the 10h dedupe guard (manual / ops runs). */
  force?: boolean
}): { ok: true } | { ok: false; reason: "already_running" | "recently_ran" | "disabled" } {
  if (process.env.NATIONAL_TEAM_ETL_CRON_DISABLED === "1" && !options?.force) {
    return { ok: false, reason: "disabled" }
  }

  const jobs = getJobMap()
  const existing = jobs.get(JOB_KEY)
  if (existing && (existing.status === "queued" || existing.status === "running")) {
    return { ok: false, reason: "already_running" }
  }

  const lastSuccess = getLastSuccessAt()
  if (!options?.force && lastSuccess && Date.now() - lastSuccess < MIN_RERUN_MS) {
    return { ok: false, reason: "recently_ran" }
  }

  const job: NationalTeamEtlJobStatus = {
    status: "queued",
    message: "准备更新泛国家队观察池…",
    startedAt: Date.now(),
  }
  jobs.set(JOB_KEY, job)

  void (async () => {
    job.status = "running"
    job.message = "正在拉取交易所 ETF 份额…"

    try {
      const { executable, prefixArgs } = await findPython()
      const scriptPath = path.join(process.cwd(), "scripts", "ma", "nightly_etl.py")
      const args = [...prefixArgs, scriptPath, "--step", "national_team_etf"]

      console.log("[national-team-etl] starting:", executable, args.join(" "))

      const env = pythonExecEnv()
      if (executable !== "py" && executable !== "python" && executable !== "python3") {
        env.PYTHON_EXE = executable
      }
      env.TQDM_DISABLE = env.TQDM_DISABLE || "1"

      const { stdout, stderr } = await execFileAsync(executable, args, {
        cwd: process.cwd(),
        env,
        timeout: JOB_TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
      })

      if (stdout.trim()) console.log("[national-team-etl]", stdout.trim().slice(-4000))
      if (stderr.trim()) console.warn("[national-team-etl stderr]", stderr.trim().slice(-4000))

      job.status = "done"
      job.message = "泛国家队观察池已更新"
      job.finishedAt = Date.now()
      job.exitCode = 0
      setLastSuccessAt(job.finishedAt)
      console.log("[national-team-etl] finished OK in", ((job.finishedAt - job.startedAt) / 1000).toFixed(1), "s")
    } catch (e) {
      const err = e as NodeJS.ErrnoException & { code?: string; killed?: boolean; signal?: string }
      job.status = "error"
      job.finishedAt = Date.now()
      job.exitCode = typeof err.code === "number" ? err.code : 1
      job.message =
        err.killed || err.signal
          ? "泛国家队 ETL 超时或被中断"
          : err.message || "泛国家队 ETL 失败"
      console.error("[national-team-etl] failed:", job.message)
    }
  })()

  return { ok: true }
}

/** Weekday 21:40 Beijing — exchange ETF share files are usually out by then. */
export function runScheduledNationalTeamEtl(): void {
  const result = startNationalTeamEtlJob()
  if (!result.ok) {
    if (result.reason === "recently_ran") {
      console.log("[national-team-etl] skipped: already ran within 10h")
    } else if (result.reason === "already_running") {
      console.log("[national-team-etl] skipped: job already running")
    } else if (result.reason === "disabled") {
      console.log("[national-team-etl] skipped: NATIONAL_TEAM_ETL_CRON_DISABLED=1")
    }
  }
}
