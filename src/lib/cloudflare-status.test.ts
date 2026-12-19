import assert from "node:assert/strict"
import { test } from "node:test"
import { buildTrafficSection, buildTunnelsSection, parseConnectors, trafficDates } from "@/lib/cloudflare-status"
import {
    countTunnelProblems,
    errorRatePercent,
    findHostTunnel,
    isCloudflareStatusConfigured,
} from "@/lib/cloudflare-status-format"
import type { CloudflareStatusSnapshot, CloudflareTunnel } from "@/types/cloudflare-status"

const CONFIG = { token: "t", accountId: "acc" }

/** 日本時間 2026-12-08 09:00（UTCで日付が変わった直後） */
const NOW = Date.parse("2026-12-08T00:00:00Z")

const ZONE_A = "a".repeat(32)
const ZONE_B = "b".repeat(32)

type Handler = (url: string, init?: RequestInit) => Response

/** URLの部分一致で応答を選ぶ。当たらない問い合わせはテストの誤りなので落とす */
function fakeFetch(routes: [string, Handler][]) {
    const calls: string[] = []
    const impl = async (url: string, init?: RequestInit) => {
        calls.push(url)
        const route = routes.find(([part]) => url.includes(part))
        if (!route) throw new Error(`想定外の問い合わせ: ${url}`)
        return route[1](url, init)
    }
    return { impl, calls }
}

const ok = (result: unknown) => () => Response.json({ success: true, errors: [], result })

const TUNNELS = [
    { id: "t1", name: "vps", status: "healthy", conns_inactive_at: null },
    { id: "t2", name: "home", status: "degraded", conns_inactive_at: null },
    { id: "t3", name: "macmini", status: "down", conns_inactive_at: "2026-12-07T21:00:00Z" },
    { id: "t4", name: "old", status: "inactive" },
]

const CONNECTIONS = [
    { id: "c1", version: "2026.11.0", conns: [{ colo_name: "NRT" }, { colo_name: "KIX" }] },
    { id: "c2", version: "2026.11.0", conns: [{ colo_name: "NRT" }] },
]

test("トンネルの4状態を読み、接続中のトンネルだけコネクタを問い合わせる", async () => {
    const { impl, calls } = fakeFetch([
        ["/cfd_tunnel/t1/connections", ok(CONNECTIONS)],
        ["/cfd_tunnel/t2/connections", ok([CONNECTIONS[0]])],
        ["/cfd_tunnel?", ok(TUNNELS)],
    ])
    const section = await buildTunnelsSection(CONFIG, impl)

    assert.equal(section.status, "ok")
    assert.deepEqual(
        section.tunnels.map((tunnel) => [tunnel.name, tunnel.status]),
        [["home", "degraded"], ["macmini", "down"], ["old", "inactive"], ["vps", "healthy"]]
    )
    const vps = section.tunnels.find((tunnel) => tunnel.name === "vps")
    assert.deepEqual(vps?.connectors, { count: 2, colos: ["KIX", "NRT"], versions: ["2026.11.0"] })
    assert.equal(section.tunnels.find((tunnel) => tunnel.name === "macmini")?.inactiveSince, "2026-12-07T21:00:00Z")
    // 停止・未使用のトンネルには問い合わせない
    assert.equal(calls.filter((url) => url.includes("/connections")).length, 2)
    assert.deepEqual(countTunnelProblems(section), { down: 1, degraded: 1 })
})

test("コネクタだけ取れないトンネルは null（0件と区別する）で、一覧は残す", async () => {
    const { impl } = fakeFetch([
        ["/connections", () => new Response("", { status: 500 })],
        ["/cfd_tunnel?", ok([TUNNELS[0]])],
    ])
    const section = await buildTunnelsSection(CONFIG, impl)
    assert.equal(section.status, "ok")
    assert.equal(section.tunnels[0].connectors, null)
})

test("権限不足と通信の失敗を区別する", async () => {
    const denied = await buildTunnelsSection(
        CONFIG,
        fakeFetch([["/cfd_tunnel", () => new Response("", { status: 403 })]]).impl
    )
    assert.equal(denied.status, "error")
    assert.equal(denied.denied, true)
    assert.match(denied.message ?? "", /Cloudflare Tunnel Read/)

    const failed = await buildTunnelsSection(
        CONFIG,
        fakeFetch([["/cfd_tunnel", () => new Response("", { status: 502 })]]).impl
    )
    assert.equal(failed.status, "error")
    assert.equal(failed.denied, undefined)
    assert.match(failed.message ?? "", /HTTP 502/)
})

