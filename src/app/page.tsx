import { requireSessionForPage } from "@/lib/session"
import { isApnsConfigured } from "@/lib/push/apns"
import { getVapidPublicKey, isWebPushConfigured } from "@/lib/push/web-push"
import { isAideStatusConfigured, isAideWorkerControlConfigured } from "@/lib/aide-status"
import { DashboardDataProvider } from "@/components/dashboard-data"
import { DashboardShell } from "@/components/dashboard-shell"
import { fetchUptimeRobotMonitorsServer } from "@/lib/uptimerobot"
import { fetchUptimeKumaDashboardMonitors, getUptimeKumaAddMonitorUrl } from "@/lib/uptime-kuma"
import { isUptimeKumaAdminConfigured } from "@/lib/uptime-kuma-admin"

export const dynamic = "force-dynamic"

export default async function Home() {
    const session = await requireSessionForPage()

    // 初回描画で監視の枠が空にならないよう、サーバー側で取った値（取得失敗の理由を含む）を初期値として渡す
    const [uptimeKuma, uptimeRobot] = await Promise.all([
        fetchUptimeKumaDashboardMonitors(),
        fetchUptimeRobotMonitorsServer(),
    ])

    return (
        <DashboardDataProvider initial={{ uptimeKuma, uptimeRobot }}>
            <DashboardShell
                userEmail={session.user.email ?? ""}
                // 通知の行を最初の描画から出すため、鍵の有無はここで解決して渡す（#947）
                push={{ publicKey: isWebPushConfigured() ? getVapidPublicKey() : null, apns: isApnsConfigured() }}
                isAdmin={session.isAdmin}
                // モニター追加のURLと、画面から直接登録できるかの判定はサーバー側の
                // 環境変数から決まるため、ここで解決して渡す
                addMonitorUrl={getUptimeKumaAddMonitorUrl()}
                canAddMonitor={isUptimeKumaAdminConfigured()}
                aideConfigured={isAideStatusConfigured()}
                aideWorkerControlConfigured={isAideWorkerControlConfigured()}
            />
        </DashboardDataProvider>
    )
}
