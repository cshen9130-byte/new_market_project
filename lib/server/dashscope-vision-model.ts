/** Current DashScope vision default. qwen-vl-plus / qwen-vl-max were retired on 2026-10-10. */
export const DEFAULT_DASHSCOPE_VISION_MODEL = "qwen3.7-plus"

const RETIRED_VISION_MODEL_PREFIXES = ["qwen-vl-plus", "qwen-vl-max"]

export function resolveDashScopeVisionModel(
  configured: string | undefined = process.env.DASHSCOPE_VISION_MODEL,
): string {
  const raw = String(configured || "").trim()
  if (!raw) return DEFAULT_DASHSCOPE_VISION_MODEL
  const lower = raw.toLowerCase()
  if (RETIRED_VISION_MODEL_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix}-`))) {
    return DEFAULT_DASHSCOPE_VISION_MODEL
  }
  return raw
}
