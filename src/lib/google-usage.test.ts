import assert from "node:assert/strict"
import { createVerify, generateKeyPairSync } from "node:crypto"
import { test } from "node:test"
import { buildGoogleUsageSnapshot, createAssertion, parseGoogleCredentials } from "@/lib/google-usage"
import {
    googleDailyTotals,
    googlePeak,
    googleProjectTotals,
    googleUsageRows,
    googleVerdict,
    nextGoogleReset,
    pacificDate,
    recentDates,
} from "@/lib/google-usage-format"

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
})
const KEY_JSON = JSON.stringify(
    {
        project_id: "scope-project",
        client_email: "reader@example.com",
        private_key: privateKey,
        token_uri: "https://evil.example.com/token",
    },
    null,
    2
)
const KEY = Buffer.from(KEY_JSON).toString("base64")

/** 太平洋時間（標準時）の 2026-12-02 04:05 */
const NOW = Date.parse("2026-12-02T12:05:00Z")

function series(project: string, service: string, method: string, points: [endTime: string, value: unknown][]) {
    return {
        resource: { type: "consumed_api", labels: { project_id: project, service, method } },
        points: points.map(([endTime, value]) => ({ interval: { endTime }, value })),
    }
}

/** トークンの取得には成功を、続く timeSeries には渡した応答を順に返す */
function fakeFetch(pages: unknown[], urls: URL[] = []) {
    let page = 0
    return async (url: string) => {
        urls.push(new URL(url))
        if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "token" })
        const body = pages[page++]
        return body instanceof Response ? body : Response.json(body)
    }
}

const NEARBY = "google.maps.places.v1.Places.SearchNearby"

test("鍵はbase64の1行とJSONのどちらも読み、形が違えば null", () => {
    assert.equal(parseGoogleCredentials(KEY)?.projectId, "scope-project")
    assert.equal(parseGoogleCredentials(KEY_JSON)?.clientEmail, "reader@example.com")
    assert.equal(parseGoogleCredentials("not-a-key"), null)
    assert.equal(parseGoogleCredentials(Buffer.from('{"project_id":"x"}').toString("base64")), null)
    assert.equal(parseGoogleCredentials(Buffer.from("null").toString("base64")), null)
})

test("署名は読み取り専用のスコープで、公開鍵で検証できる", () => {
    const [header, claims, signature] = createAssertion(parseGoogleCredentials(KEY)!, 1000).split(".")
    const verifier = createVerify("sha256").update(`${header}.${claims}`)
    assert.ok(verifier.verify(publicKey, signature, "base64url"))
    assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), {
        iss: "reader@example.com",
        scope: "https://www.googleapis.com/auth/monitoring.read",
        aud: "https://oauth2.googleapis.com/token",
        iat: 1000,
        exp: 4600,
    })
})

test("日付は太平洋時間で区切り、夏時間の切り替わりでも重複・欠落しない", () => {
    assert.equal(pacificDate(Date.parse("2026-12-01T07:59:59Z")), "2026-11-30")
    assert.equal(pacificDate(Date.parse("2026-12-01T08:00:00Z")), "2026-12-01")
    assert.equal(pacificDate(Date.parse("2026-07-01T07:00:00Z")), "2026-07-01")

    const dates = recentDates(Date.parse("2026-11-02T07:30:00Z"), 30)
    assert.equal(dates.at(-1), "2026-11-01")
    assert.equal(new Set(dates).size, 30)
})

test("無料枠は太平洋時間の翌月1日0時に切り替わる", () => {
    assert.equal(nextGoogleReset(NOW), "2027-01-01T08:00:00.000Z")
    assert.equal(nextGoogleReset(Date.parse("2026-06-15T00:00:00Z")), "2026-07-01T07:00:00.000Z")
    // UTCでは7月でも、太平洋時間ではまだ6月
    assert.equal(nextGoogleReset(Date.parse("2026-07-01T06:00:00Z")), "2026-07-01T07:00:00.000Z")
})

