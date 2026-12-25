/**
 * PM abbreviation for 单账户总览, keyed by 资金账号.
 * Source: 单账户对应pm缩写.docx (fund, broker, account, PM).
 * 大风木盛水长 807635 大谢, 衡颐鼎燧1号 85121150 Eric,
 * 金舆基石一号 807690 王JN, 瑞达期货 2120626 李WJ were filled in later.
 * 金舆基石一号 国信期货 668800280736 胡GX was filled in later.
 * Accounts absent from this map stay blank.
 */
const PM_BY_ACCOUNT: Record<string, string> = {
  "8010101763": "黄CF",
  "807635": "大谢",
  "807636": "胡GX",
  "807690": "王JN",
  "668800280736": "胡GX",
  "8001005006": "华X",
  "80018985": "刘MC",
  "807660": "黄CF",
  "807686": "黄CF",
  "85121150": "Eric",
  "90357999": "庄JY",
  "2120626": "李WJ",
  "10800677": "JC",
}

function accountKey(accountNo: string): string {
  return String(accountNo ?? "").replace(/\D/g, "").replace(/^0+/, "")
}

export function pmForAccount(accountNo: string): string {
  const key = accountKey(accountNo)
  return key ? (PM_BY_ACCOUNT[key] ?? "") : ""
}
