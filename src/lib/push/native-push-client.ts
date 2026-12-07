/**
 * iOSアプリ（WKWebView。#760）のネイティブ通知（APNs。#763）を、画面の「通知」行から扱うための橋渡し。
 *
 * アプリ内ではWeb Push（Service Worker）が動かないため、通知の許可と端末トークンの取得はSwift側
 * （`ios/StatusHub/PushCenter.swift` の `statusHubPush` メッセージハンドラ）に頼む。サーバーへの登録は
 * Web側がいつもの `/api/push-subscriptions` へ送る（ログインCookie・CSRFヘッダがそのまま効くため）。
 *
 * クライアントから読むので `node:` のモジュールを含めない（`apns.ts` とは分けてある）。
 */

/** Swift側のメッセージハンドラ名。`ios/scripts/check-consistency.mjs` が `PushCenter.swift` と照合する */
export const NATIVE_PUSH_HANDLER = "statusHubPush"

/** 端末トークンの宛先の接頭辞（`src/lib/push/apns.ts` の `APNS_ENDPOINT_PREFIX` と同じ値） */
export const NATIVE_PUSH_ENDPOINT_PREFIX = "apns:"

/** アプリが前面へ戻ったとき（設定アプリから戻ったときを含む）にSwift側が投げる合図 */
export const NATIVE_PUSH_REFRESH_EVENT = "statushub:native-push-refresh"

export type NativePushPermission = "notDetermined" | "denied" | "authorized"

export interface NativePushStatus {
    permission: NativePushPermission
    /** この端末で受け取る設定か（利用者のオン・オフ。OSの許可とは別。既定はオフ） */
    enabled: boolean
    /** APNsの端末トークン（16進）。まだ取れていなければ null */
    token: string | null
    /** 開発ビルドは sandbox、TestFlight・App Storeは production */
    environment: "production" | "sandbox"
    /** 端末トークンが更新されたときの旧トークン。サーバーが旧宛先の通知設定を引き継ぐのに使う（古いビルドでは無い） */
    previousToken?: string | null
}

type Handler = { postMessage(message: { action: string; count?: number }): Promise<unknown> }

function handler(): Handler | null {
    if (typeof window === "undefined") return null
    const webkit = (window as Window & { webkit?: { messageHandlers?: Record<string, Handler | undefined> } }).webkit
    return webkit?.messageHandlers?.[NATIVE_PUSH_HANDLER] ?? null
}

/** ネイティブ通知に対応したアプリのビルドか（古いビルドにはハンドラが無い） */
export function hasNativePushBridge(): boolean {
    return handler() !== null
}

async function call<T>(
    action: "status" | "enable" | "disable" | "openSettings" | "setBadge",
    extra: { count?: number } = {}
): Promise<T> {
    const target = handler()
    if (!target) throw new Error("アプリ本体と通信できませんでした。アプリを更新してください")
    return (await target.postMessage({ action, ...extra })) as T
}

export const nativePushBridge = {
    status: () => call<NativePushStatus>("status"),
    /** 許可を求め、許可されたら端末トークンを取って返す（取れなければ token は null） */
    enable: () => call<NativePushStatus>("enable"),
    /** この端末で受け取らない設定にする（OSの許可は変えられない） */
    disable: () => call<NativePushStatus>("disable"),
    /** 設定アプリのこのアプリの画面を開く（拒否した通知を許可し直すため） */
    openSettings: () => call<void>("openSettings"),
    /**
     * アイコンのバッジを件数に合わせる（#798。0なら消す）。受け取りがオフの端末では常に消す。
     * 対応前のビルドは "unsupported" で失敗するので、呼び出し側で無視する
     */
    setBadge: (count: number) => call<void>("setBadge", { count: Math.max(0, Math.floor(count)) }),
}

export function nativePushEndpoint(token: string): string {
    return `${NATIVE_PUSH_ENDPOINT_PREFIX}${token}`
}
