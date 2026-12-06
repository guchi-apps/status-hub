#!/usr/bin/env bash
#
# Mac mini（macOS）のメトリクスを収集し、ops-dashboard の /api/host-stats へPOSTする。
#
# scripts/host-stats/agent.sh のmacOS版。agent.sh は /proc・systemctl・/sys/class/* に強く
# 依存しており、いずれもmacOSには無いためそのままでは動かない。送信先のペイロード形式
# （HostStatsReport）は共通。稼働サービス（HOST_STATS_SERVICES）と上位プロセス（CPU順・メモリ順）は
# macOS向けに実装して送る（#676）。macOSに対応する取得手段が無い項目（CPU温度・定期ジョブ・
# アプリ別リソース・tmuxセッション集計）は送らない。いずれもダッシュボード側では任意項目として
# 扱われ、送らなければその項目・カードが出ないだけで受信自体は失敗しない
# （README「ホスト（VPS・DeskMini）のステータス表示」の「macOS（Mac mini）への設置」を参照）。
#
# 設定は環境変数で渡す（launchd から `set -a; . <envファイル>; set +a` で読み込んでから
# 実行する。README を参照）:
#   OPS_DASHBOARD_URL       必須。例: https://admin.gucchii.com
#   HOST_STATS_TOKEN        必須。ダッシュボード側の HOST_STATS_TOKEN と同じ値
#   HOST_STATS_ID           任意。保存先を分ける識別子。英小文字・数字・-・_（既定: ホスト名から生成）
#   HOST_STATS_LABEL        任意。画面の見出しに使う表示名（既定: ホスト名）
#   HOST_STATS_DISK_PATHS   任意。監視するマウントポイントをカンマ区切りで（既定: /System/Volumes/Data）
#   HOST_STATS_SERVICES     任意。稼働を見るサービスをカンマ区切りで。書式は agent.sh（systemdユニット名）と
#                           別物で、「表示名:プロセス名の正規表現」（コロン以降を省くと表示名と同じ）。
#                           例: tailscale:tailscaled|IPNExtension|Tailscale,cron
#                           未設定なら services を送らない
#   HOST_STATS_TIMEOUT      任意。送信のタイムアウト秒（既定: 15）
#   HOST_STATS_BREW_UPGRADE 任意。1 にすると、更新できる Homebrew の formula と macOS の未適用の更新を送り、
#                           ダッシュボードの「システム更新」欄からの依頼を受け付ける（#747）
#
# `--print` を付けて実行すると、送信せずに組み立てたJSONを表示する（設置時の確認用）。
# `--brew-list` は更新の一覧を作り直す（com.gucchii.ops-dashboard-host-stats-brew-list.plist から1時間ごと）。
# `--brew-upgrade` は届いた依頼を実行する（com.gucchii.ops-dashboard-host-stats-brew.plist の WatchPaths から）。
# **この2つは root では動かさない**（brew は root を拒む）。plist の UserName のユーザーで呼び、トークンは読ませない

set -euo pipefail

PAYLOAD_VERSION=1

# top に2回サンプリングさせ、信頼できる2回目の値を使う（1回目は起動直後の平均で不正確なため）
SAMPLE_SECONDS=1

case "${1:-}" in
    --brew-list | --brew-upgrade) ;;
    *)
        : "${OPS_DASHBOARD_URL:?OPS_DASHBOARD_URL が未設定です}"
        : "${HOST_STATS_TOKEN:?HOST_STATS_TOKEN が未設定です}"
        ;;
esac
# macOSの / は読み取り専用のシステムボリュームで、使用量はデータボリュームにある（#756）
DISK_PATHS="${HOST_STATS_DISK_PATHS:-/System/Volumes/Data}"
SERVICES="${HOST_STATS_SERVICES:-}"
TIMEOUT="${HOST_STATS_TIMEOUT:-15}"

# 上位プロセスの対象にする最低の経過時間（秒）と、CPU順・メモリ順それぞれの件数。
# ダッシュボード側の上限と合わせる（agent.sh と同じ値）
MIN_PROCESS_AGE_SECONDS=10
MAX_TOP_PROCESSES=5

