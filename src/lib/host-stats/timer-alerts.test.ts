import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, it } from "node:test"
import { processTimerAlerts } from "@/lib/host-stats/timer-alerts"
import type { PushMessage } from "@/lib/push/web-push"
import type { HostStatsTimer } from "@/types/host-stats"

const okTimer: HostStatsTimer = {
    name: "job",
    unit: "job.timer",
    available: true,
    loaded: true,
    active: true,
    result: "success",
    lastFinishedAt: "2026-10-26T00:00:00Z",
}
const failed = (finishedAt: string): HostStatsTimer => ({
    ...okTimer,
    result: "exit-code",
    exitStatus: 1,
    lastFinishedAt: finishedAt,
})

describe("定期ジョブの異常通知（プッシュ）", () => {
    let dir: string
    let posts: PushMessage[]
    let delivered: boolean

    beforeEach(() => {
        dir = mkdtempSync(path.join(tmpdir(), "timer-alerts-test-"))
        process.env.HOST_STATS_DATA_DIR = dir
        delete process.env.HOST_STATS_TIMER_FAILURE_THRESHOLD
        posts = []
        delivered = true
    })

    afterEach(() => {
        delete process.env.HOST_STATS_DATA_DIR
        rmSync(dir, { recursive: true, force: true })
    })

    const run = (timer: HostStatsTimer) =>
        processTimerAlerts({
            hostId: "h",
            hostLabel: "ホスト",
            timers: [timer],
            send: async (message) => {
                posts.push(message)
                return delivered
            },
        })

    it("失敗は1回だけ送り、同じ失敗の繰り返しでは送らない", async () => {
        await run(okTimer)
        await run(failed("2026-10-26T01:00:00Z"))
        await run(failed("2026-10-26T01:00:00Z"))
        assert.equal(posts.length, 1)
        assert.match(posts[0].title, /定期ジョブの異常/)
        assert.equal(posts[0].tag, "timer-h-job")
    })

    it("復旧は新規投稿しない", async () => {
        await run(failed("2026-10-26T01:00:00Z"))
        await run(okTimer)
        assert.equal(posts.length, 1)
        // 復旧後に再び失敗すれば新しい異常として送る
        await run(failed("2026-10-26T03:00:00Z"))
        assert.equal(posts.length, 2)
    })

    it("正常のままなら何も送らない", async () => {
        await run(okTimer)
        await run(okTimer)
        assert.equal(posts.length, 0)
    })

    it("1台にも届かなければ、次の受信で再送する", async () => {
        delivered = false
        await run(failed("2026-10-26T01:00:00Z"))
        delivered = true
        await run(failed("2026-10-26T01:00:00Z"))
        await run(failed("2026-10-26T01:00:00Z"))
        assert.equal(posts.length, 2)
    })
})
