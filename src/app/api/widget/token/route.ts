import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { rejectCrossSiteRequest } from "@/lib/csrf"
import { requireSessionForApi } from "@/lib/session"
import { issueWidgetToken, revokeWidgetToken } from "@/lib/widget-token"

export const dynamic = "force-dynamic"

/**
 * iOSアプリのウィジェット用トークンを発行する（#778）。ログインしたアプリの画面（WKWebView）が呼び、
 * 応答のトークンをSwiftが共有Keychainへ置く。読める範囲は `GET /api/widget/usage` と `GET /api/widget/hosts` だけ。
 * セッションで受けるため、認証の直後にCSRF対策を通す。
 */
export async function POST(request: NextRequest) {
    const auth = await requireSessionForApi()
    if (auth.response) return auth.response
    const rejected = rejectCrossSiteRequest(request)
    if (rejected) return rejected

    const token = await issueWidgetToken(auth.session.user.email)
    return NextResponse.json({ token }, { headers: { "Cache-Control": "no-store" } })
}

/**
 * ログアウトする端末のウィジェット用トークンだけを失効させる（#778）。アプリが消す直前のトークンを
 * 本文で受け、同じ持ち主のものに限って消す。他の端末のトークンは残す。
 */
export async function DELETE(request: NextRequest) {
    const auth = await requireSessionForApi()
    if (auth.response) return auth.response
    const rejected = rejectCrossSiteRequest(request)
    if (rejected) return rejected

    const body = (await request.json().catch(() => null)) as { token?: unknown } | null
    const token = typeof body?.token === "string" ? body.token : ""
    const removed = await revokeWidgetToken(auth.session.user.email, token)
    return NextResponse.json({ removed }, { headers: { "Cache-Control": "no-store" } })
}
