import configuredSources from "./sources.json" with { type: "json" }

/**
 * 使用量を読みにいく連携先の一覧（#325）。一覧の正は同じディレクトリの `sources.json` で、
 * 追加・変更はIssueを起案してPRで行う（#701）。本番の配布物に `src/` は入らないため、
 * 実行時にファイルを読まず静的importでビルドへ含める。
 */
export interface AiAppUsageSource {
    app: string
    url: string
}

export interface ParsedSources {
    sources: AiAppUsageSource[]
    /** 設定が壊れているときの理由（ログ用）。正常なら null */
    error: string | null
}

/** 既定で送信を許すドメイン（自分のアプリのサブドメイン）。 */
const DEFAULT_ALLOWED_DOMAIN = "gucchii.com"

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
        const entry = (value && typeof value === "object" ? value : {}) as { app?: unknown; url?: unknown }
        const app = typeof entry.app === "string" ? entry.app.trim() : ""
        const url = typeof entry.url === "string" ? entry.url.trim() : ""

        if (!app || !isAllowedUrl(url)) {
            return {
                sources: [],
                error: "各連携先には app と、許可されたホストの https（またはループバックのhttp）の url が要ります",
            }
        }
        if (seen.has(app)) return { sources: [], error: `${app} が重複しています` }

        seen.add(app)
        sources.push({ app, url })
    }

    return { sources, error: null }
}

/** コミットされた一覧を、検証してから返す。 */
export function getAiAppUsageSources(): ParsedSources {
    return parseSourceValues(configuredSources)
}
