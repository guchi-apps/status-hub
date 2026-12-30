import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { isGoogleLogin } from "@/lib/sso/identity";
import { checkStatusHubLogin } from "@/lib/status-hub-login";
import { issueHandoff, sharedHandoffStore } from "@/lib/native-auth/handoff";
import { nativeLoginCodeUrl, nativeLoginErrorUrl } from "@/lib/native-auth/native-app";
import { isValidChallenge } from "@/lib/native-auth/tokens";
import { sanitizeReturnTo } from "@/lib/return-to";
import { getRequestOrigin } from "@/lib/request-origin";
import { recordAndNotifyLogin } from "@/lib/login-notify";
import { signOutLocally } from "@/lib/supabase/sign-out";

export const dynamic = "force-dynamic";

type LoginError = "missing_code" | "exchange_failed" | "forbidden";

/** Supabase の Google OAuth コールバック。 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const origin = await getRequestOrigin();
  const code = searchParams.get("code");
  const returnTo = sanitizeReturnTo(searchParams.get("returnTo"));

  // iOSアプリの認証シートから来たログイン（#760。`/auth/native/start` が付ける）。
  // 戻り先はアプリのスキームで、成功・失敗とも認証シートの中のログイン画面へは進ませない。
  const challenge = searchParams.get("challenge");
  const native = searchParams.get("native") === "1" && isValidChallenge(challenge);
  const failure = (error: LoginError) =>
    NextResponse.redirect(
      native
        ? nativeLoginErrorUrl(error === "forbidden" ? "not_allowed" : "auth_failed")
        : `${origin}/login?error=${error}`,
    );

  if (!code) {
    return failure("missing_code");
  }

  const supabase = await createClient();
  const { data: exchanged, error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
  if (exchangeError) {
    return failure("exchange_failed");
  }

  // このログインがGoogleで行われたこと（直後にしか確かめられない）と、共通の条件を見る（#916）
  let email: string | null = null;
  try {
    const login = await checkStatusHubLogin(supabase);
    const user = login ? (await supabase.auth.getUser()).data.user : null;
    if (login && user && (await isGoogleLogin(user, exchanged.session?.provider_token))) {
      email = login.email;
    }
  } catch (error) {
    console.error("[auth] 本人確認に失敗:", error instanceof Error ? error.message : error);
    await signOutLocally(supabase);
    return failure("exchange_failed");
  }

  if (!email) {
    // 許可外ユーザーでも、共有 Supabase 上の他アプリのセッションは失効させない。
    await signOutLocally(supabase);
    return failure("forbidden");
  }

  // 接続元IP・User-Agent は recordAndNotifyLogin がリクエストヘッダーから拾う
  await recordAndNotifyLogin({ email });

  if (native && challenge) {
    const session = exchanged.session;
    if (!session) {
      return failure("exchange_failed");
    }

    // トークンはアプリへ渡さず、プロセス内に60秒だけ置いて一度限りのコードと引き換える
    const handoffCode = issueHandoff({
      store: sharedHandoffStore(),
      challenge,
      session: { accessToken: session.access_token, refreshToken: session.refresh_token },
      now: Date.now(),
    });

    // 認証シート側のCookieはシートの終了で捨てられるが、念のためここでも消す。サーバー側の
    // セッションは失効させない（引き継ぎ先のWKWebViewが同じセッションを使うため。signOutしない）。
    const cookieStore = await cookies();
    for (const { name } of cookieStore.getAll()) {
      if (name.startsWith("sb-")) cookieStore.delete(name);
    }
    return NextResponse.redirect(nativeLoginCodeUrl(handoffCode));
  }

  return NextResponse.redirect(`${origin}${returnTo}`);
}
