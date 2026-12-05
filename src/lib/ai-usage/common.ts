/** 制限枠の長さ（秒）を "5時間" / "週間" のような表示名にする */
export function formatWindowLabel(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds <= 0) return "制限枠"
    if (seconds === 604_800) return "週間"

    const hours = seconds / 3600
    if (hours < 24) {
        return `${Math.round(hours * 10) / 10}時間`
    }

    const days = Math.round(hours / 24)
    return `${days}日間`
}

/** 使用率がこの幅（ポイント）以上下がったら、提供元が枠を途中でリセットしたとみなす */
export const RESET_DROP_PERCENT = 5

/**
 * 枠の中の使用率は基本的に増える一方だが、提供元がリセット時刻を待たずに0%へ戻すことがある（#715）。
 * 丸めや集計のぶれによる小さな下げは、リセットと数えない。
 */
export function isUsageReset(previousPercent: number, currentPercent: number): boolean {
    return previousPercent - currentPercent >= RESET_DROP_PERCENT
}

/** 最小単位（USDならセント）で持つ金額を表示用の文字列にする */
export function formatMoney(minorUnits: number, currency: string, decimals: number): string {
    const value = minorUnits / 10 ** decimals

    try {
        return new Intl.NumberFormat("ja-JP", { style: "currency", currency }).format(value)
    } catch {
        return `${value} ${currency}`
    }
}
