/**
 * 起動時・前面復帰時に端末を登録し直した後の、画面の状態（#820）。
 *
 * 登録し直しの失敗は「届かない」を意味しない。以前の宛先がサーバーに残っていれば通知は届き続けるため、
 * サーバーの記録を確かめて決める。
 *
 * - granted — 登録できた、または以前の宛先が残っている
 * - default — サーバーに宛先が無い（届かない）
 * - unknown — サーバーの記録も確かめられない（届くかもしれないので、止める操作を残す）
 *
 * `server` はサーバーの記録の読み取り結果で、読めなければ null。自分の宛先が無ければ `badgeMode` が null になる
 */
export function reregisteredState(
    registered: boolean,
    server: { badgeMode: string | null } | null
): "granted" | "default" | "unknown" {
    if (registered) return "granted"
    if (!server) return "unknown"
    return server.badgeMode ? "granted" : "default"
}
