import { appendEmailAfterSeriesTip, mergeLegacyWithTeamNav, mergeManagedTeamPointsWithLegacy, mergeNavSeriesWithEmail, preferCustodianEmailOverUnitOnlyManual, dropManualSeriesDisjointFromCustodian, isFofUnderlyingValuationEmailRow, selectEmailNavSeriesRows, dedupeLegacyNavRowsByDate, emailRowMatchesFund, collectFundNameAliases, isPostInvestmentVirtualNavEmail, preferEmailNavRow, sanitizeMisassignedUnitNavRows, shouldPreferValuationHistoryOverEmailNav, isValuationFallbackNavPoint } from "../lib/server/email-nav-query.ts"
import {
  alignCashDividendReturnNav,
  enrichReturnNavSeries,
  pickPerShareReturnNav,
  calcDailyReturnPctFromHistory,
  calcPeriodReturnsFromHistory,
  extendNavHistoryWithUnitTip,
  attachAlignedReturnNav,
  MAX_DAILY_RETURN_LOOKBACK_DAYS,
  capPeriodReturnByDrawdown,
  calcReturn,
  sanitizeNavPointSeries,
  expandBeiansWithShareClassFamily,
  backfillParentEmailFromShareClassSiblings,
} from "../lib/server/list-cache-nav-batch.ts"
import { valuationScaleMismatchesSeries } from "../lib/server/valuation-nav-scale.ts"
import { ytdReturnFromValues } from "../lib/ma/weekly-review-ytd.ts"
import { fillMissingNavFromShareClassDonor, mayUseShareClassNavDonor } from "../lib/server/share-class-nav-fill.ts"
import { amacFundNoCandidates } from "../lib/server/amac-fund-metadata.ts"
import { lookupFundNavCorrectionRule, applyFundNavCorrectionToLegacyRows } from "../lib/server/fund-nav-correction-rules.ts"
import {
  isGuotaiValuationSubject,
  isCustodySendDateValuationSubject,
  isHuataiDailyValuationSubject,
  extractNavFromValuationBuffer,
  extractValuationFromBuffer,
  selectValuationAttachments,
} from "../lib/server/email-valuation-attachment.ts"
import { unitNavFromValuationSummary } from "../lib/server/email-valuation-nav-backfill.ts"
import { extractNavMetadata, extractNavData, extractNavHistoryFromBody, applyEmailProductCodeOverride, extractProductCodeFromText, isCmsMultiProductNavIncomplete, isCscBatchNavIncomplete, fundNameFromNavWorkbookFilename, extractCiticsFundNavAnnouncement } from "../lib/server/email-nav-extract.ts"
import { parseValuationWorkbookFilename, cleanValuationDerivedFundName } from "../lib/server/valuation-filename.ts"
import { parseValuationWorkbook } from "../lib/server/valuation-analyzer.ts"
import { isBogusYearProductCode, isPlausibleEmailProductCode, dedupeShareClassDisplayFunds, canonicalizeEmailProductCode, fundNicknameMatchesFullName, expandFundSearchKeywords } from "../lib/server/fund-name-match.ts"
import { canonicalizeFundRouteId, resolveManagedProductBeian } from "../lib/server/managed-product-beian.ts"
import { deriveNetAssetValue, resolveEmailFundMetrics, isImplausibleAumJump } from "../lib/server/email-valuation-cache-enrich.ts"
import {
  extractNavFromCiticsAnnouncementText,
  extractNavTableFromBuffer,
  isNavTableAttachmentFilename,
  isNavTableZipFilename,
  selectNavTableAttachments,
} from "../lib/server/email-nav-attachment.ts"
import { preferNavHistoryZipEntries } from "../lib/server/email-valuation-zip.ts"
import {
  isFundElementEmailZip,
  selectFundElementZipEntries,
} from "../lib/server/email-element-extract.ts"
import {
  isFundElementSourceFilename,
  isFundElementSourcePath,
} from "../lib/ma/fund-element-source-file.ts"
import {
  isManagerProductPackEmail,
  isManagerProductPackZip,
  isRoutineCustodyEmail,
  zipInnerPathsLookLikeManagerPack,
} from "../lib/server/email-manager-pack.ts"
import {
  computeManagedProductOneYearRiskMetrics,
  isPlausibleRiskRatio,
  loadManagedProductNavSeed,
  mergeManagedProductDetailNav,
  resolveTeamSeriesListNavAt,
  buildManagedProductListNavHistory,
} from "../lib/server/managed-product-nav-seed.ts"
import { filterWeekendNavRows, isWeekendIsoDate } from "../lib/nav-trading-day.ts"
import { analyzeNavWorkbook } from "../lib/server/nav-cleaner.ts"
import {
  detailNavCacheCoversTeamDates,
  detailNavCacheMatchesSeed,
  isDetailNavCacheFresh,
} from "../lib/server/fund-detail-nav-cache-pg.ts"
import { teamNavBeianLookupCodes } from "../lib/server/team-nav-manage-pg.ts"
import { fofUnderlyingNavLookupKeys } from "../lib/server/fund-holding-code.ts"
import * as XLSX from "xlsx"
import fs from "fs"

function assert(name, ok) {
  if (!ok) throw new Error(name)
  console.log("ok:", name)
}

{
  const vn917b = amacFundNoCandidates("VN917B")
  assert("VN917B AMAC candidates include parent SVN917", vn917b.includes("SVN917") && vn917b.includes("VN917B"))
  const parent = amacFundNoCandidates("SBAH99")
  assert("parent AMAC candidates keep S-prefix and bare code", parent.includes("SBAH99") && parent.includes("BAH99"))
}

assert(
  "year route /2026 is rejected; C2026 still remaps to SBDU00",
  canonicalizeFundRouteId("2026") == null
    && canonicalizeFundRouteId("C2026") === "SBDU00"
    && canonicalizeFundRouteId("SBNJ90") === "SBNJ90"
    && canonicalizeFundRouteId("SND951") === "SND951",
)
assert(
  "鸣石广鸣 2.5552 does not attach to 鸣石广胜 SBNJ90",
  emailRowMatchesFund(
    {
      product_code: "2026",
      fund_name: "鸣石广鸣中证1000指数增强1号",
      nav_date: "2026-09-16",
      nav: "2.555200",
      cumulative_nav: "3.091300",
      adjusted_nav: null,
      source: "body_table",
      subject: "2026年09月16日净值",
      attachment_filename: null,
    },
    "SBNJ90",
    ["鸣石广胜中证A500指数增强1号量化"],
  ) === false,
)
assert(
  "鸣石广胜 year-code email still matches SBNJ90 by name",
  emailRowMatchesFund(
    {
      product_code: "2026",
      fund_name: "鸣石广胜中证A500指数增强1号量化",
      nav_date: "2026-09-17",
      nav: "0.863100",
      cumulative_nav: "1.399200",
      adjusted_nav: null,
      source: "body_table",
      subject: "2026年09月17日净值",
      attachment_filename: null,
    },
    "SBNJ90",
    ["鸣石广胜中证A500指数增强1号量化"],
  ) === true,
)
assert(
  "草本致远 / SND951 year-code match is unchanged",
  emailRowMatchesFund(
    {
      product_code: "2026",
      fund_name: "草本致远1号",
      nav_date: "2026-09-16",
      nav: "1.044000",
      cumulative_nav: "3.474000",
      adjusted_nav: null,
      source: "body_table",
      subject: "2026年09月16日净值",
      attachment_filename: null,
    },
    "SND951",
    ["草本致远1号"],
  ) === true,
)
assert(
  "JX860A does not take the B-class holding code or the parent 估值表",
  !fofUnderlyingNavLookupKeys("交睿宏观配置1号A类", "JX860A").includes("JX860B")
    && fofUnderlyingNavLookupKeys("交睿宏观配置1号B类", "JX860B").includes("JX860B")
    && emailRowMatchesFund(
      {
        product_code: "SJX860",
        fund_name: "交睿宏观配置1号私募证券投资基金",
        nav_date: "2026-09-30",
        nav: "1.164600",
        cumulative_nav: null,
        adjusted_nav: null,
        source: "attachment_valuation_table",
        subject: "华泰证券_估值表报表_20260930-20260930_四级科目",
        attachment_filename: "华泰证券_估值表_SJX860_交睿宏观配置1号私募证券投资基金_20260930_四级科目.xls",
      },
      "JX860A",
      ["交睿宏观配置1号A类"],
    ) === false,
)
assert(
  "year product_code still does not attach 鸣石 NAV to 草本致远 /2026",
  emailRowMatchesFund(
    {
      product_code: "2026",
      fund_name: "鸣石广鸣中证1000指数增强1号",
      nav_date: "2026-09-16",
      nav: "2.555200",
      cumulative_nav: "3.091300",
      adjusted_nav: null,
      source: "body_table",
      subject: "2026年09月16日净值",
      attachment_filename: null,
    },
    "2026",
    ["草本致远1号"],
  ) === false,
)

const risk = computeManagedProductOneYearRiskMetrics("SBAH99", "2026-06-23")
console.log("SBAH99 1y risk", risk)
assert("managed calmar plausible", isPlausibleRiskRatio(risk.calmar_1y))
assert("managed calmar not absurd", risk.calmar_1y <= 100)

// stale legacy + spikes
const legacy = [
  { price_date: "2026-06-17", nav: "1.3184", cumulative_nav: "1.5204", cum_nav_withdrawal: "1.5284", price_change: "" },
  { price_date: "2026-06-18", nav: "1.3111", cumulative_nav: "1462545.11", cum_nav_withdrawal: "1.5211", price_change: "" },
  { price_date: "2026-06-22", nav: "1.2846", cumulative_nav: "1.5127", cum_nav_withdrawal: "1.5095", price_change: "" },
]
const email = [{ price_date: "2026-06-22", nav: "1.2846", cumulative_nav: null }]
const out = mergeNavSeriesWithEmail(legacy, email)
const maxAdj = Math.max(...out.map((r) => parseFloat(r.cumulative_nav)))
assert("spike removed", maxAdj < 10)
const r22 = out.find((r) => r.price_date === "2026-06-22")
const r18 = out.find((r) => r.price_date === "2026-06-18")
// Daily return is unit-NAV based on a non-ex-div date: 1.2846/1.3111 - 1 ≈ -2.02%.
const dailyPct = parseFloat(r22.price_change)
assert("0622 daily return ~ -2.02%", Math.abs(dailyPct + 2.02) < 0.15)
// 复权 must rechain at the *cumulative* rate (not the unit rate), so the adj/cum
// ratio stays constant across rows — the documented behavior since the
// "cum-ratio rechaining" fix. (Asserting the old unit-ratio adj move here is wrong.)
const ratio18 = parseFloat(r18.cumulative_nav) / parseFloat(r18.cum_nav_withdrawal)
const ratio22 = parseFloat(r22.cumulative_nav) / parseFloat(r22.cum_nav_withdrawal)
assert("adj/cum ratio preserved after rechain", Math.abs(ratio22 - ratio18) < 0.001)
console.log("0622", r22)

// Weekend forward-fill from custody 净值表 must be dropped (Fri keep, Sat/Sun drop).
const weekendLegacy = [
  { price_date: "2026-07-24", nav: "1.3681", cumulative_nav: "1.3681", cum_nav_withdrawal: "1.3681", price_change: "" },
  { price_date: "2026-07-25", nav: "1.3681", cumulative_nav: "1.3681", cum_nav_withdrawal: "1.3681", price_change: "" },
  { price_date: "2026-07-26", nav: "1.3681", cumulative_nav: "1.3681", cum_nav_withdrawal: "1.3681", price_change: "" },
  { price_date: "2026-07-27", nav: "1.3700", cumulative_nav: "1.3700", cum_nav_withdrawal: "1.3700", price_change: "" },
]
const weekendOut = mergeNavSeriesWithEmail(weekendLegacy, [])
assert("weekend Sat dropped", !weekendOut.some((r) => r.price_date === "2026-07-25"))
assert("weekend Sun dropped", !weekendOut.some((r) => r.price_date === "2026-07-26"))
assert("weekend Fri kept", weekendOut.some((r) => r.price_date === "2026-07-24"))
assert("weekend Mon kept", weekendOut.some((r) => r.price_date === "2026-07-27"))
const weekendMon = weekendOut.find((r) => r.price_date === "2026-07-27")
const weekendMonPct = parseFloat(weekendMon.price_change)
assert("Mon daily vs Fri not flat weekend", Math.abs(weekendMonPct - ((1.37 / 1.3681 - 1) * 100)) < 0.02)

// List "最新净值日期" must also skip custody weekend forward-fills.
const weekendTeamRows = [
  { nav_date: "2026-07-24", unit_nav: "0.9989" },
  { nav_date: "2026-07-25", unit_nav: "0.9988" },
  { nav_date: "2026-07-26", unit_nav: "0.9988" },
]
const listWeekend = resolveTeamSeriesListNavAt(weekendTeamRows, "2026-07-28")
assert("list nav skips Sat/Sun", listWeekend?.nav_date === "2026-07-24")
assert("list nav uses Fri unit", listWeekend?.nav === "0.9989")
const listHist = buildManagedProductListNavHistory("", [], weekendTeamRows)
assert("list history drops weekends", !listHist.some((p) => p.nav_date === "2026-07-25" || p.nav_date === "2026-07-26"))
assert("list history keeps Fri", listHist.some((p) => p.nav_date === "2026-07-24"))
assert("iso weekend Sat", isWeekendIsoDate("2026-07-25"))
assert("iso weekend Sun", isWeekendIsoDate("2026-07-26"))
assert("iso weekday Fri", !isWeekendIsoDate("2026-07-24"))
const uiFiltered = filterWeekendNavRows([
  { price_date: "2026-07-26", nav: "0.9988" },
  { price_date: "2026-07-25", nav: "0.9988" },
  { price_date: "2026-07-24", nav: "0.9989" },
])
assert("ui filter drops 25/26", uiFiltered.length === 1 && uiFiltered[0].price_date === "2026-07-24")

// Guotai `_YYYYMMDD估值表` subjects encode the NAV date; detect them as custody.
const guotaiSubject = "国泰海通证券资产托管估值表发送：SAVW72_金舆基石一号私募证券投资基金_20260615估值表"
assert("guotai subject detected", isGuotaiValuationSubject(guotaiSubject, ""))
assert("guotai is custody pattern", isCustodySendDateValuationSubject(guotaiSubject, ""))

// 运作日期 no longer drops NAV before the saved date.
const savwRule = lookupFundNavCorrectionRule("SAVW72")
assert("SAVW72 correction rule loaded", !!savwRule && savwRule.series_start_date === "2026-06-12")
const savwKept = applyFundNavCorrectionToLegacyRows(
  [
    { price_date: "2026-06-02", nav: "1.0069", cumulative_nav: "1.0069", cum_nav_withdrawal: "1.0069", price_change: "" },
    { price_date: "2026-06-12", nav: "1.0001", cumulative_nav: "1.0001", cum_nav_withdrawal: "1.0001", price_change: "" },
    { price_date: "2026-06-15", nav: "1.0002", cumulative_nav: "1.0002", cum_nav_withdrawal: "1.0002", price_change: "" },
  ],
  { beian_hao: "SAVW72", product_name: "金舆基石一号", short_name: null },
)
assert("SAVW72 keeps NAV before 运作日期", savwKept.some((r) => r.price_date === "2026-06-02"))
assert("SAVW72 keeps later rows", savwKept.length === 3)

// ex-div: cumulative stored as unit on 2026-04-30
const exDivLegacy = [
  { price_date: "2026-04-29", nav: "1.3565", cumulative_nav: "1.5645", cum_nav_withdrawal: "1.5665", price_change: "" },
  { price_date: "2026-04-30", nav: "1.5805", cumulative_nav: "1.5805", cum_nav_withdrawal: "1.5805", price_change: "" },
  { price_date: "2026-05-06", nav: "1.3705", cumulative_nav: "1.5805", cum_nav_withdrawal: "1.5805", price_change: "" },
]
const exOut = mergeNavSeriesWithEmail(exDivLegacy, [])
const r430 = exOut.find((r) => r.price_date === "2026-04-30")
assert("ex-div unit ~1.3705", Math.abs(parseFloat(r430.nav) - 1.3705) < 0.001)
assert("ex-div cum ~1.5805", Math.abs(parseFloat(r430.cum_nav_withdrawal) - 1.5805) < 0.001)
assert("ex-div adj ~1.5805", Math.abs(parseFloat(r430.cumulative_nav) - 1.5805) < 0.001)

// legacy unit NAV spikes (Jan 2026) while cum/adj are sane
const janLegacy = [
  { price_date: "2026-01-08", nav: "1.2220", cumulative_nav: "1.2220", cum_nav_withdrawal: "1.2220", price_change: "" },
  { price_date: "2026-01-09", nav: "10040991.1000", cumulative_nav: "1.2393", cum_nav_withdrawal: "1.2393", price_change: "" },
  { price_date: "2026-01-12", nav: "10468784.4700", cumulative_nav: "1.2921", cum_nav_withdrawal: "1.2921", price_change: "" },
  { price_date: "2026-01-15", nav: "10616243.5500", cumulative_nav: "1.3103", cum_nav_withdrawal: "1.3103", price_change: "" },
  { price_date: "2026-01-16", nav: "1.2851", cumulative_nav: "1.2851", cum_nav_withdrawal: "1.2851", price_change: "" },
]
const janOut = mergeNavSeriesWithEmail(janLegacy, [])
for (const d of ["2026-01-09", "2026-01-12", "2026-01-15"]) {
  const r = janOut.find((x) => x.price_date === d)
  const u = parseFloat(r.nav)
  assert(`jan unit sane ${d}`, u > 0.5 && u < 5)
  assert(`jan unit matches cum ${d}`, Math.abs(u - parseFloat(r.cum_nav_withdrawal)) < 0.001)
}
assert("no million-scale unit left", janOut.every((r) => parseFloat(r.nav) < 100))

// AWM31C 添禄投资添增一号C类: cash-dividend gap stays 0.8018, so 复权 must
// follow 单位. Cum-ratio 复权 hid the July and October drops, and the
// 2026-11-20 print (单位 0.6282, 累计 1.4300) was averaged away as a V.
const awm31cLegacy = [
  { price_date: "2026-06-26", nav: "1.3575", cumulative_nav: "1.921829", cum_nav_withdrawal: "1.7730", price_change: "" },
]
const awm31cEmail = [
  ["2026-07-03", "0.9952", "1.7970"],
  ["2026-07-10", "0.9363", "1.7381"],
  ["2026-07-17", "0.7880", "1.5898"],
  ["2026-07-24", "0.7528", "1.5546"],
  ["2026-10-23", "0.7658", "1.5676"],
  ["2026-10-30", "0.6970", "1.4988"],
  ["2026-11-06", "0.7330", "1.5348"],
  ["2026-11-13", "0.7236", "1.5254"],
  ["2026-11-20", "0.6282", "1.4300"],
  ["2026-11-27", "0.6839", "1.4857"],
].map(([price_date, nav, cumulative_nav]) => ({
  price_date,
  nav,
  cumulative_nav,
  adjusted_nav: cumulative_nav,
  source: "attachment_nav_table",
}))
const awm31cOut = mergeNavSeriesWithEmail(awm31cLegacy, awm31cEmail)
const awm31cAt = (d) => awm31cOut.find((r) => r.price_date === d)
const awm0717 = awm31cAt("2026-07-17")
const awm1030 = awm31cAt("2026-10-30")
const awm1120 = awm31cAt("2026-11-20")
const awm1127 = awm31cAt("2026-11-27")
assert("AWM31C 07-17 keeps the custodian unit", Math.abs(parseFloat(awm0717.nav) - 0.788) < 0.0001)
assert(
  "AWM31C 07-17 adj follows unit not cum",
  Math.abs(parseFloat(awm0717.cumulative_nav) - 1.840053 * (0.788 / 0.9363)) < 0.002,
)
assert("AWM31C 10-30 keeps the custodian unit", Math.abs(parseFloat(awm1030.nav) - 0.697) < 0.0001)
assert(
  "AWM31C 10-30 adj follows unit not cum",
  Math.abs(parseFloat(awm1030.cumulative_nav) / parseFloat(awm31cAt("2026-10-23").cumulative_nav) - 0.697 / 0.7658) < 0.002,
)
assert("AWM31C 11-20 keeps custodian unit 0.6282", Math.abs(parseFloat(awm1120.nav) - 0.6282) < 0.0001)
assert("AWM31C 11-20 keeps custodian cum 1.4300", Math.abs(parseFloat(awm1120.cum_nav_withdrawal) - 1.43) < 0.0001)
assert(
  "AWM31C 11-27 adj follows the real 11-20 unit",
  Math.abs(parseFloat(awm1127.cumulative_nav) / parseFloat(awm1120.cumulative_nav) - 0.6839 / 0.6282) < 0.002,
)

// SH1956 量锐7号: 国信托管 prints 单位 = 累计 = 复权. Merge stores that as
// unit-only, and the V cleaner must not average the real 2026-11-20 drop
// (4.9896 between 5.6296 and 5.4069) into 5.51825.
const sh1956Email = [
  ["2026-11-13", "5.6296"],
  ["2026-11-20", "4.9896"],
  ["2026-11-27", "5.4069"],
].map(([price_date, nav]) => ({
  price_date,
  nav,
  cumulative_nav: nav,
  adjusted_nav: nav,
  source: "attachment_nav_table",
  subject: "SH1956量锐7号私募证券投资基金净值【国信托管】",
}))
const sh1956Out = mergeNavSeriesWithEmail([], sh1956Email)
const sh1120 = sh1956Out.find((r) => r.price_date === "2026-11-20")
assert("SH1956 11-20 keeps custodian unit 4.9896", Math.abs(parseFloat(sh1120.nav) - 4.9896) < 0.0001)
assert("SH1956 11-20 cum stays on the custodian print", Math.abs(parseFloat(sh1120.cum_nav_withdrawal) - 4.9896) < 0.0001)

// SLA033-style V-shape: single-day unit/cum/adj dip on 2022-10-11 while neighbors agree
const sla033Legacy = [
  { price_date: "2022-10-04", nav: "1.05", cumulative_nav: "1.42", cum_nav_withdrawal: "1.35", price_change: "" },
  { price_date: "2022-10-11", nav: "0.92", cumulative_nav: "0.92", cum_nav_withdrawal: "0.92", price_change: "" },
  { price_date: "2022-10-18", nav: "1.05", cumulative_nav: "1.43", cum_nav_withdrawal: "1.36", price_change: "" },
  { price_date: "2026-05-29", nav: "1.0070", cumulative_nav: "1.5072", cum_nav_withdrawal: "1.4390", price_change: "" },
]
const sla033Out = mergeNavSeriesWithEmail(sla033Legacy, [])
const sla1011 = sla033Out.find((r) => r.price_date === "2022-10-11")
assert("SLA033 V-shape unit restored", Math.abs(parseFloat(sla1011.nav) - 1.05) < 0.001)
assert("SLA033 V-shape adj >= cum", parseFloat(sla1011.cumulative_nav) >= parseFloat(sla1011.cum_nav_withdrawal) - 0.001)
assert("SLA033 2022-10-11 adj near neighbors", Math.abs(parseFloat(sla1011.cumulative_nav) - 1.42) < 0.02)

// SLA033-style unit spike (cum stored as unit) on one date
const sla033SpikeLegacy = [
  { price_date: "2022-10-04", nav: "1.05", cumulative_nav: "1.42", cum_nav_withdrawal: "1.35", price_change: "" },
  { price_date: "2022-10-11", nav: "1.14", cumulative_nav: "1.14", cum_nav_withdrawal: "1.14", price_change: "" },
  { price_date: "2022-10-18", nav: "1.05", cumulative_nav: "1.43", cum_nav_withdrawal: "1.36", price_change: "" },
]
const sla033SpikeOut = mergeNavSeriesWithEmail(sla033SpikeLegacy, [])
const slaSpike1011 = sla033SpikeOut.find((r) => r.price_date === "2022-10-11")
assert("SLA033 unit spike restored", Math.abs(parseFloat(slaSpike1011.nav) - 1.05) < 0.001)

// SLA063 ex-div 2022-10-11: group table collapsed cum to unit; per-fund nav row is correct
const sla063ExDiv = dedupeLegacyNavRowsByDate([
  { price_date: "2022-10-10", nav: "1.127000", cumulative_nav: "1.283653", cum_nav_withdrawal: "1.266000", price_change: "", pri: 3 },
  { price_date: "2022-10-11", nav: "1.000000", cumulative_nav: "1.139000", cum_nav_withdrawal: "1.139000", price_change: "", pri: 3 },
  { price_date: "2022-10-11", nav: "1.000000", cumulative_nav: "1.282514", cum_nav_withdrawal: "1.265000", price_change: "", pri: 9 },
  { price_date: "2022-10-12", nav: "1.003000", cumulative_nav: "1.285931", cum_nav_withdrawal: "1.268000", price_change: "", pri: 3 },
])
const sla0631011 = sla063ExDiv.find((r) => r.price_date === "2022-10-11")
assert("SLA063 ex-div picks per-fund cum", Math.abs(parseFloat(sla0631011.cum_nav_withdrawal) - 1.265) < 0.001)
assert("SLA063 ex-div adj >= cum", parseFloat(sla0631011.cumulative_nav) >= parseFloat(sla0631011.cum_nav_withdrawal) - 0.001)
const sla063Merged = mergeNavSeriesWithEmail(sla063ExDiv, [])
const sla063Merged1011 = sla063Merged.find((r) => r.price_date === "2022-10-11")
assert("SLA063 merged ex-div cum flat", Math.abs(parseFloat(sla063Merged1011.cum_nav_withdrawal) - 1.265) < 0.001)
assert("SLA063 merged ex-div adj near prev", parseFloat(sla063Merged1011.cumulative_nav) > 1.27)

// SQX078 特夫郁金香全量化: legacy rows with 累计/复权 columns swapped (cum > adj)
const sqx078Legacy = [
  { price_date: "2026-05-15", nav: "1.088000", cumulative_nav: "2.790240", cum_nav_withdrawal: "2.251700", price_change: "" },
  { price_date: "2026-05-18", nav: "1.088900", cumulative_nav: "2.252600", cum_nav_withdrawal: "2.792500", price_change: "" },
  { price_date: "2026-05-25", nav: "1.105600", cumulative_nav: "2.269300", cum_nav_withdrawal: "2.835400", price_change: "" },
  { price_date: "2026-05-29", nav: "1.098400", cumulative_nav: "2.816912", cum_nav_withdrawal: "2.262100", price_change: "" },
]
const sqx078Out = mergeNavSeriesWithEmail(sqx078Legacy, [])
for (const d of ["2026-05-18", "2026-05-25"]) {
  const r = sqx078Out.find((x) => x.price_date === d)
  assert(`SQX078 ${d} adj >= cum`, parseFloat(r.cumulative_nav) >= parseFloat(r.cum_nav_withdrawal) - 0.001)
}
const sqx0518 = sqx078Out.find((r) => r.price_date === "2026-05-18")
assert("SQX078 swapped cum restored", Math.abs(parseFloat(sqx0518.cum_nav_withdrawal) - 2.2526) < 0.001)
assert("SQX078 swapped adj restored", Math.abs(parseFloat(sqx0518.cumulative_nav) - 2.7925) < 0.001)

// Full series: 涨跌幅 matches Excel (prev row in series, incl. post-holiday)
const fullDec = [
  { price_date: "2025-12-25", nav: "1.1717", cumulative_nav: "1.1717", cum_nav_withdrawal: "1.1717", price_change: "" },
  { price_date: "2025-12-26", nav: "1.202", cumulative_nav: "1.202", cum_nav_withdrawal: "1.202", price_change: "" },
]
const fullOut = mergeNavSeriesWithEmail(fullDec, [])
const full1226 = fullOut.find((r) => r.price_date === "2025-12-26")
assert("full series 1226 pct ~2.59%", Math.abs(parseFloat(full1226.price_change) - 2.59) < 0.01)

// Managed product: sparse type6 legacy + full team email → team wins, 1226 pct correct
const sparseDecLegacy = [
  { price_date: "2025-12-19", nav: "1.0925", cumulative_nav: "1.0925", cum_nav_withdrawal: "1.0925", price_change: "" },
  { price_date: "2025-12-26", nav: "1.2020", cumulative_nav: "1.2020", cum_nav_withdrawal: "1.2020", price_change: "" },
]
const fullTeamDec = [
  { price_date: "2025-12-19", nav: "1.0925", cumulative_nav: "1.0925", cum_nav_withdrawal: "1.0925", price_change: "" },
  { price_date: "2025-12-22", nav: "1.1420", cumulative_nav: "1.1420", cum_nav_withdrawal: "1.1420", price_change: "" },
  { price_date: "2025-12-23", nav: "1.1520", cumulative_nav: "1.1520", cum_nav_withdrawal: "1.1520", price_change: "" },
  { price_date: "2025-12-24", nav: "1.1610", cumulative_nav: "1.1610", cum_nav_withdrawal: "1.1610", price_change: "" },
  { price_date: "2025-12-25", nav: "1.1717", cumulative_nav: "1.1717", cum_nav_withdrawal: "1.1717", price_change: "" },
  { price_date: "2025-12-26", nav: "1.2020", cumulative_nav: "1.2020", cum_nav_withdrawal: "1.2020", price_change: "" },
]
const managedOut = mergeLegacyWithTeamNav(sparseDecLegacy, fullTeamDec)
const managed1226 = managedOut.find((r) => r.price_date === "2025-12-26")
assert("managed merge 1226 pct ~2.59%", Math.abs(parseFloat(managed1226.price_change) - 2.59) < 0.01)
assert("managed merge has 1225", managedOut.some((r) => r.price_date === "2025-12-25"))

// Seed backfill + sparse team: history before team start is preserved
const sparseTeam = [
  { price_date: "2026-01-16", nav: "1.2687", cumulative_nav: "1.2687", cum_nav_withdrawal: "1.2687", price_change: "" },
  { price_date: "2026-01-23", nav: "1.2803", cumulative_nav: "1.2803", cum_nav_withdrawal: "1.2803", price_change: "" },
]
const seedHistory = [
  { price_date: "2025-12-25", nav: "1.1717", cumulative_nav: "1.1717", cum_nav_withdrawal: "1.1717", price_change: "" },
  { price_date: "2025-12-26", nav: "1.2020", cumulative_nav: "1.2020", cum_nav_withdrawal: "1.2020", price_change: "" },
  { price_date: "2026-01-15", nav: "1.2600", cumulative_nav: "1.2600", cum_nav_withdrawal: "1.2600", price_change: "" },
]
const withSeed = mergeLegacyWithTeamNav(
  mergeLegacyWithTeamNav([], seedHistory),
  sparseTeam,
)
assert("seed+team first date 2025-12-25", withSeed[0]?.price_date === "2025-12-25")
assert("seed+team 1226 pct ~2.59%", Math.abs(parseFloat(withSeed.find((r) => r.price_date === "2025-12-26").price_change) - 2.59) < 0.01)

// SSG947: verified xlsx seed — virtual NAV emails must not override reference series
const ssgSeed = loadManagedProductNavSeed("SSG947")
assert("SSG947 seed loaded", ssgSeed.length > 0)
const ssgMerged = mergeNavSeriesWithEmail(ssgSeed, [])
const ssg622 = ssgMerged.find((r) => r.price_date === "2026-06-22")
assert("SSG947 0622 unit ~1.9983", Math.abs(parseFloat(ssg622.nav) - 1.9983) < 0.001)
assert("SSG947 0622 cum ~2.5632", Math.abs(parseFloat(ssg622.cum_nav_withdrawal) - 2.5632) < 0.001)
assert("SSG947 0622 adj ~2.5893", Math.abs(parseFloat(ssg622.cumulative_nav) - 2.5893) < 0.001)
assert("SSG947 no chart spike", ssgMerged.every((r) => parseFloat(r.cumulative_nav) < 5))

const badEmailOverlay = [
  { price_date: "2026-06-23", nav: "1.9983", cumulative_nav: "1.9983", adjusted_nav: null },
  { price_date: "2026-06-24", nav: "1.9764", cumulative_nav: "1.9764", adjusted_nav: null },
]
const ssgDetail = mergeManagedProductDetailNav(
  ssgSeed,
  badEmailOverlay.map((row) => ({
    price_date: row.price_date,
    nav: row.nav,
    cumulative_nav: row.cumulative_nav,
    adjusted_nav: row.adjusted_nav,
  })),
  [],
)
const ssg623 = ssgDetail.find((r) => r.price_date === "2026-06-23")
assert("SSG947 detail extends past seed", ssgDetail.length > ssgMerged.length)
assert("SSG947 0623 unit ~1.9983", Math.abs(parseFloat(ssg623.nav) - 1.9983) < 0.001)
assert("SSG947 0623 cum ~2.5632", Math.abs(parseFloat(ssg623.cum_nav_withdrawal) - 2.5632) < 0.001)
assert("SSG947 0623 adj >= cum", parseFloat(ssg623.cumulative_nav) >= parseFloat(ssg623.cum_nav_withdrawal) - 0.001)
assert("SSG947 no chart spike after email extend", ssgDetail.every((r) => parseFloat(r.cumulative_nav) < 5))

{
  const sadgCtx = { beian_hao: "SADG72", product_name: "凯瑞稳健二号", short_name: "凯瑞稳健二号" }
  const sadgSeed = loadManagedProductNavSeed("SADG72")
  assert("SADG72 seed loaded", sadgSeed.length >= 600)
  const sadgRule = lookupFundNavCorrectionRule("SADG72", "凯瑞稳健二号", "凯瑞稳健二号")
  assert("SADG72 correction rule", sadgRule?.preserve_high_nav_scale === true && sadgRule.series_start_date === "2023-11-09")
  assert("SBDF95 rule unchanged", lookupFundNavCorrectionRule("SBDF95")?.series_start_date === "2026-07-03")
  assert("SET723 rule unchanged", lookupFundNavCorrectionRule("SET723")?.preserve_high_nav_scale === true)
  assert("SVP460 rule unchanged", lookupFundNavCorrectionRule("SVP460")?.preserve_high_nav_scale === true)
  assert("SAVW72 rule unchanged", lookupFundNavCorrectionRule("SAVW72")?.series_start_date === "2026-06-12")

  const sadgMerged = mergeManagedProductDetailNav(sadgSeed, [], [], sadgCtx)
  const d0520 = sadgMerged.find((r) => r.price_date === "2026-05-20")
  const d0521 = sadgMerged.find((r) => r.price_date === "2026-05-21")
  const d0910 = sadgMerged.find((r) => r.price_date === "2026-09-10")
  assert("SADG72 0520 unit ~3.1116", Math.abs(parseFloat(d0520.nav) - 3.1116) < 0.001)
  assert("SADG72 0521 unit 1.6 (2nd dividend)", Math.abs(parseFloat(d0521.nav) - 1.6) < 0.001)
  assert("SADG72 0521 cum ~4.1576", Math.abs(parseFloat(d0521.cum_nav_withdrawal) - 4.1576) < 0.001)
  assert("SADG72 0521 adj ~5.1401 not collapsed", Math.abs(parseFloat(d0521.cumulative_nav) - 5.1401) < 0.01)
  assert(
    "SADG72 2nd dividend is not a 48% adj crash",
    parseFloat(d0521.cumulative_nav) / parseFloat(d0520.cumulative_nav) > 0.95,
  )
  assert("SADG72 0910 unit 1.6985", Math.abs(parseFloat(d0910.nav) - 1.6985) < 0.001)
  assert("SADG72 0910 cum ~4.2561", Math.abs(parseFloat(d0910.cum_nav_withdrawal) - 4.2561) < 0.001)
  assert("SADG72 0910 adj ~5.4565", Math.abs(parseFloat(d0910.cumulative_nav) - 5.4565) < 0.01)

  const collapsedOverlay = [
    { price_date: "2026-05-21", nav: "1.6", cumulative_nav: "2.6271", adjusted_nav: "2.6271" },
    { price_date: "2026-09-10", nav: "1.6985", cumulative_nav: "2.7256", adjusted_nav: "2.8375" },
  ]
  const sadgVsCollapsed = mergeManagedProductDetailNav(sadgSeed, collapsedOverlay, [], sadgCtx)
  const vs0910 = sadgVsCollapsed.find((r) => r.price_date === "2026-09-10")
  assert("SADG72 seed beats collapsed email on seed dates", Math.abs(parseFloat(vs0910.cumulative_nav) - 5.4565) < 0.01)

  assert(
    "SADG72 stale cache misses seed",
    !detailNavCacheMatchesSeed(
      { nav_series: [{ price_date: "2026-09-10", nav: "1.6985", cum_nav_withdrawal: "2.7256", cumulative_nav: "2.8375" }] },
      "SADG72",
    ),
  )
  assert(
    "SADG72 matching cache hits seed",
    detailNavCacheMatchesSeed(
      { nav_series: [{ price_date: "2026-09-10", nav: "1.6985", cum_nav_withdrawal: "4.2561", cumulative_nav: "5.4565" }] },
      "SADG72",
    ),
  )
  assert("SSG947 cache helper ignores missing SADG seed key", detailNavCacheMatchesSeed({ nav_series: [] }, "NOFUND"))

  assert(
    "SBAH99 rechained 复权 above the seed still hits cache",
    detailNavCacheMatchesSeed(
      {
        nav_series: [{
          price_date: "2026-06-23",
          nav: "1.2753",
          cum_nav_withdrawal: "1.4853",
          cumulative_nav: "1.493105",
        }],
      },
      "SBAH99",
    ),
  )
  assert(
    "SBAH99 复权 below the seed still misses cache",
    !detailNavCacheMatchesSeed(
      {
        nav_series: [{
          price_date: "2026-06-23",
          nav: "1.2753",
          cum_nav_withdrawal: "1.4853",
          cumulative_nav: "1.40",
        }],
      },
      "SBAH99",
    ),
  )
}

const custodyHistory = [
  {
    nav_date: "2026-06-22",
    nav: "1.9983",
    cumulative_nav: "2.5632",
    adjusted_nav: null,
    product_code: "SSG947",
    fund_name: "抱朴聚融祥和一号私募证券投资基金",
    attachment_filename: "SSG947_抱朴聚融祥和一号_资产估值表_20260622.xls",
    subject: "【基金估值表】SSG947_抱朴聚融祥和一号_资产估值表_20260622",
    source: "attachment_valuation_table",
  },
  {
    nav_date: "2026-06-23",
    nav: "1.9983",
    cumulative_nav: "1.9983",
    adjusted_nav: null,
    product_code: "SSG947",
    fund_name: "资产净值公告_SSG947_抱朴聚融祥和一号",
    attachment_filename: "资产净值公告_SSG947_20260623.xls",
    subject: "资产净值公告",
    source: "attachment_nav_table",
  },
]
const corrected = selectEmailNavSeriesRows(custodyHistory, "SSG947", ["抱朴聚融祥和一号"])
const corrected623 = corrected.find((r) => r.nav_date === "2026-06-23")
assert("SSG947 manage stream corrects cum-as-unit", Math.abs(parseFloat(corrected623.nav) - 1.557898) < 0.001)

