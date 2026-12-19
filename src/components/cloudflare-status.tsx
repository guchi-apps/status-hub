"use client"

import { DashboardCard } from "@/components/dashboard-card"
import { useDashboardData } from "@/components/dashboard-data"
import { MetricCard } from "@/components/metric-card"
import { SectionHeading } from "@/components/section-heading"
import { SkeletonBar, SkeletonGroup } from "@/components/skeleton"
import { StatusBadge, TEXT_TONES } from "@/components/status-badge"
import {
    TUNNEL_STATE_VIEW,
    countTunnelProblems,
    describeConnectors,
    errorRateClass,
    errorRatePercent,
    formatErrorRate,
    isCloudflareStatusConfigured,
    trafficTotals,
} from "@/lib/cloudflare-status-format"
import { formatCloudflareDate } from "@/lib/cloudflare-usage-format"
import { formatAge, formatBytes } from "@/lib/host-stats/format"
import { SECTION_ANCHORS } from "@/lib/section-anchors"
import { cn } from "@/lib/utils"
import type {
    CloudflareStatusSnapshot,
    CloudflareTrafficDay,
    CloudflareTrafficSection,
    CloudflareTunnel,
    CloudflareTunnelsSection,
} from "@/types/cloudflare-status"

function formatNumber(value: number): string {
    return value.toLocaleString("ja-JP", { maximumFractionDigits: 0 })
}

function formatTime(value: string): string {
    return new Date(value).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })
}

/** 取得できなかった欄の見出しバッジ。権限不足は設定で直せるので、通信の失敗と分けて出す */
function SectionErrorBadge({ section }: { section: { status: string; denied?: boolean } }) {
    if (section.status !== "error") return null
    return section.denied ? (
        <StatusBadge tone="warn">権限不足</StatusBadge>
    ) : (
        <StatusBadge tone="danger">取得不可</StatusBadge>
    )
}

function SectionMessage({ message }: { message?: string }) {
    return <p className="text-[11px] sm:text-xs text-muted-foreground">{message ?? "取得できませんでした"}</p>
}

/** 停止・一部接続の件数バッジ。どちらも無ければ何も出さない */
export function TunnelProblemBadges({ snapshot }: { snapshot: CloudflareStatusSnapshot | null }) {
    const { down, degraded } = countTunnelProblems(snapshot?.tunnels)
    return (
        <>
            {down > 0 && <StatusBadge tone="danger">Tunnel 停止 {down}</StatusBadge>}
            {degraded > 0 && <StatusBadge tone="warn">Tunnel 一部接続 {degraded}</StatusBadge>}
        </>
    )
}

/** 概要のホストカードの見出しに出す、そのホストのトンネルの状態 */
export function HostTunnelBadge({ tunnel }: { tunnel: CloudflareTunnel }) {
    const { tone, label } = TUNNEL_STATE_VIEW[tunnel.status]
    return (
        <StatusBadge tone={tone} withDot className="shrink-0 whitespace-nowrap !text-[9px] sm:!text-[10px]">
            Tunnel {label}
        </StatusBadge>
    )
}

/** ホストタブの指標カードの並びに足す、そのホストのトンネルの状態 */
export function HostTunnelMetricCard({
    tunnel,
    now,
    dimmed,
}: {
    tunnel: CloudflareTunnel
    /** 現在時刻（epoch ミリ秒）。停止してからの経過に使う */
    now: number
    dimmed?: boolean
}) {
    const { tone, label } = TUNNEL_STATE_VIEW[tunnel.status]
    const since =
        tunnel.status === "down" && tunnel.inactiveSince
            ? ` · ${formatAge(Math.max(0, Math.floor((now - Date.parse(tunnel.inactiveSince)) / 1000)))}から`
            : ""

    return (
        <MetricCard
            label="Tunnel"
            value={label}
            valueClassName={tone === "neutral" ? undefined : TEXT_TONES[tone]}
            detail={`${describeConnectors(tunnel)}${since}`}
            alert={tone === "danger" ? "danger" : tone === "warn" ? "warn" : undefined}
            dimmed={dimmed}
        />
    )
}

