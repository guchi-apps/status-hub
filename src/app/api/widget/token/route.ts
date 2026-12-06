import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { rejectCrossSiteRequest } from "@/lib/csrf"
import { requireSessionForApi } from "@/lib/session"
import { issueWidgetToken } from "@/lib/widget-token"

export const dynamic = "force-dynamic"

/**
 * iOSアプリのウィジェット用トークンを発行する（#778）。ログインしたアプリの画面（WKWebView）が呼び、
 * 応答のトークンをSwiftが共有Keychainへ置く。読める範囲は `GET /api/widget/usage` だけ。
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
