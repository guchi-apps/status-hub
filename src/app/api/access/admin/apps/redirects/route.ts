import { getAccessDb } from "@/lib/access/db"
import { handleAdminWrite } from "@/lib/access/admin-route"
import { AccessError, setRedirectUris } from "@/lib/access/policy"

/** 共通ログインの戻り先の置き換え。`PUT { id, redirectUris: string[] }`（オーナーの管理者セッションのみ。#916） */
export async function PUT(request: Request) {
    return handleAdminWrite(request, (actor, body) => {
        const { id, redirectUris } = body
        if (typeof id !== "string" || !Array.isArray(redirectUris) || !redirectUris.every((uri) => typeof uri === "string")) {
            throw new AccessError("invalid", "id と redirectUris を正しく指定してください")
        }
        setRedirectUris(getAccessDb(), actor, id, redirectUris as string[], new Date())
        return {}
    })
}
