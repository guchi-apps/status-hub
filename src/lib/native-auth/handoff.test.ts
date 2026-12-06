import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
    consumeHandoff,
    createHandoffStore,
    HANDOFF_TTL_MS,
    issueHandoff,
    sharedHandoffStore,
} from "@/lib/native-auth/handoff"
import { nativeLoginCodeUrl, nativeLoginErrorUrl } from "@/lib/native-auth/native-app"
import { isValidChallenge, isValidVerifier, randomToken, s256Challenge } from "@/lib/native-auth/tokens"

const SESSION = { accessToken: "access", refreshToken: "refresh" }
const NOW = 1_800_000_000_000

function pkce() {
    const verifier = randomToken() + randomToken()
    return { verifier, challenge: s256Challenge(verifier) }
}

describe("ログインの引き継ぎ（#760）", () => {
    it("正しいverifierなら一度だけ消費でき、セッションが返る", () => {
        const store = createHandoffStore()
        const { verifier, challenge } = pkce()
        const code = issueHandoff({ store, challenge, session: SESSION, now: NOW })

        assert.deepEqual(consumeHandoff({ store, code, verifier, now: NOW + 1000 }), SESSION)
        assert.equal(consumeHandoff({ store, code, verifier, now: NOW + 1000 }), null)
    })

    it("verifierが違えば消費できず、そのコードは燃える", () => {
        const store = createHandoffStore()
        const { verifier, challenge } = pkce()
        const code = issueHandoff({ store, challenge, session: SESSION, now: NOW })

        assert.equal(consumeHandoff({ store, code, verifier: pkce().verifier, now: NOW }), null)
        assert.equal(consumeHandoff({ store, code, verifier, now: NOW }), null)
    })

    it("期限を過ぎたコードは消費できない", () => {
        const store = createHandoffStore()
        const { verifier, challenge } = pkce()
        const code = issueHandoff({ store, challenge, session: SESSION, now: NOW })

        assert.equal(consumeHandoff({ store, code, verifier, now: NOW + HANDOFF_TTL_MS }), null)
    })

    it("知らないコードは消費できない", () => {
        const store = createHandoffStore()
        assert.equal(consumeHandoff({ store, code: "unknown", verifier: pkce().verifier, now: NOW }), null)
    })

    it("コードそのものは保持せず、期限切れの記録は次の発行で消える", () => {
        const store = createHandoffStore()
        const code = issueHandoff({ store, challenge: pkce().challenge, session: SESSION, now: NOW })
        assert.equal(store.has(code), false)
        assert.equal(store.size, 1)

        issueHandoff({ store, challenge: pkce().challenge, session: SESSION, now: NOW + HANDOFF_TTL_MS })
        assert.equal(store.size, 1)
    })

    it("共有の保管場所はglobalThisの1つだけ", () => {
        assert.equal(sharedHandoffStore(), sharedHandoffStore())
    })
})

describe("PKCEの値の形", () => {
    it("S256のchallengeとRFC 7636のverifierを受け付ける", () => {
        const { verifier, challenge } = pkce()
        assert.equal(isValidVerifier(verifier), true)
        assert.equal(isValidChallenge(challenge), true)
    })

    it("短すぎる・記号を含む値は受け付けない", () => {
        assert.equal(isValidVerifier("short"), false)
        assert.equal(isValidChallenge("a".repeat(42)), false)
        assert.equal(isValidChallenge(`${"a".repeat(42)}/`), false)
        assert.equal(isValidChallenge(null), false)
    })
})

describe("アプリへ戻すURL", () => {
    it("コードはエンコードして戻り先スキームへ載せる", () => {
        assert.equal(nativeLoginCodeUrl("a+b"), "statushub://auth-callback?code=a%2Bb")
        assert.equal(nativeLoginErrorUrl("not_allowed"), "statushub://auth-callback?error=not_allowed")
    })
})
