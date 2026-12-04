"use client"

import { useEffect } from "react"
import { DEFAULT_MOM_BOOK, parseMomBookId, type MomBookId } from "@/lib/ma/mom-book"

export type RiskReportVariant = "mom" | "account"

let patchMode: "account" | "mom" | null = null
let originalFetch: typeof window.fetch | null = null
let activeCfmmcAccount = ""
let activeMomSubAccount = ""
let activeMomBook: MomBookId = DEFAULT_MOM_BOOK

const MOM_BOOK_SKIP = [
  "/mom-analysis/data-import",
  "/mom-analysis/account-risk-import",
  "/mom-analysis/settlement-email",
  "/mom-analysis/advisor-info",
  "/mom-analysis/warm-cache",
  "/mom-analysis/nhci-candle",
]

/** 资金账号 to append on 单账户 API calls. Empty = 全部账户. */
export function setActiveCfmmcAccount(account: string) {
  activeCfmmcAccount = account.trim()
}

export function getActiveCfmmcAccount(): string {
  return activeCfmmcAccount
}

/** MOM sub-account such as rx000. Empty = keep the 监控中心 account selection. */
export function setActiveMomSubAccount(account: string) {
  activeMomSubAccount = account.trim()
}

export function getActiveMomSubAccount(): string {
  return activeMomSubAccount
}

/** Product book on the MOM risk report. `rx` is 荣熙恒盈2号, `rc` is 如川套利. */
export function setActiveMomBook(book: string) {
  const parsed = parseMomBookId(book)
  activeMomBook = parsed && parsed !== false ? parsed : DEFAULT_MOM_BOOK
}

export function getActiveMomBook(): MomBookId {
  return activeMomBook
}

/** Add `book=` on MOM analysis calls so 荣熙恒盈2号 and 如川套利 do not share a cache entry. */
export function appendMomBookParam(url: string, book: MomBookId): { url: string; scoped: boolean } {
  try {
    const base = "http://local"
    const parsed = new URL(url, base)
    const path = parsed.pathname
    if (!path.includes("/ma/api/mom-analysis") || MOM_BOOK_SKIP.some((part) => path.includes(part))) {
      return { url, scoped: false }
    }
    parsed.searchParams.set("book", book)
    return { url: relativize(parsed, url), scoped: true }
  } catch {
    return { url, scoped: false }
  }
}

/**
 * Dedicated CFMMC routes. Any other /ma/api/mom-analysis/* call (except
 * account-risk-import) is rewritten to /ma/api/account-risk/* so the account
 * UI never hits MOM handlers with ?source=account.
 */
const ACCOUNT_RISK_OVERRIDES: Record<string, string> = {
  "product-nav": "/ma/api/account-risk/product-nav",
  "category-pnl": "/ma/api/account-risk/category-pnl",
  "category-exposure": "/ma/api/account-risk/category-exposure",
  "account-daily-pnl": "/ma/api/account-risk/account-daily-pnl",
  "margin-risk": "/ma/api/account-risk/margin-risk",
  "sector-ls-pnl": "/ma/api/account-risk/sector-ls-pnl",
  "position-change": "/ma/api/account-risk/position-change",
  "position-change-detail": "/ma/api/account-risk/position-change-detail",
  "today-position-detail": "/ma/api/account-risk/today-position-detail",
  "option-positions": "/ma/api/account-risk/option-positions",
  "var-sandbox": "/ma/api/account-risk/var-sandbox",
  "var-prediction": "/ma/api/account-risk/var-prediction",
  "vol-corr-scatter": "/ma/api/account-risk/vol-corr-scatter",
  "benchmark": "/ma/api/account-risk/benchmark",
  "var-sector-timeseries": "/ma/api/account-risk/var-sector-timeseries",
  "marginal-vol-timeseries": "/ma/api/account-risk/marginal-vol-timeseries",
  "anomaly-detection": "/ma/api/account-risk/anomaly-detection",
  "liquidity-history": "/ma/api/account-risk/liquidity-history",
  "liquidity-scan": "/ma/api/account-risk/liquidity-scan",
}

function relativize(dest: URL, original: string): string {
  if (original.startsWith("http://") || original.startsWith("https://")) return dest.toString()
  return dest.pathname + dest.search + dest.hash
}

function applyCfmmcAccount(dest: URL, cfmmcAccount: string) {
  if (!dest.pathname.includes("/ma/api/account-risk")) return
  if (dest.pathname.includes("/account-risk/accounts")) return
  dest.searchParams.delete("account")
  dest.searchParams.delete("book")
  if (cfmmcAccount.startsWith("book:")) dest.searchParams.set("book", cfmmcAccount.slice(5))
  else if (cfmmcAccount) dest.searchParams.set("account", cfmmcAccount)
}

/**
 * While the 单账户 page is mounted:
 * - a selected MOM sub-account keeps /ma/api/mom-analysis/* and adds ?account=
 * - otherwise those calls are rewritten to /ma/api/account-risk/*
 * The sub-account list itself is never rewritten and never filtered.
 */
