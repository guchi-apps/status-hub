"use client"

import { MetaList } from "@/components/meta-list"
import { useState } from "react"
import { useDashboardData } from "@/components/dashboard-data"
import { CSRF_HEADERS } from "@/lib/csrf-headers"
import { formatAge, formatUptime } from "@/lib/host-stats/format"
import { cn } from "@/lib/utils"
import type { HostRebootMode, HostStatsHostView, HostStatsRebootRun } from "@/types/host-stats"

const BUTTON_CLASS =
    "rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
const PRIMARY_BUTTON_CLASS = cn(BUTTON_CLASS, "border-primary bg-primary font-semibold text-primary-foreground hover:bg-primary/90")
const PLAIN_BUTTON_CLASS = cn(BUTTON_CLASS, "border-border bg-muted text-foreground hover:bg-accent")
const DANGER_OUTLINE_CLASS = cn(BUTTON_CLASS, "border-red-800/80 bg-transparent text-red-300 hover:bg-red-950/50")
const DANGER_BUTTON_CLASS = cn(BUTTON_CLASS, "border-red-500 bg-red-500 font-semibold text-white hover:bg-red-500/90")

const TIME_FORMAT = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tokyo" })

function ageText(iso: string | number | undefined, now: number): string | undefined {
    const time = typeof iso === "number" ? iso : iso ? Date.parse(iso) : Number.NaN
    return Number.isNaN(time) ? undefined : formatAge(Math.max(0, Math.floor((now - time) / 1000)))
}

