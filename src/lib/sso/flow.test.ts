import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { openAccessDb, type Db } from "@/lib/access/db"
import {
    AccessError,
    getLogoutCutoff,
    issueAppToken,
    logoutEverywhere,
    setRedirectUris,
    upsertApp,
    upsertUser,
} from "@/lib/access/policy"
import { s256Challenge } from "@/lib/native-auth/tokens"
import { exchangeCode, issueCode, parseAuthorizeRequest, type AuthorizeRequest, type Directory } from "@/lib/sso/flow"
import type { AuthUser } from "@/lib/sso/identity"
import { CODE_TTL_MS, createSsoSession, findSsoSession, SESSION_TTL_MS, type SsoLogin } from "@/lib/sso/store"

const NOW = Date.parse("2026-10-01T00:00:00.000Z")
const OWNER = "owner@example.com"
const MEMBER = "member@example.com"
const REDIRECT = "https://app-a.example.com/sso/return"
const VERIFIER = "v".repeat(43)

function google(email: string, overrides: Record<string, unknown> = {}) {
    return { provider: "google", identity_data: { sub: "g-1", email, email_verified: true, ...overrides } }
}

function member(overrides: Partial<AuthUser> = {}): AuthUser {
    return { id: "user-1", email: MEMBER, identities: [google(MEMBER)], ...overrides }
}

function setup(user: AuthUser | null = member()) {
    const db: Db = openAccessDb(":memory:", { environment: "development", seedAdminEmails: [OWNER], now: new Date(NOW) })
    upsertUser(db, "recover", { email: MEMBER, grants: {} }, new Date(NOW))
    db.prepare("UPDATE users SET is_owner = 1 WHERE email = ?").run(OWNER)
    for (const id of ["app-a", "app-b"]) {
        upsertApp(db, OWNER, { id, name: id, permissions: ["viewer"] }, new Date(NOW))
        issueAppToken(db, OWNER, id, new Date(NOW))
    }
    setRedirectUris(db, OWNER, "app-a", [REDIRECT], new Date(NOW))
    upsertUser(db, OWNER, { email: MEMBER, grants: { "app-a": ["viewer"] } }, new Date(NOW))

    const state = { user, down: false, tokenUserId: "user-1", now: NOW, onCreateToken: null as null | (() => void) }
    const directory: Directory = {
        async getUser() {
            if (state.down) throw new Error("unavailable")
            return state.user
        },
        async createExchangeToken() {
            state.onCreateToken?.()
            return { tokenHash: "hash-1", userId: state.tokenUserId }
        },
    }
    return { db, state, deps: { db, directory, now: () => state.now } }
}

const login: SsoLogin = { userId: "user-1", email: MEMBER, authTime: NOW }

function params(overrides: Record<string, string> = {}) {
    return new URLSearchParams({
        app: "app-a",
        redirect_uri: REDIRECT,
        state: "state-1",
        code_challenge: s256Challenge(VERIFIER),
        code_challenge_method: "S256",
        ...overrides,
    })
}

const request: AuthorizeRequest = {
    appId: "app-a",
    redirectUri: REDIRECT,
    state: "state-1",
    codeChallenge: s256Challenge(VERIFIER),
    maxAge: null,
}

async function issue(env: ReturnType<typeof setup>) {
    const result = await issueCode(env.deps, request, login)
    assert.ok(result.ok)
    return new URL(result.redirectTo).searchParams.get("code")!
}

const input = (code: string) => ({ code, redirectUri: REDIRECT, codeVerifier: VERIFIER })

