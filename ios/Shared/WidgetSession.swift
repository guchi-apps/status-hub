import Foundation
import Security

/// ウィジェット（`UsageWidget`）がサーバーを呼ぶための設定とトークンの置き場（#778）。
/// アプリ本体とウィジェット拡張の両方がコンパイルする（拡張はアプリ本体のターゲットを参照できないため複製している）。
enum WidgetConfig {
    /// Web版のURL。`ios/StatusHub/AppConfig.swift` の `baseURL` と同じ値
    /// （`ios/scripts/check-consistency.mjs` が照合する）
    static let serverBaseURL = URL(string: "https://admin.gucchii.com/")!
    /// ウィジェットをタップしたとき、アプリで開くパス（`statushub://usage` → `/?tab=usage`。`StatusHubApp` の `onOpenURL` が受ける）
    static let openURL = URL(string: "statushub://usage")!
    /// ホスト状況ウィジェット（#784）をタップしたとき、アプリで開くパス（`statushub://hosts` → `/?tab=hosts`）
    static let hostsURL = URL(string: "statushub://hosts")!
}

/// ウィジェット用トークンのKeychain置き場。ログイン済みのアプリ本体が `POST /api/widget/token` で発行したものを
/// Webの画面が受け取り、`statusHubWidget` メッセージハンドラ経由でここへ保存する。
/// **このトークンで読めるのは `GET /api/widget/usage` と `GET /api/widget/hosts` だけ**で、アプリのログインCookieや他のAPIには届かない。
/// 共有はKeychainアクセスグループ（`Config/*.entitlements` の先頭の項目）で行い、App Groupは使わない
enum WidgetSessionStore {
    private static let service = "com.gucchii.statushub.widget-token"

    private static var baseQuery: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
    }

    static func load() -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data,
              let token = String(data: data, encoding: .utf8), !token.isEmpty
        else { return nil }
        return token
    }

    static func save(_ token: String) {
        guard let data = token.data(using: .utf8), !token.isEmpty else { return }
        SecItemDelete(baseQuery as CFDictionary)
        var add = baseQuery
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }

    static func clear() {
        SecItemDelete(baseQuery as CFDictionary)
    }

    /// 取得に使ったトークンがいまの保存値と同じときだけ消す。取得中にアプリが新しいトークンを保存していたら残す
    static func clear(ifTokenIs token: String) {
        guard load() == token else { return }
        clear()
    }
}
