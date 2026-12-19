/**
 * Cloudflare Tunnelの状態とゾーンのアクセス解析を読む（#863）。
 *
 * 無料枠の表示（cloudflare-usage.ts。#812）と同じ `CLOUDFLARE_ANALYTICS_TOKEN`・`CLOUDFLARE_ACCOUNT_ID` を使う。
 * トークンに足す権限は README の「Cloudflare Tunnelとアクセス解析」を参照。
 * トンネルとアクセス解析は別々に取り、片方が失敗しても残りは返す。
 */
import { readCloudflareConfig, type CloudflareConfig } from "@/lib/cloudflare-usage"
import { describeError, fetchWithTimeout, isPermissionStatus, looksLikePermissionError } from "@/lib/upstream"
import {
    createSingleFlight,
    isUsageCacheFresh,
    newUsageCacheEntry,
    type UsageCacheEntry,
    type UsageFetchOptions,
} from "@/lib/usage-cache"
import type {
    CloudflareStatusSnapshot,
    CloudflareTrafficDay,
    CloudflareTrafficSection,
    CloudflareTrafficTotals,
    CloudflareTunnel,
    CloudflareTunnelConnectors,
    CloudflareTunnelState,
    CloudflareTunnelsSection,
    CloudflareZoneTraffic,
} from "@/types/cloudflare-status"

const API_BASE = "https://api.cloudflare.com/client/v4"
const GRAPHQL_URL = `${API_BASE}/graphql`

/** トンネルは状態の変化を早く出したいので短く持つ */
const TUNNELS_CACHE_SECONDS = 60
/** アクセス解析は日別の集計なので、無料枠の表示と同じ間隔でよい */
const TRAFFIC_CACHE_SECONDS = 300
const ERROR_CACHE_SECONDS = 30

/** アクセス解析の日数（今日を含む） */
export const CLOUDFLARE_TRAFFIC_DAYS = 7

/** 1回のGraphQLに載せるゾーン数。ゾーンが多いときはこの数ごとに分けて問い合わせる */
const ZONES_PER_QUERY = 20
/** 一覧APIの1ページの件数と、読むページ数の上限（無限ループの歯止め） */
const PAGE_SIZE = 50
const MAX_PAGES = 50

const DAY_MS = 86_400_000

const TUNNEL_STATES: readonly CloudflareTunnelState[] = ["healthy", "degraded", "down", "inactive"]

class CloudflareStatusError extends Error {
    // パラメータプロパティはNodeの型除去（npm test）で読めないため、代入で書く
    readonly denied: boolean

    constructor(message: string, denied: boolean) {
        super(message)
        this.denied = denied
    }
}

const SHAPE_ERROR = "応答の形式が想定と異なります"

type FetchImpl = typeof fetchWithTimeout

/** REST API（`{ success, errors, result }` の形）を読む */
async function getRest(config: CloudflareConfig, path: string, fetchImpl: FetchImpl): Promise<unknown> {
    return (await getRestPage(config, path, fetchImpl)).result
}

async function getRestPage(
    config: CloudflareConfig,
    path: string,
    fetchImpl: FetchImpl
): Promise<{ result: unknown; totalPages: number }> {
    const res = await fetchImpl(`${API_BASE}${path}`, {
        headers: { Authorization: `Bearer ${config.token}` },
    })
    if (!res.ok) throw new CloudflareStatusError(`HTTP ${res.status}`, isPermissionStatus(res.status))

    const payload = (await res.json()) as {
        success?: unknown
        result?: unknown
        result_info?: { total_pages?: unknown }
        errors?: { message?: unknown }[]
    }
    if (payload.success !== true) {
        const detail = (payload.errors ?? []).map((error) => String(error.message)).join(" / ")
        // 上流の文面にはアカウントIDが混じりうるため、画面には出さずログにだけ残す
        console.warn(`[cloudflare-status] ${path.split("?")[0].replace(/[0-9a-f]{32}/g, "…")}: ${detail}`)
        throw new CloudflareStatusError("APIエラー", looksLikePermissionError(detail) || /authentication/i.test(detail))
    }
    const totalPages = payload.result_info?.total_pages
    return { result: payload.result, totalPages: typeof totalPages === "number" && totalPages > 0 ? totalPages : 1 }
}