function TunnelsCard({ section }: { section: CloudflareTunnelsSection }) {
    const { down, degraded } = countTunnelProblems(section)

    return (
        <DashboardCard className="h-full flex flex-col gap-2 px-3 py-3 sm:px-4 sm:py-4">
            <div className="flex items-center justify-between gap-2">
                <span className="text-sm sm:text-base font-bold">Tunnel</span>
                <span className="flex flex-wrap justify-end gap-1">
                    <SectionErrorBadge section={section} />
                    {down > 0 && <StatusBadge tone="danger">停止 {down}</StatusBadge>}
                    {degraded > 0 && <StatusBadge tone="warn">一部接続 {degraded}</StatusBadge>}
                </span>
            </div>

            {section.status !== "ok" ? (
                <SectionMessage message={section.message} />
            ) : section.tunnels.length === 0 ? (
                <SectionMessage message="トンネルはありません" />
            ) : (
                <ul className="divide-y divide-border/60">
                    {section.tunnels.map((tunnel) => {
                        const { tone, label } = TUNNEL_STATE_VIEW[tunnel.status]
                        return (
                            <li key={tunnel.id} className="flex items-center gap-2 py-1.5 text-xs sm:text-sm">
                                <span className="min-w-0 flex-1 truncate font-mono" title={tunnel.name}>
                                    {tunnel.name}
                                </span>
                                <span className="hidden sm:inline shrink-0 font-mono text-[10px] text-muted-foreground">
                                    {describeConnectors(tunnel)}
                                    {tunnel.connectors?.versions.length
                                        ? ` · ${tunnel.connectors.versions.join(", ")}`
                                        : ""}
                                </span>
                                <StatusBadge tone={tone} className="shrink-0">
                                    {label}
                                </StatusBadge>
                            </li>
                        )
                    })}
                </ul>
            )}
            <p className="mt-auto text-[10px] sm:text-[11px] text-muted-foreground">
                名前がホストのID・表示名・ホスト名と一致するトンネルは、そのホストにも出します。「未使用」は一度も接続していないトンネルです。
            </p>
        </DashboardCard>
    )
}

/** 日別のリクエスト数の棒グラフ。5xxの分を赤で重ねる */
function TrafficChart({ days, className }: { days: CloudflareTrafficDay[]; className?: string }) {
    const max = Math.max(1, ...days.map((day) => day.requests))

    return (
        <div className={className}>
            <div className="flex h-full items-end gap-1 border-b border-border" role="img"
                aria-label={`日別のリクエスト数: ${days
                    .map((day) => `${formatCloudflareDate(day.date)} ${formatNumber(day.requests)}件`)
                    .join("、")}`}
            >
                {days.map((day) => (
                    <div
                        key={day.date}
                        className="flex flex-1 flex-col justify-end overflow-hidden rounded-t-sm bg-highlight/70"
                        style={{ height: `${(day.requests / max) * 100}%` }}
                        title={`${formatCloudflareDate(day.date)} ${formatNumber(day.requests)}件・5xx ${formatNumber(day.errors5xx)}件`}
                    >
                        {day.errors5xx > 0 && (
                            <div
                                className="bg-red-400"
                                style={{ height: `${Math.max(2, (day.errors5xx / Math.max(1, day.requests)) * 100)}%` }}
                            />
                        )}
                    </div>
                ))}
            </div>
        </div>
    )
}

