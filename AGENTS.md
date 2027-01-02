<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# status-hub（旧 ops-dashboard）— エージェント向けガイド

自宅VPS・DeskMini・AI利用枠などの状態を1画面で見るための個人向けダッシュボード。技術スタックと
セットアップ手順は [README.md](./README.md) を参照する。ここにはエージェント（Claude Code）が守る
運用ルールと、READMEに書かれていない判断基準だけを書く。

**GitHubのリポジトリ名だけを `status-hub` に改めた（#457）。** PM2のプロセス名・systemdユニット名・
1Passwordの `apps/ops-dashboard` アイテム・VPS上の置き場（`/home/github-user/apps/ops-dashboard`）・`NOTIFY_APP` などの識別子は本番が参照しているため
`ops-dashboard` のまま据え置いている。**これらを黙って改名しないこと**（改名するなら手作業を伴う別Issueにする）。
本番デプロイのgate（`app-deploy-gate`）のアプリ名も、置き場とPM2のプロセス名に合わせて `ops-dashboard` にしている（#607。下の「本番デプロイ」）。

**GitHub Actions 上での無人実行は、このリポジトリをチェックアウトしたワークツリーしか参照できない。**
ローカル実行ではユーザー個人環境のグローバルルール（`~/.claude/CLAUDE.md`）も読み込まれるが、
無人実行では読み込まれない。したがって無人実行でも守られる必要があるルールは、このファイルに
明文化しておく必要がある。

## 検証コマンド

**このリポジトリには `typecheck` の npm script が無い。** CI（`.github/workflows/ci.yml`）は
下記の4つを実行している。**存在しないコマンドを探さず、下記を使うこと。**

| 目的 | コマンド |
|---|---|
| Lint | `npm run lint` |
| 型チェック | `npx tsc --noEmit` |
| テスト | `npm test` |
| ビルド | `npm run build` |

`npm run build` はラッパーを通さないため無人実行から使える。DBは使わない（`prisma/` を持たない）ので、
マイグレーションやシードの手順は無い。

### 自動テスト（`npm test`）

Node標準の `node:test` で `src/**/*.test.ts` を実行する（#279）。**テストランナーやモックの
パッケージは足さない。** 枠の同定（リセット時刻のずれの許容）・使用額の減少をリセットとみなす判定・
期限切れ購入の除外・日の区切りの6時間ルールなど、境界の判定が集中している `src/lib/ai-usage/` の
処理を対象にしている。「作り物の値を流して確かめる」ことになる変更は、手で確かめる代わりに
ここへテストを足す。

- **TypeScriptはNodeの型除去でそのまま読む。** 列挙型（`enum`）・パラメータプロパティなど、
  型を消すだけでは動かない構文はテスト対象のコードに書けない
- **`@/` の解決は `scripts/test-alias-loader.mjs`**（`--import` で `scripts/test-register.mjs` が登録）。
  tsconfig の `paths` と同じ `@/*` → `src/*` の対応を、`.ts`・`/index.ts` を探す形で再現している。
  **`paths` を変えたらここも合わせる**
- **記録ファイルはテストごとの一時ディレクトリへ向ける**（`test-support.ts` の `redirectStateFile`。
  `AI_USAGE_HISTORY_PATH` などの環境変数を差し替える）。本番の `.data/` を触らない。時刻は関数の引数
  （`now`）か、スナップショットの `fetchedAt` で渡す。`Date.now()` を直接読む処理は、そのぶん
  テストしづらいので、テストを書くなら引数で渡せる形にする
- 追加した `*.test.ts` は `tsc --noEmit` と ESLint の対象にもなる。**`use` で始まる関数は
  React Hookとして扱われて lint が落ちる**ため、テスト用の補助関数の名前に `use` を付けない

### 開発サーバーでの画面確認

**`/login` 配下以外の全ページはログイン必須**（`src/lib/public-paths.ts` の `PUBLIC_PATH_PREFIXES`。`src/proxy.ts` が参照）で、
Supabaseのセッションが無いと `/login` へリダイレクトされる。`.env.local` が無いworktree
（GUIが無くOAuthを完了できない環境を含む）では、素の `curl` で画面を確認できない。

**`public/` 配下の静的ファイルも proxy を通る。** Next.js が自動で除外するのは
`_next/static` ・ `_next/image` などだけで、`public/` に置いたファイルは `config.matcher` の
除外か `PUBLIC_PATH_PREFIXES` に載せない限り、未ログインだと `/login` へ307で飛ばされる
（ログイン画面のファビコンが出なくなる。#165）。ログイン画面から参照される静的ファイルを
足すときは `src/proxy.ts` の `config.matcher` の除外に追記する。

ログイン不要な描画だけを確かめたい場合は、`PUBLIC_PATH_PREFIXES` に載っている `/login` 配下へ
**一時的な確認用ルート**（例: `src/app/login/preview-xxx/page.tsx`）を置き、ダミーのSupabase
環境変数を与えて `npm run dev` を起動すれば `curl` で描画結果を取得できる。

`.env.local` が無いworktreeでは、ポートとSupabaseの変数をコマンドに直接渡す。**`src/proxy.ts` が
読むキーは `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`** で、`..._ANON_KEY` を渡しても全リクエストが
500になる（値の中身は検証されないのでダミーでよい）。

```bash
PORT=17096 NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co \
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=dummy npm run dev
```

レスポンシブの確認は `curl` では見た目まで分からないため、取得したHTMLの `class` に狙った
ユーティリティ（`hidden sm:flex` など）が乗っているかと、`/_next/static/chunks/*.css` にその
クラスが生成されているかで確かめる。
**確認後は必ずそのルートを削除し、`.next` を消してから `npx tsc --noEmit` をやり直す**
（消したルートの型定義が `.next/dev/types/` に残り、存在しないモジュールとして型エラーになる）。

**開発サーバーのPIDは `lsof -ti :<ポート>` ではなく `ss -ltnp` で引く。** `next dev` はIPv6の
`*:<ポート>` で待ち受けており、このホストでは `lsof -ti` が空を返すことがある（#237）。空のまま
止めたつもりになると、動き続けたサーバーが `.next/dev/types/` を書き戻し、上の型エラーが消えない。

```bash
ss -ltnp | grep ':17096 '   # users:(("next-server",pid=…)) のpidだけを kill する
```

ダッシュボード本体（`DashboardShell`）は確認用ルートからでもそのまま描画できる。`DashboardDataProvider`
に `initial={{ uptimeKuma: { monitors: [], error: null }, uptimeRobot: { monitors: [], error: null } }}` を渡せば、実データが無くてもタブの構造まで
HTMLに出るため、レイアウトやクラスの確認はこれで足りる（#136）。

## 本番のメモリ設定（PM2）

RSSを下げるため、次の2点を入れている（#291。guchi-apps/issue-deck#3017・#3027のカナリア横展開）。

- **`next.config.mjs` をTypeScriptに戻さない。** `next.config.ts` だと本番の `next start` が設定を
  トランスパイルするためだけにSWCのネイティブバイナリを読み込み、そのまま常駐する（issue-deckの実測で
  RSS約43MB・スレッド12本ぶん）。型は `// @ts-check` とJSDocで付け、`tsconfig.json` の `include` へ
  `next.config.mjs` を個別に足して `npx tsc --noEmit` の対象に残している（`**/*.ts` では `.mjs` は対象にならない）
- **`deploy/ecosystem.config.js` の `--max-semi-space-size=8`** は若い世代の上限。Node 24は既定で大きく
  取ってヒープが膨らむため明示している。**Nodeのメジャーを上げたら測り直す**（既定値はV8の版で変わる）。
  `max_memory_restart` を先に下げると再起動ループになる（issue-deck#1546・#2331）ので、変えるなら
  反映後の `VmHWM` を測ってから（下の「反映前後の実測」）
- `deploy.yml` はアーカイブに設定ファイル名（`next.config.mjs`）を書いている。旧配布物の掃除はVPSのgateが前回の配布物の一覧から行う（#607）ため、名前を変えたらアーカイブ側を直す

### 反映前後の実測（#304）

v0.32.2（上の2点を入れたリリース）のデプロイ前後を本番で測った値。**測定には `sudo`（`github-user` のPM2）が
要るため、エージェントは代行できない。**

```bash
sudo su github-user -s /bin/bash -c 'pm2 describe ops-dashboard | grep -E "restarts|uptime|Used Heap|Heap Size|memory"; P=$(pm2 pid ops-dashboard); grep -E "VmRSS|VmHWM|Threads" /proc/$P/status'
```

| | 反映前（v0.32.1・稼働13h） | 反映後（v0.32.2・稼働4h） |
| --- | ---: | ---: |
| `VmHWM`（起動からのピーク） | 246.6 MB | **159.6 MB** |
| `VmRSS`（その時点） | 132.9 MB | 158.9 MB |
| `Threads` | 14 | **11** |
| `Used Heap` / `Heap Size` | 49.34 / 54.12 MiB | 53.85 / 64.36 MiB |
| `restarts` | 0 | 0 |

- **比べるのは `VmHWM` だけ。** `VmRSS` はその時点の値で、稼働時間が違うと比較にならない（反映前は
  ピークから戻った後の値、反映後はまだピーク付近）。反映後のほうが `VmRSS` は大きいが、悪化ではない
- **効いたのは `.mjs` のほう。** スレッドが14→11に減っており、SWCが読み込まれていない。`Heap Size` は
  下がっていないので `--max-semi-space-size=8` の寄与はほぼ無い。ops-dashboardは元からヒープが50MB台で、
  issue-deck（195MB→85MB）のような削り代が無いため
- **`max_memory_restart` は `320M` のまま据え置く。** 閾値を下げても使用量は減らず（PM2が殺す時期が
  早まるだけ）、再起動ループの前例がある。反映後のピークは稼働4時間時点の値でしかなく、反映前は13時間で
  246.6MBまで伸びていた。下げるなら、同じ稼働時間どうしで比べたピークを取ってから

## iOS 27のPWAが自動で付けるヘッダーのぼかし

