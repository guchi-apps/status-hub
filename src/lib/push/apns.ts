import { createHash, createPrivateKey, sign } from "node:crypto"
import http2 from "node:http2"

/**
 * iOSアプリ（WKWebViewの殻。#760）へのAPNs送信（#763）。
 *
 * WKWebViewではWeb Push（Service Worker）が動かないため、アプリが取った端末トークンへ直接送る。
 * **依存は足さず**、Node標準の `http2`・`crypto` でトークン方式（ES256のJWT）の認証を行う
 * （issue-deck・morrow-hermes-bridgeと同じ方式）。
 *
 * 宛先は Web Push の購読ファイルへ `endpoint = "apns:<端末トークン>"` で同居させ、送信口
 * （`web-push.ts` の `sendTo`）がこの接頭辞で振り分ける。判定・宛先の選び方は Web Push と共有する。
 *
 * 認証情報（`APNS_KEY_ID`・`APNS_TEAM_ID`・`APNS_KEY_P8`）が揃っていなければ経路ごと無効。
 */

export const APNS_ENDPOINT_PREFIX = "apns:"

/** `apns-topic`。`ios/StatusHub.xcodeproj` の `PRODUCT_BUNDLE_IDENTIFIER` と揃える（check-consistency.mjs が照合する） */
export const APNS_TOPIC = "com.gucchii.statushub"

export type ApnsEnvironment = "production" | "sandbox"

export function isApnsEnvironment(value: unknown): value is ApnsEnvironment {
    return value === "production" || value === "sandbox"
}

export function otherEnvironment(environment: ApnsEnvironment): ApnsEnvironment {
    return environment === "production" ? "sandbox" : "production"
}

export function isApnsEndpoint(endpoint: string): boolean {
    return endpoint.startsWith(APNS_ENDPOINT_PREFIX)
}

export function apnsEndpoint(deviceToken: string): string {
    return `${APNS_ENDPOINT_PREFIX}${deviceToken}`
}

export function deviceTokenOf(endpoint: string): string {
    return endpoint.slice(APNS_ENDPOINT_PREFIX.length)
}

/** 端末トークン（16進）。小文字へ揃える。形が違えば null */
export function parseDeviceToken(value: unknown): string | null {
    if (typeof value !== "string") return null
    const token = value.trim().toLowerCase()
    return /^[0-9a-f]{64,200}$/.test(token) ? token : null
}

/**
 * `.p8` の中身を秘密鍵のPEMへ直す。1Password（`op://apps/AppStoreConnect/apns-auth-key`）には
 * base64で1行にした値が入っている（gateが改行を含む値を送れないため）。PEMそのもの
 * （改行を `\n` の2文字で書いたものを含む）も受け付ける
 */
export function normalizeP8(raw: string): string | null {
    const text = raw.trim()
    if (text === "") return null
    const pem = text.includes("-----BEGIN")
        ? text.replace(/\\n/g, "\n")
        : Buffer.from(text, "base64").toString("utf8")
    return pem.includes("-----BEGIN PRIVATE KEY-----") ? pem : null
}

export interface ApnsCredentials {
    keyId: string
    teamId: string
    privateKeyPem: string
}

export function apnsCredentials(env: Record<string, string | undefined> = process.env): ApnsCredentials | null {
    const keyId = (env.APNS_KEY_ID ?? "").trim()
    const teamId = (env.APNS_TEAM_ID ?? "").trim()
    const privateKeyPem = normalizeP8(env.APNS_KEY_P8 ?? "")
    if (!/^[A-Z0-9]{10}$/.test(keyId) || !/^[A-Z0-9]{10}$/.test(teamId) || privateKeyPem === null) return null
    return { keyId, teamId, privateKeyPem }
}

export function isApnsConfigured(): boolean {
    return apnsCredentials() !== null
}

function base64url(input: Buffer | string): string {
    return Buffer.from(input).toString("base64url")
}

/** プロバイダ認証トークン（ES256のJWT。署名はJWS形式の r||s） */
export function createProviderToken(credentials: ApnsCredentials, issuedAtSeconds: number): string {
    const header = base64url(JSON.stringify({ alg: "ES256", kid: credentials.keyId }))
    const claims = base64url(JSON.stringify({ iss: credentials.teamId, iat: issuedAtSeconds }))
    const signingInput = `${header}.${claims}`
    const signature = sign("sha256", Buffer.from(signingInput), {
        key: createPrivateKey(credentials.privateKeyPem),
        dsaEncoding: "ieee-p1363",
    })
    return `${signingInput}.${base64url(signature)}`
}

