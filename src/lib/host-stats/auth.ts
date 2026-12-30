import { tokenMatches } from "@/lib/token-match"

/**
 * `POST /api/host-stats` の認証（#923）。
 *
 * ホストごとの値は環境変数 `HOST_STATS_TOKEN_<ホストID>`（大文字・ハイフンは `_`）に置く。
 * ホストごとの値で来た受信は、その値に対応するホストIDの申告だけを通す。
 * 共通の `HOST_STATS_TOKEN` は、全ホストを切り替えるまでの併用で、空にすると受け付けなくなる。
 */

const HOST_TOKEN_PREFIX = "HOST_STATS_TOKEN_"

export type HostStatsCredential = { kind: "host"; envNames: string[] } | { kind: "shared" }

export type HostStatsAuthKind = HostStatsCredential["kind"]

export function hostTokenEnvName(hostId: string): string {
    return `${HOST_TOKEN_PREFIX}${hostId.toUpperCase().replace(/-/g, "_")}`
}

/** `Authorization` ヘッダを照合する。どの値にも一致しなければ `null` */
export function authenticateHostStats(
    authorization: string | null,
    env: Record<string, string | undefined>
): HostStatsCredential | null {
    if (!authorization?.startsWith("Bearer ")) return null
    const provided = authorization.slice("Bearer ".length)

    const envNames = Object.entries(env)
        .filter(([name, value]) => name.startsWith(HOST_TOKEN_PREFIX) && value && tokenMatches(provided, value))
        .map(([name]) => name)
    if (envNames.length > 0) return { kind: "host", envNames }

    const shared = env.HOST_STATS_TOKEN
    return shared && tokenMatches(provided, shared) ? { kind: "shared" } : null
}

/** この資格情報で、申告されたホストIDの受信を通してよいか */
export function allowsHostId(credential: HostStatsCredential, hostId: string): boolean {
    return credential.kind === "shared" || credential.envNames.includes(hostTokenEnvName(hostId))
}