iOS 27のホーム画面Webアプリは、画面上端に「有効な固定ヘッダー」（CSSの`position: fixed`かつ
高さ10pxを超える要素）が無いと判定すると、**実際の描画結果とは無関係にその判定だけで**
半透明のプログレッシブブラーをステータスバー周辺へ自動で付ける
（https://qiita.com/na-trium-144/items/0add98a80ca2391e3f17 。#361。KurashioやDaySpanでも同じ
症状を確認）。以前の#347の調査で`backdrop-filter`・`blur`・`position: fixed`のいずれもこの
リポジトリに存在しないと確認していたのは事実だが、それ自体が「固定ヘッダー無し」と判定されて
ブラーが出る条件だったと分かった。**別のエンドポイントやコード上の原因を探さないこと。**

- `opacity: 0` / `visibility: hidden` / `display: none` はこの判定から外れて無効。
  `background-clip: text` で「有効な背景を持つ固定要素として認識されるが、テキストが無いため
  何も描画されない」ダミー要素（`.ios-status-bar-blur-fix`。`globals.css` の`@layer base`・
  `layout.tsx` の`<body>`直下）を実DOM要素として置き、判定条件だけを満たしてブラーの発生自体を止める
- DaySpanは先に色ずれ（`theme-color`・manifestの`theme_color`・ヘッダー色が不一致）が原因の
  ブラーの中の色混ざりを別途修正していたが、StatusHubは背景色・`theme-color`・manifestの
  `theme_color`が元からライト/ダーク共通の同一色（`#071B38`）で揃っているため、この対応は不要
- この判定はAppleの非公式な内部挙動のため、iOSの将来のバージョンで条件が変わりうる

## 監視（Kuma・UptimeRobot）の取得失敗

`fetchUptimeKumaDashboardMonitors` / `fetchUptimeRobotMonitorsServer` は `MonitorFeed`
（`src/lib/monitor-feed.ts`、`{ monitors, error }`）を返す（#276）。**失敗と「モニター0件」を区別するため、
失敗を `[]` で返す形に戻さないこと。** 区別が無いと、Kumaが落ちたとき監視チップが黙って消え、
片方だけ落ちたときは残りの件数で「すべて正常」と出る。

- `error` は画面に出す短い理由（`HTTP 500`・`接続できません`・`応答の形式が想定と異なります`・
  `APIエラー: <type>`）。トークンやURLなど秘匿値を含めない
- **未設定（ベースURL・スラッグ・APIキーが無い）は失敗ではなく `error: null`・0件**。未設定の系統は
  チップにも数えず、worktreeでそのまま動かしてよい
- 失敗はチップ（`monitorChip`）・概要タブの見出しとタイル・監視タブのカードで `danger` として出す。
  片方だけ失敗したときは、チップの値を「一部 取得不可」にして残りの件数は注記へ回す
- `GET /api/uptime-kuma`・`GET /api/monitors` は失敗でも200で `{ monitors: [], error }` を返す。
  `monitors` は残してあるので、それだけを読む呼び出し元（AIDE）は変わらず動く。`error` を見るかは呼び出し元次第

## AIDEの動作状況（AIDEタブ）

AIDEタブは `aide.gucchii.com/status` と同じ内容を、AIDEの `GET /api/status`（guchi-apps/aide#276）から
読んで出している（#237）。**状態はAIDEのプロセス内の値（稼働時間・MCPアクセスの記録・トークン数）から
組み立てられるため、AIDEのデータファイルを直接読む形にはできない。**

- **応答の形の正はAIDE側**（`src/core/views/health.ts` の `Health`）。`src/types/aide-status.ts` はその写しで、
  AIDE側を変えたら合わせ直す。骨格が合わないときは画面ごと落とさず「取得不可」になる（`isStatusPayload`）
- **トークンは `AIDE_STATUS_TOKEN`（AIDE側は `AIDE_STATUS_SECRET`）で、`OPS_API_TOKEN` とは別。**
  `OPS_API_TOKEN` はAIDEがこちらを読む向きのもので、同じ値にすると片方が漏れたときに両方向とも読める。
  AIDEの `AIDE_READ_SECRET` も流用しない（残高のAPIまで読めてしまう）
- **トークンの正は1Passwordではなくissue-deckの共有トークンAPI**（`src/lib/shared-token.ts`。#444）。
  `readAideConfig()`（`src/lib/aide-status.ts`）が起動のたびに`GET $ISSUE_DECK_URL/api/shared-tokens?name=AIDE_STATUS_TOKEN`
  を叩き、結果をプロセス内に10分キャッシュする。取得に失敗したら直前の値を使い続ける。
  **環境変数 `AIDE_STATUS_TOKEN` へのフォールバックは撤去した**（#610。`.github/secrets-manifest.tsv`・`deploy.yml` からも配布を外した）。
  **`isAideStatusConfigured()`は同期関数のまま**（タブを出すかの判定に使うため）で、実際に取得を試みず
  「共有トークンAPIの設定（`ISSUE_DECK_URL`・`SHARED_TOKEN_API_SECRET`）が揃っているか」だけで判定している
- **`OPS_API_TOKEN` も同じ共有トークンAPIから取る**（#448。`src/lib/ops-api-token.ts` の `readOpsApiToken()`）。
  受ける側（`requireSessionOrApiToken()`。セッションで通る場合は取得を待たない）・連携先へ送るBearer・TypeSafe使用量
  の3か所でキャッシュを共有し、利用元は `ops-dashboard` で記録される。環境変数（`OPS_API_TOKEN`・別名の
  `TYPESAFE_USAGE_TOKEN`）へのフォールバックは撤去した（#610）。**取得できているかは
  issue-deckの設定画面の利用元表示で確かめる**。取得できないとトークン経路・TypeSafeカード・アプリ別AI利用の連携先への送信が止まる
- 取得に失敗したときのステータスで原因を切り分ける。401はトークンのずれ、503はAIDE側の未設定、
  404はAIDEにAPIがまだ無い（デプロイ前）
- `ISSUE_DECK_URL`+`SHARED_TOKEN_API_SECRET`が未設定ならタブもチップも出ない。worktreeでそのまま動かしてよい
- **「定期ジョブ」の行を押すと実行記録のモーダルが開く**（#387。`job-history-modal.tsx`）。ただしAIDEは
  実行記録をジョブごとに直近1件しか持たず、履歴（`jobs[].recentRuns`・新しい順・最大30件）を返すのは
  guchi-apps/aide#441の対応後。それまでは任意フィールドが届かず「実行記録がありません」の空状態になる。
  **こちらで履歴を貯め直す形にはしない**（AIDE側が正）。モーダルは、タブ切り替えの transform の中では
  `fixed` が画面基準にならないため `createPortal` で body 直下に出している

### 定期ジョブの担当ホスト（#668）

AIDEタブの「定期ジョブの担当ホスト」は、AIDEの `GET/POST /api/worker/assignment`（guchi-apps/aide#891）を
読んで出し、切り替えを中継するだけ。**担当の状態の正はAIDE（VPS）にあり、StatusHubに複製や記録を持たない。**

- 表示は `/api/aide-status` の取得に相乗りし（`workerAssignment`）、読み取りは `AIDE_STATUS_TOKEN` を流用する。
  担当ホストの取得だけ失敗しても、動作状況のほうは落とさない
- **切り替えは別のトークン `AIDE_WORKER_CONTROL_TOKEN`**（AIDE側の `AIDE_WORKER_CONTROL_SECRET` と同じ値。1Passwordは
  `op://apps/aide/worker-control-secret` を直接参照）。AIDEが環境変数でしか読まないため、共有トークンAPIではなく環境変数で受ける。
  読み取りのトークンで切り替えまで通る形にしない
- `POST /api/aide-status/worker-assignment` は共通アクセス設定の**管理者だけ**（`requireAdminForApi`＋`rejectCrossSiteRequest`）。
  管理者以外・トークン未設定では画面に切り替えの操作を出さない
- 閾値（引き継ぎ15分・戻し30分）はAIDEの応答の `policy` を使い、こちらで値を持たない。見通しの文は `src/lib/aide-worker-assignment.ts` の
  `hostOutlook` で、AIDEの `evaluate` と同じ順に読む。AIDE側の判定を変えたら合わせる
- 固定中（`mode` が `auto` 以外）はタブ帯の「AIDE」に「固定」を出す（解除し忘れに気づけるように）

## 監視モニターの表示名の変更

監視タブのカードの鉛筆ボタンで、モニターの表示名を変えられる（#479）。**名前はこのダッシュボードの
`.data/monitor-display-names.json`（`{"kuma:12": "名前"}` の形。環境変数 `MONITOR_NAMES_PATH` で差し替え可）にだけ
持ち、Kuma・UptimeRobot 側のモニター名は変えない。** UptimeRobot は読み取り専用キーで書けず、Kuma の
改名は socket 経路（`uptime-kuma-admin.ts`）頼みで壊れやすいため。別の経路で改名を探さないこと。

- 上書きは取得結果へ適用する（`applyMonitorDisplayNames`）。`name`（UptimeRobotは `friendly_name`）が
  変更後の名前になり、変更済みのときだけ `originalName` が付く。`/api/uptime-kuma`・`/api/monitors` を読む
  AIDEにも変更後の名前で届く
- キーは `kuma:<id>` / `robot:<id>`。IDは別系統で重なるため系統を前に付ける。空文字で保存すると上書きを消す
- 書き込みは `PUT/DELETE /api/monitor-names`（セッション＋`rejectCrossSiteRequest`。`OPS_API_TOKEN` では通さない）
- ダイアログは portal で body 直下へ出す（カードが外部リンクの `<a>` で、タブ切り替えの transform もあるため）。
  クライアントが読む定数は `node:fs` を含む `monitor-names.ts` ではなく `monitor-source.ts` に置く

## Uptime Kuma へのモニター登録

**Uptime Kuma にはモニターを作るREST APIが無い**（1.x・2.x とも）。公開されている
`/api/status-page/*` は読み取り専用で、作成できるのは**管理者としてログインした socket.io
セッションから `add` イベントを送る経路だけ**（v1.23.17 の `server/server.js:643`）。
別のエンドポイントを探さないこと。`src/lib/uptime-kuma-admin.ts` がこの経路を実装している。
公式に約束された仕様ではないので、Kumaを更新したらここが最初に壊れる。

- **`add` だけではダッシュボードに出ない。** この画面はモニターを公開ステータスページ
  （`/api/status-page/<slug>`）から読んでいるため、作成したあと `saveStatusPage` でその
  ページへ載せるところまでやって初めて一覧に並ぶ
- **`saveStatusPage` はグループとモニターの割り当てを丸ごと置き換える。** 送らなかった
  グループは消えるので、いま公開されている `publicGroupList` を読み直し、末尾に1件足したものを
  送り返す。差分だけを送る形にはできない
