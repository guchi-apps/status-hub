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

// 版上げ（sync-version.mjs）が毎リリース書き換える行。これだけの差分は配布物の変更とみなさない
const VERSION_LINE = /^[+-][\t ]*(MARKETING_VERSION|CURRENT_PROJECT_VERSION) = [^;]+;[\t ]*$/;

/** `git diff -U0` の出力から、配布物に影響する変更行だけを返す（純関数）。 */
export function meaningfulChangeLines(diffText) {
  return diffText
    .split("\n")
    .filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---)/.test(line))
    .filter((line) => !VERSION_LINE.test(line));
}

/** 意味のある変更行を持つファイルだけを、diff の見出しから拾う（版番号だけのpbxprojは含めない）。 */
export function changedFilesOf(diffText) {
  const files = [];
  for (const block of diffText.split(/^diff --git /m).slice(1)) {
    const name = block.match(/^a\/(.+?) b\//)?.[1];
    if (name && meaningfulChangeLines(block).length > 0) files.push(name);
  }
  return files;
}

function decide({ base, head = "HEAD" }) {
  const baseRef = base ?? latestDistributedTag();
  if (!baseRef) {
    return { needed: true, reason: "TestFlightへの配布実績が無い（初回）", changedFiles: [] };
  }
  const diff = git(["diff", "-U0", `${baseRef}..${head}`, "--", ...DISTRIBUTED_PATHSPEC]);
  const changedFiles = changedFilesOf(diff);
  return changedFiles.length === 0
    ? { needed: false, reason: `${baseRef} 以降、配布物（Swift・Xcode設定・アセット）に変更なし（版番号の更新のみを除く）`, changedFiles }
    : { needed: true, reason: `${baseRef} 以降、配布物の${changedFiles.length}ファイルに変更あり`, changedFiles };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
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
}
