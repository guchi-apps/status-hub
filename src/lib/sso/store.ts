import type { Db } from "@/lib/access/db"
import { hashToken, randomToken } from "@/lib/native-auth/tokens"

/** 共通ログインのコードとセッション。値そのものは保存せず、ハッシュだけを置く。時刻はミリ秒 */

export const CODE_TTL_MS = 60_000
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

export type SsoLogin = { userId: string; email: string; authTime: number }
export type SsoCode = SsoLogin & { appId: string; redirectUri: string; codeChallenge: string }

export function createCode(db: Db, code: SsoCode, now: number): string {
    db.prepare("DELETE FROM sso_codes WHERE expires_at <= ?").run(now)
    const value = randomToken()
    db.prepare(
        `INSERT INTO sso_codes (code_hash, app_id, redirect_uri, code_challenge, user_id, email, auth_time, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
        hashToken(value),
        code.appId,
        code.redirectUri,
        code.codeChallenge,
        code.userId,
        code.email,
        code.authTime,
        now + CODE_TTL_MS
    )
    return value
}

/** 検証より先に消す（1回限り）。期限切れ・未知のコードは null */
export function consumeCode(db: Db, value: string, now: number): SsoCode | null {
    const hash = hashToken(value)
    const row = db.prepare("SELECT * FROM sso_codes WHERE code_hash = ?").get(hash)
    const deleted = db.prepare("DELETE FROM sso_codes WHERE code_hash = ?").run(hash)
    if (!row || Number(deleted.changes) !== 1 || Number(row.expires_at) <= now) return null
    return {
        appId: String(row.app_id),
        redirectUri: String(row.redirect_uri),
        codeChallenge: String(row.code_challenge),
        userId: String(row.user_id),
        email: String(row.email),
        authTime: Number(row.auth_time),
    }
}

export function createSsoSession(db: Db, login: SsoLogin, now: number): string {
    db.prepare("DELETE FROM sso_sessions WHERE expires_at <= ?").run(now)
    const value = randomToken()
    db.prepare("INSERT INTO sso_sessions (token_hash, user_id, email, auth_time, expires_at) VALUES (?, ?, ?, ?, ?)").run(
        hashToken(value),
        login.userId,
        login.email,
        login.authTime,
        now + SESSION_TTL_MS
    )
    return value
}

export function findSsoSession(db: Db, value: string | undefined, now: number): SsoLogin | null {
    if (!value) return null
    const row = db.prepare("SELECT * FROM sso_sessions WHERE token_hash = ?").get(hashToken(value))
    if (!row || Number(row.expires_at) <= now) return null
    return { userId: String(row.user_id), email: String(row.email), authTime: Number(row.auth_time) }
}

export function deleteSsoSession(db: Db, value: string): void {
    db.prepare("DELETE FROM sso_sessions WHERE token_hash = ?").run(hashToken(value))
}
