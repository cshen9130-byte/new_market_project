import type { PagePermissions, User } from "@/lib/auth"
import {
  normalizeInstructionRoles,
  type InstructionRoleKey,
} from "@/lib/ma/instruction-roles"

export function isAdmin(user: User | null | undefined): boolean {
  return user?.role === "admin"
}

export function getInstructionRoles(user: User | null | undefined): InstructionRoleKey[] {
  return normalizeInstructionRoles(user?.permissions)
}

export function getInstructionRole(user: User | null | undefined): InstructionRoleKey | "" {
  return getInstructionRoles(user)[0] ?? ""
}

export function hasInstructionRole(
  user: User | null | undefined,
  role: InstructionRoleKey,
): boolean {
  return getInstructionRoles(user).includes(role)
}

export function hasMaScopedPermission(
  user: User | null | undefined,
  key: keyof PagePermissions,
): boolean {
  if (!user) return false
  if (isAdmin(user)) return true
  return user.permissions?.[key] === true
}

/** MOM数据API：交易流水、保证金使用率、历史 VaR 等。管理员默认可用。 */
export function canAccessMomDataApi(user: User | null | undefined): boolean {
  return hasMaScopedPermission(user, "momDataApi")
}

export function canAccessAiKnowledge(user: User | null | undefined): boolean {
  if (!user) return false
  if (isAdmin(user)) return true
  return user.permissions?.aiKnowledge === true
}

export function canAccessAiResearcher(user: User | null | undefined): boolean {
  if (!user) return false
  if (isAdmin(user)) return true
  return user.permissions?.aiResearcher === true
}

export function canAccessPfOperations(user: User | null | undefined): boolean {
  return hasMaScopedPermission(user, "pfOperations")
}

/** 运维「盘手管理」：关联产品与 MOM 账户 */
export function canAccessTraderManage(user: User | null | undefined): boolean {
  return hasMaScopedPermission(user, "pfTraderManage")
}

/** 产品页「账户对比」切换对比账户 */
export function canModifyCompareAccount(user: User | null | undefined): boolean {
  return hasMaScopedPermission(user, "pfCompareAccount")
}

/** 子账户量化交易系统。管理员默认可用，普通账户需勾选交易权限。 */
export function canAccessTradingDesk(user: User | null | undefined): boolean {
  return hasMaScopedPermission(user, "tradingDesk")
}

/** 可进入私募基金「投资」页签 */
export function canAccessInvestmentTab(user: User | null | undefined): boolean {
  if (!user) return false
  if (isAdmin(user)) return true
  return user.permissions?.ma === true
}

/** 投资页内：跟踪池、直投池等（投资池以外） */
export function canAccessPfInvestmentTracking(user: User | null | undefined): boolean {
  return canAccessInvestmentTab(user)
}

/** 投资页内：投资池（投资概览、在管产品、FOF底层、MOM底层、资料列表、穿透合规） */
export function canAccessPfInvestmentPool(user: User | null | undefined): boolean {
  if (!user) return false
  if (isAdmin(user)) return true
  return user.permissions?.pfInvestmentPool === true
}

const INVESTMENT_POOL_GROUP_LABELS = new Set(["投资池", "合规"])

export function filterInvestmentSidebarGroups<T extends { label: string }>(
  user: User | null | undefined,
  groups: T[],
): T[] {
  const showPool = canAccessPfInvestmentPool(user)
  const showTrackingDirect = canAccessPfInvestmentTracking(user)
  return groups.filter((group) => {
    if (INVESTMENT_POOL_GROUP_LABELS.has(group.label)) return showPool
    return showTrackingDirect
  })
}

export function isAllowedInvestmentSideItem(
  user: User | null | undefined,
  sideKey: string,
): boolean {
  const poolKeys = new Set(["inv-overview", "inv-active", "inv-fof", "inv-mom", "inv-docs", "inv-lookthrough"])
  if (poolKeys.has(sideKey)) return canAccessPfInvestmentPool(user)
  return canAccessPfInvestmentTracking(user)
}

export function isAllowedOperationsSideItem(user: User | null | undefined): boolean {
  return canAccessPfOperations(user)
}
