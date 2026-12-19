/**
 * Cloudflare Tunnelの状態とゾーンのアクセス解析（#863）。
 *
 * 欄ごとの状態:
 * ok           — 取得できた
 * unconfigured — APIトークンかアカウントIDが未設定
 * error        — 設定はあるが取得できなかった（権限不足なら denied）
 */
export type CloudflareSectionStatus = "ok" | "unconfigured" | "error"

/**
 * Cloudflareが返すトンネルの状態。
 * healthy=正常・degraded=一部接続・down=停止・inactive=一度も接続していない
 */
export type CloudflareTunnelState = "healthy" | "degraded" | "down" | "inactive"

export interface CloudflareTunnelConnectors {
    /** 接続しているコネクタ（cloudflaredのプロセス）の数 */
    count: number
    /** 接続先のデータセンター（例: NRT）。重複は除く */
    colos: string[]
    /** cloudflaredの版。重複は除く */
    versions: string[]
}

export interface CloudflareTunnel {
    id: string
    name: string
    status: CloudflareTunnelState
    /** コネクタの内訳。取得できなかったときは null（0件とは区別する） */
    connectors: CloudflareTunnelConnectors | null
    /** 最後に接続が切れた時刻（ISO 8601）。無ければ null */
    inactiveSince: string | null
}

export interface CloudflareTunnelsSection {
    status: CloudflareSectionStatus
    message?: string
    denied?: boolean
    /** 名前順 */
    tunnels: CloudflareTunnel[]
}

export interface CloudflareTrafficTotals {
    requests: number
    bytes: number
    /** 5xxで返したリクエスト数 */
    errors5xx: number
}

export interface CloudflareZoneTraffic extends CloudflareTrafficTotals {
    name: string
}

export interface CloudflareTrafficDay extends CloudflareTrafficTotals {
    /** UTCの日付（YYYY-MM-DD） */
    date: string
}

export interface CloudflareTrafficSection {
    status: CloudflareSectionStatus
    message?: string
    denied?: boolean
    /** ゾーン（ドメイン）ごとの期間合計。リクエストの多い順 */
    zones: CloudflareZoneTraffic[]
    /** 全ゾーンの日別合計。古い順で、末尾が今日（UTC） */
    days: CloudflareTrafficDay[]
}

export interface CloudflareStatusSnapshot {
    tunnels: CloudflareTunnelsSection
    traffic: CloudflareTrafficSection
    /** Cloudflareへ問い合わせた時刻（ISO 8601）。2つの欄のうち新しいほう */
    fetchedAt: string
}
