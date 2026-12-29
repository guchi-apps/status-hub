import { getStatusHubAccess, type StatusHubAccess } from "@/lib/access/status-hub"
import { oauthAuthTime, verifiedGoogleEmail, type AuthUser } from "@/lib/sso/identity"

/**
 * StatusHub自身のログインの判定（#916）。`/auth/callback`・`/auth/native/consume`・
 * `getSession()` の3経路が同じものを使う。
 *
 * - OAuthのセッションだけを通す（共通ログインの引換で作ったOTPのセッションは通さない）
 * - 新しいログインをGoogleに限る確認は `/auth/callback` で行う。ここではセッションを作ったプロバイダーまでは
 *   確かめない（claimsから分からないため。許可されるのは許可リストの本人だけなので、現状の仕様とする。#916）
 * - 本人確認は認証サーバーの本人情報（Google・確認済み・メール一致）。`user_metadata` は見ない
 * - 全アプリからログアウトした時刻以前に**認証した**セッションは通さない（更新で進む `iat` は使わない）
 *
 * 本人情報の確認はセッションごとに短時間使い回す。認証サーバーに届かないときは、直前に確認できた
 * セッションをアクセストークンの寿命（1時間）まで通し、確認できたことが無ければ拒否する。
 */

export const IDENTITY_TTL_MS = 5 * 60_000
export const IDENTITY_MAX_STALE_MS = 60 * 60_000
const CACHE_LIMIT = 200

export type StatusHubClaims = {
    sub?: string
    email?: string
    session_id?: string
    amr?: unknown
    user_metadata?: Record<string, unknown>
}

export type LoginClient = {
    auth: {
        getClaims(): Promise<{ data: { claims: StatusHubClaims } | null }>
        getUser(): Promise<{ data: { user: AuthUser | null }; error: { status?: number; name?: string } | null }>
    }
}

export type IdentityCache = Map<string, number>

export type LoginDeps = {
    accessOf: (email: string) => StatusHubAccess
    cache: IdentityCache
    now: () => number
}

// Next.js はルートごとにモジュールを別々に読み込むことがあるため、globalThis へ1つだけ置く
const globalForIdentity = globalThis as unknown as { __statusHubIdentity?: IdentityCache }

function defaultDeps(): LoginDeps {
    globalForIdentity.__statusHubIdentity ??= new Map()
    return { accessOf: getStatusHubAccess, cache: globalForIdentity.__statusHubIdentity, now: Date.now }
}

function isTransient(error: { status?: number; name?: string }): boolean {
    return error.name === "AuthRetryableFetchError" || error.status === 429 || (error.status ?? 0) >= 500
}

async function hasVerifiedIdentity(client: LoginClient, userId: string, email: string, key: string, deps: LoginDeps) {
    const checkedAt = deps.cache.get(key)
    const age = checkedAt === undefined ? Infinity : deps.now() - checkedAt
    if (age < IDENTITY_TTL_MS) return true

    let result: Awaited<ReturnType<LoginClient["auth"]["getUser"]>>
    try {
        result = await client.auth.getUser()
    } catch {
        return age < IDENTITY_MAX_STALE_MS
    }
    const { data, error } = result
    if (error && isTransient(error)) return age < IDENTITY_MAX_STALE_MS
    if (error || data.user?.id !== userId || verifiedGoogleEmail(data.user) !== email) {
        deps.cache.delete(key)
        return false
    }

    deps.cache.delete(key)
    deps.cache.set(key, deps.now())
    if (deps.cache.size > CACHE_LIMIT) deps.cache.delete(deps.cache.keys().next().value!)
    return true
}

export async function checkStatusHubLogin(
    client: LoginClient,
    deps: LoginDeps = defaultDeps()
): Promise<{ claims: StatusHubClaims; email: string; access: StatusHubAccess } | null> {
    const { data } = await client.auth.getClaims()
    const claims = data?.claims
    if (!claims?.sub || !claims.email || !claims.session_id) return null
    const authTime = oauthAuthTime(claims)
    if (authTime === null) return null

    const email = claims.email.toLowerCase()
    const access = deps.accessOf(email)
    if (!access.allowed) return null
    if (access.invalidBefore != null && authTime <= access.invalidBefore) return null

    const verified = await hasVerifiedIdentity(client, claims.sub, email, `${claims.session_id}:${email}`, deps)
    return verified ? { claims, email: claims.email, access } : null
}