- **登録は `serialize` で1件ずつ通している**（#278）。「一覧を読む → 足す → 丸ごと保存」なので、
  並行して走ると後から保存した側が先の1件をページから外し、同じURLのモニターも二重に作られる。
  画面の「モニター追加」とサーバー間呼び出しは同じプロセスの同じ関数に入るため、この直列化で足りる
  （PM2を複数プロセスにしたら成り立たない）
- **グループ一覧は公開APIから読むしかない。** 管理者socketの `getStatusPage` は設定しか返さず、
  グループ一覧を返すイベントは無い。公開APIはKumaが応答を数分キャッシュすることがあり、古い一覧を
  読むと直前に足したモニターを外して保存してしまうため、`?_=<時刻>` を付けてキャッシュのキーを
  毎回変えている（Kuma側はクエリを見ない。Kumaを更新したら挙動を確かめ直す）
- **ページの設定は公開APIではなく管理者socketの `getStatusPage` から取る。** 公開APIが返す
  `config` には `domainNameList` が無く、それを渡して保存するとドメイン設定が消える
- **`login` の応答は、2要素認証が有効だと `{ tokenRequired: true }` で `ok` を持たない**
  （`server/server.js:377`）。`ok` だけを見ていると「拒否された」と誤って報告する
- **モニターは画面が送るのと同じ形で渡す。** サーバー側は受け取ったオブジェクトを RedBean の
  bean へ丸ごと import するだけで既定値を補完しない。`src/pages/EditMonitor.vue` の
  `monitorDefaults` を写した定数を `uptime-kuma-admin.ts` に持たせてあるので、Kumaを
  更新したときはそこを合わせ直す

`UPTIMEKUMA_USERNAME` / `UPTIMEKUMA_PASSWORD` が未設定なら登録機能は無効になり、監視タブの
「モニター追加」はKumaの `/add` を開くリンクへ戻る。設定を欠いたまま壊れないので、worktreeで
そのまま動かしてよい。

### モニターの削除（#735）

監視タブのKumaカードの鉛筆 →「Uptime Kuma から削除…」で、`DELETE /api/uptime-kuma/monitors/<id>` が
socket の `deleteMonitor` を送る。**稼働履歴ごと消え、元に戻せない。** 守ること:

- **管理者の画面セッションだけ**（`requireAdminForApi`＋`rejectCrossSiteRequest`）。サーバー間トークンでは通さない
- **消せるのはダッシュボードのステータスページに載っているモニターだけ。** IDの指定だけで画面に出ないモニターを
  消せる形にしない。判定は登録と同じ `serialize` の中で、ページを読み直して行う
- ページの保存し直しは要らない。v1.23.17 の `deleteMonitor` は `monitor_group` を連鎖削除し、公開APIの
  キャッシュ（`apicache`）も消す。Kumaを更新したら確かめ直す
- UptimeRobot は読み取り専用キーのため対象外
- **`deleteMonitor` の応答の時間切れは失敗にしない**（#742）。つなぎ直してモニター一覧を読み、消えていれば成功、
  確かめられなければ504で「削除できたか確認できません」を返す。一覧が届いていないことを「消えた」と読まない

## アプリ別のAI利用（連携先のアプリが集計した使用量）

「どのアプリが、どのモデルで、どれだけ使ったか」は、**各アプリが使用量APIを持ち、こちらが読みにいく**
形で出している（#325）。応答の形・単価の扱いは README の「アプリ別のAI利用」を参照する。
提供元ごとの利用枠（Claude・ChatGPT）とは別の軸で、そちらのキャッシュ・記録・通知には触れない。

- **アプリから送りつける形（`POST`で受けて `.data/` に貯める）にはしていない。** 過去の推移は見えないが、
  全アプリへ送信処理と保管・認証を足さずに済む。推移が要るなら別Issueで、`history.ts` と同じ
  「観測を積む」仕組みを検討する
- **1行でも形が違う応答は全体を捨てる**（`parseAiAppUsageResponse`）。TypeSafeの `parse` は不正な行を
  捨てて表示を続けるが、こちらは合計が黙って少なくなるほうを避けている。揃えるべきは連携先のアプリ側
- **`inputTokens` を省略した行は「数えていない」（`null`）で、金額も `null`**（#414。research-deskはChatGPT認証のCodex CLIで、DBにはモデル名と実行時間しか残らずトークン数が無い）。合計は数えた行だけを足し、画面に「トークン未集計のアプリを除く」と注記する。Issueの「workrelay」はresearch-deskのこと。連携先のURLは research-desk 側に使用量APIが入ってから `sources.json` へ足す（先に足すと「取得不可（HTTP 404）」の行が出る）
- **連携先の正は `src/lib/ai-app-usage/sources.json`**（#701）。画面の入力・書き換えAPI・`.data/` の保存は廃止したので戻さない。
  追加・変更はIssueを受けてこのファイルをPRで直す。**`OPS_API_TOKEN` の送信先を決めるファイル**なので `src/data/` へ移さない
  （claude-reviewの `risk-paths` から外れる）。本番の配布物に `src/` は入らないため、`fs` で読まず静的importする
- **接続先を公開できない連携先は `urlEnv`**（#852。quiz-live）。指せるのは `AI_APP_USAGE_URL_` で始まる環境変数だけ（他の変数を指すと
  トークンが別用途のURLへ飛ぶ）。そのホスト名・URLをコード・テスト・Issue・PRに書かず、画面の「連携先」にも出さない
- **単価表に無いモデルの金額は `null`（画面では「—」）。** 近いモデルの単価で推測しない。出力トークンを数えて
  いない行も、出力が有料のモデルなら `null`（入力だけの金額を全体の金額として出さないため）。
  合計に金額不明の行が混じるときは、画面に「+」と注記を出す
- **連携先に `issue-deck` が無いあいだだけ、TypeSafeの取得結果をissue-deckの行として
  補っている**（`collect.ts` の `typeSafeAppFromUsage`）。#844で `sources.json` へ issue-deck を足したので、
  いまは補完は止まっている。両方を数えるとJevが二重になる
- **集計の期間は直近7日間に固定**（#844。`ai-app-usage-view.tsx` の `PERIOD`）。24時間・7日間の切り替えに戻さない（何を見ているかが
  分かりにくかった）。24時間の値は「うち24時間」として添えるだけ。各アプリの下のモデル別の内訳は `appModelBreakdown`
- **連携先のアプリが新しいモデルを使い始めたら `models.ts` へ足す。** 無いと名前がIDのまま・金額が「—」になり、
  `claude-sonnet-5-5` のように既存のIDへ前方一致するものは別モデルに合算される（#844で issue-deck のモデルを足した）
- **`/api/ai-app-usage` は `src/proxy.ts` の除外に載せ、ルート側の `requireSessionOrApiToken()` で認証する。**
  AIDEなどサーバー間からも `OPS_API_TOKEN` で読めるようにするため。連携先へ送るBearerも同じ `OPS_API_TOKEN`
  （TypeSafe連携の `TYPESAFE_USAGE_TOKEN` を別名で配っていた時期と同じ考え方。#610で撤去）。URLは https かループバックに限る
- **行の並びは `globals.css` の `.ai-app-row`（grid-template-areas）で3通りに切り替えている。** 列を足すときは
  3つのブレークポイントすべての `grid-template-areas` を合わせる
- **画面確認は2通り。** 描画は `AiAppUsageView`（取得から切り離してある）に作り物の `AiAppUsageSnapshot` を
  渡す `/login` 配下の一時ルートで確かめる（`AiAppUsage` 本体は取得後にしか描かないため、`curl` ではHTMLに出ない）。
  取得の経路は、`node` で `127.0.0.1` に `Authorization: Bearer` を検証する疑似の連携先を立て、
  `sources.json` を一時的に疑似の連携先へ書き換え、`OPS_API_TOKEN` を渡した `npm run dev` へ `curl` する（確認後は必ず戻す）（成功・形式不正・接続失敗の各行を作れる）

## AI利用枠のクレジット（サブスク外）

サブスクの制限枠とは別会計の「クレジット枠」は、**両方とも使用状況のレスポンスに同居している**。
別のエンドポイントを探さないこと（2026-08-30に実レスポンスで確認）。

- **Claude**（`GET /api/oauth/usage`）は同じ内容を `extra_usage` と `spend` の2箇所で返す。
  読むのは **`extra_usage`**（`is_enabled` / `monthly_limit` / `used_credits` / `utilization` /
  `currency` / `decimal_places`）。Claude Code 本体が読んでいるのがこちらで、金額は最小単位
  （USDならセント）。`spend` は同じ値を `amount_minor` + `exponent` で持つ古い形で、
  `src/lib/ai-usage/claude.ts` ではフォールバックとしてだけ残している。
  **リセット時刻はレスポンスに無い**ため、Claude Code と同じく翌月1日として扱う
- **ChatGPT**（`GET /backend-api/wham/usage`）は `credits`（`has_credits` / `unlimited` /
  `balance` / `approx_local_messages`）。**`balance` は数値ではなく文字列**で返る。
  購入した総量は返らないので**使用率（分母）を出せない**——バーではなく残高だけを出す。
  ワークスペースの上限（`spend_control.individual_limit`）は個人アカウントでは `null`

`/api/oauth/usage` の Claude `extra_usage` は前払い残高ではなく、月額上限と当月の使用額を返す。

**Claude.aiの画面に出る前払い残高・購入履歴は、サーバーから取得できない。** Claude Webの非公開API
（`GET https://claude.ai/api/organizations/{org}/prepaid/credits` など）は `sessionKey` cookieを要求するが、
その手前のCloudflareのボット判定で、cookieの有無・User-Agent・curl/Nodeの別によらず
**403（`cf-mitigated: challenge`）**が返る（#252でDeskMiniから確認）。sessionKeyを本番へ渡す経路を
作っても効果は無いので、再挑戦しないこと。#250で入れたsessionKey経路は#252で削除した。

代わりに `src/lib/ai-usage/claude-credit-ledger.ts` の**手入力の台帳**（`.data/claude-credit-ledger.json`）で出している。

- 購入（日付・金額）と「ある時点の残高（補正値）」を画面の「購入と残高を記録」から登録する
  （`POST/DELETE /api/ai-usage/claude-credits`。`/api/ai-usage` 配下はproxyの認証対象外なので、
  ルート側でセッションを確かめている）
