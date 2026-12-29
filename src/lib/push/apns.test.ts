import assert from "node:assert/strict"
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import http2 from "node:http2"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, it } from "node:test"
import {
    apnsCredentials,
    buildApnsBody,
    classifyApnsResponse,
    sendApns,
    collapseId,
    createProviderToken,
    normalizeP8,
    parseDeviceToken,
} from "@/lib/push/apns"
import { listSubscriptions, saveApnsDevice, saveSubscription, sendPushTo, sendPushWhere } from "@/lib/push/web-push"

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString()
const env = { APNS_KEY_ID: "ABC123DEFG", APNS_TEAM_ID: "6AA3WFTR94", APNS_KEY_P8: Buffer.from(pem).toString("base64") }

const TOKEN_A = "a".repeat(64)
const TOKEN_B = "b".repeat(64)

describe("APNsの設定", () => {
    it("base64の1行・PEM・\\n入りのPEMを読める", () => {
        assert.ok(apnsCredentials(env))
        assert.ok(apnsCredentials({ ...env, APNS_KEY_P8: pem }))
        assert.ok(apnsCredentials({ ...env, APNS_KEY_P8: pem.replace(/\n/g, "\\n") }))
    })

    it("1つでも欠ける・読めないなら無効", () => {
        assert.equal(apnsCredentials({ ...env, APNS_KEY_ID: "" }), null)
        assert.equal(apnsCredentials({ ...env, APNS_TEAM_ID: undefined }), null)
        assert.equal(normalizeP8("bm90IGEga2V5"), null)
    })

    it("端末トークンは16進だけを小文字で受け付ける", () => {
        assert.equal(parseDeviceToken(TOKEN_A.toUpperCase()), TOKEN_A)
        assert.equal(parseDeviceToken("zz".repeat(32)), null)
        assert.equal(parseDeviceToken("ab"), null)
        assert.equal(parseDeviceToken(42), null)
    })
})

describe("APNsの送信内容", () => {
    it("JWTはES256（r||s）で、公開鍵で検証できる", () => {
        const credentials = apnsCredentials(env)!
        const token = createProviderToken(credentials, 1_700_000_000)
        const [header, claims, signature] = token.split(".")
        assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "ES256", kid: "ABC123DEFG" })
        assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), { iss: "6AA3WFTR94", iat: 1_700_000_000 })
        const ok = verify(
            "sha256",
            Buffer.from(`${header}.${claims}`),
            { key: createPublicKey(privateKey), dsaEncoding: "ieee-p1363" },
            Buffer.from(signature, "base64url")
        )
        assert.equal(ok, true)
    })

    it("本文に開く先とバッジを入れ、バッジが無ければ触らない", () => {
        const withBadge = JSON.parse(buildApnsBody({ title: "t", body: "b", url: "/?tab=hosts", tag: "host", badge: 3 }))
        assert.equal(withBadge.url, "/?tab=hosts")
        assert.equal(withBadge.aps.badge, 3)
        assert.equal(withBadge.aps["thread-id"], "host")
        const plain = JSON.parse(buildApnsBody({ title: "t", body: "b" }))
        assert.equal("badge" in plain.aps, false)
        assert.equal(plain.url, "/")
    })

    it("collapse-idは64バイトを超えたらハッシュにする", () => {
        assert.equal(collapseId("usage-claude"), "usage-claude")
        assert.equal(collapseId("あ".repeat(30))?.length, 64)
        assert.equal(collapseId(undefined), null)
    })

    it("消してよいのは410とUnregisteredだけ（BadDeviceTokenは環境の取り違えでも出る）", () => {
        assert.equal(classifyApnsResponse(200, null, "sandbox").kind, "sent")
        assert.equal(classifyApnsResponse(410, "Unregistered", "production").kind, "gone")
        assert.equal(classifyApnsResponse(400, "Unregistered", "production").kind, "gone")
        assert.equal(classifyApnsResponse(400, "BadDeviceToken", "production").kind, "failed")
    })
})