/** 「7日後」「3時間後」のような残り時間 */
function untilText(time: number, now: number): string {
    const seconds = Math.max(0, Math.floor((time - now) / 1000))
    if (seconds < 3600) return `${Math.max(1, Math.floor(seconds / 60))}分後`
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}時間後`
    return `${Math.ceil(seconds / 86400)}日後`
}

function LastRun({ run, now }: { run: HostStatsRebootRun; now: number }) {
    if (run.status === "rebooting") return null
    const failed = run.status === "failed"
    const finished = run.finishedAt ? Date.parse(run.finishedAt) : Number.NaN
    const via = run.mode === "auto" ? "予約から" : "今すぐ"
    const text = failed
        ? `前回の再起動は失敗${run.message ? `（${run.message}）` : ""}`
        : `前回 ${Number.isNaN(finished) ? "" : `${TIME_FORMAT.format(finished)} に`}再起動（${via}）`
    const age = ageText(run.finishedAt, now)

    return (
        <p className={cn("text-[11px] [overflow-wrap:anywhere]", failed ? "text-red-400" : "text-status-ok")}>
            {failed ? "✕ " : "✓ "}
            {text}
            {age && <span className="ml-3">{age}</span>}
        </p>
    )
}

function Condition({ label, ok, okText, ngText }: { label: string; ok: boolean; okText: string; ngText: string }) {
    return (
        <li className="flex justify-between gap-3">
            <span className="text-muted-foreground">{label}</span>
            <span className={cn("text-right", ok ? "text-status-ok" : "text-amber-300")}>{ok ? `✓ ${okText}` : `… ${ngText}`}</span>
        </li>
    )
}

/**
 * 再起動（#746）。「稼働システム」の詳細に出す。
 *
 * エージェントが `reboot` を送ってくるホストだけに出す（呼び出し側で判定）。ボタンは管理者だけ。
 * 「安全なときに再起動」は予約で、条件がそろったかはホストのエージェントが毎分判定する。
 * 「今すぐ…」は確認を挟み、条件を待たずに再起動する。
 */
export function HostReboot({ host, isAdmin }: { host: HostStatsHostView; isAdmin: boolean }) {
    const { now, refreshHostStats } = useDashboardData()
    const [confirming, setConfirming] = useState(false)
    const [sending, setSending] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const reboot = host.latest.reboot
    if (!reboot) return null

    const required = host.latest.maintenance?.rebootRequired === true
    const pending = host.rebootPending
    const run = reboot.lastRun
    const rebooting = pending?.started === true || run?.status === "rebooting"
    const reserved = !rebooting && pending?.mode === "auto"
    const queuedNow = !rebooting && pending?.mode === "now"
    const { conditions } = reboot
    const users = host.latest.sessions?.users ?? []

    const heading = rebooting
        ? "再起動しています"
        : reserved
          ? "再起動を予約しています"
          : queuedNow
            ? "再起動を依頼しています"
            : required
              ? "再起動が必要です"
              : "再起動は不要です"

    const since = ageText(reboot.requiredSince, now)
    const notes = rebooting
        ? [run?.startedAt ? `${TIME_FORMAT.format(Date.parse(run.startedAt))} に開始` : null, "戻ると次の受信で結果が出ます"]
        : reserved && pending
          ? [
                "条件がそろった時点で再起動します",
                `予約 ${ageText(pending.requestedAt, now)}`,
                `期限 ${untilText(pending.expiresAt, now)}`,
            ]
          : [required && since ? `${since}から再起動待ち` : null, `稼働 ${formatUptime(host.latest.uptimeSeconds)}`]

    async function send(method: "POST" | "DELETE", mode?: HostRebootMode) {
        setConfirming(false)
        setError(null)
        setSending(true)
        try {
            const response = await fetch("/api/host-reboot", {
                method,
                headers: { "Content-Type": "application/json", ...CSRF_HEADERS },
                body: JSON.stringify(mode ? { hostId: host.id, mode } : { hostId: host.id }),
            })
            if (!response.ok) {
                const body = (await response.json().catch(() => null)) as { error?: string } | null
                throw new Error(body?.error ?? `HTTP ${response.status}`)
            }
            await refreshHostStats()
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "依頼を送れませんでした")
        } finally {
            setSending(false)
        }
    }

    const canRequest = isAdmin && required && host.online && !rebooting && !queuedNow && !sending
    const showConditions = required && !rebooting

    return (
        <div className="space-y-2.5 rounded-lg border border-border px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <div className="min-w-0">
                    <p className="text-[13px] font-semibold">{heading}</p>
                    <MetaList items={notes} className="mt-0.5 text-[11px] text-muted-foreground" />
                </div>
                {rebooting || queuedNow || sending ? (
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-sky-300" role="status">
                        <span
                            aria-hidden
                            className="inline-block size-2.5 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none"
                        />
                        {sending ? "送信しています…" : rebooting ? "再起動中…" : "実行待ち（次の送信で再起動）"}
                    </span>
                ) : (
                    canRequest && (
                        <div className="flex flex-wrap gap-1.5">
                            {reserved ? (
                                <button type="button" className={DANGER_OUTLINE_CLASS} onClick={() => void send("DELETE")}>
                                    予約を取り消す
                                </button>
                            ) : (
                                <button type="button" className={PRIMARY_BUTTON_CLASS} onClick={() => void send("POST", "auto")}>
                                    安全なときに再起動
                                </button>
                            )}
                            <button
                                type="button"
                                className={PLAIN_BUTTON_CLASS}
                                disabled={confirming}
                                onClick={() => {
                                    setError(null)
                                    setConfirming(true)
                                }}
                            >
                                今すぐ…
                            </button>
                        </div>
                    )
                )}
            </div>

            {confirming && canRequest && (
                <div
                    role="alertdialog"
                    aria-label="今すぐ再起動の確認"
                    className="space-y-2 rounded-md border border-red-800/70 bg-red-950/40 px-3 py-2 text-xs leading-relaxed"
                >
                    <p>
                        {host.label}を今すぐ再起動します。
                        <strong>この上で動くアプリ・データベース・Webサーバーが数分止まり</strong>
                        {conditions.logins > 0 &&
                            `、ログイン中の${conditions.logins}件${users.length > 0 ? `（${users.join("、")}）` : ""}は切断されます`}
                        {conditions.tmuxBusy ? (
                            <>
                                。<strong>tmuxで作業中の{conditions.tmuxBusy}セッションは打ち切られます</strong>
                            </>
                        ) : null}
                        。条件は待ちません。
                    </p>
                    <div className="flex justify-end gap-2">
                        <button type="button" className={PLAIN_BUTTON_CLASS} onClick={() => setConfirming(false)}>
                            やめる
                        </button>
                        <button type="button" className={DANGER_BUTTON_CLASS} onClick={() => void send("POST", "now")}>
                            今すぐ再起動
                        </button>
                    </div>
                </div>
            )}

            {required && reboot.packages.length > 0 && (
                <p className="font-mono text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
                    要求元: {reboot.packages.join(", ")}
                </p>
            )}

            {showConditions && (
                <ul className="space-y-0.5 border-t border-border pt-2 text-[11px]">
                    <Condition
                        label={`許可時間帯 ${conditions.window}`}
                        ok={conditions.inWindow}
                        okText="時間帯内"
                        ngText="時間帯外"
                    />
                    <Condition
                        label="ログイン中のユーザー"
                        ok={conditions.logins === 0}
                        okText="なし"
                        ngText={`${conditions.logins}件${users.length > 0 ? `（${users.join("、")}）` : ""}`}
                    />
                    <Condition label="システム更新" ok={!conditions.aptBusy} okText="動いていない" ngText="実行中" />
                    {conditions.tmuxBusy !== undefined && (
                        <Condition
                            label="作業中のtmuxセッション"
                            ok={conditions.tmuxBusy === 0}
                            okText="なし"
                            ngText={`${conditions.tmuxBusy}件`}
                        />
                    )}
                </ul>
            )}

            {(reserved || rebooting) && (
                <p className="text-[11px] text-muted-foreground">
                    再起動すると通知が届きます。
                </p>
            )}

            {run && !rebooting && <LastRun run={run} now={now} />}
            {error && <p className="text-[11px] text-red-400">✕ {error}</p>}
        </div>
    )
}
