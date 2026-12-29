import { NextResponse } from "next/server"

import { getAccessDb } from "@/lib/access/db"
import { AccessError } from "@/lib/access/policy"
import {
    isRegistrationConfigured,
    isRegistrationCredential,
    registerApp,
    RegistrationError,
} from "@/lib/access/registration"
import { writeSharedToken } from "@/lib/shared-token"

export const dynamic = "force-dynamic"

const STATUS = { invalid: 400, conflict: 409, shared_token: 502 } as const

/**
 * 新しいアプリをオーナー専用で登録する（#917。docs/access-control.md）。
 * 専用の資格情報 `ACCESS_REGISTRATION_TOKEN` だけを受ける。`POST { id, name, permissions, redirectUris }`。
 */
export async function POST(request: Request) {
    const noStore = { "Cache-Control": "no-store" }
    const respond = (body: unknown, status: number) => NextResponse.json(body, { status, headers: noStore })

    const configured = process.env.ACCESS_REGISTRATION_TOKEN
    if (!isRegistrationConfigured(configured) || !process.env.ISSUE_DECK_URL || !process.env.SHARED_TOKEN_API_SECRET) {
        return respond({ error: "アプリ登録APIは未設定です" }, 503)
    }
    if (!isRegistrationCredential(configured, request.headers.get("authorization"))) {
        return respond({ error: "認証が必要です" }, 401)
    }

    try {
        const body: unknown = await request.json().catch(() => null)
        const result = await registerApp({ db: getAccessDb(), writeToken: writeSharedToken, now: () => new Date() }, body)
        return respond(result, result.alreadyRegistered ? 200 : 201)
    } catch (error) {
        if (error instanceof RegistrationError) return respond({ error: error.message }, STATUS[error.code])
        if (error instanceof AccessError) return respond({ error: error.message }, 400)
        console.error("[registration] アプリの登録に失敗:", error instanceof Error ? error.message : error)
        return respond({ error: "一時的に登録できません" }, 503)
    }
}
