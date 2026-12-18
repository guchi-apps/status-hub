import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { requireSessionOrApiToken } from "@/lib/session"
import { getModelPrices } from "@/lib/ai-app-usage/price-watch/run"

export const dynamic = "force-dynamic"

/**
 * 他のアプリがモデル単価表を読むためのAPI（#842）。ログインセッションか `OPS_API_TOKEN` で読める。
 * 読み取り専用で、公式ページへは取りにいかず保存済みの内容を返す。
 */
export async function GET(request: NextRequest) {
    const { response } = await requireSessionOrApiToken(request)
    if (response) return response

    try {
        return NextResponse.json(await getModelPrices(), { headers: { "Cache-Control": "no-store" } })
    } catch (error) {
        console.error("Model prices read error:", error)
        return NextResponse.json({ error: "モデル単価表を取得できませんでした" }, { status: 500 })
    }
}
