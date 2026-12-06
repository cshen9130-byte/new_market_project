/**
 * 今年以来 is the change from the last NAV on or before 31 Dec of the previous
 * calendar year to the period-end NAV. It is not 近一年.
 */

export const YTD_BASE_SLACK_DAYS = 45

/** A one-step jump past this is a share-class or 单位/复权 splice, not a real return. */
const MAX_CONTINUOUS_NAV_STEP = 1.35

export type YtdNavPoint = { nav_date: string; value: number }

export function ytdAnchorDate(asOf: string): string {
  const year = Number(asOf.slice(0, 4))
  if (!Number.isFinite(year) || year < 1900) return asOf.slice(0, 10)
  return `${String(year - 1).padStart(4, "0")}-12-31`
}

function calendarDaysBetween(laterDate: string, earlierDate: string): number {
  const later = Date.parse(`${laterDate.slice(0, 10)}T00:00:00Z`)
  const earlier = Date.parse(`${earlierDate.slice(0, 10)}T00:00:00Z`)
  return Math.round((later - earlier) / 86_400_000)
}

/**
 * Last point on or before the prior year-end, within YTD_BASE_SLACK_DAYS.
 * No point before that year-end, or a hole that long, leaves the cell empty.
 * A share-class splice between the base and the end also leaves it empty,
 * unless `continuous` is false (derived series such as excess NAV).
 */
export function ytdReturnFromValues(
  points: YtdNavPoint[],
  asOf: string,
  opts?: { continuous?: boolean },
): number | null {
  const history = points
    .filter((point) => point.nav_date <= asOf && Number.isFinite(point.value) && point.value > 0)
    .sort((a, b) => a.nav_date.localeCompare(b.nav_date))
  if (history.length < 2) return null
  const end = history[history.length - 1]!
  const anchor = ytdAnchorDate(end.nav_date)
  if (end.nav_date <= anchor) return null
  let base: YtdNavPoint | null = null
  for (const point of history) {
    if (point.nav_date <= anchor) base = point
    else break
  }
  if (!base) return null
  if (calendarDaysBetween(anchor, base.nav_date) > YTD_BASE_SLACK_DAYS) return null
  if (opts?.continuous !== false) {
    let prev = base.value
    for (const point of history) {
      if (point.nav_date <= base.nav_date) continue
      const ratio = point.value / prev
      if (!(ratio > 0) || ratio > MAX_CONTINUOUS_NAV_STEP || ratio < 1 / MAX_CONTINUOUS_NAV_STEP) return null
      prev = point.value
    }
  }
  const ret = end.value / base.value - 1
  return Number.isFinite(ret) ? ret : null
}

/** Same year-end window on an already aligned series, such as excess NAV. */
export function ytdReturnOnSeries(
  dates: string[],
  values: number[],
  asOf: string,
  opts?: { continuous?: boolean },
): number | null {
  const points: YtdNavPoint[] = []
  for (let i = 0; i < dates.length; i++) {
    const date = dates[i]
    const value = values[i]
    if (!date || value == null || !Number.isFinite(value) || value <= 0) continue
    points.push({ nav_date: date, value })
  }
  return ytdReturnFromValues(points, asOf, opts)
}
