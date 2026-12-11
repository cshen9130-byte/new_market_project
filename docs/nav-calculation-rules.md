# NAV Calculation Rules & Dividend Handling

## The Invariant That Must Always Hold

```
复权净值 (adj) >= 累计净值 (cum) >= 单位净值 (unit)
```

This must be satisfied for **every single row** in the NAV series, including and especially on ex-dividend dates and all dates after.

---

## Field Mapping

| DB / Code Field | Chinese Name | Meaning |
|---|---|---|
| `nav` / `unit_nav` | 单位净值 | Current unit NAV — drops on ex-dividend dates |
| `cum_nav_withdrawal` | 累计净值 | Cumulative NAV = unit + all historical dividends paid (stays flat or rises on ex-div) |
| `cumulative_nav` | 复权净值 | Reinvestment-adjusted NAV — always ≥ 累计净值 |

In `ops_team_nav_manual` the column `cumulative_nav` stores **累计净值** (not 复权净值). Column `adjusted_nav` is optional: leave it null and the pipeline computes 复权 (preserving any legacy adj/cum premium via `mergeLegacyWithTeamNav`); or supply a correct 复权 that already carries that premium. See **Operator rule — manual team NAV uploads**.

火富牛 `FundMultiPrice` already uses these names: `cumulative_nav` = 复权净值, `cumulative_nav_withdrawal` = 累计净值. `FundAdvancedList` does not: `price_cw_nav` = 复权净值, `price_cnw` = 累计净值. The Friday list writer must map the list names onto the columns above. See **What Was Fixed (复途神舟一号 — SXL292, Friday list columns, 2026-10-09)**.

---

## What Was Fixed (荣熙恒盈2号 — SBAH99)

### The 4.30 Dividend Issue

The fund paid a large dividend (~0.21/unit, ex-date ~2026-05-06 after Labour Day holiday). This caused two failures that recur if the calculation logic is changed carelessly:

**Failure 1 — adj was below cum after the ex-div date**

Root cause: `syncExDivAdjustedNav` was using `prevAdj × cum / prevCum`, which sets `adj = cum` on the ex-dividend date. Subsequent rechaining used `prevAdj × (unit / prevUnit)` (unit ratio), but `cum = unit + constant_offset` — so as unit falls below its ex-div level, adj drops below cum.

**Failure 2 — adj exploded to ~2.11 (my bad "fix")**

Root cause: A previous "fix" used `prevAdj × (prevUnit / unit)` — this multiplied adj by ~1.11× on the ex-div date, then a rebase loop multiplied ALL subsequent adj values by another ~1.09×, snowballing adj to ~2.11.

### The Correct Fixes Applied

See `lib/server/email-nav-query.ts`, functions:
- `syncExDivAdjustedNav`
- `rechainDerivedFromPrev`
- `propagateMissingAdjRows`

---

## What Was Fixed (钜融添宝20号 — SNF018)

### The Problem

After we invested in this fund, two email streams arrived for the same underlying:

| Source | Example date | Stored `nav` | Actual meaning |
|---|---|---|---|
| **TA虚拟净值** (post-investment) | 2026-06-23 | **1.3358** | Correct 单位净值 |
| **资产净值公告** attachment | 2026-06-25 | **1.7600** | 累计净值 stored as unit NAV (`nav == cumulative_nav`) |

The system previously **excluded** all `虚拟净值` emails from primary selection and preferred `attachment_nav_table`. That caused:

1. **FOF底层 list** — 最新单位净值 showed **1.7600** instead of ~**1.35**
2. **Fund detail page** (`/ma/dashboard/private-funds/SNF018`) — header and 团队净值 table showed unit = cum = **1.7600**, with stale legacy 复权 **1.3496** below 累计 **1.7600**, violating `adj >= cum >= unit`

Correct values from TA email on 2026-06-23: unit **1.3358**, cum **1.7462**, adj **~1.82**.

### Root Causes

1. **Wrong source priority** — Pre-investment 资产净值公告 beat post-investment TA虚拟净值.
2. **Cumulative stored as unit** — Attachment rows often set `nav == cumulative_nav` at the cumulative scale (~1.76); unit should be ~1.34 (ratio ≈ unit/cum ≈ 0.765 from virtual history).
3. **Stale legacy 复权** — When email refreshed unit + cum, old `cumulative_nav` from legacy DB was kept, leaving adj below cum on newer dates.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Post-investment email priority | `isPostInvestmentVirtualNavEmail`, `emailNavSourceTier`, `selectEmailNavSeriesRows` | TA virtual emails rank above attachments; per-date best row, not attachment-only stream |
| Unit inference | `inferEmailUnitNav`, `applyEmailUnitNavCorrection` | When attachment has `nav == cum` but virtual history shows a unit/cum gap, infer unit as `nav × (last_virtual_unit / last_virtual_cumulative)` |
| FOF list (instant load) | `buildEmailNavLatestJoins`, `BatchNavResolver`, `fof-overview/list` fast path | Virtual-first selection + cache read; no per-request lateral scans |
| Detail page merge | `loadEmailNavSeries`, `mergeNavSeriesWithEmail` | Virtual-first email series; clear stale 复权 when email supplies new unit + cum |
| Invariant repair | `repairAdjBelowCumRows` | Rechain 复权 from prior row (or trailing adj/cum ratio) when legacy left `adj < cum` |

### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---|---|---|
| 2026-06-23 | 1.3358 | 1.7462 | ~1.816 |
| 2026-06-24 | 1.3408 | 1.7512 | ~1.821 |
| 2026-06-25 (latest) | **1.3475** | 1.7600 | ~1.830 |

### Regression Checks

All **44 FOF底层** funds must satisfy `adj >= cum >= unit`:

```bash
npx tsx scripts/ma/check_fof_nav_invariant.ts
```

This fix does **not** change SBAH99 dividend formulas — only source priority and stale-adj repair. Still re-run SBAH99 checks after NAV pipeline edits:

```bash
npx tsx scripts/test-nav-rechain.mjs
```

---

## What Was Fixed (抱朴聚融祥和一号 — SSG947)

### The Problem

The verified xlsx seed (`data/managed-product-nav/SSG947.json`, through **2026-06-22**) was correct, but the fund detail chart and 团队净值 table showed corrupt rows after that date:

| Date | Shown (wrong) | Expected |
|---|---|---|
| 2026-06-22 | unit 1.9983, cum **2.5612**, adj **2.5833** | unit 1.9983, cum **2.5632**, adj **~2.5893** |
| 2026-06-23 | unit 1.9983, cum **1.9983**, adj **1.9983** | unit 1.9983, cum **2.5632**, adj **~2.5893** (rechained from seed) |
| 2026-06-24 | unit 1.9764, cum **1.9764** | unit 1.9764, cum **~2.54**, adj **~2.57** (rechained from prior) |

Symptoms: **-59.89% daily return** on 2026-06-23 despite flat unit NAV, and the 复权净值 chart line plunged toward zero at the end.

The email data itself was fine — the **managed-product fetch/merge path** was wrong.

### Root Causes

1. **Split email selection logic** — The detail API used `selectEmailNavSeriesRows` (per-date best row + unit correction), but the 在管产品 team stream used `selectEmailSourceStream` via `filterEmailNavManageStream`. That locked onto a single `fund_name` stream and skipped `applyEmailUnitNavCorrection`.

2. **Post-seed email finalized in isolation** — `mergeManagedProductDetailNav` took pre-finalized team rows (`mergeNavSeriesWithEmail([], emailPoints)`) and pasted them after the seed. Email rows finalized without the seed tail lost the unit/cum gap (~0.56). When 资产净值公告 stored **累计净值 in the unit column** (`nav == cumulative_nav`), cum and adj collapsed to unit level.

3. **Unit/cum ratio only learned from TA virtual emails** — `applyEmailUnitNavCorrection` only established `unit/cum` ratio from post-investment virtual NAV subjects. SSG947 (and similar custody-only funds) establish the ratio from custody **估值表** rows where unit and cum are already separated — that path was missing.

FOF multi-level 估值表 rejection (`isFofUnderlyingValuationEmailRow`) was already correct and unchanged.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Unified email selection for 在管产品 | `filterEmailNavManageStream` | Uses `selectEmailNavSeriesRows` (same as detail API / FOF list), not `selectEmailSourceStream` |
| Unit/cum ratio from custody history | `applyEmailUnitNavCorrection` | Learns ratio from **any** prior email where `cum - unit > 0.05` (custody 估值表, virtual TA, etc.) |
| Seed + email merge | `mergeManagedProductDetailNav` | Post-seed email merged via `mergeNavSeriesWithEmail(seedBase, extensionPoints)` so cum/adj rechains from the verified seed tail |
| Email points loader | `loadManagedProductEmailPoints` | Returns corrected email + manual points before seed merge; used by detail route and `fund-nav-series.ts` |

**Do not** block post-seed email for managed products with a seed file — email is still the primary source for dates after the xlsx reference ends. The seed is authoritative **through its last date**; email extends after that with proper rechaining.

### Verified Correct Values (after fix)

Seed reference (xlsx `抱朴聚融祥和一号净值20260627.xlsx`):

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---|---|---|
| 2026-06-22 | 1.9983 | 2.5632 | ~2.5893 |

When email sends `nav == cum == 1.9983` on 2026-06-23 (累计 stored as unit), merge against seed yields:

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---|---|---|
| 2026-06-23 | 1.9983 | 2.5632 | ~2.5893 |

When 资产净值公告 needs unit inference (custody 估值表 ratio ≈ 0.779):

```
inferred_unit = attachment_nav × (last_unit / last_cumulative) ≈ 1.9983 × 0.779 ≈ 1.5579
```

### Regression Checks

SSG947-specific (no DB required):

```bash
npx tsx scripts/ma/test_ssg947_email.mjs
```

Still re-run SBAH99 / SNF018 checks after NAV pipeline edits:

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/check_fof_nav_invariant.ts
```

This fix does **not** change SBAH99 dividend formulas or SNF018 virtual-first FOF logic — only unifies managed-product email selection and seed+email merge context.

---

## What Was Fixed (荣熙恒盈2号A类 — BAH99A)

**荣熙恒盈2号A类** is a separate share class from **荣熙恒盈2号** (SBAH99). It appears in FOF概览 as an underlying holding with its own备案号 **BAH99A**. Two independent bugs were fixed: wrong NAV in the list, and wrong fund detail page when clicking the name.

---

### Fix 1 — FOF list showed share count as unit NAV

#### The Problem

Two email streams arrive on the same date for this A-class share:

| Source | Example date | Stored `nav` | Actual meaning |
|---|---|---|---|
| **【净值表】** attachment (`product_code = BAH99A`) | 2026-06-26 | **1.2729** | Correct 单位净值 |
| **虚拟计提净值表** attachment (`product_code` null) | 2026-06-26 | **6273466.11** | 持仓份额 mis-parsed as unit NAV |

Symptoms on FOF监控 → 概要汇总:

- 最新单位净值 showed **6273466.1100** instead of **~1.27**
- 近一周/一月/三月/六月收益 showed absurd values (e.g. +478,488,558%)

The **【净值表】** row with correct unit + cum was already in `ops_email_nav_records`; the bad row won selection.

#### Root Causes

1. **Equal source tier** — Both rows are `attachment_nav_table`; tie-break used higher `id`, favouring the later 虚拟计提 ingest.
2. **Name batch before beian batch** — `BatchNavResolver` checks `emailByName` before `emailByBeian`. The name-keyed stream had only the bad row (no `product_code`); the beian-keyed stream (`BAH99A`) had the correct row but was never reached.
3. **No plausibility guard** — Nothing rejected unit NAV in the millions when cumulative was ~1.48.

#### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Plausibility check | `isPlausibleEmailUnitNav` | Unit NAV must be 0.1–50 and not orders of magnitude above cumulative |
| Per-date row tie-break | `preferEmailNavRow` | After source tier: prefer plausible unit NAV → matching `product_code` → deprioritize `虚拟计提净值表` subjects |
| FOF list SQL | `buildEmailNavLatestJoins` ORDER BY | Same plausible-nav / product-code / accrual-table ordering in lateral joins |
| Nightly cache ETL | `loadEmailNavBatch`, `loadEmailNavByNameBatch` | Use `preferEmailNavRow` instead of source-tier-only dedupe |
| Resolver fallback | `BatchNavResolver.resolveAt` | When name batch NAV is implausible, use beian batch if plausible |

#### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 |
|---|---|---|
| 2026-06-26 | **1.2729** | 1.4829 |

After cache refresh, `ops_fof_overview_list_cache` shows `unit_nav = 1.272900` for 荣熙恒盈2号A类.

#### Regression Checks

```bash
npx tsx scripts/ma/_diag_slu153_nav.ts
npx tsx scripts/ma/check_fof_nav_invariant.ts
```

---

### Fix 2 — Clicking the name opened 荣熙恒盈2号 (SBAH99) instead of A类

#### The Problem

Clicking **荣熙恒盈2号A类** in FOF概览 opened the fund detail page for **荣熙恒盈2号** (managed product SBAH99): wrong title, wrong NAV series (~1.28 main-class), wrong 团队净值 seed merge.

Link target was `/ma/dashboard/private-funds/BAH99A` but routing resolved it to SBAH99.

#### Root Causes

1. **`remapManagedProductBeianCode("BAH99A")`** mapped A-class code to parent `SBAH99` (intended for 在管产品 only, not FOF底层 share classes).
2. **`lookupManagedProductOverride("荣熙恒盈2号A类")`** matched parent via `id.includes("荣熙恒盈2号")` without checking share class.
3. **`resolveManagedProductBeian`** had the same loose `includes` match.
4. **Detail API fallback order** called `lookupFundInfoFallback(rawId)` before `lookupFundInfoFallback(beian_hao)`, so fuzzy name lookup returned SBAH99 even after `resolveRouteFundId` had correctly found BAH99A.
5. **`lookupFundInfoFallback` queries** lacked `sqlShareClassProductNameGuard`, so `荣熙恒盈2号A类` matched the parent row in `private_fund_info_bfl`.

#### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Share-class override matching | `managedProductOverrideNameMatches`, `resolveManagedProductBeian`, `lookupManagedProductOverride` | Parent name `includes` only when share class matches (both null or same A/B/C) |
| Remove A-class remap | `remapManagedProductBeianCode` | Removed `BAH99A` / `SBAH99A` → `SBAH99`; share-class codes stay distinct |
| Route resolution order | `resolveFundBeianHao` | Direct beian lookup in DB **first**; managed override only when code is not already registered |
| Detail API fallback | `app/ma/api/private-funds/[beian_hao]/route.ts` | `lookupFundInfoFallback(beian_hao)` before `lookupFundInfoFallback(rawId)` |
| Name fallback guards | `lookupFundInfoFallback` | `sqlShareClassProductNameGuard` on bfl / managed_products / type6 / email queries |

#### Verified Routing (after fix)

| URL / identifier | Resolves to | Product name |
|---|---|---|
| `BAH99A` | `BAH99A` | 荣熙恒盈2号A类 |
| `荣熙恒盈2号A类` | `BAH99A` | 荣熙恒盈2号A类 |
| `SBAH99` | `SBAH99` | 荣熙恒盈2号 (unchanged) |
| `荣熙恒盈2号` | `SBAH99` | 荣熙恒盈2号 (unchanged) |

#### Regression Checks

```bash
npx tsx scripts/ma/_diag_bah99a_route.ts
```

---


### What This Fix Does NOT Change

- SBAH99 dividend formulas (`syncExDivAdjustedNav`, `rechainDerivedFromPrev`, etc.)
- SNF018 virtual-first FOF email priority
- SSG947 managed-product seed + email merge
- Main-class 荣熙恒盈2号 detail page and 在管产品 NAV pipeline

Still re-run SBAH99 checks after any edit to `email-nav-query.ts` or `managed-product-beian.ts`:

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/check_fof_nav_invariant.ts
```

---

## Dividend Rechaining (SBAH99 reference)

### Step 1 — Detect the ex-dividend date (`isLikelyDividendExDate`)

A date is considered ex-dividend when ALL of the following are true:
- Unit NAV drops more than **1.5%** vs previous day (`unitDrop > 0.015`)
- Cumulative NAV stays within **±5%** of its previous level (`cumRef ≥ prevCum × 0.995` and `≤ prevCum × 1.05`)

This works because on ex-div dates: unit drops sharply (dividend paid out) while cumulative stays near its prior level (since cumulative = unit + total dividends ever paid, and the new dividend adds to the total, offsetting the unit drop).

### Step 2 — Compute adj on the ex-dividend date (`syncExDivAdjustedNav`)

Use the **dividend-reinvestment formula**:

```
D_new = (cum_today - unit_today) - (cum_prev - unit_prev)   // new dividend per unit paid
adj_today = prevAdj × (unit_today + D_new) / unit_prev
```

- `D_new` is the newly distributed dividend per unit (increase in the cum−unit gap)
- This formula treats the dividend as immediately reinvested, so adj grows by more than cum
- Result: `adj_today > cum_today` ✓

This function **skips** dates where adj is already valid (`existingAdj >= cum`), so it does not override correct values from seed files.

### Step 3 — Forward-chain adj for subsequent dates (`propagateMissingAdjRows` + `rechainDerivedFromPrev`)

For every subsequent date after the ex-div event, use the **cumulative-ratio formula** (not unit ratio):

```
adj_today = prevAdj × cum_today / cum_prev
```

This keeps `adj / cum = constant` (the ratio established on the ex-div date). Since the ratio is set above 1.0 in Step 2, `adj > cum` is guaranteed for all future dates regardless of how far unit NAV moves.

**Why not unit ratio?**  
`cum = unit + D_offset` (constant offset after dividend). If adj grows at the unit rate, adj/cum drifts below 1 when unit falls. Using the cum rate keeps adj/cum fixed.

`propagateMissingAdjRows` also sets `cum_nav_withdrawal` when it is absent, so that chains of unit-only email rows (no cumulative provided) don't lose the adj/cum ratio.

---

## Rules for Future Code Changes

### Rule — Chinese market holidays

Every rule in this file that treats two consecutive NAV rows as one trading session must use the China A-share calendar. A gap that contains a State Council 放假调休 day is not one session. 春节, 国庆, 劳动节, 清明, 端午, 中秋, and 元旦 all create that gap. A plain weekend does not.

The calendar is `lib/server/china-trading-calendar.ts`, backed by `lib/cn-statutory-holiday-dates.json` (放假调休, including the extra weekdays) and `date-holidays` for the statutory core. `scripts/ma/cn_market_holidays.py` reads the same JSON for the 火富牛 Friday fetch. Do not keep a second list.

`gapCrossesCnStatutoryHoliday(earlier, later)` is true when a 放假 day sits strictly between the two dates. `sanitizeVShapeNavOutliers` must not flatten 复权 across that closure. The 2026 春节 closure is **2026-02-15 through 2026-02-23**. 荣熙优选10号B类 **2026-02-13** (火富牛 复权 **2.877796**) and **2026-02-24** (the next email) are consecutive rows in the series and are not one day. Treating them as one day pulled the 复权 down to the 累计. A Friday-to-Friday corrupt print that only crosses a weekend, such as SLA033 **2022-10-11**, is still repaired. The unit V-shape stays on; only the 复权 V-shape stands down when the gap contains a 放假 day, because a real 复权 premium across 春节 looked like a one-day spike and a bad 单位 print after 国庆 did not.

The JSON lists 放假调休 for **2018 through 2026**, plus **2027-01-01**. When the State Council publishes the next year’s 放假安排, add those dates to the JSON before that year starts. A missing 调休 weekday lets a one-day rule fire across the closure again.

### DO NOT touch these without re-verifying the invariant

| Function | Risk if changed |
|---|---|
| `syncExDivAdjustedNav` | Controls adj on ex-div dates — wrong formula breaks invariant immediately |
| `rechainDerivedFromPrev` | Used everywhere adj is re-derived — switching back to `unitRatio` for adj breaks invariant after unit drops |
| `propagateMissingAdjRows` | Fills adj for manual-upload rows — removing it leaves cum without adj for ops_team_nav_manual data |
| `alignPreDividendNavRows` | Sets pre-dividend rows to unit = cum = adj — threshold `hasDividendOffset` (≥ 0.03 with 1e-6 epsilon) determines which rows are "pre-dividend" |
| `hasDividendOffset` | Post-dividend regime gate (≥ 0.03 with epsilon). Must include 0.03 and exact-0.05 float gaps; a 0.05-only gate collapses 九鞅禾禧五号B类 / 禾瑞十号C类 smaller dividends until a later larger ex-div, then jumps |
| `repairAdjBelowCumRows` | Fixes stale legacy 复权 that drifted below 累计 when email refreshes unit+cum — runs before `alignPreDividendNavRows` |
| `repairAdjCollapsedToUnitRows` | Fixes legacy rows where 复权 = 单位 while 累计 >> 单位 (AVM354 pattern) — runs before `repairAdjBelowCumRows` |
| `filterEmailNavManageStream` | Must use `selectEmailNavSeriesRows` — reverting to `selectEmailSourceStream` breaks 在管产品 email unit correction |
| `mergeManagedProductDetailNav` | Post-seed email must merge against seed base via `mergeNavSeriesWithEmail` — pre-finalizing email alone loses unit/cum context |
| `applyEmailUnitNavCorrection` | Must learn unit/cum ratio from custody rows with distinct unit+cum, not only TA virtual subjects |
| `preferEmailNavRow` / `isPlausibleEmailUnitNav` | Reject 虚拟计提 share-count rows; prefer `product_code`-matched 净值表 — reverting to id-only tie-break breaks BAH99A FOF list |
| `isPlausibleEmailCumulativeNav` | Bounds only (0.1–100, cum ≥ unit). Do not restore a blanket `cum/unit > 2` reject — that cliffs a real 累计 (R0423B, SQX078). Stray cells and a frozen 累计 are cleared by `clearCorruptEmailCumulative` |
| `selectEmailNavSeriesRows` per-date fallback | Use share-class email only when no parent row exists for that date — reverting to global pool drops SBFM35 A-class dates |
| `repairSwappedCumAdjRows` | Fixes legacy rows where 累计 and 复权 DB columns are swapped (`cum > adj`) — disabling leaves SQX078-style corrupt 平台数据 |
| `sanitizeVShapeNavOutliers` | Removes single-day V-shaped legacy outliers (~7–15% dip/spike with flat neighbors). The 复权 test stands down when `gapCrossesCnStatutoryHoliday` is true — a 春节 / 国庆 closure is not one session (R0423B 2026-02-13). The unit test still runs (SLA033) |
| `preferLegacyNavRow` / `dedupeLegacyNavRowsByDate` | When group + per-fund tables disagree on ex-div dates, prefer the row whose 累计 stayed near the prior level (SLA063) — reverting to pri-only tie-break keeps wrong group cum |
| `resolveFundBeianHao` | Direct beian DB lookup must run before managed-product override — otherwise BAH99A routes to SBAH99 |
| `remapManagedProductBeianCode` | Do not remap A/B/C share-class codes (e.g. BAH99A) to parent 在管产品 beian |
| `lookupManagedProductOverride` | Must use share-class-aware name match — loose `includes` maps A类 names to parent managed product |
| `mergeLegacyWithTeamNav` | After a legacy tip with adj/cum premium, must clear under-premium / collapsed team 复权 before finalize — disabling re-breaks GA681A-style cliff (3.30→~2.52) on manual uploads without 复权 |
| `finalizeNavSeries` (call order) | `syncExDivAdjustedNav` must run before `propagateMissingAdjRows`, which must run before `refreshStaleDerivedFields`, then `repairAdjBelowCumRows`, then `alignPreDividendNavRows` |
| `shouldReplaceMergedSeriesWithValuation` | A one-point 估值表 mark must not replace a longer platform / 火富牛 series — see **Rule — one 估值表 point** |

### After any change to the NAV pipeline

Run a sanity check against 荣熙恒盈2号 (SBAH99) covering the 2026-04-30 to 2026-05-10 window and verify:
1. Every row satisfies `adj >= cum >= unit`
2. On the ex-div date (~2026-05-06), adj is slightly above cum (not equal, not far above)
3. adj/cum ratio is approximately constant after the ex-div date

You can use `scripts/ma/_check_nav_output.ts` for this:
```bash
npx tsx scripts/ma/_check_nav_output.ts
```

### Safe pattern for adding a new NAV source

Any new data source that provides rows for managed products must:
1. Map 累计净值 → `cum_nav_withdrawal` (not `cumulative_nav`)
2. Map 复权净值 → `cumulative_nav` (or leave it empty `""` to be computed)
3. If 复权净值 is not available, leave `cumulative_nav = ""` — `propagateMissingAdjRows` will fill it in

### Rule — one 估值表 point does not replace a better series

A product that already has a real NAV history from a better source (火富牛 `private_fund_nav`, platform / legacy tables, or an email 净值表 with more than one date) must not be touched by a **single** 估值表 point.

That point is meaningless. It is not a series, not a scale check, and not a reason to extend or replace the better source. Do not fetch it for the product page in the first place.

Applies to every 估值表 path that can feed the detail page or its cache:

- The product's own custody 估值表 (`ops_email_valuation_records` → `ops_email_nav_records`, `source = attachment_valuation_table`)
- A parent FOF 估值表 holding (`ops_managed_fof_underlying`, `ops_email_valuation_holdings`)
- `loadFundValuationNavFallbackSeries` and `shouldReplaceMergedSeriesWithValuation` in `lib/server/fund-detail-fast-path.ts`

**Do**

1. Count 估值表 dates for this product before using them. One date → skip the fetch and skip the merge. Leave the better series as it is.
2. Keep 火富牛 / platform history when it has more dates than the 估值表 mark. A lower unit NAV on that one older date is the fund rising later, not a second scale and not a >5% crash.
3. Write the detail cache from the better series. A one-point 估值表 result must not be persisted over it (`ops_private_fund_detail_nav_cache`).

**Do not**

- Do not call the valuation fallback, and do not copy that one custody row into `ops_email_nav_records`, when the only purpose is to extend or replace a longer 火富牛 / platform series.
- Do not let `isSparseGapUnitOnlyCrash` / `shouldReplaceMergedSeriesWithValuation` throw away the longer series because the single mark is more than 5% below the latest platform tip.
- Do not treat "platform tip is a few days old" as a reason to load a one-point 估值表. Staleness is not a second source.

**Case — 汇艾稳健6号 (SB2980)**

火富牛 already had 179 Fridays, 2023-06-26 `1.0000` through 2026-09-24 **`1.1550`** (成立以来 15.50%, 今年以来 8.27%). One custody 估值表 row, 2026-02-02 **`1.0787`**, was loaded because the platform tip was more than 5 days behind today. The crash check compared `1.0787` with `1.1550` and the product page kept only that one point. The 估值表 row sits between the 火富牛 neighbors (2026-01-30 `1.0713`, 2026-02-06 `1.0870`); it is the same series, one date, and it must not win.

A 估值表 history of **two or more dates** is unchanged: it can still extend a holdings-only fund, or replace the platform series when an overlapping date is a real scale mismatch (`valuationScaleMismatchesSeries`).

---

## Data Priority for FOF Underlying / List Views

When the same fund has both pre-investment manager NAV emails and post-investment TA emails:

```
TA虚拟净值 / 虚拟净值 body emails  (highest — invested position, unit + cumulative separated)
        ↓
资产净值公告 attachment_nav_table  (may store 累计净值 in the unit column when nav == cumulative_nav)
        ↓
legacy NAV tables
```

Post-investment sources are detected when the email subject contains `TA虚拟净值`, `【基金虚拟净值表现估算】`, `虚拟业绩报酬_`, or `虚拟净值` (excluding `虚拟净值表现` attachment estimates).

When only an attachment row exists but virtual history established a unit/cumulative ratio, infer unit NAV as `attachment_nav × (last_virtual_unit / last_virtual_cumulative)`.

List / FOF SQL: `buildEmailNavLatestJoins()` in `lib/server/email-nav-query.ts`.  
Nightly cache ETL: `BatchNavResolver` in `lib/server/list-cache-nav-batch.ts`.

This is separate from the 在管产品 detail merge pipeline below — do not change dividend formulas in `mergeNavSeriesWithEmail` when adjusting source priority.

Detail pages and chart series use `loadEmailNavSeries()` → `selectEmailNavSeriesRows()` (same virtual-first + unit correction as list cache).

---

## Data Priority for 在管产品 (Managed Products)

```
ops_team_nav_manual  (highest — manual Excel uploads)
        ↓
ops_email_nav_records  (email-parsed data, excluded for dates covered by manual)
        ↓
JSON seed files in data/managed-product-nav/<beian_hao>.json
```

When a verified xlsx seed exists:

