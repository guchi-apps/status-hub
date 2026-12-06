import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import {
    APT_QUEUED_TTL_MS,
    enqueueAptRequest,
    readPendingApt,
    settleAptRequest,
} from "@/lib/host-stats/apt-requests"
import { parseHostStatsReport } from "@/lib/host-stats/report"
import type { HostStatsAptUpgrade } from "@/types/host-stats"

const NOW = 1_800_000_000_000
const LIST: HostStatsAptUpgrade = { packages: [], total: 3, held: 0 }

async function withDataDir(run: () => Promise<void>) {
    const dir = await mkdtemp(path.join(tmpdir(), "apt-requests-"))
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

test("申告の無いホストと更新0件は受け付けない", () =>
    withDataDir(async () => {
        assert.equal(await enqueueAptRequest("vps", undefined, NOW), "unsupported")
        assert.equal(await enqueueAptRequest("vps", { packages: [], total: 0 }, NOW), "nothing")
        assert.equal(await readPendingApt("vps", NOW), null)
    }))

test("二重に積まず、実行が始まったら渡すのをやめ、終わったら捨てる", () =>
    withDataDir(async () => {
        assert.equal(await enqueueAptRequest("vps", LIST, NOW), "queued")
        assert.equal(await enqueueAptRequest("vps", LIST, NOW + 1), "exists")
        assert.equal(await settleAptRequest("vps", LIST, NOW + 1), NOW)

        const running = { ...LIST, lastRun: { requestedAt: NOW, status: "running" as const } }
        assert.equal(await settleAptRequest("vps", running, NOW + 2), null)
        // 実行中は受け取り前の期限を過ぎても残る
        assert.equal(await readPendingApt("vps", NOW + APT_QUEUED_TTL_MS + 1), NOW)

        const done = { ...LIST, lastRun: { requestedAt: NOW, status: "ok" as const } }
        assert.equal(await settleAptRequest("vps", done, NOW + 3), null)
        assert.equal(await readPendingApt("vps", NOW + 4), null)
    }))

test("前回の結果は新しい依頼を完了にしない。受け取られない依頼は期限で消える", () =>
    withDataDir(async () => {
        const previous = { ...LIST, lastRun: { requestedAt: NOW - 10_000, status: "ok" as const } }
        assert.equal(await enqueueAptRequest("vps", previous, NOW), "queued")
        assert.equal(await settleAptRequest("vps", previous, NOW + 1), NOW)
        assert.equal(await settleAptRequest("vps", previous, NOW + APT_QUEUED_TTL_MS), null)
    }))

test("受信の解析: 一覧と結果を読み、総数が無ければ0件にしない", () => {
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
        aptUpgrade: {
            packages: [{ name: "apache2", from: "1", to: "2" }],
            total: 41,
            held: 2,
            lastRun: { requestedAt: NOW, status: "ok", upgraded: 40, held: 1 },
        },
    })
    assert.equal(report.aptUpgrade?.total, 41)
    assert.deepEqual(report.aptUpgrade?.packages, [{ name: "apache2", from: "1", to: "2" }])
    assert.equal(report.aptUpgrade?.lastRun?.upgraded, 40)

    assert.equal(parseHostStatsReport({ ...base, aptUpgrade: { packages: [] } }).aptUpgrade?.total, undefined)
    assert.equal(parseHostStatsReport(base).aptUpgrade, undefined)
})

test("Homebrewの一覧（#747）: 方式とOSの更新を読み、同じ依頼の仕組みで完了まで進む", () =>
    withDataDir(async () => {
        const report = parseHostStatsReport({
            version: 1,
            id: "macmini",
            hostname: "macmini",
            cpuPercent: 1,
            memory: { usedBytes: 1, totalBytes: 2, usedPercent: 50 },
            disks: [{ path: "/", usedBytes: 1, totalBytes: 2, usedPercent: 50 }],
            loadAverage: [0, 0, 0],
            uptimeSeconds: 1,
            aptUpgrade: {
                manager: "brew",
                packages: [{ name: "node@24", from: "24.22.3_1", to: "24.23.0_1" }],
                total: 1,
                held: 0,
                osUpdates: [{ name: "macOS 27.2.1", restart: true }],
            },
        })
        const list = report.aptUpgrade
        assert.ok(list)
        assert.equal(list.manager, "brew")
        assert.deepEqual(list.osUpdates, [{ name: "macOS 27.2.1", restart: true }])

        assert.equal(await enqueueAptRequest("macmini", list, NOW), "queued")
        assert.equal(await settleAptRequest("macmini", list, NOW + 1), NOW)
        const done = { ...list, lastRun: { requestedAt: NOW, status: "ok" as const, upgraded: 1 } }
        assert.equal(await settleAptRequest("macmini", done, NOW + 2), null)
        assert.equal(await readPendingApt("macmini", NOW + 3), null)
    }))