/** 一覧APIを全ページ読んで結合する。途中のページが失敗したら全体を失敗にする（一部だけを成功として返さない） */
async function getRestAllPages(config: CloudflareConfig, path: string, fetchImpl: FetchImpl): Promise<unknown[]> {
    const all: unknown[] = []
    const separator = path.includes("?") ? "&" : "?"
    let totalPages = 1
    for (let page = 1; page <= totalPages; page++) {
        if (page > MAX_PAGES) throw new CloudflareStatusError("一覧のページ数が多すぎます", false)
        const { result, totalPages: total } = await getRestPage(
            config,
            `${path}${separator}per_page=${PAGE_SIZE}&page=${page}`,
            fetchImpl
        )
        if (!Array.isArray(result)) throw new CloudflareStatusError(SHAPE_ERROR, false)
        all.push(...result)
        totalPages = total
    }
    return all
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

function optionalString(value: unknown): string | null {
    return typeof value === "string" && value ? value : null
}

function parseTunnel(value: unknown): Omit<CloudflareTunnel, "connectors"> {
    if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") {
        throw new CloudflareStatusError(SHAPE_ERROR, false)
    }
    // 知らない状態は「停止」に丸めず、形の不一致として扱う（黙って誤った色を出さない）
    if (!TUNNEL_STATES.includes(value.status as CloudflareTunnelState)) {
        throw new CloudflareStatusError(SHAPE_ERROR, false)
    }
    return {
        id: value.id,
        name: value.name,
        status: value.status as CloudflareTunnelState,
        inactiveSince: optionalString(value.conns_inactive_at),
    }
}

/** `GET /accounts/{id}/cfd_tunnel/{id}/connections` の応答をコネクタの内訳にする */
export function parseConnectors(result: unknown): CloudflareTunnelConnectors {
    if (!Array.isArray(result)) throw new CloudflareStatusError(SHAPE_ERROR, false)

    const colos = new Set<string>()
    const versions = new Set<string>()
    for (const connector of result) {
        if (!isRecord(connector)) throw new CloudflareStatusError(SHAPE_ERROR, false)
        const version = optionalString(connector.version)
        if (version) versions.add(version)
        for (const conn of Array.isArray(connector.conns) ? connector.conns : []) {
            const colo = isRecord(conn) ? optionalString(conn.colo_name) : null
            if (colo) colos.add(colo)
        }
    }
    return { count: result.length, colos: [...colos].sort(), versions: [...versions].sort() }
}

function sectionError(error: unknown, label: string, permission: string) {
    const denied = error instanceof CloudflareStatusError && error.denied
    return {
        status: "error" as const,
        denied: denied || undefined,
        message: denied
            ? `${label}を読めませんでした。CLOUDFLARE_ANALYTICS_TOKEN に「${permission}」の権限があるか確かめてください`
            : `${label}を取得できませんでした（${describeError(error)}）`,
    }
}

const UNCONFIGURED_MESSAGE = "CLOUDFLARE_ANALYTICS_TOKEN か CLOUDFLARE_ACCOUNT_ID が未設定です"

export async function buildTunnelsSection(
    config: CloudflareConfig | null,
    fetchImpl: FetchImpl = fetchWithTimeout
): Promise<CloudflareTunnelsSection> {
    if (!config) return { status: "unconfigured", message: UNCONFIGURED_MESSAGE, tunnels: [] }

    const account = encodeURIComponent(config.accountId)
    let list: Omit<CloudflareTunnel, "connectors">[]
    try {
        const result = await getRestAllPages(config, `/accounts/${account}/cfd_tunnel?is_deleted=false`, fetchImpl)
        list = result.map(parseTunnel)
    } catch (error) {
        console.warn(`[cloudflare-status] トンネルを取得できません: ${describeError(error)}`)
        return { ...sectionError(error, "トンネルの状態", "Account: Cloudflare Tunnel Read"), tunnels: [] }
    }

    // 一覧の `connections` は非推奨のため、コネクタはトンネルごとのエンドポイントから取る。
    // 停止・未使用のトンネルには接続が無いので問い合わせない
    const tunnels = await Promise.all(
        list.map(async (tunnel): Promise<CloudflareTunnel> => {
            if (tunnel.status === "down" || tunnel.status === "inactive") {
                return { ...tunnel, connectors: { count: 0, colos: [], versions: [] } }
            }
            try {
                const result = await getRest(
                    config,
                    `/accounts/${account}/cfd_tunnel/${encodeURIComponent(tunnel.id)}/connections`,
                    fetchImpl
                )
                return { ...tunnel, connectors: parseConnectors(result) }
            } catch (error) {
                console.warn(`[cloudflare-status] コネクタを取得できません: ${describeError(error)}`)
                return { ...tunnel, connectors: null }
            }
        })
    )

    return { status: "ok", tunnels: tunnels.sort((a, b) => a.name.localeCompare(b.name)) }
}

