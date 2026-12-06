import { NextResponse } from "next/server";

import { getRequestOrigin } from "@/lib/request-origin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * ログイン画面の「Googleでログイン」の行き先（#760）。
 *
 * 以前はログイン画面のServer Actionで同じ処理をしていたが、iOSアプリ（WKWebView）が遷移を
 * 横取りして認証シートへ回せるよう、素のリンクで開けるGETの入口にした。Web/PWAでの動き
 * （GoogleのPKCEを始めて `/auth/callback` へ戻る）は変わらない。
 */
export async function GET() {
  const origin = await getRequestOrigin();
  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${origin}/auth/callback`, skipBrowserRedirect: true },
  });
  if (error || !data.url) {
    return NextResponse.redirect(`${origin}/login?error=signin_failed`);
  }
  return NextResponse.redirect(data.url);
}
