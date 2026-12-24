import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

/** 短い値を区切り記号ではなく余白で並べる（#880）。空の値は出さない */
export function MetaList({ items, className }: { items: ReactNode[]; className?: string }) {
    const shown = items.filter((item) => item !== null && item !== undefined && item !== false && item !== "")

    return (
        <span className={cn("flex flex-wrap gap-x-3", className)}>
            {shown.map((item, index) => (
                <span key={index} className="min-w-0 [overflow-wrap:anywhere]">
                    {item}
                </span>
            ))}
        </span>
    )
}
