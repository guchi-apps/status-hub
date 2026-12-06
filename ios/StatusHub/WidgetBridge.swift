import Foundation
import WidgetKit

/// ウィジェット（`ios/UsageWidget`。#778）用トークンの受け口。Webの `widgetBridge`（`src/lib/widget-bridge.ts`）が
/// 呼び、共有Keychainへ保存するだけを担う。トークンの発行・認可はサーバー（`POST /api/widget/token`）が正で、
/// 通知（`PushCenter`）と同じ分担にしている
enum WidgetBridge {
    /// Web側（`src/lib/widget-bridge.ts` の `WIDGET_HANDLER`）と揃える
    static let messageHandlerName = "statusHubWidget"

    /// Webへ返す状態（`WidgetBridgeStatus`）
    static func status() -> [String: Any] {
        ["hasToken": WidgetSessionStore.load() != nil]
    }

    /// ログアウト時に共有Keychainのトークンを消し、ウィジェットを取り直させる
    /// 消す前のトークンは `previousToken` で返す（Web側がサーバーで、この端末のぶんだけ失効させるため）
    static func clear() -> [String: Any] {
        let previous = WidgetSessionStore.load()
        WidgetSessionStore.clear()
        WidgetKit.WidgetCenter.shared.reloadAllTimelines()
        var result = status()
        if let previous { result["previousToken"] = previous }
        return result
    }

    /// トークンを保存し、ウィジェットに取り直させる
    static func save(token: String) -> [String: Any] {
        WidgetSessionStore.save(token)
        WidgetKit.WidgetCenter.shared.reloadAllTimelines()
        return status()
    }
}
