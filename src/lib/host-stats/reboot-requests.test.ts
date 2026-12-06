import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import {
    REBOOT_AUTO_TTL_MS,
    REBOOT_NOW_TTL_MS,
    REBOOT_STARTED_TTL_MS,
    cancelRebootRequest,
    enqueueRebootRequest,
    readPendingReboot,
    settleRebootRequest,
} from "@/lib/host-stats/reboot-requests"
import { parseHostStatsReport } from "@/lib/host-stats/report"
import type { HostStatsReboot, HostStatsRebootRun } from "@/types/host-stats"

const NOW = 1_800_000_000_000
const REBOOT: HostStatsReboot = {
    packages: ["linux-image-generic"],
    conditions: { window: "04:00-06:00", inWindow: false, logins: 0, aptBusy: false },
}

function withRun(run: Omit<HostStatsRebootRun, "mode"> & { mode?: HostStatsRebootRun["mode"] }): HostStatsReboot {
    return { ...REBOOT, lastRun: { mode: "auto", ...run } }
}

async function withDataDir(run: () => Promise<void>) {
    const dir = await mkdtemp(path.join(tmpdir(), "reboot-requests-"))
    const previous = process.env.HOST_STATS_DATA_DIR
    process.env.HOST_STATS_DATA_DIR = dir
    try {
        await run()
    } finally {
        if (previous === undefined) delete process.env.HOST_STATS_DATA_DIR
        else process.env.HOST_STATS_DATA_DIR = previous
        await rm(dir, { recursive: true, force: true })
    }
}

test("申告の無いホストと再起動待ちでないホストは受け付けない", () =>
    withDataDir(async () => {
        assert.equal(await enqueueRebootRequest("vps", undefined, true, "auto", NOW), "unsupported")
        assert.equal(await enqueueRebootRequest("vps", REBOOT, false, "now", NOW), "nothing")
        assert.equal(await readPendingReboot("vps", NOW), null)
    }))

test("予約は期限まで毎回渡し、再起動を始めたら渡すのをやめ、起動し直したら捨てる", () =>
    withDataDir(async () => {
        assert.equal(await enqueueRebootRequest("vps", REBOOT, true, "auto", NOW), "queued")
        assert.equal(await enqueueRebootRequest("vps", REBOOT, true, "auto", NOW + 1), "exists")
        assert.deepEqual(await settleRebootRequest("vps", REBOOT, true, NOW + 60_000), { requestedAt: NOW, mode: "auto" })
        // 条件がそろわない間も、何日でも渡し続ける
        assert.deepEqual(await settleRebootRequest("vps", REBOOT, true, NOW + 3 * 86_400_000), {
            requestedAt: NOW,
            mode: "auto",
        })
        assert.equal((await readPendingReboot("vps", NOW + 1))?.expiresAt, NOW + REBOOT_AUTO_TTL_MS)

        const started = NOW + 4 * 86_400_000
        const rebooting = withRun({ requestedAt: NOW, status: "rebooting" })
        assert.equal(await settleRebootRequest("vps", rebooting, true, started), null)
        assert.equal((await readPendingReboot("vps", started + 1))?.started, true)
        // 始めた後は取り消せず、別の依頼も積めない
        assert.equal(await cancelRebootRequest("vps", started + 1), "started")
        assert.equal(await enqueueRebootRequest("vps", rebooting, true, "now", started + 1), "exists")
        // 始めた後は予約の期限ではなく、始めてからの時間で切れる
        assert.equal((await readPendingReboot("vps", started + REBOOT_STARTED_TTL_MS - 1))?.started, true)

        const done = withRun({ requestedAt: NOW, status: "ok" })
        assert.equal(await settleRebootRequest("vps", done, false, started + 120_000), null)
        assert.equal(await readPendingReboot("vps", started + 120_001), null)
    }))

test("予約は期限で消え、取り消せる", () =>
    withDataDir(async () => {
        assert.equal(await enqueueRebootRequest("vps", REBOOT, true, "auto", NOW), "queued")
        assert.equal(await settleRebootRequest("vps", REBOOT, true, NOW + REBOOT_AUTO_TTL_MS), null)

        const later = NOW + REBOOT_AUTO_TTL_MS + 1
        assert.equal(await enqueueRebootRequest("vps", REBOOT, true, "auto", later), "queued")
        assert.equal(await cancelRebootRequest("vps", later + 1), "cancelled")
        assert.equal(await settleRebootRequest("vps", REBOOT, true, later + 2), null)
        assert.equal(await cancelRebootRequest("vps", later + 3), "none")
    }))

test("予約中に今すぐを押すと差し替わり、今すぐは受け取られないまま期限で消える", () =>
    withDataDir(async () => {
        assert.equal(await enqueueRebootRequest("vps", REBOOT, true, "auto", NOW), "queued")
        assert.equal(await enqueueRebootRequest("vps", REBOOT, true, "now", NOW + 10), "queued")
        assert.deepEqual(await settleRebootRequest("vps", REBOOT, true, NOW + 20), { requestedAt: NOW + 10, mode: "now" })
        assert.equal(await settleRebootRequest("vps", REBOOT, true, NOW + 10 + REBOOT_NOW_TTL_MS), null)
    }))

test("再起動待ちが解消した・前回の結果は、新しい依頼を渡さない／完了にしない", () =>
    withDataDir(async () => {
        const previous = withRun({ requestedAt: NOW - 10_000, status: "ok" })
        assert.equal(await enqueueRebootRequest("vps", previous, true, "auto", NOW), "queued")
        assert.deepEqual(await settleRebootRequest("vps", previous, true, NOW + 1), { requestedAt: NOW, mode: "auto" })
        // 手で再起動したなどで再起動待ちでなくなったら、予約は要らない
        assert.equal(await settleRebootRequest("vps", previous, false, NOW + 2), null)
        assert.equal(await readPendingReboot("vps", NOW + 3), null)
    }))

test("受信の解析: 条件と結果を読み、欠けた条件は満たしていない側に倒す", () => {
    const base = {
        version: 1,
        id: "vps",
        hostname: "vps",
        cpuPercent: 1,
        memory: { usedBytes: 1, totalBytes: 2, usedPercent: 50 },
        disks: [{ path: "/", usedBytes: 1, totalBytes: 2, usedPercent: 50 }],
        loadAverage: [0, 0, 0],
        uptimeSeconds: 1,
    }
    const report = parseHostStatsReport({
        ...base,
        reboot: {
            requiredSince: "2026-12-05T00:00:00Z",
            packages: ["linux-image-generic", "libc6", 3],
            conditions: { window: "04:00-06:00", inWindow: true, logins: 1, aptBusy: false },
            lastRun: { requestedAt: NOW, mode: "now", status: "ok", finishedAt: "2026-12-05T04:03:00Z" },
        },
    })
    assert.deepEqual(report.reboot?.packages, ["linux-image-generic", "libc6"])
    assert.equal(report.reboot?.conditions.logins, 1)
    assert.equal(report.reboot?.conditions.aptBusy, false)
    assert.equal(report.reboot?.lastRun?.mode, "now")

    const partial = parseHostStatsReport({
        ...base,
        reboot: { packages: [], conditions: { window: "04:00-06:00", logins: 0 } },
    })
    assert.equal(partial.reboot?.conditions.inWindow, false)
    assert.equal(partial.reboot?.conditions.aptBusy, true)
    assert.equal(parseHostStatsReport(base).reboot, undefined)
})
