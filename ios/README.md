# StatusHub iOSアプリ

本番StatusHub（`https://admin.gucchii.com/`）をiPhone・iPadの独立したアプリとして開くための、SwiftUI + WKWebView の薄い殻です（#760）。
**画面・機能はすべてWeb版（既存サーバー）が正本**で、ここには「Web版を開く・Googleログインを認証シートで往復させる・通信できないときに再試行させる」ことしか書いていません。方式・署名・配布手順は Morrow・YoteiFlow の `ios/` と同じ構成です。

| 項目 | 値 |
|---|---|
| 表示名 | StatusHub |
| Bundle ID | `com.gucchii.statushub` |
| 署名 | Automatic（Apple Developer Program のチーム `6AA3WFTR94`。Morrow・YoteiFlow と同じチーム） |
| 対応 | iPhone（縦向き）・iPad（全方向。#890）・iOS 18以上。複数ウィンドウは無効（通知のハンドラがウィンドウ1つ前提） |
| Xcode scheme | `StatusHub`（共有スキーム。`xcshareddata/xcschemes`） |
| 認証シートの戻り先 | `statushub://auth-callback` |
| Push Notifications | 使う（APNs。#763。`ios/Config/StatusHub.entitlements` の `aps-environment`） |
| ウィジェット | 使う（`UsageWidget`。#778。下の「ウィジェット」） |
| Associated Domains / App Group | 使わない（ウィジェットとのトークン共有はKeychain共有グループ） |

## 更新が要る場所

| 変えたもの | Web/PWA | iOSアプリ |
|---|---|---|
| 画面・機能・サーバー（`src/`） | mainへマージ → 自動デプロイ | 何もしなくてよい（次に開いたとき新しい画面が出る） |
| アプリの殻・ウィジェット（`ios/StatusHub/`・`ios/StatusHub.xcodeproj/`・`ios/UsageWidget/`・`ios/Shared/`・`ios/Config/`） | 影響なし | Xcodeで入れ直す／TestFlightへ新しいビルドを上げる |

TestFlightへは、本番デプロイの成功後に Actions（`ios-testflight.yml`）が自動配布します（下の「TestFlight で配布する」）。

## 通知について

StatusHubの通知（AI利用枠・ホスト停止/復旧/再起動・ログイン）は、PWAではWeb Push、このアプリではAPNsで届きます（#763）。
**WKWebViewではWeb Push（Service Worker）を使えない**ため、メニューの「通知」行はアプリの中では `statusHubPush` メッセージハンドラ
（`StatusHub/PushCenter.swift`）に通知の許可と端末トークンを頼み、Web側がそれをサーバーへ登録します。届く条件・ホスト通知/ログイン通知の
切り替え・テスト通知はPWAと同じです。ネイティブ通知に対応する前のビルドでは「非対応」と出て、PWAへ案内します。

- 送り先の環境はアプリが申告します。Xcodeから入れた開発ビルド（Debug）は sandbox、TestFlight・App Store（Archive）は production。
  サーバーは端末ごとに環境を持ち、外れたときだけ反対側で送り直します（AGENTS.md「iOSアプリの通知（APNs）」）
- 通知を押すと、サーバーが本文の `url` に入れた画面（例: `/?tab=usage`）をアプリ内で開きます
- サーバー側の認証情報（`APNS_KEY_ID`・`APNS_TEAM_ID`・`APNS_KEY_P8`）はチーム共通のAPNsキー（1Passwordの `apps/AppStoreConnect`）で、
  未設定ならアプリの「通知」行は出ません（PWAの鍵だけがあるときは「非対応」）
- App IDのPush Notifications capabilityは自動署名で付きます。Archive時にプロファイルの不一致で失敗したら、Developerサイトの Identifiers で
  `com.gucchii.statushub` の Push Notifications を有効にしてから再実行してください

## ウィジェット（AI利用枠。#778）

ロック画面（丸型・横長）とホーム画面（小・中）に、Claude・ChatGPTの5時間枠と週間枠の4つをゲージで出す。読み方: 下に隙間のある弧（左下が0%・右下が100%）の
明るい部分が使用量、弧を横切る短い目盛りが枠の経過（時間の進捗）、中央が枠名（5h／週）。弧の先端が目盛りを越えていれば、時間より速く使っている。

- **ウィジェットはWebViewのログインCookieを読めない**ため、専用トークンで `GET /api/widget/usage` を呼ぶ。トークンはログイン済みの画面が
  `POST /api/widget/token` で発行し、`statusHubWidget` メッセージハンドラ（`StatusHub/WidgetBridge.swift`）経由で共有Keychainへ保存される
  （`src/components/widget-token-sync.tsx`。アプリを開くたびに、Keychainに無ければ発行する）。**このトークンで読めるのは使用状況（`/api/widget/usage`）とホスト名・使用率（`/api/widget/hosts`）だけ**
