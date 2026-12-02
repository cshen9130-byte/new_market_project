import { ensureScriptDatabaseEnv } from "@/lib/server/load-project-env"

ensureScriptDatabaseEnv()

async function main() {
  const { runCi011001RebuildEtl } = await import("@/lib/server/ci011001-rebuild-etl-job")
  const force = process.argv.includes("--force")
  const skipRebuild = process.argv.includes("--skip-rebuild")
  const result = await runCi011001RebuildEtl({ force, skipRebuild })
  console.log(JSON.stringify(result, null, 2))
  process.exit(result.status === "error" ? 1 : 0)
}

void main()