- 推定残高 = 補正値 ＋ 補正日より後の購入 − 補正後の使用額。使用額は `extra_usage.used_credits` を
  取得のたびに観測し、**値が減ったら月のリセットとみなしてその値を足す**累計で持つ（暦の月で区切ると、
  提供元が月を切るタイムゾーンとずれて二重計上しうるため）。月末の最後の観測からリセットまでの分は
  取りこぼすので、ずれたら補正し直す運用
- 購入総額は購入日から1年以内（有効期限内）のものだけを合計する。期限切れで消えた残りの差し引きは再現しない
- 台帳の値は提供元の取得をキャッシュから返す回も毎回載せ直す（`applyClaudeCreditLedger`）。
  記録直後に画面へ出すため
- バーの青い区間（購入済み・未使用。#258）の幅は `getReservedPercent` が「推定残高 ÷ 月の上限」で出し、
  使用済みの右隣に描く。**残高が上限の残りを超える分は切る**（右端が上限の位置で止まる）。
  推定残高が無い・上限が無い・残高ゼロのときは出さない。ChatGPTは上限が無いので対象外

**画面確認は `/login` 配下の一時ルートから `parseClaudeUsageResponse` /
`parseChatGptUsageResponse` に実レスポンスを流し込むのが早い。** どちらの提供元も
リフレッシュトークンが要り、worktreeには `.env.local` が無いため実データを直接引けない。

## AI利用枠の再ログイン（#700）

「AI」タブの「再ログイン」は、Claude Code・Codex CLI と同じOAuthの手順を `src/lib/ai-usage/relogin.ts` で行う
（Claudeは認可コード＋PKCE、ChatGPTはデバイス認証）。非公開仕様なので、CLIが変わったらここが壊れる。守ること:

- `POST /api/ai-usage/relogin` は**管理者のセッションだけ**。トークン・認可コード・上流の応答本文をログや画面へ出さない
- 失敗したときは保存済みのトークンに触らない
- 画面で保存した値には `source: "relogin"` が付き、**環境変数が変わらない間はこちらを使う**。失効しても環境変数の
  古いトークンは送らない（再利用検知を避ける）。`StoredTokens` に項目を足すときは、更新時の持ち越し（`...entry`）を崩さない
- 差し替えたら `dropProviderCache` で提供元のキャッシュを切り離す（`entry` だけ消すと、進行中の古い取得に相乗りする）

## AI利用枠の「使い切り」（枠ごとの実績）

**過去の制限枠の実績を返すAPIはどちらの提供元にも無い。** 返るのは常に「いまの枠の使用率」だけなので、
`src/lib/ai-usage/history.ts` が取得のたびに枠ごとの値を `.data/ai-usage-windows.json` へ書き留め、
リセット時刻を過ぎた枠を確定値として扱っている（#244）。別のエンドポイントを探さないこと。

- **記録は「観測できた時点の値」でしかない。** 取得はリクエスト契機でしか走らず、サーバー側の定期実行は
  無い。枠の終了間際に観測が無い枠は実際より低い値で確定するため、`undersampled` を立てて画面では
  斜線で区別している。精度は観測の頻度に依存し、過去に遡って埋めることはできない
- **観測をつないでいるのは `POST /api/host-stats`。** ダッシュボードを誰も開いていない時間帯は
  ブラウザからのポーリングが止まるため、ホストのメトリクス受信を契機に `getAiUsageSnapshot()` も
  回している。**これにより提供元への問い合わせは常時5分間隔になる**（それまでは画面を開いている
  間だけ）。エージェントは1分ごとに届くが、キャッシュ（既定300秒）を挟むので実取得は5分に1回で、
  Anthropicが推奨する180秒以上の間隔は保たれる。**ホストのエージェントが止まると枠の記録も粗くなる**
- **キャッシュは提供元ごとに分かれている**（`src/lib/ai-usage/provider-cache.ts`。#273）。1つにまとめると、
  片方のエラー用の短いTTL（30秒）に引きずられて、正常なもう片方まで毎分叩くことになる。Claudeは失敗時も
  180秒より短くは取り直さず、リフレッシュトークンの失効（`RefreshTokenRevokedError`）は短いTTLの対象から外す。
  ウィジェット（`/api/claude-usage`）も同じClaudeのキャッシュを読む。記録（区切り・実績・クレジット・通知）へ
  回すのは、取り直された提供元の結果だけ
- **リセット時刻の一致で枠を同定してはいけない。** ChatGPTは `reset_at` を返さないことがあり、
  その場合 `chatgpt.ts` が `Date.now() + reset_after_seconds` で組み立てるため、同じ枠でも取得の
  たびに数秒ずれる。同定は「リセット時刻が枠の半分より先へ進んだか」で行う
- **枠のキーは `windowSeconds` と `note` で組む。** Claudeの週間枠は全体・Opus・Sonnetの3本あり、
  `label` はどれも「週間」で同じなので、`label` でまとめると3本が1系列に潰れる
- **提供元は期限を待たずに枠をリセットすることがある**（リセット時刻が変わらず使用率だけ0%へ戻る場合もある。#715）。
  「使用率は枠の中で増える一方」を前提にしない。`isUsageReset`（`common.ts`。5ポイント以上の下げ）で判定し、
  実績はその枠を `resetAt` で締めて別の枠を積み、区切り線は捨てる（直前の値と区切りの値の最大と比べる）。通知は
  使用率が「警告の閾値−5ポイント」未満になるか、送った後に実績の記録がリセットを検知した（`resetDetectedAt` が
  `sentAt` より後。#719）ら送ったことを忘れる。週間枠だけがリセットされ、5時間枠がまたいで続いたときは、
  週間の倍率に `lowerBound`（「以上」）を立てる。枠の記録を持つ処理を足すときは同じ前提で作る
- **サンプルは1行ずつ足さず、枠ごとに最後の値だけを残す。** リセットを除けば使用率は枠の中で増える一方なので、
  確定値に要るのは最後の観測だけで、ログ形式にするとファイルだけが際限なく伸びる
- **取得中の要求は同じ取得へ相乗りさせている**（`usage-cache.ts` の `createSingleFlight`。AI・GitHub・
  1Passwordで共通。#274）。キャッシュが切れた瞬間に画面のポーリングと `POST /api/host-stats` が重なると、
  キャッシュの判定だけでは全員が提供元へ取りにいき、429になる。さらに、先に取った小さい使用額が
  後から `recordClaudeCreditUsage` へ積まれると「値が減った＝月のリセット」と誤認され、累計へ二重に
  足される。**キャッシュの判定から取得の開始までに `await` を挟まない**（挟むと相乗りをすり抜ける）
- **取得に失敗した提供元は記録しない**（`status !== "ok"`）。0%を実績として残すと、使わなかった枠として
  確定してしまう
- 画面は使用率で赤・橙へ色を変えない。ここは「払っている枠を使い切れたか」を見る場所で、
  たくさん使ったことは悪い状態ではないため、既存の `UsageBar` と同じ色使いにすると意味が逆に読める

## AI利用枠のプッシュ通知

利用枠が上限に近づくと、ヘッダー右上のメニュー内の「通知」行で登録した端末へWeb Pushで知らせる（#263・#268）。
条件は Claudeの5時間枠が90%以上・週間枠（Claudeの全体・Opus・Sonnet、ChatGPT）が95%以上・その枠が100%。
ChatGPTの5時間枠は対象外（Issueの指定）。

- **判定はサーバー側で、`getAiUsageSnapshot` が提供元から取れた回ごとに走る**（`src/lib/ai-usage/alerts.ts`）。
  `POST /api/host-stats` が取得を回しているため、画面を閉じていても5分おきに判定される。
  ホストのエージェントが止まると、画面を開くまで判定されない
- 同じ枠・同じ段階は1回だけ送り、`.data/ai-usage-alerts.json` に残す。枠の同定は history.ts と同じく
  「リセット時刻が枠の半分より先へ進んだか」で行う（ChatGPTのリセット時刻は取得のたびに数秒ずれる）。
  **登録した端末が無い間は記録もしない**（あとから登録した端末へ、いまの状態を送れるように）
- **記録は送った後に書き、1台にも届かなかった通知は記録しない**（#297）。以前は送る前に記録していたため、
  購読が無効（404・410）だった・送信に失敗した通知は、同じ枠では二度と送られなかった（実際に
  Claude 5時間枠の96%を取りこぼした）。届かなければ次の判定（5分後）で送り直し、アプリを開いて購読が
  登録し直された時点で届く。判定は `running` で直列化しているので、送信後に記録しても二重には送らない
- 購読は `.data/push-subscriptions.json`。プッシュサービスが404・410を返した購読は消し、ログに
  `[web-push] 無効になった購読を…削除しました` を出す。`createdAt` は初めて登録した日時で、アプリを開くたびの
  登録し直しでは `lastSeenAt` だけが進む（`createdAt` が新しければ、購読が入れ替わったということ）
- **送信の結果は `.data/ai-usage-alerts.json` の `attempts` に枠ごとに残る**（送ろうとした日時・届いた台数
  `delivered`・404/410で消した数 `removed`・それ以外の失敗のステータス `failures`）。届かなかった回も残す。
  **届いたかは `attempts` の `delivered`（0なら届いていない）で見る。** `windows` は「届いた段階」だが、使用率が
  下がると届いた枠でも消える（#715）ため、`windows` に無いことを未達の根拠にしない。
  #297の調査では本番のpm2ログから何も取れなかったため、ログ（`[ai-usage-alerts] … N台へ送信`）には頼らず
  こちらと `.data/ai-usage-windows.json`（枠ごとの最大使用率）を突き合わせる。**送信は `urgency: high`** で、
  iPhoneで配信を後回しにされないようにしている
- **ブラウザ・PWAで通知を止めたことは端末に残す**（#806。`src/lib/push/web-push-opt-out.ts` の localStorage）。許可はページから
  取り消せないため、起動時の登録し直しはこの記録が無い端末だけに行う。解くのは「通知をオンにする」の登録が成功したときだけ
- **起動時・前面復帰時の登録し直しの失敗を、そのまま「オフ」にしない**（#820。`src/lib/push/reregistered-state.ts`）。以前の宛先が
  サーバーに残っていれば届き続けるため、記録を読んで決める。読めなければ「確認できません」を出し、止める操作を残す
