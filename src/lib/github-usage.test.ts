import assert from "node:assert/strict"
import { test } from "node:test"
import { getGitHubUsageSnapshot } from "@/lib/github-usage"
import { redirectStateFile } from "@/lib/ai-usage/test-support"

test("課金レポートだけ30秒待ち、ほかのGitHub APIは共通の10秒で打ち切る", async (t) => {
    redirectStateFile(t, "GH_USAGE_VISIBILITY_PATH")

    const previousToken = process.env.GH_USAGE_TOKEN
    const previousOrg = process.env.GH_USAGE_ORG
    process.env.GH_USAGE_TOKEN = "test-token"
    process.env.GH_USAGE_ORG = "test-org"
    t.after(() => {
        if (previousToken === undefined) delete process.env.GH_USAGE_TOKEN
        else process.env.GH_USAGE_TOKEN = previousToken
        if (previousOrg === undefined) delete process.env.GH_USAGE_ORG
        else process.env.GH_USAGE_ORG = previousOrg
    })

    const timeoutBySignal = new WeakMap<AbortSignal, number>()
    t.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
        const signal = new AbortController().signal
        timeoutBySignal.set(signal, milliseconds)
        return signal
    })

    const timeoutByPath = new Map<string, number>()
    t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input))
        timeoutByPath.set(url.pathname, timeoutBySignal.get(init?.signal as AbortSignal) ?? 0)

        if (url.pathname.endsWith("/settings/billing/usage")) {
            return Promise.resolve(Response.json({ usageItems: [] }))
        }
        if (url.pathname.endsWith("/repos")) return Promise.resolve(Response.json([]))
        if (url.pathname === "/orgs/test-org") {
            return Promise.resolve(Response.json({ plan: { name: "free" } }))
        }
        if (url.pathname === "/rate_limit") {
            return Promise.resolve(
                Response.json({ resources: { core: { limit: 5_000, remaining: 4_999 } } })
            )
        }
        return Promise.resolve(new Response(null, { status: 404 }))
    })

    const snapshot = await getGitHubUsageSnapshot({ force: true })

    assert.equal(snapshot.status, "ok")
    assert.equal(timeoutByPath.get("/organizations/test-org/settings/billing/usage"), 30_000)
    assert.equal(timeoutByPath.get("/orgs/test-org/repos"), 10_000)
    assert.equal(timeoutByPath.get("/orgs/test-org"), 10_000)
    assert.equal(timeoutByPath.get("/rate_limit"), 10_000)
})

test("公開へ切り替えたリポジトリは、非公開だった期間と公開の期間の分を分けて持つ", async (t) => {
    redirectStateFile(t, "GH_USAGE_VISIBILITY_PATH")

    const previous = { ...process.env }
    process.env.GH_USAGE_TOKEN = "test-token"
    process.env.GH_USAGE_ORG = "test-org"
    process.env.GH_USAGE_PRIVATE_UNTIL = "sample-repo:2030-01-10"
    t.after(() => {
        process.env = previous
    })
    // 前のテストが残したキャッシュを期限切れにする
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2030-01-20T00:00:00Z") })

    const item = (date: string, quantity: number) => ({
        date,
        product: "actions",
        sku: "Actions Linux",
        quantity,
        unitType: "Minutes",
        repositoryName: "sample-repo",
        grossAmount: 0,
        discountAmount: 0,
        netAmount: 0,
    })
    t.mock.method(globalThis, "fetch", (input: string | URL | Request) => {
        const { pathname } = new URL(String(input))

        if (pathname.endsWith("/settings/billing/usage")) {
            return Promise.resolve(
                Response.json({ usageItems: [item("2030-01-05T00:00:00Z", 30), item("2030-01-15T00:00:00Z", 70)] })
            )
        }
        if (pathname.endsWith("/repos")) {
            return Promise.resolve(Response.json([{ name: "sample-repo", private: false }]))
        }
        if (pathname === "/orgs/test-org") return Promise.resolve(Response.json({ plan: { name: "free" } }))
        return Promise.resolve(Response.json({ resources: { core: { limit: 5_000, remaining: 4_999 } } }))
    })

    const snapshot = await getGitHubUsageSnapshot()

    assert.deepEqual(snapshot.actions?.repositories, [
        { name: "sample-repo", minutes: 100, isPrivate: false, allowanceMinutes: 30, publicMinutes: 70 },
    ])
})
