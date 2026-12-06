#!/usr/bin/env bash
# 署名なし（CODE_SIGNING_ALLOWED=NO）で作ったアーカイブの .app・.appex を、証明書を使わない
# 仮署名（ad-hoc）で署名し直し、entitlements を埋め込む（#789）。
#
#   ios/scripts/embed-entitlements.sh <StatusHub.xcarchive>
#
# なぜ要るか: 書き出し（xcodebuild -exportArchive）のクラウド署名は、アーカイブ内の署名にある
# entitlements を元に配布用の署名を作る。署名なしのアーカイブには entitlements が無いので、
# aps-environment（APNs）も keychain-access-groups（ウィジェットとのKeychain共有）も成果物から落ち、
# TestFlight版で端末トークンが取れなかった。Xcode に ad-hoc 署名させる指定（CODE_SIGN_IDENTITY=-）は
# iOS では「provisioning profile が要る」で止まるため、codesign で直接署名する。
#
# - entitlements はターゲットの .entitlements を読み、$(AppIdentifierPrefix) をチームIDで展開して、
#   Xcodeの開発署名と同じく application-identifier・team-identifier を足す
# - 拡張を先に、本体を最後に署名する（外側の署名が内側の署名を封じるため）
# - 下の表に無い拡張が入っていたら止める（拡張を足したのにentitlementsが黙って落ちるのを防ぐ）
# - 開発用証明書は作らない・使わない（使い捨てランナーが証明書を溜めないため）
#
# Mac の /bin/bash（3.2）でも動く書き方にしている。
set -euo pipefail

ARCHIVE="${1:?使い方: embed-entitlements.sh <xcarchive>}"
TEAM_ID="6AA3WFTR94"
IOS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ARCHIVE/Products/Applications/StatusHub.app"

# 「アーカイブ内の相対パス<TAB>entitlementsファイル」。本体は最後に置く
TARGETS="PlugIns/UsageWidget.appex	$IOS_DIR/Config/UsageWidget.entitlements
.	$IOS_DIR/Config/StatusHub.entitlements"

[ -d "$APP" ] || { echo "::error::$APP がありません" >&2; exit 1; }

# 表に無い拡張が無いかを先に確かめる
if [ -d "$APP/PlugIns" ]; then
  for ext in "$APP"/PlugIns/*; do
    [ -e "$ext" ] || continue
    rel="PlugIns/$(basename "$ext")"
    if ! printf '%s\n' "$TARGETS" | cut -f1 | grep -qxF "$rel"; then
      echo "::error::$rel の entitlements が embed-entitlements.sh の表にありません。拡張を足したら表にも足してください" >&2
      exit 1
    fi
  done
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

printf '%s\n' "$TARGETS" | while IFS="$(printf '\t')" read -r rel src; do
  bundle="$APP"
  [ "$rel" = "." ] || bundle="$APP/$rel"
  [ -d "$bundle" ] || { echo "::error::$bundle がありません" >&2; exit 1; }
  bundle_id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$bundle/Info.plist")
  ent="$WORK/$(basename "$bundle").entitlements"
  sed "s/\$(AppIdentifierPrefix)/${TEAM_ID}./g" "$src" > "$ent"
  /usr/libexec/PlistBuddy -c "Add :application-identifier string ${TEAM_ID}.${bundle_id}" "$ent" >/dev/null
  /usr/libexec/PlistBuddy -c "Add :com.apple.developer.team-identifier string ${TEAM_ID}" "$ent" >/dev/null
  if grep -q '\$(' "$ent"; then
    echo "::error::$src に展開できない変数が残っています" >&2
    exit 1
  fi
  codesign --force --sign - --timestamp=none --generate-entitlement-der --entitlements "$ent" "$bundle"
  echo "仮署名: ${rel}（${bundle_id}）"
done
