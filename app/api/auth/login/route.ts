import { NextResponse } from "next/server"
import { requestIsHttps, sessionCookieHeader, signSession } from "@/lib/server/mcp-oauth"
import { clientIpFromRequest } from "@/lib/server/deploy-readiness"
import { recordLoginAttempt } from "@/lib/server/login-history"
import { canAccessTradingDesk } from "@/lib/permissions"
import { verifyLogin } from "@/lib/server/users"

async function safeRecord(input: Parameters<typeof recordLoginAttempt>[0]) {
  try {
    await recordLoginAttempt(input)
  } catch {
    // Login must still succeed if audit write fails.
  }
}

export async function POST(req: Request) {
  const ip = clientIpFromRequest(req)
  const userAgent = req.headers.get("user-agent")
  try {
    const body = await req.json()
    const { identifier, password, client } = body || {}
    const forTradingDesk = client === "trading-desk"
    if (!identifier || !password) {
      await safeRecord({
        success: false,
        identifier: String(identifier || ""),
        ip,
        userAgent,
        failReason: "incomplete",
      })
      return NextResponse.json({ error: "参数不完整" }, { status: 400 })
    }
    const user = await verifyLogin(identifier, password)
    if (!user) {
      await safeRecord({
        success: false,
        identifier: String(identifier),
        ip,
        userAgent,
        failReason: "invalid_credentials",
      })
      return NextResponse.json({ error: "账号或密码错误" }, { status: 401 })
    }
    if (forTradingDesk && !canAccessTradingDesk(user)) {
      await safeRecord({
        success: false,
        identifier: String(identifier),
        ip,
        userAgent,
        failReason: "no_trading_access",
        user: { id: user.id, name: user.name, email: user.email },
      })
      return NextResponse.json({ error: "该账户没有交易权限" }, { status: 403 })
    }
    await safeRecord({
      success: true,
      identifier: String(identifier),
      ip,
      userAgent,
      user: { id: user.id, name: user.name, email: user.email },
    })
    const res = NextResponse.json({ ok: true, user })
    res.headers.append("Set-Cookie", sessionCookieHeader(signSession(user.id), requestIsHttps(req)))
    return res
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "服务器错误" }, { status: 500 })
  }
}
