// /auth 配下（callback・signout）は未ログイン状態で叩かれても安全なため素通りさせる。
// /sso/ は各アプリから来る共通ログインの入口（#916）。未ログインで開く画面で、ルート側が確かめる。
// /api/claude-usage はScriptableのウィジェットから叩く中継APIで、ログイン画面を通れないため
// ここでは素通りさせ、ルート側で WIDGET_TOKEN による認証を行う。
// /api/host-stats はDeskMiniのエージェントがメトリクスをPOSTする受け口で、同じくログイン画面を
// 通れないため素通りさせ、ルート側で HOST_STATS_TOKEN による認証を行う。
// /api/access/v1 は各アプリのサーバーが共通アクセス設定を引く契約API（#489）。ログイン画面を
// 通れないため素通りさせ、ルート側でアプリ別トークンを照合する。管理用の /api/access/admin は
// 含めず、ここを通ったうえで管理者のセッションを求める。
// /api/pi-ai-quota はラズパイのroom-panelが残り割合を読む専用API（#618）。ログイン画面を通れないため
// 素通りさせ、ルート側で PI_PANEL_TOKEN だけを照合する（セッション・OPS_API_TOKENでは通さない）。
// /api/model-prices は他のアプリがモデル単価表を読む読み取り専用API（#842）。ルート側の
// requireSessionOrApiToken() で認証する。画面用の /api/model-price-watch は含めない。
// /api/app-version は deploy.yml のヘルスチェックが 127.0.0.1 から未ログインで叩き、稼働中の
// コミットSHAを照合する（#607）。返すのは版とSHAだけで、どちらも公開情報。
// /api/server-alerts はサーバー上のスクリプトが異常を知らせる受け口（#972）。ログイン画面を通れないため
// 素通りさせ、ルート側で共有トークン STATUS_HUB_ALERT_TOKEN だけを照合する。
// 残りの読み取りAPIは、同一VPS上のAIDE（MCPサーバー）から参照するために素通りさせ、ルート側の
// requireSessionOrApiToken() でログインセッションまたは OPS_API_TOKEN による認証を行う。
//
// **ここに載せたパスの保護はルート側だけが担う。** 以下のディレクトリへルート（特にGET以外の
// メソッド）を足すときは、必ずルート側で認証すること。付け忘れるとそのまま無認証で公開される。
export const PUBLIC_PATH_PREFIXES = [
  "/login",
  "/auth",
  "/sso/",
  "/api/claude-usage",
  "/api/host-stats",
  "/api/access/v1",
  "/api/app-version",
  "/api/monitors",
  "/api/uptime-kuma",
  "/api/ai-usage",
  "/api/ai-app-usage",
  "/api/model-prices",
  "/api/pi-ai-quota",
  "/api/server-alerts",
  "/api/widget/usage",
  "/api/widget/hosts",
  "/api/github-usage",
  "/api/onepassword-usage",
  "/api/cloudflare-usage",
  "/api/google-usage",
];

/** 未ログインでも proxy がログイン画面へ飛ばさずに通すパスか。 */
export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}
