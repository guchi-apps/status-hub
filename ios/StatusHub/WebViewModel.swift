import Combine
import Network
import SwiftUI
import UIKit
import WebKit

/// Web版を開く WKWebView と、その読み込み状態を持つ。
final class WebViewModel: NSObject, ObservableObject {
    @Published private(set) var failure: LoadFailure?
    @Published private(set) var isRetrying = false

    let webView: WKWebView

    private let auth = NativeAuth()
    private let pathMonitor = NWPathMonitor()
    private var isNetworkAvailable = true
    private var hasStarted = false
    /// 最後に開こうとしたメインフレームのURL。読み込みに失敗すると `webView.url` は
    /// 直前に表示できていた画面のままなので、再試行はこちらを開き直す
    private var lastRequestedURL: URL?

    override init() {
        let configuration = WKWebViewConfiguration()
        // Cookie・localStorage（Supabaseのセッション）を端末に残し、再起動後もログインを保つ
        configuration.websiteDataStore = .default()
        configuration.applicationNameForUserAgent = AppConfig.userAgentApplicationName

        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        // 読み込み前の一瞬に白い面が出ないよう、ヘッダーと同じ色を下地にする
        webView.isOpaque = false
        webView.backgroundColor = UIColor(named: "HeaderBand")
        webView.scrollView.backgroundColor = UIColor(named: "HeaderBand")

        // ネイティブ通知（APNs。#763）。Webの「通知」行が許可・端末トークンをここへ頼み、
        // 通知のタップはそのパスを開く
        webView.configuration.userContentController.addScriptMessageHandler(
            self, contentWorld: .page, name: PushCenter.messageHandlerName)
        // ウィジェット（#778）用トークンの保存
        webView.configuration.userContentController.addScriptMessageHandler(
            self, contentWorld: .page, name: WidgetBridge.messageHandlerName)
        PushCenter.shared.onOpenPath = { [weak self] in self?.loadAppPath($0) }
        PushCenter.shared.onTokenChanged = { [weak self] in self?.notifyPushStateChanged() }
    }

    deinit {
        pathMonitor.cancel()
    }

    func startIfNeeded() {
        guard !hasStarted else { return }
        hasStarted = true

        pathMonitor.pathUpdateHandler = { [weak self] path in
            let available = path.status == .satisfied
            DispatchQueue.main.async { self?.networkChanged(available: available) }
        }
        pathMonitor.start(queue: .main)
        // 通知のタップで起動した場合は、すでに通知先を読み込み始めているので上書きしない
        if lastRequestedURL == nil { load(AppConfig.baseURL) }
    }

    func retry() {
        isRetrying = true
        load(lastRequestedURL ?? AppConfig.baseURL)
    }

    private func load(_ url: URL) {
        lastRequestedURL = url
        webView.load(URLRequest(url: url))
    }

    /// アプリ内の相対パスを開く（絶対URL・他オリジンは無視して起動画面へ）
    private func loadAppPath(_ path: String) {
        guard let url = URL(string: path, relativeTo: AppConfig.baseURL)?.absoluteURL, AppConfig.isAppURL(url) else {
            load(AppConfig.baseURL)
            return
        }
        load(url)
    }

    /// ウィジェットのタップ（`statushub://usage`・`statushub://hosts`。`WidgetConfig`）で、利用枠・ホストの画面を開く。
    /// 認証シートの戻り先（`statushub://auth-callback`）など、ほかのURLは無視する
    func openWidgetURL(_ url: URL) {
        guard url.scheme == AppConfig.authCallbackScheme else { return }
        switch url.host {
        case "usage": loadAppPath("/?tab=usage")
        case "hosts": loadAppPath("/?tab=hosts")
        default: return
        }
    }

    /// Webの「通知」行へ「状態を取り直して」と伝える（前面への復帰・設定アプリから戻ったとき）
    func notifyPushStateChanged() {
        webView.evaluateJavaScript("window.dispatchEvent(new Event('\(PushCenter.refreshEventName)'))")
    }

    private func networkChanged(available: Bool) {
        let recovered = available && !isNetworkAvailable
        isNetworkAvailable = available
        if recovered, failure == .offline { retry() }
    }

