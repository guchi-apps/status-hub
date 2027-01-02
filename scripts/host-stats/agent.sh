#!/usr/bin/env bash
#
# このホストのメトリクスを収集し、ops-dashboard の /api/host-stats へPOSTする。
#
# VPS・DeskMiniとも同じこのスクリプトを使う（push型に一本化）。DeskMiniは自宅LAN内（NAT配下）に
# いてダッシュボードからポーリングできないため、ホスト側から送る形にしている。
# VPS上ではダッシュボード自身が同じマシンで動いているため、送信先は localhost でよい。
#
# 設定は環境変数で渡す（systemd の EnvironmentFile を使う。README を参照）:
#   OPS_DASHBOARD_URL       必須。例: https://admin.gucchii.com（VPS上なら http://localhost:3110）
#   HOST_STATS_TOKEN        必須。ダッシュボード側の HOST_STATS_TOKEN と同じ値
#   HOST_STATS_ID           任意。保存先を分ける識別子。英小文字・数字・-・_（既定: ホスト名から生成）
#   HOST_STATS_LABEL        任意。画面の見出しに使う表示名（既定: ホスト名）
#   HOST_STATS_DISK_PATHS   任意。監視するマウントポイントをカンマ区切りで（既定: /）
#   HOST_STATS_SERVICES     任意。死活を見る systemd サービスをカンマ区切りで
#   HOST_STATS_TIMERS       任意。実行結果を見る systemd timer をカンマ区切りで。
#                           `aide-zaim-sync` のようにシステム単位のユニット名を書くか、
#                           `guchi@aide-zaim-sync` のように `<ユーザー>@` を前置してユーザー
#                           単位のユニットを指す（`.timer` は省略してよい）
#   HOST_STATS_TIMEOUT      任意。送信のタイムアウト秒（既定: 15）
#   HOST_STATS_TMUX_SOCKET_ROOT
#                           任意。tmuxのソケットを探すディレクトリ（既定: /tmp）
#   HOST_STATS_SESSION_STATE_SUBDIR
#                           任意。issue-deckがセッションの状態を置く、ホームからの相対パス
#                           （既定: .local/state/issue-deck/sessions）
#   HOST_STATS_APPS_ROOT    任意。アプリを並べて置いているディレクトリ（例: /home/github-user/apps）。
#                           直下のディレクトリを1アプリとして、メモリとディスクの使用量を集計する。
#                           未設定なら集計せず、項目ごと送らない（#226）
#   HOST_STATS_APP_DISK_INTERVAL
#                           任意。アプリ別のディスク使用量を測り直す間隔の秒数（既定: 3600）
#   HOST_STATS_SENSOR_STATUS_FILE
#                           任意。センサーごとの取得状況を取得スクリプトが書き残すファイル（#581）。
#                           1行1センサーの「名前<TAB>最終試行(epoch秒)<TAB>最終成功(epoch秒)<TAB>結果」。
#                           記録の無い時刻は 0、結果は - で埋める（タブ区切りの空欄は read で潰れるため）。
#                           未設定なら項目ごと送らない。設定したのに読めなければ available:false で送る
#   HOST_STATS_DISK_WATCH_PATHS
#                           任意。ディスク使用量を場所別に見たいディレクトリをカンマ区切りの絶対パスで（#652）。
#                           アプリの置き場の外で膨らむキャッシュ（/tmp/node-compile-cache・~/.npm など）を
#                           画面に出すためのもの。測るのは `--measure-disk`（計測専用のtimer）で、毎分の送信は
#                           その結果のキャッシュを読むだけ。未設定なら項目ごと送らない
#   HOST_STATS_DISK_WATCH_TIMEOUT
#                           任意。`--measure-disk` で1か所の du に掛けてよい秒数（既定: 900）。
#                           超えた場所は「測れなかった」（null）として送る
#   HOST_STATS_CLEANUP_TARGETS
#                           任意。ダッシュボードの「掃除」欄から消せるようにする対象をカンマ区切りで（#657）。
#                           tmux-stale,worktrees,node-compile-cache,npm-cache,tmp-stale,claude-scratch。
#                           未設定なら項目ごと送らず、依頼も受け付けない
#   HOST_STATS_CLEANUP_USER 任意（上を設定するなら必須）。キャッシュの持ち主のユーザー名。見込み容量を測る対象を決める。
#                           削除そのものは掃除ユニット（ops-dashboard-host-stats-cleanup.service の User=）の権限で行う
#   HOST_STATS_APT_UPGRADE  任意。1 にすると、更新できるパッケージの一覧を送り、ダッシュボードの
#                           「システム更新」欄からの依頼を受け付ける（#722）。未設定なら項目ごと送らない
#   HOST_STATS_REBOOT       任意。1 にすると、再起動の条件と前回の結果を送り、ダッシュボードの
#                           「再起動」欄からの依頼を受け付ける（#746）。未設定なら項目ごと送らない
#   HOST_STATS_REBOOT_WINDOW
#                           任意。「安全なときに再起動」の許可時間帯（既定: 04:00-06:00）。日をまたいでよい（例: 23:00-02:00）。
#                           形が正しくなければ時間帯の条件を満たさない扱いにし、予約では再起動しない
#   HOST_STATS_REBOOT_TZ    任意。上の時間帯のタイムゾーン（既定: Asia/Tokyo）
#
# `--print` を付けて実行すると、送信せずに組み立てたJSONを表示する（設置時の確認用）。
# `--measure-disk` を付けて実行すると、HOST_STATS_DISK_WATCH_PATHS の各場所を du してキャッシュへ
# 書くだけで送信はしない（ops-dashboard-host-stats-disk.timer から1時間ごとに呼ぶ）。
# `--cleanup` を付けて実行すると、ダッシュボードから届いた掃除の依頼を実行する
# （ops-dashboard-host-stats-cleanup.path から、持ち主のユーザーで呼ぶ。#657）。
# `--apt-upgrade` を付けて実行すると、ダッシュボードから届いたシステム更新の依頼を実行する
# （ops-dashboard-host-stats-apt.path から root で呼ぶ。#722）。
# `--reboot` を付けて実行すると、ダッシュボードから届いた再起動の依頼を実行する
# （ops-dashboard-host-stats-reboot.path から root で呼ぶ。#746）。

set -euo pipefail

# ヒアストリング（<<<）は使わない。bash 5.0 以前（Raspbian 10 など）は一時ファイルを /tmp に作るが、
# ユニットの ProtectSystem=strict で /tmp は読み取り専用になり「ヒアドキュメント用一時ファイルを
# 作成できません」で失敗する（#581）。プロセス置換（< <(...)）はパイプなので一時ファイルを作らない

PAYLOAD_VERSION=1

# CPU・ネットワーク・ディスクI/Oは「1秒あけて2回読んだ差分」から求める。
# 前回値をファイルに残さずに済ませるため、この1秒を3種類で共有する。
SAMPLE_SECONDS=1

# 上位プロセスの対象にする最低の経過時間（秒）。これ未満の短命プロセスは %CPU が当てにならない
MIN_PROCESS_AGE_SECONDS=10

# CPU順・メモリ順それぞれで送る上位プロセスの件数。ダッシュボード側の上限と合わせる
MAX_TOP_PROCESSES=5

# 送るtmuxセッションの上限。ダッシュボード側も同数で切るため、超えた分は表示されない。
# 切り捨てたことに気づけるよう、実際の総数は tmuxSessionTotal で別に送る
MAX_TMUX_SESSIONS=20

# 1セッションあたりに送る「実行中コマンド」の数の上限
MAX_TMUX_COMMANDS=3

# 稼働中とみなさないコマンド。プロンプトで止まっているだけのシェルはここに挙げる
TMUX_SHELL_COMMANDS="bash zsh sh fish dash ksh csh tcsh"

# アプリ別リソースで送るアプリ数の上限。ダッシュボード側の上限と合わせる
MAX_APPS=30

# 場所別のディスク使用量で送る場所の上限。ダッシュボード側の上限と合わせる
MAX_DISK_WATCH=10

# `--cleanup`（掃除ユニット）と `--apt-upgrade`（更新ユニット）は送信しないうえ、
# トークンを読ませないよう EnvironmentFile を渡さずに動かす
case "${1:-}" in
    --cleanup | --apt-upgrade | --reboot) ;;
    *)
        : "${OPS_DASHBOARD_URL:?OPS_DASHBOARD_URL が未設定です}"
        : "${HOST_STATS_TOKEN:?HOST_STATS_TOKEN が未設定です}"
        ;;
esac
DISK_PATHS="${HOST_STATS_DISK_PATHS:-/}"
SERVICES="${HOST_STATS_SERVICES:-}"
TIMERS="${HOST_STATS_TIMERS:-}"
TIMEOUT="${HOST_STATS_TIMEOUT:-15}"
TMUX_SOCKET_ROOT="${HOST_STATS_TMUX_SOCKET_ROOT:-/tmp}"
SESSION_STATE_SUBDIR="${HOST_STATS_SESSION_STATE_SUBDIR:-.local/state/issue-deck/sessions}"
APPS_ROOT="${HOST_STATS_APPS_ROOT:-}"
APP_DISK_INTERVAL="${HOST_STATS_APP_DISK_INTERVAL:-3600}"
SENSOR_STATUS_FILE="${HOST_STATS_SENSOR_STATUS_FILE:-}"
ANTIGRAVITY_STATUS_FILE="${HOST_STATS_ANTIGRAVITY_STATUS_FILE:-}"
DISK_WATCH_PATHS="${HOST_STATS_DISK_WATCH_PATHS:-}"
DISK_WATCH_TIMEOUT="${HOST_STATS_DISK_WATCH_TIMEOUT:-900}"
# ディスク使用量のキャッシュの置き場。ユニットの StateDirectory= が STATE_DIRECTORY を渡してくる
APP_DISK_CACHE_DIR="${STATE_DIRECTORY:-/var/lib/ops-dashboard-host-stats}"
# ディスクの掃除（#657）。対象と持ち主は送信側だけが読む（掃除ユニットは自分の権限で動くだけ）
CLEANUP_TARGETS="${HOST_STATS_CLEANUP_TARGETS:-}"
CLEANUP_USER="${HOST_STATS_CLEANUP_USER:-}"
# 依頼ファイルは送信側（root）の置き場、結果ファイルは掃除ユニット（持ち主）の置き場に置き、互いに読むだけにする
CLEANUP_REQUEST_FILE="${HOST_STATS_CLEANUP_REQUEST_FILE:-/var/lib/ops-dashboard-host-stats/cleanup-request}"
CLEANUP_RESULT_FILE="${HOST_STATS_CLEANUP_RESULT_FILE:-/var/lib/ops-dashboard-host-stats-cleanup/cleanup-result.tsv}"
# システム更新（#722）。依頼ファイルは送信側の置き場、結果ファイルは更新ユニットの置き場に置く
APT_UPGRADE_ENABLED="${HOST_STATS_APT_UPGRADE:-}"
APT_REQUEST_FILE="${HOST_STATS_APT_REQUEST_FILE:-/var/lib/ops-dashboard-host-stats/apt-request}"
APT_RESULT_FILE="${HOST_STATS_APT_RESULT_FILE:-/var/lib/ops-dashboard-host-stats-apt/result.tsv}"
APT_UNIT="ops-dashboard-host-stats-apt.service"
# 再起動（#746）。依頼ファイルは送信側の置き場、結果ファイルは再起動ユニットの置き場に置く（再起動をまたいで残る）
REBOOT_ENABLED="${HOST_STATS_REBOOT:-}"
REBOOT_WINDOW="${HOST_STATS_REBOOT_WINDOW:-04:00-06:00}"
REBOOT_TZ="${HOST_STATS_REBOOT_TZ:-Asia/Tokyo}"
REBOOT_REQUEST_FILE="${HOST_STATS_REBOOT_REQUEST_FILE:-/var/lib/ops-dashboard-host-stats/reboot-request}"
REBOOT_RESULT_FILE="${HOST_STATS_REBOOT_RESULT_FILE:-/var/lib/ops-dashboard-host-stats-reboot/result.tsv}"
REBOOT_UNIT="ops-dashboard-host-stats-reboot.service"

HOSTNAME_VALUE="$(hostname)"
HOST_ID="${HOST_STATS_ID:-$(printf '%s' "$HOSTNAME_VALUE" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9_-' '-' | sed 's/-*$//')}"
HOST_LABEL="${HOST_STATS_LABEL:-$HOSTNAME_VALUE}"

# JSONの文字列に埋め込めない文字を潰す（ホスト名・ディストリ名程度なのでこれで足りる）
json_escape() {
    printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/[[:cntrl:]]//g'
}

# 「使用量・全体量・使用率(%)」のオブジェクトを組み立てる
usage_json() {
    local used="$1" total="$2"
    awk -v used="$used" -v total="$total" 'BEGIN {
        percent = (total > 0) ? used / total * 100 : 0
        printf "{\"usedBytes\":%d,\"totalBytes\":%d,\"usedPercent\":%.1f}", used, total, percent
    }'
}

# /proc/stat の1行目から「アイドル時間の累積」と「全体の累積」を取り出す
read_cpu_sample() {
    awk '/^cpu / { idle = $5 + $6; total = 0; for (i = 2; i <= NF; i++) total += $i; print idle, total; exit }' /proc/stat
}

# 物理NICの受信・送信バイト数の累積。lo と仮想NIC（docker・veth・br など）は除く。
# 行頭が空白で始まりインタフェース名の直後がコロンのため、区切りを自前で分解する
read_network_sample() {
    awk '
        NR > 2 {
            line = $0
            sub(/^[ \t]+/, "", line)
            split(line, field, /[: \t]+/)
            if (field[1] ~ /^(lo|docker|veth|br-|virbr|tun|tap|wg)/) next
            rx += field[2]
            tx += field[10]
        }
        END { printf "%d %d", rx, tx }
    ' /proc/net/dev
}

# 物理ブロックデバイスの読み書きセクタ数の累積。パーティションやループバックは除く
read_diskio_sample() {
    awk '
        $3 ~ /^(sd[a-z]+|nvme[0-9]+n[0-9]+|vd[a-z]+|mmcblk[0-9]+|xvd[a-z]+)$/ {
            read_sectors += $6
            write_sectors += $10
        }
        END { printf "%d %d", read_sectors * 512, write_sectors * 512 }
    ' /proc/diskstats
}

