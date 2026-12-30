"use client"

import { LogOut, Menu, ShieldCheck } from "lucide-react"
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { CSRF_HEADERS } from "@/lib/csrf-headers"
import { hasWidgetBridge, waitForTokenIssue, widgetBridge } from "@/lib/widget-bridge"

/** Keychainのトークンを消し、その端末のぶんだけサーバーでも失効させる。失敗してもログアウトは止めない */
async function revokeAndClearWidgetToken(): Promise<void> {
    try {
        // 発行中なら保存まで待つ。待たずに消すと、ログアウト後に発行応答がKeychainへ保存されて残る
        await waitForTokenIssue()
        const { previousToken } = await widgetBridge.clear()
        if (!previousToken) return
        await fetch("/api/widget/token", {
            method: "DELETE",
            headers: { ...CSRF_HEADERS, "Content-Type": "application/json" },
            body: JSON.stringify({ token: previousToken }),
        })
    } catch {
        // 失効できなくても、Keychainは消してある
    }
}

/** メニューの中身から、メニューを閉じる・メニューボタンへフォーカスを戻すための操作（#503） */
const HeaderMenuContext = createContext<{ closeMenu: () => void; focusMenuButton: () => void } | null>(null)

export function useHeaderMenu() {
    return useContext(HeaderMenuContext)
}

/** メニュー内の1行。通知の行（usage-notifications.tsx）とログアウトで見た目をそろえる */
export const MENU_ITEM_CLASS =
    "flex min-h-10 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"

/**
 * ヘッダー右上のメニュー（#268）。通知の設定とログアウトを収める。
 *
 * 通知ボタンを足したことで、狭い画面ではヘッダーの右端が収まらなくなったため、
 * 更新時刻と更新ボタンだけをヘッダーに残し、それ以外はここへまとめる。
 *
 * **閉じている間もパネルはDOMに残し、`hidden` で隠している。** 通知の行（`children`）は
 * マウント時にService Workerの登録と購読の登録し直しを行うため、開いたときにだけ
 * 描画すると、メニューを一度も開かない端末では通知の準備が走らなくなる。
 */
export function HeaderMenu({
    userEmail,
    isAdmin = false,
    children,
}: {
    userEmail: string
    /** 管理者にだけ「アクセス管理」への行を出す（#489） */
    isAdmin?: boolean
    /** ログインの表示とログアウトの間に置く行（通知の設定） */
    children?: React.ReactNode
}) {
    const [open, setOpen] = useState(false)
    const containerRef = useRef<HTMLDivElement>(null)
    const buttonRef = useRef<HTMLButtonElement>(null)
    const panelId = useId()
    const closeMenu = useCallback(() => setOpen(false), [])
    const focusMenuButton = useCallback(() => buttonRef.current?.focus(), [])

    // 外側を押すか Esc で閉じる。Esc で閉じたときはボタンへフォーカスを戻す
    useEffect(() => {
        if (!open) return

        const onPointerDown = (event: PointerEvent) => {
            if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
        }
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return
            setOpen(false)
            buttonRef.current?.focus()
        }
        document.addEventListener("pointerdown", onPointerDown)
        document.addEventListener("keydown", onKeyDown)
        return () => {
            document.removeEventListener("pointerdown", onPointerDown)
            document.removeEventListener("keydown", onKeyDown)
        }
    }, [open])

    return (
        <div ref={containerRef} className="relative">
            <Button
                ref={buttonRef}
                variant="outline"
                size="sm"
                type="button"
                onClick={() => setOpen((value) => !value)}
                aria-label="メニュー"
                aria-haspopup="dialog"
                aria-expanded={open}
                aria-controls={panelId}
                title="メニュー"
                className="px-2 sm:px-3"
            >
                <Menu className="size-3.5" aria-hidden />
                <span className="hidden sm:inline">メニュー</span>
            </Button>

            <div
                id={panelId}
                role="dialog"
                aria-label="メニュー"
                hidden={!open}
                className="absolute right-0 top-full z-50 mt-2 w-72 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-lg"
            >
                {userEmail && (
                    <div className="px-2.5 pb-2 pt-1.5">
                        <div className="text-[10px] tracking-[0.1em] text-muted-foreground">ログイン中</div>
                        <div className="truncate text-xs">{userEmail}</div>
                    </div>
                )}

                <HeaderMenuContext.Provider value={{ closeMenu, focusMenuButton }}>{children}</HeaderMenuContext.Provider>

                {isAdmin && (
                    <a href="/admin/access" className={MENU_ITEM_CLASS}>
                        <ShieldCheck className="size-3.5 text-muted-foreground" aria-hidden />
                        アクセス管理
                    </a>
                )}

                <div className="mt-1 border-t border-border pt-1">
                    <form
                        action="/auth/signout"
                        method="POST"
                        onSubmit={(event) => {
                            // iOSアプリでは、この端末のウィジェット用トークンをサーバーで失効し、共有Keychainからも消してからログアウトする（#778）
                            if (!hasWidgetBridge()) return
                            event.preventDefault()
                            const form = event.currentTarget
                            void revokeAndClearWidgetToken().finally(() => form.submit())
                        }}
                    >
                        <button type="submit" className={MENU_ITEM_CLASS}>
                            <LogOut className="size-3.5 text-muted-foreground" aria-hidden />
                            ログアウト
                        </button>
                    </form>
                    <a href="/sso/logout" className={MENU_ITEM_CLASS}>
                        <LogOut className="size-3.5 text-muted-foreground" aria-hidden />
                        共通ログインからログアウト
                    </a>
                </div>
            </div>
        </div>
    )
}
