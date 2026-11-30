"use client"

/** Parse a dashboard API response that should be JSON, with a clear error if the server returned HTML (nginx 502, etc.). */

export function apiHttpErrorMessage(status: number, fallback?: string) {
  if (status === 502 || status === 503 || status === 504) {
    return `服务器暂时不可用（${status}），请稍后重试`
  }
  return fallback || `请求失败 ${status}`
}

export async function readApiJson<T extends { ok?: boolean; error?: string }>(res: Response): Promise<T> {
  const ctype = res.headers.get("content-type") || ""
  const text = await res.text()
  const trimmed = text.trim()
  const looksJson =
    ctype.includes("application/json") || trimmed.startsWith("{") || trimmed.startsWith("[")
  if (!looksJson) {
    throw new Error(apiHttpErrorMessage(res.status))
  }
  let json: T
  try {
    json = JSON.parse(text) as T
  } catch {
    throw new Error(apiHttpErrorMessage(res.status))
  }
  if (!res.ok || json.ok === false) {
    throw new Error(json.error || apiHttpErrorMessage(res.status))
  }
  return json
}

export async function fetchApiJson<T extends { ok?: boolean; error?: string }>(
  url: string,
  attempts = 3,
): Promise<T> {
  let last: Error | null = null
  for (let i = 0; i < attempts; i++) {
    if (i > 0) {
      await new Promise((resolve) => setTimeout(resolve, 800 * i))
    }
    try {
      const res = await fetch(url, { cache: "no-store" })
      return await readApiJson<T>(res)
    } catch (err) {
      last = err instanceof Error ? err : new Error(String(err))
    }
  }
  throw last ?? new Error("请求失败")
}
