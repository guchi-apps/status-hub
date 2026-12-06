#!/usr/bin/env bash
# ウィジェットを見本データでMacのシミュレータに実際に描画させ、PNGと manifest.json を書き出す（#6025）。
# issue-deckの「iOS拡張」画面が配置イメージ図として表示する画像の元。
#
#   ios/scripts/render-widget-snapshots.sh <出力先ディレクトリ>
#
# 呼ぶのは主に issue-deck の poller（`scripts/run-ios-widget-snapshot.sh`）で、出力先の中身を
# issue-deck へ送る。**この名前・引数・出力の形が各アプリ共通の取り決め**（docs/ios-app.md「ウィジェットの実描画」）。
#
# 中身は remote-build-check.sh と同じく ios/ を Mac へ送り、テストターゲット（StatusHubSnapshotTests）を
# `xcodebuild test` で実行する。テストが `SNAPSHOT_OUT` に画像と manifest.json を書く（ios/SnapshotTests）。
#
# 環境変数（すべて任意）:
#   MAC_HOST      SSH先（既定 guchimac-mini）。local を指定するか、Mac 自身（Darwin）で実行するとSSHせずローカルで実行する
#   MAC_WORK_DIR  Mac 上の作業ディレクトリ（既定 /tmp/status-hub-widget-snapshots）。毎回この中身を置き換える
set -euo pipefail

OUT_DIR="${1:-}"
if [[ -z "$OUT_DIR" ]]; then
  echo "Usage: ios/scripts/render-widget-snapshots.sh <出力先ディレクトリ>" >&2
  exit 2
fi
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

HOST="${MAC_HOST:-guchimac-mini}"
WORK_DIR="${MAC_WORK_DIR:-/tmp/status-hub-widget-snapshots}"
IOS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ "$HOST" == "local" || "$(uname -s)" == "Darwin" ]]; then
  LOCAL=1
else
  LOCAL=0
fi

# 書き出し本体。Macのシミュレータから空いているiPhoneを1台選んでテストを実行する。
# テストのプロセスへは`TEST_RUNNER_`を外した名前（SNAPSHOT_OUT）で環境変数が渡る。
# SSH 先のログインシェルは zsh なので bash -l -s へ標準入力で渡す（remote-build-check.sh と同じ）
render_script() {
  cat <<EOS
set -euo pipefail
cd '$WORK_DIR/ios'
rm -rf '$WORK_DIR/out'
mkdir -p '$WORK_DIR/out'
device="\$(xcrun simctl list devices available | sed -n 's/^ *\\(iPhone[^(]*[^ (]\\) *(.*/\\1/p' | head -n 1)"
if [[ -z "\$device" ]]; then
  echo "使えるiPhoneのシミュレータがありません" >&2
  exit 1
fi
echo "シミュレータ: \$device"
set -o pipefail
# TEST_RUNNER_ 付きの変数は「xcodebuild の環境変数」として渡す（引数に書くとビルド設定になり、テストへ届かない）
TEST_RUNNER_SNAPSHOT_OUT='$WORK_DIR/out' xcodebuild test \\
  -project StatusHub.xcodeproj -scheme StatusHubSnapshots -configuration Debug \\
  -destination "platform=iOS Simulator,name=\$device" \\
  -derivedDataPath '$WORK_DIR/DerivedData' \\
  CODE_SIGNING_ALLOWED=NO 2>&1 | tail -n 15
if [[ ! -s '$WORK_DIR/out/manifest.json' ]]; then
  echo "manifest.json が書き出されていません（テストが見送られた可能性があります）" >&2
  exit 1
fi
EOS
}

if ((LOCAL)); then
  mkdir -p "$WORK_DIR/ios"
  rsync -a --delete --exclude build --exclude DerivedData "$IOS_DIR/" "$WORK_DIR/ios/"
  render_script | bash -l -s
  rsync -a --delete "$WORK_DIR/out/" "$OUT_DIR/"
else
  ssh "$HOST" "mkdir -p '$WORK_DIR'"
  rsync -az --delete --exclude build --exclude DerivedData "$IOS_DIR/" "$HOST:$WORK_DIR/ios/"
  render_script | ssh "$HOST" "bash -l -s"
  rsync -az --delete "$HOST:$WORK_DIR/out/" "$OUT_DIR/"
fi

echo "書き出しました: $OUT_DIR"
