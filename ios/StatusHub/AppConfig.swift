import Foundation

/// アプリ全体で使う定数。画面・機能はすべてWeb版（正本）にあり、アプリはそれを開く殻に徹する（#760）。
enum AppConfig {
    /// Web版のURL。開発サーバーへ向けるときもここだけを変える（ios/README.md）
    static let baseURL = URL(string: "https://admin.gucchii.com/")!

    /// 認証シートの戻り先スキーム。サーバー側の `src/lib/native-auth/native-app.ts` の
    /// `NATIVE_SCHEME` と揃えること（`ios/scripts/check-consistency.mjs` が照合する）。
    /// Supabase・Googleのリダイレクト先へは登録しない（サーバーの /auth/callback だけが返す）
    static let authCallbackScheme = "statushub"

    /// 画面の `fetch` が必ず付けるCSRF対策のヘッダ（`src/lib/csrf-headers.ts` と揃える）。
    /// `/auth/native/consume` はこれが無いと403を返す
    static let csrfHeaderName = "x-requested-with"
    static let csrfHeaderValue = "ops-dashboard"

    /// User-Agentの末尾に足す識別子（`StatusHubIOS/1.0` の形）。Web側は通知の行をこれで見分け、
    /// Web Pushの代わりにAPNs（`PushCenter`）で受け取る（#763）。既定の `Mobile/…` は残したまま足す
    static var userAgentApplicationName: String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        return "Mobile/15E148 StatusHubIOS/\(version)"
    }

    /// このURLがアプリで開くべきWeb版の画面か（ホスト・スキーム・ポートまで一致）。
    /// 一致しないURLはWebViewへ読み込まず、Safari等で開く
    static func isAppURL(_ url: URL) -> Bool {
        url.scheme == baseURL.scheme && url.host == baseURL.host && url.port == baseURL.port
    }
}

/// WebViewの遷移のうち、アプリが横取りして認証シートで行うもの。
/// Web側のリンクは変えず（ハイドレーション前でも押せる素の `<a>` のまま）、遷移だけを捕まえる
enum InterceptedRoute: Equatable {
    /// `/auth/signin`（ログイン画面の「Googleでログイン」）
    case login

    static func classify(_ url: URL) -> InterceptedRoute? {
        guard AppConfig.isAppURL(url) else { return nil }
        switch url.path {
        case "/auth/signin":
            return .login
        default:
            return nil
        }
    }
}