- **`public/sw.js` は `src/proxy.ts` の matcher から外してある。** Service Workerのスクリプト取得が
  ログイン画面へリダイレクトされると、ブラウザは登録を失敗させる
- iPhone・iPadはホーム画面に追加したアプリからしか受け取れない（iOS 16.4以上）。Safariのタブでは
  「通知」行が「非対応」表示になる
- 鍵は `WEB_PUSH_VAPID_PUBLIC_KEY` / `WEB_PUSH_VAPID_PRIVATE_KEY`（`npx web-push generate-vapid-keys`）。
  未設定ならメニューに「通知」行を出さず、判定もしない。**鍵を作り直すと登録済みの端末へは届かなくなる**ため、
  入れ替えたら各端末で「通知」行から登録し直す
- **メニューを閉じている間も `UsageNotifications` はマウントされたまま**（`HeaderMenu` はパネルを
  `hidden` で隠すだけ）。Service Workerの登録と、許可済み端末の購読の登録し直しはマウント時に走るため、
  開いたときだけ描画する形に変えると、メニューを開かない端末では通知の準備が走らなくなる
- worktreeで送信まで確かめるには、鍵を作ってコマンドに渡し、ログインした画面から登録する必要がある。
  GUIの無い環境では購読を作れないため、判定だけを `evaluateUsageAlerts` に作り物のスナップショットを流して確かめる

## ホスト停止のPush通知と未解消エラー件数（#495）

詳細は [docs/host-incident-alerts.md](./docs/host-incident-alerts.md)。守ること:

- **判定は `src/instrumentation.ts` のプロセス内タイマー（30秒）。** 画面のGETや `POST /api/host-stats` を契機にしない。
  `register` は `NEXT_RUNTIME === "nodejs"` のときだけ動的importする（`node:sqlite`・`web-push` を読むため）
- **オンライン判定は `judgeHostOnline` の1関数を画面と共有する。** 通知と件数で別々に決めない。
  定期ジョブは `summarizeTimers` を使い回し、独自の除外処理を書かない
- **この判定から送るPushはホストの停止・復旧・再起動だけ。** サイトDOWN・ジョブ・サービスの増減は送らない（iOSは表示なしの
  バッジ更新Pushが使えないため）。バッジは `seq` で巻き戻りを防ぎ、`public/sw.js` と
  `badge-client.ts` は同じIndexedDB（`status-hub-badge`）を読み書きする
- **定期ジョブの異常・トークンの失効予告・新しい接続元のログインは `src/lib/push/alert.ts` からプッシュで送る**（#906）。異常のときだけで、復旧は送らず状態の記録だけ進める。1台も受け付けなければ「通知済み」にしない。DiscordやSignalyへは戻さない
- 送信先は `isHostAlertRecipient`（いまアクセス許可・端末オン・利用者記録あり）だけ。`sendPushToAll` を使わない
- 監視の取得失敗を「DOWN 0件」にしない（前回を持ち越し、取得不可へ出す）。通知の文面で原因を断定しない

## サーバーの異常通知の受け口（`/api/server-alerts`。#972）

詳細は [docs/server-alerts.md](./docs/server-alerts.md)。守ること:

- **認証は共有トークン `STATUS_HUB_ALERT_TOKEN` だけ。** セッション・`OPS_API_TOKEN` を通さない（`proxy` の除外に載せてあり、保護はルート側だけ）
- **1台も受け付けなければ成功を返さず、重複の記録もしない。** 送信側が失敗を判定して送り直せるようにする

## Pi Zero W のセンサー取得状況（#581）

詳細は [docs/pi0w-host-stats.md](./docs/pi0w-host-stats.md)。守ること:

- **Pi 専用の受け口を作らない。** 既存の `agent.sh` と `POST /api/host-stats` に `sensors` を足しただけで、状態ファイルは
  Pi の取得スクリプト（pi0w_260719 の `switchbot_to_myroom.py`）が書く。形は「名前<TAB>最終試行<TAB>最終成功<TAB>結果」で、
  空欄は `0`・`-` で埋める（bash の `read` はタブの連続を1つに潰す）。**形を変えるときは両リポジトリを合わせる**
- **判定は `toHostView` の `evaluateSensors` で1回だけ。** 画面と未解消エラー件数で別々に決めない。ホストが応答していない間は
  センサーを「不明」にし、件数もホスト1件にまとめる。`available: false`（状態ファイルを読めない）を0件＝正常にしない
- センサーの取得停止は件数（バッジ）には入るがPushしない（Pushはホストの停止・復旧・再起動だけ。#495の方針）

## ホストのメトリクス受信の認証（#923）

- トークンはホストごと（`HOST_STATS_TOKEN_<ホストID>`。`src/lib/host-stats/auth.ts`）。**値から決まるホストと申告の `id` が違えば403**。
  `id` だけを信じて依頼を渡す・保存する形に戻さない
- 全ホスト共通の `HOST_STATS_TOKEN` は本番から外した（#936）。`deploy.yml` は `.env` の古い値を消すために空の値を送る。値を足し直さない

## ホストのディスクの掃除（#657）

詳細は README の「ディスクの掃除」。守ること:

- **画面・ダッシュボードからエージェントへ渡すのは対象のIDと依頼時刻だけ。** パスや消し方を渡す形にしない（送信エージェントはrootで動く）。
  対象を足すときは `agent.sh` の `CLEANUP_IDS` と `src/lib/host-stats/cleanup-targets.ts` を合わせる
- **削除は掃除ユニット（`User=guchi`）だけが行う。** 送信ユニット（root）の中で消す形にしない。rootの再帰削除はシンボリックリンクへの差し替えで
  他人の所有物まで消しうるうえ、長い削除の間に送信が止まるとホスト停止と判定される
- `/tmp` の対象は名前の除外（`tmux-*`・`ssh-*`・ドット始まりなど）と「中身に最近の更新・ソケットが無い」の両方で絞る。ディレクトリ自身の mtime だけで判定しない
- tmuxの放置セッションは `closeStale`（依頼時刻だけを渡す専用の依頼。`close-requests.ts` の `enqueueCloseStaleRequest`）で閉じる。**セッション単位の閉じる依頼（#409）へ積まない**: 受信済みの一覧は先頭20件で切られ、一覧の外の放置セッションを指せなくなる。放置の判定はエージェント（`close_stale_sessions`）が全件に対して行い、`isStaleTmuxSession` と規則を合わせる。掃除ユニットでtmuxを触らない

## ホストのシステム更新（#722）

詳細は README の「システム更新（apt）」。守ること:

- **画面・ダッシュボードからエージェントへ渡すのは依頼時刻だけ。** パッケージ名・apt のオプションを渡す形にしない（更新ユニットは root）。実行内容は `agent.sh` に固定する
- 受け付けは**管理者のセッションだけ**（`requireAdminForApi`＋`rejectCrossSiteRequest`）。定期の自動実行は足していない（ボタンで実行する方式をユーザーが選んだ）
- **`upgrade --with-new-pkgs` のまま。** `dist-upgrade`・`full-upgrade` はパッケージを削除しうる
- apt は送信ユニットの中で実行しない（`ProtectSystem=strict` で書けず、長い実行で送信が止まるとホスト停止と判定される）。更新ユニットは時間で打ち切らず、needrestart の除外設定を一緒に配る
- 一覧を作れないときは `total` を送らない（0件＝最新と取り違えない）
- **Mac miniは同じ `aptUpgrade` に `manager: "brew"` を付けて送る**（#747。省略はapt。項目名・API・依頼の保管は共用）。画面の文面は `manager` で分け、ホストIDで分けない。
  `brew upgrade --formula` に固定し、cask・macOS本体は更新しない。brewはユーザー権限のジョブで動かし、**root の送信側はユーザーが書いた一覧・結果を形に合う値だけ読む**。
  Macに再起動は足さない（FileVaultの解除が要る。ユーザーの判断）。`agent-macos.sh` は bash 3.2 で動く書き方にする

## ホストの再起動（#746）

詳細は README の「再起動」。守ること:

- **画面・ダッシュボードからエージェントへ渡すのは依頼時刻と種類（`auto`/`now`）だけ。** 条件と再起動のコマンドは `agent.sh` に固定する
- 受け付けは**管理者のセッションだけ**（`requireAdminForApi`＋`rejectCrossSiteRequest`）。再起動待ちのホストだけ受け付ける
- 「安全なとき」の判定はホスト側（送信ユニットが毎分、再起動ユニットが直前にもう一度）。ダッシュボードは予約を渡し続けるだけで判定しない
- **同じ依頼時刻では二度と再起動しない**（結果ファイルの依頼時刻で判定）。起動直後の再起動ループを防ぐ歯止めなので外さない
- 条件には作業中のtmuxセッション（`reboot_busy_tmux_count`）も含める（#747）。DeskMiniの作業は `who` に現れない
- apt の判定で `unattended-upgr` を名前で拾わない（常駐の `unattended-upgrade-shutdown` に当たり、いつまでも「実行中」になる）

## モデル単価表の定期チェック（#497）

詳細は [docs/model-price-watch.md](./docs/model-price-watch.md)。守ること:

- **チェックは `src/instrumentation.ts` のプロセス内タイマー**（`runModelPriceWatchIfDue`。既定は毎日05:00 JST）。
  画面のGETから公式ページへ取りにいかない。本番（`NODE_ENV=production`）か `MODEL_PRICE_WATCH_ENABLED=1` のときだけ動く
- **`models.ts` は自動で書き換えない。** 結果は `.data/model-price-watch.json` に残し、人が候補を確かめて出典付きで直す。
  旧モデルの行は消さない（過去の金額を「不明」にしないため。価格を変えると過去期間の概算も新単価で再計算される）
- **公式の表の取り違えを避ける。** OpenAIは節見出し `### Standard pricing data` だけ読む（Batch等は同じ列構成の別節）。
  `-` は0にしない。条件付きの行は通常価格にしない（例外はAnthropicの2段階価格で、低い段を採って
  条件を行の注記に残す。#842）。OpenAIの列は位置ではなく見出し名で引く。Anthropicの表示名からIDを推測しない。
  `findModel` の前方一致は使わない（`claude-sonnet-5-5` が `claude-sonnet-5` に当たる。#362）
