import { NextResponse } from "next/server"
import { rejectCrossSiteRequest } from "@/lib/csrf"
import { clearMonitorDisplayName } from "@/lib/monitor-names"
import { requireAdminForApi } from "@/lib/session"
import {
    deleteUptimeKumaMonitor,
    isMonitorId,
    isUptimeKumaAdminConfigured,
    UptimeKumaAdminError,
    UptimeKumaDeleteUnconfirmedError,
    UptimeKumaMonitorNotFoundError,
} from "@/lib/uptime-kuma-admin"

/**
 * Uptime Kuma のモニターを削除する（#735）。稼働履歴も消え、元に戻せない。
 *
 * **通すのは管理者の画面セッションだけ。** 登録（`../route.ts`）と違い、
 * `UPTIMEKUMA_ADMIN_TOKEN` などのサーバー間トークンでは通さない。
 *
 * `/api/uptime-kuma` は src/proxy.ts の認証対象から外れており、この配下の保護はルート側だけが担う。
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
    const { response } = await requireAdminForApi()
    if (response) return response

    const rejected = rejectCrossSiteRequest(request)
    if (rejected) return rejected

    if (!isUptimeKumaAdminConfigured()) {
        return NextResponse.json(
            { error: "Uptime Kuma の管理者認証情報が設定されていません" },
            { status: 503 }
        )
    }

    const monitorId = Number((await params).id)
    if (!isMonitorId(monitorId)) {
        return NextResponse.json({ error: "モニターIDが正しくありません" }, { status: 400 })
    }

    try {
        await deleteUptimeKumaMonitor(monitorId)
    } catch (error) {
        if (error instanceof UptimeKumaAdminError) {
            // 504 は「失敗」ではなく「結果が分からない」。文面もそのまま画面に出る
            const status =
                error instanceof UptimeKumaMonitorNotFoundError
                    ? 404
                    : error instanceof UptimeKumaDeleteUnconfirmedError
                      ? 504
                      : 502
            return NextResponse.json({ error: error.message }, { status })
        }

        console.error("Failed to delete Uptime Kuma monitor:", error)
        return NextResponse.json({ error: "モニターの削除に失敗しました" }, { status: 500 })
    }

    console.log(`[uptime-kuma] モニター ${monitorId} を削除しました`)

    // 削除は済んでいるので、表示名の片付けに失敗しても成功として返す
    await clearMonitorDisplayName("kuma", monitorId).catch((error) => {
        console.error("Failed to clear monitor display name:", error)
    })

    return NextResponse.json({ ok: true })
}