# macOSのcronは、crontab（ユーザーごとのファイル）があるときだけ launchd が起こす。
# crontabが1つも無い間は動いていないのが正常なため、停止とは扱わない
CRON_TABS_DIR="${HOST_STATS_CRON_TABS_DIR:-/usr/lib/cron/tabs}"

# システム更新（#747）。依頼ファイルは送信側（root）の置き場、一覧と結果は更新ジョブ（ユーザー）の置き場
BREW_ENABLED="${HOST_STATS_BREW_UPGRADE:-}"
BREW_REQUEST_FILE="${HOST_STATS_BREW_REQUEST_FILE:-/var/db/ops-dashboard-host-stats/brew-request}"
BREW_STATE_DIR="${HOST_STATS_BREW_STATE_DIR:-/var/db/ops-dashboard-host-stats-brew}"
BREW_LIST_FILE="$BREW_STATE_DIR/brew-list.tsv"
OS_LIST_FILE="$BREW_STATE_DIR/os-list.tsv"
BREW_RESULT_FILE="$BREW_STATE_DIR/result.tsv"
# 送る件数の上限。ダッシュボード側の上限と合わせる
MAX_BREW_PACKAGES=50
MAX_OS_UPDATES=10
# 一覧がこれより古ければ送らない（一覧のジョブが止まったまま「最新」と出し続けないため）
BREW_LIST_MAX_AGE_SECONDS=10800
# これより古い依頼は実行しない
BREW_REQUEST_MAX_AGE_SECONDS=3600

HOSTNAME_VALUE="$(hostname)"
HOST_ID="${HOST_STATS_ID:-$(printf '%s' "$HOSTNAME_VALUE" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9_-' '-' | sed 's/-*$//')}"
HOST_LABEL="${HOST_STATS_LABEL:-$HOSTNAME_VALUE}"

# JSONの文字列に埋め込めない文字を潰す（agent.shと同じ）
json_escape() {
    printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/[[:cntrl:]]//g'
}

# 「使用量・全体量・使用率(%)」のオブジェクトを組み立てる（agent.shと同じ）
usage_json() {
    local used="$1" total="$2"
    awk -v used="$used" -v total="$total" 'BEGIN {
        percent = (total > 0) ? used / total * 100 : 0
        printf "{\"usedBytes\":%d,\"totalBytes\":%d,\"usedPercent\":%.1f}", used, total, percent
    }'
}

# top -l 2 は2回サンプリングし、-s 秒あけて取った2回目の行が信頼できる値になる
# （1回目は起動からの平均で不正確）。-n 0 でプロセス一覧を省き、サマリー行だけ出す。
# "CPU usage: 11.11% user, 5.55% sys, 83.34% idle" の user・sysを合計する
collect_cpu_percent() {
    top -l 2 -n 0 -s "$SAMPLE_SECONDS" | awk -F'[ %]+' '/^CPU usage:/ { user = $3; sys = $5 } END { printf "%.1f", user + sys }'
}

# hw.memsize が物理メモリの総量（バイト）。vm_stat はページ数で返すため、ヘッダーの
# ページサイズ（Apple Siliconは16KiB、Intelは4KiBのことがある）を読んでから掛ける。
#
# 「使用中」はActivity Monitorの「使用中のメモリ」に合わせ、アクティブ+Wired+圧縮の合計とする。
# 非アクティブ（inactive）は再利用可能なキャッシュのため使用中に数えない。
collect_memory() {
    local total page_size vmstat active wired compressed used
    total="$(sysctl -n hw.memsize)"
    vmstat="$(vm_stat)"
    page_size="$(printf '%s\n' "$vmstat" | sed -n 's/.*page size of \([0-9]*\) bytes.*/\1/p')"
    [ -n "$page_size" ] || page_size=4096

    active="$(printf '%s\n' "$vmstat" | sed -n 's/^Pages active: *\([0-9]*\)\..*/\1/p')"
    wired="$(printf '%s\n' "$vmstat" | sed -n 's/^Pages wired down: *\([0-9]*\)\..*/\1/p')"
    compressed="$(printf '%s\n' "$vmstat" | sed -n 's/^Pages occupied by compressor: *\([0-9]*\)\..*/\1/p')"

    used=$(( (${active:-0} + ${wired:-0} + ${compressed:-0}) * page_size ))
    usage_json "$used" "$total"
}

