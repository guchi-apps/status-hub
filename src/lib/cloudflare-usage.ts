/**
 * Cloudflare（Workers・Durable Objects）の使用量を GraphQL Analytics API から読む（#812）。
 */
import { describeError, fetchWithTimeout, isPermissionStatus, looksLikePermissionError } from "@/lib/upstream"
import {
    createSingleFlight,
    isUsageCacheFresh,
    newUsageCacheEntry,
    type UsageCacheEntry,
    type UsageFetchOptions,
} from "@/lib/usage-cache"
import type {
    CloudflareDailyMetric,
    CloudflareUsageDay,
    CloudflareUsageSnapshot,
    CloudflareWorkerRequests,
} from "@/types/cloudflare-usage"

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql"

const DEFAULT_CACHE_SECONDS = 300

/** 取得に失敗したスナップショットは短くしか持たない */
const ERROR_CACHE_SECONDS = 30

/** 画面に出す日数（今日を含む） */
export const CLOUDFLARE_HISTORY_DAYS = 30

/** 1つのノードで指定できる期間に上限があるため、この日数ずつに分けて問い合わせる */
const CHUNK_DAYS = 7

const DAY_MS = 86_400_000

export interface CloudflareConfig {
    token: string
    accountId: string
}

export function readCloudflareConfig(): CloudflareConfig | null {
    const token = process.env.CLOUDFLARE_ANALYTICS_TOKEN
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
    return token && accountId ? { token, accountId } : null
}

interface DateRange {
    from: string
    to: string
}

/** 古い順のUTCの日付。末尾が今日 */
export function historyDates(now: number, days: number = CLOUDFLARE_HISTORY_DAYS): string[] {
    return Array.from({ length: days }, (_, index) =>
        new Date(now - (days - 1 - index) * DAY_MS).toISOString().slice(0, 10)
    )
}

function chunkRanges(dates: string[]): DateRange[] {
    const ranges: DateRange[] = []
    for (let start = 0; start < dates.length; start += CHUNK_DAYS) {
        const chunk = dates.slice(start, start + CHUNK_DAYS)
        ranges.push({ from: chunk[0], to: chunk[chunk.length - 1] })
    }
    return ranges
}

interface Dataset {
    name: string
    selection: string
}

/**
 * データセットごとに別のリクエストにする。GraphQLは項目名が1つでも違うとクエリ全体が失敗するため、
 * まとめると1項目の仕様変更で全部が取れなくなる。
 */
const DATASETS = {
    workers: { name: "workersInvocationsAdaptive", selection: "sum { requests } dimensions { date scriptName }" },
    doInvocations: { name: "durableObjectsInvocationsAdaptiveGroups", selection: "sum { requests } dimensions { date }" },
    doPeriodic: { name: "durableObjectsPeriodicGroups", selection: "sum { duration rowsRead rowsWritten } dimensions { date }" },
    doStorage: { name: "durableObjectsSqlStorageGroups", selection: "max { storedBytes } dimensions { date namespaceId }" },
} satisfies Record<string, Dataset>

export function buildQuery(dataset: Dataset, ranges: DateRange[]): string {
    // 日付とデータセット名はこのモジュールが組み立てた値だけなので、文字列へ埋め込んでよい
    const nodes = ranges
        .map(
            ({ from, to }, index) =>
                `c${index}: ${dataset.name}(limit: 10000, filter: { date_geq: "${from}", date_leq: "${to}" }) { ${dataset.selection} }`
        )
        .join("\n")
    return `query ($accountTag: string!) { viewer { accounts(filter: { accountTag: $accountTag }) {\n${nodes}\n} } }`
}

interface Row {
    sum?: Record<string, unknown>
    max?: Record<string, unknown>
    dimensions?: Record<string, unknown>
}

class CloudflareError extends Error {
    // パラメータプロパティはNodeの型除去（npm test）で読めないため、代入で書く
    readonly denied: boolean

    constructor(message: string, denied: boolean) {
        super(message)
        this.denied = denied
    }
}

async function queryRows(
    config: CloudflareConfig,
    dataset: Dataset,
    ranges: DateRange[],
    fetchImpl: typeof fetchWithTimeout
): Promise<Row[]> {
    const res = await fetchImpl(GRAPHQL_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
            query: buildQuery(dataset, ranges),
            variables: { accountTag: config.accountId },
        }),
    })
    if (!res.ok) throw new CloudflareError(`HTTP ${res.status}`, isPermissionStatus(res.status))

    const payload = (await res.json()) as {
        data?: { viewer?: { accounts?: Record<string, unknown>[] } }
        errors?: { message?: unknown }[] | null
    }
    if (payload.errors?.length) {
        const detail = payload.errors.map((error) => String(error.message)).join(" / ")
        // 上流の文面にはアカウントIDが混じりうるため、画面には出さずログにだけ残す
        console.warn(`[cloudflare-usage] ${dataset.name}: ${detail}`)
        const denied = looksLikePermissionError(detail) || /does not have access|authentication/i.test(detail)
        throw new CloudflareError("APIエラー", denied)
    }

    // アカウントが1件も返らないのは、IDの誤りかトークンの対象外。0件の使用量と取り違えない
    const account = payload.data?.viewer?.accounts?.[0]
    if (!account) throw new CloudflareError("アカウントを参照できません", true)

    return ranges.flatMap((_, index) => {
        const rows = account[`c${index}`]
        if (!Array.isArray(rows)) throw new CloudflareError("応答の形式が想定と異なります", false)
        return rows as Row[]
    })
}

