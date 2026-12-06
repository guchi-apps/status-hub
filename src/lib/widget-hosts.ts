import type { HostMemoryPressure, HostStatsHostView } from "@/types/host-stats"

/**
 * iOSウィジェット（`ios/UsageWidget/HostWidget*.swift`。#784）が描く、ホストごとの使用率。
 * `GET /api/widget/hosts` の応答の形で、Swift側は `ios/Shared/HostSnapshot.swift` が写している。
 * 時刻はepoch ms。パス・プロセス・サービスなど、使用率以外は含めない。
 */

export interface WidgetHost {
    id: string
    /** 画面と同じ表示名 */
    label: string
    /** ホスト名（見出しの補足） */
    hostname: string
    online: boolean
    /** 最終受信（epoch ms） */
    receivedAt: number
    /** 使用率(0-100)。オフライン時も最後の値を持つ（表示側で薄くする）。取れていなければnull */
    cpu: number | null
    memory: number | null
    /** Swapが無いホストはnull */
    swap: number | null
    /** 使用率が最も高いディスク */
    disk: number | null
    /** macOSのメモリ圧迫。届いたホストはSwapの色をこれで決める（画面の `getSwapColor` と同じ） */
    memoryPressure: HostMemoryPressure | null
}

export interface WidgetHostsResponse {
    hosts: WidgetHost[]
    /** 応答を作った時刻（epoch ms） */
    fetchedAt: number
}

function percent(value: number | undefined): number | null {
    return typeof value === "number" && Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : null
}

/** 並び順は呼び出し側で決めたものをそのまま使う（`sortHostsByDisplayOrder`） */
export function toWidgetHosts(views: HostStatsHostView[], now: number): WidgetHostsResponse {
    const hosts = views.map((view): WidgetHost => {
        const { latest } = view
        const disk = latest.disks.reduce<number | null>((worst, entry) => {
            const value = percent(entry.usedPercent)
            return value !== null && (worst === null || value > worst) ? value : worst
        }, null)
        return {
            id: view.id,
            label: view.label,
            hostname: latest.hostname,
            online: view.online,
            receivedAt: new Date(latest.receivedAt).getTime(),
            cpu: percent(latest.cpuPercent),
            memory: percent(latest.memory.usedPercent),
            swap: percent(latest.swap?.usedPercent),
            disk,
            memoryPressure: latest.memoryPressure ?? null,
        }
    })
    return { hosts, fetchedAt: now }
}