/**
 * Appleは同じJWTを20分〜60分の間で使い回すことを求める（作り直しすぎると TooManyProviderTokenUpdates）。
 * 判定は30秒おきに走るため、プロセス内に持っておく
 */
const JWT_TTL_SECONDS = 50 * 60
let cachedJwt: { token: string; cacheKey: string; issuedAt: number } | null = null

function providerToken(credentials: ApnsCredentials, nowSeconds: number): string {
    const cacheKey = `${credentials.teamId}:${credentials.keyId}`
    if (cachedJwt && cachedJwt.cacheKey === cacheKey && nowSeconds - cachedJwt.issuedAt < JWT_TTL_SECONDS) {
        return cachedJwt.token
    }
    const token = createProviderToken(credentials, nowSeconds)
    cachedJwt = { token, cacheKey, issuedAt: nowSeconds }
    return token
}

export interface ApnsMessage {
    title: string
    body: string
    tag?: string
    url?: string
    /** アイコンのバッジ（未解消エラー件数。#495）。無ければバッジは変えない */
    badge?: number
    /** オフラインの端末向けにAPNsが保持する秒数。省略時は1時間 */
    ttlSeconds?: number
}

/** 本文。`url` は殻が通知を押されたときに開くパスとして読む（`PushMessage.url` と同じ意味） */
export function buildApnsBody(message: ApnsMessage): string {
    return JSON.stringify({
        aps: {
            alert: { title: message.title, body: message.body },
            sound: "default",
            ...(message.tag ? { "thread-id": message.tag } : {}),
            ...(typeof message.badge === "number" ? { badge: Math.max(0, Math.floor(message.badge)) } : {}),
        },
        url: message.url ?? "/",
    })
}

/** `apns-collapse-id` は64バイトまで。超える tag はハッシュにする */
export function collapseId(tag: string | undefined): string | null {
    if (!tag) return null
    return Buffer.byteLength(tag) <= 64 ? tag : createHash("sha256").update(tag).digest("hex")
}

export type ApnsOutcome =
    | { kind: "sent"; environment: ApnsEnvironment }
    /** 失効（アプリの削除・通知の取り消し）。記録から消してよい */
    | { kind: "gone" }
    | { kind: "failed"; status: number | null; reason: string | null }

/**
 * 応答の分類。消してよいのは **410と `Unregistered` だけ**。`BadDeviceToken` は sandbox と
 * production の取り違えでも出るため、ここでは消さない（反対側で再送して判断する）
 */
export function classifyApnsResponse(
    status: number | null,
    reason: string | null,
    environment: ApnsEnvironment
): ApnsOutcome {
    if (status === 200) return { kind: "sent", environment }
    if (status === 410 || reason === "Unregistered") return { kind: "gone" }
    return { kind: "failed", status, reason }
}

function isEnvironmentMismatch(outcome: ApnsOutcome): boolean {
    return outcome.kind === "failed" && outcome.reason === "BadDeviceToken"
}

function apnsOrigin(environment: ApnsEnvironment): string {
    // 接続先の差し替えはテスト用（平文HTTP/2のスタブ）。本番の設定には出てこない
    // 本番では無視する（誤って設定されても、プロバイダ認証トークンを別の宛先へ送らない）
    const override = process.env.NODE_ENV === "production" ? undefined : process.env.APNS_ORIGIN_OVERRIDE
    if (override) return override
    return environment === "production" ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com"
}

/** 応答しないAPNsに、定期判定（#495）が詰まらないよう待つ上限（Web Pushと同じ） */
const REQUEST_TIMEOUT_MS = 10_000

/** 端末がオフラインのときにAPNsが保持する時間の既定。Web PushのTTLの既定（1時間）と揃える */
const EXPIRATION_SECONDS = 60 * 60

