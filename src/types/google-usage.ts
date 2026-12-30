/**
 * ok           — 取得できた（呼び出しが1回も無い場合も含む）
 * unconfigured — サービスアカウントの鍵が未設定
 * error        — 鍵はあるが取得できなかった
 */
export type GoogleUsageStatus = "ok" | "unconfigured" | "error"

export interface GoogleProjectRequests {
    projectId: string
    /** 当月の呼び出し回数 */
    requests: number
}

export interface GoogleMethodUsage {
    /** 例: places.googleapis.com */
    service: string
    /** 例: google.maps.places.v1.Places.SearchNearby */
    method: string
    /** 当月（太平洋時間）の呼び出し回数 */
    monthRequests: number
    /** `GoogleUsageSnapshot.days` と同じ並びの日別の回数 */
    daily: number[]
    /** 当月のプロジェクト別の内訳（多い順） */
    projects: GoogleProjectRequests[]
}

export interface GoogleUsageSnapshot {
    status: GoogleUsageStatus
    /** status が ok 以外のときに表示する理由 */
    message?: string
    /** 権限が足りず取得できないとき true */
    denied?: boolean
    /** 太平洋時間の日付（YYYY-MM-DD）。古い順で、末尾が今日 */
    days: string[]
    /** 期間内に呼び出しがあったものだけ */
    methods: GoogleMethodUsage[]
    /** 期間内に呼び出しを観測できたプロジェクト（名前順） */
    projectIds: string[]
    /** Googleへ問い合わせた時刻（ISO 8601） */
    fetchedAt: string
}