describe("戻り先", () => {
    it("登録済みの完全一致だけを受ける", () => {
        const { db } = setup()
        assert.ok(parseAuthorizeRequest(db, params()))
        for (const redirect_uri of [`${REDIRECT}/x`, `${REDIRECT}?a=1`, "https://evil.example.com/sso/return", ""]) {
            assert.equal(parseAuthorizeRequest(db, params({ redirect_uri })), null, redirect_uri)
        }
        assert.equal(parseAuthorizeRequest(db, params({ app: "app-b" })), null)
        assert.equal(parseAuthorizeRequest(db, params({ app: "none" })), null)
    })

    it("state・PKCE・max_age の形が違えば受けない", () => {
        const { db } = setup()
        assert.equal(parseAuthorizeRequest(db, params({ state: "" })), null)
        assert.equal(parseAuthorizeRequest(db, params({ code_challenge_method: "plain" })), null)
        assert.equal(parseAuthorizeRequest(db, params({ code_challenge: "short" })), null)
        assert.equal(parseAuthorizeRequest(db, params({ max_age: "-1" })), null)
    })

    it("変更できるのはオーナーだけで、危ない形は登録できない", () => {
        const { db } = setup()
        assert.throws(
            () => setRedirectUris(db, MEMBER, "app-a", ["https://evil.example.com/x"], new Date(NOW)),
            (error) => error instanceof AccessError && error.code === "forbidden"
        )
        for (const uri of ["http://app.example.com/x", "https://*.example.com/x", "https://a.example.com/x#y", "https://A.example.com/x"]) {
            assert.throws(() => setRedirectUris(db, OWNER, "app-a", [uri], new Date(NOW)), AccessError, uri)
        }
        setRedirectUris(db, OWNER, "app-a", ["http://localhost:3000/sso/return"], new Date(NOW))
    })

    it("本番のDBには http の戻り先を登録できない", () => {
        const db = openAccessDb(":memory:", { environment: "production", seedAdminEmails: [OWNER], now: new Date(NOW) })
        db.prepare("UPDATE users SET is_owner = 1").run()
        upsertApp(db, OWNER, { id: "app-a", name: "app-a", permissions: ["viewer"] }, new Date(NOW))
        assert.throws(() => setRedirectUris(db, OWNER, "app-a", ["http://localhost:3000/x"], new Date(NOW)), AccessError)
    })
})

describe("コードの発行条件", () => {
    it("すべて満たせば、state を付けて戻し先へコードを渡す", async () => {
        const env = setup()
        const result = await issueCode(env.deps, request, login)
        assert.ok(result.ok)
        const url = new URL(result.redirectTo)
        assert.equal(url.origin + url.pathname, REDIRECT)
        assert.equal(url.searchParams.get("state"), "state-1")
    })

    const identityFailures: Array<[string, AuthUser | null]> = [
        ["ユーザーがいない", null],
        ["user.id が違う", member({ id: "user-2" })],
        ["Googleの本人情報が無い", member({ identities: [{ provider: "github", identity_data: { email: MEMBER, email_verified: true } }] })],
        ["メールが未確認", member({ identities: [google(MEMBER, { email_verified: false })] })],
        ["本人情報のメールが違う", member({ identities: [google("other@example.com")] })],
        ["ユーザーのメールが違う", member({ email: "other@example.com", identities: [google("other@example.com")] })],
    ]
    for (const [name, user] of identityFailures) {
        it(`${name}ときは発行しない`, async () => {
            const env = setup(user)
            assert.deepEqual(await issueCode(env.deps, request, login), { ok: false, reason: "identity" })
        })
    }

    it("許可が無い・取り消し済みなら発行しない", async () => {
        const env = setup()
        assert.deepEqual(await issueCode(env.deps, { ...request, appId: "app-b" }, login), { ok: false, reason: "invalid_request" })
        upsertUser(env.db, OWNER, { email: MEMBER, grants: {} }, new Date(NOW))
        assert.deepEqual(await issueCode(env.deps, request, login), { ok: false, reason: "not_allowed" })
        upsertUser(env.db, OWNER, { email: MEMBER, status: "revoked", grants: { "app-a": ["viewer"] } }, new Date(NOW))
        assert.deepEqual(await issueCode(env.deps, request, login), { ok: false, reason: "not_allowed" })
    })

    it("max_age より古い共通ログインは、Googleからやり直させる", async () => {
        const env = setup()
        env.state.now = NOW + 61_000
        assert.deepEqual(await issueCode(env.deps, { ...request, maxAge: 60 }, login), { ok: false, reason: "login_required" })
        assert.ok((await issueCode(env.deps, { ...request, maxAge: 120 }, login)).ok)
    })

    it("認証サーバーに届かないときは例外にして、コードを作らない", async () => {
        const env = setup()
        env.state.down = true
        await assert.rejects(issueCode(env.deps, request, login))
        assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM sso_codes").get()?.n, 0)
    })
})