/** 1つの環境へ、まとめて送る。例外は投げず、トークンごとの結果を返す */
async function sendToEnvironment(
    deviceTokens: readonly string[],
    environment: ApnsEnvironment,
    body: string,
    message: ApnsMessage,
    credentials: ApnsCredentials
): Promise<Map<string, ApnsOutcome>> {
    const outcomes = new Map<string, ApnsOutcome>()
    if (deviceTokens.length === 0) return outcomes

    const nowSeconds = Math.floor(Date.now() / 1000)
    // 鍵の本文が壊れていると署名で例外になる。Web Pushの送信結果まで巻き込まないよう、ここで失敗として返す
    let jwt: string
    try {
        jwt = providerToken(credentials, nowSeconds)
    } catch (error) {
        console.error("[apns] 認証トークンを作れませんでした:", error instanceof Error ? error.message : error)
        for (const token of deviceTokens) outcomes.set(token, { kind: "failed", status: null, reason: "jwt" })
        return outcomes
    }
    const collapse = collapseId(message.tag)

    let client: http2.ClientHttp2Session
    try {
        client = http2.connect(apnsOrigin(environment))
    } catch (error) {
        console.error(`[apns] ${environment} へ接続できませんでした:`, error instanceof Error ? error.message : error)
        for (const token of deviceTokens) outcomes.set(token, { kind: "failed", status: null, reason: "connect" })
        return outcomes
    }
    // 接続の失敗は各リクエストの error で拾う。ここで握らないとプロセスが落ちる
    client.on("error", () => {})

    try {
        await Promise.all(
            deviceTokens.map(
                (deviceToken) =>
                    new Promise<void>((resolve) => {
                        const request = client.request({
                            ":method": "POST",
                            ":path": `/3/device/${deviceToken}`,
                            authorization: `bearer ${jwt}`,
                            "apns-topic": APNS_TOPIC,
                            "apns-push-type": "alert",
                            "apns-priority": "10",
                            "apns-expiration": String(nowSeconds + (message.ttlSeconds ?? EXPIRATION_SECONDS)),
                            ...(collapse ? { "apns-collapse-id": collapse } : {}),
                        })
                        let status: number | null = null
                        let responseBody = ""
                        request.setTimeout(REQUEST_TIMEOUT_MS, () => request.close(http2.constants.NGHTTP2_CANCEL))
                        request.on("response", (headers) => {
                            status = Number(headers[":status"]) || null
                        })
                        request.setEncoding("utf8")
                        request.on("data", (chunk: string) => {
                            responseBody += chunk
                        })
                        request.on("error", () => {
                            if (!outcomes.has(deviceToken)) {
                                outcomes.set(deviceToken, { kind: "failed", status, reason: "request" })
                            }
                            resolve()
                        })
                        request.on("close", () => {
                            if (!outcomes.has(deviceToken)) {
                                let reason: string | null = null
                                try {
                                    reason = (JSON.parse(responseBody) as { reason?: string }).reason ?? null
                                } catch {
                                    reason = null
                                }
                                outcomes.set(deviceToken, classifyApnsResponse(status, reason, environment))
                            }
                            resolve()
                        })
                        request.end(body)
                    })
            )
        )
    } finally {
        client.close()
    }
    return outcomes
}

export interface ApnsTarget {
    deviceToken: string
    /** 登録時にアプリが申告した環境（開発ビルド=sandbox・TestFlight=production） */
    environment: ApnsEnvironment
}

/**
 * 端末へ送る。トークンごとの結果を返す（`sent` なら実際に届いた環境を持つ）。
 *
 * 開発ビルドとTestFlightでは環境が違い、1つに固定すると片方へ届かない（共有知識
 * `ios-app-distribution.md`）。登録時の環境で送り、`BadDeviceToken` のときだけ反対側で送り直す。
 * 反対側でも届かなければ失敗のまま残す（消すのは410・`Unregistered`だけ）
 */
export async function sendApns(
    targets: readonly ApnsTarget[],
    message: ApnsMessage,
    credentials: ApnsCredentials | null = apnsCredentials()
): Promise<Map<string, ApnsOutcome>> {
    const outcomes = new Map<string, ApnsOutcome>()
    if (!credentials || targets.length === 0) return outcomes

    const body = buildApnsBody(message)
    const send = async (environment: ApnsEnvironment, tokens: string[]) =>
        sendToEnvironment(tokens, environment, body, message, credentials)

    const byEnvironment = (environment: ApnsEnvironment) =>
        targets.filter((target) => target.environment === environment).map((target) => target.deviceToken)

    const first = await Promise.all([send("production", byEnvironment("production")), send("sandbox", byEnvironment("sandbox"))])
    for (const result of first) for (const [token, outcome] of result) outcomes.set(token, outcome)

    const retry: Record<ApnsEnvironment, string[]> = { production: [], sandbox: [] }
    for (const target of targets) {
        const outcome = outcomes.get(target.deviceToken)
        if (outcome && isEnvironmentMismatch(outcome)) retry[otherEnvironment(target.environment)].push(target.deviceToken)
    }
    const second = await Promise.all([send("production", retry.production), send("sandbox", retry.sandbox)])
    for (const result of second) {
        for (const [token, outcome] of result) {
            // 反対側でも BadDeviceToken なら、最初の結果（登録時の環境での失敗）のまま残す
            if (!isEnvironmentMismatch(outcome)) outcomes.set(token, outcome)
        }
    }
    return outcomes
}
