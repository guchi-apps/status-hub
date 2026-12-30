/**
 * Google API の呼び出し回数を Cloud Monitoring から読む（#869）。
 *
 * 読み取り元は、サービスアカウントが属するプロジェクトの「指標スコープ」。スコープに入っている
 * プロジェクトの分がまとめて返る。スコープに無いプロジェクトの漏れは、ここからは検知できない。
 */
import { createPrivateKey, sign } from "node:crypto"
import { describeError, fetchWithTimeout, isPermissionStatus } from "@/lib/upstream"
import {
    createSingleFlight,
    isUsageCacheFresh,
    newUsageCacheEntry,
    type UsageCacheEntry,
    type UsageFetchOptions,
} from "@/lib/usage-cache"
import { pacificDate, recentDates } from "@/lib/google-usage-format"
import type { GoogleMethodUsage, GoogleUsageSnapshot } from "@/types/google-usage"

/** 鍵ファイルの `token_uri` は使わない（署名した値の送り先を、登録した値で変えられないようにする） */
const TOKEN_URL = "https://oauth2.googleapis.com/token"
const SCOPE = "https://www.googleapis.com/auth/monitoring.read"

const CACHE_SECONDS = 300

/** 取得に失敗したスナップショットは短くしか持たない */
const ERROR_CACHE_SECONDS = 30

/** 画面に出す日数（今日を含む） */
export const GOOGLE_HISTORY_DAYS = 30

/** 当月の1日（最大31日前）と夏時間の切り替わりを必ず含む長さ。範囲外の点は集計で捨てる */
const QUERY_DAYS = 32

/**
 * 集計の刻み。区切りは終了時刻から逆算されるため、終了時刻もこの倍数へ切り捨てて、
 * 太平洋時間の0時をまたぐ刻みが出ないようにする
 */
const ALIGN_SECONDS = 600

const MAX_PAGES = 20

/**
 * 数えないAPI。使用量の読み取り自体と、Google Cloud の画面で設定を変えるだけで呼ばれる管理用のもの。
 * 残すと「上限未登録」の行が並び、判定が「無料枠内」にならない。アプリが使うAPIはここへ足さない
 */
const EXCLUDED_SERVICES = [
    "monitoring.googleapis.com",
    "apikeys.googleapis.com",
    "billingbudgets.googleapis.com",
    "cloudbilling.googleapis.com",
    "cloudquotas.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "iam.googleapis.com",
    "serviceusage.googleapis.com",
]

const FILTER = [
    'metric.type = "serviceruntime.googleapis.com/api/request_count"',
    'resource.type = "consumed_api"',
    ...EXCLUDED_SERVICES.map((service) => `resource.labels.service != "${service}"`),
].join(" AND ")

export interface GoogleCredentials {
    projectId: string
    clientEmail: string
    privateKey: string
}

class GoogleUsageError extends Error {
    // パラメータプロパティはNodeの型除去（npm test）で読めないため、代入で書く
    readonly denied: boolean

    constructor(message: string, denied = false) {
        super(message)
        this.denied = denied
    }
}

/**
 * サービスアカウントのJSON鍵を読む。gateが改行を含む値を送れないため、base64で1行にした値を
 * 正とし、JSONそのものも受け付ける。形が違えば null
 */
export function parseGoogleCredentials(raw: string): GoogleCredentials | null {
    const text = raw.trim()
    try {
        const json = JSON.parse(text.startsWith("{") ? text : Buffer.from(text, "base64").toString("utf8")) as Record<
            string,
            unknown
        > | null
        const projectId = json?.project_id
        const clientEmail = json?.client_email
        const privateKey = json?.private_key
        if (typeof projectId !== "string" || typeof clientEmail !== "string" || typeof privateKey !== "string") return null
        if (!projectId || !clientEmail || !privateKey) return null
        return { projectId, clientEmail, privateKey }
    } catch {
        return null
    }
}

function base64url(value: unknown): string {
    return Buffer.from(JSON.stringify(value)).toString("base64url")
}

