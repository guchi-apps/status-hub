import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { openAccessDb, type Db } from "@/lib/access/db"
import {
    decideAccess,
    findAppByToken,
    getApp,
    issueAppToken,
    listAudit,
    listRedirectUris,
    revokeAppToken,
    upsertApp,
    upsertUser,
} from "@/lib/access/policy"
import { isRegistrationCredential, registerApp, RegistrationError } from "@/lib/access/registration"

const NOW = new Date("2026-10-01T00:00:00.000Z")
const ADMIN = "admin@example.com"
const INPUT = {
    id: "sample-app",
    name: "サンプル",
    permissions: ["use"],
    redirectUris: ["https://sample.gucchii.com/auth/sso"],
}

function freshDb(environment: "production" | "development" = "production"): Db {
    return openAccessDb(":memory:", { environment, seedAdminEmails: [ADMIN], now: NOW })
}

function setup(db: Db = freshDb()) {
    const written = new Map<string, string>()
    let fail = false
    const register = (input: unknown) =>
        registerApp(
            {
                db,
                now: () => NOW,
                writeToken: async (name, value) => {
                    if (fail) return { ok: false, name, reason: "HTTP 500" }
                    written.set(name, value)
                    return { ok: true, name }
                },
            },
            input
        )
    return { db, written, register, setFail: (value: boolean) => (fail = value) }
}

const rejects = (promise: Promise<unknown>, code: RegistrationError["code"]) =>
    assert.rejects(promise, (error) => error instanceof RegistrationError && error.code === code)

describe("アプリの登録API（#917）", () => {
    it("定義・戻り先・トークンを用意し、平文は返さない", async () => {
        const { db, written, register } = setup()
        const result = await register(INPUT)
        const token = written.get("SAMPLE_APP_ACCESS_APP_TOKEN")!

        assert.equal(findAppByToken(db, token)?.id, "sample-app")
        assert.deepEqual(listRedirectUris(db, "sample-app"), INPUT.redirectUris)
        assert.equal(result.alreadyRegistered, false)
        assert.ok(!JSON.stringify(result).includes(token))
        assert.ok(!JSON.stringify(listAudit(db)).includes(token))
        assert.ok(listAudit(db).some((entry) => entry.action === "app.register"))
    })

    it("使えるのはオーナーだけで、ほかの利用者は付与するまで拒否される", async () => {
        const { db, register } = setup()
        // 最初のオーナーは復旧CLIで作るため、ここではDBへ直接立てる
        db.prepare("UPDATE users SET is_owner = 1 WHERE email = ?").run(ADMIN)
        upsertUser(db, ADMIN, { email: "member@example.com" }, NOW)
        await register(INPUT)

        assert.equal(decideAccess(db, "sample-app", ADMIN).allowed, true)
        assert.equal(decideAccess(db, "sample-app", "member@example.com").allowed, false)
    })

    it("共有トークンへ書けなければ誰も入れないまま残り、再実行で完了する", async () => {
        const { db, register, setFail } = setup()
        setFail(true)
        await rejects(register(INPUT), "shared_token")
        assert.equal(getApp(db, "sample-app")?.hasToken, false)
        assert.equal(listAudit(db)[0].action, "app.register_failed")

        await rejects(register({ ...INPUT, name: "別の名前" }), "conflict")
        setFail(false)
        await register(INPUT)
        assert.equal(getApp(db, "sample-app")?.hasToken, true)
    })

    it("完了後の同じ内容は何も変えず、違う内容は拒否する", async () => {
        const { db, written, register } = setup()
        await register(INPUT)
        const token = written.get("SAMPLE_APP_ACCESS_APP_TOKEN")

        assert.equal((await register(INPUT)).alreadyRegistered, true)
        await rejects(register({ ...INPUT, redirectUris: ["https://other.gucchii.com/cb"] }), "conflict")
        assert.equal(written.get("SAMPLE_APP_ACCESS_APP_TOKEN"), token)
        assert.deepEqual(listRedirectUris(db, "sample-app"), INPUT.redirectUris)
    })

    it("管理画面で登録・操作したアプリは変えられない", async () => {
        const { db, written, register, setFail } = setup()
        upsertApp(db, ADMIN, { id: "sample-app", name: "サンプル", permissions: ["use"] }, NOW)
        await rejects(register(INPUT), "conflict")

        const second = { ...INPUT, id: "second-app" }
        setFail(true)
        await rejects(register(second), "shared_token")
        setFail(false)
        issueAppToken(db, ADMIN, "second-app", NOW)
        revokeAppToken(db, ADMIN, "second-app", NOW)
        await rejects(register(second), "conflict")
        assert.equal(written.size, 0)
    })

    it("共有トークン名が予約・登録済みと重なるIDは拒否する", async () => {
        const { db, written, register } = setup()
        upsertApp(db, ADMIN, { id: "car--care", name: "既存", permissions: ["use"] }, NOW)
        for (const id of ["status-hub", "issue-deck"]) await rejects(register({ ...INPUT, id }), "conflict")
        for (const id of ["issue--deck", "car--care", "sample-"]) await rejects(register({ ...INPUT, id }), "invalid")
        await rejects(register({ ...INPUT, id: "car-care" }), "conflict")
        assert.equal(written.size, 0)
    })

    it("許可したドメイン以外の戻り先は拒否し、値を監査へ残さない", async () => {
        const { db, register } = setup()
        for (const uri of [
            "https://evil.example.com/cb",
            "https://gucchii.com.example.com/cb",
            "https://sample.gucchii.com:8443/cb",
            "http://localhost:3000/cb",
        ]) {
            await rejects(register({ ...INPUT, redirectUris: [uri] }), "invalid")
        }
        await rejects(register({ ...INPUT, redirectUris: [] }), "invalid")
        assert.equal(getApp(db, "sample-app"), null)
        assert.ok(!JSON.stringify(listAudit(db)).includes("evil.example.com"))
    })

    it("開発のDBではループバックの戻り先を登録できる", async () => {
        const { register } = setup(freshDb("development"))
        await register({ ...INPUT, redirectUris: ["http://localhost:3000/cb"] })
    })

    it("資格情報は完全一致だけを通し、短い設定値は使わない", () => {
        const secret = "a".repeat(32)
        assert.equal(isRegistrationCredential(secret, `Bearer ${secret}`), true)
        assert.equal(isRegistrationCredential(secret, `Bearer ${secret}b`), false)
        assert.equal(isRegistrationCredential(secret, null), false)
        assert.equal(isRegistrationCredential("short", "Bearer short"), false)
        assert.equal(isRegistrationCredential(undefined, "Bearer "), false)
    })
})
