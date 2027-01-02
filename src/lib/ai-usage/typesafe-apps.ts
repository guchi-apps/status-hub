/**
 * TypeSafe（Jev）の実測値へ、issue-deck以外のアプリが呼んだ分を足す（#977）。
 *
 * `TYPESAFE_USAGE_URL` の集計はissue-deckの分だけなので、「アプリ別のAI利用」の取得結果から
 * Jevの行を拾って合算する。日ごとの内訳（`trend`）は、返すアプリの分だけをアプリごとの系列で足す（#979）。
 */
import { TYPESAFE_APP_NAME } from "@/lib/ai-app-usage/collect"
import { TYPESAFE_INPUT_USD_PER_MILLION_TOKENS } from "@/lib/ai-usage/typesafe"
import type { AiAppUsageApp, AiAppUsageSnapshot, AiAppUsageTotals } from "@/types/ai-app-usage"
import type {
    AiMeteredFeatureUsage,
    AiMeteredTotals,
    AiProviderMeteredUsage,
    AiUsageSnapshot,
    AiUsageTrend,
    AiUsageTrendApp,
    AiUsageTrendSeries,
} from "@/types/ai-usage"

/** アプリが返すモデル名は、応答の版付きの名前（`jev-1`・`jev-latest`）のこともある */
const isJevModel = (model: string) => /^jev(?:-|$)/i.test(model)

/** アプリ別の取得そのものに失敗したとき、注記に出す名前 */
const ALL_APPS_LABEL = "他のアプリ"

/** 推移の系列キー。issue-deckの用途のキーと重ならないようにする */
const APP_SERIES_PREFIX = "app:"

const toCostUsd = (inputTokens: number) => (inputTokens * TYPESAFE_INPUT_USD_PER_MILLION_TOKENS) / 1_000_000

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
        estimatedCostUsd: toCostUsd(inputTokens),
    }
}

/**
 * アプリの日ごとの内訳を、アプリごとに1系列へまとめて推移へ足す。用途の内訳はissue-deckの系列に残る。
 * 記録開始が分からないアプリは足さず、Jevを使っていれば「含まれないアプリ」に数える
 */
function mergeTrend(trend: AiUsageTrend, apps: AiAppUsageApp[]) {
    const days = new Map(trend.days.map((day) => [day.date, [...day.series]]))
    const included: AiUsageTrendApp[] = []
    const missing: string[] = []

    for (const app of apps) {
        const recordedSince = app.jevTrend?.recordedSince
        if (!app.jevTrend || !recordedSince) {
            const usesJev = app.features.some((feature) => isJevModel(feature.model) && feature.last7d.calls > 0)
            if (usesJev) missing.push(app.app)
            continue
        }

        const key = `${APP_SERIES_PREFIX}${app.app}`
        included.push({ key, label: app.app, recordedSince })
        for (const day of app.jevTrend.days) {
            const total: AiUsageTrendSeries = { key, label: app.app, calls: 0, inputTokens: 0, costUsd: 0 }
            for (const item of day.series) {
                total.calls += item.calls
                total.inputTokens += item.inputTokens
            }
            total.costUsd = toCostUsd(total.inputTokens)
            days.set(day.date, [...(days.get(day.date) ?? []), total])
        }
    }

    return {
        trend:
            included.length === 0
                ? trend
                : {
                      ...trend,
                      days: [...days]
                          .sort(([a], [b]) => a.localeCompare(b))
                          .map(([date, series]) => ({ date, series })),
                      apps: included,
                  },
        missing,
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
    // issue-deckの推移が無い（未対応・形が違う）ときは、他のアプリだけのグラフを作らない
    const merged = metered.trend ? mergeTrend(metered.trend, others) : null

    return {
        ...metered,
        last24h,
        last7d,
        features: [...metered.features, ...rows.values()],
        ...(missingApps.length > 0 ? { missingApps } : {}),
        ...(merged ? { trend: merged.trend } : {}),
        ...(merged && merged.missing.length > 0 ? { trendMissingApps: merged.missing } : {}),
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
