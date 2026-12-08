/**
 * ok           — 取得できた（一部の項目だけ取れなかった場合も含む。その項目は null）
 * unconfigured — APIトークンかアカウントIDが未設定
 * error        — 設定はあるが、どの項目も取得できなかった
 */
export type CloudflareUsageStatus = "ok" | "unconfigured" | "error"

/** 1日ごとに上限がある項目。保存容量は累計なので含めない */
export type CloudflareDailyMetric =
    | "workersRequests"
    | "doRequests"
    | "doDuration"
    | "doRowsRead"
    | "doRowsWritten"

export interface CloudflareUsageDay {
    /** UTCの日付（YYYY-MM-DD）。無料枠はUTC 0時（日本時間 9:00）に切り替わる */
    date: string
    /** その日の使用量。取得できなかった項目は null（0 と区別する） */
    values: Record<CloudflareDailyMetric, number | null>
}

export interface CloudflareWorkerRequests {
    name: string
    requests: number
}

export interface CloudflareUsageSnapshot {
    status: CloudflareUsageStatus
    /** status が ok 以外のときに表示する理由 */
    message?: string
    /** 権限が足りず取得できないとき true */
    denied?: boolean
    /** 古い順。末尾が今日（UTC） */
    days: CloudflareUsageDay[]
    /** Durable Objectsの保存容量（バイト）。取得できなければ null */
    storageBytes: number | null
    /** 期間内のWorker別リクエスト数（多い順）。取得できなければ null */
    workers: CloudflareWorkerRequests[] | null
    /** Cloudflareへ問い合わせた時刻（ISO 8601） */
    fetchedAt: string
}
