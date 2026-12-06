import SwiftUI
import UIKit
import XCTest

// ウィジェットをMacのシミュレータで実際に描画してPNGへ書き出す部品（#6025）。
//
// issue-deckの「iOS拡張」画面は、ここで書き出した画像を配置イメージ図として表示する。
// `ios/scripts/render-widget-snapshots.sh`が`xcodebuild test`を`TEST_RUNNER_SNAPSHOT_OUT=<出力先>`付きで
// 実行し、テストが出力先へ画像と`manifest.json`を置く。**このファイルは他のアプリへもそのまま写して使う**
// （取り決めは`docs/ios-app.md`「ウィジェットの実描画（#6025）」）。
//
// `manifest.json`の形（issue-deckの`src/lib/ios-widget-snapshots.ts`が読む）:
//   {"version":1,"snapshots":[{"path":"ios/…/Foo.swift","widget":"FooWidget","surface":"systemSmall",
//     "file":"FooWidget-systemSmall.png","width":474,"height":474}]}
// `path`はリポジトリのルートからのパス、`widget`は`Widget`に準拠した構造体名で、画面の機能（`path#widget`）と対応づける。

/// 書き出せる置き場所・サイズ。名前はWidgetKitの`WidgetFamily`とissue-deckの`IosPreviewSurface`に揃える。
/// Dynamic Islandとコントロールはシステムが描くため書き出さない（画面ではAIの図のまま）
enum WidgetSnapshotSurface: String, CaseIterable {
    case systemSmall
    case systemMedium
    case systemLarge
    case systemExtraLarge
    case accessoryCircular
    case accessoryRectangular
    case accessoryInline
    /// ライブアクティビティのロック画面表示
    case liveActivity

    /// 6.1インチのiPhone（幅393pt）での大きさ。`systemExtraLarge`はiPad。`liveActivity`は高さを中身に任せる
    var size: CGSize {
        switch self {
        case .systemSmall: CGSize(width: 158, height: 158)
        case .systemMedium: CGSize(width: 338, height: 158)
        case .systemLarge: CGSize(width: 338, height: 354)
        case .systemExtraLarge: CGSize(width: 715, height: 338)
        case .accessoryCircular: CGSize(width: 72, height: 72)
        case .accessoryRectangular: CGSize(width: 160, height: 72)
        case .accessoryInline: CGSize(width: 257, height: 26)
        case .liveActivity: CGSize(width: 361, height: 160)
        }
    }

    var isLockScreen: Bool {
        switch self {
        case .accessoryCircular, .accessoryRectangular, .accessoryInline, .liveActivity: true
        default: false
        }
    }
}

@MainActor
struct WidgetSnapshotWriter {
    static let scale: CGFloat = 3

    let directory: URL
    private var entries: [[String: Any]] = []

    /// 出力先（`SNAPSHOT_OUT`）が渡されていなければnil（通常のテスト実行では何もしない）
    static func fromEnvironment() throws -> WidgetSnapshotWriter? {
        guard let path = ProcessInfo.processInfo.environment["SNAPSHOT_OUT"], !path.isEmpty else { return nil }
        let directory = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return WidgetSnapshotWriter(directory: directory)
    }

    private init(directory: URL) {
        self.directory = directory
    }

    /// 1つの置き場所・サイズを描いて書き出す。ホーム画面は端末の外観（ライト）の背景と余白・角丸を付け、
    /// ロック画面は白の濃淡で描かれるようダーク外観・透過背景で描く（実機の単色描画とは色味が少しずれる）
    mutating func write<Content: View>(
        path: String,
        widget: String,
        surface: WidgetSnapshotSurface,
        @ViewBuilder content: () -> Content
    ) throws {
        let size = surface.size
        let view = framed(content(), surface: surface)
        let renderer = ImageRenderer(content: view)
        renderer.scale = Self.scale
        renderer.proposedSize = ProposedViewSize(width: size.width, height: surface == .liveActivity ? nil : size.height)
        guard let image = renderer.uiImage, let png = image.pngData() else {
            throw NSError(domain: "WidgetSnapshotWriter", code: 1, userInfo: [NSLocalizedDescriptionKey: "\(widget) \(surface.rawValue) を描画できませんでした"])
        }
        let file = "\(widget)-\(surface.rawValue).png"
        try png.write(to: directory.appendingPathComponent(file))
        entries.append([
            "path": path,
            "widget": widget,
            "surface": surface.rawValue,
            "file": file,
            "width": Int(image.size.width * image.scale),
            "height": Int(image.size.height * image.scale),
        ])
    }

    /// `manifest.json`を書く。最後に1回呼ぶ
    func finish() throws {
        let manifest: [String: Any] = ["version": 1, "snapshots": entries]
        let data = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])
        try data.write(to: directory.appendingPathComponent("manifest.json"))
    }

    @ViewBuilder
    private func framed<Content: View>(_ content: Content, surface: WidgetSnapshotSurface) -> some View {
        let size = surface.size
        switch surface {
        case .systemSmall, .systemMedium, .systemLarge, .systemExtraLarge:
            // ウィジェットの既定の余白（contentMargins）は16pt
            content
                .padding(16)
                .frame(width: size.width, height: size.height)
                .background(Color(.systemBackground))
                .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                .environment(\.colorScheme, .light)
        case .liveActivity:
            content
                .padding(16)
                .frame(width: size.width)
                .background(Color.black.opacity(0.55))
                .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                .environment(\.colorScheme, .dark)
        case .accessoryCircular, .accessoryRectangular, .accessoryInline:
            content
                .frame(width: size.width, height: size.height)
                .foregroundStyle(.white)
                .environment(\.colorScheme, .dark)
        }
    }
}
