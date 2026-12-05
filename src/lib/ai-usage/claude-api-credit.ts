import { promises as fs } from "node:fs"
import path from "node:path"
import { readOpsApiToken } from "@/lib/ops-api-token"
import { createSingleFlight } from "@/lib/usage-cache"
import type { AiApiCredit, AiUsageSnapshot } from "@/types/ai-usage"

/**
 * サブスクプランに付く月次APIクレジットの残りを推定する（#711）。
 *
 * **残高を返すAPIは無い。** `GET /api/oauth/usage` に値は無く、このConsoleは個人組織で Admin API
 * （コスト集計）も使えないことを実測した。クレジットを使うのはIssueDeckだけ（guchi-apps/issue-deck#5932）なので、
 * IssueDeckが数えた「ある時刻以降にクレジットで使った概算額」を、画面で登録した付与額から差し引く。
 * Consoleの残高を入れて補正した場合は、いまのサイクルに限りその時刻と残高が起点になる。
 *
 * サイクルは毎月「更新日」の日本時間0時で切り替わる。その日が無い月は月末日にする。
 */

const ENDPOINT_PATH = "/api/api-credit/usage"
const TIMEOUT_MS = 10_000
const TTL_MS = 5 * 60_000
const ERROR_TTL_MS = 60_000
const JST_OFFSET_MS = 9 * 60 * 60_000
const MAX_GRANT_USD = 100_000

export interface ApiCreditState {
    grantUsd: number
    /** 毎月の更新日（1〜31） */
    anchorDay: number
    correction: { balanceUsd: number; at: string } | null
}

export interface ApiCreditUsage {
    spentUsd: number
    unpricedCalls: number
    asOf: string
    recordedSince: string | null
}

type UsageResult = { usage: ApiCreditUsage } | { error: string }

function getStatePath(): string {
    return process.env.CLAUDE_API_CREDIT_PATH || path.join(process.cwd(), ".data", "claude-api-credit.json")
}

export async function readApiCreditState(): Promise<ApiCreditState | null> {
    try {
        const parsed = JSON.parse(await fs.readFile(getStatePath(), "utf8")) as Partial<ApiCreditState>
        if (typeof parsed.grantUsd !== "number" || typeof parsed.anchorDay !== "number") return null
        return { grantUsd: parsed.grantUsd, anchorDay: parsed.anchorDay, correction: parsed.correction ?? null }
    } catch {
        return null
    }
}

/** 日本時間のその月の更新日0時。`month` は範囲外（-1や12）でもよい */
function boundary(year: number, month: number, anchorDay: number): number {
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
    return Date.UTC(year, month, Math.min(anchorDay, daysInMonth)) - JST_OFFSET_MS
}

/** `now` を含むサイクルの開始と終了（epoch ミリ秒） */
export function currentCycle(anchorDay: number, now: number): { startMs: number; endMs: number } {
    const jst = new Date(now + JST_OFFSET_MS)
    const year = jst.getUTCFullYear()
    const month = jst.getUTCMonth()
    const thisMonth = boundary(year, month, anchorDay)

    return now >= thisMonth
        ? { startMs: thisMonth, endMs: boundary(year, month + 1, anchorDay) }
        : { startMs: boundary(year, month - 1, anchorDay), endMs: thisMonth }
}

function jstDateKey(ms: number): string {
    return new Date(ms + JST_OFFSET_MS).toISOString().slice(0, 10)
}

/** いまのサイクルで有効な補正。前のサイクルの補正は、失効した残高なので使わない */
function activeCorrection(state: ApiCreditState, cycleStartMs: number) {
    const correction = state.correction
    return correction && Date.parse(correction.at) >= cycleStartMs ? correction : null
}

export interface ApiCreditInput {
    grantUsd: number
    /** 次の更新日（YYYY-MM-DD） */
    renewalDate: string
    /** Consoleに出ているいまの残高。省略時は補正を変えない */
    balanceUsd?: number
}

/** 入力の誤りは理由を返す。問題が無ければ null */
export function validateApiCreditInput({ grantUsd, balanceUsd }: ApiCreditInput): string | null {
    if (!Number.isFinite(grantUsd) || grantUsd <= 0 || grantUsd > MAX_GRANT_USD) {
        return "付与額は0より大きい数値で指定してください"
    }
    if (balanceUsd !== undefined && (!Number.isFinite(balanceUsd) || balanceUsd < 0 || balanceUsd > grantUsd)) {
        return "残高は0以上、付与額以下で指定してください"
    }
    return null
}

let writeQueue: Promise<unknown> = Promise.resolve()

export function saveApiCreditSettings(input: ApiCreditInput, now = Date.now()): Promise<void> {
    const task = async () => {
        const previous = await readApiCreditState()
        // 画面は計算した次の更新日を初期値に出す。月末へ丸めた日をそのまま保存し直すと
        // 更新日が31日から28日へ縮むため、変わっていなければ元の日を保つ
        const unchanged =
            previous && jstDateKey(currentCycle(previous.anchorDay, now).endMs) === input.renewalDate
        const state: ApiCreditState = {
            grantUsd: input.grantUsd,
            anchorDay: unchanged ? previous.anchorDay : Number(input.renewalDate.slice(8, 10)),
            correction:
                input.balanceUsd === undefined
                    ? (previous?.correction ?? null)
                    : { balanceUsd: input.balanceUsd, at: new Date(now).toISOString() },
        }

        const file = getStatePath()
        await fs.mkdir(path.dirname(file), { recursive: true })
        await fs.writeFile(`${file}.tmp`, `${JSON.stringify(state, null, 2)}\n`)
        await fs.rename(`${file}.tmp`, file)
    }

    const run = writeQueue.then(task, task)
    writeQueue = run.catch(() => undefined)
    return run
}

