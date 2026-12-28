import { getStatusHubAccess } from "@/lib/access/status-hub"
import { isHostAlertRecipient, isLoginAlertRecipient } from "@/lib/incidents/recipients"
import { sendPushWhere, type PushMessage } from "@/lib/push/web-push"

/**
 * 異常の通知をプッシュで送る（#906）。宛先の条件は `recipients.ts`。
 *
 * **届いたかどうか（1台以上が受け付けたか）を返す。** 呼び出し元が「通知済み」を記録するのは
 * `true` のときだけにすること。届かなかったのに記録すると、その通知は二度と再送されない。
 * 鍵が未設定・宛先が無い場合も `false`（あとから端末を登録すれば、次の判定で届く）。
 */

/** 定期ジョブの異常など、「ホスト・監視の障害通知」がオンの端末へ送る。`adminOnly` は管理者の端末に絞る */
export async function sendAlertPush(
    message: PushMessage,
    { adminOnly = false }: { adminOnly?: boolean } = {}
): Promise<boolean> {
    const result = await sendPushWhere(
        (subscription) =>
            isHostAlertRecipient(subscription, (email) => {
                const access = getStatusHubAccess(email)
                return adminOnly ? access.isAdmin : access.allowed
            }),
        message
    )
    return result.delivered > 0
}

/** ログインの通知を、ログイン通知がオフでない管理者の端末へ送る */
export async function sendLoginPush(message: PushMessage, newIp: boolean): Promise<void> {
    await sendPushWhere(
        (subscription) =>
            isLoginAlertRecipient(subscription, newIp, (email) => getStatusHubAccess(email).isAdmin),
        message
    )
}
