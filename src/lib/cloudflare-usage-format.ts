/**
 * Cloudflareの無料枠の上限と、画面で使う判定（#812）。
 * クライアントからも読むため、サーバー専用のモジュールを import しない。
 */
import type {
    CloudflareDailyMetric,
    CloudflareUsageDay,
    CloudflareUsageSnapshot,
} from "@/types/cloudflare-usage"

/**
 * Workers無料プランの上限（1日あたり）。取得できるAPIが無いので値を持つ。
 * https://developers.cloudflare.com/workers/platform/pricing/
 * https://developers.cloudflare.com/durable-objects/platform/pricing/
 */
export const CLOUDFLARE_DAILY_METRICS: {
    key: CloudflareDailyMetric
    label: string
    limit: number
    unit: string
}[] = [
    { key: "workersRequests", label: "Workers リクエスト", limit: 100_000, unit: "件" },
    { key: "doRequests", label: "DO リクエスト", limit: 100_000, unit: "件" },
    { key: "doDuration", label: "DO 実行時間", limit: 13_000, unit: "GB-s" },
    { key: "doRowsRead", label: "DO 読み取り行", limit: 5_000_000, unit: "行" },
    { key: "doRowsWritten", label: "DO 書き込み行", limit: 100_000, unit: "行" },
]

/** Durable Objectsの保存容量の上限（累計。5GB） */
export const CLOUDFLARE_STORAGE_LIMIT_BYTES = 5_000_000_000

/** この使用率以上を「注意」にする（UsageBar が橙になる境目と同じ） */
export const CLOUDFLARE_WARN_PERCENT = 75

export interface CloudflarePeak {
    metric: CloudflareDailyMetric
    label: string
    percent: number
}

/** その日いちばん枠に近かった項目。どの項目も取れていなければ null */
export function dayPeak(day: CloudflareUsageDay): CloudflarePeak | null {
    let peak: CloudflarePeak | null = null
    for (const { key, label, limit } of CLOUDFLARE_DAILY_METRICS) {
        const used = day.values[key]
        if (used === null) continue
        const percent = (used / limit) * 100
        if (!peak || percent > peak.percent) peak = { metric: key, label, percent }
    }
    return peak
}

export type CloudflareVerdict = "ok" | "warn" | "over" | "unknown"

export interface CloudflareSummary {
    today: CloudflarePeak | null
    /** 期間内で最も使った日 */
    max: (CloudflarePeak & { date: string }) | null
    /** いずれかの項目が上限に達した日数 */
    overDays: number
    /** 取得できなかった項目がある */
    partial: boolean
    verdict: CloudflareVerdict
}

export function summarizeCloudflare(snapshot: CloudflareUsageSnapshot): CloudflareSummary {
    const latest = snapshot.days.at(-1)
    const today = latest ? dayPeak(latest) : null

    let max: CloudflareSummary["max"] = null
    let overDays = 0
    for (const day of snapshot.days) {
        const peak = dayPeak(day)
        if (!peak) continue
        if (peak.percent >= 100) overDays += 1
        if (!max || peak.percent > max.percent) max = { ...peak, date: day.date }
    }

    const storagePercent =
        snapshot.storageBytes === null
            ? 0
            : (snapshot.storageBytes / CLOUDFLARE_STORAGE_LIMIT_BYTES) * 100
    const current = Math.max(today?.percent ?? 0, storagePercent)
    const partial =
        snapshot.storageBytes === null ||
        !latest ||
        Object.values(latest.values).some((value) => value === null)

    // 取れていない項目があるうちは「無料枠内」と言い切らない
    const verdict: CloudflareVerdict =
        current >= 100
            ? "over"
            : current >= CLOUDFLARE_WARN_PERCENT || overDays > 0
              ? "warn"
              : partial
                ? "unknown"
                : "ok"

    return { today, max, overDays, partial, verdict }
}

/** 概要カードの補足。0%でも取れていない項目があれば「使用なし」と言い切らない（#816） */
export function cloudflarePeakNote(
    percent: number,
    note: string | undefined,
    partial: boolean
): string | undefined {
    if (percent > 0) return note
    return partial ? "一部 取得不可" : "使用なし"
}

/** 使用率の表示。わずかでも使っていれば0%にせず、上限に届く前に100%と出さない */
export function formatCloudflarePercent(percent: number): string {
    if (percent > 0 && percent < 1) return "1%未満"
    return `${Math.floor(percent)}%`
}

/** `2026-12-08` → `12/8` */
export function formatCloudflareDate(date: string): string {
    const [, month, day] = date.split("-")
    return `${Number(month)}/${Number(day)}`
}

/** 次に無料枠が切り替わる時刻（次のUTC 0時） */
export function nextCloudflareReset(now: number): string {
    const next = new Date(now)
    next.setUTCHours(24, 0, 0, 0)
    return next.toISOString()
}
