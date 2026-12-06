#!/usr/bin/env node
// iOSアプリ本体（TestFlightへ配るバイナリ）の更新が要るかを判定する。
//
//   node ios/scripts/ios-changes.mjs [--base <ref>] [--head <ref>] [--json]
//
// 比べる相手（--base）の既定は「最後にTestFlightへ配布し終えたコミット」＝タグ
// `ios-testflight/<ビルド番号>` のうち最新のもの。印が無い（初回）ときは要配布とする。
// 印は内部グループへの割当てが済んだあとにだけ付けるので、途中で失敗した配布の変更も次の判定に残る。
// 画面と機能はWeb版から読み込むため、Webだけの変更では配らない。

import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const TAG_PREFIX = "ios-testflight/";

// 配布物に入るパスだけ。README・scripts・SnapshotTests（issue-deckの画像書き出し用）は入らない。
// ウィジェット拡張（UsageWidget。#778）・共有コード（Shared）・署名の設定（Config）は、アプリに埋め込まれて配られる
const DISTRIBUTED_PATHSPEC = [
  "ios/StatusHub",
  "ios/StatusHub.xcodeproj",
  "ios/UsageWidget",
  "ios/Shared",
  "ios/Config",
];

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const git = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

function latestDistributedTag() {
  const tags = git(["tag", "--list", `${TAG_PREFIX}*`, "--sort=-version:refname"]);
  return tags.split("\n").filter(Boolean)[0] ?? null;
}

function decide({ base, head = "HEAD" }) {
  const baseRef = base ?? latestDistributedTag();
  if (!baseRef) {
    return { needed: true, reason: "TestFlightへの配布実績が無い（初回）", changedFiles: [] };
  }
  const changedFiles = git(["diff", "--name-only", `${baseRef}..${head}`, "--", ...DISTRIBUTED_PATHSPEC])
    .split("\n")
    .filter(Boolean);
  return changedFiles.length === 0
    ? { needed: false, reason: `${baseRef} 以降、配布物（Swift・Xcode設定・アセット）に変更なし`, changedFiles }
    : { needed: true, reason: `${baseRef} 以降、配布物の${changedFiles.length}ファイルに変更あり`, changedFiles };
}

const args = process.argv.slice(2);
const options = {};
let json = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--base") options.base = args[++i];
  else if (args[i] === "--head") options.head = args[++i];
  else if (args[i] === "--json") json = true;
  else throw new Error(`知らない引数: ${args[i]}`);
}

const result = decide(options);
if (json) {
  console.log(JSON.stringify(result));
} else {
  console.log(`${result.needed ? "要配布" : "配布不要"}: ${result.reason}`);
  for (const file of result.changedFiles) console.log(`  ${file}`);
}
