/**
 * アプリ別トークンの「共有トークンへの書き込み」と「DBへのハッシュ保存」を1件ずつにする（#917）。
 * 本番は1プロセスなのでプロセス内の直列化で足りる。ルートごとにモジュールが別々に読み込まれても
 * 1本になるよう `globalThis` に置く。
 */
const holder = globalThis as unknown as { accessTokenQueue?: Promise<unknown> }

export function runTokenExclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = (holder.accessTokenQueue ?? Promise.resolve()).then(task)
    holder.accessTokenQueue = result.catch(() => {})
    return result
}
