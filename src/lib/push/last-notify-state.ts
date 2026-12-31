/**
 * 通知の行に前回の状態をすぐ出すための端末側の記録（#947）。
 *
 * この端末の状態が確定するまでにはService Workerの登録とサーバーへの登録し直しが要るため、
 * その間は前回の値を表示する。表示にだけ使い、登録・停止の判断には使わない。
 */

export const LAST_NOTIFY_STATE_KEY = "statushub:notify-state"

const REMEMBERED_STATES = ["granted", "default", "denied", "unsupported"] as const

export type RememberedNotifyState = (typeof REMEMBERED_STATES)[number]

type StateStorage = Pick<Storage, "getItem" | "setItem">

/** 記録が無い・読めない・知らない値のときは null */
export function readLastNotifyState(storage?: StateStorage): RememberedNotifyState | null {
    try {
        const value = (storage ?? window.localStorage).getItem(LAST_NOTIFY_STATE_KEY)
        return REMEMBERED_STATES.find((state) => state === value) ?? null
    } catch {
        return null
    }
}

export function saveLastNotifyState(state: RememberedNotifyState, storage?: StateStorage): void {
    try {
        ;(storage ?? window.localStorage).setItem(LAST_NOTIFY_STATE_KEY, state)
    } catch {
        // 保存できなくても、次の回が「確認中…」になるだけ
    }
}
