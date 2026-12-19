/**
 * Cloudflare Tunnel・アクセス解析の表示用の判定（#863）。クライアントから読むため fetch を持たない。
 */
import type { StatusTone } from "@/components/status-badge"
import type {
    CloudflareStatusSnapshot,
    CloudflareTrafficTotals,
    CloudflareTunnel,
    CloudflareTunnelState,
    CloudflareTunnelsSection,
} from "@/types/cloudflare-status"
import type { HostStatsHostView } from "@/types/host-stats"

export const TUNNEL_STATE_VIEW: Record<CloudflareTunnelState, { tone: StatusTone; label: string }> = {
    healthy: { tone: "ok", label: "正常" },
    degraded: { tone: "warn", label: "一部接続" },
    down: { tone: "danger", label: "停止" },
    inactive: { tone: "neutral", label: "未使用" },
}

/** 5xxエラー率（%）の注意・警告の境目 */
export const ERROR_RATE_WARN_PERCENT = 3
export const ERROR_RATE_DANGER_PERCENT = 10

/** 比較用に、小文字にして英数字だけを残す（「Mac mini」と「macmini」を同じに扱う） */
function normalizeName(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9]/g, "")
}

/**
 * トンネル名がホストのID・表示名・ホスト名のどれかと一致するトンネルを返す。
 * 一致しなければ null（ホスト側には何も出さない）。所在を推測で結び付けないため、部分一致は使わない
 */
export function findHostTunnel(
    tunnels: CloudflareTunnel[],
    host: Pick<HostStatsHostView, "id" | "label"> & { latest?: { hostname?: string } }
): CloudflareTunnel | null {
    const names = new Set(
        [host.id, host.label, host.latest?.hostname].filter((name): name is string => !!name).map(normalizeName)
    )
    names.delete("")
    return tunnels.find((tunnel) => names.has(normalizeName(tunnel.name))) ?? null
}

/** 停止・一部接続のトンネルの数。未使用（一度も接続していない）は数えない */
export function countTunnelProblems(section: CloudflareTunnelsSection | null | undefined): {
    down: number
    degraded: number
} {
    const tunnels = section?.status === "ok" ? section.tunnels : []
    return {
        down: tunnels.filter((tunnel) => tunnel.status === "down").length,
        degraded: tunnels.filter((tunnel) => tunnel.status === "degraded").length,
    }
}

/** 5xxの割合（%）。リクエストが0件なら null（0%と区別する） */
export function errorRatePercent(totals: CloudflareTrafficTotals): number | null {
    return totals.requests > 0 ? (totals.errors5xx / totals.requests) * 100 : null
}

export function errorRateClass(percent: number | null): string | undefined {
    if (percent === null) return undefined
    if (percent >= ERROR_RATE_DANGER_PERCENT) return "text-red-400"
    if (percent >= ERROR_RATE_WARN_PERCENT) return "text-amber-400"
    return undefined
}

export function formatErrorRate(percent: number | null): string {
    if (percent === null) return "—"
    return `${percent >= 10 ? percent.toFixed(0) : percent.toFixed(1)}%`
}

/** 期間の合計（全ゾーン） */
export function trafficTotals(snapshot: CloudflareStatusSnapshot): CloudflareTrafficTotals {
    return snapshot.traffic.days.reduce(
        (total, day) => ({
            requests: total.requests + day.requests,
            bytes: total.bytes + day.bytes,
            errors5xx: total.errors5xx + day.errors5xx,
        }),
        { requests: 0, bytes: 0, errors5xx: 0 }
    )
}

/** Tunnel・アクセス解析のどちらかが設定済みか（どちらも未設定なら欄ごと出さない） */
export function isCloudflareStatusConfigured(snapshot: CloudflareStatusSnapshot | null): boolean {
    return !!snapshot && (snapshot.tunnels.status !== "unconfigured" || snapshot.traffic.status !== "unconfigured")
}

/** トンネルのコネクタの一行説明。例: 「コネクタ 2 · NRT, KIX」 */
export function describeConnectors(tunnel: CloudflareTunnel): string {
    if (!tunnel.connectors) return "コネクタ 取得不可"
    const { count, colos } = tunnel.connectors
    return colos.length ? `コネクタ ${count} · ${colos.join(", ")}` : `コネクタ ${count}`
}
