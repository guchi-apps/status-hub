/**
 * TypeSafe（Jev）の実測値へ、issue-deck以外のアプリが呼んだ分を足す（#977）。
 *
 * `TYPESAFE_USAGE_URL` の集計はissue-deckの分だけなので、「アプリ別のAI利用」の取得結果から
 * Jevの行を拾って合算する。日ごとの内訳（`trend`）はアプリ側に無いため、issue-deckの分のまま。
 */
import { TYPESAFE_APP_NAME } from "@/lib/ai-app-usage/collect"
import { TYPESAFE_INPUT_USD_PER_MILLION_TOKENS } from "@/lib/ai-usage/typesafe"
import type { AiAppUsageApp, AiAppUsageSnapshot, AiAppUsageTotals } from "@/types/ai-app-usage"
import type {
    AiMeteredFeatureUsage,
    AiMeteredTotals,
    AiProviderMeteredUsage,
    AiUsageSnapshot,
} from "@/types/ai-usage"

/** アプリが返すモデル名は、応答の版付きの名前（`jev-1`・`jev-latest`）のこともある */
const isJevModel = (model: string) => /^jev(?:-|$)/i.test(model)

/** アプリ別の取得そのものに失敗したとき、注記に出す名前 */
const ALL_APPS_LABEL = "他のアプリ"

const emptyTotals = (): AiMeteredTotals => ({ calls: 0, inputTokens: 0, estimatedCostUsd: 0 })

function add(a: AiMeteredTotals, b: AiMeteredTotals): AiMeteredTotals {
    return {
        calls: a.calls + b.calls,
        inputTokens: a.inputTokens + b.inputTokens,
        estimatedCostUsd: a.estimatedCostUsd + b.estimatedCostUsd,
    }
}

function toMetered(totals: AiAppUsageTotals): AiMeteredTotals {
    const inputTokens = totals.inputTokens ?? 0
    return {
        calls: totals.calls,
        inputTokens,
        estimatedCostUsd: (inputTokens * TYPESAFE_INPUT_USD_PER_MILLION_TOKENS) / 1_000_000,
    }
}

/** issue-deck以外のアプリのJevの行を足す。issue-deckは元の実測値に入っているので数えない */
export function mergeJevAppUsage(metered: AiProviderMeteredUsage, apps: AiAppUsageApp[]): AiProviderMeteredUsage {
    const others = apps.filter((app) => app.app !== TYPESAFE_APP_NAME)
    const rows = new Map<string, AiMeteredFeatureUsage>()
    let last24h = metered.last24h
    let last7d = metered.last7d

    for (const app of others) {
        for (const feature of app.features) {
            if (!isJevModel(feature.model) || feature.last7d.calls === 0) continue
            const day = toMetered(feature.last24h)
            const week = toMetered(feature.last7d)
            last24h = add(last24h, day)
            last7d = add(last7d, week)

            const label = `${app.app}・${feature.label}`
            const row = rows.get(label) ?? { label, last24h: emptyTotals(), last7d: emptyTotals() }
            rows.set(label, { label, last24h: add(row.last24h, day), last7d: add(row.last7d, week) })
        }
    }

    const missingApps = others.filter((app) => app.status === "error").map((app) => app.app)

    return {
        ...metered,
        last24h,
        last7d,
        features: [...metered.features, ...rows.values()],
        ...(missingApps.length > 0 ? { missingApps } : {}),
    }
}

/**
 * スナップショットのTypeSafeへアプリ分を合算する。アプリ別の取得に失敗しても例外にせず、
 * issue-deckの分のまま返す（利用枠の応答ごと失敗させない）
 */
export async function withJevAppUsage(
    snapshot: AiUsageSnapshot,
    loadApps: () => Promise<AiAppUsageSnapshot>
): Promise<AiUsageSnapshot> {
    const target = snapshot.providers.find((provider) => provider.id === "typesafe")
    if (!target?.metered) return snapshot

    let metered: AiProviderMeteredUsage
    try {
        metered = mergeJevAppUsage(target.metered, (await loadApps()).apps)
    } catch (error) {
        console.error("AI usage: Jevのアプリ別の合算に失敗", error)
        metered = { ...target.metered, missingApps: [ALL_APPS_LABEL] }
    }

    return {
        ...snapshot,
        providers: snapshot.providers.map((provider) => (provider === target ? { ...provider, metered } : provider)),
    }
}