/** 古い順のUTCの日付。末尾が今日 */
export function trafficDates(now: number, days: number = CLOUDFLARE_TRAFFIC_DAYS): string[] {
    return Array.from({ length: days }, (_, index) =>
        new Date(now - (days - 1 - index) * DAY_MS).toISOString().slice(0, 10)
    )
}

interface Zone {
    id: string
    name: string
}

/** ゾーンIDは32桁の16進。GraphQLの文字列へ埋め込むため、この形以外は受け付けない */
const ZONE_ID = /^[0-9a-f]{32}$/

function parseZones(result: unknown): Zone[] {
    if (!Array.isArray(result)) throw new CloudflareStatusError(SHAPE_ERROR, false)
    return result.map((zone) => {
        if (!isRecord(zone) || typeof zone.id !== "string" || !ZONE_ID.test(zone.id) || typeof zone.name !== "string") {
            throw new CloudflareStatusError(SHAPE_ERROR, false)
        }
        return { id: zone.id, name: zone.name }
    })
}

export function buildTrafficQuery(zones: Zone[], from: string, to: string): string {
    // ゾーンIDは ZONE_ID で、日付はこのモジュールが組み立てた値だけなので、文字列へ埋め込んでよい
    const nodes = zones
        .map(
            (zone, index) =>
                `z${index}: zones(filter: { zoneTag: "${zone.id}" }) { httpRequests1dGroups(limit: ${CLOUDFLARE_TRAFFIC_DAYS + 1}, filter: { date_geq: "${from}", date_leq: "${to}" }) { dimensions { date } sum { requests bytes responseStatusMap { edgeResponseStatus requests } } } }`
        )
        .join("\n")
    return `query { viewer {\n${nodes}\n} }`
}

function toNumber(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new CloudflareStatusError(SHAPE_ERROR, false)
    return value
}

/** 1行（1ゾーン・1日）を合計の形にする */
function parseDayRow(row: unknown): { date: string; totals: CloudflareTrafficTotals } {
    if (!isRecord(row) || !isRecord(row.dimensions) || !isRecord(row.sum)) {
        throw new CloudflareStatusError(SHAPE_ERROR, false)
    }
    const statuses = row.sum.responseStatusMap
    if (!Array.isArray(statuses)) throw new CloudflareStatusError(SHAPE_ERROR, false)

    const errors5xx = statuses.reduce((total: number, entry: unknown) => {
        if (!isRecord(entry)) throw new CloudflareStatusError(SHAPE_ERROR, false)
        const status = toNumber(entry.edgeResponseStatus)
        return status >= 500 && status < 600 ? total + toNumber(entry.requests) : total
    }, 0)

    return {
        date: String(row.dimensions.date),
        totals: { requests: toNumber(row.sum.requests), bytes: toNumber(row.sum.bytes), errors5xx },
    }
}

function addTotals(target: CloudflareTrafficTotals, add: CloudflareTrafficTotals): void {
    target.requests += add.requests
    target.bytes += add.bytes
    target.errors5xx += add.errors5xx
}

/** 1チャンクぶんのゾーンのGraphQLを実行し、`viewer`（`z<番号>` をキーにした連想配列）を返す */
async function fetchTrafficChunk(
    config: CloudflareConfig,
    zones: Zone[],
    from: string,
    to: string,
    fetchImpl: FetchImpl
): Promise<Record<string, unknown>> {
    const res = await fetchImpl(GRAPHQL_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query: buildTrafficQuery(zones, from, to) }),
    })
    if (!res.ok) throw new CloudflareStatusError(`HTTP ${res.status}`, isPermissionStatus(res.status))

    const payload = (await res.json()) as {
        data?: { viewer?: Record<string, unknown> } | null
        errors?: { message?: unknown }[] | null
    }
    if (payload.errors?.length) {
        const detail = payload.errors.map((error) => String(error.message)).join(" / ")
        console.warn(`[cloudflare-status] httpRequests1dGroups: ${detail}`)
        const denied = looksLikePermissionError(detail) || /does not have access|authentication|authz/i.test(detail)
        throw new CloudflareStatusError("APIエラー", denied)
    }

    const viewer = payload.data?.viewer
    if (!isRecord(viewer)) throw new CloudflareStatusError(SHAPE_ERROR, false)
    return viewer
}

