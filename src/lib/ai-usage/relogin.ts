import { createHash, randomBytes, randomUUID } from "node:crypto"

import { fetchWithTimeout, readErrorBody } from "@/lib/upstream"
import * as chatgpt from "@/lib/ai-usage/chatgpt"
import * as claude from "@/lib/ai-usage/claude"
import { dropProviderCache } from "@/lib/ai-usage/provider-cache"
import { saveReloginTokens } from "@/lib/ai-usage/token-store"
import type { ReloginProvider, ReloginStart } from "@/types/ai-relogin"

/**
 * 画面からの再ログイン（#700）。Claude Code・Codex CLI と同じOAuthの手順をサーバーで行い、
 * 受け取ったトークンを保存する。公式に文書化されたAPIではないため、仕様変更で壊れうる。
 *
 * - Claude: PKCE の認可コード方式。許可ページが表示するコードを利用者が画面へ貼る
 * - ChatGPT: デバイス認証。画面のコードを利用者がOpenAIのページへ入力し、こちらは完了を問い合わせる
 *
 * **失敗したときは保存済みのトークンに触らない。** トークン・コード・応答本文はログに出さない。
 */

const CLAUDE_AUTHORIZE_URL = "https://claude.com/cai/oauth/authorize"
const CLAUDE_REDIRECT_URI = "https://platform.claude.com/oauth/code/callback"
/** 使用状況の取得に要る範囲だけを求める */
const CLAUDE_SCOPE = "user:profile user:inference"

const OPENAI_AUTH_BASE = "https://auth.openai.com"
const OPENAI_DEVICE_USERCODE_URL = `${OPENAI_AUTH_BASE}/api/accounts/deviceauth/usercode`
const OPENAI_DEVICE_TOKEN_URL = `${OPENAI_AUTH_BASE}/api/accounts/deviceauth/token`
const OPENAI_DEVICE_VERIFY_URL = `${OPENAI_AUTH_BASE}/codex/device`
const OPENAI_DEVICE_REDIRECT_URI = `${OPENAI_AUTH_BASE}/deviceauth/callback`

const CLAUDE_TTL_MS = 10 * 60 * 1000
const CHATGPT_TTL_MS = 15 * 60 * 1000
const DEFAULT_POLL_SECONDS = 5

/** 利用者にそのまま見せてよい失敗 */
export class ReloginError extends Error {}

type Pending = { expiresAt: number } & (
    | { provider: "claude"; verifier: string; state: string }
    | { provider: "chatgpt"; deviceAuthId: string; userCode: string; busy: boolean }
)

/** 進行中のログイン。プロセス内にだけ持つ（PM2は1プロセス。再起動したら最初からやり直す） */
const pendings = new Map<string, Pending>()

function remember(pending: Pending, now: number): string {
    for (const [id, entry] of pendings) {
        if (entry.expiresAt <= now) pendings.delete(id)
    }
    const flowId = randomUUID()
    pendings.set(flowId, pending)
    return flowId
}

function recall<P extends ReloginProvider>(flowId: string, provider: P, now: number): Extract<Pending, { provider: P }> {
    const pending = pendings.get(flowId)
    if (!pending || pending.provider !== provider || pending.expiresAt <= now) {
        throw new ReloginError("ログインの有効期限が切れました。もう一度開き直してください")
    }
    return pending as Extract<Pending, { provider: P }>
}

/** 失敗の応答から、画面へ出してよい範囲（ステータスと `error` コード）だけを取り出す */
async function failure(action: string, res: Response): Promise<ReloginError> {
    let code = ""
    try {
        const parsed = JSON.parse(await readErrorBody(res)) as { error?: unknown }
        if (typeof parsed.error === "string") code = ` ${parsed.error.slice(0, 40)}`
    } catch {
        // JSONでない本文は出さない
    }
    console.error(`AI relogin: ${action}に失敗`, res.status, code.trim())
    return new ReloginError(`${action}に失敗しました (${res.status}${code})`)
}

function postJson(url: string, body: Record<string, string>, headers: Record<string, string> = {}) {
    return fetchWithTimeout(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
    })
}

export async function startRelogin(provider: ReloginProvider, now = Date.now()): Promise<ReloginStart> {
    if (provider === "claude") {
        const verifier = randomBytes(32).toString("base64url")
        const state = randomBytes(32).toString("base64url")
        const url = new URL(CLAUDE_AUTHORIZE_URL)
        url.search = new URLSearchParams({
            code: "true",
            client_id: claude.OAUTH_CLIENT_ID,
            response_type: "code",
            redirect_uri: CLAUDE_REDIRECT_URI,
            scope: CLAUDE_SCOPE,
            code_challenge: createHash("sha256").update(verifier).digest("base64url"),
            code_challenge_method: "S256",
            state,
        }).toString()

        const flowId = remember({ provider, verifier, state, expiresAt: now + CLAUDE_TTL_MS }, now)
        return { provider, flowId, url: url.toString() }
    }

    const res = await postJson(OPENAI_DEVICE_USERCODE_URL, { client_id: chatgpt.OAUTH_CLIENT_ID })
    if (!res.ok) throw await failure("コードの発行", res)

    const data = (await res.json()) as {
        device_auth_id?: string
        user_code?: string
        usercode?: string
        interval?: string | number
    }
    const userCode = data.user_code ?? data.usercode
    if (!data.device_auth_id || !userCode) throw new ReloginError("コードを発行できませんでした")

    const interval = Number(data.interval)
    const flowId = remember(
        { provider, deviceAuthId: data.device_auth_id, userCode, busy: false, expiresAt: now + CHATGPT_TTL_MS },
        now
    )
    return {
        provider,
        flowId,
        url: OPENAI_DEVICE_VERIFY_URL,
        userCode,
        intervalSeconds: Number.isFinite(interval) && interval > 0 ? interval : DEFAULT_POLL_SECONDS,
    }
}

