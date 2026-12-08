import assert from "node:assert/strict"
import { test } from "node:test"
import { buildCloudflareSnapshot, historyDates } from "@/lib/cloudflare-usage"
import { cloudflarePeakNote, nextCloudflareReset, summarizeCloudflare } from "@/lib/cloudflare-usage-format"

const CONFIG = { token: "t", accountId: "a" }

/** 日本時間 2026-12-08 09:00（UTCで日付が変わった直後） */
const NOW = Date.parse("2026-12-08T00:00:00Z")
const TODAY = "2026-12-08"

type Rows = Record<string, unknown>[]

/** データセット名ごとの行を返す。`fail` に挙げたデータセットはGraphQLのエラーにする */
function fakeFetch(rowsByDataset: Record<string, Rows>, fail: string[] = []) {
    return async (_url: string, init?: RequestInit) => {
        const { query } = JSON.parse(String(init?.body)) as { query: string }
        const aliases = [...query.matchAll(/(c\d+): (\w+)\(/g)]
        const name = aliases[0][2]
        if (fail.includes(name)) {
            return Response.json({ data: null, errors: [{ message: "unknown field" }] })
        }
        const account = Object.fromEntries(
            aliases.map(([, alias], index) => [alias, index === 0 ? (rowsByDataset[name] ?? []) : []])
        )
        return Response.json({ data: { viewer: { accounts: [account] } }, errors: null })
    }
}

const ROWS: Record<string, Rows> = {
    workersInvocationsAdaptive: [
        { sum: { requests: 3000 }, dimensions: { date: TODAY, scriptName: "quiz-live" } },
        { sum: { requests: 1000 }, dimensions: { date: TODAY, scriptName: "other" } },
        { sum: { requests: 500 }, dimensions: { date: "2026-12-07", scriptName: "other" } },
    ],
    durableObjectsInvocationsAdaptiveGroups: [{ sum: { requests: 10 }, dimensions: { date: TODAY } }],
    durableObjectsPeriodicGroups: [
        { sum: { duration: 13, rowsRead: 100, rowsWritten: 80_000 }, dimensions: { date: TODAY } },
    ],
    durableObjectsSqlStorageGroups: [
        { max: { storedBytes: 999 }, dimensions: { date: "2026-12-07", namespaceId: "x" } },
        { max: { storedBytes: 10 }, dimensions: { date: TODAY, namespaceId: "x" } },
        { max: { storedBytes: 5 }, dimensions: { date: TODAY, namespaceId: "y" } },
    ],
}

test("日の区切りはUTC。日本時間9:00で次の日になる", () => {
    assert.equal(historyDates(Date.parse("2026-12-07T23:59:59Z")).at(-1), "2026-12-07")
    assert.equal(historyDates(NOW).at(-1), TODAY)
    assert.equal(historyDates(NOW).length, 30)
    assert.equal(nextCloudflareReset(NOW), "2026-12-09T00:00:00.000Z")
})

test("日ごとの合計・Worker別・保存容量を組み立てる", async () => {
    const snapshot = await buildCloudflareSnapshot(CONFIG, NOW, fakeFetch(ROWS))

    assert.equal(snapshot.status, "ok")
    assert.deepEqual(snapshot.days.at(-1)?.values, {
        workersRequests: 4000,
        doRequests: 10,
        doDuration: 13,
        doRowsRead: 100,
        doRowsWritten: 80_000,
    })
    assert.equal(snapshot.days[0].values.workersRequests, 0)
    assert.deepEqual(snapshot.workers, [
        { name: "quiz-live", requests: 3000 },
        { name: "other", requests: 1500 },
    ])
    assert.equal(snapshot.storageBytes, 15)

    const summary = summarizeCloudflare(snapshot)
    assert.equal(summary.today?.metric, "doRowsWritten")
    assert.equal(summary.verdict, "warn")
})

test("取得できなかった項目は0にせず null にして、無料枠内と言い切らない", async () => {
    const snapshot = await buildCloudflareSnapshot(
        CONFIG,
        NOW,
        fakeFetch({}, ["durableObjectsPeriodicGroups"])
    )

    assert.equal(snapshot.status, "ok")
    assert.equal(snapshot.days.at(-1)?.values.doRowsWritten, null)
    assert.equal(snapshot.days.at(-1)?.values.workersRequests, 0)
    assert.equal(summarizeCloudflare(snapshot).verdict, "unknown")
})

test("上限に達した日を超過として数える", async () => {
    const snapshot = await buildCloudflareSnapshot(
        CONFIG,
        NOW,
        fakeFetch({
            workersInvocationsAdaptive: [
                { sum: { requests: 100_000 }, dimensions: { date: TODAY, scriptName: "quiz-live" } },
            ],
        })
    )

    const summary = summarizeCloudflare(snapshot)
    assert.equal(summary.overDays, 1)
    assert.equal(summary.verdict, "over")
})

test("数値でない値は失敗にする", async () => {
    const snapshot = await buildCloudflareSnapshot(
        CONFIG,
        NOW,
        fakeFetch({
            durableObjectsInvocationsAdaptiveGroups: [{ sum: {}, dimensions: { date: TODAY } }],
        })
    )
    assert.equal(snapshot.days.at(-1)?.values.doRequests, null)
})

test("認証エラーはエラーにして、権限不足と分かるようにする", async () => {
    const snapshot = await buildCloudflareSnapshot(
        CONFIG,
        NOW,
        async () => new Response("", { status: 403 })
    )
    assert.equal(snapshot.status, "error")
    assert.equal(snapshot.denied, true)
})

test("設定が無ければ未設定", async () => {
    assert.equal((await buildCloudflareSnapshot(null, NOW)).status, "unconfigured")
})

test("取れていない項目があるときは、0%でも「使用なし」と出さない", () => {
    assert.equal(cloudflarePeakNote(0, "DO リクエスト", true), "一部 取得不可")
    assert.equal(cloudflarePeakNote(0, "DO リクエスト", false), "使用なし")
    assert.equal(cloudflarePeakNote(3, "DO リクエスト", true), "DO リクエスト")
})