- **取得失敗を「変更なし」にしない。** 失敗した提供元は前回の候補を持ち越す。通知の宛先は `sendPushWhere`（`sendPushToAll` を使わない）
- **「新しいモデル」の判定は `diff.ts` の `isNewModel` の1か所。** 格付けは名前から引く（色分け用の `family` は使わない）。
  他のアプリ向けの `GET /api/model-prices` は `requireSessionOrApiToken()` で認証し、読み取りだけにする

## Pi向けのAI利用枠API（#618）

`GET /api/pi-ai-quota`（`src/app/api/pi-ai-quota/route.ts`）は、ラズパイの room-panel 専用の読み取りAPI。守ること:

- **認証は `PI_PANEL_TOKEN` の照合だけ。** `requireSessionOrApiToken()` に替えない（Piに配ったトークンで `OPS_API_TOKEN` 経路の
  他のAPIを読ませないための専用トークン）。`/api/pi-ai-quota` は `PUBLIC_PATH_PREFIXES` に載せてあり、保護はルート側だけが担う
- 応答は残り割合とリセット時刻だけ。金額・クレジット・履歴・プラン名を足さない。内容は `getAiUsageSnapshot()` のキャッシュから
  作り、このAPIのために提供元へ取りにいかない
- 枠は `windowSeconds` と `note` で拾う（`label` だとClaudeの週間枠3本を取り違える）。取れなかった枠は外さず `null`

## Cloudflareの無料枠（#812）

詳細は README の「Cloudflareの無料枠の表示」。守ること:

- **取得できなかった項目は `null`（画面は「取得不可」）で、0にしない。** 取れていない項目があるうちは判定を「無料枠内」にしない
- 日の区切りは**UTC**（無料枠のリセットがUTC 0時）。JSTの暦日で集計しない
- GraphQLは**データセットごとに別のリクエスト**にする（項目名が1つ違うとクエリ全体が失敗する）
- トークンは読み取り専用の `CLOUDFLARE_ANALYTICS_TOKEN`。quiz-liveのデプロイ用トークンを使わない。上流のエラー文面は画面に出さない

## Google APIの使用量（#869）

詳細は README の「Google APIの使用量の表示」。守ること:

- **取得できないときは「取得不可」にし、0回にしない。** 一部だけ読めた応答（`executionErrors`）・形の違う値も全体を失敗にする
- 月と日の区切りは**太平洋時間**。集計の刻み（10分）は終了時刻から逆算されるため、終了時刻を刻みの倍数へ揃える処理を外さない
- 上限の登録が無いAPIは回数だけを出し、判定を「無料枠内」にしない。上限を推測で足さない
- 権限は「モニタリング閲覧者」だけ。APIキーの表示名を引くための権限は足さない（アプリの区別はプロジェクトで行う）
- トークンの取得先は固定で、鍵ファイルの `token_uri` を使わない

## 週間枠の「1日ごとの区切り」

週間枠のバーに立つ細い点線は、**その日の終わりまでの累計使用率**の位置にあり、線と線の間隔が
その日に使った量になる（#243）。提供元が返すのは現在の累計だけなので、日ごとの内訳は
`src/lib/ai-usage/day-marks.ts` が取得のたびに観測を `.data/ai-usage-days.json` へ残して導いている。

- **記録が進むのはダッシュボードを開いたときだけ。** 使用状況の取得はリクエスト契機でしか走らず、
  サーバー側の定期実行は無い（`github-repo-visibility.ts` と同じ性質の制約）
- **区切りの手前 6時間以内に観測が無い日は、線を出さない。** 前日の値をその日の終わりの値として
  置くと、間に使ったぶんが翌日の量として現れてしまうため。線が出なかった日は隣の日とまとまり、
  ホバーの内訳も「4〜5日目 +16%」のようにまとまって出る
- リセット時刻（`resetsAt`）が変わったら別の枠として記録を作り直すので、**リセット直後は線が無い**
- 画面確認は `/login` 配下の一時ルートを立て、`AI_USAGE_DAYS_PATH` に作業用のパスを与えて
  `attachDayMarks` を作り物の時刻で何度か呼ぶのが早い（`.data/` はworktreeと本番で別物のため、
  開発サーバーをそのまま動かしても線は出ない）

## 共通アクセス設定（ログインの許可・アプリ別権限）

ログインの許可は `ALLOWED_EMAILS` ではなく、**StatusHub内のSQLite（`.data/access.sqlite`）**で判定する（#489）。
契約・失敗時の動作・反映時間・復旧手順は [docs/access-control.md](./docs/access-control.md)。
各アプリへの導入状況・移行CLIは [docs/access-rollout.md](./docs/access-rollout.md)（#490）。**対象アプリのリポジトリはすべて公開のため、アプリ別の弱点・迂回口はここにも導入Issue・PRにも書かない**（非公開の `guchi-apps/docs` に置く）。

- **`ALLOWED_EMAILS` は初回のDB作成時に管理者として取り込むだけ。** 判定へ戻さないこと。判定は `src/lib/access/status-hub.ts`
  （30秒キャッシュ。DBが読めないときは直前の判定を最大5分、一度も読めていなければ拒否）。**読めないことを理由に許可を広げない**
- **オーナー（#914）は個別付与なしで登録済みの全アプリを全権限で使える。** 指定・解除とオーナーの行の変更は、更新時点のDBで有効なオーナーだけに許す
  （`policy.ts` の `upsertUser`。管理者へ広げない）。`grants` だけを見て「使える人」「管理者」を数えない（復旧・移行CLIも同じ基準）。
  共通ログイン（SSO）の仕様は [docs/sso-gateway.md](./docs/sso-gateway.md)。コードの発行条件とアプリがセッションを認める根拠を緩めない
- **`ACCESS_ENVIRONMENT` は `deploy.yml` の `Send environment variables` の `printf '%s\n' "ACCESS_ENVIRONMENT=production"` 1行で渡す**（秘密ではなく、env ブロックは
  `generate-workflow-env-block.sh` の生成物のため触らない）。DBの記録と食い違えば全拒否。直すのは `scripts/access-recover.mjs set-environment`
- **登録API（#917。`registration.ts`）は新規登録と失敗した登録の再開だけ。** 専用の `ACCESS_REGISTRATION_TOKEN` で受け、戻り先は `https://*.gucchii.com` に限る
  （緩めると資格情報の持ち主が利用者のセッションを受け取れる）。平文トークンは応答に含めない。管理画面で定義・戻り先・トークンを触る処理を足したら `dropRegistration` を通す
- **`node:sqlite` の型は `src/types/node-sqlite.d.ts` に手書き**（`@types/node` は v20 で型が無い。依存は上げていない）。使うメソッドを増やすときはここへ足す。
  CI・デプロイのNodeは22.23.1（`.nvmrc`）。`node:sqlite` はフラグ無しで動くがExperimentalWarningが出る
- **`/api/access/v1` だけが `src/proxy.ts` の認証対象外**（アプリ別トークンをルート側で照合）。`/api/access/admin/*` は管理者のセッション
  （`requireAdminForApi`）＋CSRF（`handleAdminWrite`）。アプリ別トークンでは管理APIを通さない
- 反映状況は**StatusHub側だけの推定**（アプリが申告する `appliedVersion` の記録）。保存成功を「反映済み」にしない
- 認可の判定・管理画面・復旧CLIのパスは `claude-review-develop.yml` の `risk-paths` に載せてある。新しいファイルを足したら合わせる

## 共通ログイン（/sso。#916）

仕様とアプリの接続方法は [docs/sso-gateway.md](./docs/sso-gateway.md)。守ること:

- **管理用キー（`SUPABASE_SECRET_KEY`）を使うのは `src/lib/sso/directory.ts` だけ。** 値を画面・ログ・応答へ出さない。`generateLink` は先に `user.id` で引いたユーザーのメールだけに使う
- **本人確認に `user_metadata` を使わない。** StatusHub自身の判定は `src/lib/status-hub-login.ts` の1か所（OAuthのセッションだけ。OTPを許可しない）
- **戻り先の変更はオーナーだけ**（`setRedirectUris`）。管理者へ開くと、他人のセッションを受け取れる。照合は完全一致
- **再認証（`max_age`）には対応しない**（#926。Googleが再認証の要求に対応せず、`auth_time` もSupabase経由では受け取れない）。`prompt=login` で実装し直さない。`authTime` を再認証の証拠に使わない
- コードは検証より先に消す。不正な `app`・`redirect_uri` の要求はどこへもリダイレクトしない

## iOSアプリ（#760）

`ios/` は本番を開く SwiftUI + WKWebView の殻で、詳細は [ios/README.md](./ios/README.md)。守ること:

- **画面・機能はWeb版に書く。** アプリ側（Swift）へ画面の機能を足さない。`src/` の変更はデプロイだけでアプリにも出る
- **ログインは `/auth/signin` を横取りして認証シートで行う。** ログイン画面のボタンを素のリンク（`<a href="/auth/signin">`）から
  Server Action・`onClick` に戻すと、アプリが遷移を捕まえられずWebView内でGoogleに拒まれる
- 引き継ぎコードはプロセス内のMap（`src/lib/native-auth/handoff.ts`。`globalThis` に1つ・60秒・1回限り）。PM2を複数プロセスにしたら保管先を見直す
- `/auth/callback` の `native=1` の経路も、許可判定・ログイン通知はWeb版と同じ処理を通す。失敗はアプリのスキームへ返す（認証シートの中のログイン画面へ進ませない）
- スキーム・CSRFヘッダ・横取りするパス・User-Agentの識別子は Swift と TS の両方にある。`ios/scripts/check-consistency.mjs`（`npm test` からも走る）が照合する
- **WKWebViewではWeb Pushを使えないため、アプリの通知はAPNs**（#763。下の「iOSアプリの通知（APNs）」）。ネイティブ通知に対応する前のビルドだけ「通知」行が「非対応」になり、PWAへ案内する
- Swiftを変えたら、push後に issue-deck の `scripts/ios-precheck.sh` でMac miniのビルドを通す（subpcにXcodeが無い）

### iOSアプリの通知（APNs。#763）

- **宛先はWeb Pushの購読ファイル（`.data/push-subscriptions.json`）に `endpoint = "apns:<端末トークン>"` で同居させる。**
  送信口（`web-push.ts` の `sendTo`）が接頭辞で振り分けるので、判定（利用枠・ホスト・ログイン・単価チェック）と宛先の選び方
  （`isHostAlertRecipient` など）はWeb Pushと共有する。APNs専用の送信経路・宛先の選び方を別に作らない。送るかの判定は `isPushConfigured()`（どちらかの鍵がある）で見る
