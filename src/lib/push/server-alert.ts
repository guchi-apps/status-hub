import { createHash } from "node:crypto"

import { sendAlertPush } from "@/lib/push/alert"
import type { PushMessage } from "@/lib/push/web-push"
import { resolveSharedToken, type SharedTokenCacheEntry } from "@/lib/shared-token"

/**
 * サーバー上の定期処理やスクリプトから受け取る異常通知（#972。docs/server-alerts.md）。
 * `POST /api/server-alerts` の中身で、受け取った内容を管理者の端末へプッシュする。
 */

const TOKEN_NAME = "STATUS_HUB_ALERT_TOKEN"
const CONSUMER = "ops-dashboard"

/** 同じ内容を送り直さない期間 */
export const DUPLICATE_WINDOW_MS = 60 * 60 * 1000

const MAX_SOURCE_CHARS = 64
const MAX_TITLE_CHARS = 120
/** プッシュの本文は約4KBまで。日本語（1文字3バイト）でも収まる長さで切る */
const MAX_BODY_CHARS = 800

let tokenCache: SharedTokenCacheEntry | null = null

/**
 * 送信側と共有するトークン。issue-deckの共有トークンAPIが正で、取得できなければ undefined。
 * 戻り値は認証情報として扱い、ログ・レスポンスへ出さないこと
 */
export async function readServerAlertToken(): Promise<string | undefined> {
    const { value, cache } = await resolveSharedToken(TOKEN_NAME, CONSUMER, tokenCache)
    tokenCache = cache
    return value?.trim() || undefined
}

export interface ServerAlert {
    source: string
    title: string
    body: string
}

function truncate(value: string, max: number): string {
    const chars = Array.from(value)
    return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value
}

function text(value: unknown, max: number): string {
    return typeof value === "string" ? truncate(value.trim(), max) : ""
}

/**
 * 受け取った本文を読む。JSONと `application/x-www-form-urlencoded`（`curl --data-urlencode`。
 * シェルでJSONの引用符を組み立てずに済む）を受け付ける。`source`・`title` が無ければ null。
 * 長すぎる値は、異常の通知を落とさないために拒まず切り詰める
 */
export function parseServerAlert(raw: string, contentType: string | null): ServerAlert | null {
    let data: Record<string, unknown>
    if (contentType?.toLowerCase().startsWith("application/x-www-form-urlencoded")) {
        // `curl -d` の既定の Content-Type のままJSONを送った場合も読めるようにする
        if (raw.trimStart().startsWith("{")) return parseServerAlert(raw, "application/json")
        data = Object.fromEntries(new URLSearchParams(raw))
    } else {
        try {
            const parsed: unknown = JSON.parse(raw)
            if (!parsed || typeof parsed !== "object") return null
            data = parsed as Record<string, unknown>
        } catch {
            return null
        }
    }

    const source = text(data.source, MAX_SOURCE_CHARS)
    const title = text(data.title, MAX_TITLE_CHARS)
    if (!source || !title) return null
    return { source, title, body: text(data.body, MAX_BODY_CHARS) }
}

export type ServerAlertResult = "sent" | "duplicate" | "undelivered"

type Send = (message: PushMessage) => Promise<boolean>

const sendToAdmins: Send = (message) => sendAlertPush(message, { adminOnly: true })

/** 届いた内容の記録（内容のハッシュ → 送った時刻）。プロセス内だけで持ち、再起動で消える */
const delivered = new Map<string, number>()
/** 送信中の内容。同時に届いた同じ内容は、1回の送信の結果を待つ */
const sending = new Map<string, Promise<ServerAlertResult>>()

/**
 * 通知を送る。同じ通知元・タイトル・本文は、届いてから1時間は送らない（`duplicate`）。
 * **届かなかった内容は記録しない**（送信側の再送で届けられるように）
 */
export function deliverServerAlert(
    alert: ServerAlert,
    { now = Date.now(), send = sendToAdmins }: { now?: number; send?: Send } = {}
): Promise<ServerAlertResult> {
    const key = createHash("sha256")
        .update(JSON.stringify([alert.source, alert.title, alert.body]))
        .digest("hex")

    for (const [sentKey, sentAt] of delivered) {
        if (now - sentAt >= DUPLICATE_WINDOW_MS) delivered.delete(sentKey)
    }
    if (delivered.has(key)) return Promise.resolve("duplicate")

    const running = sending.get(key)
    if (running) return running.then((result) => (result === "sent" ? "duplicate" : result))

    const task = send({
        title: alert.title,
        body: alert.body ? `${alert.source}\n${alert.body}` : alert.source,
        tag: `server-alert-${key.slice(0, 16)}`,
        url: "/",
    })
        .then((ok): ServerAlertResult => {
            if (!ok) return "undelivered"
            delivered.set(key, now)
            return "sent"
        })
        .finally(() => sending.delete(key))
    sending.set(key, task)
    return task
}
