import { cookies } from "next/headers"
import { NextResponse, type NextRequest } from "next/server"

import { getAccessDb } from "@/lib/access/db"
import { recordAndNotifyLogin } from "@/lib/login-notify"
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
import { isGoogleLogin, verifiedGoogleEmail } from "@/lib/sso/identity"
import { createSsoSession, SESSION_TTL_MS } from "@/lib/sso/store"
import { signOutLocally } from "@/lib/supabase/sign-out"

export const dynamic = "force-dynamic"

/** 共通ログインの固定コールバック（#916）。Googleで本人確認し、許可があれば共通ログインを作る */
export async function GET(request: NextRequest) {
    try {
        const db = getAccessDb()
        const cookieStore = await cookies()
        const pending = cookieStore.get(SSO_PENDING_COOKIE)?.value
        cookieStore.set(SSO_PENDING_COOKIE, "", { ...COOKIE_OPTIONS, maxAge: 0 })

        const code = request.nextUrl.searchParams.get("code")
        const authorize = pending ? parseAuthorizeRequest(db, new URLSearchParams(pending)) : null
        if (!code || !authorize) return invalidRequestPage()
        const directory = createAdminDirectory()
        if (!directory) return unavailablePage()

        const supabase = await createSsoAuthClient()
        const { data: exchanged, error } = await supabase.auth.exchangeCodeForSession(code)
        if (error || !exchanged.session) return invalidRequestPage()

        let userId: string
        let email: string | null = null
        try {
            const { data, error: userError } = await supabase.auth.getUser()
            if (userError || !data.user) return unavailablePage()
            userId = data.user.id
            if (await isGoogleLogin(data.user, exchanged.session.provider_token)) {
                email = verifiedGoogleEmail(data.user)
            }
        } finally {
            // 本人確認に使ったSupabaseのセッションは残さない（ほかのアプリのセッションは失効させない）
            await signOutLocally(supabase)
        }
        if (!email) return deniedPage()

        const now = Date.now()
        // authTime は認証を始めた時刻にする。待機中に全アプリからログアウトされたら、その認証は無効として扱う
        const started = Number(new URLSearchParams(pending).get(SSO_STARTED_PARAM))
        const authTime = Number.isFinite(started) && started > 0 ? Math.min(started, now) : now
        const login = { userId, email, authTime }
        // いまログインしたばかりなので、max_age は満たしている
        const result = await issueCode({ db, directory, now: () => now }, { ...authorize, maxAge: null }, login)
        if (!result.ok) return result.reason === "invalid_request" ? invalidRequestPage() : deniedPage()

        cookieStore.set(SSO_SESSION_COOKIE, createSsoSession(db, login, now), {
            ...COOKIE_OPTIONS,
            maxAge: SESSION_TTL_MS / 1000,
        })
        await recordAndNotifyLogin({ email })
        return NextResponse.redirect(result.redirectTo)
    } catch (error) {
        console.error("[sso] callbackに失敗:", error instanceof Error ? error.message : error)
        return unavailablePage()
    }
}