- Seed rows are **authoritative through the seed's last date** (e.g. SSG947 through 2026-06-22).
- Email extends **after** that date via `mergeManagedProductDetailNav(seed, emailPoints, legacy)`.
- Post-seed email is merged **against the seed base** so cum/adj rechains from the verified tail — never finalized in isolation.

Email selection for 在管产品 uses the same path as the detail page: `loadManagedProductEmailPoints` → `filterEmailNavManageStream` → `selectEmailNavSeriesRows` → `applyEmailUnitNavCorrection`.

The managed product pipeline is in:
- `lib/server/team-nav-manage-pg.ts` → `loadManagedProductEmailPoints`, `loadManagedProductNavSeries`
- `lib/server/managed-product-nav-seed.ts` → `mergeManagedProductDetailNav`

---

## Data Priority for 私募详情 (platform NAV)

Applies to the private-fund detail series (`loadPrivateFundLegacyNavRows` → `mergeNavSeriesWithEmail`). This is the trust order. Do not let a lower source replace a higher one on the same date.

```
托管净值邮件   (highest)
        ↓
火富牛 fof99 API   (private_fund_nav)
        ↓
other platform tables (type6 / group / hy) and email that is not a 托管净值邮件
```

**托管净值邮件** is a custodian 净值表 or 业绩报酬试算: `source = attachment_nav_table`, or a subject/filename that contains both `托管` and `净值`/`试算`. It is not a 估值表 and not a TA虚拟净值 mail (`isCustodianNavEmailPoint`).

**火富牛** is `private_fund_nav`, filled by `FundPrice` (`GET /price`, one product, full history, 1 credit) or the Friday `FundMultiPrice` job. On an overlapping date it wins over type6, group, hy, 估值表, TA虚拟净值, and any other non-custodian email. Those emails may still add a date that 火富牛 does not have.

Rows that are not tagged `legacy_origin = "fof99"` keep the previous behavior: email still overwrites them. Managed-product manual uploads stay above this ladder (`ops_team_nav_manual`).

The Friday multi-fund job still does not overwrite a date it already stored (`ON CONFLICT DO NOTHING`). An operator one-product replace is `python scripts/ma/fof99_admit_weekly.py --codes CODE --replace` (still 1 credit, and a same-day `batch_id` is not charged twice).

---

## Known Limitations

- Micro-dividends where unit NAV still rises on the ex-div date (market return > dividend per unit) are **not detected** by `isLikelyDividendExDate` since there is no unit drop. For large dividends like 荣熙恒盈2号's 0.21/unit this cannot happen.
- `复权净值` is normally **computed** by the pipeline when `ops_team_nav_manual.adjusted_nav` is null. Slight numerical differences vs fund-manager-provided adj values are expected (~0.001–0.003 range). When a legacy series already carries adj/cum premium, the merge path must preserve it (see operator rule below) — do not force adj = cum by hand.

---

## Operator rule — manual team NAV uploads

Applies whenever operators upload team NAV Excel into `ops_team_nav_manual` (unit + 累计, with or without 复权) after a legacy / platform series that already has **adj > cum** premium (e.g. GA681A tip adj/cum ≈ 1.311).

### What the pipeline does now (required)

1. Upload unit + 累计 as usual. Leaving `adjusted_nav` null is fine.
2. `loadManagedProductNavSeries` may finalize the team stream alone first (复权 temporarily ≈ 累计).
3. `mergeLegacyWithTeamNav` (**must not be bypassed**) detects legacy-tip adj/cum premium (>0.05), **clears** team 复权 that is collapsed to 累计 **or** whose adj/cum is >0.05 below the tip ratio, then `finalizeNavSeries` rechains 复权 forward from the legacy tip so the premium continues across the handoff.

### Optional

- You **may** also supply a correct `adjusted_nav` in the upload that already carries the same premium (adj/cum ≈ tip ratio). That is helpful but not required after the GA681A merge fix.

### What NOT to do

- **Do not** hand-edit stored `adjusted_nav` to equal 累计 (or otherwise strip premium) "to make the chart look flat" — that recreates the GA681A cliff.
- **Do not** bypass `mergeLegacyWithTeamNav` / finalize the team stream in isolation as the final series when a legacy tip with premium exists.
- **Do not** assume "unit + 累计 only upload ⇒ 复权 should equal 累计 forever" after a premium legacy tip — 复权 must rechain from that tip.

### Quick check after upload

On the product detail page, confirm the first team date's 复权 is continuous with the legacy tip (no multi-tenths drop) and `adj >= cum >= unit` holds through the tip. For GA681A the tip should stay near **3.39**, not ~2.62.

---

## What Was Fixed (百奕小天鹅2号B类 — 2026-06-22 Dividend)

### Context

The fund paid a large dividend (~0.3384/unit) on 2026-06-22 (ex-date). Excel verified:

| Date | 单位净值 | 累计净值 | 涨跌幅 |
|---|---|---|---|
| 2026-06-18 | 1.3552 | 1.3552 | +1.29% |
| 2026-06-22 | 1.0500 | 1.3884 | **+2.45%** |
| 2026-06-23 | 1.0192 | 1.3576 | -2.93% |

Before fixes, the UI showed unit=cum=adj=1.05 on 2026-06-22 and price_change=−22.82%.

### Fix 1 — `email-nav-extract.ts` section 2b (`perfRowM` index)

In the Huatai 虚拟业绩报酬 body-table parser, `cumulativeNav` was reading `perfRowM[7]` (unit NAV) instead of `perfRowM[8]` (actual cumulative NAV). Changed index from 7 → 8.

Row format: `CODE FUNDNAME DATE S-CODE INVESTOR HOLDINGS VIRTUAL_NAV UNIT_NAV CUM_NAV`  
Groups: `[6]=VIRTUAL_NAV  [7]=UNIT_NAV  [8]=CUM_NAV`

### Fix 2 — `email-nav-query.ts` `rechainDerivedFromPrev` / `refreshDerivedForUnitOnlyEmailRows`

When an email provides both unit and cumulative NAV (no adj), the date is added to `unitOnlyEmailDates` so `refreshDerivedForUnitOnlyEmailRows` can rechain `复权净值`. However, `rechainDerivedFromPrev` was called **without** the current cum, so `isLikelyDividendExDate` used unit (1.05) as the cumulative reference. That caused the check `cumRef >= prevCum * 0.995` (1.05 ≥ 1.3484) to fail, so it fell through to the non-dividend path and **overwrote the correct cum (1.3884) with unit (1.05)**.

Fix: `rechainDerivedFromPrev` now accepts an optional `currCum` argument. `refreshDerivedForUnitOnlyEmailRows` reads `cum_nav_withdrawal` from the merged row and passes it as `currCum`. When the dividend check passes, `cum = currCum` is used directly instead of estimating from the unit ratio.

### Fix 3 — `email-nav-query.ts` `recomputeNavPriceChanges`

On dividend ex-dates the economic return is the cumulative NAV ratio, not the unit ratio. The function was always dividing by the unit NAV, producing -22.5% instead of +2.45%. Fix: when `isLikelyDividendExDate` is true for the current row, use the cum ratio `(currCum / prevCum - 1) * 100` for `price_change`.

### Fix 4 — `nav-cleaner.ts` `detectColumns` adjustedScore threshold

`adjustedIndex` was assigned whenever `adjustedScore > 1`. Since a fully-numeric column has a baseline score of 3 (`numericCount/sampleCount × 3`), any column could be picked as the 复权净值 column even with no matching header. In 3-column attachments (date, unit, cum) the last column was wrongly treated as adj, shifting unitIndex to the cum column. Raised threshold to `> 4` so a header keyword match (adds 5) is required before assigning a column as 复权净值.

---

## What Was Fixed (2026-06-30 — site-wide loading hang, stale FOF cache, copy button, stale test)

A user reported fund detail pages stuck on 加载中 / blank white pages, plus 荣熙恒盈2号A类 (BAH99A) still showing a wrong NAV in FOF概览. Four distinct issues were found and fixed.

### Fix 1 — Site-wide loading hang from a PostgreSQL lock cascade

**Symptom:** Clicking any fund hung on 加载中; some pages rendered fully blank (the dashboard layout returns `null` while `/api/auth/me` is pending, and that request was frozen too). Server logs showed `connect ECONNREFUSED` and a growing queue of stuck connections.

**Root cause — a 3-step cascade on `ops_email_nav_records`:**

1. A `SELECT … ILIKE '%…%'` on `ops_email_nav_records` ran for **40+ minutes** (full table scan), holding a shared lock.
2. Every new server worker calls `ensureEmailNavTable()`, which ran `CREATE TABLE IF NOT EXISTS` + `ALTER TABLE … ADD COLUMN`. That DDL needs an `ACCESS EXCLUSIVE` lock, so it **queued behind** the slow SELECT.
3. Once DDL is queued for a lock, PostgreSQL blocks **all** subsequent reads/writes on that table — so every API request (including `/api/auth/me`) froze. 12+ connections piled up.

**The Correct Fixes Applied:**

| Area | File / function | What changed |
|---|---|---|
| Per-query safety net | `lib/db.ts` `makePool` | Added `statement_timeout: 60_000`, `connectionTimeoutMillis: 10_000`, `idleTimeoutMillis: 30_000`. Because `statement_timeout` counts lock-wait time, a stuck SELECT **or** a lock-waiting `ALTER TABLE` now aborts after 60 s instead of hanging forever — worst case is a brief stall, never a site-wide freeze. Applies to every table's DDL, not just email. |
| Skip DDL on the hot path | `lib/server/email-nav-pg.ts` `ensureEmailNavTable` / `_runEnsure` | Now first checks `information_schema.columns` + `pg_constraint`. If the table, both migrated columns (`attachment_filename`, `adjusted_nav`), and the `uq_email_nav_record_date` constraint already exist (the normal production case), it **skips all DDL** — so it never takes an `ACCESS EXCLUSIVE` lock. DDL runs only on first deploy. |

**Recovery action (one-time):** terminated the 40-min SELECT and the queued `ALTER TABLE` with `pg_terminate_backend`, which instantly unblocked the connection queue. Diagnostic/recovery script: `scripts/ma/_kill_blocking_queries.ts` (run with `--kill`).

**Rule:** never run `ALTER TABLE` unconditionally on a request path. Guard all `ensureXxxTable()` helpers with an existence check, and rely on the pool `statement_timeout` as the backstop.

### Fix 2 — 荣熙恒盈2号A类 (BAH99A) wrong NAV was a stale cache, not the email logic

The email-selection logic was already correct (verified: `selectEmailNavSeriesRows` and `BatchNavResolver` both return **1.2729**, correctly rejecting the `6273466.11` 虚拟计提净值表 share-count row via `isPlausibleEmailUnitNav` / `preferEmailNavRow`). But `ops_fof_overview_list_cache` still held the old `6273466.11` from **before** the BAH99A fix was deployed — and its nightly rebuild had not re-run (likely killed by the lock cascade above).

**Fix:** rebuilt the cache via `refreshFofOverviewListCache()` (recomputes all 44 funds from the corrected `BatchNavResolver`, so already-correct funds stay correct). BAH99A cache went `6273466.11 → 1.2729` (daily return −0.14%). Script: `scripts/ma/_refresh_fof_cache.ts`.

**Rule:** `ops_fof_overview_list_cache` only auto-rebuilds when **empty** (`ensureFofOverviewListCachePopulated`) or via the nightly ETL. After deploying any email-selection / NAV fix, rebuild the cache or the FOF list keeps serving stale values.

### Fix 3 — Copy button next to product names did nothing over plain HTTP

**Root cause:** the internal site is served over **plain HTTP** (`http://8.154.33.143`). `navigator.clipboard` only exists in *secure contexts* (HTTPS / localhost), so it was `undefined`, the call threw, and an empty `catch` swallowed it silently.

**Fix** (`components/ma/copyable-inline-text.tsx`): added `copyTextToClipboard()` — uses `navigator.clipboard` only when `window.isSecureContext`, otherwise falls back to a hidden-textarea + `document.execCommand("copy")`. Covers all `CopyableInlineText` / `CopyableProductName` / `CopyableProductText` / `FundProductNameLink` usages.

### Fix 4 — Stale assertion in `scripts/test-nav-rechain.mjs`

The `adj pct ~ -2%` assertion checked `adj_0622 / adj_0618 ≈ −2.02%`. That encoded the **old unit-ratio** adj rechain, which commits `1caf71ae` / `b50e3237` deliberately replaced with **cum-ratio** rechaining (see "Step 3 — Forward-chain" above). With cum-ratio rechaining the adj move is −1.74% (correct), while −2.02% is actually the **unit-NAV daily return** (`price_change`).

**Fix:** the assertion now checks the two correct properties instead: (1) the 0622 `price_change` ≈ −2.02% (unit-based daily return on a non-ex-div date), and (2) the adj/cum ratio is preserved between 0618 and 0622 (constant ratio ⇒ cum-ratio rechain). This was a stale test, **not** a code regression — the cum-ratio behavior is the documented, intended one.

### What this session did NOT change

- No change to any protected NAV function (`syncExDivAdjustedNav`, `rechainDerivedFromPrev`, `propagateMissingAdjRows`, `repairAdjBelowCumRows`, `mergeNavSeriesWithEmail`, etc.) — `lib/server/email-nav-query.ts` and `managed-product-nav-seed.ts` are byte-identical to before.
- All regression checks pass afterward: `scripts/test-nav-rechain.mjs` (40+ assertions), `scripts/ma/check_fof_nav_invariant.ts` (all 44 funds `adj ≥ cum ≥ unit`), `scripts/ma/_diag_bah99a_route.ts` (routing).

---

## What Was Fixed (六妙星九紫一号 — SBPC20, 2026-07-02 — historical cum/adj losing dividend offset)

### The Problem

The fund detail page for 六妙星九紫一号 showed `累计净值: 1.3936` and `复权净值: 1.3936` on 2026-07-01 (correct), but all historical rows displayed `单位净值 = 累计净值 = 复权净值` (e.g. 1.1603 for 2026-06-30), hiding the dividend offset entirely. Additionally, 2026-07-01 incorrectly showed `-20.11%` daily change.

**What the email DB actually contained (correct data all along):**

| Date | nav (unit) | cumulative_nav | Source |
|---|---|---|---|
| 2026-06-11 | **1.000000** | 1.213100 | attachment_nav_table (CORRECTION email) |
| 2026-06-12 | 1.016000 | 1.229100 | attachment_nav_table |
| 2026-06-30 | 1.160300 | 1.373400 | attachment_nav_table |
| 2026-07-01 | 1.180500 | 1.393600 | attachment_nav_table |

### Root Causes (Two Interacting Bugs in `preferEmailNavRow`)

**Bug 1 — CORRECTION email lost on 2026-06-11 (ex-dividend date)**

The fund sent a correction email `【返账更正重发：净值更新】` with the correct ex-dividend unit NAV (1.000000). The original email had nav=1.213100 (wrong, unit=cum).

Both are `attachment_nav_table` (same tier). The correction arrived with a higher DB id. In `preferEmailNavRow`, within the same tier, the first row (wrong original) was kept. The correction was discarded.

Result: `selectEmailNavSeriesRows` returned nav=1.213100, cum=1.213100 for 2026-06-11 — no dividend offset detected.

**Bug 2 — FOF-manager "虚拟业绩报酬" body emails overrode correct attachment rows (2026-06-12 to 2026-06-30)**

Every day in this window had multiple row types:
- `attachment_nav_table`: nav=1.157100, cum=1.370200 ← **correct post-dividend structure**
- `body_table` (subject `虚拟业绩报酬_衡颐海泰1号…_SBPC20_…`): nav=1.157100, cum=1.095400 ← **FOF manager fee calculation accrual, wrong cum**

The `虚拟业绩报酬_` subject pattern sets `emailNavSourceTier = -1` (highest priority, added for SNF018). So the body_table row had tier **−1** and the attachment had tier **0**. The body_table row **won every date**, replacing correct cum 1.3702 with wrong cum 1.0954.

Result: All 2026-06-12 to 2026-06-30 dates used incorrect cumulative → `findFirstDividendRowIndex` could not find a pre-2026-07-01 dividend row → `alignPreDividendNavRows` swept everything to unit=cum=adj → 2026-07-01 appeared as the "first dividend" with a -20.11% change.

**Why SNF018 was not broken:** for SNF018, the attachment stores **cumulative in the unit field** (nav ≈ cum → no distinct cumulative). The new guard only protects attachment rows that already have a distinct cumulative, so SNF018 virtual rows still correctly win.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Attachment wins over virtual when it carries the dividend offset | `lib/server/email-nav-query.ts` `preferEmailNavRow` | When a virtual email (tier -1) would override an attachment_nav_table row (tier 0): check if the attachment has a distinct cumulative (cum ≠ unit). If yes, keep the attachment. SNF018 attachments have nav ≈ cum (no distinct), so virtual still wins there. |
| Correction emails win over original same-tier rows | `lib/server/email-nav-query.ts` `preferEmailNavRow` | Within the same source tier, if the candidate has a distinct cumulative (ex-dividend structure: unit dropped, cum stayed up) and the current does not (unit = cum), prefer the candidate. This causes "返账更正重发" correction emails to replace the original wrong attachment. |

Note: the earlier `refreshStaleDerivedFields` change (passing `currCum`) is also retained — it is a correct defensive fix for funds where the platform DB stores the correct cumulative but a stale adj might be overwritten without the currCum parameter.

### What This Fix Does NOT Change

- `syncExDivAdjustedNav`, `rechainDerivedFromPrev`, `propagateMissingAdjRows`, `repairAdjBelowCumRows` — all unchanged.
- SBAH99 dividend formulas — unchanged (managed product seed path).
- SNF018 virtual-first FOF email priority — **unchanged**. SNF018 attachments store cum-as-unit (nav ≈ cum → no distinct cumulative), so the new guard does not trigger and virtual emails still win.
- SSG947 managed-product seed + email merge — unchanged.
- BAH99A routing — unchanged.
- `emailNavSourceTier` itself — unchanged; tier -1 for virtual emails is preserved.

### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 | 复权净值 | 涨跌幅 |
|---|---|---|---|---|
| 2026-06-11 | 1.0000 | 1.2131 | 1.2131 | −19.48% (unit ratio; cum also dipped) |
| 2026-06-25 | 1.1571 | 1.3702 | 1.3702 | +2.10% |
| 2026-06-30 | 1.1603 | 1.3734 | 1.3734 | +0.35% |
| 2026-07-01 | 1.1805 | 1.3936 | 1.3936 | **+1.74%** (was −20.11%) |

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/check_fof_nav_invariant.ts
```

All 43 test assertions pass. All 52 FOF底层 funds satisfy `adj >= cum >= unit`.

---

## What Was Fixed (2026-07-09 — SBPC20 Jul 8 unit=cum=adj regression)

**Symptom:** Fund detail for **六妙星九紫一号 (SBPC20)** showed **单位净值 = 累计净值 = 复权净值 = 1.1565** on **2026-07-08** (reference platform: unit **1.1565**, cum **~1.3696**, adj **~1.4030**). Historical Jun–Jul rows also collapsed to unit-only after **2026-06-11**.

**Root cause (two gaps in the prior SBPC20 fix):**

1. **`preferEmailNavRow` was one-directional** — attachment-wins-over-virtual only fired when attachment was already `current` and virtual was `candidate`. When a **虚拟业绩报酬** row was stored first, later attachment rows could not displace it.
2. **Merge accepted virtual `cum` below unit** — FOF fee-accrual body emails carry cum slightly under unit; `hasDistinctCumulative` treated that as valid 累计, blocking rechaining from the Jun-11 dividend anchor.

**Fix (extends 2026-07-02 SBPC20 logic; SNF018 virtual-first unchanged):**

| Area | File / function | What changed |
|---|---|---|
| Symmetric attachment guard | `preferEmailNavRow`, `emailRowHasAttachmentDividendOffset` | When virtual is `current` and attachment is `candidate`, keep attachment if it has post-dividend cum > unit |
| Reject sub-unit email cum | `isUsableEmailCumulativeNav`, `mergeNavSeriesWithEmail` | Ignore email 累计 when cum < unit; finalize rechains from prior dividend row |

**Verified after fix (2026-07-08):** unit **1.1565**, cum **1.3696**, adj **1.3696**; **2026-07-01** daily change **+1.74%** (not −20%).

Regression: `npx tsx scripts/test-nav-rechain.mjs` (SBPC20 Jul 8 virtual-first + merged cum cases).

**Does NOT change:** SNF018 virtual-first, SNF018 legacy-adj keep, SBAH99, SSG947, SLA063, SQX078, SBPU97 fixes.

---

## What Was Fixed (2026-07-09 — SBPC20 legacy tail overwriting email 累计)

**Symptom:** After deploy, fund detail still showed **单位 = 累计 = 复权** on recent dates and a **sharp drop** on the 复权 chart — even though email-only merge was correct.

**Root cause:** `mergeNavSeriesWithEmail` correctly stored email **累计** (e.g. **1.3696** on 2026-07-08), then added those dates to `unitOnlyEmailDates` because attachment `adjusted_nav` equalled cum. `refreshDerivedForEmailRows` **rechained both cum and adj** from pre-email legacy rows (Feb–May platform data with unit = cum), wiping the email 累计.

**Fix:** Split email-derived dates into **`adjOnlyEmailDates`** (email supplied unit + cum, rechain 复权 only) vs **`unitOnlyEmailDates`** (unit only, rechain both). `refreshDerivedForEmailRows` preserves email 累计 on adj-only dates.

**Verified (2026-07-08, legacy + email path):** unit **1.1565**, cum **1.3696**, adj **1.3696**; chart no longer cliffs at unit-only scale.

---

## What Was Fixed (衡颐海泰1号 — SBPU97, 2026-07-06 — wrong seed scale caused NAV cliff)

### The Problem

Fund detail page for **衡颐海泰1号** showed a corrupt NAV series:

| Date | Shown (wrong) | Expected |
|---|---|---|
| 2026-06-26 | unit **1.5848** | unit **~1.068** |
| 2026-06-29 | unit **1.0733** (−32.27% daily) | unit **~1.073** (smooth) |
| 2026-07-02 | unit 1.0775 | unit **~1.078** |

Symptoms: 收益曲线 showed a sharp cliff at the end; 成立以来最大回撤 inflated to **−37%**; header metrics (latest unit ~1.08, +7.75% since inception) disagreed with the historical table/chart (~1.58 scale).

### Root Cause

`data/managed-product-nav/SBPU97.json` was built from **`低波稳健FOF 1号合并净值.xlsx`** — the internal **merged FOF portfolio** NAV (~1.48–1.58 scale, history back to 2023-12-29).

The product detail page for **衡颐海泰1号** must use the **product unit NAV** (~1.0 at inception 2026-03-10, ~1.07 by June 2026), verified in `衡颐海泰1号净值20260626.xlsx`.

Post-seed email rows (correct ~1.07 scale) were merged after the wrong seed tail (~1.58), producing the −32% cliff.

**Do not** use the merged FOF xlsx as the managed-product seed for SBPU97. That file remains for FOF weekly reports via `BUNDLED_FOF_NAV_BY_BEIAN` in `lib/server/fof-weekly-report.ts`.

### The Correct Fix Applied

| Area | What changed |
|---|---|
| Seed file | Rebuilt `data/managed-product-nav/SBPU97.json` from `衡颐海泰1号净值20260626.xlsx` (71 rows, 2026-03-10 → 2026-06-23, unit ~1.0 → ~1.0682) |
| FOF weekly report | `resolveBundledNavDateRange` in `fof-weekly-report.ts` reads date span from bundled merged xlsx, not product seed — weekly reports still use `低波稳健FOF 1号合并净值.xlsx` |
| Pipeline | **No NAV merge code changes** — existing `mergeManagedProductDetailNav` seed+email merge is correct once the seed scale matches the product |

Rebuild command:

```bash
npx tsx scripts/ma/build_managed_nav_seed.mjs "衡颐海泰1号净值20260626.xlsx" SBPU97 --all
```

Verify:

```bash
npx tsx scripts/ma/compare_sbpu97_nav.mjs "衡颐海泰1号净值20260626.xlsx"
```

### What This Fix Does NOT Change

- `preferEmailNavRow`, `mergeNavSeriesWithEmail`, `syncExDivAdjustedNav`, etc. — unchanged
- SBAH99 / SNF018 / SSG947 / BAH99A / SBPC20 / SLA063 / SQX078 fixes — unchanged
- FOF weekly report bundled nav (`低波稳健FOF 1号合并净值.xlsx`) — unchanged

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/compare_sbpu97_nav.mjs "衡颐海泰1号净值20260626.xlsx"
```

After deploy, refresh managed-products cache if the list still shows stale values:

```bash
npx tsx scripts/ma/email_nav_etl.ts --refresh-only
```


### Problem 1 — Fund detail page returned HTTP 404

Clicking 木莲安澜1号A类 in the 在管产品 list navigated to `/ma/dashboard/private-funds/ATL22A`. The API returned 404 because `ATL22A` was not in `MANAGED_PRODUCT_BEIAN_OVERRIDES`, and none of the DB lookup tables (`private_fund_info`, `private_fund_info_bfl`, `type6_ops_team_full`) had a row for this code. `lookupFundInfoFallback("ATL22A")` also returned null since the email records used the product name rather than the code.

**Fix:** Added `木莲安澜1号A类: "ATL22A"` to `MANAGED_PRODUCT_BEIAN_OVERRIDES` in `lib/server/managed-product-beian.ts`.

- `lookupManagedProductOverride("ATL22A")` now returns `{ product_name: "木莲安澜1号A类", beian_hao: "ATL22A" }`, which satisfies `lookupFundInfoFallback` and the detail API.
- The share-class guard in `managedProductOverrideNameMatches` ensures "木莲安澜1号" (no share class) does **not** match this override — the fix is share-class–scoped.
- Since there is no seed file (`data/managed-product-nav/ATL22A.json`), `resolveManagedProductListNavAt("ATL22A", ...)` returns null and the managed override path in the cache refresh falls through to the email/legacy NAV resolver — no change to the list view values.

### Problem 2 — 最新涨跌幅 and period returns empty (root cause)

Diagnosis confirmed: ATL22A's NAV data never comes from `ops_email_nav_records` (0 rows). The nav 1.1020 shown in the UI comes from `ops_managed_fof_underlying` — the FOF fund's 估值表 attachment that lists ATL22A as a holding. Only **one** such row exists (valuation_date = 2026-06-30). `fof_underlying_summary.latest_return_pct = null` for ATL22A. Legacy tables have historical data but only under `beian_hao = 'SATL22'` / `product_name = '木莲安澜1号'` (the parent fund, with different NAVs from the A-class). `BatchNavResolver` finds no data under `ATL22A` or `木莲安澜1号A类`.

With one data point, `resolvePreviousNav` finds no T-1 nav → `calcDailyReturnPct` returns null. `calcPeriodReturns` also returns all-null.

**Fix 1 — Forward-looking (automatic as more data arrives)**:
Added `loadManagedUnderlyingNavHistory` in `lib/server/managed-fof-underlying-pg.ts` that loads ALL historical `ops_managed_fof_underlying` entries within the lookback window. `BatchNavResolver` now exposes `setValuationNavHistory(byCode, byName)` so these FOF-holding NAV points are included in `resolveAt` and `buildMergedHistory` as a last-resort fallback (after email / type6 / legacy all miss). `refreshFofOverviewListCache` in `lib/server/fof-overview-list-cache-pg.ts` now calls `loadManagedUnderlyingNavHistory` and injects it into the resolver.

Effect: once the FOF's next monthly 估值表 is parsed (adding e.g. a 2026-07-31 row for ATL22A), the 最新涨跌幅 will be computed automatically. After two months, the 1-month return will also populate.

**Fix 2 — fallbackReturnPct**:
`calcDailyReturnPct` was also changed to return `fallbackReturnPct` (from `fof_underlying_summary.latest_return_pct`) when no T-1 nav is found. For ATL22A this is currently null too, so no immediate effect — but will work if the field is populated.

**Why returns remain empty now**: only one data point exists (June 30). The system needs ≥ 2 months of FOF 估值表 data for 最新涨跌幅 to compute, ≥ 1 month offset for period returns.

**To populate returns immediately**: create a seed file `data/managed-product-nav/ATL22A.json` with actual A-class historical NAV data, or re-parse older FOF 估值表 emails that include ATL22A as a holding (those would add more rows to `ops_managed_fof_underlying`).

### What This Fix Does NOT Change

- No change to `syncExDivAdjustedNav`, `rechainDerivedFromPrev`, `propagateMissingAdjRows`, `repairAdjBelowCumRows`, `mergeNavSeriesWithEmail`, or `finalizeNavSeries` call order.
- SBAH99 dividend formulas — unchanged.
- SNF018 virtual-first FOF email priority — unchanged.
- SSG947 managed-product seed + email merge — unchanged.
- BAH99A routing — unchanged.
- SBPC20 attachment-wins-over-virtual logic — unchanged.

