#!/usr/bin/env bash
# .app（または .ipa）の署名に、通知とウィジェットに要る entitlements が入っているかを確かめる（#789）。
#
#   ios/scripts/verify-entitlements.sh <StatusHub.app | StatusHub.ipa> <development|production>
#
# 確かめるもの:
# - 本体の aps-environment が期待どおり（アーカイブ直後は development、TestFlight用の書き出し後は production）
# - 本体と UsageWidget.appex の keychain-access-groups に共有グループ（<チームID>.com.gucchii.statushub.widget）がある
# 署名なしのアーカイブを書き出すと、どちらも黙って落ちたまま配布される（TestFlight 201・301）。
# 結果は標準出力へ。GITHUB_STEP_SUMMARY があればサマリーにも書く。Mac の /bin/bash（3.2）でも動く。
set -euo pipefail

TARGET="${1:?使い方: verify-entitlements.sh <app|ipa> <development|production>}"
EXPECTED_APS="${2:?development か production を指定してください}"
GROUP="6AA3WFTR94.com.gucchii.statushub.widget"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

case "$TARGET" in
  *.ipa)
    ditto -x -k "$TARGET" "$WORK/ipa"
    APP="$(ls -d "$WORK"/ipa/Payload/*.app | head -n 1)"
    ;;
  *) APP="$TARGET" ;;
esac

# 署名の entitlements を plist で取り出す。署名が無ければ空
entitlements() {
  codesign -d --entitlements - --xml "$1" 2>/dev/null > "$2" || true
  [ -s "$2" ] || echo '<plist version="1.0"><dict/></plist>' > "$2"
}
value() { /usr/libexec/PlistBuddy -c "Print :$2" "$1" 2>/dev/null || true; }

problems=""
report=""

entitlements "$APP" "$WORK/app.plist"
aps=$(value "$WORK/app.plist" aps-environment)
app_groups=$(value "$WORK/app.plist" keychain-access-groups)
report="${report}- 本体 aps-environment: \`${aps:-（なし）}\`
"
[ "$aps" = "$EXPECTED_APS" ] || problems="${problems}本体の aps-environment が ${EXPECTED_APS} ではありません（${aps:-なし}）。"
if printf '%s\n' "$app_groups" | grep -qF "$GROUP"; then
  report="${report}- 本体 keychain-access-groups: \`${GROUP}\` あり
"
else
  report="${report}- 本体 keychain-access-groups: なし
"
  problems="${problems}本体の keychain-access-groups に ${GROUP} がありません。"
fi

WIDGET="$APP/PlugIns/UsageWidget.appex"
if [ -d "$WIDGET" ]; then
  entitlements "$WIDGET" "$WORK/widget.plist"
  widget_groups=$(value "$WORK/widget.plist" keychain-access-groups)
  if printf '%s\n' "$widget_groups" | grep -qF "$GROUP"; then
    report="${report}- UsageWidget keychain-access-groups: \`${GROUP}\` あり
"
  else
    report="${report}- UsageWidget keychain-access-groups: なし
"
    problems="${problems}UsageWidget の keychain-access-groups に ${GROUP} がありません。"
  fi
else
  problems="${problems}UsageWidget.appex がありません。"
fi

printf '%s' "$report"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "## iOS TestFlight: 署名のentitlements（$(basename "$TARGET")）"
    echo
    printf '%s' "$report"
  } >> "$GITHUB_STEP_SUMMARY"
fi
if [ -n "$problems" ]; then
  echo "::error::${problems}" >&2
  exit 1
fi
echo "OK: entitlements は期待どおりです（aps-environment=${EXPECTED_APS}）"
