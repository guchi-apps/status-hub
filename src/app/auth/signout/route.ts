import { NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";
import { getRequestOrigin } from "@/lib/request-origin";
import { getSession } from "@/lib/session";
import { revokeWidgetTokens } from "@/lib/widget-token";
import { signOutLocally } from "@/lib/supabase/sign-out";

export async function POST() {
  // ウィジェット用トークン（#778）は、ログアウト後も読めてしまわないよう持ち主の分を失効させる。
  // 失敗してもログアウト自体は止めない。
  try {
    const session = await getSession();
    if (session) await revokeWidgetTokens(session.user.email);
  } catch {
    // 失効できなくても、アプリ側のKeychainは別途消す
  }
  const supabase = await createClient();
  // 共有 Supabase 上の他アプリ・他端末のセッションを巻き込まないよう local scope で破棄する。
  await signOutLocally(supabase);
  const origin = await getRequestOrigin();
  return NextResponse.redirect(`${origin}/login`);
}
