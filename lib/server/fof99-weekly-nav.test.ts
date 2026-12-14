import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  collapseToWeeklyPoints,
  fof99IsLatestSource,
  navWeekBucketKey,
} from "./fof99-weekly-nav"

describe("fof99 latest source", () => {
  it("treats a newer fof99 date as the latest source", () => {
    assert.equal(fof99IsLatestSource({ fof: "2026-12-01", email: "2026-11-20", manual: null }), true)
  })

  it("lets same-day email or manual win", () => {
    assert.equal(fof99IsLatestSource({ fof: "2026-12-01", email: "2026-12-01", manual: null }), false)
    assert.equal(fof99IsLatestSource({ fof: "2026-12-01", email: null, manual: "2026-12-01" }), false)
  })

  it("is not fof99 when another source is newer or fof99 is missing", () => {
    assert.equal(fof99IsLatestSource({ fof: "2026-11-01", email: "2026-12-01", manual: null }), false)
    assert.equal(fof99IsLatestSource({ fof: null, email: null, manual: null }), false)
  })
})

describe("weekly collapse for fof99 extra daily points", () => {
  it("drops a mid-week stamp when the week already has a later point", () => {
    const rows = [
      { price_date: "2026-10-23" },
      { price_date: "2026-10-28" },
      { price_date: "2026-10-30" },
      { price_date: "2026-11-06" },
      { price_date: "2026-11-11" },
      { price_date: "2026-11-13" },
      { price_date: "2026-11-20" },
      { price_date: "2026-11-27" },
      { price_date: "2026-12-01" },
    ]
    assert.deepEqual(
      collapseToWeeklyPoints(rows).map((row) => row.price_date),
      ["2026-10-23", "2026-10-30", "2026-11-06", "2026-11-13", "2026-11-20", "2026-11-27", "2026-12-01"],
    )
  })

  it("keeps the later point when a week has Monday and Wednesday", () => {
    const rows = [
      { price_date: "2026-11-12" },
      { price_date: "2026-11-16" },
      { price_date: "2026-11-18" },
      { price_date: "2026-11-23" },
      { price_date: "2026-11-25" },
      { price_date: "2026-11-30" },
      { price_date: "2026-12-02" },
      { price_date: "2026-12-07" },
      { price_date: "2026-12-09" },
    ]
    assert.deepEqual(
      collapseToWeeklyPoints(rows).map((row) => row.price_date),
      ["2026-11-12", "2026-11-18", "2026-11-25", "2026-12-02", "2026-12-09"],
    )
  })

  it("keeps a week that only has one point", () => {
    assert.equal(navWeekBucketKey("2026-12-01"), navWeekBucketKey("2026-11-30"))
    const rows = [{ price_date: "2026-12-01" }]
    assert.deepEqual(collapseToWeeklyPoints(rows), rows)
  })

  it("keeps the inception point when the first week also has a later day", () => {
    const rows = [
      { price_date: "2026-11-11" },
      { price_date: "2026-11-13" },
      { price_date: "2026-11-20" },
    ]
    assert.deepEqual(
      collapseToWeeklyPoints(rows).map((row) => row.price_date),
      ["2026-11-11", "2026-11-13", "2026-11-20"],
    )
  })
})
