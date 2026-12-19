import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { requireSessionOrApiToken } from "@/lib/session"
import { getCloudflareStatusSnapshot } from "@/lib/cloudflare-status"

export const dynamic = "force-dynamic"

/** Cloudflare Tunnelの状態とアクセス解析（#863） */
export async function GET(request: NextRequest) {
    const { response } = await requireSessionOrApiToken(request)
    if (response) return response

    // ヘッダーの更新ボタンからの取得だけ、サーバー側のキャッシュを飛ばして取り直す
    const force = request.nextUrl.searchParams.get("force") === "1"

    try {
        const snapshot = await getCloudflareStatusSnapshot({ force })
        return NextResponse.json(snapshot, {
            headers: { "Cache-Control": "no-store" },
        })
    } catch (error) {
        console.error("Cloudflare status error:", error)
        return NextResponse.json(
            { error: "Cloudflareの状態を取得できませんでした" },
            { status: 500 }
        )
    }
}
