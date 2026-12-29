import { createClient } from "@supabase/supabase-js"

import type { Directory } from "@/lib/sso/flow"

/**
 * Supabaseの管理用キーを使う唯一の場所（#916）。**サーバーだけで使い、値を画面・ログへ出さない。**
 * `SUPABASE_SECRET_KEY` が未設定なら null（共通ログインは無効）。
 */
export function createAdminDirectory(): Directory | null {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const secretKey = process.env.SUPABASE_SECRET_KEY
    if (!url || !secretKey) return null

    const { admin } = createClient(url, secretKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    }).auth

    return {
        async getUser(userId) {
            const { data, error } = await admin.getUserById(userId)
            if (error) {
                if (error.status === 404) return null
                throw new Error(`Supabase getUserById: ${error.status ?? "?"}`)
            }
            return data.user
        },
        // 呼び出し元は先に user.id でユーザーを引いている（未登録のメールを渡すとユーザーが作られうるため）
        async createExchangeToken(email) {
            const { data, error } = await admin.generateLink({ type: "magiclink", email })
            if (error || !data.properties?.hashed_token || !data.user) {
                throw new Error(`Supabase generateLink: ${error?.status ?? "?"}`)
            }
            return { tokenHash: data.properties.hashed_token, userId: data.user.id }
        },
    }
}
