import fs from "fs/promises"
import path from "path"
import { ID_PATTERN } from "@/lib/host-stats/report"
import { getHostDataDir, writeFileAtomic } from "@/lib/host-stats/store"
import type { HostRebootMode, HostRebootPending, HostStatsReboot } from "@/types/host-stats"

/**
 * 再起動の依頼（#746）。システム更新の依頼（`apt-requests.ts`）と同じく、ここへ積んで
 * エージェントの毎分の POST の応答（`rebootRequest`・`rebootMode`）で渡す。
 *
 * - `auto`（安全なときに再起動）: 期限までの間、毎分渡し続ける。条件（許可時間帯・ログインなし・
 *   apt が動いていない）がそろったかはホストのエージェントが判定し、そろった回だけ再起動する
 * - `now`（今すぐ）: 次の受信で渡し、エージェントは条件を見ずに再起動する
 *
 * **渡すのは依頼時刻と種類だけ。** 再起動のコマンドや条件はエージェント側に固定してある。
 * 依頼はホストごとに1件だけ持つ。
 */

/** 予約（auto）を捨てるまでの時間 */
export const REBOOT_AUTO_TTL_MS = 7 * 24 * 3_600_000

/** 今すぐ（now）の依頼が受け取られないまま捨てるまでの時間 */
export const REBOOT_NOW_TTL_MS = 15 * 60_000

/** 再起動を始めたまま、起動し直した結果が戻らない依頼を捨てるまでの時間 */
export const REBOOT_STARTED_TTL_MS = 30 * 60_000

export type RebootEnqueueResult = "queued" | "exists" | "unsupported" | "nothing"
export type RebootCancelResult = "cancelled" | "started" | "none"

interface RebootRequest {
    requestedAt: number
    mode: HostRebootMode
    /** エージェントが再起動を始めた（rebooting の結果が届いた）時刻 */
    startedAt?: number
}

export function isRebootMode(value: unknown): value is HostRebootMode {
    return value === "auto" || value === "now"
}

function getRequestPath(hostId: string): string {
    if (!ID_PATTERN.test(hostId)) throw new Error("invalid host id")
    return path.join(getHostDataDir(hostId), "reboot-request.json")
}

let queue: Promise<unknown> = Promise.resolve()

function serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task)
    queue = run.catch(() => undefined)
    return run
}

function expiresAt(request: RebootRequest): number {
    if (request.startedAt !== undefined) return request.startedAt + REBOOT_STARTED_TTL_MS
    return request.requestedAt + (request.mode === "auto" ? REBOOT_AUTO_TTL_MS : REBOOT_NOW_TTL_MS)
}

/** 生きている依頼を返す。無い・壊れている・期限切れは null */
async function readRequest(hostId: string, now: number): Promise<RebootRequest | null> {
    try {
        const parsed = JSON.parse(await fs.readFile(getRequestPath(hostId), "utf8")) as RebootRequest | null
        if (!parsed || !Number.isInteger(parsed.requestedAt) || !isRebootMode(parsed.mode)) return null
        if (parsed.startedAt !== undefined && !Number.isInteger(parsed.startedAt)) return null
        return now < expiresAt(parsed) ? parsed : null
    } catch {
        return null
    }
}

async function writeRequest(hostId: string, request: RebootRequest | null): Promise<void> {
    await writeFileAtomic(getRequestPath(hostId), `${JSON.stringify(request)}\n`)
}

/**
 * 依頼を積む。エージェントが再起動を受け付けると申告していて、再起動待ちのホストだけを受け付ける。
 * 予約中に「今すぐ」を押したときは種類を差し替える（逆も同じ）。再起動を始めた後は受け付けない。
 */
export async function enqueueRebootRequest(
    hostId: string,
    reboot: HostStatsReboot | undefined,
    rebootRequired: boolean,
    mode: HostRebootMode,
    now: number = Date.now()
): Promise<RebootEnqueueResult> {
    if (!reboot) return "unsupported"
    if (!rebootRequired) return "nothing"

    return serialize(async () => {
        const current = await readRequest(hostId, now)
        if (current && (current.startedAt !== undefined || current.mode === mode)) return "exists"
        await writeRequest(hostId, { requestedAt: now, mode })
        return "queued"
    })
}

/** 予約を取り消す。再起動を始めた後は取り消せない */
export async function cancelRebootRequest(hostId: string, now: number = Date.now()): Promise<RebootCancelResult> {
    return serialize(async () => {
        const current = await readRequest(hostId, now)
        if (!current) return "none"
        if (current.startedAt !== undefined) return "started"
        await writeRequest(hostId, null)
        return "cancelled"
    })
}

/**
 * 受信のたびに呼ぶ。終わった・要らなくなった依頼を捨て、まだ始まっていなければ依頼を返す（エージェントへ渡す）。
 */
export async function settleRebootRequest(
    hostId: string,
    reboot: HostStatsReboot | undefined,
    rebootRequired: boolean,
    now: number = Date.now()
): Promise<{ requestedAt: number; mode: HostRebootMode } | null> {
    return serialize(async () => {
        const request = await readRequest(hostId, now)
        if (!request) return null

        const run = reboot?.lastRun
        if (run && run.requestedAt === request.requestedAt) {
            if (run.status === "rebooting") {
                if (request.startedAt === undefined) await writeRequest(hostId, { ...request, startedAt: now })
                return null
            }
            // 起動し直した・失敗した。結果は lastRun として画面に出る
            await writeRequest(hostId, null)
            return null
        }
        // 後から積まれた別の依頼で再起動済み、またはもう再起動待ちではない
        if ((run && run.requestedAt > request.requestedAt) || !reboot || !rebootRequired) {
            await writeRequest(hostId, null)
            return null
        }
        if (request.startedAt !== undefined) return null
        return { requestedAt: request.requestedAt, mode: request.mode }
    })
}

/** 画面に出す、まだ終わっていない依頼。書き換えはしない */
export async function readPendingReboot(hostId: string, now: number = Date.now()): Promise<HostRebootPending | null> {
    const request = await readRequest(hostId, now)
    if (!request) return null
    return {
        requestedAt: request.requestedAt,
        mode: request.mode,
        expiresAt: expiresAt(request),
        started: request.startedAt !== undefined,
    }
}
