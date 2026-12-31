"use client"

import { CSRF_HEADERS } from "@/lib/csrf-headers"
import { Bell, BellOff, ChevronRight, X } from "lucide-react"
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react"
import { createPortal } from "react-dom"
import { MENU_ITEM_CLASS, useHeaderMenu } from "@/components/header-menu"
import { Button } from "@/components/ui/button"
import {
    hasNativePushBridge,
    NATIVE_PUSH_REFRESH_EVENT,
    nativePushBridge,
    nativePushEndpoint,
    type NativePushStatus,
} from "@/lib/push/native-push-client"
import { readLastNotifyState, saveLastNotifyState } from "@/lib/push/last-notify-state"
import { reregisteredState } from "@/lib/push/reregistered-state"
import { isWebPushStopped, setWebPushStopped } from "@/lib/push/web-push-opt-out"
import type { LoginAlertsMode } from "@/lib/push/web-push"
import { BADGE_MODE_OPTIONS, countForBadge, DEFAULT_BADGE_MODE, type BadgeMode } from "@/lib/incidents/badge-mode"
import { readStoredBadgeMode, saveBadgeMode } from "@/lib/incidents/badge-client"
import type { IncidentSnapshot } from "@/lib/incidents/types"
import { cn } from "@/lib/utils"

/**
 * ヘッダーメニュー内の「通知」の行（#263・#268）。AI利用枠が上限に近づいたときのプッシュ通知を、この端末で受け取るかを切り替える。
 *
 * 行を押すとメニューを閉じて、設定を全画面のモーダルで開く（#503。メニューの幅では見切れるため）。判定と送信はサーバー側（`src/lib/ai-usage/alerts.ts`）で、ここがするのは端末の登録だけ。
 * 通知の許可はボタン操作の中でしか求められない（特にiOS）ため、「通知をオンにする」を押したときに許可を求める。
 * サーバーに鍵が無ければ行ごと出さない。鍵の有無はページを作るときに受け取り（`push`）、行は最初から描く（#947）。
 * この端末の状態が確定するまでは前回の値（無ければ「確認中…」）を出す。
 *
 * iOSアプリ（WKWebView。#760）の中ではWeb Pushが動かないため、通知の許可と端末トークンの取得を
 * Swift側（`nativePushBridge`）に頼み、APNsの宛先としてサーバーへ登録する（#763）。登録・設定・
 * テスト通知・停止のAPIはWeb Pushと同じ `/api/push-subscriptions` を使う。
 *
 * メニューを閉じている間もマウントされたままなので、下の初期化はメニューを開かなくても走る。
 */

/**
 * unsupported — このブラウザでは受け取れない（iPhoneのSafariのタブなど）
 * default     — まだ許可を求めていない
 * granted     — この端末へ届く
 * denied      — 以前「許可しない」を選んだ
 * unknown     — 登録し直しに失敗し、サーバーの記録も確かめられない（届くかもしれない。#820）
 */
type NotifyState = "unsupported" | "default" | "granted" | "denied" | "unknown"

/** 行の右に出す、この端末の状態 */
const STATE_LABELS: Record<NotifyState, string> = {
    granted: "オン",
    default: "オフ",
    denied: "ブロック中",
    unsupported: "非対応",
    unknown: "確認できません",
}

const CHECKING_LABEL = "確認中…"

/** サーバーで決まる、通知を送れる経路。`publicKey` はWeb Pushの鍵が無ければ null */
export interface PushAvailability {
    publicKey: string | null
    apns: boolean
}

/** 前回の状態はこのタブの中で通知を受けて読み直す必要が無いため、購読しない */
const subscribeNothing = () => () => undefined

const REGISTER_FAILED_MESSAGE = "サーバーへの登録に失敗しました。通知をオンにし直してください。"

const SERVICE_WORKER_PATH = "/sw.js"

function isPushSupported(): boolean {
    return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
}

/** iPhone・iPadのSafari。ホーム画面に追加したアプリからでないと通知を受け取れない */
function isIosBrowserTab(): boolean {
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
    const standalone =
        window.matchMedia("(display-mode: standalone)").matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone === true
    return ios && !standalone
}

