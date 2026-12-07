import assert from "node:assert/strict"
import { test } from "node:test"
import { isWebPushStopped, setWebPushStopped } from "@/lib/push/web-push-opt-out"

function memoryStorage() {
    const values = new Map<string, string>()
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        removeItem: (key: string) => void values.delete(key),
    }
}

test("止めた設定は、オンにし直すまで残る", () => {
    const storage = memoryStorage()
    assert.equal(isWebPushStopped(storage), false)

    setWebPushStopped(true, storage)
    assert.equal(isWebPushStopped(storage), true)

    setWebPushStopped(false, storage)
    assert.equal(isWebPushStopped(storage), false)
})

test("保存を使えない端末では、止めていない扱いにして例外を出さない", (t) => {
    t.mock.method(console, "warn", () => {})
    const fail = () => {
        throw new Error("SecurityError")
    }
    const storage = { getItem: fail, setItem: fail, removeItem: fail }

    assert.equal(isWebPushStopped(storage), false)
    assert.doesNotThrow(() => setWebPushStopped(true, storage))
})