/** Claudeの許可ページに表示されたコード（`コード#state`）でトークンを受け取る */
export async function submitClaudeCode(flowId: string, pasted: string, now = Date.now()): Promise<void> {
    const pending = recall(flowId, "claude", now)
    const [code, state] = pasted.trim().split("#")
    if (!code) throw new ReloginError("コードを貼り付けてください")
    if (state && state !== pending.state) {
        throw new ReloginError("別のログインのコードです。許可ページを開き直してコピーしてください")
    }

    const body = {
        grant_type: "authorization_code",
        code,
        state: pending.state,
        client_id: claude.OAUTH_CLIENT_ID,
        redirect_uri: CLAUDE_REDIRECT_URI,
        code_verifier: pending.verifier,
    }
    let res: Response | null = null
    for (const url of claude.TOKEN_URLS) {
        res = await postJson(url, body, { "User-Agent": claude.userAgent() })
        if (res.status !== 404) break
    }
    if (!res || !res.ok) {
        if (!res) throw new ReloginError("トークンの接続先がありません")
        throw await failure("ログイン", res)
    }

    const data = (await res.json()) as claude.TokenResponse
    if (!data.access_token || !data.refresh_token) throw new ReloginError("トークンを受け取れませんでした")

    await saveReloginTokens("claude", process.env[claude.REFRESH_TOKEN_ENV_KEY] ?? "", {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresInSeconds: data.expires_in,
        refreshTokenExpiresAt: claude.parseRefreshTokenExpiresAt(data, now),
    })
    pendings.delete(flowId)
    dropProviderCache("claude")
}

/** IDトークン（JWT）からChatGPTのアカウントIDを読む */
function readAccountId(idToken: string | undefined): string | undefined {
    const payload = idToken?.split(".")[1]
    if (!payload) return undefined
    try {
        const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
            "https://api.openai.com/auth"?: { chatgpt_account_id?: unknown }
        }
        const id = claims["https://api.openai.com/auth"]?.chatgpt_account_id
        return typeof id === "string" && id ? id : undefined
    } catch {
        return undefined
    }
}

/** ChatGPT側で許可されたかを1回だけ問い合わせる。許可されていればトークンを保存して "done" */
export async function pollChatGptLogin(flowId: string, now = Date.now()): Promise<"pending" | "done"> {
    const pending = recall(flowId, "chatgpt", now)
    // 認可コードは1回しか使えないため、前の問い合わせが終わるまで重ねない
    if (pending.busy) return "pending"
    pending.busy = true

    try {
        const res = await postJson(OPENAI_DEVICE_TOKEN_URL, {
            device_auth_id: pending.deviceAuthId,
            user_code: pending.userCode,
        })
        // 利用者がまだ許可していない間は403か404が返る
        if (res.status === 403 || res.status === 404) return "pending"
        if (!res.ok) throw await failure("ログインの確認", res)

        const grant = (await res.json()) as { authorization_code?: string; code_verifier?: string }
        if (!grant.authorization_code || !grant.code_verifier) throw new ReloginError("許可の応答を解釈できませんでした")

        const exchanged = await fetchWithTimeout(chatgpt.TOKEN_URL, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                grant_type: "authorization_code",
                code: grant.authorization_code,
                redirect_uri: OPENAI_DEVICE_REDIRECT_URI,
                client_id: chatgpt.OAUTH_CLIENT_ID,
                code_verifier: grant.code_verifier,
            }).toString(),
        })
        if (!exchanged.ok) throw await failure("ログイン", exchanged)

        const data = (await exchanged.json()) as { access_token?: string; refresh_token?: string; id_token?: string }
        if (!data.access_token || !data.refresh_token) throw new ReloginError("トークンを受け取れませんでした")

        const accountId = readAccountId(data.id_token)
        if (!accountId && !process.env.OPENAI_CHATGPT_ACCOUNT_ID) {
            throw new ReloginError("アカウントIDを確認できませんでした")
        }

        await saveReloginTokens("chatgpt", process.env[chatgpt.REFRESH_TOKEN_ENV_KEY] ?? "", {
            accessToken: data.access_token,
            refreshToken: data.refresh_token,
            expiresInSeconds: chatgpt.readExpiresInSeconds(data.access_token),
            accountId,
        })
        pendings.delete(flowId)
        dropProviderCache("chatgpt")
        return "done"
    } finally {
        pending.busy = false
    }
}
