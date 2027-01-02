import type { HostAntigravity } from "@/types/host-stats"

/** ホストが送る値だけを採用し、形が違う場合は取得失敗として扱う。 */
export function parseAntigravity(value: unknown): HostAntigravity | undefined {
    if (value === undefined || value === null) return undefined
    if (typeof value !== "object" || Array.isArray(value)) return undefined
    const raw = value as Record<string, unknown>
    if (typeof raw.observedAt !== "string" || !Number.isFinite(Date.parse(raw.observedAt))) return undefined
    const failed: HostAntigravity = { observedAt: raw.observedAt, status: "error", windows: [] }
    if (raw.status !== "ok" || !Array.isArray(raw.windows) || raw.windows.length === 0 || raw.windows.length > 30) return failed
    const windows: HostAntigravity["windows"] = []
    for (const item of raw.windows) {
        if (!item || typeof item !== "object" || Array.isArray(item)) return failed
        const entry = item as Record<string, unknown>
        // 一度も使っていない枠はリセット時刻を持たない
        const resetsAt = entry.resetsAt ?? null
        if (typeof entry.group !== "string" || !entry.group.trim() || entry.group.length > 120 ||
            typeof entry.window !== "string" || !entry.window.trim() || entry.window.length > 120 ||
            typeof entry.remaining !== "number" || !Number.isFinite(entry.remaining) || entry.remaining < 0 || entry.remaining > 1 ||
            (resetsAt !== null && (typeof resetsAt !== "string" || !Number.isFinite(Date.parse(resetsAt))))) return failed
        windows.push({ group: entry.group, window: entry.window, remaining: entry.remaining, resetsAt })
    }
    return { observedAt: raw.observedAt, status: "ok", windows }
}
