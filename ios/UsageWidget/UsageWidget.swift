import SwiftUI
import WidgetKit

/// AI利用枠のウィジェット（#778）。Claude・ChatGPTの5時間枠と週間枠を、使用量と時間の進捗を重ねたゲージで並べる。
/// 読み方は `UsageWidgetViews.swift` の冒頭を参照
@main
struct UsageWidgetBundle: WidgetBundle {
    var body: some Widget {
        AIUsageWidget()
        HostStatusWidget()
    }
}

struct AIUsageWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "AIUsage", provider: UsageProvider()) { entry in
            UsageWidgetRoot(entry: entry)
        }
        .configurationDisplayName("AI利用枠")
        .description("ClaudeとChatGPTの5時間枠・週間枠の使用量と、枠の経過を表示します")
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .systemSmall, .systemMedium])
    }
}

struct UsageProvider: TimelineProvider {
    /// 次の取得を頼む間隔。実際の間隔はiOSが決める（目安）
    private static let refreshInterval: TimeInterval = 30 * 60
    /// 取得の間も目盛りを進めるため、この間隔でエントリを並べる
    private static let entryStep: TimeInterval = 10 * 60

    func placeholder(in context: Context) -> UsageEntry {
        UsageEntry(date: Date(), state: .loaded(.sample()))
    }

    func getSnapshot(in context: Context, completion: @escaping (UsageEntry) -> Void) {
        if context.isPreview {
            completion(placeholder(in: context))
            return
        }
        Task { completion(await Self.load(now: Date())) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<UsageEntry>) -> Void) {
        Task {
            let now = Date()
            let entry = await Self.load(now: now)
            let count = Int(Self.refreshInterval / Self.entryStep)
            let entries = (0..<count).map { step in
                UsageEntry(date: now.addingTimeInterval(Double(step) * Self.entryStep), state: entry.state)
            }
            completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(Self.refreshInterval))))
        }
    }

    static func load(now: Date) async -> UsageEntry {
        guard let token = WidgetSessionStore.load() else {
            UsageSnapshotCache.clear()
            return UsageEntry(date: now, state: .needsLogin)
        }
        do {
            let snapshot = try await UsageAPI.fetch(token: token)
            UsageSnapshotCache.save(snapshot)
            return UsageEntry(date: now, state: .loaded(snapshot))
        } catch UsageAPIError.unauthorized {
            // 失効・取り消し。捨てておけば、アプリを開いたときに発行し直される
            // 取得中に新しいトークンが保存されていたら、それは消さない
            WidgetSessionStore.clear(ifTokenIs: token)
            if WidgetSessionStore.load() == nil {
                UsageSnapshotCache.clear()
                return UsageEntry(date: now, state: .needsLogin)
            }
            if let cached = UsageSnapshotCache.load() { return UsageEntry(date: now, state: .loaded(cached)) }
            return UsageEntry(date: now, state: .unavailable)
        } catch {
            // 通信できないときは前回の値を出す（古ければ薄くなる）
            if let cached = UsageSnapshotCache.load() { return UsageEntry(date: now, state: .loaded(cached)) }
            return UsageEntry(date: now, state: .unavailable)
        }
    }
}

/// ロック画面は透過、ホーム画面は端末の外観に合わせた背景
struct UsageWidgetRoot: View {
    let entry: UsageEntry
    @Environment(\.widgetFamily) private var family

    private var isLockScreen: Bool { family == .accessoryCircular || family == .accessoryRectangular }

    var body: some View {
        UsageWidgetView(entry: entry, family: family)
            .containerBackground(for: .widget) {
                if isLockScreen { Color.clear } else { Color(.systemBackground) }
            }
            .widgetURL(WidgetConfig.openURL)
    }
}
