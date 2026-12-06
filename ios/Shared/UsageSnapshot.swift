import Foundation

/// ウィジェット（#778）が描く、ClaudeとChatGPT（Codex）の5時間枠・週間枠。`GET /api/widget/usage` の応答の形
/// （`src/lib/widget-usage.ts` の `WidgetUsageResponse`）。時刻はすべてepoch ms
struct UsageSnapshot: Codable, Equatable {
    var slots: [UsageSlot]
    /// サーバーが提供元から取れた時刻（最古）
    var fetchedAt: Double

    func slot(_ id: UsageSlot.ID) -> UsageSlot? { slots.first { $0.id == id } }
}

struct UsageSlot: Codable, Equatable {
    enum ID: String, Codable {
        case claude5h = "claude_5h"
        case claude7d = "claude_7d"
        case chatgpt5h = "chatgpt_5h"
        case chatgpt7d = "chatgpt_7d"
    }

    enum Provider: String, Codable {
        case claude, chatgpt

        var name: String { self == .claude ? "Claude" : "ChatGPT" }
        /// 狭い場所で使う短い名前
        var shortName: String { self == .claude ? "Claude" : "GPT" }
    }

    enum Kind: String, Codable {
        case fiveHour = "5h"
        case week

        /// ゲージの中央に出す枠名
        var label: String { self == .fiveHour ? "5h" : "週" }
    }

    var id: ID
    var provider: Provider
    var kind: Kind
    /// 使用率(0-100)。取れていなければnil
    var usedPercent: Double?
    var resetsAt: Double?
    /// 枠の長さ。開始時刻は `resetsAt - durationMs`
    var durationMs: Double
    /// 提供元の取得に失敗し、サーバーが直前の値を返している
    var stale: Bool

    /// この時間より古い値は薄く出す
    static let staleAfter: TimeInterval = 2 * 60 * 60

    var resetDate: Date? { resetsAt.map { Date(timeIntervalSince1970: $0 / 1000) } }

    /// リセット時刻を過ぎている。リセット後の使用量は分からないので、使用率は出さない
    func isExpired(at now: Date) -> Bool {
        guard let resetDate else { return false }
        return resetDate <= now
    }

    /// 使用率。リセット後・未取得はnil
    func used(at now: Date) -> Double? {
        isExpired(at: now) ? nil : usedPercent
    }

    /// 枠の経過(0-100)。次の取得までの間も目盛りを進めるため、サーバーではなくここで「いま」から計算する。
    /// リセット時刻が分からなければnil
    func elapsedPercent(at now: Date) -> Double? {
        guard let resetsAt, durationMs > 0 else { return nil }
        let start = resetsAt - durationMs
        return min(100, max(0, (now.timeIntervalSince1970 * 1000 - start) / durationMs * 100))
    }

    /// 「あと3日」「あと14時間」。過ぎていれば・分からなければnil
    func resetText(at now: Date) -> String? {
        guard let resetDate else { return nil }
        let seconds = resetDate.timeIntervalSince(now)
        guard seconds > 0 else { return nil }
        let hours = Int(seconds / 3600)
        if hours >= 24 { return "あと\(hours / 24)日" }
        if hours >= 1 { return "あと\(hours)時間" }
        return "あと\(max(1, Int(seconds / 60)))分"
    }
}

enum UsageAPIError: Error {
    case network
    case unauthorized
    case rejected
}

enum UsageAPI {
    /// ウィジェット用トークンで呼ぶ。ウィジェットはアプリのログインCookieを持たないため
    static func fetch(token: String) async throws -> UsageSnapshot {
        var request = URLRequest(url: WidgetConfig.serverBaseURL.appendingPathComponent("api/widget/usage"))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 15
        let (data, response): (Data, URLResponse)
        do { (data, response) = try await URLSession.shared.data(for: request) }
        catch { throw UsageAPIError.network }
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200:
            guard let snapshot = try? JSONDecoder().decode(UsageSnapshot.self, from: data) else { throw UsageAPIError.rejected }
            return snapshot
        case 401: throw UsageAPIError.unauthorized
        default: throw UsageAPIError.rejected
        }
    }
}

/// 最後に取れた値。通信できなかったときに、空欄ではなく前回の値（古さに応じて薄く）を出すため、ウィジェットの端末内領域へ置く
enum UsageSnapshotCache {
    private static let key = "lockScreenUsageSnapshot"

    static func load() -> UsageSnapshot? {
        guard let data = UserDefaults.standard.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(UsageSnapshot.self, from: data)
    }

    static func save(_ snapshot: UsageSnapshot) {
        guard let data = try? JSONEncoder().encode(snapshot) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: key)
    }
}