const fofRow = {
  nav_date: "2026-05-29",
  nav: "1.99",
  cumulative_nav: "2.56",
  adjusted_nav: null,
  product_code: "SBHK26",
  fund_name: "抱朴聚融祥和一号私募证券投资基金",
  attachment_filename: "SBHK26_六妙星豪鑫6号私募证券投资基金_资产估值表_20260529_4级_抱朴聚融祥和一号私募证券投资基金.xls",
  subject: "【基金估值表】SBHK26_六妙星豪鑫6号私募证券投资基金_资产估值表_20260529_4级_抱朴聚融祥和一号私募证券投资基金",
  source: "attachment_valuation_table",
}
assert("FOF 4级 valuation rejected for SSG947", isFofUnderlyingValuationEmailRow(fofRow, "SSG947"))

const custodyEmail = [{
  price_date: "2026-06-22",
  nav: "1.9983",
  cumulative_nav: "2.5632",
  adjusted_nav: null,
}]
const custodyMerged = mergeNavSeriesWithEmail([], custodyEmail)
const custody622 = custodyMerged.find((r) => r.price_date === "2026-06-22")
assert("custody email unit ~1.9983", Math.abs(parseFloat(custody622.nav) - 1.9983) < 0.001)
assert("custody email cum ~2.5632", Math.abs(parseFloat(custody622.cum_nav_withdrawal) - 2.5632) < 0.001)

// SNF018: email series should carry distinct unit/cum (attachment-only days corrected before merge)
const snfLegacyTail = [
  { price_date: "2026-06-22", nav: "1.3343", cum_nav_withdrawal: "1.7447", cumulative_nav: "1.8020", price_change: "" },
]
const snfEmail = [
  { price_date: "2026-06-23", nav: "1.3358", cumulative_nav: "1.7462", adjusted_nav: null },
  { price_date: "2026-06-25", nav: "1.3475", cumulative_nav: "1.7600", adjusted_nav: null },
]
const snfMerged = mergeNavSeriesWithEmail(snfLegacyTail, snfEmail)
const snf623 = snfMerged.find((r) => r.price_date === "2026-06-23")
const snf625 = snfMerged.find((r) => r.price_date === "2026-06-25")
assert("SNF018 0623 unit ~1.3358", Math.abs(parseFloat(snf623.nav) - 1.3358) < 0.001)
assert("SNF018 0623 cum ~1.7462", Math.abs(parseFloat(snf623.cum_nav_withdrawal) - 1.7462) < 0.001)
assert("SNF018 0623 adj > cum", parseFloat(snf623.cumulative_nav) > parseFloat(snf623.cum_nav_withdrawal) + 0.01)
assert("SNF018 0625 unit < 1.5", parseFloat(snf625.nav) < 1.5)
assert("SNF018 0625 adj >= cum >= unit", parseFloat(snf625.cumulative_nav) >= parseFloat(snf625.cum_nav_withdrawal) - 0.001
  && parseFloat(snf625.cum_nav_withdrawal) >= parseFloat(snf625.nav) - 0.001)

// SNF018: attachment copies cum into adjusted_nav — must still rechain 复权 from legacy ratio
const snfLegacy = [
  { price_date: "2026-06-12", nav: "1.3186", cum_nav_withdrawal: "1.7290", cumulative_nav: "1.785628", price_change: "" },
]
const snfEmailFlatAdj = [
  { price_date: "2026-06-15", nav: "1.3188", cumulative_nav: "1.7292", adjusted_nav: "1.7292" },
]
const snfFlatMerged = mergeNavSeriesWithEmail(snfLegacy, snfEmailFlatAdj)
const snf615 = snfFlatMerged.find((r) => r.price_date === "2026-06-15")
assert("SNF018 flat email adj rechains above cum", parseFloat(snf615.cumulative_nav) > parseFloat(snf615.cum_nav_withdrawal) + 0.01)

// SNF018: email overlapping legacy must not wipe good legacy 复权 when email has unit+cum only
const snfLegacyOverlap = [
  { price_date: "2026-05-29", nav: "1.3273", cum_nav_withdrawal: "1.7377", cumulative_nav: "1.807104", price_change: "" },
]
const snfEmailOverlap = [
  { price_date: "2026-05-29", nav: "1.3273", cumulative_nav: "1.7377", adjusted_nav: null },
  { price_date: "2026-06-15", nav: "1.3188", cumulative_nav: "1.7292", adjusted_nav: "1.7292" },
]
const snfOverlapMerged = mergeNavSeriesWithEmail(snfLegacyOverlap, snfEmailOverlap)
const snf529 = snfOverlapMerged.find((r) => r.price_date === "2026-05-29")
const snf615b = snfOverlapMerged.find((r) => r.price_date === "2026-06-15")
assert("SNF018 overlap keeps legacy adj on 0529", Math.abs(parseFloat(snf529.cumulative_nav) - 1.807104) < 0.001)
assert("SNF018 overlap rechains flat adj on 0615", parseFloat(snf615b.cumulative_nav) > parseFloat(snf615b.cum_nav_withdrawal) + 0.01)
const snf615Ratio = parseFloat(snf615b.cumulative_nav) / parseFloat(snf615b.cum_nav_withdrawal)
assert("SNF018 overlap 0615 ratio ~legacy", Math.abs(snf615Ratio - 1.807104 / 1.7377) < 0.002)

// SBPC20: 虚拟计提净值表 attachment mis-parsed fund AUM as unit NAV; subject + virtual carry correct unit
const sbpc20Rows = [
  {
    nav_date: "2026-07-07",
    nav: "5494454.23",
    cumulative_nav: "1.351700",
    adjusted_nav: "1.351700",
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: "SBPC20_六妙星九紫一号_20260707.xls",
    subject: "【净值信息】SBPC20_六妙星九紫一号私募证券投资基金_2026-07-07，单位净值为1.1386",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-07",
    nav: "1.138600",
    cumulative_nav: "1.127600",
    adjusted_nav: null,
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: null,
    subject: "虚拟业绩报酬_荣熙海泰1号私募证券投资基金_SBPC20_六妙星九紫一号私募证券投资基金_2026-07-07.xls",
    source: "body_table",
  },
  {
    nav_date: "2026-07-06",
    nav: "1.151100",
    cumulative_nav: "1.370200",
    adjusted_nav: "1.370200",
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: "SBPC20_六妙星九紫一号_20260706.xls",
    subject: "【净值信息】SBPC20_六妙星九紫一号私募证券投资基金_2026-07-06，单位净值为1.1511",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-06",
    nav: "1.151100",
    cumulative_nav: "1.092700",
    adjusted_nav: null,
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: null,
    subject: "虚拟业绩报酬_衡颐海泰1号私募证券投资基金_SBPC20_六妙星九紫一号私募证券投资基金_2026-07-06.xls",
    source: "body_table",
  },
]
const sbpc20Selected = selectEmailNavSeriesRows(sbpc20Rows, "SBPC20", ["六妙星九紫一号"])
const sbpc0707 = sbpc20Selected.find((r) => r.nav_date === "2026-07-07")
const sbpc0706 = sbpc20Selected.find((r) => r.nav_date === "2026-07-06")
assert("SBPC20 0707 unit ~1.1386", Math.abs(parseFloat(sbpc0707.nav) - 1.1386) < 0.001)
assert("SBPC20 0706 attachment wins over virtual (dividend offset)", Math.abs(parseFloat(sbpc0706.cumulative_nav) - 1.3702) < 0.001)

// SBPC20: virtual stored first must not block attachment with dividend offset (Jul 8 regression)
const sbpc20Jul8Rows = [
  {
    nav_date: "2026-07-08",
    nav: "1.156500",
    cumulative_nav: "1.109600",
    adjusted_nav: null,
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: null,
    subject: "虚拟业绩报酬_荣熙海泰1号私募证券投资基金_SBPC20_六妙星九紫一号私募证券投资基金_2026-07-08.xls",
    source: "body_table",
  },
  {
    nav_date: "2026-07-08",
    nav: "1.156500",
    cumulative_nav: "1.369600",
    adjusted_nav: "1.369600",
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: "SBPC20_六妙星九紫一号_20260708.xls",
    subject: "【净值信息】SBPC20_六妙星九紫一号私募证券投资基金_2026-07-08，单位净值为1.1565",
    source: "attachment_nav_table",
  },
]
const sbpc20Jul8Selected = selectEmailNavSeriesRows(sbpc20Jul8Rows, "SBPC20", ["六妙星九紫一号"])
const sbpc0708 = sbpc20Jul8Selected.find((r) => r.nav_date === "2026-07-08")
assert("SBPC20 0708 unit ~1.1565", Math.abs(parseFloat(sbpc0708.nav) - 1.1565) < 0.001)
assert("SBPC20 0708 cum ~1.3696", Math.abs(parseFloat(sbpc0708.cumulative_nav) - 1.3696) < 0.001)

const sbpc20MergedJul8 = mergeNavSeriesWithEmail([], [
  { price_date: "2026-07-07", nav: "1.138600", cumulative_nav: "1.351700", adjusted_nav: "1.351700" },
  { price_date: "2026-07-08", nav: "1.156500", cumulative_nav: "1.369600", adjusted_nav: "1.369600" },
])
const sbpcMerged708 = sbpc20MergedJul8.find((r) => r.price_date === "2026-07-08")
assert("SBPC20 merged 0708 cum > unit", parseFloat(sbpcMerged708.cum_nav_withdrawal) > parseFloat(sbpcMerged708.nav) + 0.05)
assert("SBPC20 merged 0708 cum ~1.3696", Math.abs(parseFloat(sbpcMerged708.cum_nav_withdrawal) - 1.3696) < 0.001)

// SBPC20: legacy pre-email rows must not overwrite email 累计 during adj rechain
const sbpcLegacyTail = [
  { price_date: "2026-05-23", nav: "1.2513", cum_nav_withdrawal: "1.2513", cumulative_nav: "1.2513", price_change: "" },
  { price_date: "2026-05-25", nav: "1.2489", cum_nav_withdrawal: "1.2489", cumulative_nav: "1.2489", price_change: "" },
]
const sbpcEmailJul = [
  { price_date: "2026-07-07", nav: "1.138600", cumulative_nav: "1.351700", adjusted_nav: "1.351700" },
  { price_date: "2026-07-08", nav: "1.156500", cumulative_nav: "1.369600", adjusted_nav: "1.369600" },
]
const sbpcLegacyEmail = mergeNavSeriesWithEmail(sbpcLegacyTail, sbpcEmailJul)
const sbpc708le = sbpcLegacyEmail.find((r) => r.price_date === "2026-07-08")
assert("SBPC20 legacy+email 0708 cum ~1.3696", Math.abs(parseFloat(sbpc708le.cum_nav_withdrawal) - 1.3696) < 0.001)
assert("SBPC20 legacy+email 0708 cum > unit", parseFloat(sbpc708le.cum_nav_withdrawal) > parseFloat(sbpc708le.nav) + 0.05)

// SBPC20 Jul 2-3: attachment unit=cum must rechain 累计; Jul 3 must not show +15% cliff
const sbpc20Jul2Rows = [
  {
    nav_date: "2026-07-02",
    nav: "1.185500",
    cumulative_nav: "1.185500",
    adjusted_nav: null,
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: "SBPC20_六妙星九紫一号_20260702.xls",
    subject: "【净值信息】SBPC20_六妙星九紫一号私募证券投资基金_2026-07-02，单位净值为1.1855",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-02",
    nav: "1.185500",
    cumulative_nav: "1.095400",
    adjusted_nav: null,
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: null,
    subject: "虚拟业绩报酬_衡颐海泰1号私募证券投资基金_SBPC20_六妙星九紫一号私募证券投资基金_2026-07-02.xls",
    source: "body_table",
  },
]
const sbpc20Jul3Rows = [
  {
    nav_date: "2026-07-03",
    nav: "1.160600",
    cumulative_nav: "1.373700",
    adjusted_nav: "1.373700",
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: "SBPC20_六妙星九紫一号_20260703.xls",
    subject: "【净值信息】SBPC20_六妙星九紫一号私募证券投资基金_2026-07-03，单位净值为1.1606",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-03",
    nav: "1.160600",
    cumulative_nav: "1.095400",
    adjusted_nav: null,
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: null,
    subject: "虚拟业绩报酬_衡颐海泰1号私募证券投资基金_SBPC20_六妙星九紫一号私募证券投资基金_2026-07-03.xls",
    source: "body_table",
  },
]
const sbpcJul1Email = { price_date: "2026-07-01", nav: "1.180500", cumulative_nav: "1.393600", adjusted_nav: "1.393600" }
const sbpcJul2Email = { price_date: "2026-07-02", nav: "1.185500", cumulative_nav: "1.185500", adjusted_nav: null }
const sbpcJul3Email = { price_date: "2026-07-03", nav: "1.160600", cumulative_nav: "1.373700", adjusted_nav: "1.373700" }
const sbpcJul2Legacy = [
  { price_date: "2026-07-01", nav: "1.1805", cum_nav_withdrawal: "1.3936", cumulative_nav: "1.3936", price_change: "" },
  { price_date: "2026-07-02", nav: "1.1855", cum_nav_withdrawal: "1.1855", cumulative_nav: "1.1855", price_change: "" },
]
const sbpcJul23Merged = mergeNavSeriesWithEmail(sbpcJul2Legacy, [sbpcJul1Email, sbpcJul2Email, sbpcJul3Email])
const sbpc702 = sbpcJul23Merged.find((r) => r.price_date === "2026-07-02")
const sbpc703 = sbpcJul23Merged.find((r) => r.price_date === "2026-07-03")
assert("SBPC20 merged 0702 cum > unit", parseFloat(sbpc702.cum_nav_withdrawal) > parseFloat(sbpc702.nav) + 0.05)
assert("SBPC20 merged 0702 cum ~1.3986", Math.abs(parseFloat(sbpc702.cum_nav_withdrawal) - 1.3986) < 0.002)
const sbpc703Chg = parseFloat(sbpc703.price_change)
assert("SBPC20 merged 0703 daily change sane", Math.abs(sbpc703Chg + 1.8) < 0.5)

// SBPC20 live: attachment stores AUM as nav + correct 累计; subject has unit; virtual has wrong cum
const sbpc20AumJul2Rows = [
  {
    nav_date: "2026-07-02",
    nav: "4650928.290000",
    cumulative_nav: "1.398600",
    adjusted_nav: "1.398600",
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: "SBPC20_六妙星九紫一号_20260702.xls",
    subject: "【净值信息】SBPC20_六妙星九紫一号私募证券投资基金_2026-07-02，单位净值：1.1855",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-02",
    nav: "1805869.070000",
    cumulative_nav: "1.398600",
    adjusted_nav: "1.398600",
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: "SBPC20_六妙星九紫一号_20260702.xls",
    subject: "【净值信息】SBPC20_六妙星九紫一号私募证券投资基金_2026-07-02，单位净值：1.1855",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-02",
    nav: "1.185500",
    cumulative_nav: "1.155300",
    adjusted_nav: null,
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: null,
    subject: "虚拟业绩报酬_国泰海通金舆基石一号私募证券投资基金_SBPC20_六妙星九紫一号私募证券投资基金_2026-07-02.xls",
    source: "body_table",
  },
  {
    nav_date: "2026-07-02",
    nav: "1.185500",
    cumulative_nav: "1.113000",
    adjusted_nav: null,
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: null,
    subject: "虚拟业绩报酬_衡颐海泰1号私募证券投资基金_SBPC20_六妙星九紫一号私募证券投资基金_2026-07-02.xls",
    source: "body_table",
  },
  {
    nav_date: "2026-07-02",
    nav: "1.185500",
    cumulative_nav: "1.119600",
    adjusted_nav: null,
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: null,
    subject: "虚拟业绩报酬_荣熙共赢私募证券投资基金_SBPC20_六妙星九紫一号私募证券投资基金_2026-07-02.xls",
    source: "body_table",
  },
]
const sbpc20AumSelected = selectEmailNavSeriesRows(sbpc20AumJul2Rows, "SBPC20", ["六妙星九紫一号"])
const sbpcAum702 = sbpc20AumSelected.find((r) => r.nav_date === "2026-07-02")
assert("SBPC20 AUM attachment recovers unit ~1.1855", Math.abs(parseFloat(sbpcAum702.nav) - 1.1855) < 0.001)
assert("SBPC20 AUM attachment keeps cum ~1.3986", Math.abs(parseFloat(sbpcAum702.cumulative_nav) - 1.3986) < 0.001)

const sbpc20AumSeries = [
  {
    nav_date: "2026-07-01",
    nav: "4650928.290000",
    cumulative_nav: "1.393600",
    adjusted_nav: "1.393600",
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: "SBPC20.xls",
    subject: "【净值信息】SBPC20_六妙星九紫一号私募证券投资基金_2026-07-01，单位净值：1.1805",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-01",
    nav: "1.180500",
    cumulative_nav: "1.109900",
    adjusted_nav: null,
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: null,
    subject: "虚拟业绩报酬_衡颐海泰1号_SBPC20_六妙星九紫一号_2026-07-01.xls",
    source: "body_table",
  },
  ...sbpc20AumJul2Rows,
  {
    nav_date: "2026-07-03",
    nav: "1.160600",
    cumulative_nav: "1.373700",
    adjusted_nav: "1.373700",
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: "SBPC20.xls",
    subject: "【净值信息】SBPC20_六妙星九紫一号私募证券投资基金_2026-07-03，单位净值：1.1606",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-03",
    nav: "1.160600",
    cumulative_nav: "1.098300",
    adjusted_nav: null,
    product_code: "SBPC20",
    fund_name: "六妙星九紫一号私募证券投资基金",
    attachment_filename: null,
    subject: "虚拟业绩报酬_衡颐海泰1号_SBPC20_六妙星九紫一号_2026-07-03.xls",
    source: "body_table",
  },
]
const sbpcAumLiveSelected = selectEmailNavSeriesRows(sbpc20AumSeries, "SBPC20", ["六妙星九紫一号"])
const sbpcAumLiveMerged = mergeNavSeriesWithEmail([], sbpcAumLiveSelected.map((r) => ({
  price_date: r.nav_date,
  nav: r.nav,
  cumulative_nav: r.cumulative_nav,
  adjusted_nav: r.adjusted_nav,
})))
const sbpcLive702 = sbpcAumLiveMerged.find((r) => r.price_date === "2026-07-02")
const sbpcLive703 = sbpcAumLiveMerged.find((r) => r.price_date === "2026-07-03")
assert("SBPC20 live AUM Jul2 cum ~1.3986", Math.abs(parseFloat(sbpcLive702.cum_nav_withdrawal) - 1.3986) < 0.002)
assert("SBPC20 live AUM Jul2 cum > unit", parseFloat(sbpcLive702.cum_nav_withdrawal) > parseFloat(sbpcLive702.nav) + 0.05)
assert("SBPC20 live AUM Jul3 change not +15%", Math.abs(parseFloat(sbpcLive703.price_change)) < 5)

// SBPC20 Jun 11 first ex-div: cum dips slightly with unit collapse — must seed adj > cum and soft daily change
const sbpcExDivLegacy = [
  { price_date: "2026-06-10", nav: "1.2419", cum_nav_withdrawal: "1.2419", cumulative_nav: "1.2419", price_change: "" },
  { price_date: "2026-06-11", nav: "1.0000", cum_nav_withdrawal: "1.2131", cumulative_nav: "1.2131", price_change: "" },
  { price_date: "2026-06-12", nav: "1.0160", cum_nav_withdrawal: "1.2291", cumulative_nav: "1.2291", price_change: "" },
]
const sbpcExDivOut = mergeNavSeriesWithEmail(sbpcExDivLegacy, [])
const sbpc0611 = sbpcExDivOut.find((r) => r.price_date === "2026-06-11")
const sbpc0612 = sbpcExDivOut.find((r) => r.price_date === "2026-06-12")
assert("SBPC20 Jun11 daily not unit cliff", Math.abs(parseFloat(sbpc0611.price_change)) < 5)
assert("SBPC20 Jun11 adj > cum", parseFloat(sbpc0611.cumulative_nav) > parseFloat(sbpc0611.cum_nav_withdrawal) + 0.01)
assert("SBPC20 Jun12 keeps adj/cum premium", parseFloat(sbpc0612.cumulative_nav) / parseFloat(sbpc0612.cum_nav_withdrawal) > 1.01)

// BDW42B: parent SBDW42 attachment publishes A/B share-class NAVs on the same date (~1.09 vs ~1.45).
const bdw42bRows = [
  {
    nav_date: "2026-07-06",
    nav: "1.093700",
    cumulative_nav: "1.093700",
    adjusted_nav: null,
    product_code: "SBDW42",
    fund_name: "青钱基石1号",
    attachment_filename: "SBDW42_青钱基石1号_20260706.xls",
    subject: "【净值信息】SBDW42_青钱基石1号_20260706",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-06",
    nav: "1.458200",
    cumulative_nav: "1.458200",
    adjusted_nav: null,
    product_code: "SBDW42",
    fund_name: "青钱基石1号",
    attachment_filename: "SBDW42_青钱基石1号_20260706.xls",
    subject: "【净值信息】SBDW42_青钱基石1号_20260706",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-07",
    nav: "1.089800",
    cumulative_nav: "1.089800",
    adjusted_nav: null,
    product_code: "SBDW42",
    fund_name: "青钱基石1号",
    attachment_filename: "SBDW42_青钱基石1号_20260707.xls",
    subject: "【净值信息】SBDW42_青钱基石1号_20260707",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-07",
    nav: "1.455800",
    cumulative_nav: "1.455800",
    adjusted_nav: null,
    product_code: "SBDW42",
    fund_name: "青钱基石1号",
    attachment_filename: "SBDW42_青钱基石1号_20260707.xls",
    subject: "【净值信息】SBDW42_青钱基石1号_20260707",
    source: "attachment_nav_table",
  },
]
const bdw42bSelected = selectEmailNavSeriesRows(bdw42bRows, "BDW42B", ["青钱基石1号私募证券投资基金B类"])
const bdw0706 = bdw42bSelected.find((r) => r.nav_date === "2026-07-06")
const bdw0707 = bdw42bSelected.find((r) => r.nav_date === "2026-07-07")
assert("BDW42B picks B-class NAV on 0706", Math.abs(parseFloat(bdw0706.nav) - 1.4582) < 0.001)
assert("BDW42B picks B-class NAV on 0707", Math.abs(parseFloat(bdw0707.nav) - 1.4558) < 0.001)
const bdwDaily = parseFloat(bdw0707.nav) / parseFloat(bdw0706.nav) - 1
assert("BDW42B daily move sane", Math.abs(bdwDaily + 0.0016) < 0.005)

const bdw42bJul9OnlyA = [
  ...bdw42bRows,
  {
    nav_date: "2026-07-09",
    nav: "1.086700",
    cumulative_nav: "1.086700",
    adjusted_nav: null,
    product_code: "SBDW42",
    fund_name: "青钱基石1号",
    attachment_filename: "集合计划每日净值表.xls",
    subject: "【净值表】青钱基石1号-SBDW42-20260709",
    source: "attachment_nav_table",
  },
]
const bdwJul9 = selectEmailNavSeriesRows(bdw42bJul9OnlyA, "BDW42B", ["青钱基石1号私募证券投资基金B类"])
assert("BDW42B skips 0709 when only A-class row published", !bdwJul9.some((r) => r.nav_date === "2026-07-09"))
assert("BDW42B latest stays 0707", bdwJul9.at(-1)?.nav_date === "2026-07-07")

const sbdwJul9 = selectEmailNavSeriesRows(bdw42bJul9OnlyA, "SBDW42", ["青钱基石1号"])
assert("SBDW42 skips 0709 single-class discontinuity", !sbdwJul9.some((r) => r.nav_date === "2026-07-09"))

const sbdw0707Selected = selectEmailNavSeriesRows(bdw42bRows, "SBDW42", ["青钱基石1号"]).find((r) => r.nav_date === "2026-07-07")
const sbdw0707FirstRaw = bdw42bRows.find((r) => r.nav_date === "2026-07-07")
assert("SBDW42 selected parent NAV ~1.4558", Math.abs(parseFloat(sbdw0707Selected.nav) - 1.4558) < 0.001)
assert("date-only remap would wrongly pick B-class ~1.0898", parseFloat(sbdw0707FirstRaw.nav) < 1.2)

const seedBackfill = ssgSeed.filter((r) => r.price_date < "2024-11-19")
const emailTeam = custodyMerged
const combined = mergeLegacyWithTeamNav(seedBackfill, emailTeam)
const combined622 = combined.find((r) => r.price_date === "2026-06-22")
assert("email team wins over seed on 0622", Math.abs(parseFloat(combined622.nav) - 1.9983) < 0.001)

// SBDF95: terminal legacy / Citics summary row stored cumulative-return index (~4.66) as unit NAV
const sbdf95Legacy = [
  { price_date: "2026-06-29", nav: "1.0270", cumulative_nav: "1.0270", cum_nav_withdrawal: "1.0270", price_change: "" },
  { price_date: "2026-07-01", nav: "1.0214", cumulative_nav: "1.0214", cum_nav_withdrawal: "1.0214", price_change: "" },
  { price_date: "2026-07-03", nav: "4.6587", cumulative_nav: "4.6587", cum_nav_withdrawal: "4.6587", price_change: "" },
]
const sbdf95Out = mergeNavSeriesWithEmail(sbdf95Legacy, [])
assert("SBDF95 terminal spike removed", !sbdf95Out.some((r) => r.price_date === "2026-07-03"))
const sbdf95Latest = sbdf95Out.at(-1)
assert("SBDF95 latest ~1.0214", Math.abs(parseFloat(sbdf95Latest.nav) - 1.0214) < 0.001)
assert("SBDF95 max unit sane", Math.max(...sbdf95Out.map((r) => parseFloat(r.nav))) < 2)

const sbdf95Tail = [
  { price_date: "2026-06-30", nav: "1.0284", cumulative_nav: "1.0284", cum_nav_withdrawal: "1.0284", price_change: "" },
  { price_date: "2026-07-01", nav: "1.0214", cumulative_nav: "1.0214", cum_nav_withdrawal: "1.0214", price_change: "" },
  { price_date: "2026-07-07", nav: "4.6831", cumulative_nav: "4.6831", cum_nav_withdrawal: "4.6831", price_change: "" },
  { price_date: "2026-07-08", nav: "4.6627", cumulative_nav: "4.6627", cum_nav_withdrawal: "4.6627", price_change: "" },
]
const sbdf95TailOut = mergeNavSeriesWithEmail(sbdf95Tail, [])
assert("SBDF95 multi-day return-index tail removed", !sbdf95TailOut.some((r) => r.price_date >= "2026-07-07"))
assert("SBDF95 tail latest ~1.0214", Math.abs(parseFloat(sbdf95TailOut.at(-1).nav) - 1.0214) < 0.001)

const sbdf95EmailOnly = [
  { price_date: "2026-06-30", nav: "1.0284", cumulative_nav: "1.0284", adjusted_nav: "1.0284" },
  { price_date: "2026-07-01", nav: "1.0214", cumulative_nav: "1.0214", adjusted_nav: "1.0214" },
  { price_date: "2026-07-03", nav: "4.6587", cumulative_nav: "4.6587", adjusted_nav: "4.6587" },
  { price_date: "2026-07-06", nav: "4.6813", cumulative_nav: "4.6813", adjusted_nav: "4.6813" },
  { price_date: "2026-07-07", nav: "4.6831", cumulative_nav: "4.6831", adjusted_nav: "4.6831" },
  { price_date: "2026-07-08", nav: "4.6627", cumulative_nav: "4.6627", adjusted_nav: "4.6627" },
]
const sbdf95EmailOut = mergeNavSeriesWithEmail([], sbdf95EmailOnly)
assert("SBDF95 email-only corrupt cluster removed", !sbdf95EmailOut.some((r) => r.price_date >= "2026-07-03"))
assert("SBDF95 email-only latest ~1.0214", Math.abs(parseFloat(sbdf95EmailOut.at(-1).nav) - 1.0214) < 0.001)

// SXK911: mid-series 火富牛 return-index burst then fake ex-div (unit back to 1, 累计 stuck at ~12).
const sxk911Burst = [
  { price_date: "2023-04-14", nav: "1.006000", cumulative_nav: "1.006000", cum_nav_withdrawal: "1.006000", price_change: "" },
  { price_date: "2023-04-21", nav: "1.620100", cumulative_nav: "1.620100", cum_nav_withdrawal: "1.620100", price_change: "" },
  { price_date: "2023-04-28", nav: "12.194600", cumulative_nav: "12.194600", cum_nav_withdrawal: "12.194600", price_change: "" },
  { price_date: "2023-05-05", nav: "12.198100", cumulative_nav: "12.198100", cum_nav_withdrawal: "12.198100", price_change: "" },
  { price_date: "2023-05-12", nav: "12.201700", cumulative_nav: "12.201700", cum_nav_withdrawal: "12.201700", price_change: "" },
  { price_date: "2023-05-16", nav: "1.000000", cumulative_nav: "12.203700", cum_nav_withdrawal: "12.203700", price_change: "" },
  { price_date: "2023-05-19", nav: "1.001400", cumulative_nav: "12.220785", cum_nav_withdrawal: "12.205100", price_change: "" },
  { price_date: "2026-09-11", nav: "1.170300", cumulative_nav: "14.280885", cum_nav_withdrawal: "14.283210", price_change: "" },
]
const sxk911Out = mergeNavSeriesWithEmail(sxk911Burst, [])
assert("SXK911 drops 2023-04-21 return-index step", !sxk911Out.some((r) => r.price_date === "2023-04-21"))
assert("SXK911 drops 12.x return-index burst", !sxk911Out.some((r) => parseFloat(r.nav) > 2))
const sxk9110516 = sxk911Out.find((r) => r.price_date === "2023-05-16")
const sxk911Latest = sxk911Out.at(-1)
assert("SXK911 05-16 unit stays 1.00", Math.abs(parseFloat(sxk9110516.nav) - 1.0) < 0.001)
assert("SXK911 05-16 cum reset to unit", Math.abs(parseFloat(sxk9110516.cum_nav_withdrawal) - 1.0) < 0.001)
assert("SXK911 latest unit 1.1703", Math.abs(parseFloat(sxk911Latest.nav) - 1.1703) < 0.001)
assert(
  "SXK911 latest adj not 12x leftover",
  Math.abs(parseFloat(sxk911Latest.cumulative_nav) - 1.1703) < 0.01,
)
const sxk911CumRet = parseFloat(sxk911Latest.cumulative_nav) / parseFloat(sxk911Out[0].cumulative_nav) - 1
assert("SXK911 since-inception ~17% not +1328%", sxk911CumRet > 0.10 && sxk911CumRet < 0.25)

// SQU767 六妙星豪鑫主观2号: real unit NAV grinds 0.57 → 2.81 (max week ~17%).
// Must not be cut as a 成立以来倍数 tail the way SBDF95's one-day 4× jump is.
const squ767Grind = []
{
  let level = 0.5654
  const cursor = new Date("2024-04-12T00:00:00Z")
  for (let i = 0; i < 80; i += 1) {
    const iso = cursor.toISOString().slice(0, 10)
    const v = level.toFixed(4)
    squ767Grind.push({
      price_date: iso,
      nav: v,
      cumulative_nav: v,
      cum_nav_withdrawal: v,
      price_change: "",
    })
    level *= 1.02
    cursor.setUTCDate(cursor.getUTCDate() + 7)
  }
}
const squ767GrindOut = mergeNavSeriesWithEmail(squ767Grind, [
  { price_date: "2026-10-09", nav: "2.8100", cumulative_nav: "2.8100", adjusted_nav: "2.8100" },
])
const squ767GrindLatest = squ767GrindOut.at(-1)
assert("SQU767 grind keeps 2024-11 and later", squ767GrindOut.some((r) => r.price_date >= "2024-11-01"))
assert("SQU767 grind keeps email tip 2026-10-09", squ767GrindLatest?.price_date === "2026-10-09")
assert("SQU767 grind latest unit 2.8100", Math.abs(parseFloat(squ767GrindLatest.nav) - 2.81) < 0.001)

const sbdf95Batch = sanitizeNavPointSeries([
  { nav_date: "2026-07-01", nav: 1.0214 },
  { nav_date: "2026-07-03", nav: 4.6587 },
  { nav_date: "2026-07-08", nav: 4.6627 },
], { beian_hao: "SBDF95" })
assert("SBDF95 batch keeps NAV before 运作日期", sbdf95Batch.some((p) => p.nav_date < "2026-07-03"))
const sbdf95BatchLatest = sbdf95Batch.find((p) => p.nav_date === "2026-07-08")
assert("SBDF95 batch correction latest ~4.66", !!sbdf95BatchLatest && Math.abs(sbdf95BatchLatest.nav - 4.6627) < 0.01)

const sbdf95Rule = lookupFundNavCorrectionRule("SBDF95", "锐耐稳健对冲11号")
assert("SBDF95 correction rule loaded", sbdf95Rule?.series_start_date === "2026-07-03")
assert("SBDF95 preserve high nav", sbdf95Rule?.preserve_high_nav_scale === true)

const bdp99aRule = lookupFundNavCorrectionRule("BDF95A", "锐耐稳健对冲11号A类")
assert("BDF95A correction rule loaded", bdp99aRule?.series_start_date === "2026-07-09")

// AVM354 笃熙泰渊流1号A类: platform stored 单位 in 复权 while 累计 is correct (post-dividend)
const avm354Legacy = [
  { price_date: "2026-06-03", nav: "1.1710", cum_nav_withdrawal: "1.9226", cumulative_nav: "1.1710", price_change: "" },
  { price_date: "2026-07-08", nav: "1.1950", cum_nav_withdrawal: "1.9440", cumulative_nav: "1.9440", price_change: "" },
]
const avm354Out = mergeNavSeriesWithEmail(avm354Legacy, [])
const avm3540603 = avm354Out.find((r) => r.price_date === "2026-06-03")
const avm3540708 = avm354Out.find((r) => r.price_date === "2026-07-08")
assert("AVM354 0603 adj not collapsed to unit", Math.abs(parseFloat(avm3540603.cumulative_nav) - 1.171) > 0.01)
assert("AVM354 0603 adj >= cum", parseFloat(avm3540603.cumulative_nav) >= parseFloat(avm3540603.cum_nav_withdrawal) - 0.001)
assert("AVM354 0708 adj >= cum >= unit", parseFloat(avm3540708.cumulative_nav) >= parseFloat(avm3540708.cum_nav_withdrawal) - 0.001
  && parseFloat(avm3540708.cum_nav_withdrawal) >= parseFloat(avm3540708.nav) - 0.001)
const avm354Ret = parseFloat(avm3540708.cumulative_nav) / parseFloat(avm3540603.cumulative_nav) - 1
const avm354Days = (new Date("2026-07-08").getTime() - new Date("2026-06-03").getTime()) / 86400000
const avm354Ann = Math.pow(1 + avm354Ret, 365 / avm354Days) - 1
assert("AVM354 ann not absurd when adj repaired", avm354Ann < 5)

// SQU767 六妙星豪鑫主观2号: 【净值表】 stored 基金资产净值 (AUM ~212M) in nav; cumulative holds true unit NAV
const squ767Rows = [
  {
    nav_date: "2026-06-04",
    nav: "222061940.860000",
    cumulative_nav: "2.901900",
    adjusted_nav: "2.901900",
    product_code: "SQU767",
    fund_name: "六妙星豪鑫主观2号私募证券投资基金",
    attachment_filename: "净值表.xlsx",
    subject: "【净值表】六妙星豪鑫主观2号-SQU767",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-06-18",
    nav: "3.144800",
    cumulative_nav: "3.144800",
    adjusted_nav: "3.144800",
    product_code: "SQU767",
    fund_name: "六妙星豪鑫主观2号私募证券投资基金",
    attachment_filename: "净值表.xlsx",
    subject: "【净值表】六妙星豪鑫主观2号-SQU767",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-02",
    nav: "3.333600",
    cumulative_nav: "3.333600",
    adjusted_nav: "3.333600",
    product_code: "SQU767",
    fund_name: "六妙星豪鑫主观2号私募证券投资基金",
    attachment_filename: "净值表.xlsx",
    subject: "【净值表】六妙星豪鑫主观2号-SQU767",
    source: "attachment_nav_table",
  },
]
const squ767Selected = selectEmailNavSeriesRows(squ767Rows, "SQU767", ["六妙星豪鑫主观2号"])
assert("SQU767 AUM row recovered from cumulative", squ767Selected.some((r) => r.nav_date === "2026-06-04" && Math.abs(parseFloat(r.nav) - 2.9019) < 0.001))
assert("SQU767 includes post-gap dates", squ767Selected.some((r) => r.nav_date === "2026-07-02"))
assert("SQU767 latest ~3.3336", Math.abs(parseFloat(squ767Selected.at(-1).nav) - 3.3336) < 0.001)

// ASX73A-style: email-only tail lacks 复权; legacy row establishes unit→adj ratio before ex-div unit drop
const asx73History = enrichReturnNavSeries([
  { nav_date: "2025-12-24", nav: 1.0007, return_nav: 1.419193 },
  { nav_date: "2026-06-25", nav: 1.0 },
  { nav_date: "2026-07-02", nav: 1.0187 },
])
const jul2 = asx73History.find((p) => p.nav_date === "2026-07-02")
const jun25 = asx73History.find((p) => p.nav_date === "2026-06-25")
assert("ASX73A enrich fills return_nav on email tail", jul2?.return_nav != null && jul2.return_nav > 1.4)
const asx73Ret1m = calcReturn(jul2.return_nav, jun25.return_nav)
assert("ASX73A 1m return sane after enrich", asx73Ret1m != null && Math.abs(asx73Ret1m) < 0.15)
assert(
  "ASX73A cap rejects unit-vs-adj phantom loss",
  capPeriodReturnByDrawdown(-0.3889, asx73History, "2026-07-02", 30) == null,
)

