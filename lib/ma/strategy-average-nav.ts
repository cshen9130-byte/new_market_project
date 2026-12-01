import { parseStrategyLevel3 } from "@/lib/ma/strategy-level3"
import { TEAM_L1_ALIASES } from "@/lib/ma/team-strategy-tree"

export const STRATEGY_NAV_GROUPINGS = [
  { key: "current", label: "当前" },
  { key: "l1", label: "一级策略" },
  { key: "l2", label: "二级策略" },
  { key: "l3", label: "三级策略" },
] as const

export type StrategyNavGrouping = (typeof STRATEGY_NAV_GROUPINGS)[number]["key"]

export const STRATEGY_NAV_UNCLASSIFIED = "未分类"
export const STRATEGY_NAV_UNCLASSIFIED_KEY = "unclassified"

export type StrategyNavFundLabels = {
  beian: string
  l1: string
  l2: string
  l3: string
}

export type StrategyNavLevelGroup = {
  key: string
  name: string
  members: string[]
}

function isGrouping(value: string): value is StrategyNavGrouping {
  return STRATEGY_NAV_GROUPINGS.some((item) => item.key === value)
}

/** Unknown or empty values stay on today's custom 策略环境 grouping. */
export function parseStrategyNavGrouping(value: unknown): StrategyNavGrouping {
  const raw = typeof value === "string" ? value.trim() : ""
  return isGrouping(raw) ? raw : "current"
}

export function strategyNavGroupingLabel(grouping: StrategyNavGrouping): string {
  return STRATEGY_NAV_GROUPINGS.find((item) => item.key === grouping)?.label ?? "当前"
}

function blankStrategy(value: string | null | undefined): string {
  const text = (value ?? "").trim()
  return text && text !== "-" ? text : ""
}

function officialL1(value: string | null | undefined): string {
  const l1 = blankStrategy(value)
  if (!l1) return ""
  return TEAM_L1_ALIASES[l1] ?? l1
}

type RawGroup = { key: string; rawName: string; qualify: string[]; members: Set<string> }

function unclassifiedGroup(): RawGroup {
  return {
    key: STRATEGY_NAV_UNCLASSIFIED_KEY,
    rawName: STRATEGY_NAV_UNCLASSIFIED,
    qualify: [STRATEGY_NAV_UNCLASSIFIED],
    members: new Set(),
  }
}

function addMember(groups: Map<string, RawGroup>, seed: Omit<RawGroup, "members">, beian: string): void {
  const current = groups.get(seed.key)
  if (current) {
    current.members.add(beian)
    return
  }
  groups.set(seed.key, { ...seed, members: new Set([beian]) })
}

function placementsForFund(fund: StrategyNavFundLabels, level: "l1" | "l2" | "l3"): Array<Omit<RawGroup, "members">> {
  const l1 = officialL1(fund.l1)
  if (level === "l1") {
    if (!l1) return [unclassifiedGroup()]
    return [{ key: `l1:${l1}`, rawName: l1, qualify: [l1] }]
  }
  if (level === "l2") {
    const l2 = blankStrategy(fund.l2)
    if (!l2) return [unclassifiedGroup()]
    return [{ key: `l2:${l1}\t${l2}`, rawName: l2, qualify: l1 ? [l1, l2] : [l2] }]
  }
  const seen = new Set<string>()
  const tags: string[] = []
  for (const tag of parseStrategyLevel3(fund.l3)) {
    const name = blankStrategy(tag)
    if (!name || seen.has(name)) continue
    seen.add(name)
    tags.push(name)
  }
  if (!tags.length) return [unclassifiedGroup()]
  const l2 = blankStrategy(fund.l2)
  return tags.map((tag) => ({
    key: `l3:${l1}\t${l2}\t${tag}`,
    rawName: tag,
    qualify: [l1, l2, tag].filter(Boolean),
  }))
}

function qualifyName(qualify: string[], collisionAt: number): string {
  if (qualify.length <= 1) return qualify[0] ?? STRATEGY_NAV_UNCLASSIFIED
  return qualify.slice(Math.max(0, qualify.length - collisionAt)).join(" / ")
}

function uniqueBy<T>(items: T[], keyOf: (item: T) => string): boolean {
  const seen = new Set<string>()
  for (const item of items) {
    const key = keyOf(item)
    if (seen.has(key)) return false
    seen.add(key)
  }
  return true
}

function displayName(group: RawGroup, peers: RawGroup[]): string {
  if (group.key === STRATEGY_NAV_UNCLASSIFIED_KEY) return STRATEGY_NAV_UNCLASSIFIED
  const sameRaw = peers.filter((item) => item.rawName === group.rawName)
  if (sameRaw.length <= 1) return group.rawName
  for (let depth = 2; depth <= group.qualify.length; depth++) {
    if (uniqueBy(sameRaw, (item) => qualifyName(item.qualify, depth))) {
      return qualifyName(group.qualify, depth)
    }
  }
  return group.qualify.join(" / ") || group.rawName
}

/** Group funds by official 团队策略 labels. Missing labels go to 未分类; multi L3 tags join each tag. */
export function groupFundsByStrategyLevel(
  funds: StrategyNavFundLabels[],
  level: "l1" | "l2" | "l3",
): StrategyNavLevelGroup[] {
  const groups = new Map<string, RawGroup>()
  for (const fund of funds) {
    const beian = fund.beian.trim()
    if (!beian) continue
    for (const seed of placementsForFund(fund, level)) {
      addMember(groups, seed, beian)
    }
  }
  const raw = [...groups.values()]
  return raw.map((group) => ({
    key: group.key,
    name: displayName(group, raw),
    members: [...group.members],
  }))
}

export function sortStrategyNavLevelSeries<T extends { key: string; name: string; count: number }>(series: T[]): T[] {
  return [...series].sort((a, b) => {
    const aUnc = a.key === STRATEGY_NAV_UNCLASSIFIED_KEY
    const bUnc = b.key === STRATEGY_NAV_UNCLASSIFIED_KEY
    if (aUnc !== bUnc) return aUnc ? 1 : -1
    if (b.count !== a.count) return b.count - a.count
    return a.name.localeCompare(b.name, "zh")
  })
}