test("知らない状態のトンネルは停止に丸めず、形の不一致にする", async () => {
    const section = await buildTunnelsSection(
        CONFIG,
        fakeFetch([["/cfd_tunnel", ok([{ id: "x", name: "x", status: "sleeping" }])]]).impl
    )
    assert.equal(section.status, "error")
    assert.match(section.message ?? "", /形式/)
})

test("未設定なら問い合わせず unconfigured", async () => {
    const { impl, calls } = fakeFetch([])
    assert.equal((await buildTunnelsSection(null, impl)).status, "unconfigured")
    assert.equal((await buildTrafficSection(null, NOW, impl)).status, "unconfigured")
    assert.equal(calls.length, 0)
})

test("parseConnectors は接続先と版の重複を除く", () => {
    assert.deepEqual(parseConnectors([]), { count: 0, colos: [], versions: [] })
})

function graphqlRows(rowsByZone: Record<string, unknown[] | null>) {
    return (_url: string, init?: RequestInit) => {
        const { query } = JSON.parse(String(init?.body)) as { query: string }
        const viewer: Record<string, unknown> = {}
        for (const [, alias, zone] of query.matchAll(/(z\d+): zones\(filter: \{ zoneTag: "(\w+)" \}\)/g)) {
            const rows = rowsByZone[zone]
            viewer[alias] = rows === null ? [] : [{ httpRequests1dGroups: rows ?? [] }]
        }
        return Response.json({ data: { viewer }, errors: null })
    }
}

const day = (date: string, requests: number, bytes: number, statuses: [number, number][]) => ({
    dimensions: { date },
    sum: {
        requests,
        bytes,
        responseStatusMap: statuses.map(([edgeResponseStatus, count]) => ({ edgeResponseStatus, requests: count })),
    },
})

test("ドメイン別の合計と日別の合計を組み立て、5xxだけをエラーに数える", async () => {
    const { impl } = fakeFetch([
        ["/zones?", ok([{ id: ZONE_A, name: "example.com" }, { id: ZONE_B, name: "example.net" }])],
        [
            "/graphql",
            graphqlRows({
                [ZONE_A]: [
                    day("2026-12-08", 100, 1000, [[200, 90], [404, 5], [503, 5]]),
                    day("2026-12-07", 50, 500, [[200, 50]]),
                ],
                [ZONE_B]: [day("2026-12-08", 300, 3000, [[200, 297], [500, 3]])],
            }),
        ],
    ])
    const section = await buildTrafficSection(CONFIG, NOW, impl)

    assert.equal(section.status, "ok")
    assert.deepEqual(section.zones, [
        { name: "example.net", requests: 300, bytes: 3000, errors5xx: 3 },
        { name: "example.com", requests: 150, bytes: 1500, errors5xx: 5 },
    ])
    assert.equal(section.days.length, 7)
    assert.equal(section.days.at(-1)?.date, "2026-12-08")
    assert.deepEqual(section.days.at(-1), { date: "2026-12-08", requests: 400, bytes: 4000, errors5xx: 8 })
    // 行の無い日は使っていない日（0）
    assert.deepEqual(section.days[0], { date: "2026-12-02", requests: 0, bytes: 0, errors5xx: 0 })
    assert.equal(errorRatePercent(section.zones[1]), (5 / 150) * 100)
})

test("ゾーンが返らない（トークンの対象外）ことを0件のアクセスにしない", async () => {
    const { impl } = fakeFetch([
        ["/zones?", ok([{ id: ZONE_A, name: "example.com" }])],
        ["/graphql", graphqlRows({ [ZONE_A]: null })],
    ])
    const section = await buildTrafficSection(CONFIG, NOW, impl)
    assert.equal(section.status, "error")
    assert.equal(section.denied, true)
})

