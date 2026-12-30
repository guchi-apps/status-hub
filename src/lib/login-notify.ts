import { headers } from "next/headers"

import { getAccessDb } from "@/lib/access/db"
import { recordLoginEvent } from "@/lib/access/policy"
import { clientIpFromForwardedFor } from "@/lib/client-ip"
import { sendLoginPush } from "@/lib/push/alert"

/**
 * 他アプリのログイン成功を履歴へ残し、新しい接続元なら管理者の端末へプッシュで知らせる
 * （#625・#906。`POST /api/access/v1/login-events`）。通常のログインは通知しない。
 * 初出判定はStatusHubの履歴（メール×接続元IP）で行う。あるアプリの報告は、ほかのアプリやStatusHub自身の
 * 判定には使わない（#923）。
 */
export async function recordAppLogin(input: {
    email: string
    ip: string | null
    userAgent: string | null
    app: { id: string; name: string }
}): Promise<{ newIp: boolean }> {
    const { app, ...login } = input
    const event = recordLoginEvent(getAccessDb(), { ...login, appId: app.id }, new Date())
    if (event.newIp) {
        await sendLoginPush(
            {
                title: `🔐 新しい接続元からのログイン: ${app.name}`,
                body: [event.email, event.ip ?? "接続元IP不明", event.userAgent?.slice(0, 120)]
                    .filter(Boolean)
                    .join(" ・ "),
                tag: `login-${event.id}`,
                url: "/admin/access",
            },
            true
        ).catch((error) => console.error("[login-notify] 通知の送信に失敗しました:", error))
    }
    return { newIp: event.newIp }
}

/**
 * Googleログイン成功を、アクセス管理の履歴へ残し、管理者の端末へプッシュで知らせる（#516）。
 *
 * **ログインを止めない。** 記録・送信の失敗はログに残すだけで例外を投げない。送信はプッシュサービスの
 * 応答を待たない（`void`）ため、ログインの完了はその遅さに引きずられない。
 *
 * 接続元IPは `X-Forwarded-For` の末尾から読む（`clientIpFromForwardedFor`。先頭はクライアントが決められる）。
 * 送り先は、いまアクセスが許可されている管理者の、端末ごとの設定（`loginAlerts`）がオフでない購読だけ。
 * 「新しい接続元のみ」の端末へは、初めて見る接続元IPのときだけ送る。
 */
export async function recordAndNotifyLogin(options: { email: string }): Promise<void> {
    try {
        const headersList = await headers()
        const event = recordLoginEvent(
            getAccessDb(),
            {
                email: options.email,
                ip: clientIpFromForwardedFor(headersList.get("x-forwarded-for")),
                userAgent: headersList.get("user-agent")?.slice(0, 500) ?? null,
            },
            new Date()
        )

        const detail = [
            event.newIp ? "新しい接続元" : null,
            event.ip,
            event.userAgent?.slice(0, 120),
        ].filter(Boolean)

        void sendLoginPush(
            {
                title: `🔐 ログイン: ${event.email}`,
                body: detail.join(" ・ "),
                tag: `login-${event.id}`,
                url: "/admin/access",
            },
            event.newIp
        ).catch((error) => console.error("[login-notify] 通知の送信に失敗しました:", error))
    } catch (error) {
        console.error("[login-notify] ログインの記録に失敗しました:", error)
    }
}