function TrafficCard({ section }: { section: CloudflareTrafficSection }) {
    return (
        <DashboardCard className="h-full flex flex-col gap-2 px-3 py-3 sm:px-4 sm:py-4">
            <div className="flex items-center justify-between gap-2">
                <span className="text-sm sm:text-base font-bold">アクセス解析</span>
                <span className="flex gap-1">
                    <SectionErrorBadge section={section} />
                    <StatusBadge tone="neutral">直近{section.days.length || 7}日</StatusBadge>
                </span>
            </div>

            {section.status !== "ok" ? (
                <SectionMessage message={section.message} />
            ) : section.zones.length === 0 ? (
                <SectionMessage message="ドメインはありません" />
            ) : (
                <>
                    <table className="w-full text-xs sm:text-sm">
                        <thead>
                            <tr className="text-[10px] sm:text-[11px] text-muted-foreground">
                                <th className="py-1 text-left font-medium">ドメイン</th>
                                <th className="py-1 text-right font-medium">リクエスト</th>
                                <th className="py-1 text-right font-medium">転送量</th>
                                <th className="py-1 text-right font-medium">エラー率</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border/60 border-t border-border">
                            {section.zones.map((zone) => {
                                const rate = errorRatePercent(zone)
                                return (
                                    <tr key={zone.name}>
                                        <td className="max-w-0 truncate py-1.5 pr-2 font-mono" title={zone.name}>
                                            {zone.name}
                                        </td>
                                        <td className="py-1.5 text-right font-mono">{formatNumber(zone.requests)}</td>
                                        <td className="py-1.5 pl-2 text-right font-mono whitespace-nowrap">
                                            {formatBytes(zone.bytes)}
                                        </td>
                                        <td className={cn("py-1.5 pl-2 text-right font-mono", errorRateClass(rate))}>
                                            {formatErrorRate(rate)}
                                        </td>
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>

                    <div className="mt-2 flex items-baseline justify-between gap-2">
                        <span className="text-xs font-bold">日別のリクエスト（全ドメイン）</span>
                        <span className="text-[10px] text-muted-foreground">日の区切りはUTC（9:00）</span>
                    </div>
                    <TrafficChart days={section.days} className="h-24" />
                    <div className="flex gap-1 text-[10px] text-muted-foreground">
                        {section.days.map((day) => (
                            <span key={day.date} className="flex-1 text-center font-mono">
                                {formatCloudflareDate(day.date)}
                            </span>
                        ))}
                    </div>
                    <p className="text-[10px] sm:text-[11px] text-muted-foreground">
                        エラー率は5xxの割合です（グラフの赤い部分）。今日の分は集計の途中です。
                    </p>
                </>
            )}
        </DashboardCard>
    )
}

/** ホストタブの末尾に出す「Cloudflare」節の中身。取得から切り離してある（画面確認で作り物を渡すため） */
export function CloudflareStatusView({ snapshot }: { snapshot: CloudflareStatusSnapshot | null }) {
    if (snapshot && !isCloudflareStatusConfigured(snapshot)) return null

    return (
        <section id={SECTION_ANCHORS.cloudflareStatus} className="scroll-mt-28 space-y-3 sm:space-y-4">
            <SectionHeading
                title="Cloudflare"
                trailing={
                    snapshot ? (
                        <span className="font-mono text-[10px] sm:text-xs text-muted-foreground">
                            {formatTime(snapshot.fetchedAt)} 取得
                        </span>
                    ) : undefined
                }
            />
            {snapshot ? (
                <div className="grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-[2fr_3fr]">
                    <TunnelsCard section={snapshot.tunnels} />
                    <TrafficCard section={snapshot.traffic} />
                </div>
            ) : (
                <SkeletonGroup label="Cloudflareの状態" className="grid gap-3 sm:grid-cols-2">
                    <SkeletonBar />
                    <SkeletonBar />
                </SkeletonGroup>
            )}
        </section>
    )
}

/** ホストタブの末尾に出す「Cloudflare」節。どちらの欄も未設定なら出さない */
export function CloudflareStatusSection() {
    const { cloudflareStatus } = useDashboardData()
    return <CloudflareStatusView snapshot={cloudflareStatus} />
}

/** 概要のCloudflareパネルの下段。直近7日のアクセスの要点 */
export function CloudflareTrafficCompact({ snapshot }: { snapshot: CloudflareStatusSnapshot }) {
    const { traffic } = snapshot
    if (traffic.status === "unconfigured") return null

    const header = (
        <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-bold">アクセス（直近{traffic.days.length || 7}日）</span>
            {traffic.status === "ok" ? (
                <span className="text-[10px] text-muted-foreground">全ドメイン</span>
            ) : (
                <SectionErrorBadge section={traffic} />
            )}
        </div>
    )

    if (traffic.status !== "ok") {
        return (
            <div className="space-y-1">
                {header}
                <p className="text-[11px] text-muted-foreground">
                    {traffic.denied ? "トークンの権限が不足しています" : "アクセス解析を取得できませんでした"}
                </p>
            </div>
        )
    }

    const totals = trafficTotals(snapshot)
    const rate = errorRatePercent(totals)
    const kpis = [
        { label: "リクエスト", value: formatNumber(totals.requests) },
        { label: "転送量", value: formatBytes(totals.bytes) },
        { label: "エラー率（5xx）", value: formatErrorRate(rate), className: errorRateClass(rate) },
    ]

    return (
        <div className="space-y-1.5">
            {header}
            <div className="grid grid-cols-3 gap-1.5">
                {kpis.map((kpi) => (
                    <div key={kpi.label} className="min-w-0 rounded-lg bg-muted/40 px-2 py-1.5">
                        <div className={cn("truncate font-mono text-sm font-bold", kpi.className)}>{kpi.value}</div>
                        <div className="truncate text-[10px] text-muted-foreground">{kpi.label}</div>
                    </div>
                ))}
            </div>
            <TrafficChart days={traffic.days} className="h-7" />
        </div>
    )
}
