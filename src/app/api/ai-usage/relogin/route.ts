import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { rejectCrossSiteRequest } from "@/lib/csrf"
import { requireAdminForApi } from "@/lib/session"
import { pollChatGptLogin, ReloginError, startRelogin, submitClaudeCode } from "@/lib/ai-usage/relogin"

/**
 * AI利用枠のトークンを、画面からの再ログインで差し替える（#700）。
 *
 * `/api/ai-usage` 配下は src/proxy.ts の認証対象から外れているため、ここで必ず確かめる。
 * 認証情報を書き換えるので**管理者のセッションだけ**を受け、`OPS_API_TOKEN` では通さない。
 *
 * - `{ action: "start", provider }` — ログインを始め、開くURL（ChatGPTは入力するコードも）を返す
 * - `{ action: "submit", flowId, code }` — Claudeの許可ページに出たコードを送る
 * - `{ action: "poll", flowId }` — ChatGPT側で許可されたかを確かめる
 */
export async function POST(request: NextRequest) {
    const { response } = await requireAdminForApi()
    if (response) return response

    const rejected = rejectCrossSiteRequest(request)
    if (rejected) return rejected

    let payload: unknown
    try {
        payload = await request.json()
    } catch {
        return NextResponse.json({ error: "JSONとして読めませんでした" }, { status: 400 })
    }

    const { action, provider, flowId, code } = (payload ?? {}) as Record<string, unknown>

    try {
        if (action === "start" && (provider === "claude" || provider === "chatgpt")) {
            return NextResponse.json(await startRelogin(provider))
        }
        if (action === "submit" && typeof flowId === "string" && typeof code === "string") {
            await submitClaudeCode(flowId, code)
            console.log("AI relogin: Claudeのトークンを差し替えました")
            return NextResponse.json({ status: "done" })
        }
        if (action === "poll" && typeof flowId === "string") {
            const status = await pollChatGptLogin(flowId)
            if (status === "done") console.log("AI relogin: ChatGPTのトークンを差し替えました")
            return NextResponse.json({ status })
        }
    } catch (error) {
        if (error instanceof ReloginError) {
            return NextResponse.json({ error: error.message }, { status: 400 })
        }
        console.error("AI relogin: 処理に失敗", error instanceof Error ? error.name : "unknown")
        return NextResponse.json({ error: "ログイン先に接続できませんでした" }, { status: 502 })
    }

    return NextResponse.json({ error: "指定が正しくありません" }, { status: 400 })
}