/** 平文HTTP/2のスタブ。`respond` が端末トークンごとに返すステータスと理由を決める */
async function withStub<T>(
    respond: (token: string, count: number) => { status: number; reason?: string },
    run: (requests: string[]) => Promise<T>,
    onRequest?: (headers: http2.IncomingHttpHeaders) => void
): Promise<T> {
    const requests: string[] = []
    const counts = new Map<string, number>()
    const server = http2.createServer()
    server.on("stream", (stream, headers) => {
        const token = String(headers[":path"]).split("/").pop() ?? ""
        requests.push(token)
        onRequest?.(headers)
        const count = (counts.get(token) ?? 0) + 1
        counts.set(token, count)
        stream.resume()
        stream.on("end", () => {
            const { status, reason } = respond(token, count)
            stream.respond({ ":status": status })
            stream.end(reason ? JSON.stringify({ reason }) : "")
        })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const dir = mkdtempSync(path.join(tmpdir(), "apns-"))
    const saved = { ...process.env }
    Object.assign(process.env, env, {
        APNS_ORIGIN_OVERRIDE: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        PUSH_SUBSCRIPTIONS_PATH: path.join(dir, "subs.json"),
    })
    delete process.env.WEB_PUSH_VAPID_PUBLIC_KEY
    delete process.env.WEB_PUSH_VAPID_PRIVATE_KEY
    try {
        return await run(requests)
    } finally {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
        Object.assign(process.env, saved)
        await new Promise<void>((resolve) => server.close(() => resolve()))
        rmSync(dir, { recursive: true, force: true })
    }
}

const owner = { email: "a@example.com" }
const message = { title: "t", body: "b", tag: "x", url: "/" }

describe("APNsの宛先への送信（Web Pushと同じ送信口）", () => {
    it("届いた件数を数え、Web Pushの購読へは鍵が無ければ送らない", () =>
        withStub(
            () => ({ status: 200 }),
            async (requests) => {
                await saveApnsDevice(TOKEN_A, "production", owner)
                await saveSubscription({ endpoint: "https://push.example/1", keys: { p256dh: "p", auth: "a" } }, owner)
                const result = await sendPushWhere(() => true, message)
                assert.deepEqual(result, { delivered: 1, removed: 0, failures: [] })
                assert.deepEqual(requests, [TOKEN_A])
                assert.equal((await listSubscriptions()).length, 2)
            }
        ))

    it("端末トークンが更新されたら、旧宛先の通知設定を引き継いで旧宛先を消す", () =>
        withStub(
            () => ({ status: 200 }),
            async () => {
                await saveApnsDevice(TOKEN_A, "production", { email: owner.email, hostAlerts: false, loginAlerts: "off" })
                await saveApnsDevice(TOKEN_B, "production", owner, TOKEN_A)
                const list = await listSubscriptions()
                assert.equal(list.length, 1)
                assert.equal(list[0].endpoint, `apns:${TOKEN_B}`)
                assert.equal(list[0].hostAlerts, false)
                assert.equal(list[0].loginAlerts, "off")
            }
        ))

    it("BadDeviceTokenなら反対側の環境で送り直し、通った環境を記録する", () =>
        withStub(
            (_token, count) => (count === 1 ? { status: 400, reason: "BadDeviceToken" } : { status: 200 }),
            async (requests) => {
                await saveApnsDevice(TOKEN_A, "sandbox", owner)
                const result = await sendPushWhere(() => true, message)
                assert.equal(result.delivered, 1)
                assert.equal(requests.length, 2)
                const [saved] = await listSubscriptions()
                assert.equal(saved.apnsEnvironment, "production")
            }
        ))

    it("両方の環境で届かなければ失敗として残し、宛先は消さない", () =>
        withStub(
            () => ({ status: 400, reason: "BadDeviceToken" }),
            async () => {
                await saveApnsDevice(TOKEN_A, "production", owner)
                const result = await sendPushWhere(() => true, message)
                assert.deepEqual(result, { delivered: 0, removed: 0, failures: [400] })
                const [saved] = await listSubscriptions()
                assert.equal(saved.apnsEnvironment, "production")
            }
        ))

    it("410の端末は記録から消し、他の端末へは届ける", () =>
        withStub(
            (token) => (token === TOKEN_B ? { status: 410, reason: "Unregistered" } : { status: 200 }),
            async () => {
                await saveApnsDevice(TOKEN_A, "production", owner)
                await saveApnsDevice(TOKEN_B, "production", owner)
                const result = await sendPushWhere(() => true, message)
                assert.deepEqual(result, { delivered: 1, removed: 1, failures: [] })
                assert.deepEqual(
                    (await listSubscriptions()).map((item) => item.endpoint),
                    [`apns:${TOKEN_A}`]
                )
            }
        ))

    it("保持期限は指定が無ければ1時間、指定があればその秒数にする", () => {
        const expirations: number[] = []
        return withStub(
            () => ({ status: 200 }),
            async () => {
                await saveApnsDevice(TOKEN_A, "production", owner)
                const before = Math.floor(Date.now() / 1000)
                await sendPushWhere(() => true, message)
                await sendPushWhere(() => true, { ...message, ttlSeconds: 86_400 })
                const after = Math.floor(Date.now() / 1000)
                for (const [index, ttl] of [3_600, 86_400].entries()) {
                    assert.ok(expirations[index] >= before + ttl && expirations[index] <= after + ttl)
                }
            },
            (headers) => expirations.push(Number(headers["apns-expiration"]))
        )
    })

    it("登録し直しで端末の設定を引き継ぎ、1台だけへ送れる", () =>
        withStub(
            () => ({ status: 200 }),
            async (requests) => {
                await saveApnsDevice(TOKEN_A, "production", { ...owner, hostAlerts: false })
                const saved = await saveApnsDevice(TOKEN_A, "production", owner)
                assert.equal(saved.hostAlerts, false)
                assert.equal(await sendPushTo(saved, message), true)
                assert.deepEqual(requests, [TOKEN_A])
            }
        ))
})

describe("鍵が壊れているとき", () => {
    it("署名で例外にならず、失敗として返す（Web Pushの結果を巻き込まない）", async () => {
        // JWTはkeyId・teamIdごとに使い回すため、他のテストと別のkeyIdにする（実際のAPNsへは接続しない）
        const broken = apnsCredentials({
            ...env,
            APNS_KEY_ID: "BROKEN1234",
            APNS_KEY_P8: "-----BEGIN PRIVATE KEY-----\nbm90IGEga2V5\n-----END PRIVATE KEY-----",
        })!
        const outcomes = await sendApns([{ deviceToken: TOKEN_A, environment: "production" }], message, broken)
        assert.deepEqual(outcomes.get(TOKEN_A), { kind: "failed", status: null, reason: "jwt" })
    })
})