### After deployment

The FOF overview cache was already rebuilt using the new `loadManagedUnderlyingNavHistory` injection. To rebuild the managed products cache too:

```bash
npx tsx scripts/ma/email_nav_etl.ts --refresh-only
```

To rebuild the FOF overview cache:

```bash
npx tsx scripts/ma/_refresh_fof_cache.ts
```

Then verify regression:

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/check_fof_nav_invariant.ts
```

---

## What Was Fixed (杉阳云杉混合1号 — SLA063, 2026-07-03)

### The Problem

Fund detail page and tracking list showed corrupt NAV on **2022-10-11**:

| Symptom | Wrong value |
|---|---|
| 复权净值 chart | Sharp V-shaped dip on 2022-10-11 |
| 成立以来最大回撤 | **−11.43%** (should be ~3%) |
| 近六个月收益 (list) | **−11.43%** (should be small positive) |
| 累计净值 / 复权净值 | Distorted around the bad row |

Correct reference (platform 净值): smooth 复权 curve, max drawdown ~3%, latest cum **1.4390**, adj **~1.5072**.

### Root Cause

备案号 is **SLA063** (not SLA033). On **2022-10-11** (real dividend ex-date, unit 1.127 → 1.000) two legacy tables disagree:

| Source | unit | 累计 | 复权 |
|---|---|---|---|
| `private_fund_nav_group` (wrong) | 1.000 | **1.139** | **1.139** |
| `private_fund_nav` (correct) | 1.000 | **1.265** | **1.283** |

`loadPrivateFundLegacyNavRows` used `DISTINCT ON (price_date) … ORDER BY pri ASC`, so the **group** row (lower pri) always won — collapsing cum/adj to the post-div unit level and creating the chart V-dip (−11.43% max drawdown / stale 近六个月收益).

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Legacy source tie-break | `preferLegacyNavRow`, `dedupeLegacyNavRowsByDate` | On ex-div unit drops, prefer the row whose 累计 stayed near the prior level (or keeps dividend offset). |
| Legacy loader | `loadPrivateFundLegacyNavRows` | Fetch all pri rows, dedupe in JS instead of SQL `DISTINCT ON pri`. |
| Detail API | `app/ma/api/private-funds/[beian_hao]/route.ts` | Uses `loadPrivateFundLegacyNavRows` (same dedupe path). |
| V-shape outlier removal | `sanitizeVShapeNavOutliers` | Still handles non-ex-div single-day corrupt rows (separate pattern). |

### What This Fix Does NOT Change

- `syncExDivAdjustedNav`, `rechainDerivedFromPrev` formulas — unchanged.
- SBAH99 / SNF018 / SSG947 / BAH99A / SBPC20 fixes — unchanged.
- `preferEmailNavRow`, `alignPreDividendNavRows` — unchanged.

### After deployment

| List cache period returns | `BatchNavResolver.calcPeriodReturns`, `loadLegacyNavBatch` | Use **复权净值** (`return_nav`) for ret_1w/1m/3m/6m/1y when legacy adj is available; legacy batch uses same `dedupeLegacyNavRowsByDate` as detail page. |

```bash
npx tsx scripts/ma/email_nav_etl.ts --refresh-only
```

Regression checks:

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/check_fof_nav_invariant.ts
```

---

## What Was Fixed (奇盾抱朴专享1号 — SSGD35, custody-only 估值表)

### The Problem

Funds like **奇盾抱朴专享1号** (SSGD35) receive custody **估值表** emails but no dedicated **净值表**. The FOF底层 list showed latest unit NAV (e.g. **1.0878** on 2026-06-30) but **最新涨跌幅** and period returns (近一周/一月/三月) were empty.

### Root Causes

1. **Zip 估值表 skipped NAV ingest** — In `email-parse-fetch.ts`, unit NAV was only copied from 估值表 attachments when `!isValuationZipFilename(att.filename)`. Valuation zips saved full holdings to `ops_email_valuation_records` but never wrote NAV rows to `ops_email_nav_records`.

2. **Historical gap** — Even non-zip 估值表 rows with `unit_nav` in `ops_email_valuation_records` were not backfilled into `ops_email_nav_records`. `BatchNavResolver` / `loadEmailNavBatch` only read the NAV table, so period returns had ≤ 1 data point.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Zip + non-zip 估值表 NAV ingest | `email-parse-fetch.ts` | When an email has no 净值表 attachment, copy unit NAV from **every** 估值表 payload (including zip inner files) into `ops_email_nav_records` with `source = attachment_valuation_table` |
| Historical backfill | `email-valuation-nav-backfill.ts` `backfillCustodyValuationNavFromRecords` | Idempotent upsert of all plausible custody 估值表 `unit_nav` rows into `ops_email_nav_records`; skips FOF multi-level sheets via `isFofUnderlyingValuationEmailRow` |
| ETL hook | `email-parse-fetch.ts`, `email_nav_etl.ts` | Run backfill after valuation upsert (parse) and in `--refresh-only` before list-cache rebuild |

### What This Fix Does NOT Change

- `preferEmailNavRow`, `EMAIL_NAV_PRIMARY_SOURCE_FILTER`, virtual-first priority (SNF018) — 净值表 / TA virtual still beat 估值表 at read time
- SSG947 custody ratio learning, seed merge, SBPC20 attachment-wins-over-virtual — unchanged
- SBAH99 dividend formulas — unchanged
- FOF multi-level 估值表 rejection — unchanged; backfill uses the same guard

### After deployment

Backfill existing valuation history and rebuild FOF cache:

```bash
npx tsx scripts/ma/email_nav_etl.ts --refresh-only
```

Or full re-parse:

```bash
npx tsx scripts/ma/email_nav_etl.ts --days=400
npx tsx scripts/ma/_refresh_fof_cache.ts
```

Regression checks:

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/check_fof_nav_invariant.ts
```

---

## What Was Fixed (特夫郁金香全量化 — SQX078, 2026-07-03)

### The Problem

Fund detail page **平台数据** table for 特夫郁金香全量化 showed corrupt 累计净值 / 复权净值 on several recent dates (e.g. **2026-05-18**, **2026-05-22**, **2026-05-25**):

| Date | Shown (wrong) | Expected |
|---|---|---|
| 2026-05-18 | unit 1.0889, cum **2.7925**, adj **2.2526** | unit 1.0889, cum **2.2526**, adj **2.7925** |
| 2026-05-25 | unit 1.1056, cum **2.8354**, adj **2.2693** | unit 1.1056, cum **2.2693**, adj **2.8354** |

Symptoms: **adj < cum** (violates `adj >= cum >= unit`), 涨跌幅 on 复权净值 chart/table inconsistent with unit moves, and 复权净值 line distorted on affected dates.

Correct reference row (2026-05-15 and 2026-05-29 were already fine):

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---|---|---|
| 2026-05-29 | 1.0984 | 2.2621 | 2.8169 |

### Root Cause

Some legacy platform ingest rows stored **累计净值 in `cum_nav_withdrawal`** and **复权净值 in `cumulative_nav`** with the two values reversed. `repairAdjBelowCumRows` cannot fix this — it rechains adj upward from prior rows but does not swap mis-mapped columns.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Column swap repair | `repairSwappedCumAdjRows` | When `cum > adj` and both are materially above unit, swap the two fields so `adj >= cum >= unit` |
| Pipeline order | `finalizeNavSeries` | Runs `repairSwappedCumAdjRows` immediately after `sanitizeMisassignedUnitNavRows`, before V-shape / dividend logic |

### What This Fix Does NOT Change

- `syncExDivAdjustedNav`, `rechainDerivedFromPrev`, `propagateMissingAdjRows` — unchanged.
- SBAH99 dividend formulas — unchanged.
- SNF018 virtual-first FOF email priority — unchanged.
- SSG947 managed-product seed + email merge — unchanged.
- BAH99A routing / plausible-nav guards — unchanged.
- SBPC20 attachment-wins-over-virtual — unchanged.
- SLA063 `preferLegacyNavRow` ex-div tie-break — unchanged.

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/check_fof_nav_invariant.ts
```

---

## What Was Fixed (特夫郁金香全量化 — SQX078, 2026-07-16 — 复权净值 understated on email tail)

### The Problem

Fund detail **收益曲线 (复权净值)** and headline 成立以来收益 for **特夫郁金香全量化 (SQX078)** were ~0.7% below reference platforms (e.g. adj **2.8351** vs **2.8544** on 2026-07-15 with matching unit/cum). The chart shape on the post-2026-06 email tail looked compressed vs reference.

| Date | 单位净值 | 累计净值 | 复权净值 (wrong) | 复权净值 (reference) |
|---|---|---|---|---|
| 2026-07-15 | 1.1130 | 2.2767 | **2.8351** | **2.8544** |
| 2026-07-14 | 1.1142 | 2.2779 | **2.8366** | **2.8574** |

### Root Causes

1. **`applyEmailUnitNavCorrection` stripped email 累计** — SQX078 post-investment virtual emails carry cum/unit ≈ **2.04**, above `MAX_PLAUSIBLE_EMAIL_CUM_UNIT_RATIO` (2). The pipeline treated good 累计 as corrupt and merged unit-only, forcing rechain.
2. **Cum-ratio adj rechain on email tail** — After 2026-06-04, `rechainDerivedFromPrev` grew 复权 at the **累计** rate (`prevAdj × cum/prevCum`). For large dividend gaps (cum − unit ≈ 1.16), cum % moves are smaller than unit % moves, so adj lagged reference platforms that grow 复权 at the **unit** return on normal post-div days.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Keep high-ratio virtual cum | `applyEmailUnitNavCorrection` | A real 累计 above 2× is kept (SQX078 about **2.06×**). The blanket cap is gone; see **What Was Fixed (cum/unit > 2 is no longer a blanket reject)**. A stray cell and a frozen column are still cleared |
| Unit-rate adj on email-confirmed cum | `rechainDerivedFromPrev` | When email supplies 累计 matching the constant post-div gap (`unit + prevGap`) on a non-ex-div day, grow 复权 at **unit/prevUnit** instead of cum/prevCum |

### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---|---|---|
| 2026-07-14 | 1.1142 | 2.2779 | **~2.8574** |
| 2026-07-15 | 1.1130 | 2.2767 | **~2.8544** |

### What This Fix Does NOT Change

- SBAH99 cum-ratio rechain when email cum drifts from the constant gap — unchanged (regression test `adj/cum ratio preserved after rechain` still passes).
- `repairSwappedCumAdjRows`, SNF018 virtual-first, SSG947 seed merge, SBPC20 attachment-wins-over-virtual — unchanged.
- `syncExDivAdjustedNav` ex-div formulas — unchanged.

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/check_fof_nav_invariant.ts
npx tsx scripts/ma/_diag_sqx078_full.ts
```

---

## Fund-specific NAV correction rules (per-fund overrides)

When upstream data has **wrong early history** for one fund only, add a JSON rule under `data/fund-nav-correction-rules/<备案号>.json` (or save via fund detail → **净值修正规则** UI). Other funds are unaffected.

| Field | Meaning |
|---|---|
| `series_start_date` | Drop all NAV rows strictly before this date |
| `preserve_high_nav_scale` | Skip return-index spike/tail sanitization (~4 NAV is correct) |
| `product_names` | Extra name aliases for list-cache / tracking pool matching |

**Preconfigured examples:**

| Fund | 备案号 | Start date | Note |
|---|---|---|---|
| 锐耐稳健对冲11号 | SBDF95 | 2026-07-03 | Discard wrong ~1 history; ~4 scale from Citics rebased series |
| 锐耐稳健对冲11号A类 | BDF95A | 2026-07-09 | Same for A-class share |
| 凯瑞稳健二号 | SADG72 | 2023-11-09 | Manager xlsx seed; 2026-05-21 second dividend must keep adj ~5.14 |

API: `GET /ma/api/fund-nav-correction-rules?code=SBDF95`, `POST /ma/api/fund-nav-correction-rules/save`

After rule change, refresh tracking list cache for affected funds:

```bash
npx tsx scripts/ma/_fix_tracking_sbdf95.ts
# or full refresh:
npx tsx scripts/ma/email_nav_etl.ts --refresh-only --cache-only
```

---

## What Was Fixed (锐耐稳健对冲11号 — SBDF95, 2026-07-03)

### The Problem

Fund detail page for **锐耐稳健对冲11号** (Citics auto-disclosure 【基金净值】 email, 备案号 **SBDF95**) showed a corrupt latest row on **2026-07-03**:

| Date | Shown (wrong) | Expected |
|---|---|---|
| 2026-07-01 | unit 1.0214, cum 1.0214, adj 1.0214 | (correct) |
| 2026-07-03 | unit **4.6587**, cum **4.6587**, adj **4.6587**, 涨跌幅 **+356%** | unit **~1.02**, cum/adj rechained from prior |

Symptoms: 成立以来收益 **+365%**, 收益曲线 spiked vertically at the end, max drawdown / Sharpe distorted.

The value **4.6587 ≈ 1 + 365.87%** — a cumulative-return index (成立以来复权倍数), not unit NAV.

### Root Causes

1. **Legacy / summary row as NAV** — Platform or attachment summary rows can store cumulative-return multiples with unit = cum = adj collapsed. No prior-row context exists for `repairCorruptUnitNavRows` (all fields corrupt together).

2. **Citics 【基金净值】 xlsx column bleed** — Headers like **基金资产净值** / bare **净值** matched unit-NAV scoring in `nav-cleaner`, allowing total-AUM or return-index columns to win on summary rows at the bottom of the workbook.

3. **Gap after enabling attachment ingest** — `【基金净值】` subjects were added to NAV-table detection in the same release as SBPU97; SBDF95 email rows merge correctly through **2026-07-01**, but **2026-07-03** came from a corrupt legacy/summary row with no email override.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Terminal spike removal | `sanitizeIsolatedNavSpikes` | Drop last (or gap) rows where unit/cum/adj are equal and unit jumps >100% from prior; skip ex-div dates and V-shape middles (still handled by `sanitizeVShapeNavOutliers`) |
| Multi-day return-index tail | `sanitizeReturnIndexTail` | After spike cleanup, drop trailing run of unit=cum=adj rows still at ~成立以来倍数 vs last sane baseline (SBDF95 **2026-07-07/08** when first row spiked from **2026-07-01**). Baseline uses median of prior ~30 sane unit rows so consecutive corrupt rows (07-03→07-06→07-08) are all removed even when day-over-day change is flat. |
| Pipeline order | `finalizeNavSeries` | Runs `sanitizeIsolatedNavSpikes` then `sanitizeReturnIndexTail`, before corrupt-unit repair |
| Citics xlsx column guard | `isNonUnitNavHeader`, `UNIT_NAV_HEADER_PATTERNS` | Exclude 资产净值 / 净资产 / 份额 / 收益率 headers from unit scoring; require explicit 单位净值-style headers |
| Workbook row filter | `filterImplausibleWorkbookNavRows` | Skip same-pattern spike rows during `analyzeNavWorkbook` ingest |

### What This Fix Does NOT Change

- `syncExDivAdjustedNav`, `rechainDerivedFromPrev`, `propagateMissingAdjRows` — unchanged.
- SBAH99 / SNF018 / SSG947 / BAH99A / SBPC20 / SBPU97 / SLA063 / SQX078 fixes — unchanged.
- `preferEmailNavRow`, virtual-first FOF priority — unchanged.

### After deployment

Re-parse Citics email or refresh cache so list views pick up corrected series:

```bash
npx tsx scripts/ma/email_nav_etl.ts --refresh-only
```

Regression checks:

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/check_fof_nav_invariant.ts
npx tsx scripts/ma/_diag_sbdf95.ts
```

---

## What Was Fixed (2026-07-08 — custody 估值表 date shift + nightly ETL + FOF底层)

Some **在管产品** and **FOF底层** rows showed stale NAV dates while newer custody emails were already in the mailbox (e.g. **SBTX45 衡颐承和FOF1号** with subject `…_4级科目估值表_20260706`, unit NAV **1.0013** on **2026-07-06**; **SNF018 钜融添宝20号** stuck at **2026-07-02** in FOF底层). Four separate issues contributed.

### 1. Custody 估值表 NAV date shifted back one trading day

**Symptom:** Guohai / GTJA **4级科目估值表_YYYYMMDD** emails were parsed and stored, but `nav_date` / `valuation_date` was **one China trading day earlier** than the workbook header. Example: email for **2026-07-06** stored as **2026-07-03** (Mon → Fri) with wrong unit NAV **1.002** instead of **1.0013**.

**Root cause:** `resolveValuationTableNavDate()` in `email-valuation-attachment.ts` treated every `估值表_YYYYMMDD` subject/filename as a **batch send date** and always called `previousChinaTradingDay(subjectDate)`, even when the spreadsheet header already showed `估值日期：2026-07-06` matching the subject date.

**Fix:**

| Area | File / function | What changed |
|---|---|---|
| Date resolution | `resolveValuationTableNavDate()` | When header or summary `valuation_date` equals the subject `估值表_YYYYMMDD` date, use that date directly. Only shift back when header is absent (legacy custodians that embed send-date in filename). |
| DB repair (one-time) | `scripts/ma/repair_valuation_nav_shift.mjs --db-fix-dates` | For rows already in DB: correct `valuation_date` from stored `summary.valuation_date`, extract unit NAV from `summary.header_rows` (`单位净值：…`), delete mis-dated NAV rows, re-insert at correct date. Handles duplicate valuation rows (shifted + correct) by deleting the shifted copy. |
| Re-parse path | `repair_valuation_nav_shift.mjs` (default) | Deletes all custody 估值表 NAV rows and re-fetches mail via IMAP with fixed date logic. Use when production has the code deploy and mail credentials. |

**Products corrected (2026-07-08 repair — 在管产品):** SBTX45, SBPC69, SAVW72 → **2026-07-06**; SSG947 unchanged (no Jul 6 email in DB yet).

**What this fix does NOT change:** `preferEmailNavRow`, `syncExDivAdjustedNav`, virtual-first priority (SNF018), SSG947 seed merge, SBPC20 attachment-wins-over-virtual, FOF multi-level 估值表 rejection — unchanged.

### 2. List cache stuck (investment_pool_metrics timeout)

**Symptom:** `ops_managed_products_list_cache` stopped refreshing after **2026-07-05** while email data was fresher.

**Root cause:** Nightly `step_investment_pool_metrics()` ran `email_nav_etl.ts --refresh-only`, which includes heavy valuation JSONB backfills and exceeded the **60-minute** timeout before reaching `refreshManagedProductsListCache()`.

**Fix:**

| Area | File | What changed |
|---|---|---|
| Cache-only refresh | `scripts/ma/email_nav_etl.ts` | New `--cache-only` flag: skips valuation/holdings backfills; rebuilds list caches only (~2 min). |
| Nightly orchestrator | `scripts/ma/nightly_etl.py` `step_investment_pool_metrics()` | Calls `--refresh-only --cache-only`. Full `--refresh-only` can still be run manually after deploy when valuation sync is needed. |

### 3. Email parse timeout (400-day lookback every night)

**Symptom:** Nightly `email_nav_parse` timed out scanning **400 days** of mail on every run.

**Fix:** Incremental per-mailbox scan from checkpoint:

| Area | File | What changed |
|---|---|---|
| Cursor store | `lib/server/email-parse-cursor.ts` | Per-mailbox cursors in `data/ops_email_parse_cursors.json`; bootstrap from existing parse records. |
| Lookback config | `lib/server/email-parse-lookback.ts` | `INITIAL_DAYS` (default 400) for first-time mailbox; `OVERLAP_DAYS` (default 2) for incremental overlap. |
| Fetch | `lib/server/email-parse-fetch.ts` | Uses `resolveAccountScanSince()` per account; updates cursor after successful scan. |
| Default parse | `email_nav_etl.ts --parse-only` | No `--days` → incremental scan. Explicit `--days=N` or `--full-backfill` for manual backfill. |
| New mailbox | `lib/server/crawl-emails.ts` | Resets cursor when a mailbox is newly added. |

### 4. FOF底层 table stale dates

**Symptom:** FOF底层 (底层汇总) showed old **最新净值日期** for many rows (e.g. SNF018 **2026-07-02**, ATL22A **2026-07-01**, BGW80A **2026-06-05**) while the UI cutoff was **2026-07-08**. `ops_fof_overview_list_cache` had not refreshed since **2026-07-04**.

**Root causes:**

1. **Same custody date-shift bug (§1)** — parent 估值表 rows and FOF holding history used mis-dated `valuation_date`, so `loadManagedUnderlyingNavHistory()` could not surface Jul 6 points for holdings-backed underlyings.
2. **FOF cache not rebuilt** — the manual recovery run used `--managed-only`, which skips `refreshFofOverviewListCache()`. Nightly `--cache-only` (no `--managed-only`) rebuilds **在管产品 + FOF底层 + 跟踪产品** together once deployed.
3. **Two NAV sources for FOF underlyings** — `refreshFofOverviewListCache()` resolves latest NAV via `BatchNavResolver` (email / type6 / legacy) first, then `resolveManagedUnderlyingValuationNav()` / `loadManagedUnderlyingNavHistory()` (parent FOF 估值表 holdings). Email-backed funds update immediately after §1 repair; holdings-only funds (no rows in `ops_email_nav_records`) only advance when the underlying appears in a newer parent 估值表.

**Fix applied (2026-07-08):**

| Step | Command / file | Result |
|---|---|---|
| Custody date repair | `repair_valuation_nav_shift.mjs --db-fix-dates --since=2026-06-01` | 59 valuation dates fixed; 140 NAV rows re-inserted at correct dates (shared with 在管产品) |
| Custody NAV backfill | `backfillCustodyValuationNavFromRecords({ sinceDate: "2026-06-01" })` | 58 rows copied from corrected 估值表 into `ops_email_nav_records` |
| FOF list cache rebuild | `refreshFofOverviewListCache()` via `--refresh-only --cache-only --fof-only` | **52 rows** in `ops_fof_overview_list_cache`; refreshed **2026-07-08** (~15 min via SSH tunnel) |
| Helper script | `scripts/ma/_refresh_fof_cache.ts` | Optional: custody backfill + `refreshManagedFofUnderlying()` + FOF cache. **Avoid** for routine use — `refreshManagedFofUnderlying()` calls `backfillFundHoldingSymbols()` which can hang >20 min. |

**FOF底层 products updated after cache rebuild:**

| Product | Beian | Before | After | Source |
|---|---|---|---|---|
| 钜融添宝20号 | SNF018 | 2026-07-02 | **2026-07-06** | Email NAV |
| 木莲安澜1号A类 | ATL22A | 2026-07-01 | **2026-07-06** | FOF 估值表 holding history (corrected parent dates) |
| 特夫郁金香全量化 | SQX078 | 2026-05-29 | **2026-07-06** | FOF 估值表 holding history (legacy 平台 was stale) |
| 敦和芝诺量化CTA专享3号A类 | BGW80A | 2026-06-05 | 2026-06-05 | Holdings-only — no newer parent 估值表 row in DB |
| 天戈钻选CTA1号B类 | VN917B | 2026-06-12 | 2026-06-12 | Holdings-only — same |

**Follow-up fix — stale legacy blocking fresher 估值表 (SQX078):**

| Area | File / function | What changed |
|---|---|---|
| Latest NAV selection | `BatchNavResolver.resolveAt()` in `list-cache-nav-batch.ts` | Pick the **newest plausible `nav_date`** among email / type6 / legacy / FOF 估值表 holdings. Same-date tie-break: email > type6 > legacy > valuation. Fresher 估值表 therefore beats an older email NAV (e.g. 百奕小天鹅 7/23 over email 7/22). |

**What this fix does NOT change:** Email-first priority, seed overrides, SNF018 virtual-first, SQX078 cum/adj repair in `finalizeNavSeries` — unchanged.

**Code paths (FOF底层 list):**

| Concern | File |
|---|---|
| API route | `app/ma/api/ops/fof-underlying/list/route.ts` |
| Nightly cache | `lib/server/fof-overview-list-cache-pg.ts` `refreshFofOverviewListCache()` |
| FOF holding NAV history | `lib/server/managed-fof-underlying-pg.ts` `loadManagedUnderlyingNavHistory()` |
| Underlying snapshot (slow; optional) | `lib/server/managed-fof-underlying-pg.ts` `refreshManagedFofUnderlying()` |
| Frontend table | `app/ma/dashboard/private-funds/page.tsx` (FOF底层 tab) |

### Manual recovery commands

```bash
# Fix already-parsed custody rows in DB (no IMAP; safe via SSH tunnel)
npx tsx scripts/ma/repair_valuation_nav_shift.mjs --db-fix-dates --since=2026-06-01

# Rebuild 在管产品 list cache only (fast; no valuation backfill)
npx tsx scripts/ma/email_nav_etl.ts --refresh-only --cache-only --managed-only

# Rebuild FOF底层 list cache only (~15 min via tunnel; uses corrected 估值表 dates + email NAV)
npx tsx scripts/ma/email_nav_etl.ts --refresh-only --cache-only --fof-only

# Rebuild all three list caches (在管产品 + FOF底层 + 跟踪产品; nightly default after deploy)
npx tsx scripts/ma/email_nav_etl.ts --refresh-only --cache-only

# Optional — full FOF underlying snapshot + cache (symbol backfill can hang; prefer --fof-only above)
# npx tsx scripts/ma/_refresh_fof_cache.ts

# Full re-parse after code deploy (needs IMAP credentials on server)
npx tsx scripts/ma/repair_valuation_nav_shift.mjs --days=90

# Incremental nightly parse (default after deploy)
npx tsx scripts/ma/email_nav_etl.ts --parse-only
```

See also **在管产品 data flow** in `docs/managed-products-list-data.md` for ETL trigger details.

---

## What Was Fixed (2026-07-09 — Jul 7 custody emails stored as Jul 6)

**Symptom:** After nightly ETL, **衡颐海宸1号 (SBPC69)**, **衡颐承和FOF1号 (SBTX45)**, **荣熙共赢 (SBNX55)**, and other custody funds stayed on **2026-07-06** while Jul 7 emails were already in the mailbox (e.g. SBPC69 `_20260707_估值表`, unit NAV **1.0293** on **2026-07-07**).

**Root cause:** Same custody date-shift bug as §1 (2026-07-08), still running on production when last night's parse executed. Emails **were parsed** but `nav_date` / `valuation_date` was shifted back one trading day (`2026-07-07` → `2026-07-06`) because production had not yet deployed the `resolveValuationTableNavDate()` fix. Stored `summary.valuation_date` was already correct (`2026-07-07`).

**SBNX55 nuance:** Email rows for **2026-07-07** were already correct in DB; only the **list cache** was stale until refresh.

**Recovery (2026-07-09):**

```bash
npx tsx scripts/ma/repair_valuation_nav_shift.mjs --db-fix-dates --since=2026-07-01
npx tsx scripts/ma/email_nav_etl.ts --refresh-only --cache-only --managed-only
```

Result: SBPC69 → **2026-07-07 / 1.0293**, SBTX45 → **2026-07-07**, SBNX55 → **2026-07-07**, SBPU97 / SAVW72 → **2026-07-07**.

**Prevent recurrence:** Deploy local `resolveValuationTableNavDate()` fix to production (`/root/new_market_project`) so incremental nightly parse writes the correct date without manual `--db-fix-dates`.

---

## What Was Fixed (2026-07-09 — SNF018 复权净值 flat after attachment emails)

**Symptom:** Fund detail for **钜融添宝20号 (SNF018)** showed **复权净值 = 累计净值** (e.g. **1.7395** on 2026-07-07) while reference platforms show **~1.8095** — the 收益曲线 (复权净值) and period returns were understated.

**Root cause:** After 2026-06-15, **资产净值公告** attachment emails stored `adjusted_nav` equal to **累计净值** (not a true 复权). Additionally, email rows overlapping legacy Apr–May dates **cleared** good legacy 复权 whenever email supplied unit+cum without adj, forcing a rechained ratio (~**1.033**) lower than the true legacy ratio (~**1.040**).

**Fix (does not change SNF018 virtual-first priority or unit inference):**

| Area | File / function | What changed |
|---|---|---|
| Ignore fake email adj | `isPlausibleEmailAdjustedNav`, `mergeNavSeriesWithEmail` | Only accept email `adjusted_nav` when strictly **above** 累计; cum-copied adj triggers rechain like `adjusted_nav: null` |
| Keep good legacy adj | `mergeNavSeriesWithEmail` | When email confirms unit+cum only and legacy already has plausible 复权, **keep** legacy adj instead of clearing |
| Repair flat adj series | `repairAdjBelowCumRows` | Forward-fill 复权 using last good **adj/cum** ratio when rows have adj ≈ cum but history had adj > cum |