- **依存は足していない**（`src/lib/push/apns.ts` がNode標準の `http2`・`crypto` でES256のJWTを作る）。JWTは50分使い回す
- 認証情報（`APNS_KEY_ID`・`APNS_TEAM_ID`・`APNS_KEY_P8`）は**チーム共通の `op://apps/AppStoreConnect/*` を参照するだけ**で、複製しない。3つ揃わなければAPNsの経路ごと無効
- **送り先の環境は端末ごと**（`apnsEnvironment`）。アプリが登録時に申告し（Debugビルド=sandbox・Archive=production）、`BadDeviceToken` のときだけ反対側で送り直して、通った側へ記録を直す。
  1つの環境変数で固定しない（開発ビルドかTestFlightの片方に届かなくなる）。**消すのは410・`Unregistered`だけ**（`BadDeviceToken` は環境の取り違えでも出る）
- 登録・設定・テスト通知・停止のAPIはWeb Pushと同じ `/api/push-subscriptions`（`subscription` の代わりに `apns: { deviceToken, environment }`）。
  Swift（`PushCenter.swift`）は許可と端末トークンの取得だけを持ち、サーバーへはWeb側がCookie・CSRFヘッダ付きで送る
- バッジはAPNsの `aps.badge` に件数を載せるだけで、Web Pushの `seq`（巻き戻り防止）は効かない
- **バッジの件数は端末ごとの基準（`badgeMode`。#798）で数える。** 判定は `countForBadge`（`src/lib/incidents/badge-mode.ts`）の1関数で、Pushの件数・画面からの同期で別々に数えない。
  アプリを開いたときは Web が数えた件数を `statusHubPush` の `setBadge` でSwiftへ渡す（詳細は docs/host-incident-alerts.md）
- メッセージハンドラ名（`statusHubPush`）・前面復帰の合図・`apns:` の接頭辞・トピック（Bundle ID）・entitlementsは `ios/scripts/check-consistency.mjs` が照合する

### iOSウィジェット（AI利用枠。#778）

詳細は [ios/README.md](./ios/README.md) の「ウィジェット」。守ること:

- **読み取りAPI `GET /api/widget/usage`・`GET /api/widget/hosts`（#784）の認証は、`POST /api/widget/token` で発行した専用トークンだけ。** `OPS_API_TOKEN`・`PI_PANEL_TOKEN` を通さない・流用しない。
  この2つの読み取りAPIだけを `PUBLIC_PATH_PREFIXES` に載せ、`/api/widget/token`（セッション＋`rejectCrossSiteRequest`）は載せない
- トークンは**ハッシュだけを `.data/widget-tokens.json` に持つ**（平文は発行時の1回だけ返す）。usage の応答は使用率・リセット時刻・枠の長さだけで、金額・クレジット・履歴を足さない。
  hosts の応答はホストの名前・稼働状態・使用率だけで、パス・プロセス・サービスを足さない。
  トークンの持ち主が共通アクセス設定で許可を外されたら、残っていても読めなくする
- **枠は4つ（Claude・ChatGPTの5時間・週間）。** 選び方は `pi-ai-quota.ts` の `findWindow`（`windowSeconds` と `note`）を共有し、`label` で拾わない。ChatGPTの5時間枠はPi向けでは対象外だが、ここでは出す
- トークンの受け渡しは通知と同じ分担: Web（`widget-token-sync.tsx`）がCookie・CSRFヘッダ付きで発行し、Swift（`WidgetBridge.swift`）は共有Keychainへ保存するだけ。
  ハンドラ名・接続先・Keychain共有グループ・タップ先のスキームは `ios/scripts/check-consistency.mjs` が照合する
- ウィジェットのSwift（`ios/UsageWidget`・`ios/Shared`・`ios/Config`）の変更も TestFlight 再配布の対象（`ios/scripts/ios-changes.mjs`）。
  拡張のApp ID・Keychain共有の登録は手作業で、**未登録のままmainへ入れない**

## セッションで受ける書き込みAPIのCSRF対策

**GET以外でログインセッション（Cookie）を受けるルートは、認証の直後に `rejectCrossSiteRequest(request)`
（`src/lib/csrf.ts`）を通す**（#466）。`request.json()` はContent-Typeを見ないため、`*.gucchii.com` の
他アプリのXSSからCookie付きでJSONを送れてしまう。画面側のfetchは `CSRF_HEADERS`
（`src/lib/csrf-headers.ts`。クライアントから `next/server` を読ませないため別ファイル）を `headers` へ
展開する。Bearerトークンで受ける経路はセッションのときだけ確認する。

## ログイン通知の接続元IP

ログイン通知（`src/lib/login-notify.ts`）の `接続元IP` は、「見覚えのない接続元か」（初出判定）の
手がかりになる（#281。Signalyは廃止され、判定はStatusHubの `login_events` で行う。#625）。**`X-Forwarded-For` は先頭ではなく末尾（`clientIpFromForwardedFor`）から読む。**
mod_proxy はクライアントが送った値を消さず、末尾へ実IPを足すだけなので、先頭はクライアントが自由に
決められる。`X-Real-IP` も読まない（Apacheは付けないため、クライアントの値がそのまま届く）。

- `deploy/apache-vhost.example.conf` は `RequestHeader unset X-Forwarded-For` でクライアントの値を捨てる。
  **一次情報源は `vps` リポジトリの `apache/sites-available/admin.gucchii.com.conf`** で、ここの雛形を
  直しただけでは本番へ反映されない。アプリ側が末尾を読むので、Apacheの反映前後でどちらも正しい値になる
- 手前にCDNなどを足すとプロキシが2段になり、末尾がそのIPになる。そのときは読み方を見直す

## GitHubの課金・使用量API

**Actions無料枠の「消費した分」を直接返すAPIは存在しない。** 旧 `GET /orgs/{org}/settings/billing/actions`
（`total_minutes_used` / `included_minutes` を返していた）と `.../shared-storage` は **HTTP 410 で廃止**され、
`GET /organizations/{org}/settings/billing/usage`（日次明細）と `.../usage/summary`（月次集計）へ統合された。
統合後のレスポンスには「無料枠を消費したか」を示す項目が無いため、ダッシュボードの無料枠ゲージは
**明細から導出した推定値**である。次の点に注意する。

- **無料枠を消費するのは非公開リポジトリの分だけ**だが、課金レポートは公開/非公開を返さない。
  リポジトリ一覧と突き合わせるしかないが、**「今」の公開状態で判定すると、月の途中で公開へ
  切り替えたリポジトリの非公開だった期間の分が丸ごと抜ける**（#151。実測で40%近くずれた）。
  `src/lib/github-repo-visibility.ts` が公開状態を `.data/` に記録し、使用日時点の状態で判定する。
  記録が始まる前の期間は `GH_USAGE_PRIVATE_UNTIL` で補う
- **記録に残るのは「切り替えた日」ではなく「切り替え後に初めてダッシュボードを開いた日」。**
  取得はリクエスト契機でしか走らず、サーバー側の定期実行は無い。開かない日が続くと、その期間は
  切り替え前の状態で判定される（非公開→公開なら多めに出る）。精度は開く頻度に依存する
- **月次集計 `usage/summary` を使う必要はない。** 同時刻に取れば分数も金額も日次明細の合計と一致する
  （実測で 41,048分・$246.72 が一致）。さらに `product` で絞らないとGHASのライセンス料まで
  混ざるうえ、明細とフィールド名（`quantity` と `grossQuantity`）も表記（`Minutes` と `minutes`）も違う
- `year` / `month` を付けずに叩くと、全リポジトリの合計が単一のリポジトリ名に束ねられて返る。
  リポジトリ別の内訳を出すときは必ず指定する
- 課金レポートのエンドポイントは **fine-grained PAT に非対応**。classic PAT（`repo` と `read:org`）を使う
- **「API レート制限」のPAT枠と、issue-deckの「guchi-apps」の枠は別物**（#517）。`GH_USAGE_TOKEN`（PAT）の
  `/rate_limit` は個人の枠（上限5,000）で、issue-deckが表示するのはGitHub Appインストールトークンの枠
  （上限5,600）。StatusHubはApp枠を `GET $ISSUE_DECK_URL/api/github/rate-limit/apps`（Bearer `OPS_API_TOKEN`）
  から読む（`src/lib/github-app-rate-limit.ts`。issue-deck側の対応は guchi-apps/issue-deck#3830）。
  対応前は404で「取得不可」と出る。**PATの `/rate_limit` にGraphQLを足して代用しない**（Projects v2の消費が現れない）

## マルチエージェント運用

Issueの計画・実装・計画レビューは、issue-deckがホスト（DeskMini・Mac mini）のセッションで実行する。
**GitHub Actions上のIssue実装（`@claude` コメント起点の `claude-issue-dispatch.yml`）は廃止した**
（guchi-apps/issue-deck#4680・#719）。Actionsに残るのはCI・デプロイ・公開・進捗同期・PRレビュー・CI修復・
コンフリクト解消・レビュー修正。ワークフローの実体は `guchi-apps/issue-deck` にあり、このリポジトリの `.github/workflows/` には
`uses:` で参照する薄い caller だけを置いている。**callerを追加・更新する
ときは、`uses:` のタグと `prompts-ref` をリポジトリ内の全callerで同じ値に揃える。**

設計・運用の詳細は issue-deck 側を参照する。

