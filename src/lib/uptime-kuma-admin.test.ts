import assert from "node:assert/strict"
import { test } from "node:test"
import { isMonitorId, isOnPage } from "@/lib/uptime-kuma-admin"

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
