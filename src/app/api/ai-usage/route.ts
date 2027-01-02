import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { requireSessionOrApiToken } from "@/lib/session"
import { getAiAppUsageSnapshot } from "@/lib/ai-app-usage"
import { getAiUsageSnapshot } from "@/lib/ai-usage"
import { getDeepSeekUsage } from "@/lib/ai-usage/deepseek"
import { withJevAppUsage } from "@/lib/ai-usage/typesafe-apps"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
    const { response } = await requireSessionOrApiToken(request)
    if (response) return response

    // ヘッダーの更新ボタンからの取得だけ、サーバー側のキャッシュを飛ばして取り直す
    const force = request.nextUrl.searchParams.get("force") === "1"

    try {
        // DeepSeekの値を使うのは画面だけなので、ここで載せる（利用枠だけを返すAPIを待たせない。#837）。
        // 提供元（`providers`）には混ぜない（枠も通知も無いため）
        const [usage, deepseek] = await Promise.all([getAiUsageSnapshot({ force }), getDeepSeekUsage()])
        // Jevは他のアプリも呼ぶので、画面へ返す前に合算する。利用枠の通知の判定には挟まない（#977）
        const snapshot = await withJevAppUsage(usage, () => getAiAppUsageSnapshot({ force }))
        return NextResponse.json(deepseek ? { ...snapshot, deepseek } : snapshot, {
            headers: { "Cache-Control": "no-store" },
        })
    } catch (error) {
        console.error("AI usage error:", error)
        return NextResponse.json({ error: "AI使用状況を取得できませんでした" }, { status: 500 })
    }
}
