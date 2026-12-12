import { DashboardCard } from "@/components/dashboard-card"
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

function Balance({ balance }: { balance: AiDeepSeekBalance }) {
    return (
        <div className="space-y-1">
            <Row label="残高" value={formatMoney(balance.total, balance.currency)} />
            <p className={NOTE_CLASS}>
                チャージ {formatMoney(balance.toppedUp, balance.currency)} · 付与{" "}
                {formatMoney(balance.granted, balance.currency)}
            </p>
        </div>
    )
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
        <div className="space-y-1 border-t border-border pt-2.5">
            <Row label="今月の使用額" value={formatUsd(spentUsd)} />
            <p className={NOTE_CLASS}>
                {calls.toLocaleString("ja-JP")} 回 · IssueDeckの記録からの概算
                {asOf && `（${formatTime(asOf)} 時点）`}
            </p>
            {notes.length > 0 && <p className="text-[10px] sm:text-xs text-amber-400">{notes.join("。")}</p>}
        </div>
    )
}

/** DeepSeekの残高と今月の使用額（#833） */
export function DeepSeekCard({ usage }: { usage: AiDeepSeekUsage }) {
    const balances = usage.balances ?? []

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
                        balances.map((balance) => <Balance key={balance.currency} balance={balance} />)
                    )}

                    {usage.keyRegistered && usage.isAvailable === false && (
                        <p role="status" className="text-[11px] sm:text-xs text-amber-400">
                            残高が不足しているため、APIを呼び出せません
                        </p>
                    )}

                    {/* キーを外した後も、使ったぶんが残っていれば出す */}
                    {(usage.keyRegistered || Boolean(usage.calls)) && <Spent usage={usage} />}
                </>
            )}
        </DashboardCard>
    )
}
