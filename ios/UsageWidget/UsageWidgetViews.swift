import SwiftUI
import WidgetKit

// ロック画面・ホーム画面ウィジェット（#778）の表示部分。`UsageWidget.swift`（Widget・TimelineProvider・@main）と
// 分けてあるのは、Macでウィジェットを画像へ書き出すテスト（`ios/SnapshotTests`。issue-deckの「iOS拡張」画面が使う）からも
// このファイルだけをコンパイルして同じビューを描くため。ビューはサイズ（`WidgetFamily`）を引数で受け、環境値に頼らない。
//
// 読み方: 下に隙間のある弧（左下が0%・右下が100%）。明るい弧が使用量、弧を横切る短い目盛りが枠の経過（時間の進捗）。
// 弧の先端が目盛りを越えていれば、時間より速く使っている。中央は枠名（5h／週）、下は提供元名。
// ロック画面は白の濃淡だけで描かれるため、色ではなく濃淡で区別する

struct UsageEntry: TimelineEntry {
    enum State: Equatable {
        case loaded(UsageSnapshot)
        /// ウィジェット用トークンが無い・失効した。アプリを開けば発行し直される
        case needsLogin
        /// 一度も取れておらず、いまも取れない
        case unavailable
    }

    var date: Date
    var state: State
}

/// 見本データ。ウィジェットギャラリーのプレースホルダーと画像書き出しで使う
extension UsageSnapshot {
    static func sample(now: Date = Date()) -> UsageSnapshot {
        func slot(_ id: UsageSlot.ID, _ provider: UsageSlot.Provider, _ kind: UsageSlot.Kind,
                  used: Double, remaining: TimeInterval, duration: TimeInterval) -> UsageSlot {
            UsageSlot(id: id, provider: provider, kind: kind, usedPercent: used,
                      resetsAt: (now.timeIntervalSince1970 + remaining) * 1000,
                      durationMs: duration * 1000, stale: false)
        }
        let hour: TimeInterval = 3_600
        let day: TimeInterval = 86_400
        return UsageSnapshot(
            slots: [
                slot(.claude5h, .claude, .fiveHour, used: 42, remaining: 2 * hour, duration: 5 * hour),
                slot(.claude7d, .claude, .week, used: 63, remaining: 4 * day, duration: 7 * day),
                slot(.chatgpt5h, .chatgpt, .fiveHour, used: 18, remaining: 3 * hour, duration: 5 * hour),
                slot(.chatgpt7d, .chatgpt, .week, used: 28, remaining: 3 * day, duration: 7 * day),
            ],
            fetchedAt: now.timeIntervalSince1970 * 1000
        )
    }
}

struct UsageWidgetView: View {
    let entry: UsageEntry
    /// 表示するサイズ。環境値（`widgetFamily`）は外から差し替えられないので、画像の書き出しでも同じビューを描けるよう
    /// 引数で受ける。ウィジェットとしては`UsageWidgetRoot`が環境値を読んで渡す
    let family: WidgetFamily

    var body: some View {
        switch entry.state {
        case .loaded(let snapshot):
            loaded(snapshot)
        case .needsLogin:
            message("StatusHubを開くと表示されます")
        case .unavailable:
            message("利用状況を取得できません")
        }
    }

