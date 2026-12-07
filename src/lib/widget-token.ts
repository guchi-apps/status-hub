import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"

/**
 * iOSアプリのウィジェット（`ios/UsageWidget/`。#778）が使用状況とホストの状況を読むための専用トークン。
 *
 * ウィジェットはWebViewのログインCookieを読めないため、ログイン済みのアプリが `POST /api/widget/token` で
 * 発行したトークンを共有Keychainへ置き、ウィジェットは `GET /api/widget/usage`・`GET /api/widget/hosts` をBearerで呼ぶ。
 * **読めるのはこの2つ（使用状況＝`widget-usage.ts`、ホスト名と使用率＝`widget-hosts.ts`）だけ**で、`OPS_API_TOKEN`・`PI_PANEL_TOKEN` とは別。
 * 平文は発行時に1度だけ返し、ファイルにはSHA-256のハッシュだけを持つ（ファイルが漏れても使えない）。
 * 取り消しはファイルの該当行を消すか、持ち主が許可を外されたとき（`usage` 側で都度判定）に効く。
 */

export interface WidgetTokenRecord {
    /** トークンのSHA-256（16進） */
    hash: string
    email: string
    createdAt: string
    lastUsedAt: string
}

interface WidgetTokenState {
    tokens: WidgetTokenRecord[]
}

/** 1人あたりに残す数。端末の入れ替えで増え続けないよう、超えたら古い順に捨てる */
export const MAX_TOKENS_PER_USER = 5

/** 最終利用の更新を間引く間隔。ウィジェットの取得ごとにファイルを書かない */
const LAST_USED_RESOLUTION_MS = 60 * 60 * 1000

function getStatePath(): string {
    return process.env.WIDGET_TOKENS_PATH || path.join(process.cwd(), ".data", "widget-tokens.json")
}

export function hashWidgetToken(token: string): string {
    return createHash("sha256").update(token).digest("hex")
}

async function readState(): Promise<WidgetTokenState> {
    try {
        const parsed: unknown = JSON.parse(await fs.readFile(getStatePath(), "utf8"))
        const tokens = (parsed as WidgetTokenState | null)?.tokens
        return { tokens: Array.isArray(tokens) ? tokens.filter(isRecord) : [] }
    } catch {
        return { tokens: [] }
    }
}

function isRecord(value: unknown): value is WidgetTokenRecord {
    if (!value || typeof value !== "object") return false
    const record = value as Record<string, unknown>
    return (
        typeof record.hash === "string" &&
        typeof record.email === "string" &&
        typeof record.createdAt === "string" &&
        typeof record.lastUsedAt === "string"
    )
}

async function writeState(state: WidgetTokenState): Promise<void> {
    const file = getStatePath()
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tempFile = `${file}.tmp`
    await fs.writeFile(tempFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    await fs.rename(tempFile, file)
}

/**
 * ファイルへの read-modify-write を直列化する（PM2は1プロセスで動かしている）。
 * Next.js はルートごとにモジュールを別々に読み込むことがあるため、キューは `globalThis` に1つだけ持つ
 */
const QUEUE_KEY = Symbol.for("status-hub.widget-token.queue")
type QueueHolder = { [QUEUE_KEY]?: Promise<unknown> }

function serialize<T>(task: () => Promise<T>): Promise<T> {
    const holder = globalThis as unknown as QueueHolder
    const queue = holder[QUEUE_KEY] ?? Promise.resolve()
    const run = queue.then(task, task)
    holder[QUEUE_KEY] = run.catch(() => undefined)
    return run
}

/** 新しいトークンを発行する。平文を返すのはこの1回だけ */
export function issueWidgetToken(email: string, now: Date = new Date()): Promise<string> {
    return serialize(async () => {
        const token = randomBytes(32).toString("base64url")
        const state = await readState()
        const stamp = now.toISOString()
        const mine = state.tokens
            .filter((record) => record.email === email)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        const dropped = new Set(mine.slice(0, Math.max(0, mine.length - (MAX_TOKENS_PER_USER - 1))).map((r) => r.hash))
        const kept = state.tokens.filter((record) => !dropped.has(record.hash))
        kept.push({ hash: hashWidgetToken(token), email, createdAt: stamp, lastUsedAt: stamp })
        await writeState({ tokens: kept })
        return token
    })
}

/**
 * ログアウトした端末のトークンだけを失効させる（#778）。持ち主のメールが合うものに限り、
 * 他の端末のトークンは残す。消した件数を返す
 */
export function revokeWidgetToken(email: string, token: string): Promise<number> {
    return serialize(async () => {
        if (!token) return 0
        const hash = hashWidgetToken(token)
        const state = await readState()
        const kept = state.tokens.filter((record) => !(record.hash === hash && record.email === email))
        const removed = state.tokens.length - kept.length
        if (removed > 0) await writeState({ tokens: kept })
        return removed
    })
}

/** Bearerのトークンから持ち主のメールを引く。未知のトークンはnull */
export async function verifyWidgetToken(token: string, now: Date = new Date()): Promise<string | null> {
    if (!token) return null
    const hash = hashWidgetToken(token)
    const state = await readState()
    const record = state.tokens.find((item) => item.hash === hash)
    if (!record) return null

    if (now.getTime() - new Date(record.lastUsedAt).getTime() >= LAST_USED_RESOLUTION_MS) {
        await serialize(async () => {
            const latest = await readState()
            const target = latest.tokens.find((item) => item.hash === hash)
            if (!target) return
            target.lastUsedAt = now.toISOString()
            await writeState(latest)
        })
    }
    return record.email
}
