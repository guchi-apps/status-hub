import SwiftUI
import WidgetKit

/// ホスト状況のウィジェット（#784）。Web版の概要タブと同じ、4ホスト×4指標（CPU・MEMORY・SWAP・DISK）を
/// 大サイズ（4×4）に並べる。表示は `HostWidgetViews.swift`。取得は `UsageWidget` と同じウィジェット用トークンで
/// `GET /api/widget/hosts` を読む
struct HostStatusWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "HostStatus", provider: HostProvider()) { entry in
            HostWidgetView(entry: entry)
                .containerBackground(for: .widget) { Color(.systemBackground) }
                .widgetURL(WidgetConfig.hostsURL)
        }
        .configurationDisplayName("ホスト状況")
        .description("VPS・DeskMini・Mac mini・Pi Zero Wの CPU・メモリ・Swap・ディスクの使用率を表示します")
        .supportedFamilies([.systemLarge])
    }
}

struct HostProvider: TimelineProvider {
    /// 次の取得を頼む間隔。実際の間隔はiOSが決める（目安）
    private static let refreshInterval: TimeInterval = 15 * 60

    func placeholder(in context: Context) -> HostWidgetEntry {
        HostWidgetEntry(date: Date(), state: .loaded(.sample()))
    }

    func getSnapshot(in context: Context, completion: @escaping (HostWidgetEntry) -> Void) {
        if context.isPreview {
            completion(placeholder(in: context))
            return
        }
        Task { completion(await Self.load(now: Date())) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<HostWidgetEntry>) -> Void) {
        Task {
            let now = Date()
            let entry = await Self.load(now: now)
            completion(Timeline(entries: [entry], policy: .after(now.addingTimeInterval(Self.refreshInterval))))
        }
    }

    static func load(now: Date) async -> HostWidgetEntry {
        guard let token = WidgetSessionStore.load() else {
            HostSnapshotCache.clear()
            return HostWidgetEntry(date: now, state: .needsLogin)
        }
        do {
            let snapshot = try await HostAPI.fetch(token: token)
            HostSnapshotCache.save(snapshot)
            return HostWidgetEntry(date: now, state: .loaded(snapshot))
        } catch UsageAPIError.unauthorized {
            // 失効・取り消し。取得に使ったトークンがいまの保存値と同じときだけ捨てる
            // （取得中にアプリが新しいトークンを保存していたら残し、「要ログイン」は出さない）
            WidgetSessionStore.clear(ifTokenIs: token)
            if WidgetSessionStore.load() == nil {
                HostSnapshotCache.clear()
                return HostWidgetEntry(date: now, state: .needsLogin)
            }
            if let cached = HostSnapshotCache.load() { return HostWidgetEntry(date: now, state: .loaded(cached)) }
            return HostWidgetEntry(date: now, state: .unavailable)
        } catch {
            // 通信できないときは前回の値を出す（古ければ薄くなる）
            if let cached = HostSnapshotCache.load() { return HostWidgetEntry(date: now, state: .loaded(cached)) }
            return HostWidgetEntry(date: now, state: .unavailable)
        }
    }
}
