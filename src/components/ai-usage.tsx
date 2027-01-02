"use client"

import { MetaList } from "@/components/meta-list"
import { useCallback, useState } from "react"
import { RefreshCw } from "lucide-react"
import { AiReloginDialog } from "@/components/ai-relogin-dialog"
import { Button } from "@/components/ui/button"

import { useDashboardData } from "@/components/dashboard-data"
import { AiUsageHistory } from "@/components/ai-usage-history"
import { ClaudeApiCredit } from "@/components/claude-api-credit"
import { ClaudeCreditLedger } from "@/components/claude-credit-ledger"
import { DashboardCard } from "@/components/dashboard-card"
import { DeepSeekCard } from "@/components/deepseek-card"
import { Disclosure } from "@/components/disclosure"
import { AccessDenied, SkeletonBar, SkeletonGroup } from "@/components/skeleton"
import { SectionHeading } from "@/components/section-heading"
import { SECTION_ANCHORS } from "@/lib/section-anchors"
import { UsageBar } from "@/components/usage-bar"
import { UsageTrendChart } from "@/components/usage-trend-chart"
import { describeRefreshTokenExpiry } from "@/lib/ai-usage/refresh-token-expiry"
import { formatExpiry, formatRemaining, formatTokens, formatUsd, getElapsedPercent, toDayMarkers } from "@/lib/usage-format"
import type {
    AiProviderCredit,
    AiProviderMeteredUsage,
    AiProviderUsage,
    AiUsageWindow,
    AiWeeklyMultiple,
} from "@/types/ai-usage"

/** サブスク枠と区別が付くよう、クレジット枠の行にはこの補足を添える */
const CREDIT_LABEL = "クレジット枠"
const CREDIT_NOTE = "サブスク外"

/** 制限枠の長さとリセット時刻から、枠のうち何割の時間が過ぎたかを出す */
function getWindowElapsedPercent(usageWindow: AiUsageWindow, now: number): number | null {
    if (!usageWindow.resetsAt || !usageWindow.windowSeconds) return null

    const resetsAtMs = new Date(usageWindow.resetsAt).getTime()
    if (Number.isNaN(resetsAtMs)) return null

    return getElapsedPercent(resetsAtMs - usageWindow.windowSeconds * 1000, resetsAtMs, now)
}

function formatDetectedAt(at: string): string {
    return new Date(at).toLocaleString("ja-JP", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
    })
}

function UsageWindowRow({ window: usageWindow, now }: { window: AiUsageWindow; now: number }) {
    const bar = (
        <UsageBar
            label={usageWindow.label}
            note={usageWindow.note}
            usedPercent={usageWindow.usedPercent}
            elapsedPercent={getWindowElapsedPercent(usageWindow, now)}
            remainingText={usageWindow.resetsAt ? formatRemaining(usageWindow.resetsAt, now) : null}
            markers={toDayMarkers(usageWindow.dayMarks)}
        />
    )

    if (!usageWindow.resetDetectedAt) return bar

    return (
        <>
            {bar}
            <p className="text-[10px] sm:text-xs text-muted-foreground">
                {formatDetectedAt(usageWindow.resetDetectedAt)} にリセットを検知
            </p>
        </>
    )
}

/**
 * サブスクとは別会計のクレジット枠。上限が分かるときは他の枠と同じバーで出し、
 * 分かるのが残高だけのとき（ChatGPT）は割合を推測せず数値だけを出す。
 * サブスク枠と違い経過率は出さない。「経過◯%」は時間の進みでしかなく、
 * Issueで求められた「使用 $X / 上限 $Y」の金額内訳（detailText）のほうが実態を表す（#250）。
 */
/** クレジット枠の残り時間の文言。resetsAtは「リセット」、expiresAtは補充されない「失効」なので分ける */
function creditRemainingText(credit: AiProviderCredit, now: number): string | null {
    if (credit.expiresAt) return formatExpiry(credit.expiresAt, now)
    if (credit.resetsAt) return formatRemaining(credit.resetsAt, now)
    return null
}

