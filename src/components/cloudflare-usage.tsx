"use client"

import { DashboardCard } from "@/components/dashboard-card"
import { useDashboardData } from "@/components/dashboard-data"
import { AccessDenied, SkeletonBar, SkeletonGroup } from "@/components/skeleton"
import { SectionHeading } from "@/components/section-heading"
import { StatusBadge, type StatusTone } from "@/components/status-badge"
import { UsageBar } from "@/components/usage-bar"
import {
    CLOUDFLARE_DAILY_METRICS,
    CLOUDFLARE_STORAGE_LIMIT_BYTES,
    CLOUDFLARE_WARN_PERCENT,
    cloudflarePeakNote,
    dayPeak,
    formatCloudflareDate,
    formatCloudflarePercent,
    nextCloudflareReset,
    summarizeCloudflare,
    type CloudflareSummary,
    type CloudflareVerdict,
} from "@/lib/cloudflare-usage-format"
import { SECTION_ANCHORS } from "@/lib/section-anchors"
import { formatRemaining } from "@/lib/usage-format"
import { cn } from "@/lib/utils"
import type { CloudflareUsageSnapshot } from "@/types/cloudflare-usage"

const VERDICTS: Record<CloudflareVerdict, { tone: StatusTone; label: string }> = {
    ok: { tone: "ok", label: "無料枠内" },
    warn: { tone: "warn", label: "注意" },
    over: { tone: "danger", label: "超過" },
    unknown: { tone: "neutral", label: "一部 取得不可" },
}

/** Worker別の内訳に並べる件数。超えた分は件数だけ出す */
const MAX_LISTED_WORKERS = 5

function formatNumber(value: number): string {
    return value.toLocaleString("ja-JP", { maximumFractionDigits: 0 })
}

function formatTime(value: string): string {
    return new Date(value).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })
}

function CardHeader({ title, children }: { title: string; children?: React.ReactNode }) {
    return (
        <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-sm sm:text-base font-bold">{title}</span>
            {children}
        </div>
    )
}

function QuotaBar({
    label,
    used,
    limit,
    usedText,
    remainingText,
}: {
    label: string
    used: number | null
    limit: number
    usedText: (used: number) => string
    remainingText?: string
}) {
    if (used === null) {
        return (
            <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs sm:text-sm font-medium">{label}</span>
                <span className="text-[11px] sm:text-xs text-destructive">取得不可</span>
            </div>
        )
    }

    const percent = (used / limit) * 100

    return (
        <UsageBar
            label={label}
            usedPercent={Math.min(100, percent)}
            valueText={percent >= 100 ? "超過" : `残り ${Math.floor(100 - percent)}%`}
            usedText={usedText(used)}
            remainingText={remainingText}
        />
    )
}

function TodayCard({ snapshot, now }: { snapshot: CloudflareUsageSnapshot; now: number }) {
    const today = snapshot.days.at(-1)

    return (
        <DashboardCard className="h-full flex flex-col gap-3 px-3 py-3 sm:px-4 sm:py-4">
            <CardHeader title="今日の無料枠">
                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] sm:text-xs font-semibold">
                    毎日 9:00 にリセット
                </span>
            </CardHeader>

            {CLOUDFLARE_DAILY_METRICS.map(({ key, label, limit, unit }, index) => (
                <QuotaBar
                    key={key}
                    label={label}
                    used={today?.values[key] ?? null}
                    limit={limit}
                    usedText={(used) => `使用 ${formatNumber(used)} / ${formatNumber(limit)} ${unit}`}
                    remainingText={
                        index === 0
                            ? (formatRemaining(nextCloudflareReset(now), now) ?? undefined)
                            : key === "doRequests"
                              ? "実数（課金の換算前）"
                              : undefined
                    }
                />
            ))}
            <QuotaBar
                label="DO 保存容量（累計）"
                used={snapshot.storageBytes}
                limit={CLOUDFLARE_STORAGE_LIMIT_BYTES}
                usedText={(used) => `使用 ${(used / 1_000_000_000).toFixed(2)} / 5 GB`}
                remainingText="リセットなし"
            />
        </DashboardCard>
    )
}

