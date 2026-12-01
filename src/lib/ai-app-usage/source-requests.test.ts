import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { buildSourceRequestUrl } from "@/lib/ai-app-usage/source-requests"

describe("buildSourceRequestUrl", () => {
    it("追加の依頼は、記入欄入りの新規Issue画面を指す", () => {
        const url = new URL(buildSourceRequestUrl())

        assert.equal(url.origin + url.pathname, "https://github.com/guchi-apps/status-hub/issues/new")
        assert.equal(url.searchParams.get("title"), "アプリ別AI利用の連携先を追加する")
        assert.match(url.searchParams.get("body") ?? "", /使用量APIのURL/)
    })

    it("変更の依頼はアプリ名入りで、記号を含む名前もそのまま渡る", () => {
        const url = new URL(buildSourceRequestUrl("A&B #1"))

        assert.equal(url.searchParams.get("title"), "アプリ別AI利用の連携先「A&B #1」を変更する")
        assert.match(url.searchParams.get("body") ?? "", /対象のアプリ: A&B #1/)
    })
})
