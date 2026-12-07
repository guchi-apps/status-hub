import type { IncidentSnapshot } from "@/lib/incidents/types"
import { countForBadge, DEFAULT_BADGE_MODE, isBadgeMode, type BadgeMode } from "@/lib/incidents/badge-mode"
import { hasNativePushBridge, nativePushBridge } from "@/lib/push/native-push-client"

/**
 * PWAアイコンのバッジ（#495）をページ側から合わせる。
 *
 * 通番（`seq`）の保存先は Service Worker（public/sw.js）と同じ IndexedDB。Service Worker は
 * Push 1件ごとに止められて変数を持てないため、両者がここへ読み書きして、遅れて届いた古い Push や
 * 古い応答で件数が巻き戻らないようにする。DB名・ストア名・キーは sw.js と必ず合わせる。
 *
 * 件数はこの端末が選んだ基準（#798。`BadgeMode`）で数える。基準は通知の設定画面がサーバーから読んだ値を
 * 同じDBへ残し（`saveBadgeMode`）、ここで読む。iOSアプリ（WKWebView）には `setAppBadge` が無いため、
 * Swift側へ件数を渡して合わせる（古いビルドでは何もしない）。
 */

const DB_NAME = "status-hub-badge"
const STORE = "kv"
const SEQ_KEY = "seq"
const MODE_KEY = "badgeMode"

/** 基準が変わったときに、バッジの同期（`useIncidentBadgeSync`）へ合わせ直しを頼む合図 */
export const BADGE_MODE_CHANGED_EVENT = "statushub:badge-mode-changed"

function openDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1)
        request.onupgradeneeded = () => request.result.createObjectStore(STORE)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
    })
}

async function readValue(key: string): Promise<unknown> {
    const db = await openDb()
    return new Promise((resolve, reject) => {
        const request = db.transaction(STORE).objectStore(STORE).get(key)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
    })
}

async function readSeq(): Promise<number | undefined> {
    const value = await readValue(SEQ_KEY)
    return typeof value === "number" ? value : undefined
}

async function writeValue(key: string, value: unknown): Promise<void> {
    const db = await openDb()
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, "readwrite")
        transaction.objectStore(STORE).put(value, key)
        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
    })
}

type BadgeNavigator = Navigator & {
    setAppBadge?: (count?: number) => Promise<void>
    clearAppBadge?: () => Promise<void>
}

/** この端末に残っているバッジの基準。保存が無い・読めないときは undefined */
export async function readStoredBadgeMode(): Promise<BadgeMode | undefined> {
    try {
        const value = await readValue(MODE_KEY)
        return isBadgeMode(value) ? value : undefined
    } catch {
        return undefined
    }
}

/** この端末のバッジの基準。保存が無い・読めないときは既定（すべて） */
export async function readBadgeMode(): Promise<BadgeMode> {
    return (await readStoredBadgeMode()) ?? DEFAULT_BADGE_MODE
}

/** サーバーから読んだ・選び直した基準を端末に残し、変わっていればバッジを合わせ直させる */
export async function saveBadgeMode(mode: BadgeMode): Promise<void> {
    try {
        if ((await readBadgeMode()) === mode) return
        await writeValue(MODE_KEY, mode)
        window.dispatchEvent(new Event(BADGE_MODE_CHANGED_EVENT))
    } catch (error) {
        console.debug("バッジの基準を保存できませんでした:", error)
    }
}

/** 保存済みの通番より古くなければ、バッジをこの端末の基準で数えた最新の件数に合わせる（0件なら消す） */
export async function applyIncidentBadge(snapshot: Pick<IncidentSnapshot, "incidents" | "seq">): Promise<void> {
    try {
        const stored = await readSeq()
        if (stored !== undefined && snapshot.seq < stored) return
        await writeValue(SEQ_KEY, snapshot.seq)

        const count = countForBadge(snapshot.incidents, await readBadgeMode())
        if (hasNativePushBridge()) {
            await nativePushBridge.setBadge(count).catch(() => undefined)
            return
        }
        const nav = navigator as BadgeNavigator
        if (count > 0) await nav.setAppBadge?.(count)
        else await nav.clearAppBadge?.()
    } catch (error) {
        // 非対応の環境（Safariのタブなど）や、ストレージを使えない設定では何もしない
        console.debug("バッジを更新できませんでした:", error)
    }
}