    private func fail(with error: Error) {
        let nsError = error as NSError
        // 別の読み込みに置き換わった・レスポンスを見て自分で止めた（5xx）場合は失敗扱いにしない
        if nsError.domain == NSURLErrorDomain, nsError.code == NSURLErrorCancelled { return }
        if nsError.domain == "WebKitErrorDomain", nsError.code == 102 { return }

        isRetrying = false
        let offlineCodes: Set<Int> = [
            NSURLErrorNotConnectedToInternet,
            NSURLErrorNetworkConnectionLost,
            NSURLErrorDataNotAllowed,
            NSURLErrorInternationalRoamingOff,
        ]
        if !isNetworkAvailable || (nsError.domain == NSURLErrorDomain && offlineCodes.contains(nsError.code)) {
            failure = .offline
        } else {
            failure = .server(status: nil)
        }
    }

    private func openExternally(_ url: URL) {
        UIApplication.shared.open(url)
    }
}

// MARK: - 認証シートとの往復（ログイン）

extension WebViewModel {
    /// WebViewが横取りした遷移を、認証シートで行う。Web側のリンクは素の `<a>` のまま
    fileprivate func handle(_ route: InterceptedRoute) {
        switch route {
        case .login:
            startLogin()
        }
    }

    /// Googleログイン。認証シートで `/auth/native/start` を開き、Google → Supabase → サーバーの
    /// `/auth/callback` と進んで、`statushub://auth-callback?code=<引き継ぎコード>` で戻る。
    /// コードは一度限り・60秒で、ここで持つ `verifier` が無ければ消費できない。
    /// 失敗時に開く `/login?error=…` の値は、Web版のログイン画面が持つ文言のキーに合わせる
    private func startLogin() {
        let pkce = PKCEPair()
        var components = URLComponents(
            url: AppConfig.baseURL.appending(path: "auth/native/start"),
            resolvingAgainstBaseURL: false
        )
        components?.queryItems = [URLQueryItem(name: "challenge", value: pkce.challenge)]
        guard let url = components?.url else { return }

        auth.start(url: url) { [weak self] result in
            guard let self else { return }
            switch result {
            case .callback(let callbackURL):
                Task { await self.finishLogin(callbackURL: callbackURL, verifier: pkce.verifier) }
            case .failed:
                self.loadAppPath("/login?error=signin_failed")
            case .cancelled:
                break
            }
        }
    }

    private func finishLogin(callbackURL: URL, verifier: String) async {
        guard
            callbackURL.scheme == AppConfig.authCallbackScheme,
            callbackURL.host == "auth-callback",
            let items = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)?.queryItems
        else {
            loadAppPath("/login?error=signin_failed")
            return
        }

        if items.first(where: { $0.name == "error" })?.value == "not_allowed" {
            loadAppPath("/login?error=forbidden")
            return
        }
        guard let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty else {
            loadAppPath("/login?error=signin_failed")
            return
        }

        // WebViewの中（ログインCookieが届く側）で消費する。コードとverifierはURLではなく本文で送る。
        // サーバーはCSRF対策の専用ヘッダが無いと403を返す
        let script = """
        const response = await fetch('/auth/native/consume', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', [headerName]: headerValue },
          credentials: 'same-origin',
          body: JSON.stringify({ code: code, verifier: verifier })
        });
        return { status: response.status };
        """
        let value = try? await webView.callAsyncJavaScript(
            script,
            arguments: [
                "code": code,
                "verifier": verifier,
                "headerName": AppConfig.csrfHeaderName,
                "headerValue": AppConfig.csrfHeaderValue,
            ],
            contentWorld: .page
        )
        let status = (value as? [String: Any])?["status"] as? Int

        if status == 200 {
            load(AppConfig.baseURL)
        } else if status == 403 {
            loadAppPath("/login?error=forbidden")
        } else {
            loadAppPath("/login?error=signin_failed")
        }
    }
}

// MARK: - 読み込み

extension WebViewModel: WKNavigationDelegate {
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
        guard let url = navigationAction.request.url else { return .cancel }

        if ["about", "blob", "data"].contains(url.scheme ?? "") { return .allow }

        let isMainFrame = navigationAction.targetFrame?.isMainFrame ?? true

        // ログインの開始は、WebViewの中では行わず認証シートへ渡す
        if isMainFrame, let route = InterceptedRoute.classify(url) {
            handle(route)
            return .cancel
        }

