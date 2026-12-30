/**
 * 本人確認の共通部品（#916。docs/sso-gateway.md の「コードの発行条件」）。共通ログインと
 * StatusHub自身のログインで同じものを使う。**`user_metadata` は見ない**（本人が書き換えられる）。
 * `node --test` から直接読めるよう、Next.js・Supabaseは読み込まない。
 */

export type AuthUser = {
    id: string
    email?: string | null
    identities?: Array<{ provider: string; identity_data?: Record<string, unknown> | null }> | null
}

function verifiedGoogleIdentities(user: AuthUser) {
    const email = user.email?.toLowerCase()
    if (!email) return []
    return (user.identities ?? []).filter(
        (identity) =>
            identity.provider === "google" &&
            identity.identity_data?.email_verified === true &&
            String(identity.identity_data.email ?? "").toLowerCase() === email
    )
}

/** Googleの本人情報があり、確認済みで、メールがユーザーのメールと一致すれば小文字のメールを返す */
export function verifiedGoogleEmail(user: AuthUser | null | undefined): string | null {
    if (!user || verifiedGoogleIdentities(user).length === 0) return null
    return user.email!.toLowerCase()
}

const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo"

/**
 * **このログインがGoogleで行われた**ことを、ログイン直後にだけ得られるトークン（`provider_token`）を
 * Googleへ照会して確かめる。共有Supabaseでは認可URLの `provider` を書き換えられ、Googleの本人情報を
 * 持つユーザーが別の方式でログインできるため、本人情報だけでは足りない。
 * Googleに届かないときは例外（呼び出し側は「ログインに失敗」として扱う）。
 */
export async function isGoogleLogin(
    user: AuthUser,
    providerToken: string | null | undefined,
    fetchImpl: typeof fetch = fetch
): Promise<boolean> {
    const identities = verifiedGoogleIdentities(user)
    if (identities.length === 0 || !providerToken) return false

    const response = await fetchImpl(GOOGLE_USERINFO_URL, {
        headers: { Authorization: `Bearer ${providerToken}` },
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
    })
    if (response.status >= 500 || response.status === 429) throw new Error(`Google userinfo: ${response.status}`)
    if (!response.ok) return false

    const info = (await response.json()) as { sub?: unknown; email?: unknown; email_verified?: unknown }
    return (
        info.email_verified === true &&
        String(info.email ?? "").toLowerCase() === user.email!.toLowerCase() &&
        identities.some((identity) => typeof info.sub === "string" && identity.identity_data?.sub === info.sub)
    )
}

/** OAuthで認証した時刻（秒）。OAuthでないセッション（共通ログインの引換で作ったもの等）は null */
export function oauthAuthTime(claims: { amr?: unknown } | null | undefined): number | null {
    if (!Array.isArray(claims?.amr)) return null
    const times = claims.amr
        .filter((entry) => entry?.method === "oauth" && typeof entry.timestamp === "number")
        .map((entry) => entry.timestamp as number)
    return times.length > 0 ? Math.max(...times) : null
}