**Verified after fix (2026-07-07):** unit **1.3291**, cum **1.7395**, adj **~1.809** (ratio ≈ 1.040, aligned with reference ~1.8095).

Regression: `npx tsx scripts/test-nav-rechain.mjs` (SNF018 flat-adj + legacy tail cases).

---

## What Was Fixed (2026-07-09 — 笃熙泰渊流1号A类 — AVM354, 复权 collapsed to unit)

### The Problem

Fund detail for **笃熙泰渊流1号A类 (AVM354)** showed corrupt headline metrics and a broken 收益曲线:

| Symptom | Wrong value |
|---|---|
| 成立以来收益 / 今年以来 | Both **+66.01%** (identical) |
| 成立以来年化 | **+16959.59%** |
| 成立以来夏普比率 | **85.49** |
| 复权净值 (latest) | **1.9440** (= 累计, should track reinvested wealth) |
| 收益曲线 | Near-vertical spike at series start |

Correct reference (same unit / 累计 on latest dates): 复权 **~2.09**, 成立以来收益 **~109%**, 成立以来年化 **~75%**, Sharpe **~4.86**.

Unit NAV and 累计净值 in the table were already correct (e.g. unit **1.1950**, cum **1.9440** on 2026-07-08). Only **复权** and derived metrics were wrong.

### Root Cause

On post-dividend dates (after the **2026-02-03** ex-dividend event where unit dropped from **1.687** to **1.000** while 累计 stayed **~1.749**), legacy platform rows stored **单位净值 in the `cumulative_nav` (复权) column** while `cum_nav_withdrawal` (累计) was correct.

Example corrupt row:

| Date | 单位 | 累计 (`cum_nav_withdrawal`) | 复权 (`cumulative_nav`) — wrong |
|---|---|---|---|
| 2026-06-03 | 1.1710 | 1.9226 | **1.1710** (= unit) |

Headline metrics use `nav_series[0].cumulative_nav` as the inception anchor. When the visible series start had **复权 = 单位** instead of **~1.92**, `成立以来收益` became `1.944 / 1.171 − 1 ≈ 66%` over only **~36 days** → annualized return exploded to **~17000%**.

Email NAV history (when fully merged) is fine; the bug appears when legacy/platform points with mis-mapped 复权 win or supply the series tail.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Adj=unit repair | `repairAdjCollapsedToUnitRows` | When `cum − unit > 0.05` but `adj ≈ unit` (not `≈ cum`), rechain 复权 from prior row cum-ratio or fall back to 累计 |
| Pipeline order | `finalizeNavSeries` | Runs after `clampSanityNavRows`, before `repairAdjBelowCumRows` |

### What This Fix Does NOT Change

- `syncExDivAdjustedNav`, `rechainDerivedFromPrev`, SNF018 virtual-first / flat-adj repair — unchanged
- SBAH99 dividend formulas, SSG947 seed merge, SBPC20 attachment-wins-over-virtual — unchanged
- `alignPreDividendNavRows`, `preferEmailNavRow` — unchanged

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/check_fof_nav_invariant.ts
```

---

## What Was Fixed (六妙星豪鑫主观2号 — SQU767, 2026-07-10)

### The Problem

**跟踪产品** list showed absurd values for **六妙星豪鑫主观2号** (备案号 **SQU767**):

| Field | Shown (wrong) | Expected |
|---|---|---|
| 最新单位净值 | **219550733.5500** | **~3.33** |
| 最新涨跌幅 | **+9125892889.86%** | ~±1% |
| 近三月收益 | **+9138047579.60%** | ~±10% |

Correct **【净值表】** emails from **2026-06-18** onward stored unit NAV ~**3.14–3.33** with `nav == cumulative_nav`.

### Root Causes

1. **AUM stored as unit NAV** — Earlier **【净值表】** rows (e.g. **2026-06-01–04**) stored **基金资产净值** (~212M) in `nav` while `cumulative_nav` held the true per-unit value (~**2.77–2.90**).

2. **Continuity gate blocked good rows** — `selectEmailNavSeriesRows` kept the corrupt AUM rows, then skipped **2026-06-18+** dates because the >15% day-over-day jump from ~222M to ~3.14 looked like a share-class discontinuity.

3. **List cache used uncorrected batch NAV** — `loadEmailNavBatch` pushed implausible `nav` without recovering from `cumulative_nav`; stale `ops_tracking_funds_list_cache` held the bad value.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| AUM recovery | `recoverPlausibleEmailUnitNav` | When `nav` is implausible but `cumulative_nav` is a sane unit NAV, use cumulative as unit |
| Email series selection | `selectEmailNavSeriesRows`, `applyEmailUnitNavCorrection` | Recover unit before continuity check; skip dates still implausible after recovery |
| List batch | `loadEmailNavBatch`, `loadEmailNavByNameBatch` | Apply recovery; skip rows still implausible |
| Resolver guard | `BatchNavResolver.resolveAt` | Reject implausible email point; symmetric name/beian fallback |

### DB repair (one-time via tunnel)

Delete corrupt email rows where `nav > 1000`:

```bash
npx tsx scripts/ma/_repair_squ767_aum.ts
npx tsx scripts/ma/_fix_tracking_squ767.ts
```

### What This Fix Does NOT Change

- SBAH99 / SNF018 / SSG947 / BAH99A / SBPC20 / SBDF95 / SBDW42 / SLA063 fixes — unchanged
- `syncExDivAdjustedNav`, `rechainDerivedFromPrev`, virtual-first priority — unchanged
- SBDW42 share-class continuity skip — unchanged (still applies when only one class row and >15% jump)

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/_diag_haoxin_subjective2.ts
```

---

## What Was Fixed (六妙星豪鑫3号A类 — ASX73A, period returns vs max drawdown, 2026-07-10)

### The Problem

**跟踪产品 / 彭博运维池** showed **近一月收益 −38.89%** for **六妙星豪鑫3号A类** (ASX73A) while the fund detail page showed **成立以来最大回撤 −5.79%** on the 复权 curve — impossible if both used the same return series.

Same pattern affected multiple dividend / virtual-NAV funds in `ops_tracking_funds_list_cache`.

### Root Causes

1. **Mixed NAV scales in period returns** — Latest point came from email/virtual (**单位净值** ~1.02) while the 1-month base came from legacy with **复权** ~1.67. `calcReturn(1.02, 1.67) ≈ −39%`.

2. **Email tail without `return_nav`** — `loadEmailNavBatch` stored unit NAV only; `navForReturn` fell back to unit on recent dates but used `return_nav` (复权) on older legacy bases.

3. **Stale cache** — Rows were computed before `isSameShareClassNavLevel` / `resolvePeriodBase` guards and never rebuilt.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| 复权 forward-fill | `enrichReturnNavSeries` | Propagate legacy `return_nav / unit` ratio onto email-only tail points |
| Period returns | `calcPeriodReturns` | Build from enriched `mergedHistoryForRiskMetrics` + `resolvePeriodBaseFromHistory` (same scale end-to-end) |
| Sanity cap | `capPeriodReturnByDrawdown` | Null out period loss when \|ret\| exceeds lifetime/window max drawdown on the same series |
| Cache rebuild | `scripts/ma/_refresh_tracking_cache.ts` | Recompute all `ops_tracking_funds_list_cache` rows |

### What This Fix Does NOT Change

- SBAH99 / SNF018 / SSG947 / BAH99A / SBPC20 / SBDF95 / SBDW42 / SQU767 / SLA063 fixes — unchanged
- `resolvePeriodBase` (share-class / stale-base guards for other callers) — unchanged
- `syncExDivAdjustedNav`, virtual-first priority — unchanged

### After deployment

```bash
npx tsx scripts/ma/_refresh_tracking_cache.ts
```

Regression checks:

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/_diag_asx73a_returns.ts 2026-07-02
```

---

## What Was Fixed (邮箱运维池 — email fund coverage, 2026-07-10)

### The Problem

**投资 → 团队跟踪 → 邮箱运维池** showed only **59** funds while **105+** distinct products appeared in mailbox parse / NAV data. Example: **邦客鼎成精选 (SAUV26)** appeared in email subjects but not in the pool when searching **邦客**.

### Root Causes

1. **Pool sync used `listTeamData` + 备案号 required** — funds without a resolved 备案号 were skipped (3 known cases).
2. **`dedupeShareClassDisplayFunds` in pool sync** — collapsed **70** beian-resolved funds to **59** by display name (e.g. parent vs A类 rows).
3. **Subject-only discovery missing** — funds present in email subjects (parse UI) but without a stored NAV row never entered `ops_email_nav_records`, so they were invisible to the old sync.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Pool fund loader | `loadEmailPoolFunds` in `team-data-query-pg.ts` | Union NAV rows, valuation rows, and subject metadata (DB subjects + `ops_email_parse_records.json`) |
| Register number | `emailPoolRegisterNumber` | Use 备案号 when available; else product code; else stable fund key |
| Pool sync | `syncEmailTrackingPool` | Uses `loadEmailPoolFunds` directly — no display-name dedupe, no 备案号 gate |
| Parse records | `getAllEmailParseRecords` | Exposes all parse subjects for nightly pool sync on the server |

### Production backfill (2026-07-10)

Ran `syncEmailTrackingPool` + cache refresh: **59 → 86** funds in `custom_email_nav`, including **SAUV26 邦客鼎成精选**.

### After deployment

```bash
npx tsx scripts/ma/seed_email_tracking_pool.ts
npx tsx scripts/ma/_sync_email_pool_cache.ts
```

Nightly `email_nav_etl.ts` already calls `syncEmailTrackingPool` after parse.

---

## What Was Fixed (国信托管 净值邮件 — SAUV26 邦客鼎成精选, 2026-07-10)

### The Problem

**邮箱运维池** showed **邦客鼎成精选 (SAUV26)** at **2026-06-05 / 1.3594** (stale platform NAV) while the mailbox had **2026-07-09 / 1.3014** from Guosen/国信托管 (`gxtgwbhs@guosen.com.cn`).

### Root Cause

Guosen custody emails use subject/filename pattern **`净值20260709`** (no **净值表** suffix). Old attachment selectors required **净值表**, so the `.xls` attachment was skipped and the body table row (`产品代码 … 日期 … 单位净值`) had no dedicated parser.

### Fix

| Area | Change |
|---|---|
| `email-nav-attachment.ts` | Match `净值20\d{6}` / `净值YYYY-MM-DD` in subject and filename |
| `email-nav-extract.ts` | `parseGuosenCustodyNavSubject` + Guosen body-table row parser |
| Production backfill | Inserted 2026-07-09 email NAV; cache refreshed to **1.3014** |

After deploy, re-parse recent mail: `npx tsx scripts/ma/email_nav_etl.ts --parse-only --days=30`

---

## What Was Fixed (青钱基石1号 — SBDW42, manage stream remap, 2026-07-10)

### The Problem

**私募基金 → 青钱基石1号** (备案号 **SBDW42**) detail page showed **2026-07-09 unit NAV 1.0867** (−25% daily) while the email **【净值表】** had **1.4548** on the same date.

### Root Cause

`filterEmailNavManageStream` called `selectEmailNavSeriesRows` correctly (parent ~**1.45** series), then **discarded the selection** when re-attaching DB row ids: it fell back to `typeFiltered.find(r => r.nav_date === row.nav_date)`, which returned the **first** raw row for that date — the **B-class ~1.09** NAV also stored under product code **SBDW42** in the same attachment.

The public `loadEmailNavSeries` path was unaffected; only **在管 / manage** streams (`loadEmailNavManagePoints`, `loadManagedProductNavSeries`, `loadFundNavSeries` with manual team NAV) showed the wrong values.

### Fix

| Area | Change |
|---|---|
| `filterEmailNavManageStream` | Reattach ids by matching **nav_date + nav** (then name), and always spread selected `row` values last |

### What This Fix Does NOT Change

- SBDW42 `selectEmailNavSeriesRows` share-class continuity logic — unchanged
- SQU767 / ASX73A / SNF018 / other protected fixes — unchanged

### Regression

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/_diag_sbdw42_detail.ts
```

---

## What Was Fixed (长江证券 虚拟净值 — SB969A 铸锋太阿3号A类, 2026-07-10)

### The Problem

**投资 → 团队跟踪 → 邮箱运维池** search for **铸锋太阿3号A类** showed a pool row but **all NAV columns empty** (—). The product detail page had **0 条** platform NAV rows despite a Changjiang email with **2026-07-09 / 1.0000** (`cjtgdata@pbcjsc.com`, subject `虚拟净值-铸锋太阿3号…-20260709.xls`).

### Root Cause

1. **No parser** for Changjiang **虚拟净值** body tables — column is **试算后单位净值**, not **单位净值**.
2. **Attachment skipped** — `selectNavTableAttachments` required **净值表** in subject/filename; `虚拟净值-*.xls` was excluded by the old `!/虚拟净值/` filter.
3. **Name-only pool key** — pool row used `register_number = '铸锋太阿3号A'` (from subject discovery) instead of product code **SB969A**, so cache could not join email NAV.

### Fix

| Area | Change |
|---|---|
| `email-nav-extract.ts` | Changjiang virtual body-table parser (试算后单位净值 row) |
| `email-nav-attachment.ts` | Accept `^虚拟净值-` subjects/filenames; do not exclude virtual-NAV xls |
| `nav-cleaner.ts` | **试算后单位净值** as unit column; exclude **试算前** headers from unit scoring |
| `email-parse-fetch.ts` | `hasTableNav` accepts **试算后单位净值** body tables |
| Production backfill | `_fix_sb969a.ts` inserts 2026-07-09 row; pool key → **SB969A** |

After deploy, re-parse recent mail: `npx tsx scripts/ma/email_nav_etl.ts --parse-only --days=30`

### Regression

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/_diag_sb969a.ts
```

---

## What Was Fixed (六妙星豪鑫6号 — SBHK26, custody unit inference, 2026-07-10)

### The Problem

**私募基金 → 六妙星豪鑫6号** (SBHK26) detail page showed **2026-06-29 unit NAV 0.9726** (−26.62% daily) while the custody **【基金估值表】** stored **1.1227** on the same date.

### Root Cause

`applyEmailUnitNavCorrection` learned a **unit/cum ratio (~0.867)** from **BHK26A** post-investment virtual emails (A-class share class) and applied it to the parent fund’s own **attachment_valuation_table** row where `nav == cumulative_nav`. That scaled **1.1227 × 0.867 ≈ 0.9726**.

SSG947-style inference is correct for **资产净值公告** rows that store cumulative as unit — but must **not** run on the fund’s own custody **估值表** rows, and must **not** learn ratios from share-class (parent-code) virtual streams.

### Fix

| Area | Change |
|---|---|
| `applyEmailUnitNavCorrection` | Skip unit inference for `isCustodyValuationEmailRow`; learn ratio only from non-share-class rows (`!isParentCodeEmailRow`) |

### What This Fix Does NOT Change

- SSG947 custody ratio learning + 资产净值公告 inference — unchanged
- SBDW42 share-class continuity / manage-stream remap — unchanged
- SQU767 AUM recovery, ASX73A period returns, SNF018 virtual-first — unchanged

### Regression

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/_diag_sbhk26.ts
```

After deploy, refresh tracking cache if needed: `npx tsx scripts/ma/_fix_sbhk26.ts`

---

## What Was Fixed (笃熙景泰泰渊流1号 — SAVM35, halved legacy unit + email rechain, 2026-07-10)

### The Problem

**私募基金 → 笃熙景泰泰渊流1号** (SAVM35) showed **unit NAV 0.7400** with **累计 1.4890** and a near-vertical drop on the 收益曲线, while custody **4级科目估值表** emails had **~1.195–1.215** on the same dates.

### Root Cause

1. **Legacy platform halved unit NAV** after a dividend (unit ≈ cum/2) while cumulative stayed at the pre-scale level (~1.489).
2. **Email custody rows** store unit-only (`cumulative_nav` null). When email corrected unit from ~0.74 → ~1.21, `rechainDerivedFromPrev` rejected the >50% jump and **kept stale cumulative**.
3. When email did not merge (or cum was not cleared), the page showed the raw halved legacy values.

### Fix

| Area | Change |
|---|---|
| `rechainDerivedFromPrev` | Gap-based rechain when unit jump >50% but prior row has post-div cum-unit gap |
| `mergeNavSeriesWithEmail` | Clear stale cum/adj when email unit jumps >25% vs legacy (force gap rechain) |

### What This Fix Does NOT Change

- AVM354 `repairAdjCollapsedToUnitRows`, SBHK26 custody inference, SSG947 seed merge — unchanged
- SBDW42 / SQU767 / ASX73A / SNF018 protected fixes — unchanged