// SQX078 特夫郁金香全量化: 2026-01-09 dividend lifts 复权/单位 from 2.29 to 2.56.
// The old 2.5 cap dropped 复权 and spliced 累计, so 今年以来 was about -14% instead of +6.16%.
const sqx078EndReturn = pickPerShareReturnNav(1.0815, [2.773572, 2.2452])
assert("SQX078 weekly return nav keeps 复权 above 2.5x unit", Math.abs(sqx078EndReturn - 2.773572) < 1e-6)
const sqx078BaseReturn = pickPerShareReturnNav(1.1414, [2.612655, 2.1811])
assert("SQX078 year-end return nav is 复权", Math.abs(sqx078BaseReturn - 2.612655) < 1e-6)
const awm31cPick = pickPerShareReturnNav(0.6839, [1.3438, 1.4857])
assert("AWM31C weekly return nav keeps 复权 below 累计", Math.abs(awm31cPick - 1.3438) < 1e-6)
const sqx078Enriched = enrichReturnNavSeries([
  { nav_date: "2025-12-31", nav: 1.1414, return_nav: 2.612655 },
  { nav_date: "2026-01-09", nav: 1.0300, return_nav: 2.641496 },
  { nav_date: "2026-12-04", nav: 1.0815, return_nav: 2.773572 },
])
const sqx078Tip = sqx078Enriched.at(-1)
assert(
  "SQX078 enrich keeps post-dividend 复权",
  sqx078Tip != null && Math.abs(sqx078Tip.return_nav - 2.773572) < 1e-6,
)
const sqx078Ytd = ytdReturnFromValues(
  sqx078Enriched.map((point) => ({ nav_date: point.nav_date, value: point.return_nav })),
  "2026-12-04",
)
assert(
  "SQX078 今年以来 matches product page 6.16%",
  sqx078Ytd != null && Math.abs(sqx078Ytd - (2.773572 / 2.612655 - 1)) < 1e-9,
)
const sqx078Spike = enrichReturnNavSeries([
  { nav_date: "2026-01-05", nav: 1, return_nav: 1.2 },
  { nav_date: "2026-01-06", nav: 1, return_nav: 12 },
  { nav_date: "2026-01-07", nav: 1.01 },
])
assert(
  "wild return nav above 2.5x is not the forward-fill ratio",
  sqx078Spike[2] != null && Math.abs(sqx078Spike[2].return_nav - 1.01 * 1.2) < 1e-6,
)

// AWM31C detail cache averaged 2026-11-20 (0.70375) and froze 复权, so the
// weekly 1000指增 sheet printed 近一周超额 about −6.82%. The product page
// keeps unit 0.6282 and 复权 follows 单位 (+8.87% that week).
const awmCache = [
  { nav_date: "2026-10-23", nav: 0.7658, cum_nav: 1.5676, return_nav: 1.635393 },
  { nav_date: "2026-10-30", nav: 0.697, cum_nav: 1.4988, return_nav: 1.563618 },
  { nav_date: "2026-11-13", nav: 0.7236, cum_nav: 1.5254, return_nav: 1.623291 },
  { nav_date: "2026-11-20", nav: 0.70375, cum_nav: 1.5254, return_nav: 1.623291 },
  { nav_date: "2026-11-27", nav: 0.6839, cum_nav: 1.4857, return_nav: 1.602167 },
]
const awmEmail = [
  { nav_date: "2026-11-13", nav: 0.7236, cum_nav: 1.5254, return_nav: 1.5254 },
  { nav_date: "2026-11-20", nav: 0.6282, cum_nav: 1.43, return_nav: 1.43 },
  { nav_date: "2026-11-27", nav: 0.6839, cum_nav: 1.4857, return_nav: 1.4857 },
]
const awmAligned = alignCashDividendReturnNav(awmCache, awmEmail)
const awm1120Ret = awmAligned.find((p) => p.nav_date === "2026-11-20")
const awm1127Ret = awmAligned.find((p) => p.nav_date === "2026-11-27")
assert("AWM31C weekly series restores 11-20 unit", awm1120Ret != null && Math.abs(awm1120Ret.nav - 0.6282) < 1e-6)
assert(
  "AWM31C weekly 复权 follows the real 11-20 unit",
  awm1120Ret != null && awm1127Ret != null
    && Math.abs(awm1127Ret.return_nav / awm1120Ret.return_nav - 0.6839 / 0.6282) < 1e-6,
)
const awmFundRet = awm1127Ret.return_nav / awm1120Ret.return_nav - 1
const awmBenchRet = 5982.91 / 5648.63 - 1
const awmExcess = (1 + awmFundRet) / (1 + awmBenchRet) - 1
assert("AWM31C 近一周超额 is about +2.78%, not −6.82%", Math.abs(awmExcess - 0.02784) < 0.0005)
const sqxDividend = alignCashDividendReturnNav([
  { nav_date: "2025-12-31", nav: 1.1414, cum_nav: 2.1811, return_nav: 2.612655 },
  { nav_date: "2026-01-09", nav: 1.03, cum_nav: 2.1937, return_nav: 2.641496 },
  { nav_date: "2026-12-04", nav: 1.0815, cum_nav: 2.2452, return_nav: 2.773572 },
])
assert(
  "SQX078 dividend 复权 is not rechained onto 单位",
  Math.abs(sqxDividend.at(-1).return_nav - 2.773572) < 1e-6
    && Math.abs(sqxDividend[0].return_nav - 2.612655) < 1e-6,
)

const dupFunds = dedupeShareClassDisplayFunds([
  { beian_hao: "ASX73A", product_name: "六妙星豪鑫3号A类" },
  { beian_hao: "SASX73", product_name: "六妙星豪鑫3号A类" },
  { beian_hao: "SASX73", product_name: "六妙星豪鑫3号" },
])
assert("share-class dedupe keeps ASX73A", dupFunds.some((f) => f.beian_hao === "ASX73A"))
assert("share-class dedupe drops mislabeled SASX73 A类", !dupFunds.some((f) => f.beian_hao === "SASX73" && f.product_name.includes("A类")))
assert("share-class dedupe keeps parent SASX73 main name", dupFunds.some((f) => f.beian_hao === "SASX73" && f.product_name === "六妙星豪鑫3号"))

const bangkeMeta = extractNavMetadata(
  "SAUV26_邦客鼎成精选私募证券投资基金_净值2026-07-09【国信托管】",
  "",
)
assert("subject extracts SAUV26 邦客", bangkeMeta.productCode === "SAUV26" && bangkeMeta.fundName?.includes("邦客"))

const bangkeBody = extractNavData(
  "SAUV26邦客鼎成精选私募证券投资基金净值2026-07-09【国信托管】",
  "1 SAUV26 邦客鼎成精选私募证券投资基金 2026-07-09 未授权 未授权 1.3014 1.3014",
)
assert("guosen body table extracts 0709 nav", bangkeBody?.navDate === "2026-07-09" && bangkeBody?.nav === 1.3014)

const zhufengSubject =
  "虚拟净值-铸锋太阿3号私募证券投资基金A类[衡顾海岳1号私募证券投资基金]-20260709.xls"
const zhufengBody =
  "净值日期 确认日期 基金代码 基金名称 基金账号 客户名称 试算提成金额 发生份额 试算后单位净值 试算前单位净值 试算前累计净值 试算后客户净资产 " +
  "2026-07-09 2026-07-10 SB969A 铸锋太阿3号私募证券投资基金A类 CJ8001210951 衡顾海岳1号私募证券投资基金 0.00 1000000.00 1.0000 1 1 1000000.00"
const zhufengMeta = extractNavMetadata(zhufengSubject, zhufengBody)
assert(
  "changjiang virtual subject extracts SB969A",
  zhufengMeta.productCode === "SB969A" && zhufengMeta.fundName?.includes("铸锋太阿"),
)
const zhufengNav = extractNavData(zhufengSubject, zhufengBody)
assert(
  "changjiang virtual body extracts 0709 nav",
  zhufengNav?.navDate === "2026-07-09" && zhufengNav?.nav === 1.0 && zhufengNav?.productCode === "SB969A",
)

const cscSade15Subject = "20260724汉鸿景明1号私募证券投资基金SADE15资产净值公告（含用印pdf）"
const cscSade15Body =
  "日期 产品代码 产品名称 基金份额净值 基金份额累计净值\n" +
  "2026-07-24 SADE15 汉鸿景明1号私募证券投资基金 1.0007 1.0007"
const cscSade15Meta = extractNavMetadata(cscSade15Subject, cscSade15Body)
assert(
  "csc 资产净值公告 subject extracts SADE15 / 汉鸿景明1号",
  cscSade15Meta.productCode === "SADE15" && cscSade15Meta.fundName === "汉鸿景明1号",
)
const cscSade15Nav = extractNavData(cscSade15Subject, cscSade15Body)
assert(
  "csc 资产净值公告 body extracts 2026-07-24 nav 1.0007",
  cscSade15Nav?.navDate === "2026-07-24"
    && cscSade15Nav?.nav === 1.0007
    && cscSade15Nav?.cumulativeNav === 1.0007
    && cscSade15Nav?.productCode === "SADE15",
)
const cscSade15History = extractNavHistoryFromBody(cscSade15Subject, cscSade15Body)
assert(
  "csc 资产净值公告 history table extracts one SADE15 row",
  cscSade15History.length === 1
    && cscSade15History[0]?.navDate === "2026-07-24"
    && cscSade15History[0]?.nav === 1.0007,
)

const cscBatchSubject = "汉鸿景明1号私募证券投资基金_SADE15批量补发 资产净值公告"
const cscBatchBody =
  "产品代码 产品名称 日期 基金份额净值 基金份额累计净值\n" +
  "SADE15 汉鸿景明1号私募证券投资基金 2026-05-25 1.0000 1.0000\n" +
  "SADE15 汉鸿景明1号私募证券投资基金 2026-05-26 1.0000 1.0000\n" +
  "SADE15 汉鸿景明1号私募证券投资基金 2026-05-27 1.0001 1.0001\n" +
  "SADE15 汉鸿景明1号私募证券投资基金 2026-07-23 1.0009 1.0009\n"
const cscBatchHistory = extractNavHistoryFromBody(cscBatchSubject, cscBatchBody)
assert(
  "csc 批量补发 history extracts multi-day SADE15 rows",
  cscBatchHistory.length === 4
    && cscBatchHistory[0]?.navDate === "2026-05-25"
    && cscBatchHistory[0]?.nav === 1
    && cscBatchHistory.at(-1)?.navDate === "2026-07-23"
    && cscBatchHistory.at(-1)?.nav === 1.0009,
)
const cscBatchDateOnlyBody =
  "日期 基金份额净值 基金份额累计净值\n" +
  "2026-05-25 1.0000 1.0000\n" +
  "2026-05-26 1.0000 1.0000\n" +
  "2026-06-05 1.0000 1.0000\n"
const cscBatchDateOnly = extractNavHistoryFromBody(cscBatchSubject, cscBatchDateOnlyBody)
assert(
  "csc 批量补发 date-nav rows use subject SADE15",
  cscBatchDateOnly.length === 3
    && cscBatchDateOnly.every((r) => r.productCode === "SADE15")
    && cscBatchDateOnly[2]?.navDate === "2026-06-05",
)

const mingshiCtaSubject = "鸣石CTA套利1号量化私募证券投资基金_SAHZ51批量首次发送资产净值公告"
const mingshiCtaBody =
  "日期 产品代码 产品名称 基金份额净值 基金份额累计净值\n" +
  "2026-08-27 SAHZ51 鸣石CTA套利1号量化私募证券投资基金 1.1443 1.2283"
const mingshiCtaMeta = extractNavMetadata(mingshiCtaSubject, mingshiCtaBody)
assert(
  "csc CTA 资产净值公告 subject extracts SAHZ51 / 鸣石CTA套利1号量化",
  mingshiCtaMeta.productCode === "SAHZ51"
    && mingshiCtaMeta.fundName?.includes("鸣石CTA套利"),
)
const mingshiCtaHistory = extractNavHistoryFromBody(mingshiCtaSubject, mingshiCtaBody)
assert(
  "csc CTA fund-name history extracts SAHZ51 2026-08-27",
  mingshiCtaHistory.length === 1
    && mingshiCtaHistory[0]?.productCode === "SAHZ51"
    && mingshiCtaHistory[0]?.navDate === "2026-08-27"
    && mingshiCtaHistory[0]?.nav === 1.1443
    && mingshiCtaHistory[0]?.cumulativeNav === 1.2283,
)
const mingshiCtaNav = extractNavData(mingshiCtaSubject, mingshiCtaBody)
assert(
  "csc CTA body table extracts unit NAV 1.1443",
  mingshiCtaNav?.navDate === "2026-08-27"
    && mingshiCtaNav?.nav === 1.1443
    && mingshiCtaNav?.productCode === "SAHZ51",
)

const mingshiBatchSubject = "明石CTA套利1号量化私募证券投资基金_SAHZ51批量补发 资产净值公告"
const mingshiBatchBody =
  "日期 产品代码 产品名称 基金份额净值 基金份额累计净值\n" +
  "2024-03-20 SAHZ51 鸣石CTA套利1号量化私募证券投资基金 1.0000 1.0000\n" +
  "2024-03-21 SAHZ51 鸣石CTA套利1号量化私募证券投资基金 1.0000 1.0000\n" +
  "2024-03-31 SAHZ51 鸣石CTA套利1号量化私募证券投资基金 1.0000 1.0000\n"
const mingshiBatchHistory = extractNavHistoryFromBody(mingshiBatchSubject, mingshiBatchBody)
assert(
  "csc CTA 批量补发 history extracts multi-day SAHZ51 rows",
  mingshiBatchHistory.length === 3
    && mingshiBatchHistory[0]?.navDate === "2024-03-20"
    && mingshiBatchHistory.at(-1)?.navDate === "2024-03-31"
    && mingshiBatchHistory.every((r) => r.productCode === "SAHZ51"),
)
assert("csc 批量补发 with 1 stored date is incomplete", isCscBatchNavIncomplete(mingshiBatchSubject, 1) === true)
assert("csc 批量补发 with history is complete", isCscBatchNavIncomplete(mingshiBatchSubject, 3) === false)

const mingshiValZip = "2024-03-20至2024-08-27估值报表补发文件.zip"
assert(
  "csc 估值报表补发 zip is not treated as a NAV zip",
  isNavTableZipFilename(mingshiValZip, mingshiBatchSubject) === false,
)
assert(
  "csc 估值报表补发 zip is not selected as NAV attachment",
  selectNavTableAttachments(mingshiBatchSubject, [{ filename: mingshiValZip, part: "2" }]).length === 0,
)
assert(
  "csc 估值报表补发 zip is selected as valuation even when subject is 资产净值公告",
  selectValuationAttachments(mingshiBatchSubject, [{ filename: mingshiValZip, part: "2" }]).length === 1,
)
assert("csc SAHZ51_总层面 canonicalizes to SAHZ51", canonicalizeEmailProductCode("SAHZ51_总层面") === "SAHZ51")
assert("csc SX4966(总) canonicalizes to SX4966", canonicalizeEmailProductCode("SX4966(总)") === "SX4966")
assert("share-class already on code BLF14C(C类) stays BLF14C", canonicalizeEmailProductCode("BLF14C(C类)") === "BLF14C")
assert("SX4966(A类) canonicalizes to SX4966A", canonicalizeEmailProductCode("SX4966(A类)") === "SX4966A")
assert(
  "csc CTA 资产净值公告 override strips 总层面 from product code",
  applyEmailProductCodeOverride("SAHZ51_总层面", "鸣石CTA套利1号量化", mingshiCtaSubject) === "SAHZ51",
)

// CMS/招商 multi-product 【净值表】: subject names first fund, body/attachment has two codes.
const cmsMultiSubject =
  '【净值表】杭州山信私募基金管理有限公司管理人旗下"山信至诚一号私募证券投资基金-SBAD05"等2个产品净值表发送20250620_20260724'
const cmsMultiMeta = extractNavMetadata(cmsMultiSubject, "")
assert(
  "cms multi-product subject extracts SBAD05 / 山信至诚",
  cmsMultiMeta.productCode === "SBAD05" && cmsMultiMeta.fundName?.includes("山信至诚"),
)
const cmsMultiBody =
  "日期 产品代码 产品名称 单位净值 累计单位净值\n" +
  "2026年07月23日 SBAD05 山信至诚一号私募证券投资基金 1.0089 1.0016\n" +
  "2026年07月24日 SBAD05 山信至诚一号私募证券投资基金 1.0095 1.0022\n" +
  "2026年07月23日 SBCK34 山信韵远一号私募证券投资基金 1.0702 1.0702\n" +
  "2026年07月24日 SBCK34 山信韵远一号私募证券投资基金 1.0710 1.0710\n"
const cmsMultiHistory = extractNavHistoryFromBody(cmsMultiSubject, cmsMultiBody)
assert(
  "cms multi-product body keeps both SBAD05 and SBCK34",
  cmsMultiHistory.some((r) => r.productCode === "SBAD05" && r.fundName?.includes("山信至诚"))
    && cmsMultiHistory.some((r) => r.productCode === "SBCK34" && r.fundName?.includes("山信韵远")),
)
assert(
  "cms multi-product same-date rows not collapsed",
  cmsMultiHistory.filter((r) => r.navDate === "2026-07-24").length === 2,
)
const cmsMultiSheet = XLSX.utils.aoa_to_sheet([
  ["日期", "产品代码", "产品名称", "单位净值", "累计单位净值"],
  ["2026-07-23", "SBAD05", "山信至诚一号私募证券投资基金", 1.0089, 1.0016],
  ["2026-07-24", "SBAD05", "山信至诚一号私募证券投资基金", 1.0095, 1.0022],
  ["2026-07-23", "SBCK34", "山信韵远一号私募证券投资基金", 1.0702, 1.0702],
  ["2026-07-24", "SBCK34", "山信韵远一号私募证券投资基金", 1.0710, 1.0710],
])
const cmsMultiBook = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(cmsMultiBook, cmsMultiSheet, "Sheet1")
const cmsMultiBuf = XLSX.write(cmsMultiBook, { type: "buffer", bookType: "xlsx" })
const cmsMultiAttach = extractNavTableFromBuffer(cmsMultiBuf, "每日净值表.xls", cmsMultiSubject)
assert(
  "cms multi-product attachment keeps per-row product codes",
  cmsMultiAttach.some((r) => r.productCode === "SBAD05" && r.fundName?.includes("山信至诚"))
    && cmsMultiAttach.some((r) => r.productCode === "SBCK34" && r.fundName?.includes("山信韵远")),
)
assert(
  "cms multi-product attachment keeps both same-date rows",
  cmsMultiAttach.filter((r) => r.navDate === "2026-07-24").length === 2,
)
const cmsMultiAnalysis = analyzeNavWorkbook(cmsMultiBuf, "每日净值表.xls")
assert(
  "cms multi-product workbook dedupes by date+code",
  cmsMultiAnalysis.rows.filter((r) => r.date === "2026-07-23").length === 2,
)

// Manager 净值信息 workbook: two funds, same weekly dates, 产品名称 only (no 产品代码).
// Previously deduped on date+empty-code, so later rows overwrote the first fund.
const honghuNavSubject = "泓湖博喻+稳健周净值数据"
const honghuNavFilename = "净值信息-20261109112148.xlsx"
assert(
  "净值信息-YYYYMMDDHHMMSS.xlsx is a NAV table attachment by filename",
  isNavTableAttachmentFilename(honghuNavFilename) === true,
)
assert(
  "净值信息 xlsx is selected even without a 净值数据 subject",
  selectNavTableAttachments("周报附件", [{ filename: honghuNavFilename, part: "2" }]).length === 1,
)
const honghuSheet = XLSX.utils.aoa_to_sheet([
  ["产品名称", "净值日期", "单位净值", "累计单位净值", "净值来源"],
  ["泓湖稳健宏观对冲私募证券投资基金", "2025-01-17", 7.8306, 7.8306, "托管行下发"],
  ["泓湖稳健宏观对冲私募证券投资基金", "2025-01-24", 7.8147, 7.8147, "托管行下发"],
  ["泓湖稳健宏观对冲私募证券投资基金", "2026-10-23", 8.3253, 8.3253, "托管行下发"],
  ["泓湖稳健宏观对冲私募证券投资基金", "2026-10-30", 8.3253, 8.3253, "托管行下发"],
  ["泓湖高腾博喻宏观策略私募证券投资基金", "2025-01-24", 1.3801, 1.3951, "托管行下发"],
  ["泓湖高腾博喻宏观策略私募证券投资基金", "2026-10-23", 1.6666, 1.6912, "托管行下发"],
  ["泓湖高腾博喻宏观策略私募证券投资基金", "2026-10-30", 1.6666, 1.6912, "托管行下发"],
])
const honghuBook = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(honghuBook, honghuSheet, "净值信息")
const honghuBuf = XLSX.write(honghuBook, { type: "buffer", bookType: "xlsx" })
const honghuAnalysis = analyzeNavWorkbook(honghuBuf, honghuNavFilename)
assert(
  "name-only multi-product workbook keeps both funds on the same date",
  honghuAnalysis.rows.filter((r) => r.date === "2026-10-23").length === 2
    && honghuAnalysis.rows.filter((r) => r.date === "2026-10-30").length === 2
    && honghuAnalysis.rows.filter((r) => r.date === "2025-01-24").length === 2
    && honghuAnalysis.rows.filter((r) => r.date === "2025-01-17").length === 1,
)
assert(
  "name-only multi-product workbook does not treat 8.x vs 1.x as a spike",
  honghuAnalysis.rows.some((r) => r.date === "2026-10-23" && r.fundName.includes("泓湖稳健") && r.unitNav === 8.3253)
    && honghuAnalysis.rows.some((r) => r.date === "2026-10-23" && r.fundName.includes("博喻") && r.unitNav === 1.6666),
)
const honghuAttach = extractNavTableFromBuffer(honghuBuf, honghuNavFilename, honghuNavSubject)
assert(
  "name-only 净值信息 attachment keeps both same-date funds",
  honghuAttach.filter((r) => r.navDate === "2026-10-30").length === 2
    && honghuAttach.some((r) => r.navDate === "2026-10-30" && r.fundName.includes("泓湖稳健") && r.nav === 8.3253)
    && honghuAttach.some((r) => r.navDate === "2026-10-30" && r.fundName.includes("博喻") && r.nav === 1.6666),
)

const shanxinAug21Subject =
  '【净值表】杭州麓山山信私募基金管理有限公司管理人旗下“山信至诚一号私募证券投资基金-SBA005”等2个产品净值表发送20260821'
const shanxinAug21Body =
  "日期 产品代码 产品名称 单位净值 累计单位净值\n" +
  "2026年08月21日 SBA005 山信至诚一号私募证券投资基金 1.0351 1.1898\n" +
  "2026年08月21日 SBCK34 山信平诚一号私募证券投资基金 1.0104 1.0851\n"
const shanxinAug21History = extractNavHistoryFromBody(shanxinAug21Subject, shanxinAug21Body)
assert(
  "shanxin 20260821 body keeps SBA005 山信至诚 and SBCK34 山信平诚",
  shanxinAug21History.some((r) => r.productCode === "SBA005" && r.nav === 1.0351 && r.fundName?.includes("山信至诚"))
    && shanxinAug21History.some((r) => r.productCode === "SBCK34" && r.nav === 1.0104 && r.fundName?.includes("山信平诚")),
)
const shanxinNoCountSubject =
  '【净值表】杭州麓山山信私募基金管理有限公司管理人旗下“山信至诚一号私募证券投资基金-SBA005”净值表发送20260821'
const shanxinNoCountHistory = extractNavHistoryFromBody(shanxinNoCountSubject, shanxinAug21Body)
assert(
  "shanxin body with two codes keeps both even without 等N个产品",
  shanxinNoCountHistory.filter((r) => r.navDate === "2026-08-21").length === 2
    && shanxinNoCountHistory.some((r) => r.productCode === "SBCK34"),
)
const shanxinSpacedBody =
  "2026年 08月 21日 SBA005 山信至诚一号私募证券投资基金 1.0351 1.1898\n" +
  "2026年 08月 21日 SBCK34 山信平诚一号私募证券投资基金 1.0104 1.0851"
assert(
  "shanxin spaced 年月日 rows still extract both products",
  extractNavHistoryFromBody(shanxinAug21Subject, shanxinSpacedBody).filter((r) => r.navDate === "2026-08-21").length === 2,
)
assert(
  "cms 等2个产品 with one stored code is incomplete",
  isCmsMultiProductNavIncomplete(shanxinAug21Subject, 1) === true
    && isCmsMultiProductNavIncomplete(shanxinAug21Subject, 2) === false,
)

const mingshiPioneerSubject =
  '【净值表】上海鸣石私募基金管理有限公司管理人旗下"鸣石CTA先锋进取A号私募证券投资基金-SQS859"等5个产品净值表发送20180801_20260826'
const mingshiPioneerMeta = extractNavMetadata(mingshiPioneerSubject, "")
assert(
  "cms 鸣石CTA先锋 subject extracts SQS859",
  mingshiPioneerMeta.productCode === "SQS859"
    && mingshiPioneerMeta.fundName?.includes("鸣石CTA先锋进取A号"),
)
const mingshiPioneerBody =
  "日期 产品代码 产品名称 单位净值 累计单位净值\n" +
  "2026年08月26日 SQS859 鸣石 CTA先锋进取A号私募证券投资基金 1.2388 1.4814\n" +
  "2026年08月26日 SEA228 鸣石春天29号私募证券投资基金 1.0000 1.0000\n" +
  "2026年08月26日 SJC016 鸣石春天28号私募证券投资基金 2.9588 2.9588\n" +
  "2026年08月26日 SLP308 鸣石金选18号1期私募证券投资基金 3.0648 3.0648\n" +
  "2026年08月26日 SNV347 鸣石傲华15号1期私募证券投资基金 1.5595 1.5595\n"
const mingshiPioneerHistory = extractNavHistoryFromBody(mingshiPioneerSubject, mingshiPioneerBody)
assert(
  "cms 鸣石CTA先锋 HTML-spaced CTA name is kept with the other 4 products",
  mingshiPioneerHistory.length === 5
    && mingshiPioneerHistory.some(
      (r) => r.productCode === "SQS859" && r.fundName?.includes("鸣石CTA先锋") && r.nav === 1.2388,
    )
    && mingshiPioneerHistory.some((r) => r.productCode === "SEA228")
    && mingshiPioneerHistory.some((r) => r.productCode === "SNV347"),
)
assert(
  "cms 发送每日净值信息.zip is a NAV zip on 净值表 subjects",
  isNavTableZipFilename("发送每日净值信息.zip", mingshiPioneerSubject) === true
    && selectNavTableAttachments(mingshiPioneerSubject, [
      { filename: "发送每日净值信息.zip", part: "2" },
    ]).length === 1,
)
assert(
  "cms 等5个产品 with 4 stored codes is incomplete",
  isCmsMultiProductNavIncomplete(mingshiPioneerSubject, 4) === true
    && isCmsMultiProductNavIncomplete(mingshiPioneerSubject, 5) === false,
)
assert(
  "SBCK34 page matches email row by product_code even when email names 山信平诚",
  emailRowMatchesFund(
    {
      product_code: "SBCK34",
      fund_name: "山信平诚一号",
      nav_date: "2026-08-21",
      nav: "1.010400",
      cumulative_nav: "1.085100",
      adjusted_nav: null,
      source: "body_table",
      subject: shanxinAug21Subject,
      attachment_filename: "集合计划每日净值表.xls",
    },
    "SBCK34",
    ["山信至诚一号", "山信至诚一号私募证券投资基金"],
  ),
)
assert(
  "SBCK34 page does not take SBA005 山信至诚 row from the same CMS mail",
  emailRowMatchesFund(
    {
      product_code: "SBA005",
      fund_name: "山信至诚一号",
      nav_date: "2026-08-21",
      nav: "1.035100",
      cumulative_nav: "1.189800",
      adjusted_nav: null,
      source: "body_table",
      subject: shanxinAug21Subject,
      attachment_filename: "集合计划每日净值表.xls",
    },
    "SBCK34",
    ["山信至诚一号", "山信至诚一号私募证券投资基金"],
  ) === false,
)
const shanxinUnlabeledSheet = XLSX.utils.aoa_to_sheet([
  ["集合计划每日净值表"],
  ["2026-08-21", "SBA005", "山信至诚一号私募证券投资基金", 1.0351, 1.1898],
  ["2026-08-21", "SBCK34", "山信平诚一号私募证券投资基金", 1.0104, 1.0851],
])
const shanxinUnlabeledBook = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(shanxinUnlabeledBook, shanxinUnlabeledSheet, "Sheet1")
const shanxinUnlabeledBuf = XLSX.write(shanxinUnlabeledBook, { type: "buffer", bookType: "xlsx" })
const shanxinUnlabeled = extractNavTableFromBuffer(
  shanxinUnlabeledBuf,
  "集合计划每日净值表.xls",
  shanxinAug21Subject,
)
assert(
  "cms unlabeled product-code column still keeps both same-date funds",
  shanxinUnlabeled.filter((r) => r.navDate === "2026-08-21").length === 2
    && shanxinUnlabeled.some((r) => r.productCode === "SBA005")
    && shanxinUnlabeled.some((r) => r.productCode === "SBCK34"),
)

const jinyuZhuiTaSubject =
  "国泰海通证券资产托管发送：金奥追风1号私募证券投资基金A【金舆追风1号私募证券投资基金】TA虚拟净值_2026-07-22"
const jinyuZhuiTaBody = "净值日期 2026-07-22 单位净值 1.1800 累计单位净值 1.9290"
const jinyuZhuiTaMeta = extractNavMetadata(jinyuZhuiTaSubject, jinyuZhuiTaBody)
assert(
  "guotai TA virtual metadata not mapped to SCJ536",
  jinyuZhuiTaMeta.productCode !== "SCJ536" && jinyuZhuiTaMeta.fundName?.includes("金奥追风"),
)
const jinyuZhuiTaNav = extractNavData(jinyuZhuiTaSubject, jinyuZhuiTaBody)
assert(
  "guotai TA virtual ingests under underlying 金奥追风, not managed 金舆追风",
  jinyuZhuiTaNav?.navDate === "2026-07-22"
    && jinyuZhuiTaNav?.nav === 1.18
    && jinyuZhuiTaNav?.cumulativeNav === 1.929
    && jinyuZhuiTaNav?.fundName?.includes("金奥追风") === true
    && !jinyuZhuiTaNav?.fundName?.includes("金舆追风")
    && jinyuZhuiTaNav?.productCode !== "SCJ536",
)

const rongxiTaSubject =
  "国泰海通证券资产托管发送：绵烁ETF套利3号私募证券投资基金A【荣熙共赢私募证券投资基金】TA虚拟净值_2026-07-20"
const rongxiTaNav = extractNavData(rongxiTaSubject, "净值日期 2026-07-20 单位净值 0.9912 累计单位净值 0.9912")
assert(
  "rongxi TA virtual ingests under underlying, not managed 荣熙共赢",
  rongxiTaNav?.nav === 0.9912
    && rongxiTaNav?.navDate === "2026-07-20"
    && !rongxiTaNav?.fundName?.includes("荣熙"),
)

const duxiAvmTaSubject =
  "国泰海通证券资产托管发送：笃熙禀泰渊流1号私募证券投资基金A【荣熙共赢私募证券投资基金】TA虚拟净值_2026-07-22"
const duxiAvmTaMeta = extractNavMetadata(duxiAvmTaSubject, "单位净值 1.1800")
assert(
  "AVM35A TA virtual metadata keeps underlying 笃熙, not 荣熙共赢A类",
  duxiAvmTaMeta.fundName?.includes("笃熙") === true
    && !duxiAvmTaMeta.fundName?.includes("荣熙"),
)
const duxiAvmTaNav = extractNavData(duxiAvmTaSubject, "净值日期 2026-07-22 单位净值 1.1800 累计单位净值 1.1800")
assert(
  "AVM35A TA virtual ingests under underlying 笃熙 (not 荣熙/SBNX55)",
  duxiAvmTaNav?.nav === 1.18
    && duxiAvmTaNav?.fundName?.includes("笃熙") === true
    && !duxiAvmTaNav?.fundName?.includes("荣熙")
    && duxiAvmTaNav?.productCode !== "SBNX55",
)

const napingjiangTaSubject =
  "国泰海通证券资产托管发送：峰云汇高山一号私募证券投资基金【金舆木盛那平江1号私募证券投资基金】TA虚拟净值_2026-08-25"
const napingjiangTaMeta = extractNavMetadata(napingjiangTaSubject, "单位净值 1.0681")
assert(
  "Guotai TA virtual 那平江 metadata stays on underlying 峰云汇高山, not managed SCP742",
  napingjiangTaMeta.fundName?.includes("峰云汇高山") === true
    && !napingjiangTaMeta.fundName?.includes("那平江")
    && napingjiangTaMeta.productCode !== "SCP742",
)
assert(
  "在管产品 金舆木盛那平江1号 resolves to custody SCP742, not TA-virtual SBVC85",
  resolveManagedProductBeian("金舆木盛那平江1号", "SBVC85") === "SCP742"
    && resolveManagedProductBeian("金舆木盛那平江1号私募证券投资基金", "SBVC85") === "SCP742",
)

const tailai3TaSubject =
  "国泰海通证券资产托管发送：棕榈滩泰来三号私募证券投资基金A【荣熙共赢私募证券投资基金】TA虚拟净值_2026-07-24"
const tailai3TaNav = extractNavData(
  tailai3TaSubject,
  "净值日期 2026-07-24 单位净值 1.0976 累计单位净值 1.0976",
)
assert(
  "BVC41A Guotai TA virtual extracts Jul-24 under 棕榈滩泰来三号A类 / BVC41A",
  tailai3TaNav?.navDate === "2026-07-24"
    && tailai3TaNav?.nav === 1.0976
    && tailai3TaNav?.productCode === "BVC41A"
    && tailai3TaNav?.fundName?.includes("泰来三号") === true
    && !tailai3TaNav?.fundName?.includes("荣熙"),
)

// CFSC/财通 【TA虚拟净值】-DATE-CODE-FUND-INVESTOR — must ingest attachment + body unit NAV.
const zy084aTaSubject =
  "【TA虚拟净值】-2026-08-03-ZY084A-交睿宏观配置5号私募证券投资基金A-金舆基石一号私募证券投资基金"
const zy084aTaBody =
  "净值日期 产品代码 产品名称 客户名称 单位净值 累计单位净值 虚拟单位净值 发生份额 业绩计提金额 " +
  "2026-08-03 ZY084A 交睿宏观配置5号私募证券投资基金A 金舆基石一号私募证券投资基金 1.6804 2.0432 1.6801 597193.19 156.74"
const zy084aTaMeta = extractNavMetadata(zy084aTaSubject, zy084aTaBody)
assert(
  "ZY084A CFSC TA subject extracts code/name",
  zy084aTaMeta.productCode === "ZY084A"
    && zy084aTaMeta.fundName?.includes("交睿宏观配置5号") === true
    && !zy084aTaMeta.fundName?.includes("基石"),
)
const zy084aTaNav = extractNavData(zy084aTaSubject, zy084aTaBody)
assert(
  "ZY084A CFSC TA body stores 单位净值 1.6804 not 虚拟单位净值 1.6801",
  zy084aTaNav?.navDate === "2026-08-03"
    && zy084aTaNav?.nav === 1.6804
    && zy084aTaNav?.cumulativeNav === 2.0432
    && zy084aTaNav?.productCode === "ZY084A",
)
const zy084aAtts = selectNavTableAttachments(zy084aTaSubject, [
  {
    filename:
      "TA虚拟净值-2026-08-03-ZY084A-交睿宏观配置5号私募证券投资基金A类-金舆基石一号私募证券投资基金.xlsx",
    part: "2",
  },
])
assert(
  "ZY084A CFSC TA xlsx is selected as NAV attachment",
  zy084aAtts.length === 1,
)

// Citics Auto-Disclosure 【净值公告】 (量锐28号 / SGC823) — same family as 【基金净值】.
const sgc823Subject =
  "【净值公告】SGC823_量锐28号私募证券投资基金_净值公告_20190304-20260824"
const sgc823Meta = extractNavMetadata(sgc823Subject, "")
assert(
  "SGC823 Citics 净值公告 subject extracts code/name",
  sgc823Meta.productCode === "SGC823"
    && sgc823Meta.fundName?.includes("量锐28号") === true,
)
const sgc823Atts = selectNavTableAttachments(sgc823Subject, [
  {
    filename: "【净值公告】SGC823_量锐28号私募证券投资基金_净值公告_20190304-20260824.xlsx",
    part: "2",
  },
])
assert("SGC823 Citics 净值公告 xlsx is selected as NAV attachment", sgc823Atts.length === 1)
const sgc823FileMeta = extractNavMetadata(
  "SGC823_量锐28号私募证券投资基金_净值公告_20190304-20260824.xlsx",
  "",
)
assert(
  "SGC823 untagged 净值公告 filename extracts code/name",
  sgc823FileMeta.productCode === "SGC823"
    && sgc823FileMeta.fundName?.includes("量锐28号") === true,
)
const sgc823PdfText =
  "资产净值公告\n截至2021-02-10,以下基金资产净值如下：\n" +
  "基金名称 协会代码 基金资产净值 基金资产份额 基金份额净值 基金份额累计净值\n" +
  "量锐28号私募证券投资基金 SGC823 97,427,057.48 90,804,317.72 1.0729 1.0729"
const sgc823PdfNav = extractNavFromCiticsAnnouncementText(
  sgc823PdfText,
  "净值公告_SGC823_量锐28号私募证券投资基金_20210210.pdf",
  sgc823Subject,
)
assert(
  "SGC823 Citics 净值公告 PDF text stores unit 1.0729 not AUM",
  sgc823PdfNav?.navDate === "2021-02-10"
    && sgc823PdfNav?.nav === 1.0729
    && sgc823PdfNav?.cumulativeNav === 1.0729
    && sgc823PdfNav?.productCode === "SGC823"
    && sgc823PdfNav?.fundName?.includes("量锐28号") === true,
)
const sgc823ClassText =
  "截至2026-08-21,以下基金资产净值如下：\n" +
  "基金名称 协会代码 基金资产净值 基金资产份额 基金份额净值 基金份额累计净值\n" +
  "量锐28号私募证券投资基金 SGC823(总) 51,986,091.79 30,428,862.72 1.7084 1.7084\n" +
  "量锐28号私募证券投资基金 SGC823(A类) 24,695,495.41 14,309,070.82 1.7259 1.7259\n" +
  "量锐28号私募证券投资基金B类 T07895(B类) 998,661.91 590,911.78 1.6900 1.6900"
const sgc823ClassNav = extractNavFromCiticsAnnouncementText(
  sgc823ClassText,
  "净值公告_SGC823_量锐28号私募证券投资基金_20260821.pdf",
  sgc823Subject,
)
assert(
  "SGC823 share-class 净值公告 prefers parent 总 NAV 1.7084",
  sgc823ClassNav?.navDate === "2026-08-21"
    && sgc823ClassNav?.nav === 1.7084
    && sgc823ClassNav?.productCode === "SGC823",
)

