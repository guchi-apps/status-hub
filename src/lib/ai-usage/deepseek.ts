import { readOpsApiToken } from "@/lib/ops-api-token"
import { createSingleFlight } from "@/lib/usage-cache"
import type { AiDeepSeekBalance, AiDeepSeekUsage, AiUsageSnapshot } from "@/types/ai-usage"

/**
 * DeepSeekの残高と使用額（#833）。
 *
 * DeepSeekのAPIキーはIssueDeckが持つため、こちらはIssueDeckのAPI（guchi-apps/issue-deck#6283）を読むだけ。
 * 使用額はIssueDeckを通った呼び出しをオフピーク単価で換算した概算で、期間は日本時間の今月。
 */

const ENDPOINT_PATH = "/api/deepseek/usage"
const TIMEOUT_MS = 10_000
const TTL_MS = 5 * 60_000
const ERROR_TTL_MS = 60_000
const JST_OFFSET_MS = 9 * 60 * 60_000

type Fetched = Omit<AiDeepSeekUsage, "state" | "message">
type FetchResult = { usage: Fetched } | { error: string }

/** 日本時間の今月1日0時（ISO 8601） */
export function monthStartJst(now: number): string {
    const jst = new Date(now + JST_OFFSET_MS)
    return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), 1) - JST_OFFSET_MS).toISOString()
}

function isAmount(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value)
}

function isCount(value: unknown): value is number {
    return isAmount(value) && value >= 0
}

function isDateText(value: unknown): value is string {
    return typeof value === "string" && !Number.isNaN(Date.parse(value))
}

function parseBalance(value: unknown): AiDeepSeekBalance | null {
    if (typeof value !== "object" || value === null) return null
    const { currency, total, granted, toppedUp } = value as Record<string, unknown>
    if (typeof currency !== "string" || !isAmount(total) || !isAmount(granted) || !isAmount(toppedUp)) return null
    return { currency, total, granted, toppedUp }
}

/** 形が違えば全体を捨てる。一部だけ読んで残高や使用額を少なく見せない */
export function parseDeepSeekUsage(body: unknown): Fetched | null {
    if (typeof body !== "object" || body === null) return null
    const { keyRegistered, isAvailable, balances, since, spentUsd, calls, unpricedCalls, asOf, recordedSince } =
        body as Record<string, unknown>
    if (typeof keyRegistered !== "boolean") return null
    if (isAvailable !== null && typeof isAvailable !== "boolean") return null
    if (!Array.isArray(balances)) return null
    const parsed = balances.map(parseBalance)
    if (parsed.some((balance) => balance === null)) return null
    if (!isDateText(since) || !isDateText(asOf)) return null
    if (recordedSince !== null && !isDateText(recordedSince)) return null
    if (!isCount(spentUsd) || !isCount(calls) || !isCount(unpricedCalls)) return null

    return {
        keyRegistered,
        isAvailable,
        balances: parsed as AiDeepSeekBalance[],
        since,
        spentUsd,
        calls,
        unpricedCalls,
        asOf,
        recordedSince,
    }
}

async function requestUsage(baseUrl: string, since: string): Promise<FetchResult> {
    const token = await readOpsApiToken()
    if (!token) return { error: "IssueDeckへの認証情報を取得できません" }

    try {
        const url = new URL(ENDPOINT_PATH, baseUrl)
        url.searchParams.set("since", since)
        const res = await fetch(url, {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
            signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        // 401はトークンのずれ、404はIssueDeck側にAPIがまだ無い（デプロイ前）
        if (!res.ok) return { error: `IssueDeckから取得できません（HTTP ${res.status}）` }

        const usage = parseDeepSeekUsage(await res.json())
        return usage ? { usage } : { error: "IssueDeckの応答の形式が想定と異なります" }
    } catch {
        return { error: "IssueDeckに接続できません" }
    }
}

let cache: { since: string; result: FetchResult; expiresAt: number } | null = null
const singleFlight = createSingleFlight<FetchResult>()

/** テスト用。プロセス内のキャッシュを空にする */
export function resetDeepSeekCache(): void {
    cache = null
}

/** `POST /api/host-stats` が毎分ここを通るため、IssueDeckへは5分に1回しか取りにいかない */
async function fetchUsage(baseUrl: string, since: string, now: number): Promise<FetchResult> {
    if (cache && cache.since === since && cache.expiresAt > now) return cache.result

    const result = await singleFlight(async () => {
        const fetched = await requestUsage(baseUrl, since)
        cache = { since, result: fetched, expiresAt: now + ("usage" in fetched ? TTL_MS : ERROR_TTL_MS) }
        return fetched
    })
    // 月をまたいで前の月の取得に相乗りした場合は、今月で取り直す
    return cache?.since === since ? result : fetchUsage(baseUrl, since, now)
}

/** 画面へ出す値。IssueDeckの連携が未設定なら null（カードごと出さない） */
export async function getDeepSeekUsage(now = Date.now()): Promise<AiDeepSeekUsage | null> {
    const baseUrl = process.env.ISSUE_DECK_URL?.trim()
    if (!baseUrl) return null

    const result = await fetchUsage(baseUrl, monthStartJst(now), now)
    return "error" in result ? { state: "error", message: result.error } : { state: "ok", ...result.usage }
}

/** 利用枠のスナップショットへ載せる。提供元（`providers`）には混ぜない（枠も通知も無いため） */
export async function applyDeepSeekUsage(snapshot: AiUsageSnapshot): Promise<AiUsageSnapshot> {
    const deepseek = await getDeepSeekUsage()
    return deepseek ? { ...snapshot, deepseek } : snapshot
}
