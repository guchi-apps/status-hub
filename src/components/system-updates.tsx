"use client"

import { MetaList } from "@/components/meta-list"
import { useState } from "react"
import { useDashboardData } from "@/components/dashboard-data"
import { CSRF_HEADERS } from "@/lib/csrf-headers"
import { formatAge } from "@/lib/host-stats/format"
import { cn } from "@/lib/utils"
import type { HostStatsAptRun, HostStatsHostView } from "@/types/host-stats"

/** 畳んでいるときに見せるパッケージの件数 */
const COLLAPSED_COUNT = 5

const BUTTON_CLASS =
    "rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
const PRIMARY_BUTTON_CLASS = cn(BUTTON_CLASS, "border-primary bg-primary font-semibold text-primary-foreground hover:bg-primary/90")
const PLAIN_BUTTON_CLASS = cn(BUTTON_CLASS, "border-border bg-muted text-foreground hover:bg-accent")

function ageText(iso: string | undefined, now: number): string | undefined {
    const time = iso ? Date.parse(iso) : Number.NaN
    return Number.isNaN(time) ? undefined : formatAge(Math.max(0, Math.floor((now - time) / 1000)))
}

function LastRun({ run, now }: { run: HostStatsAptRun; now: number }) {
    if (run.status === "running") return null
    const age = ageText(run.finishedAt, now)
    const failed = run.status === "failed"
    const text = failed
        ? `前回は失敗${run.message ? `（${run.message}）` : ""}`
        : `前回 ${run.upgraded === undefined ? "完了" : `${run.upgraded}件を更新`}${run.held ? `（保留 ${run.held}件）` : ""}`

    return (
        <p className={cn("text-[11px] [overflow-wrap:anywhere]", failed ? "text-red-400" : "text-status-ok")}>
            {failed ? "✕ " : "✓ "}
            {text}
            {age && <span className="ml-3">{age}</span>}
        </p>
    )
}

/**
 * システム更新（#722）。「稼働システム」の詳細に出す。方式（apt / Homebrew）はエージェントの `manager` で分ける。
 *
 * エージェントが `aptUpgrade` を送ってくるホストだけに出す（呼び出し側で判定）。ボタンは管理者だけで、
 * 押すと確認を出し、もう一度押すと依頼する。実行するのはホストのエージェント（最大1分ほどで受け取る）。
 */
