import assert from "node:assert/strict";
import { test } from "node:test";
import { changedFilesOf, meaningfulChangeLines } from "../../ios/scripts/ios-changes.mjs";

const pbxprojVersionOnly = `diff --git a/ios/StatusHub.xcodeproj/project.pbxproj b/ios/StatusHub.xcodeproj/project.pbxproj
--- a/ios/StatusHub.xcodeproj/project.pbxproj
+++ b/ios/StatusHub.xcodeproj/project.pbxproj
@@ -10 +10 @@
-\t\t\t\tMARKETING_VERSION = 0.67.0;
+\t\t\t\tMARKETING_VERSION = 0.67.1;
@@ -20 +20 @@
-\t\t\t\tCURRENT_PROJECT_VERSION = 1;
+\t\t\t\tCURRENT_PROJECT_VERSION = 2;
`;

const swiftChange = `diff --git a/ios/StatusHub/AppConfig.swift b/ios/StatusHub/AppConfig.swift
--- a/ios/StatusHub/AppConfig.swift
+++ b/ios/StatusHub/AppConfig.swift
@@ -1 +1 @@
-let a = 1
+let a = 2
`;

test("版番号の行だけの差分は変更なしとみなす", () => {
  assert.deepEqual(meaningfulChangeLines(pbxprojVersionOnly), []);
  assert.deepEqual(changedFilesOf(pbxprojVersionOnly), []);
});

test("版番号以外の変更があるファイルだけを拾う", () => {
  const files = changedFilesOf(pbxprojVersionOnly + swiftChange);
  assert.deepEqual(files, ["ios/StatusHub/AppConfig.swift"]);
});

test("pbxprojに版番号以外の変更が混ざればそのファイルも拾う", () => {
  const mixed = `${pbxprojVersionOnly}-\t\t\t\tFOO = 1;\n+\t\t\t\tFOO = 2;\n`;
  assert.deepEqual(changedFilesOf(mixed), ["ios/StatusHub.xcodeproj/project.pbxproj"]);
});