function CreditRow({ credit, now }: { credit: AiProviderCredit; now: number }) {
    if (credit.usedPercent !== null) {
        return (
            <UsageBar
                label={CREDIT_LABEL}
                note={CREDIT_NOTE}
                usedPercent={credit.usedPercent}
                valueText={credit.valueText}
                usedText={credit.detailText ?? undefined}
                reservedPercent={credit.reservedPercent}
                remainingText={creditRemainingText(credit, now)}
            />
        )
    }

    return (
        <div className="space-y-1">
            <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs sm:text-sm font-medium">
                    {CREDIT_LABEL}
                    <span className="ml-1 text-[10px] sm:text-xs opacity-70">{CREDIT_NOTE}</span>
                </span>
                <span className="font-mono text-sm sm:text-base font-bold">{credit.valueText}</span>
            </div>
            {credit.detailText && (
                <p className="whitespace-pre-line text-[10px] sm:text-xs text-muted-foreground">{credit.detailText}</p>
            )}
        </div>
    )
}

const WEEK_SECONDS = 7 * 24 * 60 * 60

/** 週間枠が5時間枠の何倍か。記録からの推定なので、根拠はホバーの title に留めて控えめに出す（#523） */
function WeeklyMultipleRow({ estimate }: { estimate: AiWeeklyMultiple }) {
    const { multiple } = estimate
    const basis =
        multiple === null
            ? `週間使用が10%に達すると表示します（いま ${estimate.weeklyPercent}%）`
            : `今週の5時間枠 ${estimate.fiveHourCount}本（合計 ${estimate.fiveHourTotalPercent}%）÷ 週間使用 ${estimate.weeklyPercent}%${
                  estimate.lowerBound ? "。数えきれていない使用があるため実際はこれ以上の可能性" : ""
              }`

    return (
        <p title={basis} className="text-[10px] sm:text-xs text-muted-foreground">
            5時間枠の
            {multiple === null ? "何倍か: 計測中" : `約${multiple}倍${estimate.lowerBound ? "以上" : ""}`}
        </p>
    )
}

function PlanBadge({ plan }: { plan: string | null }) {
    if (!plan) return null

    return (
        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] sm:text-xs font-semibold">
            {plan}
        </span>
    )
}