# 物理NIC（en0・en1…）の受信・送信バイト数の累積。netstat -ib はIFごとにリンク層（Network列が
# <Link#N>）の行とIPアドレスごとの行を出し、後者は同じ値の重複なのでリンク層の行だけを数える。
# lo0・utun・awdl・bridge などの仮想IFは名前が en で始まらないので対象外。
# 列は Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll で、Addressが空の
# 行は列が1つ減る。en は必ずMACアドレスを持つため、Ibytes=$7・Obytes=$10 で読める
read_network_sample() {
    netstat -ib 2>/dev/null | awk '
        $1 ~ /^en[0-9]+$/ && $3 ~ /^<Link#/ && NF >= 10 {
            rx += $7
            tx += $10
        }
        END { printf "%.0f %.0f", rx, tx }
    '
}

# 1秒あけて2回読んだ累積値の差分を秒あたりに直す。カウンタが巻き戻ったときは0にする（agent.shと同じ）
collect_network() {
    local first second
    first="$(read_network_sample)"
    sleep "$SAMPLE_SECONDS"
    second="$(read_network_sample)"
    awk -v first="$first" -v second="$second" -v seconds="$SAMPLE_SECONDS" 'BEGIN {
        split(first, a, " "); split(second, b, " ")
        in_rate = (b[1] - a[1]) / seconds
        out_rate = (b[2] - a[2]) / seconds
        if (in_rate < 0) in_rate = 0
        if (out_rate < 0) out_rate = 0
        printf "{\"inBytesPerSecond\":%d,\"outBytesPerSecond\":%d}", in_rate, out_rate
    }'
}

# Swapを使っていない（ページアウトが無い）マシンでは何も出力しない（ダッシュボード側でカードごと省かれる）
collect_swap() {
    local line total used
    line="$(sysctl -n vm.swapusage 2>/dev/null || true)"
    [ -n "$line" ] || return 0

    # 例: "total = 2048.00M  used = 645.00M  free = 1403.00M  (encrypted)"
    total="$(printf '%s' "$line" | sed -n 's/.*total *= *\([0-9.]*\)M.*/\1/p')"
    used="$(printf '%s' "$line" | sed -n 's/.*used *= *\([0-9.]*\)M.*/\1/p')"
    [ -n "$total" ] && [ -n "$used" ] || return 0

    usage_json \
        "$(awk -v u="$used" 'BEGIN { printf "%.0f", u * 1024 * 1024 }')" \
        "$(awk -v t="$total" 'BEGIN { printf "%.0f", t * 1024 * 1024 }')"
}

# メモリ圧迫レベル（#755）。macOSのSwapは dynamic_pager が必要に応じて1GBずつ増やすため、
# vm.swapusage の total は上限ではなく「いま作ってある分」で、使用率は常に高く出る。
# 逼迫しているかはカーネルの圧迫レベル（1=normal・2=warning・4=critical。Activity Monitorの
# メモリプレッシャーの緑・黄・赤）で見る。読めない・知らない値なら何も出さない
collect_memory_pressure() {
    case "$(sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null || true)" in
        1) printf 'normal' ;;
        2) printf 'warning' ;;
        4) printf 'critical' ;;
    esac
}