### Regression

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/_diag_savm35_window.ts
```

After deploy: `npx tsx scripts/ma/_fix_savm35.ts`

### Follow-up (2026-07-10 — list cache stuck on last 净值公告)

**Symptom:** **SAVM35** parent was in **邮箱运维池** but list showed **2026-05-28 / 1.167** while custody **4级科目估值表** emails through **2026-07-09 / 1.215** were already parsed.

**Root cause:** `BatchNavResolver.resolveEmailNavAt()` and `buildEmailNavLatestJoins()` treated **估值表** as fallback only when **no** primary 净值公告 existed. SAVM35 still had a May **资产净值公告** row, so fresher Jul **估值表** rows were ignored for latest NAV.

**Fix:** When primary and valuation streams both exist, pick the **fresher `nav_date`** (same-date ties still prefer primary). Custom **邮箱运维池** list query now dedupes by **register_number**, not display name — keeps parent + share classes (SBAH99 / BAH99A / BAH99C).

---

## What Was Fixed (荣熙恒盈2号 — SBAH99 / BAH99A / BAH99C, 邮箱运维池 share classes, 2026-07-10)

### The Problem

**邮箱运维池** search for **荣熙恒盈2号** showed only **A类** and **C类** rows — missing the parent **荣熙恒盈2号 (SBAH99)**. Clicking **荣熙恒盈2号A类** opened the **parent** fund detail (SBAH99 / 荣熙恒盈2号) because the pool row used `register_number = SBAH99` with `product_name = 荣熙恒盈2号A类`. **BAH99A** was dropped entirely.

### Root Cause

1. **`dedupeEmailPoolFundsByDisplayName`** collapsed all rows sharing a display name into one register number — when SBAH99 was mislabeled as **荣熙恒盈2号A类**, it beat **BAH99A**.
2. **Latest email row wins** for `product_name` per register — A类-tagged valuation rows could overwrite the parent **SBAH99** name.
3. No **canonical name from BFL** per 备案号 in pool sync.

### Fix

| Area | Change |
|---|---|
| `dedupeEmailPoolFundsByDisplayName` | Keep **all** fund-code registers; drop only Chinese name-only duplicates |
| `canonicalEmailPoolProductName` | Parent codes (SBAH99) strip A/B/C suffix; class codes get matching suffix |
| `emailPoolRowIdentityScore` | Prefer rows whose product_code / fund_name align with register suffix |
| Production repair | `_repair_sbah99_pool.ts` — sync pool + refresh SBAH99 / BAH99A / BAH99C cache |

### What This Fix Does NOT Change

- BAH99A FOF/detail routing (`resolveRouteFundId`, `sqlShareClassProductNameGuard`) — unchanged
- SBAH99 dividend rechaining / managed-product seed — unchanged
- SBHK26 / SAVM35 / other pool coverage fixes — unchanged

### Regression

```bash
npx tsx scripts/ma/_diag_sbah99_pool.ts
npx tsx scripts/test-nav-rechain.mjs
```

After deploy: `npx tsx scripts/ma/_repair_sbah99_pool.ts`

---

## What Was Fixed (金友至远1号 — SBFM35, corrupt valuation cum + unit inference bleed, 2026-07-11)

### The Problem

**跟踪产品** and fund detail for **金友至远1号 (SBFM35)** showed absurd unit NAV:

| Field | Shown (wrong) | Expected |
|---|---|---|
| 最新单位净值 | **0.3699** | **~1.08** |
| 最新涨跌幅 | **−63.96%** | ~+5% |
| 2026-06-12 detail row | unit **0.3606**, cum **2.3343** | unit **~1.05**, cum **~1.05** |

### Root Causes

1. **Corrupt 累计 on custody 估值表** — `2026-05-29` valuation row stored `nav=1.0263, cumulative_nav=**3.0000**` (wrong column — likely 成立以来倍数, not 累计净值).

2. **Bad unit/cum ratio learned** — `applyEmailUnitNavCorrection` learned ratio `1.0263/3.0 ≈ 0.342` from that row and scaled later **BFM35A 资产净值公告** rows (`nav == cum ≈ 1.05`) down to **~0.36**.

3. **Legacy halved unit kept on merge** — `emailNavLooksLikeCumulativeNotUnit` treated a normal +2.7% unit move (1.026→1.054) as “cum stored as unit”, keeping legacy unit **0.360573** instead of email **1.054**.

4. **A-class-only dates dropped** — global share-class pool excluded BFM35A-only dates when any parent valuation row existed; fixed with per-date pool fallback.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Reject a stray corrupt 累计 | `clearCorruptEmailCumulative` | One or two cells with `cum/unit > 2` inside an otherwise normal series are cleared (the integer **3** on 2026-05-29). A whole series above 2× is not discarded |
| No ratio from bad cum | `applyEmailUnitNavCorrection` | Only learn unit/cum ratio from plausible 累计; strip corrupt cum |
| No inference on share-class rows | `applyEmailUnitNavCorrection` | Skip `inferEmailUnitNav` for `isParentCodeEmailRow` (BFM35A when querying SBFM35) |
| Prefer plausible cum in tie-break | `preferEmailNavRow` | Deprioritize rows with implausible 累计; exclude from “distinct cum” bonus |
| Per-date share-class fallback | `selectEmailNavSeriesRows` | Use A/B/C-class email only when no parent row exists for that date; don't advance `prevNav` from fallback rows |
| Fix false cum-as-unit merge | `emailNavLooksLikeCumulativeNotUnit` | Require `nav/prevUnit > 1.05` (unit actually jumped to cum level), not merely `> 0.995` |

### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 |
|---|---|---|
| 2026-05-29 | 1.0263 | 1.0263 |
| 2026-06-12 | 1.0540 | 1.0540 |
| 2026-06-30 | **1.0813** | 1.0813 |

List cache refreshed: `unit_nav 0.3699 → 1.0813`, `return_pct −63.96% → +5.36%`.

**BFM35A (南京金友A类)** had the same stale cache (`0.3699 / −65.6%`) even though email selection was already correct. Additional fixes:

| Area | Change |
|---|---|
| `BatchNavResolver.resolveAt` | Share-class beians (`*A/*B/*C`) prefer `emailByBeian` direct code rows over fuzzy `emailByName` (which pulled parent SBFM35 估值表 on 2026-06-30) |
| `selectEmailNavSeriesRows` | A-class per-date fallback uses **exact** `product_code` match only — not parent `SBFM35` via `shareClassProductCodesMatch` |
| `upsertTrackingFundListCacheEntry` | Use `user_custom_pool` display name (`南京金友A类`) as `short_name` when BFL has none |

BFM35A cache after refresh: **2026-07-03 / 1.0745**.

### What This Fix Does NOT Change

- SBAH99 / SNF018 / SSG947 / SBPC20 / SBHK26 custody skip / SBDW42 manage-stream remap — unchanged
- `syncExDivAdjustedNav`, `rechainDerivedFromPrev` formulas — unchanged

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/_diag_sbfm35.ts
```

After deploy:

```bash
npx tsx scripts/ma/_fix_sbfm35.ts
```

---

## What Was Fixed (六妙星九紫一号 — SBPC20, 2026-07-12 — Jul 2 unit=cum collapse + Jul 3 +15% cliff regression)

### The Problem

Fund detail for **六妙星九紫一号 (SBPC20)** regressed after the **SBFM35** fix:

| Date | Shown (wrong) | Expected |
|---|---|---|
| 2026-07-02 | unit **1.1855**, cum **1.1855**, adj **1.1855** | unit **1.1855**, cum **~1.3986**, adj **~1.3986** |
| 2026-07-03 | daily change **+15.88%** | daily change **~-2%** (cum-on-cum) |

The Jul 2 cliff appeared only when **Jul 3** email was present (3-row series); Jul 2 alone merged correctly.

### Root Cause

Not the SBFM35 `emailNavLooksLikeCumulativeNotUnit` threshold (`0.995` → `1.05`) — that change is safe for SBPC20.

The regression was in **`sanitizeMisassignedUnitNavRows`** inside `finalizeNavSeries`:

1. Jul 2 legacy row had **collapsed** `cum_nav_withdrawal` (= unit) while email confirmed unit **1.1855** without distinct cum → `unitOnlyEmailDates` correctly set.
2. With Jul 3 present, `sanitizeMisassignedUnitNavRows` treated Jul 2 (unit=cum) as a misassigned ex-div row and rewrote unit to `currCum / (nextCum/nextUnit)` ≈ **1.0017**.
3. `sanitizeVShapeNavOutliers` then saw a V-shaped **unit** dip and restored unit to **prevUnit = 1.1805** (Jul 1 level).
4. `refreshDerivedForEmailRows` rechained cum from unit **1.1805**, producing cum **1.3936** (Jul 1 cum, not Jul 2's correct **~1.3986**).

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Skip misassigned-unit fix on mild post-div middle rows | `sanitizeMisassignedUnitNavRows` | When neighbors both carry post-div cum>unit and middle unit moves mildly (<5% vs each neighbor), skip ratio-based unit fix — let cum rechain handle it |
| Collapsed cum between post-div neighbors | `sanitizeVShapeNavOutliers` | Detect middle row with unit≈cum sandwiched between post-div rows; rechain cum/adj from prev |
| Force unit-only rechain after ex-div anchor | `mergeNavSeriesWithEmail` | When email supplies unit only and prior row has dividend offset, always add `unitOnlyEmailDates` and clear stale legacy 复权 |
| Split-field legacy detection | `emailUnitOnlyNeedsRechain`, `legacyCumCollapsedButAdjShowsPostDiv` | When `cum_nav_withdrawal` collapsed but `cumulative_nav` still shows post-div, always rechain |

### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 | 复权净值 | 涨跌幅 |
|---|---|---|---|---|
| 2026-07-02 | 1.1855 | ~1.3986 | ~1.3986 | ~+0.42% |
| 2026-07-03 | 1.1606 | 1.3737 | 1.3737 | ~-2.1% (cum ratio) |

### Follow-up (2026-07-12 live DB — AUM-as-nav attachments)

**Still wrong on production UI after the finalize-path fix** because live email rows for Jun–Jul store **基金资产净值 (AUM)** in `nav` (e.g. `4650928.29`) while subject carries `单位净值：1.1855` and `cumulative_nav` is the true 累计 (`1.3986`).

Additional root causes:

1. **`emailRowHasAttachmentDividendOffset` used raw AUM nav** → attachment never counted as post-div → virtual `虚拟业绩报酬` (tier −1) won.
2. **`applyEmailUnitNavCorrection` stripped cum before recovering unit** → `cum << AUM` looked implausible → good 累计 wiped.
3. **`pickEmailNavRowWithContinuity` saw AUM as a >15% jump** vs prior unit → replaced attachment with continuous virtual (wrong cum).

| Area | Change |
|---|---|
| `recoverPlausibleEmailUnitNav` | Prefer **subject unit hint** before treating cum as unit (keeps SBPC20 dividend offset; SQU767 still recovers from cum when subject has no hint) |
| `emailRowHasAttachmentDividendOffset` / `preferEmailNavRow` | Evaluate dividend offset on **recovered** unit |
| `applyEmailUnitNavCorrection` | Recover unit **before** stripping implausible cum |
| `pickEmailNavRowWithContinuity` | Never override attachment that already has post-div cum; use recovered unit for continuity |

**Live verified (SSH tunnel → DB):**

| Date | unit | cum | daily |
|---|---|---|---|
| 2026-07-02 | 1.1855 | **1.3986** | +0.42% |
| 2026-07-03 | 1.1606 | 1.3737 | **−2.10%** (was +15.88%) |

### Follow-up (2026-07-12 — chart 复权 cliff / missing adj premium)

Even with correct unit/cum, the **收益曲线 (复权净值)** still looked wrong vs reference:

| Field | Ours (wrong chart) | Reference |
|---|---|---|
| 2026-06-11 daily | **−19.48%** (unit cliff) | soft ex-div (~cum move) |
| 2026-07-09 复权 | **1.3774** (= cum) | **~1.4124** |
| 成立以来收益 | **35.73%** | **~39.18%** |

**Root cause:** Jun 11 first ex-div has unit collapse (1.24→1.00) while cum only dips (1.24→1.21). Classic `isLikelyDividendExDate` required flat cum, so:
1. Daily change used **unit ratio** (−19%)
2. `syncExDivAdjustedNav` never seeded **adj > cum**
3. Gap-only `D_new` on first ex-div collapses adj to cum when cum dipped; `refreshStaleDerivedFields` then wiped any premium

| Area | Change |
|---|---|
| `isLikelyDividendExDate` | Soft first-ex-div: large unit drop + much smaller cum drop + post-div gap |
| `syncExDivAdjustedNav` | On first ex-div use **unit-drop D** so adj stays near prevAdj (reinvested); don't skip when email set adj==cum |
| `rechainDerivedFromPrev` | Same first-ex-div D so stale refresh cannot collapse adj to cum |
| `refreshStaleDerivedFields` | Skip ex-div rows that already have adj > cum |

**Live after fix:** Jun 11 daily **−2.32%**, Jul 9 adj **~1.410**, 成立以来 **~38.95%** (reference ~39.18% / adj ~1.4124).

**Deploy note:** Fund detail computes NAV in process — production must rebuild/restart after updating `email-nav-query.ts` or the UI keeps serving the old cliff.

No email ETL rewrite needed — selection/merge fix is enough. Deploy code, then hard-refresh fund detail.

### What This Fix Does NOT Change

- SBFM35 / BFM35A corrupt-cum and ratio-bleed fixes — unchanged
- SNF018 virtual-first, SBAH99 dividend formulas — unchanged
- SBPC20 attachment-wins-over-virtual — unchanged
- SLA033 V-shape outlier restoration — unchanged
- SQU767 AUM→cum recovery — unchanged (subject has no unit hint)

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
npx tsx scripts/ma/check_fof_nav_invariant.ts
# with tunnel: npx tsx scripts/ma/_diag_sbpc20_chart.ts
```

---

## What Was Fixed (笃熙禀泰多资产轮动策略2号 — SNG210, wrong pool name, 2026-07-10)

### The Problem

**邮箱运维池** search for **多资产轮动策略2号** / **SNG210** did not find the fund — it was stored as **笃熙禀泰文艺复兴16号** because BFL maps register **SNG210** to the wrong name, while every custody email uses **笃熙禀泰多资产轮动策略2号**.

### Fix

| Area | Change |
|---|---|
| `canonicalEmailPoolProductName` | When email `product_code` matches the register but `fund_name` disagrees with BFL, use the **email name** for pool display |
| Production repair | `_repair_sng210_pool.ts` — resync pool + refresh cache (**2026-07-09 / 1.1970**) |

**Note:** **多资产轮动策略3号** is **SQQ300** (a different fund). Search **2号** or **SNG210** for this email product.

After deploy: `npx tsx scripts/ma/_repair_sng210_pool.ts`

---

## What Was Fixed (九鞅禾禧五号B类 — exact 0.05 dividend gap, 2026-08-04)

### The Problem

Manual upload of **九鞅禾禧五号、九鞅禾瑞十号周度净值20260731.xlsx** (B类 columns) was correct in the file:

| Date | 单位净值 | 累计净值 |
|---|---|---|
| 2023-12-15 | 1.2306 | 1.2306 |
| 2023-12-21 | **1.1828** | **1.2328** (gap = 0.05) |
| 2023-12-22 | 1.1827 | 1.2327 |
| 2023-12-29 | 1.1853 | 1.2353 |

After upload, team NAV / 收益曲线 showed a sharp V-dip around 2023-12-21 with **−3.88%** and `单位 = 累计 = 复权 = 1.1828`. The Excel was **not** altered on disk — `finalizeNavSeries` overwrote 累计 on the ex-div rows.

### Root Cause

`hasDividendOffset` used `cum - unit > 0.05`. For a common **0.05/unit** cash dividend:

```
1.2328 - 1.1828 === 0.04999999999999982  // not > 0.05
1.2353 - 1.1853 === 0.050000000000000044  // > 0.05
```

So 2023-12-21/22 were treated as **pre-dividend**. `alignPreDividendNavRows` then forced `unit = cum = adj` through the day before the first row whose float gap cleared 0.05 (2023-12-29), creating the chart V-shape. Uploaded 累计 on 12/21 was discarded even though `isUsableEmailCumulativeNav` had accepted it.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Dividend-offset gate | `hasDividendOffset` | `cum - unit > 0.05 - 1e-6` so exact 0.05 gaps survive float error |

### What This Fix Does NOT Change

- `syncExDivAdjustedNav`, `rechainDerivedFromPrev`, `propagateMissingAdjRows` formulas — unchanged
- `alignPreDividendNavRows` call order / behavior — unchanged (only its threshold helper)
- SBAH99 / SNF018 / SSG947 / BAH99A / SBPC20 / SLA063 / SQX078 / AVM354 fixes — unchanged
- Gaps **below** ~0.05 still count as pre-dividend

### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 | 复权净值 | 涨跌幅 |
|---|---|---|---|---|
| 2023-12-15 | 1.2306 | 1.2306 | 1.2306 | ~+0.23% |
| 2023-12-21 | 1.1828 | **1.2328** | ≥ 1.2328 | ~+0.18% (cum ratio, not −3.88%) |
| 2023-12-22 | 1.1827 | **1.2327** | ≥ 1.2327 | ~−0.01% |

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes assertion block **禾禧五号B 0.05 dividend**. Re-upload is not required for already-stored manual rows — display goes through `mergeNavSeriesWithEmail` / `finalizeNavSeries` on read. Refresh the product page after deploy.

---

## What Was Fixed (九鞅禾瑞十号C类 — 0.03 then 0.05 dividends, 2026-08-04)

### The Problem

Same workbook, sheet **九鞅禾瑞十号(固收加)** C类 columns. Uploaded values:

| Date | 单位净值 | 累计净值 | Gap |
|---|---|---|---|
| 2023-12-14 | 1.0451 | 1.0451 | 0 |
| 2023-12-20 | **1.0159** | **1.0459** | **0.03** |
| … | … | unit+0.03 | 0.03 |
| 2024-12-19 | 1.1299 | 1.1599 | 0.03 |
| 2024-12-24 | **1.0794** | **1.1594** | **0.08** |

Team NAV / 收益曲线 showed:
1. False V-dip around **2023-12-20** (累计 collapsed to 单位, −2.79%)
2. False step-up around **2024-12-20/24** (累计 suddenly reappears → **+2.61%** on 复权)

Excel was not rewritten — `alignPreDividendNavRows` wiped the 0.03 era.

### Root Cause

After the 禾禧五号B float fix, `hasDividendOffset` still required gap **≥ ~0.05**. The C类 first dividend is only **0.03**, so `findFirstDividendRowIndex` skipped to **2024-12-24** (gap 0.08). Everything before that was forced `unit = cum = adj`, then 累计 jumped back on the second ex-div.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Dividend-offset gate | `hasDividendOffset` | Material gap lowered to **0.03 − 1e-6** (still covers exact 0.05 float case) |

### What This Fix Does NOT Change

- Email unit/cum **ratio learning** still uses raw `cum - unit > 0.05` (SQL / `applyEmailUnitNavCorrection`) — unchanged
- `syncExDivAdjustedNav` / `rechainDerivedFromPrev` formulas — unchanged
- SQX078 large-gap unit-rate path (`cumUnitGap > 0.05`) — unchanged
- SBAH99 / SNF018 / SSG947 / SBPC20 / SLA063 / SQX078 / AVM354 / 禾禧五号B — covered by regression suite

### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 | 涨跌幅 |
|---|---|---|---|
| 2023-12-20 | 1.0159 | **1.0459** | ~cum ratio (not −2.79%) |
| 2024-12-19 | 1.1299 | **1.1599** | small |
| 2024-12-24 | 1.0794 | **1.1594** | ~cum ratio (not +2.61%) |

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **禾瑞十号C 0.03+0.05 dividends**. Refresh the product page after deploy — no re-upload required.

---

## What Was Fixed (CMS/招商 估值表 NAV day-shift — SCJ536 / SCU622 / SBNX55 / SSG947, 2026-08-06)

### The Problem

Several CMS/招商证券 custody products showed unit NAV **one trading day behind** the workbook header `单位净值`:

| Product | Code | Example |
|---|---|---|
| 金舆追风1号 | SCJ536 | UI 08-05 **0.9846** vs Excel **0.9884** |
| 金舆稳健增长1号FOF | SCU622 | UI 08-05 **0.9999** vs Excel **1.0001** |
| 荣熙共赢 | SBNX55 | UI 08-04 **0.9682** vs header **0.9766** |
| 抱朴聚融祥和一号 | SSG947 | UI 08-04 **1.8445** vs header **1.8634** |

`ops_email_valuation_records` header_rows / column often already had the correct today value; `ops_email_nav_records` (what the detail page reads) held the prior close.

### Root Cause (parse)

CMS 估值表 prints **今日** `单位净值:0.9884` in the header and often also **昨日单位净值** (or a body row labeled `单位净值` holding the prior close). `scanRowsForNav()` used last-wins over `/单位净值/` matches, so the prior-day value overwrote the header and was written to `ops_email_nav_records` at parse time.

This is **not** the Guohai/GTJA `估值表_YYYYMMDD` date-shift bug (`resolveValuationTableNavDate`).

### Why It Happened Again After SCJ536 Was Fixed

1. **Parse fix is forward-only.** Ignoring `昨日单位净值` stops *new* emails from writing the wrong NAV. Rows already in `ops_email_nav_records` stay wrong until repaired.
2. **Nightly ETL used `--cache-only`**, which skipped `backfillCustodyValuationNavFromRecords()`. List/detail caches were rebuilt from the still-shifted nav table — so SCU622 (and others) kept showing the old shift even after the parse code landed.
3. **Per-fund manual repair** (SCJ536 only) did not scan the rest of the CMS book.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Prior-day label filter | `isUnitNavLabel` / `scanRowsForNav` in `email-valuation-attachment.ts` | Ignore `昨日/上日/前一…单位净值`; lock header-zone inline `单位净值：…` so later body rows cannot overwrite |
| Metrics body scan | `enrichValuationMetrics` | Same prior-day skip |
| Header backfill reader | `unitNavFromValuationSummary` | Skip prior-day header rows |
| Nightly auto-heal | `healCmsNavDayShiftFromRecords()` in `email-valuation-nav-backfill.ts`, called from `email_nav_etl.ts --cache-only` | Compares CMS valuation header vs nav; rewrites mismatched nav (+ column/summary) before cache rebuild — prevents recurrence without a full valuation backfill |
| Scan / bulk repair | `scripts/ma/_scan_cms_nav_shift.ts` | Find all CMS mismatches; `--fix` repairs every affected code |
| Per-code repair + cache | `_repair_cms_nav_shift.ts` / `_refresh_cms_detail_cache.ts` | Optional single-product recovery |

### What This Fix Does NOT Change

- Guohai/GTJA `resolveValuationTableNavDate()` / `repair_valuation_nav_shift.mjs --db-fix-dates` — unchanged
- Dividend / rechain rules (SBAH99, SNF018, SBPC20, SLA063, SQX078, AVM354, 禾禧, 禾瑞, etc.) — unchanged
- Non-CMS custody formats — heal is scoped to `【估值表】` / `委托资产资产估值表` / 招商证券 custodian

### Scan + Repair (all CMS products)

```bash
# Report only
npx tsx scripts/ma/_scan_cms_nav_shift.ts --since=2026-07-01

# Repair every mismatched CMS code, then refresh caches
npx tsx scripts/ma/_scan_cms_nav_shift.ts --since=2026-07-01 --fix
npx tsx scripts/ma/email_nav_etl.ts --refresh-only --cache-only --managed-only
```

Single-product (optional):

```bash
npx tsx scripts/ma/_repair_cms_nav_shift.ts --code=SCU622
npx tsx scripts/ma/_refresh_cms_detail_cache.ts --code=SCU622 --name=金舆稳健增长1号FOF
```

### Prevention Going Forward

- **New mail:** parse path no longer picks 昨日单位净值.
- **Nightly:** `--cache-only` runs `healCmsNavDayShiftFromRecords({ sinceDate: "2026-06-01" })` before rebuilding list/detail caches, so any residual mismatch is corrected automatically.
- **Manual check:** `_scan_cms_nav_shift.ts` (expect `0 mismatches`).

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **CMS header unit beats 昨日单位净值** / **CMS extractNav uses header 0.9884**.

---

## What Was Fixed (CSC 虚拟净值提取 FOF-investor fund_name bleed — SCU622, 2026-08-13)

### The Problem

**金舆稳健增长1号FOF** (备案号 **SCU622**) detail page spiked on **2026-08-12** to unit NAV **1.0946** (+9.42% day) after a flat ~1.000 series. Custody 估值表 for SCU622 only reached **2026-08-11 / 1.0004** — the spike was **自然红启程2号B类 (BSQ40B)** virtual NAV, not the FOF.

### Root Cause

CSC/中信建投 subjects look like:

`自然红启程2号私募证券投资基金（B类份额）-金舆稳健增长1号FOF私募证券投资基金-虚拟净值提取信息披露邮件20260812`

Underlying is first; **investor/FOF is second**. `pickBestFundNameMatch` preferred the longer FOF name, so `ops_email_nav_records.fund_name` became **金舆稳健增长1号FOF** while `product_code` stayed **BSQ40B** / **SVP460**. Name-based email merge then attached underlying NAV to the FOF (list/detail tip **1.0946**).

SVP460 already had `preserve_high_nav_scale` for legitimate large moves — this bug is separate (wrong fund_name attribution).

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Subject parser | `parseCscVirtualNavDisclosureSubject` in `email-nav-extract.ts` | First fund name = underlying; ignore investor/FOF after `-`/`_` |
| Metadata short-circuit | `extractNavMetadata` | Do not treat empty structured `code` as final (body/xlsx still supply SVP460/BSQ40B) |
| Attachment identity | `extractNavTableFromBuffer` | Prefer workbook row `fundName` over subject (stops FOF name override) |
| One-time repair | `scripts/ma/_repair_csc_virtual_fof_bleed.ts` | Rewrite bleed `fund_name` + refresh SCU622 detail cache |

### What This Fix Does NOT Change

- SVP460 `preserve_high_nav_scale` correction rule — unchanged
- CMS 估值表 day-shift heal (SCU622 / SCJ536 / …) — unchanged
- Zhongtai `_虚拟净值_` / Guotai `【investor】TA虚拟净值` parsers — unchanged
- Dividend / rechain rules for other funds — unchanged

### Repair + refresh (SCU622)

```bash
npx tsx scripts/ma/_repair_csc_virtual_fof_bleed.ts --investor=金舆稳健增长1号FOF
npx tsx scripts/ma/_refresh_cms_detail_cache.ts --code=SCU622 --name=金舆稳健增长1号FOF
```

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **SVP460/BSQ40B CSC virtual subject keeps underlying (not FOF investor)**.

---

## What Was Fixed (草本致远1号 — year `2026` used as 备案号, 2026-09-17)

### The Problem

`/ma/dashboard/private-funds/2026` showed **草本致远1号** with a spiked 收益曲线 (latest 单位净值 **2.5552**, 复权 spike **~13.77**). Header search for the same name opened `/SND951` (real AMAC 备案号) with a different series.

### Root Cause

A NAV email `body_table` stored **calendar year `2026` as `product_code`** for several unrelated funds on the same date (草本致远1号, 鸣石广鸣中证1000指数增强1号, 鸣石广胜中证A500指数增强1号量化). Then:

1. Team-data / email-pool treated `2026` as a plausible 备案号, so the 草本 row linked to `/private-funds/2026`.
2. `loadEmailNavSeries("2026")` matched `product_code = 2026` **and** `subject ILIKE '%2026%'` (almost every 2026 email).
3. `emailRowMatchesFund` treated product_code `2026` as an authoritative identity match, so **鸣石 2.5552** landed on the 草本 page. Search uses `private_fund_info` / BFL **SND951**, which is why the two pages disagreed.

This is the same family as **C2026 → SBDU00** (share-class letter glued to a year), but the token here is a **bare year**.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Year-code detector | `isBogusYearProductCode`, `isPlausibleEmailProductCode` | Reject `2026` / `C2026` as 备案号 |
| Extract | `extractProductCodeFromText`, `applyEmailProductCodeOverride` | Do not store a year as `product_code`; **C2026 still remaps to SBDU00 first** |
| Team data identity | `isPlausibleEmailProductCode` (shared) | 草本致远 resolves via BFL to **SND951**, not `/2026` |
| Email series match | `emailRowMatchesFund`, `emailCodeLookupKey` | Year codes do not match/reject by identity; do not `ILIKE '%2026%'` subjects |
| Detail fallback | `lookupFundInfoFallback` | Do not resolve `/2026` from email `product_code` |

### What This Fix Does NOT Change

- C2026 → SBDU00 remap for **桫罗稳鸿** — unchanged
- `preserve_high_nav_scale` funds (SBDF95, BDF95A, SADG72, SET723, SVP460) — unchanged
- SBAH99 dividend formulas, SNF018 virtual-first, SSG947 seed merge, SQX078 swap repair — unchanged
- `syncExDivAdjustedNav` / `rechainDerivedFromPrev` / `propagateMissingAdjRows` — unchanged

### Repair stored year codes (one-time)

```sql
-- 草本致远1号 body_table rows that stored year 2026 as 备案号
UPDATE ops_email_nav_records
SET product_code = 'SND951'
WHERE BTRIM(product_code) ~ '^(19|20)[0-9]{2}$'
  AND fund_name ILIKE '%草本致远1号%'
  AND fund_name NOT ILIKE '%B类%'
  AND fund_name NOT ILIKE '%C类%';

-- Other funds that inherited the same year token (鸣石广鸣 / 鸣石广胜 / 宏锡…)
UPDATE ops_email_nav_records
SET product_code = NULL
WHERE BTRIM(product_code) ~ '^(19|20)[0-9]{2}$';
```

Do **not** rewrite `C2026` rows (桫罗稳鸿 → SBDU00). Then delete `ops_private_fund_detail_nav_cache` for `2026` / `SND951`.

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **calendar year is not a product_code**, **C2026 still remaps to SBDU00**, **year product_code does not attach 鸣石 NAV to 草本致远**.

---

## What Was Fixed (鸣石广胜中证A500指数增强1号量化 — SBNJ90 / `/2026` mix, 2026-09-18)

### The Problem

`/ma/dashboard/private-funds/2026` showed **鸣石广胜中证A500指数增强1号量化** with a spiked 收益曲线: 平台数据 jumped to 鸣石广鸣's **2.5552 / 3.0913** (2026-09-16) then crashed to **0.8631 / 1.3992 (−54.76%)** on 2026-09-17.

Real AMAC 备案号 is **SBNJ90**. 鸣石广鸣中证1000指数增强1号 is **SNK642** (unit NAV ~2.48–2.55).

### Root Cause

Same year-token family as 草本致远 `/2026` vs `/SND951`. After 草本 was unlinked from the year code, leftover `product_code = 2026` / list-cache / detail-cache identity still resolved `/2026` to 鸣石广胜 and merged 鸣石广鸣 rows into the same 平台数据 series.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Year route reject | `canonicalizeFundRouteId` | Remap **C2026 → SBDU00** first; leftover `2026` does not identify a fund |
| Detail API | `private-funds/[beian_hao]` | `/2026` returns 404; C2026 still remaps |
| List / fallback | `lookupListCacheFundHeader`, `resolveRouteFundIdFast`, `lookupFundInfoFallback`, `lookupTeamDataProductFundInfo` | Do not resolve year tokens from cache or email `product_code` |
| Team-data identity | `TEAM_DATA_BEIAN_OVERRIDES` | 鸣石广胜 → **SBNJ90**, 鸣石广鸣 → **SNK642**, 草本致远1号 stays **SND951** |
| One-time repair | `scripts/ma/_repair_mingshi_year_code_nav.ts` | Map 鸣石 year/null codes; drop `/2026` caches only |

### What This Fix Does NOT Change

- 草本致远1号 **SND951** matching / chart — unchanged
- C2026 → SBDU00 remap for **桫罗稳鸿** — unchanged
- `preserve_high_nav_scale` funds (SBDF95, BDF95A, SADG72, SET723, SVP460) — unchanged
- SBAH99 dividend formulas, SNF018 virtual-first, SSG947 seed merge, SQX078 swap repair — unchanged
- CMS / CSC virtual / 估值表 day-shift heals — unchanged
- `syncExDivAdjustedNav` / `rechainDerivedFromPrev` / `propagateMissingAdjRows` — unchanged

### Repair stored 鸣石 year codes (one-time)

```bash
npx tsx scripts/ma/_repair_mingshi_year_code_nav.ts
npx tsx scripts/ma/_repair_mingshi_year_code_nav.ts --apply
```

Does **not** rewrite `C2026` or 草本致远 `SND951` history. Deletes duplicate year-token 草本 rows, maps 鸣石 year tokens to **SBNJ90** / **SNK642**, and clears detail/list cache for `2026` / `SBNJ90` / `SNK642` only.

Open `/ma/dashboard/private-funds/SBNJ90` after repair. `/2026` is not a 备案号.

### Regression Checks

```bash
npx tsx scripts/ma/_test_mingshi_year_code_nav.ts
npx tsx scripts/test-nav-rechain.mjs
```

Includes **year route /2026 is rejected**, **C2026 still remaps to SBDU00**, **鸣石广鸣 2.5552 does not attach to 鸣石广胜 SBNJ90**, **草本致远 / SND951 year-code match is unchanged**.

---

## What Was Fixed (华年量化选股择时1号 — SASK40, 2026-09-21)

### The Problem

Product page `/ma/dashboard/private-funds/SASK40` jumped **2026-07-10 (1.5629) → 2026-08-07 (1.5894)** and showed **+11.70%**. The HTSC email 净值表 already had the three Fridays in between:

| Date | 单位净值 | 累计净值 (`资产份额累计净值(元)`) |
|---|---|---|
| 2026-07-10 | 1.5629 | 1.5629 |
| **2026-07-17** | **1.4721 (−5.81%)** | 1.4721 |
| **2026-07-24** | **1.4229** | 1.4229 |
| **2026-07-31** | **1.4378** | 1.4378 |
| 2026-08-07 | 1.5894 | 1.5894 |

The −5.81% week is an ordinary 股票多头 weekly return. The fund is **not** special. The workbook **did** contain 累计 (column `资产份额累计净值(元)`); UID 5127 stored `cumulative_nav = nav` on every row. This is an undivided fund (no 分红), so 累计 = 单位 is correct.

### Root Cause

`mergeNavSeriesWithEmail` had a guard for **SBBC18 贞元强势1号**: when 兴业净值邮件 was missing, the merger fell back to **金舆守安一号 / 金舆锡泰一号 估值表** holdings (SBBC18 is an underlying of those FOFs, not a FOF itself). Those rows are 市价 only. Across a **sparse** hole (June 1.1459 → August 0.9832) they invented a false −14% crash.

The 2026-09-21 guard judged “bad data” by **missing 累计**, not by source. That was too broad:

1. **`isUsableEmailCumulativeNav` requires 累计 to differ from unit by >0.1%.** Undivided 净值表 rows (`累计 = 单位`) set `resolvedCum = null`, so a filled HTSC 净值表 looked like “no 累计”.
2. **Any email-only date >5% below the previous kept unit was dropped**, including a normal Friday-to-Friday week.
3. **Cascade:** after 07-17 was skipped, 07-24 and 07-31 were still compared to **07-10**. Both still looked like a crash. 08-07 had recovered enough vs 07-10 to stay.

The HTSC file is weekly (Fridays + a few month-ends), not daily. Parse of UID 5127 was fine (87 rows through 2026-08-28).

### The Correct Fixes Applied (2026-09-21)

| Area | File / function | What changed |
|---|---|---|
| Keep 净值表 累计 = 单位 | `mergeNavSeriesWithEmail` | Skip only when `emailCum == null` (no 累计 field). A stored 累计 that equals unit is real 累计. |
| Weekly return is not a sparse hole | `mergeNavSeriesWithEmail` | Skip only when the hole from the **last kept** point is **>21 calendar days**. Fri→Fri (~7d) never matches. |
| No cascade | `mergeNavSeriesWithEmail` | Gap and 5% check use the last kept series date, not the last legacy print. Three weekly Fridays cannot wipe a drawdown. |
| Data fill (same values) | `private_fund_nav` SASK40 / ASK40A | Inserted 07-17 / 07-24 / 07-31 so the page was correct before the merge guard shipped. Overlap with ASK40A is consistent (non-分红). |
| Tests | `scripts/test-nav-rechain.mjs` | SASK40 weekly dip with 累计 = 单位; same dip with `cumulative_nav: null`; SBBC18 still skips unit-only holdings in a ≥21d mid-series hole |

Skip on 2026-09-21 still required **all** of: no 累计 field, mid-series gap, hole **>21 days**, unit drop **>5%**. That axis was replaced the next day — see **2026-09-22** below.

### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---|---|---|
| 2026-07-10 | 1.5629 | 1.5629 | 1.5629 |
| 2026-07-17 | **1.4721** | 1.4721 | 1.4721 |
| 2026-07-24 | **1.4229** | 1.4229 | 1.4229 |
| 2026-07-31 | **1.4378** | 1.4378 | 1.4378 |
| 2026-08-07 | 1.5894 | 1.5894 | 1.5894 |

Detail cache: **97** points, tip **2026-09-18 / 1.6759**. ASK40A filled the same three dates (overlap consistent).

### What This Fix Does NOT Change

- SBBC18 估值表 holdings across a multi-week hole — still skipped
- SBBC18 Xingye 业绩报酬试算 rows — still merge
- SBAH99 dividend formulas, SNF018 virtual-first, SSG947 seed merge, SQX078 swap repair — unchanged
- `isUsableEmailCumulativeNav` (still requires a distinct unit/cum gap for *using* 累计 in rechain) — unchanged
- `syncExDivAdjustedNav` / `rechainDerivedFromPrev` / `propagateMissingAdjRows` — unchanged

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **SASK40 HTSC 净值表 keeps Jul 17/24/31 drawdown**, **weekly unit-only 净值表 keeps −5.8% Fri dip**, **SBBC18 still skips unit-only holdings in a ≥21d mid-series hole**.

---

## What Was Fixed (merge skip by 估值表 source, not 累计字段 — 2026-09-22)

### The Problem

The 2026-09-21 SASK40 guard still used **field shape** (`emailCum == null`) as a proxy for “this row is bad FOF-holdings 估值表 data”. That is the wrong axis.

- **贞元强势1号 (SBBC18)** is not a FOF. It is an underlying of **金舆守安一号** and **金舆锡泰一号**.
- Dedicated NAV mail exists (兴业 `业绩报酬试算表` / 计提净值试算结果). Example subject: `20260918_SBBC18贞元强势1号…_XY8002280517_金舆守安一号…业绩报酬试算表`. Body has 单位净值 **and** 累计净值.
- **估值表 is only a fallback** when that NAV mail is missing. The fallback is the **parent FOF 估值表 holding line** (市价 only, no 累计).
- A 净值表 usually has 累计. An undivided 净值表 has 累计 = 单位. A parser can also miss the 累计 column. None of those should look like a 估值表.

`rowsToEmailPoints` dropped `source` / `subject` / `attachment_filename` before `mergeNavSeriesWithEmail`. The merger could not see 估值表 vs 净值表, so it guessed from “has 累计?”.

### Root Cause

SQL already splits streams:

- `EMAIL_NAV_PRIMARY_SOURCE_FILTER` — 净值表 / 试算 / 虚拟净值
- `EMAIL_NAV_VALUATION_SOURCE_FILTER` — `attachment_valuation_table` or subject/filename contains `估值表`

Merge ignored that split and reused “no usable 累计 + drop >5% + hole >21d”. 华年 HTSC 净值表 (`累计 = 单位`) and any 净值表 with a missed 累计 column could still hit the SBBC18 skip.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Keep source on merge points | `EmailNavPoint`, `rowsToEmailPoints`, `loadEmailNavManagePoints`, `list-cache-nav-batch` | Pass `source`, `subject`, `attachment_filename` into merge. |
| Judge by source | `isValuationFallbackNavPoint` | True only when `source === attachment_valuation_table` or subject/filename contains `估值表`. |
| Skip only 估值表兜底 | `mergeNavSeriesWithEmail` | Sparse-gap crash skip runs **only** on valuation fallback. 净值表 / 兴业试算 / 虚拟净值 always merge, even if 累计 is null or equals 单位. |
| Tag FOF-holdings fallback | `loadFundValuationNavFallbackSeries`, `fund-detail-fast-path` | Points from parent-FOF 估值表 holdings carry `source: attachment_valuation_table`. |
| Drop obsolete tip exemption | `mergeNavSeriesWithEmail` | The old “do not skip after legacy tip” exception was for ABG50B **虚拟净值**. Virtual NAV is not 估值表, so it never hits this guard. 估值表 after the platform tip can still be skipped. |

估值表 skip now requires **all** of:

1. Source is 估值表 (`isValuationFallbackNavPoint`)
2. Date is not already on the series
3. Hole from the **last kept** point is **>21 calendar days**
4. Unit is **>5%** below the last kept unit, and that prior point has no dividend offset

### What this means

| Row | Source | Kept? |
|---|---|---|
| 华年 HTSC 净值表 07-17 / 1.4721（累计 = 单位，周跌 −5.81%） | `attachment_nav_table` | Yes |
| 华年 净值表 with 累计 column missed by parser | `attachment_nav_table` | Yes |
| 贞元 兴业业绩报酬试算 08-05 / 单位 0.9849、累计 1.1354 | `attachment_nav_table` | Yes |
| 守安/锡泰 估值表持仓市价 08-04 / 0.9832（无累计，相对 06-24 的 1.1459 像 −14%） | `attachment_valuation_table` | No |

### What This Fix Does NOT Change

- Load-time priority is unchanged: dedicated NAV mail first, 估值表 only when that mail is missing
- `isUsableEmailCumulativeNav` (still requires a distinct unit/cum gap for *using* 累计 in rechain)
- SBAH99 dividend formulas, SNF018 virtual-first, SSG947 seed merge, SQX078 swap repair
- `syncExDivAdjustedNav` / `rechainDerivedFromPrev` / `propagateMissingAdjRows`

### Regression Checks

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **SASK40 HTSC 净值表 keeps Jul 17/24/31 drawdown**, **weekly unit-only 净值表 keeps −5.8% Fri dip**, **净值表 sparse gap kept without 累计**, **SBBC18 skips 估值表 holdings crash across June→Aug**, **SBBC18 still skips 估值表 holdings in a ≥21d mid-series hole**.

---

## What Was Fixed (星阔江月2号B类 — NW169B, TA虚拟净值 cum copied from unit, 2026-09-24)

### The Problem

`/ma/dashboard/private-funds/NW169B` was correct through **2026-05-06** (单位 **1.0180**, 累计 **1.3910**, 复权 **1.4417**) and then collapsed. From **2026-05-07** the table showed 单位 = 累计 = 复权 (**1.0200**), 涨跌幅 **−29.25%**. Header on **2026-09-22** was **1.0630 / 1.0630 / 1.0630**.

The parent 资产净值公告 (`SNW169`) on those same dates already had the dividend gap (2026-05-07 单位 **1.020** / 累计 **1.393**; 2026-09-22 单位 **1.063** / 累计 **1.436**).

### Root Cause

B类 TA虚拟净值 (`product_code = NW169B`, subject contains `B类`) stores 累计 = 单位. Share-class filtering keeps that row and drops the parent 公告 because the 公告 name has no `B类`. Virtual tier then never sees the 公告, so the copied 累计 resets the series.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Same-unit 累计 borrow | `borrowSameUnitParentCumulative` in `selectEmailNavSeriesRows` | When the chosen row has no dividend gap, copy 累计 from a same-date parent row whose **单位 matches** and whose 累计 is a real gap. Clear copied 复权 so merge rechains it. |

### What This Fix Does NOT Change

- SNF018 virtual-first: 公告 unit is the cumulative scale, so units do not match and virtual unit + cum stay
- SBAH99 dividend formulas, SSG947 seed merge, SQX078 swap repair, SASK40 / SBBC18 估值表 skip
- `syncExDivAdjustedNav` / `rechainDerivedFromPrev` / `propagateMissingAdjRows`

### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---|---|---|
| 2026-05-06 | 1.018 | 1.391 | 1.4417 |
| 2026-05-07 | 1.020 | **1.393** | 1.4445 |
| 2026-09-22 | 1.063 | **1.436** | 1.5062 |
| 2026-09-23 | 1.065 | **1.438** | 1.5090 |

Refresh only this detail cache:

```bash
npx tsx scripts/ma/_refresh_cms_detail_cache.ts --code=NW169B --name=星阔江月2号B类
```

---

## What Was Fixed (贞元虎踞一号A类 — BUK40A, manual team tip blocks the dividend, 2026-09-24)

### The Problem

`/ma/dashboard/private-funds/BUK40A` showed a cliff on the 收益曲线 around 2026-08-28. The table had 单位 = 累计 = 复权, and 2026-08-28 printed about **−7.85%**. Header returns were about **−6.92%** since inception.

The 虚拟计提净值表 already had the dividend:

| Date | 单位净值 | 累计净值 |
|---|---|---|
| 2026-08-27 | 1.0948 | 1.0948 |
| 2026-08-28 | **1.0000** | **1.0948** |
| 2026-09-23 | 1.0012 | 1.0960 |

### Root Cause

`ops_team_nav_manual` for BUK40A stops on **2026-08-03** (单位 1.0756). Any manual row made `loadMergedNavRows` take the team path and stop there. Email after that tip was dropped, so the 2026-08-28 dividend never reached the page. A later sibling/parent point then filled 2026-08-31 as unit = 累计 = 复权 = 1.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Email after a stopped team series | `appendEmailAfterSeriesTip` | Keep the team series through its last date. Merge email only on later dates. |
| Detail merge | `loadMergedNavRows` | After `mergeLegacyWithTeamNav`, call `appendEmailAfterSeriesTip` with the same email rows. |

Dates inside the team window are still team-only. A 估值表 fallback across a long hole is still skipped by the existing merge guard.

### What This Fix Does NOT Change

- Team NAV inside `[teamStart, teamEnd]` — unchanged (SZJ909)
- SBAH99 dividend formulas, SNF018 virtual-first, SSG947 seed merge, SQX078 swap repair, NW169B same-unit 累计 borrow
- SASK40 / SBBC18 估值表 skip
- `syncExDivAdjustedNav` / `rechainDerivedFromPrev` / `propagateMissingAdjRows`

### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---|---|---|
| 2026-08-03 | 1.0756 | 1.0756 | 1.0756 |
| 2026-08-27 | 1.0948 | 1.0948 | 1.0948 |
| 2026-08-28 | 1.0000 | **1.0948** | **1.0948** |
| 2026-09-23 | 1.0012 | **1.0960** | **~1.0961** |

Refresh only this detail cache:

```bash
npx tsx scripts/ma/_refresh_cms_detail_cache.ts --code=BUK40A --name=贞元虎踞一号A类
```

## What Was Fixed (集微投资2期A类 — GA681A, 2026-09-30)

**集微投资2期A类 / GA681A** — legacy platform NAV had a large adj/cum premium; a manual team upload without 复权 collapsed that premium at the handoff. Code + DB repaired 2026-09-30. Operators: follow **Operator rule — manual team NAV uploads** so this does not recur on the next Excel upload.

### Symptom

Product detail showed unit **1.8601**, 累计 **2.5861**, 复权 **~2.6155** on **2026-09-24**. Historical platform/group 复权 was already **~3.30** on **2026-05-29** (adj/cum ≈ **1.311**), then collapsed after the manual team upload started → chart cliff **3.30 → ~2.52**.

| | Tip date | 单位 | 累计 | 复权 |
|---|---|---|---|---|
| **Before (broken)** | 2026-09-24 | 1.8601 | 2.5861 | **~2.6155** (collapsed) |
| **After (fixed)** | 2026-09-24 | 1.8601 | 2.5861 | **3.391599** (premium kept) |

### Root Cause

1. Legacy `private_fund_nav_group` tip (**2026-05-29**) already had high adj/cum premium (~**1.311**); adj **3.300711**.
2. Manual `ops_team_nav_manual` upload (2026-09-29) had unit + 累计 only (`adjusted_nav` null), starting **2026-06-05**.
3. `loadManagedProductNavSeries` finalized that team stream **in isolation** → 复权 collapsed toward 累计 (or a tiny within-window premium).
4. `mergeLegacyWithTeamNav` pasted those team rows after the legacy tip **without clearing** the under-premium / collapsed 复权, so finalize kept adj≈cum and the chart cliffed **3.30 → ~2.52**.
5. Unit and 累计 were already correct (constant dividend gap **0.726**); only 复权 was wrong.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Code | `lib/server/email-nav-query.ts` → `mergeLegacyWithTeamNav` | If legacy tip has adj/cum premium (>0.05), **clear** team 复权 that is collapsed to 累计 **or** whose adj/cum is more than 0.05 below the tip ratio, then let `finalizeNavSeries` rechain from the tip |
| DB repair | `ops_team_nav_manual` GA681A only | `UPDATE adjusted_nav` from the corrected merge (**19** rows) |
| Cache | `ops_private_fund_detail_nav_cache` GA681A | Invalidated + refreshed |

### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---|---|---|
| 2026-05-29 (legacy tip) | 1.7908 | 2.5168 | **3.300711** |
| 2026-06-05 (first team) | 1.7917 | 2.5177 | **3.301891** |
| 2026-06-26 | 1.8531 | 2.5791 | **3.382415** |
| 2026-09-24 (tip) | 1.8601 | 2.5861 | **3.391599** |

Invariant `adj >= cum >= unit` holds; adj/cum stays ≈ **1.311** across the team handoff. Tip adj went from **~2.6155** (broken) → **~3.39** (correct).

### What This Fix Does NOT Change

- SBAH99 dividend formulas (`syncExDivAdjustedNav`, `rechainDerivedFromPrev`, etc.)
- SNF018 virtual-first FOF email priority
- SSG947 seed merge, SQX078 swap repair, BUK40A append-email-after-team-tip
- Team window exclusivity (SZJ909)

### Regression

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes assertion block **GA681A team adj rechains from legacy tip**.


## What Was Fixed (卓尚天道1号A — GT288A, unit-only manual upload vs custodian email, 2026-09-30)

### The Problem

The return chart for GT288A jumped from about +13% to about +30% at the end of September 2026.

The manual file `卓尚天道1号A份额净值序列_20250620_20260911.xlsx` only has 单位净值. It was stored in `ops_team_nav_manual` (`beian_hao = GT288A`, `nav_type = pre_fee`, 311 rows, 2025-06-19 through 2026-09-23) with `cumulative_nav = unit_nav` and `adjusted_nav` empty (or equal to unit on the last few rows). The chart therefore treated 累计净值 and 复权净值 as the unit series.

Custodian email in `ops_email_nav_records` (`product_code = GT288A`, `source = attachment_nav_table`) has 单位净值, 累计净值, and 复权净值 for 2025-06-20 through 2026-09-29, including the same dates as the Excel. Those official 累计 / 复权 numbers are not the unit series (2025-06-20 unit 1.0000, 累计 and 复权 1.1929). From 2026-01-07 the email 单位净值 is also lower than the manual unit. The email is the custodian source and is the one to keep for the overlap, not only for dates after the Excel.

### Root Cause

`loadManagedProductEmailPoints` drops every email date inside a manual window of at least 10 rows, then builds manual points with `cumulative_nav: row.cumulative_nav ?? row.unit_nav`. A unit-only upload therefore owns the window and publishes 累计 = 单位. `appendEmailAfterSeriesTip` only adds email after the team tip, which is correct for a team series that already has a real 累计 (BUK40A, SZJ909) and wrong when the manual file never had 累计 or 复权.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Code | `lib/server/email-nav-query.ts` — `preferCustodianEmailOverUnitOnlyManual` | Called from `loadManagedProductEmailPoints` and `loadManagedProductTeamNavBatch` before the manual window wins |
| Trigger | whole manual series is unit-only, and email has a real 累计 gap (`abs(cum - unit) >= 0.01`) on at least 20 dates and at least half of the manual dates | Overlapping dates are replaced with the email unit, 累计, and 复权. Manual dates the email does not cover stay manual, except an interior date the email never published (GT288A 2026-06-01, unit 1.1160 between custodian units 1.0445 and 1.0499), which is dropped so it cannot spike the chart. The single leading day is kept when its unit matches the next email unit |
| Lead-in | one date before the first email row | If that day's unit matches the next email unit, copy that next 累计 and 复权 (GT288A 2025-06-19). Do not carry across a unit change |
| DB repair | `ops_team_nav_manual` GT288A only | Overlapping rows updated from `ops_email_nav_records`. 2025-06-19 累计 / 复权 copied from 2025-06-20 because both units are 1.0000 |
| Cache | `ops_private_fund_detail_nav_cache` GT288A | Invalidated + refreshed |

### Verified Correct Values (after fix)

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---|---|---|
| 2025-06-19 (lead-in, unit matches next day) | 1.0000 | **1.1929** | **1.1929** |
| 2025-06-20 | 1.0000 | **1.1929** | **1.1929** |
| 2026-09-23 | 1.0513 | **1.3083** | **1.3083** |
| 2026-09-29 (email tail) | 1.0471 | **1.3041** | **1.3041** |

2026-06-01 was in the manual file only (unit 1.1160, no custodian row). That row was deleted from `ops_team_nav_manual`.

### What This Fix Does NOT Change

- GA681A: the manual file already has a real 累计 gap, so the unit-only check is false and the premium rechain stays
- BUK40A and SZJ909: team window still wins unless the whole manual series is unit-only and email covers at least 20 dates and half of them with a real 累计 gap
- VW787B (15 email gaps) and SAYP39 (1 email gap): below the 20-date and 50% guard, so the upload is not rewritten
- SBAH99 dividend formulas, SNF018 virtual-first FOF email priority, SSG947 seed merge, SQX078 swap repair

### Regression

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes assertion block **GT288A overlap takes custodian unit and cum**.

## What Was Fixed (京盈智投博远 — STE102, fof99 overwrite, 2026-10-08)

### The Problem

A local rechain of the old platform rows rebuilt **2026-09-23** as 累计 **3.3863** and 复权 **3.5588**. That is not the series to show. STE102 has no 托管净值邮件. The next source is the 火富牛 API.

### What was written

One `FundPrice` call (`GET /price`, batch `fundprice-history-2026-10-08-STE102`, 1 credit) replaced `private_fund_nav` for STE102. 299 rows, **2021-11-24** through **2026-09-23**. Dates absent from that history were removed (none were). Field mapping is the existing one: `nav` = 单位, `cum_nav_withdrawal` = 累计 (`cumulative_nav_withdrawal`), `cumulative_nav` = 复权 (`cumulative_nav`).

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---|---|---|
| 2026-09-10 | 3.2060 | 3.3060 | 3.4718 |
| 2026-09-18 | 3.1810 | 3.2810 | 3.4448 |
| 2026-09-23 | 3.1270 | **3.2270** | **3.3863** |

`复权 >= 累计 >= 单位` holds on these rows. Do not rechain them into the old 3.5588 figure. A later 托管净值邮件 on the same date still replaces this series. See **Data Priority for 私募详情**.

### Regression

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **fof99 yields only to custodian NAV email**. The older **STE102 stale adj is not a column swap** block still covers untagged platform rows. Refresh only this detail cache:

```bash
npx tsx scripts/ma/_refresh_cms_detail_cache.ts --code=STE102 --name=京盈智投博远
```

## What Was Fixed (复途神舟一号 — SXL292, Friday list columns, 2026-10-09)

### The Problem

The product page for 复途神舟一号 (备案号 SXL292) showed **2026-09-29** as 单位净值 **1.0449**, 累计净值 **1.4394**, 复权净值 **1.4928**, 涨跌幅 **+3.71%**, 成立以来 about **+49.28%**. 火富牛 for the same day is 单位净值 **1.0449**, 累计净值 **1.3880**, 复权净值 **1.4394**, 涨跌幅 about **+0.02%**, 成立以来 **43.94%** (`1.4394 / 1 − 1`). Since the 2026-03-20 dividend, 火富牛 累计净值 stays at 单位净值 **+ 0.3431**, and 复权净值 stays about **0.05** above 累计净值.

The page series is 火富牛 only. Six 广发 virtual-NAV emails exist for this product; they do not replace a `legacy_origin = fof99` point.

### Root Cause

火富牛 did not change its columns on 2026-09-04. Two APIs use different field names for the same pair of numbers:

| API | 累计净值 | 复权净值 | How this repo writes it |
|---|---|---|---|
| `FundMultiPrice` (`/fund/price`) | `cumulative_nav_withdrawal` | `cumulative_nav` | Weekly batches `{date}-{nnnn}` and Friday probe batches `fri-pm-{date}-m{nnnn}` match the DB columns |
| `FundAdvancedList` (`/fund/advancedlist`) | `price_cnw` | `price_cw_nav` | Friday list pages `fri-pm-{date}-p{nnnn}` |

From commit `117c0098` (2026-09-07), `persist_list_page` in `scripts/ma/fof99_friday_afternoon_fetch.py` passed `cum=price_cnw` and `withdraw=price_cw_nav`. The insert column order is `(nav, cumulative_nav, cum_nav_withdrawal) = (nav, cum, withdraw)`, so 累计净值 landed in `cumulative_nav` and 复权净值 landed in `cum_nav_withdrawal`. `ON CONFLICT (beian_hao, price_date) DO NOTHING` keeps the first writer. `fof99_nav_fetch_log` is also first-writer only, so `batch_id` still says `…-pNNNN` even if a later `FundMultiPrice` `save_latest` updated the NAV row.

SXL292:

| Date | Batch | What was stored before the repair |
|---|---|---|
| 2026-08-28 | `2026-08-28-0044` (FundMultiPrice) | 单位 1.038900, 复权 1.431179, 累计 1.382000. Left as-is |
| 2026-09-04 | `fri-pm-2026-09-04-p0006` | 单位 1.039700, `cumulative_nav` 1.382800 (true 累计), `cum_nav_withdrawal` 1.432281 (true 复权) |
| 2026-09-11 | `fri-pm-2026-09-11-p0006` | same reversal |
| 2026-09-18 | `fri-pm-2026-09-18-p0006` | same reversal |
| 2026-09-24 | `fri-pm-2026-09-24-m0040` (FundMultiPrice) | 复权 1.439307, 累计 1.387900. Left as-is |
| 2026-09-29 | `fri-pm-2026-09-30-p0003` | 单位 1.044900, `cumulative_nav` 1.388000 (true 累计), `cum_nav_withdrawal` 1.439445 (true 复权) |

The **1.4928** figure was not stored. On read, `repairSwappedCumAdjRows` only swaps when `(累计 − 复权) / 单位 >= 0.15`. SXL292’s gap is about **4.9%**, so that rule does not fire. `isContinuationColumnSwap` unswaps a run of at least two dates and deliberately leaves a single day (STE102). 09-04/11/18 are a run of three; 09-29 is one day after a correctly oriented 09-24. `repairAdjBelowCumRows` then saw 累计列 > 复权列 and set 复权 to `prevAdj × thisWithdrawal / prevCum` = `1.439307 × 1.439445 / 1.387900` = **1.492761**. The table 涨跌幅 is that 复权 against the previous 复权: `1.492761 / 1.439307 − 1` = **+3.71%**.

This is not the 中信邮件 header fix, the SQX078 15% swap, or the dividend rechain. Those run on email rows or on read, and they did not write these `private_fund_nav` rows.

### The Correct Fix Applied

1. **Writer.** `persist_list_page` now passes `cum=price_cw_nav` (复权 → `cumulative_nav`) and `withdraw=price_cnw` (累计 → `cum_nav_withdrawal`). New list inserts match FundMultiPrice. `ON CONFLICT DO NOTHING` does not repair rows already stored.

2. **Historical rows.** `scripts/ma/_repair_friday_list_nav_apply.sql` exchanges the two columns only for fetch-log batches matching `^fri-pm-[0-9]{4}-[0-9]{2}-[0-9]{2}-p[0-9]+$`. A row is exchanged only when the stored pair is still the reversed list mapping:
   - Against the nearest earlier row whose batch is **not** a list page: `cumulative_nav` continues 累计 (`单位 + (prior 累计 − prior 单位)`) and `cum_nav_withdrawal` continues 复权 (`prior 复权 × 单位 / prior 单位`), and that error is at least 5× smaller than the opposite reading, within `GREATEST(0.01, 0.001 × nav)`.
   - If that anchor is missing or a dividend makes both readings miss, consecutive list rows of the same fund are used the same way. A row the anchor already calls correct is never exchanged. A difference of **0.00005** or less is left alone (same number at 4dp).

   Applied **2026-10-09**: **15,009** rows, **4,173** funds. `ops_private_fund_detail_nav_cache` was deleted for those 备案号, and the ZB0807 alias cache for SXL292 was deleted. The next product-page open rebuilds from `private_fund_nav`. List-tip 涨跌幅 (`ops_fof_overview_list_cache.return_pct`) refreshes when that detail series is rebuilt.

3. **Do not run the naive swap.** `scripts/ma/_repair_friday_list_nav_columns.py` now exits without writing. Swapping every p-batch row where `cum_nav_withdrawal > cumulative_nav` also matches funds whose true 累计净值 is above 复权净值 after this repair, and would reverse them again. Re-running the apply script hits its pre-fix SXL292 guard and aborts.

The 15% threshold and the one-day continuation guard were not changed. Lowering 15% would mis-handle SQX078 (gap about 50%, and the swap there is the correct read). Treating every one-day inversion as a column swap would mis-handle STE102.

### Verified Correct Values (after fix)

SXL292 in `private_fund_nav`. `cumulative_nav` is 复权净值, `cum_nav_withdrawal` is 累计净值.

| Date | 单位净值 | 累计净值 | 复权净值 | |
|---|---|---|---|---|
| 2026-08-28 | 1.038900 | 1.382000 | 1.431179 | not a list row; unchanged |
| 2026-09-04 | 1.039700 | 1.382800 | 1.432281 | exchanged |
| 2026-09-11 | 1.040600 | 1.383700 | 1.433521 | exchanged |
| 2026-09-18 | 1.043300 | 1.386400 | 1.437241 | exchanged |
| 2026-09-24 | 1.044800 | 1.387900 | 1.439307 | m-batch; unchanged |
| 2026-09-29 | 1.044900 | 1.388000 | 1.439445 | exchanged |

After the cache miss, 成立以来 uses 复权 **1.439445 / 1 − 1 = 43.94%**, and the 09-29 涨跌幅 is **1.439445 / 1.439307 − 1**.

Left unchanged on purpose: STE102 **2026-09-10** stays 单位 3.206000, 累计 3.306000, 复权 3.471837. SSD519 and SAHM87 list-dated rows that a later FundMultiPrice update had already corrected were not exchanged.

### What This Fix Does NOT Change

- `repairSwappedCumAdjRows` (SQX078, 15% gap)
- `isContinuationColumnSwap` (one isolated day is not a column swap)
- `repairAdjBelowCumRows`, `syncExDivAdjustedNav`, `rechainDerivedFromPrev`
- 中信【基金净值】 header parsing and the Citics repair scripts
- FundMultiPrice weekly batches and `fri-pm-*-m*` probe batches
- Email virtual NAV for SXL292 (it still does not overwrite 火富牛 rows)

A few list rows were not exchanged: the two columns differ by less than 0.00005, or a dividend / missing prior week made both orientations miss. The same test after the update selects **0** further rows. Some repaired funds have true 累计净值 above 复权净值; do not swap them back just because `cum_nav_withdrawal > cumulative_nav`.

## What Was Fixed (荣熙优选10号B类 — R0423B, 2026-02-25 dividend)

### The Problem

The product page for 荣熙优选10号B类 (备案号 R0423B) drew 收益曲线（复权净值） up to about **+190%** in late January 2026, then dropped it to about **+100%** on **2026-02-25** and left it there through October. The header on **2026-10-09** showed 单位净值 **1.7738**, 累计净值 **2.0743**, 复权净值 **2.1303**, 成立以来 **+99.14%**.

The January rally is real (火富牛 复权 on **2026-01-30** is **3.168255**). The February cliff is not. **2026-02-25** is a cash dividend of **0.6744**/unit: 单位净值 falls **2.3864 → 1.7324**, while 累计净值 and 复权净值 should keep rising. 火富牛 already has that shape. The page does not, because the custodian 净值表 overwrites 火富牛 and its 累计净值 is on a different scale.

