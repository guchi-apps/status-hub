"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Pencil, Plus, X } from "lucide-react"
import { AiAppUsageView } from "@/components/ai-app-usage-view"
import { useDashboardData } from "@/components/dashboard-data"
import { SkeletonBar, SkeletonGroup } from "@/components/skeleton"
import { SectionHeading } from "@/components/section-heading"
import { Button, buttonVariants } from "@/components/ui/button"
import { buildSourceRequestUrl } from "@/lib/ai-app-usage/source-requests"
import type { AiAppUsageSource } from "@/lib/ai-app-usage/sources"

export { AiAppUsageView }

/**
 * 連携先の一覧（閲覧のみ）。追加・変更は、記入欄入りのIssue作成画面を開いて依頼する（#701）。
 * タブ切り替えの transform に固定配置が閉じ込められないよう、モーダルは body へ出す。
 */
function AiAppUsageSourcesModal({ onClose }: { onClose: () => void }) {
    const closeRef = useRef<HTMLButtonElement>(null)
    const [sources, setSources] = useState<AiAppUsageSource[]>([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        const controller = new AbortController()
        const load = async () => {
            try {
                const response = await fetch("/api/ai-app-usage/sources", { signal: controller.signal })
                const result = (await response.json()) as { sources?: AiAppUsageSource[]; error?: unknown }
                if (!response.ok || !Array.isArray(result.sources)) {
                    throw new Error(typeof result.error === "string" ? result.error : "連携先を読み込めません")
                }
                setSources(result.sources)
            } catch (cause) {
                if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "連携先を読み込めません")
            } finally {
                if (!controller.signal.aborted) setLoading(false)
            }
        }
        void load()

        const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
        const previousOverflow = document.body.style.overflow
        document.body.style.overflow = "hidden"
        closeRef.current?.focus()
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose()
        }
        document.addEventListener("keydown", onKeyDown)
        return () => {
            controller.abort()
            document.removeEventListener("keydown", onKeyDown)
            document.body.style.overflow = previousOverflow
            previouslyFocused?.focus()
        }
    }, [onClose])

    return createPortal(
        <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 sm:items-center sm:p-5" onClick={onClose}>
            <div role="dialog" aria-modal="true" aria-label="AI利用の連携先" onClick={(event) => event.stopPropagation()} className="flex max-h-[86dvh] w-full max-w-[640px] flex-col overflow-hidden rounded-t-2xl border border-border bg-popover text-popover-foreground shadow-2xl sm:max-h-[min(82dvh,720px)] sm:rounded-2xl">
                <div className="flex shrink-0 items-start gap-3 border-b border-border px-4 pb-3 pt-3.5">
                    <div className="min-w-0 flex-1">
                        <h2 className="text-sm font-bold">連携先</h2>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">追加・変更はGitHubのIssueで依頼します。反映は次の本番デプロイ後です。</p>
                    </div>
                    <button ref={closeRef} type="button" onClick={onClose} aria-label="閉じる" className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"><X aria-hidden /></button>
                </div>
                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
                    <a href={buildSourceRequestUrl()} target="_blank" rel="noopener noreferrer" className={buttonVariants({ size: "sm" })}><Plus aria-hidden />追加を依頼</a>
                    {loading ? <SkeletonGroup label="連携先を読み込み中" className="space-y-2"><SkeletonBar /><SkeletonBar /></SkeletonGroup>
                        : error ? <p role="alert" className="text-xs text-destructive">{error}</p>
                        : sources.length === 0 ? <p className="py-4 text-center text-xs text-muted-foreground">連携先はまだありません。</p>
                        : (
                            <ul className="overflow-hidden rounded-lg border border-border bg-card">
                                {sources.map((source) => (
                                    <li key={source.app} className="flex items-center gap-3 border-b border-border px-3 py-2.5 last:border-b-0">
                                        <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{source.app}</p><p className="break-all font-mono text-[10px] text-muted-foreground">{source.url}</p></div>
                                        <a href={buildSourceRequestUrl(source.app, source.urlEnv)} target="_blank" rel="noopener noreferrer" aria-label={`${source.app}の変更を依頼`} className={buttonVariants({ variant: "outline", size: "sm" })}><Pencil aria-hidden />変更を依頼</a>
                                    </li>
                                ))}
                            </ul>
                        )}
                </div>
                <div className="flex shrink-0 justify-end border-t border-border px-4 py-3">
                    <Button type="button" variant="outline" size="sm" onClick={onClose}>閉じる</Button>
                </div>
            </div>
        </div>,
        document.body
    )
}

/** アプリごとのAI利用。どのアプリが、どのモデルで、どれだけ使っているかを見る。 */
export function AiAppUsage() {
    const { aiAppUsage: snapshot } = useDashboardData()
    const [sourcesOpen, setSourcesOpen] = useState(false)
    // 画面のポーリングで再描画されても、モーダルの読み込みとフォーカス移動をやり直さない
    const closeSources = useCallback(() => setSourcesOpen(false), [])

    if (snapshot) {
        return (
            <>
                <AiAppUsageView snapshot={snapshot} onShowSources={() => setSourcesOpen(true)} />
                {sourcesOpen && <AiAppUsageSourcesModal onClose={closeSources} />}
            </>
        )
    }

    // 取得前も一覧を開けるよう、骨組みと連携先ボタンは残す。
    return (
        <>
            <section className="space-y-3 sm:space-y-4">
                <SectionHeading
                    title="アプリ別のAI利用"
                    trailing={<Button type="button" variant="outline" size="sm" onClick={() => setSourcesOpen(true)}>連携先</Button>}
                />
                <SkeletonGroup
                    label="アプリ別のAI利用"
                    className="space-y-3 rounded-xl border border-border bg-card p-3 sm:p-4"
                >
                    <SkeletonBar />
                    <SkeletonBar />
                    <SkeletonBar />
                </SkeletonGroup>
            </section>
            {sourcesOpen && <AiAppUsageSourcesModal onClose={closeSources} />}
        </>
    )
}
