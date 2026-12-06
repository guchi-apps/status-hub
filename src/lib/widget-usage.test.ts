import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { FIVE_HOUR_SECONDS, makeProvider, makeSnapshot, makeWindow, WEEK_SECONDS } from "@/lib/ai-usage/test-support"
import { toWidgetUsage } from "@/lib/widget-usage"
import type { HeldWindows } from "@/lib/pi-ai-quota"

const RESET = new Date(Date.UTC(2026, 8, 20)).toISOString()

const claude = makeProvider("claude", [
    makeWindow({ label: "5時間", usedPercent: 41.6, windowSeconds: FIVE_HOUR_SECONDS, resetsAt: RESET }),
    makeWindow({ usedPercent: 63, windowSeconds: WEEK_SECONDS, resetsAt: RESET }),
    makeWindow({ usedPercent: 99, windowSeconds: WEEK_SECONDS, note: "Opus", resetsAt: RESET }),
])
const chatgpt = makeProvider("chatgpt", [
    makeWindow({ label: "5時間", usedPercent: 18, windowSeconds: FIVE_HOUR_SECONDS, resetsAt: RESET }),
    makeWindow({ usedPercent: 28, windowSeconds: WEEK_SECONDS, resetsAt: RESET }),
])

describe("toWidgetUsage", () => {
    it("4枠を返し、noteのある週間枠（Opusなど）を取り違えない", () => {
        const result = toWidgetUsage(makeSnapshot([claude, chatgpt]), new Map() as HeldWindows)
        assert.deepEqual(
            result.slots.map((slot) => [slot.id, slot.usedPercent, slot.stale]),
            [
                ["claude_5h", 42, false],
                ["claude_7d", 63, false],
                ["chatgpt_5h", 18, false],
                ["chatgpt_7d", 28, false],
            ]
        )
        assert.equal(result.slots[0].resetsAt, Date.parse(RESET))
        assert.equal(result.slots[0].durationMs, FIVE_HOUR_SECONDS * 1000)
    })

    it("取得に失敗した提供元は直前の値をstaleで返し、一度も取れていなければnull", () => {
        const store: HeldWindows = new Map()
        toWidgetUsage(makeSnapshot([claude]), store)
        const failed = makeProvider("claude", [], { status: "error" })
        const result = toWidgetUsage(makeSnapshot([failed, makeProvider("chatgpt", [], { status: "error" })]), store)
        assert.equal(result.slots[1].usedPercent, 63)
        assert.equal(result.slots[1].stale, true)
        assert.equal(result.slots[2].usedPercent, null)
        assert.equal(result.slots[2].stale, false)
    })
})
