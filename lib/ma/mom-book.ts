/** MOM risk-report books. One settlement-account prefix per product. */

export const MOM_BOOKS = [
  { id: "rx", name: "荣熙恒盈2号", accountPrefix: "rx" },
  { id: "rc", name: "如川套利", accountPrefix: "rc" },
] as const

export type MomBookId = (typeof MOM_BOOKS)[number]["id"]

export const DEFAULT_MOM_BOOK: MomBookId = "rx"

const BOOK_IDS = new Set<string>(MOM_BOOKS.map((book) => book.id))

/** `null` = no book filter. `false` = the param is present but not a known book. */
export function parseMomBookId(raw: string | null | undefined): MomBookId | null | false {
  const value = (raw ?? "").trim().toLowerCase()
  if (!value || value === "all" || value === "*") return null
  if (BOOK_IDS.has(value)) return value as MomBookId
  return false
}

export function momBookName(id: MomBookId): string {
  return MOM_BOOKS.find((book) => book.id === id)?.name ?? id
}

/**
 * 荣熙恒盈2号 keeps the mother-fund subscription NAV.
 * 如川套利 is the sum of its own settlement accounts (no 荣熙恒盈 subscriptions).
 * Absent book is the historical unfiltered API, which is the same mother-fund series.
 */
export function momBookUsesMotherFundNav(book: MomBookId | null): boolean {
  return book == null || book === "rx"
}
