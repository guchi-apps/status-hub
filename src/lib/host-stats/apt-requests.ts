import fs from "fs/promises"
import path from "path"
import { ID_PATTERN } from "@/lib/host-stats/report"
import { getHostDataDir, writeFileAtomic } from "@/lib/host-stats/store"
import type { HostStatsAptUpgrade } from "@/types/host-stats"

/**
 * システム更新（apt の通常更新、macOSは Homebrew。#747）の依頼（#722）。方式はホストが決め、ここでは区別しない。掃除の依頼（`cleanup-requests.ts`）と同じく、
 * ここへ積んでエージェントの毎分の POST の応答（`aptUpgradeRequest`）で渡す。
 * 渡すのは依頼時刻だけで、パッケージ名やオプションは渡さない（実行内容はエージェント側に固定）。
 * 依頼はホストごとに1件だけ持つ。
 */

/** 受け取られないまま（エージェントが止まっている・更新ユニットが未設置）の依頼を捨てるまでの時間 */
export const APT_QUEUED_TTL_MS = 15 * 60_000

/** 実行中のまま結果が戻らない依頼を捨てるまでの時間 */
export const APT_RUNNING_TTL_MS = 2 * 3_600_000

export type AptEnqueueResult = "queued" | "exists" | "unsupported" | "nothing"

interface AptRequest {
    requestedAt: number
    /** エージェントが実行を始めた（running の結果が届いた）か */
    started?: boolean
}

function getRequestPath(hostId: string): string {
    if (!ID_PATTERN.test(hostId)) throw new Error("invalid host id")
    return path.join(getHostDataDir(hostId), "apt-request.json")
}

let queue: Promise<unknown> = Promise.resolve()

function serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task)
    queue = run.catch(() => undefined)
    return run
}

/** 生きている依頼を返す。無い・壊れている・期限切れは null */
async function readRequest(hostId: string, now: number): Promise<AptRequest | null> {
    const file = getRequestPath(hostId)
    try {
        const parsed = JSON.parse(await fs.readFile(file, "utf8")) as AptRequest | null
        if (!parsed || !Number.isInteger(parsed.requestedAt)) return null
        const ttl = parsed.started ? APT_RUNNING_TTL_MS : APT_QUEUED_TTL_MS
        return now - parsed.requestedAt < ttl ? parsed : null
    } catch {
        return null
    }
}

async function writeRequest(hostId: string, request: AptRequest | null): Promise<void> {
    await writeFileAtomic(getRequestPath(hostId), `${JSON.stringify(request)}\n`)
}

/** 依頼を積む。エージェントが更新できると申告しているホストだけを受け付ける */
export async function enqueueAptRequest(
    hostId: string,
    aptUpgrade: HostStatsAptUpgrade | undefined,
    now: number = Date.now()
): Promise<AptEnqueueResult> {
    if (!aptUpgrade) return "unsupported"
    if (aptUpgrade.total === 0) return "nothing"

    return serialize(async () => {
        if ((await readRequest(hostId, now)) || aptUpgrade.lastRun?.status === "running") return "exists"
        await writeRequest(hostId, { requestedAt: now })
        return "queued"
    })
}

/**
 * 受信のたびに呼ぶ。終わった依頼を捨て、まだ始まっていなければ依頼時刻を返す（エージェントへ渡す）。
 */
export async function settleAptRequest(
    hostId: string,
    aptUpgrade: HostStatsAptUpgrade | undefined,
    now: number = Date.now()
): Promise<number | null> {
    return serialize(async () => {
        const request = await readRequest(hostId, now)
        if (!request) return null

        const run = aptUpgrade?.lastRun
        const sameRun = run !== undefined && run.requestedAt === request.requestedAt

        if (run !== undefined && run.requestedAt >= request.requestedAt && !(sameRun && run.status === "running")) {
            await writeRequest(hostId, null)
            return null
        }
        if (sameRun) {
            if (!request.started) await writeRequest(hostId, { ...request, started: true })
            return null
        }
        return request.started ? null : request.requestedAt
    })
}

/** 画面に出す、まだ終わっていない依頼の時刻。書き換えはしない */
export async function readPendingApt(hostId: string, now: number = Date.now()): Promise<number | null> {
    return (await readRequest(hostId, now))?.requestedAt ?? null
}
