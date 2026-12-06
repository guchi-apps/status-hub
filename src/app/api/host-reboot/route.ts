import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { rejectCrossSiteRequest } from "@/lib/csrf"
import { cancelRebootRequest, enqueueRebootRequest, isRebootMode } from "@/lib/host-stats/reboot-requests"
import { ID_PATTERN } from "@/lib/host-stats/report"
import { readSnapshot } from "@/lib/host-stats/store"
import { requireAdminForApi } from "@/lib/session"

export const dynamic = "force-dynamic"

async function readHostId(request: NextRequest): Promise<{ payload: Record<string, unknown>; error?: NextResponse }> {
    let payload: unknown
    try {
        payload = await request.json()
    } catch {
        return { payload: {}, error: NextResponse.json({ error: "JSONとして読めませんでした" }, { status: 400 }) }
    }
    const record = (payload ?? {}) as Record<string, unknown>
    if (typeof record.hostId !== "string" || !ID_PATTERN.test(record.hostId)) {
        return { payload: record, error: NextResponse.json({ error: "ホストの指定が正しくありません" }, { status: 400 }) }
    }
    return { payload: record }
}

/**
 * ホストの再起動を依頼する（#746）。`{ hostId, mode: "auto" | "now" }`
 *
 * 実行するのはホストのエージェント（再起動ユニット・root）で、依頼は次の受信の応答で渡る。
 * `auto` は条件（許可時間帯・ログインなし・apt が動いていない）がそろうまでホスト側で待つ。
 * **ホストが止まる操作のため、管理者のセッションでだけ受け付ける**（`OPS_API_TOKEN` では通さない）。
 */
export async function POST(request: NextRequest) {
    const { session, response } = await requireAdminForApi()
    if (response) return response

    const rejected = rejectCrossSiteRequest(request)
    if (rejected) return rejected

    const { payload, error } = await readHostId(request)
    if (error) return error
    const hostId = payload.hostId as string
    if (!isRebootMode(payload.mode)) {
        return NextResponse.json({ error: "再起動の種類が正しくありません" }, { status: 400 })
    }

    const snapshot = await readSnapshot(hostId)
    const result = await enqueueRebootRequest(
        hostId,
        snapshot?.reboot,
        snapshot?.maintenance?.rebootRequired === true,
        payload.mode
    )
    if (result === "unsupported") {
        return NextResponse.json({ error: "このホストでは画面からの再起動を実行できません" }, { status: 400 })
    }
    if (result === "nothing") {
        return NextResponse.json({ error: "このホストは再起動待ちではありません" }, { status: 409 })
    }

    if (result === "queued") {
        console.log(`[reboot] ${hostId} の再起動（${payload.mode}）を ${session.user.email} が依頼しました`)
    }
    return NextResponse.json({ ok: true, alreadyRequested: result === "exists" })
}

/** 再起動の予約を取り消す（#746）。`{ hostId }`。再起動を始めた後は取り消せない */
export async function DELETE(request: NextRequest) {
    const { session, response } = await requireAdminForApi()
    if (response) return response

    const rejected = rejectCrossSiteRequest(request)
    if (rejected) return rejected

    const { payload, error } = await readHostId(request)
    if (error) return error
    const hostId = payload.hostId as string

    const result = await cancelRebootRequest(hostId)
    if (result === "started") {
        return NextResponse.json({ error: "再起動を始めているため取り消せません" }, { status: 409 })
    }
    if (result === "cancelled") console.log(`[reboot] ${hostId} の再起動の依頼を ${session.user.email} が取り消しました`)
    return NextResponse.json({ ok: true })
}