- ウィジェットが401を受けたらトークンを捨て、「StatusHubを開くと表示されます」と出す。アプリを開けば発行し直される
- 取り消しは `.data/widget-tokens.json`（SHA-256のハッシュだけを持つ）から該当行を消す。持ち主が共通アクセス設定で許可を外されたときも読めなくなる
- タップで `statushub://usage`（`Config/StatusHub-Info.plist` のURLスキーム）→ `/?tab=usage` を開く
- 表示のビュー（`UsageWidget/UsageWidgetViews.swift`）は `@main` のある `UsageWidget.swift` と別ファイル。issue-deckの「iOS拡張」画面が実描画を取り込むため、
  `SnapshotTests`（`StatusHubSnapshotTests`・共有スキーム `StatusHubSnapshots`）と `scripts/render-widget-snapshots.sh` がある（取り決めは issue-deck の `docs/ios-app.md`）。
  **表示のファイルはウィジェットと同じディレクトリに置く**
- **ホスト状況ウィジェット（#784）** は同じ拡張の2つ目のウィジェットで、大サイズ（4×4）だけ。4ホスト×CPU・MEMORY・SWAP・DISKの16個を、
  `GET /api/widget/hosts`（`src/lib/widget-hosts.ts`。同じウィジェット用トークンで読む）から出す。色の基準・Swapのメモリ圧迫の扱いはWeb版と同じ。
  応答が途絶えたホストは行ごと薄くして「停止 N分前」を添え、タップで `statushub://hosts` → `/?tab=hosts` を開く。取得は15分間隔（目安）
- 拡張の署名: 拡張のApp ID（`com.gucchii.statushub.UsageWidget`）をDeveloperサイトで登録し、**アプリ本体と拡張の両方にKeychain共有を有効にする**
  （クラウド署名ではApp IDを作れない。登録前にmainへ入るとTestFlight配布が署名で失敗する）

## ビルド方法（Mac + Xcode）

**subpc には Xcode が無い**ため、ビルド・実機確認はMacで行います。

1. Xcode 27系を使う（`project.pbxproj` は `objectVersion = 110`。古いXcodeでは開けない）
2. `open ios/StatusHub.xcodeproj`
3. スキーム `StatusHub`・実行先を自分のiPhoneにし、Signing & Capabilities の Team が Apple Developer Program のチームになっていることを確かめて ⌘R
4. 初回は iPhone の 設定 → プライバシーとセキュリティ → デベロッパモード をオンにし、設定 → 一般 → VPNとデバイス管理 で開発者証明書を信頼する

subpcからSwiftのコンパイルだけを確かめるときは、issue-deckの `scripts/ios-precheck.sh`（Mac miniへSSHでビルドを依頼する）を使います。

## TestFlight で配布する

本番デプロイ（`Deploy to Production`）が成功すると `.github/workflows/ios-testflight-trigger.yml` が `ios-testflight.yml` を起動し、
**iOSの配布物（`ios/StatusHub/`・`ios/StatusHub.xcodeproj/`・`ios/UsageWidget/`・`ios/Shared/`・`ios/Config/`）に変更があるときだけ**配る（#771）。Web側だけの変更ではスキップされ、理由が実行結果のサマリーに出る。
段階ごとに別ジョブ・別ステップで、成否が分かれて見える。

`判定（detect）→ 署名・ビルド・アップロード（build）→ 処理待ち・内部グループ配布（testflight）`

- **判定**は「最後に配布し終えたコミット」との差分（タグ `ios-testflight/<ビルド番号>`）。印は内部グループへの割当てが済んだあとにだけ付けるので、失敗した配布の変更は次の判定にも残る。印が無い（初回）ときは必ず配る
- **ビルド番号**は `run_number*100+run_attempt`（再実行でも重複しない）。版番号は `package.json` の `version`（`project.pbxproj` の `MARKETING_VERSION` とずれていれば止まる）
- **二重アップロードしない**: アップロード前に App Store Connect で同じビルドの有無を確かめ、あれば飛ばす。失敗した run は「Re-run failed jobs」か、同じ `sha` で手動実行し直す
- アーカイブは署名せず、書き出しでクラウド署名する（使い捨てランナーが開発用証明書を作り続けないため）。署名済みIPAはartifactへ載せない
- **署名なしのアーカイブには entitlements が入らず、書き出しのクラウド署名でも付かない**（書き出しはアーカイブ内の署名のentitlementsを元にする。#789）。
  そのまま配ると書き出しは成功するのに `aps-environment`・`keychain-access-groups` が落ち、通知の「端末の登録に失敗しました」・ウィジェットのトークン共有の失敗になる（TestFlight 201・301）。
  そのため、アーカイブ後に `ios/scripts/embed-entitlements.sh` が証明書を使わない仮署名（`codesign --sign -`）で `Config/*.entitlements` を埋め込み、
  書き出したIPAを `ios/scripts/verify-entitlements.sh` で検査する（本体の `aps-environment=production`・本体と拡張の `keychain-access-groups`。足りなければアップロードせずに止まる）。
  Xcodeに仮署名させる指定（`CODE_SIGN_IDENTITY=-`）はiOSでは「provisioning profileが要る」で止まるため使えない。**拡張を足したら `embed-entitlements.sh` の表にも足す**（無いと止まる）。
  手元で確かめるときは `codesign -d --entitlements - <.app>` か、`verify-entitlements.sh <.ipa> production`
