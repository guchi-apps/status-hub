/**
 * iOSアプリのウィジェット（#778）へ、ウィジェット用トークンを渡す橋渡し。
 *
 * ウィジェットはWebViewのログインCookieを読めないため、ログイン済みの画面が `POST /api/widget/token` で
 * トークンを発行し、Swift側（`ios/StatusHub/WidgetCenter.swift` の `statusHubWidget` メッセージハンドラ）が
 * 共有Keychainへ置く。Swiftは保存するだけで、発行・認可はサーバーが正（通知の橋渡しと同じ分担）。
 *
 * クライアントから読むので `node:` のモジュールを含めない。
 */

/** Swift側のメッセージハンドラ名。`ios/scripts/check-consistency.mjs` が `WidgetCenter.swift` と照合する */
export const WIDGET_HANDLER = "statusHubWidget"

export interface WidgetBridgeCleared extends WidgetBridgeStatus {
    /** 消す前に持っていたトークン（サーバーで失効させるため。無ければ省略） */
    previousToken?: string
}

export interface WidgetBridgeStatus {
    /** 共有Keychainにウィジェット用トークンがあるか */
    hasToken: boolean
}

type Handler = { postMessage(message: { action: string; token?: string }): Promise<unknown> }

function handler(): Handler | null {
    if (typeof window === "undefined") return null
    const webkit = (window as Window & { webkit?: { messageHandlers?: Record<string, Handler | undefined> } }).webkit
    return webkit?.messageHandlers?.[WIDGET_HANDLER] ?? null
}

/** ウィジェットに対応したアプリのビルドか（Webブラウザ・古いビルドにはハンドラが無い） */
export function hasWidgetBridge(): boolean {
    return handler() !== null
}

async function call<T>(message: { action: "status" } | { action: "clear" } | { action: "save"; token: string }): Promise<T> {
    const target = handler()
    if (!target) throw new Error("アプリ本体と通信できませんでした")
    return (await target.postMessage(message)) as T
}

export const widgetBridge = {
    status: () => call<WidgetBridgeStatus>({ action: "status" }),
    /** ログアウト時に共有Keychainのトークンを消す。消したトークンは `previousToken` で返る */
    clear: () => call<WidgetBridgeCleared>({ action: "clear" }),
    save: (token: string) => call<WidgetBridgeStatus>({ action: "save", token }),
}

let pendingIssue: Promise<void> | null = null

/** 発行中の処理を登録する。ログアウトが完了を待てるようにするため（発行がログアウト後に保存されるのを防ぐ） */
export function trackTokenIssue(task: Promise<void>): void {
    const tracked = task.catch(() => {}).finally(() => {
        if (pendingIssue === tracked) pendingIssue = null
    })
    pendingIssue = tracked
}

/** 発行中の処理があれば、その完了（保存まで）を待つ */
export async function waitForTokenIssue(): Promise<void> {
    await pendingIssue
}
