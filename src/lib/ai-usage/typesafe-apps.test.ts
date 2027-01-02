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
