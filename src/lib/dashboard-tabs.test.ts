import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { resolveTabId, TAB_IDS } from "@/lib/dashboard-tabs"

describe("resolveTabId", () => {
    it("いまのタブはそのまま開く", () => {
        for (const tab of TAB_IDS) assert.equal(resolveTabId(tab), tab)
    })

    it("通知・ウィジェット・端末に残る usage は AI タブにする", () => {
        assert.equal(resolveTabId("usage"), "ai")
    })

    it("知らない値は開かない", () => {
        for (const value of ["", "unknown", null, undefined, 1]) assert.equal(resolveTabId(value), null)
    })
})
