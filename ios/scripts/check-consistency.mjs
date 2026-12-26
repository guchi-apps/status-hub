#!/usr/bin/env node
// サーバー（TypeScript）とiOSアプリ（Swift）で揃えておく値・判定が食い違っていないかを照合する（#760）。
// Xcodeの無い環境（subpc・CI）でも動く。`npm test` の `src/lib/native-auth/ios-consistency.test.ts`
// が同じ関数を使う。単独でも `node ios/scripts/check-consistency.mjs` で実行できる。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path) => readFileSync(join(root, path), "utf-8");

/** 問題の一覧を返す（空なら整合している）。 */
export function checkConsistency() {
  const problems = [];
  const appConfig = read("ios/StatusHub/AppConfig.swift");
  const nativeApp = read("src/lib/native-auth/native-app.ts");
  const csrfHeaders = read("src/lib/csrf-headers.ts");
  const webViewModel = read("ios/StatusHub/WebViewModel.swift");
  const nativeAuth = read("ios/StatusHub/NativeAuth.swift");
  const loginPage = read("src/app/login/page.tsx");
  const notifications = read("src/components/usage-notifications.tsx");
  const pbxproj = read("ios/StatusHub.xcodeproj/project.pbxproj");
  const pushCenter = read("ios/StatusHub/PushCenter.swift");
  const nativePush = read("src/lib/push/native-push-client.ts");
  const apns = read("src/lib/push/apns.ts");
  const entitlements = read("ios/Config/StatusHub.entitlements");

  const swiftScheme = appConfig.match(/authCallbackScheme = "([^"]+)"/)?.[1];
  const tsScheme = nativeApp.match(/NATIVE_SCHEME = "([^"]+)"/)?.[1];
  if (!swiftScheme || swiftScheme !== tsScheme) {
    problems.push(`戻り先スキームが一致しません: Swift=${swiftScheme} / TS=${tsScheme}`);
  }

  // 戻り先のホスト（auth-callback）
  if (!nativeApp.includes("://auth-callback")) problems.push("native-app.ts に auth-callback がありません");
  if (!webViewModel.includes('"auth-callback"')) problems.push("WebViewModel.swift に auth-callback がありません");

  // CSRF対策のヘッダ（consumeが求める）
  const swiftHeaderName = appConfig.match(/csrfHeaderName = "([^"]+)"/)?.[1];
  const swiftHeaderValue = appConfig.match(/csrfHeaderValue = "([^"]+)"/)?.[1];
  const tsHeaderName = csrfHeaders.match(/REQUESTED_WITH_HEADER = "([^"]+)"/)?.[1];
  const tsHeaderValue = csrfHeaders.match(/REQUESTED_WITH_VALUE = "([^"]+)"/)?.[1];
  if (!swiftHeaderName || swiftHeaderName !== tsHeaderName || swiftHeaderValue !== tsHeaderValue) {
    problems.push(
      `CSRFヘッダが一致しません: Swift=${swiftHeaderName}:${swiftHeaderValue} / TS=${tsHeaderName}:${tsHeaderValue}`,
    );
  }

  // 横取りするパスは、Web版のログイン画面のリンク先と同じ
  if (!appConfig.includes('"/auth/signin"')) problems.push("AppConfig.swift が /auth/signin を横取りしていません");
  if (!loginPage.includes('href="/auth/signin"')) problems.push("ログイン画面のリンク先が /auth/signin ではありません");

  // 引き継ぎの経路
  for (const path of ["auth/native/start", "/auth/native/consume"]) {
    if (!webViewModel.includes(path)) problems.push(`WebViewModel.swift が ${path} を使っていません`);
  }

  // 失敗時に開くログイン画面の error は、Web版が文言を持つキーだけ
  for (const key of webViewModel.matchAll(/\/login\?error=([a-z_]+)/g)) {
    if (!loginPage.includes(`${key[1]}:`)) problems.push(`ログイン画面に error=${key[1]} の文言がありません`);
  }

  // User-Agentの識別子（通知の行がこれでアプリ内かを見分ける）
  if (!appConfig.includes("StatusHubIOS/") || !notifications.includes("StatusHubIOS")) {
    problems.push("User-Agentの識別子 StatusHubIOS が AppConfig.swift と usage-notifications.tsx で揃っていません");
  }

  // 同一オリジン判定は、スキーム・ホスト・ポートまで見る（StatusHub外はWebViewへ読み込まない）
  if (!/url\.scheme == baseURL\.scheme && url\.host == baseURL\.host && url\.port == baseURL\.port/.test(appConfig)) {
    problems.push("AppConfig.isAppURL がスキーム・ホスト・ポートの一致を見ていません");
  }
  if (!/openExternally\(url\)\s*\n\s*return \.cancel/.test(webViewModel)) {
    problems.push("WebViewModel.swift が外部URLをSafariで開いて .cancel していません");
  }

  // 認証シートは毎回エフェメラル（Safariの既存セッションに触れない）
  if (!nativeAuth.includes("prefersEphemeralWebBrowserSession = true")) {
    problems.push("認証シートがエフェメラルではありません");
  }

  // Bundle ID・表示名
  if (!pbxproj.includes("PRODUCT_BUNDLE_IDENTIFIER = com.gucchii.statushub;")) {
    problems.push("Bundle ID が com.gucchii.statushub ではありません");
  }
  if (!pbxproj.includes("INFOPLIST_KEY_CFBundleDisplayName = StatusHub;")) problems.push("表示名が StatusHub ではありません");

  // iPad対応（#890）: アプリと拡張の Debug・Release が iPhone・iPad 向けで、iPad は4方向（ウィンドウのサイズ変更の条件）
  if ((pbxproj.match(/TARGETED_DEVICE_FAMILY = "1,2";/g) ?? []).length !== 4) {
    problems.push("アプリとウィジェットの Debug・Release が TARGETED_DEVICE_FAMILY = \"1,2\" ではありません");
  }
  const ipadOrientations = [...pbxproj.matchAll(/INFOPLIST_KEY_UISupportedInterfaceOrientations_iPad = "([^"]+)";/g)];
  if (ipadOrientations.length !== 2 || ipadOrientations.some(([, value]) => new Set(value.split(" ")).size !== 4)) {
    problems.push("Debug・Release の iPad の向きが4方向ではありません");
  }
  // 複数ウィンドウは無効。通知のハンドラ（PushCenter）がウィンドウ1つを前提にしている
  const infoPlist = read("ios/Config/StatusHub-Info.plist");
  if (
    !/<key>UIApplicationSupportsMultipleScenes<\/key>\s*<false\/>/.test(infoPlist) ||
    pbxproj.includes("INFOPLIST_KEY_UIApplicationSceneManifest_Generation")
  ) {
    problems.push("複数ウィンドウが無効になっていません（UIApplicationSupportsMultipleScenes = false）");
  }

  // ネイティブ通知（APNs。#763）: メッセージハンドラ名・前面復帰の合図・宛先の接頭辞・送信先のトピック
  const swiftHandler = pushCenter.match(/messageHandlerName = "([^"]+)"/)?.[1];
  const tsHandler = nativePush.match(/NATIVE_PUSH_HANDLER = "([^"]+)"/)?.[1];
  if (!swiftHandler || swiftHandler !== tsHandler) {
    problems.push(`通知のメッセージハンドラ名が一致しません: Swift=${swiftHandler} / TS=${tsHandler}`);
  }
  const swiftRefresh = pushCenter.match(/refreshEventName = "([^"]+)"/)?.[1];
  const tsRefresh = nativePush.match(/NATIVE_PUSH_REFRESH_EVENT = "([^"]+)"/)?.[1];
  if (!swiftRefresh || swiftRefresh !== tsRefresh) {
    problems.push(`通知の状態を読み直す合図が一致しません: Swift=${swiftRefresh} / TS=${tsRefresh}`);
  }
  const clientPrefix = nativePush.match(/NATIVE_PUSH_ENDPOINT_PREFIX = "([^"]+)"/)?.[1];
  const serverPrefix = apns.match(/APNS_ENDPOINT_PREFIX = "([^"]+)"/)?.[1];
  if (!clientPrefix || clientPrefix !== serverPrefix) {
    problems.push(`APNsの宛先の接頭辞が一致しません: 画面=${clientPrefix} / サーバー=${serverPrefix}`);
  }
  const topic = apns.match(/APNS_TOPIC = "([^"]+)"/)?.[1];
  if (!topic || !pbxproj.includes(`PRODUCT_BUNDLE_IDENTIFIER = ${topic};`)) {
    problems.push(`APNsのトピック（${topic}）が Bundle ID と一致しません`);
  }
  if (!/<key>aps-environment<\/key>/.test(entitlements)) problems.push("entitlements に aps-environment がありません");
  if ((pbxproj.match(/CODE_SIGN_ENTITLEMENTS = Config\/StatusHub\.entitlements;/g) ?? []).length !== 2) {
    problems.push("Debug・Release の両方に CODE_SIGN_ENTITLEMENTS = Config/StatusHub.entitlements がありません");
  }

  // ウィジェット（#778）: トークンの受け渡し（メッセージハンドラ名）・読み取りAPIの宛先・Keychain共有グループ
  const widgetSession = read("ios/Shared/WidgetSession.swift");
  const widgetBridgeSwift = read("ios/StatusHub/WidgetBridge.swift");
  const widgetBridgeTs = read("src/lib/widget-bridge.ts");
  const widgetEntitlements = read("ios/Config/UsageWidget.entitlements");
  const widgetSnapshotApi = read("ios/Shared/UsageSnapshot.swift");
  const publicPaths = read("src/lib/public-paths.ts");
  const swiftWidgetHandler = widgetBridgeSwift.match(/messageHandlerName = "([^"]+)"/)?.[1];
  const tsWidgetHandler = widgetBridgeTs.match(/WIDGET_HANDLER = "([^"]+)"/)?.[1];
  if (!swiftWidgetHandler || swiftWidgetHandler !== tsWidgetHandler) {
    problems.push(`ウィジェットのメッセージハンドラ名が一致しません: Swift=${swiftWidgetHandler} / TS=${tsWidgetHandler}`);
  }
  const widgetBaseUrl = widgetSession.match(/serverBaseURL = URL\(string: "([^"]+)"\)!/)?.[1];
  const appBaseUrl = appConfig.match(/baseURL = URL\(string: "([^"]+)"\)!/)?.[1];
  if (!widgetBaseUrl || widgetBaseUrl !== appBaseUrl) {
    problems.push(`ウィジェットの接続先がアプリと一致しません: ウィジェット=${widgetBaseUrl} / アプリ=${appBaseUrl}`);
  }
  if (!widgetSnapshotApi.includes('"api/widget/usage"') || !publicPaths.includes('"/api/widget/usage"')) {
    problems.push("ウィジェットの読み取りAPI（api/widget/usage）が Swift と public-paths.ts で揃っていません");
  }
  const keychainGroup = (plist) => plist.match(/<key>keychain-access-groups<\/key>\s*<array>\s*<string>([^<]+)<\/string>/)?.[1];
  if (!keychainGroup(entitlements) || keychainGroup(entitlements) !== keychainGroup(widgetEntitlements)) {
    problems.push("アプリとウィジェットの keychain-access-groups の先頭が一致しません（トークンを共有できません）");
  }
  if (!read("ios/Config/StatusHub-Info.plist").includes("<string>statushub</string>")) {
    problems.push("StatusHub-Info.plist に URLスキーム statushub がありません（ウィジェットのタップでアプリが開けません）");
  }
  if (!read("ios/Shared/HostSnapshot.swift").includes('"api/widget/hosts"') || !publicPaths.includes('"/api/widget/hosts"')) {
    problems.push("ホスト状況ウィジェットの読み取りAPI（api/widget/hosts）が Swift と public-paths.ts で揃っていません");
  }
  if (!widgetSession.includes('"statushub://hosts"') || !read("ios/StatusHub/WebViewModel.swift").includes('case "hosts"')) {
    problems.push("ホスト状況ウィジェットのタップ先（statushub://hosts）をアプリが受けていません");
  }
  if (!widgetSession.includes('"statushub://usage"') || !read("ios/StatusHub/WebViewModel.swift").includes('case "usage"')) {
    problems.push("ウィジェットのタップ先（statushub://usage）をアプリが受けていません");
  }

  // 開発用のURLをコミットしていない
  if (!/baseURL = URL\(string: "https:\/\/admin\.gucchii\.com\/"\)!/.test(appConfig)) {
    problems.push("AppConfig.baseURL が本番URLではありません（開発用のまま？）");
  }

  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkConsistency();
  if (problems.length > 0) {
    for (const problem of problems) console.error(`✖ ${problem}`);
    process.exit(1);
  }
  console.log("iOSアプリとサーバーの整合: OK");
}