describe("コードの交換", () => {
    it("引換値と user.id・認証時刻を返す", async () => {
        const env = setup()
        const result = await exchangeCode(env.deps, "app-a", input(await issue(env)))
        assert.deepEqual(result, {
            tokenHash: "hash-1",
            userId: "user-1",
            email: MEMBER,
            permissions: ["viewer"],
            authTime: NOW / 1000,
        })
    })

    it("再利用を拒否する", async () => {
        const env = setup()
        const code = await issue(env)
        assert.ok(await exchangeCode(env.deps, "app-a", input(code)))
        assert.equal(await exchangeCode(env.deps, "app-a", input(code)), null)
    })

    it("期限切れを拒否する", async () => {
        const env = setup()
        const code = await issue(env)
        env.state.now = NOW + CODE_TTL_MS
        assert.equal(await exchangeCode(env.deps, "app-a", input(code)), null)
    })

    it("別のアプリ・戻り先違い・code_verifier 違いを拒否し、コードは使い切る", async () => {
        for (const [appId, override] of [
            ["app-b", {}],
            ["app-a", { redirectUri: `${REDIRECT}/x` }],
            ["app-a", { codeVerifier: "w".repeat(43) }],
            ["app-a", { codeVerifier: undefined }],
        ] as const) {
            const env = setup()
            const code = await issue(env)
            assert.equal(await exchangeCode(env.deps, appId, { ...input(code), ...override }), null)
            assert.equal(await exchangeCode(env.deps, "app-a", input(code)), null)
        }
    })

    it("発行のあとの取り消しと、引換値の user.id の食い違いを拒否する", async () => {
        const revoked = setup()
        const first = await issue(revoked)
        upsertUser(revoked.db, OWNER, { email: MEMBER, status: "revoked" }, new Date(NOW))
        assert.equal(await exchangeCode(revoked.deps, "app-a", input(first)), null)

        const mismatch = setup()
        const second = await issue(mismatch)
        mismatch.state.tokenUserId = "user-2"
        assert.equal(await exchangeCode(mismatch.deps, "app-a", input(second)), null)
    })

    it("認証サーバーに届かないときは例外にする", async () => {
        const env = setup()
        const code = await issue(env)
        env.state.down = true
        await assert.rejects(exchangeCode(env.deps, "app-a", input(code)))
    })
})

describe("全アプリからのログアウト", () => {
    it("共通ログインと未使用のコードを消し、それ以前の認証を認めない", async () => {
        const env = setup()
        const session = createSsoSession(env.db, login, NOW)
        const code = await issue(env)
        logoutEverywhere(env.db, MEMBER, new Date(NOW + 1000))

        assert.equal(findSsoSession(env.db, session, NOW + 2000), null)
        assert.equal(await exchangeCode(env.deps, "app-a", input(code)), null)
        assert.equal(getLogoutCutoff(env.db, MEMBER), NOW / 1000 + 1)
        assert.deepEqual(await issueCode(env.deps, request, login), { ok: false, reason: "login_required" })
        assert.ok((await issueCode(env.deps, request, { ...login, authTime: NOW + 5000 })).ok)
    })

    it("共通ログインは30日で切れる", () => {
        const env = setup()
        const session = createSsoSession(env.db, login, NOW)
        assert.ok(findSsoSession(env.db, session, NOW + SESSION_TTL_MS - 1))
        assert.equal(findSsoSession(env.db, session, NOW + SESSION_TTL_MS), null)
    })
})

describe("引換値の作成中の取り消し", () => {
    it("作成を待つ間に許可を外されたら引換値を返さない", async () => {
        const env = setup()
        const code = await issue(env)
        env.state.onCreateToken = () => {
            upsertUser(env.db, OWNER, { email: MEMBER, grants: {} }, new Date(NOW))
        }
        assert.equal(await exchangeCode(env.deps, "app-a", input(code)), null)
    })
})
