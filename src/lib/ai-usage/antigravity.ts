import { readHostSnapshots } from "@/lib/host-stats/store"
import { parseAntigravity } from "@/lib/host-stats/antigravity"
import type { AiAntigravityUsage } from "@/types/ai-usage"
import type { HostAntigravity } from "@/types/host-stats"

const MAX_AGE_MS = 15 * 60 * 1000
const MAX_FUTURE_MS = 60 * 1000

export function toAntigravityUsage(data: HostAntigravity, now: number): AiAntigravityUsage {
    const age = now - Date.parse(data.observedAt)
    if (!Number.isFinite(age) || age < -MAX_FUTURE_MS || age > MAX_AGE_MS) {
        return { status: "error", message: "利用枠の情報が古いか、観測時刻が正しくありません", observedAt: data.observedAt, windows: [] }
    }
    if (data.status !== "ok") return { status: "error", message: "利用枠を取得できません", observedAt: data.observedAt, windows: [] }
    return {
        status: "ok", observedAt: data.observedAt,
        windows: data.windows.map((item) => ({
            label: item.window === "weekly" ? "週間" : item.window === "five_hour" ? "5時間" : item.window,
            note: item.group,
            usedPercent: Math.round((1 - item.remaining) * 1000) / 10,
            resetsAt: item.resetsAt,
            windowSeconds: null,
        })),
    }
}

/** 観測が複数ある場合は、未来に大きくずれていない最新の観測を採用する。 */
export async function getAntigravityUsage(now = Date.now()): Promise<AiAntigravityUsage | undefined> {
    const observations = (await readHostSnapshots()).flatMap((host) => {
        const parsed = parseAntigravity(host.antigravity)
        return parsed ? [parsed] : []
    })
    if (!observations.length) return undefined
    const eligible = observations.filter((item) => Date.parse(item.observedAt) <= now + MAX_FUTURE_MS)
    const selected = (eligible.length ? eligible : observations).sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))[0]
    return toAntigravityUsage(selected, now)
}
