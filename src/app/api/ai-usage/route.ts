import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { requireSessionOrApiToken } from "@/lib/session"
import { getAiUsageSnapshot } from "@/lib/ai-usage"
import { getDeepSeekUsage } from "@/lib/ai-usage/deepseek"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
    const { response } = await requireSessionOrApiToken(request)
    if (response) return response

    // ヘッダーの更新ボタンからの取得だけ、サーバー側のキャッシュを飛ばして取り直す
    const force = request.nextUrl.searchParams.get("force") === "1"

    try {
        // DeepSeekの値を使うのは画面だけなので、ここで載せる（利用枠だけを返すAPIを待たせない。#837）。
        // 提供元（`providers`）には混ぜない（枠も通知も無いため）
        const [snapshot, deepseek] = await Promise.all([getAiUsageSnapshot({ force }), getDeepSeekUsage()])
        return NextResponse.json(deepseek ? { ...snapshot, deepseek } : snapshot, {
            headers: { "Cache-Control": "no-store" },
        })
    } catch (error) {
        console.error("AI usage error:", error)
        return NextResponse.json({ error: "AI使用状況を取得できませんでした" }, { status: 500 })
    }
}
