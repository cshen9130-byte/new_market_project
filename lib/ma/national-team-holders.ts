/**
 * Named 国家队 holders from public filings.
 * ETF top-10 holders come from interim / annual reports.
 * Stock holders come from 十大流通股东.
 */

export const NATIONAL_TEAM_HOLDER_GROUPS = [
  { id: "huijin", label: "汇金投资", names: ["中央汇金投资"] },
  { id: "huijin_am", label: "汇金资管", names: ["中央汇金资产"] },
  { id: "zhengjin", label: "证金", names: ["中国证券金融"] },
  { id: "wutongshu", label: "梧桐树", names: ["梧桐树投资"] },
  { id: "fengshan", label: "凤山", names: ["北京凤山投资", "凤山投资"] },
  { id: "kunteng", label: "坤藤", names: ["北京坤藤投资", "坤藤投资"] },
] as const

export type NationalTeamHolderGroupId = (typeof NATIONAL_TEAM_HOLDER_GROUPS)[number]["id"]

export const NATIONAL_TEAM_STOCK_HOLDER_NAMES = [
  "中央汇金投资有限责任公司",
  "中央汇金资产管理有限责任公司",
  "中国证券金融股份有限公司",
  "梧桐树投资平台有限责任公司",
  "北京凤山投资有限责任公司",
  "北京坤藤投资有限责任公司",
] as const

export const NATIONAL_TEAM_FLAGSHIP_ETFS = [
  { tsCode: "510300.SH", name: "沪深300ETF华泰柏瑞" },
  { tsCode: "510310.SH", name: "沪深300ETF易方达" },
  { tsCode: "510330.SH", name: "沪深300ETF华夏" },
  { tsCode: "159919.SZ", name: "沪深300ETF嘉实" },
  { tsCode: "510050.SH", name: "上证50ETF华夏" },
  { tsCode: "510500.SH", name: "中证500ETF南方" },
] as const

export function classifyNationalTeamHolder(
  name: string | null | undefined,
): { id: NationalTeamHolderGroupId; label: string } | null {
  const text = (name || "").replace(/\s+/g, "")
  if (!text) return null
  for (const group of NATIONAL_TEAM_HOLDER_GROUPS) {
    if (group.names.some((token) => text.includes(token))) {
      return { id: group.id, label: group.label }
    }
  }
  return null
}

export function isHuijinHolder(name: string | null | undefined): boolean {
  const hit = classifyNationalTeamHolder(name)
  return hit?.id === "huijin" || hit?.id === "huijin_am"
}

export function holderGroupLabel(id: string | null | undefined): string {
  return NATIONAL_TEAM_HOLDER_GROUPS.find((g) => g.id === id)?.label ?? id ?? "—"
}

export function isQuarterReportDate(iso: string | null | undefined): boolean {
  return Boolean(iso && /-(03-31|06-30|09-30|12-31)$/.test(iso))
}

export function isFundHolderReportDate(iso: string | null | undefined): boolean {
  return Boolean(iso && /-(06-30|12-31)$/.test(iso))
}