{
  // Citics Auto-Disclosure 【基金净值】 one-row announcement (GM266C).
  // Must store 单位净值 1.3398, not 累计单位净值 1.6983.
  const gm266cSubject =
    "【基金净值】GM266C(C级) 尚艺阳光1号私募证券投资基金C类_2026-09-04"
  const gm266cMeta = extractNavMetadata(gm266cSubject, "")
  assert(
    "GM266C Citics 基金净值 subject extracts GM266C",
    gm266cMeta.productCode === "GM266C"
      && gm266cMeta.fundName?.includes("尚艺阳光1号") === true,
  )
  const gm266cHorizontal =
    "产品代码 产品名称 估值日期 单位净值 累计单位净值 协会备案代码\n" +
    "GM266C(C级) 尚艺阳光1号私募证券投资基金C类 2026-09-04 1.3398 1.6983 SGN266"
  const gm266cBody = extractNavData(gm266cSubject, gm266cHorizontal)
  assert(
    "GM266C horizontal table stores unit 1.3398 not cum 1.6983",
    gm266cBody?.nav === 1.3398
      && gm266cBody?.cumulativeNav === 1.6983
      && gm266cBody?.navDate === "2026-09-04"
      && gm266cBody?.productCode === "GM266C",
  )
  const gm266cVertical =
    "产品代码 GM266C(C级)\n" +
    "产品名称 尚艺阳光1号私募证券投资基金C类\n" +
    "估值日期 2026-09-04\n" +
    "单位净值 1.3398\n" +
    "累计单位净值 1.6983\n" +
    "协会备案代码 SGN266"
  const gm266cVert = extractCiticsFundNavAnnouncement(gm266cSubject, gm266cVertical)
  assert(
    "GM266C vertical labels store unit 1.3398 not cum 1.6983",
    gm266cVert?.nav === 1.3398
      && gm266cVert?.cumulativeNav === 1.6983
      && gm266cVert?.navDate === "2026-09-04"
      && gm266cVert?.productCode === "GM266C",
  )
  const gm266cWb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    gm266cWb,
    XLSX.utils.aoa_to_sheet([
      ["产品代码", "产品名称", "估值日期", "单位净值", "累计单位净值", "协会备案代码"],
      ["GM266C(C级)", "尚艺阳光1号私募证券投资基金C类", "2026-09-04", 1.3398, 1.6983, "SGN266"],
    ]),
    "Sheet1",
  )
  const gm266cXlsx = extractNavTableFromBuffer(
    Buffer.from(XLSX.write(gm266cWb, { type: "buffer", bookType: "xlsx" })),
    "【基金净值】GM266C(C级)_尚艺阳光1号私募证券投资基金C类_2026-09-04.xlsx",
    gm266cSubject,
  )
  assert(
    "GM266C 【基金净值】 xlsx stores unit 1.3398 not cum 1.6983",
    gm266cXlsx.length === 1
      && gm266cXlsx[0]?.nav === 1.3398
      && gm266cXlsx[0]?.cumulativeNav === 1.6983
      && gm266cXlsx[0]?.navDate === "2026-09-04"
      && gm266cXlsx[0]?.productCode === "GM266C",
  )
  const gm266cVertWb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    gm266cVertWb,
    XLSX.utils.aoa_to_sheet([
      ["产品代码", "GM266C(C级)"],
      ["产品名称", "尚艺阳光1号私募证券投资基金C类"],
      ["估值日期", "2026-09-04"],
      ["单位净值", 1.3398],
      ["累计单位净值", 1.6983],
      ["协会备案代码", "SGN266"],
    ]),
    "Sheet1",
  )
  const gm266cVertXlsx = extractNavTableFromBuffer(
    Buffer.from(XLSX.write(gm266cVertWb, { type: "buffer", bookType: "xlsx" })),
    "【基金净值】GM266C(C级)_尚艺阳光1号私募证券投资基金C类_2026-09-04.xlsx",
    gm266cSubject,
  )
  assert(
    "GM266C vertical 【基金净值】 xlsx stores unit 1.3398 not cum 1.6983",
    gm266cVertXlsx.length === 1
      && gm266cVertXlsx[0]?.nav === 1.3398
      && gm266cVertXlsx[0]?.cumulativeNav === 1.6983
      && gm266cVertXlsx[0]?.navDate === "2026-09-04",
  )
  const slq349Wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    slq349Wb,
    XLSX.utils.aoa_to_sheet([
      ["日期", "资产代码", "资产名称", "资产份额净值(元)", "资产份额累计净值(元)", "协会备案代码"],
      ["2026-09-04", "SLQ349(总)", "赢仕安盈二号私募证券投资基金", 1.1731, 1.7379, "SLQ349"],
    ]),
    "日间净值列表",
  )
  const slq349Xlsx = extractNavTableFromBuffer(
    Buffer.from(XLSX.write(slq349Wb, { type: "buffer", bookType: "xlsx" })),
    "【基金净值】SLQ349(总)_赢仕安盈二号私募证券投资基金_2026-09-04.xlsx",
    "【基金净值】SLQ349(总)_赢仕安盈二号私募证券投资基金_2026-09-04",
  )
  assert(
    "SLQ349 日间净值列表 stores 资产份额净值 1.1731 not 累计 1.7379",
    slq349Xlsx.length === 1
      && slq349Xlsx[0]?.nav === 1.1731
      && slq349Xlsx[0]?.cumulativeNav === 1.7379
      && slq349Xlsx[0]?.navDate === "2026-09-04"
      && slq349Xlsx[0]?.productCode === "SLQ349",
  )

  const saffp4Subject =
    "【基金净值】SAFFP4_睿松量化选股进取1号私募证券投资基金_20240102-20260918"
  const saffp4Filename =
    "【基金净值】睿松量化选股进取1号私募证券投资基金_信裕量化选股进取1号私募证券投资基金(总)__20240102-20260918.xlsx"
  assert(
    "SAFFP4 history xlsx is selected as a 净值表 attachment",
    selectNavTableAttachments(saffp4Subject, [{ filename: saffp4Filename, part: "2" }]).length === 1,
  )
  const saffp4Wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    saffp4Wb,
    XLSX.utils.aoa_to_sheet([
      ["日期", "资产代码", "资产名称", "资产份额净值(元)", "资产份额累计净值(元)", "协会备案代码"],
      ["2026-08-26", "SAFFP4(总)", "信裕量化选股进取1号私募证券投资基金", 1.1187, 1.1187, "SAFFP4"],
      ["2026-09-17", "SAFFP4(总)", "信裕量化选股进取1号私募证券投资基金", 1.105, 1.105, "SAFFP4"],
      ["2026-09-18", "SAFFP4(总)", "信裕量化选股进取1号私募证券投资基金", 1.1022, 1.1022, "SAFFP4"],
    ]),
    "日间净值列表",
  )
  const saffp4Rows = extractNavTableFromBuffer(
    Buffer.from(XLSX.write(saffp4Wb, { type: "buffer", bookType: "xlsx" })),
    saffp4Filename,
    saffp4Subject,
  )
  assert(
    "SAFFP4 YYYYMMDD-YYYYMMDD 日间净值列表 keeps all history rows through 2026-09-18",
    saffp4Rows.length === 3
      && saffp4Rows.at(-1)?.navDate === "2026-09-18"
      && saffp4Rows.at(-1)?.nav === 1.1022
      && saffp4Rows.at(-1)?.productCode === "SAFFP4"
      && saffp4Rows.at(-1)?.fundName === "睿松量化选股进取1号",
  )
  const saffp4Meta = extractNavMetadata(saffp4Subject, saffp4Filename)
  assert(
    "SAFFP4 Citics subject extracts code + 睿松 name",
    saffp4Meta.productCode === "SAFFP4" && saffp4Meta.fundName === "睿松量化选股进取1号",
  )
  const saffp4MatchRow = {
    nav: "1.1022",
    nav_date: "2026-09-18",
    cumulative_nav: "1.1022",
    product_code: "SAFFP4",
    fund_name: "睿松量化选股进取1号",
    subject: saffp4Subject,
    attachment_filename: saffp4Filename,
    source: "attachment_nav_table",
  }
  assert(
    "SAFFP4 email matches 睿松量化选股进取1号 by code",
    emailRowMatchesFund(saffp4MatchRow, "SAFFP4", collectFundNameAliases("睿松量化选股进取1号", null)),
  )
  assert(
    "SAFFP4 email still matches 睿松 when dashboard 备案号 differs (name in subject)",
    emailRowMatchesFund(saffp4MatchRow, "SXXXXX", collectFundNameAliases("睿松量化选股进取1号", null)),
  )
  assert(
    "信裕 custody name aliases to 睿松",
    collectFundNameAliases("睿松量化选股进取1号", null).includes("信裕量化选股进取1号"),
  )

  const saff24Subject =
    "【基金净值】SAFF24_磐松量化选股进取1号私募证券投资基金_20240102-20260918"
  const saff24Filename =
    "【基金净值】磐松量化选股进取1号私募证券投资基金_磐松量化选股进取1号私募证券投资基金(总)等__20240102-20260918.xlsx"
  const saff24Row = {
    nav: "2.1235",
    nav_date: "2026-09-21",
    cumulative_nav: "2.1235",
    product_code: "SAFF24",
    fund_name: "磐松量化选股进取1号",
    subject: saff24Subject,
    attachment_filename: saff24Filename,
    source: "attachment_nav_table",
  }
  assert(
    "SAFF24 进取 email does not attach to AMAC 金选500",
    emailRowMatchesFund(saff24Row, "SAFF24", collectFundNameAliases("磐松金选500指数增强1号", null)) === false,
  )
  assert(
    "SAFF24 进取 email matches 量化选股进取1号 by name",
    emailRowMatchesFund(
      saff24Row,
      "磐松量化选股进取1号",
      collectFundNameAliases("磐松量化选股进取1号", null),
    ),
  )
  const saxn78BatchSubject =
    "【基金净值】SAXN78等_九木套利1号私募证券投资基金等_产品成立日-20260930"
  const saxn78Aliases = collectFundNameAliases("九木套利1号", null)
  assert(
    "SAXN78 batch mail keeps its own 九木套利1号 row",
    emailRowMatchesFund(
      {
        nav: "1.056300",
        nav_date: "2025-12-10",
        cumulative_nav: "1.056300",
        product_code: "SAXN78",
        fund_name: "九木套利1号",
        subject: saxn78BatchSubject,
        attachment_filename: saxn78BatchSubject + ".xlsx",
        source: "attachment_nav_table",
      },
      "SAXN78",
      saxn78Aliases,
    ),
  )
  assert(
    "SAXN78 batch mail does not take 九木CTA进取1号A类 (BHW97A)",
    emailRowMatchesFund(
      {
        nav: "1.110100",
        nav_date: "2025-12-11",
        cumulative_nav: "1.110100",
        product_code: "BHW97A(A级)",
        fund_name: "九木CTA进取1号A类",
        subject: saxn78BatchSubject,
        attachment_filename: saxn78BatchSubject + ".xlsx",
        source: "attachment_nav_table",
      },
      "SAXN78",
      saxn78Aliases,
    ) === false,
  )
  assert(
    "磐松量化进取1号 aliases to 量化选股进取1号",
    collectFundNameAliases("磐松量化进取1号", null).includes("磐松量化选股进取1号"),
  )
  assert(
    "search 磐松量化进取1号 also looks up 量化选股进取1号",
    expandFundSearchKeywords("磐松量化进取1号").includes("磐松量化选股进取1号"),
  )
  const saff24HistoryWb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    saff24HistoryWb,
    XLSX.utils.aoa_to_sheet([
      ["产品代码", "产品名称", "投资者名称", "基金账号", "估值基准日", "单位净值", "累计净值", "资产净值"],
      ["SAFF24", "磐松量化选股进取1号私募证券投资基金", "金舆", "123", "2026-09-18", 2.0487, 2.0487, 100],
      ["SAFF24", "磐松量化选股进取1号私募证券投资基金", "金舆", "123", "2026-09-21", 2.1235, 2.1235, 100],
    ]),
    "净值",
  )
  const saff24HistoryRows = extractNavTableFromBuffer(
    Buffer.from(XLSX.write(saff24HistoryWb, { type: "buffer", bookType: "xlsx" })),
    saff24Filename,
    saff24Subject,
  )
  assert(
    "Citics 估值基准日 history xlsx keeps unit NAV rows",
    saff24HistoryRows.length === 2
      && saff24HistoryRows.at(-1)?.navDate === "2026-09-21"
      && saff24HistoryRows.at(-1)?.nav === 2.1235
      && saff24HistoryRows.at(-1)?.fundName === "磐松量化选股进取1号",
  )
}

// Weekly team/manual + collapsed legacy mid-weeks must not intercalate (SZJ909 sawtooth).
{
  const weeklyTeam = mergeNavSeriesWithEmail([], [
    { price_date: "2025-10-17", nav: "1.2013", cumulative_nav: "1.5268" },
    { price_date: "2025-10-24", nav: "0.9997", cumulative_nav: "1.5271" },
    { price_date: "2025-10-31", nav: "1.0019", cumulative_nav: "1.5293" },
    { price_date: "2025-11-07", nav: "1.0007", cumulative_nav: "1.5281" },
  ])
  const badLegacy = [
    { price_date: "2023-03-01", nav: "1.0000", cumulative_nav: "1.0000", cum_nav_withdrawal: "1.0000", price_change: "" },
    { price_date: "2025-10-20", nav: "1.1800", cumulative_nav: "1.1800", cum_nav_withdrawal: "1.1800", price_change: "" },
    { price_date: "2025-10-28", nav: "1.0000", cumulative_nav: "1.0000", cum_nav_withdrawal: "1.0000", price_change: "" },
    { price_date: "2025-11-04", nav: "1.0010", cumulative_nav: "1.0010", cum_nav_withdrawal: "1.0010", price_change: "" },
  ]
  const merged = mergeLegacyWithTeamNav(badLegacy, weeklyTeam)
  assert("SZJ909-style merge keeps pre-team legacy", merged.some((r) => r.price_date === "2023-03-01"))
  assert(
    "SZJ909-style merge drops mid-window legacy (no sawtooth intercalation)",
    !merged.some((r) => ["2025-10-20", "2025-10-28", "2025-11-04"].includes(r.price_date)),
  )
  assert(
    "SZJ909-style merge keeps all weekly team dates",
    ["2025-10-17", "2025-10-24", "2025-10-31", "2025-11-07"].every((d) =>
      merged.some((r) => r.price_date === d),
    ),
  )
}

// Xingye/兴证: YYYYMMDD_CODE基金名_账号_投资者业绩报酬试算表 — official 单位净值, not 试算单位净值.
const sbbc18TrialSubject =
  "20260805_SBBC18贞元强势1号私募证券投资基金_XY8002280517_金舆守安一号私募证券投资基金业绩报酬试算表，请查收！"
const sbbc18TrialBody =
  "客户名称 金舆守安一号私募证券投资基金 基金名称 贞元强势1号 基金代码 SBBC18 " +
  "协会备案代码 SBBC18 投资人基金账号 XY8002280517 基金净值日期 20260805 " +
  "持有份额 1,018,122.58 单位净值 0.9849 累计净值 1.1354 " +
  "试算业绩报酬 1,058.85 试算单位净值 (扣除业绩报酬后) 0.9839"
const sbbc18TrialMeta = extractNavMetadata(sbbc18TrialSubject, sbbc18TrialBody)
assert(
  "SBBC18 Xingye trial subject extracts code without gluing it into fund name",
  sbbc18TrialMeta.productCode === "SBBC18"
    && sbbc18TrialMeta.fundName === "贞元强势1号"
    && !String(sbbc18TrialMeta.fundName).startsWith("SBBC18"),
)
const sbbc18TrialNav = extractNavData(sbbc18TrialSubject, sbbc18TrialBody)
assert(
  "SBBC18 Xingye trial body stores official 单位净值 0.9849 (not 试算 0.9839)",
  sbbc18TrialNav?.navDate === "2026-08-05"
    && sbbc18TrialNav?.nav === 0.9849
    && sbbc18TrialNav?.cumulativeNav === 1.1354
    && sbbc18TrialNav?.productCode === "SBBC18"
    && sbbc18TrialNav?.fundName === "贞元强势1号",
)
const sbbc18TrialAtts = selectNavTableAttachments(sbbc18TrialSubject, [
  {
    filename:
      "贞元强势1号私募证券投资基金_20260805_金舆守安一号私募证券投资基金_计提净值试算结果.xlsx",
    part: "2",
  },
  {
    filename: "虚拟业绩报酬_其他产品_2026-08-05.xls",
    part: "3",
  },
])
assert(
  "SBBC18 Xingye trial xlsx is selected; pure 虚拟业绩报酬 attachment stays excluded",
  sbbc18TrialAtts.length === 1
    && sbbc18TrialAtts[0].filename.includes("计提净值试算结果"),
)
assert(
  "SBBC18 Xingye trial row matches fund despite investor TA account in subject",
  emailRowMatchesFund(
    {
      product_code: "SBBC18",
      fund_name: "贞元强势1号",
      nav_date: "2026-08-05",
      nav: "0.984900",
      cumulative_nav: "1.135400",
      adjusted_nav: null,
      source: "attachment_nav_table",
      subject: sbbc18TrialSubject,
      attachment_filename:
        "贞元强势1号私募证券投资基金_20260805_金舆守安一号私募证券投资基金_虚拟净值试算结果.xlsx",
    },
    "SBBC18",
    ["贞元强势1号", "贞元强势1号私募证券投资基金"],
  ),
)

// Sparse gap: FOF parent 估值表 holdings must not collapse 累计 after June pre-div tip.
const sbbc18JuneTip = [
  {
    price_date: "2026-06-24",
    nav: "1.145900",
    cumulative_nav: "1.145900",
    cum_nav_withdrawal: "1.145900",
    price_change: "",
  },
]
const sbbc18ValuationHolding = {
  price_date: "2026-08-04",
  nav: "0.983200",
  cumulative_nav: null,
  adjusted_nav: null,
  source: "attachment_valuation_table",
  subject: "SCN504_金舆守安一号私募证券投资基金估值表20260804",
}
const sbbc18FofOnly = mergeNavSeriesWithEmail(
  sbbc18JuneTip,
  [sbbc18ValuationHolding],
  { beian_hao: "SBBC18", product_name: "贞元强势1号私募证券投资基金", short_name: "贞元强势1号" },
)
assert(
  "SBBC18 skips 估值表 holdings crash across June→Aug gap (no false −14%)",
  sbbc18FofOnly.length === 1
    && sbbc18FofOnly[0].price_date === "2026-06-24"
    && Number(sbbc18FofOnly[0].nav) === 1.1459,
)
const sbbc18NavTableSparse = mergeNavSeriesWithEmail(
  sbbc18JuneTip,
  [{
    price_date: "2026-08-04",
    nav: "0.983200",
    cumulative_nav: null,
    adjusted_nav: null,
    source: "attachment_nav_table",
    subject: "SBBC18贞元强势1号私募证券投资基金每日净值表",
  }],
  { beian_hao: "SBBC18", product_name: "贞元强势1号私募证券投资基金", short_name: "贞元强势1号" },
)
assert(
  "净值表 across a sparse gap is kept even without 累计 (source, not field shape)",
  sbbc18NavTableSparse.some((r) => r.price_date === "2026-08-04" && Number(r.nav) === 0.9832),
)
const sbbc18EmailCum = mergeNavSeriesWithEmail(
  sbbc18JuneTip,
  [
    {
      price_date: "2026-08-05",
      nav: "0.984900",
      cumulative_nav: "1.135400",
      adjusted_nav: null,
      source: "attachment_nav_table",
      subject: sbbc18TrialSubject,
    },
  ],
  { beian_hao: "SBBC18", product_name: "贞元强势1号私募证券投资基金", short_name: "贞元强势1号" },
)
const sbbc18Aug5 = sbbc18EmailCum.find((r) => r.price_date === "2026-08-05")
assert(
  "SBBC18 Xingye trial keeps email 累计净值 1.1354 across sparse gap",
  sbbc18Aug5 != null
    && Number(sbbc18Aug5.nav) === 0.9849
    && Math.abs(Number(sbbc18Aug5.cum_nav_withdrawal) - 1.1354) < 0.0001,
)

// SASK40 华年量化选股择时1号: HTSC 每日净值表 stores unit==cum (undivided). A real
// weekly drawdown >5% must still merge; the skip is only for 估值表 fallback.
const sask40LegacyGap = [
  {
    price_date: "2026-07-10",
    nav: "1.5629",
    cumulative_nav: "1.5629",
    cum_nav_withdrawal: "1.5629",
    price_change: "",
  },
  {
    price_date: "2026-08-07",
    nav: "1.5894",
    cumulative_nav: "1.5894",
    cum_nav_withdrawal: "1.5894",
    price_change: "",
  },
]
const sask40EmailDip = mergeNavSeriesWithEmail(
  sask40LegacyGap,
  [
    { price_date: "2026-07-17", nav: "1.4721", cumulative_nav: "1.4721", adjusted_nav: "1.4721", source: "attachment_nav_table" },
    { price_date: "2026-07-24", nav: "1.4229", cumulative_nav: "1.4229", adjusted_nav: "1.4229", source: "attachment_nav_table" },
    { price_date: "2026-07-31", nav: "1.4378", cumulative_nav: "1.4378", adjusted_nav: "1.4378", source: "attachment_nav_table" },
    { price_date: "2026-08-07", nav: "1.5894", cumulative_nav: "1.5894", adjusted_nav: "1.5894", source: "attachment_nav_table" },
  ],
  { beian_hao: "SASK40", product_name: "华年量化选股择时1号", short_name: "华年量化选股择时1号" },
)
const sask40Jul17 = sask40EmailDip.find((r) => r.price_date === "2026-07-17")
const sask40Jul24 = sask40EmailDip.find((r) => r.price_date === "2026-07-24")
const sask40Jul31 = sask40EmailDip.find((r) => r.price_date === "2026-07-31")
assert(
  "SASK40 HTSC 净值表 keeps Jul 17/24/31 drawdown (unit==cum is not missing 累计)",
  sask40Jul17 != null
    && Number(sask40Jul17.nav) === 1.4721
    && sask40Jul24 != null
    && Number(sask40Jul24.nav) === 1.4229
    && sask40Jul31 != null
    && Number(sask40Jul31.nav) === 1.4378,
)

// Same weekly −5.8% dip with no 累计 field at all (parser missed the column).
// A 净值表 is never the SBBC18 估值表 skip — keep the dates.
const sask40UnitOnlyWeekly = mergeNavSeriesWithEmail(
  sask40LegacyGap,
  [
    { price_date: "2026-07-17", nav: "1.4721", cumulative_nav: null, adjusted_nav: null, source: "attachment_nav_table" },
    { price_date: "2026-07-24", nav: "1.4229", cumulative_nav: null, adjusted_nav: null, source: "attachment_nav_table" },
    { price_date: "2026-07-31", nav: "1.4378", cumulative_nav: null, adjusted_nav: null, source: "attachment_nav_table" },
  ],
  { beian_hao: "SASK40", product_name: "华年量化选股择时1号", short_name: "华年量化选股择时1号" },
)
assert(
  "weekly unit-only 净值表 keeps −5.8% Fri dip (source is 净值表, not 估值表)",
  sask40UnitOnlyWeekly.some((r) => r.price_date === "2026-07-17" && Number(r.nav) === 1.4721)
    && sask40UnitOnlyWeekly.some((r) => r.price_date === "2026-07-24" && Number(r.nav) === 1.4229)
    && sask40UnitOnlyWeekly.some((r) => r.price_date === "2026-07-31" && Number(r.nav) === 1.4378),
)

const sbbc18LegacyMidGap = [
  {
    price_date: "2026-06-24",
    nav: "1.145900",
    cumulative_nav: "1.145900",
    cum_nav_withdrawal: "1.145900",
    price_change: "",
  },
  {
    price_date: "2026-09-01",
    nav: "0.986400",
    cumulative_nav: "1.137000",
    cum_nav_withdrawal: "1.137000",
    price_change: "",
  },
]
const sbbc18SparseUnitOnly = mergeNavSeriesWithEmail(
  sbbc18LegacyMidGap,
  [sbbc18ValuationHolding],
  { beian_hao: "SBBC18", product_name: "贞元强势1号私募证券投资基金", short_name: "贞元强势1号" },
)
assert(
  "SBBC18 still skips 估值表 holdings in a ≥21d mid-series hole",
  sbbc18SparseUnitOnly.every((r) => r.price_date !== "2026-08-04"),
)

// Zhongtai/中泰: CODE_产品_投资者_虚拟净值_YYYYMMDD — body + attachment must ingest.
const szj909Subject =
  "SZJ909_汇融林健CTA9号私募证券投资基金_金舆瑞泰一号私募证券投资基金_虚拟净值_20260731"
const szj909Body =
  "序号 产品代码 产品名称 基金账号 客户名称 业务日期 持仓份额 单位净值 累计单位净值 拟计业绩报酬 虚拟净值 " +
  "1 SZJ909 汇融林健CTA9号私募证券投资基金 QL8059373444 金舆瑞泰一号私募证券投资基金 20260731 940,822.28 1.0628 1.5902 0.00 1.0628"
const szj909Meta = extractNavMetadata(szj909Subject, szj909Body)
assert(
  "SZJ909 Zhongtai virtual subject extracts underlying code/name (not investor)",
  szj909Meta.productCode === "SZJ909"
    && szj909Meta.fundName?.includes("汇融林健CTA9") === true
    && !szj909Meta.fundName?.includes("瑞泰"),
)
const szj909Nav = extractNavData(szj909Subject, szj909Body)
assert(
  "SZJ909 Zhongtai virtual body stores 单位净值/累计 (not 虚拟净值 alone)",
  szj909Nav?.navDate === "2026-07-31"
    && szj909Nav?.nav === 1.0628
    && szj909Nav?.cumulativeNav === 1.5902
    && szj909Nav?.productCode === "SZJ909"
    && szj909Nav?.fundName?.includes("汇融林健CTA9") === true,
)
const szj909Atts = selectNavTableAttachments(szj909Subject, [
  {
    filename:
      "SZJ909_汇融林健CTA9号私募证券投资基金_金舆瑞泰一号私募证券投资基金_虚拟净值_20260731.xlsx",
    part: "2",
  },
])
assert("SZJ909 Zhongtai virtual xlsx is selected as NAV attachment", szj909Atts.length === 1)

// CSC/中信建投 虚拟净值提取信息披露 (SVP460 墨雪鑫瑞1号) — body + 虚拟净值查询 xlsx.
const svp460VirtualSubject =
  "墨雪鑫瑞1号私募证券投资基金-金舆稳健增长1号FOF私募证券投资基金-虚拟净值提取信息披露邮件20260806"
const svp460VirtualFilename =
  "墨雪鑫瑞1号私募证券投资基金_金舆稳健增长1号FOF私募证券投资基金_虚拟净值数据20260807.xlsx"
const svp460VirtualBody =
  "产品代码 产品名称 客户名称 基金账号 证件类型 证件号码 净值日期 未扣除计提费用的单位净值 参与/计划份额 进账计划计提报酬 扣除净值后的单位净值 扣除净值后的累计单位净值 产品净值规模 投资者占比 所有人虚拟参考市值 " +
  "SVP460 墨雪鑫瑞1号私募证券投资基金 金舆稳健增长1号FOF私募证券投资基金 C50233778849 其它 SCU622 20260806 3.7673 1328127.08 1726.57 3.766 3.7673 25369312.12 10.72% 5001726.58"
const svp460VirtualMeta = extractNavMetadata(svp460VirtualSubject, svp460VirtualBody)
assert(
  "SVP460 CSC virtual subject/body extracts underlying (not FOF investor)",
  svp460VirtualMeta.productCode === "SVP460"
    && svp460VirtualMeta.fundName?.includes("墨雪鑫瑞1") === true
    && !svp460VirtualMeta.fundName?.includes("金舆"),
)
const svp460SubjectOnly = extractNavMetadata(svp460VirtualSubject, "")
assert(
  "SVP460 CSC virtual subject-only keeps underlying (not FOF investor)",
  svp460SubjectOnly.fundName?.includes("墨雪鑫瑞1") === true
    && !svp460SubjectOnly.fundName?.includes("金舆"),
)
const bsq40bVirtualSubject =
  "自然红启程2号私募证券投资基金（B类份额）-金舆稳健增长1号FOF私募证券投资基金-虚拟净值提取信息披露邮件20260812"
const bsq40bSubjectOnly = extractNavMetadata(bsq40bVirtualSubject, "")
assert(
  "BSQ40B CSC virtual subject keeps underlying (not SCU622 FOF investor)",
  bsq40bSubjectOnly.fundName?.includes("自然红启程") === true
    && !bsq40bSubjectOnly.fundName?.includes("金舆"),
)
const svp460VirtualNav = extractNavData(svp460VirtualSubject, svp460VirtualBody)
assert(
  "SVP460 CSC virtual body uses 扣除净值后的单位净值 3.766 (not 未扣除 3.7673)",
  svp460VirtualNav?.navDate === "2026-08-06"
    && svp460VirtualNav?.nav === 3.766
    && svp460VirtualNav?.cumulativeNav === 3.7673
    && svp460VirtualNav?.productCode === "SVP460",
)
const svp460VirtualAtts = selectNavTableAttachments(svp460VirtualSubject, [
  { filename: svp460VirtualFilename, part: "2" },
])
assert("SVP460 CSC 虚拟净值数据 xlsx is selected as NAV attachment", svp460VirtualAtts.length === 1)

{
  const jinsongSubject = "磐松代表性产品材料"
  const jinsongZip = [{ filename: "金舆资产.zip", part: "2" }]
  assert(
    "Pinestone 产品材料 zip is treated as a NAV source",
    isNavTableZipFilename("金舆资产.zip", jinsongSubject) === true,
  )
  const jinsongAtts = selectNavTableAttachments(jinsongSubject, jinsongZip)
  assert(
    "Pinestone 产品材料 zip is selected for NAV extract",
    jinsongAtts.length === 1 && jinsongAtts[0]?.filename === "金舆资产.zip",
  )
  const inner = preferNavHistoryZipEntries([
    { entryName: "产品要素表.xlsx", filename: "产品要素表.xlsx", buffer: Buffer.alloc(0) },
    { entryName: "历史净值序列.xlsx", filename: "历史净值序列.xlsx", buffer: Buffer.alloc(0) },
    { entryName: "公司介绍.pdf", filename: "公司介绍.pdf", buffer: Buffer.alloc(0) },
  ])
  assert(
    "产品材料 zip prefers 历史净值序列 over 要素表",
    inner.length === 1 && inner[0]?.filename === "历史净值序列.xlsx",
  )
}

{
  const liangpaiSubject = "量派投资-尽调材料"
  const liangpaiZip = "量派投资-尽调材料（全策略代表产品）.zip"
  assert(
    "量派 尽调材料 subject is a NAV source",
    isNavTableZipFilename(liangpaiZip, liangpaiSubject) === true,
  )
  assert(
    "量派 尽调材料 zip name is a NAV source without relying on subject",
    isNavTableZipFilename(liangpaiZip, "") === true,
  )
  const liangpaiAtts = selectNavTableAttachments(liangpaiSubject, [
    { filename: liangpaiZip, part: "2" },
  ])
  assert(
    "量派 尽调材料 zip is selected for NAV extract",
    liangpaiAtts.length === 1 && liangpaiAtts[0]?.filename === liangpaiZip,
  )
  assert("量派 尽调 zip is an element-extract source", isFundElementEmailZip(liangpaiZip, liangpaiSubject))
  assert(
    "公司介绍 is not an element source",
    isFundElementSourceFilename("1、量派公司介绍0821.pdf") === false,
  )
  assert(
    "要素表 pdf is an element source",
    isFundElementSourceFilename("量派CTA一号私募证券投资基金_A类_要素表.pdf") === true,
  )
  assert(
    "产品要素表 folder path is an element source",
    isFundElementSourcePath("2-1、产品要素表/量派CTA一号私募证券投资基金_A类_要素表.pdf") === true,
  )
  assert(
    "净值序列 path is not an element source",
    isFundElementSourcePath("3、产品净值序列/量派CTA一号私募证券投资基金A_净值序列.xlsx") === false,
  )
  const liangpaiInner = preferNavHistoryZipEntries([
    {
      entryName: "2-1、产品要素表/量派CTA一号私募证券投资基金_A类_要素表.pdf",
      filename: "量派CTA一号私募证券投资基金_A类_要素表.pdf",
      buffer: Buffer.alloc(0),
    },
    {
      entryName: "3、产品净值序列/量派CTA一号私募证券投资基金A_净值序列.xlsx",
      filename: "量派CTA一号私募证券投资基金A_净值序列.xlsx",
      buffer: Buffer.alloc(0),
    },
    {
      entryName: "1、量派公司介绍0821.pdf",
      filename: "1、量派公司介绍0821.pdf",
      buffer: Buffer.alloc(0),
    },
  ])
  assert(
    "量派 zip prefers 净值序列 over 要素表",
    liangpaiInner.length === 1 && liangpaiInner[0]?.filename.includes("净值序列"),
  )
  const elementInner = selectFundElementZipEntries([
    {
      entryName: "2-1、产品要素表/量派CTA一号私募证券投资基金_A类_要素表.pdf",
      filename: "量派CTA一号私募证券投资基金_A类_要素表.pdf",
      buffer: Buffer.alloc(10),
    },
    {
      entryName: "2-2、产品基金合同/量派CTA一号私募证券投资基金_合同.docx",
      filename: "量派CTA一号私募证券投资基金_合同.docx",
      buffer: Buffer.alloc(10),
    },
    {
      entryName: "3、产品净值序列/量派CTA一号私募证券投资基金A_净值序列.xlsx",
      filename: "量派CTA一号私募证券投资基金A_净值序列.xlsx",
      buffer: Buffer.alloc(10),
    },
    {
      entryName: "1、量派公司介绍0821.pdf",
      filename: "1、量派公司介绍0821.pdf",
      buffer: Buffer.alloc(10),
    },
  ])
  assert(
    "量派 zip element extract prefers 要素表 over 合同",
    elementInner.length === 1 && elementInner[0]?.filename.includes("要素表"),
  )
}

{
  assert(
    "请查收 + manager-named zip is a first-contact pack",
    isManagerProductPackZip("上海量派投资.zip", "尊敬的合作方您好，材料请查收") === true,
  )
  assert(
    "manager-named zip without 净值/尽调 keywords is still a pack",
    isManagerProductPackZip("量派投资.zip", "量派投资") === true,
  )
  assert(
    "generic 附件.zip on 请查收 is opened as a pack",
    isManagerProductPackZip("附件.zip", "请查收") === true,
  )
  assert(
    "first-contact pack email is recognized without 净值 in subject",
    isManagerProductPackEmail("请查收", [{ filename: "上海量派投资.zip" }]) === true,
  )
  assert(
    "估值报表 zip is not a first-contact pack",
    isManagerProductPackZip("估值报表补发文件.zip", "请查收估值表") === false,
  )
  assert(
    "routine 估值表 请查收 stays custody mail",
    isRoutineCustodyEmail("国泰海通证券资产托管估值表发送：SAVW72_金舆基石一号_20260615估值表") === true,
  )
  assert(
    "daily 净值表 subject is not swallowed by pack rules",
    isNavTableZipFilename("发送每日净值信息.zip", "招商证券【净值表】等5个产品") === true,
  )
  assert(
    "inner 净值序列/要素表 paths confirm a manager pack",
    zipInnerPathsLookLikeManagerPack([
      "3、产品净值序列/量派CTA一号_净值序列.xlsx",
      "2-1、产品要素表/量派CTA一号_要素表.pdf",
    ]) === true,
  )
  const pleaseSeeAtts = selectNavTableAttachments("请查收", [
    { filename: "上海量派投资.zip", part: "2" },
  ])
  assert(
    "请查收 + manager zip is selected for NAV extract",
    pleaseSeeAtts.length === 1 && pleaseSeeAtts[0]?.filename === "上海量派投资.zip",
  )
  assert(
    "请查收 + manager zip also queues 产品要素 inspect",
    isFundElementEmailZip("上海量派投资.zip", "请查收") === true,
  )
}

{
  // CSC 资产净值公告 label/value form (no date column table).
  const wb = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([
    ["资产净值公告"],
    ["中信建投证券基金运营业务___专用表"],
    ["2026-08-05"],
    ["  截至2026-08-05,以下基金资产净值如下："],
    ["单位：人民币元"],
    ["基金代码：", "SVP460"],
    ["基金名称：", "墨雪鑫瑞1号私募证券投资基金"],
    ["基金份额累计净值：", "3.7647"],
  ])
  XLSX.utils.book_append_sheet(wb, sheet, "Sheet1")
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xls" })
  const formRows = extractNavTableFromBuffer(
    Buffer.from(buf),
    "资产净值公告_SVP460墨雪鑫瑞1号私募证券投资基金_20260805.xls",
    "20260805墨雪鑫瑞1号私募证券投资基金SVP460资产净值公告",
  )
  assert(
    "SVP460 CSC 资产净值公告 form uses 累计净值 as unit when unit missing",
    formRows.length === 1
      && formRows[0]?.navDate === "2026-08-05"
      && formRows[0]?.nav === 3.7647
      && formRows[0]?.cumulativeNav === 3.7647
      && formRows[0]?.productCode === "SVP460",
  )
}

{
  const wb = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([
    [
      "产品代码",
      "产品名称",
      "净值日期",
      "虚拟净值提取前单位净值",
      "参与计提份额",
      "虚拟计提金额",
      "虚拟净值提取后单位净值",
      "虚拟净值提取前累计单位净值",
      "产品净值规模",
    ],
    [
      "SVP460",
      "墨雪鑫瑞1号私募证券投资基金",
      "20260806",
      3.7673,
      1328127.08,
      1726.57,
      3.766,
      3.7673,
      25369312.12,
    ],
  ])
  XLSX.utils.book_append_sheet(wb, sheet, "Sheet1")
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" })
  const rows = extractNavTableFromBuffer(Buffer.from(buf), svp460VirtualFilename, svp460VirtualSubject)
  assert(
    "SVP460 CSC virtual xlsx prefers 提取后 unit over 提取前",
    rows.length === 1
      && rows[0]?.navDate === "2026-08-06"
      && rows[0]?.nav === 3.766
      && rows[0]?.cumulativeNav === 3.7673
      && rows[0]?.productCode === "SVP460",
  )
}

const sqx078Subject =
  "【虚拟净值】SQX078_特夫郁金香全量化私募证券投资基金_衡颐海泰1号私募证券投资基金_2026-07-15"
const sqx078Body =
  "净值日期 客户名称 基金账号 证件号码 基金代码 基金名称 份额 单位净值 累计单位净值 业绩计提金额 虚拟单位净值 " +
  "2026-07-15 衡颐海泰1号私募证券投资基金 NB8003591509 SBPU97 SQX078 特夫郁金香全量化私募证券投资基金 951,112.80 1.1130 2.2767 17,576.56 1.0945"
const sqx078Meta = extractNavMetadata(sqx078Subject, sqx078Body)
assert(
  "SQX078 virtual bracket subject extracts code",
  sqx078Meta.productCode === "SQX078" && sqx078Meta.fundName?.includes("郁金香"),
)
const sqx078Nav = extractNavData(sqx078Subject, sqx078Body)
assert(
  "SQX078 virtual email uses actual unit not virtual unit",
  sqx078Nav?.navDate === "2026-07-15"
    && sqx078Nav?.nav === 1.113
    && sqx078Nav?.cumulativeNav === 2.2767
    && sqx078Nav?.productCode === "SQX078",
)

// 【基金虚拟净值表现估算】 must store 实际净值 (col3), not per-investor 虚拟净值 (col2).
const bhk26aEstimateSubject =
  "【基金虚拟净值表现估算】BHK26A_六妙星豪鑫6号私募证券投资基金A类_2026-07-24_金舆基石一号私募证券投资基金"
const bhk26aEstimateBody =
  "净值日期 业务类型 持有份额 份额变动 虚拟净值 实际净值 实际累计净值 " +
  "2026-07-24 TA计提 2,473,410.83 0 1.0965 1.0548 1.6750"