/**
 * StatusHubのiOSアプリ（WKWebView。#760）の中か。アプリはUser-Agentの末尾に `StatusHubIOS/<版>` を足す
 * （`ios/StatusHub/AppConfig.swift`）。WKWebViewではWeb Pushを使えないため、APNs（#763）で受け取る。
 * ネイティブ通知に対応する前のビルド（`hasNativePushBridge()` が false）は、PWAへ案内する
 */
function isNativeIosApp(): boolean {
    return /\bStatusHubIOS\//.test(navigator.userAgent)
}

/** VAPIDの公開鍵（base64url）を購読に渡す形へ */
function toApplicationServerKey(base64Url: string): Uint8Array<ArrayBuffer> {
    const padding = "=".repeat((4 - (base64Url.length % 4)) % 4)
    const binary = window.atob((base64Url + padding).replace(/-/g, "+").replace(/_/g, "/"))
    const bytes = new Uint8Array(new ArrayBuffer(binary.length))
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
    return bytes
}

/** 通知の宛先。ブラウザの購読（Web Push）か、iOSアプリの端末トークン（APNs。#763） */
type DeviceTarget =
    | { kind: "web"; subscription: PushSubscription }
    | { kind: "apns"; token: string; environment: NativePushStatus["environment"]; previousToken?: string | null }

function endpointOf(target: DeviceTarget): string {
    return target.kind === "web" ? target.subscription.endpoint : nativePushEndpoint(target.token)
}

async function postDevice(
    target: DeviceTarget,
    confirm: boolean,
    extra: { hostAlerts?: boolean; loginAlerts?: LoginAlertsMode; badgeMode?: BadgeMode; test?: boolean } = {}
): Promise<{ ok: boolean; delivered?: boolean }> {
    const device =
        target.kind === "web"
            ? { subscription: target.subscription.toJSON() }
            : {
                  apns: {
                      deviceToken: target.token,
                      environment: target.environment,
                      ...(target.previousToken && { previousDeviceToken: target.previousToken }),
                  },
              }
    const res = await fetch("/api/push-subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...CSRF_HEADERS },
        body: JSON.stringify({ ...device, confirm, ...extra }),
    })
    const body = res.ok ? ((await res.json().catch(() => ({}))) as { delivered?: boolean }) : {}
    return { ok: res.ok, delivered: body.delivered }
}

interface DeviceSettings {
    hostAlerts: boolean | null
    loginAlerts: LoginAlertsMode | null
    badgeMode: BadgeMode | null
}

/**
 * この端末のホスト・監視の通知・ログイン通知・バッジの基準の設定。サーバーに記録が無い項目は null、
 * 読み取り自体に失敗したら全体が null
 */
async function fetchDeviceSettings(target: DeviceTarget): Promise<DeviceSettings | null> {
    const url = `/api/push-subscriptions?endpoint=${encodeURIComponent(endpointOf(target))}`
    const res = await fetch(url, { cache: "no-store" }).catch(() => null)
    if (!res?.ok) return null
    const body = (await res.json().catch(() => null)) as Partial<DeviceSettings> | null
    if (!body) return null
    return {
        hostAlerts: body.hostAlerts ?? null,
        loginAlerts: body.loginAlerts ?? null,
        badgeMode: body.badgeMode ?? null,
    }
}

function nativeTarget(status: NativePushStatus): DeviceTarget | null {
    return status.token
        ? { kind: "apns", token: status.token, environment: status.environment, previousToken: status.previousToken }
        : null
}

/** この端末の宛先。Web Pushは購読、アプリはSwift側が持つ端末トークンから作る */
async function currentTarget(native: boolean): Promise<DeviceTarget | null> {
    if (native) return nativeTarget(await nativePushBridge.status())
    // 準備に失敗したあとでも `ready` を待ち続けないよう、登録し直してから待つ（登録済みなら何もしない）
    await navigator.serviceWorker.register(SERVICE_WORKER_PATH)
    const registration = await navigator.serviceWorker.ready
    const subscription = await registration.pushManager.getSubscription()
    return subscription ? { kind: "web", subscription } : null
}