export function SystemUpdates({ host, isAdmin }: { host: HostStatsHostView; isAdmin: boolean }) {
    const { now, refreshHostStats } = useDashboardData()
    const [confirming, setConfirming] = useState(false)
    const [sending, setSending] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [expanded, setExpanded] = useState(false)

    const apt = host.latest.aptUpgrade
    if (!apt) return null

    const { total, held, packages, lastRun } = apt
    const running = lastRun?.status === "running"
    const queued = !running && host.aptPendingSince !== undefined
    const busy = running || queued || sending
    const shown = expanded ? packages : packages.slice(0, COLLAPSED_COUNT)
    const omitted = Math.max(0, (total ?? 0) - packages.length)

    const brew = apt.manager === "brew"
    const osUpdates = apt.osUpdates ?? []
    const suffix = brew ? "（Homebrew）" : ""
    const heading =
        total === undefined
            ? `更新の一覧を取得できません${suffix}`
            : total === 0
              ? `適用できる更新はありません${suffix}`
              : `${total}件の更新があります${suffix}`
    const notes = [
        held ? (brew ? `固定 ${held}件（pinしたものは更新しません）` : `保留 ${held}件（通常の更新では適用されません）`) : null,
        ageText(apt.listedAt, now) ? `一覧は${ageText(apt.listedAt, now)}に取得` : null,
        // 再起動欄（#746）を出すホストでは、そちらに状態と操作があるので重ねない
        host.latest.maintenance?.rebootRequired && !host.latest.reboot ? "再起動待ちです" : null,
    ].filter(Boolean)

    async function request() {
        setConfirming(false)
        setError(null)
        setSending(true)
        try {
            const response = await fetch("/api/host-apt-upgrade", {
                method: "POST",
                headers: { "Content-Type": "application/json", ...CSRF_HEADERS },
                body: JSON.stringify({ hostId: host.id }),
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

    return (
        <div className="space-y-2.5 rounded-lg border border-border px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <div className="min-w-0">
                    <p className="text-[13px] font-semibold">{heading}</p>
                    {notes.length > 0 && <MetaList items={notes} className="mt-0.5 text-[11px] text-muted-foreground" />}
                </div>
                {busy ? (
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-sky-300" role="status">
                        <span
                            aria-hidden
                            className="inline-block size-2.5 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none"
                        />
                        {running ? "更新中…" : sending ? "依頼しています…" : "実行待ち（次の送信で開始）"}
                    </span>
                ) : (
                    isAdmin && (
                        <button
                            type="button"
                            className={PRIMARY_BUTTON_CLASS}
                            disabled={!total || !host.online || confirming}
                            onClick={() => {
                                setError(null)
                                setConfirming(true)
                            }}
                        >
                            更新する
                        </button>
                    )
                )}
            </div>

            {confirming && !busy && (
                <div
                    role="alertdialog"
                    aria-label="システム更新の確認"
                    className="space-y-2 rounded-md border border-amber-700/70 bg-amber-950/40 px-3 py-2 text-xs leading-relaxed"
                >
                    <p>
                        {brew
                            ? `${host.label}でHomebrewのパッケージ${total}件を更新します。Node.jsなど常駐ジョブが使うものも置き換わります。macOS本体とアプリ（cask）は更新しません。`
                            : `${host.label}で${total}件を更新します。データベースやWebサーバーなどのサービスが一時的に再起動し、アプリが数十秒つながらないことがあります。パッケージの削除はしません。`}
                    </p>
                    <div className="flex justify-end gap-2">
                        <button type="button" className={PLAIN_BUTTON_CLASS} onClick={() => setConfirming(false)}>
                            やめる
                        </button>
                        <button type="button" className={PRIMARY_BUTTON_CLASS} onClick={() => void request()}>
                            更新を実行
                        </button>
                    </div>
                </div>
            )}

            {busy && !sending && (
                <p className="text-[11px] text-muted-foreground">終わると結果がここに出ます。</p>
            )}

            {shown.length > 0 && (
                <ul className="space-y-1 border-t border-border pt-2">
                    {shown.map((item) => (
                        <li key={item.name} className="flex flex-wrap justify-between gap-x-3 font-mono text-[11px]">
                            <span className="font-semibold [overflow-wrap:anywhere]">{item.name}</span>
                            <span className="min-w-0 text-right text-muted-foreground [overflow-wrap:anywhere]">
                                {item.from ? `${item.from} → ${item.to}` : `${item.to}（新規）`}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {packages.length > COLLAPSED_COUNT && (
                <button
                    type="button"
                    aria-expanded={expanded}
                    className="text-[11px] text-muted-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => setExpanded((value) => !value)}
                >
                    {expanded ? "▾ 閉じる" : `▸ 他 ${packages.length - COLLAPSED_COUNT}件を表示`}
                </button>
            )}
            {expanded && omitted > 0 && (
                <p className="text-[11px] text-muted-foreground">ほか {omitted}件は一覧を省略しています。</p>
            )}

            {osUpdates.length > 0 && (
                <div className="space-y-1 rounded-md border border-amber-700/70 px-3 py-2">
                    <p className="text-xs font-semibold text-amber-300">macOSの更新があります（{osUpdates.length}件）</p>
                    <ul className="space-y-0.5">
                        {osUpdates.map((item) => (
                            <li key={item.name} className="flex flex-wrap justify-between gap-x-3 font-mono text-[11px]">
                                <span className="[overflow-wrap:anywhere]">{item.name}</span>
                                {item.restart && <span className="text-muted-foreground">再起動が必要</span>}
                            </li>
                        ))}
                    </ul>
                    <p className="text-[11px] text-muted-foreground">
                        {host.label}の「ソフトウェアアップデート」で適用してください。
                    </p>
                </div>
            )}

            {lastRun && <LastRun run={lastRun} now={now} />}
            {error && <p className="text-[11px] text-red-400">✕ {error}</p>}
        </div>
    )
}
