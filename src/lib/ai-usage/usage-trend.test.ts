import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
    buildTrendBars,
    listTrendSeries,
    MAX_SERIES,
    OTHER_APPS_KEY,
    OTHER_KEY,
    readUsageTrend,
} from "@/lib/ai-usage/usage-trend"
import type { AiUsageTrend } from "@/types/ai-usage"

// 2026-03-11（水）の日本時間 00:30
const NOW = Date.parse("2026-03-10T15:30:00Z")

const item = (key: string, inputTokens: number, costUsd: number | null = null) => ({
    key,
    label: key,
    calls: 1,
    inputTokens,
    costUsd,
})

const trend: AiUsageTrend = {
    recordedSince: "2026-03-03T03:00:00Z",
    days: [
        { date: "2026-03-08", series: [item("b", 10, 0.5)] },
        { date: "2026-03-09", series: [item("a", 20), item("b", 5, 0.25)] },
        { date: "2026-03-11", series: [item("a", 1, 1)] },
    ],
}

describe("readUsageTrend", () => {
    it("項目が無ければ何も足さない", () => {
        assert.deepEqual(readUsageTrend({}), {})
    })

    it("形が違えば内訳だけを捨てる", () => {
        assert.deepEqual(readUsageTrend({ daily: [] }), { trend: null })
        assert.deepEqual(
            readUsageTrend({ dailyRecordedSince: null, daily: [{ date: "2026-03-11", series: [{ key: "a" }] }] }),
            { trend: null }
        )
    })

    it("金額の無い系列は null として読む", () => {
        const series = { key: "a", label: "A", calls: 1, inputTokens: 2 }
        assert.deepEqual(readUsageTrend({ dailyRecordedSince: null, daily: [{ date: "2026-03-11", series: [series] }] }), {
            trend: { recordedSince: null, days: [{ date: "2026-03-11", series: [{ ...series, costUsd: null }] }] },
        })
    })
})

describe("buildTrendBars", () => {
    it("日本時間の今日まで14日ぶんを並べ、記録開始より前は記録なしにする", () => {
        const bars = buildTrendBars(trend, "daily", "inputTokens", NOW)

        assert.equal(bars.length, 14)
        assert.equal(bars.at(-1)?.start, "2026-03-11")
        assert.equal(bars.find((bar) => bar.start === "2026-03-02")?.coverage, "none")
        assert.equal(bars.find((bar) => bar.start === "2026-03-03")?.coverage, "partial")
        assert.equal(bars.find((bar) => bar.start === "2026-03-10")?.coverage, "full")
        assert.deepEqual(bars.find((bar) => bar.start === "2026-03-09")?.values, [20, 5])
        assert.equal(bars.find((bar) => bar.start === "2026-03-10")?.total, 0)
    })

    it("週は月曜始まりでまとめる", () => {
        const bars = buildTrendBars(trend, "weekly", "inputTokens", NOW)

        assert.equal(bars.length, 8)
        assert.deepEqual(
            bars.slice(-2).map((bar) => [bar.start, bar.total, bar.coverage]),
            [
                ["2026-03-02", 10, "partial"],
                ["2026-03-09", 26, "full"],
            ]
        )
    })

    it("金額が分からない呼び出しは値に含めず数える", () => {
        const bar = buildTrendBars(trend, "daily", "costUsd", NOW).find((b) => b.start === "2026-03-09")

        assert.equal(bar?.total, 0.25)
        assert.equal(bar?.unpricedCalls, 1)
    })

    it("記録が無ければすべて記録なし", () => {
        const bars = buildTrendBars({ recordedSince: null, days: [] }, "daily", "costUsd", NOW)

        assert.ok(bars.every((bar) => bar.coverage === "none"))
    })
})

describe("listTrendSeries", () => {
    it("色の数を超える系列は「その他」にまとめる", () => {
        const many: AiUsageTrend = {
            recordedSince: "2026-01-01T00:00:00Z",
            days: [{ date: "2026-03-11", series: ["a", "b", "c", "d", "e", "f"].map((key) => item(key, 1)) }],
        }

        assert.equal(listTrendSeries(many).at(-1)?.key, OTHER_KEY)
        assert.deepEqual(buildTrendBars(many, "daily", "inputTokens", NOW).at(-1)?.values, [1, 1, 1, 1, 2])
    })
})

describe("他のアプリを合算した推移", () => {
    const app = (name: string, recordedSince: string) => ({ key: `app:${name}`, label: name, recordedSince })
    const withApps: AiUsageTrend = {
        recordedSince: "2026-03-01T15:00:00Z",
        days: [{ date: "2026-03-11", series: [item("a", 1), item("app:x", 2)] }],
        apps: [app("x", "2026-03-10T03:00:00Z")],
    }

    it("アプリは用途の後ろに並べ、色は用途の数に関係なく後ろを使う", () => {
        assert.deepEqual(
            listTrendSeries(withApps).map((series) => [series.label, series.slot]),
            [
                ["a", 0],
                ["x", MAX_SERIES],
            ]
        )
        assert.deepEqual(buildTrendBars(withApps, "daily", "inputTokens", NOW).at(-1)?.values, [1, 2])
    })

    it("後から記録が始まったアプリの分が欠けた日は、そろっている扱いにしない", () => {
        const bars = buildTrendBars(withApps, "daily", "inputTokens", NOW)
        const pick = (start: string) => {
            const bar = bars.find((b) => b.start === start)
            return [bar?.coverage, bar?.lacking]
        }

        assert.deepEqual(pick("2026-03-09"), ["partial", ["x"]])
        assert.deepEqual(pick("2026-03-10"), ["partial", ["x"]])
        assert.deepEqual(pick("2026-03-11"), ["full", []])
    })

    it("用途が色の数を超えても、アプリは「その他」に混ぜない", () => {
        const many: AiUsageTrend = {
            recordedSince: "2026-01-01T00:00:00Z",
            days: [
                {
                    date: "2026-03-11",
                    series: ["a", "b", "c", "d", "e", "f", "app:w", "app:x", "app:y", "app:z"].map((key) => item(key, 1)),
                },
            ],
            apps: ["w", "x", "y", "z"].map((name) => app(name, "2026-01-01T00:00:00Z")),
        }

        assert.deepEqual(
            listTrendSeries(many).map((series) => series.key),
            ["a", "b", "c", "d", OTHER_KEY, "app:w", "app:x", OTHER_APPS_KEY]
        )
        assert.deepEqual(buildTrendBars(many, "daily", "inputTokens", NOW).at(-1)?.values, [1, 1, 1, 1, 2, 1, 1, 2])
    })
})
