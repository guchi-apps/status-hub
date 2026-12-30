import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { allowsHostId, authenticateHostStats, hostTokenEnvName } from "@/lib/host-stats/auth"

const env = {
    HOST_STATS_TOKEN: "shared-value",
    HOST_STATS_TOKEN_ALPHA: "alpha-value",
    HOST_STATS_TOKEN_BETA_1: "beta-value",
    HOST_STATS_TOKEN_EMPTY: "",
}

const authenticate = (token: string, source: Record<string, string> = env) =>
    authenticateHostStats(`Bearer ${token}`, source)

describe("authenticateHostStats", () => {
    it("ホストごとの値は、そのホストの申告だけを通す", () => {
        const credential = authenticate("alpha-value")
        assert.ok(credential)
        assert.equal(credential.kind, "host")
        assert.equal(allowsHostId(credential, "alpha"), true)
        assert.equal(allowsHostId(credential, "beta-1"), false)
        assert.equal(allowsHostId(credential, "unknown"), false)
    })

    it("ハイフンを含むホストIDは `_` の環境変数に対応する", () => {
        assert.equal(hostTokenEnvName("beta-1"), "HOST_STATS_TOKEN_BETA_1")
        const credential = authenticate("beta-value")
        assert.ok(credential)
        assert.equal(allowsHostId(credential, "beta-1"), true)
    })

    it("併用中は共通の値も通す", () => {
        const credential = authenticate("shared-value")
        assert.deepEqual(credential, { kind: "shared" })
    })

    it("共通の値を空にすると受け付けない", () => {
        const source = { ...env, HOST_STATS_TOKEN: "" }
        assert.equal(authenticate("shared-value", source), null)
        assert.equal(authenticate("alpha-value", source)?.kind, "host")
    })

    it("一致しない値・空の値・Bearer以外は拒否する", () => {
        assert.equal(authenticate("other"), null)
        assert.equal(authenticate(""), null)
        assert.equal(authenticateHostStats(null, env), null)
        assert.equal(authenticateHostStats("alpha-value", env), null)
        assert.equal(authenticate("anything", {}), null)
    })
})
