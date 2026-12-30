"use client"

import { DashboardCard } from "@/components/dashboard-card"
import { useDashboardData } from "@/components/dashboard-data"
import { AccessDenied, SkeletonBar, SkeletonGroup } from "@/components/skeleton"
import { SectionHeading } from "@/components/section-heading"
import { StatusBadge, type StatusTone } from "@/components/status-badge"
import { UsageBar } from "@/components/usage-bar"
import { formatCloudflareDate as formatDate, formatCloudflarePercent as formatPercent } from "@/lib/cloudflare-usage-format"
import {
    googleDailyTotals,
    googlePeak,
    googleProjectTotals,
    googleUsageRows,
    googleVerdict,
    nextGoogleReset,
    type GoogleUsageRow,
    type GoogleVerdict,
} from "@/lib/google-usage-format"
import { SECTION_ANCHORS } from "@/lib/section-anchors"
import { formatRemaining } from "@/lib/usage-format"
import type { GoogleUsageSnapshot } from "@/types/google-usage"

const VERDICTS: Record<GoogleVerdict, { tone: StatusTone; label: string }> = {
    ok: { tone: "ok", label: "無料枠内" },
    warn: { tone: "warn", label: "注意" },
    over: { tone: "danger", label: "超過" },
    unknown: { tone: "neutral", label: "上限未登録あり" },
}

function formatNumber(value: number): string {
    return value.toLocaleString("ja-JP", { maximumFractionDigits: 0 })
}

function formatTime(value: string): string {
    return new Date(value).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })
}

function QuotaRow({ row, remainingText }: { row: GoogleUsageRow; remainingText?: string }) {
    if (row.limit === null || row.percent === null) {
        return (
            <div className="flex items-baseline justify-between gap-2 text-xs sm:text-sm">
                <span className="min-w-0 break-words font-medium">{row.label}</span>
                <span className="shrink-0 text-right">
                    <span className="font-mono">{formatNumber(row.used)}回</span>
                    <span className="ml-2 text-[10px] sm:text-xs text-muted-foreground">上限未登録</span>
                </span>
            </div>
        )
    }

    return (
        <UsageBar
            label={row.label}
            usedPercent={Math.min(100, row.percent)}
            valueText={row.percent >= 100 ? "超過" : `残り ${formatNumber(row.limit - row.used)}回`}
            usedText={`使用 ${formatNumber(row.used)} / ${formatNumber(row.limit)} 回`}
            remainingText={remainingText}
        />
    )
}

function MonthCard({ snapshot, now }: { snapshot: GoogleUsageSnapshot; now: number }) {
    const rows = googleUsageRows(snapshot)
    const { tone, label } = VERDICTS[googleVerdict(rows)]

    return (
        <DashboardCard className="h-full flex flex-col gap-3 px-3 py-3 sm:px-4 sm:py-4">
            <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-sm sm:text-base font-bold">今月の無料枠</span>
                <StatusBadge tone={tone}>{label}</StatusBadge>
            </div>
            {rows.map((row, index) => (
                <QuotaRow
                    key={row.key}
                    row={row}
                    remainingText={index === 0 ? (formatRemaining(nextGoogleReset(now), now) ?? undefined) : undefined}
                />
            ))}
            <p className="mt-auto border-t border-border pt-2 text-[10px] sm:text-xs text-muted-foreground">
                失敗した呼び出しも含む回数です。請求の回数とは異なることがあります。
            </p>
        </DashboardCard>
    )
}

