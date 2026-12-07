import Foundation

/// ホスト状況ウィジェット（#784）が描く、ホストごとの使用率。`GET /api/widget/hosts` の応答の形
/// （`src/lib/widget-hosts.ts` の `WidgetHostsResponse`）。時刻はすべてepoch ms
struct HostSnapshot: Codable, Equatable {
    var hosts: [HostEntry]
    /// サーバーが応答を作った時刻
    var fetchedAt: Double

    /// この時間より古い値は薄く出す
    static let staleAfter: TimeInterval = 2 * 60 * 60

    var fetchedDate: Date { Date(timeIntervalSince1970: fetchedAt / 1000) }
}

struct HostEntry: Codable, Equatable {
    enum MemoryPressure: String, Codable {
        case normal, warning, critical
    }

    var id: String
    var label: String
    var hostname: String
    var online: Bool
    var receivedAt: Double
    /// 使用率(0-100)。取れていなければnil
    var cpu: Double?
    var memory: Double?
    /// Swapが無いホストはnil
    var swap: Double?
    /// 使用率が最も高いディスク
    var disk: Double?
    /// macOSのメモリ圧迫。届いたホストはSwapの色をこれで決める
    var memoryPressure: MemoryPressure?

    var receivedDate: Date { Date(timeIntervalSince1970: receivedAt / 1000) }

    /// 「停止 12分前」。受信が途絶えたホストの注記
    func offlineText(at now: Date) -> String {
        let seconds = max(0, now.timeIntervalSince(receivedDate))
        let hours = Int(seconds / 3600)
        if hours >= 24 { return "停止 \(hours / 24)日前" }
        if hours >= 1 { return "停止 \(hours)時間前" }
        return "停止 \(max(1, Int(seconds / 60)))分前"
    }
}

enum HostAPI {
    /// ウィジェット用トークンで呼ぶ。ウィジェットはアプリのログインCookieを持たないため
    static func fetch(token: String) async throws -> HostSnapshot {
        var request = URLRequest(url: WidgetConfig.serverBaseURL.appendingPathComponent("api/widget/hosts"))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 15
        let (data, response): (Data, URLResponse)
        do { (data, response) = try await URLSession.shared.data(for: request) }
        catch { throw UsageAPIError.network }
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200:
            guard let snapshot = try? JSONDecoder().decode(HostSnapshot.self, from: data) else { throw UsageAPIError.rejected }
            return snapshot
        case 401: throw UsageAPIError.unauthorized
        default: throw UsageAPIError.rejected
        }
    }
}

/// 最後に取れた値。通信できなかったときに、空欄ではなく前回の値（古さに応じて薄く）を出すため、ウィジェットの端末内領域へ置く
enum HostSnapshotCache {
    private static let key = "hostWidgetSnapshot"

    static func load() -> HostSnapshot? {
        guard let data = UserDefaults.standard.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(HostSnapshot.self, from: data)
    }

    static func save(_ snapshot: HostSnapshot) {
        guard let data = try? JSONEncoder().encode(snapshot) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: key)
    }
}
