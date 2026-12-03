/**
 *   npx tsx --test lib/ma/strategy-nav-optimal.test.ts
 */
import assert from "node:assert/strict"
import test from "node:test"
import { maxSharpeLongOnlyFromMoments, optimalStrategyAllocation } from "./strategy-nav-optimal"

test("tangency portfolio on two uncorrelated assets is 80/20", () => {
  const weights = maxSharpeLongOnlyFromMoments(
    [0.001, 0.001],
    [
      [0.0001, 0],
      [0, 0.0004],
    ],
  )
  assert.ok(Math.abs(weights[0] - 0.8) < 1e-4)
  assert.ok(Math.abs(weights[1] - 0.2) < 1e-4)
})

test("an asset the tangency portfolio would short is dropped", () => {
  const weights = maxSharpeLongOnlyFromMoments(
    [0.002, -0.001],
    [
      [0.0001, 0],
      [0, 0.0001],
    ],
  )
  assert.ok(Math.abs(weights[0] - 1) < 1e-6)
  assert.ok(Math.abs(weights[1]) < 1e-6)
})

test("re-solves after dropping the short leg of a three-asset mix", () => {
  const weights = maxSharpeLongOnlyFromMoments(
    [0.001, 0.001, -0.002],
    [
      [0.0001, 0, 0],
      [0, 0.0001, 0],
      [0, 0, 0.0001],
    ],
  )
  assert.ok(Math.abs(weights[0] - 0.5) < 1e-4)
  assert.ok(Math.abs(weights[1] - 0.5) < 1e-4)
  assert.ok(Math.abs(weights[2]) < 1e-6)
})

test("when every mean is negative, the better single sharpe gets the weight", () => {
  const weights = maxSharpeLongOnlyFromMoments(
    [-0.004, -0.001],
    [
      [0.0001, 0],
      [0, 0.0001],
    ],
  )
  assert.ok(weights[1] > 0.99)
  assert.ok(weights[0] < 0.01)
})

test("today's return does not change the weights earned today", () => {
  const days = 16
  const retA = Array(days).fill(0)
  const retB = Array(days).fill(0)
  for (let i = 0; i < days; i++) {
    const up = i % 2 === 0
    retA[i] = up ? 0.01 : -0.005
    retB[i] = up ? -0.005 : 0.01
  }
  retA[12] = 0.08
  retB[12] = -0.02
  const result = optimalStrategyAllocation([navFrom(retA), navFrom(retB)], { lookback: 13, minObs: 8 })
  const earned = result.weights[13]
  assert.ok(earned)
  assert.ok(Math.abs(earned[0] - 0.5) < 0.02, `weight A ${earned[0]}`)
  assert.ok(Math.abs(earned[1] - 0.5) < 0.02, `weight B ${earned[1]}`)
  assert.ok(Math.abs((result.values[13] ?? 0) - 103) < 0.05)
  assert.equal(result.weights[12], null)
})

test("a strategy with no prints is left at weight 0", () => {
  const nav = navFrom(Array(20).fill(0.01))
  const missing = Array(nav.length).fill(null)
  const result = optimalStrategyAllocation([nav, missing], { lookback: 8, minObs: 5 })
  const row = result.weights[10]
  assert.ok(row)
  assert.ok(Math.abs(row[0] - 1) < 1e-9)
  assert.ok(Math.abs(row[1]) < 1e-9)
  const grown = result.values[10]
  assert.ok(grown != null && grown > 100)
})

test("weights stay on the simplex across a longer sample", () => {
  const series = [1, 2, 3, 4, 5, 6, 7].map((seed) => navFrom(noisyReturns(seed, 180)))
  const result = optimalStrategyAllocation(series, { lookback: 40, minObs: 20 })
  let seen = 0
  for (const row of result.weights) {
    if (!row) continue
    seen += 1
    const sum = row.reduce((total, value) => total + value, 0)
    assert.ok(Math.abs(sum - 1) < 1e-6)
    assert.ok(row.every((value) => value >= -1e-8))
  }
  assert.ok(seen > 100)
})

function navFrom(returns: number[]): number[] {
  const nav = [100]
  for (const ret of returns) nav.push(nav[nav.length - 1] * (1 + ret))
  return nav
}

function noisyReturns(seed: number, n: number): number[] {
  const out: number[] = []
  let x = seed * 997
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) % 2147483648
    out.push(((x / 2147483648) - 0.45) * 0.02)
  }
  return out
}