const LOGIN_ALERTS_OPTIONS: { value: LoginAlertsMode; label: string }[] = [
    { value: "new", label: "新しい接続元のみ" },
    { value: "always", label: "毎回" },
    { value: "off", label: "オフ" },
]

async function subscribe(publicKey: string): Promise<PushSubscription> {
    await navigator.serviceWorker.register(SERVICE_WORKER_PATH)
    const registration = await navigator.serviceWorker.ready
    const existing = await registration.pushManager.getSubscription()
    if (existing) return existing

    return registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: toApplicationServerKey(publicKey),
    })
}

export function UsageNotifications({ isAdmin = false, push }: { isAdmin?: boolean; push: PushAvailability }) {
    const { publicKey, apns } = push
    /** この端末の状態。確かめ終わるまで null */
    const [state, setState] = useState<NotifyState | null>(null)
    const lastState = useSyncExternalStore(subscribeNothing, readLastNotifyState, () => null)
    const [iosTab, setIosTab] = useState(false)
    /** アプリ内だが、ネイティブ通知を使えない（古いビルド・サーバー未設定） */
    const [nativeApp, setNativeApp] = useState(false)
    /** アプリ内で、APNsで受け取る（#763） */
    const [native, setNative] = useState(false)
    const [open, setOpen] = useState(false)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [hostAlerts, setHostAlerts] = useState<boolean | null>(null)
    const [loginAlerts, setLoginAlerts] = useState<LoginAlertsMode | null>(null)
    const [badgeMode, setBadgeMode] = useState<BadgeMode | null>(null)
    const [testResult, setTestResult] = useState<string | null>(null)
    const menu = useHeaderMenu()

    /**
     * アプリ内の登録（前面復帰・起動時の `syncNative`）と停止（`disable`）を1つずつ通す。
     * 並ぶとサーバーで停止の DELETE より後に登録の POST が処理され、止めた宛先が復活しうる
     */
    const nativeQueue = useRef<Promise<unknown>>(Promise.resolve())
    const runNativeExclusive = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
        const run = nativeQueue.current.then(task, task)
        nativeQueue.current = run.catch(() => undefined)
        return run
    }, [])

    const showSettings = useCallback((settings: DeviceSettings | null) => {
        setHostAlerts(settings?.hostAlerts ?? null)
        setLoginAlerts(settings?.loginAlerts ?? null)
        setBadgeMode(settings?.badgeMode ?? null)
        // バッジの同期（useIncidentBadgeSync）が読む基準を、サーバーの記録に揃える（#798）
        if (settings?.badgeMode) void saveBadgeMode(settings.badgeMode)
    }, [])

    const applySettings = useCallback(
        async (target: DeviceTarget) => showSettings(await fetchDeviceSettings(target)),
        [showSettings]
    )

    /** 起動時・前面復帰時の登録し直し（確認の通知は送らない）。画面に出す状態を返す */
    const reregister = useCallback(
        async (target: DeviceTarget) => {
            const registered = (await postDevice(target, false).catch(() => ({ ok: false }))).ok
            const settings = await fetchDeviceSettings(target)
            const next = reregisteredState(registered, settings)
            if (next === "granted") showSettings(settings)
            // 前の回の失敗の案内は、届くと分かった・確かめられない状態になったら消す
            setError((current) => (current === REGISTER_FAILED_MESSAGE ? null : current))
            if (next === "default") setError(REGISTER_FAILED_MESSAGE)
            return next
        },
        [showSettings]
    )

    /**
     * アプリ内の状態をSwift側から読み直す。受け取る設定で許可もあれば、サーバー側の記録が消えていても
     * 届くよう登録し直す（確認の通知は送らない）。設定アプリから戻ったときにも呼ばれる
     */
    const syncNative = useCallback(
        () =>
            runNativeExclusive(async () => {
                const status = await nativePushBridge.status()
                if (status.permission === "denied") {
                    setState("denied")
                    return
                }
                const target = nativeTarget(status)
                if (!status.enabled || status.permission !== "authorized" || !target) {
                    setState("default")
                    return
                }
                setState(await reregister(target))
            }),
        [reregister, runNativeExclusive]
    )

    // Service Workerを登録する。すでに許可済みの端末は、サーバー側の記録が
    // 消えていても届くよう、起動のたびに購読を登録し直す（確認の通知は送らない）。
    // この端末で通知を止めていれば登録し直さない（#806）
    useEffect(() => {
        let cancelled = false

        const init = async () => {
            if (isNativeIosApp() && apns && hasNativePushBridge()) {
                setNative(true)
                await syncNative()
                return
            }
            if (!publicKey) return

            if (isNativeIosApp() || !isPushSupported()) {
                setNativeApp(isNativeIosApp())
                setIosTab(isIosBrowserTab())
                setState("unsupported")
                return
            }

            await navigator.serviceWorker.register(SERVICE_WORKER_PATH)
            const permission = Notification.permission
            const stopped = isWebPushStopped()
            let registered: NotifyState | null = null
            if (stopped) {
                // 停止のときに解除しきれなかった購読が残っていれば、ここで解除する
                const registration = await navigator.serviceWorker.ready
                const leftover = await registration.pushManager.getSubscription()
                await leftover?.unsubscribe().catch(() => false)
            } else if (permission === "granted") {
                const subscription = await subscribe(publicKey)
                registered = await reregister({ kind: "web", subscription })
            }
            if (cancelled) return

            // 止めた端末は、許可が残っていても「オフ」
            setState(registered ?? (stopped && permission === "granted" ? "default" : permission))
        }

        init().catch((reason) => {
            console.error("通知の準備に失敗しました:", reason)
            if (!cancelled) setState((current) => current ?? "unknown")
        })
        return () => {
            cancelled = true
        }
    }, [apns, publicKey, reregister, syncNative])

    useEffect(() => {
        if (state && state !== "unknown") saveLastNotifyState(state)
    }, [state])

    // アプリが前面へ戻ったとき（設定アプリで通知を許可し直した後など）に、状態を読み直す
    useEffect(() => {
        if (!native) return
        const run = () => void syncNative().catch(() => undefined)
        window.addEventListener(NATIVE_PUSH_REFRESH_EVENT, run)
        return () => window.removeEventListener(NATIVE_PUSH_REFRESH_EVENT, run)
    }, [native, syncNative])

    const enable = useCallback(async () => {
        if (!native && !publicKey) return
        setBusy(true)
        setError(null)
        try {
            let target: DeviceTarget | null
            if (native) {
                const status = await nativePushBridge.enable()
                if (status.permission === "denied") {
                    setState("denied")
                    return
                }
                if (status.permission !== "authorized") return
                target = nativeTarget(status)
                if (!target) {
                    setError("端末の登録に失敗しました。通信状況を確かめて、もう一度押してください。")
                    return
                }
            } else {
                const permission = await Notification.requestPermission()
                // 許可されても、サーバーへの登録が済むまで「オン」にしない（失敗時に有効化ボタンを残す。#810）
                if (permission !== "granted" || !publicKey) {
                    setState(permission)
                    return
                }
                target = { kind: "web", subscription: await subscribe(publicKey) }
            }

            // 通知を止めるとサーバーの記録は消える。端末に残るバッジの基準を送り直して引き継ぐ
            const storedBadgeMode = await readStoredBadgeMode()
            if (!(await postDevice(target, true, { badgeMode: storedBadgeMode })).ok) {
                setError("サーバーへの登録に失敗しました。時間をおいてもう一度押してください。")
                return
            }
            if (!native) setWebPushStopped(false)
            // 画面に残る止める前の設定を、サーバーの記録に揃える
            await applySettings(target)
            setState("granted")
        } catch (reason) {
            console.error("通知をオンにできませんでした:", reason)
            setError("通知をオンにできませんでした。時間をおいてもう一度押してください。")
        } finally {
            setBusy(false)
        }
    }, [applySettings, native, publicKey])

    const toggleHostAlerts = useCallback(async () => {
        setBusy(true)
        setError(null)
        setTestResult(null)
        try {
            const target = await currentTarget(native)
            if (!target) return
            const next = hostAlerts === false
            if (!(await postDevice(target, false, { hostAlerts: next })).ok) {
                setError("設定を保存できませんでした。時間をおいてもう一度押してください。")
                return
            }
            setHostAlerts(next)
        } catch (reason) {
            console.error("ホスト通知の設定を変えられませんでした:", reason)
            setError("設定を保存できませんでした。")
        } finally {
            setBusy(false)
        }
    }, [hostAlerts, native])

    const changeLoginAlerts = useCallback(async (next: LoginAlertsMode) => {
        setBusy(true)
        setError(null)
        try {
            const target = await currentTarget(native)
            if (!target) return
            if (!(await postDevice(target, false, { loginAlerts: next })).ok) {
                setError("設定を保存できませんでした。時間をおいてもう一度押してください。")
                return
            }
            setLoginAlerts(next)
        } catch (reason) {
            console.error("ログイン通知の設定を変えられませんでした:", reason)
            setError("設定を保存できませんでした。")
        } finally {
            setBusy(false)
        }
    }, [native])

    const changeBadgeMode = useCallback(async (next: BadgeMode) => {
        setBusy(true)
        setError(null)
        try {
            const target = await currentTarget(native)
            if (!target) return
            if (!(await postDevice(target, false, { badgeMode: next })).ok) {
                setError("設定を保存できませんでした。時間をおいてもう一度押してください。")
                return
            }
            setBadgeMode(next)
            await saveBadgeMode(next)
        } catch (reason) {
            console.error("バッジの基準を変えられませんでした:", reason)
            setError("設定を保存できませんでした。")
        } finally {
            setBusy(false)
        }
    }, [native])

    const sendTest = useCallback(async () => {
        setBusy(true)
        setError(null)
        setTestResult(null)
        try {
            const target = await currentTarget(native)
            if (!target) return
            const result = await postDevice(target, false, { test: true })
            setTestResult(
                !result.ok
                    ? "テスト通知を送れませんでした。"
                    : result.delivered
                      ? "テスト通知を送りました。数秒で届きます。"
                      : "テスト通知が配信されませんでした。端末の通知設定を確認してください。"
            )
        } catch (reason) {
            console.error("テスト通知を送れませんでした:", reason)
            setError("テスト通知を送れませんでした。")
        } finally {
            setBusy(false)
        }
    }, [native])

    const focusMenuButton = menu?.focusMenuButton
    const closeModal = useCallback(() => {
        setOpen(false)
        focusMenuButton?.()
    }, [focusMenuButton])

    const disable = useCallback(async () => {
        setBusy(true)
        setError(null)
        try {
            await runNativeExclusive(async () => {
                const target = await currentTarget(native)
                if (target) {
                    const removed = await fetch("/api/push-subscriptions", {
                        method: "DELETE",
                        headers: { "Content-Type": "application/json", ...CSRF_HEADERS },
                        body: JSON.stringify({ endpoint: endpointOf(target) }),
                    })
                    // サーバーに宛先が残ると通知が届き続けるため、失敗したら端末側をオフにしない
                    if (!removed.ok) {
                        setError("通知をオフにできませんでした。時間をおいてもう一度押してください。")
                        return
                    }
                }
                // 「受け取らない設定」を端末に残す（OS・ブラウザの許可はそのままなので、起動時に登録し直さないように）
                if (native) await nativePushBridge.disable()
                else {
                    setWebPushStopped(true)
                    if (target?.kind === "web") await target.subscription.unsubscribe()
                }
                // 許可そのものはページから取り消せないため、次に押したときは確認なしで登録し直す
                setState("default")
            })
        } catch (reason) {
            console.error("通知をオフにできませんでした:", reason)
            setError("通知をオフにできませんでした。")
        } finally {
            setBusy(false)
        }
    }, [native, runNativeExclusive])

    const openSettings = useCallback(() => {
        void nativePushBridge.openSettings().catch(() => undefined)
    }, [])

    // APNsしか無いサーバーでは、アプリの中だと分かってから出す
    if (!publicKey && !native) return null

    const shownState = state ?? lastState
    const enabled = shownState === "granted"
    const Icon = shownState === null || enabled ? Bell : BellOff
    const stateLabel = shownState ? STATE_LABELS[shownState] : CHECKING_LABEL

    return (
        <div className="mt-1 border-t border-border pt-1">
            <button
                type="button"
                onClick={() => {
                    menu?.closeMenu()
                    setOpen(true)
                }}
                aria-haspopup="dialog"
                className={MENU_ITEM_CLASS}
            >
                <Icon
                    className={cn("size-3.5", enabled ? "text-primary" : "text-muted-foreground")}
                    aria-hidden
                />
                <span className="flex-1">通知</span>
                <span
                    className={cn(
                        "rounded-full px-2 py-px text-[11px] font-bold",
                        enabled ? "bg-primary/10 text-primary" : "font-normal text-muted-foreground"
                    )}
                >
                    {stateLabel}
                </span>
                <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden />
            </button>

            {open && (
                <NotificationSettingsModal
                    stateLabel={stateLabel}
                    enabled={enabled}
                    onClose={closeModal}
                >
{state === null && <p className="text-muted-foreground">通知の状態を確認しています…</p>}
            {state === "granted" && (
                <>
                    <p className="font-bold">通知は有効です</p>
                    <NotifyConditions />
                    <p className="text-muted-foreground">アプリを閉じていても届きます。</p>
                    <div className="flex items-center gap-2 rounded-md border border-border p-2">
                        <span className="flex-1">
                            <span className="font-bold">ホスト・監視の障害通知</span>
                            <span className="ml-1.5 text-muted-foreground">
                                {hostAlerts === false ? "オフ" : "オン"}
                            </span>
                        </span>
                        <Button variant="outline" size="sm" type="button" onClick={toggleHostAlerts} disabled={busy}>
                            {hostAlerts === false ? "オンにする" : "オフにする"}
                        </Button>
                    </div>
                    <BadgeModeSetting
                        mode={badgeMode ?? DEFAULT_BADGE_MODE}
                        onChange={changeBadgeMode}
                        disabled={busy}
                    />
                    {isAdmin && (
                        <div className="flex flex-col gap-1.5 rounded-md border border-border p-2">
                            <span>
                                <span className="font-bold">ログイン通知</span>
                                <span className="ml-1.5 text-muted-foreground">管理者の端末だけに届きます</span>
                            </span>
                            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="ログイン通知">
                                {LOGIN_ALERTS_OPTIONS.map((option) => (
                                    <Button
                                        key={option.value}
                                        variant={(loginAlerts ?? "new") === option.value ? "default" : "outline"}
                                        size="sm"
                                        type="button"
                                        role="radio"
                                        aria-checked={(loginAlerts ?? "new") === option.value}
                                        onClick={() => changeLoginAlerts(option.value)}
                                        disabled={busy}
                                    >
                                        {option.label}
                                    </Button>
                                ))}
                            </div>
                        </div>
                    )}
                    <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                        <Button variant="outline" size="sm" type="button" className="h-11 sm:h-8" onClick={sendTest} disabled={busy}>
                            テスト通知
                        </Button>
                        <Button variant="outline" size="sm" type="button" className="h-11 sm:h-8" onClick={disable} disabled={busy}>
                            この端末への通知を止める
                        </Button>
                    </div>
                </>
            )}
            {state === "default" && (
                <>
                    <p className="font-bold">通知をオンにしますか？</p>
                    <NotifyConditions />
                    <p className="text-muted-foreground">
                        アプリを閉じていてもこの端末へ通知します。次に出る確認で「許可」を選んでください。
                    </p>
                    <div className="flex flex-col sm:flex-row sm:justify-end">
                        <Button size="sm" type="button" className="h-11 sm:h-8" onClick={enable} disabled={busy}>
                            {busy ? "設定中…" : "通知をオンにする"}
                        </Button>
                    </div>
                </>
            )}
            {state === "unknown" && (
                <>
                    <p className="font-bold">通知の状態を確認できません</p>
                    <p className="text-muted-foreground">
                        確認の途中で失敗しました。以前の登録が残っていれば、通知は届き続けます。
                    </p>
                    <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                        <Button variant="outline" size="sm" type="button" className="h-11 sm:h-8" onClick={disable} disabled={busy}>
                            この端末への通知を止める
                        </Button>
                        <Button size="sm" type="button" className="h-11 sm:h-8" onClick={enable} disabled={busy}>
                            {busy ? "設定中…" : "通知をオンにし直す"}
                        </Button>
                    </div>
                </>
            )}
            {state === "denied" && (
                <>
                    <p className="font-bold">通知がブロックされています</p>
                    {native ? (
                        <>
                            <p className="text-muted-foreground">
                                以前「許可しない」を選んだため、ここからは許可を求められません。iPhoneの設定でStatusHubの通知を許可してから戻ってください。
                            </p>
                            <div className="flex flex-col sm:flex-row sm:justify-end">
                                <Button size="sm" type="button" className="h-11 sm:h-8" onClick={openSettings}>
                                    設定を開く
                                </Button>
                            </div>
                        </>
                    ) : (
                        <p className="text-muted-foreground">
                            以前「許可しない」を選んだため、ここからは許可を求められません。端末（またはブラウザ）の設定で、このサイトの通知を許可してから開き直してください。
                        </p>
                    )}
                </>
            )}
            {state === "unsupported" && (
                <>
                    <p className="font-bold">この開き方では通知を受け取れません</p>
                    <p className="text-muted-foreground">
                        {nativeApp
                            ? "このバージョンのStatusHubアプリでは通知を受け取れません。アプリを最新版に更新するか、Safariで開き、共有メニューの「ホーム画面に追加」から追加したアプリで通知をオンにしてください。"
                            : iosTab
                            ? "iPhone・iPadでは、共有メニューの「ホーム画面に追加」から追加したアプリで開くと使えます。"
                            : "このブラウザはプッシュ通知に対応していません。"}
                    </p>
                </>
            )}
            {testResult && <p className="text-muted-foreground">{testResult}</p>}
            {state === "granted" && <BadgeNotes native={native} />}
            {error && <p className="text-destructive">{error}</p>}
                </NotificationSettingsModal>
            )}
        </div>
    )
}