- **手動実行**（Actions の「iOS TestFlight」）: `sha`（main上のコミット。空なら先端）・`dry_run`（判定だけ）・`force`（変更が無くても配る）。初回は `dry_run` → 通常実行の順に確かめる
- **判定は版番号の更新だけの差分を除く**（リリースのたびに `sync-version.mjs` が `MARKETING_VERSION` を書き換えるため）。
- **develop→main のPR**に配布物の変更があると、`ios-rebuild-notice.yml` が「iOSアプリの更新が必要です」とコメントする。これは「そのPRで入る変更」の通知で、前回の未配布分（失敗した配布の残り）は拾わない
- TestFlightのビルドは90日で切れる。Webだけの更新が続いたら `force` で配り直す
- 実行環境は `xcode-27`（Xcode 27のイメージ。`project.pbxproj` が `objectVersion = 110` のため。GA後に移るときはワークフローの `runs-on` を直す）

| 項目 | 値・運用 |
|---|---|
| App Store Connect のアプリ | 名前 `StatusHub`・Bundle ID `com.gucchii.statushub`・チーム `6AA3WFTR94`（初回だけ手作業） |
| 輸出コンプライアンス | `INFOPLIST_KEY_ITSAppUsesNonExemptEncryption = NO`（標準のHTTPS通信のみ） |
| アイコン | `AppIcon.appiconset` の1024px（アルファ無し）。`public/icons/icon-maskable.svg` から `scripts/generate-icons.sh` で書き出す |
| 版番号（`MARKETING_VERSION`） | `package.json` の `version` と揃える。リリースの版上げ（`npm version`）が `package.json` の `scripts.version` から `sync-version.mjs` を実行して同じコミットへ含める。手動でも `node ios/scripts/sync-version.mjs`（冪等） |
| 判定・処理待ちのスクリプト | `ios/scripts/ios-changes.mjs`・`ios/scripts/asc-api.mjs`（Node標準のみ）。書き出し設定は `ios/scripts/ExportOptions.plist`（Actions用。`destination: export`） |

### 初期設定（一度だけ・本人操作）

