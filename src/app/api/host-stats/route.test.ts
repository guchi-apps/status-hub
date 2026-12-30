import assert from "node:assert/strict"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { after, describe, it } from "node:test"
import type { NextRequest } from "next/server"

const dir = mkdtempSync(path.join(tmpdir(), "host-stats-route-"))
process.env.HOST_STATS_DATA_DIR = dir
process.env.HOST_STATS_TOKEN = ""
process.env.HOST_STATS_TOKEN_ALPHA = "alpha-value"
after(() => rmSync(dir, { recursive: true, force: true }))

const report = (id: string) => ({
    version: 1,
    id,
    hostname: id,
    cpuPercent: 1,
    memory: { totalBytes: 100, usedBytes: 1, usedPercent: 1 },
    disks: [{ path: "/", totalBytes: 100, usedBytes: 1, usedPercent: 1 }],
    loadAverage: [0, 0, 0],
    uptimeSeconds: 1,
})

async function post(token: string, id: string) {
    const { POST } = await import("@/app/api/host-stats/route")
    return POST(
        new Request("http://localhost/api/host-stats", {
            method: "POST",
            headers: { authorization: `Bearer ${token}` },
            body: JSON.stringify(report(id)),
        }) as NextRequest
    )
}

describe("POST /api/host-stats の拒否", () => {
    it("一致しない値は401", async () => {
        assert.equal((await post("other", "alpha")).status, 401)
    })

    it("別のホストを名乗ると403で、何も保存しない", async () => {
        const response = await post("alpha-value", "beta")
        assert.equal(response.status, 403, await response.text())
        assert.equal(existsSync(path.join(dir, "beta")), false)
    })
})
