import type { Db } from "@/lib/access/db"
import { decideAccess, getApp, getLogoutCutoff, listRedirectUris } from "@/lib/access/policy"
import { isValidChallenge, isValidVerifier, s256Challenge, safeEqual } from "@/lib/native-auth/tokens"
import { verifiedGoogleEmail, type AuthUser } from "@/lib/sso/identity"
import { consumeCode, createCode, type SsoLogin } from "@/lib/sso/store"

/**
 * 共通ログインの判定（#916。docs/sso-gateway.md）。DB・認証サーバー・時刻を引数で受ける。
 * 認証サーバーに届かないときは `directory` が例外を投げ、そのまま呼び出し側へ伝える（コードは出さない）。
 */

export type Directory = {
    /** 存在しなければ null。問い合わせに失敗したら例外 */
    getUser(userId: string): Promise<AuthUser | null>
    /** 1回限りの引換値を作る。失敗は例外 */
    createExchangeToken(email: string): Promise<{ tokenHash: string; userId: string }>
}

export type SsoDeps = { db: Db; directory: Directory; now: () => number }

export type AuthorizeRequest = {
    appId: string
    redirectUri: string
    state: string
    codeChallenge: string
    /** これより古い共通ログイン（秒）は認めない。指定が無ければ null */
    maxAge: number | null
}

function isRegistered(db: Db, appId: string, redirectUri: string): boolean {
    return getApp(db, appId) !== null && listRedirectUris(db, appId).includes(redirectUri)
}

/** `/sso/authorize` のクエリを確かめる。null のときは**どこへもリダイレクトしない** */
export function parseAuthorizeRequest(db: Db, params: URLSearchParams): AuthorizeRequest | null {
    const appId = params.get("app") ?? ""
    const redirectUri = params.get("redirect_uri") ?? ""
    const state = params.get("state") ?? ""
    const codeChallenge = params.get("code_challenge") ?? ""
    const maxAge = params.get("max_age")

    if (params.get("code_challenge_method") !== "S256" || !isValidChallenge(codeChallenge)) return null
    if (state === "" || state.length > 512) return null
    if (maxAge !== null && !/^\d{1,9}$/.test(maxAge)) return null
    if (!isRegistered(db, appId, redirectUri)) return null
    return { appId, redirectUri, state, codeChallenge, maxAge: maxAge === null ? null : Number(maxAge) }
}

function isLoggedOut(db: Db, login: SsoLogin): boolean {
    const cutoff = getLogoutCutoff(db, login.email)
    return cutoff !== null && Math.floor(login.authTime / 1000) <= cutoff
}

/** 認証サーバーの本人情報が、共通ログインで確かめた人のままか */
async function isSamePerson(directory: Directory, login: SsoLogin): Promise<boolean> {
    const user = await directory.getUser(login.userId)
    return user?.id === login.userId && verifiedGoogleEmail(user) === login.email
}

export type IssueResult =
    | { ok: true; redirectTo: string }
    | { ok: false; reason: "login_required" | "identity" | "not_allowed" | "invalid_request" }

export async function issueCode(deps: SsoDeps, request: AuthorizeRequest, login: SsoLogin): Promise<IssueResult> {
    const { db, directory, now } = deps
    if (isLoggedOut(db, login)) return { ok: false, reason: "login_required" }
    if (request.maxAge !== null && now() - login.authTime > request.maxAge * 1000) {
        return { ok: false, reason: "login_required" }
    }
    if (!(await isSamePerson(directory, login))) return { ok: false, reason: "identity" }

    // 認証サーバーを待つ間に変わりうるので、許可と戻り先は発行の直前に確かめる
    if (!isRegistered(db, request.appId, request.redirectUri)) return { ok: false, reason: "invalid_request" }
    if (isLoggedOut(db, login)) return { ok: false, reason: "login_required" }
    if (!decideAccess(db, request.appId, login.email).allowed) return { ok: false, reason: "not_allowed" }

    const code = createCode(
        db,
        { ...login, appId: request.appId, redirectUri: request.redirectUri, codeChallenge: request.codeChallenge },
        now()
    )
    const url = new URL(request.redirectUri)
    url.searchParams.set("code", code)
    url.searchParams.set("state", request.state)
    return { ok: true, redirectTo: url.toString() }
}

export type ExchangeInput = { code: unknown; redirectUri: unknown; codeVerifier: unknown }

export type Exchanged = {
    tokenHash: string
    userId: string
    email: string
    permissions: string[]
    /** 共通ログインでGoogle認証した時刻（秒） */
    authTime: number
}

/** コードをSupabaseの引換値に換える。拒否の理由は区別せず null */
export async function exchangeCode(deps: SsoDeps, appId: string, input: ExchangeInput): Promise<Exchanged | null> {
    const { db, directory, now } = deps
    if (typeof input.code !== "string" || input.code === "") return null

    const code = consumeCode(db, input.code, now())
    if (!code) return null
    if (code.appId !== appId || code.redirectUri !== input.redirectUri) return null
    if (!isValidVerifier(input.codeVerifier) || !safeEqual(s256Challenge(input.codeVerifier), code.codeChallenge)) return null
    if (!isRegistered(db, appId, code.redirectUri)) return null

    if (!(await isSamePerson(directory, code))) return null
    const decision = decideAccess(db, appId, code.email)
    if (!decision.allowed || isLoggedOut(db, code)) return null

    const token = await directory.createExchangeToken(code.email)
    if (token.userId !== code.userId) return null

    // 引換値の作成を待つ間に許可やログアウトが変わりうるので、返す直前に確かめ直す
    if (!isRegistered(db, appId, code.redirectUri)) return null
    const latest = decideAccess(db, appId, code.email)
    if (!latest.allowed || isLoggedOut(db, code)) return null

    return {
        tokenHash: token.tokenHash,
        userId: code.userId,
        email: code.email,
        permissions: latest.permissions,
        authTime: Math.floor(code.authTime / 1000),
    }
}