/**
 * 通知設定のモーダル（#503）。スマホ幅は全画面、sm以上は中央のダイアログ。
 * メニューのパネルは transform を持つ祖先の中にあり `fixed` が画面基準にならないため、body 直下へ portal で出す。
 * 閉じたときのフォーカスは、非表示になった「通知」行ではなく呼び出し側（メニューボタン）へ戻す。
 */
function NotificationSettingsModal({
    stateLabel,
    enabled,
    onClose,
    children,
}: {
    stateLabel: string
    enabled: boolean
    onClose: () => void
    children: React.ReactNode
}) {
    const closeRef = useRef<HTMLButtonElement>(null)
    const titleId = useId()

    useEffect(() => {
        const previousOverflow = document.body.style.overflow
        document.body.style.overflow = "hidden"
        closeRef.current?.focus()

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose()
        }
        document.addEventListener("keydown", onKeyDown)
        return () => {
            document.removeEventListener("keydown", onKeyDown)
            document.body.style.overflow = previousOverflow
        }
    }, [onClose])

    return createPortal(
        <div className="fixed inset-0 z-[60] bg-black/60 sm:flex sm:items-center sm:justify-center sm:p-5" onClick={onClose}>
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                onClick={(event) => event.stopPropagation()}
                className="flex h-dvh w-full flex-col bg-popover text-popover-foreground sm:h-auto sm:max-h-[min(86dvh,760px)] sm:max-w-[520px] sm:rounded-2xl sm:border sm:border-border sm:shadow-2xl"
            >
                <div className="flex shrink-0 items-center gap-2.5 border-b border-border px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
                    <h2 id={titleId} className="flex-1 text-base font-bold">
                        通知
                    </h2>
                    <span
                        className={cn(
                            "rounded-full px-2 py-px text-[11px] font-bold",
                            enabled ? "bg-primary/10 text-primary" : "font-normal text-muted-foreground"
                        )}
                    >
                        {stateLabel}
                    </span>
                    <button
                        ref={closeRef}
                        type="button"
                        onClick={onClose}
                        aria-label="閉じる"
                        className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                    >
                        <X className="size-4" aria-hidden />
                    </button>
                </div>
                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4 text-sm">
                    {children}
                </div>
            </div>
        </div>,
        document.body
    )
}