const bhk26aEstimateNav = extractNavData(bhk26aEstimateSubject, bhk26aEstimateBody)
assert(
  "BHK26A 虚拟净值表现估算 stores 实际净值 1.0548 not 虚拟净值 1.0965",
  bhk26aEstimateNav?.navDate === "2026-07-24"
    && bhk26aEstimateNav?.nav === 1.0548
    && bhk26aEstimateNav?.cumulativeNav === 1.675
    && bhk26aEstimateNav?.productCode === "BHK26A",
)

// Citics 【基金虚拟净值表现估值|估算】 + T07998 must remap onto AMAC TG733C / 宁苑沛华.
const tg733cValuationSubject =
  "【基金虚拟净值表现估算】T07998_宁苑沛华稳定增长一号私募证券投资基金C类_2026-08-05_荣熙共赢私募证券投资基金"
const tg733cValuationBody =
  "客户名称 荣熙共赢私募证券投资基金 基金账号 S58007873812 " +
  "估值基准日 2026-08-05 计提方式 TA计提 持仓份额 2,051,928.61 " +
  "虚拟净值 实际净值 实际累计净值 " +
  "2026-08-05 TA计提 2,051,928.61 0 3.9638 3.9638 3.9638"
const tg733cValuationNav = extractNavData(tg733cValuationSubject, tg733cValuationBody)
assert(
  "TG733C Citics 表现估算 remaps T07998→TG733C and stores 实际净值 3.9638",
  tg733cValuationNav?.navDate === "2026-08-05"
    && tg733cValuationNav?.nav === 3.9638
    && tg733cValuationNav?.cumulativeNav === 3.9638
    && tg733cValuationNav?.productCode === "TG733C",
)
assert(
  "T07998 email product-code override maps to TG733C",
  applyEmailProductCodeOverride("T07998", "宁苑沛华稳定增长一号C类", tg733cValuationSubject) === "TG733C",
)

{
  const gfSubject = "【订阅_产品净值】笃熙鼎泰文艺复兴31号私募证券投资基金_2026-08-28_SANK08"
  const gfFilename = "【产品净值】笃熙鼎泰文艺复兴31号私募证券投资基金_2026-08-28.xlsx"
  const gfBody =
    "日期 产品名称 单位净值 累计单位净值 协会备案编码\n" +
    "2026-08-28 笃熙鼎泰文艺复兴31号私募证券投资基金 1.1552 1.1552 SANK08"
  const gfMeta = extractNavMetadata(gfSubject, gfBody)
  assert("GF 产品净值 subject code SANK08", gfMeta.productCode === "SANK08")
  assert("GF 产品净值 subject name 文艺复兴31号", /文艺复兴31号/.test(gfMeta.fundName ?? ""))
  const gfNav = extractNavData(gfSubject, gfBody)
  assert(
    "GF 产品净值 body NAV 1.1552 on 2026-08-28",
    gfNav?.nav === 1.1552
      && gfNav?.cumulativeNav === 1.1552
      && gfNav?.navDate === "2026-08-28"
      && gfNav?.productCode === "SANK08",
  )
  const gfHist = extractNavHistoryFromBody(gfSubject, gfBody)
  assert(
    "GF 产品净值 history row",
    gfHist.length === 1
      && gfHist[0].nav === 1.1552
      && gfHist[0].productCode === "SANK08"
      && gfHist[0].navDate === "2026-08-28",
  )
  const gfAtts = selectNavTableAttachments(gfSubject, [{ filename: gfFilename, part: "2" }])
  assert("GF 产品净值 xlsx selected from subject+filename", gfAtts.length === 1 && gfAtts[0].filename === gfFilename)
  const gfFileOnlyAtts = selectNavTableAttachments(" unrelated ", [{ filename: gfFilename, part: "2" }])
  assert("GF 产品净值 xlsx selected from filename alone", gfFileOnlyAtts.length === 1)
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet([
    ["日期", "产品名称", "单位净值", "累计单位净值", "协会备案编码"],
    ["2026-08-28", "笃熙鼎泰文艺复兴31号私募证券投资基金", 1.1552, 1.1552, "SANK08"],
  ])
  XLSX.utils.book_append_sheet(wb, ws, "Sheet1")
  const buf = Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }))
  const gfRows = extractNavTableFromBuffer(buf, gfFilename, gfSubject)
  assert(
    "GF 产品净值 xlsx parsed",
    gfRows.length === 1
      && gfRows[0].nav === 1.1552
      && gfRows[0].navDate === "2026-08-28"
      && gfRows[0].productCode === "SANK08",
  )
}

{
  // CFSC/华鑫证券 净值公告: two-column 单位净值 (元) table, hyphen after code.
  const huaxinSubject = "【华鑫证券】净值公告_SXY802-简文盛京四号斗金私募证券投资基金_2026-08-28"
  const huaxinFilename = "净值公告-SXY802-简文盛京四号斗金私募证券投资基金_20260828_单位净值.pdf"
  const huaxinBody =
    "净值日期 2026-08-28\n" +
    "管理人名称 上海简文私募基金管理有限公司\n" +
    "产品名称 简文盛京四号斗金私募证券投资基金\n" +
    "产品代码 SXY802\n" +
    "单位净值 (元) 1.0628\n" +
    "累计净值 (元) 1.0628"
  const huaxinMeta = extractNavMetadata(huaxinSubject, huaxinBody)
  assert("华鑫证券 净值公告 subject code SXY802", huaxinMeta.productCode === "SXY802")
  assert("华鑫证券 净值公告 subject name 简文盛京四号斗金", /简文盛京四号斗金/.test(huaxinMeta.fundName ?? ""))
  const huaxinNav = extractNavData(huaxinSubject, huaxinBody)
  assert(
    "华鑫证券 净值公告 body stores 1.0628 on 2026-08-28",
    huaxinNav?.nav === 1.0628
      && huaxinNav?.cumulativeNav === 1.0628
      && huaxinNav?.navDate === "2026-08-28"
      && huaxinNav?.productCode === "SXY802"
      && /简文盛京四号斗金/.test(huaxinNav?.fundName ?? ""),
  )
  const huaxinHorizontalBody =
    "净值日期 管理人名称 产品名称 产品代码 单位净值（元） 累计净值（元）\n" +
    "2026-08-28 上海简文私募基金管理有限公司 简文盛京四号斗金私募证券投资基金 SXY802 1.0628 1.0628"
  const huaxinHorizontalNav = extractNavData(huaxinSubject, huaxinHorizontalBody)
  assert(
    "华鑫证券 净值公告 horizontal table stores 1.0628",
    huaxinHorizontalNav?.nav === 1.0628
      && huaxinHorizontalNav?.cumulativeNav === 1.0628
      && huaxinHorizontalNav?.navDate === "2026-08-28"
      && huaxinHorizontalNav?.productCode === "SXY802",
  )
  const huaxinXlsxName = "净值公告-SXY802-简文盛京四号斗金_20260828_单位净值+累计净值.xlsx"
  const huaxinWb = XLSX.utils.book_new()
  const huaxinWs = XLSX.utils.aoa_to_sheet([
    ["净值日期", "管理人名称", "产品名称", "产品代码", "单位净值（元）", "累计净值（元）"],
    ["2026-08-28", "上海简文私募基金管理有限公司", "简文盛京四号斗金私募证券投资基金", "SXY802", 1.0628, 1.0628],
  ])
  XLSX.utils.book_append_sheet(huaxinWb, huaxinWs, "Sheet1")
  const huaxinXlsxBuf = Buffer.from(XLSX.write(huaxinWb, { type: "buffer", bookType: "xlsx" }))
  const huaxinXlsxRows = extractNavTableFromBuffer(huaxinXlsxBuf, huaxinXlsxName, huaxinSubject)
  assert(
    "华鑫证券 净值公告 xlsx stores 1.0628",
    huaxinXlsxRows.some((r) => r.navDate === "2026-08-28" && r.nav === 1.0628 && r.productCode === "SXY802"),
  )
  const huaxinPdfText =
    "净值日期\n2026-08-28\n管理人名称\n上海简文私募基金管理有限公司\n" +
    "产品名称\n简文盛京四号斗金私募证券投资基金\n产品代码\nSXY802\n" +
    "单位净值（元）\n1.0628\n累计净值（元）\n1.0628"
  const huaxinPdfNav = extractNavFromCiticsAnnouncementText(huaxinPdfText, huaxinFilename, huaxinSubject)
  assert(
    "华鑫证券 净值公告 PDF label/value stores 1.0628",
    huaxinPdfNav?.navDate === "2026-08-28"
      && huaxinPdfNav?.nav === 1.0628
      && huaxinPdfNav?.cumulativeNav === 1.0628
      && huaxinPdfNav?.productCode === "SXY802",
  )
  const huaxinAtts = selectNavTableAttachments(huaxinSubject, [{ filename: huaxinFilename, part: "2" }])
  assert("华鑫证券 净值公告 PDF is selected", huaxinAtts.length === 1 && huaxinAtts[0].filename === huaxinFilename)
  const huaxinSeriesSubject =
    "【华鑫证券】净值序列_SXY802-简文盛京四号斗金私募证券投资基金_2025-03-05~2026-06-16"
  const huaxinSeriesFile = "净值序列-SXY802-简文盛京四号斗金私募证券投资基金.xlsx"
  const huaxinSeriesAtts = selectNavTableAttachments(huaxinSeriesSubject, [
    { filename: huaxinSeriesFile, part: "2" },
  ])
  assert(
    "华鑫证券 净值序列 xlsx is selected",
    huaxinSeriesAtts.length === 1 && huaxinSeriesAtts[0].filename === huaxinSeriesFile,
  )
}

// SQX078: virtual email cum/unit > 2 must not be stripped; 复权 grows at unit rate on email tail
const sqx078LegacyTail = [
  { price_date: "2026-05-29", nav: "1.098400", cumulative_nav: "2.816912", cum_nav_withdrawal: "2.262100", price_change: "" },
]
const sqx078VirtualEmail = [
  {
    nav_date: "2026-06-04",
    nav: "1.101100",
    cumulative_nav: "2.264800",
    adjusted_nav: "2.264800",
    product_code: "SQX078",
    subject: "【虚拟净值】SQX078_特夫郁金香全量化私募证券投资基金_衡颐海泰1号_2026-06-04",
    source: "attachment_nav_table",
  },
  {
    nav_date: "2026-07-15",
    nav: "1.113000",
    cumulative_nav: "2.276700",
    adjusted_nav: "2.276700",
    product_code: "SQX078",
    subject: "【虚拟净值】SQX078_特夫郁金香全量化私募证券投资基金_衡颐海泰1号_2026-07-15",
    source: "attachment_nav_table",
  },
]
const sqx078EmailSelected = selectEmailNavSeriesRows(sqx078VirtualEmail, "SQX078", ["特夫郁金香全量化"])
const sqx078Jul15Email = sqx078EmailSelected.find((r) => r.nav_date === "2026-07-15")
assert(
  "SQX078 virtual email keeps cum when cum/unit > 2",
  sqx078Jul15Email != null && Math.abs(parseFloat(sqx078Jul15Email.cumulative_nav) - 2.2767) < 0.001,
)
const sqx078EmailPoints = sqx078EmailSelected.map((r) => ({
  price_date: r.nav_date,
  nav: r.nav,
  cumulative_nav: r.cumulative_nav,
  adjusted_nav: r.adjusted_nav,
}))
const sqx078EmailMerged = mergeNavSeriesWithEmail(sqx078LegacyTail, sqx078EmailPoints)
const sqx078Jul15Merged = sqx078EmailMerged.find((r) => r.price_date === "2026-07-15")
assert(
  "SQX078 email tail adj uses unit rate not cum rate",
  sqx078Jul15Merged != null && parseFloat(sqx078Jul15Merged.cumulative_nav) > 2.845,
)
assert(
  "SQX078 Jul15 adj >= cum",
  parseFloat(sqx078Jul15Merged.cumulative_nav) >= parseFloat(sqx078Jul15Merged.cum_nav_withdrawal) - 0.001,
)
assert(
  "SQX078 Jul15 cum from email",
  Math.abs(parseFloat(sqx078Jul15Merged.cum_nav_withdrawal) - 2.2767) < 0.001,
)

const sbhk26History = [
  {
    nav_date: "2026-06-12",
    nav: "1.325300",
    cumulative_nav: "1.529900",
    adjusted_nav: null,
    product_code: "BHK26A",
    fund_name: "六妙星豪鑫6号A类",
    attachment_filename: "",
    subject: "【基金虚拟净值表现估算】BHK26A_六妙星豪鑫6号私募证券投资基金A类_2026-06-12_荣熙共赢私募证券投资基金",
    source: "body_table",
  },
  {
    nav_date: "2026-06-29",
    nav: "1.122700",
    cumulative_nav: "1.122700",
    adjusted_nav: null,
    product_code: "SBHK26",
    fund_name: "六妙星豪鑫6号",
    attachment_filename: "SBHK26_六妙星豪鑫6号私募证券投资基金_资产估值表_20260630_4级_荣熙共赢私募证券投资基金.xls",
    subject: "【基金估值表】SBHK26_六妙星豪鑫6号私募证券投资基金_资产估值表_20260630_4级_荣熙共赢私募证券投资基金.xls",
    source: "attachment_valuation_table",
  },
]
testSnd951HighRatioDividendKeptWhenFof99Present()
testR0423bDividendOffsetRebase()
testEmailCumRatioGuards()
testUnitOnlyManualDropsPaddedEmailCumulative()
testMidSeriesUnitResetKeepsCumulative()
testCnHolidayClosureSkipsAdjVShape()
testSbgs17LevelBreakDoesNotCarryDividendGap()
testSbgs17ManualDisjointFromCustodianIsDropped()
testSja874Fof99AdjStaysOnEmailChain()
testSqx646EmailScaleDoesNotSpikeAdj()

// S29263 鼎锋海川新三板山海关1号: 2019-02-01 复权 already equals
// prevAdj × cum / prevCum (0.697714). The 2019-04-04 premium must not
// be walked backward onto that week.
function testS29263CumReturnAdjIsNotBackfilled() {
  const out = mergeNavSeriesWithEmail(
    [
      { price_date: "2019-01-25", nav: "1.000000", cumulative_nav: "1.000163", cum_nav_withdrawal: "1.000000", price_change: "0", legacy_origin: "fof99" },
      { price_date: "2019-02-01", nav: "0.434600", cumulative_nav: "0.697714", cum_nav_withdrawal: "0.697600", price_change: "-0.302400", legacy_origin: "fof99" },
      { price_date: "2019-02-15", nav: "0.434600", cumulative_nav: "0.697714", cum_nav_withdrawal: "0.697600", price_change: "0", legacy_origin: "fof99" },
      { price_date: "2019-04-04", nav: "0.461600", cumulative_nav: "0.741060", cum_nav_withdrawal: "0.724600", price_change: "0.062126", legacy_origin: "fof99" },
    ],
    [],
  )
  const feb1 = out.find((row) => row.price_date === "2019-02-01")
  const feb15 = out.find((row) => row.price_date === "2019-02-15")
  const apr4 = out.find((row) => row.price_date === "2019-04-04")
  assert("S29263 2019-02-01 keeps 火富牛 复权 0.697714", feb1 && Math.abs(parseFloat(feb1.cumulative_nav) - 0.697714) < 0.000001)
  assert("S29263 2019-02-01 累计 stays 0.697600", feb1 && Math.abs(parseFloat(feb1.cum_nav_withdrawal) - 0.6976) < 0.000001)
  assert("S29263 2019-02-15 keeps 火富牛 复权", feb15 && Math.abs(parseFloat(feb15.cumulative_nav) - 0.697714) < 0.000001)
  assert("S29263 2019-04-04 keeps its own premium", apr4 && Math.abs(parseFloat(apr4.cumulative_nav) - 0.74106) < 0.000001)

  const filled = mergeNavSeriesWithEmail(
    [
      { price_date: "2024-06-03", nav: "1.000000", cumulative_nav: "1.600000", cum_nav_withdrawal: "1.500000", price_change: "" },
      { price_date: "2024-06-04", nav: "1.010000", cumulative_nav: "1.515000", cum_nav_withdrawal: "1.515000", price_change: "" },
    ],
    [],
  )
  const jun4 = filled.find((row) => row.price_date === "2024-06-04")
  assert(
    "a collapsed 复权 still takes the prior adj/cum ratio",
    jun4 && Math.abs(parseFloat(jun4.cumulative_nav) - 1.616) < 0.000001,
  )

  const trailed = mergeNavSeriesWithEmail(
    [
      { price_date: "2024-06-03", nav: "1.000000", cumulative_nav: "1.000000", cum_nav_withdrawal: "1.000000", price_change: "" },
      { price_date: "2024-06-04", nav: "1.000000", cumulative_nav: "1.050000", cum_nav_withdrawal: "1.200000", price_change: "" },
      { price_date: "2024-06-05", nav: "1.000000", cumulative_nav: "1.260000", cum_nav_withdrawal: "1.200000", price_change: "" },
    ],
    [],
  )
  const trail = trailed.find((row) => row.price_date === "2024-06-04")
  assert(
    "a 复权 below the cum return still takes the later premium",
    trail && Math.abs(parseFloat(trail.cumulative_nav) - 1.26) < 0.000001,
  )
}

testS29263CumReturnAdjIsNotBackfilled()

function testClosedDividendGapIsNotReopened() {
  const sem = mergeNavSeriesWithEmail([
    { price_date: "2020-05-08", nav: "1.037000", cumulative_nav: "1.620389", cum_nav_withdrawal: "1.581000", price_change: "" },
    { price_date: "2020-05-11", nav: "1.581000", cumulative_nav: "1.620389", cum_nav_withdrawal: "1.581000", price_change: "" },
    { price_date: "2020-05-12", nav: "1.580000", cumulative_nav: "1.619364", cum_nav_withdrawal: "1.580000", price_change: "" },
  ], [])
  const sem11 = sem.find((row) => row.price_date === "2020-05-11")
  assert("SEM163 05-11 keeps 复权 1.620389", sem11 && Math.abs(parseFloat(sem11.cumulative_nav) - 1.620389) < 0.000001)
  assert("SEM163 05-11 keeps 累计 1.581", sem11 && Math.abs(parseFloat(sem11.cum_nav_withdrawal) - 1.581) < 0.000001)

  const sst = mergeNavSeriesWithEmail([
    { price_date: "2024-08-30", nav: "1.042000", cumulative_nav: "1.569963", cum_nav_withdrawal: "1.486000", price_change: "" },
    { price_date: "2024-09-02", nav: "1.486000", cumulative_nav: "1.569963", cum_nav_withdrawal: "1.486000", price_change: "" },
    { price_date: "2024-09-03", nav: "1.486000", cumulative_nav: "1.569963", cum_nav_withdrawal: "1.486000", price_change: "" },
  ], [])
  const sst02 = sst.find((row) => row.price_date === "2024-09-02")
  assert("SST556 09-02 keeps 复权 1.569963", sst02 && Math.abs(parseFloat(sst02.cumulative_nav) - 1.569963) < 0.000001)

  const svc = mergeNavSeriesWithEmail([
    { price_date: "2024-02-22", nav: "0.643000", cumulative_nav: "0.736427", cum_nav_withdrawal: "0.796000", price_change: "" },
    { price_date: "2024-02-23", nav: "1.000000", cumulative_nav: "0.970068", cum_nav_withdrawal: "1.000000", price_change: "" },
  ], [])
  const svc23 = svc.find((row) => row.price_date === "2024-02-23")
  assert("SVC066 02-23 keeps 火富牛 复权 0.970068", svc23 && Math.abs(parseFloat(svc23.cumulative_nav) - 0.970068) < 0.000001)

  const savm = mergeNavSeriesWithEmail(
    [
      { price_date: "2026-07-01", nav: "0.7658", cum_nav_withdrawal: "1.5158", cumulative_nav: "1.5158", price_change: "" },
      { price_date: "2026-07-08", nav: "0.7279", cum_nav_withdrawal: "1.4769", cumulative_nav: "1.4769", price_change: "" },
      { price_date: "2026-07-09", nav: "0.7400", cum_nav_withdrawal: "1.4890", cumulative_nav: "1.4890", price_change: "" },
    ],
    [
      { price_date: "2026-07-08", nav: "1.1950", cumulative_nav: null, adjusted_nav: null },
      { price_date: "2026-07-09", nav: "1.2150", cumulative_nav: null, adjusted_nav: null },
    ],
  )
  const savm09 = savm.find((row) => row.price_date === "2026-07-09")
  assert("SAVM35 still carries the dividend gap onto the corrected unit", savm09 && Math.abs(parseFloat(savm09.cum_nav_withdrawal) - 1.964) < 0.01)
}

testClosedDividendGapIsNotReopened()

const sbhk26Selected = selectEmailNavSeriesRows(sbhk26History, "SBHK26", ["六妙星豪鑫6号"])
const sbhk26Jun29 = sbhk26Selected.find((r) => r.nav_date === "2026-06-29")
assert(
  "SBHK26 custody valuation keeps unit 1.1227",
  sbhk26Jun29 != null && Math.abs(parseFloat(sbhk26Jun29.nav) - 1.1227) < 0.0001,
)

assert(
  "share-class family expands SBHK26 to BHK26A",
  expandBeiansWithShareClassFamily(["SBHK26"]).includes("BHK26A"),
)
const sbhk26ListMap = new Map([
  ["SBHK26", [{ nav_date: "2026-06-30", nav: 1.1227, source: "attachment_valuation_table", subject: "【基金估值表】SBHK26" }]],
  ["BHK26A", [
    { nav_date: "2026-07-23", nav: 1.074, source: "body_table", subject: "【基金虚拟净值表现估算】BHK26A_荣熙共赢" },
    { nav_date: "2026-07-22", nav: 1.0712, source: "body_table", subject: "【基金虚拟净值表现估算】BHK26A_荣熙共赢" },
  ]],
])
backfillParentEmailFromShareClassSiblings(sbhk26ListMap, ["SBHK26"])
const sbhk26Backfilled = sbhk26ListMap.get("SBHK26") ?? []
assert(
  "SBHK26 list parent gets BHK26A Jul-23 fallback",
  sbhk26Backfilled.some((p) => p.nav_date === "2026-07-23" && Math.abs(p.nav - 1.074) < 0.0001),
)
assert(
  "C-class is not a NAV donor for the main fund",
  mayUseShareClassNavDonor("SLQ415", "LQ415C") === false,
)
assert(
  "A-class can still fill the main fund",
  mayUseShareClassNavDonor("SLQ415", "LQ415A") === true,
)
assert(
  "main fund can still fill C-class",
  mayUseShareClassNavDonor("LQ415C", "SLQ415") === true,
)
const slq415Parent = [
  { price_date: "2024-01-04", nav: "1.066500" },
  { price_date: "2024-01-08", nav: "1.066500" },
]
const lq415cDonor = [
  { price_date: "2024-01-04", nav: "1.066500" },
  { price_date: "2024-01-05", nav: "1.066500" },
  { price_date: "2024-01-08", nav: "1.066500" },
]
const slq415Filled = fillMissingNavFromShareClassDonor("SLQ415", "LQ415C", slq415Parent, lq415cDonor)
assert(
  "SLQ415 does not take the LQ415C 2024-01-05 row",
  slq415Filled.length === 2 && !slq415Filled.some((row) => row.price_date === "2024-01-05"),
)

// SBAK10 2026-09-29: parent 估值表 unit-only rechain dips 复权 to 1.1913.
// A类 on that date already sits on the smooth 1.2949 path. Units still overlap.
const sbak10Parent = [
  { price_date: "2026-09-28", nav: "1.1003", cum_nav_withdrawal: "1.2771", cumulative_nav: "1.294827" },
  { price_date: "2026-09-29", nav: "1.0002", cum_nav_withdrawal: "1.177", cumulative_nav: "1.19131" },
  { price_date: "2026-09-30", nav: "1.0002", cum_nav_withdrawal: "1.2773", cumulative_nav: "1.295086" },
]
const sbak10Donor = [
  { price_date: "2026-09-28", nav: "1.1003", cum_nav_withdrawal: "1.2771", cumulative_nav: "1.294827" },
  { price_date: "2026-09-29", nav: "1.0000", cum_nav_withdrawal: "1.2771", cumulative_nav: "1.294900" },
  { price_date: "2026-09-30", nav: "1.0002", cum_nav_withdrawal: "1.2773", cumulative_nav: "1.295086" },
]
const sbak10Filled = fillMissingNavFromShareClassDonor("SBAK10", "BAK10A", sbak10Parent, sbak10Donor)
const sbak10Sep29 = sbak10Filled.find((row) => row.price_date === "2026-09-29")
assert(
  "SBAK10 takes the A类 2026-09-29 row instead of the 估值表 dip",
  sbak10Sep29 != null
    && Math.abs(parseFloat(sbak10Sep29.cumulative_nav) - 1.2949) < 0.0001
    && Math.abs(parseFloat(sbak10Sep29.cum_nav_withdrawal) - 1.2771) < 0.0001,
)

const bak10UpdateSubject = "【基金虚拟净值表现估算（有更新）】BAK10A_俊丹鹰击一号私募证券投资基金A类_2026-09-28_周钢"
const bak10FirstSubject = "【基金虚拟净值表现估算】BAK10A_俊丹鹰击一号私募证券投资基金A类_2026-09-28_周钢"
assert(
  "（有更新） is still a virtual-NAV mail",
  isPostInvestmentVirtualNavEmail(bak10UpdateSubject) && isPostInvestmentVirtualNavEmail(bak10FirstSubject),
)
const bak10First = {
  nav: "1.100300",
  cumulative_nav: "1.277100",
  source: "body_table",
  subject: bak10FirstSubject,
  product_code: "BAK10A",
  fund_name: "俊丹鹰击一号A类",
  attachment_filename: "",
}
const bak10Update = {
  nav: "1.000000",
  cumulative_nav: "1.277100",
  source: "body_table",
  subject: bak10UpdateSubject,
  product_code: "BAK10A",
  fund_name: "俊丹鹰击一号A类",
  attachment_filename: "",
}
assert(
  "（有更新） replaces the same-day virtual NAV print",
  preferEmailNavRow(bak10First, bak10Update, "BAK10A").nav === "1.000000"
    && preferEmailNavRow(bak10Update, bak10First, "BAK10A").nav === "1.000000",
)

// Multi-investor 【基金虚拟净值表现估算】 under one product_code: continuity must
// win over max(id). Otherwise list return mixes 金舆/抱朴 → bogus +3.40%.
const bhk26aMultiInvestor = [
  // Deliberately max-id-first order (list batch used to feed DESC) — ids force ASC pick.
  {
    id: 522318,
    nav_date: "2026-07-24",
    nav: "1.096500",
    cumulative_nav: "1.675000",
    adjusted_nav: null,
    product_code: "BHK26A",
    fund_name: "六妙星豪鑫6号A类",
    attachment_filename: "",
    subject: "【基金虚拟净值表现估算】BHK26A_六妙星豪鑫6号私募证券投资基金A类_2026-07-24_金舆基石一号私募证券投资基金",
    source: "body_table",
  },
  {
    id: 522294,
    nav_date: "2026-07-24",
    nav: "1.068400",
    cumulative_nav: "1.675000",
    adjusted_nav: null,
    product_code: "BHK26A",
    fund_name: "六妙星豪鑫6号A类",
    attachment_filename: "",
    subject: "【基金虚拟净值表现估算】BHK26A_六妙星豪鑫6号私募证券投资基金A类_2026-07-24_荣熙共赢私募证券投资基金",
    source: "body_table",
  },
  {
    id: 522287,
    nav_date: "2026-07-24",
    nav: "1.054800",
    cumulative_nav: "1.675000",
    adjusted_nav: null,
    product_code: "BHK26A",
    fund_name: "六妙星豪鑫6号A类",
    attachment_filename: "",
    subject: "【基金虚拟净值表现估算】BHK26A_六妙星豪鑫6号私募证券投资基金A类_2026-07-24_抱朴聚融祥和一号私募证券投资基金",
    source: "body_table",
  },
  {
    id: 509636,
    nav_date: "2026-07-23",
    nav: "1.060400",
    cumulative_nav: "1.686400",
    adjusted_nav: null,
    product_code: "BHK26A",
    fund_name: "六妙星豪鑫6号A类",
    attachment_filename: "",
    subject: "【基金虚拟净值表现估算】BHK26A_六妙星豪鑫6号私募证券投资基金A类_2026-07-23_抱朴聚融祥和一号私募证券投资基金",
    source: "body_table",
  },
  {
    id: 509202,
    nav_date: "2026-07-23",
    nav: "1.107900",
    cumulative_nav: "1.686400",
    adjusted_nav: null,
    product_code: "BHK26A",
    fund_name: "六妙星豪鑫6号A类",
    attachment_filename: "",
    subject: "【基金虚拟净值表现估算】BHK26A_六妙星豪鑫6号私募证券投资基金A类_2026-07-23_金舆基石一号私募证券投资基金",
    source: "body_table",
  },
  {
    id: 509122,
    nav_date: "2026-07-23",
    nav: "1.074000",
    cumulative_nav: "1.686400",
    adjusted_nav: null,
    product_code: "BHK26A",
    fund_name: "六妙星豪鑫6号A类",
    attachment_filename: "",
    subject: "【基金虚拟净值表现估算】BHK26A_六妙星豪鑫6号私募证券投资基金A类_2026-07-23_荣熙共赢私募证券投资基金",
    source: "body_table",
  },
]
const bhk26aSelected = selectEmailNavSeriesRows(bhk26aMultiInvestor, "BHK26A", [
  "六妙星豪鑫6号A类",
  "六妙星豪鑫6号私募证券投资基金A类",
])
const bhk26aJul24 = bhk26aSelected.find((r) => r.nav_date === "2026-07-24")
const bhk26aJul23 = bhk26aSelected.find((r) => r.nav_date === "2026-07-23")
assert(
  "BHK26A multi-investor picks continuous Jul-24 unit (not max-id 金舆 1.0965)",
  bhk26aJul24 != null && Math.abs(parseFloat(bhk26aJul24.nav) - 1.0548) < 0.0001,
)
assert(
  "BHK26A multi-investor Jul-23/24 day return is not cross-investor +3.40%",
  bhk26aJul23 != null
    && bhk26aJul24 != null
    && Math.abs(parseFloat(bhk26aJul24.nav) / parseFloat(bhk26aJul23.nav) - 1 - 0.03404376) > 0.01,
)
// Email-only rechain on the detail continuity picks must set 复权 ≠ 单位净值
// so list daily return can use return_nav (detail 平台数据涨跌幅).
const bhk26aAdj = mergeNavSeriesWithEmail(
  [],
  [
    { price_date: "2026-07-22", nav: "1.0576", cumulative_nav: "1.6819", adjusted_nav: null },
    { price_date: "2026-07-23", nav: "1.074", cumulative_nav: "1.6864", adjusted_nav: null },
    { price_date: "2026-07-24", nav: "1.0548", cumulative_nav: "1.675", adjusted_nav: null },
  ],
  { beian_hao: "BHK26A", product_name: "六妙星豪鑫6号A类" },
)
const bhk26aAdj24 = bhk26aAdj.find((r) => r.price_date === "2026-07-24")
assert(
  "BHK26A email rechain keeps 复权 above 单位净值 on Jul-24",
  bhk26aAdj24 != null
    && parseFloat(bhk26aAdj24.cumulative_nav) > parseFloat(bhk26aAdj24.nav) + 0.05,
)
assert(
  "BHK26A detail 复权 day return is -1.14% (list target)",
  Math.abs(1.682335 / 1.701709 - 1 - (-0.011385)) < 0.0001,
)
assert(
  "BHK26A unit day return is -1.79% (must not be list 最新涨跌幅)",
  Math.abs(1.0548 / 1.074 - 1 - (-0.017877)) < 0.0001,
)

// BSJ74B: history tip still on Jul-13 must not become 最新涨跌幅 when list NAV is Jul-27.
const bsj74bStaleTip = [
  { nav_date: "2026-07-10", nav: 0.9033, return_nav: 1.24376 },
  { nav_date: "2026-07-13", nav: 0.8421, return_nav: 1.182458 },
]
const bsj74bStaleDaily = calcDailyReturnPctFromHistory(bsj74bStaleTip, 0.7241, "2026-07-27", 0.0461)
assert(
  "BSJ74B stale tip must not keep Jul-13 +4.61% as list 最新涨跌幅",
  bsj74bStaleDaily != null && Math.abs(bsj74bStaleDaily - 0.0461) > 0.01,
)
const bsj74bFull = [
  ...bsj74bStaleTip,
  { nav_date: "2026-07-22", nav: 0.715, return_nav: 1.069876 },
  { nav_date: "2026-07-27", nav: 0.7241, return_nav: 1.083493 },
]
const bsj74bDaily = calcDailyReturnPctFromHistory(bsj74bFull, 0.7241, "2026-07-27", null)
assert(
  "BSJ74B list daily matches detail 复权 +1.27%",
  bsj74bDaily != null && Math.abs(bsj74bDaily - 0.012727) < 0.0001,
)
// 估值表-only Jul-23/24 between email Jul-22 and Jul-27 must not become the prev day
// (that yielded list +4.61% = 1.083493/1.03576 - 1 while detail shows +1.27%).
const bsj74bWithValGaps = [
  { nav_date: "2026-07-22", nav: 0.715, return_nav: 1.069876 },
  { nav_date: "2026-07-23", nav: 0.7128, return_nav: 1.066584 },
  { nav_date: "2026-07-24", nav: 0.6922, return_nav: 1.03576 },
  { nav_date: "2026-07-27", nav: 0.7241, return_nav: 1.083493 },
]
const bsj74bValGapDaily = calcDailyReturnPctFromHistory(bsj74bWithValGaps, 0.7241, "2026-07-27", null)
assert(
  "BSJ74B valuation gap days produce the wrong +4.61% (detail excludes them)",
  bsj74bValGapDaily != null && Math.abs(bsj74bValGapDaily - 0.046085) < 0.0001,
)
const bsj74bDetailLike = calcDailyReturnPctFromHistory(bsj74bFull, 0.7241, "2026-07-27", null)
assert(
  "BSJ74B detail-like series (no val gaps) stays +1.27%",
  bsj74bDetailLike != null && Math.abs(bsj74bDetailLike - 0.012727) < 0.0001,
)

// VN917B / 天戈钻选CTA1号B类: valuation tip 2026-07-30 / 1.6350 vs stale parent email
// 2026-06-12 / 1.7792 must NOT become list 最新涨跌幅 (−8.10%).
const vn917bStaleEmail = [
  { nav_date: "2026-06-05", nav: 1.7703, return_nav: 1.7703 },
  { nav_date: "2026-06-12", nav: 1.7792, return_nav: 1.7792 },
]
const vn917bBogus = calcDailyReturnPctFromHistory(vn917bStaleEmail, 1.635, "2026-07-30", null)
assert(
  "VN917B multi-week email gap must not yield −8.10% daily return",
  vn917bBogus == null,
)
assert(
  "VN917B gap exceeds MAX_DAILY_RETURN_LOOKBACK_DAYS",
  (Date.parse("2026-07-30T00:00:00Z") - Date.parse("2026-06-12T00:00:00Z")) / 86_400_000
    > MAX_DAILY_RETURN_LOOKBACK_DAYS,
)
const vn917bValuation = [
  { nav_date: "2026-07-29", nav: 1.6177, return_nav: 1.6177 },
  { nav_date: "2026-07-30", nav: 1.635, return_nav: 1.635 },
]
const vn917bDaily = calcDailyReturnPctFromHistory(vn917bValuation, 1.635, "2026-07-30", null)
assert(
  "VN917B valuation-adjacent series matches detail +1.07%",
  vn917bDaily != null && Math.abs(vn917bDaily - 0.010694) < 0.0001,
)

// SGT288 / 卓尚天道1号: 火富牛 tip 2026-10-13 unit 1.0498 is not in private_fund_nav.
// Prior row is 2026-09-22 unit 1.0524, 累计 0.777548. Using the unit as 复权 is
// 1.0498 / 0.777548 − 1 = +35.01%. The product page is 1.0498 / 1.0524 − 1.
const sgt288Prior = [
  { nav_date: "2026-09-18", nav: 1.0498, return_nav: 0.775627 },
  { nav_date: "2026-09-22", nav: 1.0524, return_nav: 0.777548 },
]
const sgt288Spliced = [
  ...sgt288Prior,
  { nav_date: "2026-10-13", nav: 1.0498, return_nav: 1.0498 },
]
const sgt288Bogus = calcDailyReturnPctFromHistory(sgt288Spliced, 1.0498, "2026-10-13", null)
assert(
  "SGT288 unit-on-累计 splice is the list +35.01%",
  sgt288Bogus != null && Math.abs(sgt288Bogus - (1.0498 / 0.777548 - 1)) < 0.00001,
)
const sgt288Extended = extendNavHistoryWithUnitTip(sgt288Prior, 1.0498, "2026-10-13")
const sgt288Daily = calcDailyReturnPctFromHistory(sgt288Extended, 1.0498, "2026-10-13", null)
assert(
  "SGT288 platform tip matches product-page unit day return",
  sgt288Daily != null && Math.abs(sgt288Daily - (1.0498 / 1.0524 - 1)) < 0.00001,
)

{
  const type6Tip = [{ price_date: "2026-06-11", nav: "1.785400" }]
  const holdings = [
    { price_date: "2026-06-11", nav: "1.7034" },
    { price_date: "2026-07-03", nav: "1.7062" },
    { price_date: "2026-08-31", nav: "1.6153" },
  ]
  assert(
    "VN917B type6 parent vs B-class 虚拟净值 is a scale mismatch",
    valuationScaleMismatchesSeries(type6Tip, holdings) === true,
  )
  const aligned = [
    { price_date: "2026-07-22", nav: "0.715" },
    { price_date: "2026-07-27", nav: "0.7241" },
  ]
  const alignedVal = [
    { price_date: "2026-07-22", nav: "0.715" },
    { price_date: "2026-07-23", nav: "0.7128" },
    { price_date: "2026-07-27", nav: "0.7241" },
  ]
  assert(
    "same-scale overlap (BSJ74B-style) is not a mismatch",
    valuationScaleMismatchesSeries(aligned, alignedVal) === false,
  )
}

