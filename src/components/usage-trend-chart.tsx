"use client"

import { useState } from "react"
import { buildTrendBars, listTrendSeries, type TrendBar, type TrendMode } from "@/lib/ai-usage/usage-trend"
import { formatTokens, formatUsd } from "@/lib/usage-format"
import type { AiUsageTrend } from "@/types/ai-usage"

/** カードの地（--card）の上で、隣り合う色を見分けられることを確かめた順 */
const SERIES_COLORS = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"]

const MODES: { id: TrendMode; label: string }[] = [
    { id: "daily", label: "日次" },
    { id: "weekly", label: "週次" },
]

const NOTE_CLASS = "text-[10px] sm:text-xs text-muted-foreground"

/** "2026-03-09" → "3/9" */
function shortDate(date: string): string {
    const [, month, day] = date.split("-")
    return `${Number(month)}/${Number(day)}`
}

function barName(bar: TrendBar, mode: TrendMode): string {
    return mode === "daily" ? shortDate(bar.start) : `${shortDate(bar.start)}の週`
}

interface Props {
    /** undefined = 連携先が未対応、null = 形が想定と違う */
    trend: AiUsageTrend | null | undefined
    /** 積み上げる値 */
    metric: "inputTokens" | "costUsd"
    now: number
}

export function UsageTrendChart({ trend, metric, now }: Props) {
    const [mode, setMode] = useState<TrendMode>("daily")
    // 選んだ棒は日付で持つ。取り直して日が変わっても別の棒を指さない
    const [selected, setSelected] = useState<string | null>(null)

    if (!trend) {
        return (
            <p className={`border-t border-border pt-2.5 ${NOTE_CLASS}`}>
                {trend === null
                    ? "推移を読めません（IssueDeckの応答の形式が想定と異なります）"
                    : "推移のグラフはIssueDeckの対応後に表示します"}
            </p>
        )
    }

    const series = listTrendSeries(trend)
    const bars = buildTrendBars(trend, mode, metric, now)
    const max = Math.max(...bars.map((bar) => bar.total))
    const current = bars.find((bar) => bar.start === selected) ?? bars[bars.length - 1]
    const format = metric === "costUsd" ? formatUsd : formatTokens
    const unit = metric === "costUsd" ? "概算金額" : "入力トークン"

    return (
        <div className="flex flex-col gap-2 border-t border-border pt-2.5">
            <div className="flex items-center justify-between gap-2">
                <span className={NOTE_CLASS}>{unit}</span>
                <div className="flex rounded-lg border border-border p-0.5">
                    {MODES.map((item) => (
                        <button
                            key={item.id}
                            type="button"
                            aria-pressed={mode === item.id}
                            onClick={() => {
                                setMode(item.id)
                                setSelected(null)
                            }}
                            className={`rounded-md px-3 py-0.5 text-[11px] sm:text-xs font-semibold ${
                                mode === item.id ? "bg-primary text-primary-foreground" : "text-muted-foreground"
                            }`}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>
            </div>

            {series.length > 0 && (
                <ul className={`flex flex-wrap gap-x-3 gap-y-1 ${NOTE_CLASS}`}>
                    {series.map((item) => (
                        <li key={item.key} className="flex items-center gap-1.5">
                            <span
                                aria-hidden
                                className="size-2 rounded-[3px]"
                                style={{ background: SERIES_COLORS[item.slot] }}
                            />
                            {item.label}
                        </li>
                    ))}
                </ul>
            )}

            <div className="flex gap-1.5">
                <div className="flex h-28 min-w-10 flex-col justify-between text-right font-mono text-[10px] text-muted-foreground">
                    <span>{max > 0 ? format(max) : ""}</span>
                    <span>0</span>
                </div>
                <div className="flex h-28 flex-1 items-stretch gap-1 border-b border-border">
                    {bars.map((bar) => (
                        <button
                            key={bar.start}
                            type="button"
                            aria-label={`${barName(bar, mode)} ${bar.coverage === "none" ? "記録なし" : format(bar.total)}`}
                            aria-pressed={bar === current}
                            onClick={() => setSelected(bar.start)}
                            className={`flex min-w-0 flex-1 flex-col-reverse items-center gap-0.5 rounded-t outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px] ${
                                bar === current ? "bg-white/10" : ""
                            }`}
                        >
                            {bar.coverage === "none" ? (
                                <span aria-hidden className="text-[10px] text-muted-foreground/60">
                                    –
                                </span>
                            ) : (
                                bar.values.map(
                                    (value, index) =>
                                        value > 0 && (
                                            <span
                                                key={series[index].key}
                                                className="w-full max-w-6 min-h-px last:rounded-t"
                                                style={{
                                                    height: `${(value / max) * 92}%`,
                                                    background: SERIES_COLORS[series[index].slot],
                                                }}
                                            />
                                        )
                                )
                            )}
                        </button>
                    ))}
                </div>
            </div>
            <div className="flex justify-between pl-11 font-mono text-[10px] text-muted-foreground">
                <span>{shortDate(bars[0].start)}</span>
                <span>{shortDate(bars[bars.length - 1].start)}</span>
            </div>

            <div className="space-y-1 rounded-lg bg-background px-2.5 py-2 text-[11px] sm:text-xs" aria-live="polite">
                <div className="flex items-baseline justify-between gap-2 font-bold">
                    <span>
                        {barName(current, mode)}
                        {current.coverage === "partial" && (
                            <span className="ml-1 font-normal text-amber-400">
                                {current.lacking.length > 0 ? "一部の記録なし" : "途中から"}
                            </span>
                        )}
                    </span>
                    <span className="font-mono">{current.coverage === "none" ? "記録なし" : format(current.total)}</span>
                </div>
                {series.map(
                    (item, index) =>
                        current.values[index] > 0 && (
                            <div key={item.key} className="flex items-baseline justify-between gap-2 text-muted-foreground">
                                <span className="min-w-0 truncate">{item.label}</span>
                                <span className="shrink-0 font-mono">{format(current.values[index])}</span>
                            </div>
                        )
                )}
                {current.lacking.length > 0 && (
                    <p className="text-amber-400">記録がそろっていない: {current.lacking.join("、")}</p>
                )}
                {current.unpricedCalls > 0 && (
                    <p className="text-amber-400">単価不明の {current.unpricedCalls} 件は含みません</p>
                )}
            </div>
        </div>
    )
}