        if AppConfig.isAppURL(url) {
            if isMainFrame { lastRequestedURL = url }
            return .allow
        }
        // 埋め込み（iframe）はそのまま。画面ごと他のサイトへ移るものはSafari等で開く
        if !isMainFrame { return .allow }
        openExternally(url)
        return .cancel
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse
    ) async -> WKNavigationResponsePolicy {
        // Apache の 502/503（バックエンドの再起動中など）を、素のエラーページのまま見せない
        if navigationResponse.isForMainFrame,
           let response = navigationResponse.response as? HTTPURLResponse,
           response.statusCode >= 500 {
            isRetrying = false
            failure = .server(status: response.statusCode)
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isRetrying = false
        failure = nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        fail(with: error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        fail(with: error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // メモリ不足などでWebの描画プロセスが落ちると、白い画面のまま戻らない
        load(lastRequestedURL ?? AppConfig.baseURL)
    }
}

// MARK: - 新しいウインドウ・ダイアログ

extension WebViewModel: WKUIDelegate {
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        // target="_blank" のリンク。アプリの画面なら同じWebViewで、外部ならSafari等で開く
        if let url = navigationAction.request.url {
            if let route = InterceptedRoute.classify(url) {
                handle(route)
            } else if AppConfig.isAppURL(url) {
                load(url)
            } else {
                openExternally(url)
            }
        }
        return nil
    }

    /// `window.confirm()`（削除の確認など）。UIDelegateで実装しないと常に false が返り、実行できない
    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo
    ) async -> Bool {
        await withCheckedContinuation { continuation in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "キャンセル", style: .cancel) { _ in continuation.resume(returning: false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in continuation.resume(returning: true) })
            guard present(alert) else { return continuation.resume(returning: false) }
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo
    ) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in continuation.resume() })
            guard present(alert) else { return continuation.resume() }
        }
    }

    private func present(_ controller: UIViewController) -> Bool {
        guard var top = webView.window?.rootViewController else { return false }
        while let presented = top.presentedViewController { top = presented }
        top.present(controller, animated: true)
        return true
    }
}

// MARK: - ネイティブ通知（APNs。#763）

extension WebViewModel: WKScriptMessageHandlerWithReply {
    /// Webの `nativePushBridge`（`src/lib/push/native-push-client.ts`）からの依頼。
    /// StatusHubのメインフレームからのものだけを受け付ける（埋め込みや他サイトからは呼ばせない）
    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard
            message.frameInfo.isMainFrame,
            let url = message.frameInfo.request.url, AppConfig.isAppURL(url),
            let body = message.body as? [String: Any],
            let action = body["action"] as? String
        else {
            replyHandler(nil, "unsupported")
            return
        }
        let reply = ReplyBox(replyHandler)
        if message.name == WidgetBridge.messageHandlerName {
            switch action {
            case "status":
                reply.send(WidgetBridge.status())
            case "clear":
                reply.send(WidgetBridge.clear())
            case "save":
                if let token = body["token"] as? String, !token.isEmpty {
                    reply.send(WidgetBridge.save(token: token))
                } else {
                    reply.fail("invalid")
                }
            default:
                reply.fail("unsupported")
            }
            return
        }
        Task { @MainActor in
            switch action {
            case "status":
                reply.send(await PushCenter.shared.status())
            case "enable":
                await PushCenter.shared.enable()
                reply.send(await PushCenter.shared.status())
            case "disable":
                PushCenter.shared.disable()
                reply.send(await PushCenter.shared.status())
            case "openSettings":
                if let url = URL(string: UIApplication.openSettingsURLString) { _ = await UIApplication.shared.open(url) }
                reply.send(nil)
            case "setBadge":
                // 画面が数えた件数（端末が選んだ基準。#798）にアイコンのバッジを合わせる
                if let count = body["count"] as? Int, count >= 0 {
                    await PushCenter.shared.setBadge(count)
                    reply.send(nil)
                } else {
                    reply.fail("invalid")
                }
            default:
                reply.fail("unsupported")
            }
        }
    }
}

/// WebKitの返信クロージャを `Task` へ渡すための入れ物。返信は1回だけ・メインアクターから呼ぶ
private final class ReplyBox: @unchecked Sendable {
    private let handler: (Any?, String?) -> Void
    init(_ handler: @escaping (Any?, String?) -> Void) { self.handler = handler }
    func send(_ value: Any?) { handler(value, nil) }
    func fail(_ reason: String) { handler(nil, reason) }
}

/// SwiftUI に WKWebView を置くための入れ物。WebView 本体は WebViewModel が持ち続ける
struct WebViewContainer: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> WKWebView { webView }

    func updateUIView(_ webView: WKWebView, context: Context) {}
}
