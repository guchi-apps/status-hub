import { MetaList } from "@/components/meta-list"
import { DashboardCard } from "@/components/dashboard-card"
import { Disclosure } from "@/components/disclosure"
import { UsageTrendChart } from "@/components/usage-trend-chart"
import { formatUsd } from "@/lib/usage-format"
import type { AiDeepSeekBalance, AiDeepSeekUsage } from "@/types/ai-usage"

const NOTE_CLASS = "text-[10px] sm:text-xs text-muted-foreground"

/** 通貨コードが読めないときは、数値にコードを添えて出す */
function formatMoney(value: number, currency: string): string {
    try {
        return new Intl.NumberFormat("ja-JP", { style: "currency", currency }).format(value)
    } catch {
        return `${value.toLocaleString("ja-JP")} ${currency}`.trim()
    }
}

function formatDate(iso: string): string {
    return new Date(iso).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", timeZone: "Asia/Tokyo" })
}

function formatTime(iso: string): string {
    return new Date(iso).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })
}

function Row({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs sm:text-sm font-medium">{label}</span>
            <span className="font-mono text-sm sm:text-base font-bold">{value}</span>
        </div>
    )
}

function balanceBreakdown(balance: AiDeepSeekBalance): string[] {
    return [`チャージ ${formatMoney(balance.toppedUp, balance.currency)}`, `付与 ${formatMoney(balance.granted, balance.currency)}`]
}

function Spent({ usage }: { usage: AiDeepSeekUsage }) {
    const { since, recordedSince, spentUsd = 0, calls = 0, unpricedCalls = 0, asOf } = usage
    const notes: string[] = []
    if (recordedSince === null) {
        notes.push("IssueDeckにまだ記録がありません")
    } else if (recordedSince && since && Date.parse(recordedSince) > Date.parse(since)) {
        notes.push(`${formatDate(recordedSince)} より前の利用は含みません`)
    }
    if (unpricedCalls > 0) notes.push(`単価不明の ${unpricedCalls} 件は含みません`)

    return (
        <div className="space-y-1">
            <Row label="今月の使用額" value={formatUsd(spentUsd)} />
            <MetaList
                className={NOTE_CLASS}
                items={[`${calls.toLocaleString("ja-JP")}回`, "IssueDeckの記録からの概算", asOf && `${formatTime(asOf)} 時点`]}
            />
            {notes.length > 0 && <p className="text-[10px] sm:text-xs text-amber-400">{notes.join("。")}</p>}
        </div>
    )
}

/** DeepSeekの残高（#833）。内訳・使用額・推移は畳んでおく（#843） */
export function DeepSeekCard({ usage, now }: { usage: AiDeepSeekUsage; now: number }) {
    const balances = usage.balances ?? []
    // キーを外した後も、使ったぶんが残っていれば出す
    const hasUsage = usage.keyRegistered || Boolean(usage.calls)

    return (
        <DashboardCard className="flex flex-col gap-3 px-3 py-3 sm:px-4 sm:py-4">
            <span className="text-sm sm:text-base font-bold">DeepSeek</span>

            {usage.state === "error" ? (
                <div className="space-y-1">
                    <Row label="残高・使用額" value="取得不可" />
                    <p className={NOTE_CLASS}>{usage.message ?? "取得できませんでした"}</p>
                </div>
            ) : (
                <>
                    {!usage.keyRegistered ? (
                        <div className="space-y-1">
                            <Row label="残高" value="未登録" />
                            <p className={NOTE_CLASS}>
                                IssueDeckにDeepSeekのAPIキーを登録すると表示します
                            </p>
                        </div>
                    ) : balances.length === 0 ? (
                        <div className="space-y-1">
                            <Row label="残高" value="取得不可" />
                            <p className={NOTE_CLASS}>DeepSeekから残高を取得できませんでした</p>
                        </div>
                    ) : (
                        balances.map((balance) => (
                            <Row
                                key={balance.currency}
                                label="残高"
                                value={formatMoney(balance.total, balance.currency)}
                            />
                        ))
                    )}

                    {usage.keyRegistered && usage.isAvailable === false && (
                        <p role="status" className="text-[11px] sm:text-xs text-amber-400">
                            残高が不足しているため、APIを呼び出せません
                        </p>
                    )}

                    {hasUsage && (
                        <Disclosure label="使用量の推移">
                            {balances.map((balance) => (
                                <p key={balance.currency} className={NOTE_CLASS}>
                                    <MetaList items={balanceBreakdown(balance)} />
                                </p>
                            ))}
                            <Spent usage={usage} />
                            <UsageTrendChart trend={usage.trend} metric="costUsd" now={now} />
                        </Disclosure>
                    )}
                </>
            )}
        </DashboardCard>
    )
}
