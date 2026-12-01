"use client"

import { useEffect, useId, useState } from "react"
import { createPortal } from "react-dom"
import { ExternalLink } from "lucide-react"
import { useDashboardData } from "@/components/dashboard-data"
import { Button, buttonVariants } from "@/components/ui/button"
import { CSRF_HEADERS } from "@/lib/csrf-headers"
import type { ReloginProvider, ReloginStart } from "@/types/ai-relogin"

async function call<T>(body: Record<string, string>): Promise<T> {
    let res: Response
    try {
        res = await fetch("/api/ai-usage/relogin", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...CSRF_HEADERS },
            body: JSON.stringify(body),
        })
    } catch {
        throw new Error("通信できませんでした")
    }

    const payload = (await res.json().catch(() => null)) as (T & { error?: string }) | null
    if (!res.ok || !payload) throw new Error(payload?.error ?? `失敗しました（${res.status}）`)
    return payload
}

function Step({ number, children }: { number: number; children: React.ReactNode }) {
    return (
        <div className="grid grid-cols-[1.5rem_1fr] gap-2.5 text-sm">
            <span className="grid h-6 w-6 place-items-center rounded-full bg-muted text-xs font-bold">{number}</span>
            <div className="min-w-0 space-y-2">{children}</div>
        </div>
    )
}

/** 別タブで開くリンク。iOSのPWAはスクリプトからの window.open を止めるため、素のリンクにする */
function OpenLink({ href, children }: { href: string; children: React.ReactNode }) {
    return (
        <a href={href} target="_blank" rel="noopener noreferrer" className={buttonVariants({ size: "sm" })}>
            {children}
            <ExternalLink aria-hidden />
        </a>
    )
}

/**
 * AI利用枠の再ログイン（#700）。Claudeは許可ページのコードを貼り、ChatGPTは画面のコードを
 * OpenAI側へ入力する。カードはタブ切り替えの transform の中にあるため、body直下へ出す。
 */