# 1秒あけて2回読んだ差分から「%」と「バイト/秒」を求める
collect_samples() {
    local cpu_first net_first io_first cpu_second net_second io_second
    cpu_first="$(read_cpu_sample)"
    net_first="$(read_network_sample)"
    io_first="$(read_diskio_sample)"

    sleep "$SAMPLE_SECONDS"

    cpu_second="$(read_cpu_sample)"
    net_second="$(read_network_sample)"
    io_second="$(read_diskio_sample)"

    CPU_PERCENT="$(awk -v first="$cpu_first" -v second="$cpu_second" 'BEGIN {
        split(first, a, " "); split(second, b, " ")
        idle_delta = b[1] - a[1]
        total_delta = b[2] - a[2]
        if (total_delta <= 0) { print "0.0"; exit }
        printf "%.1f", (total_delta - idle_delta) / total_delta * 100
    }')"

    NETWORK_JSON="$(rate_json "$net_first" "$net_second")"
    DISK_IO_JSON="$(rate_json "$io_first" "$io_second")"
}

# 累積値の差分を秒あたりに直す。カウンタが巻き戻った（再起動等）ときは0にする
rate_json() {
    awk -v first="$1" -v second="$2" -v seconds="$SAMPLE_SECONDS" 'BEGIN {
        split(first, a, " "); split(second, b, " ")
        in_rate = (b[1] - a[1]) / seconds
        out_rate = (b[2] - a[2]) / seconds
        if (in_rate < 0) in_rate = 0
        if (out_rate < 0) out_rate = 0
        printf "{\"inBytesPerSecond\":%d,\"outBytesPerSecond\":%d}", in_rate, out_rate
    }'
}

# CPUの機種名。/proc/cpuinfo の `model name`（ARMなど持たない機種は Hardware・Model の順に代用）。
# 読めなければ何も出さず、項目ごと送らない
collect_cpu_model() {
    awk -F': *' '/^model name|^Hardware|^Model[ \t]*:/ { print $2; exit }' /proc/cpuinfo 2>/dev/null || true
}

collect_memory() {
    local total available
    total=$(awk '/^MemTotal:/ { print $2 * 1024; exit }' /proc/meminfo)
    available=$(awk '/^MemAvailable:/ { print $2 * 1024; exit }' /proc/meminfo)
    usage_json "$((total - available))" "$total"
}

# Swapを積んでいないマシンでは何も出力しない（ダッシュボード側でカードごと省かれる）
collect_swap() {
    local total free
    total=$(awk '/^SwapTotal:/ { print $2 * 1024; exit }' /proc/meminfo)
    free=$(awk '/^SwapFree:/ { print $2 * 1024; exit }' /proc/meminfo)
    [ "$total" -gt 0 ] || return 0
    usage_json "$((total - free))" "$total"
}

collect_disks() {
    local first=1 path fields size used
    printf '['
    while IFS= read -r path; do
        [ -n "$path" ] || continue

        # df -P はロケールに依らない1行1レコードの形式。size/used はバイト単位で取る
        fields="$(df -B1 -P "$path" 2>/dev/null | awk 'NR == 2 { print $2, $3 }')" || fields=""
        [ -n "$fields" ] || continue
        size="${fields%% *}"
        used="${fields##* }"

        [ "$first" -eq 1 ] || printf ','
        first=0
        printf '{"path":"%s",' "$(json_escape "$path")"
        usage_json "$used" "$size" | sed 's/^{//'
    done < <(printf '%s\n' "$DISK_PATHS" | tr ',' '\n' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
    printf ']'
}

# socket activation されたサービス（Ubuntu 24.04 の ssh など）は、接続が来るまで .service が
# inactive のままで、待ち受けは .socket が持つ。停止ではなく正常な状態のため、起動元
# （TriggeredBy の .socket・.path）が active なら listening として送り、稼働中として扱う。
#
# .timer 起動の oneshot は対象にしない。実行していない間の inactive を稼働中にすると、
# 前回の結果を見ずに緑になってしまうため。定期ジョブは timers として別に送っている（#75）。
# failed は待ち受けの有無に関わらず failed のまま送る（起動を試みて落ちているため）。
service_state() {
    local name="$1" state trigger

    # inactive・failed のときは終了ステータスが非0になるため、出力だけ拾う
    state="$(systemctl is-active "$name" 2>/dev/null || true)"
    [ -n "$state" ] || state="unknown"
    [ "$state" = "inactive" ] || { printf '%s' "$state"; return; }

    for trigger in $(systemctl show "$name" --property=TriggeredBy --value 2>/dev/null || true); do
        case "$trigger" in
            *.socket | *.path) ;;
            *) continue ;;
        esac
        if [ "$(systemctl is-active "$trigger" 2>/dev/null || true)" = "active" ]; then
            printf 'listening'
            return
        fi
    done
    printf '%s' "$state"
}

collect_services() {
    local first=1 name state
    printf '['
    while IFS= read -r name; do
        [ -n "$name" ] || continue

        state="$(service_state "$name")"

        [ "$first" -eq 1 ] || printf ','
        first=0
        printf '{"name":"%s","state":"%s"}' "$(json_escape "$name")" "$(json_escape "$state")"
    done < <(printf '%s\n' "$SERVICES" | tr ',' '\n' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
    printf ']'
}

# systemctl show の出力から1つのプロパティを取り出す（値に = を含んでも壊れないようにする）
show_value() {
    printf '%s\n' "$2" | sed -n "s/^$1=//p" | head -1
}

# systemd の時刻表記（"Fri 2026-08-21 14:35:35 UTC" / "@1787322947"）をISO 8601へ直す。
# 未実行・予定なしは空か "n/a" で返るため、その場合は何も出さない
to_iso8601() {
    case "${1:-}" in
        "" | "n/a" | "0") return 0 ;;
    esac
    date -u -d "$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || true
}

# `systemctl list-timers -o json` の結果をコンテキスト（システム / ユーザーごと）に1回だけ取る
declare -A TIMER_LIST_CACHE=()

timer_list_json() {
    # 連想配列は空文字のキーを取れないため、システム単位も接頭辞付きのキーにする
    local user="$1" key="ctx:$1"
    if [ -z "${TIMER_LIST_CACHE[$key]+set}" ]; then
        local -a ctx=()
        [ -z "$user" ] || ctx=("--machine=${user}@.host" "--user")
        TIMER_LIST_CACHE[$key]="$(systemctl "${ctx[@]}" list-timers --all -o json 2>/dev/null || true)"
    fi
    printf '%s' "${TIMER_LIST_CACHE[$key]}"
}

# NextElapseUSecRealtime が入るのは OnCalendar のタイマーだけで、OnUnitActiveSec のような
# 単調時計のタイマーでは空になる。そこが空のままだと「予定を過ぎても実行されていない」を
# 判定できないため、list-timers の `next`（epochマイクロ秒）から補う
next_elapse_from_list() {
    local user="$1" unit="$2" usec
    usec="$(timer_list_json "$user" | tr '}' '\n' | grep -F "\"unit\":\"${unit}\"" |
        sed -n 's/.*"next":\([0-9]\{1,\}\).*/\1/p' | head -1)" || usec=""
    [ -n "$usec" ] && [ "$usec" != "0" ] || return 0
    to_iso8601 "@$((usec / 1000000))"
}

# 定期ジョブ1本分の状態。
#
# `systemctl is-active` では oneshot のジョブを扱えない（実行していない間はずっと inactive で、
# 成功したのか失敗したのかを区別できない）。タイマー側から「最後の発火と次回予定」を、
# .service 側から「どう終わったか」を取り、両方を送る（#75）。
#
# ユーザー単位のユニットは root の systemctl からは見えないため `--machine=<user>@.host --user`
# で当該ユーザーのマネージャに問い合わせる。問い合わせ自体に失敗したときは available:false とし、
# 「ジョブが壊れている」と区別できるようにする（取得できないものを異常として鳴らさない）。
timer_json() {
    local name="$1" user="$2" unit="$3"
    local service="${unit%.timer}.service"
    local -a ctx=()
    [ -z "$user" ] || ctx=("--machine=${user}@.host" "--user")

    local timer_show service_show
    timer_show="$(systemctl "${ctx[@]}" show "$unit" \
        -p LoadState,ActiveState,UnitFileState,LastTriggerUSec,NextElapseUSecRealtime 2>/dev/null)" || timer_show=""

    printf '{"name":"%s","unit":"%s"' "$(json_escape "$name")" "$(json_escape "$unit")"
    [ -z "$user" ] || printf ',"user":"%s"' "$(json_escape "$user")"

    # 問い合わせに失敗すると1行も返らない（存在しないユニットでも LoadState=not-found は返る）
    if [ -z "$timer_show" ]; then
        printf ',"available":false}'
        return 0
    fi
    printf ',"available":true'

    local load_state active_state unit_file_state last_trigger next_elapse
    load_state="$(show_value LoadState "$timer_show")"
    active_state="$(show_value ActiveState "$timer_show")"
    unit_file_state="$(show_value UnitFileState "$timer_show")"
    last_trigger="$(to_iso8601 "$(show_value LastTriggerUSec "$timer_show")")"
    next_elapse="$(to_iso8601 "$(show_value NextElapseUSecRealtime "$timer_show")")"
    [ -n "$next_elapse" ] || next_elapse="$(next_elapse_from_list "$user" "$unit")"

    if [ "$load_state" = "loaded" ]; then printf ',"loaded":true'; else printf ',"loaded":false'; fi
    if [ "$active_state" = "active" ]; then printf ',"active":true'; else printf ',"active":false'; fi
    [ -z "$unit_file_state" ] || printf ',"enabled":"%s"' "$(json_escape "$unit_file_state")"
    [ -z "$last_trigger" ] || printf ',"lastTriggerAt":"%s"' "$last_trigger"
    [ -z "$next_elapse" ] || printf ',"nextElapseAt":"%s"' "$next_elapse"

    service_show="$(systemctl "${ctx[@]}" show "$service" \
        -p LoadState,Result,ExecMainStatus,ExecMainExitTimestamp,InactiveEnterTimestamp,ActiveState 2>/dev/null)" || service_show=""

    # 存在しない .service でも systemd は Result=success / ExecMainStatus=0 を返す。
    # そのまま送ると「消えたユニットが成功している」ことになるため、実在するときだけ読む
    if [ -n "$service_show" ] && [ "$(show_value LoadState "$service_show")" = "loaded" ]; then
        local result exit_status finished service_active
        result="$(show_value Result "$service_show")"
        exit_status="$(show_value ExecMainStatus "$service_show")"
        # ExecMainExitTimestamp は主プロセスを持たないユニットで空になる。その場合は
        # ユニットが非アクティブへ落ちた時刻で代用する
        finished="$(to_iso8601 "$(show_value ExecMainExitTimestamp "$service_show")")"
        [ -n "$finished" ] || finished="$(to_iso8601 "$(show_value InactiveEnterTimestamp "$service_show")")"
        service_active="$(show_value ActiveState "$service_show")"

        [ -z "$result" ] || printf ',"result":"%s"' "$(json_escape "$result")"
        case "$exit_status" in
            "" | *[!0-9]*) ;;
            *) printf ',"exitStatus":%d' "$exit_status" ;;
        esac
        [ -z "$finished" ] || printf ',"lastFinishedAt":"%s"' "$finished"
        case "$service_active" in
            active | activating | reloading) printf ',"running":true' ;;
            *) printf ',"running":false' ;;
        esac
    fi

    printf '}'
}

# HOST_STATS_TIMERS に並べたユニットの状態。未設定なら何も返さず、項目ごと送らない
collect_timers() {
    local first=1 entry user unit
    [ -n "$TIMERS" ] || return 0

    printf '['
    while IFS= read -r entry; do
        [ -n "$entry" ] || continue

        case "$entry" in
            *@*) user="${entry%%@*}"; unit="${entry#*@}" ;;
            *)   user=""; unit="$entry" ;;
        esac
        case "$unit" in
            *.timer) ;;
            *) unit="${unit}.timer" ;;
        esac

        [ "$first" -eq 1 ] || printf ','
        first=0
        timer_json "$entry" "$user" "$unit"
    done < <(printf '%s\n' "$TIMERS" | tr ',' '\n' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
    printf ']'
}

# 資源を食っている上位プロセス。カーネルスレッドは見ても仕方ないので除く。
# comm はスレッド名（MainThread など）になることがあるため、コマンドラインの実行ファイル名を使う。
#
# ps の %CPU は「起動してからの平均」であり、起動直後のプロセスほど高く出る。
# そのままだとエージェント自身が動かした ps が毎回1位に居座るため、
# 起動から MIN_PROCESS_AGE_SECONDS 経っていないプロセスは対象外にする。
#
# 呼び出し側はCPU順とメモリ順の2本を送る。メモリ枯渇でホストが止まる事故では、犯人が
# CPU順の一覧に出てこない。1本あたりのCPUは軽くても本数でメモリを食い潰すためで、
# CPU順だけを見ていると停止の直前まで異常に見えない（#54）。
#
# $1: ps の --sort に渡す並び順  $2: 0より大きいことを求める列（2=%CPU・3=RSS）
top_processes_json() {
    ps -eo etimes=,pcpu=,rss=,args= --sort="$1" 2>/dev/null |
        awk -v min_age="$MIN_PROCESS_AGE_SECONDS" -v max="$MAX_TOP_PROCESSES" -v key="$2" 'NF >= 4 && $1 >= min_age && $key > 0 {
            command = $4
            if (command ~ /^\[/) next
            sub(/.*\//, "", command)
            gsub(/[\\"]/, "", command)
            # RSS は KiB で返るためバイトに直す
            printf "%s{\"name\":\"%s\",\"cpuPercent\":%.1f,\"memoryBytes\":%d}", (count++ ? "," : "["), command, $2, $3 * 1024
            if (count >= max) exit
        }
        END { printf "%s", (count ? "]" : "[]") }'
}

# 他のプロセスの邪魔をしないよう、優先度を下げて実行する（ionice が無い環境では nice だけ）
low_priority() {
    if command -v ionice >/dev/null 2>&1; then
        ionice -c 3 nice -n 19 "$@"
    else
        nice -n 19 "$@"
    fi
}

# アプリのディレクトリで動いているプロセスのメモリを、アプリごとに合計する。
# PM2・user systemd・uvicorn など起動の仕方を問わず拾えるよう、プロセス名ではなく
# 作業ディレクトリ（/proc/<pid>/cwd）で振り分ける。プロセス名は next-server や node になり、
# どのアプリのものか読めないため（#226）。
#
# 足し上げるのは RSS ではなく PSS（共有ページをプロセス数で割った値）。RSS は共有ライブラリなどを
# プロセスの数だけ重複して数え、Node のプロセスでは実測で約2倍に膨らむ。合計がホスト全体の使用量を
# 超え、「アプリ以外」が出せなくなるため。smaps_rollup を読めない（root 以外で実行した）ときだけ RSS で代用する。
# 出力は1行1アプリの「M<TAB>アプリ名<TAB>バイト数<TAB>プロセス数」
app_memory_tsv() {
    local root="$1" page_size dir cwd app rss pss
    page_size="$(getconf PAGESIZE)"

    for dir in /proc/[0-9]*; do
        # 読んでいる間に終了したプロセスや、カーネルスレッド（cwd が /）は飛ばす
        cwd="$(readlink "$dir/cwd" 2>/dev/null)" || continue
        case "$cwd" in
            "$root"/?*) ;;
            *) continue ;;
        esac
        app="${cwd#"$root"/}"
        app="${app%%/*}"
        case "$app" in .*) continue ;; esac

        pss="$(awk '/^Pss:/ { print $2 * 1024; exit }' "$dir/smaps_rollup" 2>/dev/null || true)"
        if [ -n "$pss" ]; then
            printf '%s\t%s\n' "$app" "$pss"
            continue
        fi

        # statm の2列目が常駐ページ数
        read -r _ rss _ 2>/dev/null <"$dir/statm" || continue
        printf '%s\t%d\n' "$app" "$((rss * page_size))"
    done | awk -F '\t' '
        { bytes[$1] += $2; count[$1]++ }
        END { for (app in bytes) printf "M\t%s\t%d\t%d\n", app, bytes[app], count[app] }
    '
}

