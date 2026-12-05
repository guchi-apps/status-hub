"use client"

import { useId, useState } from "react"
import { Pencil, X } from "lucide-react"
import { useDashboardData } from "@/components/dashboard-data"
import { Button } from "@/components/ui/button"
import { UsageBar } from "@/components/usage-bar"
import { CSRF_HEADERS } from "@/lib/csrf-headers"
import { formatExpiry, formatUsd, getElapsedPercent } from "@/lib/usage-format"
import type { AiApiCredit, AiApiCreditSettings } from "@/types/ai-usage"

const LABEL = "APIクレジット"
const NOTE = "プラン付属"
const INPUT_CLASS =
    "h-8 w-full rounded-md border bg-background px-2 text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:opacity-50"

function formatTime(iso: string): string {
    return new Date(iso).toLocaleString("ja-JP", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
    })
}

function SettingsForm({ settings }: { settings?: AiApiCreditSettings }) {
    const { refreshAiUsage } = useDashboardData()
    const grantId = useId()
    const dateId = useId()
    const balanceId = useId()
    const [grant, setGrant] = useState(settings ? String(settings.grantUsd) : "")
    const [renewalDate, setRenewalDate] = useState(settings?.renewalDate ?? "")
    const [balance, setBalance] = useState("")
    const [sending, setSending] = useState(false)
    const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)

    const submit = async (event: React.FormEvent) => {
        event.preventDefault()
        if (sending) return
        setSending(true)
        setResult(null)

        try {
            const res = await fetch("/api/ai-usage/claude-api-credit", {
                method: "POST",
                headers: { "Content-Type": "application/json", ...CSRF_HEADERS },
                body: JSON.stringify({
                    grantUsd: Number(grant),
                    renewalDate,
                    balanceUsd: balance === "" ? undefined : Number(balance),
                }),
            })
            if (!res.ok) {
                const payload = (await res.json().catch(() => ({}))) as { error?: string }
                setResult({ ok: false, message: payload.error ?? `保存に失敗しました（${res.status}）` })
                return
            }

            await refreshAiUsage()
            setBalance("")
            setResult({ ok: true, message: "保存しました。" })
        } catch {
            setResult({ ok: false, message: "保存に失敗しました。通信を確認してください。" })
        } finally {
            setSending(false)
        }
    }

    const field = "min-w-28 flex-1 space-y-1"
    const labelClass = "block text-[10px] sm:text-xs text-muted-foreground"

    return (
        <form onSubmit={submit} className="space-y-2 rounded-md border p-2.5">
            <div className="flex flex-wrap items-end gap-2">
                <div className={field}>
                    <label htmlFor={grantId} className={labelClass}>
                        月の付与額（USD）
                    </label>
                    <input
                        id={grantId}
                        className={INPUT_CLASS}
                        type="number"
                        inputMode="decimal"
                        min="0.01"
                        step="0.01"
                        value={grant}
                        onChange={(event) => setGrant(event.target.value)}
                        placeholder="200"
                        required
                        disabled={sending}
                    />
                </div>
                <div className={field}>
                    <label htmlFor={dateId} className={labelClass}>
                        次の更新日
                    </label>
                    <input
                        id={dateId}
                        className={INPUT_CLASS}
                        type="date"
                        value={renewalDate}
                        onChange={(event) => setRenewalDate(event.target.value)}
                        required
                        disabled={sending}
                    />
                </div>
                <div className={field}>
                    <label htmlFor={balanceId} className={labelClass}>
                        いまの残高（任意・補正）
                    </label>
                    <input
                        id={balanceId}
                        className={INPUT_CLASS}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.01"
                        value={balance}
                        onChange={(event) => setBalance(event.target.value)}
                        disabled={sending}
                    />
                </div>
                <Button type="submit" size="sm" variant="outline" disabled={sending}>
                    保存
                </Button>
            </div>
            <p className="text-[10px] sm:text-xs text-muted-foreground">
                Consoleの Billing に出る値を入れます。以降は毎月同じ日に次のサイクルへ進みます。
            </p>
            {result && (
                <p role="status" className={`text-xs ${result.ok ? "text-status-ok" : "text-destructive"}`}>
                    {result.message}
                </p>
            )}
        </form>
    )
}

function SummaryRow({ value }: { value: string }) {
    return (
        <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs sm:text-sm font-medium">
                {LABEL}
                <span className="ml-1 text-[10px] sm:text-xs opacity-70">{NOTE}</span>
            </span>
            <span className="font-mono text-sm sm:text-base font-bold">{value}</span>
        </div>
    )
}

/** サブスクプランに付く月次APIクレジットの残り（推定。#711） */
export function ClaudeApiCredit({ apiCredit, now }: { apiCredit: AiApiCredit; now: number }) {
    const [open, setOpen] = useState(false)
    const { estimate, settings } = apiCredit

    const caption = estimate
        ? `IssueDeckの使用量からの推定（${formatTime(estimate.asOf)} 時点）`
        : apiCredit.state === "unset"
          ? "付与額と次の更新日を登録すると表示します"
          : (apiCredit.message ?? "取得できませんでした")

    return (
        <div className="space-y-2">
            {estimate ? (
                <UsageBar
                    label={LABEL}
                    note={NOTE}
                    usedPercent={estimate.usedPercent}
                    elapsedPercent={getElapsedPercent(
                        Date.parse(estimate.cycleStartAt),
                        Date.parse(estimate.cycleEndAt),
                        now
                    )}
                    valueText={`残り ${formatUsd(estimate.remainingUsd)}`}
                    usedText={`使用 ${formatUsd(estimate.usedUsd)} / 付与 ${formatUsd(settings?.grantUsd ?? 0)}`}
                    remainingText={formatExpiry(estimate.cycleEndAt, now)}
                />
            ) : (
                <SummaryRow value={apiCredit.state === "unset" ? "未設定" : "取得不可"} />
            )}

            <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 text-[10px] sm:text-xs text-muted-foreground">
                    {caption}
                    {estimate?.note && <span className="block text-amber-400">{estimate.note}</span>}
                    {settings?.correctedAt && settings.correctedBalanceUsd !== null && (
                        <span className="block">
                            {formatTime(settings.correctedAt)} に {formatUsd(settings.correctedBalanceUsd)} で補正
                        </span>
                    )}
                </span>
                <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 shrink-0 px-2 text-xs"
                    onClick={() => setOpen((current) => !current)}
                    aria-expanded={open}
                >
                    {open ? <X aria-hidden /> : <Pencil aria-hidden />}
                    {open ? "閉じる" : "設定"}
                </Button>
            </div>

            {open && <SettingsForm settings={settings} />}
        </div>
    )
}
