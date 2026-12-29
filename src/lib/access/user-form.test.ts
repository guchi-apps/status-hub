import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { findRegisteredUser, ownerChange } from "@/lib/access/user-form"

describe("findRegisteredUser", () => {
    const users = [{ email: "a@example.com" }]

    it("大文字や前後の空白が違っても登録済みと判定する", () => {
        assert.equal(findRegisteredUser(users, "  A@Example.com "), users[0])
    })

    it("未登録・未入力は見つからない", () => {
        assert.equal(findRegisteredUser(users, "b@example.com"), undefined)
        assert.equal(findRegisteredUser(users, ""), undefined)
    })
})

describe("ownerChange", () => {
    it("変えていなければ owner を送らない", () => {
        assert.deepEqual(ownerChange(false, false), {})
        assert.deepEqual(ownerChange(true, true), {})
    })

    it("変えたときだけ送る", () => {
        assert.deepEqual(ownerChange(false, true), { owner: true })
        assert.deepEqual(ownerChange(true, false), { owner: false })
    })
})
