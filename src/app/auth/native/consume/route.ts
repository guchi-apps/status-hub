import { NextResponse } from "next/server";

import { getStatusHubAccess } from "@/lib/access/status-hub";
import { rejectCrossSiteRequest } from "@/lib/csrf";
import { consumeHandoff, sharedHandoffStore } from "@/lib/native-auth/handoff";
import { isValidVerifier } from "@/lib/native-auth/tokens";
import { createClient } from "@/lib/supabase/server";
import { signOutLocally } from "@/lib/supabase/sign-out";

export const dynamic = "force-dynamic";

/**
 * 引き継ぎコードを消費して、WKWebViewへ通常のSupabase SSR Cookieを渡す（#760）。
 *
 * iOSアプリがWKWebViewの中から `fetch`（同一オリジン・POST・`CSRF_HEADERS` と同じヘッダ付き）で呼ぶ。
 * コードとcode_verifierはURLではなく本文で受けるため、アクセスログに残らない。
 * 失敗の理由は区別せず同じ応答にする（許可外だけは画面の文言を変えるため403で返す）。
 */
export async function POST(request: Request) {
  // この経路はCookieを書き込む。他サイトからのフォーム送信で叩かれないよう、専用ヘッダを求める（#466）
  const crossSite = rejectCrossSiteRequest(request);
  if (crossSite) return crossSite;

  const rejected = () => NextResponse.json({ error: "invalid_handoff" }, { status: 400 });

  const body = (await request.json().catch(() => null)) as { code?: unknown; verifier?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code : "";
  const verifier = body?.verifier;
  if (!code || !isValidVerifier(verifier)) return rejected();

  const session = consumeHandoff({ store: sharedHandoffStore(), code, verifier, now: Date.now() });
  if (!session) return rejected();

  const supabase = await createClient();
  const { data, error } = await supabase.auth.setSession({
    access_token: session.accessToken,
    refresh_token: session.refreshToken,
  });
  if (error || !data.user) return rejected();

  // 発行のあとで許可から外れた場合に備え、ここでも /auth/callback と同じ判定をする
  const email = data.user.email;
  if (!email || data.user.user_metadata?.email_verified === false || !getStatusHubAccess(email).allowed) {
    // 共有 Supabase 上の他アプリ・他端末のセッションは失効させない
    await signOutLocally(supabase);
    return NextResponse.json({ error: "not_allowed" }, { status: 403 });
  }

  return NextResponse.json({ ok: true });
}
