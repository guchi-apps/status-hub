#!/usr/bin/env bash
# 各ホストの /etc/ops-dashboard-host-stats.env の HOST_STATS_TOKEN を、そのホストの値へ切り替える（#936）。
#
# 1Password を読めるマシンで実行する。値は画面・引数・シェル履歴に出さず、標準入力で渡す。
# 切り替えのあと1回送信し、失敗したら元の設定へ戻す。
#
#   scripts/host-stats/set-host-token.sh <ホストID>[=<SSHの接続先>] ...
#
# 接続先を省くとホストIDをそのまま使う。実行しているマシンのホスト名と同じIDは、SSHを使わず手元で切り替える。
# 接続先の sudo がパスワードを求めるときは、その場で入力する。

set -euo pipefail

[ $# -gt 0 ] || {
    echo "使い方: $0 <ホストID>[=<SSHの接続先>] ..." >&2
    exit 2
}

HOST_IDS=(vps subpc macmini pi0w)
OP_ITEM="op://apps/ops-dashboard"

# 値どうし・共通の値との重複があると、別のホストのIDを申告できてしまうため、書き換える前に確かめる。
# macOS 標準の bash 3.2 でも動くように、連想配列と sha256sum は使わない（値はシェルの中だけで比べる）
values=()
for ((i = 0; i < ${#HOST_IDS[@]}; i++)); do
    id="${HOST_IDS[i]}"
    value="$(op read "$OP_ITEM/host-stats-token-$id")"
    [ -n "$value" ] || { echo "$id の値が空です" >&2; exit 1; }
    for ((j = 0; j < i; j++)); do
        [ "$value" != "${values[j]}" ] || { echo "$id と ${HOST_IDS[j]} の値が同じです" >&2; exit 1; }
    done
    values[i]="$value"
done
if value="$(op read "$OP_ITEM/host-stats-token" 2>/dev/null)" && [ -n "$value" ]; then
    for ((i = 0; i < ${#HOST_IDS[@]}; i++)); do
        [ "$value" != "${values[i]}" ] || { echo "${HOST_IDS[i]} の値が共通の値と同じです" >&2; exit 1; }
    done
fi
unset value values

# 切り替え先で root として動かす。引数は値を書いたファイル
apply_script() {
    cat <<'APPLY'
set -euo pipefail
env_file=/etc/ops-dashboard-host-stats.env
token="$(cat "$1")"
[ -n "$token" ] && [ -f "$env_file" ]

umask 077
backup="$(mktemp "$env_file.old.XXXXXX")"
next="$(mktemp "$env_file.new.XXXXXX")"
trap 'rm -f "$backup" "$next"' EXIT
cp "$env_file" "$backup"
{
    grep -v '^HOST_STATS_TOKEN=' "$env_file" || true
    printf 'HOST_STATS_TOKEN=%s\n' "$token"
} >"$next"
mv "$next" "$env_file"

# 定期実行と同じ起こし方で1回送る。200 以外はエージェントが失敗で終わる
send() {
    if [ "$(uname)" = Darwin ]; then
        /bin/bash -c "set -a; . $env_file; set +a; /opt/ops-dashboard-host-stats/agent-macos.sh"
    else
        systemctl start ops-dashboard-host-stats.service
    fi
}
if ! send; then
    cp "$backup" "$env_file"
    echo "送信に失敗したため、元の設定へ戻しました" >&2
    exit 1
fi
echo "切り替えて、送信できることを確かめました"
APPLY
}

failed=0
for arg in "$@"; do
    id="${arg%%=*}"
    target="${arg#*=}"
    case " ${HOST_IDS[*]} " in
        *" $id "*) ;;
        *) echo "知らないホストIDです: $id" >&2; exit 2 ;;
    esac

    if [ "$id" = "$(hostname -s)" ] && [ "$arg" = "$id" ]; then
        run=(bash -c)
        run_tty=(bash -c)
    else
        run=(ssh "$target")
        run_tty=(ssh -t "$target")
    fi

    echo "== $id"
    if ! dir="$("${run[@]}" 'mktemp -d /tmp/host-token.XXXXXX' </dev/null)"; then
        echo "$id に接続できません" >&2
        failed=1
        continue
    fi
    if apply_script | "${run[@]}" "cat > $dir/apply.sh" &&
        op read "$OP_ITEM/host-stats-token-$id" | "${run[@]}" "umask 077; cat > $dir/token"; then
        "${run_tty[@]}" "sudo bash $dir/apply.sh $dir/token; rc=\$?; rm -rf $dir; exit \$rc" || failed=1
    else
        "${run[@]}" "rm -rf $dir" </dev/null || true
        failed=1
    fi
done
exit "$failed"