collect_disks() {
    local first=1 path fields size used
    printf '['
    while IFS= read -r path; do
        [ -n "$path" ] || continue

        # df -k は1024バイト単位の1行1レコード。size/usedをバイトへ直す
        fields="$(df -k "$path" 2>/dev/null | awk 'NR == 2 { print $2, $3 }')" || fields=""
        [ -n "$fields" ] || continue
        size=$(( ${fields%% *} * 1024 ))
        used=$(( ${fields##* } * 1024 ))

        [ "$first" -eq 1 ] || printf ','
        first=0
        printf '{"path":"%s",' "$(json_escape "$path")"
        usage_json "$used" "$size" | sed 's/^{//'
    done < <(printf '%s\n' "$DISK_PATHS" | tr ',' '\n' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
    printf ']'
}

# sysctl vm.loadavg は "{ 1.23 1.10 0.95 }" の形で返る
collect_load_average() {
    sysctl -n vm.loadavg | sed -e 's/^{ *//' -e 's/ *}$//' | awk '{ printf "%s,%s,%s", $1, $2, $3 }'
}

# sysctl kern.boottime は "{ sec = 1690000000, usec = 123456 } ..." の形で返る
collect_uptime_seconds() {
    local boot now
    boot="$(sysctl -n kern.boottime | sed -n 's/^{ sec = \([0-9]*\).*/\1/p')"
    now="$(date +%s)"
    awk -v b="${boot:-0}" -v n="$now" 'BEGIN { d = n - b; if (d < 0) d = 0; printf "%d", d }'
}

collect_sessions() {
    local count users first=1 user
    count="$(who 2>/dev/null | wc -l | tr -d '[:space:]')"
    users="$(who 2>/dev/null | awk '{ print $1 }' | sort -u)"

    printf '{"count":%d,"users":[' "${count:-0}"
    while IFS= read -r user; do
        [ -n "$user" ] || continue
        [ "$first" -eq 1 ] || printf ','
        first=0
        printf '"%s"' "$(json_escape "$user")"
    done <<< "$users"
    printf ']}'
}

# 実行中のプロセス名（実行ファイル名のみ。引数は含めない）の一覧。サービスの死活判定に使う
running_process_names() {
    ps -Aco comm= 2>/dev/null | sed 's/^[[:space:]]*//'
}

# crontab が1つでもあるか。ディレクトリを読めない場合は「ある」として、停止を見逃さない側に倒す
cron_has_tabs() {
    [ -d "$CRON_TABS_DIR" ] || return 1
    [ -n "$(ls -A "$CRON_TABS_DIR" 2>/dev/null || true)" ] || return 1
}

# 「表示名:プロセス名の正規表現」を解釈し、動いていれば active、いなければ inactive を返す。
# cron だけは、crontab が無く動いていないなら listening（待機。ダッシュボード側では稼働中に数える）
service_state() {
    local name="$1" pattern="$2"

    if running_process_names | grep -Eq "^(${pattern})$"; then
        printf 'active'
    elif [ "$name" = "cron" ] && ! cron_has_tabs; then
        printf 'listening'
    else
        printf 'inactive'
    fi
}

collect_services() {
    local first=1 entry name pattern state
    while IFS= read -r entry; do
        [ -n "$entry" ] || continue
        name="${entry%%:*}"
        pattern="${entry#*:}"
        [ "$entry" != "$name" ] || pattern="$name"
        [ -n "$name" ] && [ -n "$pattern" ] || continue

        state="$(service_state "$name" "$pattern")"

        if [ "$first" -eq 1 ]; then printf '['; else printf ','; fi
        first=0
        printf '{"name":"%s","state":"%s"}' "$(json_escape "$name")" "$(json_escape "$state")"
    done < <(printf '%s\n' "$SERVICES" | tr ',' '\n' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
    [ "$first" -eq 1 ] || printf ']'
}

# 上位プロセスをJSON配列で返す。macOSのpsには etimes が無いため、etime（[[dd-]hh:]mm:ss）を秒に直して
# 起動から MIN_PROCESS_AGE_SECONDS 経っていないプロセス（自分が呼んだ ps など）を除く。
# -c は実行ファイル名だけを返す（空白を含む名前があるため、名前は4列目以降をまとめて取る）。
# CPU順とメモリ順の2本を送る理由は agent.sh と同じ（メモリを食い潰す犯人がCPU順に出てこないため）。
#
# $1: 並べ替えに使う列（2=%CPU・3=RSS）
top_processes_json() {
    ps -Aceo etime=,pcpu=,rss=,comm= 2>/dev/null |
        awk -v min_age="$MIN_PROCESS_AGE_SECONDS" -v key="$1" '
            function seconds(t,   days, parts, n) {
                days = 0
                if (index(t, "-")) { split(t, parts, "-"); days = parts[1]; t = parts[2] }
                n = split(t, parts, ":")
                if (n == 3) return days * 86400 + parts[1] * 3600 + parts[2] * 60 + parts[3]
                if (n == 2) return days * 86400 + parts[1] * 60 + parts[2]
                return days * 86400 + parts[1]
            }
            NF >= 4 && seconds($1) >= min_age && $key > 0 {
                name = $4
                for (i = 5; i <= NF; i++) name = name " " $i
                gsub(/[\\"]/, "", name)
                printf "%s\t%s\t%s\n", $2, $3, name
            }' |
        sort -t "$(printf '\t')" -k"$(( $1 - 1 ))","$(( $1 - 1 ))"nr |
        head -n "$MAX_TOP_PROCESSES" |
        awk -F '\t' '{
            # RSS は KiB で返るためバイトに直す
            printf "%s{\"name\":\"%s\",\"cpuPercent\":%.1f,\"memoryBytes\":%d}", (count++ ? "," : "["), $3, $1, $2 * 1024
        }
        END { printf "%s", (count ? "]" : "[]") }'
}

os_name() {
    local name version
    name="$(sw_vers -productName 2>/dev/null || true)"
    [ -n "$name" ] || name="macOS"
    version="$(sw_vers -productVersion 2>/dev/null || true)"
    if [ -n "$version" ]; then printf '%s %s' "$name" "$version"; else printf '%s' "$name"; fi
}

# ---------------------------------------------------------------------------
# システム更新（Homebrew。#747）
#
#   1. 一覧（`--brew-list`・ユーザー権限・1時間ごと）: `brew update` のあと更新できる formula と、
#      `softwareupdate -l` の macOS の更新を BREW_STATE_DIR へ書く
#   2. 送信（root・毎分）: 一覧と結果を "aptUpgrade"（manager: brew）として送り、
#      応答の "aptUpgradeRequest":<依頼時刻> を依頼ファイルへ書く
#   3. 更新（`--brew-upgrade`・ユーザー権限）: `brew upgrade --formula` を実行して結果を書く
#
# **画面から渡るのは依頼時刻だけで、実行するコマンドはここに固定してある。** パッケージ名や
# オプションを応答から受け取る形にしないこと。cask と macOS 本体は更新しない
# （cask は sudo のパスワードを求めうる。macOS 本体は所有者の認証が要る）。
# BREW_STATE_DIR はユーザーが書ける場所なので、root の送信側は中身を信用せず、形に合う値だけを読む
# ---------------------------------------------------------------------------

find_brew() {
    local candidate
    for candidate in "${HOST_STATS_BREW_BIN:-}" /opt/homebrew/bin/brew /usr/local/bin/brew; do
        if [ -n "$candidate" ] && [ -x "$candidate" ]; then
            printf '%s' "$candidate"
            return 0
        fi
    done
    return 1
}

# `brew outdated --formula --verbose` の出力を「固定<TAB>名前<TAB>現在の版<TAB>次の版」にする。
# 例: `node (26.13.1_2) < 26.14.0_2`・`mysql@8.0 (8.0.1, 8.0.2) < 8.0.3 [pinned at 8.0.2]`
parse_brew_outdated() {
    awk '
        match($0, /^[^ ]+ \([^)]*\) (<|!=) [^ ]+/) {
            name = $1
            from = $0
            sub(/^[^(]*\(/, "", from); sub(/\).*$/, "", from)
            sub(/^.*, /, "", from)
            rest = $0
            sub(/^[^)]*\) (<|!=) /, "", rest)
            split(rest, part, " ")
            printf "%d\t%s\t%s\t%s\n", (index($0, "[pinned") ? 1 : 0), name, from, part[1]
        }
    '
}

# `softwareupdate -l` の出力を「再起動の要否<TAB>名前」にする
parse_softwareupdate() {
    awk '
        /^[[:space:]]*Title: / {
            line = $0
            sub(/^[[:space:]]*Title: /, "", line)
            title = line
            sub(/, Version: .*/, "", title)
            version = ""
            if (match(line, /Version: [^,]+/)) version = substr(line, RSTART + 9, RLENGTH - 9)
            if (version != "" && index(title, version) == 0) title = title " " version
            printf "%d\t%s\n", (line ~ /Action: restart/ ? 1 : 0), title
        }
    '
}

# 一覧を作り直す。失敗した分は古い一覧を残さない（適用済みを「更新できる」と出し続けないため）
refresh_brew_lists() {
    local brew output
    mkdir -p "$BREW_STATE_DIR"

    if brew="$(find_brew)" && "$brew" update --quiet </dev/null >&2 &&
        output="$(HOMEBREW_NO_AUTO_UPDATE=1 "$brew" outdated --formula --verbose </dev/null)"; then
        printf '%s\n' "$output" | parse_brew_outdated >"$BREW_LIST_FILE.tmp"
        chmod 644 "$BREW_LIST_FILE.tmp"
        mv "$BREW_LIST_FILE.tmp" "$BREW_LIST_FILE"
    else
        echo "Homebrew の一覧を作れませんでした" >&2
        rm -f "$BREW_LIST_FILE"
    fi

    if output="$(softwareupdate -l 2>&1)"; then
        printf '%s\n' "$output" | parse_softwareupdate >"$OS_LIST_FILE.tmp"
        chmod 644 "$OS_LIST_FILE.tmp"
        mv "$OS_LIST_FILE.tmp" "$OS_LIST_FILE"
    else
        rm -f "$OS_LIST_FILE"
    fi
}

# ユーザーが書ける置き場のファイルは、シンボリックリンクを辿らない
readable_state_file() {
    [ -f "$1" ] && [ ! -L "$1" ] && [ -r "$1" ]
}

file_mtime() {
    # GNUの stat -f はファイルシステムの情報を標準出力に出してしまうため、-c を先に試す
    stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || echo 0
}

epoch_to_iso8601() {
    date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ
}

# 結果ファイル（依頼時刻<TAB>状態<TAB>開始<TAB>終了<TAB>更新数<TAB>固定数<TAB>理由コード<TAB>PID）の1行
read_brew_result() {
    readable_state_file "$BREW_RESULT_FILE" || return 0
    head -n 1 "$BREW_RESULT_FILE" 2>/dev/null || true
}

brew_upgrade_running() {
    local status pid
    IFS=$'\t' read -r _ status _ _ _ _ _ pid < <(read_brew_result) || true
    [ "${status:-}" = "running" ] && [[ "${pid:-}" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}

brew_last_run_json() {
    local requested status started finished upgraded held code pid message=""
    IFS=$'\t' read -r requested status started finished upgraded held code pid < <(read_brew_result) || true
    [[ "${requested:-}" =~ ^[0-9]{10,16}$ ]] && [[ "${status:-}" =~ ^(running|ok|failed)$ ]] || return 0

    # 「実行中」なのにプロセスが無ければ、途中で止まっている（再起動・強制終了）
    if [ "$status" = "running" ] && ! { [[ "${pid:-}" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; }; then
        # 読んだ直後に終わった場合を取り違えないよう、読み直してから判断する
        IFS=$'\t' read -r requested status started finished upgraded held code pid < <(read_brew_result) || true
        if [ "$status" = "running" ]; then
            status="failed"
            code="interrupted"
        fi
    fi

    case "${code:-}" in
        interrupted) message="更新が途中で止まりました" ;;
        no-brew) message="Homebrew が見つかりません" ;;
        update) message="brew update が失敗しました" ;;
        upgrade) message="brew upgrade が失敗しました（ログは Mac の last-run.log）" ;;
    esac

    printf '{"requestedAt":%s,"status":"%s"' "$requested" "$status"
    [[ "${started:-}" =~ ^[0-9]+$ ]] && printf ',"startedAt":"%s"' "$(epoch_to_iso8601 "$started")"
    [[ "${finished:-}" =~ ^[0-9]+$ ]] && printf ',"finishedAt":"%s"' "$(epoch_to_iso8601 "$finished")"
    [[ "${upgraded:-}" =~ ^[0-9]+$ ]] && printf ',"upgraded":%s' "$upgraded"
    [[ "${held:-}" =~ ^[0-9]+$ ]] && printf ',"held":%s' "$held"
    [ -z "$message" ] || printf ',"message":"%s"' "$message"
    printf '}'
}

# 送るペイロードの "aptUpgrade"。有効にしていないホストでは何も返さず、項目ごと送らない
collect_brew_upgrade() {
    local pinned name from to restart total=0 held=0 count=0 listed=0 mtime run os=""
    local name_re='^[A-Za-z0-9][A-Za-z0-9@+._/-]{0,79}$' version_re='^[A-Za-z0-9][A-Za-z0-9+._,-]{0,63}$'
    local title_re='^[A-Za-z0-9][A-Za-z0-9 ()+._-]{0,119}$'
    [ "$BREW_ENABLED" = "1" ] || return 0

    if readable_state_file "$BREW_LIST_FILE"; then
        mtime="$(file_mtime "$BREW_LIST_FILE")"
        [ $(($(date +%s) - mtime)) -ge "$BREW_LIST_MAX_AGE_SECONDS" ] || listed="$mtime"
    fi

    printf '{"manager":"brew","packages":['
    if [ "$listed" != "0" ]; then
        while IFS=$'\t' read -r pinned name from to; do
            [[ "$name" =~ $name_re ]] && [[ "$from" =~ $version_re ]] && [[ "$to" =~ $version_re ]] || continue
            if [ "$pinned" = "1" ]; then
                held=$((held + 1))
                continue
            fi
            total=$((total + 1))
            [ "$count" -lt "$MAX_BREW_PACKAGES" ] || continue
            [ "$count" -eq 0 ] || printf ','
            count=$((count + 1))
            printf '{"name":"%s","from":"%s","to":"%s"}' "$name" "$from" "$to"
        done <"$BREW_LIST_FILE"
    fi
    printf ']'
    # 一覧を作れなかったときは total を送らない（0件＝最新と取り違えさせない）
    [ "$listed" = "0" ] ||
        printf ',"total":%d,"held":%d,"listedAt":"%s"' "$total" "$held" "$(epoch_to_iso8601 "$listed")"

    if readable_state_file "$OS_LIST_FILE" &&
        [ $(($(date +%s) - $(file_mtime "$OS_LIST_FILE"))) -lt "$BREW_LIST_MAX_AGE_SECONDS" ]; then
        count=0
        while IFS=$'\t' read -r restart name; do
            [[ "$name" =~ $title_re ]] && [ "$count" -lt "$MAX_OS_UPDATES" ] || continue
            count=$((count + 1))
            os="${os:+$os,}{\"name\":\"$name\",\"restart\":$([ "$restart" = "1" ] && echo true || echo false)}"
        done <"$OS_LIST_FILE"
        [ -z "$os" ] || printf ',"osUpdates":[%s]' "$os"
    fi

    run="$(brew_last_run_json)"
    [ -z "$run" ] || printf ',"lastRun":%s' "$run"
    printf '}'
}

# 応答の "aptUpgradeRequest" を依頼ファイルへ書く（送信側）。受け取るのは数字だけ
queue_brew_upgrade() {
    local body="$1" requested
    [ "$BREW_ENABLED" = "1" ] || return 0

    requested="$(printf '%s' "$body" | grep -oE '"aptUpgradeRequest":[0-9]{10,16}' | head -n 1 | cut -d: -f2 || true)"
    [ -n "$requested" ] || return 0

    mkdir -p "$(dirname "$BREW_REQUEST_FILE")"
    # 実行が始まるまで毎分同じ依頼が届き、そのたびに書き直す（起こし損ねても次の送信で拾われる。
    # 同じ依頼を二度実行しないことは実行側が結果ファイルで確かめる）
    printf '%s\n' "$requested" >"$BREW_REQUEST_FILE"
}

write_brew_result() {
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$@" >"$BREW_RESULT_FILE.tmp"
    chmod 644 "$BREW_RESULT_FILE.tmp"
    mv "$BREW_RESULT_FILE.tmp" "$BREW_RESULT_FILE"
}

# 一覧のうち、固定していないもの（0）・固定したもの（1）の件数
count_brew_list() {
    awk -F '\t' -v pinned="$1" '$1 == pinned { n++ } END { print n + 0 }' "$BREW_LIST_FILE" 2>/dev/null || echo 0
}

# `--brew-upgrade` の本体
run_brew_upgrade() {
    local requested started brew log before="" after="" upgraded="-" held="-" code="-" result="ok"

    if [ "$(id -u)" -eq 0 ]; then
        echo "root では brew を実行しません（plist の UserName を確認してください）" >&2
        return 1
    fi

    requested="$(head -n 1 "$BREW_REQUEST_FILE" 2>/dev/null || true)"
    [[ "$requested" =~ ^[0-9]{10,16}$ ]] || return 0
    # 同じ依頼をもう実行した（実行中を含む）なら何もしない
    [ "$(read_brew_result | cut -f1)" != "$requested" ] || return 0
    if [ $(($(date +%s) - requested / 1000)) -gt "$BREW_REQUEST_MAX_AGE_SECONDS" ]; then
        echo "依頼が古いため実行しません（${requested}）" >&2
        return 0
    fi

    mkdir -p "$BREW_STATE_DIR"
    log="$BREW_STATE_DIR/last-run.log"
    started="$(date +%s)"
    write_brew_result "$requested" running "$started" - - - - "$$"
    echo "システム更新を始めます（依頼 ${requested}）" >&2

    if ! brew="$(find_brew)"; then
        result="failed"
        code="no-brew"
    elif ! "$brew" update </dev/null >"$log" 2>&1; then
        result="failed"
        code="update"
    else
        HOMEBREW_NO_AUTO_UPDATE=1 "$brew" outdated --formula --verbose </dev/null 2>>"$log" |
            parse_brew_outdated >"$BREW_LIST_FILE" || true
        before="$(count_brew_list 0)"
        if ! NONINTERACTIVE=1 HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ASK=1 \
            "$brew" upgrade --formula </dev/null >>"$log" 2>&1; then
            result="failed"
            code="upgrade"
        fi
    fi

    refresh_brew_lists
    if [ "$result" = "ok" ] && [ -f "$BREW_LIST_FILE" ]; then
        after="$(count_brew_list 0)"
        upgraded=$((before > after ? before - after : 0))
        held="$(count_brew_list 1)"
    fi

    write_brew_result "$requested" "$result" "$started" "$(date +%s)" "$upgraded" "$held" "$code" "$$"
    echo "システム更新を終えました: ${result}" >&2
}

build_payload() {
    local swap memory_pressure cpu_model cpu_threads services brew_upgrade
    swap="$(collect_swap)"
    memory_pressure="$(collect_memory_pressure)"

    # HOST_STATS_SERVICES 未設定のホストでは空になり、項目ごと送らない
    services="$(collect_services)"
    # HOST_STATS_BREW_UPGRADE を有効にしていないホストでは空になり、項目ごと送らない（#747）
    brew_upgrade="$(collect_brew_upgrade)"

    printf '{'
    printf '"version":%d,' "$PAYLOAD_VERSION"
    printf '"id":"%s",' "$(json_escape "$HOST_ID")"
    printf '"label":"%s",' "$(json_escape "$HOST_LABEL")"
    printf '"hostname":"%s",' "$(json_escape "$HOSTNAME_VALUE")"
    printf '"os":"%s",' "$(json_escape "$(os_name)")"
    printf '"kernel":"%s",' "$(json_escape "$(uname -r)")"
    printf '"collectedAt":"%s",' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '"cpuPercent":%s,' "$(collect_cpu_percent)"
    cpu_model="$(sysctl -n machdep.cpu.brand_string 2>/dev/null || true)"
    [ -z "$cpu_model" ] || printf '"cpuModel":"%s",' "$(json_escape "$cpu_model")"
    cpu_threads="$(sysctl -n hw.ncpu 2>/dev/null || true)"
    case "$cpu_threads" in "" | *[!0-9]*) ;; *) printf '"cpuThreads":%d,' "$cpu_threads" ;; esac
    printf '"memory":%s,' "$(collect_memory)"
    [ -z "$swap" ] || printf '"swap":%s,' "$swap"
    [ -z "$memory_pressure" ] || printf '"memoryPressure":"%s",' "$memory_pressure"
    printf '"disks":%s,' "$(collect_disks)"
    printf '"network":%s,' "$(collect_network)"
    printf '"loadAverage":[%s],' "$(collect_load_average)"
    printf '"uptimeSeconds":%d,' "$(collect_uptime_seconds)"
    printf '"topProcesses":%s,' "$(top_processes_json 2)"
    printf '"topMemoryProcesses":%s,' "$(top_processes_json 3)"
    printf '"sessions":%s' "$(collect_sessions)"
    [ -z "$services" ] || printf ',"services":%s' "$services"
    [ -z "$brew_upgrade" ] || printf ',"aptUpgrade":%s' "$brew_upgrade"
    printf '}'
}

main() {
    local payload response status body

    case "${1:-}" in
        --brew-list)
            # 更新の実行中は触らない（brew update が衝突し、一覧を消してしまうため）。実行側が終わりに作り直す
            if brew_upgrade_running; then return 0; fi
            refresh_brew_lists
            return 0
            ;;
        --brew-upgrade)
            run_brew_upgrade
            return $?
            ;;
    esac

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

    queue_brew_upgrade "$body"
}

main "$@"