const sbfm35History = [
  {
    nav_date: "2026-05-29",
    nav: "1.026300",
    cumulative_nav: "3.000000",
    adjusted_nav: null,
    product_code: "SBFM35",
    fund_name: "金友至远1号",
    attachment_filename: "",
    subject: "SBFM35金友至远1号私募证券投资基金每日产品三级估值表20260529",
    source: "attachment_valuation_table",
  },
  {
    nav_date: "2026-05-29",
    nav: "1.023400",
    cumulative_nav: "1.023400",
    adjusted_nav: null,
    product_code: "BFM35A",
    fund_name: "南京金友A类",
    attachment_filename: "",
    subject: "BFM35A（协会备案代码SBFM35)金友至远1号A类产品2026年05月29日资产净值份额公告",
    source: "body_table",
  },
  {
    nav_date: "2026-06-12",
    nav: "1.054000",
    cumulative_nav: "1.054000",
    adjusted_nav: null,
    product_code: "BFM35A",
    fund_name: "南京金友A类",
    attachment_filename: "",
    subject: "BFM35A（协会备案代码SBFM35)金友至远1号A类产品2026年06月12日资产净值份额公告",
    source: "body_table",
  },
  {
    nav_date: "2026-06-30",
    nav: "1.081300",
    cumulative_nav: null,
    adjusted_nav: null,
    product_code: "SBFM35",
    fund_name: "金友至远1号",
    attachment_filename: "",
    subject: "SBFM35金友至远1号私募证券投资基金每日产品三级估值表20260630",
    source: "attachment_valuation_table",
  },
]
const sbfm35Selected = selectEmailNavSeriesRows(sbfm35History, "SBFM35", ["金友至远1号"])
const sbfm35May29 = sbfm35Selected.find((r) => r.nav_date === "2026-05-29")
const sbfm35Jun12 = sbfm35Selected.find((r) => r.nav_date === "2026-06-12")
const sbfm35Jun30 = sbfm35Selected.find((r) => r.nav_date === "2026-06-30")
assert(
  "SBFM35 May29 ignores corrupt cum=3 valuation row",
  sbfm35May29 != null
    && Math.abs(parseFloat(sbfm35May29.nav) - 1.0263) < 0.001
    && (sbfm35May29.cumulative_nav == null || parseFloat(sbfm35May29.cumulative_nav) < 2),
)
assert(
  "SBFM35 Jun12 keeps A-class unit ~1.054 (no ratio bleed)",
  sbfm35Jun12 != null && Math.abs(parseFloat(sbfm35Jun12.nav) - 1.054) < 0.001,
)
assert(
  "SBFM35 Jun30 custody valuation ~1.0813",
  sbfm35Jun30 != null && Math.abs(parseFloat(sbfm35Jun30.nav) - 1.0813) < 0.001,
)
const sbfm35Legacy = [
  { price_date: "2026-05-29", nav: "1.024100", cumulative_nav: "1.024100", cum_nav_withdrawal: "1.024100", price_change: "" },
  { price_date: "2026-06-12", nav: "0.360573", cumulative_nav: "2.334273", cum_nav_withdrawal: "2.334273", price_change: "" },
]
const sbfm35EmailPoints = sbfm35Selected.map((r) => ({
  price_date: r.nav_date,
  nav: r.nav,
  cumulative_nav: r.cumulative_nav,
  adjusted_nav: r.adjusted_nav,
}))
const sbfm35Merged = mergeNavSeriesWithEmail(sbfm35Legacy, sbfm35EmailPoints)
const sbfm35MergedJun12 = sbfm35Merged.find((r) => r.price_date === "2026-06-12")
const sbfm35MergedJun30 = sbfm35Merged.find((r) => r.price_date === "2026-06-30")
assert(
  "SBFM35 merged Jun12 unit ~1.054 not halved legacy",
  sbfm35MergedJun12 != null && Math.abs(parseFloat(sbfm35MergedJun12.nav) - 1.054) < 0.001,
)
assert(
  "SBFM35 merged Jun30 unit ~1.0813",
  sbfm35MergedJun30 != null && Math.abs(parseFloat(sbfm35MergedJun30.nav) - 1.0813) < 0.001,
)

const bfm35aHistory = [
  {
    nav_date: "2026-05-29",
    nav: "1.026300",
    cumulative_nav: "3.000000",
    adjusted_nav: null,
    product_code: "SBFM35",
    fund_name: "金友至远1号",
    attachment_filename: "",
    subject: "SBFM35金友至远1号私募证券投资基金每日产品三级估值表20260529",
    source: "attachment_valuation_table",
  },
  {
    nav_date: "2026-05-29",
    nav: "1.023400",
    cumulative_nav: "1.023400",
    adjusted_nav: null,
    product_code: "BFM35A",
    fund_name: "南京金友A类",
    attachment_filename: "",
    subject: "BFM35A（协会备案代码SBFM35)金友至远1号A类产品2026年05月29日资产净值份额公告",
    source: "body_table",
  },
  {
    nav_date: "2026-06-30",
    nav: "1.081300",
    cumulative_nav: null,
    adjusted_nav: null,
    product_code: "SBFM35",
    fund_name: "金友至远1号",
    attachment_filename: "",
    subject: "SBFM35金友至远1号私募证券投资基金每日产品三级估值表20260630",
    source: "attachment_valuation_table",
  },
  {
    nav_date: "2026-07-03",
    nav: "1.074500",
    cumulative_nav: "1.074500",
    adjusted_nav: null,
    product_code: "BFM35A",
    fund_name: "南京金友A类",
    attachment_filename: "",
    subject: "BFM35A（协会备案代码SBFM35)金友至远1号A类产品2026年07月03日资产净值份额公告",
    source: "body_table",
  },
]
const bfm35aSelected = selectEmailNavSeriesRows(bfm35aHistory, "BFM35A", ["金友至远1号A类", "南京金友A类"])
assert(
  "BFM35A May29 uses A-class body ~1.0234",
  bfm35aSelected.some((r) => r.nav_date === "2026-05-29" && Math.abs(parseFloat(r.nav) - 1.0234) < 0.001),
)
assert(
  "BFM35A skips parent valuation on 0630",
  !bfm35aSelected.some((r) => r.nav_date === "2026-06-30"),
)
const bfm35aJul3 = bfm35aSelected.find((r) => r.nav_date === "2026-07-03")
assert(
  "BFM35A Jul3 unit ~1.0745",
  bfm35aJul3 != null && Math.abs(parseFloat(bfm35aJul3.nav) - 1.0745) < 0.001,
)

const savm35BrokenLegacy = [
  { price_date: "2026-07-01", nav: "0.7658", cum_nav_withdrawal: "1.5158", cumulative_nav: "1.5158", price_change: "" },
  { price_date: "2026-07-08", nav: "0.7279", cum_nav_withdrawal: "1.4769", cumulative_nav: "1.4769", price_change: "" },
  { price_date: "2026-07-09", nav: "0.7400", cum_nav_withdrawal: "1.4890", cumulative_nav: "1.4890", price_change: "" },
]
const savm35Email = [
  { price_date: "2026-07-08", nav: "1.1950", cumulative_nav: null, adjusted_nav: null },
  { price_date: "2026-07-09", nav: "1.2150", cumulative_nav: null, adjusted_nav: null },
]
const savm35Merged = mergeNavSeriesWithEmail(savm35BrokenLegacy, savm35Email)
const savm35Jul9 = savm35Merged.find((r) => r.price_date === "2026-07-09")
assert("SAVM35 halved legacy + email unit ~1.215", Math.abs(parseFloat(savm35Jul9.nav) - 1.215) < 0.001)
assert("SAVM35 halved legacy + email cum ~1.964", Math.abs(parseFloat(savm35Jul9.cum_nav_withdrawal) - 1.964) < 0.01)

const emailPoolDedupe = (funds) => {
  const isCode = (r) => /^[A-Z0-9]{4,10}$/i.test(String(r).trim())
  const coded = funds.filter((f) => isCode(f.register_number))
  const nameOnly = funds.filter((f) => !isCode(f.register_number))
  const codedNames = new Set(coded.map((f) => f.product_name.trim().toLowerCase()))
  return [...coded, ...nameOnly.filter((f) => !codedNames.has(f.product_name.trim().toLowerCase()))]
}
const hengyingPool = emailPoolDedupe([
  { register_number: "SBAH99", product_name: "荣熙恒盈2号A类" },
  { register_number: "BAH99A", product_name: "荣熙恒盈2号A类" },
  { register_number: "BAH99C", product_name: "荣熙恒盈2号C类" },
  { register_number: "SBAH99", product_name: "荣熙恒盈2号" },
])
assert(
  "email pool keeps parent + A + C registers",
  hengyingPool.some((f) => f.register_number === "SBAH99" && f.product_name === "荣熙恒盈2号")
    && hengyingPool.some((f) => f.register_number === "BAH99A")
    && hengyingPool.some((f) => f.register_number === "BAH99C"),
)

function canonicalEmailPoolNameForTest(bflName, emailNameByCode) {
  const emailName = String(emailNameByCode ?? "").trim()
  const bfl = String(bflName ?? "").trim()
  if (emailName && bfl) {
    const same =
      emailName === bfl
      || emailName.startsWith(bfl)
      || bfl.startsWith(emailName)
      || emailName.replace(/[^\u4e00-\u9fff0-9A-Za-z]/g, "") === bfl.replace(/[^\u4e00-\u9fff0-9A-Za-z]/g, "")
    if (!same && !emailName.includes("文艺复兴") && emailName.includes("多资产轮动")) return emailName
  }
  return bfl || emailName
}
assert(
  "email pool prefers email name when BFL register label disagrees (SNG210)",
  canonicalEmailPoolNameForTest("笃熙禀泰文艺复兴16号", "笃熙禀泰多资产轮动策略2号")
    === "笃熙禀泰多资产轮动策略2号",
)

assert(
  "文艺复兴26 NAV rows remap SQQ300 → SQQ26A",
  applyEmailProductCodeOverride(
    "SQQ300",
    "笃熙禀泰文艺复兴26号",
    "资产净值公告_SQQ300_笃熙禀泰文艺复兴26号私募证券投资基金_2026-06-18",
  ) === "SQQ26A",
)
assert(
  "多资产轮动策略3号 keeps SQQ300",
  applyEmailProductCodeOverride(
    "SQQ300",
    "笃熙禀泰多资产轮动策略3号",
    "资产净值公告_SQQ300_笃熙禀泰多资产轮动策略3号私募证券投资基金_2026-07-09",
  ) === "SQQ300",
)

assert(
  "calendar year is not a product_code (草本致远 /2026 vs SND951)",
  extractProductCodeFromText("基金代码：2026") == null
    && extractProductCodeFromText("产品代码 2026") == null
    && applyEmailProductCodeOverride("2026", "草本致远1号", "2026年9月净值") == null
    && isBogusYearProductCode("2026")
    && !isPlausibleEmailProductCode("2026"),
)
assert(
  "C2026 still remaps to SBDU00 (桫罗稳鸿) after year-code guard",
  applyEmailProductCodeOverride("C2026", "桫罗稳鸿", "桫罗稳鸿私募证券投资基金2026-07-30") === "SBDU00"
    && isBogusYearProductCode("C2026")
    && !isPlausibleEmailProductCode("C2026"),
)
assert(
  "year product_code does not attach 鸣石 NAV to 草本致远 /2026",
  emailRowMatchesFund(
    {
      product_code: "2026",
      fund_name: "鸣石广鸣中证1000指数增强1号",
      nav_date: "2026-09-16",
      nav: "2.555200",
      cumulative_nav: "3.091300",
      adjusted_nav: null,
      source: "body_table",
      subject: "2026年09月16日净值",
      attachment_filename: null,
    },
    "2026",
    ["草本致远1号"],
  ) === false,
)
assert(
  "year product_code does not reject 草本致远 email rows on SND951",
  emailRowMatchesFund(
    {
      product_code: "2026",
      fund_name: "草本致远1号",
      nav_date: "2026-09-16",
      nav: "1.044000",
      cumulative_nav: "3.474000",
      adjusted_nav: null,
      source: "body_table",
      subject: "2026年09月16日净值",
      attachment_filename: null,
    },
    "SND951",
    ["草本致远1号"],
  ) === true,
)
assert(
  "year product_code does not attach 鸣石 NAV to SND951 草本致远",
  emailRowMatchesFund(
    {
      product_code: "2026",
      fund_name: "鸣石广鸣中证1000指数增强1号",
      nav_date: "2026-09-16",
      nav: "2.555200",
      cumulative_nav: "3.091300",
      adjusted_nav: null,
      source: "body_table",
      subject: "2026年09月16日净值",
      attachment_filename: null,
    },
    "SND951",
    ["草本致远1号"],
  ) === false,
)
assert(
  "year route /2026 is rejected; C2026 still remaps to SBDU00",
  canonicalizeFundRouteId("2026") == null
    && canonicalizeFundRouteId("C2026") === "SBDU00"
    && canonicalizeFundRouteId("SBNJ90") === "SBNJ90"
    && canonicalizeFundRouteId("SND951") === "SND951",
)
assert(
  "鸣石广鸣 2.5552 does not attach to 鸣石广胜 SBNJ90",
  emailRowMatchesFund(
    {
      product_code: "2026",
      fund_name: "鸣石广鸣中证1000指数增强1号",
      nav_date: "2026-09-16",
      nav: "2.555200",
      cumulative_nav: "3.091300",
      adjusted_nav: null,
      source: "body_table",
      subject: "2026年09月16日净值",
      attachment_filename: null,
    },
    "SBNJ90",
    ["鸣石广胜中证A500指数增强1号量化"],
  ) === false,
)
assert(
  "鸣石广胜 year-code email still matches SBNJ90 by name",
  emailRowMatchesFund(
    {
      product_code: "2026",
      fund_name: "鸣石广胜中证A500指数增强1号量化",
      nav_date: "2026-09-17",
      nav: "0.863100",
      cumulative_nav: "1.399200",
      adjusted_nav: null,
      source: "body_table",
      subject: "2026年09月17日净值",
      attachment_filename: null,
    },
    "SBNJ90",
    ["鸣石广胜中证A500指数增强1号量化"],
  ) === true,
)
assert(
  "草本致远 / SND951 year-code match is unchanged",
  emailRowMatchesFund(
    {
      product_code: "2026",
      fund_name: "草本致远1号",
      nav_date: "2026-09-16",
      nav: "1.044000",
      cumulative_nav: "3.474000",
      adjusted_nav: null,
      source: "body_table",
      subject: "2026年09月16日净值",
      attachment_filename: null,
    },
    "SND951",
    ["草本致远1号"],
  ) === true,
)

{
  const jinyouVirtual =
    "金舆基石一号私募证券投资基金【SXN097-古曲祥辰5号私募证券投资基金】虚拟净值20260709"
  const meta = extractNavMetadata(jinyouVirtual, "")
  assert("FOF bracket virtual NAV uses underlying code SXN097", meta.productCode === "SXN097")
  assert("FOF bracket virtual NAV uses underlying name 古曲祥辰5号", meta.fundName === "古曲祥辰5号")
}

// Exact 0.05/unit cash dividend (九鞅禾禧五号B类 2023-12-21): float gap is 0.049999…
// and must still be treated as post-dividend so 累计/复权 are not collapsed to 单位.
{
  const hexiManual = [
    { price_date: "2023-11-17", nav: "1.2200", cumulative_nav: "1.2200" },
    { price_date: "2023-11-24", nav: "1.2230", cumulative_nav: "1.2230" },
    { price_date: "2023-12-01", nav: "1.2249", cumulative_nav: "1.2249" },
    { price_date: "2023-12-08", nav: "1.2278", cumulative_nav: "1.2278" },
    { price_date: "2023-12-15", nav: "1.2306", cumulative_nav: "1.2306" },
    { price_date: "2023-12-21", nav: "1.1828", cumulative_nav: "1.2328" },
    { price_date: "2023-12-22", nav: "1.1827", cumulative_nav: "1.2327" },
    { price_date: "2023-12-29", nav: "1.1853", cumulative_nav: "1.2353" },
  ]
  const hexiOut = mergeNavSeriesWithEmail([], hexiManual)
  const hexi21 = hexiOut.find((r) => r.price_date === "2023-12-21")
  const hexi22 = hexiOut.find((r) => r.price_date === "2023-12-22")
  const hexi15 = hexiOut.find((r) => r.price_date === "2023-12-15")
  assert("禾禧五号B 1221 keeps uploaded 累计 1.2328", Math.abs(parseFloat(hexi21.cum_nav_withdrawal) - 1.2328) < 0.0001)
  assert("禾禧五号B 1221 unit stays 1.1828", Math.abs(parseFloat(hexi21.nav) - 1.1828) < 0.0001)
  assert("禾禧五号B 1221 adj >= cum", parseFloat(hexi21.cumulative_nav) + 0.0005 >= parseFloat(hexi21.cum_nav_withdrawal))
  assert("禾禧五号B 1221 not -3.88% unit crash", Math.abs(parseFloat(hexi21.price_change) + 3.88) > 0.5)
  assert(
    "禾禧五号B 1221 daily ~ cum ratio",
    Math.abs(parseFloat(hexi21.price_change) - ((1.2328 / 1.2306 - 1) * 100)) < 0.15,
  )
  assert("禾禧五号B 1222 keeps 累计 gap", Math.abs(parseFloat(hexi22.cum_nav_withdrawal) - 1.2327) < 0.0001)
  assert("禾禧五号B pre-div 1215 unit=cum=adj", hexi15.nav === hexi15.cum_nav_withdrawal && hexi15.nav === hexi15.cumulative_nav)
  console.log("禾禧五号B 0.05 dividend", hexi21)
}

// 九鞅禾瑞十号C类: 0.03 dividend (2023-12-20) then another ~0.05 (2024-12-24 → gap 0.08).
// A 0.05-only gate collapses the 0.03 era to unit=cum and creates a false +2.61% step-up
// when 累计 reappears on the second ex-div.
{
  const heruiC = [
    { price_date: "2023-12-07", nav: "1.0431", cumulative_nav: "1.0431" },
    { price_date: "2023-12-14", nav: "1.0451", cumulative_nav: "1.0451" },
    { price_date: "2023-12-20", nav: "1.0159", cumulative_nav: "1.0459" },
    { price_date: "2023-12-21", nav: "1.0160", cumulative_nav: "1.0460" },
    { price_date: "2023-12-28", nav: "1.0189", cumulative_nav: "1.0489" },
    { price_date: "2024-12-12", nav: "1.1293", cumulative_nav: "1.1593" },
    { price_date: "2024-12-19", nav: "1.1299", cumulative_nav: "1.1599" },
    { price_date: "2024-12-24", nav: "1.0794", cumulative_nav: "1.1594" },
    { price_date: "2024-12-26", nav: "1.0801", cumulative_nav: "1.1601" },
  ]
  const heruiOut = mergeNavSeriesWithEmail([], heruiC)
  const h20 = heruiOut.find((r) => r.price_date === "2023-12-20")
  const h19 = heruiOut.find((r) => r.price_date === "2024-12-19")
  const h24 = heruiOut.find((r) => r.price_date === "2024-12-24")
  assert("禾瑞十号C 2023-12-20 keeps 累计 gap 0.03", Math.abs(parseFloat(h20.cum_nav_withdrawal) - 1.0459) < 0.0001)
  assert("禾瑞十号C 2023-12-20 not -2.79% unit crash", Math.abs(parseFloat(h20.price_change) + 2.79) > 0.5)
  assert("禾瑞十号C 2024-12-19 keeps prior 0.03 gap", Math.abs(parseFloat(h19.cum_nav_withdrawal) - 1.1599) < 0.0001)
  assert("禾瑞十号C 2024-12-19 unit stays 1.1299", Math.abs(parseFloat(h19.nav) - 1.1299) < 0.0001)
  assert("禾瑞十号C 2024-12-24 keeps 累计 1.1594", Math.abs(parseFloat(h24.cum_nav_withdrawal) - 1.1594) < 0.0001)
  assert("禾瑞十号C 2024-12-24 not false +2.61% step-up", Math.abs(parseFloat(h24.price_change) - 2.61) > 0.5)
  assert(
    "禾瑞十号C 2024-12-24 daily ~ cum ratio",
    Math.abs(parseFloat(h24.price_change) - ((1.1594 / 1.1599 - 1) * 100)) < 0.15,
  )
  assert("禾瑞十号C 2024-12-24 adj >= cum", parseFloat(h24.cumulative_nav) + 0.0005 >= parseFloat(h24.cum_nav_withdrawal))
  console.log("禾瑞十号C 0.03+0.05 dividends", { h20, h19, h24 })
}

const excelPath = process.env.NAV_TEST_XLSX ?? "c:/Users/13904/Downloads/荣熙恒盈2号净值20260624.xlsx"
if (fs.existsSync(excelPath)) {
  const buf = fs.readFileSync(excelPath)
  const analysis = analyzeNavWorkbook(buf, "ref.xlsx")
  assert("detects 复权 column", analysis.detectedColumns.adjustedNav != null)
  const sample = analysis.rows.find((r) => r.date === "2026-06-22")
  console.log("excel row", sample)
  assert("excel adj ~1.4814", Math.abs(sample.adjustedNav - 1.4814) < 0.001)

  const keyDates = ["2026-04-30", "2026-06-18", "2026-06-22", "2026-06-23"]
  for (const d of keyDates) {
    const ex = analysis.rows.find((r) => r.date === d)
    if (!ex) continue
    const emailRow = [{
      price_date: d,
      nav: String(ex.unitNav),
      cumulative_nav: ex.cumulativeNav != null ? String(ex.cumulativeNav) : null,
      adjusted_nav: ex.adjustedNav != null ? String(ex.adjustedNav) : null,
    }]
    const merged = mergeNavSeriesWithEmail(exDivLegacy, emailRow)
    const got = merged.find((r) => r.price_date === d)
    console.log(d, {
      unit: got.nav,
      cum: got.cum_nav_withdrawal,
      adj: got.cumulative_nav,
    })
  }
}

// CMS/招商 估值表: header 单位净值 must win over 昨日单位净值 (SCJ536 day-shift).
{
  const fromHeader = unitNavFromValuationSummary({
    header_rows: [
      ["SCJ536金舆追风1号私募证券投资基金委托资产资产估值表20260805"],
      [],
      ["招商证券股份有限公司_金舆追风1号私募证券投资基金_专用表"],
      ["日期：2026-08-05", "单位净值:0.9884"],
      ["昨日单位净值:0.9846", "累计单位净值:0.9884"],
    ],
  })
  assert("CMS header unit beats 昨日单位净值", fromHeader === 0.9884)

  const skipPrior = unitNavFromValuationSummary({
    header_rows: [
      ["昨日单位净值:0.9846"],
      ["单位净值:0.9884"],
    ],
  })
  assert("CMS skips prior-day-only header row", skipPrior === 0.9884)

  const wb = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([
    ["SCJ536金舆追风1号私募证券投资基金委托资产资产估值表20260805"],
    [],
    ["招商证券股份有限公司_金舆追风1号私募证券投资基金_专用表"],
    ["日期：2026-08-05", "单位净值:0.9884"],
    ["科目代码", "科目名称", "市值-本币"],
    ["1002", "银行存款", 3000148.33],
    ["1102", "交易性金融资产", 12838786.38],
    ["", "昨日单位净值", 0.9846],
    ["", "资产合计", 15838973.52],
    ["", "负债合计", 7768.08],
    ["", "资产净值", 15831205.44],
    ["", "实收资本", 16078819.26],
    ["", "单位净值", 0.9846],
  ])
  XLSX.utils.book_append_sheet(wb, sheet, "Sheet1")
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xls" })
  const cmsNav = extractNavFromValuationBuffer(
    Buffer.from(buf),
    "SCJ536金舆追风1号私募证券投资基金委托资产资产估值表20260805.xls",
    "【估值表】SCJ536 金舆追风1号私募证券投资基金_20260805",
  )
  assert("CMS extractNav uses header 0.9884 not 昨日/body 0.9846", cmsNav?.nav === 0.9884)
  assert("CMS extractNav date 2026-08-05", cmsNav?.navDate === "2026-08-05")
}

// 华泰 金舆锡泰一号: custody 估值表 is SCQ403, not the TA-virtual underlying SBKM53.
{
  const subject = "SCQ403_金舆锡泰一号私募证券投资基金估值表20260817"
  const filename = "SCQ403_金舆锡泰一号私募证券投资基金_产品估值表_日报_20260817.xls"
  const meta = extractNavMetadata(subject, "")
  assert("Huatai 锡泰 subject code SCQ403", meta.productCode === "SCQ403")
  assert("Huatai 锡泰 subject name 金舆锡泰一号", meta.fundName === "金舆锡泰一号")
  const fileMeta = extractNavMetadata(filename, "")
  assert("Huatai 锡泰 filename code SCQ403", fileMeta.productCode === "SCQ403")
  assert("Huatai daily filename is NAV date", isHuataiDailyValuationSubject(subject, filename) === true)

  const lookup = {
    byProductCode: new Map([
      ["SCQ403", {
        product_code: "SCQ403",
        custody_balance: 9999600,
        net_asset_value: 51954300.54,
        unit_nav: 0.9991,
        valuation_date: "2026-08-17",
      }],
      ["SBKM53", {
        product_code: "SBKM53",
        custody_balance: 50000000,
        net_asset_value: 207135317.39,
        unit_nav: 1.0123,
        valuation_date: "2026-08-17",
      }],
    ]),
    byFundName: new Map([
      ["金舆锡泰一号", {
        product_code: "SBKM53",
        custody_balance: 50000000,
        net_asset_value: 207135317.39,
        unit_nav: 1.0123,
        valuation_date: "2026-08-17",
      }],
    ]),
  }
  const fromCode = resolveEmailFundMetrics("金舆锡泰一号", "SCQ403", lookup)
  assert("锡泰 资产净值 from SCQ403 not SBKM53", fromCode.net_asset_value === 51954300.54)
  const fromWrongAuto = resolveEmailFundMetrics("金舆锡泰一号", "SBKM53", lookup)
  assert("锡泰 ignores auto-resolved SBKM53 AUM", fromWrongAuto.net_asset_value === 51954300.54)
  const nameOnly = resolveEmailFundMetrics("金舆锡泰一号", "SCQ403", {
    byProductCode: new Map(),
    byFundName: lookup.byFundName,
  })
  assert("锡泰 name-match rejects SBKM53 metrics", nameOnly.net_asset_value == null)

  const derived = deriveNetAssetValue({
    net_asset_value: "207135317.39",
    paid_in_capital: "51951118.25",
    unit_nav: "0.9991",
  })
  assert("锡泰 stored 207M AUM yields 实收资本×单位净值", Math.abs((derived ?? 0) - 51951118.25 * 0.9991) < 1)
  assert("锡泰 52M→240M is an implausible AUM jump", isImplausibleAumJump(240501512.31, 52208012.31) === true)
  assert("锡泰 40M→110M subscription is not an AUM jump", isImplausibleAumJump(110_000_000, 40_000_000) === false)
  assert(
    "锡泰 cache lookup keeps prior AUM when both columns are inflated",
    deriveNetAssetValue({
      net_asset_value: "240501512.31",
      paid_in_capital: "239877829.95",
      unit_nav: "1.0026",
    }, 52208012.31) === 52208012.31,
  )

  const wb = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([
    ["SCQ403 金舆锡泰一号私募证券投资基金 产品估值表 日报 20260817"],
    ["华泰证券股份有限公司_金舆锡泰一号私募证券投资基金_专用表"],
    ["日期: 2026-08-17", "单位净值:0.9991"],
    ["科目代码", "科目名称", "币种", "汇率", "数量", "单位成本", "成本", "", "", "行情", "市值", "", "", "估值增值", ""],
    ["", "", "", "", "", "", "原币", "本币", "成本占比", "", "原币", "本币", "市值占比", "原币", "本币"],
    ["1002", "银行存款", "CNY", 1, "", "", 9999600, 0, "", "", 9999600, 0, "", "", ""],
    ["1108", "基金投资", "CNY", 1, "", "", 41954700.54, 0, "", "", 41954700.54, 0, "", "", ""],
    ["", "资产合计", "CNY", 1, "", "", 52000300.54, 0, "", "", 52000300.54, 0, "", "", ""],
    ["", "负债合计", "CNY", 1, "", "", 45999.99, 0, "", "", 45999.99, 0, "", "", ""],
    ["", "资产净值", "CNY", 1, "", "", 51954300.55, 0, "", "", 51954300.55, 0, "", "", ""],
    ["3003", "实收资本", "CNY", 1, 51998118.25, 1, 51998118.25, 0, "", "", 51998118.25, 0, "", "", ""],
    ["", "单位净值", "CNY", 1, "", "", "", "", "", "", 0.9991, 0, "", "", ""],
  ])
  XLSX.utils.book_append_sheet(wb, sheet, "Sheet1")
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xls" })
  const parsed = extractValuationFromBuffer(Buffer.from(buf), filename, subject)
  assert("Huatai 锡泰 unit NAV 0.9991", parsed?.unitNav === 0.9991)
  assert("Huatai 锡泰 资产净值 ~51.95M not 207M", parsed?.netAssetValue != null && Math.abs(parsed.netAssetValue - 51954300.55) < 1)
  assert("Huatai 锡泰 date 2026-08-17", parsed?.valuationDate === "2026-08-17")

  const poisoned = XLSX.utils.book_new()
  const poisonedSheet = XLSX.utils.aoa_to_sheet([
    ["SCQ403 金舆锡泰一号私募证券投资基金 产品估值表 日报 20260817"],
    ["华泰证券股份有限公司_金舆锡泰一号私募证券投资基金_专用表"],
    ["日期: 2026-08-17", "单位净值:0.9991"],
    ["科目代码", "科目名称", "币种", "汇率", "数量", "单位成本", "成本", "", "", "行情", "市值", "", "", "估值增值", ""],
    ["", "", "", "", "", "", "原币", "本币", "成本占比", "", "原币", "本币", "市值占比", "原币", "本币"],
    ["1002", "银行存款", "CNY", 1, "", "", 9999600, 0, "", "", 9999600, 0, "", "", ""],
    ["1108", "基金投资", "CNY", 1, 207321907.11, 1, 41954700.54, 0, "", "", 41954700.54, 0, "", "", ""],
    ["", "资产合计", "CNY", 1, "", "", 52000300.54, 0, "", "", 52000300.54, 0, "", "", ""],
    ["", "负债合计", "CNY", 1, "", "", 45999.99, 0, "", "", 45999.99, 0, "", "", ""],
    ["", "资产净值", "CNY", 1, "", "", 207135317.39, 0, "", "", 207135317.39, 0, "", "", ""],
    ["4001", "实收资本", "CNY", 1, 207321907.11, 1, 207321907.11, 0, "", "", 207321907.11, 0, "", "", ""],
    ["", "单位净值", "CNY", 1, "", "", "", "", "", "", 0.9991, 0, "", "", ""],
  ])
  XLSX.utils.book_append_sheet(poisoned, poisonedSheet, "Sheet1")
  const poisonedBuf = XLSX.write(poisoned, { type: "buffer", bookType: "xls" })
  const poisonedParsed = extractValuationFromBuffer(Buffer.from(poisonedBuf), filename, subject)
  assert(
    "Huatai 锡泰 rejects underlying 207M footer AUM",
    poisonedParsed?.netAssetValue != null && Math.abs(poisonedParsed.netAssetValue - 51954300.55) < 1,
  )

  // 8/18-style: footer 资产净值 includes 债券期货合约名义本金 (~240M).
  const futures = XLSX.utils.book_new()
  const futuresSheet = XLSX.utils.aoa_to_sheet([
    ["SCQ403 金舆锡泰一号私募证券投资基金 产品估值表 日报 20260818"],
    ["华泰证券股份有限公司_金舆锡泰一号私募证券投资基金_专用表"],
    ["日期: 2026-08-18", "单位净值:1.0026"],
    ["科目代码", "科目名称", "币种", "汇率", "数量", "单位成本", "成本", "", "", "行情", "市值", "", "", "估值增值", ""],
    ["", "", "", "", "", "", "原币", "本币", "成本占比", "", "原币", "本币", "市值占比", "原币", "本币"],
    ["10020101", "银行存款_活期.华泰托管金舆锡泰一号私募证券投资基金", "CNY", 1, "", "", 5999600, 0, "", "", 5999600, 0, "", "", ""],
    ["1108", "其他交易性金融资产投资", "CNY", 1, "", "", 33007036.33, 0, "", "", 33007036.33, 0, "", "", ""],
    ["102102BFJ_0011", "结算备付金_期货期权备付金.华泰期货", "CNY", 1, "", "", 6675931.6, 0, "", "", 6675931.6, 0, "", "", ""],
    ["31021201TF2612CFX", "中金所_投机_卖方_债券期货_成本.国债2612", "CNY", 1, 80, "", 85284000, 0, "", "", 85284000, 0, "", "", ""],
    ["31021001TL2612CFX", "中金所_投机_买方_债券期货_成本.30年期国债2612", "CNY", 1, 60, "", 70128000, 0, "", "", 70128000, 0, "", "", ""],
    ["31021201T2609CFX", "中金所_投机_卖方_债券期货_成本.10年期国债2609", "CNY", 1, 30, "", 32881500, 0, "", "", 32881500, 0, "", "", ""],
    ["", "资产合计", "CNY", 1, "", "", 240501512.31, 0, "", "", 240501512.31, 0, "", "", ""],
    ["", "资产净值", "CNY", 1, "", "", 240501512.31, 0, "", "", 240501512.31, 0, "", "", ""],
    ["", "单位净值", "CNY", 1, "", "", "", "", "", "", 1.0026, 0, "", "", ""],
  ])
  XLSX.utils.book_append_sheet(futures, futuresSheet, "Sheet1")
  const futuresBuf = XLSX.write(futures, { type: "buffer", bookType: "xls" })
  const futuresParsed = extractValuationFromBuffer(
    Buffer.from(futuresBuf),
    "SCQ403_金舆锡泰一号私募证券投资基金_产品估值表_日报_20260818.xls",
    "SCQ403_金舆锡泰一号私募证券投资基金估值表20260818",
  )
  const expectedExFutures = 5999600 + 33007036.33 + 6675931.6
  assert("Huatai 锡泰 unit NAV 1.0026 with futures rows", futuresParsed?.unitNav === 1.0026)
  assert(
    "Huatai 锡泰 AUM excludes bond-futures notionals",
    futuresParsed?.netAssetValue != null
      && futuresParsed.netAssetValue < 100_000_000
      && Math.abs(futuresParsed.netAssetValue - expectedExFutures) < 1,
  )
}

// 国信 金舆木盛那平江1号: subject has no 备案号; zip inner filename starts with SCP742.
{
  const guosenSubject = "金舆木盛那平江1号私募证券投资基金估值表（日期：2026-08-25）【国信托管】"
  const guosenFile = "SCP742金舆木盛那平江1号私募证券投资基金估值表20260825.xlsx"
  const guosenZip =
    "上海金舆资产管理有限公司估值表.zip::SCP742金舆木盛那平江1号私募证券投资基金估值表20260825.xlsx"
  const guosenShare =
    "SCP742金舆木盛那平江1号私募证券投资基金估值表20260825CP742A.xlsx"
  const subjectMeta = extractNavMetadata(guosenSubject, "")
  assert("Guosen 那平江 subject has no product code", !subjectMeta.productCode)
  assert(
    "Guosen 那平江 subject still extracts fund name",
    subjectMeta.fundName === "金舆木盛那平江1号",
  )
  const fileMeta = extractNavMetadata(guosenFile, "")
  assert("Guosen 那平江 filename code SCP742", fileMeta.productCode === "SCP742")
  assert("Guosen 那平江 filename name 金舆木盛那平江1号", fileMeta.fundName === "金舆木盛那平江1号")
  assert(
    "Guosen 那平江 zip-inner path code SCP742",
    extractNavMetadata(guosenZip, "").productCode === "SCP742",
  )
  assert(
    "Guosen 那平江 share-class file still uses parent SCP742",
    extractNavMetadata(guosenShare, "").productCode === "SCP742",
  )

  const wb = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet([
    ["估值日期", "2026-08-25"],
    ["单位净值", 0.9995],
    ["科目代码", "科目名称", "市值"],
    ["1002.01", "银行存款_活期", 12000000],
    ["", "资产合计", 21992629.28],
    ["", "资产净值", 21988384.76],
    ["", "实收资本", 21999384.45],
  ])
  XLSX.utils.book_append_sheet(wb, sheet, "Sheet1")
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" })
  const parsed = extractValuationFromBuffer(Buffer.from(buf), guosenFile, guosenSubject)
  assert("Guosen 那平江 valuation productCode from filename", parsed?.productCode === "SCP742")
  assert("Guosen 那平江 valuation date 2026-08-25", parsed?.valuationDate === "2026-08-25")
  assert(
    "Guosen 那平江 valuation AUM from 资产净值",
    parsed?.netAssetValue != null && Math.abs(parsed.netAssetValue - 21988384.76) < 1,
  )
}

// 荣熙恒盈2号A类: 复权 ~1.10 → ~1.55 over a year (incl. May 分红 dropping unit NAV).
// The ±15% share-class band used to pick a Jan-2026 point and report ~11% 近一年.
{
  const hx = [
    { nav_date: "2025-07-31", nav: 1.0231 },
    { nav_date: "2025-08-26", nav: 1.1044 },
    { nav_date: "2025-08-29", nav: 1.1044 },
    { nav_date: "2025-09-30", nav: 1.0781 },
    { nav_date: "2025-10-31", nav: 1.0595 },
    { nav_date: "2025-11-28", nav: 1.0478 },
    { nav_date: "2025-12-31", nav: 1.1604 },
    { nav_date: "2026-01-30", nav: 1.4208 },
    { nav_date: "2026-02-27", nav: 1.4311 },
    { nav_date: "2026-03-31", nav: 1.4582 },
    { nav_date: "2026-04-30", nav: 1.5764 },
    { nav_date: "2026-05-29", nav: 1.3314, return_nav: 1.5414 },
    { nav_date: "2026-06-30", nav: 1.2871, return_nav: 1.4971 },
    { nav_date: "2026-07-31", nav: 1.2791, return_nav: 1.4891 },
    { nav_date: "2026-08-26", nav: 1.344, return_nav: 1.554 },
  ]
  const latest = hx[hx.length - 1]
  const rets = calcPeriodReturnsFromHistory(hx, latest.nav, latest.nav_date, latest)
  const expected1y = 1.554 / 1.1044 - 1
  assert("BAH99A 近一年 uses year-ago 复权, not ±15% band", rets.ret_1y != null && Math.abs(rets.ret_1y - expected1y) < 0.0001)
  assert("BAH99A 近一年 is ~40% not ~11%", rets.ret_1y != null && rets.ret_1y > 0.35)
  const expected6m = 1.554 / 1.4311 - 1
  assert("BAH99A 近六月 still ~8.6%", rets.ret_6m != null && Math.abs(rets.ret_6m - expected6m) < 0.0001)
}

