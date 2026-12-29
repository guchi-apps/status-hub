import { cookies } from "next/headers"
import { NextResponse, type NextRequest } from "next/server"

import { getAccessDb } from "@/lib/access/db"
import { getRequestOrigin } from "@/lib/request-origin"
import { createAdminDirectory } from "@/lib/sso/directory"
import { issueCode, parseAuthorizeRequest } from "@/lib/sso/flow"
import {
    COOKIE_OPTIONS,
    createSsoAuthClient,
    deniedPage,
    invalidRequestPage,
    SSO_PENDING_COOKIE,
    SSO_SESSION_COOKIE,
    SSO_STARTED_PARAM,
    unavailablePage,
} from "@/lib/sso/http"
import { deleteSsoSession, findSsoSession } from "@/lib/sso/store"

export const dynamic = "force-dynamic"

/**
 * 共通ログインの入口（#916）。`app`・`redirect_uri`・`state`・`code_challenge`・
 * `code_challenge_method=S256`・任意の `max_age` を受ける。共通ログインがあれば操作なしでコードを
 * 持たせて戻し、無ければGoogleログインを始める。
 */
export async function GET(request: NextRequest) {
    try {
        const db = getAccessDb()
        const params = request.nextUrl.searchParams
        const authorize = parseAuthorizeRequest(db, params)
        if (!authorize) return invalidRequestPage()

        const directory = createAdminDirectory()
        if (!directory) return unavailablePage()

        const cookieStore = await cookies()
        const token = cookieStore.get(SSO_SESSION_COOKIE)?.value
        const login = findSsoSession(db, token, Date.now())
        if (login) {
            const result = await issueCode({ db, directory, now: Date.now }, authorize, login)
            if (result.ok) return NextResponse.redirect(result.redirectTo)
            if (result.reason === "not_allowed") return deniedPage()
            if (result.reason === "invalid_request") return invalidRequestPage()
            if (result.reason === "identity") {
                deleteSsoSession(db, token!)
                return deniedPage()
            }
        }

        const origin = await getRequestOrigin()
        const supabase = await createSsoAuthClient()
        const { data, error } = await supabase.auth.signInWithOAuth({
            provider: "google",
            options: {
                redirectTo: `${origin}/sso/callback`,
                skipBrowserRedirect: true,
                // max_age の再認証では、Googleの既存セッションで操作なしに戻らないよう再認証を求める
                ...(authorize.maxAge !== null ? { queryParams: { prompt: "login" } } : {}),
            },
        })
        if (error || !data.url) return unavailablePage()

        // 認証の開始時刻を持たせる（コールバックでの authTime に使い、ログアウト前から進行中の認証を見分ける）
        const pending = new URLSearchParams(params)
        pending.set(SSO_STARTED_PARAM, String(Date.now()))
        cookieStore.set(SSO_PENDING_COOKIE, pending.toString(), { ...COOKIE_OPTIONS, maxAge: 600 })
        return NextResponse.redirect(data.url)
    } catch (error) {
        console.error("[sso] authorizeに失敗:", error instanceof Error ? error.message : error)
        return unavailablePage()
    }
}
