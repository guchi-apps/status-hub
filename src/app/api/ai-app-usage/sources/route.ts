import { NextResponse } from "next/server"
import { getAiAppUsageSources, toPublicSources } from "@/lib/ai-app-usage/sources"
import { requireSessionForApi } from "@/lib/session"

export const dynamic = "force-dynamic"

/**
 * ログイン画面へ現在の連携先を返す。読み取り専用で、一覧の追加・変更はPRで行う（#701）。
 * このパスはproxyの認証対象外なので、ここで必ずセッションを確かめる。
 */
export async function GET() {
    const { response } = await requireSessionForApi()
    if (response) return response

    const result = getAiAppUsageSources()
    if (result.error) return NextResponse.json({ error: result.error }, { status: 500 })
    return NextResponse.json({ sources: toPublicSources(result.sources) }, { headers: { "Cache-Control": "no-store" } })
}
