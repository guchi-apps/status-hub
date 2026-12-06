import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { getStatusHubAccess } from "@/lib/access/status-hub"
import { getAiUsageSnapshot } from "@/lib/ai-usage"
import { toWidgetUsage } from "@/lib/widget-usage"
import { verifyWidgetToken } from "@/lib/widget-token"

export const dynamic = "force-dynamic"

/**
 * iOSウィジェット（#778）が定期取得する、AI利用枠の読み取りAPI。
 *
 * このパスは src/proxy.ts の認証対象から除外している（`public-paths.ts`）。認証は `POST /api/widget/token` で
 * 発行した専用トークンだけで、ログインセッションも `OPS_API_TOKEN` も通さない。トークンの持ち主が
 * 共通アクセス設定で許可を外されたら、トークンが残っていても読めなくする。
 * 内容は `/api/ai-usage` と同じキャッシュから作るので、提供元への問い合わせは増えない。
 */
export async function GET(request: NextRequest) {
    const authorization = request.headers.get("authorization")
    const token = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : ""
    const email = await verifyWidgetToken(token)
    if (!email || !getStatusHubAccess(email).allowed) {
        return NextResponse.json({ error: "unauthorized" }, { status: 401 })
    }

    try {
        const snapshot = await getAiUsageSnapshot()
        return NextResponse.json(toWidgetUsage(snapshot), { headers: { "Cache-Control": "no-store" } })
    } catch (error) {
        console.error("Widget usage error:", error)
        return NextResponse.json({ error: "取得できませんでした" }, { status: 500 })
    }
}
