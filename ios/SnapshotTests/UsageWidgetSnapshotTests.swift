import SwiftUI
import WidgetKit
import XCTest

/// StatusHub自身のウィジェット（`ios/UsageWidget`）を見本データで画像へ書き出す（#778）。
/// issue-deckの「iOS拡張」画面が配置イメージ図として表示する。
/// 対応サイズは`AIUsageWidget`の`.supportedFamilies`と揃える
final class UsageWidgetSnapshotTests: XCTestCase {
    private static let path = "ios/UsageWidget/UsageWidget.swift"
    private static let widget = "AIUsageWidget"

    @MainActor
    func testWriteWidgetSnapshots() throws {
        guard var writer = try WidgetSnapshotWriter.fromEnvironment() else {
            throw XCTSkip("SNAPSHOT_OUT が無いため書き出しません")
        }
        let entry = UsageEntry(date: Date(), state: .loaded(.sample()))
        let families: [(WidgetFamily, WidgetSnapshotSurface)] = [
            (.systemSmall, .systemSmall),
            (.systemMedium, .systemMedium),
            (.accessoryCircular, .accessoryCircular),
            (.accessoryRectangular, .accessoryRectangular),
        ]
        for (family, surface) in families {
            try writer.write(path: Self.path, widget: Self.widget, surface: surface) {
                UsageWidgetView(entry: entry, family: family)
            }
        }
        // ホスト状況（#784）。大サイズだけ
        let hostEntry = HostWidgetEntry(date: Date(), state: .loaded(.sample()))
        try writer.write(path: "ios/UsageWidget/HostWidget.swift", widget: "HostStatusWidget", surface: .systemLarge) {
            HostWidgetView(entry: hostEntry)
        }
        try writer.finish()
    }
}
