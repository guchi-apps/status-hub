import { createHash, timingSafeEqual } from "node:crypto"

import { STATUS_HUB_APP_ID, type AccessEnvironment, type Db } from "@/lib/access/db"
import {
    AccessError,
    generateAppToken,
    getApp,
    getEnvironment,
    hashToken,
    isValidRedirectUri,
    listApps,
    listRedirectUris,
    MAX_REDIRECT_URIS,
    parseAppDefinition,
    tx,
    writeAudit,
} from "@/lib/access/policy"
import { runTokenExclusive } from "@/lib/access/token-lock"
import { accessAppTokenName, type SharedTokenWriteResult } from "@/lib/shared-token"

/**
 * 新しいアプリを「オーナーだけが使える」状態で登録する（#917。docs/access-control.md）。
 * **新規の登録と、途中で失敗した登録の再開だけ**を受け付ける。付与は作らないので、使えるのはオーナーだけ。
 *
 * 順番は「定義と戻り先を保存 → 共有トークンへ書く → DBへハッシュを保存」。どこで失敗しても
 * ハッシュが無いため、アプリはコードを交換できず誰も入れない。
 */

export const REGISTRATION_ACTOR = "system:registration"
const MIN_CREDENTIAL_LENGTH = 32
/** このAPIで登録できる戻り先のドメイン。任意のURLを許すと、資格情報の持ち主が利用者のセッションを受け取れる */
const REDIRECT_HOST_SUFFIX = ".gucchii.com"
/** 連続・末尾のハイフンは、別のIDが同じ共有トークン名になるため許さない */
const APP_ID_PATTERN = /^(?=.{2,40}$)[a-z0-9]+(-[a-z0-9]+)*$/
const RESERVED_APP_IDS = [STATUS_HUB_APP_ID, "issue-deck"]

export type RegistrationErrorCode = "invalid" | "conflict" | "shared_token"

export class RegistrationError extends Error {
    readonly code: RegistrationErrorCode

    constructor(code: RegistrationErrorCode, message: string) {
        super(message)
        this.code = code
    }
}

export function isRegistrationCredential(configured: string | undefined, authorization: string | null): boolean {
    if (!configured || configured.length < MIN_CREDENTIAL_LENGTH) return false
    if (!authorization?.startsWith("Bearer ")) return false
    const digest = (value: string) => createHash("sha256").update(value).digest()
    return timingSafeEqual(digest(authorization.slice("Bearer ".length)), digest(configured))
}

export function isRegistrationConfigured(configured: string | undefined): boolean {
    return Boolean(configured && configured.length >= MIN_CREDENTIAL_LENGTH)
}

type Definition = { id: string; name: string; permissions: string[]; redirectUris: string[] }

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === "string")
}

function isAllowedRedirect(uri: string, environment: AccessEnvironment): boolean {
    if (!isValidRedirectUri(uri, environment)) return false
    const url = new URL(uri)
    // http は isValidRedirectUri が開発のループバックだけに絞っている
    return url.protocol === "http:" || (url.hostname.endsWith(REDIRECT_HOST_SUFFIX) && url.port === "")
}

function parseDefinition(db: Db, input: unknown): Definition {
    const { id, name, permissions, redirectUris } = (input ?? {}) as Record<string, unknown>
    if (typeof id !== "string" || !APP_ID_PATTERN.test(id)) {
        throw new RegistrationError("invalid", "id は英小文字・数字と、間に1つずつのハイフンで2〜40文字にしてください")
    }
    if (typeof name !== "string" || !isStringArray(permissions) || !isStringArray(redirectUris)) {
        throw new RegistrationError("invalid", "name（文字列）・permissions・redirectUris（文字列の配列）を指定してください")
    }
    const tokenName = accessAppTokenName(id)
    const taken = [...RESERVED_APP_IDS, ...listApps(db).map((app) => app.id)].filter(
        (other) => other !== id && accessAppTokenName(other) === tokenName
    )
    if (RESERVED_APP_IDS.includes(id) || taken.length > 0) {
        throw new RegistrationError("conflict", "このIDは予約済みか、ほかのアプリと共有トークン名が重なります")
    }

    const uris = [...new Set(redirectUris)].sort()
    if (uris.length === 0 || uris.length > MAX_REDIRECT_URIS) {
        throw new RegistrationError("invalid", `戻り先は1〜${MAX_REDIRECT_URIS}件で指定してください`)
    }
    const environment = getEnvironment(db)
    if (!uris.every((uri) => isAllowedRedirect(uri, environment))) {
        throw new RegistrationError(
            "invalid",
            `このAPIで登録できる戻り先は https://*${REDIRECT_HOST_SUFFIX}/… です（?・#・*は使えません）`
        )
    }

    const app = parseAppDefinition(name, permissions)
    return { id, name: app.name, permissions: [...app.permissions].sort(), redirectUris: uris }
}

