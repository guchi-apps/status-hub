"use client"

import { useId, useState, type ReactNode } from "react"
import { ChevronDown } from "lucide-react"

/** カード内の折りたたみ。初期状態は閉じている */
export function Disclosure({ label, children }: { label: string; children: ReactNode }) {
    const [open, setOpen] = useState(false)
    const id = useId()

    return (
        <>
            <button
                type="button"
                className="flex w-full items-center justify-between gap-2 rounded-sm border-t border-border pt-2.5 text-left outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]"
                onClick={() => setOpen((current) => !current)}
                aria-expanded={open}
                aria-controls={id}
            >
                <span className="text-[11px] sm:text-xs font-bold">{label}</span>
                <span className="flex shrink-0 items-center gap-1 text-[11px] sm:text-xs text-muted-foreground">
                    {open ? "閉じる" : "表示"}
                    <ChevronDown aria-hidden className={`size-3.5 ${open ? "rotate-180" : ""}`} />
                </span>
            </button>
            <div id={id} hidden={!open} className="flex flex-col gap-3">
                {children}
            </div>
        </>
    )
}
