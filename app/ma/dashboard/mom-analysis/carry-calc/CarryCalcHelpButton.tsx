"use client"

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

export type CarryCalcHelpBlock = {
  title: string
  paragraphs?: string[]
  formula?: string
  bullets?: string[]
}

export function CarryCalcHelpButton({
  heading,
  blocks,
  align = "start",
  contentClassName,
}: {
  heading: string
  blocks: CarryCalcHelpBlock[]
  align?: "start" | "center" | "end"
  contentClassName?: string
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-muted-foreground/40 text-[10px] font-semibold leading-none text-muted-foreground transition-colors hover:border-foreground hover:text-foreground"
          aria-label={heading}
          title={heading}
        >
          ?
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        className={[
          "max-h-[70vh] overflow-y-auto p-3.5 text-xs leading-relaxed text-zinc-600",
          contentClassName ?? "w-[26rem]",
        ].join(" ")}
      >
        <div className="mb-2 font-semibold text-zinc-800">{heading}</div>
        <div className="space-y-3">
          {blocks.map((block) => (
            <section key={block.title} className="space-y-1.5">
              <h4 className="font-semibold text-zinc-800">{block.title}</h4>
              {block.paragraphs?.map((p) => (
                <p key={p}>{p}</p>
              ))}
              {block.formula ? (
                <p className="whitespace-pre-wrap rounded bg-zinc-50 px-2.5 py-2 font-mono text-[11px] tabular-nums text-zinc-700">
                  {block.formula}
                </p>
              ) : null}
              {block.bullets?.length ? (
                <ul className="list-disc space-y-1 pl-4">
                  {block.bullets.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
