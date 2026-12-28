/**
 *   npx tsx --test lib/server/dashscope-vision-model.test.ts
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  DEFAULT_DASHSCOPE_VISION_MODEL,
  resolveDashScopeVisionModel,
} from "./dashscope-vision-model"

describe("resolveDashScopeVisionModel", () => {
  it("defaults to the current vision model", () => {
    assert.equal(resolveDashScopeVisionModel(""), DEFAULT_DASHSCOPE_VISION_MODEL)
    assert.equal(resolveDashScopeVisionModel(undefined), DEFAULT_DASHSCOPE_VISION_MODEL)
  })

  it("replaces retired Qwen-VL ids still stored in env", () => {
    assert.equal(resolveDashScopeVisionModel("qwen-vl-plus"), DEFAULT_DASHSCOPE_VISION_MODEL)
    assert.equal(resolveDashScopeVisionModel("qwen-vl-max"), DEFAULT_DASHSCOPE_VISION_MODEL)
    assert.equal(resolveDashScopeVisionModel("qwen-vl-plus-latest"), DEFAULT_DASHSCOPE_VISION_MODEL)
    assert.equal(resolveDashScopeVisionModel("qwen-vl-max-2025-08-13"), DEFAULT_DASHSCOPE_VISION_MODEL)
  })

  it("keeps an explicitly configured current model", () => {
    assert.equal(resolveDashScopeVisionModel("qwen3.8-flash"), "qwen3.8-flash")
    assert.equal(resolveDashScopeVisionModel("qwen3-vl-plus"), "qwen3-vl-plus")
  })
})