### Root Cause

Two bugs, in order.

**1. The custodian 累计 was thrown away, so the dividend was chained as a loss.**

`attachment_nav_table` is a custodian NAV email, so it replaces a `legacy_origin = fof99` row on the same date. On every date both sources share, the email 累计净值 is 火富牛累计净值 **+ 2.5943** exactly (ex-date: email **5.3016**, 火富牛 **2.7073**). The email file has no separate 复权 column; `adjusted_nav` is a copy of that shifted 累计.

`MAX_PLAUSIBLE_EMAIL_CUM_UNIT_RATIO` is **2**. Before the dividend, email `cum/unit` is about **2.2**. After it, about **3.0**. `applyEmailUnitNavCorrection` therefore set `cumulative_nav` to null. Merge then treated the email as unit-only and rebuilt 累计 as `单位 + 0.3005`, the gap frozen from before the dividend. 复权 followed `prevAdj × unit / prevUnit`.

| Date | What the page stored | What it should be |
|---|---|---|
| 2026-02-25 | 单位 1.7324, 累计 **2.0329**, 复权 **2.129461** (~−27% on 复权) | 单位 1.7324, 累计 **2.7073**, 复权 **~2.96** |
| 2026-10-09 | 复权 **~2.13**, 成立以来 **+99%** | 复权 **3.025373** |

The dividend is the change in `(累计 − 单位)`, not the raw unit drop. 火富牛 gap goes **0.3005 → 0.9749** (**+0.6744**). The email gap goes **2.8948 → 3.5692** by the same **0.6744**. Stripping the email 累计 and keeping the old **0.3005** gap deletes that dividend on every later date, including 火富牛 Fridays the email also covers.

**2. After the scale was repaired, a V-shape check still flattened the 复权 premium.**

Chinese New Year: last email before the holiday is **2026-02-13**, next is **2026-02-24**. **2026-02-13** keeps the 火富牛 复权 **2.877796** (about **0.24** above 累计). The email days on either side only have 累计 after the rebase, because their `adjusted_nav` was a copy of the raw 累计 and `isPlausibleEmailAdjustedNav` requires 复权 **> 累计 + 0.001**.

`sanitizeVShapeNavOutliers` used to fill a missing neighbor 复权 with that neighbor’s 累计. **2.878** sitting between two 累计-level neighbors (~**2.60**) looked like a one-day spike of more than **7%**, with the two neighbors within **6%** of each other. The sanitizer rechained **2026-02-13** down. **2026-02-24** then chained off 累计 (`2.6417 × 单位比 = 2.692702`) instead of off the prior 复权 (~**2.93**). The same notch showed up later (for example **2026-09-08**). Merge itself was already keeping the 火富牛 复权 via `keepLegacyAdj`; the collapse happened inside `finalizeNavSeries`, before `refreshDerivedForEmailRows`.

### The Correct Fix Applied

All in `lib/server/email-nav-query.ts`.

| Area | Function | What changed |
|---|---|---|
| Do not discard a whole series for `cum/unit > 2` | `isPlausibleEmailCumulativeNav`, `clearCorruptEmailCumulative` | The ratio is no longer a reason to null every high 累计. See **What Was Fixed (cum/unit > 2 is no longer a blanket reject)** |
| Learn the constant | `rebaseAdditiveEmailCumulative`, called at the start of `mergeNavSeriesWithEmail` after `repairSwappedCumAdjRows` | On dates where \|email 单位 − 火富牛单位\| ≤ **0.0005**, email `cum/unit > 2`, 火富牛累计 is itself plausible, and email 累计 > 火富牛累计 **+ 0.05**, record `email 累计 − 火富牛累计` (火富牛累计 is `cum_nav_withdrawal`, else `cumulative_nav`). Need **≥ 3** offsets, median ≥ **0.05**, and max − min ≤ **0.005**. Then subtract that median from every high-ratio email 累计. If any shifted 累计 would fall below 单位 or fail `isReasonableNav`, the whole rebase is aborted and the email rows are returned unchanged |
| Do not promote the raw 累计 into 复权 | same function | When `adjusted_nav` equals the unshifted 累计 within **0.001**, shift it by the same median so it stays equal to the new 累计. `isPlausibleEmailAdjustedNav` then rejects it. Leaving **5.2** in `adjusted_nav` would be accepted as 复权 and spike the chart |
| Ex-date and later email-only days | existing merge + `rechainDerivedFromPrev` | Overlap dates keep 火富牛 复权 when it is still above the shifted 累计 (`keepLegacyAdj`). Email-only dates (2026-02-24, 02-25, 02-26) are `adjOnly` and chain with the dividend formula once the gap jumps. 火富牛 **2026-02-27** is not in the email, so its 累计 **2.7150** and 复权 **2.967896** stay |
| V-shape | `sanitizeVShapeNavOutliers` | A missing 复权 is not filled from 累计. The 复权 V-shape test runs only when previous, current, and next all have `cumulative_nav`, and it does not run when `gapCrossesCnStatutoryHoliday` is true on either side. A real adj/cum premium across 春节 (2026-02-13 between 2026-02-06 and 2026-02-24) is left alone |