function HistoryCard({ snapshot }: { snapshot: GoogleUsageSnapshot }) {
    const daily = googleDailyTotals(snapshot)
    const largest = Math.max(0, ...daily.map((day) => day.requests))
    const projects = googleProjectTotals(snapshot)
    const largestProject = projects[0]?.requests ?? 0

    return (
        <DashboardCard className="h-full flex flex-col gap-3 px-3 py-3 sm:px-4 sm:py-4">
            <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm sm:text-base font-bold">過去{daily.length}日</span>
                <span className="font-mono text-xs sm:text-sm">1日の最大 {formatNumber(largest)}回</span>
            </div>

            <div>
                <div className="flex h-28 items-end gap-0.5 border-b border-border">
                    {daily.map((day) => (
                        <span
                            key={day.date}
                            title={`${formatDate(day.date)} ${formatNumber(day.requests)}回`}
                            className="flex h-full flex-1 items-end"
                        >
                            <span
                                className="block w-full rounded-t-[3px] bg-status-ok"
                                style={{
                                    height: day.requests > 0 ? `max(1px, ${(day.requests / largest) * 100}%)` : 0,
                                }}
                            />
                        </span>
                    ))}
                </div>
                {daily.length > 0 && (
                    <div className="mt-1 flex justify-between text-[10px] sm:text-xs text-muted-foreground">
                        <span>{formatDate(daily[0].date)}</span>
                        <span>{formatDate(daily[daily.length - 1].date)}（太平洋時間の今日）</span>
                    </div>
                )}
            </div>

            <div className="border-t border-border pt-2 text-[10px] sm:text-xs text-muted-foreground">
                アプリ別（今月）
            </div>
            {projects.length === 0 ? (
                <p className="text-[11px] sm:text-xs text-muted-foreground">今月の呼び出しはありません</p>
            ) : (
                <ul className="space-y-1 text-[10px] sm:text-xs">
                    {projects.map(({ projectId, requests }) => (
                        <li key={projectId} className="flex items-center gap-2">
                            <span className="min-w-0 flex-1 truncate">{projectId}</span>
                            <span className="flex h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted sm:w-20">
                                <span
                                    className="block h-full bg-status-ok"
                                    style={{ width: `${(requests / largestProject) * 100}%` }}
                                />
                            </span>
                            <span className="w-20 shrink-0 whitespace-nowrap text-right font-mono">
                                {formatNumber(requests)}回
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            <p className="mt-auto border-t border-border pt-2 text-[10px] sm:text-xs text-muted-foreground">
                {snapshot.projectIds.length > 0
                    ? `集計できたプロジェクト: ${snapshot.projectIds.join("、")}`
                    : "この期間に呼び出しのあったプロジェクトはありません"}
            </p>
        </DashboardCard>
    )
}

/** 「アプリ」タブのGoogle API欄（#869）。取得から切り離してあり、作り物の値でも描画できる */
export function GoogleUsageView({ snapshot, now }: { snapshot: GoogleUsageSnapshot | null; now: number }) {
    // 未設定のときは、使わない環境でカードが出続けないようセクションごと隠す
    if (snapshot?.status === "unconfigured") return null

    return (
        <section id={SECTION_ANCHORS.googleUsage} className="scroll-mt-28 space-y-3 sm:space-y-4">
            <SectionHeading
                title="Google API"
                trailing={
                    snapshot && (
                        <span className="text-xs font-mono text-muted-foreground truncate">
                            {formatTime(snapshot.fetchedAt)} 時点
                        </span>
                    )
                }
            />

            {!snapshot ? (
                <DashboardCard className="px-3 py-3 sm:px-4 sm:py-4">
                    <SkeletonGroup label="Google APIの使用量" className="space-y-3">
                        <SkeletonBar />
                        <SkeletonBar />
                    </SkeletonGroup>
                </DashboardCard>
            ) : snapshot.status === "error" ? (
                <DashboardCard className="space-y-2 px-3 py-3 sm:px-4 sm:py-4">
                    <StatusBadge tone="danger">取得不可</StatusBadge>
                    {snapshot.denied ? (
                        <AccessDenied reason={snapshot.message} />
                    ) : (
                        <p className="text-[11px] sm:text-xs text-muted-foreground">{snapshot.message}</p>
                    )}
                </DashboardCard>
            ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                    <MonthCard snapshot={snapshot} now={now} />
                    <HistoryCard snapshot={snapshot} />
                </div>
            )}
        </section>
    )
}

export function GoogleUsage() {
    const { googleUsage, now } = useDashboardData()
    return <GoogleUsageView snapshot={googleUsage} now={now} />
}

/** 概要カードの見出しに並べる判定 */
export function GoogleVerdictBadge({ snapshot }: { snapshot: GoogleUsageSnapshot | null }) {
    if (snapshot?.status === "error") return <StatusBadge tone="danger">取得不可</StatusBadge>
    if (snapshot?.status !== "ok") return null

    const { tone, label } = VERDICTS[googleVerdict(googleUsageRows(snapshot))]
    return <StatusBadge tone={tone}>{label}</StatusBadge>
}

/** 概要カードの中身。いちばん枠に近いAPIだけを出す */
export function GoogleUsageCompact({ snapshot }: { snapshot: GoogleUsageSnapshot }) {
    if (snapshot.status !== "ok") {
        return <p className="text-[11px] text-muted-foreground">{snapshot.message}</p>
    }

    const peak = googlePeak(googleUsageRows(snapshot))
    if (!peak) return null
    return (
        <UsageBar
            label="今月"
            usedPercent={Math.min(100, peak.percent)}
            valueText={formatPercent(peak.percent)}
            usedText={peak.used > 0 ? `${peak.label} ${formatNumber(peak.used)} / ${formatNumber(peak.limit)} 回` : "使用なし"}
        />
    )
}
