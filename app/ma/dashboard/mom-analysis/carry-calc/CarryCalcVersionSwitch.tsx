"use client"

import Link from "next/link"
import { DEFAULT_MOM_BOOK, type MomBookId } from "@/lib/ma/mom-book"

const OLD_HREF = "/ma/dashboard/mom-analysis/carry-calc"
const NEW_HREF = "/ma/dashboard/mom-analysis/carry-calc/v2"

function hrefWithBook(base: string, book: MomBookId) {
  return book === DEFAULT_MOM_BOOK ? base : `${base}?book=${book}`
}

export function CarryCalcVersionSwitch({ version, book = DEFAULT_MOM_BOOK }: { version: "old" | "new"; book?: MomBookId }) {
  const itemClass = (active: boolean) =>
    [
      "inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium transition-colors",
      active
        ? "bg-background text-foreground shadow-sm"
        : "text-muted-foreground hover:text-foreground",
    ].join(" ")

  return (
    <div className="inline-flex items-center rounded-lg bg-muted p-[3px]" role="tablist" aria-label="业绩报酬测算版本">
      <Link href={hrefWithBook(OLD_HREF, book)} className={itemClass(version === "old")} role="tab" aria-selected={version === "old"}>
        旧版
      </Link>
      <Link href={hrefWithBook(NEW_HREF, book)} className={itemClass(version === "new")} role="tab" aria-selected={version === "new"}>
        新版
      </Link>
    </div>
  )
}