test("当月と日別を分けて数え、ページとプロジェクトをまたいで合計する", async () => {
    const urls: URL[] = []
    const snapshot = await buildGoogleUsageSnapshot(
        KEY,
        NOW,
        fakeFetch(
            [
                {
                    timeSeries: [
                        series("app-a", "places.googleapis.com", NEARBY, [
                            ["2026-12-02T12:00:00Z", { int64Value: "700" }],
                            // 太平洋時間の12/1 0時ちょうどに終わる刻みは11月の分
                            ["2026-12-01T08:00:00Z", { int64Value: "5" }],
                            // 30日より前
                            ["2026-10-31T12:00:00Z", { int64Value: "9" }],
                        ]),
                    ],
                    nextPageToken: "next",
                },
                {
                    timeSeries: [
                        series("app-b", "places.googleapis.com", NEARBY, [["2026-12-01T08:10:00Z", { int64Value: "100" }]]),
                    ],
                },
            ],
            urls
        )
    )

    assert.equal(snapshot.status, "ok")
    assert.deepEqual(snapshot.projectIds, ["app-a", "app-b"])
    assert.equal(snapshot.methods.length, 1)
    assert.equal(snapshot.methods[0].monthRequests, 800)
    assert.deepEqual(googleDailyTotals(snapshot).slice(-3), [
        { date: "2026-11-30", requests: 5 },
        { date: "2026-12-01", requests: 100 },
        { date: "2026-12-02", requests: 700 },
    ])
    assert.deepEqual(googleProjectTotals(snapshot), [
        { projectId: "app-a", requests: 700 },
        { projectId: "app-b", requests: 100 },
    ])

    const rows = googleUsageRows(snapshot)
    assert.equal(rows[0].percent, 80)
    assert.equal(googlePeak(rows)?.label, "お店検索（周辺）")
    assert.equal(googleVerdict(rows), "warn")

    // 鍵ファイルの token_uri へは送らない
    assert.equal(urls[0].hostname, "oauth2.googleapis.com")
    assert.equal(urls[1].pathname, "/v3/projects/scope-project/timeSeries")
    assert.equal(urls[1].searchParams.get("interval.endTime"), "2026-12-02T12:00:00.000Z")
    assert.equal(urls[2].searchParams.get("pageToken"), "next")
})

test("31日の月末でも1日からの分を当月に含める", async () => {
    const snapshot = await buildGoogleUsageSnapshot(
        KEY,
        Date.parse("2027-01-01T07:55:00Z"),
        fakeFetch([
            { timeSeries: [series("app-a", "places.googleapis.com", NEARBY, [["2026-12-01T08:10:00Z", { int64Value: "3" }]])] },
        ])
    )
    assert.equal(snapshot.days[0], "2026-12-02")
    assert.equal(snapshot.methods[0].monthRequests, 3)
})

test("上限が未登録のAPIは回数だけ出し、無料枠内と言い切らない", async () => {
    const snapshot = await buildGoogleUsageSnapshot(
        KEY,
        NOW,
        fakeFetch([
            {
                timeSeries: [
                    series("app-a", "example.googleapis.com", "example.v1.Service.Get", [
                        ["2026-12-02T12:00:00Z", { int64Value: "4" }],
                    ]),
                ],
            },
        ])
    )
    const rows = googleUsageRows(snapshot)
    assert.deepEqual(rows.at(-1), {
        key: "example.googleapis.com/example.v1.Service.Get",
        label: "example Get",
        limit: null,
        used: 4,
        percent: null,
        projects: [{ projectId: "app-a", requests: 4 }],
    })
    assert.equal(googleVerdict(rows), "unknown")
})

test("呼び出しが無い応答は0回として扱い、取得失敗とは分ける", async () => {
    const empty = await buildGoogleUsageSnapshot(KEY, NOW, fakeFetch([{}]))
    assert.equal(empty.status, "ok")
    assert.equal(googleVerdict(googleUsageRows(empty)), "ok")

    const broken = [
        { timeSeries: {} },
        { executionErrors: [{ message: "partial" }] },
        { timeSeries: [series("app-a", "places.googleapis.com", NEARBY, [["2026-12-02T12:00:00Z", {}]])] },
        new Response("", { status: 500 }),
    ]
    for (const body of broken) {
        const snapshot = await buildGoogleUsageSnapshot(KEY, NOW, fakeFetch([body]))
        assert.equal(snapshot.status, "error")
        assert.equal(snapshot.denied, undefined)
    }
})

test("権限不足・未設定・壊れた鍵を区別する", async () => {
    const denied = await buildGoogleUsageSnapshot(KEY, NOW, fakeFetch([new Response("", { status: 403 })]))
    assert.equal(denied.denied, true)
    assert.equal((await buildGoogleUsageSnapshot(undefined, NOW)).status, "unconfigured")
    assert.equal((await buildGoogleUsageSnapshot(" ", NOW)).status, "unconfigured")
    assert.equal((await buildGoogleUsageSnapshot("broken", NOW)).status, "error")
})
