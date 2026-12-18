/**
 * DeepSeek・TypeSafeの使用量の推移（#843）。IssueDeckが返す日ごとの内訳を読み、
 * 日次・週次の棒に直す。画面からも読むため純粋関数のみ。
 */
import type { AiUsageTrend, AiUsageTrendDay, AiUsageTrendSeries } from "@/types/ai-usage"

export const DAILY_BARS = 14
export const WEEKLY_BARS = 8
/** 色を割り当てられる系列の数。超えるぶんは「その他」にまとめる */
export const MAX_SERIES = 5
export const OTHER_KEY = "__other__"

const DAY_MS = 24 * 60 * 60_000
const JST_OFFSET_MS = 9 * 60 * 60_000

function isCount(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
}

function parseSeries(value: unknown): AiUsageTrendSeries | null {
    if (typeof value !== "object" || value === null) return null
    const { key, label, calls, inputTokens, costUsd = null } = value as Record<string, unknown>
    if (typeof key !== "string" || !key || typeof label !== "string" || !label) return null
    if (!isCount(calls) || !isCount(inputTokens)) return null
    if (costUsd !== null && !isCount(costUsd)) return null
    return { key, label, calls, inputTokens, costUsd }
}

function parseDay(value: unknown): AiUsageTrendDay | null {
    if (typeof value !== "object" || value === null) return null
    const { date, series } = value as Record<string, unknown>
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Array.isArray(series)) return null
    const parsed = series.map(parseSeries)
    if (parsed.some((item) => item === null)) return null
    return { date, series: parsed as AiUsageTrendSeries[] }
}

/**
 * 応答の `daily` / `dailyRecordedSince` を読む。項目が無ければ何も足さず、
 * 形が違えば内訳だけを捨てる（`trend: null`。残高や合計の表示は続ける）
 */
export function readUsageTrend(body: unknown): { trend?: AiUsageTrend | null } {
    if (typeof body !== "object" || body === null) return {}
    const { daily, dailyRecordedSince } = body as Record<string, unknown>
    if (daily === undefined) return {}

    const validSince =
        dailyRecordedSince === null ||
        (typeof dailyRecordedSince === "string" && !Number.isNaN(Date.parse(dailyRecordedSince)))
    if (!Array.isArray(daily) || !validSince) return { trend: null }
    const days = daily.map(parseDay)
    if (days.some((day) => day === null)) return { trend: null }

    return { trend: { recordedSince: dailyRecordedSince as string | null, days: days as AiUsageTrendDay[] } }
}

export interface TrendSeriesInfo {
    key: string
    label: string
}

/** 系列の並びと色の順。順位ではなくキー順で固定し、切り替えても色が変わらないようにする */
export function listTrendSeries(trend: AiUsageTrend): TrendSeriesInfo[] {
    const labels = new Map<string, string>()
    for (const day of trend.days) {
        for (const series of day.series) labels.set(series.key, series.label)
    }
    const all = [...labels]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, label]) => ({ key, label }))
    if (all.length <= MAX_SERIES) return all
    return [...all.slice(0, MAX_SERIES - 1), { key: OTHER_KEY, label: "その他" }]
}

export type TrendMode = "daily" | "weekly"

export interface TrendBar {
    /** 棒の最初の日（YYYY-MM-DD） */
    start: string
    /** none = 記録開始より前。partial = 途中から記録がある */
    coverage: "none" | "partial" | "full"
    /** listTrendSeries と同じ順の値 */
    values: number[]
    total: number
    /** 金額が分からず値に含まれない呼び出し */
    unpricedCalls: number
}

/** エポックからの日数（日本時間） */
const dayNumber = (ms: number) => Math.floor((ms + JST_OFFSET_MS) / DAY_MS)
const dayText = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10)

export function buildTrendBars(
    trend: AiUsageTrend,
    mode: TrendMode,
    metric: "inputTokens" | "costUsd",
    now: number
): TrendBar[] {
    const series = listTrendSeries(trend)
    const byDate = new Map(trend.days.map((day) => [day.date, day.series]))
    const today = dayNumber(now)
    const size = mode === "daily" ? 1 : 7
    const count = mode === "daily" ? DAILY_BARS : WEEKLY_BARS
    // 1970-01-01は木曜。週は月曜始まり
    const lastStart = mode === "daily" ? today : today - ((today + 3) % 7)

    const sinceMs = trend.recordedSince === null ? null : Date.parse(trend.recordedSince)
    const sinceDay = sinceMs === null ? null : dayNumber(sinceMs)
    const sinceAtMidnight = sinceMs !== null && (sinceMs + JST_OFFSET_MS) % DAY_MS === 0

    return Array.from({ length: count }, (_, index) => {
        const start = lastStart - (count - 1 - index) * size
        const end = start + size - 1
        const values = series.map(() => 0)
        let unpricedCalls = 0

        for (let day = start; day <= end; day++) {
            for (const item of byDate.get(dayText(day)) ?? []) {
                const found = series.findIndex((s) => s.key === item.key)
                const slot = found >= 0 ? found : series.length - 1
                const value = item[metric]
                if (value === null) unpricedCalls += item.calls
                else values[slot] += value
            }
        }

        const coverage: TrendBar["coverage"] =
            sinceDay === null || end < sinceDay
                ? "none"
                : sinceDay > start || (sinceDay === start && !sinceAtMidnight)
                  ? "partial"
                  : "full"

        return {
            start: dayText(start),
            coverage,
            values,
            total: values.reduce((sum, value) => sum + value, 0),
            unpricedCalls,
        }
    })
}