# アプリのディレクトリごとのディスク使用量。du は node_modules まで辿るため重いうえ、値も1分で
# 変わるものではないので、APP_DISK_INTERVAL 秒ごとにだけ測ってキャッシュを返す。
# キャッシュを書けない（StateDirectory= の無い古いユニット）ときは測らない。毎分 du を走らせないため。
# 出力は「T<TAB>計測時刻（epoch秒）」の1行と、「D<TAB>アプリ名<TAB>バイト数」の行
app_disk_tsv() {
    local root="$1" cache="${APP_DISK_CACHE_DIR}/app-disk.tsv" now measured dir bytes
    now="$(date +%s)"
    measured="$(head -n 1 "$cache" 2>/dev/null || true)"

    if ! [[ "$measured" =~ ^[0-9]+$ ]] || [ $((now - measured)) -ge "$APP_DISK_INTERVAL" ]; then
        mkdir -p "$APP_DISK_CACHE_DIR" 2>/dev/null || true
        if [ -d "$APP_DISK_CACHE_DIR" ] && [ -w "$APP_DISK_CACHE_DIR" ]; then
            {
                printf '%s\n' "$now"
                for dir in "$root"/*/; do
                    [ -d "$dir" ] || continue
                    dir="${dir%/}"
                    # 読めないファイルがあると du は非0で終わるが、読めた分の合計は出る
                    bytes="$(low_priority du -s -B1 -x "$dir" 2>/dev/null | awk '{ total = $1 } END { print total + 0 }' || true)"
                    printf '%s\t%s\n' "${dir##*/}" "${bytes:-0}"
                done
            } >"$cache.tmp" && mv "$cache.tmp" "$cache"
        else
            echo "アプリ別のディスク使用量: ${APP_DISK_CACHE_DIR} に書けないため測りません（ユニットに StateDirectory= があるか確認してください）" >&2
        fi
    fi

    [ -f "$cache" ] || return 0

    # 測り直せなかった古いキャッシュは送らない（#663）。キャッシュを書けないユニットのまま、
    # 手で `--print` したときなど一度だけ書けたキャッシュを、何十日も「最新」として送り続けていた
    measured="$(head -n 1 "$cache" 2>/dev/null || true)"
    if ! [[ "$measured" =~ ^[0-9]+$ ]] || [ $((now - measured)) -ge $((APP_DISK_INTERVAL * 2)) ]; then
        echo "アプリ別のディスク使用量: キャッシュが古いため送りません（計測 $(date -d "@${measured:-0}" '+%F %T' 2>/dev/null || echo 不明)）" >&2
        return 0
    fi

    # 計測のあとで消えたアプリ（置き場から無くなったディレクトリ）は出さない
    awk -F '\t' 'NR == 1 { printf "T\t%s\n", $1; next } NF >= 2 { printf "D\t%s\t%s\n", $1, $2 }' "$cache" |
        while IFS=$'\t' read -r kind name bytes; do
            if [ "$kind" = "D" ] && ! [ -d "$root/$name" ]; then
                continue
            fi
            printf '%s\t%s%s\n' "$kind" "$name" "${bytes:+$'\t'$bytes}"
        done
}

# アプリ別のメモリ・ディスク使用量（#226）。HOST_STATS_APPS_ROOT 未設定なら何も返さず、項目ごと送らない
collect_apps() {
    local root tsv items measured disk_fields
    [ -n "$APPS_ROOT" ] || return 0
    root="$(realpath -e "$APPS_ROOT" 2>/dev/null)" || return 0
    [ -d "$root" ] || return 0

    # ディスク側の警告（キャッシュを書けない・古い）はジャーナルへ残すため、stderr を捨てない
    tsv="$({ app_memory_tsv "$root" 2>/dev/null; app_disk_tsv "$root"; } || true)"

    # メモリの多い順（同じならディスクの多い順）に並べて上限で切る。mawk には asort が無いため自前で並べる
    items="$(printf '%s\n' "$tsv" | awk -F '\t' -v max="$MAX_APPS" '
        $1 == "M" { names[$2] = 1; memory[$2] = $3; processes[$2] = $4 }
        $1 == "D" { names[$2] = 1; disk[$2] = $3; measured_disk[$2] = 1 }
        END {
            n = 0
            for (name in names) {
                i = ++n
                while (i > 1 && (memory[order[i - 1]] + 0 < memory[name] + 0 ||
                        (memory[order[i - 1]] + 0 == memory[name] + 0 && disk[order[i - 1]] + 0 < disk[name] + 0))) {
                    order[i] = order[i - 1]
                    i--
                }
                order[i] = name
            }
            printf "["
            for (i = 1; i <= n && i <= max; i++) {
                name = order[i]
                label = name
                gsub(/[\\"]/, "", label)
                gsub(/[[:cntrl:]]/, "", label)
                printf "%s{\"name\":\"%s\",\"memoryBytes\":%d,\"processes\":%d", (i > 1 ? "," : ""), label, memory[name], processes[name]
                if (name in measured_disk) printf ",\"diskBytes\":%d", disk[name]
                printf "}"
            }
            printf "]"
        }
    ')"
    measured="$(printf '%s\n' "$tsv" | awk -F '\t' '$1 == "T" { print $2; exit }')"

    printf '{"root":"%s","items":%s' "$(json_escape "$root")" "$items"

    # 内訳バーの分母。アプリの置き場が / とは別のマウントにあってもずれないよう、置き場のファイルシステムで取る
    if [ -n "$measured" ]; then
        disk_fields="$(df -B1 -P "$root" 2>/dev/null | awk 'NR == 2 { print $2, $3 }')" || disk_fields=""
        if [ -n "$disk_fields" ]; then
            printf ',"disk":%s' "$(usage_json "${disk_fields##* }" "${disk_fields%% *}")"
            printf ',"diskMeasuredAt":"%s"' "$(date -u -d "@$measured" +%Y-%m-%dT%H:%M:%SZ)"
        fi
    fi
    printf '}'
}

# 場所別のディスク使用量（#652）のキャッシュ。1行目が計測時刻（epoch秒）、2行目以降が
# 「パス<TAB>バイト数」で、測れなかった場所のバイト数は - にする
disk_watch_cache() {
    printf '%s/disk-watch.tsv' "$APP_DISK_CACHE_DIR"
}

# HOST_STATS_DISK_WATCH_PATHS を1行1パスにして返す。絶対パス以外と空欄は捨て、上限で切る
disk_watch_paths() {
    printf '%s' "$DISK_WATCH_PATHS" | tr ',' '\n' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' |
        awk -v max="$MAX_DISK_WATCH" '/^\// && !seen[$0]++ && count < max { print; count++ }'
}

# `--measure-disk` の本体。**毎分の送信とは別のプロセス（専用のtimer）で走らせる。**
# 188万ファイルを抱えた /tmp/node-compile-cache のように du が数分かかる場所があり、送信の中で
# 測ると、その間メトリクスが届かずホスト停止と判定されるため（#652 の計画レビュー）。
# 1か所ずつ timeout を掛け、超えた・存在しない場所は - として残す。読めないファイルがあると du は
# 非0で終わるが、読めた分の合計は出るのでそれを使う（app_disk_tsv と同じ扱い）
measure_disk_watch() {
    local cache tmp path output status bytes
    [ -n "$DISK_WATCH_PATHS" ] || { echo "HOST_STATS_DISK_WATCH_PATHS が未設定のため測りません" >&2; return 0; }

    cache="$(disk_watch_cache)"
    mkdir -p "$APP_DISK_CACHE_DIR"
    tmp="$cache.tmp"

    {
        date +%s
        while IFS= read -r path; do
            [ -n "$path" ] || continue
            bytes="-"
            if [ -e "$path" ]; then
                status=0
                output="$(low_priority timeout "$DISK_WATCH_TIMEOUT" du -s -B1 -x "$path" 2>/dev/null)" || status=$?
                # 124 は timeout で打ち切った（途中までの合計は過小なので使わない）
                if [ "$status" -ne 124 ]; then
                    bytes="$(printf '%s\n' "$output" | awk 'NF >= 1 && $1 ~ /^[0-9]+$/ { total = $1 } END { if (total != "") print total }')"
                    [ -n "$bytes" ] || bytes="-"
                fi
            fi
            printf '%s\t%s\n' "$path" "$bytes"
        done < <(disk_watch_paths)
    } >"$tmp"
    mv "$tmp" "$cache"
}

# 場所別のディスク使用量を、`--measure-disk` が残したキャッシュから組み立てる。ここでは du を走らせない。
# 未設定・まだ測っていない（キャッシュが無い）ときは何も返さず、項目ごと送らない。
# 設定から外した場所はキャッシュに残っていても送らない
collect_disk_watch() {
    local cache measured items disk_fields first_path
    [ -n "$DISK_WATCH_PATHS" ] || return 0
    cache="$(disk_watch_cache)"
    [ -r "$cache" ] || return 0

    measured="$(head -n 1 "$cache" 2>/dev/null || true)"
    [[ "$measured" =~ ^[0-9]+$ ]] || return 0

    items="$(
        awk -F '\t' '
            FNR == NR { wanted[$0] = 1; next }
            FNR == 1 { next }
            NF >= 2 && ($1 in wanted) {
                path = $1
                gsub(/[\\"]/, "", path)
                gsub(/[[:cntrl:]]/, "", path)
                printf "%s{\"path\":\"%s\",\"bytes\":%s}", (count++ ? "," : ""), path, ($2 ~ /^[0-9]+$/ ? $2 : "null")
            }
        ' <(disk_watch_paths) "$cache"
    )"
    [ -n "$items" ] || return 0

    printf '{"items":[%s],"measuredAt":"%s"' "$items" "$(date -u -d "@$measured" +%Y-%m-%dT%H:%M:%SZ)"

    # 内訳バーの分母。最初の場所が載っているファイルシステムで取る（場所ごとにマウントが違っても1本で描くため）
    first_path="$(disk_watch_paths | head -n 1)" || true
    disk_fields="$(df -B1 -P "$first_path" 2>/dev/null | awk 'NR == 2 { print $2, $3 }')" || disk_fields=""
    [ -z "$disk_fields" ] || printf ',"disk":%s' "$(usage_json "${disk_fields##* }" "${disk_fields%% *}")"
    printf '}'
}

# センサーの最大件数。ダッシュボード側の上限と合わせる
MAX_SENSORS=10

# epoch秒をISO 8601へ直す。空・0（記録なし）・数字以外は何も出さない
epoch_to_iso8601() {
    case "${1:-}" in
        "" | 0 | *[!0-9]*) return 0 ;;
    esac
    date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || true
}

# センサーごとの取得状況（#581）。取得スクリプト（pi0w_260719 の switchbot_to_myroom.py）が書いた
# 状態ファイルを読むだけで、BLE にもセンサーにも触れない。
# Pi Zero W の SwitchBot 取得は、片方のセンサーだけ見つからなくても終了コード0で終わる（部分成功）。
# 定期ジョブの結果では片方の停止に気づけないため、センサー単位の最終成功時刻を別に送る。
# 判定（何分で停止とみなすか）はダッシュボード側で行い、ここでは時刻を運ぶだけにする。
collect_sensors() {
    local first=1 count=0 name attempt success result
    [ -n "$SENSOR_STATUS_FILE" ] || return 0

    # 取得スクリプトがまだ一度も書いていない・権限で読めない。0件（正常）と取り違えないよう区別して送る
    if [ ! -r "$SENSOR_STATUS_FILE" ]; then
        printf '{"available":false,"items":[]}'
        return 0
    fi

    printf '{"available":true,"items":['
    while IFS=$'\t' read -r name attempt success result; do
        [ -n "$name" ] || continue
        [ "$count" -lt "$MAX_SENSORS" ] || break
        count=$((count + 1))

        attempt="$(epoch_to_iso8601 "$attempt")"
        success="$(epoch_to_iso8601 "$success")"

        [ "$first" -eq 1 ] || printf ','
        first=0
        printf '{"name":"%s"' "$(json_escape "$name")"
        [ -z "$attempt" ] || printf ',"lastAttemptAt":"%s"' "$attempt"
        [ -z "$success" ] || printf ',"lastSuccessAt":"%s"' "$success"
        case "$result" in "" | -) ;; *) printf ',"lastResult":"%s"' "$(json_escape "$result")" ;; esac
        printf '}'
    done <"$SENSOR_STATUS_FILE"
    printf ']}'
}

# 再起動待ちと未適用の更新。いずれもファイルを見るだけで、apt を毎分叩いたりはしない
collect_maintenance() {
    local reboot="false" updates="" security=""

    [ -f /var/run/reboot-required ] && reboot="true"

    # update-notifier-common が定期的に書き出すファイルを読むだけにする。
    # apt-check を毎分呼ぶとCPUを1.5秒ほど使うが、この値は1日に数回しか変わらないため割に合わない。
    # ESM（有償のサポート延長）の行は、契約していなければ適用できない件数なので数えない
    if [ -r /var/lib/update-notifier/updates-available ]; then
        read -r updates security < <(awk '
            /ESM/ { next }
            !updates && /^[0-9]+/ { updates = $1 }
            !security && /security|セキュリティ/ {
                match($0, /[0-9]+/)
                if (RSTART) security = substr($0, RSTART, RLENGTH)
            }
            END { printf "%d %d", updates, security }
        ' /var/lib/update-notifier/updates-available)
    fi

    printf '{"rebootRequired":%s' "$reboot"
    [ -z "$updates" ] || printf ',"updatesAvailable":%d' "$updates"
    [ -z "$security" ] || printf ',"securityUpdatesAvailable":%d' "$security"
    printf '}'
}

collect_sessions() {
    local count users first=1 user
    count="$(who 2>/dev/null | wc -l)"
    users="$(who 2>/dev/null | awk '{ print $1 }' | sort -u)"

    printf '{"count":%d,"users":[' "$count"
    while IFS= read -r user; do
        [ -n "$user" ] || continue
        [ "$first" -eq 1 ] || printf ','
        first=0
        printf '"%s"' "$(json_escape "$user")"
    done < <(printf '%s\n' "$users")
    printf ']}'
}

# tmuxのセッション一覧。
#
# DeskMiniはClaude Codeの作業セッションを常駐させるホストで、リポジトリをまたいだセッションが
# 同じ tmux ls に並ぶ。いま何が動いているかが見えないと、二重起動や放置セッションに気づけない。
#
# 動いているかどうかはアタッチの有無では判断できない。デタッチしたまま裏でclaudeが走っているのが
# 普通の使い方で、それを「待機中」と読んでしまうと一覧の意味がなくなる。
# そのため各ペインの実行コマンドを見て、シェル以外が動いていれば稼働中として送る。
#
# ソケットはユーザーごとに <ソケット置き場>/tmux-<UID>/ にあり、rootで `tmux ls` を叩いても
# root自身のサーバーしか見えない。そのためソケットを列挙して -S で個別に問い合わせる。
# ソケットのディレクトリは 0700 でユーザー所有だが、rootはDACを迂回できるため読める。
# （systemdユニットで PrivateTmp=no にしているのは、ここで実ホストの /tmp を見るため）

# 1ソケット分のセッションを「1行1セッション」のTSVにまとめる。
#
# ペイン側の情報（実行コマンド・作業ディレクトリ）はセッション単位に畳んでから返す。
# 一覧と畳み込みを2回の tmux 呼び出しで済ませるため、両方の出力を1つのawkに流し込み、
# 行頭の P / S で区別している。
#
# **最終活動には `#{window_activity}` を使う。`#{session_activity}` ではない**（#72）。
# `session_activity` が動くのはクライアントの操作（アタッチ・キー入力）で、ペインの出力では
# 更新されない。デタッチしたまま裏でclaudeが走っているのが常態のこのホストでは、
# 実測で `session_activity` が `session_created` のまま数時間止まり、画面が動き続けている
# セッションまで「60秒以上 画面が止まっている＝入力待ち」と読まれていた。
# ウィンドウ側の活動時刻はペインの出力で更新されるため、こちらを取る（両者の新しい方を採る）。
tmux_sessions_tsv() {
    local socket="$1" home="$2" tab
    tab="$(printf '\t')"

    {
        # window_activity をコマンド・パスより前に置く。パスに区切り文字が紛れても
        # 時刻の桁がずれないようにするため
        tmux -S "$socket" list-panes -a \
            -F "P${tab}#{session_name}${tab}#{window_active}#{pane_active}${tab}#{window_activity}${tab}#{pane_current_command}${tab}#{pane_current_path}" \
            2> /dev/null || true
        tmux -S "$socket" list-sessions \
            -F "S${tab}#{session_name}${tab}#{session_windows}${tab}#{session_created}${tab}#{session_attached}${tab}#{session_activity}" \
            2> /dev/null || true
    } | awk -F'\t' -v home="$home" -v shells="$TMUX_SHELL_COMMANDS" -v max_commands="$MAX_TMUX_COMMANDS" '
        BEGIN {
            split(shells, shell_list, " ")
            for (i in shell_list) is_shell[shell_list[i]] = 1
            # 区切りにタブを使うと、実行中コマンドが空のセッションで read が
            # 空フィールドを詰めてしまう（タブはIFSの空白文字扱い）。空白でない制御文字を使う
            separator = sprintf("%c", 31)
        }
        $1 == "P" {
            session = $2
            if (!is_shell[$5]) {
                busy[session] = 1
                if (!seen[session "\t" $5] && command_count[session] < max_commands) {
                    seen[session "\t" $5] = 1
                    commands[session] = (commands[session] == "" ? $5 : commands[session] "," $5)
                    command_count[session]++
                }
            }
            # セッションに窓が複数あれば、いちばん新しい活動を採る
            if ($4 + 0 > activity[session]) activity[session] = $4 + 0
            # 出すのはアクティブなウィンドウのアクティブなペイン（＝いま見えている場所）だけ
            if ($3 == "11") path[session] = $6
            next
        }
        $1 == "S" {
            session = $2
            directory = path[session]
            if (home != "" && index(directory, home) == 1) directory = "~" substr(directory, length(home) + 1)
            # 窓の活動（＝画面の動き）とセッションの活動（＝クライアントの操作）の新しい方を最終活動とする
            last_activity = activity[session]
            if ($6 + 0 > last_activity) last_activity = $6 + 0
            printf "%s%s%s%s%s%s%s%s%s%s%s%s%s%s%s\n", \
                session, separator, $3, separator, $4, separator, $5, separator, last_activity, separator, \
                (busy[session] ? 1 : 0), separator, commands[session], separator, directory
        }
    '
}

# issue-deckが残したセッションの状態を読む（#59）。
#
# 「なぜこのセッションが畳まれずに残っているのか」はtmuxのメタデータからは分からず、
# これまでホストのjournaldを読むしか手が無かった。回収スクリプトは毎分すべてのセッションを
# 判定して理由を持っているが、同じ理由が続く間はログに出さない（同じ行でjournaldが埋まるため）。
#
# 書式は issue-deck の scripts/lib/session-state.sh が持つ1行テキストで、jqを要さずに読める。
# **issue-deck側が置き場を変えたら、この項目が出なくなるだけで送信そのものは壊れない。**
#
# 読んだ値は STATE_* に入れる。呼び出し元は collect_tmux のループの中で、同じシェルにいる。
STATE_HOLD_REASON=""
STATE_HOLD_AT=""
STATE_EVENT_NAME=""
STATE_EVENT_AT=""
STATE_REPOSITORY=""
STATE_ISSUE=""

read_session_state() {
    local session="$1" home="$2" dir file line value

    STATE_HOLD_REASON=""
    STATE_HOLD_AT=""
    STATE_EVENT_NAME=""
    STATE_EVENT_AT=""
    STATE_REPOSITORY=""
    STATE_ISSUE=""

    [ -n "$home" ] || return 0

    # **セッション名を検査してからパスに繋ぐ。** 名前はtmuxから読んだ値がそのまま来ており、
    # 人が手で立てたセッションも混ざる。`../` を含む名前を通すと状態ファイル以外を読みに行ける。
    # 規則は issue-deck の session_state_name_ok と同じ
    case "$session" in
        [A-Za-z0-9]*) ;;
        *) return 0 ;;
    esac
    case "$session" in
        *[!A-Za-z0-9_.-]*) return 0 ;;
    esac

    dir="$home/$SESSION_STATE_SUBDIR"

    # 畳まない理由。**mtimeは「最後に判定した時刻」ではなく「その理由になった時刻」。**
    # 回収スクリプトは理由が変わったときだけ書き直すため、同じ理由が続いた期間が読める
    file="$dir/$session.reason"
    if [ -f "$file" ]; then
        STATE_HOLD_REASON="$(head -1 "$file" 2> /dev/null || true)"
        value="$(stat -c %Y "$file" 2> /dev/null || true)"
        if [ "${value:-0}" -gt 0 ] 2> /dev/null; then
            STATE_HOLD_AT="$(date -u -d "@$value" +%Y-%m-%dT%H:%M:%SZ)"
        fi
    fi

    # Claude Codeのフックが記録した最後のイベント。`<epoch> <イベント名>` の1行
    file="$dir/$session.event"
    if [ -f "$file" ]; then
        line="$(head -1 "$file" 2> /dev/null || true)"
        case "$line" in
            *" "*)
                value="${line%% *}"
                if [ "${value:-0}" -gt 0 ] 2> /dev/null; then
                    STATE_EVENT_AT="$(date -u -d "@$value" +%Y-%m-%dT%H:%M:%SZ)"
                    STATE_EVENT_NAME="${line#* }"
                fi
                ;;
        esac
    fi

    # 対応するIssue。画面からIssueへ飛べるようにする
    file="$dir/$session.session"
    if [ -f "$file" ]; then
        STATE_REPOSITORY="$(sed -n 's/^repository=//p' "$file" 2> /dev/null | head -1)"
        value="$(sed -n 's/^issue=//p' "$file" 2> /dev/null | head -1)"
        case "${value:-}" in
            "" | *[!0-9]*) ;;
            *) STATE_ISSUE="$value" ;;
        esac
    fi
}

