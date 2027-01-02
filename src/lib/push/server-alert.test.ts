import assert from "node:assert/strict"
import { test } from "node:test"

import { deliverServerAlert, DUPLICATE_WINDOW_MS, parseServerAlert } from "@/lib/push/server-alert"

const FORM = "application/x-www-form-urlencoded"

test("JSONとフォーム形式の本文を読む", () => {
    const expected = { source: "backup", title: "失敗", body: "1行目\n2行目" }
    assert.deepEqual(parseServerAlert(JSON.stringify(expected), "application/json"), expected)
    assert.deepEqual(parseServerAlert(new URLSearchParams(expected).toString(), FORM), expected)
    // `curl -d '{...}'` は Content-Type がフォームのまま届く
    assert.deepEqual(parseServerAlert(JSON.stringify(expected), FORM), expected)
})

test("通知元かタイトルが無い本文・壊れた本文は読まない", () => {
    assert.equal(parseServerAlert('{"title":"失敗"}', "application/json"), null)
    assert.equal(parseServerAlert('{"source":"backup","title":" "}', "application/json"), null)
    assert.equal(parseServerAlert("{", "application/json"), null)
    assert.equal(parseServerAlert("null", "application/json"), null)
})

test("長い値は拒まず切り詰める", () => {
    const parsed = parseServerAlert(
        JSON.stringify({ source: "backup", title: "失敗", body: "あ".repeat(2000) }),
        "application/json"
    )
    assert.equal(Array.from(parsed!.body).length, 800)
})

test("同じ内容は届いてから1時間は送らない", async () => {
    let count = 0
    const send = async () => {
        count += 1
        return true
    }
    const alert = { source: "backup", title: "失敗", body: "a" }

    assert.equal(await deliverServerAlert(alert, { now: 0, send }), "sent")
    assert.equal(await deliverServerAlert(alert, { now: DUPLICATE_WINDOW_MS - 1, send }), "duplicate")
    assert.equal(await deliverServerAlert({ ...alert, body: "b" }, { now: 1, send }), "sent")
    assert.equal(await deliverServerAlert(alert, { now: DUPLICATE_WINDOW_MS, send }), "sent")
    assert.equal(count, 3)
})

test("届かなかった内容は記録せず、次の送信で送り直す", async () => {
    const alert = { source: "check", title: "失敗", body: "" }

    assert.equal(await deliverServerAlert(alert, { now: 0, send: async () => false }), "undelivered")
    assert.equal(await deliverServerAlert(alert, { now: 1, send: async () => true }), "sent")
})

test("同時に届いた同じ内容は1回だけ送り、届かなければ両方に失敗を返す", async () => {
    let count = 0
    const send = async () => {
        count += 1
        return false
    }
    const alert = { source: "drift", title: "失敗", body: "" }

    const results = await Promise.all([
        deliverServerAlert(alert, { now: 0, send }),
        deliverServerAlert(alert, { now: 0, send }),
    ])
    assert.deepEqual(results, ["undelivered", "undelivered"])
    assert.equal(count, 1)
})