export function rewriteRiskFetchUrl(
  url: string,
  momAccount: string,
  cfmmcAccount: string,
): { url: string; accountSource: boolean } {
  try {
    const base = "http://local"
    const parsed = new URL(url, base)
    const path = parsed.pathname

    if (path.includes("/mom-analysis/sub-accounts")) {
      return { url: relativize(parsed, url), accountSource: false }
    }

    if (momAccount && path.includes("/ma/api/mom-analysis") && !path.includes("/account-risk-import")) {
      parsed.searchParams.set("account", momAccount)
      return { url: relativize(parsed, url), accountSource: false }
    }

    let dest = parsed
    if (path.includes("/ma/api/mom-analysis") && !path.includes("/account-risk-import")) {
      const routeSegment = path.split("/ma/api/mom-analysis/")[1]?.split("?")[0]
      if (routeSegment) {
        dest = new URL(ACCOUNT_RISK_OVERRIDES[routeSegment] ?? `/ma/api/account-risk/${routeSegment}`, base)
        parsed.searchParams.forEach((v, k) => {
          if (k !== "source") dest.searchParams.set(k, v)
        })
      }
    }
    applyCfmmcAccount(dest, cfmmcAccount)
    return { url: relativize(dest, url), accountSource: true }
  } catch {
    return { url, accountSource: true }
  }
}

function withSourceHeader(init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers)
  headers.set("x-risk-source", "account")
  headers.delete("x-cfmmc-account")
  headers.delete("x-cfmmc-book")
  if (activeCfmmcAccount.startsWith("book:")) headers.set("x-cfmmc-book", activeCfmmcAccount.slice(5))
  else if (activeCfmmcAccount) headers.set("x-cfmmc-account", activeCfmmcAccount)
  return { ...init, headers }
}

function withoutAccountSource(init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers)
  headers.delete("x-risk-source")
  headers.delete("x-cfmmc-account")
  headers.delete("x-cfmmc-book")
  return { ...init, headers }
}

function rawFetchUrl(input: RequestInfo | URL): string | null {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.toString()
  if (input instanceof Request) return input.url
  return null
}

function accountPatchedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const fetchImpl = originalFetch ?? window.fetch.bind(window)
  const rawUrl = rawFetchUrl(input)
  if (rawUrl == null) return fetchImpl(input as RequestInfo, withSourceHeader(init))

  const rewritten = rewriteRiskFetchUrl(rawUrl, activeMomSubAccount, activeCfmmcAccount)
  const nextInit = rewritten.accountSource ? withSourceHeader(init) : withoutAccountSource(init)
  if (typeof input === "string" || input instanceof URL) {
    return fetchImpl(rewritten.url, nextInit)
  }
  const headers = new Headers(input.headers)
  if (rewritten.accountSource) headers.set("x-risk-source", "account")
  else headers.delete("x-risk-source")
  const reqInit = rewritten.accountSource
    ? withSourceHeader({ ...init, headers })
    : withoutAccountSource({ ...init, headers })
  return fetchImpl(new Request(rewritten.url, input), reqInit)
}

function withMomBookHeader(init: RequestInit | undefined, book: MomBookId): RequestInit {
  const headers = new Headers(init?.headers)
  headers.set("x-mom-book", book)
  return { ...init, headers }
}

function momPatchedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const fetchImpl = originalFetch ?? window.fetch.bind(window)
  const rawUrl = rawFetchUrl(input)
  if (rawUrl == null) return fetchImpl(input as RequestInfo, init)
  const rewritten = appendMomBookParam(rawUrl, activeMomBook)
  if (!rewritten.scoped) return fetchImpl(input as RequestInfo, init)
  const nextInit = withMomBookHeader(init, activeMomBook)
  if (typeof input === "string" || input instanceof URL) {
    return fetchImpl(rewritten.url, nextInit)
  }
  const headers = new Headers(input.headers)
  headers.set("x-mom-book", activeMomBook)
  return fetchImpl(new Request(rewritten.url, input), { ...init, headers })
}

function patchedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (patchMode === "mom") return momPatchedFetch(input, init)
  return accountPatchedFetch(input, init)
}

function installFetchPatch(mode: "account" | "mom") {
  if (typeof window === "undefined") return
  if (!originalFetch) originalFetch = window.fetch.bind(window)
  patchMode = mode
  window.fetch = patchedFetch as typeof window.fetch
}

function uninstallFetchPatch() {
  if (typeof window === "undefined" || !patchMode || !originalFetch) return
  window.fetch = originalFetch
  originalFetch = null
  patchMode = null
}

/**
 * While a risk report is mounted, tag its analysis fetches.
 * 单账户 rewrites them onto /ma/api/account-risk/*.
 * MOM adds `book=rx|rc` so the two products stay separate.
 */
export function useRiskSourceFetch(variant: RiskReportVariant) {
  const mode = variant === "account" ? "account" : "mom"
  if (typeof window !== "undefined") installFetchPatch(mode)
  useEffect(() => {
    installFetchPatch(mode)
    return () => uninstallFetchPatch()
  }, [mode])
}