A column that grows (成立以来倍数) does not produce offsets inside **0.005**, so it is not subtracted. `mergeNavSeriesWithEmail([], email)` still cannot learn **2.5943**, because there is no 火富牛 overlap. The detail page passes both series; that is the path this fix repairs. The list sparkline that merges email alone does not.

`ops_private_fund_detail_nav_cache` for R0423B was rebuilt from this code (268 points, the invariant holds on every row). A worker still running the old file will rebuild the cliff the next time it refreshes this fund.

### Verified Correct Values (after fix)

`cumulative_nav` is 复权净值, `cum_nav_withdrawal` is 累计净值.

| Date | 单位净值 | 累计净值 | 复权净值 | |
|---|---|---|---|---|
| 2026-02-13 | 2.3412 | 2.6417 | 2.877796 | 火富牛 Friday, kept |
| 2026-02-24 | 2.3864 | 2.6869 | 2.933356 | email-only, chained off the 02-13 复权 |
| 2026-02-25 | 1.7324 | 2.7073 | 2.958432 | ex-date, about **+0.85%** on 复权 |
| 2026-02-26 | 1.7407 | 2.7156 | 2.972606 | email-only |
| 2026-02-27 | 1.7401 | 2.7150 | 2.967896 | 火富牛, not overwritten |
| 2026-10-09 | 1.7738 | 2.7487 | 3.025373 | tip |

After the dividend, `累计 − 单位` stays **0.9749**. The worst remaining 复权 day is **2026-02-02**, about **−8.8%** (**3.168255 → 2.887875**), the same move as the unit drop from **2026-01-30**.

### What This Fix Does NOT Change

- One or two `cum/unit > 2` cells inside an otherwise normal series are still cleared (SBFM35). A whole series above 2× is not discarded; see the section below
- SQX078 virtual-mail 累计 above **2×** unit
- SBAH99 dividend formulas, SXL292 Friday list columns, GT288A unit-only manual uploads
- Empty-legacy email merge (list sparkline). It still has no overlap from which to learn the **2.5943** offset
- Parent / family series for 荣熙优选10号 (units near **2.34**, 累计 near **5.36**). That merge is not the R0423B detail cache

### Regression

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **R0423B 2026-02-25 累计 keeps the dividend** and **R0423B 2026-02-27 keeps 火富牛 累计** (`testR0423bDividendOffsetRebase`). The fixture uses 火富牛 rows for 02-06, 02-13, 02-27, 03-13 and custodian rows whose 累计 is 火富牛累计 **+ 2.5943**, with `adjusted_nav` copied from that 累计. `testCnHolidayClosureSkipsAdjVShape` checks that the same 复权 premium is not flattened across the 2026 春节 closure.

## What Was Fixed (cum/unit > 2 is no longer a blanket reject)

### The Problem

`isPlausibleEmailCumulativeNav` dropped every email 累计 with `累计 / 单位 > 2`. That guard was written for one 金友至远1号 (SBFM35) cell on **2026-05-29** whose 累计 was the integer **3** (a 成立以来倍数, 单位 **1.0263**). `applyEmailUnitNavCorrection` learned `1.0263 / 3 ≈ 0.342` from that cell and scaled later 资产净值公告 rows, where the two columns were equal, down to about **0.36**. The list showed 单位 **0.3699** and 最新涨跌幅 **−63.96%** instead of 单位 **1.0813** and about **+5%**.

On the current mailbox that one-cell shape does not recur. SBFM35’s **2026-05-29** 估值表 累计 is empty, and the 净值表 has 累计 equal to 单位. The same cap is what deleted 荣熙优选10号B类’s custodian 累计 (about **2.2×** before the dividend, about **3.0×** after) and drew the **2026-02-25** cliff. Across email rows with both columns, **511** funds have a series and **28** have `累计 / 单位 > 2` on three or more dates. None have it on only one or two dates. About **24** of the 28 are a real 累计 or a constant custodian offset. The useful hits are a frozen wrong column, not the integer **3**.

### The Correct Fix Applied

`累计 / 单位 > 2` is no longer a reason to discard a series. It remains the signal for the checks below, and the trigger inside `rebaseAdditiveEmailCumulative`.

| Check | Where | What it does |
|---|---|---|
| Stray cell | `clearCorruptEmailCumulative`, called from `applyEmailUnitNavCorrection` and again at the start of `mergeNavSeriesWithEmail` | **1 or 2** dates above 2×, and the series also has a normal 累计: clear those cells, and clear `adjusted_nav` when it is a copy of that 累计. This is the SBFM35 cell. It does not match a series that is entirely above 2× |
| Frozen column | same function | At least **8** rows, median ratio above 2, 单位 range above **0.05**, 累计 range at most **0.10** and under a quarter of the 单位 range: clear the 累计 column. 文艺复兴26号 (SQQ26A), 单位 **0.98 → 1.50**, 累计 stuck near **6.3**. Median ratio above **8** and 累计 range at most **0.05**: clear it even when 单位 is quiet. 文艺复兴6号 (SZM314) near **16**, and the 12-row parse whose fund name is **日期** near **12.37** |
| Same-date tie | `preferEmailNavRow` | On one date, a normal 累计 beats a rival cell above 2×. A series with no rival is kept |
| Do not learn a unit ratio from it | `applyEmailUnitNavCorrection` | `latestRatio` is still learned only when `cum/unit ≤ 2`. A kept high series cannot scale a later row where 单位 equals 累计 |
| Rebase | `rebaseAdditiveEmailCumulative` | Unchanged. A constant gap versus 火富牛 (R0423B **+2.5943**, at least three overlaps, spread at most **0.005**) is subtracted |
| No confirming 累计 | `mergeNavSeriesWithEmail` when the legacy series is empty, or every legacy 累计 is only a copy of 单位 | After the stray and frozen checks, a 累计 that is still above 2× is dropped. The list sparkline merges email alone and must not plot the raw **5.3** base. A unit-only manual upload is the same case: 臻选之常A类, see **What Was Fixed (臻选之常A类 — TV890A, 2026-08-06 +313%)** below. Detail merge passes 火富牛, so a real ratio above 2 that already matches 火富牛 (SQX078 about **2.06×**) is kept, and a constant offset is rebased first. A later 单位净值 of exactly **1.0000** that passes the dividend check is kept; see **鲲腾进取2号 — SLV324** below |

Left in place at selection time: the **0.1–100** bound (荣熙恒盈2号’s 累计 in the millions), `preserve_high_nav_scale`, and a quiet series near **4×** where both columns barely move (臻选之常A类, STV890). `clearCorruptEmailCumulative` still keeps that column. The merge drops it when the earlier series has no dividend gap. A column that grows, such as 成立以来倍数, still does not form a constant inside **0.005**, so the rebase does not subtract it.

This change does not decide the 春节 gap. That is **Rule — Chinese market holidays**: the 复权 V-shape stands down when the two rows have a 放假 day between them.

### Regression

```bash
npx tsx scripts/test-nav-rechain.mjs
```

`testEmailCumRatioGuards` covers the frozen column, the quiet **4×** series, unit inference, detail merge, and the email-only drop. `testCnHolidayClosureSkipsAdjVShape` keeps a 复权 premium across **2026-02-13 → 2026-02-24** and still repairs the same shape on **2026-03-03 → 2026-03-05**.

## What Was Fixed (鲲腾进取2号 — SLV324, mid-series unit reset to 1.0000, 2026-10-12)

### The Problem

The detail chart for 鲲腾进取2号 jumped **−23.2%** on **2025-12-17**. 火富牛 does not have that cliff. Its weekly 复权 goes from **2.970591** on **2025-12-12** to **2.812711** on **2025-12-19** (`price_change` **−5.31%**).

The custodian 净值表 on the reset day:

| Date | 单位净值 | 累计净值 |
|---|---|---|
| 2025-12-16 | 1.3022 | 2.4004 |
| 2025-12-17 | **1.0000** | **2.3906** |
| 2025-12-18 | 0.9818 | 2.3724 |

单位净值 drops **23.2%**. 累计净值 moves **−0.41%** (`2.3906 / 2.4004 − 1`). That is a manager reset of the unit. The dividend gap widens from **1.0982** to **1.3906**. The email has no separate 复权 column; `adjusted_nav` is a copy of 累计净值.

### Root Cause

`isLikelyDividendExDate` already describes this day: 单位 drops more than **1.5%**, and 累计 stays inside **0.995×** to **1.05×** of the previous 累计. When that 累计 is still on the row, `rechainDerivedFromPrev` keeps it and moves 复权 by the 累计 change, not by `1.0000 / 1.3022`.

The email-only merge never reached that check. After the reset, `2.3906 / 1.0000 = 2.39`, which is above the **2×** cap. `mergeNavSeriesWithEmail` with an empty legacy series drops every remaining 累计 above 2× (the list sparkline has no 火富牛 overlap to judge the scale). The reset day's 累计 was cleared. The rechain then pasted the old gap onto the new unit:

`1.0000 + (2.4004 − 1.3022) = 2.0982`

and multiplied 复权 by the unit ratio. That is the **−23.2%** step. The same drop happens in `clearCorruptEmailCumulative` when the reset is one of only one or two dates above 2×.

The fund's own first print is also 单位净值 **1.0000** (2020-09-11, 累计净值 **1.0000**). A bare search for 1.0000 would rewrite the launch.

### The Correct Fix Applied

`isConfirmedMidSeriesUnitReset` in `lib/server/email-nav-query.ts` keeps the existing dividend rule and adds the 1.0000 confirmation:

1. This row's 单位净值 is **1.0000** within **0.0001**.
2. An earlier row already has 单位净值 more than **0.05** away from 1. The opening cluster of 1.0000 does not qualify.
3. `isLikelyDividendExDate` passes against the previous 单位 and 累计: the unit drop is sharp, and this 累计 stays near the previous 累计.

When all three hold, the 累计 is not cleared. The existing rechain then moves 复权 with that 累计. Call sites:

| Where | What changed |
|---|---|
| `mergeNavSeriesWithEmail`, empty legacy series | A confirmed reset above 2× is left in place. Every other email-only 累计 above 2× is still dropped |
| `clearCorruptEmailCumulative` | A confirmed reset is not one of the one-or-two stray cells above 2× |

A day that merely prints 1.0000, or whose 累计 jumps with the unit, is unchanged.

### Verified Correct Values (after fix)

Email-only merge, the path that used to drop the 累计:

| Date | 单位净值 | 累计净值 | 复权净值 | 复权日涨跌 |
|---|---|---|---|---|
| 2025-12-16 | 1.3022 | 2.4004 | 3.371254 | |
| 2025-12-17 | 1.0000 | **2.3906** | **3.35749** | **−0.41%** |
| 2025-12-18 | 0.9818 | 2.3724 | | −1.82% (unit return; the gap is constant again) |

The stale detail cache stored **2025-12-17** as 累计 **2.0982** (`1.0000 + (2.4004 − 1.3022)`) and 复权 **2.174664** (previous 复权 × `1.0000 / 1.3022`), about **−23.2%**.

Detail cache `SLV324`, rebuilt with 火富牛 plus the custodian mail. **2025-12-19** 复权 matches the 火富牛 weekly point **2.812711**.

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---|---|---|
| 2025-12-16 | 1.3022 | 2.4004 | 2.831847 |
| 2025-12-17 | 1.0000 | **2.3906** | **2.820286** |
| 2025-12-19 | 1.0010 | 2.3916 | **2.812711** |

### What This Fix Does NOT Change

- The opening 单位净值 **1.0000** (this fund, **2020-09-11**)
- Email-only 累计 above 2× that is not a confirmed mid-series reset (the list sparkline, R0423B's unshifted **+2.5943** base, SQX078's virtual tail when 火富牛 is absent)
- One or two stray cells above 2× that are not this reset (SBFM35)
- The dividend formulas themselves (`isLikelyDividendExDate`, `rechainDerivedFromPrev`, `syncExDivAdjustedNav`)

### Regression

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **mid-series unit 1.0000 keeps the email 累计** (`testMidSeriesUnitResetKeepsCumulative`). The fixture is the 2025-12-15 through 2025-12-18 custodian rows plus the 2020-09-11 launch print. The launch row stays 单位 = 累计 = **1.0000**. The reset row keeps 累计 **2.3906**, and its 复权 ratio to the previous day stays within **0.01** of `2.3906 / 2.4004`.

---

## What Was Fixed (赢仕安盈三号 — SLQ415, do not fill the main fund from C类, 2026-10-13)

### The Problem

赢仕安盈三号 (SLQ415) showed a 尖刺 on **2024-01-05**: 复权 **1.270610 → 1.0665 → 1.270610**, about **−16.1%**. 单位净值 did not move. It stayed **1.066500** on 2024-01-04, 2024-01-05, and 2024-01-08. The same dip versus the 2024-01-02 复权 **1.270729** is the **−16.07%** 成立以来最大回撤 on the product page.

### Root Cause

Filling the main fund from a C-class series is only a supplement. It used to run whenever overlapping 单位净值 agreed within 0.5%, and then it copied the whole C-class row, including 复权.

1. 火富牛 has no SLQ415 row on Friday **2024-01-05**. The surrounding parent rows are 单位 **1.066500**, 累计 **1.256700**, 复权 **1.270610**. The parent has carried that dividend gap since **2021-12-22**.
2. 赢仕安盈三号C类 (LQ415C) is a weekly series. Its 火富牛 row that day is 单位 = 累计 = 复权 = **1.066500**. C类 复权 stays equal to 单位 from launch through **2025-11-14**. The first C类 row with a real 复权 gap is **2025-11-21**.
3. `fillMissingNavIfOverlapConsistent` treated the matching 单位 as proof the series were the same, and pasted the C类 row onto the parent after the parent series had already been finalized. The one-day spike repair never saw it. The chart plots 复权, so one Friday became a V-shaped −16% spike.

Two later parent gaps also exist only on LQ415C (**2026-05-18**, **2026-09-15**). Those C类 rows already have a 复权 gap, but the same copy is still not safe enough to keep. When we are not certain a C类 row will leave the main fund's 复权 alone, we do not fill from C类 at all.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Donor gate | `mayUseShareClassNavDonor`, `fillMissingNavFromShareClassDonor` in `share-class-nav-fill.ts` | A 备案号 ending in `C` is never a NAV donor |
| Detail series | `fillMergedNavFromShareClassFamily` | Parent and A/B siblings can still fill gaps. C类 cannot |
| List series | `fillMergedHistoryFromShareClassFamily`, `backfillParentEmailFromShareClassSiblings` | Same rule. A类 email can still extend the parent (BHK26A → SBHK26) |

The parent may still fill a C类 page. An empty C类 can still inherit the parent series. A/B overlap fill is unchanged.

### What This Fix Does NOT Change

- LQ415C's own 火富牛 rows. The C类 page still shows 复权 = 单位 through 2025-11-14
- Parent → C类, and A/B → parent, when overlapping 单位净值 agrees
- The 2024-01-05 market level. There was no −16% move. 单位净值 was flat

### Verified

After the gate, the merged SLQ415 series has no **2024-01-05** point. 2024-01-04 and 2024-01-08 stay 复权 **1.270610**.

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **C-class is not a NAV donor for the main fund** and **SLQ415 does not take the LQ415C 2024-01-05 row**. Refresh the product page after deploy so the detail cache is rewritten without that Friday.

---

## What Was Fixed (草本致远1号 — SND951, 2025-12-22 dividend shown as −29.5%, 2026-10-13)

### The Problem

草本致远1号 (SND951) was flagged as a 跳变 on **2025-12-22**: chart 复权 **3.812789 → 2.688003**, **−29.50%**. The custodian 净值表 and 火富牛 both show a cash dividend that day, and a small gain.

| | 单位净值 | 累计净值 | 火富牛复权 |
|---|---:|---:|---:|
| 2025-12-19 | 1.461 | 3.434 | 5.995943 |
| 2025-12-22 | 1.030 | 3.460 | 6.102647 (**+1.78%**) |

单位净值 fell by 0.431. 累计净值 rose by 0.026. The gap widened by **0.457 per unit** (the dividend). 火富牛's published daily change is the same **+1.78%**.

The same shape happened on **2024-11-25**: 单位 **1.723 → 1.050**, 累计 stayed near **3.02** (dividend about **0.655**), 火富牛复权 **−1.04%**. After that day, 累计/单位 sits around **2.8–3.4**.

### Root Cause

`loadManagedProductNavSeries` finalized the manual and custodian rows with **no 火富牛 history** (`mergeNavSeriesWithEmail([], points)`).

An empty legacy list treats 累计/单位 above **2** as an unshifted custodian base and deletes that 累计. That rule is for the list sparkline, which cannot learn an offset such as R0423B **+2.5943**. 草本致远's 累计 is a real post-dividend cumulative, and it matches 火富牛 `cum_nav_withdrawal` exactly. Deleting it left 累计 = 单位 + the old gap of **1.318**. On 2025-12-22 that fake 累计 fell with 单位, so the ex-dividend check did not fire, and 复权 was multiplied by `1.030 / 1.461`.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Team merge | `mergeManagedTeamPointsWithLegacy` | Merge team points with 火富牛, then keep only the team dates |
| 在管产品 series | `loadManagedProductNavSeries` | Load 火富牛 (type6 excluded) and pass it into that merge |

A 累计 that already matches 火富牛 is kept, and `syncExDivAdjustedNav` prices the dividend. A stable additive offset is still rebased (R0423B). Interior 火富牛 days are not copied into a weekly manual window (SZJ909).

### What This Fix Does NOT Change

- The empty-legacy strip on the list sparkline. Email-only 累计 above 2× is still dropped there
- R0423B's rebase of a constant custodian offset
- SQX078 when 火富牛 is absent
- The dividend formulas themselves

### Verified

With 火富牛 present, 2025-12-22 累计 stays **3.460** and 复权 moves about **+1.8%** versus 2025-12-19, not −29.5%. 2024-11-25 复权 stays above **4.2** (the 火富牛 level is about **4.31**). Without 火富牛, the 3× 累计 is still dropped and 复权 still falls.

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **SND951 2025-12-22 复权 follows the dividend, not the unit drop** and **SND951 without 火富牛 still treats the dividend as a loss**.

Refresh the product page after deploy so the detail cache is rewritten:

```bash
npx tsx scripts/ma/_refresh_cms_detail_cache.ts --code=SND951 --name=草本致远1号
```

Then delete the stored anomaly flag for `SND951` in `ops_nav_series_flags`. The flag is reused while the tip date is unchanged, so the ops list keeps the old −29.5% until that row is cleared.

---

## What Was Fixed (青蚨万德3号 — SJA874, 2026-09-04 复权 −27.9%, 2026-10-16)

### The Problem

青蚨万德3号 (SJA874) was flagged as a 跳变 on **2026-09-04**: chart 复权 **5.540714 → 3.992501**, **−27.9%**. 单位净值 and 累计净值 both rose that day, and the dividend gap did not change.

| | 单位净值 | 累计净值 | 复权净值 |
|---|---:|---:|---:|
| 2026-09-03 | 2.0549 | 3.9352 | 5.540714 |
| 2026-09-04 | 2.0765 | 3.9568 | **3.992501** (shown) |

单位净值 **+1.05%**. Continuing the existing 复权 at that return is **5.5990**.

### Root Cause

Two sources, and neither one contains this drop.

The custodian 净值表 copies 累计 into the 复权 column, so the email has no 复权 of its own. The chart's 5.54 is the running chain. 火富牛 has four points for this product, and the first is 2026-09-04, with 复权 **6.445257** (about **+16%** versus 5.540714, not −28%).

`finalizeNavSeries` filled the blank email 复权 before restoring it. On 2026-09-03 that temporary value was **3.950971**, almost the 累计. The spike repair then compared 火富牛's 6.445257 with 3.950971 (ratio 1.63), treated it as a spike, and wrote **3.992501**. The email rebuild put 2026-09-03 back to 5.540714 and did not touch 2026-09-04, because that date had kept a legacy 复权. Later days chained off 3.992501.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Scale splice | `repairFof99AdjScaleBreak` in `email-nav-query.ts` | After the email 复权 rebuild, an ordinary day whose 火富牛 复权 misses the previous 复权's unit return by 10% or more is rechained. Days that were chained off that bad value follow |

2026-09-04 复权 becomes **5.540714 × (2.0765 / 2.0549) = 5.5990**. 单位 and 累计 stay on the custodian print. 火富牛 rows stay in the database.

### What This Fix Does NOT Change

- A 火富牛 复权 that already matches the unit return
- An ex-dividend day. SND951 2025-12-22 and R0423B 2026-02-25 still use the dividend formula
- A 火富牛 复权 above a previous row that has no premium. That premium is the series' only 复权
- The 30% spike threshold, and the email-rebuild order

### Verified

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **SJA874 2026-09-04 复权 follows the unit return**, plus the three leave-alone cases above.

Refresh the product page after deploy so the detail cache is rewritten:

```bash
npx tsx scripts/ma/_refresh_cms_detail_cache.ts --code=SJA874 --name=青蚨万德3号
```

Then delete the stored anomaly flag for `SJA874` in `ops_nav_series_flags`. The flag is reused while the tip date is unchanged, so the ops list keeps the old −27.9% until that row is cleared.

---

## What Was Fixed (凡二量化中证500增强4号1期 — SQX646, 2022-01-07 复权 −7.9%, 2026-10-16)

### The Problem

凡二量化中证500增强4号1期 (SQX646) was flagged as a 尖刺 on **2022-01-07**: chart 复权 **1.179170 → 1.085919 → 1.166135**, **−7.9%**. The cause is **计算或修正导致**, 「Type6」接到「邮件净值」. Neither source has that step.

| | 单位净值 | 当日变动 |
|---|---:|---|
| 邮件净值, week of 2021-12-31 → 2022-01-07 | 1.118 → **1.083** | **−3.1%** |
| Type6, 2022-01-06 → 2022-01-07 → 2022-01-10 | 1.176 → **1.155** → 1.163 | **−1.8%**, then back |

The chart number is the email unit divided by the previous Type6 level: `1.083 / 1.176 − 1 = −7.9%`.

### Root Cause

The two series match through **2021-10-08**. On **2021-10-15** the custodian 资产净值公告 steps to **1.047** while Type6 stays on a smooth path at **1.113**. After that week the weekly returns match; the custodian file just sits about **5–7%** lower, and it stores 单位 = 累计 = 复权 at that lower level. Type6 ends **2024-07-25**. The custodian file continues and is the latest unit NAV.

Email wins the unit on a shared date. Because 单位 equals 累计 in the file, that 累计 is not usable, so the Type6 累计 stays on the row. `rechainDerivedFromPrev` then ran this branch whenever the previous row still had 单位 ≈ 累计:

```
if (!prevPostDiv) {
  cum = unit
  adj = unit
}
```

On **2022-01-07** the previous row is Type6 **1.176** with no dividend gap, and Type6's own 累计 that day (**1.155**) had fallen enough to miss `isLikelyDividendExDate`. The branch copied **1.083** into 累计 and 复权. `repairAdjBelowCumRows` then stamped the small premium seeded on **2021-10-15** (about **1.0027**), which is why the chart shows **1.085919** rather than **1.083**. Monday is Type6 again, so the point sticks out and comes back. The V-shape repair never sees it: that pass runs before this collapse, and the rebound is under **7%**.

The same hole is on other Fridays (**2021-12-24**, **2022-01-21**). **2022-01-07** is the one both legs clear the **5%** quiet-spike floor. Fridays where Type6 累计 stayed near the previous day were already classified as dividends, so their 复权 stayed on the Type6 scale.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| No-dividend rechain | `rechainDerivedFromPrev` in `email-nav-query.ts` | When the previous row has no dividend gap, keep a legacy 累计 that still continues the previous 累计 and set 复权 to `prevAdj × cum / prevCum` |

The legacy 累计 is kept only when all of these hold:

1. It is within **8%** of the previous 累计 (a normal step, not a second series).
2. It actually moved versus the previous 累计 (more than **0.01%**). A frozen 累计, where the unit changed and the 累计 did not, is still replaced by the unit.
3. The email unit is at least **3%** away from that 累计. A same-scale unit correction still overwrites 复权.

For **2022-01-07**: previous 累计 **1.176**, same-day Type6 累计 **1.155** (ratio **0.982**), email unit **1.083** (about **6.2%** off that 累计). 累计 stays **1.155**. 复权 becomes **1.179170 × 1.155 / 1.176 = 1.158113**. The Friday is a normal Type6 step, about **−1.8%**. Monday **2022-01-10** stays **1.166135**. The same Fridays that used to collapse (**2021-12-24**, **2022-01-21**) keep the Type6 累计 as well.

### What This Fix Does NOT Change

- An ex-dividend day. The dividend check still runs first (SBAH99, SBPC20, SND951, R0423B, SLV324)
- A post-dividend row. SQX078 unit-rate 复权 and the SBGS17 level break stay on that path
- A unit within **3%** of the same-day 累计. That correction still replaces 复权
- A frozen 累计. The stale-field repair still follows the corrected unit
- The **2021-10-15** level shift. That day still takes the dividend path, because Type6 累计 stayed near the previous day. This fix does not decide which scale is the true 复权 after Type6 ends

### Verified

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **SQX646 2022-01-07 复权 follows the Type6 step**, **a unit within 3% of the same-day 累计 still replaces 复权**, and **a frozen 累计 still yields to the corrected unit**.

Rebuilt detail cache for SQX646:

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---:|---:|---:|
| 2022-01-06 | 1.176 | 1.176 | 1.179170 |
| 2022-01-07 | 1.083 | **1.155** | **1.158113** |
| 2022-01-10 | 1.163 | 1.163 | 1.166135 |

`analyzeNavAnomaly` on that series, from the 2021-07-01 operation date, reports no jump and no spike. The old chart step was **1.179170 → 1.085919 → 1.166135**.

The local detail cache for SQX646 was rewritten with this merge, and the stored row in `ops_nav_series_flags` was deleted. The team-data list with 有异常 no longer returns SQX646. On another machine, rewrite the cache the same way:

```bash
npx tsx scripts/ma/_refresh_cms_detail_cache.ts --code=SQX646 --name=凡二量化中证500增强4号1期
```

Then delete the `SQX646` row in `ops_nav_series_flags` if that list still shows the old spike. The flag is reused while the tip date is unchanged.

---

## What Was Fixed (九木套利1号 — SAXN78 batch mail took 九木CTA净值, 2026-10-19)

### The Problem

团队数据 flagged **九木套利1号** (备案号 **SAXN78**) with a one-day spike on **2025-12-11**: chart level **1.0563 → 1.1101 → 1.0536** (**+5.1%**). The same shape repeated on **2025-12-18**, **2026-01-08**, **2026-05-28**, **2026-06-11**, and **2026-07-16**. The list only shows the first one.

SAXN78’s own email and the platform row do not have those prints. **2025-12-11** platform NAV is **1.0570**. **1.1101** is **九木CTA进取1号A类** (`BHW97A(A级)`).

### Root Cause

Both funds sit in one Citics workbook. Every stored row keeps the shared subject:

`【基金净值】SAXN78等_九木套利1号私募证券投资基金等_产品成立日-20260930`

`emailRowMatchesFund` treated any `【基金净值】` mail as a single product. A name found in that subject waived a different `product_code`. The subject contains both `SAXN78` and `九木套利1号`, so the CTA row was accepted. `BHW97A(A级)` is not a usable 备案号, so the code-mismatch check never saw it. The merge then wrote the CTA unit onto SAXN78 dates that had a platform row and no 火富牛 row, and inserted CTA-only dates where SAXN78 had no print. 火富牛 dates were left alone, so each bad print lasted one day.

**2025-11-27** was the same overwrite on the unit column only (**1.0203**). That fake gap then lifted **2025-11-28** 累计 from **1.0512** to **1.0818**.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Batch subject | `isCiticsBatchNavMail` in `email-nav-query.ts` | `【基金净值】CODE等_…` and `等N个产品` are a batch, not one fund |
| Row identity | `emailRowMatchesFund` | On a batch mail, only the row’s own `fund_name` counts. The shared subject does not. A sibling row is not a single-product Citics exception |

A real one-fund Citics mail is unchanged. **SAFFP4** still matches 睿松量化选股进取1号 when the dashboard 备案号 differs, because that subject is `【基金净值】SAFFP4_…` and the row’s own name matches.

### What This Fix Does NOT Change

- Single-product `【基金净值】` / `【净值公告】` name matching (SAFFP4, SAFF24)
- Dividend / 复权 rechain
- The CTA rows themselves. They stay on `BHW97A`

### Verified

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **SAXN78 batch mail keeps its own 九木套利1号 row** and **SAXN78 batch mail does not take 九木CTA进取1号A类 (BHW97A)**.

