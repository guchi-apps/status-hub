import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { isGoogleLogin, oauthAuthTime, verifiedGoogleEmail, type AuthUser } from "@/lib/sso/identity"
import { checkStatusHubLogin, IDENTITY_MAX_STALE_MS, IDENTITY_TTL_MS, type LoginClient, type LoginDeps, type StatusHubClaims } from "@/lib/status-hub-login"

const EMAIL = "member@example.com"
const user: AuthUser = {
    id: "user-1",
    email: EMAIL,
    identities: [{ provider: "google", identity_data: { sub: "g-1", email: EMAIL, email_verified: true } }],
}

const userinfo = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch
const info = { sub: "g-1", email: EMAIL, email_verified: true }

describe("Googleログインの確認", () => {
    it("Googleのトークンが本人のものなら認める", async () => {
        assert.equal(await isGoogleLogin(user, "token", userinfo(200, info)), true)
    })

    it("Google以外のログインは認めない（Googleがトークンを拒否する・トークンが無い）", async () => {
        assert.equal(await isGoogleLogin(user, "github-token", userinfo(401, {})), false)
        assert.equal(await isGoogleLogin(user, null, userinfo(200, info)), false)
    })

    it("別のGoogleアカウント・未確認のメールは認めない", async () => {
        assert.equal(await isGoogleLogin(user, "token", userinfo(200, { ...info, sub: "g-2" })), false)
        assert.equal(await isGoogleLogin(user, "token", userinfo(200, { ...info, email_verified: false })), false)
        assert.equal(await isGoogleLogin(user, "token", userinfo(200, { ...info, email: "other@example.com" })), false)
    })

    it("Googleに届かないときは例外にする", async () => {
        await assert.rejects(isGoogleLogin(user, "token", userinfo(503, {})))
    })

    it("user_metadata は根拠にしない", () => {
        assert.equal(verifiedGoogleEmail({ id: "user-1", email: EMAIL, identities: [] }), null)
    })

    it("OAuthでないセッションには認証時刻が無い", () => {
        assert.equal(oauthAuthTime({ amr: [{ method: "otp", timestamp: 10 }] }), null)
        assert.equal(oauthAuthTime({ amr: [{ method: "oauth", timestamp: 10 }] }), 10)
    })
})

const claims: StatusHubClaims = {
    sub: "user-1",
    email: EMAIL,
    session_id: "session-1",
    amr: [{ method: "oauth", timestamp: 1000 }],
}

function setup(options: { claims?: StatusHubClaims; invalidBefore?: number; allowed?: boolean } = {}) {
    const state = { user, error: null as { status?: number; name?: string } | null, now: 0, calls: 0 }
    const client: LoginClient = {
        auth: {
            getClaims: async () => ({ data: { claims: options.claims ?? claims } }),
            getUser: async () => {
                state.calls += 1
                return { data: { user: state.error ? null : state.user }, error: state.error }
            },
        },
    }
    const deps: LoginDeps = {
        accessOf: () => ({
            allowed: options.allowed ?? true,
            isAdmin: false,
            permissions: ["member"],
            invalidBefore: options.invalidBefore ?? null,
        }),
        cache: new Map(),
        now: () => state.now,
    }
    return { state, check: () => checkStatusHubLogin(client, deps) }
}

describe("StatusHub自身のログイン", () => {
    it("OAuthで認証し、本人情報と許可がそろえば通し、確認は短時間使い回す", async () => {
        const env = setup()
        assert.equal((await env.check())?.email, EMAIL)
        assert.ok(await env.check())
        assert.equal(env.state.calls, 1)
    })

    it("OTPのセッション・許可なし・本人情報なしは通さない", async () => {
        assert.equal(await setup({ claims: { ...claims, amr: [{ method: "otp", timestamp: 1000 }] } }).check(), null)
        assert.equal(await setup({ allowed: false }).check(), null)
        const env = setup()
        env.state.user = { ...user, identities: [] }
        assert.equal(await env.check(), null)
    })

    it("全アプリからログアウトした時刻以前に認証したセッションは通さない", async () => {
        assert.equal(await setup({ invalidBefore: 1000 }).check(), null)
        assert.ok(await setup({ invalidBefore: 999 }).check())
    })

    it("認証サーバーの停止中は、確認済みのセッションを1時間まで通す", async () => {
        const env = setup()
        assert.ok(await env.check())
        env.state.error = { status: 503 }
        env.state.now = IDENTITY_TTL_MS + 1
        assert.ok(await env.check())
        env.state.now = IDENTITY_MAX_STALE_MS
        assert.equal(await env.check(), null)
    })

    it("停止中で一度も確認できていないセッションと、失効したセッションは通さない", async () => {
        const down = setup()
        down.state.error = { name: "AuthRetryableFetchError" }
        assert.equal(await down.check(), null)

        const revoked = setup()
        assert.ok(await revoked.check())
        revoked.state.error = { status: 403 }
        revoked.state.now = IDENTITY_TTL_MS + 1
        assert.equal(await revoked.check(), null)
    })
})