function barColor(percent: number): string {
    if (percent >= 100) return "bg-red-400"
    if (percent >= CLOUDFLARE_WARN_PERCENT) return "bg-amber-400"
    return "bg-status-ok"
}

function HistoryChart({ snapshot }: { snapshot: CloudflareUsageSnapshot }) {
    const first = snapshot.days[0]
    const last = snapshot.days.at(-1)

    return (
        <div>
            <div className="relative mt-4 h-28 border-b border-border">
                <span className="absolute inset-x-0 top-0 border-t border-dashed border-red-400">
                    <span className="absolute -top-4 right-0 text-[10px] text-muted-foreground">無料枠 100%</span>
                </span>
                <span className="absolute inset-x-0 top-1/2 border-t border-dashed border-border">
                    <span className="absolute -top-4 right-0 text-[10px] text-muted-foreground">50%</span>
                </span>
                <div className="flex h-full items-end gap-0.5">
                    {snapshot.days.map((day) => {
                        const peak = dayPeak(day)
                        const text = peak
                            ? `${formatCloudflareDate(day.date)} ${peak.label} ${formatCloudflarePercent(peak.percent)}`
                            : `${formatCloudflareDate(day.date)} 取得不可`
                        return (
                            <span key={day.date} title={text} className="flex h-full flex-1 items-end">
                                <span
                                    className={cn("block w-full rounded-t-[3px]", peak && barColor(peak.percent))}
                                    style={{
                                        height: peak ? `max(1px, ${Math.min(100, peak.percent)}%)` : 0,
                                    }}
                                />
                            </span>
                        )
                    })}
                </div>
            </div>
            {first && last && (
                <div className="mt-1 flex justify-between text-[10px] sm:text-xs text-muted-foreground">
                    <span>{formatCloudflareDate(first.date)}</span>
                    <span>{formatCloudflareDate(last.date)}（今日）</span>
                </div>
            )}
        </div>
    )
}

function WorkerBreakdown({ snapshot }: { snapshot: CloudflareUsageSnapshot }) {
    const { workers } = snapshot
    if (workers === null) {
        return <p className="text-[11px] sm:text-xs text-destructive">Worker別の内訳は取得不可</p>
    }
    if (workers.length === 0) {
        return <p className="text-[11px] sm:text-xs text-muted-foreground">この期間のリクエストはありません</p>
    }

    const largest = workers[0].requests
    const hidden = workers.length - MAX_LISTED_WORKERS

    return (
        <ul className="space-y-1 text-[10px] sm:text-xs">
            {workers.slice(0, MAX_LISTED_WORKERS).map((worker) => (
                <li key={worker.name} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{worker.name}</span>
                    <span className="flex h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted sm:w-20">
                        <span
                            className="block h-full bg-status-ok"
                            style={{ width: `${largest > 0 ? (worker.requests / largest) * 100 : 0}%` }}
                        />
                    </span>
                    <span className="w-20 shrink-0 whitespace-nowrap text-right font-mono">
                        {formatNumber(worker.requests)}件
                    </span>
                </li>
            ))}
            {hidden > 0 && <li className="text-muted-foreground">ほか {hidden} 件のWorker</li>}
        </ul>
    )
}

function HistoryCard({ snapshot, summary }: { snapshot: CloudflareUsageSnapshot; summary: CloudflareSummary }) {
    return (
        <DashboardCard className="h-full flex flex-col gap-3 px-3 py-3 sm:px-4 sm:py-4">
            <CardHeader title={`過去${snapshot.days.length}日`}>
                <StatusBadge tone={summary.overDays > 0 ? "danger" : summary.partial ? "neutral" : "ok"}>
                    超過 {summary.overDays}日
                </StatusBadge>
            </CardHeader>

            {summary.max && summary.max.percent > 0 && (
                <div className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 text-xs sm:text-sm">
                        <span className="mr-3">最も使った日 {formatCloudflareDate(summary.max.date)}</span>
                        {summary.max.label}
                    </span>
                    <span className="whitespace-nowrap font-mono text-sm sm:text-base font-bold">
                        最大 {formatCloudflarePercent(summary.max.percent)}
                    </span>
                </div>
            )}
            <p className="text-[10px] sm:text-xs text-muted-foreground">
                棒は、その日いちばん枠に近かった項目の使用率
            </p>

            <HistoryChart snapshot={snapshot} />

            <div className="border-t border-border pt-2 text-[10px] sm:text-xs text-muted-foreground">
                Worker別のリクエスト（{snapshot.days.length}日の合計）
            </div>
            <WorkerBreakdown snapshot={snapshot} />

            <p className="mt-auto border-t border-border pt-2 text-[10px] sm:text-xs text-muted-foreground">
                超過した項目はリセットまでエラーになります。値は概算です。
            </p>
        </DashboardCard>
    )
}

