import type { AiProviderId, AiUsageSnapshot, AiUsageWindow } from "@/types/ai-usage"
import { findWindow, type HeldWindows, type QuotaSlot } from "@/lib/pi-ai-quota"

/**
 * iOSウィジェット（`ios/UsageWidget/`。#778）が描く、Claude・ChatGPTの5時間枠と週間枠。
 * `GET /api/widget/usage` の応答の形で、Swift側は `ios/Shared/UsageSnapshot.swift` が写している。
 * 時刻はすべてepoch ms。金額・クレジット・履歴・プラン名は含めない。
 */

export interface WidgetSlot {
    id: "claude_5h" | "claude_7d" | "chatgpt_5h" | "chatgpt_7d"
    provider: "claude" | "chatgpt"
    /** 画面の中央に出す枠名 */
    kind: "5h" | "week"
    /** 使用率(0-100)。取れていなければnull */
    usedPercent: number | null
    /** リセット時刻。取れていなければnull */
    resetsAt: number | null
    /** 枠の長さ。開始時刻は `resetsAt - durationMs` */
    durationMs: number
    /** 提供元の取得に失敗し、直前の値を出しているか */
    stale: boolean
}

export interface WidgetUsageResponse {
    slots: WidgetSlot[]
    /** スナップショットの取得時刻（提供元のうち最古） */
    fetchedAt: number
}

interface WidgetSlotDefinition extends QuotaSlot {
    id: WidgetSlot["id"]
    provider: WidgetSlot["provider"]
    kind: WidgetSlot["kind"]
}

const FIVE_HOURS = 18_000
const WEEK = 604_800

/**
 * 拾う枠。`label` は週間枠が複数ある提供元で重なるため、`windowSeconds` と `note` で決める
 * （`pi-ai-quota.ts` の `findWindow`）。ChatGPTの5時間枠はPi向けでは対象外だが、ここでは出す。
 */
export const WIDGET_SLOTS: WidgetSlotDefinition[] = [
    { id: "claude_5h", label: "Claude 5h", provider: "claude", kind: "5h", windowSeconds: FIVE_HOURS },
    { id: "claude_7d", label: "Claude 7d", provider: "claude", kind: "week", windowSeconds: WEEK },
    { id: "chatgpt_5h", label: "ChatGPT 5h", provider: "chatgpt", kind: "5h", windowSeconds: FIVE_HOURS },
    { id: "chatgpt_7d", label: "ChatGPT 7d", provider: "chatgpt", kind: "week", windowSeconds: WEEK },
]

const held: HeldWindows = new Map()

/**
 * `getAiUsageSnapshot()` の結果からウィジェット向けの枠を組み立てる。
 * 提供元の取得に失敗した回は、その提供元の最後の成功値で埋めて `stale` を立てる（`toPiAiQuota` と同じ方針）。
 * 一度も取れていない枠は外さず、値をnullにする（0%と誤解させない）。
 */
export function toWidgetUsage(snapshot: AiUsageSnapshot, store: HeldWindows = held): WidgetUsageResponse {
    for (const provider of snapshot.providers) {
        if (provider.status === "ok") store.set(provider.id, provider.windows)
    }

    const slots = WIDGET_SLOTS.map((slot): WidgetSlot => {
        const provider = snapshot.providers.find((entry) => entry.id === slot.provider)
        const fresh = provider?.status === "ok"
        const windows: AiUsageWindow[] | undefined = fresh ? provider.windows : store.get(slot.provider as AiProviderId)
        const window = windows ? findWindow(windows, slot) : undefined
        const resetsAt = window?.resetsAt ? Date.parse(window.resetsAt) : NaN
        return {
            id: slot.id,
            provider: slot.provider,
            kind: slot.kind,
            usedPercent: window ? Math.min(100, Math.max(0, Math.round(window.usedPercent))) : null,
            resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
            durationMs: slot.windowSeconds * 1000,
            stale: Boolean(window) && !fresh,
        }
    })

    return { slots, fetchedAt: Date.parse(snapshot.fetchedAt) || Date.now() }
}
