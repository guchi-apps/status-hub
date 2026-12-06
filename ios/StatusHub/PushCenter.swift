import UIKit
import UserNotifications

/// ネイティブ通知（APNs。#763）の受け口。通知の許可・端末トークンの取得・タップ時の遷移だけを持つ。
/// 送る中身・宛先の選び方・サーバーへの登録はWeb版（`src/lib/push/`・`src/components/usage-notifications.tsx`）が正で、
/// Webは `statusHubPush` メッセージハンドラ（`WebViewModel`）からここを呼ぶ。
final class PushCenter {
    static let shared = PushCenter()

    /// Web側（`src/lib/push/native-push-client.ts` の `NATIVE_PUSH_HANDLER`）と揃える
    static let messageHandlerName = "statusHubPush"
    /// アプリが前面へ戻ったときにWebへ投げる合図（`NATIVE_PUSH_REFRESH_EVENT` と揃える）
    static let refreshEventName = "statushub:native-push-refresh"

    /// 送り先のAPNs環境。開発署名（Xcodeからの実行）はsandbox、TestFlight・App Storeはproduction。
    /// サーバーは端末ごとにこれを保存し、外れたとき（`BadDeviceToken`）だけ反対側で送り直す
    static var apnsEnvironment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    /// APNsから受け取った端末トークン（16進）
    private(set) var deviceToken: String?
    /// 通知のタップで開くパス。起動直後はWebViewModelが準備できていないので、受け取るまで保持する
    private var pendingPath: String?
    private var tokenWaiters: [CheckedContinuation<String?, Never>] = []

    var onOpenPath: ((String) -> Void)? {
        didSet { flushPendingPath() }
    }

    /// 端末トークンを新しく受け取った（初回・変更）ときに呼ぶ。WebViewModelが状態の再同期をWebへ伝える
    var onTokenChanged: (() -> Void)?

    private static let receivingEnabledKey = "pushReceivingEnabled"
    private static let lastTokenKey = "pushLastDeviceToken"
    private static let previousTokenKey = "pushPreviousDeviceToken"

    /// 最後に受け取った端末トークン。再起動直後にAPNsへの再登録が失敗しても、Webがサーバー上の宛先を
    /// 特定して停止できるよう端末に残す（メモリだけだと nil になり、停止操作の対象を見失う）
    private var storedToken: String? {
        get { UserDefaults.standard.string(forKey: Self.lastTokenKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.lastTokenKey) }
    }

    /// 直前に使っていた端末トークン（トークンが更新されたときだけ入る）
    private var previousToken: String? {
        get { UserDefaults.standard.string(forKey: Self.previousTokenKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.previousTokenKey) }
    }

    /// この端末で通知を受け取る設定か。OSの許可とは別の、利用者のオン・オフ。
    /// 既定はオフ（Webの「通知をオンにする」で初めてオンになる）。オフの間はAPNsへ登録しない
    var isReceivingEnabled: Bool {
        get { UserDefaults.standard.bool(forKey: Self.receivingEnabledKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.receivingEnabledKey) }
    }

    /// 起動時。受け取る設定で許可済みなら、トークンを取り直す（トークンは変わることがある）
    func registerIfEnabled() {
        guard isReceivingEnabled else { return }
        Task {
            guard await authorizationState() == "authorized" else { return }
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    /// "notDetermined" / "denied" / "authorized"。仮許可・一時許可も受け取れる状態として扱う
    func authorizationState() async -> String {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .notDetermined: return "notDetermined"
        case .denied: return "denied"
        default: return "authorized"
        }
    }

    /// 受け取りをオンにする。未選択なら許可を求め、許可されればAPNsへ登録してトークンを待つ。
    /// 拒否済みならOSの許可は変えず、そのまま返る（設定アプリでしか直せない）
    func enable() async {
        let center = UNUserNotificationCenter.current()
        if await authorizationState() == "notDetermined" {
            _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
        }
        guard await authorizationState() == "authorized" else { return }
        isReceivingEnabled = true
        UIApplication.shared.registerForRemoteNotifications()
        if deviceToken == nil { _ = await waitForToken(timeout: 10) }
    }

    /// 受け取りをオフにする。サーバー側の解除はWebが行う
    func disable() {
        isReceivingEnabled = false
        // 止めた後に古い件数が残り続けないよう、バッジも消す
        Task { try? await UNUserNotificationCenter.current().setBadgeCount(0) }
    }

    /// アイコンのバッジを件数に合わせる（#798。件数は画面が端末の基準で数えたもの）。
    /// 受け取りをオフにした端末では、古い件数を残さないよう常に消す
    func setBadge(_ count: Int) async {
        let value = isReceivingEnabled ? count : 0
        try? await UNUserNotificationCenter.current().setBadgeCount(value)
    }

    /// Webへ返す状態（`NativePushStatus`）
    func status() async -> [String: Any] {
        [
            "permission": await authorizationState(),
            "enabled": isReceivingEnabled,
            "token": (deviceToken ?? storedToken).map { $0 as Any } ?? NSNull(),
            "environment": Self.apnsEnvironment,
            "previousToken": previousToken.map { $0 as Any } ?? NSNull(),
        ]
    }

    private func waitForToken(timeout: TimeInterval) async -> String? {
        await withCheckedContinuation { continuation in
            tokenWaiters.append(continuation)
            DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in
                self?.resumeWaiters(with: self?.deviceToken)
            }
        }
    }

    private func resumeWaiters(with token: String?) {
        let waiters = tokenWaiters
        tokenWaiters = []
        waiters.forEach { $0.resume(returning: token) }
    }

    fileprivate func didRegister(deviceToken data: Data) {
        let token = data.map { String(format: "%02x", $0) }.joined()
        let changed = deviceToken != token
        // 端末トークンが変わったら旧トークンを残し、サーバーが旧宛先の通知設定を新宛先へ引き継げるようにする
        if let old = storedToken, old != token { previousToken = old }
        deviceToken = token
        storedToken = token
        resumeWaiters(with: token)
        // Webの初期化がトークンの到着より先に終わっていても、取り直して登録し直せるように知らせる
        if changed { onTokenChanged?() }
    }

    fileprivate func didFailToRegister() {
        resumeWaiters(with: nil)
    }

    func open(path: String) {
        pendingPath = path
        flushPendingPath()
    }

    private func flushPendingPath() {
        guard let path = pendingPath, let handler = onOpenPath else { return }
        pendingPath = nil
        handler(path)
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        PushCenter.shared.registerIfEnabled()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushCenter.shared.didRegister(deviceToken: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        // シミュレータ・Push Notificationsの権限が無い署名では失敗する。Webが「登録に失敗」と出す
        PushCenter.shared.didFailToRegister()
    }

    /// 前面にいるときもバナーを出す（PWAの通知と同じく、開いていても知らせる）
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .sound, .badge]
    }

    /// 通知のタップ。サーバーが本文の `url`（`/?tab=usage` などのパス）に開く先を入れている
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        if let path = response.notification.request.content.userInfo["url"] as? String {
            await MainActor.run { PushCenter.shared.open(path: path) }
        }
    }
}
