/**
 * Google API の無料枠の上限と、画面で使う判定（#869）。
 * クライアントからも読むため、サーバー専用のモジュールを import しない。
 */
import type { GoogleMethodUsage, GoogleProjectRequests, GoogleUsageSnapshot } from "@/types/google-usage"

interface GoogleQuota {
    label: string
    service: string
    /** メソッド名の最後の区切り以降。省略するとサービス全体をまとめて数える */
    method?: string
    /** 1か月の無料枠（請求先アカウント全体） */
    monthlyLimit: number
}

/**
 * 無料枠の登録表。取得できるAPIが無いので値を持つ。APIを足すときはここへ1行足す。
 * https://developers.google.com/maps/billing-and-pricing/pricing
 *
 * お店検索の枠は取る項目で変わる（営業時間を含むとEnterpriseで1,000回、含まなければProで5,000回）。
 * 指標からは区別できないため、少ないほうで数える。
 */
export const GOOGLE_QUOTAS: GoogleQuota[] = [
    { label: "お店検索（周辺）", service: "places.googleapis.com", method: "SearchNearby", monthlyLimit: 1_000 },
    { label: "お店検索（語句）", service: "places.googleapis.com", method: "SearchText", monthlyLimit: 1_000 },
    { label: "地図の表示", service: "maps-backend.googleapis.com", monthlyLimit: 10_000 },
]

/** この使用率以上を「注意」にする（UsageBar が橙になる境目と同じ） */
export const GOOGLE_WARN_PERCENT = 75

const pacificFormat = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
})

/** 太平洋時間の日付（YYYY-MM-DD）。Googleの無料枠・1日の上限はこの日付で切り替わる */
export function pacificDate(time: number): string {
    const parts = Object.fromEntries(pacificFormat.formatToParts(time).map(({ type, value }) => [type, value]))
    return `${parts.year}-${parts.month}-${parts.day}`
}

/** 今日（太平洋時間）までの日付を古い順に返す */
export function recentDates(now: number, count: number): string[] {
    // 暦の上で引く。24時間ずつ引くと、夏時間の切り替わりで日付が重複・欠落しうる
    const today = Date.parse(`${pacificDate(now)}T00:00:00Z`)
    return Array.from({ length: count }, (_, index) =>
        new Date(today - (count - 1 - index) * 86_400_000).toISOString().slice(0, 10)
    )
}

/** 次に無料枠が切り替わる時刻（太平洋時間の翌月1日0時） */
export function nextGoogleReset(now: number): string {
    const [year, month] = pacificDate(now).split("-").map(Number)
    const first = Date.UTC(year, month, 1)
    // 太平洋時間の0時は、夏時間ならUTC 7時、標準時ならUTC 8時
    const summer = first + 7 * 3_600_000
    const isSummer = pacificDate(summer) === new Date(first).toISOString().slice(0, 10)
    return new Date(isSummer ? summer : first + 8 * 3_600_000).toISOString()
}

export interface GoogleUsageRow {
    key: string
    label: string
    /** 登録が無ければ null（残りを出さない） */
    limit: number | null
    used: number
    percent: number | null
    projects: GoogleProjectRequests[]
}

function shortMethod(method: string): string {
    return method.slice(method.lastIndexOf(".") + 1)
}

function findQuota({ service, method }: GoogleMethodUsage): GoogleQuota | undefined {
    return GOOGLE_QUOTAS.find(
        (quota) => quota.service === service && (quota.method === undefined || quota.method === shortMethod(method))
    )
}

function sumProjects(methods: GoogleMethodUsage[]): GoogleProjectRequests[] {
    const totals = new Map<string, number>()
    for (const { projectId, requests } of methods.flatMap((method) => method.projects)) {
        totals.set(projectId, (totals.get(projectId) ?? 0) + requests)
    }
    return [...totals]
        .map(([projectId, requests]) => ({ projectId, requests }))
        .sort((a, b) => b.requests - a.requests)
}

/** 登録済みのAPI（0回でも出す）、続けて当月に呼ばれた未登録のAPI（多い順） */
export function googleUsageRows(snapshot: GoogleUsageSnapshot): GoogleUsageRow[] {
    const registered = GOOGLE_QUOTAS.map((quota) => {
        const methods = snapshot.methods.filter((method) => findQuota(method) === quota)
        const used = methods.reduce((total, method) => total + method.monthRequests, 0)
        return {
            key: `${quota.service}/${quota.method ?? ""}`,
            label: quota.label,
            limit: quota.monthlyLimit,
            used,
            percent: (used / quota.monthlyLimit) * 100,
            projects: sumProjects(methods),
        }
    })
    const others = snapshot.methods
        .filter((method) => method.monthRequests > 0 && !findQuota(method))
        .sort((a, b) => b.monthRequests - a.monthRequests)
        .map((method) => ({
            key: `${method.service}/${method.method}`,
            label: `${method.service.replace(/\.googleapis\.com$/, "")} ${shortMethod(method.method)}`.trim(),
            limit: null,
            used: method.monthRequests,
            percent: null,
            projects: method.projects,
        }))
    return [...registered, ...others]
}

/** 日別の合計（全API） */
export function googleDailyTotals(snapshot: GoogleUsageSnapshot): { date: string; requests: number }[] {
    return snapshot.days.map((date, index) => ({
        date,
        requests: snapshot.methods.reduce((total, method) => total + method.daily[index], 0),
    }))
}

/** 当月のプロジェクト別の合計（全API・多い順） */
export function googleProjectTotals(snapshot: GoogleUsageSnapshot): GoogleProjectRequests[] {
    return sumProjects(snapshot.methods)
}

export type GoogleVerdict = "ok" | "warn" | "over" | "unknown"

/** 上限を登録していないAPIが使われているうちは「無料枠内」と言い切らない */
export function googleVerdict(rows: GoogleUsageRow[]): GoogleVerdict {
    const peak = googlePeak(rows)?.percent ?? 0
    if (peak >= 100) return "over"
    if (peak >= GOOGLE_WARN_PERCENT) return "warn"
    return rows.some((row) => row.limit === null) ? "unknown" : "ok"
}

/** いちばん枠に近いAPI */
export function googlePeak(rows: GoogleUsageRow[]): (GoogleUsageRow & { percent: number; limit: number }) | null {
    let peak: (GoogleUsageRow & { percent: number; limit: number }) | null = null
    for (const row of rows) {
        if (row.percent === null || row.limit === null) continue
        if (!peak || row.percent > peak.percent) peak = { ...row, percent: row.percent, limit: row.limit }
    }
    return peak
}
