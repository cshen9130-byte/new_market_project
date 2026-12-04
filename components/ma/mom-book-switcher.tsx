"use client"

import { MOM_BOOKS, type MomBookId } from "@/lib/ma/mom-book"

export function MomBookSwitcher({
  value,
  onChange,
  compact = false,
}: {
  value: MomBookId
  onChange: (value: MomBookId) => void
  compact?: boolean
}) {
  const current = MOM_BOOKS.find((book) => book.id === value)
  return (
    <label className={compact ? "flex items-center gap-2 min-w-0" : "flex flex-col gap-1 min-w-0"}>
      <span className="text-[10px] text-muted-foreground shrink-0">产品</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as MomBookId)}
        className="w-full min-w-0 rounded-md border border-input bg-background px-2 py-1 text-xs font-medium truncate focus:outline-none focus:ring-1 focus:ring-ring"
        title={current ? `${current.name}，结算账户 ${current.accountPrefix} 开头` : "选择产品"}
      >
        {MOM_BOOKS.map((book) => (
          <option key={book.id} value={book.id}>
            {book.name}
          </option>
        ))}
      </select>
    </label>
  )
}
