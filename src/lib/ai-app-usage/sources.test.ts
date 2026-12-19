import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { getAiAppUsageSources, parseSourceValues, toPublicSources } from "@/lib/ai-app-usage/sources"

describe("parseSourceValues", () => {
    it("https と、同じホスト内のループバックのhttpを読む", () => {
        const { sources, error } = parseSourceValues([
            { app: "aide-bot", url: "https://bot.gucchii.com/api/ai-usage" },
            { app: "asset-manager", url: "http://127.0.0.1:3090/api/ai-usage" },
        ])

        assert.equal(error, null)
        assert.deepEqual(
            sources.map((source) => source.app),
            ["aide-bot", "asset-manager"]
        )
    })

    it("トークンを平文で送ることになるため、外部ホストのhttpは受け付けない", () => {
        const { sources, error } = parseSourceValues([{ app: "a", url: "http://bot.example.com/x" }])

        assert.deepEqual(sources, [])
        assert.ok(error)
    })

    it("許可ホスト以外のhttpsは、受け付けない（#465）", () => {
        for (const url of [
            "https://attacker.example/",
            "https://gucchii.com.attacker.example/",
            "https://notgucchii.com/",
            "https://gucchii.com@attacker.example/",
        ]) {
            const { sources, error } = parseSourceValues([{ app: "x", url }])
            assert.deepEqual(sources, [], url)
            assert.ok(error, url)
        }
    })

    it("AI_APP_USAGE_ALLOWED_HOSTS で許可ホストを足せる", () => {
        const before = process.env.AI_APP_USAGE_ALLOWED_HOSTS
        process.env.AI_APP_USAGE_ALLOWED_HOSTS = "exact.example, *.wild.example"
        try {
            const ok = parseSourceValues([
                { app: "a", url: "https://exact.example/x" },
                { app: "b", url: "https://sub.wild.example/x" },
            ])
            assert.equal(ok.error, null)
            assert.ok(parseSourceValues([{ app: "c", url: "https://sub.exact.example/x" }]).error)
            assert.ok(parseSourceValues([{ app: "d", url: "https://wild.example/x" }]).error)
        } finally {
            if (before === undefined) delete process.env.AI_APP_USAGE_ALLOWED_HOSTS
            else process.env.AI_APP_USAGE_ALLOWED_HOSTS = before
        }
    })

    it("urlEnv の連携先は環境変数のURLを読み、画面へは変数名だけを返す（#852）", () => {
        const name = "AI_APP_USAGE_URL_EXAMPLE"
        const entries = [{ app: "a", urlEnv: name }]
        const before = process.env[name]
        try {
            delete process.env[name]
            assert.deepEqual(parseSourceValues(entries), { sources: [], error: null })

            process.env[name] = "https://app.example.invalid/api/ai-usage"
            const { sources } = parseSourceValues(entries)
            assert.equal(sources[0]?.url, "https://app.example.invalid/api/ai-usage")
            assert.deepEqual(toPublicSources(sources), [{ app: "a", url: `環境変数 ${name}`, urlEnv: name }])

            process.env[name] = "http://app.example.invalid/api/ai-usage"
            assert.equal(parseSourceValues(entries).sources[0]?.url, "")
        } finally {
            if (before === undefined) delete process.env[name]
            else process.env[name] = before
        }
    })

    it("urlEnv は専用の接頭辞の環境変数だけを指せる。url との併記も受け付けない", () => {
        for (const value of [
            [{ app: "a", urlEnv: "DISCORD_ALERT_WEBHOOK_URL" }],
            [{ app: "a", urlEnv: 1 }],
            [{ app: "a", urlEnv: "AI_APP_USAGE_URL_X", url: "https://x.gucchii.com" }],
        ]) {
            assert.ok(parseSourceValues(value).error, JSON.stringify(value))
        }
    })

    it("配列でない値・app や url の欠け・アプリ名の重複は、1件も採用せず理由を返す", () => {
        for (const value of [
            {},
            [{ url: "https://x.gucchii.com" }],
            [{ app: "a" }],
            [{ app: "a", url: "not a url" }],
            [
                { app: "a", url: "https://x.gucchii.com" },
                { app: "a", url: "https://y.gucchii.com" },
            ],
        ]) {
            const result = parseSourceValues(value)
            assert.deepEqual(result.sources, [], JSON.stringify(value))
            assert.ok(result.error, JSON.stringify(value))
        }
    })
})

describe("コミットされた連携先一覧（sources.json）", () => {
    it("検証を通り、1件以上ある", () => {
        const { sources, error } = getAiAppUsageSources()
        assert.equal(error, null)
        assert.ok(sources.length > 0)
    })
})
