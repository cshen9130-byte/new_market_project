import { accountNoMatchesUserId } from "@/lib/server/account-risk-books"

export type CfmmcAccountStatus = "active" | "paused" | "stopped"

/** 暂停 and 停止 both skip the daily login. 停止 also hides history on the pages. */
export function cfmmcStatusSkipsFetch(status: CfmmcAccountStatus): boolean {
  return status === "paused" || status === "stopped"
}

/** True when `accountNo` is the 资金账号 or 监控中心 user id of a stopped account. */
export function cfmmcAccountMatchesStopped(accountNo: string, userIds: readonly string[]): boolean {
  const account = accountNo.trim()
  if (!account || userIds.length === 0) return false
  return userIds.some((userId) => accountNoMatchesUserId(account, userId))
}

/** Monitor-center login failed because the saved password was rejected or the account is locked from retries. */
export function isCfmmcWrongPasswordError(message: string | null | undefined): boolean {
  if (!message) return false
  if (message.includes("验证码")) return false
  const text = message.toLowerCase()
  if (text.includes("wrong password") || text.includes("invalid password")) return true
  if (message.includes("密码错误") || message.includes("密码不正确")) return true
  if (message.includes("次数过多") || message.includes("错误尝试超过")) return true
  if (message.includes("分钟后再试") && (message.includes("密码") || text.includes("password"))) return true
  if (text.includes("try again after") && text.includes("password")) return true
  return false
}

export function resolveCfmmcAccountStatus(
  rawStatus: string | null | undefined,
  lastError: string | null | undefined,
): CfmmcAccountStatus {
  if (rawStatus === "stopped") return "stopped"
  if (rawStatus === "paused") return "paused"
  if (rawStatus === "active") return "active"
  return isCfmmcWrongPasswordError(lastError) ? "paused" : "active"
}
