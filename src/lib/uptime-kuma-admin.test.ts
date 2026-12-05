import assert from "node:assert/strict"
import { test } from "node:test"
import {
    isGoneFromList,
    isMonitorId,
    isOnPage,
    sendDeleteWithConfirmation,
    UptimeKumaAdminError,
    UptimeKumaDeleteUnconfirmedError,
    UptimeKumaTimeoutError,
} from "@/lib/uptime-kuma-admin"

test("モニターIDは正の整数だけを受け付ける", () => {
    assert.equal(isMonitorId(1), true)
    for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.equal(isMonitorId(value), false, String(value))
    }
})

test("削除対象はステータスページのいずれかのグループに載っているものだけ", () => {
    const groups = [{ monitorList: [{ id: 1 }] }, { monitorList: [{ id: 2 }] }]
    assert.equal(isOnPage(groups, 2), true)
    assert.equal(isOnPage(groups, 3), false)
    assert.equal(isOnPage([], 1), false)
})

const timeout = () => Promise.reject(new UptimeKumaTimeoutError("応答なし"))

test("削除の応答が時間切れでも、消えていれば成功にする", async () => {
    await sendDeleteWithConfirmation(timeout, async () => true)
})

test("時間切れで消えたことを確かめられなければ、結果不明にする", async () => {
    for (const confirm of [async () => false, () => Promise.reject(new Error("接続できません"))]) {
        await assert.rejects(
            sendDeleteWithConfirmation(timeout, confirm),
            UptimeKumaDeleteUnconfirmedError
        )
    }
})

test("Kumaが削除を拒否したときは、確かめ直さず失敗のまま返す", async () => {
    const rejected = new UptimeKumaAdminError("拒否")
    await assert.rejects(
        sendDeleteWithConfirmation(
            () => Promise.reject(rejected),
            async () => assert.fail("確認は呼ばれない")
        ),
        (error) => error === rejected
    )
})

test("一覧が届いていないときは、消えたとみなさない", () => {
    assert.equal(isGoneFromList(null, 1), false)
    assert.equal(isGoneFromList({ "1": { id: 1 } }, 1), false)
    assert.equal(isGoneFromList({ "2": { id: 2 } }, 1), true)
    assert.equal(isGoneFromList({}, 1), true)
})