/**
 * ホーム画面のバッジに出す件数の基準（#798）。端末ごとの設定で、右にいまの基準で数えた件数を出す。
 * 件数は開いたときの `GET /api/incidents` から数える（バッジの同期と同じ値）
 */
function BadgeModeSetting({
    mode,
    onChange,
    disabled,
}: {
    mode: BadgeMode
    onChange: (mode: BadgeMode) => void
    disabled: boolean
}) {
    const [snapshot, setSnapshot] = useState<IncidentSnapshot | null>(null)
    const labelId = useId()

    useEffect(() => {
        let cancelled = false
        void fetch("/api/incidents", { cache: "no-store" })
            .then((res) => (res.ok ? (res.json() as Promise<IncidentSnapshot>) : null))
            .catch(() => null)
            .then((next) => {
                if (!cancelled && next) setSnapshot(next)
            })
        return () => {
            cancelled = true
        }
    }, [])

    const selected = BADGE_MODE_OPTIONS.find((option) => option.value === mode) ?? BADGE_MODE_OPTIONS[0]
    const count = snapshot ? countForBadge(snapshot.incidents, mode) : null

    return (
        <div className="flex flex-col gap-1.5 rounded-md border border-border p-2">
            <div className="flex items-center gap-2">
                <span className="flex-1">
                    <span id={labelId} className="font-bold">
                        ホーム画面のバッジ
                    </span>
                    <span className="ml-1.5 text-muted-foreground">この端末だけの設定</span>
                </span>
                {count !== null && mode !== "off" && (
                    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        いま
                        <span
                            className={cn(
                                "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold",
                                count > 0 ? "bg-destructive text-white" : "bg-muted text-muted-foreground"
                            )}
                        >
                            {count}
                        </span>
                    </span>
                )}
            </div>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-labelledby={labelId}>
                {BADGE_MODE_OPTIONS.map((option) => (
                    <Button
                        key={option.value}
                        variant={mode === option.value ? "default" : "outline"}
                        size="sm"
                        type="button"
                        role="radio"
                        aria-checked={mode === option.value}
                        onClick={() => onChange(option.value)}
                        disabled={disabled}
                    >
                        {option.label}
                    </Button>
                ))}
            </div>
            <p className="text-xs text-muted-foreground">{selected.description}</p>
        </div>
    )
}

function BadgeNotes({ native }: { native: boolean }) {
    return (
        <p className="text-muted-foreground">
            {native
                ? "アプリのアイコンには、「ホーム画面のバッジ」で選んだ基準の未解消エラーの件数を、通知が届いたときとアプリを開いたときに表示します。"
                : "ホーム画面のアイコンには、「ホーム画面のバッジ」で選んだ基準の未解消エラーの件数を表示します（iOS 16.4以降のホーム画面に追加したアプリ）。"}
            通知やバッジは端末の設定でオフにされていると出ません。
        </p>
    )
}

function NotifyConditions() {
    return (
        <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
            <li>ホストの受信が5分途絶えた・再開した・再起動した</li>
            <li>Claude 5時間枠が90%以上</li>
            <li>週間枠（Claude・ChatGPT）が95%以上</li>
            <li>上記の枠が100%に到達</li>
            <li>定期ジョブの異常（ホスト・監視の障害通知がオンの端末）</li>
            <li>再ログインが必要になる前のお知らせ（同じく、管理者の端末）</li>
        </ul>
    )
}