export function createAssertion(credentials: GoogleCredentials, issuedAtSeconds: number): string {
    const input = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url({
        iss: credentials.clientEmail,
        scope: SCOPE,
        aud: TOKEN_URL,
        iat: issuedAtSeconds,
        exp: issuedAtSeconds + 3600,
    })}`
    const signature = sign("sha256", Buffer.from(input), createPrivateKey(credentials.privateKey))
    return `${input}.${signature.toString("base64url")}`
}

async function fetchAccessToken(
    credentials: GoogleCredentials,
    now: number,
    fetchImpl: typeof fetchWithTimeout
): Promise<string> {
    let assertion: string
    try {
        assertion = createAssertion(credentials, Math.floor(now / 1000))
    } catch {
        // 例外の文面に鍵の断片が混じらないよう、決まった文に置き換える
        throw new GoogleUsageError("鍵で署名できません", true)
    }
    const res = await fetchImpl(TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion,
        }).toString(),
    })
    // 失効・削除された鍵は 400（invalid_grant）で返る
    if (!res.ok) {
        throw new GoogleUsageError(`認証 HTTP ${res.status}`, res.status === 400 || isPermissionStatus(res.status))
    }
    const token = ((await res.json()) as { access_token?: unknown }).access_token
    if (typeof token !== "string" || !token) throw new GoogleUsageError("応答の形式が想定と異なります")
    return token
}

interface TimeSeries {
    resource?: { labels?: Record<string, unknown> }
    points?: { interval?: { endTime?: unknown }; value?: { int64Value?: unknown; doubleValue?: unknown } }[]
}

async function fetchTimeSeries(
    projectId: string,
    token: string,
    now: number,
    fetchImpl: typeof fetchWithTimeout
): Promise<TimeSeries[]> {
    const alignMs = ALIGN_SECONDS * 1000
    const end = Math.floor(now / alignMs) * alignMs
    const params = new URLSearchParams({
        filter: FILTER,
        "interval.startTime": new Date(end - QUERY_DAYS * 86_400_000).toISOString(),
        "interval.endTime": new Date(end).toISOString(),
        "aggregation.alignmentPeriod": `${ALIGN_SECONDS}s`,
        "aggregation.perSeriesAligner": "ALIGN_DELTA",
        "aggregation.crossSeriesReducer": "REDUCE_SUM",
    })
    for (const label of ["project_id", "service", "method"]) {
        params.append("aggregation.groupByFields", `resource.labels.${label}`)
    }

    const series: TimeSeries[] = []
    for (let page = 0; page < MAX_PAGES; page += 1) {
        const res = await fetchImpl(
            `https://monitoring.googleapis.com/v3/projects/${encodeURIComponent(projectId)}/timeSeries?${params}`,
            { headers: { Authorization: `Bearer ${token}` } }
        )
        if (!res.ok) throw new GoogleUsageError(`HTTP ${res.status}`, isPermissionStatus(res.status))

        const payload = (await res.json()) as {
            timeSeries?: unknown
            nextPageToken?: unknown
            executionErrors?: unknown[]
        }
        // 一部のプロジェクトだけ読めなかった応答。少ない合計を正しい値として出さない
        if (payload.executionErrors?.length) throw new GoogleUsageError("一部の値を取得できません")
        // 1件も無いときは timeSeries の項目ごと省かれる
        if (payload.timeSeries !== undefined) {
            if (!Array.isArray(payload.timeSeries)) throw new GoogleUsageError("応答の形式が想定と異なります")
            series.push(...(payload.timeSeries as TimeSeries[]))
        }
        if (!payload.nextPageToken) return series
        params.set("pageToken", String(payload.nextPageToken))
    }
    throw new GoogleUsageError("件数が多すぎて取得しきれません")
}

/** 数値でなければ失敗にする（黙って0に数えない）。int64Value は文字列で届く */
function pointValue(value: { int64Value?: unknown; doubleValue?: unknown } | undefined): number {
    const raw = value?.int64Value ?? value?.doubleValue
    const parsed = typeof raw === "string" && raw !== "" ? Number(raw) : raw
    if (typeof parsed !== "number" || !Number.isFinite(parsed)) {
        throw new GoogleUsageError("応答の形式が想定と異なります")
    }
    return parsed
}

