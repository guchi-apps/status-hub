import SwiftUI
import WidgetKit

// ホスト状況ウィジェット（#784）の表示部分。`HostWidget.swift`（Widget・TimelineProvider）と分けてあるのは、
// Macでウィジェットを画像へ書き出すテスト（`ios/SnapshotTests`）からもこのファイルだけをコンパイルして同じビューを描くため。
//
// 読み方: 大サイズ（4×4）に、ホストを1行ずつ、右へCPU・MEMORY・SWAP・DISKの円弧ゲージ（中央に使用率）を並べる。
// 色の基準はWeb版（`src/components/metric-card.tsx` の `getUsageColor`・`getSwapColor`）と同じ。
// 応答が途絶えたホストは行ごと薄くして「停止 N分前」を添える


struct HostWidgetEntry: TimelineEntry {
    enum State: Equatable {
        case loaded(HostSnapshot)
        /// ウィジェット用トークンが無い・失効した。アプリを開けば発行し直される
        case needsLogin
        /// 一度も取れておらず、いまも取れない
        case unavailable
    }

    var date: Date
    var state: State
}

extension HostSnapshot {
    /// 見本データ。ウィジェットギャラリーのプレースホルダーと画像書き出しで使う
    static func sample(now: Date = Date()) -> HostSnapshot {
        func host(_ id: String, _ label: String, _ hostname: String, _ values: [Double?],
                  pressure: HostEntry.MemoryPressure? = nil, online: Bool = true) -> HostEntry {
            HostEntry(id: id, label: label, hostname: hostname, online: online,
                      receivedAt: (now.timeIntervalSince1970 - (online ? 30 : 720)) * 1000,
                      cpu: values[0], memory: values[1], swap: values[2], disk: values[3], memoryPressure: pressure)
        }
        return HostSnapshot(
            hosts: [
                host("vps", "VPS", "x162-43-74-7", [4, 75, 64, 55]),
                host("subpc", "DeskMini", "subpc", [1, 33, 13, 73]),
                host("macmini", "Mac mini", "guchinoMac-mini", [19, 61, 85, 6], pressure: .normal),
                host("pi0w", "Pi Zero W", "pi0w", [23, 31, 12, 69]),
            ],
            fetchedAt: now.timeIntervalSince1970 * 1000
        )
    }
}

struct HostWidgetView: View {
    let entry: HostWidgetEntry

    var body: some View {
        switch entry.state {
        case .loaded(let snapshot):
            loaded(snapshot)
        case .needsLogin:
            message("StatusHubを開くと表示されます")
        case .unavailable:
            message("ホストの状況を取得できません")
        }
    }

    private func loaded(_ snapshot: HostSnapshot) -> some View {
        let stale = entry.date.timeIntervalSince(snapshot.fetchedDate) > HostSnapshot.staleAfter
        return VStack(spacing: 0) {
            ForEach(Array(snapshot.hosts.prefix(4).enumerated()), id: \.element.id) { index, host in
                if index > 0 { Divider().opacity(0.5) }
                HostRow(host: host, now: entry.date)
                    .frame(maxHeight: .infinity)
            }
            Text("\(Self.timeFormatter.string(from: snapshot.fetchedDate)) 更新")
                .font(.system(size: 9.5)).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .opacity(stale ? 0.5 : 1)
    }

    private static let timeFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "ja_JP")
        formatter.dateFormat = "H:mm"
        return formatter
    }()

    private func message(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("ホスト状況").font(.system(size: 12, weight: .semibold))
            Text(text).font(.system(size: 11)).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

private struct HostRow: View {
    let host: HostEntry
    let now: Date

    var body: some View {
        HStack(spacing: 4) {
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Circle().fill(host.online ? Color.green : Color.gray).frame(width: 6, height: 6)
                    Text(host.label).font(.system(size: 12, weight: .bold)).lineLimit(1).minimumScaleFactor(0.7)
                }
                Text(host.online ? host.hostname : host.offlineText(at: now))
                    .font(.system(size: 9.5)).foregroundStyle(.secondary).lineLimit(1)
                    .padding(.leading, 10)
            }
            .frame(width: 72, alignment: .leading)

            HStack(spacing: 0) {
                HostGauge(title: "CPU", percent: host.cpu, tone: HostTone.usage(host.cpu))
                HostGauge(title: "MEM", percent: host.memory, tone: HostTone.usage(host.memory))
                HostGauge(title: "SWAP", percent: host.swap, tone: HostTone.swap(host.swap, pressure: host.memoryPressure))
                HostGauge(title: "DISK", percent: host.disk, tone: HostTone.usage(host.disk))
            }
            .frame(maxWidth: .infinity)
        }
        .opacity(host.online ? 1 : 0.4)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
    }

    private var accessibilityText: String {
        func part(_ name: String, _ value: Double?) -> String {
            value.map { "\(name) \(Int($0.rounded()))%" } ?? "\(name) 取得できていません"
        }
        let state = host.online ? "" : "停止中 "
        return "\(host.label) \(state)" + [part("CPU", host.cpu), part("メモリ", host.memory),
                                           part("スワップ", host.swap), part("ディスク", host.disk)].joined(separator: " ")
    }
}

/// 色の基準はWeb版と同じ。75%以上で黄、90%以上で赤。macOSのSwapはメモリ圧迫で決める
enum HostTone {
    static func usage(_ percent: Double?) -> Color {
        guard let percent else { return .secondary }
        if percent >= 90 { return Color(red: 0.95, green: 0.38, blue: 0.36) }
        if percent >= 75 { return Color(red: 0.96, green: 0.73, blue: 0.25) }
        return Color(red: 0.36, green: 0.84, blue: 0.55)
    }

    static func swap(_ percent: Double?, pressure: HostEntry.MemoryPressure?) -> Color {
        guard percent != nil else { return .secondary }
        switch pressure {
        case .critical: return usage(100)
        case .warning: return usage(80)
        case .normal: return usage(0)
        case nil: return usage(percent)
        }
    }
}

/// 1つの指標の円弧ゲージ。弧は左下（0%）から時計回りに270度で、下に隙間がある（AI利用枠と同じ形）
private struct HostGauge: View {
    private static let span = 0.75
    private static let startRotation = 135.0
    private static let diameter: CGFloat = 46

    let title: String
    let percent: Double?
    let tone: Color

    private var thickness: CGFloat { 4.5 }

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                arc(to: Self.span).stroke(Color.primary.opacity(0.16), style: StrokeStyle(lineWidth: thickness, lineCap: .round))
                if let percent {
                    arc(to: Self.span * min(100, max(0, percent)) / 100)
                        .stroke(tone, style: StrokeStyle(lineWidth: thickness, lineCap: .round))
                }
                Text(percent.map { "\(Int($0.rounded()))" } ?? "—")
                    .font(.system(size: 13, weight: .bold, design: .monospaced))
                    .foregroundStyle(tone)
                    .minimumScaleFactor(0.7)
            }
            .frame(width: Self.diameter, height: Self.diameter)
            Text(title)
                .font(.system(size: 8.5, weight: .semibold)).foregroundStyle(.secondary)
                .offset(y: -3)
        }
        .frame(maxWidth: .infinity)
    }

    private func arc(to fraction: Double) -> some Shape {
        HostGaugeArc(fraction: fraction, startRotation: Self.startRotation, inset: thickness / 2)
    }
}

/// 3時の位置から時計回りに `fraction`（1周=1）だけ描く円弧を、`startRotation`度回したもの
private struct HostGaugeArc: Shape {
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
