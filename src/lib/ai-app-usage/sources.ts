import configuredSources from "./sources.json" with { type: "json" }

/**
 * 使用量を読みにいく連携先の一覧（#325）。一覧の正は同じディレクトリの `sources.json` で、
 * 追加・変更はIssueを起案してPRで行う（#701）。本番の配布物に `src/` は入らないため、
 * 実行時にファイルを読まず静的importでビルドへ含める。
 */
export interface AiAppUsageSource {
    app: string
    /** 接続先。`urlEnv` の値が https として使えないときは空文字（取得不可の行になる） */
    url: string
    /** 接続先を受け取った環境変数名。この場合の `url` は画面へ出さない（{@link toPublicSources}） */
    urlEnv?: string
}

export interface ParsedSources {
    sources: AiAppUsageSource[]
    /** 設定が壊れているときの理由（ログ用）。正常なら null */
    error: string | null
}

/** 既定で送信を許すドメイン（自分のアプリのサブドメイン）。 */
const DEFAULT_ALLOWED_DOMAIN = "gucchii.com"

/**
 * `urlEnv` に指定できる環境変数名。任意の変数を指せると、一覧の変更だけでトークンを
 * 別用途のURL（通知のWebhookなど）へ送れてしまうため、専用の接頭辞に限る。
 */
const URL_ENV_NAME = /^AI_APP_USAGE_URL_[A-Z0-9_]+$/

/**
 * 接続先をリポジトリに書けない連携先（#852）は、環境変数でURLそのものを受け取る。
 * 指定できるのはそのURL1件だけなので、許可ホストへの追加は要らない。https に限る。
 */
function isHttpsUrl(value: string): boolean {
    try {
        return new URL(value).protocol === "https:"
    } catch {
        return false
    }
}

function isAllowedHost(hostname: string): boolean {
    if (hostname === DEFAULT_ALLOWED_DOMAIN || hostname.endsWith(`.${DEFAULT_ALLOWED_DOMAIN}`)) return true

    // `AI_APP_USAGE_ALLOWED_HOSTS`（カンマ区切り）で追加。`example.com` は完全一致、`*.example.com` はサブドメイン。
    const extra = (process.env.AI_APP_USAGE_ALLOWED_HOSTS ?? "")
        .split(",")
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean)
    return extra.some((entry) =>
        entry.startsWith("*.") ? hostname.endsWith(entry.slice(1)) : hostname === entry,
    )
}

/**
 * Bearerトークン（`OPS_API_TOKEN`）を送る先なので、通信は許可ホストへの https か、同じホスト内の
 * ループバックに限る（任意のホストを登録できると、一覧の変更だけで読み取り用トークンを
 * 取り出せてしまう。#465）。同一VPS上のアプリを `http://127.0.0.1:<ポート>` で読む構成を許すため
 * ループバックの http は通す。読み込み時に {@link parseSourceValues} が検証する。
 */
function isAllowedUrl(value: string): boolean {
    let url: URL
    try {
        url = new URL(value)
    } catch {
        return false
    }

    if (url.protocol === "https:") return isAllowedHost(url.hostname.toLowerCase())
    return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")
}

export function parseSourceValues(data: unknown): ParsedSources {
    if (!Array.isArray(data)) return { sources: [], error: "連携先は配列で指定してください" }

    const sources: AiAppUsageSource[] = []
    const seen = new Set<string>()
    for (const value of data) {
        const entry = (value && typeof value === "object" ? value : {}) as {
            app?: unknown
            url?: unknown
            urlEnv?: unknown
        }
        const app = typeof entry.app === "string" ? entry.app.trim() : ""
        const url = typeof entry.url === "string" ? entry.url.trim() : ""
        const urlEnv = typeof entry.urlEnv === "string" ? entry.urlEnv : ""

        const valid = entry.urlEnv === undefined ? isAllowedUrl(url) : entry.url === undefined && URL_ENV_NAME.test(urlEnv)
        if (!app || !valid) {
            return {
                sources: [],
                error: "各連携先には app と、許可されたホストの https（またはループバックのhttp）の url か、AI_APP_USAGE_URL_ で始まる urlEnv が要ります",
            }
        }
        if (seen.has(app)) return { sources: [], error: `${app} が重複しています` }

        seen.add(app)
        if (!urlEnv) {
            sources.push({ app, url })
            continue
        }

        // 未設定は失敗ではなく、一覧に出さない（手元の環境でそのまま動かせるように）
        const fromEnv = (process.env[urlEnv] ?? "").trim()
        if (fromEnv) sources.push({ app, url: isHttpsUrl(fromEnv) ? fromEnv : "", urlEnv })
    }

    return { sources, error: null }
}

/** コミットされた一覧を、検証してから返す。 */
export function getAiAppUsageSources(): ParsedSources {
    return parseSourceValues(configuredSources)
}

/** 画面へ返す形。環境変数で受け取った接続先はリポジトリに書けない値なので、変数名に置き換える。`urlEnv` は変更の依頼の文面を分けるために残す。 */
export function toPublicSources(sources: AiAppUsageSource[]): AiAppUsageSource[] {
    return sources.map(({ app, url, urlEnv }) => (urlEnv ? { app, url: `環境変数 ${urlEnv}`, urlEnv } : { app, url }))
}
