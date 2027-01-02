import { readHostSnapshots } from "@/lib/host-stats/store"
import { parseAntigravity } from "@/lib/host-stats/antigravity"
import type { AiAntigravityUsage } from "@/types/ai-usage"
import type { HostAntigravity } from "@/types/host-stats"

const MAX_AGE_MS = 15 * 60 * 1000
const MAX_FUTURE_MS = 60 * 1000

/** CLIはプラン名を返さないため手で持つ。契約を変えたら直す */
const PLAN = "Pro"

/** CLIが返す枠の名前（5時間は "5h"）。ここに無い名前は長さを推測しない */
const WINDOWS: Record<string, { label: string; seconds: number }> = {
    "5h": { label: "5時間", seconds: 5 * 60 * 60 },
    five_hour: { label: "5時間", seconds: 5 * 60 * 60 },
    weekly: { label: "週間", seconds: 7 * 24 * 60 * 60 },
}

export function toAntigravityUsage(data: HostAntigravity, now: number): AiAntigravityUsage {
    const base = { id: "antigravity" as const, name: "Antigravity", plan: PLAN, observedAt: data.observedAt }
    const failed = (reason: string): AiAntigravityUsage => ({
        ...base,
        status: "error",
        message: `${reason}（最終確認: ${new Date(data.observedAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}）`,
        windows: [],
    })

    const age = now - Date.parse(data.observedAt)
    if (!Number.isFinite(age) || age < -MAX_FUTURE_MS || age > MAX_AGE_MS) {
        return failed("利用枠の情報が古いか、観測時刻が正しくありません")
    }
    if (data.status !== "ok") return failed("利用枠を取得できません")

    // 使っているのはGeminiの枠だけ。名前が変わって見つからないときは、全部をモデル群の名前付きで出す
    const gemini = data.windows.filter((item) => /gemini/i.test(item.group))
    const shown = gemini.length > 0 ? gemini : data.windows
    const showGroup = new Set(shown.map((item) => item.group)).size > 1

    return {
        ...base,
        status: "ok",
        windows: shown
            .map((item) => ({
                label: WINDOWS[item.window]?.label ?? item.window,
                ...(showGroup ? { note: item.group } : {}),
                usedPercent: Math.round((1 - item.remaining) * 1000) / 10,
                resetsAt: item.resetsAt,
                windowSeconds: WINDOWS[item.window]?.seconds ?? null,
            }))
            // 他の提供元と同じく短い枠を先に出す
            .sort((x, y) => (x.windowSeconds ?? Infinity) - (y.windowSeconds ?? Infinity)),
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
