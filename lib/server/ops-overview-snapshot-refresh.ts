/**
 * Rebuild 数据概览 snapshots on the PM2 worker.
 * next-server only reads these rows.
 */

import { DATA_OVERVIEW_SCOPES } from "@/lib/ops-data-overview"

let running: Promise<void> | null = null

async function refreshOnce(): Promise<void> {
  const started = Date.now()
  const { getDataOverview } = await import("./ops-data-overview")
  const { getUpdateChannel } = await import("./ops-update-channel")
  const { getWeeklyReviewDataStatus } = await import("./weekly-review-data-status")

  for (const scope of DATA_OVERVIEW_SCOPES) {
    await getDataOverview(scope.key, true)
  }
  await getUpdateChannel("email", true)
  await getUpdateChannel("fof99", true)
  await getWeeklyReviewDataStatus("equity", true)
  await getWeeklyReviewDataStatus("futures", true)
  console.log(`[ops-snapshot] worker refresh finished in ${Date.now() - started}ms`)
}

export function refreshOpsOverviewSnapshots(): Promise<void> {
  if (running) return running
  running = refreshOnce().finally(() => {
    running = null
  })
  return running
}