/** 「アプリ」タブのCloudflare欄（#812）。取得から切り離してあり、作り物の値でも描画できる */
export function CloudflareUsageView({
    snapshot,
    now,
}: {
    snapshot: CloudflareUsageSnapshot | null
    now: number
}) {
    // 未設定のときは、使わない環境でカードが出続けないようセクションごと隠す
    if (snapshot?.status === "unconfigured") return null

    return (
        <section id={SECTION_ANCHORS.cloudflareUsage} className="scroll-mt-28 space-y-3 sm:space-y-4">
            <SectionHeading
                title="Cloudflare"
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
                    <SkeletonGroup label="Cloudflareの使用量" className="space-y-3">
                        <SkeletonBar />
                        <SkeletonBar />
                    </SkeletonGroup>
                </DashboardCard>
            ) : snapshot.status === "error" ? (
                <DashboardCard className="px-3 py-3 sm:px-4 sm:py-4">
                    {snapshot.denied ? (
                        <AccessDenied reason={snapshot.message} />
                    ) : (
                        <p className="text-[11px] sm:text-xs text-muted-foreground">
                            {snapshot.message ?? "使用量を取得できませんでした"}
                        </p>
                    )}
                </DashboardCard>
            ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                    <TodayCard snapshot={snapshot} now={now} />
                    <HistoryCard snapshot={snapshot} summary={summarizeCloudflare(snapshot)} />
                </div>
            )}
        </section>
    )
}

export function CloudflareUsage() {
    const { cloudflareUsage, now } = useDashboardData()
    return <CloudflareUsageView snapshot={cloudflareUsage} now={now} />
}

/** 概要カードの見出しに並べる判定 */
export function CloudflareVerdictBadge({ snapshot }: { snapshot: CloudflareUsageSnapshot | null }) {
    if (snapshot?.status === "error") return <StatusBadge tone="danger">取得不可</StatusBadge>
    if (snapshot?.status !== "ok") return null

    const { tone, label } = VERDICTS[summarizeCloudflare(snapshot).verdict]
    return <StatusBadge tone={tone}>{label}</StatusBadge>
}

/** 概要カードの中身。今日と期間内の最大だけを出す */
export function CloudflareUsageCompact({ snapshot }: { snapshot: CloudflareUsageSnapshot }) {
    if (snapshot.status !== "ok") {
        return <p className="text-[11px] text-muted-foreground">{snapshot.message}</p>
    }

    const { today, max, partial } = summarizeCloudflare(snapshot)
    const rows = [
        { label: "今日", peak: today, note: today?.label },
        {
            label: `${snapshot.days.length}日の最大`,
            peak: max,
            note: max ? `${formatCloudflareDate(max.date)}（${max.label}）` : undefined,
        },
    ]

    return (
        <div className="space-y-2">
            {rows.map(({ label, peak, note }) =>
                peak ? (
                    <UsageBar
                        key={label}
                        label={label}
                        usedPercent={Math.min(100, peak.percent)}
                        valueText={formatCloudflarePercent(peak.percent)}
                        usedText={cloudflarePeakNote(peak.percent, note, partial)}
                    />
                ) : (
                    <p key={label} className="text-[11px] text-destructive">
                        {label} 取得不可
                    </p>
                )
            )}
        </div>
    )
}
