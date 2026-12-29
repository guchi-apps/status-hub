#!/usr/bin/env node
/**
 * 共通ログイン（#916）の引換方式を、開発用Supabaseで確かめる。
 *
 * 管理用キーで作った引換値から、既存ユーザーのセッションを作れること・`user.id` が変わらないこと・
 * `session_id` を控えられることを1項目ずつ判定する。**鍵・トークン・メールは出力しない。**
 *
 * 値は環境変数で渡すか、無ければ端末で1つずつ聞く（開発用プロジェクトのもの）:
 *   SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY / SUPABASE_SECRET_KEY
 *   SUPABASE_TEST_USER_ID（Googleでログインしたことのある既存ユーザーのID）
 *
 * このユーザーのログイン済みセッションには触れず、ここで作ったセッションだけを破棄する。
 */
import { createInterface } from "node:readline"
import { Writable } from "node:stream"

import { createClient } from "@supabase/supabase-js"

const PROMPTS = [
    ["SUPABASE_URL", "Project URL: ", false],
    ["SUPABASE_PUBLISHABLE_KEY", "publishable key: ", false],
    ["SUPABASE_SECRET_KEY", "secret key（入力は表示されません）: ", true],
    ["SUPABASE_TEST_USER_ID", "user id: ", false],
]

async function readValues() {
    const missing = PROMPTS.filter(([name]) => !process.env[name]).map(([name]) => name)
    if (missing.length > 0 && !process.stdin.isTTY) {
        console.error(`環境変数がありません: ${missing.join(", ")}`)
        process.exit(2)
    }
    let muted = false
    const output = new Writable({
        write(chunk, _encoding, done) {
            if (!muted) process.stdout.write(chunk)
            done()
        },
    })
    const rl = missing.length > 0 ? createInterface({ input: process.stdin, output, terminal: true }) : null
    const values = []
    for (const [name, label, hidden] of PROMPTS) {
        let value = process.env[name]
        if (!value) {
            value = await new Promise((resolve) => {
                muted = false
                rl.question(label, resolve)
                muted = hidden
            })
            muted = false
            if (hidden) process.stdout.write("\n")
        }
        values.push(value.trim())
    }
    rl?.close()
    return values
}

/** 鍵の種類だけを返す。値は出さない */
function keyKind(key) {
    if (key.startsWith("sb_secret_")) return /^[\x21-\x7e]+$/.test(key) ? "secret" : "伏せ字などが混じったsecret"
    if (key.startsWith("sb_publishable_")) return "publishable"
    if (key.startsWith("eyJ")) {
        try {
            const role = JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8")).role
            return role === "service_role" ? "secret" : `旧形式の${role}`
        } catch {
            return "壊れた旧形式の鍵"
        }
    }
    return "鍵の形ではない値"
}

const [rawUrl, publishableKey, secretKey, userId] = await readValues()
// ダッシュボードの「RESTのURL」（末尾が /rest/v1/）を貼っても動くように、ホストまでにそろえる
const url = new URL(rawUrl).origin

if (keyKind(secretKey) !== "secret") {
    console.error(`NG  secret key の欄に入ったのは「${keyKind(secretKey)}」です。Secret keys の鍵をコピーボタンで取ってください`)
    process.exit(1)
}
if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(userId)) {
    console.error("NG  user id の形が違います。Authentication → Users の UID をコピーしてください")
    process.exit(1)
}

const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
const admin = createClient(url, secretKey, options)
const app = createClient(url, publishableKey, options)

let failed = 0
function check(label, ok, detail = "") {
    if (!ok) failed += 1
    console.log(`${ok ? "OK" : "NG"}  ${label}${detail ? `（${detail}）` : ""}`)
    return ok
}

function errorDetail(error) {
    return error ? `status ${error.status ?? "?"} ${error.code ?? error.name}` : ""
}

function claimsOf(accessToken) {
    return JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8"))
}

function googleIdentity(user) {
    return user.identities?.find((identity) => identity.provider === "google")
}

async function main() {
    const before = await admin.auth.admin.getUserById(userId)
    const user = before.data?.user
    if (!check("管理用キーで既存ユーザーを引ける", Boolean(user?.email), errorDetail(before.error))) return

    const identity = googleIdentity(user)
    check("本人情報（identities）にGoogleがある", Boolean(identity))
    check("Googleの本人情報の email_verified が true", identity?.identity_data?.email_verified === true)
    check(
        "Googleの本人情報のメールがユーザーのメールと一致する",
        String(identity?.identity_data?.email ?? "").toLowerCase() === user.email.toLowerCase()
    )

    const link = await admin.auth.admin.generateLink({ type: "magiclink", email: user.email })
    const tokenHash = link.data?.properties?.hashed_token
    if (!check("引換値（hashed_token）を作れる", Boolean(tokenHash), errorDetail(link.error))) return
    check("引換値の作成先の user.id が同じ", link.data.user?.id === userId)

    const verified = await app.auth.verifyOtp({ token_hash: tokenHash, type: "email" })
    const session = verified.data?.session
    if (!check("アプリ側の鍵（publishable）で引換値からセッションを作れる", Boolean(session), errorDetail(verified.error))) return

    const claims = claimsOf(session.access_token)
    check("セッションの user.id が同じ", session.user.id === userId && claims.sub === userId)
    check("アクセストークンに session_id がある", typeof claims.session_id === "string")
    const methods = (claims.amr ?? []).map((entry) => entry.method ?? entry)
    check("ログイン方式が oauth ではない（控えで区別する前提）", !methods.includes("oauth"), `amr: ${methods.join(",")}`)

    const refreshed = await app.auth.refreshSession()
    const next = refreshed.data?.session
    check(
        "更新しても session_id が変わらない",
        Boolean(next) && claimsOf(next.access_token).session_id === claims.session_id,
        errorDetail(refreshed.error)
    )

    const reused = await createClient(url, publishableKey, options).auth.verifyOtp({ token_hash: tokenHash, type: "email" })
    check("同じ引換値は2回使えない", !reused.data?.session)

    const after = await admin.auth.admin.getUserById(userId)
    check("引換のあとも user.id と本人情報が変わらない", after.data?.user?.id === userId && Boolean(googleIdentity(after.data.user)))

    await app.auth.signOut({ scope: "local" })
}

await main()
console.log(failed === 0 ? "結果: 合格" : `結果: 不合格（NG ${failed}件）`)
process.exit(failed === 0 ? 0 : 1)