function isCount(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
}

/** 形が違えば全体を捨てる。使用額が黙って少なくなるより「取得不可」を出す */
export function parseApiCreditUsage(body: unknown): ApiCreditUsage | null {
    if (typeof body !== "object" || body === null) return null
    const { spentUsd, unpricedCalls, asOf, recordedSince } = body as Record<string, unknown>
    if (!isCount(spentUsd) || !isCount(unpricedCalls)) return null
    if (typeof asOf !== "string" || Number.isNaN(Date.parse(asOf))) return null
    if (recordedSince !== null && (typeof recordedSince !== "string" || Number.isNaN(Date.parse(recordedSince)))) {
        return null
    }
    return { spentUsd, unpricedCalls, asOf, recordedSince }
}

async function requestUsage(baseUrl: string, since: string): Promise<UsageResult> {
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

        const usage = parseApiCreditUsage(await res.json())
        return usage ? { usage } : { error: "IssueDeckの応答の形式が想定と異なります" }
    } catch {
        return { error: "IssueDeckに接続できません" }
    }
}

let cache: { since: string; result: UsageResult; expiresAt: number } | null = null
const singleFlight = createSingleFlight<UsageResult>()

/** テスト用。プロセス内のキャッシュを空にする */
export function resetApiCreditCache(): void {
    cache = null
}

/** `POST /api/host-stats` が毎分ここを通るため、IssueDeckへは5分に1回しか取りにいかない */
async function fetchUsage(baseUrl: string, since: string, now: number): Promise<UsageResult> {
    if (cache && cache.since === since && cache.expiresAt > now) return cache.result

    const result = await singleFlight(async () => {
        const fetched = await requestUsage(baseUrl, since)
        cache = { since, result: fetched, expiresAt: now + ("usage" in fetched ? TTL_MS : ERROR_TTL_MS) }
        return fetched
    })
    // 起点が違う取得に相乗りした場合は、自分の起点で取り直す
    return cache?.since === since ? result : fetchUsage(baseUrl, since, now)
}

function describeNote(usage: ApiCreditUsage, since: string): string | null {
    const notes: string[] = []
    if (usage.recordedSince === null) {
        notes.push("IssueDeckにまだ記録がありません")
    } else if (Date.parse(usage.recordedSince) > Date.parse(since)) {
        const [, month, day] = jstDateKey(Date.parse(usage.recordedSince)).split("-")
        notes.push(`${Number(month)}/${Number(day)} より前の利用は含みません`)
    }
    if (usage.unpricedCalls > 0) notes.push(`単価不明の ${usage.unpricedCalls} 件は含みません`)
    return notes.length > 0 ? notes.join("。") : null
}

const roundCents = (value: number) => Math.round(value * 100) / 100

/** 画面へ出す値を組み立てる。IssueDeckの連携が未設定なら null（行ごと出さない） */
export async function getClaudeApiCredit(now = Date.now()): Promise<AiApiCredit | null> {
    const baseUrl = process.env.ISSUE_DECK_URL?.trim()
    if (!baseUrl) return null

    const state = await readApiCreditState()
    if (!state) return { state: "unset" }

    const { startMs, endMs } = currentCycle(state.anchorDay, now)
    const correction = activeCorrection(state, startMs)
    const settings = {
        grantUsd: state.grantUsd,
        renewalDate: jstDateKey(endMs),
        correctedAt: correction?.at ?? null,
        correctedBalanceUsd: correction?.balanceUsd ?? null,
    }

    const since = correction?.at ?? new Date(startMs).toISOString()
    const result = await fetchUsage(baseUrl, since, now)
    if ("error" in result) return { state: "error", message: result.error, settings }

    const base = correction ? Math.min(correction.balanceUsd, state.grantUsd) : state.grantUsd
    const remainingUsd = roundCents(Math.max(0, base - result.usage.spentUsd))
    const usedUsd = roundCents(state.grantUsd - remainingUsd)

    return {
        state: "ok",
        settings,
        estimate: {
            remainingUsd,
            usedUsd,
            usedPercent: Math.min(100, Math.round((usedUsd / state.grantUsd) * 1000) / 10),
            cycleStartAt: new Date(startMs).toISOString(),
            cycleEndAt: new Date(endMs).toISOString(),
            asOf: result.usage.asOf,
            note: describeNote(result.usage, since),
        },
    }
}

/** Claudeの結果へ載せる。設定の保存をすぐ画面へ出すため、提供元のキャッシュを返す回も毎回載せ直す */
export async function applyClaudeApiCredit(snapshot: AiUsageSnapshot): Promise<AiUsageSnapshot> {
    if (!snapshot.providers.some((provider) => provider.id === "claude")) return snapshot

    const apiCredit = await getClaudeApiCredit()
    if (!apiCredit) return snapshot

    return {
        ...snapshot,
        providers: snapshot.providers.map((provider) =>
            provider.id === "claude" ? { ...provider, apiCredit } : provider
        ),
    }
}