export function AiReloginDialog({
    provider,
    name,
    onClose,
}: {
    provider: ReloginProvider
    name: string
    onClose: () => void
}) {
    const { refreshAiUsage } = useDashboardData()
    const codeId = useId()
    const [flow, setFlow] = useState<ReloginStart | null>(null)
    const [code, setCode] = useState("")
    const [sending, setSending] = useState(false)
    const [done, setDone] = useState(false)
    const [copied, setCopied] = useState(false)
    const [error, setError] = useState<string | null>(null)
    /** 増やすとログインを最初からやり直す */
    const [attempt, setAttempt] = useState(0)

    useEffect(() => {
        let cancelled = false
        call<ReloginStart>({ action: "start", provider })
            .then((started) => {
                if (!cancelled) setFlow(started)
            })
            .catch((cause: Error) => {
                if (!cancelled) setError(cause.message)
            })
        return () => {
            cancelled = true
        }
    }, [provider, attempt])

    // ChatGPTは相手側で許可されるまで問い合わせ続ける
    useEffect(() => {
        if (flow?.provider !== "chatgpt" || done) return
        let cancelled = false
        let timer: ReturnType<typeof setTimeout>

        const poll = async () => {
            try {
                const { status } = await call<{ status: "pending" | "done" }>({ action: "poll", flowId: flow.flowId })
                if (cancelled) return
                if (status === "done") {
                    setDone(true)
                    void refreshAiUsage()
                    return
                }
                timer = setTimeout(poll, flow.intervalSeconds * 1000)
            } catch (cause) {
                if (cancelled) return
                setError((cause as Error).message)
                setFlow(null)
            }
        }
        timer = setTimeout(poll, flow.intervalSeconds * 1000)

        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [flow, done, refreshAiUsage])

    useEffect(() => {
        const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
        const previousOverflow = document.body.style.overflow
        document.body.style.overflow = "hidden"

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose()
        }
        window.addEventListener("keydown", onKeyDown)

        return () => {
            window.removeEventListener("keydown", onKeyDown)
            document.body.style.overflow = previousOverflow
            previouslyFocused?.focus()
        }
    }, [onClose])

    const restart = () => {
        setError(null)
        setFlow(null)
        setCode("")
        setCopied(false)
        setAttempt((current) => current + 1)
    }

    const submit = async (event: React.FormEvent) => {
        event.preventDefault()
        if (!flow || sending) return
        setSending(true)
        setError(null)
        try {
            await call({ action: "submit", flowId: flow.flowId, code })
            setDone(true)
            void refreshAiUsage()
        } catch (cause) {
            setError((cause as Error).message)
        } finally {
            setSending(false)
        }
    }

    const copy = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text)
            setCopied(true)
        } catch {
            setError("コピーできませんでした。コードを長押しして選択してください")
        }
    }

    // 背景を押しても閉じない。別タブとの行き来で誤って閉じると、最初からやり直しになるため
    return createPortal(
        <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 sm:items-center sm:p-5">
            <form
                role="dialog"
                aria-modal="true"
                aria-label={`${name}に再ログイン`}
                onSubmit={submit}
                className="flex max-h-[90dvh] w-full max-w-[440px] flex-col gap-4 overflow-y-auto rounded-t-2xl border border-border bg-popover p-4 pb-7 text-popover-foreground shadow-2xl sm:rounded-2xl sm:pb-4"
            >
                <h3 className="text-sm font-bold">{done ? `${name}に再ログインしました` : `${name}に再ログイン`}</h3>

                {done ? (
                    <p role="status" className="text-sm text-status-ok">
                        新しいトークンに差し替えました。利用状況を取得し直しています。
                    </p>
                ) : !flow ? (
                    !error && <p className="text-sm text-muted-foreground">準備しています…</p>
                ) : flow.provider === "claude" ? (
                    <>
                        <Step number={1}>
                            <p>Claudeの許可ページを開き、「Authorize」を押します。</p>
                            <OpenLink href={flow.url}>許可ページを開く</OpenLink>
                        </Step>
                        <Step number={2}>
                            <label htmlFor={codeId} className="block">
                                表示されたコードをコピーして、ここに貼ります。
                            </label>
                            {/* iOSは16px未満の入力欄にフォーカスすると画面を自動拡大するため、スマホ幅は16px（#483） */}
                            <input
                                id={codeId}
                                value={code}
                                onChange={(event) => setCode(event.target.value)}
                                placeholder="コードを貼り付け"
                                autoComplete="off"
                                autoCapitalize="off"
                                spellCheck={false}
                                disabled={sending}
                                className="h-9 w-full rounded-md border bg-background px-3 font-mono text-base outline-none sm:text-sm focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:opacity-50"
                            />
                        </Step>
                    </>
                ) : (
                    <>
                        <Step number={1}>
                            <p>このコードをコピーします。</p>
                            <p className="rounded-lg border border-dashed border-ring bg-background py-2 text-center font-mono text-2xl font-bold tracking-widest select-all">
                                {flow.userCode}
                            </p>
                            <Button type="button" size="sm" variant="secondary" onClick={() => void copy(flow.userCode)}>
                                {copied ? "コピーしました" : "コードをコピー"}
                            </Button>
                        </Step>
                        <Step number={2}>
                            <p>OpenAIのページでコードを入力して許可します。</p>
                            <OpenLink href={flow.url}>OpenAIのページを開く</OpenLink>
                        </Step>
                        <p role="status" className="text-xs text-muted-foreground">
                            許可を待っています…（15分で期限切れ）
                        </p>
                    </>
                )}

                {error && (
                    <p role="alert" className="text-sm text-destructive">
                        {error}
                    </p>
                )}

                <div className="flex justify-end gap-2">
                    {error && !done && (
                        <Button type="button" variant="outline" size="sm" onClick={restart}>
                            最初からやり直す
                        </Button>
                    )}
                    <Button type="button" variant={done ? "default" : "outline"} size="sm" onClick={onClose}>
                        {done ? "閉じる" : "キャンセル"}
                    </Button>
                    {!done && provider === "claude" && (
                        <Button type="submit" size="sm" disabled={!flow || !code.trim() || sending}>
                            {sending ? "差し替え中…" : "差し替える"}
                        </Button>
                    )}
                </div>
            </form>
        </div>,
        document.body
    )
}
