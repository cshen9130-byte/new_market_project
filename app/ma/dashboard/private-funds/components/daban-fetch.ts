/** Show a cached chart at once, then replace it if the server is still refreshing. */
export async function fetchDabanJson<T>(
  url: string,
  signal: AbortSignal | undefined,
  onData: (data: T) => void,
): Promise<void> {
  let delivered = false
  const once = async (followStale: boolean): Promise<void> => {
    const res = await fetch(url, { signal, cache: "no-store" })
    const json = (await res.json()) as T & { error?: string }
    if (!res.ok) throw new Error(typeof json?.error === "string" ? json.error : "加载失败")
    delivered = true
    onData(json)
    if (followStale && res.headers.get("x-daban-stale") === "1") await once(false)
  }
  try {
    await once(true)
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return
    if (!delivered) throw err
  }
}
