/**
 * ブラウザ・PWAで「この端末への通知を止める」を選んだことを、端末に残す（#806）。
 *
 * 通知の許可はページから取り消せないため、これが無いと次に開いたときの登録し直しで通知がオンへ戻る。
 * iOSアプリは同じ役目の設定をSwift側（`pushReceivingEnabled`）に持つ。
 */

export const WEB_PUSH_STOPPED_KEY = "statushub:web-push-stopped"

type OptOutStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">

/** 保存を読めないときは false（止めていない端末の登録し直しを止めないため） */
export function isWebPushStopped(storage?: OptOutStorage): boolean {
    try {
        return (storage ?? window.localStorage).getItem(WEB_PUSH_STOPPED_KEY) === "1"
    } catch {
        return false
    }
}

export function setWebPushStopped(stopped: boolean, storage?: OptOutStorage): void {
    try {
        const target = storage ?? window.localStorage
        if (stopped) target.setItem(WEB_PUSH_STOPPED_KEY, "1")
        else target.removeItem(WEB_PUSH_STOPPED_KEY)
    } catch (error) {
        console.warn("通知を止めた設定を端末に保存できませんでした:", error)
    }
}
