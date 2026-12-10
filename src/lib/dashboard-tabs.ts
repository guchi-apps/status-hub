/**
 * ダッシュボード上段のタブ（並び順どおり）。概要タブのカードもこの順に並べる（#826）。
 * AIDEはAIDEへの接続設定がある環境でだけ出す
 */
export const TAB_IDS = ["overview", "hosts", "ai", "apps", "tmux", "monitors", "aide"] as const

export type TabId = (typeof TAB_IDS)[number]

export const TAB_LABELS: Record<TabId, string> = {
    overview: "概要",
    hosts: "ホスト",
    ai: "AI",
    apps: "アプリ",
    tmux: "tmux",
    monitors: "監視",
    aide: "AIDE",
}

/**
 * `?tab=`・Service Workerのメッセージ・端末に保存した選択から、開くタブを決める。
 * 旧「利用枠」の `usage` は「AI」と読み替える（#825）。利用枠の通知と配布済みのiOSウィジェットが
 * `?tab=usage` を使い続けるため、この読み替えは消さない。知らない値は null。
 */
export function resolveTabId(value: unknown): TabId | null {
    const id = value === "usage" ? "ai" : value
    return TAB_IDS.find((tab) => tab === id) ?? null
}
