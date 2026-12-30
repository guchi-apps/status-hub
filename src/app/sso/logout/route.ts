import { cookies } from "next/headers"

import { getAccessDb } from "@/lib/access/db"
import { logoutEverywhere } from "@/lib/access/policy"
import { invalidateStatusHubAccess } from "@/lib/access/status-hub"
import { getRequestOrigin } from "@/lib/request-origin"
import { getSession } from "@/lib/session"
import { COOKIE_OPTIONS, SSO_SESSION_COOKIE, ssoPage, unavailablePage } from "@/lib/sso/http"
import { findSsoSession } from "@/lib/sso/store"
import { signOutLocally } from "@/lib/supabase/sign-out"
import { createClient } from "@/lib/supabase/server"

export const dynamic = "force-dynamic"

/** 共通ログインからのログアウトの確認画面（#916）。GETでは何も変えない */
export async function GET() {
    return ssoPage(
        200,
        "共通ログインからログアウト",
        "すべての端末で、StatusHubと共通ログインからログアウトします。共通ログインに対応したアプリには数分で反映されます。未対応のアプリは、各アプリでログアウトしてください。",
        '<form method="post" action="/sso/logout"><button type="submit">ログアウトする</button></form><p><a href="/">戻る</a></p>'
    )
}

export async function POST(request: Request) {
    // 素のフォームで送るため専用ヘッダは付けられない。同じオリジンからの送信だけを受ける
    const fetchSite = request.headers.get("sec-fetch-site")
    const origin = request.headers.get("origin")
    const sameOrigin = fetchSite ? fetchSite === "same-origin" : origin === (await getRequestOrigin())
    if (!sameOrigin) return ssoPage(403, "ログアウトできません", "この画面を開き直してから操作してください。")

    try {
        const db = getAccessDb()
        const cookieStore = await cookies()
        const sso = findSsoSession(db, cookieStore.get(SSO_SESSION_COOKIE)?.value, Date.now())
        // StatusHub自身のセッションがあればそれを優先する（別アカウントの共通ログインを巻き込まない）
        const email = (await getSession())?.user.email ?? sso?.email
        if (!email) return ssoPage(401, "ログインしていません", "このブラウザにはログインがありません。")

        logoutEverywhere(db, email, new Date())
        invalidateStatusHubAccess()
        cookieStore.set(SSO_SESSION_COOKIE, "", { ...COOKIE_OPTIONS, maxAge: 0 })
        await signOutLocally(await createClient())
        return ssoPage(200, "ログアウトしました", "StatusHubと共通ログインからログアウトしました。共通ログインに対応したアプリには数分で反映されます。未対応のアプリは、各アプリでログアウトしてください。iOSウィジェットと通知の登録は残ります。",'<p><a href="/login">ログイン画面へ</a></p>')
    } catch (error) {
        console.error("[sso] ログアウトに失敗:", error instanceof Error ? error.message : error)
        return unavailablePage()
    }
}