test("ゾーンIDが想定の形でなければクエリへ埋め込まない", async () => {
    const { impl, calls } = fakeFetch([["/zones?", ok([{ id: 'x" }', name: "evil" }])]])
    const section = await buildTrafficSection(CONFIG, NOW, impl)
    assert.equal(section.status, "error")
    assert.equal(calls.some((url) => url.includes("/graphql")), false)
})

test("GraphQLのエラーは取得不可にする", async () => {
    const { impl } = fakeFetch([
        ["/zones?", ok([{ id: ZONE_A, name: "example.com" }])],
        ["/graphql", () => Response.json({ data: null, errors: [{ message: "unknown field" }] })],
    ])
    const section = await buildTrafficSection(CONFIG, NOW, impl)
    assert.equal(section.status, "error")
    assert.equal(section.denied, undefined)
})

test("トンネルが複数ページにまたがっても全件を読む", async () => {
    const page = (result: unknown[], total: number) => () =>
        Response.json({ success: true, errors: [], result, result_info: { total_pages: total } })
    const { impl, calls } = fakeFetch([
        ["page=1", page([TUNNELS[2]], 2)],
        ["page=2", page([TUNNELS[3]], 2)],
    ])
    const section = await buildTunnelsSection(CONFIG, impl)
    assert.equal(section.status, "ok")
    assert.deepEqual(section.tunnels.map((tunnel) => tunnel.name), ["macmini", "old"])
    assert.equal(calls.length, 2)
})

test("ゾーンが複数ページ・20件超でも全ドメインを集計する", async () => {
    const zoneId = (n: number) => n.toString(16).padStart(32, "0")
    const zones = Array.from({ length: 25 }, (_, n) => ({ id: zoneId(n), name: `d${n}.example.com` }))
    const page = (result: unknown[]) => () =>
        Response.json({ success: true, errors: [], result, result_info: { total_pages: 2 } })
    const rows = Object.fromEntries(zones.map((zone) => [zone.id, [day("2026-12-08", 10, 100, [[200, 10]])]]))
    const { impl, calls } = fakeFetch([
        ["page=1", page(zones.slice(0, 20))],
        ["page=2", page(zones.slice(20))],
        ["/graphql", graphqlRows(rows)],
    ])
    const section = await buildTrafficSection(CONFIG, NOW, impl)
    assert.equal(section.status, "ok")
    assert.equal(section.zones.length, 25)
    assert.equal(section.days.at(-1)?.requests, 250)
    assert.equal(calls.filter((url) => url.includes("/graphql")).length, 2)
})

test("日の区切りはUTC", () => {
    assert.equal(trafficDates(Date.parse("2026-12-07T23:59:59Z")).at(-1), "2026-12-07")
    assert.equal(trafficDates(NOW).at(-1), "2026-12-08")
})

const tunnel = (name: string): CloudflareTunnel => ({
    id: name,
    name,
    status: "healthy",
    connectors: null,
    inactiveSince: null,
})

test("ホストとの照合はID・表示名・ホスト名の完全一致（大文字小文字・記号は無視）", () => {
    const tunnels = [tunnel("Mac-Mini"), tunnel("vps-01"), tunnel("subpc-backup")]

    assert.equal(findHostTunnel(tunnels, { id: "macmini", label: "Mac mini" })?.name, "Mac-Mini")
    assert.equal(findHostTunnel(tunnels, { id: "vps", label: "VPS", latest: { hostname: "vps-01" } })?.name, "vps-01")
    // 部分一致では結び付けない
    assert.equal(findHostTunnel(tunnels, { id: "subpc", label: "DeskMini" }), null)
})

test("どちらの欄も未設定なら、設定済みとみなさない", () => {
    const base = { fetchedAt: "" }
    const unconfigured = { status: "unconfigured" as const }
    assert.equal(isCloudflareStatusConfigured(null), false)
    assert.equal(
        isCloudflareStatusConfigured({
            ...base,
            tunnels: { ...unconfigured, tunnels: [] },
            traffic: { ...unconfigured, zones: [], days: [] },
        } satisfies CloudflareStatusSnapshot),
        false
    )
    assert.equal(
        isCloudflareStatusConfigured({
            ...base,
            tunnels: { status: "error", tunnels: [] },
            traffic: { ...unconfigured, zones: [], days: [] },
        } satisfies CloudflareStatusSnapshot),
        true
    )
})
