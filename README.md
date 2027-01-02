# status-hub（旧 ops-dashboard）

VPS稼働状況・UptimeRobot・Uptime Kuma監視ダッシュボード。Next.js App Router + Supabase Auth（Google認証）で構成。
経緯は [portfolio issue #65](https://github.com/m-guchi/portfolio/issues/65) を参照。

ログインには Supabase プロジェクト（`db-console`と共通、Google Provider を有効化したもの）が必要。
`.env.local` に `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` / `ALLOWED_EMAILS` を設定し、
Supabaseダッシュボードの Authentication → URL Configuration の Redirect URLs に
`http://localhost:3000/auth/callback`（本番は `https://<ドメイン>/auth/callback`）を登録すること。

`db-console`と異なり、破壊的操作を持たない読み取り専用の監視表示のみのため、独自DBでのセッション管理（監査ログ・8時間絶対タイムアウト・reauth）は実装せず、Supabase自身が管理するセッション + 共通アクセス設定（許可メール・権限。管理画面 `/admin/access`）の判定のみで認証を完結させている。許可の追加・取り消しは再デプロイ無しで効く。契約・反映時間・復旧手順は [docs/access-control.md](./docs/access-control.md)。各アプリへの導入状況と移行手順は [docs/access-rollout.md](./docs/access-rollout.md)。

## 画面の構成

画面はタブで切り替える。

| タブ | 内容 |
| --- | --- |
| 概要 | 全項目を畳んで1画面に収めたもの。ホストごとの主要4指標、tmuxの稼働・待機、AI/GitHubの残枠、監視の状態タイル |
| ホスト | ホストごとの全指標と推移（Swap・温度・ネットワーク・ディスクI/O・上位プロセス・ディスク内訳） |
| AI | 提供元ごとの制限枠と課金、アプリ別のAI利用（使用モデル・呼出回数・トークン・概算金額） |
| アプリ | GitHubの使用量（Actionsのリポジトリ別内訳など）、Cloudflareの無料枠、Google APIの使用量、1Passwordのレート制限 |
| tmux | セッションの一覧。稼働中・待機中・放置の別、実行中コマンド、作業ディレクトリ、最終活動 |
| 監視 | Uptime Kuma / UptimeRobot のheartbeatと応答時間 |
| AIDE | AIDEの動作状況と定期ジョブ（接続設定がある環境だけ表示） |

選んだタブは端末ごとに `localStorage` へ保存する。
データの取得は共通のプロバイダに一本化している（ホスト30秒・監視60秒・AI/GitHub/1Password 5分）。
狭い画面ではタブが横スクロールになり、tmuxの一覧は表からカードに切り替わる。

ヘッダーの更新ボタンを押すと、この自動取得を待たずにホスト・AI・GitHub・1Password・監視をまとめて取り直す（[issue #29](https://github.com/guchi-apps/status-hub/issues/29)）。
AI・GitHub・1Passwordはサーバー側にもキャッシュ（既定5分）があるため、このボタンからの取得だけ `?force=1` を付けてキャッシュを飛ばし、提供元へ取りにいく。
連打で提供元を叩き続けないよう、押した直後30秒はボタンを押せず、サーバー側も同じ30秒のあいだは `force` でもキャッシュを返す（`src/lib/usage-cache.ts`）。
**AIだけは180秒**（Anthropicの推奨間隔）で、これを下回る `force` にはキャッシュを返す。下回ると429が返り、使用状況のカードがエラー表示に置き換わるため。

**ホストの値はこのボタンでは新しくならない。** ホストのメトリクスは push 型（各ホストのエージェントが1分ごとにPOSTする）で、
ダッシュボード側から取りにいく経路が無く、ボタンで再取得できるのは*エージェントが最後に送ってきた値*までである。
即時に送らせるにはホスト側へ送信を促す経路が別途必要になるため、この画面の範囲では扱わない。

## セットアップ

```bash
npm install
npm run env:init   # .env.local を作成（値を編集）
npm run dev
```

[http://localhost:3000](http://localhost:3000) で確認できる。

### スマホなど同一LAN上の別端末から確認する

Next.js 16 では `next dev` のデフォルトホストが `0.0.0.0` のため、`npm run dev` を実行するだけでLAN内の他端末からアクセスできる状態になる（追加のCLIオプションは不要）。

WSL2はNAT構成のため、Windowsホスト側でWSLへのポートフォワーディングとファイアウォール許可が必要（このマシンでは他プロジェクト用に設定済みのため、通常は以下の確認だけで動く）。

1. WSL側でIPを確認する: `ip addr show eth0 | grep inet`
2. Windows側（PowerShell、管理者権限）でポートフォワーディングを設定・更新する（WSLは再起動のたびにIPが変わるため、変わった場合はここを再実行する）
   ```powershell
   netsh interface portproxy delete v4tov4 listenport=3000 listenaddress=0.0.0.0
   netsh interface portproxy add v4tov4 listenport=3000 listenaddress=0.0.0.0 connectport=3000 connectaddress=<WSLのIP>
   ```
3. Windowsファイアウォールで TCP 3000 の受信を許可する（他プロジェクトで許可済みなら不要）
   ```powershell
   New-NetFirewallRule -DisplayName "WSL ops-dashboard Dev 3000" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow
   ```
4. スマホなど同一Wi-FiにいるほかのデバイスからWindowsのLAN IP（`ipconfig`の「IPv4 アドレス」）にアクセスする: `http://<WindowsのLAN IP>:3000`

**Googleログインを試す場合の注意**: `http://<WindowsのLAN IP>:3000` のように生のIPアドレスのままでは**Googleログインが必ず失敗する**。SupabaseのAuth（GoTrue）は `redirect_to` のホスト名が生のIPアドレスの場合、ループバック（`127.0.0.1`）以外は許可リストの設定に関わらず無条件で拒否する実装になっているため（[internal/utilities/request.go](https://github.com/supabase/auth/blob/master/internal/utilities/request.go)）。

回避策として、[sslip.io](https://sslip.io) のようなワイルドカードDNS（`<IP>.sslip.io` がそのIPに解決される）でIPアドレスをホスト名に変換してアクセスする。

1. Supabaseダッシュボードの Authentication → URL Configuration → Redirect URLs に `http://<WindowsのLAN IP>.sslip.io:3000/auth/callback` を追加登録する（**完全一致のURLのみ登録すること**。`http://<WindowsのLAN IP>.sslip.io:*/**` のようなポート部分をワイルドカードにしたパターンを混ぜると、Redirect URLs許可リスト全体の反映が壊れ、完全一致の行も含めて効かなくなる現象を確認済み）
2. スマホからは `http://<WindowsのLAN IP>:3000` ではなく `http://<WindowsのLAN IP>.sslip.io:3000` でアクセスする

## ホスト（VPS・DeskMini）のステータス表示

VPSと自宅LAN内のホスト（DeskMini・Mac mini等）について、CPU・メモリ・ディスク等の現在値と直近24時間の推移をホストごとに表示する（[issue #34](https://github.com/guchi-apps/status-hub/issues/34)）。

収集は**すべて push 型に一本化**している。自宅LAN内のホストはNAT配下にいてVPSからポーリングできないため、ホスト側から定期的にPOSTしてもらう必要があり、VPSだけ別方式にすると同じ表示を二重に実装することになるためである。
VPS上ではダッシュボード自身が同じマシンで動いているので、送信先は `http://localhost:3110`（外部を経由しない）。

```
各ホスト（VPS・DeskMini・Mac mini等）             ダッシュボード（admin.gucchii.com）
  systemd timer（Linux）/ launchd（macOS）
    └─ scripts/host-stats/agent.sh（Linux）
       scripts/host-stats/agent-macos.sh（macOS）
         /proc・df・systemctl・tmux（Linux） / sysctl・vm_stat・df・ps（macOS）から収集
         → POST /api/host-stats（Bearer ホストごとのトークン）
                                                 └─ .data/host-stats/<識別子>/latest.json
                                                    .data/host-stats/<識別子>/history.jsonl
                                                    → ダッシュボードがGETしてホストごとに描画
```

ホストは `HOST_STATS_ID` で識別し、保存先はその単位で分かれる。台数が増えてもダッシュボード側の変更は不要で、
エージェントを設置してPOSTが届いた時点でセクションが増える（一度も受信していないホストは表示されない）。

Prometheus + Grafana は、VPSがメモリ2GBでNext.jsを10本抱えている（[deploy/ecosystem.config.js](deploy/ecosystem.config.js) 参照）現状では常駐分だけで数百MBを要して載せられないため採用していない。
履歴はJSONL 1行=1サンプル（1分間隔・24時間で約1,400行）で持ち、グラフはインラインSVGのスパークラインとして描いている（チャートライブラリは追加していない）。

**トレードオフ**: 表示値は最大で送信間隔（既定1分）ぶん古い。またエージェントが止まると値の更新も止まるが、これは OFFLINE 表示で判別できる。

### 表示する項目

| 項目 | 取得元 | 備考 |
| --- | --- | --- |
| CPU使用率 | `/proc/stat` を1秒あけて2回読む | |
| メモリ使用率 | `/proc/meminfo`（MemTotal - MemAvailable） | |
| Swap使用率 | `/proc/meminfo` | SwapTotal が0なら送らず、カードも出ない |
| ディスク使用率 | `df -B1 -P <パス>` | 複数パス指定可。カードとグラフは最も使用率が高い1件、残りは下に一覧で出す |
| Load Average | `/proc/loadavg` | |
| ネットワーク転送量 | `/proc/net/dev` の差分 | `lo` と仮想NIC（docker・veth 等）は除いた合計 |
| ディスクI/O | `/proc/diskstats` の差分 | パーティション・ループバックを除く物理デバイスの合計 |
| 稼働時間 | `/proc/uptime` | |
| CPU温度 | `/sys/class/thermal/thermal_zone*` → 無ければ `/sys/class/hwmon/hwmon*` | 取れないマシンではカードごと省かれる。詳細は下記 |
| CPU上位プロセス | `ps -eo pcpu=,rss=,args= --sort=-pcpu` | 上位5件。カーネルスレッドは除く |
| メモリ上位プロセス | `ps -eo pcpu=,rss=,args= --sort=-rss` | 上位5件。CPU順の一覧には犯人が出てこないメモリ枯渇を捕まえるために別で送る（[issue #54](https://github.com/guchi-apps/status-hub/issues/54)） |
| サービス死活 | `systemctl is-active <名前>` | 指定したサービスをバッジで表示。socket activation されたものは下記の扱い |
| 再起動待ち | `/var/run/reboot-required` の有無 | Debian系のみ |
| 未適用の更新 | `/var/lib/update-notifier/updates-available` | `update-notifier-common` が入っていれば表示される。ESM（有償の延長サポート）分は数えない |
| ログイン中のセッション | `who` | セッション数とユーザー名 |
| アプリ別メモリ | `/proc/<pid>/cwd` と `/proc/<pid>/smaps_rollup` | `HOST_STATS_APPS_ROOT` 配下のディレクトリ単位でPSSを合計。詳細は下記「アプリ別リソース」 |
| アプリ別ディスク | `du -s -B1 -x <アプリのディレクトリ>` | 1時間ごとに測ってキャッシュする。詳細は下記「アプリ別リソース」 |
| tmuxセッション | `tmux -S <ソケット> list-sessions` | セッション名・ウィンドウ数・作成からの経過時間・アタッチ有無をバッジで表示。送るのは20件までだが、切り捨てた分を含む総数も一緒に送る。tmuxが無いホストでは行ごと出ない |
| オフライン判定 | 最終受信からの経過時間 | 既定5分で OFFLINE 表示（値は最後に受信したものを残す） |

差分から求める3項目（CPU・ネットワーク・ディスクI/O）は、前回値をファイルに残さずに済ませるため、1回の実行内で1秒あけて2回読んだ差を使っている。

更新件数は `/usr/lib/update-notifier/apt-check` でも取れるが、1回あたり1.5秒ほどCPUを使う一方で値は1日に数回しか変わらないため、update-notifier が書き出したファイルを読むだけにしている。

**CPU温度は `/sys/class/thermal` だけでは取れないマシンがある**（[issue #101](https://github.com/guchi-apps/status-hub/issues/101)）。
DeskMini（AMD Athlon 200GE）では `k10temp` が hwmon にしか登録せず、`/sys/class/thermal` に `thermal_zone*` が1つも無い。
そのため thermal_zone で見つからなければ `/sys/class/hwmon/hwmon*` を見に行く。選び方は次のとおり。

- **`hwmon<番号>` の番号は検出順で、センサーの種類を表さない。** DeskMiniでは `hwmon1` が内蔵GPU（`amdgpu`）のため、
  必ず `name` を読んでから選ぶ。CPU温度のドライバ（`k10temp`・`zenpower`・`coretemp` → `cpu_thermal` 系 → `acpitz`）の
  優先順で1つだけ拾い、該当が無ければ温度を送らない（GPUやNVMeの温度で代用しない）
- 選んだディレクトリの中では `temp*_label` が `Tctl` / `Tdie` / `Package id 0` の入力を優先する。
  `coretemp` はコアごとの入力も持つため、ラベルを見ないとパッケージ温度を選べない

センサーの構成はマシンごとに違うため、`for d in /sys/class/hwmon/hwmon*; do echo "$d $(cat "$d/name")"; done` で確認できる。

グラフに残す履歴はCPU・メモリ・ディスク・Load・Swap・温度・ネットワーク・ディスクI/Oで、24時間を超えた行は送信のたびに掃除する。
1,440点をそのまま返すとレスポンスが太るため、APIは最大180点へ間引いてから返す。

### アプリ別リソース

ホストタブの指標カードの下に、アプリごとのメモリ・ディスク使用量を横棒で出す（[issue #226](https://github.com/guchi-apps/status-hub/issues/226)）。
エージェントの `HOST_STATS_APPS_ROOT`（VPSは `/home/github-user/apps`）を設定したホストだけが送り、未設定のホストや古いエージェントからは項目ごと届かないためパネルも出ない。
現在値だけを持ち、履歴には残さない。

- **メモリはプロセス名ではなく作業ディレクトリで振り分ける。** 「メモリ上位」の一覧は `next-server` や `node` が並ぶだけでどのアプリか読めず、PM2 に聞く方法では user systemd で動く vps-status-api が漏れるため。`/proc/<pid>/cwd` が `HOST_STATS_APPS_ROOT/<アプリ>/…` にあるプロセスのメモリを合計する。cwd を別の場所にして起動しているプロセスは「アプリ以外」に入る
- **足し上げるのは RSS ではなく PSS（`smaps_rollup` の `Pss`）。** RSS は共有ライブラリなどのページをプロセスの数だけ重複して数え、Node のプロセスでは実測で RSS 211MB に対し PSS 108MB と約2倍に膨らむ。RSS の合計ではホスト全体の使用量（MemTotal − MemAvailable）を超え、「使用量 − アプリ合計」で出す「アプリ以外」が負になる。`smaps_rollup` は root でないと他ユーザーのプロセス分を読めないため、読めないときだけ RSS で代用する（内訳バーは使用量で頭打ちにしている）
- **ディスクは1時間ごとにしか測らない。** `du` は node_modules まで辿るため毎分は重く、値もそう変わらない。測った結果はユニットの `StateDirectory=` が用意する `/var/lib/ops-dashboard-host-stats/app-disk.tsv` にキャッシュし、間隔は `HOST_STATS_APP_DISK_INTERVAL`（既定3600秒）で変えられる。**キャッシュを書けない古いユニットのままだと、ディスクは測らずメモリだけを送る**（毎分 `du` を走らせないため）
- **測り直せなかった古いキャッシュ（間隔の2倍より前）は送らない**（[issue #663](https://github.com/guchi-apps/status-hub/issues/663)）。`StateDirectory=` の無いユニットのVPSで、`sudo … --print`（サンドボックスの外で走る）が一度だけ書いたキャッシュを65日間「最新」として送り続け、消したアプリが一覧に残っていた。書けないとき・古いときはジャーナル（`journalctl -u ops-dashboard-host-stats.service`）に理由が出る。計測のあとで置き場から消えたアプリも送らない
- 画面は計測が3時間以上前なら「停止中」として注意書きを出す（対応前のエージェントが古い値を送ってきても気づけるように）。場所別の内訳も同じ
- 横棒の長さは最大のアプリを基準にしている。1アプリはホスト全体の数%にしかならず、全体を分母にすると差が読めないため。全体に対する割合は右端の％で出す

既に設置済みのホストで有効にするには、`agent.sh` とユニットファイルを配り直し、`/etc/ops-dashboard-host-stats.env` に `HOST_STATS_APPS_ROOT` を追記する（手順は下記「tmuxセッション一覧」末尾の配り直しと同じ）。

### 場所別のディスク使用量

ホストのディスク詳細に、`HOST_STATS_DISK_WATCH_PATHS`（カンマ区切りの絶対パス・最大10か所）で指定した場所ごとの使用量を出す（[issue #652](https://github.com/guchi-apps/status-hub/issues/652)）。
アプリ別（`HOST_STATS_APPS_ROOT`）はアプリの置き場の中しか測れず、DeskMiniのルートFSが90%に達したときの主因（`/tmp/node-compile-cache` 14G・`~/.npm` 11G）が画面に出なかったため。

- **測るのは毎分の送信ではなく、計測専用の `ops-dashboard-host-stats-disk.timer`（1時間ごと）。** 188万ファイルを抱えた場所の `du` は数分かかり、送信の中で測るとその間メトリクスが届かずホスト停止と判定される。`agent.sh --measure-disk` が `/var/lib/ops-dashboard-host-stats/disk-watch.tsv` へ書き、送信はそれを読むだけ。`Type=oneshot` は本体の終了時に残ったプロセスを止めるため、送信側から `&` で裏に回す形にはできない
- 1か所ごとに `HOST_STATS_DISK_WATCH_TIMEOUT`（既定900秒）で打ち切る。打ち切った・存在しない場所は画面で「—」になる（途中までの合計は過小なので使わない）
- 内訳バーの分母は、最初に書いた場所が載っているファイルシステムの容量
- 削除はしない。定期の掃除は `guchi-apps/subpc` の tmpfiles 規則（キャッシュ）と issue-deck の `cleanup-worktrees.sh`（worktree）が受け持ち、画面から今すぐ消すときは下の「ディスクの掃除」を使う

有効にするには、`agent.sh` と新しいユニットを配り、env に `HOST_STATS_DISK_WATCH_PATHS` を足す。

```bash
sudo cp "$SRC/agent.sh" /opt/ops-dashboard-host-stats/
sudo cp "$SRC"/ops-dashboard-host-stats-disk.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now ops-dashboard-host-stats-disk.timer
sudo systemctl start ops-dashboard-host-stats-disk.service   # 初回の計測（数分かかる）
```

### ディスクの掃除

ホストのディスク詳細の「掃除」欄から、決まった対象をボタンで消せる（[issue #657](https://github.com/guchi-apps/status-hub/issues/657)）。
エージェントの `HOST_STATS_CLEANUP_TARGETS` を設定したホストだけが欄を出す。

| ID | 消すもの |
| --- | --- |
| `tmux-stale` | デタッチのまま24時間以上動きが無いtmuxセッション（tmuxタブの「放置」と同じ判定）。**セッションを指さず「放置を全部閉じて」と1件だけ頼む**（応答の `closeStale`）。送信上限（20件）で一覧に載らない分も、エージェントが全件を見て閉じる |
| `worktrees` | issue-deck の `cleanup-worktrees.sh --all-repos --yes`。未コミット・未push・セッション稼働中のworktreeは残す（判定はスクリプト側） |
| `node-compile-cache` | `/tmp/node-compile-cache` の中身 |
| `npm-cache` | `~/.npm/_cacache` |
| `tmp-stale` | `/tmp` 直下の、持ち主のファイル・ディレクトリで3日以上更新が無いもの。`tmux-*`・`ssh-*`・ドット始まり・`systemd-private-*`・`snap-private-tmp`・`claude-*`・`node-compile-cache` は除き、中身に最近の更新かソケットがあるディレクトリも残す |
| `claude-scratch` | `/tmp/claude-<UID>` 直下で3日以上更新が無いもの（同じ条件） |

- **画面からはIDしか渡らない。** 消す場所と消し方は `agent.sh` に固定してあり、パスは送れない。依頼は tmux を閉じる依頼と同じく、毎分のPOSTの応答（`cleanupRequests`）で渡る
- **削除は掃除ユニット（`ops-dashboard-host-stats-cleanup.service`）が持ち主の権限（`User=guchi`）で行う。** 送信ユニット（root）は応答を検査して `/var/lib/ops-dashboard-host-stats/cleanup-request` へ書くだけで、`.path` ユニットがその変更で掃除ユニットを起こす。root で再帰削除すると、持ち主が書き込める場所をシンボリックリンクへ差し替えられたときに他人の所有物まで消しうるため
- 結果（状態・空きの増加量・件数）は掃除ユニットが `/var/lib/ops-dashboard-host-stats-cleanup/cleanup-result.tsv` に書き、送信が `cleanup.targets[].lastRun` として送る。「空きの増加」はファイルシステムの空きの差で、並行した書き込みがあるとずれる
- 見込みの容量・件数は1時間ごとの計測（`--measure-disk`）で測る。worktree は事前に測れないため「—」
- 受け取られないまま15分経った依頼は捨てる（エージェントや `.path` ユニットが止まっているとき）

有効にするには、`agent.sh` と新しいユニットを配り、env に `HOST_STATS_CLEANUP_TARGETS` と `HOST_STATS_CLEANUP_USER` を足す（DeskMiniの例は `host-stats.subpc.env.example`）。
掃除ユニットの `User=` と `ReadWritePaths=`・`PATH` は `HOST_STATS_CLEANUP_USER` のユーザーに合わせる。

```bash
sudo cp "$SRC/agent.sh" /opt/ops-dashboard-host-stats/
sudo cp "$SRC"/ops-dashboard-host-stats-cleanup.{service,path} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now ops-dashboard-host-stats-cleanup.path
sudo systemctl start ops-dashboard-host-stats-disk.service   # 見込みの容量を測り直す（数分かかる）
```

### システム更新（apt）

ホストの「稼働システム」詳細の「システム更新」欄から、apt の通常更新を適用できる（[issue #722](https://github.com/guchi-apps/status-hub/issues/722)）。
エージェントの env に `HOST_STATS_APT_UPGRADE=1` を設定したLinuxホスト（VPS・DeskMini。macOSは下の「Mac miniの更新」）だけが欄を出す。**定期的な自動実行はせず、押したときだけ動く。**

- 実行するのは `apt-get update` と `apt-get upgrade --with-new-pkgs`。パッケージは削除せず、設定ファイルは現在のものを残す。通常更新で入らないもの（段階的配信・削除を伴うもの）は「保留」と出る
- 一覧は `apt-get -s` の結果（上限50件）。apt のリストか dpkg の状態が変わったとき、または1時間ごとに作り直す
- ボタンは管理者だけに出し、`POST /api/host-apt-upgrade` も管理者のセッションしか受け付けない。依頼は毎分のPOSTの応答（`aptUpgradeRequest`・依頼時刻だけ）で渡る
- 実行は `ops-dashboard-host-stats-apt.service`（root）。`.path` ユニットが依頼ファイルの変更で起こす。1時間より古い依頼は実行しない。直近の実行ログは `/var/lib/ops-dashboard-host-stats-apt/last-run.log` と `journalctl -u ops-dashboard-host-stats-apt`
- 更新中は needrestart が MariaDB・Apache などを再起動することがある。再起動（OS）はこの機能では行わない

有効にするには、VPSの管理者アカウントで次を実行する（DeskMiniでは `SRC` をリポジトリの `scripts/host-stats` にする）。

```bash
SRC=/home/github-user/apps/ops-dashboard/scripts/host-stats
sudo cp "$SRC/agent.sh" /opt/ops-dashboard-host-stats/
sudo cp "$SRC"/ops-dashboard-host-stats.service "$SRC"/ops-dashboard-host-stats-apt.{service,path} /etc/systemd/system/
sudo mkdir -p /etc/needrestart/conf.d
sudo cp "$SRC/needrestart-ops-dashboard-host-stats.conf" /etc/needrestart/conf.d/ops-dashboard-host-stats.conf
echo 'HOST_STATS_APT_UPGRADE=1' | sudo tee -a /etc/ops-dashboard-host-stats.env >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now ops-dashboard-host-stats-apt.path
sudo systemctl start ops-dashboard-host-stats.service
```

### Mac miniの更新（Homebrew）

Mac miniの「システム更新」欄からは、Homebrew の formula を更新できる（[issue #747](https://github.com/guchi-apps/status-hub/issues/747)）。
エージェントの env に `HOST_STATS_BREW_UPGRADE=1` を設定する。ボタン・管理者限定・依頼の渡し方は apt と同じで、ペイロードは `aptUpgrade` の `manager: "brew"`。

- 実行するのは `brew update` と `brew upgrade --formula`。pinしたものは「固定」と出して更新しない。**cask と macOS 本体は更新しない**
- macOS 本体などの未適用の更新（`softwareupdate -l`）は表示だけ。適用はMacの「ソフトウェアアップデート」で行う
- **再起動ボタンは出さない。** FileVaultが有効で、再起動すると人がロックを解除してログインするまでTailscaleや常駐ジョブが止まる
- brew は root を拒むため、一覧（`…-brew-list.plist`・1時間ごと）と更新（`…-brew.plist`・依頼ファイルの変更で起動）は `UserName` のユーザーで動かす。送信（root）は依頼ファイルを書き、ユーザーが書いた結果を読むだけ
- ログは `/var/db/ops-dashboard-host-stats-brew/` の `last-run.log`・`upgrade.log`・`list.log`

有効にするには、Mac miniの管理者アカウントで次を実行する（`SRC` は配布元の `scripts/host-stats`。plistの `UserName` と `HOME` は Homebrew の持ち主に合わせる）。

```bash
sudo cp "$SRC/agent-macos.sh" /opt/ops-dashboard-host-stats/
sudo mkdir -p /var/db/ops-dashboard-host-stats /var/db/ops-dashboard-host-stats-brew
sudo chown guchi /var/db/ops-dashboard-host-stats-brew
sudo touch /var/db/ops-dashboard-host-stats/brew-request
sudo cp "$SRC"/com.gucchii.ops-dashboard-host-stats-brew*.plist /Library/LaunchDaemons/
sudo launchctl load -w /Library/LaunchDaemons/com.gucchii.ops-dashboard-host-stats-brew-list.plist
sudo launchctl load -w /Library/LaunchDaemons/com.gucchii.ops-dashboard-host-stats-brew.plist
echo 'HOST_STATS_BREW_UPGRADE=1' | sudo tee -a /etc/ops-dashboard-host-stats.env >/dev/null
```

### 再起動

ホストの「稼働システム」詳細の「再起動」欄から、再起動待ち（`/var/run/reboot-required`）のホストを再起動できる（[issue #746](https://github.com/guchi-apps/status-hub/issues/746)）。
エージェントの env に `HOST_STATS_REBOOT=1` を設定したLinuxホスト（VPS・DeskMini）だけが欄を出す。ボタンは管理者だけで、`POST/DELETE /api/host-reboot` も管理者のセッションしか受け付けない。

- **安全なときに再起動**（予約）: 次の条件がすべてそろった回に、ホストのエージェントが自分で再起動する。期限は7日で、取り消せる
  - 許可時間帯の中（`HOST_STATS_REBOOT_WINDOW`。既定 `04:00-06:00`、タイムゾーンは `HOST_STATS_REBOOT_TZ`（既定 `Asia/Tokyo`））
  - ログイン中のユーザーがいない（`who` が0件）
  - apt・dpkg・unattended-upgrades の本体が動いていない
  - tmuxでシェル以外が動いているセッションが無い（[issue #747](https://github.com/guchi-apps/status-hub/issues/747)。デタッチしたまま動く作業は `who` に現れないため。tmuxの無いホストは条件に含めない）
  - まだ再起動待ち（手で再起動して解消したら予約は消える）
- **今すぐ…**: 確認のあと、条件を待たずに再起動する
- 依頼は毎分のPOSTの応答（`rebootRequest`・`rebootMode`。依頼時刻と種類だけ）で渡る。送信側が条件を判定し、そろったら依頼ファイルを書く
- 実行は `ops-dashboard-host-stats-reboot.service`（root）。`.path` ユニットが依頼ファイルの変更で起こし、ログイン・apt・tmuxを確かめ直してから
  `shutdown -r +1` で1分後に再起動する。結果は `/var/lib/ops-dashboard-host-stats-reboot/result.tsv`。**同じ依頼時刻では二度と再起動しない**
- 再起動するとホストの「再起動」Push（#495）が届く

有効にするには、VPSの管理者アカウントで次を実行する（DeskMiniでは `SRC` をリポジトリの `scripts/host-stats` にする）。

```bash
SRC=/home/github-user/apps/ops-dashboard/scripts/host-stats
sudo cp "$SRC/agent.sh" /opt/ops-dashboard-host-stats/
sudo cp "$SRC"/ops-dashboard-host-stats-reboot.{service,path} /etc/systemd/system/
echo 'HOST_STATS_REBOOT=1' | sudo tee -a /etc/ops-dashboard-host-stats.env >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now ops-dashboard-host-stats-reboot.path
sudo systemctl start ops-dashboard-host-stats.service
```

### tmuxセッション一覧

DeskMiniはClaude Codeの作業セッションを常駐させるホストで、リポジトリをまたいだセッションが同じ `tmux ls` に並ぶ（セッション名は issue-deck 側で `<リポジトリ名>-issue-<番号>` に統一している）。
いま何が動いているかが見えないと二重起動や放置セッションに気づけないため、ホストのメトリクスと一緒に送っている（[issue #38](https://github.com/guchi-apps/status-hub/issues/38)）。

送信は20件で打ち切るが、**総数は切り捨てる前の実数を別に送る**（[issue #54](https://github.com/guchi-apps/status-hub/issues/54)）。
一覧の長さで総数を数えると、上限に張り付いた時点で「セッションが積み上がっている」という兆候そのものが画面から消えるため。
2026-08-14にDeskMiniが34セッションまで積み上がってメモリ枯渇で停止した際、画面には20件しか出ておらず、直前まで異常を読み取れなかった。

状態は各ペインの実行コマンドから判定する（[issue #40](https://github.com/guchi-apps/status-hub/issues/40)）。
デタッチしたまま裏でclaudeが走っているのが普通の使い方で、アタッチの有無では「いま作業が動いているか」を判断できないため。

| 状態 | 判定 |
| --- | --- |
| 稼働中 | シェル（bash・zsh等）以外のコマンドが動いていて、画面も動いている |
| 入力待ち | フックの最後のイベントが `permission_prompt`（承認・質問で人を待っている）、または画面が60秒以上 止まっている |
| 待機中 | シェルだけで止まっている |
| 放置 | デタッチのまま24時間以上 活動がない |

**入力待ちはフックの記録を第一の根拠にする**（[issue #45](https://github.com/guchi-apps/status-hub/issues/45)）。`permission_prompt` が最後なら、承認プロンプトや質問を出したまま人を待っていることが**確定している**ので、画面の動きから推し量る必要がない。

issue-deck の `session-notify.sh` が記録するイベントは3種類だけで、意味はそれぞれ違う（[issue #72](https://github.com/guchi-apps/status-hub/issues/72)）。

| イベント | 意味 | 入力待ちか |
| --- | --- | --- |
| `permission_prompt` | 承認プロンプト・質問を出して人を待っている | 確定でそう |
| `working` | **人が答えて作業へ戻った** | 違う（＝動いている） |
| `Stop` | 応答の終了。直後に次の作業へ入っていることもある | 断定しない |

**`permission_prompt` 以外は入力待ちに数えず、画面の動きで判断する。** 知らない名前を「人を待っている」と読むと、issue-deck 側がイベントを増やしたときに動いているセッションまで入力待ちへ倒れる（`working` の追加で実際にそうなった）。

画面が止まっているかどうかは、フックが届かないセッション（手で立てたもの）と、`working` / `Stop` で止まっているセッションのための代替手段。出力の無いビルドを「入力待ち」と誤判定する、スピナーが回っているだけのセッションを「稼働中」と読み続ける、といった外し方をするため、あくまで補助として使う。

**「画面が動いているか」に使うのは `#{window_activity}` で、`#{session_activity}` ではない**（[issue #72](https://github.com/guchi-apps/status-hub/issues/72)）。`session_activity` が更新されるのはクライアントの操作（アタッチ・キー入力）で、**ペインの出力では動かない**。デタッチしたまま裏で claude が走っているのが常態のこのホストでは、`session_activity` が `session_created` のまま何時間も止まり、スピナーが回り続けているセッションまで「60秒以上 画面が止まっている」と読まれていた（結果、ほぼ全セッションが入力待ちになる）。窓側の活動時刻はペインの出力で更新されるため、そちらとの新しい方を最終活動として送っている。

窓の活動時刻でも取りこぼす場合が1つある。**ペインを上へスクロールしたままのセッションは、claude が動いていても画面が描き変わらない**（新しい行が見えていないため）。この状態では出力が止まって見えるので、フックのイベントが無ければ60秒後に入力待ちへ倒れる。

`commands` / `busy` / `path` / `lastActivityAt` はいずれも任意の項目のため、エージェントを更新していないホストからのレポートもそのまま受け取れる（その場合はアタッチの有無で稼働中を判定する）。

#### 残す理由（[issue #59](https://github.com/guchi-apps/status-hub/issues/59)）

issue-deck の回収スクリプトは毎分すべてのセッションを判定して「畳まない理由」を持っているが、届くのは journald だけで、しかも**同じ理由が続く間は出力されない**（同じ行でjournaldが埋まるのを防ぐため）。放置なのか正当に待っているのかが画面から区別できなかった。

そこでエージェントが issue-deck の状態ファイル（`~/.local/state/issue-deck/sessions/`）を読み、一緒に送っている。

| 項目 | 出どころ |
| --- | --- |
| `holdReason` | `<セッション名>.reason` |
| `holdReasonAt` | 同ファイルの mtime |
| `lastEventName` / `lastEventAt` | `<セッション名>.event` |
| `issueRepository` / `issueNumber` | `<セッション名>.session` |

`holdReasonAt` は**「その理由になった時刻」であって「最後に判定した時刻」ではない**。回収は理由が変わったときだけ記録を書き直すため、同じ理由が10時間続いていれば mtime も10時間前になる。回収そのものが動いているかの判定には使えない。

理由が付くのは回収の判定に乗ったセッションだけ（記述子があり `reapable=1`）で、手で立てたセッションには何も出ない。置き場は `HOST_STATS_SESSION_STATE_SUBDIR` で変えられる。

**セッション名は検査してからパスに繋いでいる。** 名前はtmuxから読んだ値がそのまま来ており、`../` を含む名前を通すと状態ファイル以外を読みに行けるため（規則は issue-deck の `session_state_name_ok` と同じ）。

収集にあたっては次の3点に制約がある。

- tmuxのソケットはユーザーごとに `/tmp/tmux-<UID>/` にあり、root で `tmux ls` を叩いても root 自身のサーバーしか見えない。そのためソケットを列挙して `tmux -S <ソケット>` で個別に問い合わせている（ディレクトリは 0700 だが root は読める）
- そのため `ops-dashboard-host-stats.service` は `PrivateTmp=no` にしてある。`PrivateTmp=yes` だとサービス専用の空の `/tmp` が見えるだけで、セッションを1件も拾えない。`ProtectSystem=strict` により `/tmp` は読み取り専用のままなので、書き込みはできない
- 後述の「残す理由」はユーザーのホーム配下を読むため、`ProtectHome=read-only` にしてある（[issue #65](https://github.com/guchi-apps/status-hub/issues/65)）。`yes` だと `/home` が空に見え、理由を1件も拾えない。**設置手順の `--print` はサンドボックスの外で走るため手では読めてしまい、timer 経由だけ空になる**という気づきにくい壊れ方をする

**既にエージェントを設置済みのホストでは、`agent.sh` と一緒にユニットファイルも配り直すこと**（`PrivateTmp` や `ProtectHome` の変更が効かないと、tmux の行や残す理由が出ない）。

```bash
sudo cp "$SRC/agent.sh" /opt/ops-dashboard-host-stats/
sudo cp "$SRC"/ops-dashboard-host-stats.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start ops-dashboard-host-stats.service
```

拾えるのは既定のソケット（`/tmp/tmux-<UID>/*`）にあるセッションだけで、`tmux -S <別のパス>` で作った独自ソケットのセッションは対象外。
ソケットの置き場所を変えているホストでは `HOST_STATS_TMUX_SOCKET_ROOT` で探索先を指定する。

### tmuxセッションを閉じる（[issue #409](https://github.com/guchi-apps/status-hub/issues/409)）

tmuxタブの各行の「閉じる」から、そのセッションを終了できる。確認を挟んだうえで `tmux kill-session` を実行する。

ダッシュボードはホストから受け取るだけで、ホストへ指示を送る経路が無い（DeskMiniはNAT配下）。そのため依頼をキューに積み、
エージェントが毎分のPOSTの応答（`closeSessions`）で受け取って実行する。**押してから消えるまで最大1分ほどかかる。**

- `POST /api/tmux-close`（`{ hostId, user, name }`）はログインセッションでだけ受け付ける。`OPS_API_TOKEN` では通さない
- 受け付けるのは、直近の受信に載っているセッションと完全に一致するものだけ。依頼は `.data/host-stats/<識別子>/close-requests.json` に3分間だけ残る
- 完了の報告は受けない。次の受信でそのセッションが一覧から消えていれば完了とみなす。3分たっても残っていれば、画面に「閉じられませんでした」と出る
- **エージェントはrootで動く。** 受け取った名前は、名前として許す文字（英数字・`.`・`_`・`-`。先頭は英数字か`_`）に合うものだけを拾い、そのユーザーのソケットに実在するセッションだけを `=名前` の完全一致で閉じる
- 持ち主（`user`）を送ってこない古いエージェントのセッションには、ボタンを出さない
- **既にエージェントを設置済みのホストは `agent.sh` を配り直すこと。** 配り直すまで、押しても閉じない（依頼は期限で捨てられる）

### ダッシュボード側の設定

ホストごとに `HOST_STATS_TOKEN_<ホストID>`（大文字・ハイフンは `_`。例: `HOST_STATS_TOKEN_VPS`）を設定する。その値で届いた受信は、対応するホストIDの申告だけを通す。
本番では1Passwordの `apps/ops-dashboard` アイテムの `host-stats-token-<ホストID>` に置く。ホストを足すときは、`.github/secrets-manifest.tsv` と `deploy.yml`（`env:` と `names=(...)`）へも足す。

本番は全ホスト共通の `HOST_STATS_TOKEN` を使わない（#936。デプロイは空の値を送る）。コードは値があれば受け付けて
`GET /api/host-stats` の `latest.authKind` が `shared` になるので、足し直さない。

設置済みホストの値の切り替えは、1Passwordを読めるマシンから `scripts/host-stats/set-host-token.sh <ホストID>[=<SSHの接続先>] ...` で行う。
4ホストの値が空でなく互いに（共通の値とも）異なることを確かめてから書き換え、1回送信して失敗したら元へ戻す。
実行するマシンには 1Password CLI（`op`）が要る。bash は macOS 標準の 3.2 でも動く。

並び順は `HOST_STATS_ORDER`（識別子をカンマ区切り。既定・デプロイ時の指定とも `vps,subpc,macmini,pi0w`。概要とホスト一覧で共通）、オフライン判定のしきい値と履歴の長さは `HOST_STATS_OFFLINE_AFTER_SECONDS` / `HOST_STATS_HISTORY_HOURS` で変えられる。

定期ジョブの異常（失敗・未実行。復旧は通知しない）は、「ホスト・監視の障害通知」がオンの端末へプッシュ通知する（プッシュ通知の鍵が未設定・端末の登録が無いなら画面表示だけが動く。#906）。判定のしきい値は `HOST_STATS_TIMER_GRACE_SECONDS`（既定3600）と `HOST_STATS_TIMER_FAILURE_THRESHOLD`（既定1）で変えられる。

### 各ホストへのエージェント設置

`scripts/host-stats/` の3ファイルを配置する。エージェントはbashとcurlだけで動き、常駐しない（1分ごとに起動して終了する短命プロセス）。VPS・DeskMiniとも手順は同じで、設定ファイルの中身だけが違う。

**VPSでは管理者アカウントで作業すること。** デプロイ先（`~/apps/admin`）の所有者である `github-user` は
sudo が `apply.sh` のみに制限されており、`/opt` や `/etc` への配置ができない。
ファイルの読み取りは root で行われるため、配置元にデプロイ先のパスをそのまま指定してよい。

```bash
# VPSの場合。デプロイ先から配る（DeskMiniではリポジトリをcloneした場所を指す）
SRC=/home/github-user/apps/admin/scripts/host-stats

# 1. エージェントを配置する
sudo mkdir -p /opt/ops-dashboard-host-stats
sudo cp "$SRC/agent.sh" /opt/ops-dashboard-host-stats/
sudo chmod 755 /opt/ops-dashboard-host-stats/agent.sh

# 2. 設定ファイルを新規に作る（トークンを含むため 600 / root 所有にする）
#    VPS なら host-stats.vps.env.example、DeskMini なら host-stats.subpc.env.example を使う
sudo cp "$SRC/host-stats.vps.env.example" /etc/ops-dashboard-host-stats.env
sudo chmod 600 /etc/ops-dashboard-host-stats.env
# エディタを開く行なので、ここまでをまとめて貼り付けないこと
# （後続の行が vi への入力として流し込まれ、設定ファイルが壊れる）
sudo vi /etc/ops-dashboard-host-stats.env   # HOST_STATS_TOKEN にこのホストの値を記入（他の項目は雛形のままでよい）

# 3. 送信されるJSONを確認する（送信はしない）
#    設定ファイルは600/root所有のため、読み込みごとrootで行う
sudo bash -c 'set -a; . /etc/ops-dashboard-host-stats.env; set +a; /opt/ops-dashboard-host-stats/agent.sh --print'

# 4. systemd timer を有効化する
sudo cp "$SRC"/ops-dashboard-host-stats.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now ops-dashboard-host-stats.timer

# 5. 1回手動で走らせて結果を見る
sudo systemctl start ops-dashboard-host-stats.service
systemctl status ops-dashboard-host-stats.service
```

Pi Zero W（自宅LANのSwitchBot取得機）は `host-stats.pi0w.env.example` を使い、センサーごとの取得状況も送る。
Piはこのリポジトリを持たないため、DeskMiniからSSHで配る。手順と判定は [docs/pi0w-host-stats.md](docs/pi0w-host-stats.md)。

`/etc/ops-dashboard-host-stats.env` は各ホストで新規に作るファイルで、Gitでもデプロイでも管理していない。
アプリ本体の `.env`（デプロイのたびに書き換わり、全シークレットを含む）とは意図的に分けている。

### macOS（Mac mini）への設置

macOSには `/proc`・`systemctl`・`/sys/class/*` が無く、`agent.sh` はそのままでは動かない。macOS向けには
`scripts/host-stats/agent-macos.sh` を使う。送信先のペイロード形式（`HostStatsReport`）は共通のため、
ダッシュボード側の実装・カードの表示は変更していない。

| 項目 | agent.sh（Linux） | agent-macos.sh（macOS） |
| --- | --- | --- |
| CPU使用率 | `/proc/stat` | `top -l 2 -n 0`（2回サンプリングし、信頼できる2回目の値を使う） |
| CPU機種名・スレッド数 | `/proc/cpuinfo` の `model name` と `nproc` | `sysctl machdep.cpu.brand_string` と `hw.ncpu`。ホストタブのCPUカードの補足行に出る（#419）。送らない世代のエージェントでは何も出ない |
| メモリ使用率 | `/proc/meminfo` | `vm_stat` + `sysctl hw.memsize`（Activity Monitorの「使用中のメモリ」に合わせ、アクティブ+Wired+圧縮の合計） |
| Swap使用率 | `/proc/meminfo` | `sysctl vm.swapusage`。使っていなければ送らない |
| メモリ圧迫レベル | （送らない） | `sysctl kern.memorystatus_vm_pressure_level`（1=正常・2=注意・4=逼迫）。macOSのSwapは `dynamic_pager` が必要に応じて1GBずつ増やすため、`vm.swapusage` の total は上限ではなく使用率は常に高く出る。これが届いたホストではSwapの色を圧迫レベルで決め、「自動拡張」と注記する（#755）。macOSにはSwapの量を増やす設定は無い |
| ディスク使用率 | `df -B1 -P` | `df -k` |
| ネットワーク（受信・送信の速度） | `/proc/net/dev` | `netstat -ib`（物理NIC `en*` のリンク層の行を合算し、1秒あけた2回の差分。#680） |
| Load Average | `/proc/loadavg` | `sysctl vm.loadavg` |
| 稼働時間 | `/proc/uptime` | `sysctl kern.boottime` と現在時刻の差 |
| ログイン中のセッション | `who` | `who`（共通） |
| サービスの死活 | `systemctl is-active`（`HOST_STATS_SERVICES` はユニット名） | `ps -Aco comm=` のプロセス名を照合（`HOST_STATS_SERVICES` は `表示名:プロセス名の正規表現`。#676） |
| 上位プロセス（CPU順・メモリ順） | `ps --sort`（`etimes` で10秒未満を除く） | `ps -Aceo etime=,pcpu=,rss=,comm=`（`etime` を秒に直して10秒未満を除く。#676） |

**`HOST_STATS_SERVICES` の書式は agent.sh と別物。** Linux版はsystemdのユニット名（`tailscaled,cron`）だが、macOS版は
`tailscale:tailscaled|IPNExtension|Tailscale,cron` のように「表示名:プロセス名の正規表現」を並べる（コロン以降を
省くと表示名と同じ）。Tailscaleは入れ方（App Store版・スタンドアロン版・`tailscaled`）で常駐プロセス名が変わるため、
実機で `ps -Aco comm=` を見て合わせる。cronはcrontab（`/usr/lib/cron/tabs`）が1つも無い間は launchd が起こさず
動いていないのが正常なため、停止とは扱わず `listening`（待機）として送る。

**温度・定期ジョブ・アプリ別リソース・tmuxセッションはmacOS版では送らない。** いずれもペイロード上は
任意項目で、送らなければそのホストにはその項目・カードが出ないだけで受信自体は失敗しない（「表示する項目」参照）。
必要になれば別途対応する。

設置はVPS・DeskMiniと同じ3ファイル構成だが、systemd の代わりに launchd を使う。

```bash
SRC=<agent-macos.sh・host-stats.macmini.env.example・plistを置いた場所>

# 1. エージェントを配置する
sudo mkdir -p /opt/ops-dashboard-host-stats
sudo cp "$SRC/agent-macos.sh" /opt/ops-dashboard-host-stats/
sudo chmod 755 /opt/ops-dashboard-host-stats/agent-macos.sh

# 2. 設定ファイルを新規に作る（トークンを含むため 600 / root 所有にする）
sudo cp "$SRC/host-stats.macmini.env.example" /etc/ops-dashboard-host-stats.env
sudo chmod 600 /etc/ops-dashboard-host-stats.env
# エディタを開く行なので、ここまでをまとめて貼り付けないこと
sudo vi /etc/ops-dashboard-host-stats.env   # HOST_STATS_TOKEN にこのホストの値を記入（他の項目は雛形のままでよい）

# 3. 送信されるJSONを確認する（送信はしない）
sudo bash -c 'set -a; . /etc/ops-dashboard-host-stats.env; set +a; /opt/ops-dashboard-host-stats/agent-macos.sh --print'

# 4. launchdへ登録する（起動直後に1回、以降は60秒ごと）
sudo cp "$SRC/com.gucchii.ops-dashboard-host-stats.plist" /Library/LaunchDaemons/
sudo launchctl load -w /Library/LaunchDaemons/com.gucchii.ops-dashboard-host-stats.plist

# 5. ログを確認する（エラーはここに出る。journalctlに相当するものが無いためファイルへ出している）
tail -f /var/log/ops-dashboard-host-stats.log
```

`HOST_STATS_TOKEN` にはこのホスト専用の値（1Passwordの `apps/ops-dashboard/host-stats-token-macmini`）を使う。

設定を配り直すときは、`launchctl unload` してから1〜4をやり直す
（`launchctl load` は多重登録を防がないため、登録済みのまま重ねて `load` しない）。

### 監視するサービスの選び方

`HOST_STATS_SERVICES` に書くのは表示用の名前ではなく、そのホストに実在する systemd ユニット名で、
`systemctl is-active <名前>` にそのまま渡る（存在しない名前を書くと、常に `inactive` の赤バッジが出るだけ）。
候補は `systemctl list-units --type=service --state=running` で確認する。

**socket activation されたサービス（Ubuntu 24.04 の `ssh` など）は `.service` のままでよい。**
この種のサービスは接続が来るまで `.service` が inactive で、待ち受けは `.socket` が持つ。エージェントは
`inactive` のとき起動元（`TriggeredBy`）の `.socket`・`.path` を見にいき、それが active なら
`listening` として送るため、稼働中（緑バッジ）になる。`.socket` の側を書く必要はない
（[issue #187](https://github.com/guchi-apps/status-hub/issues/187)）。なお `failed` は待ち受けの
有無に関わらず `failed` のまま送る。

タイマー起動の oneshot はこの対象外で、`inactive` のまま送る。実行していない間を稼働中にすると
前回の実行結果を見ずに緑になってしまうためで、定期ジョブは下記の「定期ジョブ」として別に送っている。

**Uptime Kuma の HTTP 監視と重複しないものだけを選ぶ**方針にしている。Uptime Kuma は「外から応答があるか」、
systemd は「そのホストでプロセスが動いているか」を見るもので、HTTPの口を持たないもの（cron・fail2ban・DB）は
後者でしか分からない。逆に、各Next.jsアプリのようにUptime Kumaが直接見ているものを入れても重複にしかならない。
選定結果は `scripts/host-stats/host-stats.*.env.example` に理由つきで書いてある。

なお次の2つは user systemd（`github-user`）で動いており、rootの `systemctl` からは見えないため、
エージェントではなく Uptime Kuma 側にHTTPモニターとして追加する。トークン認証で401が返る場合は、
Kumaの Accepted Status Codes に `401` を足せば「起動していればup・落ちていれば接続不能でdown」を判定できる。

| サービス | エンドポイント |
| --- | --- |
| `vps-status-api` | `https://gucchii.com/internal/vps-status` |
| `uptime-kuma-backup-receiver` | `https://gucchii.com/internal/uptime-kuma-backup` |

送信間隔を変えるときは `ops-dashboard-host-stats.timer` の `OnUnitActiveSec` を変更する。
間隔を `HOST_STATS_OFFLINE_AFTER_SECONDS`（既定300秒）より長くすると常時OFFLINE表示になるため、合わせて調整すること。

### 定期ジョブ（systemd timer）の監視と通知

[issue #75](https://github.com/guchi-apps/status-hub/issues/75)。`HOST_STATS_SERVICES` とは別枠で、
`HOST_STATS_TIMERS` に監視したいタイマーをカンマ区切りで書く。`.timer` は省略してよい。

```
HOST_STATS_TIMERS=guchi@aide-zaim-sync,guchi@aide-zaim-keep-alive
```

**`systemctl is-active` では定期ジョブを見られないため、別の仕組みにしてある。** `Type=oneshot` の
ジョブは実行していない間ずっと `inactive` で、それが正常な状態でもある。成功して終わったのか
失敗して終わったのかを区別できない。そこでタイマー側から「最後の発火と次回予定」を、
`.service` 側から `Result` / `ExecMainStatus` / `ExecMainExitTimestamp` を読み、両方を送っている。

**`<ユーザー>@` を前置すると、ユーザー単位のユニット**（`~/.config/systemd/user/`）を指す。
エージェントは root で動くため `systemctl --user` をそのまま呼べず、
`systemctl --machine=<ユーザー>@.host --user` で当該ユーザーのマネージャに問い合わせる。
`machinectl` / `systemd-container` は入っていなくてよい（同一ホストの `<ユーザー>@.host` は
`/run/user/<UID>/bus` へ直接繋ぐだけ）。`ProtectHome=read-only` のままでも繋がる
（読み取り専用マウントが弾くのは通常ファイル・ディレクトリ・シンボリックリンクへの書き込みで、
ソケットへの `connect` は妨げられない）。**`Linger=yes`**（`loginctl show-user <ユーザー>`）で
ユーザーマネージャが常駐していることが前提。

収集にあたっては `systemctl` の癖が2つある。

- **存在しないユニットでも `systemctl show` は `Result=success` / `ExecMainStatus=0` を返す。**
  終了ステータスも0なので、コマンドの成否では区別できない。`LoadState` を併せて取り、
  `loaded` のときだけ実行結果を読む（1行も返らないのは、問い合わせ自体に失敗したとき）
- **`NextElapseUSecRealtime` が入るのは `OnCalendar` のタイマーだけ。** `OnUnitActiveSec` などの
  単調時計のタイマーでは空になり、`NextElapseUSecMonotonic` は `5d 20h 47min` のような
  人間向けの経過時間でそのままでは使えない。`systemctl list-timers --all -o json` の `next` は
  どちらのタイマーでも epoch マイクロ秒で返るため、空のときはそこから補っている
  （`--timestamp=unix` は `ExecMainExitTimestamp` には効くが、この2つには効かない）

問い合わせ自体に失敗したユニットは `available: false` として送り、画面では「取得できず」（黄）に
なる。**このとき通知は出さない。** 取得できていないものを異常として鳴らすと誤検知になるため、
「ジョブが壊れている」と「状態が分からない」を分けている。

**設置後の確認に `--print` を使わないこと。** `--print` はサンドボックスの外で走るため、
timer 経由では読めないユニットでも手では読めてしまう（tmux で同じ壊れ方をした前例が
[issue #65](https://github.com/guchi-apps/status-hub/issues/65)）。
`sudo systemctl start ops-dashboard-host-stats.service` で1回走らせ、画面に「取得できず」が
出ていないかで確かめる。

ダッシュボード側は受信のたびに判定し、次のいずれかを異常として扱う。

| 状態 | 条件 |
| --- | --- |
| 失敗 | 直近の実行の `Result` が `success` 以外 |
| 未実行 | 次回予定を `HOST_STATS_TIMER_GRACE_SECONDS`（既定3600秒）過ぎても発火していない |
| タイマー停止 | タイマーが `inactive`、または `masked` |
| ユニットが無い | `LoadState` が `loaded` でない |

**「失敗していない壊れ方」を拾うのが目的の半分**なので、失敗だけでなく未実行・停止・消失も見る。
タイマーを止めた場合は失敗ログが1行も出ないまま静かに止まるため、失敗より気づきにくい。

**通知は状態が変わったときだけ送る。** 毎時のジョブが1日壊れれば24回失敗し、エージェントは毎分
同じ状態を送ってくる。そのまま流すと通知が無視されるようになるため、最後に通知した状態を
`.data/host-stats/<識別子>/timer-push-alerts.json` に持ち、異常になったときに1回だけ（復旧は送らない）
鳴らす。この置き場はデプロイの削除対象に入らないので、再デプロイで鳴り直すことはない。

`HOST_STATS_TIMER_FAILURE_THRESHOLD` を上げると、その回数だけ続けて失敗するまで通知を待つ。
**数えるのは受信回数ではなく実行回数**（`ExecMainExitTimestamp` が変わった回数）で、
同じ失敗を毎分受け取ってもしきい値は進まない。

### ホスト停止・再起動のPush通知と未解消エラー件数（[issue #495](https://github.com/guchi-apps/status-hub/issues/495)）

受信が既定5分途絶えたホスト（停止疑い）・再開・再起動を、画面を閉じていてもPWAへPush通知する。ホーム画面アイコンには
未解消エラー件数（ホスト停止・サービス停止・定期ジョブ異常・サイトDOWN）をバッジで出す。判定はVPSのプロセス内で30秒ごと。
仕組み・対象・制約・本番反映と実機確認の手順は [docs/host-incident-alerts.md](./docs/host-incident-alerts.md)。

### 受信APIの仕様

```
POST /api/host-stats
Authorization: Bearer <そのホストのトークン>
Content-Type: application/json
```

| コード | 条件 |
| --- | --- |
| 200 | 受信・保存に成功（`{"ok":true,"receivedAt":"..."}` を返す） |
| 400 | JSONとして読めない、必須項目が欠けている、`version` が非対応、`id` が使えない文字を含む |
| 401 | `Authorization` がどのトークンにも一致しない、またはトークンが未設定 |
| 403 | ホストごとのトークンと、申告した `id` が対応していない |
| 413 | ペイロードが32KBを超えている |

ペイロードの形式は `src/types/host-stats.ts` の `HostStatsReport`。`version` で世代を管理しており、
エージェント側を非互換に変える場合は `HOST_STATS_PAYLOAD_VERSION`（`src/lib/host-stats/report.ts`）を上げる。
`id` は保存先のディレクトリ名になるため、英小文字・数字・ハイフン・アンダースコアのみ受け付ける。
ダッシュボードからの取得（GET）は通常どおりログインセッションで認証する。

### サーバーの異常通知の受け口（[issue #972](https://github.com/guchi-apps/status-hub/issues/972)）

サーバー上のスクリプトから `curl` で送った異常（通知元・タイトル・本文）を、「ホスト・監視の障害通知」がオンの
管理者の端末へプッシュ通知する（`POST /api/server-alerts`）。認証の値の置き場所と送り方は
[docs/server-alerts.md](./docs/server-alerts.md)。

## AI使用状況の表示

Claude / ChatGPT のトークン使用状況と課金プランをダッシュボードに表示する。

いずれの提供元も「サブスクリプション（Max / Plus 等）の残枠」を返す公開APIを用意していないため、
各CLIが内部的に使っている非公開のエンドポイントを、VPS側に保管したOAuthトークンで叩いている。
**公式に文書化されたAPIではないため、提供元の仕様変更で取得できなくなる可能性がある**点に注意する。

| 提供元 | 取得元 | 表示できるもの |
| --- | --- | --- |
| TypeSafe AI | TYPESAFE_USAGE_URL で指定した呼出元の集計API | 直近24時間・7日間の入力トークン数、呼出回数、入力単価ベースの概算金額 |
| Claude | `GET https://api.anthropic.com/api/oauth/usage` と `/api/oauth/profile`（Claude Code の `/usage` と同じ） | 5時間・週間の使用率とリセット時刻、追加利用クレジットの課金額、プラン名（`rate_limit_tier` から判定） |
| ChatGPT | `GET https://chatgpt.com/backend-api/wham/usage`（Codex CLI の `/status` と同じ） | 5時間・週間の使用率とリセット時刻、プラン名（APIが返す `plan_type`） |

プラン名はどちらもAPIから自動取得するため設定不要。`CLAUDE_PLAN_NAME` / `CHATGPT_PLAN_NAME` を設定した場合のみ、表示名の上書きとして使われる。

TypeSafeの公開APIはアカウントの残高・無料枠を返さず、POST /v1/systemone の応答にその呼び出しのトークン数だけを返す。そのため、TypeSafeを呼ぶアプリが集計したAPIを `TYPESAFE_USAGE_URL` に、同APIのBearerには issue-deck の共有トークン `OPS_API_TOKEN` を使う（環境変数では持たない。#610）。`TYPESAFE_USAGE_URL` が未設定、またはトークンを取得できなければカードは表示しない。表示する金額は入力単価 `$0.042 / 100万トークン` を使った概算で、請求額そのものではない。

**他のアプリのJevの利用**（[#977](https://github.com/guchi-apps/status-hub/issues/977)）: `TYPESAFE_USAGE_URL` の集計はissue-deckの分だけなので、`/api/ai-usage` は「アプリ別のAI利用」の取得結果から `jev`・`jev-` で始まるモデルの行（issue-deck以外）を足し、合計と内訳（「アプリ名・用途」）に含める。取得できないアプリがあるときは画面に名前を出す。クレジット残高の消費額はissue-deckの分だけ（アプリ側に累計の値が無い）。

推移のグラフ（[#979](https://github.com/guchi-apps/status-hub/issues/979)）は、使用量APIが日ごとの内訳（下の「アプリ別のAI利用」の任意項目 `daily` / `dailyRecordedSince`）を返すアプリの分を、**アプリごとに1系列**で積む。issue-deckは用途別のまま。内訳が届かないJev利用アプリは、グラフに含まれない旨を名前つきで出す。記録開始の時刻はアプリごとに扱い、1つでも記録がそろわない日・週は「一部の記録なし」とそのアプリ名を出す。issue-deckの推移が無いときは、他のアプリだけのグラフは作らない。

**Jevのクレジット枠**（[#426](https://github.com/guchi-apps/status-hub/issues/426)）: 購入したクレジットを消費する形をClaudeのクレジット枠と同じ見た目で出す。TypeSafeにも連携先の集計APIにも残高・購入額を返す項目は無いため、Claudeと同じく画面の「購入と残高を記録」から購入と補正残高を登録し（`.data/typesafe-credit-ledger.json`。`TYPESAFE_CREDIT_LEDGER_PATH` で変更可）、そこから消費を差し引いて残高を推定する。消費額は連携先の応答に**任意の `totalInputTokens`（集計開始からの累計入力トークン）** が含まれるときだけ積む（直近24時間・7日間のローリング値からは累計を作れないため）。含まれない間は「使用額は累計待ち」と表示し、残高は補正値＋その後の購入のままになる。

**月次APIクレジット（プラン付属）**（[#711](https://github.com/guchi-apps/status-hub/issues/711)）: Max・Ultra・Teamに付く月次APIクレジットの残りを、Claudeのカードに推定で出す。残高を返すAPIは無く（`/api/oauth/usage` に値は無い。2026-12-05に実測）、個人組織のConsoleは Admin API（コスト・使用量の集計）も使えないため、**Admin APIキーやID連携で取る方式を再挑戦しないこと**。クレジットを使うのはIssueDeckだけなので、画面の「設定」で登録した付与額と次の更新日（`.data/claude-api-credit.json`。`CLAUDE_API_CREDIT_PATH` で変更可）から、IssueDeckが数えた使用額を差し引く。毎月同じ日の日本時間0時に次のサイクルへ進み、Consoleの残高を入れて補正した場合はそのサイクルの間だけそれが起点になる。クレジットを他のアプリでも使い始めたら、その分は引かれず残りが多めに出る。

IssueDeckには `GET $ISSUE_DECK_URL/api/api-credit/usage?since=<ISO 8601>`（Bearer `OPS_API_TOKEN`）を求める（guchi-apps/issue-deck#5953）。応答は `{ "since", "spentUsd", "calls", "unpricedCalls", "asOf", "recordedSince" }` で、`recordedSince`（記録がそろっている最も古い時刻。記録が無ければ `null`）が起点より新しいときは画面に注記を出す。取得は5分に1回。`ISSUE_DECK_URL` が未設定なら行ごと出さない。

**DeepSeekの残高と使用額**（[#833](https://github.com/guchi-apps/status-hub/issues/833)）: AIタブに「DeepSeek」のカードを出し、残高（通貨ごと）と今月（日本時間の月初から）の使用額を表示する。DeepSeekのAPIキーはIssueDeckが持つため、`GET $ISSUE_DECK_URL/api/deepseek/usage?since=<ISO 8601>`（Bearer `OPS_API_TOKEN`。guchi-apps/issue-deck#6283）を読むだけ。取得できた値は5分、失敗は60秒使い回し、画面の利用枠を返す `/api/ai-usage` だけに載せる。使用額はIssueDeckを通った呼び出しをオフピーク単価で換算した概算。キー未登録・残高の取得失敗・IssueDeckから取得できない場合はその状態を表示し、`ISSUE_DECK_URL` が未設定ならカードごと出さない。

**使用量の推移**（[#843](https://github.com/guchi-apps/status-hub/issues/843)）: DeepSeekのカードは残高だけ、TypeSafeのカードはクレジット枠だけを常に出し、ほかは「使用量の推移」に畳む。中の積み上げグラフは日次（直近14日）と週次（直近8週・月曜始まり・日本時間）を切り替える。DeepSeekはモデル別の概算金額、TypeSafeは用途別の入力トークンを積む。元の値は2本の使用量APIの任意項目（guchi-apps/issue-deck#6382）で、項目が無い間は「IssueDeckの対応後に表示します」と出す。

- `daily`: `[{ "date": "YYYY-MM-DD", "series": [{ "key", "label", "calls", "inputTokens", "costUsd" }] }]`。日付は日本時間。`since` に関係なく直近62日を返す。`costUsd` はDeepSeekだけで、単価が分からなければ `null`
- `dailyRecordedSince`: 内訳の記録がそろっている最も古い時刻（ISO 8601）か `null`。これより前は0ではなく「記録なし」にし、開始日を含む日・週には「途中から」と添える
- 形が違うときは内訳だけを捨て、残高と合計は表示する

### アプリ別のAI利用

「どのアプリが、どのモデルで、どれくらいAIを使っているか」を、上の提供元別の利用枠とは別の軸で出す
（[issue #325](https://github.com/guchi-apps/status-hub/issues/325)）。「AI」タブの、AI Usageの下の区画で、
集計は**直近7日間に固定**し、24時間の値は「うち24時間」として添える（[#844](https://github.com/guchi-apps/status-hub/issues/844)。
以前は24時間・7日間を切り替える形で、何を見ているかが分かりにくかった）。各アプリの行の下にモデルごとの割合・回数・金額を
常に出し、アプリの行を開くと機能ごと×モデルごとの内訳が出る。割合と棒は、選んだ指標（金額・回数・トークン）での内訳。

**各アプリが使用量APIを持ち、ダッシュボードのサーバーがそれを読みにいく**（TypeSafe・AIDEと同じ向き）。
アプリ側から送りつける形にはしていないため、ダッシュボードは使用量を保存せず、見えるのは各アプリが
いま持っている直近24時間・7日間の集計だけになる。各アプリへは
`Authorization: Bearer <OPS_API_TOKEN>` を付けてGETする（連携先は同じ値で検証する）。

**連携先の正は `src/lib/ai-app-usage/sources.json`**（[#701](https://github.com/guchi-apps/status-hub/issues/701)）。画面からは入力せず、
追加・変更・削除はIssueを起案してこのファイルをPRで直し、本番デプロイで反映する。画面の「連携先」は一覧の閲覧と、
記入欄入りの新規Issue作成画面を開く「追加を依頼」「変更を依頼」だけを持つ。**このリポジトリは公開なので、ファイルにもIssueにも秘密の値を書かない。**
`url` は `gucchii.com` 配下（と環境変数 `AI_APP_USAGE_ALLOWED_HOSTS` で足したホスト。カンマ区切りで、`example.com` は完全一致・`*.example.com` はサブドメイン）の https か、同じホスト内のループバックの http だけを受け付ける。トークンを平文で・無関係なホストへ送らないため（#465）。読み込み時に検証し、コミットした一覧は `npm test` でも確かめる。

接続先をリポジトリに書けないアプリ（quiz-live）は、`url` の代わりに `urlEnv`（`AI_APP_USAGE_URL_` で始まる環境変数名）を指定する
（[#852](https://github.com/guchi-apps/status-hub/issues/852)）。値は https のURLそのもので、許可ホストへの追加は要らない。本番の値は
`.github/secrets-manifest.tsv` の参照先から同期し、`deploy.yml` が配る。未設定の連携先は、使用量の行にも画面の「連携先」の一覧にも出ない。
設定されている場合、「連携先」にはURLの代わりに変数名を出す。

連携先の応答の形（`src/lib/ai-app-usage/parse.ts` が検証する）:

```json
{ "features": [
  { "label": "チャット", "model": "claude-opus-5",
    "last24h": { "calls": 96, "inputTokens": 1420000, "outputTokens": 61000,
                 "cacheReadTokens": 0, "cacheWriteTokens": 0 },
    "last7d": { "calls": 612, "inputTokens": 9100000, "outputTokens": 402000 } } ] }
```

- 機能×モデルごとに1行。同じ機能でモデルを切り替えていれば2行に分ける
- `inputTokens` `outputTokens` `cacheReadTokens` `cacheWriteTokens` は省略できる。省略した入力・出力トークンは「数えていない」（画面では「—」）。**省略したキャッシュは「不明」として扱い、金額は0として計算し、画面に「キャッシュ未集計の可能性」と注記する**。**入力を省略した行は金額も「—」**（トークンを持たないCodex CLI経由のアプリ向け。research-deskはこの形で `calls` だけを返す想定。`calls` は必須）
- `inputTokens` は**キャッシュに載らなかった分**。画面の入力トークンはキャッシュの書き込み・読み出しを足した合計で出す
- `features` が空なのは「取得できたが呼び出しが無かった」で、エラーではない
- **Jevを呼ぶアプリは、日ごとの内訳を任意で足す**（[#979](https://github.com/guchi-apps/status-hub/issues/979)。「使用量の推移」のグラフに使う）。形は上の「使用量の推移」の `daily` / `dailyRecordedSince` と同じで、`costUsd` は省略できる。**数えるのはJev（`jev`・`jev-` で始まるモデル）の呼び出しだけ**で、`series` は機能ごと。`dailyRecordedSince` はJevの記録がそろっている最も古い時刻（記録が無ければ `null`）。形が違えば内訳だけを捨て、`features` は使う
- **1行でも形が違えば応答全体を採用せず**、そのアプリは「取得不可」（`応答の形式が想定と異なります`）になる。
  一部の行だけを捨てると、合計が黙って少なく出るため

金額はダッシュボード側の単価表（`src/lib/ai-app-usage/models.ts`）で換算した概算で、請求額そのものではない。
**単価表に無いモデルは名前だけを出して金額は「不明」にする**（近いモデルの単価で推測しない）。
モデルを増やしたら、単価表にも足す。日付付きのID（`claude-haiku-4-5-20251001`）は一覧のIDへ寄せて数える。
**使わなくなったモデルの行は消さない**（期間の途中でモデルを切り替えたアプリは、行ごとに自分のモデルの単価で換算するため。#418）。
GPT-5.6系（aide-botがCodex CLI経由で使う）はChatGPTの定額枠で請求が発生しないが、公開API単価での「換算の目安」として金額を出す。
その単価は第三者サイトの値で、キャッシュの単価は仮定（`models.ts` のコメント参照）。公式の値が分かったら直す。

- 取得できなかったアプリは「取得不可」と理由（`HTTP 500`・`接続できません`など。URLやトークンは含めない）を出し、
  合計には含めない。0件と区別するため
- 連携先が0件でも「連携先」ボタンは出し、そこから追加を依頼できる。一覧が検証を通らないときは、使用量を出さずサーバーのログに理由が出る
- **issue-deckは連携先に入っている**（#844。`/api/ai-usage` が Claude・OpenAI・DeepSeek・Jev をモデル別に返す）。
  連携先に `issue-deck` が無い間だけ、既存のTypeSafe連携（`TYPESAFE_USAGE_URL`）の取得結果を
  issue-deckの行（モデル `Jev`）として補う仕組みが残っている（Jevの分が二重に数えられないよう、連携先にあれば補わない）
- **car-careは連携先に入っている**（[#858](https://github.com/guchi-apps/status-hub/issues/858)。`/api/ai-usage` が
  給油レシートの読み取りで使ったClaude APIの使用量を返す）
- **kakitoriはAIDE経由で読む**（[#901](https://github.com/guchi-apps/status-hub/issues/901)。kakitoriはサーバーを持たないため、
  端末が送った日ごとの累計をAIDEが預かり、`/api/ai-usage/kakitori` で返す。`last24h` は日本時間の当日分の近似）
- キャッシュは5分（失敗したアプリがあるときは30秒）。ヘッダーの更新ボタンからの取得（`?force=1`）は30秒の間隔を守る

Antigravity の利用枠は、ログイン済みの公式 CLI の `agy usage --json` を通常ユーザーで5分ごとに実行し、モデル群ごとの残量とリセット時刻を表示する（一度も使っていない枠は提供元がリセット時刻を返さないため、残量だけを表示する）。認証情報は送らず、取得結果だけを既存のホスト報告に載せる。取得失敗や15分を超えた観測は取得不可になる。対象ホストで以下の設定が必要（CLI 1.6.7 で確認）。CLI が異なる場所にある場合はユーザーの systemd 環境に `ANTIGRAVITY_CLI` を設定する。

```bash
mkdir -p ~/.local/share/status-hub ~/.config/systemd/user
cp scripts/host-stats/antigravity-usage.py ~/.local/share/status-hub/
cp scripts/host-stats/ops-dashboard-antigravity.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now ops-dashboard-antigravity.timer
```

ホスト送信側の `HOST_STATS_ANTIGRAVITY_STATUS_FILE` に、そのユーザーの `~/.local/state/status-hub/antigravity.json` の絶対パスを設定し、更新した `agent.sh` を配置する。ログアウト中も取得するにはユーザーの systemd が動作し続ける必要がある。`XDG_STATE_HOME` を指定している場合は、その配下の `status-hub/antigravity.json` を指定する。カードは他の提供元と同じ形で、Geminiの枠だけを5時間・週間の順に出し、経過の線と枠の使い切りの実績も載せる（通知・ウィジェットの対象外）。プラン名はCLIが返さないため `src/lib/ai-usage/antigravity.ts` の `PLAN` に手で持つ。`5h`・`weekly` 以外の枠名は長さを推測しない。

### 画面から再ログインする

失効が近い・切れたときは、**「AI」タブのカードの「再ログイン」**で差し替える（管理者のみ。#700）。
1Passwordの更新もデプロイも要らない。

- **Claude**: 「許可ページを開く」→「Authorize」→ 表示されたコードを画面に貼る
- **ChatGPT**: 画面のコードをOpenAIのページ（`https://auth.openai.com/codex/device`）に入力する。完了は自動で検知する。
  デバイスコードでのログインが拒否される場合は、ChatGPTのセキュリティ設定で許可する

受け取ったトークンは `.data/ai-usage-tokens.json` にだけ保存し、1Passwordの値は古いままになる。
環境変数の値が変わらない間は画面で保存した値を使い、環境変数を書き換えてデプロイするとそちらが優先される。
`.data/` を失ったら画面から再ログインする。ログインの手順はCLIの非公開仕様を使うため、
画面からできなくなったときは下の手順で差し替える。

### 認証情報の取得方法

初回の設定と、画面から再ログインできないときの手順。

OAuthのリフレッシュトークンは使うたびにローテーションするため、**日常的に使っているCLIのログイン情報を
そのまま流用してはいけない**。ダッシュボードが更新するたびにCLI側の値が古くなり、ログアウトさせられる。
どちらもダッシュボード専用のログインを別途作り、そのトークンだけを渡す。

同じ理由で、**ローカル開発（`.env.local`）と本番（1Password）で同じトークンを共有してもいけない**。
先にローカルで動かすとその時点でトークンがローテーションし、1Passwordに登録した値は失効する。
ローカルで確認したい場合は、本番用とは別にもう一度ログインして別のトークンを使うこと。

- **Claude**: 設定ディレクトリを分けてログインすると、普段のログインに影響しない独立したトークンが得られる。

  ```bash
  CLAUDE_CONFIG_DIR=~/.claude-ops-dashboard claude auth login
  python3 -c "import json,os;print(json.load(open(os.path.expanduser('~/.claude-ops-dashboard/.credentials.json')))['claudeAiOauth']['refreshToken'])"
  ```

  出力を `ANTHROPIC_OAUTH_REFRESH_TOKEN` に設定する。以降このディレクトリで `claude` を**実行しない**こと
  （トークンがローテーションし、ダッシュボード側の値が古くなるため）。

  なお `claude setup-token` で発行した長期トークン（`sk-ant-oat01-...`）は**使えない**。発行時に `user:inference`
  スコープしか要求されず、このエンドポイントが必要とする `user:profile` が付かないため 403 になる
  （[claude-code#22450](https://github.com/anthropics/claude-code/issues/22450)）。

- **ChatGPT**: 同様に `CODEX_HOME` で設定ディレクトリを分けてログインする（`CODEX_HOME` は
  **存在するディレクトリを指していないとエラーになる**ため、先に作成しておくこと）。

  ```bash
  mkdir -p ~/.codex-ops-dashboard
  CODEX_HOME=~/.codex-ops-dashboard codex login --device-auth
  python3 -c "import json,os;t=json.load(open(os.path.expanduser('~/.codex-ops-dashboard/auth.json')))['tokens'];print(t['refresh_token']);print(t['account_id'])"
  ```

  1行目を `OPENAI_CHATGPT_REFRESH_TOKEN`、2行目を `OPENAI_CHATGPT_ACCOUNT_ID` に設定する。
  Claude と同様、以降このディレクトリで `codex` を実行しないこと。

  ただし **snap 版の codex は `CODEX_HOME` を無視し**、常に `~/snap/codex/<リビジョン>/auth.json` を使う
  （`snap run` が環境変数を落とすため）。この開発マシンでは普段使いの Codex が `~/.codex` を使っているので、
  snap 版でログインしたものをそのままダッシュボード専用の認証情報として使っている。

リフレッシュトークンは使うたびにローテーションするため、更新後の値を `.data/ai-usage-tokens.json`
（`AI_USAGE_STATE_PATH` で変更可）に保存して引き継ぐ。このディレクトリはデプロイ時の削除対象外のため、
デプロイをまたいでも失効しない。環境変数側のトークンを差し替えた場合は、保存済みの値を破棄して再取得する。

**アクセストークンは有効期限が残っていても失効することがある**（別端末での再ログイン・ログアウトなど）。
期限だけを見て保存済みのトークンを使い回すと、失効した時点から 401 が返り続け、更新のきっかけが
二度と来なくなる（#189）。ChatGPT側は 401 を受けたら保存済みのトークンを捨てて更新し、1回だけ
取得をやり直す（Codex CLI の unauthorized recovery と同じ手順）。**やり直しても 401 なら
リフレッシュトークン自体が死んでいる**ので、画面には再ログインを促す表示を出す。Claude側は `expires_in` が短く
毎回更新が走るため、この経路は設けていない。

**リフレッシュトークン自体が死ぬこともある**（別のログインでローテーションが進んだ、提供元側で
取り消された、など）。その場合トークンエンドポイントは `invalid_grant` を返し、何度やり直しても
復旧しない。画面には上流のJSONではなく「リフレッシュトークンが失効しています」と出すので、
[画面から再ログインする](#画面から再ログインする)（#213・#700）。

**Claudeのリフレッシュトークンには、ローテーションしても延びない絶対期限（約4週間）がある**（#641）。
ダッシュボード専用ログインの `~/.claude-ops-dashboard/.credentials.json` にも `refreshTokenExpiresAt` として
残っており、9月・10月・11月とほぼ1か月ごとに失効していた。こちらでは延ばせないため、**月に1回程度の再ログインは
避けられない前提**で運用する。トークン更新の応答に期限（`refresh_token_expires_in`）が含まれていれば
`.data/ai-usage-tokens.json` に失効予定として保存し、

- 残り7日を切るとClaudeのカードに「あとN日で失効します」と注記を出す
- 残り7日・1日・期限切れの各段階で1回ずつ、管理者の端末（「ホスト・監視の障害通知」がオン）へプッシュ通知する（`src/instrumentation.ts` の
  1時間おきの判定。送った段階は `.data/ai-token-expiry-push-alerts.json`。`AI_TOKEN_EXPIRY_ALERTS_PATH` で変更可）

応答に期限が無い間は、注記も通知も出ない（従来どおり失効してから気付く）。

保存済みのトークンでの更新が失敗したとき、環境変数の値でもう一度試すのは**`invalid_grant` が
返ったときだけ**にしている。通信エラーや 5xx では保存済みの値がまだ生きている公算が大きく、
そこで使用済みの古いトークンを送ると、提供元のトークン再利用検知
（[RFC 9700 §4.14.2](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14.2)）で
有効なトークンまで巻き添えに失効させられかねないため。

各提供元のエンドポイントはレート制限が厳しい（Anthropic側は180秒以上の間隔が推奨）ため、
取得結果はサーバー側で既定5分間キャッシュする（`AI_USAGE_CACHE_SECONDS` で変更可）。
キャッシュは提供元ごとに分かれていて、片方がエラーでももう片方の取得間隔は変わらない（#273）。
429・通信エラーなどの一時的な失敗は短く持って取り直すが、Claudeは失敗時・設定値によらず
180秒より短くは取り直さない。リフレッシュトークンの失効と未設定は、再ログイン・設定まで
変わらないため通常と同じ長さで持つ。

## iPhoneウィジェット向けのClaude利用枠API

iPhoneのロック画面ウィジェット（Scriptable）からClaudeの利用枠の残量を参照するための中継API。
ダッシュボードには表示せず、このエンドポイントだけを提供する。

```
GET /api/claude-usage
Authorization: Bearer <WIDGET_TOKEN>
```

上流（`https://api.anthropic.com/api/oauth/usage`）のJSONに `collected_at`（取得時刻）と
`stale`（古いキャッシュを返しているか）を足して返す。キー構成は提供元の都合で変わりうるため、
サーバー側では解釈し直さずそのまま素通しし、ウィジェット側が知っているキーだけを読む。

```json
{
  "five_hour": { "utilization": 0.42, "resets_at": "2026-08-12T17:00:00Z" },
  "seven_day": { "utilization": 0.61, "resets_at": "2026-08-14T03:00:00Z" },
  "collected_at": "2026-08-12T14:05:00Z",
  "stale": false
}
```

| コード | 条件 |
| --- | --- |
| 200 | 取得成功、またはキャッシュあり（失敗時は `stale: true` と `error` が付く） |
| 401 | `Authorization` が一致しない、または `WIDGET_TOKEN` 未設定 |
| 503 | 上流の取得に失敗し、キャッシュも無い |

- **認証**: Scriptableはログイン画面を通れないため、Supabase Authではなく `WIDGET_TOKEN` との完全一致で認証する。
  このパスは `src/proxy.ts` の認証対象から除外している。`WIDGET_TOKEN` が未設定なら常に401を返す
- **認証情報**: AI使用状況の表示と同じ `ANTHROPIC_OAUTH_REFRESH_TOKEN` を使う。
  issueの当初案は同一VPS上の `~/.claude/.credentials.json` を直接読む方式だったが、
  このファイルは 600 でpm2の実行ユーザーを揃える必要があるうえ、アクセストークンの更新を
  そのマシンのClaude Codeの実行に依存してしまうため、既存の仕組み（リフレッシュトークン + トークンストア）に寄せている
- **キャッシュ**: ダッシュボードのAI使用状況と同じClaudeのキャッシュを読む（#273。別々に持つと、
  取得が重なったときに同じエンドポイントへの間隔が180秒を割るため）。上流の取得に失敗しても、
  前に取れた値があれば `stale: true` を付けて200で返し、ウィジェットが空になることを避ける
- **タイムアウト**: ウィジェット側のタイムアウトが8秒のため、7秒で待つのをやめて前の値を返す
  （取得そのものは続け、終われば次の要求からキャッシュが使われる）

`anthropic-beta` ヘッダーのバージョン文字列が変わると**無言で401になる**。値は
`src/lib/ai-usage/claude.ts` の `OAUTH_BETA_VERSION` にまとめてあるので、そこを書き換えれば復旧できる。

## サーバー間参照向けの読み取りAPI

ダッシュボードの読み取りAPIを、ログインセッションを持たないサーバープロセスからも参照できるようにしている（[issue #85](https://github.com/guchi-apps/status-hub/issues/85)）。

**呼び出し元は同じVPS上で動くAIDEのMCPサーバー**（[guchi-apps/aide#31](https://github.com/guchi-apps/aide/issues/31)）。ClaudeアプリはVPS上のAPIへ直接届かないため、AIDEがここを `http://127.0.0.1:3110` から叩いて「いま異常があるか」の粒度に畳み、1本のMCPツールとして返す。指標の収集はこのダッシュボードが既に行っているので、AIDE側では作り直さない。

**外部公開は増えていない。** Apacheが公開しているのは従来どおりで、この口はVPS内のlocalhost経由でのみ使う。

```
GET /api/host-stats          ホスト（VPS・DeskMini）のステータス
GET /api/monitors            UptimeRobot
GET /api/uptime-kuma         Uptime Kuma
GET /api/ai-usage            AI利用枠（Claude / ChatGPT）
GET /api/ai-app-usage        アプリ別のAI利用（使用モデル・呼出回数・トークン・概算金額）
GET /api/model-prices        モデル単価表（登録済みの単価と、未追加の新しいモデル）
GET /api/github-usage        GitHubの制限
GET /api/onepassword-usage   1Passwordのレート制限
GET /api/cloudflare-usage    Cloudflareの無料枠の使用量
GET /api/google-usage        Google APIの使用量

Authorization: Bearer <OPS_API_TOKEN>
```

- **認証**: `src/lib/session.ts` の `requireSessionOrApiToken()` で、ログインセッションか
  `OPS_API_TOKEN` のどちらかを求める。画面からの利用はこれまでどおりセッションで通り、挙動は変わらない。
  `OPS_API_TOKEN` が未設定ならトークン経路は無効になり、セッション必須だった従来の状態に戻る

### Pi向けのAI利用枠API（`GET /api/pi-ai-quota`）

ラズパイの room-panel（LCD表示。guchi-apps/pi0w#42）が、Claude・Codexの残り割合を定期取得するための読み取りAPI（#618）。

```
GET /api/pi-ai-quota
Authorization: Bearer <PI_PANEL_TOKEN>
```

```json
{
  "quotas": [
    {"id": "claude_5h", "label": "Claude 5h", "remaining_percent": 75, "resets_at": "2026-10-25T10:30:00.000Z"},
    {"id": "claude_7d", "label": "Claude 7d", "remaining_percent": 57, "resets_at": "2026-10-26T01:00:00.000Z"},
    {"id": "codex_7d",  "label": "Codex 7d",  "remaining_percent": 97, "resets_at": "2026-11-01T06:11:30.000Z"}
  ],
  "providers": [ … ],
  "fetched_at": "2026-10-25T07:41:47.000Z",
  "stale": false
}
```

- `providers` は固定取得済みの旧 room-panel（`/api/ai-usage` の形を読む）向けの互換フィールド（#621）。
  `{id, status, windows: [{label, windowSeconds, usedPercent, resetsAt}]}` で、値のある枠だけを載せる。
  取得失敗で保持値を使った提供元は、旧クライアントが `stale` を読まないため `status: "unavailable"`・`windows: []` にする（LCDは取得不可表示になる）。
  新しいクライアントは `quotas` を読む

- **認証は `PI_PANEL_TOKEN` だけ。** ログインセッションも `OPS_API_TOKEN` も通さない。未設定なら常に401。
  実値は1Passwordの `op://apps/ops-dashboard/pi-panel-token` で管理し、`.env` には項目名だけを書く
- 内容は `/api/ai-usage` と同じ提供元ごとのキャッシュから作るので、提供元への問い合わせは増えない。
  金額・クレジット・履歴・プラン名は返さない
- 取得できなかった枠は外さず `remaining_percent: null`（`resets_at` も null）。提供元の取得に失敗した回は、
  その提供元の最後の成功値で埋めて `stale: true` にする（保持はプロセス内だけで、再起動すると消える）
- `fetched_at` は提供元の取得時刻のうち最も古いもの。Claudeの7dは全体の週間枠（Opus・Sonnet別は含めない）

### アプリ別AI利用の連携先API

`GET /api/ai-app-usage/sources` は、画面の「連携先」へ現在の一覧を返す読み取り専用API。**ログインセッションだけを受け付ける。**
一覧の追加・変更は `src/lib/ai-app-usage/sources.json` をPRで直す（「アプリ別のAI利用」）。

### トークンで認証するAPI

- **トークンの照合**: 両方をSHA-256で固定長へ畳んでから `timingSafeEqual` で比較する。
  `timingSafeEqual` は長さが違うと例外を投げるため、素で渡すと期待値の長さを推測されうる
- **トークンを分けている理由**: 用途（読み取り全般 / ウィジェット中継 / メトリクス受信）が違うため、
  `WIDGET_TOKEN`・`HOST_STATS_TOKEN` とは別トークンにしている。1本を使い回すと、
  片方を失効させたときにもう片方が巻き添えで止まる
- **書き込みAPIは対象外**。`POST /api/host-stats` はホストごとのトークン、
  `POST /api/uptime-kuma/monitors` は `UPTIMEKUMA_ADMIN_TOKEN` で認証する。
  読み取り用として配ったトークンで本番の設定を書き換えられないよう、書き込みには相乗りさせない
- **監視系（`/api/uptime-kuma`・`/api/monitors`）は `{ monitors, error }` を返す**。
  取得に失敗した系統は `monitors: []` に加えて `error` に理由（文字列）が入る。成功時・未設定時は
  `error: null`。`monitors` だけを読む呼び出し元はそのまま動くが、`monitors` が空でも
  「監視が無い」とは限らないため、`error` も見ること（[issue #276](https://github.com/guchi-apps/status-hub/issues/276)）
- **レスポンスの形は画面向けと同一**。AIDE側は既存の型（`src/types/host-stats.ts` ほか）を契約として
  実装しているため、**形を変える場合は aide#31 側の追随が要る**

| コード | 条件 |
| --- | --- |
| 200 | 取得成功（本文は画面が使っているものと同じ） |
| 401 | ログインセッションが無く、`Authorization` も一致しない（`OPS_API_TOKEN` 未設定を含む） |

上記のパスは `src/lib/public-paths.ts` の `PUBLIC_PATH_PREFIXES`（`src/proxy.ts` が参照）で認証対象から除外している。**除外したパスの保護はルート側だけが担う**ため、これらのディレクトリへルート（特にGET以外のメソッド）を足すときは必ずルート側で認証すること。付け忘れるとそのまま無認証で公開される。

### 設定

`OPS_API_TOKEN` は環境変数では持たず、issue-deck の共有トークンAPIから実行時に取得する（`ISSUE_DECK_URL`・`SHARED_TOKEN_API_SECRET` が要る。#448・#610）。取得できなければトークン経路は無効になり、セッション必須の状態に戻る。

### 本番で401になったときの確認

`OPS_API_TOKEN` は `.env` に無いため、VPS上の `.env` から取り出して試すことはできない。issue-deck の設定画面で
`OPS_API_TOKEN` の利用元に `ops-dashboard` が出ているか（＝取得できているか）と、呼び出し元
（AIDEのMCPサーバー）が同じ共有トークンを使っているかを確かめる。ローテーション直後は最大10分、
キャッシュした古い値が残る。

## GitHubの制限の表示

`guchi-apps` organization のGitHub Actions無料枠の消費量と、REST APIのレート制限をダッシュボードに表示する。

| 表示 | 取得元 |
| --- | --- |
| Actions無料枠の消費量・今月の総実行時間・リポジトリ別の内訳・課金額 | `GET /organizations/{org}/settings/billing/usage` |
| APIレート制限（5,000 req/時）の残量とリセット時刻 | `GET /rate_limit` |
| 無料枠を消費するリポジトリの判定 | `GET /orgs/{org}/repos?type=private` |
| 無料枠の上限（プラン） | `GET /orgs/{org}` の `plan.name` |

**publicリポジトリのActionsは無制限に無料**のため、無料枠（Freeプランは2,000分/月、
Teamプランは3,000分/月）を消費するのはprivateリポジトリの分だけである。課金レポートはpublicリポジトリの実行時間も含めて返すので、
合計をそのまま無料枠と比べると実際よりはるかに消費しているように見えてしまう。
このため無料枠のゲージはprivateリポジトリ分のみで計算し、総実行時間は別項目として表示している
（無料枠の消費は実行環境ごとの倍率も加味する。Windowsは2倍、macOSは10倍）。
そのため無料枠を使ったリポジトリの一覧の分数は倍率を掛けた消費量で、公開リポジトリの一覧と「今月の実行時間」は
実時間になる。

Actionsのストレージ消費は課金レポートがGB時間で返す一方、無料枠は容量（500MB）で決まっているため
割合を出せない。実績値のみを表示している。

### 実装上の注意

- **課金レポートは `year` / `month` を必ず指定する**。省略すると全リポジトリの合計が単一のリポジトリ名に
  束ねられた状態で返るため、リポジトリ別の内訳が出せない
- 旧エンドポイント `GET /orgs/{org}/settings/billing/actions`（`included_minutes` などを返していた）は
  410で廃止済み。現在は無料枠の残量を直接返すAPIが存在しないため、上記の方法で自前に算出している
- **無料枠の上限（ゲージの分母）は `GET /orgs/{org}` の `plan.name` から引く**。上限を返すAPIも無いため、
  プラン名 → 分数の対応表（Free 2,000 / Team 3,000 / Enterprise 50,000）を実装側に持っている。
  `plan` は組織のオーナー権限を持つトークンでしか返らず、取得できない場合は2,000分へ落ちる
  （その旨をサーバーログへ警告として出す）
- `GET /repos/{owner}/{repo}/actions/runs/{run_id}/timing` は、public・privateいずれのリポジトリでも
  `billable` が常に0を返す状態で、実行時間の取得には使えない

### 認証情報の取得方法

課金レポートのエンドポイントはfine-grained PATに非対応のため、**classic PAT**を使う。
必要なスコープは `read:org` と、privateリポジトリの一覧取得に使う `repo`。
発行した値を `GH_USAGE_TOKEN`、対象の組織名を `GH_USAGE_ORG` に設定する。
どちらか未設定の場合はGitHubセクションを表示しない。

取得結果はサーバー側で既定5分間キャッシュする（`GH_USAGE_CACHE_SECONDS` で変更可）。
無料枠の上限は組織のプランから自動で決まる（`guchi-apps` はTeamプランのため3,000分）。
`GH_ACTIONS_MINUTES_LIMIT` を設定した場合はそちらが優先されるので、**プランどおりの分母でよければ
設定しない**（古い値を設定したままだとプラン変更に追従しなくなる）。

### Notionを表示対象に含めていない理由

Notionは使用量・プラン枠を返すAPIを公開しておらず、レート制限（平均3 req/秒）も残量ヘッダを返さず
429と `Retry-After` のみで通知される仕様のため、「残り何%」に相当する値が取得できない。
1クエリ10,000件のページング上限やペイロード上限（1,000ブロック / 500KB）も時間でリセットされる枠ではなく、
ダッシュボードの残量表示には載らないため対象外としている。

## 1Passwordのレート制限の表示

全アプリのデプロイ・CIが同じサービスアカウントで1Passwordからシークレットを読んでいるため、
枠を使い切ると**どのアプリのデプロイも通らなくなる**。逼迫に事前に気づけるよう、残量をダッシュボードに表示する。

| 表示 | 枠の単位 |
| --- | --- |
| 読み取り・書き込みの残量（1時間あたり） | サービスアカウントのトークン単位 |
| 読み書きの残量（24時間あたり） | 1Passwordアカウント全体（全サービスアカウントの合計） |

上限はプランで決まり、個人・ファミリーでは 1時間あたり読み取り1,000回・書き込み100回、
アカウント全体で24時間あたり1,000回（[Rate limits](https://www.1password.dev/service-accounts/rate-limits/)）。

### 取得方法

**HTTPで取得する手段が無い**ため、ここだけは1Password CLI（`op service-account ratelimit --format=json`）を
サーバー上で実行して取得している。CLIが内部で叩くエンドポイントはSRPでセッションを張る前提で、
サービスアカウントトークンだけを持って直接呼ぶことはできない。

そのため**VPSに `op` が入っていないと表示されない**（入っていない場合はエラーとして扱い、他のセクションには影響しない）。

```bash
# VPS上で1回だけ実行する（管理者アカウントで作業する）
curl -fsSL -o /tmp/1password-cli.deb https://downloads.1password.com/linux/debian/amd64/stable/1password-cli-amd64-latest.deb
sudo dpkg -i /tmp/1password-cli.deb && rm /tmp/1password-cli.deb
op --version
```

出力の `reset` は**リセット時刻ではなくリセットまでの残り秒数**で、まだ1回も使っていない枠では 0 が入る
（その場合はリセット時刻が定まらないため、画面には「まだ使っていません」と出す）。

手で確認するときは `OP_SERVICE_ACCOUNT_TOKEN` を渡して叩く。渡さないと、`op` はトークン無しのアカウント認証に
フォールバックしてサービスアカウント名の指定を求めてくる（`.env` にトークンが入る前は必ずこうなる）。
`couldn't start daemon` の行が出ることがあるが、これはキャッシュ用デーモンの起動に失敗しただけの警告で、
取得そのものは成功する（他人が所有する `XDG_RUNTIME_DIR` を引き継いだまま実行した場合に出る）。

**この照会自体は枠を消費しない**（連続して2回叩いても `token` / `read` の `used` が 0 のままであることを確認済み）。
消費するなら5分ごとの取得だけで1日288回、24時間枠1,000回の3割近くを残量表示のために使うことになるため、ここは確認しておく必要がある。

`op` をPATHの通っていない場所に置いた場合は `OP_CLI_PATH` に実行パスを設定する。
取得結果はサーバー側で既定5分間キャッシュする（`OP_USAGE_CACHE_SECONDS` で変更可）。

### 認証情報

`OP_SERVICE_ACCOUNT_TOKEN` にサービスアカウントトークンを設定する（未設定なら1Passwordセクションを表示しない）。
デプロイで使っているものと同じトークンをそのまま渡している。1時間枠の消費はトークン単位で数えられるため、
別のトークンを渡すと「実際にデプロイが消費している量」が見えなくなるからである。

**トレードオフ**: このトークンは `apps` ボールト全体を読めるため、アプリのランタイムに渡す権限としては広い。
1時間枠の表示を諦めてよければ、ボールトへのアクセスを持たない専用のサービスアカウントを作って
そのトークンを渡すこともできる（アカウント全体の24時間枠は、どのトークンからでも同じ値が読める）。

## Cloudflareの無料枠の表示

「アプリ」タブと「概要」タブに、Workers無料プランの使用量を出す（[issue #812](https://github.com/guchi-apps/status-hub/issues/812)）。
無料枠はアカウント全体で数えるため、全Workerの合計を表示する。超過した種類の操作は、次のリセットまでエラーになる。

| 項目 | 無料枠 |
|---|---|
| Workers リクエスト | 100,000件/日 |
| Durable Objects リクエスト | 100,000件/日 |
| Durable Objects 実行時間 | 13,000 GB-s/日 |
| Durable Objects 読み取り行 / 書き込み行 | 5,000,000行/日 / 100,000行/日 |
| Durable Objects 保存容量 | 5 GB（累計） |

- 1日の区切りは **UTC 0時（日本時間 9:00）**
- 値は [GraphQL Analytics API](https://developers.cloudflare.com/analytics/graphql-api/) の概算。Durable Objectsのリクエストは
  WebSocket受信の課金換算（20件＝1件）を掛ける前の実数なので、多め（安全側）に出る
- 上限はAPIで取れないため `src/lib/cloudflare-usage-format.ts` に値を持つ
- R2・KV・D1は使っているアプリが無いため表示していない

### 認証情報

Cloudflareの「My Profile → API Tokens → Create Custom Token」で **Account → Account Analytics → Read** だけを持つ
トークンを発行し、`CLOUDFLARE_ANALYTICS_TOKEN` に設定する（本番の正は1Passwordの `apps/Cloudflare` の
`analytics-token`）。`CLOUDFLARE_ACCOUNT_ID` はアカウントID。どちらかが未設定なら欄ごと出ない。

## Google APIの使用量の表示

「アプリ」タブと「概要」タブに、個人アプリが呼んだGoogle APIの当月の回数と無料枠の残りを出す
（[issue #869](https://github.com/guchi-apps/status-hub/issues/869)）。

- 値は Cloud Monitoring の `serviceruntime.googleapis.com/api/request_count`。数分遅れで反映される
- 回数には失敗した呼び出しも含む。請求の回数そのものではない
- Google Cloud の画面で設定を変えるだけで呼ばれる管理用のAPI（割り当て・予算・鍵の管理など）は数えない（`src/lib/google-usage.ts` の `EXCLUDED_SERVICES`）
- 月と日の区切りは**太平洋時間**（Googleの無料枠の切り替わりに合わせる）
- 無料枠は請求先アカウント全体で数えるため、全プロジェクトの合計で残りを出す

| API | 無料枠 |
|---|---|
| Places API (New) SearchNearby / SearchText | 各1,000回/月（営業時間を取る場合の枠） |
| Maps JavaScript API | 10,000回/月 |

### 認証情報

1. 使用量をまとめて読むプロジェクト（読み取り元）を1つ決め、「Cloud Monitoring API」を有効にする
2. 読み取り元の Monitoring の「設定 → 指標スコープ」に、Google APIを使うアプリのプロジェクトを足す（読み取り元自身は最初から入っている）
3. 読み取り元の「IAMと管理 → サービスアカウント」で専用のアカウントを作り、「モニタリング閲覧者」（`roles/monitoring.viewer`）だけを付ける
4. そのアカウントの「鍵」でJSON鍵を作り、base64で1行にして `GOOGLE_USAGE_SA_KEY` に設定する（本番の正は1Passwordの
   `apps/ops-dashboard` の `google-usage-sa-key`）。改行を含む値は本番へ配布できない

```bash
base64 -w0 key.json                 # Linux
base64 -i key.json | tr -d '\n'     # macOS
```

登録したら、ダウンロードしたJSON鍵は削除する。未設定なら欄ごと出ない。

### アプリ・APIを足すとき

- **アプリ**: プロジェクトをアプリごとに分け、上の手順2で指標スコープへ足す。**足し忘れるとその分が漏れ、残りが多めに出る**
  （StatusHubからは検知できない。欄の「集計できたプロジェクト」で確かめる）
- **API**: 呼ばれれば「上限未登録」として回数が出る。残りも出すなら `src/lib/google-usage-format.ts` の `GOOGLE_QUOTAS` へ1行足す

## アプリアイコン

ブラウザのタブ・PWA（ホーム画面へ追加したときのアイコン）で使う画像は`public/icons/`にある。
**正はSVGで、配信するPNGはそこから書き出す。**

| ファイル | 用途 |
| --- | --- |
| `icon.svg` | 通常用アイコンの正。全面を濃紺で塗り、ファビコンとしてもそのまま配信する |
| `icon-maskable.svg` | 端末側がマスクを掛ける用途の正。外周の角丸は画像に焼き込まない |
| `icon-192.png` / `icon-512.png` | PWAの`purpose: "any"`。`icon.svg`から書き出す |
| `icon-maskable-192.png` / `icon-maskable-512.png` | Androidのアダプティブアイコン（`purpose: "maskable"`）。`icon-maskable.svg`から書き出す |
| `apple-touch-icon.png` | iOSのホーム画面。`icon-maskable.svg`から180pxで書き出す |
| `ios/StatusHub/Assets.xcassets/AppIcon.appiconset/statushub-app-icon-1024.png` | iOSアプリ（[#760](https://github.com/guchi-apps/status-hub/issues/760)）。`icon-maskable.svg`から1024pxで書き出し、透過を地色で埋める（App Storeは透過を受け付けない） |

デザインを変えるときは**SVGを2つとも直してから**書き出し、PNGもあわせてコミットする。

```bash
./scripts/generate-icons.sh   # 要 rsvg-convert（Ubuntu: librsvg2-bin）
```

端末側が独自にマスクを掛けるため、アイコン画像自体には外周の角丸を焼き込まない。既にホーム画面へ
追加済みのPWAは、OSのアイコン・名称のキャッシュが残る場合があるため、StatusHubへの更新後も古い
表示が残るときは一度削除してから再追加する。

**未ログイン状態では `/icons/*` と `/manifest.webmanifest` が `/login` へリダイレクト（307）される。**
`public/`配下の静的ファイルも`src/proxy.ts`を通り、matcherが除外しているのは`_next/static`・
`_next/image`・`favicon.ico`だけのため。ログイン画面でタブアイコンが出ないのはこれが理由で、
`curl`でアイコンを取得する検証もそのままでは通らない（[#165](https://github.com/guchi-apps/status-hub/issues/165)）。

## iOSアプリ

本番をiPhoneの独立したアプリとして開く、SwiftUI + WKWebView の薄い殻を `ios/` に置いている
（[#760](https://github.com/guchi-apps/status-hub/issues/760)）。画面・機能はWeb版が正本で、`src/` の変更はmainへの
デプロイだけでアプリにも出る。ビルド・配布の手順、Googleログインの引き継ぎの仕組みは [ios/README.md](./ios/README.md)。

- アプリの中ではWeb Pushを使えないため、通知（AI利用枠・ホスト停止）は従来どおりホーム画面に追加したPWAで受け取る。
  メニューの「通知」行は、アプリの中では「非対応」になる

## テスト

```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
```

`npm test` はNode標準の `node:test` で `src/**/*.test.ts` を実行する（依存パッケージの追加は無い。
TypeScriptはNodeの型除去でそのまま読み込み、`@/` の解決だけ `scripts/test-register.mjs` が担う）。
対象は、境界の判定が集中しているAI利用枠まわりの純粋な処理
（`src/lib/ai-usage/` の `alerts`・`history`・`claude-credit-ledger`・`day-marks`）。CIの `verify` でも実行する。

## Uptime Kuma へのモニター登録と削除

監視タブの「モニター追加」と `POST /api/uptime-kuma/monitors` から、Uptime Kuma へモニターを登録できる（[issue #214](https://github.com/guchi-apps/status-hub/issues/214)）。新規アプリを作ったときの監視登録を手作業にしないための口である。

**Uptime Kuma にはモニターを作るREST APIが無い。** 公開されている `/api/status-page/*` は読み取り専用で、作成できるのは管理者としてログインした socket.io セッションから `add` イベントを送る経路だけである。`src/lib/uptime-kuma-admin.ts` がこの経路を実装しているが、公式に約束された仕様ではないため、Kumaを更新すると壊れうる。詳細な注意点は `AGENTS.md` の同名の節にまとめてある。

```
POST /api/uptime-kuma/monitors
Authorization: Bearer <UPTIMEKUMA_ADMIN_TOKEN>
Content-Type: application/json

{ "name": "My App", "url": "https://my-app.example.com/", "interval": 60, "retries": 0 }
```

- **認証**: ログインセッション（`x-requested-with: ops-dashboard` ヘッダが必要）、または `UPTIMEKUMA_ADMIN_TOKEN`。**読み取り用の `OPS_API_TOKEN` では通らない**（用途で分ける方針。上記「サーバー間参照向けの読み取りAPI」を参照）
- **何度呼んでも重複しない**。同じURLのモニターが既にあれば作らずにそれを返す（`created: false`）。末尾スラッシュの有無は同じものとして扱う
- **ステータスページへの反映まで行う**。この画面はモニターを公開ステータスページから読んでいるため、作成しただけでは一覧に出ない
- `UPTIMEKUMA_USERNAME` / `UPTIMEKUMA_PASSWORD` が未設定なら登録機能は無効になり、監視タブの「モニター追加」はKumaの `/add` を開くリンクへ戻る。**管理者アカウントに2要素認証が有効な場合も使えない**（Kumaの `login` がワンタイムコードを要求するため、理由付きのエラーを返す）

| コード | 条件 |
| --- | --- |
| 201 | 新しく作成した |
| 200 | 同じURLのモニターが既にあり、作成しなかった |
| 400 | `name` / `url` が無い、または形式が不正 |
| 401 | ログインセッションが無く、`Authorization` も一致しない |
| 503 | 管理者認証情報が未設定 |
| 502 | Kumaへ接続できない・ログインできない・Kumaが登録を拒否した |

### モニターの削除

監視タブの Uptime Kuma のカードで鉛筆ボタンを押し、「Uptime Kuma から削除…」→「削除する」で削除できる
（[issue #735](https://github.com/guchi-apps/status-hub/issues/735)）。**Kuma本体から削除するため、稼働履歴も消えて元に戻せない。**

- 削除の入口は共通アクセス設定の管理者にだけ出る。サーバー間トークンでは削除できない
- 削除できるのは、ダッシュボードが読むステータスページに載っているモニターだけ
- UptimeRobot のモニターは対象外

## デプロイ

`admin.gucchii.com`（VPS上、PM2プロセス名 `ops-dashboard`、ポート3110）で公開する。

- **CI**: `.github/workflows/ci.yml`。`develop`へのpushと`main`/`develop`へのPRでlint・型チェック・buildを実行
- **デプロイ**: `.github/workflows/deploy.yml`。`main`へのpushで、`package.json`のversionからGitタグ・GitHub Releaseを作成し、ビルド成果物をVPSのgate（`app-deploy-gate`。アプリ名 `ops-dashboard`）へ渡し、gateが展開・`.env`更新・PM2の再起動（`deploy/ecosystem.config.js`）・稼働版の照合を行う（#607。詳細は AGENTS.md「本番デプロイ」）
- **シークレット**: ワークフローは実行時に**GitHubのsecret / variable**から値を取る（`op://`の実行時参照は行わない。#51）。どの値をGitHub側のどこへ置くかの対応表が`.github/secrets-manifest.tsv`で、VPSへの接続先（`SERVER_HOST`・`SERVER_USERNAME`・`SERVER_SSH_PORT`）とSupabase（`SUPABASE_*`）はorganizationの共通値を継承し、それ以外はこのリポジトリのsecret / variableに置く（デプロイ鍵 `SSH_PRIVATE_KEY` もこのアプリ専用のrepo secret。#607）。`deploy.yml`のenvブロックは`scripts/generate-workflow-env-block.sh`で生成できる
- **シークレットの更新**: 1Password（`apps`ボールトの`ops-dashboard`アイテム）は「人が管理する唯一の正」として残す。値を変えたときだけ`op signin`のうえ`scripts/sync-github-secrets.sh`（`--dry-run`で差分だけ確認できる）を実行してGitHub側へ同期する。ここで使う`op`は個人アカウントのセッションのため、サービスアカウントの日次レート制限を消費しない。AI使用状況の表示には`anthropic-oauth-refresh-token` / `openai-chatgpt-refresh-token` / `openai-chatgpt-account-id` / `typesafe-usage-url` / `typesafe-usage-token`、GitHubの制限の表示には`github-usage-token` / `github-usage-org`、iPhoneウィジェット向けAPIには`widget-token`（32文字以上のランダム文字列）、サーバー間参照向けの読み取りAPIには`ops-api-token`（同じく32文字以上のランダム文字列）のフィールドをアイテムへ追加してから同期する（GitHub側が未設定のままだと、デプロイでその値が空のままVPSの`.env`へ書かれる）。1Passwordのレート制限の表示には、GitHub Secretsの`OP_SERVICE_ACCOUNT_TOKEN`がそのままVPSの`.env`へ渡る（1Password側のフィールド追加は不要）
- **ログイン通知**（#516・#625）: Signalyは廃止した。ログイン成功は `src/lib/login-notify.ts` がアクセスDBの `login_events` へ残し（直近200件・アクセス管理の「ログイン履歴」タブ）、**通常のログインは通知しない**。新しい接続元（同じメールで初めて見る接続元IP）だけを、管理者の端末へのプッシュ通知で知らせる。端末ごとの設定（毎回／新しい接続元のみ／オフ。購読の `loginAlerts`。未設定は「新しい接続元のみ」）は通知メニューにある。他アプリのログインは `POST /api/access/v1/login-events` で報告させる（[docs/access-control.md](./docs/access-control.md)）。CI・デプロイの失敗はGitHub標準の通知で確認する（専用の通知ステップは持たない。#906）
- **環境変数の渡り方**: VPS上の`.env`は`next start`（Next.js）自身が起動時に読み込む。`deploy/ecosystem.config.js`がPM2から渡しているのは`NODE_ENV`と`PORT`だけだが、それで足りている（`dotenv`は不要）。**そのため`pm2 show ops-dashboard`の環境変数一覧には`.env`の値は出てこない**（PM2が注入した分しか表示されないため）。出ていないことは値が渡っていない証拠にはならない。切り分けは`.env`の中身と、実際にAPIを叩いた結果で行う（[issue #102](https://github.com/guchi-apps/status-hub/issues/102)）
- **Apache**: リバースプロキシ設定は`vps`リポジトリ（`apache/sites-available/admin.gucchii.com.conf`）が一次情報源。`deploy/apache-vhost.example.conf`は参考用の雛形
- **Supabase**: Authentication → URL Configuration の Redirect URLs に `https://admin.gucchii.com/auth/callback` と、共通ログイン用の `https://admin.gucchii.com/sso/callback`（docs/sso-gateway.md）を追加登録すること
