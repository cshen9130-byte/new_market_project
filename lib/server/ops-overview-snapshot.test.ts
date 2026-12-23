/**
 *   npx tsx --test lib/server/ops-overview-snapshot.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import { opsSnapshotsMayRebuildHere } from "./ops-overview-snapshot"

test("next-server with RUN_BACKGROUND_JOBS=0 does not rebuild ops snapshots", () => {
  const previous = process.env.RUN_BACKGROUND_JOBS
  try {
    process.env.RUN_BACKGROUND_JOBS = "0"
    assert.equal(opsSnapshotsMayRebuildHere(), false)
    process.env.RUN_BACKGROUND_JOBS = "1"
    assert.equal(opsSnapshotsMayRebuildHere(), true)
    delete process.env.RUN_BACKGROUND_JOBS
    assert.equal(opsSnapshotsMayRebuildHere(), true)
  } finally {
    if (previous === undefined) delete process.env.RUN_BACKGROUND_JOBS
    else process.env.RUN_BACKGROUND_JOBS = previous
  }
})
