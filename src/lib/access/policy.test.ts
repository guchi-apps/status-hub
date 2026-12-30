import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"

import { AccessEnvironmentMismatchError, openAccessDb, type Db } from "@/lib/access/db"
import {
    AccessError,
    CHECKIN_STALE_SECONDS,
    computeSyncState,
    decideAccess,
    findAppByToken,
    getApp,
    issueAppToken,
    listAudit,
    listLoginEvents,
    LOGIN_EVENT_LIMIT,
    recordLoginEvent,
    readCheckin,
    recordCheckin,
    revokeAppToken,
    upsertApp,
    upsertUser,
} from "@/lib/access/policy"
import { createAccessResolver } from "@/lib/access/status-hub"

const T0 = new Date("2026-10-01T00:00:00.000Z")
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000)

function freshDb(seedAdminEmails: string[] = ["owner@example.com"], environment: "production" | "development" = "development"): Db {
    return openAccessDb(":memory:", { environment, seedAdminEmails, now: T0 })
}

function withApp(db: Db) {
    upsertApp(db, "owner@example.com", { id: "issue-deck", name: "issue-deck", permissions: ["viewer", "editor"] }, T0)
}

describe("初期化と移行", () => {
    it("ALLOWED_EMAILS は初回だけ管理者として取り込み、履歴へ残す", () => {
        const db = freshDb(["Owner@Example.com", "owner@example.com"])
        assert.deepEqual(decideAccess(db, "status-hub", "owner@example.com"), {
            allowed: true,
            permissions: ["admin"],
            version: 1,
        })
        const audit = listAudit(db)
        assert.equal(audit.length, 1)
        assert.equal(audit[0].actor, "system:migration")
    })

    it("環境がDBと食い違えば開けず、取り込みもしない", () => {
        const dir = mkdtempSync(path.join(tmpdir(), "access-"))
        try {
            const file = path.join(dir, "access.sqlite")
            openAccessDb(file, { environment: "production", seedAdminEmails: ["a@example.com"], now: T0 }).close()
            assert.throws(
                () => openAccessDb(file, { environment: "development", seedAdminEmails: ["b@example.com"], now: T0 }),
                AccessEnvironmentMismatchError
            )
            const again = openAccessDb(file, { environment: "production", seedAdminEmails: ["b@example.com"], now: T0 })
            // 2回目以降は取り込まない
            assert.equal(decideAccess(again, "status-hub", "b@example.com").allowed, false)
            again.close()
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

describe("判定", () => {
    it("未登録・付与なし・取り消し済みは拒否し、付与があるアプリだけ許可する", () => {
        const db = freshDb()
        withApp(db)
        upsertUser(db, "owner@example.com", { email: "family@example.com", grants: { "issue-deck": ["viewer"] } }, T0)

        assert.equal(decideAccess(db, "issue-deck", "stranger@example.com").allowed, false)
        assert.equal(decideAccess(db, "issue-deck", "family@example.com").allowed, true)
        // 他アプリの権限は持たない（StatusHubへは入れない）
        assert.deepEqual(decideAccess(db, "status-hub", "family@example.com"), {
            allowed: false,
            reason: "no_grant",
            version: 1,
        })
        assert.equal(decideAccess(db, "unknown", "family@example.com").allowed, false)

        upsertUser(db, "owner@example.com", { email: "family@example.com", status: "revoked" }, T0)
        const revoked = decideAccess(db, "issue-deck", "family@example.com")
        assert.equal(revoked.allowed, false)
        assert.equal(revoked.allowed === false && revoked.reason, "revoked")
    })

    it("アプリが対応しない権限・未登録アプリへの付与は拒否する", () => {
        const db = freshDb()
        withApp(db)
        assert.throws(
            () => upsertUser(db, "owner@example.com", { email: "a@example.com", grants: { "issue-deck": ["root"] } }, T0),
            (error) => error instanceof AccessError && error.code === "invalid"
        )
        assert.throws(
            () => upsertUser(db, "owner@example.com", { email: "a@example.com", grants: { nope: ["viewer"] } }, T0),
            (error) => error instanceof AccessError && error.code === "invalid"
        )
        assert.throws(() => upsertUser(db, "owner@example.com", { email: "not-an-email" }, T0), AccessError)
    })
})

describe("最後の管理者の保護", () => {
    it("最後の管理者の取り消し・権限の削除は拒否し、状態を変えない", () => {
        const db = freshDb()
        const lastAdmin = (error: unknown) => error instanceof AccessError && error.code === "last_admin"
        assert.throws(() => upsertUser(db, "owner@example.com", { email: "owner@example.com", status: "revoked" }, T0), lastAdmin)
        assert.throws(() => upsertUser(db, "owner@example.com", { email: "owner@example.com", grants: {} }, T0), lastAdmin)
        assert.throws(
            () => upsertUser(db, "owner@example.com", { email: "owner@example.com", grants: { "status-hub": ["member"] } }, T0),
            lastAdmin
        )
        assert.equal(decideAccess(db, "status-hub", "owner@example.com").allowed, true)
        assert.equal(listAudit(db).length, 1)
    })

    it("別の管理者がいれば取り消せる", () => {
        const db = freshDb()
        upsertUser(db, "owner@example.com", { email: "second@example.com", grants: { "status-hub": ["admin"] } }, T0)
        upsertUser(db, "second@example.com", { email: "owner@example.com", status: "revoked" }, T0)
        assert.equal(decideAccess(db, "status-hub", "owner@example.com").allowed, false)
    })
})

describe("オーナー（#914）", () => {
    const OWNER = "owner@example.com"
    const ADMIN = "admin@example.com"
    const denied = (code: string) => (error: unknown) => error instanceof AccessError && error.code === code

    /** 最初の1人は画面から作れないので、復旧CLIと同じくDBへ直接書く */
    function withOwner(): Db {
        const db = freshDb([ADMIN])
        withApp(db)
        upsertUser(db, ADMIN, { email: OWNER }, T0)
        db.prepare("UPDATE users SET is_owner = 1 WHERE email = ?").run(OWNER)
        return db
    }

    it("個別付与なしで全アプリを全権限で使え、後から登録したアプリにも入れる", () => {
        const db = withOwner()
        const decision = decideAccess(db, "issue-deck", OWNER)
        assert.deepEqual(decision.allowed && decision.permissions, ["viewer", "editor"])
        const hub = decideAccess(db, "status-hub", OWNER)
        assert.ok(hub.allowed && hub.permissions.includes("admin"))

        upsertApp(db, ADMIN, { id: "new-app", name: "new-app", permissions: ["member"] }, T0)
        assert.equal(decideAccess(db, "new-app", OWNER).allowed, true)
        // オーナー以外は、新しいアプリへは付与するまで入れない
        assert.equal(decideAccess(db, "new-app", ADMIN).allowed, false)
        assert.equal(decideAccess(db, "unknown", OWNER).allowed, false)
    })

    it("オーナーでない管理者は、指定・解除も、オーナーの取り消し・付与の変更もできない", () => {
        const db = withOwner()
        const audits = listAudit(db).length
        for (const input of [
            { email: ADMIN, owner: true },
            { email: "new@example.com", owner: true },
            { email: OWNER, owner: false },
            { email: OWNER, status: "revoked" as const },
            { email: OWNER, grants: { "issue-deck": ["viewer"] } },
        ]) {
            assert.throws(() => upsertUser(db, ADMIN, input, T0), denied("forbidden"))
        }
        assert.equal(listAudit(db).length, audits)
        assert.equal(decideAccess(db, "issue-deck", OWNER).allowed, true)
        assert.equal(decideAccess(db, "issue-deck", ADMIN).allowed, false)
    })

    it("取り消されたオーナーは拒否され、操作もできず、オーナーだけが戻せる", () => {
        const db = withOwner()
        upsertUser(db, OWNER, { email: "second@example.com", owner: true }, T0)
        upsertUser(db, "second@example.com", { email: OWNER, status: "revoked" }, T0)
        const decision = decideAccess(db, "issue-deck", OWNER)
        assert.equal(!decision.allowed && decision.reason, "revoked")
        assert.throws(() => upsertUser(db, OWNER, { email: ADMIN, owner: true }, T0), denied("forbidden"))
        assert.throws(() => upsertUser(db, ADMIN, { email: OWNER, status: "active" }, T0), denied("forbidden"))
    })

    it("最後のオーナーは解除も取り消しもできない", () => {
        const db = withOwner()
        assert.throws(() => upsertUser(db, OWNER, { email: OWNER, owner: false }, T0), denied("last_owner"))
        assert.throws(() => upsertUser(db, OWNER, { email: OWNER, status: "revoked" }, T0), denied("last_owner"))
        assert.equal(decideAccess(db, "issue-deck", OWNER).allowed, true)
    })

    it("有効なオーナーを管理者として数える", () => {
        const db = withOwner()
        upsertUser(db, OWNER, { email: ADMIN, status: "revoked" }, T0)
        assert.equal(decideAccess(db, "status-hub", ADMIN).allowed, false)
    })

    it("指定・解除で全アプリの版が進み、監査に残る", () => {
        const db = withOwner()
        const versions = () => ["status-hub", "issue-deck"].map((id) => getApp(db, id)!.version)
        const before = versions()
        upsertUser(db, OWNER, { email: ADMIN, owner: true }, T0)
        assert.deepEqual(versions(), before.map((version) => version + 1))
        assert.deepEqual(listAudit(db)[0].after, { status: "active", grants: { "status-hub": ["admin"] }, owner: true })
        upsertUser(db, OWNER, { email: ADMIN, owner: false }, T0)
        assert.deepEqual(versions(), before.map((version) => version + 2))
        assert.equal(decideAccess(db, "issue-deck", ADMIN).allowed, false)
    })

    it("オーナーの列が無い既存のDBは、判定を変えずに開ける。復旧CLIは列が無くても指定できる", () => {
        const dir = mkdtempSync(path.join(tmpdir(), "access-owner-"))
        const file = path.join(dir, "access.sqlite")
        const open = () => openAccessDb(file, { environment: "development", seedAdminEmails: [ADMIN], now: T0 })
        const dropColumn = () => {
            const db = open()
            db.exec("ALTER TABLE users DROP COLUMN is_owner")
            db.close()
        }
        const run = (...args: string[]) =>
            execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", "scripts/access-recover.mjs", ...args], {
                env: { ...process.env, ACCESS_DB_PATH: file },
                encoding: "utf8",
            })
        try {
            dropColumn()
            assert.match(run("show"), /オーナー（0名）[\s\S]*管理者（1名）/)
            let db = open()
            withApp(db)
            assert.equal(decideAccess(db, "status-hub", ADMIN).allowed, true)
            assert.equal(decideAccess(db, "issue-deck", ADMIN).allowed, false)
            db.close()

            dropColumn()
            run("add-owner", "Owner@Example.com")
            assert.match(run("show"), /オーナー（1名）[\s\S]*管理者（2名）/)
            db = open()
            assert.equal(decideAccess(db, "issue-deck", OWNER).allowed, true)
            assert.equal(getApp(db, "issue-deck")!.version, 2)
            db.close()
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

describe("版と監査履歴", () => {
    it("影響したアプリの版だけが進み、変化が無い更新は何も書かない", () => {
        const db = freshDb()
        withApp(db)
        const base = getApp(db, "issue-deck")!.version
        const hub = getApp(db, "status-hub")!.version

        upsertUser(db, "owner@example.com", { email: "f@example.com", grants: { "issue-deck": ["viewer"] } }, T0)
        assert.equal(getApp(db, "issue-deck")!.version, base + 1)
        assert.equal(getApp(db, "status-hub")!.version, hub)

        const count = listAudit(db).length
        const same = upsertUser(db, "owner@example.com", { email: "f@example.com", grants: { "issue-deck": ["viewer"] } }, T0)
        assert.equal(same.changed, false)
        assert.equal(listAudit(db).length, count)
        assert.equal(getApp(db, "issue-deck")!.version, base + 1)
    })

    it("変更者・対象・変更前後を残す", () => {
        const db = freshDb()
        withApp(db)
        upsertUser(db, "owner@example.com", { email: "f@example.com", grants: { "issue-deck": ["viewer"] } }, at(10))
        upsertUser(db, "owner@example.com", { email: "f@example.com", grants: { "issue-deck": ["viewer", "editor"] } }, at(20))
        const [latest] = listAudit(db)
        assert.equal(latest.actor, "owner@example.com")
        assert.equal(latest.action, "user.update")
        assert.equal(latest.target, "f@example.com")
        assert.deepEqual(latest.before, { status: "active", grants: { "issue-deck": ["viewer"] } })
        assert.deepEqual(latest.after, { status: "active", grants: { "issue-deck": ["editor", "viewer"] } })
    })

    it("アプリが対応しなくなった権限は付与から外れる", () => {
        const db = freshDb()
        withApp(db)
        upsertUser(db, "owner@example.com", { email: "f@example.com", grants: { "issue-deck": ["editor"] } }, T0)
        upsertApp(db, "owner@example.com", { id: "issue-deck", name: "issue-deck", permissions: ["viewer"] }, T0)
        assert.equal(decideAccess(db, "issue-deck", "f@example.com").allowed, false)
    })

    it("StatusHub自身の定義は変えられない", () => {
        const db = freshDb()
        assert.throws(() => upsertApp(db, "owner@example.com", { id: "status-hub", name: "x", permissions: ["root"] }, T0), AccessError)
    })
})

describe("アプリ別トークン", () => {
    it("平文はDBに残らず、発行したアプリだけを引ける。再発行・失効で古いものは使えない", () => {
        const db = freshDb()
        withApp(db)
        upsertApp(db, "owner@example.com", { id: "aide", name: "AIDE", permissions: ["viewer"] }, T0)

        const first = issueAppToken(db, "owner@example.com", "issue-deck", T0)
        const other = issueAppToken(db, "owner@example.com", "aide", T0)
        assert.equal(findAppByToken(db, first)?.id, "issue-deck")
        assert.equal(findAppByToken(db, other)?.id, "aide")
        assert.equal(findAppByToken(db, "wrong"), null)
        assert.equal(findAppByToken(db, ""), null)

        const rows = db.prepare("SELECT token_hash FROM apps").all()
        assert.ok(rows.every((row) => row.token_hash === null || !String(row.token_hash).includes(first)))
        assert.ok(listAudit(db).every((entry) => !JSON.stringify(entry).includes(first)))

        const second = issueAppToken(db, "owner@example.com", "issue-deck", T0)
        assert.equal(findAppByToken(db, first), null)
        assert.equal(findAppByToken(db, second)?.id, "issue-deck")

        revokeAppToken(db, "owner@example.com", "issue-deck", T0)
        assert.equal(findAppByToken(db, second), null)
        assert.equal(findAppByToken(db, other)?.id, "aide")
    })
})

describe("反映状況", () => {
    it("未連携 → 反映待ち → 反映済みと進み、保存しただけでは反映済みにならない", () => {
        const db = freshDb()
        withApp(db)
        const version = () => getApp(db, "issue-deck")!.version
        const state = (now: Date) => computeSyncState(version(), readCheckin(db, "issue-deck"), now)

        assert.equal(state(at(0)).status, "unlinked")

        recordCheckin(db, "issue-deck", { appliedVersion: version(), ok: true }, at(1))
        assert.equal(state(at(2)).status, "synced")

        upsertUser(db, "owner@example.com", { email: "f@example.com", grants: { "issue-deck": ["viewer"] } }, at(3))
        assert.equal(state(at(4)).status, "pending")

        recordCheckin(db, "issue-deck", { appliedVersion: version(), ok: true }, at(5))
        const synced = state(at(6))
        assert.equal(synced.status, "synced")
        assert.equal(synced.lastOkAt, at(5).toISOString())
    })

    it("取得失敗と無応答は反映済みにしない。成功すれば戻る", () => {
        const db = freshDb()
        withApp(db)
        const version = getApp(db, "issue-deck")!.version

        recordCheckin(db, "issue-deck", { appliedVersion: version, ok: true }, at(0))
        recordCheckin(db, "issue-deck", { appliedVersion: null, ok: false, error: "リクエストの形式が不正です" }, at(10))
        const failed = computeSyncState(version, readCheckin(db, "issue-deck"), at(11))
        assert.equal(failed.status, "failed")
        assert.equal(failed.detail, "リクエストの形式が不正です")
        // 失敗しても、直前に成功した版と時刻は残る
        assert.equal(failed.appliedVersion, version)
        assert.equal(failed.lastOkAt, at(0).toISOString())

        recordCheckin(db, "issue-deck", { appliedVersion: version, ok: true }, at(20))
        assert.equal(computeSyncState(version, readCheckin(db, "issue-deck"), at(21)).status, "synced")

        const silent = computeSyncState(version, readCheckin(db, "issue-deck"), at(20 + CHECKIN_STALE_SECONDS + 1))
        assert.equal(silent.status, "failed")
        assert.equal(silent.detail, "応答がありません")
    })
})

describe("StatusHub自身の判定のキャッシュ", () => {
    const allow = { allowed: true, isAdmin: false, permissions: ["member"] }

    it("TTLの間は読み直さず、過ぎたら読み直して取り消しが効く", () => {
        let current = 0
        let loaded = allow
        let calls = 0
        const resolver = createAccessResolver({
            load: () => {
                calls++
                return loaded
            },
            now: () => current,
            ttlMs: 30_000,
            maxStaleMs: 300_000,
        })
        assert.equal(resolver.resolve("A@Example.com").allowed, true)
        loaded = { allowed: false, isAdmin: false, permissions: [] }
        current = 29_000
        assert.equal(resolver.resolve("a@example.com").allowed, true)
        assert.equal(calls, 1)
        current = 30_000
        assert.equal(resolver.resolve("a@example.com").allowed, false)
        resolver.invalidate()
    })

    it("読めないときは直前の判定を上限まで使い、過ぎたら拒否する。未確認のメールは拒否", () => {
        let current = 0
        let broken = false
        const resolver = createAccessResolver({
            load: () => {
                if (broken) throw new Error("db down")
                return allow
            },
            now: () => current,
            ttlMs: 30_000,
            maxStaleMs: 300_000,
            onError: () => {},
        })
        assert.equal(resolver.resolve("a@example.com").allowed, true)
        broken = true
        current = 100_000
        assert.equal(resolver.resolve("a@example.com").allowed, true)
        assert.equal(resolver.resolve("never-seen@example.com").allowed, false)
        current = 300_000
        assert.equal(resolver.resolve("a@example.com").allowed, false)
    })
})

describe("復旧CLI", () => {
    it("管理者が全員取り消された・環境が食い違うDBを、アプリを経由せず直せる", () => {
        const dir = mkdtempSync(path.join(tmpdir(), "access-recover-"))
        const file = path.join(dir, "access.sqlite")
        const run = (...args: string[]) =>
            execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", "scripts/access-recover.mjs", ...args], {
                env: { ...process.env, ACCESS_DB_PATH: file },
                encoding: "utf8",
            })
        try {
            // 開発として初期化されたDBを、本番として使いたい（デプロイ順序の事故）
            openAccessDb(file, { environment: "development", seedAdminEmails: [], now: T0 }).close()
            assert.throws(() => openAccessDb(file, { environment: "production", seedAdminEmails: [], now: T0 }))

            run("set-environment", "production")
            run("add-admin", "Rescue@Example.com")
            const db = openAccessDb(file, { environment: "production", seedAdminEmails: [], now: T0 })
            assert.equal(decideAccess(db, "status-hub", "rescue@example.com").allowed, true)
            assert.deepEqual(
                listAudit(db).map((entry) => entry.actor),
                ["system:recovery", "system:recovery"]
            )
            db.close()
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
})

describe("ログイン履歴", () => {
    it("同じメールで初めて見る接続元IPだけを newIp にする", () => {
        const db = freshDb()
        const input = { email: "Owner@Example.com", ip: "203.0.113.1", userAgent: "UA" }
        assert.equal(recordLoginEvent(db, input, at(0)).newIp, true)
        assert.equal(recordLoginEvent(db, input, at(1)).newIp, false)
        assert.equal(recordLoginEvent(db, { ...input, ip: "203.0.113.2" }, at(2)).newIp, true)
        // 別のメールでは同じIPでも初めて
        assert.equal(recordLoginEvent(db, { ...input, email: "other@example.com" }, at(3)).newIp, true)
        assert.equal(listLoginEvents(db)[0].email, "other@example.com")
    })

    it("あるアプリの報告は、ほかのアプリやStatusHub自身の初出判定に使わない", () => {
        const db = freshDb()
        const input = { email: "a@example.com", ip: "203.0.113.9", userAgent: null }
        assert.equal(recordLoginEvent(db, { ...input, appId: "app-one" }, at(0)).newIp, true)
        assert.equal(recordLoginEvent(db, { ...input, appId: "app-one" }, at(1)).newIp, false)
        assert.equal(recordLoginEvent(db, { ...input, appId: "app-two" }, at(2)).newIp, true)
        assert.equal(recordLoginEvent(db, input, at(3)).newIp, true)
    })

    it("StatusHub自身が確かめた接続元は、アプリの報告でも見覚えにする", () => {
        const db = freshDb()
        const input = { email: "a@example.com", ip: "203.0.113.9", userAgent: null }
        recordLoginEvent(db, input, at(0))
        assert.equal(recordLoginEvent(db, { ...input, appId: "app-one" }, at(1)).newIp, false)
    })

    it("報告元の列が無い既存のDBは列を足し、以前の行は見覚えのままにする", () => {
        const dir = mkdtempSync(path.join(tmpdir(), "access-"))
        try {
            const file = path.join(dir, "access.sqlite")
            const options = { environment: "development" as const, seedAdminEmails: [], now: at(0) }
            const old = openAccessDb(file, options)
            old.exec("ALTER TABLE login_events DROP COLUMN source")
            old.prepare("INSERT INTO login_events (at, email, ip) VALUES (?, ?, ?)").run(
                at(0).toISOString(),
                "a@example.com",
                "203.0.113.9"
            )
            old.close()

            const db = openAccessDb(file, options)
            const input = { email: "a@example.com", ip: "203.0.113.9", userAgent: null, appId: "app-one" }
            assert.equal(recordLoginEvent(db, input, at(1)).newIp, false)
            db.close()
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })

    it("IPが取れないときは newIp にしない", () => {
        const db = freshDb()
        assert.equal(recordLoginEvent(db, { email: "a@example.com", ip: null, userAgent: null }, at(0)).newIp, false)
    })

    it("上限を超えた古い履歴は消す", () => {
        const db = freshDb()
        for (let i = 0; i < LOGIN_EVENT_LIMIT + 5; i++) {
            recordLoginEvent(db, { email: "a@example.com", ip: `10.0.0.${i % 250}`, userAgent: null }, at(i))
        }
        assert.equal(listLoginEvents(db, 1000).length, LOGIN_EVENT_LIMIT)
    })
})