1. [App Store Connect](https://appstoreconnect.apple.com/) → マイApp → 「+」→ 新規App。プラットフォーム iOS・名前 StatusHub・プライマリ言語 日本語・Bundle ID `com.gucchii.statushub`・SKU は任意（例 `statushub`）。Bundle ID が候補に出ない場合は Developer サイトの Identifiers で `com.gucchii.statushub` を先に登録する
2. TestFlight →「内部テスト」にグループを作り、自分を追加（内部グループが複数ある場合は repository variable `TESTFLIGHT_GROUP` に名前を指定）
3. APIキーは**新しく作らず共用**する（チーム単位）。1Password の `apps/AppStoreConnect`（`key-id`・`issuer-id`・`key-p8`）を `.github/secrets-manifest.tsv` が参照し、`ASC_KEY_ID`・`ASC_ISSUER_ID`・`ASC_KEY_P8` としてGitHubのsecretへ同期する（`scripts/sync-github-secrets.sh`。VPSへは配らない）。**クラウド署名にはAdmin権限のキーが要る**（「App管理」では署名できない）。認証エラーが続くときは、キーの失効・権限を確かめる
4. サーバー側の確認（下記「Supabase側の設定」）

### 手元（Mac）からの配布（予備）

Actionsが使えないときのための予備として、`ios/scripts/upload-testflight.sh`（と subpc から呼ぶ `remote-upload-testflight.sh`）を残している。
**通常は使わない**（Mac miniの `op` が応答しないなど、手元の環境に依存するため。#771）。使うなら Mac の前で
`op run --env-file=ios/asc.env.tpl -- ios/scripts/upload-testflight.sh`。ビルド番号が日時（`YYYYMMDDHHMM`）でActionsの採番（`run_number*100+run_attempt`）より桁違いに大きいため、**同じ版で手元から先に上げると、その後のActionsのビルドは番号が小さいとして拒否される**。手元で上げたら、`IOS_BUILD_NUMBER` でActionsの値より小さい番号を指定するか、版（`package.json`）を上げてから配る。
Actionsの配布と混ぜると番号の大小が逆転しうる（Actionsの値のほうが大きいので、手元で上げたビルドは古い扱いになる）。

## 開発環境と本番の切り替え

`StatusHub/AppConfig.swift` の `baseURL` だけを変えます。LAN IP の `http://` のままでは Supabase Auth のリダイレクトが戻れないため、sslip.io 等のホスト名を使います。**戻すのを忘れてコミットしないこと**（`node ios/scripts/check-consistency.mjs` と `npm test` が本番URLかを確かめます）。

## Supabase側の設定

認証シートが開くのは Web版の `/auth/native/start` で、Supabase・Google に返るのは既存の `https://admin.gucchii.com/auth/callback` だけです。`statushub://` へ戻すのはサーバーで、許可リストには登録しません。

ただし戻り先が `/auth/callback?native=1&challenge=…` とクエリ付きになります。Supabase の Redirect URLs が完全一致だけだと弾かれる可能性があるため、**実機で最初のログインが通るかを確かめてください**。通らなければ `https://admin.gucchii.com/auth/callback**` のようにワイルドカードを足します（共有Supabaseプロジェクトの設定）。

## 仕組み

### Googleログイン（認証シート → 引き継ぎコード → WebView）

`ASWebAuthenticationSession` と `WKWebView` は Cookie を共有せず、GoogleはWebView内でのログインを拒みます。StatusHub のログインは `@supabase/ssr` の Cookie セッションなので、次の方式でWebViewへ引き継ぎます。**認証シートは毎回エフェメラル**（Safariの既存ログインに触れない代わりに、毎回Googleの入力が要る）。

1. Web の `/login` の「Googleでログイン」（素の `<a href="/auth/signin">`）を、アプリが捕まえてWebView内では開かない
2. アプリが PKCE の `verifier`（乱数）と `challenge`（S256）を作り、認証シートで `/auth/native/start?challenge=…` を開く
3. Google → Supabase → サーバーの `/auth/callback?native=1&…`。**共通アクセス設定による許可判定とログイン通知は Web版と同じ箇所**で行い、許可外は `statushub://auth-callback?error=not_allowed`
4. サーバーはセッションのトークンを**プロセス内に60秒だけ**置き（`src/lib/native-auth/handoff.ts`。`globalThis` に1つ）、トークンではなく一度限りのコードだけを `statushub://auth-callback?code=…` で返す。認証シート側の `sb-` Cookie は消すが、セッションは失効させない
5. アプリはWebViewの中から `POST /auth/native/consume`（本文に `code` と `verifier`、CSRF対策の `x-requested-with` ヘッダ付き）を呼び、通常の Supabase SSR Cookie を受け取ってからトップを開く（ここでも許可を再確認する）

使用済み・期限切れ・verifier不一致のコードはすべて同じ拒否です。トークンは、URL・アプリのログ・Swiftのコードのどこにも出ません。コードは `verifier` が無ければ消費できないので、他のアプリが `statushub://` を横取りしてもログインできません。

- **PM2を複数プロセスにすると成り立たない**（発行と消費が別プロセスに当たりうる）。そのときは保管先をSQLite等へ移す
- サーバーが発行から消費までの間に再起動すると、そのログインは失敗する（もう一度押せばよい）

### ログアウト・セッション失効

ログアウトは Web のフォーム（`POST /auth/signout`）のままで、このアプリのセッションだけを終わらせます（`signOutLocally()`・scope: local）。共有Supabaseの他アプリ・他端末はログアウトされません。ログイン状態は WKWebView の既定データストアに残り、再起動しても維持されます。

### 外部リンク・通信失敗・ダイアログ

- StatusHubと同一オリジン（スキーム・ホスト・ポート）だけをWebView内で開き、他（Kumaのモニター画面・GitHub等）はSafariで開く（`AppConfig.isAppURL`）
- 通信できない・5xx のときは `ConnectionErrorView` が理由と「再読み込み」を出す。回線が戻れば自動で読み直す
- `alert` / `confirm` は `WKUIDelegate` で実装（無いと確認が常に「キャンセル」になり、モニターの削除などが黙って効かない）

## 実機での確認（初回）

| 項目 | 結果 |
|---|---|
| ログイン → アプリへ復帰 → ダッシュボードが出る | 未確認 |
| 再起動後もログインが維持される | 未確認 |
| ログアウトしても他アプリ・他端末のログインが外れない | 未確認 |
| 外部リンクがSafariで開く | 未確認 |
| 機内モードで「インターネットに接続できません」→ 解除で自動再読み込み | 未確認 |
| メニューの「通知」行が「非対応」とPWAへの案内を出す | 未確認 |
| iPadの横向き・縦向きで全画面に表示され、ウィンドウ表示でも左上の操作ボタンがヘッダーに重ならない | 未確認 |
