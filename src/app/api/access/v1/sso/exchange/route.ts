import { NextResponse } from "next/server"

import { getAccessDb } from "@/lib/access/db"
import { findAppByToken, getLogoutCutoff } from "@/lib/access/policy"
import { createAdminDirectory } from "@/lib/sso/directory"
import { exchangeCode } from "@/lib/sso/flow"

export const dynamic = "force-dynamic"

/**
 * 共通ログインのコードを、Supabaseの1回限りの引換値へ換える（#916。docs/sso-gateway.md）。
 * **アプリのサーバーが**アプリ別トークンで呼ぶ。`POST { code, redirectUri, codeVerifier }`。
 * 応答の `tokenHash` はアプリが `auth.verifyOtp({ token_hash, type: "email" })` に渡す。
 */
export async function POST(request: Request) {
    const noStore = { "Cache-Control": "no-store" }
    const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore })

    try {
        const authorization = request.headers.get("authorization")
        const token = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : ""
        const db = getAccessDb()
        const app = findAppByToken(db, token)
        if (!app) return fail("認証が必要です", 401)

        const directory = createAdminDirectory()
        if (!directory) return fail("共通ログインは未設定です", 503)

        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
        const result = await exchangeCode({ db, directory, now: Date.now }, app.id, {
            code: body?.code,
            redirectUri: body?.redirectUri,
            codeVerifier: body?.codeVerifier,
        })
        if (!result) return fail("invalid_grant", 400)

        return NextResponse.json(
            { ...result, type: "email", sessionsInvalidBefore: getLogoutCutoff(db, result.email) },
            { headers: noStore }
        )
    } catch (error) {
        console.error("[sso] コードの交換に失敗:", error instanceof Error ? error.message : error)
        return fail("一時的に交換できません", 503)
    }
}