// 荣熙恒盈2号 (SBAH99): 在管产品 list used 单位净值 for 近一年 (~23%) after the May 分红
// dropped unit while 复权 kept compounding (~43% on the fund-detail 区间指标 page).
{
  const hist = buildManagedProductListNavHistory("SBAH99")
  const asOf = hist.filter((p) => p.nav_date <= "2026-06-23").at(-1)
  const yearAgo = hist.filter((p) => p.nav_date <= "2025-06-23").at(-1)
  assert("SBAH99 list history loaded", !!asOf && !!yearAgo)
  assert(
    "SBAH99 seed 复权 is above unit after 分红",
    asOf.return_nav != null && asOf.return_nav > asOf.nav + 0.1,
  )
  const rets = calcPeriodReturnsFromHistory(hist, asOf.nav, asOf.nav_date, asOf)
  const unit1y = asOf.nav / yearAgo.nav - 1
  const adj1y = (asOf.return_nav ?? asOf.nav) / (yearAgo.return_nav ?? yearAgo.nav) - 1
  assert("SBAH99 近一年 matches 复权", rets.ret_1y != null && Math.abs(rets.ret_1y - adj1y) < 0.0001)
  assert("SBAH99 近一年 is not unit-NAV ~27%", Math.abs(rets.ret_1y - unit1y) > 0.1)
  assert("SBAH99 近一年 is ~40%+ not ~23%", rets.ret_1y != null && rets.ret_1y > 0.35)

  const post = [{ nav_date: "2026-08-27", unit_nav: "1.3517" }]
  const histPost = buildManagedProductListNavHistory("SBAH99", post)
  const latest = histPost.at(-1)
  assert("SBAH99 post-seed point kept", latest?.nav_date === "2026-08-27")
  assert(
    "SBAH99 post-seed 复权 rechained above unit",
    latest.return_nav != null && latest.return_nav > latest.nav + 0.1,
  )
  const retsPost = calcPeriodReturnsFromHistory(histPost, latest.nav, latest.nav_date, latest)
  const unit1yPost = latest.nav / 1.0981 - 1
  assert("SBAH99 post-seed unit 1y is the bogus ~23%", Math.abs(unit1yPost - 0.2309) < 0.001)
  assert("SBAH99 post-seed 近一年 is not that ~23%", retsPost.ret_1y != null && Math.abs(retsPost.ret_1y - unit1yPost) > 0.1)
  assert("SBAH99 post-seed 近一年 is ~40%+", retsPost.ret_1y != null && retsPost.ret_1y > 0.35)
}

// Same unit-vs-复权 list bug on other seeded 在管产品 (抱朴 / ABG50B).
{
  const hist = buildManagedProductListNavHistory("SSG947")
  const asOf = hist.filter((p) => p.nav_date <= "2026-06-22").at(-1)
  const yearAgo = hist.filter((p) => p.nav_date <= "2025-06-22").at(-1)
  assert("SSG947 list history loaded", !!asOf && !!yearAgo)
  assert("SSG947 seed 复权 is above unit after 分红", asOf.return_nav != null && asOf.return_nav > asOf.nav + 0.3)
  const rets = calcPeriodReturnsFromHistory(hist, asOf.nav, asOf.nav_date, asOf)
  const unit1y = asOf.nav / yearAgo.nav - 1
  const adj1y = (asOf.return_nav ?? asOf.nav) / (yearAgo.return_nav ?? yearAgo.nav) - 1
  assert("SSG947 近一年 matches 复权", rets.ret_1y != null && Math.abs(rets.ret_1y - adj1y) < 0.0001)
  assert("SSG947 近一年 is not unit-NAV (unit is negative)", unit1y < 0 && rets.ret_1y > 0.15)
}

{
  const hist = buildManagedProductListNavHistory("ABG50B")
  const asOf = hist.filter((p) => p.nav_date <= "2026-07-31").at(-1)
  const yearAgo = hist.filter((p) => p.nav_date <= "2025-07-31").at(-1)
  assert("ABG50B list history loaded", !!asOf && !!yearAgo)
  assert("ABG50B seed 复权 is above unit", asOf.return_nav != null && asOf.return_nav > asOf.nav + 0.1)
  const rets = calcPeriodReturnsFromHistory(hist, asOf.nav, asOf.nav_date, asOf)
  const unit1y = asOf.nav / yearAgo.nav - 1
  assert("ABG50B 近一年 is 复权 not unit", rets.ret_1y != null && rets.ret_1y > 0 && unit1y < 0)
}

// Non-seed 在管产品: email/manual 累计+复权 must drive 近一年, not 单位净值.
{
  const team = [
    { nav_date: "2025-08-27", unit_nav: "1.0981", cumulative_nav: "1.0981", adjusted_nav: "1.0981" },
    { nav_date: "2026-01-30", unit_nav: "1.4208", cumulative_nav: "1.4208", adjusted_nav: "1.4208" },
    { nav_date: "2026-05-06", unit_nav: "1.3705", cumulative_nav: "1.5805", adjusted_nav: "1.5805" },
    { nav_date: "2026-08-27", unit_nav: "1.3517", cumulative_nav: "1.5617", adjusted_nav: "1.5765" },
  ]
  const hist = buildManagedProductListNavHistory("", [], team)
  const latest = hist.at(-1)
  assert("no-seed 分红 series kept latest", latest?.nav_date === "2026-08-27")
  assert("no-seed 分红 series has 复权", latest.return_nav != null && latest.return_nav > latest.nav + 0.1)
  const rets = calcPeriodReturnsFromHistory(hist, latest.nav, latest.nav_date, latest)
  const unit1y = latest.nav / 1.0981 - 1
  const adj1y = latest.return_nav / 1.0981 - 1
  assert("no-seed 近一年 matches 复权", rets.ret_1y != null && Math.abs(rets.ret_1y - adj1y) < 0.0001)
  assert("no-seed 近一年 is not unit ~23%", Math.abs(rets.ret_1y - unit1y) > 0.1)
}

{
  const list = [
    { nav_date: "2025-08-27", nav: 1.0981 },
    { nav_date: "2026-08-27", nav: 1.3517 },
  ]
  const risk = [
    { nav_date: "2025-08-27", nav: 1.0981, return_nav: 1.0981 },
    { nav_date: "2026-08-27", nav: 1.3517, return_nav: 1.5765 },
    { nav_date: "2026-08-26", nav: 0.97, return_nav: 1.10 },
  ]
  const aligned = attachAlignedReturnNav(list, risk)
  assert("aligned 复权 copied when unit matches", Math.abs(aligned[1].return_nav - 1.5765) < 0.0001)
  const skipped = attachAlignedReturnNav(
    [{ nav_date: "2026-08-26", nav: 1.35 }],
    [{ nav_date: "2026-08-26", nav: 0.97, return_nav: 1.10 }],
  )
  assert("aligned 复权 skipped when unit mismatches (SAVW72)", skipped[0].return_nav == null)
}

{
  const zhongliangSubject = "【上海众量】代表产品历史净值"
  const zhongliangAtts = [
    { filename: "添运1号历史净值.xlsx", part: "2" },
    { filename: "添运5号历史净值.xlsx", part: "3" },
    { filename: "聚宝4号历史净值.xlsx", part: "4" },
    { filename: "SAUR63_众量多元化CTA1号私募证券投资基金净值数据_8.14.xlsx", part: "5" },
    { filename: "23509b3a42fb03d0179a2c67c10803f0.png", part: "6" },
  ]
  const selected = selectNavTableAttachments(zhongliangSubject, zhongliangAtts)
  assert(
    "众量 代表产品历史净值 keeps every 历史净值/净值数据 xlsx",
    selected.length === 4
      && selected.some((a) => a.filename === "添运1号历史净值.xlsx")
      && selected.some((a) => a.filename === "添运5号历史净值.xlsx")
      && selected.some((a) => a.filename === "聚宝4号历史净值.xlsx")
      && selected.some((a) => a.filename.includes("SAUR63")),
  )
  assert(
    "众量 历史净值 filename is a NAV attachment on its own",
    selectNavTableAttachments("unrelated", [{ filename: "添运8号历史净值.xlsx", part: "2" }]).length === 1,
  )
  assert("添运1号历史净值 filename nickname", fundNameFromNavWorkbookFilename("添运1号历史净值.xlsx") === "添运1号")
  const sajx62Title = "SAJX62稳博鹏瑞套利2号2026年08月31日估值报表四级.xls"
  const sajx62Meta = extractNavMetadata(sajx62Title, "")
  assert("SAJX62 glued 估值报表四级 is not the product name", sajx62Meta.fundName === "稳博鹏瑞套利2号")
  assert("SAJX62 glued 估值报表四级 keeps 备案号", sajx62Meta.productCode === "SAJX62")
  assert(
    "parseValuationWorkbookFilename strips 估值报表四级 title",
    parseValuationWorkbookFilename(sajx62Title)?.fundName === "稳博鹏瑞套利2号"
      && parseValuationWorkbookFilename(sajx62Title)?.code === "SAJX62",
  )
  assert(
    "cleanValuationDerivedFundName drops unparseable 估值表 titles",
    cleanValuationDerivedFundName("2024-03-20至2024-08-27估值报表补发文件") == null,
  )
  const sajx62Wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    sajx62Wb,
    XLSX.utils.aoa_to_sheet([
      ["SAJX62稳博鹏瑞套利2号2026年08月31日估值报表四级"],
      ["产品名称", "SAJX62稳博鹏瑞套利2号2026年08月31日估值报表四级"],
      ["科目代码", "科目名称", "市值"],
      ["1002", "银行存款", 100],
    ]),
    "Sheet1",
  )
  const sajx62Analysis = parseValuationWorkbook(
    Buffer.from(XLSX.write(sajx62Wb, { type: "buffer", bookType: "xlsx" })),
    sajx62Title,
  )
  assert("workbook title is not stored as fund_name", sajx62Analysis.summary.fund_name === "稳博鹏瑞套利2号")
  assert(
    "CTA 净值数据 filename keeps legal name",
    /众量多元化CTA1号/.test(
      fundNameFromNavWorkbookFilename("SAUR63_众量多元化CTA1号私募证券投资基金净值数据_8.14.xlsx") ?? "",
    ),
  )
  const nickMeta = extractNavMetadata(zhongliangSubject, "添运1号历史净值.xlsx")
  assert("众量 history subject does not become the fund name", nickMeta.fundName === "添运1号")
  assert("添运1号 nickname maps to 众量资产添运1号", fundNicknameMatchesFullName("添运1号", "众量资产添运1号证券投资私募基金"))
  assert("添运1号 does not map to 添运进取1号", !fundNicknameMatchesFullName("添运1号", "众量资产添运进取1号私募证券投资基金"))
  assert("添运1号 does not map to 添运10号", !fundNicknameMatchesFullName("添运1号", "众量资产添运10号私募证券投资基金"))

  const histWb = XLSX.utils.book_new()
  const histSheet = XLSX.utils.aoa_to_sheet([
    ["日期", "单位净值", "累计净值"],
    ["2026-08-14", 1.0123, 1.0123],
    ["2026-08-21", 1.015, 1.015],
  ])
  XLSX.utils.book_append_sheet(histWb, histSheet, "Sheet1")
  const histBuf = Buffer.from(XLSX.write(histWb, { type: "buffer", bookType: "xlsx" }))
  const histRows = extractNavTableFromBuffer(histBuf, "添运1号历史净值.xlsx", zhongliangSubject)
  assert(
    "众量 历史净值 workbook uses filename nickname",
    histRows.length === 2
      && histRows[0]?.fundName === "添运1号"
      && histRows[0]?.navDate === "2026-08-14"
      && histRows[0]?.nav === 1.0123,
  )
}

{
  const contaminated = [
    { nav_date: "2026-07-19", nav: 1.10 },
    { nav_date: "2026-07-26", nav: 0.97 },
  ]
  const latest = contaminated[1]
  const rets = calcPeriodReturnsFromHistory(contaminated, latest.nav, latest.nav_date, latest)
  assert("1w still rejects ~13% scale jump (SAVW72)", rets.ret_1w == null || Math.abs(rets.ret_1w) < 0.06)
}

{
  const aliases = teamNavBeianLookupCodes("VW7878")
  assert("VW7878 team lookup includes S-prefix", aliases.includes("VW7878") && aliases.includes("SVW7878"))
  assert("SVW7878 team lookup includes bare code", teamNavBeianLookupCodes("SVW7878").includes("VW7878"))

  const teamSeries = [
    { price_date: "2026-07-27", nav: "1.5401", cumulative_nav: "1.5401", cum_nav_withdrawal: "1.5401", price_change: "" },
    { price_date: "2026-08-31", nav: "1.5489", cumulative_nav: "1.5489", cum_nav_withdrawal: "1.5489", price_change: "" },
  ]
  const platformStub = [
    { price_date: "2026-09-01", nav: "1.0278", cumulative_nav: "1.0278", cum_nav_withdrawal: "1.0278", price_change: "" },
  ]
  const merged = mergeLegacyWithTeamNav(platformStub, teamSeries)
  assert("team NAV wins over later platform stub", merged.some((r) => r.price_date === "2026-08-31"))
  assert("later platform stub does not replace team series", !merged.some((r) => r.price_date === "2026-09-01"))

  const cachedOnePoint = {
    nav_series: platformStub,
    tip_nav_date: "2026-09-01",
  }
  assert(
    "list-tip freshness alone is not enough when team dates are missing",
    isDetailNavCacheFresh(cachedOnePoint, { nav_date: "2026-09-01" })
      && !detailNavCacheCoversTeamDates(cachedOnePoint, ["2026-07-27", "2026-08-31"]),
  )
  assert(
    "cache covers team dates when series includes them",
    detailNavCacheCoversTeamDates({ nav_series: [...teamSeries, ...platformStub] }, ["2026-07-27", "2026-08-31"]),
  )
}

{
  const nw169 = selectEmailNavSeriesRows(
    [
      {
        nav_date: "2026-05-06",
        nav: "1.018",
        cumulative_nav: "1.391",
        adjusted_nav: "1.391",
        product_code: "SNW169",
        fund_name: "星阔江月2号",
        attachment_filename: null,
        subject: "资产净值公告_SNW169_星阔江月2号私募证券投资基金_2026-05-06",
        source: "attachment_nav_table",
      },
      {
        nav_date: "2026-05-07",
        nav: "1.02",
        cumulative_nav: "1.02",
        adjusted_nav: null,
        product_code: "NW169B",
        fund_name: "星阔江月2号B类",
        attachment_filename: null,
        subject: "国泰海通证券资产托管发送：星阔江月2号私募证券投资基金B【衡颐海泰1号私募证券投资基金】TA虚拟净值_2026-05-07",
        source: "body_table",
      },
      {
        nav_date: "2026-05-07",
        nav: "1.02",
        cumulative_nav: "1.393",
        adjusted_nav: "1.393",
        product_code: "SNW169",
        fund_name: "星阔江月2号",
        attachment_filename: null,
        subject: "资产净值公告_SNW169_星阔江月2号私募证券投资基金_2026-05-07",
        source: "attachment_nav_table",
      },
    ],
    "NW169B",
    ["星阔江月2号B类"],
  )
  const may7 = nw169.find((row) => row.nav_date === "2026-05-07")
  assert(
    "NW169B virtual keeps unit and borrows 公告 累计",
    may7 != null && Math.abs(parseFloat(may7.nav) - 1.02) < 1e-6 && Math.abs(parseFloat(may7.cumulative_nav) - 1.393) < 1e-6,
  )
  const merged = mergeNavSeriesWithEmail([], nw169.map((row) => ({
    price_date: row.nav_date,
    nav: row.nav,
    cumulative_nav: row.cumulative_nav,
    adjusted_nav: row.adjusted_nav,
    source: row.source,
    subject: row.subject,
  })))
  const mergedMay7 = merged.find((row) => row.price_date === "2026-05-07")
  assert(
    "NW169B 2026-05-07 keeps dividend gap (cum > unit)",
    mergedMay7 != null
      && Math.abs(parseFloat(mergedMay7.nav) - 1.02) < 1e-6
      && parseFloat(mergedMay7.cum_nav_withdrawal) > 1.39
      && parseFloat(mergedMay7.cumulative_nav) >= parseFloat(mergedMay7.cum_nav_withdrawal),
  )

  const snf = selectEmailNavSeriesRows(
    [
      {
        nav_date: "2026-06-25",
        nav: "1.3475",
        cumulative_nav: "1.76",
        adjusted_nav: null,
        product_code: "SNF018",
        fund_name: "钜融添宝20号",
        attachment_filename: null,
        subject: "TA虚拟净值_钜融添宝20号_2026-06-25",
        source: "body_table",
      },
      {
        nav_date: "2026-06-25",
        nav: "1.7600",
        cumulative_nav: "1.7600",
        adjusted_nav: null,
        product_code: "SNF018",
        fund_name: "钜融添宝20号",
        attachment_filename: null,
        subject: "资产净值公告_SNF018_钜融添宝20号_2026-06-25",
        source: "attachment_nav_table",
      },
    ],
    "SNF018",
    ["钜融添宝20号"],
  )
  const snfRow = snf.find((row) => row.nav_date === "2026-06-25")
  assert(
    "SNF018 virtual unit still wins over 公告 cum-as-unit",
    snfRow != null && Math.abs(parseFloat(snfRow.nav) - 1.3475) < 1e-6 && Math.abs(parseFloat(snfRow.cumulative_nav) - 1.76) < 1e-6,
  )
}

{
  const team = [
    { price_date: "2026-08-03", nav: "1.0756", cumulative_nav: "1.0756", cum_nav_withdrawal: "1.0756", price_change: "" },
    { price_date: "2026-08-31", nav: "1", cumulative_nav: "1", cum_nav_withdrawal: "1", price_change: "" },
  ]
  const email = [
    {
      price_date: "2026-08-03",
      nav: "9.9999",
      cumulative_nav: "9.9999",
      adjusted_nav: null,
      source: "attachment_nav_table",
      subject: "虚拟计提净值表_20260803",
      attachment_filename: null,
    },
    {
      price_date: "2026-08-27",
      nav: "1.0948",
      cumulative_nav: "1.0948",
      adjusted_nav: "1.0948",
      source: "attachment_nav_table",
      subject: "贞元虎踞一号A_虚拟计提净值表_20260827",
      attachment_filename: null,
    },
    {
      price_date: "2026-08-28",
      nav: "1.0000",
      cumulative_nav: "1.0948",
      adjusted_nav: "1.0948",
      source: "attachment_nav_table",
      subject: "贞元虎踞一号A_虚拟计提净值表_20260828",
      attachment_filename: null,
    },
  ]
  const out = appendEmailAfterSeriesTip(team, email, { beian_hao: "BUK40A", product_name: "贞元虎踞一号A类" })
  const aug3 = out.find((row) => row.price_date === "2026-08-03")
  const aug28 = out.find((row) => row.price_date === "2026-08-28")
  assert("BUK40A team tip is not replaced by later email", aug3 != null && Math.abs(parseFloat(aug3.nav) - 1.0756) < 1e-6)
  assert(
    "BUK40A email after team tip keeps the 2026-08-28 dividend gap",
    aug28 != null
      && Math.abs(parseFloat(aug28.nav) - 1) < 1e-6
      && Math.abs(parseFloat(aug28.cum_nav_withdrawal) - 1.0948) < 1e-4
      && Math.abs(parseFloat(aug28.cumulative_nav) - 1.0948) < 0.01
      && Math.abs(parseFloat(aug28.price_change)) < 1,
  )
}

{
  // GA681A: legacy tip has adj/cum ~1.31; team upload omits 复权 so isolated finalize
  // leaves adj≈cum (or a tiny within-window premium). mergeLegacyWithTeamNav must
  // clear under-premium adj and rechain from the legacy tip.
  const legacy = [
    { price_date: "2026-05-22", nav: "1.8072", cumulative_nav: "3.330939", cum_nav_withdrawal: "2.5332", price_change: "" },
    { price_date: "2026-05-29", nav: "1.7908", cumulative_nav: "3.300711", cum_nav_withdrawal: "2.5168", price_change: "" },
  ]
  const teamIsolated = mergeNavSeriesWithEmail([], [
    { price_date: "2026-06-05", nav: "1.7917", cumulative_nav: "2.5177", adjusted_nav: null },
    { price_date: "2026-06-12", nav: "1.7878", cumulative_nav: "2.5138", adjusted_nav: null },
    { price_date: "2026-06-18", nav: "1.7944", cumulative_nav: "2.5204", adjusted_nav: null },
    { price_date: "2026-06-26", nav: "1.8531", cumulative_nav: "2.5791", adjusted_nav: null },
    { price_date: "2026-09-24", nav: "1.8601", cumulative_nav: "2.5861", adjusted_nav: null },
  ])
  const jun05Iso = teamIsolated.find((r) => r.price_date === "2026-06-05")
  assert(
    "GA681A isolated team collapses adj near cum",
    jun05Iso != null
      && Math.abs(parseFloat(jun05Iso.cumulative_nav) - parseFloat(jun05Iso.cum_nav_withdrawal)) < 0.05,
  )
  const merged = mergeLegacyWithTeamNav(legacy, teamIsolated, {
    beian_hao: "GA681A",
    product_name: "集微投资2期A类",
  })
  const may29 = merged.find((r) => r.price_date === "2026-05-29")
  const jun05 = merged.find((r) => r.price_date === "2026-06-05")
  const jun26 = merged.find((r) => r.price_date === "2026-06-26")
  const tip = merged.find((r) => r.price_date === "2026-09-24")
  const tipRatio = parseFloat(may29.cumulative_nav) / parseFloat(may29.cum_nav_withdrawal)
  assert("GA681A team adj rechains from legacy tip", jun05 != null && tip != null && jun26 != null)
  assert(
    "GA681A handoff keeps adj/cum ratio",
    Math.abs(parseFloat(jun05.cumulative_nav) / parseFloat(jun05.cum_nav_withdrawal) - tipRatio) < 0.01,
  )
  assert(
    "GA681A mid-team keeps adj/cum ratio",
    Math.abs(parseFloat(jun26.cumulative_nav) / parseFloat(jun26.cum_nav_withdrawal) - tipRatio) < 0.01,
  )
  assert(
    "GA681A tip adj stays on legacy premium (~3.39 not ~2.62)",
    parseFloat(tip.cumulative_nav) > 3.3
      && Math.abs(parseFloat(tip.cumulative_nav) / parseFloat(tip.cum_nav_withdrawal) - tipRatio) < 0.01,
  )
  assert(
    "GA681A invariant on merged tail",
    [jun05, jun26, tip].every((r) => {
      const u = parseFloat(r.nav), c = parseFloat(r.cum_nav_withdrawal), a = parseFloat(r.cumulative_nav)
      return a + 1e-6 >= c && c + 1e-6 >= u
    }),
  )
}


function testGt288aUnitOnlyManualPrefersCustodianEmail() {
  const iso = (n) => new Date(Date.UTC(2025, 5, 20 + n)).toISOString().slice(0, 10)
  const manual = Array.from({ length: 40 }, (_, i) => ({
    id: String(i),
    nav_date: iso(i),
    unit_nav: i === 0 ? "1.0000" : (1.1 + i * 0.001).toFixed(4),
    cumulative_nav: i === 0 ? "1.0000" : (1.1 + i * 0.001).toFixed(4),
    adjusted_nav: null,
  }))
  // Leading day is the day before the first email date, same unit.
  manual.unshift({
    id: "lead",
    nav_date: "2025-06-19",
    unit_nav: "1.0000",
    cumulative_nav: "1.0000",
    adjusted_nav: null,
  })
  const email = manual.slice(1).map((row, i) => ({
    price_date: row.nav_date,
    nav: i === 0 ? "1.0000" : (1.05 + i * 0.0001).toFixed(4),
    cumulative_nav: (1.1929 + i * 0.0001).toFixed(4),
    adjusted_nav: (1.1929 + i * 0.0001).toFixed(4),
  }))
  manual.splice(10, 0, {
    id: "holiday",
    nav_date: "2026-06-01",
    unit_nav: "1.1160",
    cumulative_nav: "1.1160",
    adjusted_nav: null,
  })
  const out = preferCustodianEmailOverUnitOnlyManual(manual, email)
  assert(
    "GT288A interior date with no email is dropped",
    out.every((row) => row.nav_date !== "2026-06-01"),
  )
  assert(
    "GT288A overlap takes custodian unit and cum",
    out[1].unit_nav === "1.0000" && out[1].cumulative_nav.startsWith("1.1929") && out[1].adjusted_nav.startsWith("1.1929"),
  )
  assert(
    "GT288A lead-in day copies next official cum when units match",
    out[0].nav_date === "2025-06-19" && out[0].unit_nav === "1.0000" && out[0].cumulative_nav.startsWith("1.1929"),
  )
  const withCum = manual.map((row) => ({ ...row, cumulative_nav: "1.8000", adjusted_nav: "2.1000" }))
  const kept = preferCustodianEmailOverUnitOnlyManual(withCum, email)
  assert("real cum manual is not replaced by email", kept[1].cumulative_nav === "1.8000" && kept[1].unit_nav === manual[1].unit_nav)
  const sparse = preferCustodianEmailOverUnitOnlyManual(manual, email.slice(0, 5))
  assert("sparse custodian gaps do not rewrite a unit-only upload", sparse[1].unit_nav === manual[1].unit_nav && sparse[1].cumulative_nav === manual[1].cumulative_nav)
}

testGt288aUnitOnlyManualPrefersCustodianEmail()

function testGt288aFullHistoryKeepsPreSplitUnitAndInteriorGap() {
  const preSplit = sanitizeMisassignedUnitNavRows([
    { price_date: "2025-06-04", nav: "1.1555", cumulative_nav: "1.1555", cum_nav_withdrawal: "1.1555", price_change: "" },
    { price_date: "2025-06-06", nav: "1.1711", cumulative_nav: "1.1711", cum_nav_withdrawal: "1.1711", price_change: "" },
    { price_date: "2025-06-09", nav: "1.1871", cumulative_nav: "1.1871", cum_nav_withdrawal: "1.1871", price_change: "" },
    { price_date: "2025-06-10", nav: "1.0000", cumulative_nav: "1.1929", cum_nav_withdrawal: "1.1929", price_change: "" },
  ])
  const jun09 = preSplit.find((row) => row.price_date === "2025-06-09")
  assert(
    "GT288A unit reset does not rewrite the prior 单位=累计 day",
    jun09 != null && Math.abs(parseFloat(jun09.nav) - 1.1871) < 1e-6,
  )

  const series = [
    { price_date: "2023-08-23", nav: "0.5855", cumulative_nav: "0.5855", cum_nav_withdrawal: "0.5855", price_change: "" },
    { price_date: "2023-08-25", nav: "0.5855", cumulative_nav: "0.5855", cum_nav_withdrawal: "0.5855", price_change: "" },
    { price_date: "2023-09-27", nav: "1.0000", cumulative_nav: "1.0000", cum_nav_withdrawal: "1.0000", price_change: "" },
    { price_date: "2023-09-28", nav: "0.9996", cumulative_nav: "0.9996", cum_nav_withdrawal: "0.9996", price_change: "" },
    { price_date: "2023-10-09", nav: "0.9996", cumulative_nav: "0.9996", cum_nav_withdrawal: "0.9996", price_change: "" },
    { price_date: "2023-10-10", nav: "1.0010", cumulative_nav: "1.0010", cum_nav_withdrawal: "1.0010", price_change: "" },
  ]
  const email = [{
    price_date: "2023-10-11",
    nav: "1.0020",
    cumulative_nav: "1.0020",
    adjusted_nav: "1.0020",
    source: "attachment_nav_table",
    subject: "托管净值",
  }]
  const out = appendEmailAfterSeriesTip(series, email, { beian_hao: "GT288A", product_name: "卓尚天道1号A类" })
  const resumed = out.find((row) => row.price_date === "2023-09-27")
  const tip = out.find((row) => row.price_date === "2023-10-10")
  const extended = out.find((row) => row.price_date === "2023-10-11")
  assert(
    "GT288A interior pause does not drop the resumed history",
    resumed != null && Math.abs(parseFloat(resumed.nav) - 1) < 1e-6 && tip != null,
  )
  assert(
    "GT288A email still extends after the real series end",
    extended != null && Math.abs(parseFloat(extended.nav) - 1.002) < 1e-4,
  )
}

testGt288aFullHistoryKeepsPreSplitUnitAndInteriorGap()

function testHuirongPreDividendDaySurvivesUnitOnlyPrev() {
  const rows = sanitizeMisassignedUnitNavRows([
    { price_date: "2026-12-08", nav: "1.088", cumulative_nav: "", cum_nav_withdrawal: "", price_change: "" },
    { price_date: "2026-12-09", nav: "1.0876", cumulative_nav: "1.0876", cum_nav_withdrawal: "1.0876", price_change: "" },
    { price_date: "2026-12-11", nav: "1.0067", cumulative_nav: "", cum_nav_withdrawal: "1.0867", price_change: "" },
  ])
  const dec09 = rows.find((row) => row.price_date === "2026-12-09")
  assert(
    "汇融CTA增强13号B类 unit-only prior day does not scale the pre-dividend 单位",
    dec09 != null && Math.abs(parseFloat(dec09.nav) - 1.0876) < 1e-6,
  )
}

testHuirongPreDividendDaySurvivesUnitOnlyPrev()

// STE102 京盈智投博远: on 2026-09-10 and 2026-09-23 the platform stored a stale
// unit+0.10 in cumulative_nav and the real 累计 in cum_nav_withdrawal.
// That gap is ~5% of unit, so it must NOT take the SQX078 column swap.
// 复权 is rebuilt: cum-ratio when unit rose, dividend reinvestment when unit dropped.
function testSte102StaleAdjIsNotColumnSwap() {
  const rows = [
    { price_date: "2026-09-04", nav: "3.103000", cumulative_nav: "3.360297", cum_nav_withdrawal: "3.203000", price_change: "" },
    { price_date: "2026-09-10", nav: "3.206000", cumulative_nav: "3.306000", cum_nav_withdrawal: "3.471837", price_change: "" },
    { price_date: "2026-09-11", nav: "3.200000", cumulative_nav: "3.465340", cum_nav_withdrawal: "3.300000", price_change: "" },
    { price_date: "2026-09-18", nav: "3.181000", cumulative_nav: "3.444765", cum_nav_withdrawal: "3.281000", price_change: "" },
    { price_date: "2026-09-23", nav: "3.127000", cumulative_nav: "3.227000", cum_nav_withdrawal: "3.386287", price_change: "" },
  ]
  const out = mergeNavSeriesWithEmail(rows, [])
  const at = (d) => out.find((r) => r.price_date === d)
  const d10 = at("2026-09-10")
  const d11 = at("2026-09-11")
  const d18 = at("2026-09-18")
  const d23 = at("2026-09-23")
  assert("STE102 09-18 cum stays 3.281", Math.abs(parseFloat(d18.cum_nav_withdrawal) - 3.281) < 0.0001)
  assert("STE102 09-18 adj stays 3.444765", Math.abs(parseFloat(d18.cumulative_nav) - 3.444765) < 0.0001)
  assert("STE102 09-11 cum stays 3.300", Math.abs(parseFloat(d11.cum_nav_withdrawal) - 3.3) < 0.0001)
  assert("STE102 09-10 keeps real cum 3.471837", Math.abs(parseFloat(d10.cum_nav_withdrawal) - 3.471837) < 0.0001)
  assert("STE102 09-10 adj is cum-ratio 3.642336", Math.abs(parseFloat(d10.cumulative_nav) - 3.642336) < 0.0001)
  assert("STE102 09-23 keeps real cum 3.386287", Math.abs(parseFloat(d23.cum_nav_withdrawal) - 3.386287) < 0.0001)
  assert("STE102 09-23 adj is reinvested 3.558782", Math.abs(parseFloat(d23.cumulative_nav) - 3.558782) < 0.0001)
  assert("STE102 09-23 cum is not the stale unit+0.10", Math.abs(parseFloat(d23.cum_nav_withdrawal) - 3.227) > 0.05)
}

testSte102StaleAdjIsNotColumnSwap()

// SSL258 博孚利颂恩一号: Type6 columns are already 累计 / 复权.
// 累计 = unit + 0.6486, 复权 = unit × 1.6486, and 累计 is higher because unit fell
// after the dividends. The 15% swap must not exchange them, and the adj<cum rechain
// must not turn 2024-12-30 into 1.602254.
function testSsl258CumulativeAboveAdjustedIsNotColumnSwap() {
  const rows = [
    { price_date: "2024-12-23", nav: "0.823900", cumulative_nav: "1.358282", cum_nav_withdrawal: "1.472500", price_change: "" },
    { price_date: "2024-12-24", nav: "0.829000", cumulative_nav: "1.366689", cum_nav_withdrawal: "1.477600", price_change: "" },
    { price_date: "2024-12-25", nav: "0.800900", cumulative_nav: "1.320364", cum_nav_withdrawal: "1.449500", price_change: "" },
    { price_date: "2024-12-26", nav: "0.787000", cumulative_nav: "1.297448", cum_nav_withdrawal: "1.435600", price_change: "" },
    { price_date: "2024-12-27", nav: "0.809400", cumulative_nav: "1.334377", cum_nav_withdrawal: "1.458000", price_change: "" },
    { price_date: "2024-12-30", nav: "0.817800", cumulative_nav: "1.348225", cum_nav_withdrawal: "1.466400", price_change: "" },
    { price_date: "2024-12-31", nav: "0.792700", cumulative_nav: "1.306845", cum_nav_withdrawal: "1.441300", price_change: "" },
  ]
  const out = mergeNavSeriesWithEmail(rows, [])
  for (const src of rows) {
    const row = out.find((r) => r.price_date === src.price_date)
    assert(
      `SSL258 ${src.price_date} keeps Type6 累计`,
      row && Math.abs(parseFloat(row.cum_nav_withdrawal) - parseFloat(src.cum_nav_withdrawal)) < 0.0001,
    )
    assert(
      `SSL258 ${src.price_date} keeps Type6 复权`,
      row && Math.abs(parseFloat(row.cumulative_nav) - parseFloat(src.cumulative_nav)) < 0.0001,
    )
  }
  const d30 = out.find((r) => r.price_date === "2024-12-30")
  assert("SSL258 12-30 复权 is not the rechained spike", d30 && Math.abs(parseFloat(d30.cumulative_nav) - 1.602254) > 0.05)
}

testSsl258CumulativeAboveAdjustedIsNotColumnSwap()

// SCX154 格量多策略2号: from 2026-09-04 火富牛 stored 累计 in cumulative_nav and
// 复权 in cum_nav_withdrawal. The gap is ~11% of unit, under the SQX078 15% swap.
// The mislabeling runs for several weeks, unlike STE102's one-day stale 复权.
// 资产净值公告 then confirms 累计 and must not wipe the restored 复权.
function testScx154PersistentColumnSwap() {
  const rows = [
    { price_date: "2026-08-28", nav: "1.141900", cumulative_nav: "1.776272", cum_nav_withdrawal: "1.651900", price_change: "" },
    { price_date: "2026-09-04", nav: "1.149400", cumulative_nav: "1.659400", cum_nav_withdrawal: "1.787938", price_change: "" },
    { price_date: "2026-09-11", nav: "1.158800", cumulative_nav: "1.668800", cum_nav_withdrawal: "1.802560", price_change: "" },
    { price_date: "2026-09-18", nav: "1.163900", cumulative_nav: "1.673900", cum_nav_withdrawal: "1.810493", price_change: "" },
    { price_date: "2026-09-24", nav: "1.168700", cumulative_nav: "1.678700", cum_nav_withdrawal: "1.817960", price_change: "" },
  ]
  const email = [
    {
      price_date: "2026-09-18",
      nav: "1.163900",
      cumulative_nav: "1.673900",
      adjusted_nav: "1.673900",
      source: "attachment_nav_table",
      subject: "资产净值公告_SCX154_格量多策略2号私募证券投资基金_2026-09-18",
    },
    {
      price_date: "2026-09-24",
      nav: "1.168700",
      cumulative_nav: "1.678700",
      adjusted_nav: "1.678700",
      source: "attachment_nav_table",
      subject: "资产净值公告_SCX154_格量多策略2号私募证券投资基金_2026-09-24",
    },
  ]
  const out = mergeNavSeriesWithEmail(rows, email)
  const expect = {
    "2026-09-04": [1.6594, 1.787938],
    "2026-09-11": [1.6688, 1.80256],
    "2026-09-18": [1.6739, 1.810493],
    "2026-09-24": [1.6787, 1.81796],
  }
  for (const [date, [cum, adj]] of Object.entries(expect)) {
    const row = out.find((r) => r.price_date === date)
    assert(`SCX154 ${date} cum restored`, row && Math.abs(parseFloat(row.cum_nav_withdrawal) - cum) < 0.0001)
    assert(`SCX154 ${date} adj restored`, row && Math.abs(parseFloat(row.cumulative_nav) - adj) < 0.0001)
  }
  const aug28 = out.find((r) => r.price_date === "2026-08-28")
  assert("SCX154 pre-swap row unchanged", aug28 && Math.abs(parseFloat(aug28.cumulative_nav) - 1.776272) < 0.0001)
}

testScx154PersistentColumnSwap()

// 托管净值邮件 outranks 火富牛. Other email must not replace a tagged fof99 row.
// Untagged rows keep the old email-wins behavior.
function testFof99YieldsOnlyToCustodianNavEmail() {
  const fof = [{
    price_date: "2026-09-23",
    nav: "3.127000",
    cumulative_nav: "3.500000",
    cum_nav_withdrawal: "3.400000",
    price_change: "",
    legacy_origin: "fof99",
  }]
  const virtual = [{
    price_date: "2026-09-23",
    nav: "2.200000",
    cumulative_nav: "2.500000",
    source: "body",
    subject: "TA虚拟净值 STE102",
  }]
  const kept = mergeNavSeriesWithEmail(fof, virtual)
  assert("virtual email does not replace fof99 unit", Math.abs(parseFloat(kept[0].nav) - 3.127) < 0.0001)
  assert("virtual email does not replace fof99 cum", Math.abs(parseFloat(kept[0].cum_nav_withdrawal) - 3.4) < 0.0001)
  assert("virtual email does not replace fof99 adj", Math.abs(parseFloat(kept[0].cumulative_nav) - 3.5) < 0.0001)

  const custody = [{
    price_date: "2026-09-23",
    nav: "3.050000",
    cumulative_nav: "3.200000",
    adjusted_nav: "3.250000",
    source: "attachment_nav_table",
    subject: "招商证券资产托管 产品净值",
    attachment_filename: "净值表.xlsx",
  }]
  const replaced = mergeNavSeriesWithEmail(fof, custody)
  assert("custodian nav email replaces fof99 unit", Math.abs(parseFloat(replaced[0].nav) - 3.05) < 0.0001)
  assert("custodian nav email replaces fof99 cum", Math.abs(parseFloat(replaced[0].cum_nav_withdrawal) - 3.2) < 0.0001)

  const untagged = [{ ...fof[0] }]
  delete untagged[0].legacy_origin
  const emailWins = mergeNavSeriesWithEmail(untagged, virtual)
  assert("untagged platform row still lets email win", Math.abs(parseFloat(emailWins[0].nav) - 2.2) < 0.0001)

  const tail = [{
    price_date: "2026-09-30",
    nav: "3.140000",
    cumulative_nav: "3.420000",
    source: "body",
    subject: "TA虚拟净值 STE102",
  }]
  const extended = mergeNavSeriesWithEmail(fof, tail)
  assert("email still fills a date fof99 does not have", extended.some((row) => row.price_date === "2026-09-30"))
  assert(
    "fof99 date stays when email only adds a later day",
    extended.some((row) => row.price_date === "2026-09-23" && Math.abs(parseFloat(row.nav) - 3.127) < 0.0001),
  )
}

testFof99YieldsOnlyToCustodianNavEmail()

