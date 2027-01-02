import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { deliverServerAlert, parseServerAlert, readServerAlertToken } from "@/lib/push/server-alert"
import { tokenMatches } from "@/lib/token-match"

export const dynamic = "force-dynamic"

const MAX_REQUEST_BYTES = 64 * 1024

function fail(status: number, error: string) {
    return NextResponse.json({ error }, { status })
}

/**
 * サーバー上の定期処理やスクリプトからの異常通知の受け口（#972。docs/server-alerts.md）。
 *
 * このパスは src/proxy.ts の認証対象から除外している。認証は専用の共有トークン
 * （`STATUS_HUB_ALERT_TOKEN`）だけで、ログインセッションも `OPS_API_TOKEN` も通さない。
 * 送信側が `curl -f` で失敗を判定できるよう、端末へ届かなかったときは成功を返さない。
 */
export async function POST(request: NextRequest) {
    const authorization = request.headers.get("authorization")
    if (!authorization?.startsWith("Bearer ")) return fail(401, "unauthorized")

    const expected = await readServerAlertToken()
    if (!expected) return fail(503, "認証に使う値を取得できません")
    if (!tokenMatches(authorization.slice("Bearer ".length), expected)) return fail(401, "unauthorized")

    if (Number(request.headers.get("content-length") ?? 0) > MAX_REQUEST_BYTES) {
        return fail(413, "本文が大きすぎます")
    }
    const raw = await request.text()
    if (Buffer.byteLength(raw) > MAX_REQUEST_BYTES) return fail(413, "本文が大きすぎます")

    const alert = parseServerAlert(raw, request.headers.get("content-type"))
    if (!alert) return fail(400, "source と title を指定してください")

    try {
        const result = await deliverServerAlert(alert)
        if (result === "undelivered") return fail(502, "通知を受け付けた端末がありません")
        return NextResponse.json({ ok: true, duplicate: result === "duplicate" })
    } catch (error) {
        console.error("[server-alerts] 通知の送信に失敗しました:", error)
        return fail(500, "通知を送れませんでした")
    }
}