- 進捗管理の設計: [progress-status-architecture.md](https://github.com/guchi-apps/issue-deck/blob/main/docs/progress-status-architecture.md)
- 公開（リリース）: [multi-agent/release.md](https://github.com/guchi-apps/issue-deck/blob/main/docs/multi-agent/release.md)

### ブランチ

- 機能開発: `develop`
- 安定版 / 本番デプロイ: `main`（マージ時に GitHub Actions が VPS へデプロイ）

### 本番デプロイ（app-deploy-gate。#607）

`deploy.yml` の `deploy` ジョブは、VPSへシェルを取らず、このアプリ専用の鍵（repo secret `SSH_PRIVATE_KEY`。
1Passwordの正は `op://apps/status-hub/deploy-ssh-key`）で gate（`/usr/local/sbin/app-deploy-gate`。
guchi-apps/vps#275・#301）を呼ぶ。送れるのは `upload`（配布物）・`env`（標準入力の `KEY=VALUE`）・`deploy` の3語だけ。

- **gateのアプリ名は `ops-dashboard`**（リポジトリ名の `status-hub` ではない）。gateは置き場を
  `/home/github-user/apps/<アプリ名>`、PM2のプロセスを `<アプリ名>` と決め打ちするため、旧名のままの
  置き場・プロセス名（`deploy/ecosystem.config.js` の `name`）に合わせる。置き場は鍵の `command=` が固定し、
  `TARGET_DIR` はもう使わない（マニフェストからも撤去した）
- **従来 `.env` へ書いていた値は、すべて `Send environment variables` で送る。** StatusHubは他アプリの
  ログイン許可を判定する（共通アクセス設定）ため、1つ落とすだけで全アプリのログインに響く。
  値を足すときは step の `env:` と `names=(...)` の両方へ足す。改行を含む値はgateへ送れないため、step が `::error::` で止める
- gateは `.env` の**キーを消せない**。不要になったキーを本番から消すときは、VPSで手作業になる
  （従来の `scripts/remove-env-key.sh` による削除は gate に移せず、デプロイから外した）
- 旧配布物の削除・展開・`npm ci --omit=dev`・PM2の再起動・稼働版の照合（`.env` の `APP_COMMIT_SHA` と
  `/api/app-version` の `sha`）はgateが行う。`.data/`（アクセス設定DB・ホストの観測値）は削除対象に入らない

Issue専用ブランチは `develop` から作成し、ブランチ名は **`issue-<Issue番号>`** とする（例: `issue-64`）。
ワークフローはブランチ名から対象Issueを特定するため、**この命名規約に従わないブランチはすべて対象外**になる。

**以前使っていた `feature/<番号>-<説明>` では進捗が一切遷移しない。** 既存の `feature/` ブランチは
そのまま残してあるが、新しく作るブランチはすべて `issue-<番号>` にする。

デフォルトブランチは `develop` にしておく。`schedule`・`workflow_run`・`workflow_dispatch` はデフォルトブランチの
ワークフロー定義を使うため、`main` にすると自動修復や版上げが `develop` の定義で動かなくなる。

### Issueの進捗

**進捗は GitHub Projects の Status で管理する。進捗ラベルは存在しない**
（issue-deck#1010 / #991 Phase 5 で `01.wip`〜`09.main` を廃止した）。

1. `Ready` — 未着手
2. `Planning` — 計画検討中（`21.plan-required` 選択時のみ経由）
3. `Implementation` — 実装中
4. `Develop PR` — developへPR作成・マージ中
5. `Develop` — developへマージ完了（main未反映）
6. `Release` — mainへPR作成・マージ中
7. `Done` — mainへマージ完了。この時点でissueをcloseする

**`gh issue edit` で進捗を進めることはできない。** Status を書けるのは issue-deck だけで、
ワークフローは進捗報告API（`POST /api/progress`）へ報告する。ブランチのpush・PR作成・PRマージを
トリガーに自動で遷移するため、エージェントが自分で進捗を動かす必要はない。

### リリース（develop→main）

**issue-deckの「公開」画面の「公開する」で起動する**（新方式の公開フロー。release/1＝PR #717 から）。
1回の操作で、本番反映と稼働版の確認まで進む。

1. `develop` の先端から `release/<番号>` と `main` 向けPR（本文に `## 対象issue`）を作る
2. 点検（コンフリクト・CI・統合ビルド・全体レビュー・公開前の前提）
3. 版上げ。`.github/workflows/release-flow-version.yml` がリリースブランチへ版・更新履歴の1コミットを積む。
   上げ幅は差分から自動判定する
4. 最終確認に合格すると**サーバーが自動でマージする。手動でマージしない**
5. `deploy.yml` が `v<version>` タグを作ってVPSへデプロイし、稼働版を確かめたあと `main` を `develop` へ戻す
   （`release-sync/*` のPR）

止まったときは公開画面に理由と選択肢が出る。全体レビューの止めない指摘は「公開後に対応すること」のIssueになる。
旧方式（バンプPRを挟み、リリースPRを人がマージする）のcaller `release-develop-to-main.yml` は廃止して削除した（#913）。

版上げ時には `npm version` の `version` フックから `scripts/version-changelog.mjs` が走り、
`src/data/changelog.ts` の先頭へ新バージョンのエントリを差し込む。文面は共有ワークフローが
差分から生成して `RELEASE_CHANGELOG` で渡してくる。**公開は人の確認を挟まずに進む**ため、利用者が読む文章を
直したいときは公開後に通常のPRで直す。

**`RELEASE_CHANGELOG` が空のときは、エントリを作らない**（バージョンだけが上がる。#336）。以前は
仮の文言（「（変更内容を追記してください）」）を1件入れていたが、画面で体感できる変化が無いリリースでは
誰も埋めず、更新履歴の画面に仮文言だけの版が残り続けた。`RELEASE_USAGE` だけが渡っても作らない
（`usage` は `changes` の補足のため）。`changelog.ts` のマーカーが見つからないときは、空でも
従来どおり失敗にする。**仮の文言を入れる形に戻さないこと。**

同じ経路で **`RELEASE_USAGE`（利用者向けの操作手順）** も渡ってくる（issue-deck#1729）。
`RELEASE_CHANGELOG` が「何が変わったか」、`RELEASE_USAGE` が「どう使うか」で、後者は
`ChangelogEntry.usage` として `changes` とは別に持たせ、更新履歴の画面でそのバージョンの
変更点の下に「使い方」として出す。**画面で使える変化が無いリリースでは空文字で渡るため、
そのときは `usage` の項目ごと出力しない**（空の見出しが残ると書き漏らしに見えるため）。

**`preversion` にテストやlintを足さないこと。** 共有ワークフローはバージョンbumpのために
依存関係をインストールしない（`setup-node` も `npm ci` も無い）ため、`node_modules` を要する
スクリプトを lifecycle に置くとリリースが必ず失敗する。`version` フックから呼ぶスクリプトも
Node標準モジュールだけで書く。

エージェントはこのフローを自分で起動しない。バージョンを手で書き換える必要もない
（`package.json` の `version` は版上げワークフローだけが更新する）。

### 条件を表すラベル（進捗とは別軸）

Status = 今どこにいるか、Label = どんな性質・条件があるか、という役割分担にしている。

| ラベル | 意味 |
|---|---|
| `00.check-user` | ユーザーの確認・指示が必要。どの段階でも併用する |
| `00.qa-answered` | 質問への回答のみ完了（`00.check-user` と常に併用） |
| `11.local` | ホストのセッションやローカル（VSCode等）で対応中 |
| `21.plan-required` | 実装前に計画を提示し承認を得る |
| `22.merge-confirm-required` | 内容によらず、developへのマージ前に必ず `00.check-user` を付ける |
| `23.preview-required` | PR作成前に開発サーバーでの画面確認を必須にする |
| `24.screenshot-required` | PR作成前にスクリーンショット取得を必須にする |
| `71.manual-step` | エージェントが代行できないユーザー自身の手作業 |

### 自動マージ不可カテゴリ

以下に該当する変更は自動マージせず `00.check-user` を付与してユーザーの確認を待つ。

- 認証・認可（`src/proxy.ts`・認証まわりの `src/app/api/**`）
- 本番環境の設定（`deploy/**`）
- GitHub Actionsやデプロイ設定（`.github/workflows/**`）
- Secretsや環境変数（`.env*`・`scripts/sync-github-secrets.sh`）
- 外部サービスのトークンを扱う経路（AI利用枠・UptimeRobot・GitHub の各APIクライアント）
- 課金・決済
- 大規模な依存関係の更新
- `develop` → `main` のマージ（公開フローでは「公開する」を押すことが承認。エージェントは起動もマージもしない）

**develop向けPRのClaude Codeレビューは、このリポジトリでは毎回走る**（#233）。共有ワークフローの既定は
「リスクパスに該当」か「10ファイルまたは500行以上」のときだけ `claude-review` を実行し、それ以外を
skipする（guchi-apps/issue-deck#992。コスト削減のため）。既定のままだと、トークン処理を変えた#223を
含む小さなPRがすべてskipされていた。数行でも致命的になりうる変更はパスで列挙しきれないため、
`.github/workflows/claude-review-develop.yml` で `review-file-threshold: "1"` にしてある。

上のカテゴリのうちパス名から判別できないもの（認証・APIルート・トークンを扱うクライアント）は、
同じcallerの `risk-paths` に列挙してある。**判定の対象はパスだけなので、トークンやセッションを
扱うファイルを新しく足したら `risk-paths` にも足す**（足さなくてもレビューは走るが、`risk-check`
ジョブのサマリー「Claude Review 実行判定」に該当理由が出ない）。`merge-policy` は既定の `relaxed` のままで、該当してもdevelopへのマージは
止まらない（レビューが要修正と判定した場合だけ止まる）。

### 実装エージェントの禁止事項

- `main` / `develop` への直接コミット・push
- 他Issueのブランチの編集
- 担当Issue以外の実装（別件を新規Issueとして起票するのはよい）
- 不要なforce push
- 自分が作成したPull Requestの自己マージ

### コミット・PR・コメントの書き方

- コミットメッセージ・PRタイトル・PR本文・issueコメントは**日本語**で書く
- コミットの author は `Claude Code <claude-code@example.com>` にする
- `develop` 宛のPR本文には、対応Issue・実装内容・テスト内容・確認方法・注意点を記載する。
  developマージ時点ではissueをcloseしない運用のため、`closes #番号` / `fixes #番号` は使わず
  `#番号` のみ記載する

### 依存関係の追加

新しい依存関係を追加する前には、必ずユーザーに確認を取る。無人実行では確認相手がいないため、
追加が必要だと判断した場合は追加せずに作業を止め、`00.check-user` を付与したうえで
なぜ必要かをIssueコメントで相談する。

### シークレットの扱い

APIキー・トークン・パスワード等の実シークレットをコミットしない。コミットしてよいのは値を空にした
サンプル（`.env.example`）と、1Passwordの `op://vault/item/field` 形式の参照だけを書いたテンプレートに
限る。実値は `.gitignore` 済みの `.env*` と1Password側、およびGitHubのsecret/variableにのみ置く。

**実行時の1Password呼び出しは行わない**（issue-deck#1307）。GitHub Actions は GitHubの
secret/variable から値を取得する。
