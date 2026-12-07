import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { getStatusHubAccess } from "@/lib/access/status-hub"
import { getHostLatestViews, sortHostsByDisplayOrder } from "@/lib/host-stats/store"
import { toWidgetHosts } from "@/lib/widget-hosts"
import { verifyWidgetToken } from "@/lib/widget-token"

export const dynamic = "force-dynamic"

/**
 * iOSウィジェット（#784）が定期取得する、ホストごとの使用率の読み取りAPI。
 *
 * `GET /api/widget/usage` と同じ扱い。このパスは src/proxy.ts の認証対象から除外し（`public-paths.ts`）、
 * 認証はウィジェット用トークンだけ（ログインセッションも `OPS_API_TOKEN` も通さない）。
 * トークンの持ち主が共通アクセス設定で許可を外されたら、トークンが残っていても読めなくする。
 */
export async function GET(request: NextRequest) {
    const authorization = request.headers.get("authorization")
    const token = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : ""
    const email = await verifyWidgetToken(token)
    if (!email || !getStatusHubAccess(email).allowed) {
        return NextResponse.json({ error: "unauthorized" }, { status: 401 })
    }

    try {
        const now = Date.now()
        const views = sortHostsByDisplayOrder(await getHostLatestViews(now))
        return NextResponse.json(toWidgetHosts(views, now), { headers: { "Cache-Control": "no-store" } })
    } catch (error) {
        console.error("Widget hosts error:", error)
        return NextResponse.json({ error: "取得できませんでした" }, { status: 500 })
    }
}