Rebuilt the detail cache and deleted the stale `ops_nav_series_flags` row:

```bash
npx tsx scripts/ma/_refresh_cms_detail_cache.ts --code=SAXN78 --name=九木套利1号
```

| Date | Before | After |
|---|---:|---:|
| 2025-11-27 | unit 1.0203 | **1.0509** |
| 2025-11-28 | 累计 1.0818 | **1.0512** |
| 2025-12-11 | 1.1101 | **1.0570** |
| 2025-12-18 | 1.0740 | **1.0510** |
| 2026-01-08, 2026-05-28, 2026-06-11, 2026-07-16 | CTA prints | removed (no SAXN78 print that day) |

`analyzeNavAnomaly` on the rebuilt series reports no jump and no spike. Deploy this matcher before the next detail-cache rebuild, or a worker still running the old match will write the CTA rows back.

---

## What Was Fixed (臻选之常A类 — TV890A, 2026-08-06 +313%)

### The Problem

团队数据 flagged 臻选之常A类 (备案号 **TV890A**) as a 跳变 on **2026-08-06**, chart 复权 **1.0116 → 4.1733**, ratio **4.125**. Moves of 100% or more print with no decimal, so the list showed **+313%**. The cause was **计算或修正导致**. The product page 单位净值 stayed near **1.01**.

The manual upload runs **2026-02-02** through **2026-08-04** (121 rows). On every day, 累计净值 equals 单位净值, and 复权 is empty. The last point is **2026-08-04** at **1.0116**.

The custodian 净值表 starts the next session, **2026-08-06**, under product code **STV890** and fund name 臻选之常A类. 单位净值 is **1.0121**. 累计 and 复权 are both **4.1733**. On every later email day the gap is exactly **3.1612**:

| Date | 单位净值 | 累计 / 复权 | Gap |
|---|---:|---:|---:|
| 2026-08-06 | 1.0121 | 4.1733 | 3.1612 |
| 2026-08-10 | 1.0114 | 4.1726 | 3.1612 |
| 2026-10-15 | 1.0159 | 4.1771 | 3.1612 |

单位净值 that day moved **1.0116 → 1.0121**, about **+0.05%**. The **4.17** column is 单位 plus a fixed pad. Six months of manual 累计, all equal to 单位, already show this fund has no **3.16** dividend gap.

The parent code **STV890** has no manual history. Email alone already dropped 累计 above **2×** 单位, so that chart stayed near **1.01**. Only the A-class row jumped.

### Root Cause

`appendEmailAfterSeriesTip` merges the raw email onto the manual series, which ends **2026-08-04**. `rebaseAdditiveEmailCumulative` never learns **3.1612**, because it needs a same-day overlap and there is none.

`mergeNavSeriesWithEmail` then dropped 累计 above **2×** only when the legacy list was empty. The unit-only manual series is not empty, so the pad was kept as 累计. `repairAdjBelowCumRows` scaled 复权 by the 累计 ratio:

`1.0116 × 4.1733 / 1.0116 = 4.1733`

`clearCorruptEmailCumulative` still leaves this column in place. Both columns move together by a few basis points, the ratio is about **4.1** rather than above **8**, and the 单位 range is about **0.006**, under the **0.05** frozen-column bar. Selection keeps it so a real high 累计 can still be rebased. The hole was treating a unit-only manual upload as confirmation of that scale.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Confirm a high 累计 | `legacyConfirmsHighCumulative` in `email-nav-query.ts` | True when any legacy row has 累计 − 单位 above the dividend gap (**0.03**) |
| Drop the pad | `dropUnconfirmedHighEmailCumulative`, called from `mergeNavSeriesWithEmail` after the rebase | If the legacy series does not confirm a gap, drop email 累计 above **2×** 单位, and clear 复权 when it is a copy of that 累计. A confirmed mid-series unit reset to **1.0000** is still kept (SLV324) |

An empty legacy list is the same rule as before. A unit-only manual history now follows it too.

### What This Fix Does NOT Change

- A legacy series that already has a dividend gap. An email 累计 above **2×** on the next date is still kept
- SQX078, where 火富牛 is already on the same scale above **2×**
- R0423B. The constant offset versus 火富牛 is still learned from same-day overlap and subtracted before this drop
- SLV324. A later 单位净值 of **1.0000** with 累计 unchanged is still a unit reset
- Selection of the quiet **4×** column. `clearCorruptEmailCumulative` still keeps 臻选之常’s raw 累计 so the merge can judge it

### Verified

```bash
npx tsx scripts/test-nav-rechain.mjs
```

Includes **臻选之常A类 keeps the manual unit scale into the email** and **a legacy dividend gap still keeps an email 累计 above 2×**.

Rebuilt `ops_private_fund_detail_nav_cache` for TV890A (166 points). The largest remaining day-to-day move is about **0.45%** on **2026-07-21**.

| Date | 单位净值 | 累计净值 | 复权净值 |
|---|---:|---:|---:|
| 2026-08-04 | 1.0116 | 1.0116 | 1.0116 |
| 2026-08-06 | 1.0121 | **1.0121** | **1.0121** |
| 2026-08-10 | 1.0114 | 1.0114 | 1.0114 |

`listTeamData` with the 有异常 filter and keyword 臻选之常 returns no row. The operations list also keeps a copy of that table: three days in the browser (`team_data_list_cache_v18`, platform `platform_data_list_cache_v6`) and five minutes on the server (`nav_gap_cause_v2` in the team-data and platform-data list routes). Those keys were bumped so a reload does not keep painting the old **+313%** row. On another machine, rebuild the detail cache after this merge is deployed:

```bash
npx tsx scripts/ma/_refresh_cms_detail_cache.ts --code=TV890A --name=臻选之常私募证券投资基金A类
```

---

## What Was Fixed (嘉合杉升量化CTA进取一号 — SAAL90, 2026-10-23)

### The Problem

平台数据 flagged **嘉合杉升量化CTA进取一号** (备案号 **SAAL90**) as **缺失 22%**. The chart hole was **2024-05-24 至 2025-02-07**, about **33** missing weekly points out of an expected **149.4**. The only feed is 火富牛, and the cause was **计算或修正导致**: those weeks were in 火富牛 and the chart had dropped them.

火富牛 is weekly from **2023-09-07** through **2026-10-09** (169 points). Through **2024-05-24** the kept unit is **1.1768**. From **2024-05-31** the unit, 累计, and 复权 are the same number and rise from **1.3246** to **3.8480** on **2025-01-27**. The largest week in that run is about **+31%** (**1.3246 → 1.7416**). Nothing doubles. **2024-04-03** had already printed **1.3292** and was kept. On **2025-02-07** the unit is rebased to **1.0000** while 累计 continues **3.8480 → 3.9286**.

### Root Cause

`sanitizeReturnIndexBurst` treats a run that climbs past **2×** the trailing typical and later falls back under **1.5×** as a 累计收益指数 stored in 单位净值 (SXK911 **1.62 → 12.19**, then unit back to **1.00**). It deleted the whole run. The April dip to **0.7607** pulled that typical down, so the return to **1.32** looked like a new scale, and the later rebase made the grind look like the corrupt pattern. A run that never comes back down was already kept unless some week doubled (SQU767). A run that later rebases did not have that test.

The one-day **2024-05-10** print of **1.7952**, between **1.0336** and **1.0377**, is a separate outlier. `sanitizeVShapeNavOutliers` still replaces it with the prior unit.

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Rebased grind | `runHasDoublingStep`, `sanitizeReturnIndexBurst` in `email-nav-query.ts` | When the unit later falls back, drop the run only if an adjacent step at least doubles. A weekly grind is kept, including the later 份额折算 |
| Saved 缺失 flag | `NAV_SERIES_FLAG_RULE` | `jump30_spike15_quiet5x8_gap10_v4`, so the next 净值断档 load recomputes flags |
| List response | platform-data and team-data list routes | Cache key `nav_gap_rebase_v6` |

### What This Fix Does NOT Change

- A burst that contains a **2×** week is still removed, and the leftover 累计 on the reset row is still cleared (SXK911, SBDF95 **1.02 → 4.66**)
- A grind that stays high is still kept (SQU767)
- The one-point V-shape check. **2024-05-10** stays at the prior unit **1.0336**
- The **2025-02-07** rebase itself. The chart still steps from **3.8480** to **1.0000**. That is a level change, not a missing date

### Verified

```bash
npx tsx --test lib/server/return-index-burst.test.ts
```

Rebuilt `ops_private_fund_detail_nav_cache` for SAAL90 (**172** dates, **2023-09-07** through **2026-10-09**). The interior-gap ratio is **0**.

| Date | 单位净值 |
|---|---:|
| 2024-05-24 | 1.1768 |
| 2024-05-31 | 1.3246 |
| 2025-01-27 | 3.8480 |
| 2025-02-07 | 1.0000 |
| 2026-10-09 | 1.4442 |

The first 净值断档 load after this rule change recomputes every saved flag. On another machine, rebuild this fund’s detail cache after the merge is deployed so the list is not still scoring the stripped series.

### The Follow-up Bug (收益曲线 −75% / +290%)

Keeping the grind made the parent’s 复权 real again (tip **5.673684**, 成立以来收益 **+467.37%**). A类 **AAL90A** still stores 复权 = 单位. Overlapping 单位净值 agrees, so `fillMissingNavFromShareClassDonor` pasted three A类 dates onto the parent:

| Date | A类 单位 = 累计 = 复权 | Parent 复权 on either side |
|---|---:|---|
| 2025-02-13 | 1.008 | 3.9286 → 3.9864 |
| 2026-08-26 | 1.3492 | 5.3488 → 5.2989 |
| 2026-09-16 | 1.4183 | 5.5142 → 5.5480 |

Each pasted date dropped the 收益曲线 by about **75%**. The next parent date jumped it back by about **290%**. 单位净值 on those days was already the right level. Only 累计 and 复权 were the A类 copies.

### The Follow-up Fix

`carryDividendGapOntoFilledRows`, called from `fillMissingNavFromShareClassDonor`, runs on dates that were not already on the target. When that row’s 累计 and 复权 both sit on 单位, and the previous target row has 累计 − 单位 above **0.03**, and the 单位 step is inside **30%**:

- 累计 = 单位 + (previous 累计 − previous 单位)
- 复权 = previous 复权 × (单位 / previous 单位)

**2026-08-26** becomes 累计 **4.2778**, 复权 **5.3005**, next to **2026-08-28** at **5.2989**. A unit step of **30%** or more is a different series and stays as published. The same rule is what already blocks a C类 donor (LQ415C onto SLQ415). A类 was the hole: unit overlap passed, so the collapsed 复权 was copied.

### Do This on the Next Similar 缺失

A missing-date fix is not done when the interior-gap ratio goes to **0**. Before rebuilding another fund the same way:

1. Keep a rebased grind only when no week doubles. A **2×** step is still a return index (SXK911, SBDF95).
2. Do not paste a share-class row onto a series that already has a dividend gap unless 累计 and 复权 are carried from the previous target row. Unit overlap is not enough. A类, B类, and C类 can all store 复权 = 单位.
3. Rebuild `ops_private_fund_detail_nav_cache` and read the 复权 steps, not only the gap ratio. SAAL90’s ratio was already **0** while three dates still moved 复权 by **−75%** and **+290%**. After this carry, the largest remaining 复权 step is the real **2024-06-07** week, about **+31%**.

```bash
npx tsx --test lib/server/share-class-nav-fill.test.ts
```

---

## What Was Fixed (鼎锋海川新三板山海关1号 — S29263, 2019-02-01 复权)

**Symptom:** 平台数据 flagged a 跳变 on **2019-02-01**, chart 复权 **1 → 0.713447** (−28.7%), cause 计算或修正导致.

**Root cause:** 火富牛 that week is 单位 **0.4346**, 累计 **0.6976**, 复权 **0.697714**, 涨跌幅 **−30.24%**. 复权 is the previous 复权 times that return (`1.000163 × 0.6976`). `repairAdjBelowCumRows` walked the next 复权/累计 premium backward from **2019-04-04** (`0.741060 / 0.724600 = 1.022716`) and wrote `0.697600 × 1.022716 = 0.713447` on 2019-02-01 only. The unit halved, so the continuation guard did not apply, even though 复权 already followed 累计.

**Fix:** `adjContinuesAtCumReturn` skips both premium fills when stored 复权 is already `prevAdj × cum / prevCum` within **0.002**. A collapsed 复权 that missed that return is still filled from the prior or later premium.

The vendor week itself is still a 跳变 (复权 **0.697714 / 1.000163**, about **−30.2%**), now labeled 源数据异常. Do not raise the 1.3 jump threshold to hide it.

The platform list keeps a browser copy (`platform_data_list_cache_v7`) and a five-minute server copy (`nav_gap_rebase_v7`). Those keys were bumped so a reload does not keep painting **0.713447**. Rebuild this fund’s detail cache after the merge is deployed:

```bash
npx tsx scripts/ma/_refresh_cms_detail_cache.ts --code=S29263 --name=鼎锋海川新三板山海关1号基金
```
﻿
---

## What Was Fixed (平台数据 中间缺失超1/10 + 计算或修正导致 — 8 products, 2026-10-23)

### The Problem

平台数据 with filters `nav_gap=interior_2w&nav_gap_cause=rules` listed **8** products. Raw feeds had dates inside the chart holes (`nav_gap_cause=rules`), but the list still scored them as 中间缺失超1/10.

| Code | Product | Hole / unused feed |
|---|---|---|
| BCA56A | 宏锡量化期权1号A类 | 2026-05-22→09-04；邮件净值表 on parent **SBCA56** |
| AGF75B | 草本慧诚一号B类 | 2026-05-22→09-07；parent **SAGF75** email |
| AZK00C | 汉鸿青云2号C类 | 2026-05-27→09-04；parent **SAZK00** email |
| AHF86C | 磐岩金选中证1000指数增强1号C类 | 2026-05-22→09-04；parent email / Type6 |
| BJV88A | 君信专享3号A类 | 2026-05-22→09-04；stale own cache (29 pts) vs parent **SBJV88** |
| VM590A | 金和启明心宏观对冲6号A类 | 2024-08-30→2025-02-24；Type6 on parent **SVM590** |
| SGM870 | 众量资产添运9号 | 2026-08-13→09-04；邮件净值表 Aug 21/28 dropped |
| SBDU00 | 桫罗稳鸿 | March 2026 holes from stale alias cache **C2026** |

### Root Causes (grouped)

1. **Share-class gap scoring missed parent email / Type6** — `loadShareClassFamilyUnitPoints` only read 火富牛 + 分组净值. Diagnosis used `parentFilingCodes` so parent 邮件净值表 / Type6 looked "未采用". Fallback dates also omitted parents.
2. **Worst-cache preference among aliases** — `chartDatesForGapRow` preferred the *most* gapped alias cache. `SBDU00` aliases include **C2026**; the stale C2026 series (March holes) beat the daily SBDU00 cache. `loadProductIdsWithInteriorNavGap` used `.some(gapped)` over every alias match.
3. **SGM870 attachment 累计-as-unit** — `【基金净值】` rows on 2026-08-21 / 08-28 stored `nav == cumulative_nav` at the 累计 scale (~1.41). The 15% jump skip dropped them before `applyEmailUnitNavCorrection` could infer unit from the prior unit/cum ratio.

### The Correct Fixes Applied

| Area | File / function | What changed |
|---|---|---|
| Family gap dates | `loadShareClassFamilyUnitPoints` | Also load Type6 + `ops_email_nav_records` (rank after 火富牛 / 分组) |
| Preferred cache | `preferredGapChartDates` | Prefer primary 备案号, then ungapped / lower ratio / longer series — not the worst hole |
| Gap id filter | `loadProductIdsWithInteriorNavGap` | Score the preferred chart only; fallback codes use `anomalyRawCodes` (parents) |
| Diagnosis fallback | `attachNavGapDiagnosisInner` / `chartDatesForGapRow` | Load fallback dates for parent filings too |
| Collapsed-cum rescue | `selectEmailNavSeriesRows` | When a >15% jump would drop a `nav≈cum` attachment row, infer unit from the learned ratio and keep the date if the inferred unit is continuous (SGM870). Skip custody 估值表 / virtual / parent-code rows. Do not let an A/B/C sibling day set `prevNav` for the parent (SBHK26) |
| Flags / list cache | `NAV_SERIES_FLAG_RULE` v5, `FLAG_MEMORY_REV` 6, `nav_gap_rebase_v8`, `platform_data_list_cache_v8` | Force recompute and drop stale browser/server list copies |

### What This Fix Does NOT Change

- SAAL90 rebased grind (`sanitizeReturnIndexBurst`) and `carryDividendGapOntoFilledRows` for A类 paste
- SLQ415 / C类 donor block (`mayUseShareClassNavDonor`)
- S29263 `adjContinuesAtCumReturn` / TV890A `dropUnconfirmedHighEmailCumulative` / GT288A / SQX646 paths
- `syncExDivAdjustedNav` / `rechainDerivedFromPrev` / `propagateMissingAdjRows` formulas
- Product-page merge already filled most share-class holes via `shareClassParentLookupCodes`; this aligns **list gap scoring** with that chart

### Verified

```bash
npx tsx --test lib/server/return-index-burst.test.ts
npx tsx --test lib/server/share-class-nav-fill.test.ts
npx tsx scripts/test-nav-anomaly.mjs
npx tsx scripts/test-nav-gap-cause.mjs
```

Rebuilt `ops_private_fund_detail_nav_cache` for all 8 codes. Interior-gap ratio ≤10% (AZK00C ~4.8%, VM590A ~0.7%, others 0). Deleted stale `C2026` / name-only 桫罗稳鸿 caches. Cleared `ops_nav_series_flags` for the 8 so v5 recomputes.

SAAL90 tip still carries dividend gap on 2026-08-26 (累计 ~4.28, 复权 ~5.30). SLQ415 series length unchanged with no C→parent fill.

`test-nav-rechain.mjs` still hits a pre-existing WIP assert later in the file (`BFM35A skips parent valuation on 0630` also fails on git HEAD selection); S29263 / SAAL90 / SGM870 paths above are checked separately.

---

## What Was Fixed (计算或修正导致 cohort — share-class carry + adj guards, 2026-10-23)

### The Problem

平台数据 with 异常成因 = **计算或修正导致** listed about **28** products. Notes often said 前一点在[Source]，现突点由计算或修正生成. Many were not bad vendor prints: the merge/finalize path invented a one-day 复权 spike or dropped a dividend gap onto 单位=累计=复权.

### Root-cause groups

1. **Share-class multi-day / tail collapse** — `carryDividendGapOntoFilledRows` only fixed the first filled day after an original row (it read `sorted[i-1]`, not the already-carried output). Later filled days kept 复权=单位. The B类 unit-only tail after a parent history had the same cliff (finalize already ran before the fill).
   - Covers: **SLC571** (2025-06-23..26), **LC571B** (after parent history)

2. **Unit-only tail after a rebase / gap-bearing predecessor** — `repairAdjCollapsedToUnitRows` only fixed 复权≈单位 while 累计 still had a gap. Full 单位=累计=复权 after a gap-bearing row stayed collapsed. `rechainDerivedFromPrev` could also emit adj slightly below cum.
   - Covers: **SVL369** (2023-07-17 after unit rebase)

3. **Post-ex-div unit recovery treated as stale** — after an ex-div, 单位 recovers to 累计 while 累计/复权 stay flat. `refreshStaleDerivedFields` rechained and reopened the dividend gap for one day.
   - Covers: **SEM163** (2019-01-14)

4. **Premium paint over intentional adj < cum** — some feeds keep 复权 on the 单位 return while 累计 sits above on a dividend gap. `repairAdjBelowCumRows` / column-swap treated that as broken and painted a later adj/cum premium (or swapped columns).
   - Covers: **S39917**, **SD9197**

5. **Small unit wiggle / restatement false stale** — sub-2% 单位 noise with flat derived fields, or a joint 复权+累计 restatement, was rechained into a one-day spike.
   - Covers: **SJE164** (2020-07-21), **SGK119** (now labels as 源数据异常)

6. **Unit halving that already closed the gap** — `sourceAlreadyClosedDividendGap` only short-circuited rebound (≥1.5×), not rebase/halving (≤0.5×).
   - Helps: **SCB622** (2020-04-10 path); a residual jump on 2020-04-14 may remain

### The Correct Fix Applied

| Area | File / function | What changed |
|---|---|---|
| Multi-day carry | `carryDividendGapOntoFilledRows` in `share-class-nav-fill.ts` | Walk `out[i-1]`; also carry onto later collapsed own rows after a gap-bearing prefix |
| Full collapse | `repairAdjCollapsedToUnitRows` in `email-nav-query.ts` | Carry 累计 gap + 复权 when 单位≈累计≈复权 after a gap-bearing prev; skip when unit recovered to prior 累计 (SEM163) |
| Rechain floor | `rechainDerivedFromPrev` | Floor emitted 复权 at 累计 |
| Stale refresh | `refreshStaleDerivedFields` | Skip unit-recovery, sub-2% wiggles, and adj+cum restatements |
| Unit-return guard | `adjContinuesAtUnitReturn` + `repairAdjBelowCumRows` / `repairSwappedCumAdjRows` | Do not premium-fill or column-swap when 复权 already follows 单位 (abs or 0.2% rel) |
| Moved-adj skip | premium loops in `repairAdjBelowCumRows` | If stored 复权 already stepped vs prev, do not paint |
| Halving close | large-jump branch in `rechainDerivedFromPrev` | `sourceAlreadyClosedDividendGap` for both ≤0.5 and ≥1.5 |

### What This Fix Does NOT Change

- Every **What Was Fixed** case above this section (SBAH99, SBPC20, S29263, SAAL90, TV890A, SQX646, …)
- Invariant `adj >= cum >= unit` on rechained rows
- Existing dividend / rechain paths for real ex-div days
- Vendor jumps that already sit in one feed (now correctly labeled 源数据异常): **SN3648**, **SGH173**, **SSH449**, **SVC066**, **SNN006**, **SQD690**, **SLC571** 2026-01-30, **SGK119** 2021-03-19, **SXV381** 2025-04-07

### Follow-up (same cohort, 2026-11-02)

The six rows still labeled 计算或修正导致 after the guards above were the same mechanisms, on a later date:

| Code | What the chart was doing | Fix |
|---|---|---|
| **SEM163** | 2019-06-24 unit came back to 累计 within about 1%, and the collapse carry reopened the old gap | Recovery tolerance in `repairAdjCollapsedToUnitRows` is 2% |
| **SCY439** | 2024-06-26 单位, 累计, and 复权 all moved together; the 7% unit V-shape flattened 单位 and rebuilt 复权 from the previous 累计 | Skip that flatten when 累计 or 复权 confirms the move |
| **SCB622** | 2020-04-13 复权 was lifted to 累计, then 2020-04-14 stayed on the continuous raw 复权 | `rawAdjContinuesForward` does not lift a day whose next stored 复权 already continues it |
| **SVL369** | 2023-08-14 negative 复权 was replaced, and the collapsed 累计 was left on 单位, so the next day lost the gap | `clampSanityNavRows` writes the carried 累计 when it restores that 复权 |
| **SLN974** | Type6 复权 near the running series was swapped with 累计, or an 8% 复权 wiggle was replaced by unit + the old gap. 火富牛's higher 复权 won on days Type6 still continued | Skip a swap when the stored 复权 is the column that continues. Prefer the feed within 10% of the previous 复权. Do not rebuild a 复权 wiggle when 累计 already has the dividend gap |
| **SVP162** | 2026-02-06 is the A-class email 单位, scaled onto the parent 复权. The return is in that email | Cause diagnosis also reads A/B share-class feeds. C类 is still excluded |

After this, those six are either clean or a vendor print (源数据异常). SQX078 still swaps, SQX646 2022-01-07 stays on the Type6 step, S29263 stays 0.697714, SBPC20 / SAVM35 / SBGS17 paths are unchanged.

Detail caches and `ops_nav_series_flags` for the original 28 codes were rebuilt. List caches are `platform_data_list_cache_v9` and `nav_gap_rebase_v9`. Do not bump `NAV_SERIES_FLAG_RULE` for this; `FLAG_MEMORY_REV` is 7 so a running server rereads the saved flags.

### Verified

```bash
npx tsx --test lib/server/share-class-nav-fill.test.ts
npx tsx scripts/test-nav-anomaly.mjs
npx tsx scripts/ma/_test_new_rules.mjs
```

`scripts/test-nav-rechain.mjs` still stops early on a pre-existing SSG947 `selectEmailNavSeriesRows` assertion (06-23 row filtered); that failure is unrelated to this cohort.

---

## What Was Fixed (棕榈滩泰来A类 — AVF39A, 2026-10-26 分红后 累计/单位 刚过 2)

### The Problem

The 资产净值公告 for **棕榈滩泰来A类 (AVF39A)** around **2026-10-26** is a real dividend. 单位净值 fell from **1.2770** on 2026-10-23 to **0.9774**, and 累计单位净值 stayed on the same series, **1.9808 → 1.9582**. The parent **SAVF39** kept that 累计 and moved 复权 by about **−1%**.

The A-class rule treated the new ratio `1.9582 / 0.9774 = 2.003` as a bad 累计 and cleared it. The same clear hit the following days while the widened gap stayed just above 2× (through about 2026-10-30). With the email 累计 gone, the merge pasted the old gap onto the new unit (`0.9774 + 0.7038 = 1.6812`) and grew 复权 at the unit return (`2.3350 × 0.9774 / 1.2770 = 1.7872`). That is the **−23.5%** step on 2026-10-26.

The jump matches the email 单位 column, so the list labeled it **源数据异常**. The mailbox print is the right 累计. The step was produced by the 2× clear, then by the constant-gap 复权 rule treating that rebuilt 累计 as a normal day.

### The Correct Fix Applied

`dividendGapCumulativeIndexes` keeps a 累计 above 2× only when an earlier row is still at a normal ratio with a dividend gap, and from there each later 累计 either is an ex-dividend day (`isLikelyDividendExDate`) or holds that gap within **0.01**.

| Area | Function | What changed |
|---|---|---|
| One or two high cells | `clearCorruptEmailCumulative` | A dividend continuation is not a stray cell (SBFM35 cum=3 is still cleared) |
| Unconfirmed high 累计 | `dropUnconfirmedHighEmailCumulative` | Same continuation is kept when 火富牛 has not already confirmed a gap |

### What This Fix Does NOT Change

- A series that is above 2× from the first row (R0423B offset, the list sparkline, TV890A)
- A frozen 累计 column (文艺复兴26号) and a one-off cell that leaves the prior gap (SBFM35)
- SQX078, where 火富牛 already confirms the scale and 复权 still grows at the unit return on ordinary days
- The 30% jump threshold. After this fix AVF39A has no 23% step, so the **源数据异常** label is not a vendor print to keep

### Verified

```bash
npx tsx --test lib/server/email-nav-dividend-ratio.test.ts
```

On 2026-10-26 the A-class 累计 stays **1.9582** and 复权 stays within 5% of the previous 复权. Rebuild this fund’s detail cache after the merge is deployed, and delete the saved `ops_nav_series_flags` row for **AVF39A**, so the list does not keep painting the old **−23%** jump. The parent **SAVF39** series is unchanged.

---

## What Was Fixed (宏锡量化CTA7号 — SN3221, history file copied 累计 into 单位)

### The Problem

The return chart had four one-day needles (2020-09-04, 2020-10-09, 2021-05-14, 2021-06-04). 成立以来最大回撤 **−41.14%** was the drop from the fake 2021-05-14 peak back to the real September level.

The daily platform row on 2020-09-04 is unit **1.2076**, cum **1.6813**, adj **1.8068**. The weekly 【历史净值】 email stores **1.6813** in 单位, 累计, and 复权. A down week of more than 1% misses `emailNavLooksLikeCumulativeNotUnit` (band starts at 0.99× the previous 累计). The merge then treated 1.6813 as a new unit and rechained 复权 to **2.5156**. Monday's real row reversed it. The same copy-and-rechain produced the other three needles. `sanitizeVShapeNavOutliers` kept them because 单位, 累计, and 复权 all moved together.

### The Correct Fix Applied

`emailCopiesPlatformCumulative` in `mergeNavSeriesWithEmail` leaves the platform row in place when an untrusted email has no distinct 累计 and that number is already this date's platform 累计, while the platform unit still carries the dividend gap. A trusted file upload is unchanged. A real email with a different 单位 and 累计 still overlays.

### Verified

```bash
npx tsx --test lib/server/email-nav-cumulative-copy.test.ts
```

After the merge, those four dates keep the platform 复权 (about 1.81, 1.80, 2.33, 2.17). Refresh this fund's detail cache so the chart does not keep the old series.

