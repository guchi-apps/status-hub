"use client"

import { useEffect } from "react"
import { CSRF_HEADERS } from "@/lib/csrf-headers"
import { NATIVE_PUSH_REFRESH_EVENT } from "@/lib/push/native-push-client"
import { hasWidgetBridge, trackTokenIssue, widgetBridge } from "@/lib/widget-bridge"

/**
 * iOSアプリの中でだけ働く、ウィジェット用トークンの受け渡し（#778）。アプリの共有Keychainにトークンが
 * 無いとき（初回・ウィジェットが401を受けて捨てたとき）に、ログイン中のこの画面で発行して渡す。
 * 画面には何も描かない。Webブラウザ・ウィジェット未対応の古いビルドでは何もしない。
 * アプリが前面へ戻ったとき（通知と同じ合図）にも確かめ直す。
 */
export function WidgetTokenSync() {
    useEffect(() => {
        if (!hasWidgetBridge()) return
        let running = false

        const issue = async () => {
            try {
                if ((await widgetBridge.status()).hasToken) return
                const response = await fetch("/api/widget/token", {
                    method: "POST",
                    headers: CSRF_HEADERS,
                })
                if (!response.ok) return
                const body = (await response.json()) as { token?: unknown }
                if (typeof body.token === "string") await widgetBridge.save(body.token)
            } catch {
                // 次の機会（前面への復帰）にやり直す
            } finally {
                running = false
            }
        }
        const run = () => {
            if (running) return
            running = true
            // ログアウトが発行の完了（保存）を待てるように登録する
            trackTokenIssue(issue())
        }

        run()
        window.addEventListener(NATIVE_PUSH_REFRESH_EVENT, run)
        return () => window.removeEventListener(NATIVE_PUSH_REFRESH_EVENT, run)
    }, [])

    return null
}