function aggregate(series: TimeSeries[], days: string[]): Pick<GoogleUsageSnapshot, "methods" | "projectIds"> {
    const today = days[days.length - 1]
    const month = today.slice(0, 7)
    const dayIndex = new Map(days.map((date, index) => [date, index]))
    const methods = new Map<string, Omit<GoogleMethodUsage, "projects"> & { projects: Map<string, number> }>()
    const projectIds = new Set<string>()

    for (const { resource, points = [] } of series) {
        const { project_id: projectId, service, method } = resource?.labels ?? {}
        if (typeof projectId !== "string" || typeof service !== "string") {
            throw new GoogleUsageError("応答の形式が想定と異なります")
        }
        const methodName = typeof method === "string" ? method : ""
        const key = `${service}\n${methodName}`

        for (const point of points) {
            const end = Date.parse(String(point.interval?.endTime))
            if (Number.isNaN(end)) throw new GoogleUsageError("応答の形式が想定と異なります")
            const requests = pointValue(point.value)
            // 刻みは終了時刻で表されるので、0時ちょうどに終わる刻みは前日の分
            const date = pacificDate(end - 1)
            const index = dayIndex.get(date)
            const inMonth = date.startsWith(month)
            if (requests === 0 || (index === undefined && !inMonth)) continue

            let entry = methods.get(key)
            if (!entry) {
                entry = {
                    service,
                    method: methodName,
                    monthRequests: 0,
                    daily: days.map(() => 0),
                    projects: new Map(),
                }
                methods.set(key, entry)
            }
            projectIds.add(projectId)
            if (index !== undefined) entry.daily[index] += requests
            if (inMonth) {
                entry.monthRequests += requests
                entry.projects.set(projectId, (entry.projects.get(projectId) ?? 0) + requests)
            }
        }
    }

    return {
        methods: [...methods.values()].map((entry) => ({
            ...entry,
            projects: [...entry.projects]
                .map(([projectId, requests]) => ({ projectId, requests }))
                .sort((a, b) => b.requests - a.requests),
        })),
        projectIds: [...projectIds].sort(),
    }
}

export async function buildGoogleUsageSnapshot(
    rawKey: string | undefined,
    now: number = Date.now(),
    fetchImpl: typeof fetchWithTimeout = fetchWithTimeout
): Promise<GoogleUsageSnapshot> {
    const empty = { days: [], methods: [], projectIds: [], fetchedAt: new Date(now).toISOString() }
    if (!rawKey?.trim()) {
        return { status: "unconfigured", message: "GOOGLE_USAGE_SA_KEY が未設定です", ...empty }
    }

    const credentials = parseGoogleCredentials(rawKey)
    if (!credentials) {
        return {
            status: "error",
            message: "GOOGLE_USAGE_SA_KEY を読めません。サービスアカウントのJSON鍵をbase64で1行にした値か確かめてください",
            ...empty,
        }
    }

    try {
        const token = await fetchAccessToken(credentials, now, fetchImpl)
        const series = await fetchTimeSeries(credentials.projectId, token, now, fetchImpl)
        const days = recentDates(now, GOOGLE_HISTORY_DAYS)
        return { status: "ok", ...empty, days, ...aggregate(series, days) }
    } catch (error) {
        const reason = describeError(error)
        console.warn(`[google-usage] 取得できません: ${reason}`)
        const denied = error instanceof GoogleUsageError && error.denied
        return {
            status: "error",
            denied: denied || undefined,
            message: denied
                ? `Google APIの使用量を読めませんでした（${reason}）。サービスアカウントの鍵と「モニタリング閲覧者」の権限、Cloud Monitoring APIの有効化を確かめてください`
                : `Google APIの使用量を取得できませんでした（${reason}）`,
            ...empty,
        }
    }
}

let cache: UsageCacheEntry<GoogleUsageSnapshot> | null = null
const singleFlight = createSingleFlight<GoogleUsageSnapshot>()

export async function getGoogleUsageSnapshot({ force = false }: UsageFetchOptions = {}): Promise<GoogleUsageSnapshot> {
    const cached = cache
    if (cached && isUsageCacheFresh(cached, force)) return cached.snapshot

    // 取得中に重なった要求は同じ取得へ相乗りさせる（#274）
    return singleFlight(async () => {
        const snapshot = await buildGoogleUsageSnapshot(process.env.GOOGLE_USAGE_SA_KEY)
        cache = newUsageCacheEntry(snapshot, (snapshot.status === "ok" ? CACHE_SECONDS : ERROR_CACHE_SECONDS) * 1000)
        return snapshot
    })
}
