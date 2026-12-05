import assert from "node:assert/strict"
import { test, type TestContext } from "node:test"
import {
    currentCycle,
    getClaudeApiCredit,
    parseApiCreditUsage,
    resetApiCreditCache,
    saveApiCreditSettings,
    validateApiCreditInput,
} from "@/lib/ai-usage/claude-api-credit"
import { redirectStateFile } from "@/lib/ai-usage/test-support"
import { resetOpsApiTokenCache } from "@/lib/ops-api-token"

const jst = (date: string) => Date.parse(`${date}T00:00:00+09:00`)
const NOW = Date.parse("2026-12-05T12:00:00+09:00")

/** 共有トークンAPIと使用額APIの両方を作り物にする。呼ばれた起点を返す配列に積む */
function stubIssueDeck(t: TestContext, usage: () => Response): string[] {
    const sinceList: string[] = []
    const env = { ISSUE_DECK_URL: "https://deck.example", SHARED_TOKEN_API_SECRET: "dummy" }
    const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
    Object.assign(process.env, env)
    resetApiCreditCache()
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

const usageBody = (spentUsd: number, recordedSince: string | null = "2026-01-01T00:00:00Z") => ({
    spentUsd,
    unpricedCalls: 0,
    asOf: "2026-12-05T02:55:00Z",
    recordedSince,
})

test("サイクルは更新日の日本時間0時で切り替わる", () => {
    assert.deepEqual(currentCycle(18, jst("2026-12-18") - 1), {
        startMs: jst("2026-11-18"),
        endMs: jst("2026-12-18"),
    })
    assert.deepEqual(currentCycle(18, jst("2026-12-18")), {
        startMs: jst("2026-12-18"),
        endMs: jst("2027-01-18"),
    })
})

test("更新日が無い月は月末日にする", () => {
    assert.deepEqual(currentCycle(31, jst("2027-02-10")), {
        startMs: jst("2027-01-31"),
        endMs: jst("2027-02-28"),
    })
})

test("入力の誤りは理由を返す", () => {
    const base = { grantUsd: 200, renewalDate: "2026-12-18" }
    assert.equal(validateApiCreditInput(base), null)
    assert.ok(validateApiCreditInput({ ...base, grantUsd: 0 }))
    assert.ok(validateApiCreditInput({ ...base, balanceUsd: 201 }))
})

test("応答の形が違えば捨てる", () => {
    assert.ok(parseApiCreditUsage(usageBody(1, null)))
    assert.equal(parseApiCreditUsage({ ...usageBody(1), spentUsd: "1" }), null)
    assert.equal(parseApiCreditUsage({ ...usageBody(1), asOf: undefined }), null)
})

test("付与額からサイクル内の使用額を差し引く。超えた分は0で止める", async (t) => {
    redirectStateFile(t, "CLAUDE_API_CREDIT_PATH")
    let spent = 45.8
    const sinceList = stubIssueDeck(t, () => Response.json(usageBody(spent)))

    assert.deepEqual(await getClaudeApiCredit(NOW), { state: "unset" })
    await saveApiCreditSettings({ grantUsd: 200, renewalDate: "2026-12-18" }, NOW)

    const credit = await getClaudeApiCredit(NOW)
    assert.equal(credit?.estimate?.remainingUsd, 154.2)
    assert.equal(credit?.estimate?.usedPercent, 22.9)
    assert.equal(credit?.estimate?.note, null)
    assert.equal(sinceList[0], new Date(jst("2026-11-18")).toISOString())

    // キャッシュの期限内は取り直さない
    spent = 500
    assert.equal((await getClaudeApiCredit(NOW + 60_000))?.estimate?.remainingUsd, 154.2)
    assert.equal((await getClaudeApiCredit(NOW + 6 * 60_000))?.estimate?.remainingUsd, 0)
})

test("補正した残高はそのサイクルだけの起点になる", async (t) => {
    redirectStateFile(t, "CLAUDE_API_CREDIT_PATH")
    const sinceList = stubIssueDeck(t, () => Response.json(usageBody(10)))
    await saveApiCreditSettings({ grantUsd: 200, renewalDate: "2026-12-18", balanceUsd: 100 }, NOW)

    const corrected = await getClaudeApiCredit(NOW)
    assert.equal(corrected?.estimate?.remainingUsd, 90)
    assert.equal(corrected?.estimate?.usedUsd, 110)
    assert.equal(sinceList.at(-1), new Date(NOW).toISOString())

    const next = await getClaudeApiCredit(jst("2026-12-19"))
    assert.equal(next?.estimate?.remainingUsd, 190)
    assert.equal(next?.settings?.correctedAt, null)
    assert.equal(sinceList.at(-1), new Date(jst("2026-12-18")).toISOString())
})

test("月末へ丸めた更新日を保存し直しても、更新日は縮まない", async (t) => {
    redirectStateFile(t, "CLAUDE_API_CREDIT_PATH")
    stubIssueDeck(t, () => Response.json(usageBody(0)))
    await saveApiCreditSettings({ grantUsd: 200, renewalDate: "2027-01-31" }, jst("2027-01-10"))
    await saveApiCreditSettings({ grantUsd: 100, renewalDate: "2027-02-28" }, jst("2027-02-10"))

    assert.equal((await getClaudeApiCredit(jst("2027-03-10")))?.settings?.renewalDate, "2027-03-31")
})

test("記録が途中からなら注記し、取得失敗は0円扱いにしない", async (t) => {
    redirectStateFile(t, "CLAUDE_API_CREDIT_PATH")
    let response = () => Response.json(usageBody(1, "2026-11-30T00:00:00+09:00"))
    stubIssueDeck(t, () => response())
    await saveApiCreditSettings({ grantUsd: 200, renewalDate: "2026-12-18" }, NOW)

    assert.equal((await getClaudeApiCredit(NOW))?.estimate?.note, "11/30 より前の利用は含みません")

    response = () => new Response("not found", { status: 404 })
    const failed = await getClaudeApiCredit(NOW + 6 * 60_000)
    assert.equal(failed?.state, "error")
    assert.equal(failed?.message, "IssueDeckから取得できません（HTTP 404）")
    assert.equal(failed?.estimate, undefined)
})