/** 数値でなければ失敗にする（黙って0に数えない） */
function toNumber(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new CloudflareError("応答の形式が想定と異なります", false)
    }
    return value
}

function sumByDate(rows: Row[], field: string): Map<string, number> {
    const totals = new Map<string, number>()
    for (const row of rows) {
        const date = String(row.dimensions?.date)
        totals.set(date, (totals.get(date) ?? 0) + toNumber(row.sum?.[field]))
    }
    return totals
}

function toWorkers(rows: Row[]): CloudflareWorkerRequests[] {
    const totals = new Map<string, number>()
    for (const row of rows) {
        const name = String(row.dimensions?.scriptName)
        totals.set(name, (totals.get(name) ?? 0) + toNumber(row.sum?.requests))
    }
    return [...totals]
        .map(([name, requests]) => ({ name, requests }))
        .sort((a, b) => b.requests - a.requests)
}

/** 保存容量は累計なので、観測がある最後の日を名前空間ぶん足す。1件も無ければ何も保存していない */
function latestStorageBytes(rows: Row[]): number {
    const latest = rows.reduce((date, row) => {
        const current = String(row.dimensions?.date)
        return current > date ? current : date
    }, "")

    return rows
        .filter((row) => String(row.dimensions?.date) === latest)
        .reduce((total, row) => total + toNumber(row.max?.storedBytes), 0)
}

export async function buildCloudflareSnapshot(
    config: CloudflareConfig | null,
    now: number = Date.now(),
    fetchImpl: typeof fetchWithTimeout = fetchWithTimeout
): Promise<CloudflareUsageSnapshot> {
    const fetchedAt = new Date(now).toISOString()
    const empty = { days: [], storageBytes: null, workers: null, fetchedAt }

    if (!config) {
        return {
            status: "unconfigured",
            message: "CLOUDFLARE_ANALYTICS_TOKEN か CLOUDFLARE_ACCOUNT_ID が未設定です",
            ...empty,
        }
    }

    const dates = historyDates(now)
    const ranges = chunkRanges(dates)
    const failures: unknown[] = []

    async function load<T>(dataset: Dataset, parse: (rows: Row[]) => T): Promise<T | null> {
        try {
            return parse(await queryRows(config!, dataset, ranges, fetchImpl))
        } catch (error) {
            console.warn(`[cloudflare-usage] ${dataset.name} を取得できません: ${describeError(error)}`)
            failures.push(error)
            return null
        }
    }

    const [workers, doRequests, periodic, storageBytes] = await Promise.all([
        load(DATASETS.workers, (rows) => ({ byDate: sumByDate(rows, "requests"), workers: toWorkers(rows) })),
        load(DATASETS.doInvocations, (rows) => sumByDate(rows, "requests")),
        load(DATASETS.doPeriodic, (rows) => ({
            duration: sumByDate(rows, "duration"),
            rowsRead: sumByDate(rows, "rowsRead"),
            rowsWritten: sumByDate(rows, "rowsWritten"),
        })),
        load(DATASETS.doStorage, latestStorageBytes),
    ])

    if (failures.length === Object.keys(DATASETS).length) {
        const first = failures[0]
        const denied = first instanceof CloudflareError && first.denied
        return {
            status: "error",
            denied: denied || undefined,
            message: denied
                ? "Cloudflareの使用量を読めませんでした。CLOUDFLARE_ANALYTICS_TOKEN（Account Analytics: Read）とアカウントIDを確かめてください"
                : `Cloudflareの使用量を取得できませんでした（${describeError(first)}）`,
            ...empty,
        }
    }

    const sources: Record<CloudflareDailyMetric, Map<string, number> | null> = {
        workersRequests: workers?.byDate ?? null,
        doRequests,
        doDuration: periodic?.duration ?? null,
        doRowsRead: periodic?.rowsRead ?? null,
        doRowsWritten: periodic?.rowsWritten ?? null,
    }

    // 取得できたデータセットに行が無い日は使っていない日（0）、取得できなかった項目は null
    const days: CloudflareUsageDay[] = dates.map((date) => ({
        date,
        values: Object.fromEntries(
            Object.entries(sources).map(([key, totals]) => [key, totals ? (totals.get(date) ?? 0) : null])
        ) as CloudflareUsageDay["values"],
    }))

    return { status: "ok", days, storageBytes, workers: workers?.workers ?? null, fetchedAt }
}

let cache: UsageCacheEntry<CloudflareUsageSnapshot> | null = null
const singleFlight = createSingleFlight<CloudflareUsageSnapshot>()

function getCacheTtlMs(): number {
    const configured = Number.parseInt(process.env.CLOUDFLARE_USAGE_CACHE_SECONDS ?? "", 10)
    const seconds = Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_CACHE_SECONDS
    return seconds * 1000
}

export async function getCloudflareUsageSnapshot({
    force = false,
}: UsageFetchOptions = {}): Promise<CloudflareUsageSnapshot> {
    const cached = cache
    if (cached && isUsageCacheFresh(cached, force)) {
        return cached.snapshot
    }

    // 取得中に重なった要求は同じ取得へ相乗りさせる（#274）
    return singleFlight(async () => {
        const snapshot = await buildCloudflareSnapshot(readCloudflareConfig())
        const ttlMs = snapshot.status === "ok" ? getCacheTtlMs() : ERROR_CACHE_SECONDS * 1000
        cache = newUsageCacheEntry(snapshot, ttlMs)
        return snapshot
    })
}