/** 上限を返さないTypeSafeのような提供元の、実測トークン数・概算金額・呼出回数 */
function MeteredUsage({ usage }: { usage: AiProviderMeteredUsage }) {
    return (
        <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
                <div>
                    <p className="font-mono text-base sm:text-lg font-bold">{formatTokens(usage.last24h.inputTokens)}</p>
                    <p className="text-[10px] sm:text-xs text-muted-foreground">入力トークン（24時間）</p>
                </div>
                <div>
                    <p className="font-mono text-base sm:text-lg font-bold">{formatUsd(usage.last24h.estimatedCostUsd)}</p>
                    <p className="text-[10px] sm:text-xs text-muted-foreground">概算金額（24時間）</p>
                </div>
            </div>
            <MetaList
                className="border-t border-border pt-2 text-[10px] sm:text-xs text-muted-foreground"
                items={[
                    `24時間 ${usage.last24h.calls.toLocaleString("ja-JP")}回`,
                    `直近7日 ${formatTokens(usage.last7d.inputTokens)} トークン`,
                    `直近7日 ${formatUsd(usage.last7d.estimatedCostUsd)}`,
                ]}
            />
            {usage.features.length > 0 && (
                <ul className="space-y-1 border-t border-border pt-2 text-[10px] sm:text-xs text-muted-foreground">
                    {usage.features.map((feature) => (
                        <li key={feature.label} className="flex items-baseline justify-between gap-2">
                            <span className="min-w-0 truncate">{feature.label}</span>
                            <span className="shrink-0 font-mono">
                                <span className="mr-3">{formatTokens(feature.last24h.inputTokens)}</span>
                                {formatUsd(feature.last24h.estimatedCostUsd)}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {usage.missingApps && (
                <p className="text-[10px] sm:text-xs text-amber-400">
                    {usage.missingApps.join("、")}は取得できないため、含まれていない可能性があります
                </p>
            )}
        </div>
    )
}

function ProviderCard({ provider, now, isAdmin }: { provider: AiProviderUsage; now: number; isAdmin: boolean }) {
    const expiryNotice = describeRefreshTokenExpiry(provider.refreshTokenExpiresAt, now)
    const reloginProvider = provider.id === "claude" || provider.id === "chatgpt" ? provider.id : null
    const canRelogin = isAdmin && reloginProvider !== null
    // 失効が近い・切れたときは目立たせ、普段はカードの末尾に控えめに置く（#700）
    const urgent = Boolean(expiryNotice || provider.needsRelogin)
    // ダイアログは差し替え後に注記が消えても閉じないよう、ボタンの位置と切り離して持つ
    const [reloginOpen, setReloginOpen] = useState(false)
    const closeRelogin = useCallback(() => setReloginOpen(false), [])

    const hasHistory = Boolean(provider.windowHistory?.length)
    const hasCredit = Boolean(provider.apiCredit || provider.credit)
    const hasQuietRelogin = canRelogin && !urgent
    const hasDetails = hasHistory || hasCredit || hasQuietRelogin
    const detailsLabel =
        [hasHistory && "枠の使い切り", hasCredit && "クレジット"].filter(Boolean).join("と") || "再ログイン"

    // クレジット枠は、上限の無いTypeSafeでは主な情報なので畳まず、使用量のほうを畳む（#843）
    const creditOpen = provider.id === "typesafe"

    const creditBlock = hasCredit && (
        <div className="space-y-2 border-t border-border pt-2.5">
            {provider.apiCredit && (
                <div className={provider.credit ? "pb-2" : undefined}>
                    <ClaudeApiCredit apiCredit={provider.apiCredit} now={now} />
                </div>
            )}
            {provider.credit && <CreditRow credit={provider.credit} now={now} />}
            {provider.credit?.ledger &&
                (provider.id === "typesafe" ? (
                    <ClaudeCreditLedger
                        ledger={provider.credit.ledger}
                        endpoint="/api/ai-usage/typesafe-credits"
                        balanceHint="Jevの購入クレジットの残り。USD"
                    />
                ) : (
                    <ClaudeCreditLedger ledger={provider.credit.ledger} />
                ))}
        </div>
    )

    const details = (
        <>
            {provider.windowHistory && <AiUsageHistory history={provider.windowHistory} now={now} />}

            {!creditOpen && creditBlock}

            {hasQuietRelogin && (
                <div className="flex justify-end border-t border-border pt-1.5">
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        onClick={() => setReloginOpen(true)}
                    >
                        <RefreshCw aria-hidden />
                        再ログイン
                    </Button>
                </div>
            )}
        </>
    )

    return (
        <DashboardCard className="flex flex-col gap-3 px-3 py-3 sm:px-4 sm:py-4">
            <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-sm sm:text-base font-bold">{provider.name}</span>
                <PlanBadge plan={provider.plan} />
            </div>

            {provider.metered ? null : provider.windows.length > 0 ? (
                <div className="space-y-3">
                    {provider.windows.map((usageWindow, index) => (
                        <div key={`${usageWindow.label}-${usageWindow.note ?? ""}-${index}`} className="space-y-1">
                            <UsageWindowRow window={usageWindow} now={now} />
                            {provider.weeklyMultiple &&
                                usageWindow.windowSeconds === WEEK_SECONDS &&
                                !usageWindow.note && <WeeklyMultipleRow estimate={provider.weeklyMultiple} />}
                        </div>
                    ))}
                </div>
            ) : provider.denied ? (
                <AccessDenied reason={provider.message} />
            ) : (
                <p className="text-[11px] sm:text-xs text-muted-foreground">
                    {provider.message ?? "使用状況を取得できませんでした"}
                </p>
            )}

            {(expiryNotice || (canRelogin && urgent)) && (
                <div className="space-y-2 rounded-lg border border-amber-400/40 px-3 py-2.5">
                    <p role="status" className="text-[11px] sm:text-xs text-amber-400">
                        {expiryNotice ?? "認証が切れています。再ログインすると取得を再開します"}
                    </p>
                    {canRelogin && (
                        <Button type="button" size="sm" className="w-full" onClick={() => setReloginOpen(true)}>
                            {provider.name}に再ログイン
                        </Button>
                    )}
                </div>
            )}

            {creditOpen && creditBlock}

            {provider.metered ? (
                <Disclosure label="使用量の推移">
                    <MeteredUsage usage={provider.metered} />
                    {provider.metered.trendMissingApps && (
                        <p className="text-[10px] sm:text-xs text-muted-foreground">
                            推移のグラフは{provider.metered.trendMissingApps.join("、")}の分を含みません
                        </p>
                    )}
                    <UsageTrendChart trend={provider.metered.trend} metric="inputTokens" now={now} />
                </Disclosure>
            ) : (
                !creditOpen && hasDetails && <Disclosure label={detailsLabel}>{details}</Disclosure>
            )}

            {reloginOpen && reloginProvider && (
                <AiReloginDialog provider={reloginProvider} name={provider.name} onClose={closeRelogin} />
            )}
        </DashboardCard>
    )
}

export function AiUsage({ isAdmin = false }: { isAdmin?: boolean }) {
    const { aiUsage: snapshot, now } = useDashboardData()

    if (!snapshot) {
        return (
            <section id={SECTION_ANCHORS.aiUsage} className="scroll-mt-28 space-y-3 sm:space-y-4">
                <SectionHeading title="AI Usage" />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                    {[0, 1].map((index) => (
                        <DashboardCard key={index} className="px-3 py-3 sm:px-4 sm:py-4">
                            <SkeletonGroup label="AI使用状況" className="space-y-3">
                                <SkeletonBar />
                                <SkeletonBar />
                            </SkeletonGroup>
                        </DashboardCard>
                    ))}
                </div>
            </section>
        )
    }

    return (
        <section id={SECTION_ANCHORS.aiUsage} className="scroll-mt-28 space-y-3 sm:space-y-4">
            <SectionHeading
                title="AI Usage"
                trailing={
                    <span className="text-xs font-mono text-muted-foreground truncate">
                        {new Date(snapshot.fetchedAt).toLocaleTimeString("ja-JP", {
                            hour: "2-digit",
                            minute: "2-digit",
                        })}{" "}
                        時点
                    </span>
                }
            />

            {/* 片方の詳細を開いたときに隣のカードが伸びないよう、高さは揃えない */}
            <div className="grid grid-cols-1 sm:grid-cols-2 items-start gap-3 sm:gap-4">
                {/* Antigravityは提供元の並びに混ざらないが、ほかのエージェントの続き（TypeSafeの上）に置く */}
                {snapshot.providers
                    .filter((provider) => provider.id !== "typesafe")
                    .concat(snapshot.antigravity ?? [])
                    .concat(
                        snapshot.providers.filter(
                            (provider) => provider.id === "typesafe" && provider.status !== "unconfigured"
                        )
                    )
                    .map((provider) => (
                        <ProviderCard key={provider.id} provider={provider} now={now} isAdmin={isAdmin} />
                    ))}
                {snapshot.deepseek && <DeepSeekCard usage={snapshot.deepseek} now={now} />}
            </div>
        </section>
    )
}
