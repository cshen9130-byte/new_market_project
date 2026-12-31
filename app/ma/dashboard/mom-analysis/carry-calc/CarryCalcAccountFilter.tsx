"use client"

import { DEFAULT_MOM_BOOK, MOM_BOOKS, type MomBookId } from "@/lib/ma/mom-book"

export function CarryCalcAccountFilter({
  book,
  onChange,
}: {
  book: MomBookId
  onChange: (book: MomBookId) => void
}) {
  return (
    <div className="inline-flex items-center rounded-lg bg-muted p-[3px]" role="tablist" aria-label="账户筛选">
      {MOM_BOOKS.map((item) => {
        const active = item.id === book
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={[
              "inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium transition-colors",
              active
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            ].join(" ")}
            onClick={() => onChange(item.id)}
          >
            {item.accountPrefix}账户
          </button>
        )
      })}
    </div>
  )
}

export function accountMatchesBook(account: string, book: MomBookId): boolean {
  return account.trim().toLowerCase().startsWith(book)
}

export function readCarryCalcBook(): MomBookId {
  if (typeof window === "undefined") return DEFAULT_MOM_BOOK
  return new URLSearchParams(window.location.search).get("book") === "rc" ? "rc" : DEFAULT_MOM_BOOK
}

export function writeCarryCalcBook(book: MomBookId) {
  const url = new URL(window.location.href)
  if (book === DEFAULT_MOM_BOOK) url.searchParams.delete("book")
  else url.searchParams.set("book", book)
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
}
