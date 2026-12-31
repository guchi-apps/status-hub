import assert from "node:assert/strict"
import { test } from "node:test"
import { LAST_NOTIFY_STATE_KEY, readLastNotifyState, saveLastNotifyState } from "@/lib/push/last-notify-state"

function memoryStorage() {
    const values = new Map<string, string>()
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
    }
}

test("保存した状態を読み出す", () => {
    const storage = memoryStorage()
    assert.equal(readLastNotifyState(storage), null)
    saveLastNotifyState("granted", storage)
    assert.equal(readLastNotifyState(storage), "granted")
})

test("知らない値と、保存を使えない端末では null", () => {
    const storage = memoryStorage()
    storage.setItem(LAST_NOTIFY_STATE_KEY, "unknown")
    assert.equal(readLastNotifyState(storage), null)

    const broken = {
        getItem: (): string | null => {
            throw new Error("SecurityError")
        },
        setItem: () => {
            throw new Error("QuotaExceededError")
        },
    }
    assert.doesNotThrow(() => saveLastNotifyState("default", broken))
    assert.equal(readLastNotifyState(broken), null)
})
