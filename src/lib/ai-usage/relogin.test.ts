import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { describe, it, type TestContext } from "node:test"
import { pollChatGptLogin, startRelogin, submitClaudeCode } from "@/lib/ai-usage/relogin"
import { redirectStateFile } from "@/lib/ai-usage/test-support"
import { getAccessToken, readState, RefreshTokenRevokedError } from "@/lib/ai-usage/token-store"

/** 環境変数を差し替え、テストの後で戻す */
function setEnv(t: TestContext, name: string, value: string) {
    const previous = process.env[name]
    process.env[name] = value
    t.after(() => {
        if (previous === undefined) delete process.env[name]
        else process.env[name] = previous
    })
}

/** `fetch` を、順に返す作り物の応答へ差し替える */
function fakeFetch(t: TestContext, responses: { status?: number; body: unknown }[]) {
    const calls: { url: string; body: string }[] = []
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        calls.push({ url: String(url), body: String(init.body) })
        const next = responses.shift()
        if (!next) throw new Error("想定より多く呼ばれました")
        return new Response(JSON.stringify(next.body), { status: next.status ?? 200 })
    })
    t.mock.method(console, "error", () => {})
    return calls
}

function prepare(t: TestContext) {
    const file = redirectStateFile(t, "AI_USAGE_STATE_PATH")
    setEnv(t, "ANTHROPIC_OAUTH_REFRESH_TOKEN", "env-claude")
    setEnv(t, "OPENAI_CHATGPT_REFRESH_TOKEN", "env-chatgpt")
    writeFileSync(
        file,
        JSON.stringify({ claude: { seededFrom: "env-claude", refreshToken: "old", refreshTokenExpiresAt: 1 } })
    )
}

describe("Claudeの再ログイン", () => {
    it("貼ったコードを交換して保存し、失効予定は置き換える", async (t) => {
        prepare(t)
        const calls = fakeFetch(t, [
            { body: { access_token: "a1", refresh_token: "new", expires_in: 3600 } },
        ])
        const flow = await startRelogin("claude")
        const state = new URL(flow.url).searchParams.get("state")

        await submitClaudeCode(flow.flowId, ` the-code#${state}\n`)

        const sent = JSON.parse(calls[0].body) as Record<string, string>
        assert.equal(sent.code, "the-code")
        assert.equal(sent.grant_type, "authorization_code")
        const saved = (await readState()).claude
        assert.equal(saved?.refreshToken, "new")
        assert.equal(saved?.seededFrom, "env-claude")
        assert.equal(saved?.refreshTokenExpiresAt, undefined)
    })

    it("交換に失敗したら保存済みのトークンを変えない", async (t) => {
        prepare(t)
        fakeFetch(t, [{ status: 400, body: { error: "invalid_grant" } }])
        const flow = await startRelogin("claude")

        await assert.rejects(submitClaudeCode(flow.flowId, "bad"), /400 invalid_grant/)
        assert.equal((await readState()).claude?.refreshToken, "old")
    })

    it("state が違うコードと期限切れは送らない", async (t) => {
        prepare(t)
        const calls = fakeFetch(t, [])
        const flow = await startRelogin("claude", 0)

        await assert.rejects(submitClaudeCode(flow.flowId, "code#other", 1000), /別のログイン/)
        await assert.rejects(submitClaudeCode(flow.flowId, "code", 11 * 60 * 1000), /期限/)
        assert.equal(calls.length, 0)
    })
})

describe("ChatGPTの再ログイン", () => {
    const idToken = `x.${Buffer.from(
        JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } })
    ).toString("base64url")}.y`

    it("許可されるまで待ち、保存した値は次の更新をまたいで残る", async (t) => {
        prepare(t)
        fakeFetch(t, [
            { body: { device_auth_id: "d1", user_code: "ABCD-1234", interval: "5" } },
            { status: 403, body: {} },
            { body: { authorization_code: "c1", code_verifier: "v1" } },
            { body: { access_token: "a1", refresh_token: "r1", id_token: idToken } },
        ])
        const flow = await startRelogin("chatgpt")

        assert.equal(await pollChatGptLogin(flow.flowId), "pending")
        assert.equal(await pollChatGptLogin(flow.flowId), "done")

        // 1回目の更新（アクセストークンを無効化して走らせる）
        const token = await getAccessToken(
            "chatgpt",
            "env-chatgpt",
            async () => ({ accessToken: "a2", refreshToken: "r2", expiresInSeconds: 3600 }),
            { invalidate: "a1" }
        )
        assert.equal(token.accountId, "acct-1")
        const saved = (await readState()).chatgpt
        assert.equal(saved?.source, "relogin")
        assert.equal(saved?.accountId, "acct-1")

        // 失効しても、環境変数の古いトークンは送らない
        const sent: string[] = []
        await assert.rejects(
            getAccessToken(
                "chatgpt",
                "env-chatgpt",
                async (refreshToken) => {
                    sent.push(refreshToken)
                    throw new RefreshTokenRevokedError("ChatGPT", "")
                },
                { invalidate: "a2" }
            ),
            RefreshTokenRevokedError
        )
        assert.deepEqual(sent, ["r2"])
    })
})
