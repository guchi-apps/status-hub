import { strict as assert } from "node:assert"
import { describe, it } from "node:test"
import { parseAntigravity } from "@/lib/host-stats/antigravity"
import { toAntigravityUsage } from "@/lib/ai-usage/antigravity"

const now = Date.parse("2026-01-01T12:00:00Z")
const sample = {
    observedAt: "2026-01-01T11:55:00Z",
    status: "ok",
    windows: [{ group: "モデル A", window: "weekly", remaining: 0.625, resetsAt: "2026-01-07T00:00:00Z" }],
}

describe("Antigravity の利用枠", () => {
    it("モデル群と観測時刻を維持して残量から使用率へ変換する", () => {
        const data = parseAntigravity(sample)!
        const usage = toAntigravityUsage(data, now)
        assert.equal(usage.status, "ok")
        assert.equal(usage.observedAt, sample.observedAt)
        assert.equal(usage.windows[0].usedPercent, 37.5)
        assert.equal(usage.windows[0].note, "モデル A")
        assert.equal(usage.windows[0].label, "週間")
        assert.equal(usage.windows[0].windowSeconds, null)
    })
    it("古い観測や未来にずれた時計は取得不可にする", () => {
        const data = parseAntigravity(sample)!
        assert.equal(toAntigravityUsage(data, now + 16 * 60_000).status, "error")
        assert.equal(toAntigravityUsage(data, now - 7 * 60_000).status, "error")
    })
    it("不正な枠や取得失敗を 0% として表示しない", () => {
        const bad = parseAntigravity({ ...sample, windows: [{ ...sample.windows[0], remaining: 1.1 }] })!
        assert.equal(bad.status, "error")
        assert.deepEqual(toAntigravityUsage(bad, now).windows, [])
        assert.equal(parseAntigravity({ ...sample, status: "error", windows: [] })?.status, "error")
        assert.equal(parseAntigravity(undefined), undefined)
        assert.equal(parseAntigravity({ ...sample, observedAt: "invalid" }), undefined)
    })
})
