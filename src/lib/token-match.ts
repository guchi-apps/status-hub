import { createHash, timingSafeEqual } from "node:crypto"

/**
 * 受け取った文字列が期待値と一致するかを、実行時間から情報が漏れにくい形で判定する。
 *
 * `timingSafeEqual` は長さが違うとその場で例外を投げるため、素で渡すと「長さが合っているか」
 * だけを応答時間・エラーの有無から切り分けられてしまう。先にSHA-256で固定長（32バイト）へ
 * 畳んでおくことで、長さが違っても同じ経路を通り、期待値の長さを推測させない。
 */
export function tokenMatches(provided: string, expected: string): boolean {
    const providedDigest = createHash("sha256").update(provided).digest()
    const expectedDigest = createHash("sha256").update(expected).digest()
    return timingSafeEqual(providedDigest, expectedDigest)
}
