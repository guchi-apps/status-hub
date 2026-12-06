import assert from "node:assert/strict"
import { it } from "node:test"

import { checkConsistency } from "../../../ios/scripts/check-consistency.mjs"

it("iOSアプリ（Swift）とサーバー（TS）で、戻り先スキーム・CSRFヘッダ・横取りするパス・同一オリジン判定が揃っている（#760）", () => {
    assert.deepEqual(checkConsistency(), [])
})
