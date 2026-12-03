/**
 * Daily long-only max-Sharpe mix of strategy NAV lines.
 * The weights used on day t are estimated from the previous `lookback` trading days only,
 * then applied to day t's return.
 */

export const OPTIMAL_LOOKBACK_DAYS = 60
export const OPTIMAL_MIN_OBS = 20

export type OptimalAllocation = {
  /** Cumulative index. Null until the lookback window is usable, and on days with no portfolio. */
  values: Array<number | null>
  /** Same order as the input series. Null when that day has no portfolio. */
  weights: Array<number[] | null>
}

export type OptimalAllocationOptions = {
  lookback?: number
  minObs?: number
}

export function maxSharpeLongOnlyFromMoments(mu: number[], cov: number[][]): number[] {
  const n = mu.length
  if (n === 0) return []
  if (n === 1) return [1]

  const scale = cov.reduce((sum, row, i) => sum + Math.abs(row[i] ?? 0), 0) / n
  const ridge = (scale > 0 ? scale : 1) * 1e-6
  let active = mu.map((_, i) => i)

  while (active.length > 0) {
    if (active.length === 1) {
      const out = Array(n).fill(0)
      out[active[0]] = 1
      return out
    }
    const mat = active.map((i) => active.map((j) => (cov[i]?.[j] ?? 0) + (i === j ? ridge : 0)))
    const solved = solveLinear(mat, active.map((i) => mu[i] ?? 0))
    if (!solved) break
    let minAt = 0
    let maxAt = 0
    let sum = 0
    for (let i = 0; i < solved.length; i++) {
      sum += solved[i]
      if (solved[i] < solved[minAt]) minAt = i
      if (solved[i] > solved[maxAt]) maxAt = i
    }
    if (solved[minAt] >= -1e-8) {
      if (sum <= 1e-12) break
      const out = Array(n).fill(0)
      let pos = 0
      for (let i = 0; i < solved.length; i++) {
        const value = Math.max(0, solved[i])
        out[active[i]] = value
        pos += value
      }
      if (pos <= 0) break
      for (let i = 0; i < n; i++) out[i] /= pos
      return out
    }
    // All-short tangency is not a long-only mix. A mixed-sign solution drops the short leg and re-solves.
    if (solved[maxAt] <= 1e-8) break
    const drop = minAt
    active = active.filter((_, i) => i !== drop)
  }

  return bestSingleAsset(mu, cov, active)
}

export function optimalStrategyAllocation(
  series: Array<Array<number | null>>,
  options: OptimalAllocationOptions = {},
): OptimalAllocation {
  const lookback = options.lookback ?? OPTIMAL_LOOKBACK_DAYS
  const minObs = options.minObs ?? OPTIMAL_MIN_OBS
  const n = series.length
  const len = series.reduce((max, row) => Math.max(max, row.length), 0)
  const rets = series.map((row) => dailyReturns(row, len))
  const values: Array<number | null> = []
  const weights: Array<number[] | null> = []
  let nav = 100

  for (let t = 0; t < len; t++) {
    const w = t >= lookback && t >= 1 ? weightsForDay(rets, t, lookback, minObs) : null
    if (!w) {
      values.push(null)
      weights.push(null)
      continue
    }
    let port = 0
    for (let i = 0; i < n; i++) port += w[i] * (rets[i][t] as number)
    if (!Number.isFinite(port)) {
      values.push(null)
      weights.push(null)
      continue
    }
    nav *= 1 + port
    values.push(nav)
    weights.push(w)
  }

  return { values, weights }
}

function bestSingleAsset(mu: number[], cov: number[][], active?: number[]): number[] {
  const n = mu.length
  const ids = active && active.length > 0 ? active : mu.map((_, i) => i)
  let best = -Infinity
  let bestI = ids[0] ?? 0
  for (const i of ids) {
    const vol = Math.sqrt(Math.max(cov[i]?.[i] ?? 0, 0))
    const sharpe = vol > 1e-12 ? (mu[i] ?? 0) / vol : (mu[i] ?? 0)
    if (sharpe > best) {
      best = sharpe
      bestI = i
    }
  }
  const out = Array(n).fill(0)
  if (n > 0) out[bestI] = 1
  return out
}

function dailyReturns(values: Array<number | null>, len: number): Array<number | null> {
  const out: Array<number | null> = Array(len).fill(null)
  let prev: number | null = null
  for (let i = 0; i < len; i++) {
    const value = values[i]
    if (value == null || !(value > 0) || !Number.isFinite(value)) continue
    if (prev != null) {
      const ret = value / prev - 1
      if (Number.isFinite(ret)) out[i] = ret
    }
    prev = value
  }
  return out
}

