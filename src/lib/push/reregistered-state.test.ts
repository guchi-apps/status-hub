import assert from "node:assert/strict"
import { test } from "node:test"
import { reregisteredState } from "@/lib/push/reregistered-state"

test("登録できれば、記録を読めなくてもオン", () => {
    assert.equal(reregisteredState(true, null), "granted")
})

test("登録に失敗しても、以前の宛先が残っていればオン", () => {
    assert.equal(reregisteredState(false, { badgeMode: "all" }), "granted")
})

test("登録に失敗して宛先も無ければオフ", () => {
    assert.equal(reregisteredState(false, { badgeMode: null }), "default")
})

test("登録に失敗して記録も読めなければ、確認できない", () => {
    assert.equal(reregisteredState(false, null), "unknown")
})
