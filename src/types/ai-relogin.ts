/** 画面の再ログイン（#700）で、APIと画面がやり取りする形 */

export type ReloginProvider = "claude" | "chatgpt"

export type ReloginStart =
    | { provider: "claude"; flowId: string; url: string }
    | { provider: "chatgpt"; flowId: string; url: string; userCode: string; intervalSeconds: number }
