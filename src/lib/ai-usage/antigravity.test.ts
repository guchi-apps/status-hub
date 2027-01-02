import { strict as assert } from "node:assert"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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
        assert.equal(usage.windows[0].note, undefined)
        assert.equal(usage.windows[0].label, "週間")
        assert.equal(usage.windows[0].windowSeconds, 7 * 24 * 60 * 60)
    })
    it("リセット時刻の無い未使用の枠が混ざっていても全体を表示する", () => {
        const unused = { group: "モデル B", window: "weekly", remaining: 1 }
        for (const item of [unused, { ...unused, resetsAt: null }]) {
            const data = parseAntigravity({ ...sample, windows: [...sample.windows, item] })!
            const usage = toAntigravityUsage(data, now)
            assert.equal(usage.status, "ok")
            assert.equal(usage.windows.length, 2)
            assert.equal(usage.windows[1].usedPercent, 0)
            assert.equal(usage.windows[1].resetsAt, null)
        }
        const bad = parseAntigravity({ ...sample, windows: [{ ...unused, resetsAt: "invalid" }] })!
        assert.equal(bad.status, "error")
    })
    it("取得スクリプトと送信側が未使用の枠を通す", () => {
        const dir = mkdtempSync(join(tmpdir(), "antigravity-"))
        try {
            const output = {
                status: "SUCCESS",
                command: { name: "usage", data: { groups: [{ name: "モデル A", buckets: [
                    { id: "example-weekly", window: "weekly", remaining_fraction: 1 },
                    { id: "example-5h", window: "five_hour", remaining_fraction: 0.5, reset_time: "2026-01-01T15:00:00Z" },
                ] }] } },
            }
            const cli = join(dir, "agy")
            writeFileSync(cli, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(output)}\nJSON\n`)
            chmodSync(cli, 0o755)
            execFileSync("python3", ["scripts/host-stats/antigravity-usage.py"], {
                env: { ...process.env, ANTIGRAVITY_CLI: cli, XDG_STATE_HOME: dir },
            })
            const statusFile = join(dir, "status-hub", "antigravity.json")

            // agent.sh に埋め込まれた検査スクリプトを取り出して、そのまま実行する
            const agent = readFileSync("scripts/host-stats/agent.sh", "utf8")
            const filter = agent.match(/antigravity="\$\(python3 -c '\n([\s\S]*?)\n' "\$ANTIGRAVITY_STATUS_FILE"/)![1]
            const sent = parseAntigravity(JSON.parse(execFileSync("python3", ["-c", filter, statusFile], { encoding: "utf8" })))!

            assert.equal(sent.status, "ok")
            assert.deepEqual(sent.windows.map((item) => item.resetsAt), [null, "2026-01-01T15:00:00Z"])
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
    it("Geminiの枠だけを5時間・週間の順に出す", () => {
        const window = (group: string, name: string) => ({ group, window: name, remaining: 1, resetsAt: null })
        const data = parseAntigravity({
            ...sample,
            windows: ["Gemini Models", "Claude and GPT models"].flatMap((group) => [
                window(group, "weekly"),
                window(group, "5h"),
            ]),
        })!
        assert.deepEqual(
            toAntigravityUsage(data, now).windows.map((item) => [item.label, item.note, item.windowSeconds]),
            [["5時間", undefined, 18_000], ["週間", undefined, 604_800]]
        )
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
