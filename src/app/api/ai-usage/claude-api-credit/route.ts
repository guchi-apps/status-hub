import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { saveApiCreditSettings, validateApiCreditInput } from "@/lib/ai-usage/claude-api-credit"
import { isValidDateKey } from "@/lib/ai-usage/claude-credit-ledger"
import { rejectCrossSiteRequest } from "@/lib/csrf"
import { requireSessionForApi } from "@/lib/session"

/**
 * 月次APIクレジットの付与額・次の更新日・残高の補正を保存する（#711）。
 *
 * `/api/ai-usage` 配下は src/proxy.ts の認証対象から外れているため、ここで必ずセッションを確かめる。
 * 読み取り用の `OPS_API_TOKEN` では通さない。
 *
 * `{ grantUsd: 200, renewalDate: "YYYY-MM-DD", balanceUsd?: 154.2 }`
 */
export async function POST(request: NextRequest) {
    const { response } = await requireSessionForApi()
    if (response) return response

    const rejected = rejectCrossSiteRequest(request)
    if (rejected) return rejected

    let payload: unknown
    try {
        payload = await request.json()
    } catch {
        return NextResponse.json({ error: "JSONとして読めませんでした" }, { status: 400 })
    }

    const { grantUsd, renewalDate, balanceUsd } = (payload ?? {}) as Record<string, unknown>
    if (typeof grantUsd !== "number" || (balanceUsd !== undefined && typeof balanceUsd !== "number")) {
        return NextResponse.json({ error: "金額は数値で指定してください" }, { status: 400 })
    }
    if (typeof renewalDate !== "string" || !isValidDateKey(renewalDate)) {
        return NextResponse.json({ error: "更新日は YYYY-MM-DD で指定してください" }, { status: 400 })
    }

    const input = { grantUsd, renewalDate, balanceUsd }
    const invalid = validateApiCreditInput(input)
    if (invalid) return NextResponse.json({ error: invalid }, { status: 400 })

    await saveApiCreditSettings(input)
    return NextResponse.json({ ok: true })
}
