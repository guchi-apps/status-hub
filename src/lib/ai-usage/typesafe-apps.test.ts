import assert from "node:assert/strict"
import { test } from "node:test"

import { mergeJevAppUsage, withJevAppUsage } from "@/lib/ai-usage/typesafe-apps"
import type { AiAppFeatureUsage, AiAppUsageApp } from "@/types/ai-app-usage"
import type { AiProviderMeteredUsage, AiUsageSnapshot } from "@/types/ai-usage"

const metered: AiProviderMeteredUsage = {
    last24h: { calls: 1, inputTokens: 100, estimatedCostUsd: 0.0000042 },
    last7d: { calls: 2, inputTokens: 200, estimatedCostUsd: 0.0000084 },
    features: [],
}

function feature(model: string, inputTokens: number): AiAppFeatureUsage {
    const totals = { calls: 1, inputTokens, outputTokens: 0, costUsd: null }
    return { label: "分類", model, last24h: totals, last7d: totals }
}

const ok = (app: string, ...features: AiAppFeatureUsage[]): AiAppUsageApp => ({ app, status: "ok", features })

test("他アプリのJevの行を合計と内訳へ足し、版違いのモデルは1行にまとめる", () => {
    const merged = mergeJevAppUsage(metered, [
        ok("app-a", feature("jev-latest", 1000), feature("jev-1", 500), feature("claude-haiku-4-5", 9999)),
    ])

    assert.equal(merged.last24h.inputTokens, 1600)
    assert.equal(merged.last7d.calls, 4)
    assert.deepEqual(
        merged.features.map((row) => [row.label, row.last7d.inputTokens]),
        [["app-a・分類", 1500]]
    )
    assert.equal(merged.missingApps, undefined)
})

test("issue-deckの行は元の実測値に入っているので数えない", () => {
    const merged = mergeJevAppUsage(metered, [ok("issue-deck", feature("jev", 1000))])

    assert.deepEqual(merged, metered)
})

test("取得できないアプリは名前を残す", () => {
    const merged = mergeJevAppUsage(metered, [{ app: "app-b", status: "error", features: [] }])

    assert.deepEqual(merged.missingApps, ["app-b"])
    assert.equal(merged.last7d.inputTokens, 200)
})

test("アプリ別の取得が例外でも、元の値のまま返す", async (t) => {
    t.mock.method(console, "error", () => {})
    const snapshot: AiUsageSnapshot = {
        fetchedAt: "2026-01-01T00:00:00.000Z",
        providers: [{ id: "typesafe", name: "TypeSafe AI", plan: "Jev", status: "ok", windows: [], metered }],
    }

    const result = await withJevAppUsage(snapshot, () => Promise.reject(new Error("boom")))

    assert.equal(result.providers[0].metered?.last7d.inputTokens, 200)
    assert.deepEqual(result.providers[0].metered?.missingApps, ["他のアプリ"])
})

const day = (date: string, ...tokens: number[]) => ({
    date,
    series: tokens.map((inputTokens, i) => ({ key: `f${i}`, label: "分類", calls: 1, inputTokens, costUsd: null })),
})

const withTrend: AiProviderMeteredUsage = {
    ...metered,
    trend: { recordedSince: "2026-01-01T00:00:00Z", days: [day("2026-01-02", 100)] },
}

test("日ごとの内訳を返すアプリは、アプリごとの1系列にして推移へ足す", () => {
    const merged = mergeJevAppUsage(withTrend, [
        {
            ...ok("app-a", feature("jev", 10)),
            jevTrend: { recordedSince: "2026-01-02T00:00:00Z", days: [day("2026-01-02", 5, 7), day("2026-01-01", 3)] },
        },
    ])

    assert.deepEqual(merged.trend?.apps, [
        { key: "app:app-a", label: "app-a", recordedSince: "2026-01-02T00:00:00Z" },
    ])
    assert.deepEqual(
        merged.trend?.days.map((d) => [d.date, d.series.map((s) => [s.key, s.calls, s.inputTokens])]),
        [
            ["2026-01-01", [["app:app-a", 1, 3]]],
            [
                "2026-01-02",
                [
                    ["f0", 1, 100],
                    ["app:app-a", 2, 12],
                ],
            ],
        ]
    )
    assert.equal(merged.trendMissingApps, undefined)
    // 元の推移は書き換えない（キャッシュされた値を渡すため）
    assert.equal(withTrend.trend?.days[0].series.length, 1)
})

test("内訳が届かないJev利用アプリは推移を変えずに名前を残し、Jevを使わないアプリは数えない", () => {
    const merged = mergeJevAppUsage(withTrend, [
        ok("app-a", feature("jev", 10)),
        { ...ok("app-b", feature("jev", 10)), jevTrend: null },
        ok("app-c", feature("claude-haiku-4-5", 10)),
    ])

    assert.deepEqual(merged.trend, withTrend.trend)
    assert.deepEqual(merged.trendMissingApps, ["app-a", "app-b"])
})

test("issue-deckの推移が無ければ、他のアプリだけの推移は作らない", () => {
    const merged = mergeJevAppUsage(metered, [
        { ...ok("app-a", feature("jev", 10)), jevTrend: { recordedSince: "2026-01-01T00:00:00Z", days: [] } },
    ])

    assert.equal(merged.trend, undefined)
    assert.equal(merged.trendMissingApps, undefined)
})
