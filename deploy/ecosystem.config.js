const path = require("node:path");

module.exports = {
  apps: [
    {
      name: "ops-dashboard",
      script: "node_modules/next/dist/bin/next",
      args: "start",
      cwd: path.resolve(__dirname, ".."),
      // 複数プロセスにしない。プロセス内の状態に依存する処理が複数ある:
      // iOSログインの引き継ぎコード（src/lib/native-auth/handoff.ts）、Uptime Kumaの登録の直列化、
      // 30秒タイマー（src/instrumentation.ts）、各種キャッシュ。増やすなら先にこれらの保管先を見直す（#767）。
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      // メモリ2GBのVPS上でNext.jsが10本常駐しており、Nodeの既定ヒープ上限
      // （1プロセスあたり約1006MB）ではGCが働かず各プロセスが数百MBを抱え込む。
      // 上限を明示して早めにGCさせる。max_memory_restart は暴走時の保険。
      // 詳細: https://github.com/guchi-apps/vps/issues/62
      // `--max-semi-space-size=8`は若い世代（new space）の上限（issue-deck#3017・#3027）。Node 24は
      // 既定でここを大きく取り、不要なオブジェクトを抱えたままヒープが膨らむため明示して抑える。
      // Nodeのメジャーを上げたら測り直す（既定値はV8の版で変わる）。
      node_args: "--max-old-space-size=128 --max-semi-space-size=8",
      max_memory_restart: "320M",
      // PM2 は max_memory_restart による再起動やサーバー再起動後の resurrect で
      // プロセスを起動し直す際、pm2 start 時に指定した --env production を失って
      // 既定の env にフォールバックすることがある。development で起動されると
      // Apache のプロキシ先（127.0.0.1:3110）と食い違って 503 になるため、
      // 既定の env も本番と同じ値にしておく。
      env: {
        NODE_ENV: "production",
        PORT: process.env.PORT || 3110,
      },
      env_production: {
        NODE_ENV: "production",
        PORT: process.env.PORT || 3110,
      },
    },
  ],
};
