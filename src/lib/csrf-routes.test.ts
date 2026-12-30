import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"

/** ログインセッションを受ける書き込みルートが、CSRFの確認を通していることを確かめる（#466・#923） */
describe("セッションで受ける書き込みルート", () => {
    const apiDir = path.join(process.cwd(), "src", "app", "api")
    const files = readdirSync(apiDir, { recursive: true, encoding: "utf8" }).filter((file) =>
        file.endsWith("route.ts")
    )

    it("CSRFの確認を呼んでいる", () => {
        const missing = files.filter((file) => {
            // 同じファイルのGET（読み取り）の認証に引っかからないよう、export ごとに切り出して見る
            const handlers = readFileSync(path.join(apiDir, file), "utf8").split(/^(?=export )/m)
            return handlers.some((handler) => {
                const writes = /^export\s+(async\s+)?(function|const)\s+(POST|PUT|PATCH|DELETE)\b/.test(handler)
                const session = /require(Session\w*|Admin\w*)\(|getSession\(/.test(handler)
                return writes && session && !/rejectCrossSiteRequest\(/.test(handler)
            })
        })
        assert.deepEqual(missing, [])
    })
})
