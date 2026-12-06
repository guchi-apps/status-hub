import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { redirectStateFile } from "@/lib/ai-usage/test-support"
import { issueWidgetToken, MAX_TOKENS_PER_USER, revokeWidgetToken, verifyWidgetToken } from "@/lib/widget-token"

describe("ウィジェット用トークン", () => {
    it("ログアウト時の失効は指定した端末のトークンだけを消す", async (t) => {
        redirectStateFile(t, "WIDGET_TOKENS_PATH")
        const mine = await issueWidgetToken("a@example.com")
        const mineOtherDevice = await issueWidgetToken("a@example.com")
        const other = await issueWidgetToken("b@example.com")
        assert.equal(await revokeWidgetToken("a@example.com", mine), 1)
        assert.equal(await verifyWidgetToken(mine), null)
        assert.equal(await verifyWidgetToken(mineOtherDevice), "a@example.com")
        assert.equal(await verifyWidgetToken(other), "b@example.com")
        // 他人のトークンは、持ち主が合わなければ消えない
        assert.equal(await revokeWidgetToken("a@example.com", other), 0)
        assert.equal(await verifyWidgetToken(other), "b@example.com")
    })

    it("発行したトークンから持ち主を引け、ファイルには平文を残さない", async (t) => {
        const file = redirectStateFile(t, "WIDGET_TOKENS_PATH")
        const token = await issueWidgetToken("a@example.com")
        assert.equal(await verifyWidgetToken(token), "a@example.com")
        assert.equal(readFileSync(file, "utf8").includes(token), false)
    })

    it("未知・空のトークンは通さない", async (t) => {
        redirectStateFile(t, "WIDGET_TOKENS_PATH")
        await issueWidgetToken("a@example.com")
        assert.equal(await verifyWidgetToken("nope"), null)
        assert.equal(await verifyWidgetToken(""), null)
    })

    it("同じ持ち主の上限を超えたら古い順に失効する（他人のぶんは残す）", async (t) => {
        redirectStateFile(t, "WIDGET_TOKENS_PATH")
        const other = await issueWidgetToken("b@example.com", new Date(Date.UTC(2026, 0, 1)))
        const tokens: string[] = []
        for (let i = 0; i < MAX_TOKENS_PER_USER + 1; i += 1) {
            tokens.push(await issueWidgetToken("a@example.com", new Date(Date.UTC(2026, 0, 2 + i))))
        }
        assert.equal(await verifyWidgetToken(tokens[0]), null)
        assert.equal(await verifyWidgetToken(tokens[1]), "a@example.com")
        assert.equal(await verifyWidgetToken(other), "b@example.com")
    })
})