# 出力は2行。1行目がセッションのJSON配列、2行目が上限で切る前の総数。
# コマンド置換は subshell で走りグローバル変数を持ち帰れないため、総数も標準出力に載せる。
collect_tmux() {
    local dir socket uid user home count=0 total=0
    local name windows created attached activity busy commands directory
    local attached_json busy_json first_command pane_command
    local command_list

    # tmuxが入っていないホストでは項目ごと送らない（0件との区別をダッシュボード側で付けるため）
    command -v tmux > /dev/null 2>&1 || return 0

    printf '['
    for dir in "$TMUX_SOCKET_ROOT"/tmux-*; do
        [ -d "$dir" ] || continue

        uid="${dir##*/tmux-}"
        case "$uid" in "" | *[!0-9]*) continue ;; esac
        user="$(getent passwd "$uid" 2> /dev/null | cut -d: -f1)"
        home="$(getent passwd "$uid" 2> /dev/null | cut -d: -f6)"
        [ -n "$user" ] || user="uid:$uid"

        for socket in "$dir"/*; do
            [ -S "$socket" ] || continue

            # サーバーが落ちた後のソケットが残っていることがあるため、失敗は無視して次へ
            while IFS=$'\x1f' read -r name windows created attached activity busy commands directory; do
                [ -n "$name" ] || continue

                # 上限を超えた分は送らないが、総数には数える。
                # 「20件しか出ていないのは上限のせいなのか、本当に20件なのか」が
                # 画面から分からないと、セッションが積み上がっていることに気づけない
                total=$((total + 1))
                [ "$count" -lt "$MAX_TMUX_SESSIONS" ] || continue

                read_session_state "$name" "$home"

                [ "$count" -eq 0 ] || printf ','
                count=$((count + 1))

                if [ "${attached:-0}" -gt 0 ] 2> /dev/null; then
                    attached_json=true
                else
                    attached_json=false
                fi

                if [ "${busy:-0}" = "1" ]; then
                    busy_json=true
                else
                    busy_json=false
                fi

                printf '{"name":"%s","windows":%d,"attached":%s,"busy":%s,"user":"%s"' \
                    "$(json_escape "$name")" "${windows:-0}" "$attached_json" "$busy_json" \
                    "$(json_escape "$user")"

                if [ -n "$commands" ]; then
                    IFS=',' read -r -a command_list < <(printf '%s\n' "$commands")
                    printf ',"commands":['
                    first_command=1
                    for pane_command in "${command_list[@]}"; do
                        [ -n "$pane_command" ] || continue
                        [ "$first_command" -eq 1 ] || printf ','
                        first_command=0
                        printf '"%s"' "$(json_escape "$pane_command")"
                    done
                    printf ']'
                fi

                if [ -n "$directory" ]; then
                    printf ',"path":"%s"' "$(json_escape "$directory")"
                fi

                if [ "${created:-0}" -gt 0 ] 2> /dev/null; then
                    printf ',"createdAt":"%s"' "$(date -u -d "@$created" +%Y-%m-%dT%H:%M:%SZ)"
                fi

                # 放置セッションの判定に使う。世代の古いtmuxでは数値で返らないことがあり、その場合は送らない
                if [ "${activity:-0}" -gt 0 ] 2> /dev/null; then
                    printf ',"lastActivityAt":"%s"' "$(date -u -d "@$activity" +%Y-%m-%dT%H:%M:%SZ)"
                fi

                # issue-deckの回収が残した判断（#59）。手で立てたセッションには何も無い
                if [ -n "$STATE_HOLD_REASON" ]; then
                    printf ',"holdReason":"%s"' "$(json_escape "$STATE_HOLD_REASON")"
                    [ -z "$STATE_HOLD_AT" ] || printf ',"holdReasonAt":"%s"' "$STATE_HOLD_AT"
                fi
                if [ -n "$STATE_EVENT_NAME" ]; then
                    printf ',"lastEventName":"%s","lastEventAt":"%s"' \
                        "$(json_escape "$STATE_EVENT_NAME")" "$STATE_EVENT_AT"
                fi
                if [ -n "$STATE_REPOSITORY" ] && [ -n "$STATE_ISSUE" ]; then
                    printf ',"issueRepository":"%s","issueNumber":%d' \
                        "$(json_escape "$STATE_REPOSITORY")" "$STATE_ISSUE"
                fi

                printf '}'
            done < <(tmux_sessions_tsv "$socket" "$home")
        done
    done
    printf ']\n%d' "$total"
}

# CPU温度は thermal_zone → hwmon の順に探す。
#
# **`/sys/class/thermal` を持たないマシンがある**（#101）。DeskMini（AMD Athlon 200GE）では
# `k10temp` が hwmon にしか登録せず、`/sys/class/thermal` には `cooling_device*` しか無い。
# thermal_zone だけを見ていたため、DeskMiniのカードにだけ温度が出ていなかった。
#
# thermal_zone を持つVPS側は先に当たるため、従来と同じ経路のまま。

# パッケージ温度らしいゾーンを優先して1つだけ拾う（ミリ℃）
thermal_zone_temp_milli() {
    local zone type preferred=""
    for zone in /sys/class/thermal/thermal_zone*; do
        [ -r "$zone/temp" ] || continue
        type="$(cat "$zone/type" 2>/dev/null || true)"
        case "$type" in
            x86_pkg_temp | coretemp | k10temp | cpu-thermal | acpitz)
                preferred="$zone"
                break
                ;;
        esac
        [ -n "$preferred" ] || preferred="$zone"
    done

    [ -n "$preferred" ] || return 0
    cat "$preferred/temp" 2>/dev/null || true
}

# hwmon の `name` から見たCPU温度センサーの優先順位。小さいほど優先し、0は対象外。
#
# **番号（hwmon0・hwmon1…）は検出順であってセンサーの種類を表さない。** DeskMiniでは hwmon1 が
# 内蔵GPU（amdgpu）で、番号だけで選ぶとGPU温度をCPU温度として送ってしまう。必ず name を見る。
hwmon_rank() {
    case "$1" in
        k10temp | zenpower | coretemp) printf '1' ;;             # CPUダイの温度（AMD / Intel）
        cpu_thermal | cpu-thermal | soc_thermal) printf '2' ;;    # ARM系SoC
        acpitz) printf '3' ;;                                     # 筐体温度。CPUそのものではないが無いよりまし
        *) printf '0' ;;                                          # amdgpu・nvme・iwlwifi 等。CPU温度ではない
    esac
}

# 1つの hwmon ディレクトリからCPU温度の入力を選んで読む（ミリ℃）。
#
# `temp*_label` が Tctl / Tdie / Package id 0 のものを優先する。coretemp はコアごとの
# `temp2_input` 以降も持っており、ラベルを見ないとパッケージ温度を選べない。
# ラベルが無いドライバ（k10temp も世代によっては持たない）では最初に読める入力を使う。
hwmon_dir_temp_milli() {
    local dir="$1" input label
    for input in "$dir"/temp*_input; do
        [ -r "$input" ] || continue
        label="$(cat "${input%_input}_label" 2>/dev/null || true)"
        case "$label" in
            Tctl | Tdie | "Package id 0")
                cat "$input" 2>/dev/null || true
                return 0
                ;;
        esac
    done

    for input in "$dir"/temp*_input; do
        [ -r "$input" ] || continue
        cat "$input" 2>/dev/null || true
        return 0
    done
}

# hwmon 全体から、いちばん確からしいCPU温度センサーを1つ選んで読む（ミリ℃）
hwmon_temp_milli() {
    local dir name rank best="" best_rank=0
    for dir in /sys/class/hwmon/hwmon*; do
        [ -d "$dir" ] || continue
        name="$(cat "$dir/name" 2>/dev/null || true)"
        [ -n "$name" ] || continue
        rank="$(hwmon_rank "$name")"
        [ "$rank" -gt 0 ] || continue
        if [ "$best_rank" -eq 0 ] || [ "$rank" -lt "$best_rank" ]; then
            best="$dir"
            best_rank="$rank"
        fi
    done

    [ -n "$best" ] || return 0
    hwmon_dir_temp_milli "$best"
}

collect_temperature() {
    local milli
    milli="$(thermal_zone_temp_milli)"
    [ -n "$milli" ] || milli="$(hwmon_temp_milli)"

    # 読めた値が整数のミリ℃であることだけ確かめる。空の入力やエラー文字列をそのまま
    # JSONへ載せると、ペイロード全体が壊れて受信側で400になる
    case "$milli" in
        "" | *[!0-9]*) return 0 ;;
    esac

    awk -v milli="$milli" 'BEGIN { printf "%.1f", milli / 1000 }'
}

os_name() {
    if [ -r /etc/os-release ]; then
        # shellcheck disable=SC1091
        . /etc/os-release
        printf '%s' "${PRETTY_NAME:-${NAME:-Linux}}"
    else
        printf 'Linux'
    fi
}

build_payload() {
    local swap temperature tmux_output tmux_sessions tmux_total timers apps disk_watch sensors cleanup apt_upgrade reboot cpu_model cpu_threads antigravity
    collect_samples
    swap="$(collect_swap)"
    temperature="$(collect_temperature)"

    # collect_tmux は「1行目がJSON配列・2行目が総数」を返す。JSONに改行は入らないため行で切れる。
    # tmuxが入っていないホストでは何も返らず、両方とも空になる
    tmux_output="$(collect_tmux)"
    tmux_sessions="${tmux_output%%$'\n'*}"
    tmux_total="${tmux_output#*$'\n'}"

    # HOST_STATS_TIMERS 未設定のホストでは空になり、項目ごと送らない
    timers="$(collect_timers)"

    # HOST_STATS_APPS_ROOT 未設定のホストでは空になり、項目ごと送らない
    apps="$(collect_apps)"

    # HOST_STATS_DISK_WATCH_PATHS 未設定・未計測のホストでは空になり、項目ごと送らない
    disk_watch="$(collect_disk_watch)"

    sensors="$(collect_sensors)"
    # 利用者が書いた内容はサイズと項目を検査し、必要な値だけを送る。
    antigravity=""
    if [ -n "$ANTIGRAVITY_STATUS_FILE" ]; then
        antigravity="$(python3 -c '
import json, os, stat, sys
fd = os.open(sys.argv[1], os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
assert stat.S_ISREG(os.fstat(fd).st_mode)
data = os.read(fd, 16001)
assert len(data) <= 16000
value = json.loads(data)
assert isinstance(value, dict) and isinstance(value.get("observedAt"), str)
assert value.get("status") in ("ok", "error") and isinstance(value.get("windows"), list)
assert len(value["windows"]) <= 30
windows = []
for item in value["windows"]:
    assert isinstance(item, dict)
    assert all(isinstance(item.get(k), str) and 0 < len(item[k]) <= 120 for k in ("group", "window"))
    reset = item.get("resetsAt")
    assert reset is None or (isinstance(reset, str) and 0 < len(reset) <= 120)
    assert isinstance(item.get("remaining"), (int, float)) and not isinstance(item["remaining"], bool) and 0 <= item["remaining"] <= 1
    windows.append({"group": item["group"], "window": item["window"], "remaining": item["remaining"], "resetsAt": reset})
out = json.dumps({"observedAt": value["observedAt"][:120], "status": value["status"], "windows": windows}, separators=(",", ":"), ensure_ascii=True)
assert len(out) <= 16000
print(out)
' "$ANTIGRAVITY_STATUS_FILE" 2>/dev/null || true)"
        [ -n "$antigravity" ] || antigravity="{\"observedAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"status\":\"error\",\"windows\":[]}"
    fi

    # HOST_STATS_CLEANUP_TARGETS 未設定のホストでは空になり、項目ごと送らない（#657）
    cleanup="$(collect_cleanup)"

    # HOST_STATS_APT_UPGRADE を有効にしていないホストでは空になり、項目ごと送らない（#722）
    apt_upgrade="$(collect_apt_upgrade)"

    # HOST_STATS_REBOOT を有効にしていないホストでは空になり、項目ごと送らない（#746）
    reboot="$(collect_reboot)"

    printf '{'
    printf '"version":%d,' "$PAYLOAD_VERSION"
    printf '"id":"%s",' "$(json_escape "$HOST_ID")"
    printf '"label":"%s",' "$(json_escape "$HOST_LABEL")"
    printf '"hostname":"%s",' "$(json_escape "$HOSTNAME_VALUE")"
    printf '"os":"%s",' "$(json_escape "$(os_name)")"
    printf '"kernel":"%s",' "$(json_escape "$(uname -r)")"
    printf '"collectedAt":"%s",' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '"cpuPercent":%s,' "$CPU_PERCENT"
    cpu_model="$(collect_cpu_model)"
    [ -z "$cpu_model" ] || printf '"cpuModel":"%s",' "$(json_escape "$cpu_model")"
    cpu_threads="$(nproc 2>/dev/null || true)"
    case "$cpu_threads" in "" | *[!0-9]*) ;; *) printf '"cpuThreads":%d,' "$cpu_threads" ;; esac
    printf '"memory":%s,' "$(collect_memory)"
    [ -z "$swap" ] || printf '"swap":%s,' "$swap"
    printf '"disks":%s,' "$(collect_disks)"
    printf '"loadAverage":[%s],' "$(awk '{ printf "%s,%s,%s", $1, $2, $3 }' /proc/loadavg)"
    printf '"uptimeSeconds":%d,' "$(awk '{ printf "%d", $1 }' /proc/uptime)"
    [ -z "$temperature" ] || printf '"temperatureCelsius":%s,' "$temperature"
    printf '"network":%s,' "$NETWORK_JSON"
    printf '"diskIo":%s,' "$DISK_IO_JSON"
    printf '"topProcesses":%s,' "$(top_processes_json -pcpu 2)"
    printf '"topMemoryProcesses":%s,' "$(top_processes_json -rss 3)"
    printf '"maintenance":%s,' "$(collect_maintenance)"
    printf '"sessions":%s,' "$(collect_sessions)"
    [ -z "$tmux_sessions" ] || printf '"tmuxSessions":%s,' "$tmux_sessions"
    [ -z "$tmux_sessions" ] || printf '"tmuxSessionTotal":%d,' "$tmux_total"
    [ -z "$apps" ] || printf '"apps":%s,' "$apps"
    [ -z "$disk_watch" ] || printf '"diskWatch":%s,' "$disk_watch"
    [ -z "$cleanup" ] || printf '"cleanup":%s,' "$cleanup"
    [ -z "$apt_upgrade" ] || printf '"aptUpgrade":%s,' "$apt_upgrade"
    [ -z "$reboot" ] || printf '"reboot":%s,' "$reboot"
    printf '"services":%s' "$(collect_services)"
    [ -z "$timers" ] || printf ',"timers":%s' "$timers"
    [ -z "$sensors" ] || printf ',"sensors":%s' "$sensors"
    [ -z "$antigravity" ] || printf ',"antigravity":%s' "$antigravity"
    printf '}'
}

# ダッシュボードから頼まれた tmux セッションを閉じる（#409）。
#
# ダッシュボードへは送るだけで、こちらへ指示を出す経路が無いため、POSTの応答に載った
# "closeSessions":["<ユーザー>|<セッション名>", ...] を読む。閉じたかどうかは報告せず、
# 次回の送信でセッションが一覧から消えていれば、ダッシュボードが完了とみなす。
#
# **このエージェントは root で動くため、受け取った文字列をそのまま使わない。**
# jq を要さず grep で取り出す代わりに、名前として許す文字だけに合うものしか拾わない
# （ダッシュボード側の検査と同じ規則。先頭が - や . の名前は tmux のオプション・特殊指定に読まれうる）。
# さらに、いま実際にそのユーザーのソケットに存在するセッションだけを、`=` 付きの完全一致で閉じる。
close_requested_sessions() {
    local body="$1" list entry user name dir uid socket_user socket
    local user_re='[A-Za-z0-9_][A-Za-z0-9._:-]{0,63}'
    local name_re='[A-Za-z0-9_][A-Za-z0-9._-]{0,127}'

    command -v tmux > /dev/null 2>&1 || return 0

    list="$(printf '%s' "$body" | grep -oE '"closeSessions":\[[^]]*\]' | head -n 1 || true)"
    [ -n "$list" ] || return 0

    while IFS= read -r entry; do
        entry="${entry//\"/}"
        user="${entry%%|*}"
        name="${entry#*|}"

        for dir in "$TMUX_SOCKET_ROOT"/tmux-*; do
            [ -d "$dir" ] || continue
            uid="${dir##*/tmux-}"
            case "$uid" in "" | *[!0-9]*) continue ;; esac
            socket_user="$(getent passwd "$uid" 2> /dev/null | cut -d: -f1)"
            [ -n "$socket_user" ] || socket_user="uid:$uid"
            [ "$socket_user" = "$user" ] || continue

            for socket in "$dir"/*; do
                [ -S "$socket" ] || continue
                tmux -S "$socket" has-session -t "=$name" 2> /dev/null || continue
                if tmux -S "$socket" kill-session -t "=$name" 2> /dev/null; then
                    echo "tmux セッションを閉じました: ${user}/${name}" >&2
                fi
            done
        done
    done < <(printf '%s' "$list" | grep -oE "\"${user_re}\|${name_re}\"")
}

# 放置セッションをまとめて閉じる（#657）。応答の "closeStale":<依頼時刻> を読む。
#
# セッション単位の依頼（上）は、送信した一覧（先頭 MAX_TMUX_SESSIONS 件）に載ったものしか指せない。
# 一覧の外にある放置セッションも閉じられるよう、こちらはセッションを指さず、**全件をここで見て**
# 放置のものだけを閉じる。放置の規則はダッシュボードの `isStaleTmuxSession`
# （src/lib/host-stats/tmux.ts）と同じ: デタッチ・ペインでシェル以外が動いていない・最終活動（無ければ作成）から
# TMUX_STALE_SECONDS 以上。時刻が読めないセッションは放置と見なさない。
#
# 依頼時刻は数字だけを受け取り、処理した時刻を状態ファイルへ残して同じ依頼を二度やらない
# （依頼は数分生きるため、毎分の応答に載り続ける。二度目に閉じると、その間に放置になったものまで消える）。
# root で動くため、閉じるのは名前の規則に合うものだけを `=` 付きの完全一致で行う。
TMUX_STALE_SECONDS=86400

close_stale_sessions() {
    local body="$1" requested handled_file handled now dir uid user home socket
    local name windows created attached activity busy commands directory last closed
    local name_re='^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$'

    command -v tmux > /dev/null 2>&1 || return 0

    requested="$(printf '%s' "$body" | grep -oE '"closeStale":[0-9]{1,16}' | head -n 1 | cut -d: -f2 || true)"
    [ -n "$requested" ] || return 0

    handled_file="$APP_DISK_CACHE_DIR/close-stale-handled"
    handled="$(cat "$handled_file" 2> /dev/null || true)"
    [ "$handled" != "$requested" ] || return 0

    now="$(date +%s)"
    closed=0

    for dir in "$TMUX_SOCKET_ROOT"/tmux-*; do
        [ -d "$dir" ] || continue
        uid="${dir##*/tmux-}"
        case "$uid" in "" | *[!0-9]*) continue ;; esac
        user="$(getent passwd "$uid" 2> /dev/null | cut -d: -f1)"
        home="$(getent passwd "$uid" 2> /dev/null | cut -d: -f6)"
        [ -n "$user" ] || user="uid:$uid"

        for socket in "$dir"/*; do
            [ -S "$socket" ] || continue

            while IFS=$'\x1f' read -r name windows created attached activity busy commands directory; do
                [[ "$name" =~ $name_re ]] || continue
                [ "${attached:-0}" = "0" ] || continue
                [ "${busy:-0}" != "1" ] || continue

                last="${activity:-0}"
                { [ "$last" -gt 0 ] 2> /dev/null; } || last="${created:-0}"
                { [ "$last" -gt 0 ] 2> /dev/null; } || continue
                [ $((now - last)) -ge "$TMUX_STALE_SECONDS" ] || continue

                if tmux -S "$socket" kill-session -t "=$name" 2> /dev/null; then
                    closed=$((closed + 1))
                    echo "放置 tmux セッションを閉じました: ${user}/${name}" >&2
                fi
            done < <(tmux_sessions_tsv "$socket" "$home")
        done
    done

    # 閉じ終えてから記録する（途中で落ちたら次の送信でやり直す）
    printf '%s' "$requested" > "$handled_file" 2> /dev/null || true
    echo "放置 tmux セッションを ${closed} 件閉じました" >&2
}

# ---------------------------------------------------------------------------
# ディスクの掃除（#657）
#
# ダッシュボードの「掃除」欄から、決まった対象だけを消す。流れは次のとおり。
#
#   1. 送信（root・毎分）: 応答の "cleanupRequests":["<対象>:<依頼時刻>", ...] を検査し、
#      依頼ファイル（CLEANUP_REQUEST_FILE）へ書くだけ。**ここでは消さない**
#      （送信ユニットは ProtectHome=read-only で、長い削除の間に送信が止まるとホスト停止と判定されるため）
#   2. ops-dashboard-host-stats-cleanup.path が依頼ファイルの変更で掃除ユニットを起こす
#   3. 掃除（`--cleanup`・**User=guchi**）: 対象ごとに消し、結果を CLEANUP_RESULT_FILE へ書く。
#      root で再帰削除すると、利用者が書き込める場所をシンボリックリンクへ差し替えられたときに
#      他人の所有物まで消しうるため、削除は必ず持ち主の権限で行う（#657 の計画レビュー）
#   4. 送信（root）が結果と見込み容量を "cleanup" として送り、ダッシュボードが依頼を完了にする
#
# **画面から渡るのは対象のIDだけで、消す場所と消し方はここに固定してある。**
# 対象を足すときは CLEANUP_IDS と src/lib/host-stats/cleanup-targets.ts を合わせる。
# tmux-stale（放置セッション）は上の close_stale_sessions（応答の "closeStale"）が閉じるため、ここでは何もしない。
# ---------------------------------------------------------------------------

CLEANUP_IDS="tmux-stale worktrees node-compile-cache npm-cache tmp-stale claude-scratch"

# 「古い」とみなす更新からの経過分（3日）
CLEANUP_STALE_MINUTES=4320

# 見込み容量の du に掛けてよい秒数（対象ごと）
CLEANUP_MEASURE_TIMEOUT="${HOST_STATS_CLEANUP_MEASURE_TIMEOUT:-600}"

# worktree の掃除（issue-deck の cleanup-worktrees.sh）に掛けてよい秒数
CLEANUP_WORKTREES_TIMEOUT="${HOST_STATS_CLEANUP_WORKTREES_TIMEOUT:-2400}"

cleanup_estimate_cache() {
    printf '%s/cleanup-estimate.tsv' "$APP_DISK_CACHE_DIR"
}

# 設定（HOST_STATS_CLEANUP_TARGETS）に書かれ、かつ知っている対象を CLEANUP_IDS の順に1行ずつ返す
cleanup_enabled_ids() {
    local id
    [ -n "$CLEANUP_TARGETS" ] && [ -n "$CLEANUP_USER" ] || return 0
    for id in $CLEANUP_IDS; do
        case ",${CLEANUP_TARGETS// /}," in *",$id,"*) printf '%s\n' "$id" ;; esac
    done
}

is_known_cleanup_id() {
    case " $CLEANUP_IDS " in *" $1 "*) return 0 ;; esac
    return 1
}

# 持ち主が user の実ディレクトリか（シンボリックリンクは通さない）
is_owned_dir() {
    [ -d "$1" ] && [ ! -L "$1" ] && [ "$(stat -c %U "$1" 2>/dev/null)" = "$2" ]
}

# root（ディレクトリ）直下の、user が持ち主で CLEANUP_STALE_MINUTES 以上更新の無いファイル・ディレクトリを
# NUL 区切りで返す。ディレクトリは中身のどれにも最近の更新が無く、ソケットを含まないものだけ
# （ディレクトリの mtime は中身の出入りでしか変わらず、常用のディレクトリでも古く見えるため。
# ソケットがあるのは tmux・ssh-agent など生きているものの置き場）。
# 残りの引数は find へそのまま渡す除外条件
stale_entries() {
    local root="$1" user="$2" entry
    shift 2
    find "$root" -xdev -mindepth 1 -maxdepth 1 -user "$user" \( -type f -o -type d \) "$@" \
        -mmin "+$CLEANUP_STALE_MINUTES" -print0 2>/dev/null |
        while IFS= read -r -d '' entry; do
            if [ -d "$entry" ]; then
                [ -z "$(find "$entry" -xdev \( -mmin "-$CLEANUP_STALE_MINUTES" -o -type s \) -print -quit 2>/dev/null)" ] ||
                    continue
            fi
            printf '%s\0' "$entry"
        done
}

# 対象ごとに消すものを NUL 区切りで返す。user・home・uid は消す側の持ち主
# （送信側の root が見込みを測るときは HOST_STATS_CLEANUP_USER、掃除ユニットでは自分自身）。
# worktree は issue-deck のスクリプトが判定するため、ここでは何も返さない
cleanup_candidates() {
    local id="$1" user="$2" home="$3" uid="$4" dir
    case "$id" in
        node-compile-cache)
            dir=/tmp/node-compile-cache
            is_owned_dir "$dir" "$user" || return 0
            find "$dir" -xdev -mindepth 1 -maxdepth 1 -print0 2>/dev/null
            ;;
        npm-cache)
            dir="$home/.npm/_cacache"
            is_owned_dir "$dir" "$user" || return 0
            printf '%s\0' "$dir"
            ;;
        tmp-stale)
            stale_entries /tmp "$user" \
                ! -name '.*' ! -name 'tmux-*' ! -name 'ssh-*' ! -name 'systemd-private-*' \
                ! -name 'snap-private-tmp' ! -name 'claude-*' ! -name 'node-compile-cache'
            ;;
        claude-scratch)
            dir="/tmp/claude-$uid"
            is_owned_dir "$dir" "$user" || return 0
            stale_entries "$dir" "$user"
            ;;
    esac
}

# `--measure-disk` から呼ぶ。対象ごとの見込み（バイト数・件数）をキャッシュへ書く。
# 1行目が計測時刻（epoch秒）、2行目以降が「対象<TAB>バイト数<TAB>件数」で、測らない値は - にする
measure_cleanup() {
    local cache tmp id home uid list bytes count output status
    [ -n "$(cleanup_enabled_ids)" ] || return 0

    home="$(getent passwd "$CLEANUP_USER" | cut -d: -f6)"
    uid="$(id -u "$CLEANUP_USER" 2>/dev/null)" || uid=""
    [[ -n "$home" && -n "$uid" ]] || { echo "HOST_STATS_CLEANUP_USER（${CLEANUP_USER}）が見つかりません" >&2; return 0; }

    cache="$(cleanup_estimate_cache)"
    mkdir -p "$APP_DISK_CACHE_DIR"
    tmp="$cache.tmp"
    list="$tmp.list"

    {
        date +%s
        while IFS= read -r id; do
            case "$id" in tmux-stale | worktrees) continue ;; esac
            cleanup_candidates "$id" "$CLEANUP_USER" "$home" "$uid" >"$list" || true
            count="$(tr -cd '\0' <"$list" | wc -c)"
            bytes=0
            if [ "$count" -gt 0 ]; then
                # 読めないファイルがあると du は非0で終わるが、読めた分の合計は出るのでそれを使う
                # （measure_disk_watch と同じ扱い）。124 は timeout で打ち切った（過小なので使わない）
                status=0
                output="$(low_priority timeout "$CLEANUP_MEASURE_TIMEOUT" du -csxB1 --files0-from="$list" 2>/dev/null)" || status=$?
                bytes="-"
                if [ "$status" -ne 124 ]; then
                    bytes="$(printf '%s\n' "$output" | awk '$2 == "total" { total = $1 } END { if (total != "") print total }')"
                    [ -n "$bytes" ] || bytes="-"
                fi
            fi
            # 中身ごと1つで消すもの（npm）や、中身の件数に意味の無いもの（コンパイルキャッシュ）は件数を送らない
            case "$id" in tmp-stale | claude-scratch) ;; *) count="-" ;; esac
            printf '%s\t%s\t%s\n' "$id" "$bytes" "$count"
        done < <(cleanup_enabled_ids)
    } >"$tmp"
    rm -f "$list"
    mv "$tmp" "$cache"
}

# 結果ファイルの1行（対象<TAB>依頼時刻<TAB>状態<TAB>開始<TAB>終了<TAB>解放バイト<TAB>件数<TAB>理由）を JSON にする
cleanup_run_json() {
    local requested="$1" status="$2" started="$3" finished="$4" freed="$5" count="$6" message="$7"
    printf '{"requestedAt":%s,"status":"%s"' "$requested" "$status"
    [ "$started" = "-" ] || printf ',"startedAt":"%s"' "$(epoch_to_iso8601 "$started")"
    [ "$finished" = "-" ] || printf ',"finishedAt":"%s"' "$(epoch_to_iso8601 "$finished")"
    [[ "$freed" =~ ^[0-9]+$ ]] && printf ',"freedBytes":%s' "$freed"
    [[ "$count" =~ ^[0-9]+$ ]] && printf ',"count":%s' "$count"
    [ "$message" = "-" ] || printf ',"message":"%s"' "$(json_escape "$message")"
    printf '}'
}

# 送るペイロードの "cleanup"。設定していないホストでは何も返さず、項目ごと送らない
collect_cleanup() {
    local estimate measured="" id first=1 bytes count line requested status started finished freed run_count message
    local -A est_bytes=() est_count=()
    [ -n "$(cleanup_enabled_ids)" ] || return 0

    estimate="$(cleanup_estimate_cache)"
    if [ -r "$estimate" ]; then
        measured="$(head -n 1 "$estimate" 2>/dev/null || true)"
        while IFS=$'\t' read -r id bytes count; do
            est_bytes["$id"]="$bytes"
            est_count["$id"]="$count"
        done < <(tail -n +2 "$estimate" 2>/dev/null)
    fi

    printf '{"targets":['
    while IFS= read -r id; do
        bytes="${est_bytes[$id]:-}"
        count="${est_count[$id]:-}"
        [ "$first" -eq 1 ] || printf ','
        first=0
        printf '{"id":"%s","bytes":%s,"count":%s' "$id" \
            "$([[ "$bytes" =~ ^[0-9]+$ ]] && printf '%s' "$bytes" || printf 'null')" \
            "$([[ "$count" =~ ^[0-9]+$ ]] && printf '%s' "$count" || printf 'null')"

        line="$(awk -F '\t' -v id="$id" '$1 == id { print; exit }' "$CLEANUP_RESULT_FILE" 2>/dev/null || true)"
        if [ -n "$line" ]; then
            IFS=$'\t' read -r _ requested status started finished freed run_count message < <(printf '%s\n' "$line")
            if [[ "$requested" =~ ^[0-9]{10,16}$ ]] && [[ "$status" =~ ^(running|ok|failed)$ ]]; then
                printf ',"lastRun":%s' "$(cleanup_run_json "$requested" "$status" "${started:--}" "${finished:--}" "${freed:--}" "${run_count:--}" "${message:--}")"
            fi
        fi
        printf '}'
    done < <(cleanup_enabled_ids)
    printf ']'
    [[ "$measured" =~ ^[0-9]+$ ]] && printf ',"measuredAt":"%s"' "$(epoch_to_iso8601 "$measured")"
    printf '}'
}

# 応答の "cleanupRequests" を検査し、依頼ファイルへ書く（送信側・root）。
# 書くのは「設定で有効にした対象」かつ「依頼時刻が数字だけ」のものだけ。依頼が無ければ触らない
# （書くたびに .path が掃除ユニットを起こすため）。ダッシュボードは実行が始まるまで毎回同じ依頼を返すので、
# 掃除ユニットが別の依頼で動いていて取りこぼしても、次の送信で書き直されて拾われる
queue_cleanup_requests() {
    local body="$1" list entry id requested lines=""
    [ -n "$(cleanup_enabled_ids)" ] || return 0

    list="$(printf '%s' "$body" | grep -oE '"cleanupRequests":\[[^]]*\]' | head -n 1 || true)"
    [ -n "$list" ] || return 0

    while IFS= read -r entry; do
        entry="${entry//\"/}"
        id="${entry%%:*}"
        requested="${entry#*:}"
        [ "$id" != "tmux-stale" ] || continue
        cleanup_enabled_ids | grep -qxF "$id" || continue
        lines+="${id}"$'\t'"${requested}"$'\n'
    done < <(printf '%s' "$list" | grep -oE '"[a-z-]{1,32}:[0-9]{10,16}"')

    [ -n "$lines" ] || return 0
    mkdir -p "$(dirname "$CLEANUP_REQUEST_FILE")"
    # mv で置き換えると .path（PathModified）が拾わないことがあるため、同じファイルへ書き込む
    printf '%s' "$lines" >"$CLEANUP_REQUEST_FILE"
    chmod 644 "$CLEANUP_REQUEST_FILE" 2>/dev/null || true
}

# 結果ファイルの対象の行を差し替える（掃除ユニット・持ち主の権限）
write_cleanup_result() {
    local id="$1" line="$2" tmp
    tmp="$CLEANUP_RESULT_FILE.tmp"
    {
        awk -F '\t' -v id="$id" '$1 != id' "$CLEANUP_RESULT_FILE" 2>/dev/null || true
        printf '%s\n' "$line"
    } >"$tmp"
    mv "$tmp" "$CLEANUP_RESULT_FILE"
}

# 対象のあるファイルシステムの空き（バイト）
free_bytes_of() {
    df -B1 -P "$1" 2>/dev/null | awk 'NR == 2 { print $4 }'
}

# 1つの対象を消す。標準出力へ「状態<TAB>件数<TAB>理由」を返す
run_cleanup_target() {
    local id="$1" user="$2" home="$3" uid="$4" list count script status=0
    case "$id" in
        worktrees)
            script="${HOST_STATS_CLEANUP_WORKTREES_SCRIPT:-$home/apps/issue-deck/scripts/cleanup-worktrees.sh}"
            if [ ! -x "$script" ]; then
                printf 'failed\t-\tissue-deck の掃除スクリプトが見つかりません\n'
                return 0
            fi
            # 判定（未コミット・未push・セッション稼働中）はスクリプトに任せる。出力はジャーナルへ
            timeout "$CLEANUP_WORKTREES_TIMEOUT" "$script" --all-repos --yes >&2 || status=$?
            case "$status" in
                0) printf 'ok\t-\t-\n' ;;
                124) printf 'failed\t-\t時間内に終わりませんでした\n' ;;
                *) printf 'failed\t-\t掃除スクリプトが失敗しました（終了コード %s）\n' "$status" ;;
            esac
            ;;
        *)
            list="$(mktemp)"
            cleanup_candidates "$id" "$user" "$home" "$uid" >"$list" || true
            count="$(tr -cd '\0' <"$list" | wc -c)"
            if [ "$count" -gt 0 ]; then
                # --one-file-system: 別のファイルシステムをまたいで消さない。rm はシンボリックリンクを辿らない
                xargs -0 -r rm -rf --one-file-system -- <"$list" 2>/dev/null || status=$?
            fi
            rm -f "$list"
            if [ "$status" -eq 0 ]; then
                printf 'ok\t%s\t-\n' "$count"
            else
                printf 'failed\t%s\t一部を削除できませんでした\n' "$count"
            fi
            ;;
    esac
}

# `--cleanup` の本体。掃除ユニット（User=guchi）から .path 経由で呼ばれる。
# 依頼ファイルの各行のうち、まだ結果の無いものだけを実行する
run_cleanup() {
    local user uid home id requested base before after freed started outcome status count message

    uid="$(id -u)"
    if [ "$uid" -eq 0 ]; then
        echo "root では掃除しません（掃除ユニットを User= 付きで動かしてください）" >&2
        return 1
    fi
    user="$(id -un)"
    home="${HOME:-$(getent passwd "$user" | cut -d: -f6)}"

    [ -r "$CLEANUP_REQUEST_FILE" ] || return 0
    mkdir -p "$(dirname "$CLEANUP_RESULT_FILE")"

    while IFS=$'\t' read -r id requested; do
        is_known_cleanup_id "$id" || continue
        [ "$id" != "tmux-stale" ] || continue
        [[ "$requested" =~ ^[0-9]{10,16}$ ]] || continue
        # 同じ依頼をもう実行した（実行中を含む）なら飛ばす
        awk -F '\t' -v id="$id" -v r="$requested" '$1 == id && $2 == r { found = 1 } END { exit !found }' \
            "$CLEANUP_RESULT_FILE" 2>/dev/null && continue

        case "$id" in npm-cache | worktrees) base="$home" ;; *) base=/tmp ;; esac
        started="$(date +%s)"
        write_cleanup_result "$id" "$(printf '%s\t%s\trunning\t%s\t-\t-\t-\t-' "$id" "$requested" "$started")"
        echo "掃除を始めます: ${id}（依頼 ${requested}）" >&2

        before="$(free_bytes_of "$base")"
        # 標準入力は依頼ファイルなので、掃除スクリプトに読ませない
        outcome="$(run_cleanup_target "$id" "$user" "$home" "$uid" </dev/null)"
        after="$(free_bytes_of "$base")"
        IFS=$'\t' read -r status count message < <(printf '%s\n' "$outcome")

        freed="-"
        if [[ "$before" =~ ^[0-9]+$ ]] && [[ "$after" =~ ^[0-9]+$ ]]; then
            freed=$((after > before ? after - before : 0))
        fi
        write_cleanup_result "$id" "$(printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s' \
            "$id" "$requested" "$status" "$started" "$(date +%s)" "$freed" "${count:--}" "${message:--}")"
        echo "掃除を終えました: ${id} ${status}（空きの増加 ${freed} バイト）" >&2
    done < <(cat "$CLEANUP_REQUEST_FILE" 2>/dev/null)
}

# ---------------------------------------------------------------------------
# システム更新（#722）
#
# ダッシュボードの「システム更新」欄から、apt の通常更新を適用する。流れは掃除（#657）と同じ。
#
#   1. 送信（root・毎分）: 更新できる一覧を送る。応答の "aptUpgradeRequest":<依頼時刻> を依頼ファイルへ書く
#      （送信ユニットは ProtectSystem=strict のため、ここでは apt を実行できない）
#   2. ops-dashboard-host-stats-apt.path が依頼ファイルの変更で更新ユニットを起こす
#   3. 更新（`--apt-upgrade`・root）: apt-get update → upgrade を実行し、結果を APT_RESULT_FILE へ書く
#   4. 送信が結果を "aptUpgrade.lastRun" として送り、ダッシュボードが依頼を完了にする
#
# **画面から渡るのは依頼時刻だけで、実行するコマンドはここに固定してある。** パッケージ名や
# オプションを応答から受け取る形にしないこと。`upgrade --with-new-pkgs` はパッケージを削除しない
# ---------------------------------------------------------------------------

# 送るパッケージの上限。ダッシュボード側の上限と合わせる
MAX_APT_PACKAGES=50

# 一覧を取り直すまでの秒数
APT_LIST_INTERVAL=3600

# これより古い依頼は実行しない（ユニットを後から手で起こしても、昔の依頼で更新が走らないように）
APT_REQUEST_MAX_AGE_SECONDS=3600

# apt-get の模擬実行の出力を、1行目が「総数<TAB>保留数」、以降が「名前<TAB>現在の版<TAB>次の版」にする
parse_apt_simulation() {
    awk -v max="$MAX_APT_PACKAGES" '
        $1 == "Inst" {
            total++
            if (total > max) next
            from = "-"; to = "-"; rest = $0
            if (match(rest, /^Inst [^ ]+ \[[^]]*\]/)) {
                from = substr(rest, RSTART, RLENGTH)
                sub(/^Inst [^ ]+ \[/, "", from); sub(/\]$/, "", from)
            }
            if (match(rest, /\([^ )]+/)) to = substr(rest, RSTART + 1, RLENGTH - 1)
            lines = lines $2 "\t" from "\t" to "\n"
        }
        / not upgraded\.$/ { held = $(NF - 2) }
        END { printf "%d\t%d\n%s", total, held, lines }
    '
}

# 一覧のキャッシュを必要なときだけ作り直す。apt のリストや dpkg の状態が変わった直後（更新の適用後を含む）と、
# APT_LIST_INTERVAL を過ぎたとき。`-s` は何も変更せず、ロックも取らない
refresh_apt_list() {
    local cache="$1" output mtime
    if [ -f "$cache" ]; then
        mtime="$(stat -c %Y "$cache" 2>/dev/null || echo 0)"
        if [ $(($(date +%s) - mtime)) -lt "$APT_LIST_INTERVAL" ] &&
            ! [ /var/lib/dpkg/status -nt "$cache" ] && ! [ /var/lib/apt/lists -nt "$cache" ]; then
            return 0
        fi
    fi

    mkdir -p "$APP_DISK_CACHE_DIR" 2>/dev/null || return 0
    # 失敗したら古い一覧を残さない（適用済みのパッケージを「更新できる」と出し続けないため）
    if ! output="$(LC_ALL=C apt-get -s upgrade --with-new-pkgs 2>/dev/null)"; then
        rm -f "$cache" 2>/dev/null || true
        return 0
    fi
    printf '%s\n' "$output" | parse_apt_simulation >"$cache.tmp" 2>/dev/null && mv "$cache.tmp" "$cache" || true
}

# 結果ファイル（依頼時刻<TAB>状態<TAB>開始<TAB>終了<TAB>更新数<TAB>保留数<TAB>理由）の1行を返す
read_apt_result() {
    head -n 1 "$APT_RESULT_FILE" 2>/dev/null || true
}

apt_last_run_json() {
    local line requested status started finished upgraded held message state
    line="$(read_apt_result)"
    [ -n "$line" ] || return 0

    # 「実行中」なのにユニットが動いていなければ、途中で止まっている（再起動・強制終了）。
    # 読んだ直後に終わった場合を取り違えないよう、止まっていたら読み直してから判断する
    if [[ "$line" == *$'\t'running$'\t'* ]]; then
        state="$(systemctl is-active "$APT_UNIT" 2>/dev/null || true)"
        case "$state" in
            active | activating) ;;
            *)
                line="$(read_apt_result)"
                line="${line/$'\t'running$'\t'/$'\t'interrupted$'\t'}"
                ;;
        esac
    fi

    IFS=$'\t' read -r requested status started finished upgraded held message < <(printf '%s\n' "$line")
    if [ "$status" = "interrupted" ]; then
        status="failed"
        message="更新が途中で止まりました"
    fi
    [[ "$requested" =~ ^[0-9]{10,16}$ ]] && [[ "$status" =~ ^(running|ok|failed)$ ]] || return 0

    printf '{"requestedAt":%s,"status":"%s"' "$requested" "$status"
    [[ "$started" =~ ^[0-9]+$ ]] && printf ',"startedAt":"%s"' "$(epoch_to_iso8601 "$started")"
    [[ "$finished" =~ ^[0-9]+$ ]] && printf ',"finishedAt":"%s"' "$(epoch_to_iso8601 "$finished")"
    [[ "$upgraded" =~ ^[0-9]+$ ]] && printf ',"upgraded":%s' "$upgraded"
    [[ "$held" =~ ^[0-9]+$ ]] && printf ',"held":%s' "$held"
    [ -z "$message" ] || [ "$message" = "-" ] || printf ',"message":"%s"' "$(json_escape "$message")"
    printf '}'
}

# 送るペイロードの "aptUpgrade"。有効にしていないホストでは何も返さず、項目ごと送らない
collect_apt_upgrade() {
    local cache total held name from to first=1 run
    [ "$APT_UPGRADE_ENABLED" = "1" ] && command -v apt-get >/dev/null 2>&1 || return 0

    cache="$APP_DISK_CACHE_DIR/apt-list.tsv"
    refresh_apt_list "$cache"

    # 一覧を作れなかったときは total を送らない（0件＝最新と取り違えさせない）
    printf '{"packages":['
    if [ -r "$cache" ]; then
        while IFS=$'\t' read -r name from to; do
            [ -n "$name" ] || continue
            [ "$first" -eq 1 ] || printf ','
            first=0
            printf '{"name":"%s","to":"%s"' "$(json_escape "${name:0:80}")" "$(json_escape "${to:0:64}")"
            [ "$from" = "-" ] || printf ',"from":"%s"' "$(json_escape "${from:0:64}")"
            printf '}'
        done < <(tail -n +2 "$cache")
    fi
    printf ']'
    if [ -r "$cache" ]; then
        IFS=$'\t' read -r total held < <(head -n 1 "$cache")
        printf ',"total":%d,"held":%d' "${total:-0}" "${held:-0}"
        printf ',"listedAt":"%s"' "$(epoch_to_iso8601 "$(stat -c %Y "$cache")")"
    fi
    run="$(apt_last_run_json)"
    [ -z "$run" ] || printf ',"lastRun":%s' "$run"
    printf '}'
}

# 応答の "aptUpgradeRequest" を依頼ファイルへ書く（送信側）。受け取るのは数字だけ
queue_apt_upgrade() {
    local body="$1" requested
    [ "$APT_UPGRADE_ENABLED" = "1" ] || return 0

    requested="$(printf '%s' "$body" | grep -oE '"aptUpgradeRequest":[0-9]{10,16}' | head -n 1 | cut -d: -f2 || true)"
    [ -n "$requested" ] || return 0

    mkdir -p "$(dirname "$APT_REQUEST_FILE")"
    # mv で置き換えると .path（PathModified）が拾わないことがあるため、同じファイルへ書き込む
    printf '%s\n' "$requested" >"$APT_REQUEST_FILE"
}

write_apt_result() {
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$@" >"$APT_RESULT_FILE.tmp"
    chmod 644 "$APT_RESULT_FILE.tmp"
    mv "$APT_RESULT_FILE.tmp" "$APT_RESULT_FILE"
}

# `--apt-upgrade` の本体。更新ユニット（root）から .path 経由で呼ばれる
run_apt_upgrade() {
    local requested started log status=0 summary upgraded="-" held="-" message="-" result="ok"

    requested="$(head -n 1 "$APT_REQUEST_FILE" 2>/dev/null || true)"
    [[ "$requested" =~ ^[0-9]{10,16}$ ]] || return 0
    # 同じ依頼をもう実行した（実行中を含む）なら何もしない
    [ "$(read_apt_result | cut -f1)" != "$requested" ] || return 0
    if [ $(($(date +%s) - requested / 1000)) -gt "$APT_REQUEST_MAX_AGE_SECONDS" ]; then
        echo "依頼が古いため実行しません（${requested}）" >&2
        return 0
    fi

    mkdir -p "$(dirname "$APT_RESULT_FILE")"
    log="$(dirname "$APT_RESULT_FILE")/last-run.log"
    started="$(date +%s)"
    write_apt_result "$requested" running "$started" - - - -
    echo "システム更新を始めます（依頼 ${requested}）" >&2

    export DEBIAN_FRONTEND=noninteractive LC_ALL=C
    {
        apt-get -o DPkg::Lock::Timeout=600 update &&
            apt-get -y -o DPkg::Lock::Timeout=600 \
                -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold \
                upgrade --with-new-pkgs
    } </dev/null 2>&1 | tee "$log" >&2 || status=$?

    # 例: 38 upgraded, 1 newly installed, 0 to remove and 2 not upgraded.
    summary="$(grep -E '^[0-9]+ upgraded, [0-9]+ newly installed' "$log" | tail -n 1 || true)"
    if [ -n "$summary" ]; then
        upgraded="$(printf '%s' "$summary" | awk '{ print $1 }')"
        held="$(printf '%s' "$summary" | awk '{ print $(NF - 2) }')"
    fi

    if [ "$status" -ne 0 ]; then
        result="failed"
        if grep -qE 'Could not get lock|Unable to acquire' "$log"; then
            message="別の apt が実行中でした"
        elif grep -q 'dpkg was interrupted' "$log"; then
            message="dpkg が中断されています（ホストで dpkg --configure -a が必要です）"
        else
            message="apt が失敗しました（終了コード ${status}）"
        fi
        # 失敗した回の件数は、適用できた数ではないので出さない
        upgraded="-"
        held="-"
    fi

    write_apt_result "$requested" "$result" "$started" "$(date +%s)" "$upgraded" "$held" "$message"
    echo "システム更新を終えました: ${result}" >&2
}

# ---------------------------------------------------------------------------
# 再起動（#746）
#
# ダッシュボードの「再起動」欄から、このホストを再起動する。流れはシステム更新（#722）と同じ。
#
#   1. 送信（root・毎分）: 条件の充足と前回の結果を送る。応答の "rebootRequest":<依頼時刻> と
#      "rebootMode":"auto"|"now" を受け取り、now か、auto で条件がそろっていれば依頼ファイルへ書く
#      （送信ユニットは ProtectSystem=strict・NoNewPrivileges のため、ここでは再起動しない）
#   2. ops-dashboard-host-stats-reboot.path が依頼ファイルの変更で再起動ユニットを起こす
#   3. 再起動（`--reboot`・root）: 依頼を確かめ直し、結果ファイルへ「再起動中」を書いてから
#      1分後の再起動を予約する（`shutdown -r +1`。その間の送信で画面が「再起動しています」になる）
#   4. 起動し直した後の送信が、起動時刻と結果ファイルから「再起動した」と送り、ダッシュボードが依頼を完了にする
#
# **画面から渡るのは依頼時刻と種類だけで、条件と実行するコマンドはここに固定してある。**
# 同じ依頼時刻では二度と再起動しない（結果ファイルの依頼時刻で判定）。起動直後に古い依頼が
# 残っていても再起動を繰り返さないための歯止めなので、外さないこと
# ---------------------------------------------------------------------------

# 送る要求元パッケージの上限。ダッシュボード側の上限と合わせる
MAX_REBOOT_PACKAGES=10

# 依頼ファイルを書いてから、再起動ユニットが受け取るまでに許す秒数。これより古い依頼では再起動しない
# （ユニットを後から手で起こしても、昔の依頼で再起動しないように）
REBOOT_REQUEST_MAX_AGE_SECONDS=300

# 「再起動中」のまま起動し直さなかったときに、失敗とみなすまでの秒数（shutdown -r +1 の1分＋停止にかかる時間）
REBOOT_STALL_SECONDS=900

# "HH:MM" を0時からの分にする。形が違えば何も出さない
clock_to_minutes() {
    [[ "${1:-}" =~ ^([01][0-9]|2[0-3]):([0-5][0-9])$ ]] || return 0
    printf '%d' $((10#${BASH_REMATCH[1]} * 60 + 10#${BASH_REMATCH[2]}))
}

# いまが許可時間帯の中か。日をまたぐ時間帯（23:00-02:00）も扱う。形が正しくなければ「外」
in_reboot_window() {
    local start end current
    start="$(clock_to_minutes "${REBOOT_WINDOW%%-*}")"
    end="$(clock_to_minutes "${REBOOT_WINDOW#*-}")"
    current="$(clock_to_minutes "$(TZ="$REBOOT_TZ" date +%H:%M)")"
    [ -n "$start" ] && [ -n "$end" ] && [ -n "$current" ] && [ "$start" -ne "$end" ] || return 1
    if [ "$start" -lt "$end" ]; then
        [ "$current" -ge "$start" ] && [ "$current" -lt "$end" ]
    else
        [ "$current" -ge "$start" ] || [ "$current" -lt "$end" ]
    fi
}

reboot_login_count() {
    who 2>/dev/null | wc -l | tr -d ' '
}

# apt・dpkg・unattended-upgrades が動いているか。確かめられないときも「動いている」に倒す
reboot_apt_busy() {
    case "$(systemctl is-active "$APT_UNIT" 2>/dev/null || true)" in
        active | activating) return 0 ;;
    esac
    command -v pgrep >/dev/null 2>&1 || return 0
    pgrep -x 'apt|apt-get|dpkg' >/dev/null 2>&1 && return 0
    # unattended-upgrades は本体だけを見る。名前で拾うと、常駐している unattended-upgrade-shutdown
    # （停止時に待つための補助）に当たり、いつまでも「実行中」になる
    pgrep -f '/usr/bin/unattended-upgrade( |$)' >/dev/null 2>&1
}

# 作業中（シェル以外が動いている）のtmuxセッションの数（#747）。DeskMiniはデタッチしたまま claude が
# 動くのが常態で、`who` には現れないため、ログインとは別に数える。tmuxが無いホストでは何も出さない
reboot_busy_tmux_count() {
    local dir socket busy count=0 name windows created attached activity commands directory
    command -v tmux >/dev/null 2>&1 || return 0
    for dir in "$TMUX_SOCKET_ROOT"/tmux-*; do
        [ -d "$dir" ] || continue
        for socket in "$dir"/*; do
            [ -S "$socket" ] || continue
            while IFS=$'\x1f' read -r name windows created attached activity busy commands directory; do
                [ "${busy:-0}" != "1" ] || count=$((count + 1))
            done < <(tmux_sessions_tsv "$socket" "")
        done
    done
    printf '%d' "$count"
}

# tmuxで作業中のセッションが無いか（tmuxが無いホストは「無い」）
reboot_tmux_idle() {
    local count
    count="$(reboot_busy_tmux_count)"
    [ "${count:-0}" = "0" ]
}

# 「安全なときに再起動」の条件がすべてそろっているか
reboot_conditions_ok() {
    [ -f /var/run/reboot-required ] && in_reboot_window &&
        [ "$(reboot_login_count)" = "0" ] && ! reboot_apt_busy && reboot_tmux_idle
}

# 結果ファイル（依頼時刻<TAB>種類<TAB>状態<TAB>開始<TAB>終了<TAB>理由）の1行を返す
read_reboot_result() {
    head -n 1 "$REBOOT_RESULT_FILE" 2>/dev/null || true
}

boot_epoch() {
    awk '$1 == "btime" { print $2; exit }' /proc/stat 2>/dev/null || true
}

reboot_last_run_json() {
    local line requested mode status started finished message boot state
    line="$(read_reboot_result)"
    [ -n "$line" ] || return 0
    IFS=$'\t' read -r requested mode status started finished message < <(printf '%s\n' "$line")
    [[ "$requested" =~ ^[0-9]{10,16}$ ]] && [[ "$mode" =~ ^(auto|now)$ ]] &&
        [[ "$status" =~ ^(rebooting|failed)$ ]] && [[ "$started" =~ ^[0-9]+$ ]] || return 0

    # 「再起動中」の結果は、起動時刻が開始より後なら「再起動した」。結果ファイルは送信側から書けない
    # （ProtectSystem=strict）ので、毎回ここで読み替える
    if [ "$status" = "rebooting" ]; then
        boot="$(boot_epoch)"
        if [[ "$boot" =~ ^[0-9]+$ ]] && [ "$boot" -gt "$started" ]; then
            status="ok"
            finished="$boot"
        else
            state="$(systemctl is-active "$REBOOT_UNIT" 2>/dev/null || true)"
            if [ "$state" != "active" ] && [ "$state" != "activating" ] &&
                [ $(($(date +%s) - started)) -gt "$REBOOT_STALL_SECONDS" ]; then
                status="failed"
                message="再起動が始まりませんでした（予約が取り消された可能性があります）"
            fi
        fi
    fi

    printf '{"requestedAt":%s,"mode":"%s","status":"%s"' "$requested" "$mode" "$status"
    printf ',"startedAt":"%s"' "$(epoch_to_iso8601 "$started")"
    [[ "$finished" =~ ^[0-9]+$ ]] && printf ',"finishedAt":"%s"' "$(epoch_to_iso8601 "$finished")"
    [ -z "$message" ] || [ "$message" = "-" ] || printf ',"message":"%s"' "$(json_escape "$message")"
    printf '}'
}

# 送るペイロードの "reboot"。有効にしていないホストでは何も返さず、項目ごと送らない
collect_reboot() {
    local name first=1 run in_window="false" apt_busy="false" zone tmux_busy
    [ "$REBOOT_ENABLED" = "1" ] || return 0

    in_reboot_window && in_window="true"
    reboot_apt_busy && apt_busy="true"
    zone="$(TZ="$REBOOT_TZ" date +%Z 2>/dev/null || true)"

    printf '{'
    [ -f /var/run/reboot-required ] &&
        printf '"requiredSince":"%s",' "$(epoch_to_iso8601 "$(stat -c %Y /var/run/reboot-required 2>/dev/null || echo 0)")"
    printf '"packages":['
    if [ -r /var/run/reboot-required.pkgs ]; then
        while IFS= read -r name; do
            [ -n "$name" ] || continue
            [ "$first" -eq 1 ] || printf ','
            first=0
            printf '"%s"' "$(json_escape "${name:0:80}")"
        done < <(sort -u /var/run/reboot-required.pkgs 2>/dev/null | head -n "$MAX_REBOOT_PACKAGES")
    fi
    printf '],"conditions":{"window":"%s","inWindow":%s,"logins":%d,"aptBusy":%s' \
        "$(json_escape "${REBOOT_WINDOW:0:20}${zone:+ $zone}")" "$in_window" "$(reboot_login_count)" "$apt_busy"
    # tmuxが無いホストでは項目ごと送らず、画面にも条件の行を出さない
    tmux_busy="$(reboot_busy_tmux_count)"
    [ -z "$tmux_busy" ] || printf ',"tmuxBusy":%d' "$tmux_busy"
    printf '}'
    run="$(reboot_last_run_json)"
    [ -z "$run" ] || printf ',"lastRun":%s' "$run"
    printf '}'
}

# 応答の "rebootRequest"・"rebootMode" を受け、再起動してよければ依頼ファイルへ書く（送信側）。受け取るのは数字と2語だけ
queue_reboot() {
    local body="$1" requested mode
    [ "$REBOOT_ENABLED" = "1" ] || return 0

    requested="$(printf '%s' "$body" | grep -oE '"rebootRequest":[0-9]{10,16}' | head -n 1 | cut -d: -f2 || true)"
    mode="$(printf '%s' "$body" | grep -oE '"rebootMode":"(auto|now)"' | head -n 1 | cut -d'"' -f4 || true)"
    [ -n "$requested" ] && [ -n "$mode" ] || return 0

    # 同じ依頼ではもう再起動した（再起動中を含む）
    [ "$(read_reboot_result | cut -f1)" != "$requested" ] || return 0
    if [ "$mode" = "auto" ] && ! reboot_conditions_ok; then
        return 0
    fi

    mkdir -p "$(dirname "$REBOOT_REQUEST_FILE")"
    # mv で置き換えると .path（PathModified）が拾わないことがあるため、同じファイルへ書き込む
    printf '%s\t%s\t%s\n' "$requested" "$mode" "$(date +%s)" >"$REBOOT_REQUEST_FILE"
}

write_reboot_result() {
    mkdir -p "$(dirname "$REBOOT_RESULT_FILE")"
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$@" >"$REBOOT_RESULT_FILE.tmp"
    chmod 644 "$REBOOT_RESULT_FILE.tmp"
    mv "$REBOOT_RESULT_FILE.tmp" "$REBOOT_RESULT_FILE"
}

# `--reboot` の本体。再起動ユニット（root）から .path 経由で呼ばれる
run_reboot() {
    local requested mode written started
    IFS=$'\t' read -r requested mode written < <(head -n 1 "$REBOOT_REQUEST_FILE" 2>/dev/null || true)
    [[ "${requested:-}" =~ ^[0-9]{10,16}$ ]] && [[ "${mode:-}" =~ ^(auto|now)$ ]] && [[ "${written:-}" =~ ^[0-9]+$ ]] || return 0

    # 同じ依頼ではもう再起動した（起動直後に .path が古い依頼で起きても、繰り返さない）
    [ "$(read_reboot_result | cut -f1)" != "$requested" ] || return 0
    if [ $(($(date +%s) - written)) -gt "$REBOOT_REQUEST_MAX_AGE_SECONDS" ]; then
        echo "依頼が古いため再起動しません（${requested}）" >&2
        return 0
    fi
    # 送信側で判定してから1分足らずだが、その間にログインや apt が始まっていないかを確かめ直す。
    # 許可時間帯は送信側の判定に任せる（このユニットには env を渡さず、時間帯の設定を知らないため）
    if [ "$mode" = "auto" ] && ! { [ -f /var/run/reboot-required ] &&
        [ "$(reboot_login_count)" = "0" ] && ! reboot_apt_busy && reboot_tmux_idle; }; then
        echo "条件がそろわなくなったため再起動しません（${requested}）" >&2
        return 0
    fi

    started="$(date +%s)"
    write_reboot_result "$requested" "$mode" rebooting "$started" - -
    echo "再起動を予約します（依頼 ${requested}・${mode}）" >&2
    if ! shutdown -r +1 "ops-dashboard からの依頼で1分後に再起動します" >&2; then
        write_reboot_result "$requested" "$mode" failed "$started" "$(date +%s)" "再起動を予約できませんでした"
        return 1
    fi
}

main() {
    local payload response status body

    if [ "${1:-}" = "--measure-disk" ]; then
        measure_disk_watch
        measure_cleanup
        return 0
    fi

    if [ "${1:-}" = "--cleanup" ]; then
        run_cleanup
        return $?
    fi

    if [ "${1:-}" = "--apt-upgrade" ]; then
        run_apt_upgrade
        return $?
    fi

    if [ "${1:-}" = "--reboot" ]; then
        run_reboot
        return $?
    fi

    payload="$(build_payload)"

    # 設置時の確認用。送信はせずJSONだけ出す
    if [ "${1:-}" = "--print" ]; then
        printf '%s\n' "$payload"
        return 0
    fi

    response="$(
        printf '%s' "$payload" | curl -sS \
            --max-time "$TIMEOUT" \
            -X POST \
            -H "Authorization: Bearer ${HOST_STATS_TOKEN}" \
            -H "Content-Type: application/json" \
            --data-binary @- \
            -w '\n%{http_code}' \
            "${OPS_DASHBOARD_URL%/}/api/host-stats"
    )"

    status="${response##*$'\n'}"
    body="${response%$'\n'*}"

    if [ "$status" != "200" ]; then
        echo "host-stats の送信に失敗しました (HTTP ${status}): ${body}" >&2
        exit 1
    fi

    close_requested_sessions "$body"
    close_stale_sessions "$body"
    queue_cleanup_requests "$body"
    queue_apt_upgrade "$body"
    queue_reboot "$body"
}

main "$@"