function weightsForDay(
  rets: Array<Array<number | null>>,
  t: number,
  lookback: number,
  minObs: number,
): number[] | null {
  const n = rets.length
  const start = t - lookback
  const floor = Math.min(minObs, lookback)
  const eligible: number[] = []
  const obsCount = Array(n).fill(0)
  for (let i = 0; i < n; i++) {
    const today = rets[i][t]
    if (today == null || !Number.isFinite(today)) continue
    let count = 0
    const row = rets[i]
    for (let k = start; k < t; k++) if (row[k] != null) count++
    obsCount[i] = count
    if (count >= floor) eligible.push(i)
  }
  if (!eligible.length) return null

  let used = eligible
  let days = alignedDays(rets, used, start, t)
  while (used.length > 1 && days.length < Math.max(minObs, used.length + 2)) {
    let drop = 0
    let worstMiss = -1
    for (let u = 0; u < used.length; u++) {
      const miss = lookback - obsCount[used[u]]
      if (miss > worstMiss) {
        worstMiss = miss
        drop = u
      }
    }
    if (worstMiss <= 0) drop = worstSharpeIndex(rets, used, start, t)
    used = used.filter((_, u) => u !== drop)
    days = alignedDays(rets, used, start, t)
  }

  if (used.length === 1 && obsCount[used[0]] >= floor) {
    const w = Array(n).fill(0)
    w[used[0]] = 1
    return w
  }
  if (days.length < minObs || days.length < used.length + 2) return null

  const matrix = used.map((i) => days.map((k) => rets[i][k] as number))
  const solved = maxSharpeFromReturns(matrix)
  if (solved.length !== used.length || solved.some((value) => !Number.isFinite(value))) return null
  const w = Array(n).fill(0)
  used.forEach((asset, j) => {
    w[asset] = solved[j]
  })
  return w
}

function alignedDays(rets: Array<Array<number | null>>, used: number[], start: number, end: number): number[] {
  const days: number[] = []
  for (let k = start; k < end; k++) {
    let ok = true
    for (const i of used) {
      if (rets[i][k] == null) {
        ok = false
        break
      }
    }
    if (ok) days.push(k)
  }
  return days
}

function worstSharpeIndex(rets: Array<Array<number | null>>, used: number[], start: number, end: number): number {
  let drop = 0
  let worst = Infinity
  for (let u = 0; u < used.length; u++) {
    const sharpe = sharpeOf(rets[used[u]], start, end)
    if (sharpe < worst) {
      worst = sharpe
      drop = u
    }
  }
  return drop
}

function sharpeOf(row: Array<number | null>, start: number, end: number): number {
  let sum = 0
  let count = 0
  for (let k = start; k < end; k++) {
    const value = row[k]
    if (value == null || !Number.isFinite(value)) continue
    sum += value
    count++
  }
  if (count < 2) return -Infinity
  const mean = sum / count
  let varSum = 0
  for (let k = start; k < end; k++) {
    const value = row[k]
    if (value == null || !Number.isFinite(value)) continue
    const diff = value - mean
    varSum += diff * diff
  }
  const vol = Math.sqrt(varSum / (count - 1))
  if (vol <= 1e-12) return mean
  return mean / vol
}

function maxSharpeFromReturns(matrix: number[][]): number[] {
  const n = matrix.length
  const t = matrix[0]?.length ?? 0
  if (n === 0 || t < 2) return []
  const mu = matrix.map((row) => row.reduce((sum, value) => sum + value, 0) / t)
  const cov: number[][] = Array.from({ length: n }, () => Array(n).fill(0))
  const denom = t - 1
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      let c = 0
      const left = matrix[i]
      const right = matrix[j]
      const mi = mu[i]
      const mj = mu[j]
      for (let k = 0; k < t; k++) c += (left[k] - mi) * (right[k] - mj)
      c /= denom
      cov[i][j] = c
      cov[j][i] = c
    }
  }
  return maxSharpeLongOnlyFromMoments(mu, cov)
}

function solveLinear(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length
  const a = matrix.map((row, i) => [...row, rhs[i]])
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row
    }
    if (Math.abs(a[pivot][col]) < 1e-14) return null
    if (pivot !== col) {
      const swap = a[col]
      a[col] = a[pivot]
      a[pivot] = swap
    }
    const div = a[col][col]
    for (let c = col; c <= n; c++) a[col][c] /= div
    for (let row = 0; row < n; row++) {
      if (row === col) continue
      const factor = a[row][col]
      if (factor === 0) continue
      for (let c = col; c <= n; c++) a[row][c] -= factor * a[col][c]
    }
  }
  return a.map((row) => row[n])
}
