import { hashToken, randomToken, s256Challenge, safeEqual } from "@/lib/native-auth/tokens";

/**
 * ログインの引き継ぎ（#760。Morrow #441 の方式を移植）。
 *
 * iOSアプリの認証シート（ASWebAuthenticationSession。エフェメラルでCookieを持たない）で確立した
 * Supabaseセッションを、WKWebViewへ「一度限りのコード」だけで渡す。アプリへ返すのはコードだけで、
 * トークンは custom scheme のURL・ログ・アプリのコードのどこにも出ない。
 *
 * - 発行: 認証シート側の `/auth/callback`（`native=1`）
 * - 消費: WKWebView側の `POST /auth/native/consume`。コードと、アプリだけが持つ `code_verifier` が要る
 *   （コードだけを横取りしたアプリは、verifierが無ければ消費できない）
 *
 * **保管はプロセス内のMap。** StatusHubはDBを持たず、値は60秒で使い捨てなので永続化しない
 * （同じ理由で、Morrowのような暗号化もしない）。PM2を複数プロセスにすると発行と消費が別の
 * プロセスに当たりうるので成り立たない（`uptime-kuma-admin.ts` の直列化と同じ前提）。
 */

/** コードの有効期間。認証シートを閉じてアプリが消費するまでの間だけあればよい。 */
export const HANDOFF_TTL_MS = 60_000;

export type HandoffSession = { accessToken: string; refreshToken: string };

type HandoffEntry = HandoffSession & { challengeHash: string; expiresAt: number };

/** キーはコードのSHA-256（コードそのものは持たない）。 */
export type HandoffStore = Map<string, HandoffEntry>;

export function createHandoffStore(): HandoffStore {
  return new Map();
}

// Next.js はルートごとにモジュールを別々に読み込むことがある。発行（/auth/callback）と
// 消費（/auth/native/consume）で別のMapにならないよう、globalThis へ1つだけ置く
// （`src/lib/access/status-hub.ts` と同じ形）。
const globalForHandoff = globalThis as unknown as { __statusHubNativeHandoff?: HandoffStore };

export function sharedHandoffStore(): HandoffStore {
  globalForHandoff.__statusHubNativeHandoff ??= createHandoffStore();
  return globalForHandoff.__statusHubNativeHandoff;
}

function pruneExpired(store: HandoffStore, now: number): void {
  for (const [key, entry] of store) {
    if (entry.expiresAt <= now) store.delete(key);
  }
}

export function issueHandoff(input: {
  store: HandoffStore;
  /** アプリが送ってきた code_challenge（S256）。 */
  challenge: string;
  session: HandoffSession;
  now: number;
}): string {
  // 使われずに残ったコードは、発行のたびに一緒に掃除する（専用のタイマーを持たない）
  pruneExpired(input.store, input.now);

  const code = randomToken();
  input.store.set(hashToken(code), {
    challengeHash: hashToken(input.challenge),
    accessToken: input.session.accessToken,
    refreshToken: input.session.refreshToken,
    expiresAt: input.now + HANDOFF_TTL_MS,
  });
  return code;
}

/**
 * コードを消費する。失敗の理由（使用済み・期限切れ・verifier不一致）は呼び出し元へ区別して
 * 返さない（推測の手掛かりを与えない）。
 *
 * verifierの検証より先にコードを消す。不一致でもコードは燃え、総当たりの余地が残らない。
 */
export function consumeHandoff(input: {
  store: HandoffStore;
  code: string;
  verifier: string;
  now: number;
}): HandoffSession | null {
  const key = hashToken(input.code);
  const entry = input.store.get(key);
  if (!entry) return null;
  input.store.delete(key);

  if (entry.expiresAt <= input.now) return null;
  if (!safeEqual(entry.challengeHash, hashToken(s256Challenge(input.verifier)))) return null;

  return { accessToken: entry.accessToken, refreshToken: entry.refreshToken };
}
