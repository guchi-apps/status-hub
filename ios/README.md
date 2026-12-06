# StatusHub iOSアプリ

本番StatusHub（`https://admin.gucchii.com/`）をiPhoneの独立したアプリとして開くための、SwiftUI + WKWebView の薄い殻です（#760）。
**画面・機能はすべてWeb版（既存サーバー）が正本**で、ここには「Web版を開く・Googleログインを認証シートで往復させる・通信できないときに再試行させる」ことしか書いていません。方式・署名・配布手順は Morrow・YoteiFlow の `ios/` と同じ構成です。

| 項目 | 値 |
|---|---|
| 表示名 | StatusHub |
| Bundle ID | `com.gucchii.statushub` |
| 署名 | Automatic（Apple Developer Program のチーム `6AA3WFTR94`。Morrow・YoteiFlow と同じチーム） |
| 対応 | iPhone・縦向き・iOS 18以上 |
| Xcode scheme | `StatusHub`（共有スキーム。`xcshareddata/xcschemes`） |
| 認証シートの戻り先 | `statushub://auth-callback` |
| Push Notifications | 使う（APNs。#763。`ios/Config/StatusHub.entitlements` の `aps-environment`） |
| Associated Domains / App Group / Widget | 使わない |

## 更新が要る場所

| 変えたもの | Web/PWA | iOSアプリ |
|---|---|---|
| 画面・機能・サーバー（`src/`） | mainへマージ → 自動デプロイ | 何もしなくてよい（次に開いたとき新しい画面が出る） |
| アプリの殻（`ios/StatusHub/`・`ios/StatusHub.xcodeproj/`） | 影響なし | Xcodeで入れ直す／TestFlightへ新しいビルドを上げる |

TestFlightへの自動配布（Actions）はまだ無く、下の「TestFlight で配布する」の手動経路で上げます。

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

## ビルド方法（Mac + Xcode）

**subpc には Xcode が無い**ため、ビルド・実機確認はMacで行います。

1. Xcode 27系を使う（`project.pbxproj` は `objectVersion = 110`。古いXcodeでは開けない）
2. `open ios/StatusHub.xcodeproj`
3. スキーム `StatusHub`・実行先を自分のiPhoneにし、Signing & Capabilities の Team が Apple Developer Program のチームになっていることを確かめて ⌘R
4. 初回は iPhone の 設定 → プライバシーとセキュリティ → デベロッパモード をオンにし、設定 → 一般 → VPNとデバイス管理 で開発者証明書を信頼する

subpcからSwiftのコンパイルだけを確かめるときは、issue-deckの `scripts/ios-precheck.sh`（Mac miniへSSHでビルドを依頼する）を使います。

## TestFlight で配布する（手動）

**この経路のビルドとアップロードは Mac でしかできません。**

| 項目 | 値・運用 |
|---|---|
| App Store Connect のアプリ | 名前 `StatusHub`・Bundle ID `com.gucchii.statushub`・チーム `6AA3WFTR94`（初回だけ手作業） |
| 輸出コンプライアンス | `INFOPLIST_KEY_ITSAppUsesNonExemptEncryption = NO`（標準のHTTPS通信のみ） |
| アイコン | `AppIcon.appiconset` の1024px（アルファ無し）。`public/icons/icon-maskable.svg` から `scripts/generate-icons.sh` で書き出す |
| 版番号（`MARKETING_VERSION`） | `package.json` の `version` と揃える。リリースの版上げ（`npm version`）が `package.json` の `scripts.version` から `sync-version.mjs` を実行して同じコミットへ含める。手動でも `node ios/scripts/sync-version.mjs`（冪等） |
| ビルド番号（`CURRENT_PROJECT_VERSION`） | アップロードのたびに増える必要がある。手動スクリプトが Archive 時に日時（`YYYYMMDDHHMM`）で上書きする（`IOS_BUILD_NUMBER` で固定も可） |

### 初回だけ（手作業・本人の操作）

1. [App Store Connect](https://appstoreconnect.apple.com/) → マイApp → 「+」→ 新規App。プラットフォーム iOS・名前 StatusHub・プライマリ言語 日本語・Bundle ID `com.gucchii.statushub`・SKU は任意（例 `statushub`）。Bundle ID が候補に出ない場合は Developer サイトの Identifiers で `com.gucchii.statushub` を先に登録する
2. App Store Connect API キーは**新しく作らず共用**する（APIキーはチーム単位）。1Password の `apps/AppStoreConnect` の `key-id`・`issuer-id`・`key-p8` を `ios/asc.env.tpl` が参照している
3. TestFlight →「内部テスト」にグループを作り、自分を追加
4. サーバー側の確認（下記「Supabase側の設定」）

### ビルドを上げるたび（subpc から1コマンド）

**Web側が main へデプロイされた後に**、`main` から上げます。

```bash
cd ~/apps/status-hub && ios/scripts/remote-upload-testflight.sh    # Mac で main を取り込み、TestFlight へ上げる
```

- Mac 側の前提: チェックアウトが `$HOME/apps/status-hub` にある（別の場所なら `MAC_REPO_DIR='$HOME/x'`）・Xcode・1Password CLI（`op`）にサインイン済み・ログインキーチェーンが開いている
- `MAC_HOST`（既定 `guchimac-mini`）・`MAC_REPO_DIR`・`IOS_BRANCH`・`IOS_SKIP_PULL=1`・`IOS_BUILD_NUMBER` を環境変数で上書きできる。作業ツリーに未コミットの変更があると中止する
- Mac の前にいるなら `op run --env-file=ios/asc.env.tpl -- ios/scripts/upload-testflight.sh`
- スクリプトは `check-consistency.mjs` → `xcodebuild archive` → `xcodebuild -exportArchive`（App Store Connect へ直接アップロード）を順に実行し、**どれかが失敗したらそこで止まる**。終了コードをパイプで隠さないこと（`| tee` 等を付けない）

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
