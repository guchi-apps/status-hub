import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { rejectCrossSiteRequest } from "@/lib/csrf"
import { enqueueAptRequest } from "@/lib/host-stats/apt-requests"
import { ID_PATTERN } from "@/lib/host-stats/report"
import { readSnapshot } from "@/lib/host-stats/store"
import { requireAdminForApi } from "@/lib/session"

export const dynamic = "force-dynamic"

/**
 * ホストのシステム更新（apt の通常更新、macOSは Homebrew）を依頼する（#722・#747）。`{ hostId }`
 *
 * 実行するのはホストのエージェント（Linuxは更新ユニット・root、macOSはユーザー権限のジョブ）で、依頼は次の受信の応答で渡る。
 * 方式はホストが決め、画面からは渡さない。**ホストのソフトウェアが書き換わるため、管理者のセッションでだけ受け付ける**（`OPS_API_TOKEN` では通さない）。
 */
export async function POST(request: NextRequest) {
    const { session, response } = await requireAdminForApi()
    if (response) return response

    const rejected = rejectCrossSiteRequest(request)
    if (rejected) return rejected

    let payload: unknown
    try {
        payload = await request.json()
    } catch {
        return NextResponse.json({ error: "JSONとして読めませんでした" }, { status: 400 })
    }

    const { hostId } = (payload ?? {}) as Record<string, unknown>
    if (typeof hostId !== "string" || !ID_PATTERN.test(hostId)) {
        return NextResponse.json({ error: "ホストの指定が正しくありません" }, { status: 400 })
    }

    const snapshot = await readSnapshot(hostId)
    const result = await enqueueAptRequest(hostId, snapshot?.aptUpgrade)
    if (result === "unsupported") {
        return NextResponse.json({ error: "このホストでは画面からの更新を実行できません" }, { status: 400 })
    }
    if (result === "nothing") {
        return NextResponse.json({ error: "更新できるパッケージはありません" }, { status: 404 })
    }

    if (result === "queued") console.log(`[apt-upgrade] ${hostId} の更新を ${session.user.email} が依頼しました`)
    return NextResponse.json({ ok: true, alreadyRequested: result === "exists" })
}
