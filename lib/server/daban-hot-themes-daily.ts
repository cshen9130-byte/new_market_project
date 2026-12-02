import { execFile } from "child_process"
import path from "path"

let running = false

/** Refresh the tail of Tonghuashun concept closes. The chart recomputes on read. */
export function runScheduledDabanConceptRefresh(): void {
  if (running) return
  running = true
  const script = path.join(process.cwd(), "scripts", "ma", "backfill_concept_index_daily.py")
  const command = process.platform === "win32" ? "py" : "python3"
  const args = process.platform === "win32"
    ? ["-3", script, "--recent-days", "25"]
    : [script, "--recent-days", "25"]
  execFile(command, args, { cwd: process.cwd(), timeout: 30 * 60 * 1000, env: { ...process.env, PYTHONUTF8: "1", TQDM_DISABLE: "1" } }, (err, _stdout, stderr) => {
    running = false
    if (err) console.error("[daban-themes] refresh", err)
    else if (stderr?.trim()) console.log("[daban-themes]", stderr.trim().slice(-500))
  })
}
