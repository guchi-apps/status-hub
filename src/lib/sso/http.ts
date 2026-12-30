import { cookies } from "next/headers"
import { createServerClient } from "@supabase/ssr"

/** `/sso/*` のルートで使うCookie・画面・Googleログインの部品（#916） */

export const SSO_SESSION_COOKIE = "__Host-sso"
export const SSO_PENDING_COOKIE = "__Host-sso-pending"
/** 保留中のクッキーに持たせる、認証を始めた時刻（ミリ秒） */
export const SSO_STARTED_PARAM = "sso_started"

export const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const

/**
 * 共通ログイン専用のSupabaseクライアント。Cookie名を分け、StatusHubのログインを上書きしない。
 * ここで作ったSupabaseのセッションは本人確認の直後に破棄する（共通ログインは自前で持つ）。
 */
export async function createSsoAuthClient() {
    const cookieStore = await cookies()
    return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
        cookieOptions: { name: "sso-auth" },
        cookies: {
            getAll: () => cookieStore.getAll(),
            setAll(cookiesToSet) {
                for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options)
            },
        },
    })
}

const escapeHtml = (value: string) =>
    value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** 共通ログインの案内画面。`body` はこのリポジトリが書いた固定のHTMLだけを渡す */
export function ssoPage(status: number, title: string, message: string, body = ""): Response {
    return new Response(
        `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;background:#071b38;color:#e8eefc;display:flex;min-height:90vh;align-items:center;justify-content:center;text-align:center;padding:24px}main{max-width:420px}button,a{font-size:16px;color:inherit}button{background:transparent;border:1px solid currentColor;border-radius:8px;padding:12px 20px;cursor:pointer}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${body}</main></body></html>`,
        {
            status,
            headers: {
                "Content-Type": "text/html; charset=utf-8",
                "Cache-Control": "no-store",
                "Referrer-Policy": "same-origin",
                "X-Frame-Options": "DENY",
            },
        }
    )
}

export const unavailablePage = () =>
    ssoPage(503, "ログインできません", "認証サーバーに接続できないか、設定が済んでいません。時間をおいて、元のアプリから開き直してください。")

export const deniedPage = () =>
    ssoPage(403, "利用が許可されていません", "このGoogleアカウントでは、このアプリを利用できません。")

export const invalidRequestPage = () =>
    ssoPage(400, "ログインできません", "ログインの要求が正しくないか、期限が切れています。元のアプリから開き直してください。")
