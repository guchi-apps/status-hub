import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import { getDeepSeekUsage, monthStartJst, parseDeepSeekUsage, resetDeepSeekCache } from "@/lib/ai-usage/deepseek"
import { resetOpsApiTokenCache } from "@/lib/ops-api-token"

const NOW = Date.parse("2026-12-05T12:00:00+09:00")

const BODY = {
    keyRegistered: true,
    isAvailable: true,
    balances: [{ currency: "USD", total: 8.5, granted: 0, toppedUp: 8.5 }],
    since: "2026-11-30T15:00:00.000Z",
    spentUsd: 1.25,
    calls: 40,
    unpricedCalls: 0,
    asOf: "2026-12-05T03:00:00.000Z",
    recordedSince: null,
}

/** 共有トークンAPIとDeepSeekのAPIを作り物にする。呼ばれた起点を返す配列に積む */
function stubIssueDeck(t: TestContext, usage: () => Response): string[] {
    const sinceList: string[] = []
    const env = { ISSUE_DECK_URL: "https://deck.example", SHARED_TOKEN_API_SECRET: "dummy" }
    const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
    Object.assign(process.env, env)
    resetDeepSeekCache()
    resetOpsApiTokenCache()

    t.mock.method(globalThis, "fetch", async (input: string | URL) => {
        const url = new URL(String(input))
        if (url.pathname === "/api/shared-tokens") return Response.json({ value: "token" })
        sinceList.push(url.searchParams.get("since") ?? "")
        return usage()
    })
    t.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
    })
    return sinceList
}

test("使用額の起点は日本時間の月初0時", () => {
    assert.equal(monthStartJst(Date.parse("2026-12-01T00:00:00+09:00")), "2026-11-30T15:00:00.000Z")
    assert.equal(monthStartJst(Date.parse("2026-11-30T23:59:59+09:00")), "2026-10-31T15:00:00.000Z")
})

test("未登録と残高の取得失敗は読み取れる", () => {
    const unregistered = parseDeepSeekUsage({ ...BODY, keyRegistered: false, isAvailable: null, balances: [] })
    assert.equal(unregistered?.keyRegistered, false)
    const failed = parseDeepSeekUsage({ ...BODY, isAvailable: null, balances: [] })
    assert.deepEqual(failed?.balances, [])
})

test("形の違う応答は全体を捨てる", () => {
    assert.equal(parseDeepSeekUsage({ ...BODY, balances: [{ currency: "USD", total: "8.5" }] }), null)
    assert.equal(parseDeepSeekUsage({ ...BODY, spentUsd: -1 }), null)
    assert.equal(parseDeepSeekUsage({ ...BODY, keyRegistered: undefined }), null)
})

test("取得した値は5分間使い回す", async (t) => {
    const sinceList = stubIssueDeck(t, () => Response.json(BODY))

    const first = await getDeepSeekUsage(NOW)
    await getDeepSeekUsage(NOW + 60_000)

    assert.equal(first?.state, "ok")
    assert.equal(first?.spentUsd, 1.25)
    assert.deepEqual(sinceList, ["2026-11-30T15:00:00.000Z"])
})

test("IssueDeckがエラーを返したら理由を出す", async (t) => {
    stubIssueDeck(t, () => new Response(null, { status: 404 }))

    assert.deepEqual(await getDeepSeekUsage(NOW), {
        state: "error",
        message: "IssueDeckから取得できません（HTTP 404）",
    })
})