    @ViewBuilder
    private func loaded(_ snapshot: UsageSnapshot) -> some View {
        switch family {
        case .accessoryCircular:
            // 丸型は1つだけ。いちばん気にするClaudeの週間枠
            UsageGauge(slot: snapshot.slot(.claude7d), now: entry.date, snapshotOld: isOld(snapshot), diameter: 52, showsProvider: false)
        case .accessoryRectangular:
            HStack(spacing: 4) {
                ForEach(Self.order, id: \.self) { id in
                    UsageGauge(slot: snapshot.slot(id), now: entry.date, snapshotOld: isOld(snapshot), diameter: 34, showsProvider: true)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .systemSmall:
            VStack(spacing: 6) {
                HStack(spacing: 10) { gauges(snapshot, ids: [.claude5h, .claude7d], diameter: 52) }
                HStack(spacing: 10) { gauges(snapshot, ids: [.chatgpt5h, .chatgpt7d], diameter: 52) }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        default:
            HStack(spacing: 8) {
                ForEach(Self.order, id: \.self) { id in
                    UsageGauge(slot: snapshot.slot(id), now: entry.date, snapshotOld: isOld(snapshot), diameter: 62, showsProvider: true, showsDetail: true)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /// 最後に取れてから`staleAfter`以上たっている
    private func isOld(_ snapshot: UsageSnapshot) -> Bool {
        entry.date.timeIntervalSince1970 - snapshot.fetchedAt / 1000 > UsageSlot.staleAfter
    }

    /// 表示順。Claudeの5時間・週間、ChatGPTの5時間・週間
    static let order: [UsageSlot.ID] = [.claude5h, .claude7d, .chatgpt5h, .chatgpt7d]

    @ViewBuilder
    private func gauges(_ snapshot: UsageSnapshot, ids: [UsageSlot.ID], diameter: CGFloat) -> some View {
        ForEach(ids, id: \.self) { id in
            UsageGauge(slot: snapshot.slot(id), now: entry.date, snapshotOld: isOld(snapshot), diameter: diameter, showsProvider: false)
        }
    }

    private func message(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("AI利用枠").font(.system(size: 12, weight: .semibold))
            Text(text).font(.system(size: 11)).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

/// 1つの枠のゲージ。弧は左下（0%）から時計回りに270度で、下に隙間がある
struct UsageGauge: View {
    /// 弧が占める割合（270度 / 360度）
    private static let span = 0.75
    /// 弧の開始位置（真上を0度とした時計回りで、左下の225度。`Circle().trim` は右（3時）から始まるので135度回す）
    private static let startRotation = 135.0

    let slot: UsageSlot?
    let now: Date
    /// スナップショット全体が古い（端末が長くオフラインなど）。サーバーの`stale`とは別に薄く出す
    var snapshotOld = false
    let diameter: CGFloat
    var showsProvider: Bool
    /// 使用率と「あとN日」を弧の下に添える
    var showsDetail = false

    private var used: Double? { slot?.used(at: now) }
    private var elapsed: Double? { slot.flatMap { $0.isExpired(at: now) ? nil : $0.elapsedPercent(at: now) } }
    private var thickness: CGFloat { max(4, diameter * 0.1) }
    private var isDim: Bool { slot.map { $0.stale || snapshotOld } ?? true }

    var body: some View {
        VStack(spacing: 2) {
            ZStack {
                arc(to: Self.span).stroke(Color.primary.opacity(0.22), style: StrokeStyle(lineWidth: thickness, lineCap: .round))
                if let used {
                    arc(to: Self.span * min(100, max(0, used)) / 100)
                        .stroke(Color.primary, style: StrokeStyle(lineWidth: thickness, lineCap: .round))
                }
                if let elapsed {
                    // 目盛り。弧の上を横切る短い線で、枠の経過の位置に立てる
                    ZStack {
                        Capsule()
                            .frame(width: max(2, thickness * 0.45), height: thickness + 6)
                            .offset(y: -(diameter - thickness) / 2)
                    }
                    .frame(width: diameter, height: diameter)
                    .rotationEffect(.degrees(-135 + 270 * elapsed / 100))
                    .foregroundStyle(Color.primary)
                    .shadow(color: .black.opacity(0.35), radius: 0.5)
                }
                Text(slot?.kind.label ?? "—")
                    .font(.system(size: diameter * 0.3, weight: .bold))
                    .minimumScaleFactor(0.6)
            }
            .frame(width: diameter, height: diameter)

            if showsProvider, let slot {
                Text(slot.provider.shortName).font(.system(size: 9, weight: .semibold)).lineLimit(1)
            }
            if showsDetail {
                Text(used.map { "\(Int($0.rounded()))%" } ?? "—")
                    .font(.system(size: 13, weight: .bold)).monospacedDigit()
                Text(slot?.resetText(at: now) ?? " ")
                    .font(.system(size: 10)).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .opacity(isDim ? 0.5 : 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
    }

    private func arc(to fraction: Double) -> some Shape {
        GaugeArc(fraction: fraction, startRotation: Self.startRotation, inset: thickness / 2)
    }

    private var accessibilityText: String {
        guard let slot else { return "取得できていません" }
        let name = "\(slot.provider.name) \(slot.kind == .fiveHour ? "5時間枠" : "週間枠")"
        guard let used else { return "\(name) 取得できていません" }
        var text = "\(name) 使用\(Int(used.rounded()))%"
        if let elapsed { text += " 経過\(Int(elapsed.rounded()))%" }
        if let reset = slot.resetText(at: now) { text += " リセットまで\(reset)" }
        return text
    }
}

/// 3時の位置から時計回りに `fraction`（1周=1）だけ描く円弧を、`startRotation`度回したもの
private struct GaugeArc: Shape {
    var fraction: Double
    var startRotation: Double
    var inset: CGFloat

    func path(in rect: CGRect) -> Path {
        Circle().trim(from: 0, to: fraction)
            .path(in: rect.insetBy(dx: inset, dy: inset))
            .applying(CGAffineTransform(translationX: rect.midX, y: rect.midY)
                .rotated(by: startRotation * .pi / 180)
                .translatedBy(x: -rect.midX, y: -rect.midY))
    }
}