export async function buildTrafficSection(
    config: CloudflareConfig | null,
    now: number = Date.now(),
    fetchImpl: FetchImpl = fetchWithTimeout
): Promise<CloudflareTrafficSection> {
    if (!config) return { status: "unconfigured", message: UNCONFIGURED_MESSAGE, zones: [], days: [] }

    const dates = trafficDates(now)
    let zones: Zone[]
    try {
        const result = await getRestAllPages(
            config,
            `/zones?account.id=${encodeURIComponent(config.accountId)}&status=active`,
            fetchImpl
        )
        zones = parseZones(result)
    } catch (error) {
        console.warn(`[cloudflare-status] ゾーンを取得できません: ${describeError(error)}`)
        return { ...sectionError(error, "ドメインの一覧", "Zone: Zone Read"), zones: [], days: [] }
    }

    const emptyDays = (): CloudflareTrafficDay[] =>
        dates.map((date) => ({ date, requests: 0, bytes: 0, errors5xx: 0 }))
    if (zones.length === 0) return { status: "ok", zones: [], days: emptyDays() }

    try {
        // ゾーンが多いときはGraphQLを分け、全ゾーンぶんを `viewer` の形に束ね直す
        const viewer: Record<string, unknown> = {}
        for (let start = 0; start < zones.length; start += ZONES_PER_QUERY) {
            const chunk = await fetchTrafficChunk(
                config,
                zones.slice(start, start + ZONES_PER_QUERY),
                dates[0],
                dates[dates.length - 1],
                fetchImpl
            )
            for (const [key, value] of Object.entries(chunk)) {
                viewer[`z${start + Number(key.slice(1))}`] = value
            }
        }

        const days = emptyDays()
        const dayIndex = new Map(dates.map((date, index) => [date, index]))
        const zoneTotals: CloudflareZoneTraffic[] = zones.map((zone, index) => {
            const nodes = viewer[`z${index}`]
            // トークンの対象外のゾーンは空配列で返る。0件のアクセスと取り違えないよう失敗にする
            if (!Array.isArray(nodes) || nodes.length === 0 || !isRecord(nodes[0])) {
                throw new CloudflareStatusError("ドメインの解析を参照できません", true)
            }
            const rows = nodes[0].httpRequests1dGroups
            if (!Array.isArray(rows)) throw new CloudflareStatusError(SHAPE_ERROR, false)

            const total: CloudflareZoneTraffic = { name: zone.name, requests: 0, bytes: 0, errors5xx: 0 }
            for (const row of rows) {
                const { date, totals } = parseDayRow(row)
                const target = dayIndex.get(date)
                if (target === undefined) continue
                addTotals(total, totals)
                addTotals(days[target], totals)
            }
            return total
        })

        return { status: "ok", zones: zoneTotals.sort((a, b) => b.requests - a.requests), days }
    } catch (error) {
        console.warn(`[cloudflare-status] アクセス解析を取得できません: ${describeError(error)}`)
        return { ...sectionError(error, "アクセス解析", "Zone: Analytics Read"), zones: [], days: [] }
    }
}

type Stamped<T> = T & { fetchedAt: string }

/** 欄ごとにキャッシュと相乗り（#274）を持つ。失敗した欄は短くしか持たない */
function cachedSection<T extends { status: string }>(okSeconds: number) {
    let entry: UsageCacheEntry<Stamped<T>> | null = null
    const singleFlight = createSingleFlight<Stamped<T>>()

    return (force: boolean, build: () => Promise<T>): Promise<Stamped<T>> => {
        if (entry && isUsageCacheFresh(entry, force)) return Promise.resolve(entry.snapshot)
        return singleFlight(async () => {
            const section = { ...(await build()), fetchedAt: new Date().toISOString() }
            const seconds = section.status === "error" ? ERROR_CACHE_SECONDS : okSeconds
            entry = newUsageCacheEntry(section, seconds * 1000)
            return section
        })
    }
}

const tunnelsCache = cachedSection<CloudflareTunnelsSection>(TUNNELS_CACHE_SECONDS)
const trafficCache = cachedSection<CloudflareTrafficSection>(TRAFFIC_CACHE_SECONDS)

export async function getCloudflareStatusSnapshot({
    force = false,
}: UsageFetchOptions = {}): Promise<CloudflareStatusSnapshot> {
    const config = readCloudflareConfig()
    const [tunnels, traffic] = await Promise.all([
        tunnelsCache(force, () => buildTunnelsSection(config)),
        trafficCache(force, () => buildTrafficSection(config)),
    ])
    const { fetchedAt: tunnelsAt, ...tunnelsSection } = tunnels
    const { fetchedAt: trafficAt, ...trafficSection } = traffic
    return {
        tunnels: tunnelsSection,
        traffic: trafficSection,
        fetchedAt: tunnelsAt > trafficAt ? tunnelsAt : trafficAt,
    }
}