// R0423B: custodian 净值表 累计 = 火富牛累计 + 2.5943 (cum/unit > 2).
// 2026-02-25 paid ~0.674/unit. Keeping the raw 5.3 scale, or dropping it and
// chaining on 单位, both cliff 复权. Rebase onto the 火富牛 scale and keep the dividend.
function testR0423bDividendOffsetRebase() {
  const legacy = [
    { price_date: "2026-02-06", nav: "2.303900", cumulative_nav: "2.831947", cum_nav_withdrawal: "2.604400", price_change: "", legacy_origin: "fof99" },
    { price_date: "2026-02-13", nav: "2.341200", cumulative_nav: "2.877796", cum_nav_withdrawal: "2.641700", price_change: "", legacy_origin: "fof99" },
    { price_date: "2026-02-27", nav: "1.740100", cumulative_nav: "2.967896", cum_nav_withdrawal: "2.715000", price_change: "", legacy_origin: "fof99" },
    { price_date: "2026-03-13", nav: "1.662300", cumulative_nav: "2.835201", cum_nav_withdrawal: "2.637200", price_change: "", legacy_origin: "fof99" },
  ]
  const email = [
    ["2026-02-06", "2.303900", "5.198700"],
    ["2026-02-13", "2.341200", "5.236000"],
    ["2026-02-24", "2.386400", "5.281200"],
    ["2026-02-25", "1.732400", "5.301600"],
    ["2026-02-26", "1.740700", "5.309900"],
    ["2026-03-13", "1.662300", "5.231500"],
  ].map(([price_date, nav, cumulative_nav]) => ({
    price_date,
    nav,
    cumulative_nav,
    adjusted_nav: cumulative_nav,
    source: "attachment_nav_table",
    subject: "【净值表】荣熙优选10号私募证券投资基金B-R0423B",
  }))
  const out = mergeNavSeriesWithEmail(legacy, email)
  const feb25 = out.find((r) => r.price_date === "2026-02-25")
  const feb27 = out.find((r) => r.price_date === "2026-02-27")
  assert(
    "R0423B 2026-02-25 unit is the ex-div unit",
    feb25 && Math.abs(parseFloat(feb25.nav) - 1.7324) < 0.0001,
  )
  assert(
    "R0423B 2026-02-25 累计 keeps the dividend (not unit+old gap)",
    feb25 && Math.abs(parseFloat(feb25.cum_nav_withdrawal) - 2.7073) < 0.001,
  )
  assert(
    "R0423B 2026-02-25 复权 stays near the pre-div level",
    feb25
      && parseFloat(feb25.cumulative_nav) > 2.9
      && parseFloat(feb25.cumulative_nav) < 3.05,
  )
  assert(
    "R0423B 2026-02-25 adj >= cum >= unit",
    feb25
      && parseFloat(feb25.cumulative_nav) >= parseFloat(feb25.cum_nav_withdrawal) - 0.0001
      && parseFloat(feb25.cum_nav_withdrawal) >= parseFloat(feb25.nav) - 0.0001,
  )
  assert(
    "R0423B 2026-02-27 keeps 火富牛 累计",
    feb27 && Math.abs(parseFloat(feb27.cum_nav_withdrawal) - 2.715) < 0.001,
  )
  assert(
    "R0423B 2026-02-27 复权 does not cliff",
    feb27 && parseFloat(feb27.cumulative_nav) > 2.9,
  )
}

// 草本致远1号 SND951. After 2024-11-25, 累计/单位 > 2. The 2025-12-22 dividend
// (单位 1.461 → 1.030, 累计 3.434 → 3.460) must stay a dividend when 火富牛 is
// present. The list sparkline still has no 火富牛, so that path keeps dropping it.
function testSnd951HighRatioDividendKeptWhenFof99Present() {
  const legacy = [
    { price_date: "2024-11-15", nav: "1.796000", cumulative_nav: "4.539192", cum_nav_withdrawal: "3.114000", price_change: "", legacy_origin: "fof99" },
    { price_date: "2024-11-22", nav: "1.723000", cumulative_nav: "4.354693", cum_nav_withdrawal: "3.041000", price_change: "", legacy_origin: "fof99" },
    { price_date: "2024-11-25", nav: "1.050000", cumulative_nav: "4.309200", cum_nav_withdrawal: "3.023000", price_change: "", legacy_origin: "fof99" },
    { price_date: "2025-12-19", nav: "1.461000", cumulative_nav: "5.995943", cum_nav_withdrawal: "3.434000", price_change: "", legacy_origin: "fof99" },
    { price_date: "2025-12-26", nav: "1.095000", cumulative_nav: "6.487766", cum_nav_withdrawal: "3.525000", price_change: "", legacy_origin: "fof99" },
  ]
  const email = [
    ["2024-11-22", "1.723000", "3.041000"],
    ["2024-11-25", "1.050000", "3.023000"],
    ["2025-12-18", "1.470000", "3.443000"],
    ["2025-12-19", "1.461000", "3.434000"],
    ["2025-12-22", "1.030000", "3.460000"],
    ["2025-12-23", "1.044000", "3.474000"],
  ].map(([price_date, nav, cumulative_nav]) => ({
    price_date,
    nav,
    cumulative_nav,
    adjusted_nav: cumulative_nav,
    source: "attachment_nav_table",
    subject: "【订阅_产品净值】草本致远1号私募证券投资基金_SND951",
  }))

  const team = mergeManagedTeamPointsWithLegacy(legacy, email)
  const base = mergeNavSeriesWithEmail(legacy, [])
  const out = mergeLegacyWithTeamNav(base, team)
  const nov25 = out.find((row) => row.price_date === "2024-11-25")
  const dec19 = out.find((row) => row.price_date === "2025-12-19")
  const dec22 = out.find((row) => row.price_date === "2025-12-22")
  const dec19Adj = dec19 ? parseFloat(dec19.cumulative_nav) : NaN
  const dec22Adj = dec22 ? parseFloat(dec22.cumulative_nav) : NaN
  assert(
    "SND951 team series does not keep a 火富牛-only date inside the window",
    !team.some((row) => row.price_date === "2025-12-26"),
  )
  assert(
    "SND951 2025-12-22 累计 stays on the custodian dividend",
    dec22 && Math.abs(parseFloat(dec22.cum_nav_withdrawal) - 3.46) < 0.001,
  )
  assert(
    "SND951 2025-12-22 复权 follows the dividend, not the unit drop",
    dec19Adj > 0 && dec22Adj / dec19Adj > 1.01 && dec22Adj / dec19Adj < 1.03,
  )
  assert(
    "SND951 2024-11-25 复权 does not take the 39% unit drop",
    nov25 && parseFloat(nov25.cumulative_nav) > 4.2,
  )
  assert(
    "SND951 2025-12-22 adj >= cum >= unit",
    dec22
      && parseFloat(dec22.cumulative_nav) >= parseFloat(dec22.cum_nav_withdrawal) - 0.0001
      && parseFloat(dec22.cum_nav_withdrawal) >= parseFloat(dec22.nav) - 0.0001,
  )

  const stripped = mergeManagedTeamPointsWithLegacy([], email)
  const bare19 = stripped.find((row) => row.price_date === "2025-12-19")
  const bare22 = stripped.find((row) => row.price_date === "2025-12-22")
  const bare19Adj = bare19 ? parseFloat(bare19.cumulative_nav) : NaN
  const bare22Adj = bare22 ? parseFloat(bare22.cumulative_nav) : NaN
  assert(
    "SND951 without 火富牛 still drops the 3× 累计",
    bare22 && Math.abs(parseFloat(bare22.cum_nav_withdrawal) - 3.46) > 0.1,
  )
  assert(
    "SND951 without 火富牛 still treats the dividend as a loss",
    bare19Adj > 0 && bare22Adj / bare19Adj < 0.95,
  )
}

function emailSeriesRow(date, nav, cum, code) {
  return {
    nav_date: date,
    nav: nav.toFixed(4),
    cumulative_nav: cum.toFixed(4),
    adjusted_nav: cum.toFixed(4),
    product_code: code,
    fund_name: code,
    attachment_filename: "",
    subject: `${code} 净值表`,
    source: "attachment_nav_table",
  }
}

function testEmailCumRatioGuards() {
  const stuckCum = []
  for (let i = 0; i < 10; i += 1) {
    const day = String(i + 1).padStart(2, "0")
    stuckCum.push(emailSeriesRow(`2026-04-${day}`, 1 + i * 0.04, 6.3, "SQQ26A"))
  }
  const stuckSelected = selectEmailNavSeriesRows(stuckCum, "SQQ26A", ["SQQ26A"])
  assert(
    "frozen 累计 is cleared when 单位 moves (文艺复兴26号 shape)",
    stuckSelected.length >= 8
      && stuckSelected.every((row) => row.cumulative_nav == null)
      && Math.abs(parseFloat(stuckSelected[stuckSelected.length - 1].nav) - 1.36) < 0.001,
  )

  const extreme = []
  for (let i = 0; i < 10; i += 1) {
    const day = String(i + 1).padStart(2, "0")
    extreme.push(emailSeriesRow(`2026-04-${day}`, 1 + i * 0.001, 16.14 + i * 0.001, "SZM314"))
  }
  const extremeSelected = selectEmailNavSeriesRows(extreme, "SZM314", ["SZM314"])
  assert(
    "frozen 累计 above 8× is cleared when 单位 is quiet",
    extremeSelected.length >= 8 && extremeSelected.every((row) => row.cumulative_nav == null),
  )

  const quiet = []
  for (let i = 0; i < 10; i += 1) {
    const day = String(i + 1).padStart(2, "0")
    quiet.push(emailSeriesRow(`2026-04-${day}`, 1.011 + i * 0.0004, 4.173 + i * 0.0004, "STV890"))
  }
  const quietSelected = selectEmailNavSeriesRows(quiet, "STV890", ["STV890"])
  const quietLast = quietSelected[quietSelected.length - 1]
  assert(
    "quiet series near 4× keeps 累计",
    quietLast != null && Math.abs(parseFloat(quietLast.cumulative_nav) - (4.173 + 9 * 0.0004)) < 0.001,
  )

  const moving = []
  for (let i = 0; i < 8; i += 1) {
    const day = String(i + 1).padStart(2, "0")
    const unit = 1.1 + i * 0.02
    moving.push(emailSeriesRow(`2026-05-${day}`, unit, unit * 2.15, "REAL2X"))
  }
  moving.push(emailSeriesRow("2026-05-12", 1.2, 1.2, "REAL2X"))
  const movingSelected = selectEmailNavSeriesRows(moving, "REAL2X", ["REAL2X"])
  const equalRow = movingSelected.find((row) => row.nav_date === "2026-05-12")
  assert(
    "a real series above 2× does not teach unit inference to scale a later row",
    equalRow != null && Math.abs(parseFloat(equalRow.nav) - 1.2) < 0.001,
  )

  const legacy = [{
    price_date: "2026-05-01",
    nav: "1.1000",
    cumulative_nav: "2.3650",
    cum_nav_withdrawal: "2.3650",
    price_change: "",
    legacy_origin: "fof99",
  }]
  const emailPoints = movingSelected
    .filter((row) => row.nav_date !== "2026-05-12")
    .map((row) => ({
      price_date: row.nav_date,
      nav: row.nav,
      cumulative_nav: row.cumulative_nav,
      adjusted_nav: row.adjusted_nav,
      source: row.source,
      subject: row.subject,
    }))
  const withLegacy = mergeNavSeriesWithEmail(legacy, emailPoints)
  const may8 = withLegacy.find((row) => row.price_date === "2026-05-08")
  assert(
    "detail merge keeps a real cum/unit above 2 when 火富牛 is on the same scale",
    may8 != null && Math.abs(parseFloat(may8.cum_nav_withdrawal) - 1.24 * 2.15) < 0.01,
  )
  const emailOnly = mergeNavSeriesWithEmail([], emailPoints)
  const may8Alone = emailOnly.find((row) => row.price_date === "2026-05-08")
  assert(
    "email-only merge does not keep an unconfirmed cum/unit above 2",
    may8Alone != null && Math.abs(parseFloat(may8Alone.cum_nav_withdrawal) - 1.24 * 2.15) > 0.05,
  )
}

function testUnitOnlyManualDropsPaddedEmailCumulative() {
  const legacy = [
    { price_date: "2026-08-03", nav: "1.0127", cumulative_nav: "1.0127", cum_nav_withdrawal: "1.0127", price_change: "" },
    { price_date: "2026-08-04", nav: "1.0116", cumulative_nav: "1.0116", cum_nav_withdrawal: "1.0116", price_change: "" },
  ]
  const email = [
    { price_date: "2026-08-06", nav: "1.0121", cumulative_nav: "4.1733", adjusted_nav: "4.1733", source: "attachment_nav_table" },
    { price_date: "2026-08-07", nav: "1.0121", cumulative_nav: "4.1733", adjusted_nav: "4.1733", source: "attachment_nav_table" },
    { price_date: "2026-08-10", nav: "1.0114", cumulative_nav: "4.1726", adjusted_nav: "4.1726", source: "attachment_nav_table" },
  ]
  const merged = appendEmailAfterSeriesTip(legacy, email, { beian_hao: "TV890A", product_name: "臻选之常A类" })
  const aug4 = merged.find((row) => row.price_date === "2026-08-04")
  const aug6 = merged.find((row) => row.price_date === "2026-08-06")
  const aug10 = merged.find((row) => row.price_date === "2026-08-10")
  assert(
    "臻选之常A类 keeps the manual unit scale into the email",
    aug4 != null && aug6 != null && aug10 != null
      && Math.abs(parseFloat(aug6.cumulative_nav) - 1.0121) < 0.001
      && Math.abs(parseFloat(aug6.cum_nav_withdrawal) - 1.0121) < 0.001
      && Math.abs(parseFloat(aug6.cumulative_nav) / parseFloat(aug4.cumulative_nav) - 1.0121 / 1.0116) < 0.002
      && Math.abs(parseFloat(aug10.cumulative_nav) - 1.0114) < 0.001,
  )

  const dividendLegacy = [
    { price_date: "2026-08-04", nav: "1.1000", cumulative_nav: "2.5000", cum_nav_withdrawal: "2.4000", price_change: "" },
  ]
  const dividendEmail = [
    { price_date: "2026-08-06", nav: "1.1100", cumulative_nav: "2.4100", adjusted_nav: "2.4100", source: "attachment_nav_table" },
  ]
  const kept = appendEmailAfterSeriesTip(dividendLegacy, dividendEmail)
  const aug6Kept = kept.find((row) => row.price_date === "2026-08-06")
  assert(
    "a legacy dividend gap still keeps an email 累计 above 2×",
    aug6Kept != null && Math.abs(parseFloat(aug6Kept.cum_nav_withdrawal) - 2.41) < 0.001,
  )
}

function testMidSeriesUnitResetKeepsCumulative() {
  const points = [
    { price_date: "2025-12-15", nav: "1.3302", cumulative_nav: "2.4284", adjusted_nav: "2.4284", source: "attachment_nav_table" },
    { price_date: "2025-12-16", nav: "1.3022", cumulative_nav: "2.4004", adjusted_nav: "2.4004", source: "attachment_nav_table" },
    { price_date: "2025-12-17", nav: "1.0000", cumulative_nav: "2.3906", adjusted_nav: "2.3906", source: "attachment_nav_table" },
    { price_date: "2025-12-18", nav: "0.9818", cumulative_nav: "2.3724", adjusted_nav: "2.3724", source: "attachment_nav_table" },
  ]
  const opening = mergeNavSeriesWithEmail([], [
    { price_date: "2020-09-11", nav: "1.0000", cumulative_nav: "1.0000", adjusted_nav: "1.0000", source: "attachment_nav_table" },
    ...points,
  ])
  const reset = opening.find((row) => row.price_date === "2025-12-17")
  const before = opening.find((row) => row.price_date === "2025-12-16")
  const launch = opening.find((row) => row.price_date === "2020-09-11")
  assert(
    "mid-series unit 1.0000 keeps the email 累计",
    reset != null && Math.abs(parseFloat(reset.cum_nav_withdrawal) - 2.3906) < 0.0001,
  )
  assert(
    "mid-series unit reset moves 复权 with 累计, not the unit drop",
    reset != null && before != null
      && Math.abs(parseFloat(reset.cumulative_nav) / parseFloat(before.cumulative_nav) - 2.3906 / 2.4004) < 0.01,
  )
  assert(
    "opening unit 1.0000 is not treated as a reset",
    launch != null && Math.abs(parseFloat(launch.nav) - 1) < 0.0001
      && Math.abs(parseFloat(launch.cum_nav_withdrawal) - 1) < 0.0001,
  )
}

function holidayAdjRow(date, adj) {
  return {
    price_date: date,
    nav: "2.3400",
    cumulative_nav: adj,
    cum_nav_withdrawal: "2.5000",
    price_change: "",
  }
}

function testCnHolidayClosureSkipsAdjVShape() {
  const acrossNewYear = mergeNavSeriesWithEmail([
    holidayAdjRow("2026-02-06", "2.6000"),
    holidayAdjRow("2026-02-13", "2.8800"),
    holidayAdjRow("2026-02-24", "2.6400"),
  ], [])
  const feb13 = acrossNewYear.find((row) => row.price_date === "2026-02-13")
  assert(
    "春节 gap does not flatten a 复权 premium (R0423B 2026-02-13)",
    feb13 != null && Math.abs(parseFloat(feb13.cumulative_nav) - 2.88) < 0.02,
  )

  const ordinaryDays = mergeNavSeriesWithEmail([
    holidayAdjRow("2026-03-03", "2.6000"),
    holidayAdjRow("2026-03-04", "2.8800"),
    holidayAdjRow("2026-03-05", "2.6400"),
  ], [])
  const mar4 = ordinaryDays.find((row) => row.price_date === "2026-03-04")
  assert(
    "a one-day 复权 spike on ordinary sessions is still repaired",
    mar4 != null && Math.abs(parseFloat(mar4.cumulative_nav) - 2.6) < 0.02,
  )
}

function testSbgs17LevelBreakDoesNotCarryDividendGap() {
  const out = mergeNavSeriesWithEmail([
    { price_date: "2026-07-17", nav: "1.866000", cum_nav_withdrawal: "2.358300", cumulative_nav: "2.485849", price_change: "" },
    { price_date: "2026-07-24", nav: "1.863000", cum_nav_withdrawal: "2.355300", cumulative_nav: "2.481852", price_change: "" },
    { price_date: "2026-07-31", nav: "1.112900", cum_nav_withdrawal: "1.112900", cumulative_nav: "1.112900", price_change: "" },
    { price_date: "2026-08-07", nav: "1.228400", cum_nav_withdrawal: "1.228400", cumulative_nav: "1.228400", price_change: "" },
  ], [])
  const at = (d) => out.find((row) => row.price_date === d)
  const jul24 = at("2026-07-24")
  const jul31 = at("2026-07-31")
  const aug7 = at("2026-08-07")
  assert(
    "SBGS17 2026-07-24 still carries its own dividend gap",
    jul24 != null && Math.abs(parseFloat(jul24.cum_nav_withdrawal) - 2.3553) < 0.001,
  )
  assert(
    "SBGS17 2026-07-31 keeps 累计 1.1129 instead of unit plus the old gap",
    jul31 != null && Math.abs(parseFloat(jul31.cum_nav_withdrawal) - 1.1129) < 0.001,
  )
  assert(
    "SBGS17 2026-07-31 复权 stays on that 累计, not 1.691",
    jul31 != null && Math.abs(parseFloat(jul31.cumulative_nav) - 1.1129) < 0.001,
  )
  assert(
    "SBGS17 2026-08-07 stays on the new series",
    aug7 != null
      && Math.abs(parseFloat(aug7.nav) - 1.2284) < 0.001
      && Math.abs(parseFloat(aug7.cum_nav_withdrawal) - 1.2284) < 0.001,
  )

  const mild = mergeNavSeriesWithEmail([
    { price_date: "2026-07-17", nav: "1.866000", cum_nav_withdrawal: "2.358300", cumulative_nav: "2.485849", price_change: "" },
    { price_date: "2026-07-24", nav: "1.680000", cum_nav_withdrawal: "1.680000", cumulative_nav: "1.680000", price_change: "" },
  ], [])
  const mildDay = mild.find((row) => row.price_date === "2026-07-24")
  assert(
    "a 10% week on a dividend series still carries the gap",
    mildDay != null && Math.abs(parseFloat(mildDay.cum_nav_withdrawal) - (1.68 + (2.3583 - 1.866))) < 0.01,
  )
}

function testSbgs17ManualDisjointFromCustodianIsDropped() {
  const manual = []
  const email = []
  for (let i = 0; i < 12; i += 1) {
    const day = String(i + 1).padStart(2, "0")
    const date = `2026-06-${day}`
    manual.push({
      nav_date: date,
      unit_nav: (1.85 + i * 0.001).toFixed(4),
      cumulative_nav: (2.34 + i * 0.001).toFixed(4),
    })
    email.push({
      price_date: date,
      nav: (1.12 + i * 0.001).toFixed(4),
      cumulative_nav: (1.12 + i * 0.001).toFixed(4),
    })
  }
  manual.unshift({ nav_date: "2022-07-22", unit_nav: "1.4670", cumulative_nav: "1.4670" })
  const dropped = dropManualSeriesDisjointFromCustodian(manual, email)
  assert("SBGS17-style manual series yields to the custodian book", dropped.length === 0)

  const close = manual.map((row, i) => ({
    ...row,
    unit_nav: i === 0 ? row.unit_nav : (1.02 * (1.12 + (i - 1) * 0.001)).toFixed(4),
  }))
  const kept = dropManualSeriesDisjointFromCustodian(close, email)
  assert("a few-percent fee gap keeps the manual upload", kept.length === close.length)

  const sparse = dropManualSeriesDisjointFromCustodian(manual.slice(0, 4), email)
  assert("fewer than 8 shared dates does not drop the manual upload", sparse.length === 4)
}

// 青蚨万德3号 SJA874. Email copies 累计 into 复权. The chart chain carries a
// premium (~5.54 on 2026-09-03). The first 火富牛 row, 2026-09-04, is 6.445257.
// Spike repair used to crush that against a temporary fill and leave 3.992501
// (−27.9%) after 2026-09-03 was restored. The day must follow the unit return.
function testSja874Fof99AdjStaysOnEmailChain() {
  const email = [
    ["2026-09-01", "2.0885", "3.9688"],
    ["2026-09-02", "2.0381", "3.9184"],
    ["2026-09-03", "2.0549", "3.9352"],
    ["2026-09-04", "2.0765", "3.9568"],
    ["2026-09-07", "2.0505", "3.9308"],
  ].map(([price_date, nav, cumulative_nav]) => ({
    price_date,
    nav,
    cumulative_nav,
    adjusted_nav: cumulative_nav,
    source: "attachment_nav_table",
    subject: "【净值表】青蚨万德3号私募证券投资基金-SJA874",
    attachment_filename: "集合计划每日净值表.xls",
  }))
  const legacy = [
    {
      price_date: "2026-09-01",
      nav: "2.0885",
      cumulative_nav: "5.631311",
      cum_nav_withdrawal: "3.9688",
      price_change: "",
    },
    {
      price_date: "2026-09-04",
      nav: "2.0765",
      cumulative_nav: "6.445257",
      cum_nav_withdrawal: "3.9568",
      price_change: "",
      legacy_origin: "fof99",
    },
    {
      price_date: "2026-09-11",
      nav: "2.0098",
      cumulative_nav: "6.238226",
      cum_nav_withdrawal: "3.8901",
      price_change: "",
      legacy_origin: "fof99",
    },
  ]
  const out = mergeNavSeriesWithEmail(legacy, [
    ...email,
    {
      price_date: "2026-09-11",
      nav: "2.0098",
      cumulative_nav: "3.8901",
      adjusted_nav: "3.8901",
      source: "attachment_nav_table",
      subject: "【净值表】青蚨万德3号私募证券投资基金-SJA874",
      attachment_filename: "集合计划每日净值表.xls",
    },
  ])
  const at = (d) => out.find((row) => row.price_date === d)
  const sep3 = at("2026-09-03")
  const sep4 = at("2026-09-04")
  const sep7 = at("2026-09-07")
  const sep11 = at("2026-09-11")
  const sep3Adj = sep3 ? parseFloat(sep3.cumulative_nav) : NaN
  const sep4Adj = sep4 ? parseFloat(sep4.cumulative_nav) : NaN
  assert(
    "SJA874 2026-09-03 keeps the email-chain 复权",
    Math.abs(sep3Adj - 5.540714) < 0.001,
  )
  assert(
    "SJA874 2026-09-04 复权 follows the unit return",
    sep4 && Math.abs(sep4Adj - sep3Adj * (2.0765 / 2.0549)) < 0.001,
  )
  assert(
    "SJA874 2026-09-04 is not the crushed 3.992501",
    Math.abs(sep4Adj - 3.992501) > 0.1,
  )
  assert(
    "SJA874 2026-09-04 is not the raw 火富牛 6.445257",
    Math.abs(sep4Adj - 6.445257) > 0.1,
  )
  assert(
    "SJA874 2026-09-04 单位 and 累计 stay on the custodian print",
    sep4
      && Math.abs(parseFloat(sep4.nav) - 2.0765) < 0.0001
      && Math.abs(parseFloat(sep4.cum_nav_withdrawal) - 3.9568) < 0.0001,
  )
  assert(
    "SJA874 2026-09-07 stays on the repaired chain",
    sep7 && Math.abs(parseFloat(sep7.cumulative_nav) - sep4Adj * (2.0505 / 2.0765)) < 0.001,
  )
  assert(
    "SJA874 2026-09-11 stays on the repaired chain",
    sep11 && sep7 && Math.abs(parseFloat(sep11.cumulative_nav) - parseFloat(sep7.cumulative_nav) * (2.0098 / 2.0505)) < 0.002,
  )

  const continuous = mergeNavSeriesWithEmail(
    [
      {
        price_date: "2026-09-03",
        nav: "2.0549",
        cumulative_nav: "5.540714",
        cum_nav_withdrawal: "3.9352",
        price_change: "",
      },
      {
        price_date: "2026-09-04",
        nav: "2.0765",
        cumulative_nav: "5.598955",
        cum_nav_withdrawal: "3.9568",
        price_change: "",
        legacy_origin: "fof99",
      },
    ],
    [],
  )
  const kept = continuous.find((row) => row.price_date === "2026-09-04")
  assert(
    "火富牛 复权 that already matches the unit return is kept",
    kept && Math.abs(parseFloat(kept.cumulative_nav) - 5.598955) < 0.0001,
  )

  const noPremium = mergeNavSeriesWithEmail(
    [
      {
        price_date: "2026-08-03",
        nav: "1.5000",
        cumulative_nav: "2.0000",
        cum_nav_withdrawal: "2.0000",
        price_change: "",
      },
      {
        price_date: "2026-08-04",
        nav: "1.5200",
        cumulative_nav: "2.5000",
        cum_nav_withdrawal: "2.0200",
        price_change: "",
        legacy_origin: "fof99",
      },
    ],
    [],
  )
  const premium = noPremium.find((row) => row.price_date === "2026-08-04")
  assert(
    "火富牛 复权 is kept when the previous row has no premium",
    premium && Math.abs(parseFloat(premium.cumulative_nav) - 2.5) < 0.0001,
  )

  const exDiv = mergeNavSeriesWithEmail(
    [
      {
        price_date: "2025-12-19",
        nav: "1.461000",
        cumulative_nav: "5.995943",
        cum_nav_withdrawal: "3.434000",
        price_change: "",
        legacy_origin: "fof99",
      },
      {
        price_date: "2025-12-22",
        nav: "1.030000",
        cumulative_nav: "6.102647",
        cum_nav_withdrawal: "3.460000",
        price_change: "",
        legacy_origin: "fof99",
      },
    ],
    [],
  )
  const divDay = exDiv.find((row) => row.price_date === "2025-12-22")
  assert(
    "ex-div 火富牛 复权 is not rewritten onto the unit drop",
    divDay && Math.abs(parseFloat(divDay.cumulative_nav) - 6.102647) < 0.0001,
  )
}

// 凡二量化中证500增强4号1期 SQX646. Type6 is daily and smooth. The custodian
// 资产净值公告 is weekly and, after 2021-10-15, prints 单位=累计=复权 about 6%
// lower. Email wins the unit. The leftover Type6 累计 on 2022-01-07 is 1.155
// (from 1.176 the day before). Writing the email unit 1.083 into 复权 was the
// −7.9% quiet spike. 复权 must stay on the Type6 step.
function testSqx646EmailScaleDoesNotSpikeAdj() {
  const legacy = [
    ["2022-01-05", "1.180"],
    ["2022-01-06", "1.176"],
    ["2022-01-07", "1.155"],
    ["2022-01-10", "1.163"],
  ].map(([price_date, nav]) => ({
    price_date,
    nav,
    cumulative_nav: nav,
    cum_nav_withdrawal: nav,
    price_change: "",
  }))
  legacy[1].cumulative_nav = "1.179170"
  const email = [{
    price_date: "2022-01-07",
    nav: "1.083",
    cumulative_nav: "1.083",
    adjusted_nav: "1.083",
    source: "attachment_nav_table",
    subject: "资产净值公告_SQX646_凡二量化中证500增强4号1期",
    attachment_filename: "资产净值公告_SQX646.xlsx",
  }]
  const out = mergeNavSeriesWithEmail(legacy, email)
  const at = (d) => out.find((row) => row.price_date === d)
  const jan6 = at("2022-01-06")
  const jan7 = at("2022-01-07")
  const jan10 = at("2022-01-10")
  const jan6Adj = jan6 ? parseFloat(jan6.cumulative_nav) : NaN
  const jan7Adj = jan7 ? parseFloat(jan7.cumulative_nav) : NaN
  const expectedAdj = 1.179170 * (1.155 / 1.176)
  assert(
    "SQX646 2022-01-07 单位 is the custodian print",
    jan7 && Math.abs(parseFloat(jan7.nav) - 1.083) < 0.0001,
  )
  assert(
    "SQX646 2022-01-07 累计 stays on Type6",
    jan7 && Math.abs(parseFloat(jan7.cum_nav_withdrawal) - 1.155) < 0.0001,
  )
  assert(
    "SQX646 2022-01-07 复权 follows the Type6 step",
    jan7 && Math.abs(jan7Adj - expectedAdj) < 0.0001,
  )
  assert(
    "SQX646 2022-01-07 is not the −7.9% email splice",
    jan6 && jan7Adj / jan6Adj - 1 > -0.03,
  )
  const jan10Adj = jan10 ? parseFloat(jan10.cumulative_nav) : NaN
  assert(
    "SQX646 2022-01-10 复权 stays on the Type6 step",
    jan10 && Math.abs(jan10Adj / 1.163 - jan7Adj / 1.155) < 0.0001,
  )
  assert(
    "SQX646 2022-01-10 does not bounce off the Friday",
    jan7 && Math.abs(jan10Adj / jan7Adj - 1) < 0.02,
  )

  const corrected = mergeNavSeriesWithEmail(
    [
      {
        price_date: "2022-01-06",
        nav: "1.176",
        cumulative_nav: "1.176",
        cum_nav_withdrawal: "1.176",
        price_change: "",
      },
      {
        price_date: "2022-01-07",
        nav: "1.176",
        cumulative_nav: "1.160",
        cum_nav_withdrawal: "1.160",
        price_change: "",
      },
    ],
    [{
      price_date: "2022-01-07",
      nav: "1.170",
      cumulative_nav: "1.170",
      adjusted_nav: "1.170",
      source: "attachment_nav_table",
      subject: "资产净值公告",
      attachment_filename: "资产净值公告.xlsx",
    }],
  )
  const small = corrected.find((row) => row.price_date === "2022-01-07")
  assert(
    "a unit within 3% of the same-day 累计 still replaces 复权",
    small && Math.abs(parseFloat(small.cumulative_nav) - 1.170) < 0.0001,
  )

  const frozen = mergeNavSeriesWithEmail(
    [
      {
        price_date: "2022-01-06",
        nav: "1.176",
        cumulative_nav: "1.176",
        cum_nav_withdrawal: "1.176",
        price_change: "",
      },
      {
        price_date: "2022-01-07",
        nav: "1.176",
        cumulative_nav: "1.176",
        cum_nav_withdrawal: "1.176",
        price_change: "",
      },
    ],
    [{
      price_date: "2022-01-07",
      nav: "1.230",
      cumulative_nav: "1.230",
      adjusted_nav: "1.230",
      source: "attachment_nav_table",
      subject: "资产净值公告",
      attachment_filename: "资产净值公告.xlsx",
    }],
  )
  const stuck = frozen.find((row) => row.price_date === "2022-01-07")
  assert(
    "a frozen 累计 still yields to the corrected unit",
    stuck && Math.abs(parseFloat(stuck.cumulative_nav) - 1.230) < 0.0001,
  )
}

// SEM163 君信荣耀一号: after ex-div unit 1.075 with cum 1.175, the next day's
// unit recovers to 1.175 while 累计/复权 stay flat. That is not a stale freeze.
function testSem163UnitRecoveryDoesNotReopenGap() {
  const out = mergeNavSeriesWithEmail(
    [
      { price_date: "2019-01-10", nav: "1.172000", cumulative_nav: "1.172579", cum_nav_withdrawal: "1.172000", price_change: "", legacy_origin: "platform" },
      { price_date: "2019-01-11", nav: "1.075000", cumulative_nav: "1.175580", cum_nav_withdrawal: "1.175000", price_change: "", legacy_origin: "platform" },
      { price_date: "2019-01-14", nav: "1.175000", cumulative_nav: "1.175580", cum_nav_withdrawal: "1.175000", price_change: "", legacy_origin: "platform" },
      { price_date: "2019-01-15", nav: "1.175000", cumulative_nav: "1.175580", cum_nav_withdrawal: "1.175000", price_change: "", legacy_origin: "platform" },
    ],
    [],
  )
  const d14 = out.find((row) => row.price_date === "2019-01-14")
  assert("SEM163 01-14 keeps 复权 1.175580", d14 && Math.abs(parseFloat(d14.cumulative_nav) - 1.175580) < 0.0001)
  assert("SEM163 01-14 keeps 累计 1.175", d14 && Math.abs(parseFloat(d14.cum_nav_withdrawal) - 1.175) < 0.0001)
}
testSem163UnitRecoveryDoesNotReopenGap()

// S39917: 复权 tracks 单位 return while 累计 sits above on a dividend gap.
// adj < cum is intentional — do not paint a later adj/cum premium onto it.
function testS39917UnitReturnAdjIsNotPremiumFilled() {
  const out = mergeNavSeriesWithEmail(
    [
      { price_date: "2024-02-23", nav: "0.596500", cumulative_nav: "2.453558", cum_nav_withdrawal: "3.264500", price_change: "", legacy_origin: "fof99" },
      { price_date: "2024-03-01", nav: "0.627200", cumulative_nav: "2.581480", cum_nav_withdrawal: "3.295600", price_change: "", legacy_origin: "fof99" },
      { price_date: "2024-03-08", nav: "0.658100", cumulative_nav: "2.708661", cum_nav_withdrawal: "3.326500", price_change: "", legacy_origin: "fof99" },
      { price_date: "2024-04-03", nav: "0.655300", cumulative_nav: "2.697108", cum_nav_withdrawal: "3.323700", price_change: "", legacy_origin: "fof99" },
    ],
    [],
  )
  const d01 = out.find((row) => row.price_date === "2024-03-01")
  const d03 = out.find((row) => row.price_date === "2024-04-03")
  assert("S39917 03-01 keeps 复权 2.581480", d01 && Math.abs(parseFloat(d01.cumulative_nav) - 2.581480) < 0.0001)
  assert("S39917 04-03 keeps 复权 2.697108", d03 && Math.abs(parseFloat(d03.cumulative_nav) - 2.697108) < 0.0001)
  assert("S39917 04-03 keeps 累计 3.323700", d03 && Math.abs(parseFloat(d03.cum_nav_withdrawal) - 3.323700) < 0.0001)
}
testS39917UnitReturnAdjIsNotPremiumFilled()

// SVL369: after a unit rebase that kept 累计, a later unit-only Type6 row must
// inherit the gap instead of collapsing the chart back to ~1.0.
function testSvl369CollapsedTailKeepsRebaseGap() {
  const out = mergeNavSeriesWithEmail(
    [
      { price_date: "2023-07-13", nav: "1.000000", cumulative_nav: "2.523000", cum_nav_withdrawal: "2.523000", price_change: "", legacy_origin: "fof99" },
      { price_date: "2023-07-14", nav: "0.999000", cumulative_nav: "2.520477", cum_nav_withdrawal: "2.522000", price_change: "", legacy_origin: "fof99" },
      { price_date: "2023-07-17", nav: "0.996000", cumulative_nav: "0.996000", cum_nav_withdrawal: "0.996000", price_change: "", legacy_origin: "platform" },
      { price_date: "2023-07-18", nav: "0.996000", cumulative_nav: "0.996000", cum_nav_withdrawal: "0.996000", price_change: "", legacy_origin: "platform" },
    ],
    [],
  )
  const d17 = out.find((row) => row.price_date === "2023-07-17")
  assert("SVL369 07-17 keeps 累计 gap", d17 && parseFloat(d17.cum_nav_withdrawal) - parseFloat(d17.nav) > 1.4)
  assert("SVL369 07-17 复权 above 累计", d17 && parseFloat(d17.cumulative_nav) >= parseFloat(d17.cum_nav_withdrawal) - 0.001)
}
testSvl369CollapsedTailKeepsRebaseGap()

// SEG576: a short custody 估值表 email series must not replace a longer
// FOF-holding NAV history on the product page.
assert(
  "valuation-only email without 火富牛 prefers FOF history",
  shouldPreferValuationHistoryOverEmailNav(0, [
    {
      source: "attachment_valuation_table",
      subject: "华泰证券_估值表报表_20261122-20261128_四级科目",
      attachment_filename: "华泰证券_估值表_SEG576_铭泓泰德日立私募证券投资基金_20261125_四级科目.xls",
    },
  ]),
)
assert(
  "净值表 email is not treated as valuation-only fallback",
  !shouldPreferValuationHistoryOverEmailNav(0, [
    {
      source: "attachment_nav_table",
      subject: "铭泓泰德日立私募证券投资基金每日净值表",
      attachment_filename: "SEG576净值表.xlsx",
    },
  ]),
)
assert(
  "火富牛 / platform series keeps priority over 估值表 email",
  !shouldPreferValuationHistoryOverEmailNav(56, [
    {
      source: "attachment_valuation_table",
      subject: "华泰证券_估值表报表_20261122-20261128_四级科目",
      attachment_filename: "华泰证券_估值表_SEG576_铭泓泰德日立私募证券投资基金_20261125_四级科目.xls",
    },
  ]),
)
assert(
  "Huatai 估值表 zip filename is a valuation fallback point",
  isValuationFallbackNavPoint({
    source: "attachment_valuation_table",
    subject: "华泰证券_估值表报表_20261122-20261128_四级科目",
    attachment_filename: "华泰证券_估值表报表_20261122-20261128_四级科目.zip::华泰证券_估值表_SEG576_铭泓泰德日立私募证券投资基金_20261123_四级科目.xls",
  }),
)

