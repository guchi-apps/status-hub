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
/** 他のアプリに割り当てる色の数（#979）。超えるぶんは「他のアプリ」にまとめる */
export const MAX_APP_SERIES = 3
export const OTHER_APPS_KEY = "__other_apps__"
/** `apps` がある推移で、それ以外の系列の記録元（合算するのはTypeSafeだけ） */
const BASE_SOURCE_LABEL = "IssueDeck"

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
    /** 色の番号。アプリは用途の数に関係なく後ろの色を使い、用途が増えても色が動かないようにする */
    slot: number
}

/** 色を割り当てる。超えるぶんは末尾の1系列にまとめる */
function limitSeries(all: { key: string; label: string }[], max: number, other: { key: string; label: string }) {
    return all.length <= max ? all : [...all.slice(0, max - 1), other]
}

const byKey = (a: { key: string }, b: { key: string }) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/** 系列の並びと色の順。順位ではなくキー順で固定し、切り替えても色が変わらないようにする */
export function listTrendSeries(trend: AiUsageTrend): TrendSeriesInfo[] {
    const apps = [...(trend.apps ?? [])].sort(byKey).map(({ key, label }) => ({ key, label }))
    const appKeys = new Set(apps.map((app) => app.key))
    const labels = new Map<string, string>()
    for (const day of trend.days) {
        for (const series of day.series) {
            if (!appKeys.has(series.key)) labels.set(series.key, series.label)
        }
    }
    const base = [...labels].map(([key, label]) => ({ key, label })).sort(byKey)

    return [
        ...limitSeries(base, MAX_SERIES, { key: OTHER_KEY, label: "その他" }).map((item, slot) => ({ ...item, slot })),
        ...limitSeries(apps, MAX_APP_SERIES, { key: OTHER_APPS_KEY, label: "他のアプリ" }).map((item, index) => ({
            ...item,
            slot: MAX_SERIES + index,
        })),
    ]
}

export type TrendMode = "daily" | "weekly"

export type TrendCoverage = "none" | "partial" | "full"

export interface TrendBar {
    /** 棒の最初の日（YYYY-MM-DD） */
    start: string
    /** none = 記録開始より前。partial = 途中から記録がある、または記録の無いアプリがある */
    coverage: TrendCoverage
    /** 他のアプリを合算しているとき、この棒の記録がそろっていない記録元 */
    lacking: string[]
    /** listTrendSeries と同じ順の値 */
    values: number[]
    total: number
    /** 金額が分からず値に含まれない呼び出し */
    unpricedCalls: number
}

/** エポックからの日数（日本時間） */
const dayNumber = (ms: number) => Math.floor((ms + JST_OFFSET_MS) / DAY_MS)
const dayText = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10)

/** 記録開始の時刻から見た、棒（start〜end）の記録のそろい方 */
function coverageOf(recordedSince: string | null, start: number, end: number): TrendCoverage {
    if (recordedSince === null) return "none"
    const sinceMs = Date.parse(recordedSince)
    const sinceDay = dayNumber(sinceMs)
    if (end < sinceDay) return "none"
    const sinceAtMidnight = (sinceMs + JST_OFFSET_MS) % DAY_MS === 0
    return sinceDay > start || (sinceDay === start && !sinceAtMidnight) ? "partial" : "full"
}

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

    const apps = trend.apps ?? []
    const appKeys = new Set(apps.map((app) => app.key))
    const sources = [{ label: BASE_SOURCE_LABEL, recordedSince: trend.recordedSince }, ...apps]
    const slotOf = (key: string) => {
        const found = series.findIndex((s) => s.key === key)
        if (found >= 0) return found
        const other = appKeys.has(key) ? OTHER_APPS_KEY : OTHER_KEY
        return series.findIndex((s) => s.key === other)
    }

    return Array.from({ length: count }, (_, index) => {
        const start = lastStart - (count - 1 - index) * size
        const end = start + size - 1
        const values = series.map(() => 0)
        let unpricedCalls = 0

        for (let day = start; day <= end; day++) {
            for (const item of byDate.get(dayText(day)) ?? []) {
                const value = item[metric]
                if (value === null) unpricedCalls += item.calls
                else values[slotOf(item.key)] += value
            }
        }

        const covered = sources.map((source) => coverageOf(source.recordedSince, start, end))
        const coverage: TrendCoverage = covered.every((c) => c === "none")
            ? "none"
            : covered.every((c) => c === "full")
              ? "full"
              : "partial"
        const lacking =
            coverage === "partial" && apps.length > 0
                ? sources.filter((_, i) => covered[i] !== "full").map((source) => source.label)
                : []

        return {
            start: dayText(start),
            coverage,
            lacking,
            values,
            total: values.reduce((sum, value) => sum + value, 0),
            unpricedCalls,
        }
    })
}
