import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { parseHostStatsReport } from "@/lib/host-stats/report"
import { toWidgetHosts } from "@/lib/widget-hosts"
import type { HostStatsHostView } from "@/types/host-stats"

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0)

function view(id: string, extra: Record<string, unknown> = {}, online = true): HostStatsHostView {
    const latest = {
        ...parseHostStatsReport({
            version: 1,
            id,
            hostname: `${id}-host`,
            cpuPercent: 3.7,
            memory: { usedBytes: 1, totalBytes: 2, usedPercent: 75.4 },
            swap: { usedBytes: 1, totalBytes: 2, usedPercent: 64.4 },
            disks: [
                { path: "/", usedBytes: 1, totalBytes: 2, usedPercent: 55.2 },
                { path: "/data", usedBytes: 1, totalBytes: 2, usedPercent: 81.6 },
            ],
            loadAverage: [0, 0, 0],
            uptimeSeconds: 100,
            services: [],
            ...extra,
        }),
        id,
        receivedAt: new Date(NOW - 30_000).toISOString(),
    }
    return { id, label: id.toUpperCase(), latest, ageSeconds: 30, online, history: [] }
}

describe("toWidgetHosts", () => {
    it("使用率を整数にし、DISKは最も高いディスクを選ぶ", () => {
        const [host] = toWidgetHosts([view("vps")], NOW).hosts
        assert.deepEqual(
            [host.cpu, host.memory, host.swap, host.disk, host.online, host.label, host.hostname],
            [4, 75, 64, 82, true, "VPS", "vps-host"]
        )
        assert.equal(host.receivedAt, NOW - 30_000)
    })

    it("渡された並びを変えない", () => {
        const result = toWidgetHosts([view("b"), view("a")], NOW)
        assert.deepEqual(result.hosts.map((host) => host.id), ["b", "a"])
        assert.equal(result.fetchedAt, NOW)
    })

    it("Swapが無いホストはnull、メモリ圧迫は届いたときだけ持つ", () => {
        const [pi] = toWidgetHosts([view("pi0w", { swap: undefined })], NOW).hosts
        assert.equal(pi.swap, null)
        assert.equal(pi.memoryPressure, null)
        const [mac] = toWidgetHosts([view("macmini", { memoryPressure: "warning" })], NOW).hosts
        assert.equal(mac.memoryPressure, "warning")
    })

    it("オフラインでも最後の値を持ち、onlineだけがfalseになる", () => {
        const [host] = toWidgetHosts([view("vps", {}, false)], NOW).hosts
        assert.equal(host.online, false)
        assert.equal(host.cpu, 4)
    })
})