function readRegistration(db: Db, appId: string): { fingerprint: string; completed: boolean } | null {
    const row = db.prepare("SELECT fingerprint, completed_at FROM app_registrations WHERE app_id = ?").get(appId)
    return row ? { fingerprint: String(row.fingerprint), completed: row.completed_at !== null } : null
}

/** 定義と戻り先を用意する。すでに完了した同じ内容の登録なら true */
function prepare(db: Db, definition: Definition, now: Date): boolean {
    const { id, name, permissions, redirectUris } = definition
    const fingerprint = JSON.stringify({ name, permissions, redirectUris })

    return tx(db, () => {
        const app = getApp(db, id)
        if (!app) {
            db.prepare("INSERT INTO apps (id, name, permissions, version, created_at) VALUES (?, ?, ?, 1, ?)").run(
                id,
                name,
                JSON.stringify(permissions),
                now.toISOString()
            )
            for (const uri of redirectUris) db.prepare("INSERT INTO sso_redirects (app_id, uri) VALUES (?, ?)").run(id, uri)
            db.prepare("INSERT INTO app_registrations (app_id, fingerprint) VALUES (?, ?)").run(id, fingerprint)
            writeAudit(db, now, REGISTRATION_ACTOR, "app.create", id, null, { name, permissions })
            writeAudit(db, now, REGISTRATION_ACTOR, "app.redirects", id, { redirectUris: [] }, {
                redirectUris: listRedirectUris(db, id),
            })
            return false
        }

        const registration = readRegistration(db, id)
        if (registration?.fingerprint !== fingerprint || (!registration.completed && app.hasToken)) {
            throw new RegistrationError("conflict", "このIDは登録済みです。変更は管理画面で行ってください")
        }
        return registration.completed
    })
}

/** 共有トークンへ書けた値のハッシュを保存して、登録を完了にする */
function complete(db: Db, appId: string, token: string, sharedName: string, now: Date): void {
    tx(db, () => {
        // 書き込みを待つ間に、管理画面で触られていないことを確かめ直す
        const registration = readRegistration(db, appId)
        if (!registration || registration.completed || getApp(db, appId)?.hasToken !== false) {
            throw new RegistrationError("conflict", "登録の途中でアプリが変更されました。管理画面で確認してください")
        }
        const at = now.toISOString()
        db.prepare("UPDATE apps SET token_hash = ?, token_issued_at = ? WHERE id = ?").run(hashToken(token), at, appId)
        db.prepare("UPDATE app_registrations SET completed_at = ? WHERE app_id = ?").run(at, appId)
        writeAudit(db, now, REGISTRATION_ACTOR, "token.issue", appId, null, null)
        writeAudit(db, now, REGISTRATION_ACTOR, "token.shared_write", appId, null, { sharedToken: sharedName })
        writeAudit(db, now, REGISTRATION_ACTOR, "app.register", appId, null, null)
    })
}

export type RegistrationDeps = {
    db: Db
    writeToken: (name: string, value: string, description: string) => Promise<SharedTokenWriteResult>
    now: () => Date
}

export type RegistrationResult = {
    app: { id: string }
    sharedToken: string
    /** 同じ内容の登録が完了済みで、何も変えていない */
    alreadyRegistered: boolean
}

/** 監査には失敗の種類だけを残し、入力の値は残さない（IDは形式に合うときだけ） */
function recordFailure(db: Db, input: unknown, error: unknown, now: Date): void {
    const id = (input as { id?: unknown } | null)?.id
    const target = typeof id === "string" && APP_ID_PATTERN.test(id) ? id : "-"
    const reason = error instanceof RegistrationError ? error.code : error instanceof AccessError ? "invalid" : "internal"
    try {
        writeAudit(db, now, REGISTRATION_ACTOR, "app.register_failed", target, null, { reason })
    } catch (auditError) {
        console.error("[registration] 監査履歴の記録に失敗:", auditError instanceof Error ? auditError.message : auditError)
    }
}

/** 平文のトークンは共有トークンにだけ置き、戻り値には含めない */
export function registerApp(deps: RegistrationDeps, input: unknown): Promise<RegistrationResult> {
    const { db, writeToken, now } = deps
    return runTokenExclusive(async () => {
        try {
            const definition = parseDefinition(db, input)
            const sharedToken = accessAppTokenName(definition.id)
            const result = { app: { id: definition.id }, sharedToken }
            if (prepare(db, definition, now())) return { ...result, alreadyRegistered: true }

            const token = generateAppToken()
            const written = await writeToken(
                sharedToken,
                token,
                `${definition.id}がStatusHubの判定APIを呼ぶトークン（StatusHubが登録時に自動登録）`
            )
            if (!written.ok) {
                throw new RegistrationError("shared_token", "共有トークンへ書き込めませんでした。同じ内容で再実行してください")
            }
            complete(db, definition.id, token, sharedToken, now())
            return { ...result, alreadyRegistered: false }
        } catch (error) {
            recordFailure(db, input, error, now())
            throw error
        }
    })
}
