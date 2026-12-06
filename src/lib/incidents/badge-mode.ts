import type { Incident, IncidentKind } from "@/lib/incidents/types"

/**
 * ホーム画面のバッジに出す件数の基準（#798）。端末ごとに選び、購読（`StoredSubscription.badgeMode`）に持つ。
 * 未設定の端末は `all`（#495からの数え方のまま）。クライアント（設定画面・バッジの同期）からも読むため、Node専用のモジュールは読まない。
 */
export const BADGE_MODES = ["all", "host-and-site", "host", "off"] as const
export type BadgeMode = (typeof BADGE_MODES)[number]

export const DEFAULT_BADGE_MODE: BadgeMode = "all"

export function isBadgeMode(value: unknown): value is BadgeMode {
    return typeof value === "string" && (BADGE_MODES as readonly string[]).includes(value)
}

/** 基準ごとに数える種類。`off` は何も数えない（バッジを消す） */
const KINDS: Record<BadgeMode, readonly IncidentKind[]> = {
    all: ["host-down", "service", "timer", "sensor", "monitor"],
    "host-and-site": ["host-down", "monitor"],
    host: ["host-down"],
    off: [],
}

export const BADGE_MODE_OPTIONS: { value: BadgeMode; label: string; description: string }[] = [
    {
        value: "all",
        label: "すべてのエラー",
        description: "ホスト停止・サービス停止・定期ジョブ異常・センサー取得停止・サイト監視のDOWNを数えます。",
    },
    {
        value: "host-and-site",
        label: "ホスト停止とサイトDOWN",
        description: "ホストからの受信が5分以上途絶えたものと、Uptime Kuma・UptimeRobotで監視しているサイトのDOWNだけを数えます。",
    },
    {
        value: "host",
        label: "ホストの停止だけ",
        description: "ホストからの受信が5分以上途絶えたものだけを数えます。",
    },
    { value: "off", label: "表示しない", description: "バッジを出しません。" },
]

/** 基準に合う未解消エラーの件数。基準が不明・未設定なら `all` として数える */
export function countForBadge(incidents: readonly Pick<Incident, "kind">[], mode: BadgeMode | undefined): number {
    const kinds = KINDS[mode && isBadgeMode(mode) ? mode : DEFAULT_BADGE_MODE]
    return incidents.filter((incident) => kinds.includes(incident.kind)).length
}
