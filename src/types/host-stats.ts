/** 使用量（メモリ・Swap・ディスク共通） */
export interface HostStatsUsage {
    usedBytes: number
    totalBytes: number
    usedPercent: number
}

/** macOSのメモリ圧迫レベル。Activity Monitorの「メモリプレッシャー」の緑・黄・赤に当たる（#755） */
export type HostMemoryPressure = "normal" | "warning" | "critical"

export interface HostStatsDisk extends HostStatsUsage {
    path: string
}

export interface HostStatsService {
    name: string
    /** systemctl is-active の出力（active / inactive / failed など） */
    state: string
    active: boolean
}

/**
 * 定期ジョブ（systemd timer）1本分の状態。
 *
 * `services` の `systemctl is-active` では oneshot のジョブを扱えない。実行していない間は
 * ずっと `inactive` で、成功して終わったのか失敗して終わったのかを区別できないため、
 * タイマーと .service の両方から「最後にいつ動いて、どう終わったか」を集めて別に持つ（#75）。
 */
export interface HostStatsTimer {
    /** 設定に書かれたままの名前。ユーザー単位のユニットは `guchi@aide-zaim-sync` の形になる */
    name: string
    /** 実際に問い合わせた systemd ユニット名（`aide-zaim-sync.timer`） */
    unit: string
    /** ユーザー単位のユニットのときだけ入る、そのユーザー名 */
    user?: string
    /**
     * 状態を取得できたか。
     * false は「ジョブが壊れている」ではなく「エージェントから systemd に問い合わせられなかった」
     * ことを表す。取得できていないものを異常として鳴らすと誤検知になるため、両者を区別する。
     */
    available: boolean
    /** ユニットが存在するか（LoadState=loaded） */
    loaded?: boolean
    /** タイマーが起動しているか（ActiveState=active） */
    active?: boolean
    /** UnitFileState（enabled / disabled / static / masked など） */
    enabled?: string
    /** タイマーが最後に発火した時刻（ISO 8601） */
    lastTriggerAt?: string
    /** 次に発火する予定の時刻（ISO 8601）。予定を持たないタイマーでは undefined */
    nextElapseAt?: string
    /** 直近の実行結果（systemd の Result。success / exit-code / timeout など） */
    result?: string
    /** 直近の実行の終了ステータス */
    exitStatus?: number
    /** 直近の実行が終わった時刻（ISO 8601） */
    lastFinishedAt?: string
    /** いま実行中か。実行中は「予定を過ぎている」と数えない */
    running?: boolean
}

/**
 * センサー1台分の取得状況（#581）。
 *
 * ホストの死活とは別に「センサーの値が取れているか」を見るためのもの。Pi Zero W の SwitchBot 取得は
 * 一部のセンサーだけ見つからなくても終了コード0で終わる（部分成功）ため、定期ジョブの結果だけでは
 * 片方の停止に気づけない。取得スクリプトがセンサーごとに書き残した時刻をエージェントが送ってくる。
 */
export interface HostStatsSensor {
    /** センサーの表示名（取得側の設定の name） */
    name: string
    /** 最後に取得を試みた時刻（ISO 8601）。一度も試みていなければ undefined */
    lastAttemptAt?: string
    /** 最後に取得・送信まで成功した時刻（ISO 8601）。一度も成功していなければ undefined */
    lastSuccessAt?: string
    /** 直近の試行の結果（success / not_found / post_failed など、取得側が決める短い語） */
    lastResult?: string
}

/**
 * センサーの取得状況のまとまり。
 * `HOST_STATS_SENSOR_STATUS_FILE` を設定していないホストは項目ごと送ってこないため undefined。
 */
export interface HostStatsSensors {
    /**
     * 状態ファイルを読めたか。false は「センサーが止まっている」ではなく「取得側がまだ書いていない・
     * 読めなかった」ことを表す。0件を正常と取り違えないよう、空の一覧とは区別する。
     */
    available: boolean
    items: HostStatsSensor[]
}

/** 資源を食っている上位プロセス。CPU順とメモリ順で同じ形のものを別々に持つ */
export interface HostStatsProcess {
    name: string
    cpuPercent: number
    /** 常駐セットサイズ（RSS）。これを送らない世代のエージェントでは undefined */
    memoryBytes?: number
}

/** アプリ1つ分の資源。アプリの置き場（HOST_STATS_APPS_ROOT）直下のディレクトリが1アプリ */
export interface HostStatsApp {
    /** ディレクトリ名 */
    name: string
    /** 作業ディレクトリがこのアプリ配下にあるプロセスの PSS 合計（読めない環境では RSS で代用） */
    memoryBytes: number
    /** そのプロセス数。動いていないアプリは 0 */
    processes: number
    /** ディレクトリの使用量。まだ測っていない（キャッシュを置けない）ときは undefined */
    diskBytes?: number
}

/**
 * アプリ別のメモリ・ディスク使用量（#226）。
 * `HOST_STATS_APPS_ROOT` を設定していないホストや、これを送らない世代のエージェントでは undefined。
 */
export interface HostStatsApps {
    /** 集計したディレクトリ（例: /home/github-user/apps） */
    root: string
    items: HostStatsApp[]
    /** 置き場のファイルシステムの使用量。ディスク内訳の分母に使う */
    disk?: HostStatsUsage
    /** ディスク使用量を測った時刻（ISO 8601）。du は重いため1時間ごとにしか測らない */
    diskMeasuredAt?: string
}

/** 場所1つ分のディスク使用量（#652） */
export interface HostStatsDiskWatchItem {
    /** エージェントの設定（HOST_STATS_DISK_WATCH_PATHS）に書いた絶対パス */
    path: string
    /** 使用量。存在しない・時間内に測り終わらなかった場所は null */
    bytes: number | null
}

/**
 * 場所別のディスク使用量（#652）。アプリの置き場の外で膨らむキャッシュなどを見るためのもの。
 * `HOST_STATS_DISK_WATCH_PATHS` を設定していない・まだ測っていないホストや、
 * これを送らない世代のエージェントでは undefined。
 */
export interface HostStatsDiskWatch {
    items: HostStatsDiskWatchItem[]
    /** 最初の場所が載っているファイルシステムの使用量。内訳の分母に使う */
    disk?: HostStatsUsage
    /** 測った時刻（ISO 8601）。計測専用のtimerが1時間ごとに測る */
    measuredAt?: string
}

/**
 * ディスクの掃除の対象（#657）。消す場所と消し方はエージェント側に固定してあり、
 * 画面とダッシュボードが扱うのはこのIDだけ（root で動くエージェントへパスを渡さないため）。
 * 一覧と説明は `src/lib/host-stats/cleanup-targets.ts`。
 */
export type HostCleanupTargetId =
    | "tmux-stale"
    | "worktrees"
    | "node-compile-cache"
    | "npm-cache"
    | "tmp-stale"
    | "claude-scratch"

/** 掃除の実行結果。1対象につき直近の1回だけを持つ */
export interface HostStatsCleanupRun {
    /** 依頼を受け付けた時刻（エポックミリ秒）。ダッシュボードの依頼と突き合わせる鍵 */
    requestedAt: number
    status: "running" | "ok" | "failed"
    startedAt?: string
    finishedAt?: string
    /** ファイルシステムの空きが増えた量。並行して書き込みがあると多少ずれる */
    freedBytes?: number
    /** 消した項目の数。数えられない対象（worktree）では undefined */
    count?: number
    /** 失敗の理由など。エージェントが決まった文言だけを入れる */
    message?: string
}

export interface HostStatsCleanupTarget {
    id: HostCleanupTargetId
    /** 消せる見込みの量（1時間ごとの計測）。測らない・測れなかった対象は null */
    bytes: number | null
    /** 消せる見込みの項目数。数えない対象は null */
    count: number | null
    lastRun?: HostStatsCleanupRun
}

/**
 * ディスクの掃除（#657）。`HOST_STATS_CLEANUP_TARGETS` を設定したホストだけが送ってくる。
 * 送ってこないホストでは undefined で、画面の「掃除」欄も出さない。
 */
export interface HostStatsCleanup {
    targets: HostStatsCleanupTarget[]
    /** 見込みを測った時刻（ISO 8601） */
    measuredAt?: string
}

/** ダッシュボードに積まれていて、まだ終わっていない掃除の依頼 */
export interface HostCleanupPending {
    target: HostCleanupTargetId
    requestedAt: number
}

/** 更新できるパッケージ1件。新しく入るパッケージは from が無い */
export interface HostStatsAptPackage {
    name: string
    from?: string
    to: string
}

/** システム更新の実行結果。直近の1回だけを持つ */
export interface HostStatsAptRun {
    /** 依頼を受け付けた時刻（エポックミリ秒） */
    requestedAt: number
    status: "running" | "ok" | "failed"
    startedAt?: string
    finishedAt?: string
    upgraded?: number
    held?: number
    message?: string
}

/** システム更新の方式。apt は Linux、brew は macOS（Homebrewのformula） */
export type HostPackageManager = "apt" | "brew"

/** 画面からは適用できないOS本体の更新（macOS。#747） */
export interface HostStatsOsUpdate {
    name: string
    /** 適用に再起動が要る */
    restart: boolean
}

/**
 * システム更新（#722）。`HOST_STATS_APT_UPGRADE=1`（macOSは `HOST_STATS_BREW_UPGRADE=1`）を設定したホストだけが送ってくる。
 * 送ってこないホストでは undefined で、画面の「システム更新」欄も出さない。
 */
export interface HostStatsAptUpgrade {
    /** 省略は apt（稼働中のエージェントとの互換のため。#747） */
    manager?: HostPackageManager
    /** OS本体の未適用の更新（表示だけ。macOSだけが送る） */
    osUpdates?: HostStatsOsUpdate[]
    /** 更新されるパッケージ（上限あり。全体の数は total） */
    packages: HostStatsAptPackage[]
    /** 更新される総数。一覧を作れなかったときは undefined（0件とは区別する） */
    total?: number
    /** 通常更新では適用されず保留になる数 */
    held?: number
    listedAt?: string
    lastRun?: HostStatsAptRun
}

/** 再起動の依頼の種類。auto は条件がそろうのを待つ予約、now は条件を待たない */
export type HostRebootMode = "auto" | "now"

/** 再起動の実行結果。直近の1回だけを持つ */
export interface HostStatsRebootRun {
    /** 依頼を受け付けた時刻（エポックミリ秒） */
    requestedAt: number
    mode: HostRebootMode
    /** rebooting は再起動を始めた（まだ起動し直していない）状態 */
    status: "rebooting" | "ok" | "failed"
    startedAt?: string
    /** 起動し直した時刻（ok のとき）か、失敗を記録した時刻 */
    finishedAt?: string
    message?: string
}

/** 「安全なときに再起動」の条件。ホストのエージェントが毎分判定する */
export interface HostStatsRebootConditions {
    /** 許可時間帯（例: "04:00-06:00"。ホストの HOST_STATS_REBOOT_TZ の時刻） */
    window: string
    inWindow: boolean
    /** ログイン中のセッション数（`who`） */
    logins: number
    /** apt・dpkg・unattended-upgrades が動いている */
    aptBusy: boolean
    /** 作業中のtmuxセッションの数（#747）。tmuxが無いホスト・古いエージェントは送らない */
    tmuxBusy?: number
}

/**
 * 再起動（#746）。`HOST_STATS_REBOOT=1` を設定したホストだけが送ってくる。
 * 再起動待ちかどうかは `maintenance.rebootRequired` を見る（ここには持たない）。
 */
export interface HostStatsReboot {
    /** 再起動待ちになった時刻（/var/run/reboot-required の更新時刻） */
    requiredSince?: string
    /** 再起動を求めたパッケージ（/var/run/reboot-required.pkgs。上限あり） */
    packages: string[]
    conditions: HostStatsRebootConditions
    lastRun?: HostStatsRebootRun
}

/** 画面に出す、まだ終わっていない再起動の依頼 */
export interface HostRebootPending {
    requestedAt: number
    mode: HostRebootMode
    /** この時刻を過ぎたら依頼は捨てられる（エポックミリ秒） */
    expiresAt: number
    /** ホストが再起動を始めた */
    started: boolean
}

/** 秒あたりの転送量。ネットワークとディスクI/Oで使う */
export interface HostStatsRate {
    inBytesPerSecond: number
    outBytesPerSecond: number
}

/** 運用上の気づき（再起動待ち・未適用の更新） */
export interface HostStatsMaintenance {
    rebootRequired: boolean
    /** 適用可能なパッケージ更新の件数。取得手段が無い環境では undefined */
    updatesAvailable?: number
    securityUpdatesAvailable?: number
}

export interface HostStatsSessions {
    /** ログイン中のセッション数 */
    count: number
    /** ログイン中のユーザー名（重複を除いたもの） */
    users: string[]
}

/**
 * tmux のセッション1つ分。
 *
 * DeskMiniは Claude Code のセッションを常駐させるホストで、リポジトリをまたいだ作業セッションが
 * 同じ `tmux ls` に並ぶ。いま何が動いているかが分からないと二重起動や放置に気づけないため、
 * ホストのメトリクスと一緒に送ってもらう。
 */
export interface HostStatsTmuxSession {
    name: string
    /** セッション内のウィンドウ数 */
    windows: number
    /** クライアントがアタッチしているか（放置セッションの見分けに使う） */
    attached: boolean
    /** セッションの作成時刻（ISO 8601） */
    createdAt?: string
    /** セッションの持ち主。ソケットの所有者から引く */
    user?: string
    /**
     * ペインで動いている、シェル以外のコマンド（重複を除いたもの）。
     * これを送らない世代のエージェントでは undefined になる。
     */
    commands?: string[]
    /**
     * シェル以外のコマンドが動いているか（＝作業中か）。
     * アタッチの有無では、デタッチしたまま裏で走っているセッションを見分けられないため別に持つ。
     * これを送らない世代のエージェントでは undefined になる。
     */
    busy?: boolean
    /** セッション内で最後に活動があった時刻（ISO 8601）。放置の判定に使う */
    lastActivityAt?: string
    /** アクティブなペインの作業ディレクトリ。ホームディレクトリは ~ に置き換えて送られる */
    path?: string
    /**
     * issue-deck の回収が「このセッションを畳まない」と判断した理由（#59）。
     * 付くのは回収の判定に乗ったセッションだけで、手で立てたセッションでは undefined。
     */
    holdReason?: string
    /**
     * その理由になった時刻（ISO 8601）。
     * **「最後に判定した時刻」ではない。** 回収は理由が変わったときだけ記録を書き直すため、
     * 同じ理由で止まっている期間が読める。回収自体が動いているかの判定には使えない。
     */
    holdReasonAt?: string
    /** Claude Code のフックが最後に記録したイベント名（Stop / permission_prompt など） */
    lastEventName?: string
    /** そのイベントの時刻（ISO 8601） */
    lastEventAt?: string
    /** セッションが対応するIssueのリポジトリ（owner/repo）。形式を満たさない値は落として送られない */
    issueRepository?: string
    /** セッションが対応するIssueの番号 */
    issueNumber?: number
}

/**
 * 各ホスト上のエージェント（scripts/host-stats/agent.sh）が送ってくる1回分のメトリクス。
 *
 * VPS・DeskMiniとも同じ経路（push型）に一本化しており、ダッシュボード自身が動いている
 * ホストであっても /proc を直接読むのではなく、このレポートを受け取って表示する。
 */
export interface HostAntigravity {
    observedAt: string
    status: "ok" | "error"
    /** resetsAt は未使用の枠では null */
    windows: { group: string; window: string; remaining: number; resetsAt: string | null }[]
}

export interface HostStatsReport {
    /** ペイロード形式のバージョン。エージェントとダッシュボードの世代がずれたら弾く */
    version: number
    /** ホストの識別子。保存先のディレクトリ名になる。未指定ならホスト名から作る */
    id?: string
    /** 画面の見出しに使う表示名。未指定ならホスト名 */
    label?: string
    hostname: string
    os?: string
    kernel?: string
    /** エージェント側の収集時刻（ISO 8601）。時刻ずれの調査用で、鮮度判定には使わない */
    collectedAt?: string
    cpuPercent: number
    /** CPUの機種名（例: Apple M4）。これを送らない世代のエージェントでは undefined */
    cpuModel?: string
    /** 論理CPUの数（スレッド数）。これを送らない世代のエージェントでは undefined */
    cpuThreads?: number
    memory: HostStatsUsage
    swap?: HostStatsUsage
    /**
     * macOSのメモリ圧迫レベル（`kern.memorystatus_vm_pressure_level`。#755）。macOSのSwapは
     * 必要に応じて自動で増えるため、`swap` の使用率は逼迫の目安にならない。これが届いたホストでは
     * Swapの色をこちらで決める。Linuxや古いエージェントでは undefined
     */
    memoryPressure?: HostMemoryPressure
    disks: HostStatsDisk[]
    loadAverage: [number, number, number]
    uptimeSeconds: number
    temperatureCelsius?: number
    network?: HostStatsRate
    diskIo?: HostStatsRate
    topProcesses?: HostStatsProcess[]
    /**
     * メモリ使用量の多い順の上位プロセス。
     * メモリ枯渇でホストが止まる事故では、犯人がCPU順の一覧に出てこないため別に持つ。
     */
    topMemoryProcesses?: HostStatsProcess[]
    maintenance?: HostStatsMaintenance
    sessions?: HostStatsSessions
    /** tmux のセッション一覧。tmux が入っていないホストでは undefined（0件なら空配列） */
    tmuxSessions?: HostStatsTmuxSession[]
    /**
     * tmux セッションの総数。tmuxSessions は上限で切られるため、切り捨てた分を含む実数を別に持つ。
     * これを送らない世代のエージェントでは undefined。
     */
    tmuxSessionTotal?: number
    apps?: HostStatsApps
    diskWatch?: HostStatsDiskWatch
    cleanup?: HostStatsCleanup
    aptUpgrade?: HostStatsAptUpgrade
    reboot?: HostStatsReboot
    services: HostStatsService[]
    /**
     * 定期ジョブ（systemd timer）の状態。
     * `HOST_STATS_TIMERS` を設定していないホストは項目ごと送ってこないため undefined になる。
     */
    timers?: HostStatsTimer[]
    /** センサーの取得状況（#581）。設定していないホストでは undefined */
    sensors?: HostStatsSensors
    antigravity?: HostAntigravity
}

/** 保管済みの最新レポート。鮮度判定にはサーバー側で打った receivedAt を使う */
export interface HostStatsSnapshot extends HostStatsReport {
    id: string
    receivedAt: string
    /** 受信を認証した値の種類（#923）。`shared` のホストは、ホストごとの値への切り替えがまだ */
    authKind?: "host" | "shared"
}

/** 履歴の1点。24時間分をJSONLで持つため、キー名は短くしている */
export interface HostStatsHistoryPoint {
    /** epoch 秒 */
    t: number
    cpu: number
    mem: number
    disk: number
    load: number
    swap?: number
    temp?: number
    /** ネットワーク受信・送信（バイト/秒） */
    rx?: number
    tx?: number
    /** ディスク読み込み・書き込み（バイト/秒） */
    ior?: number
    iow?: number
}

/**
 * センサー1台分の判定結果（#581）。判定は `src/lib/host-stats/sensors.ts` の `evaluateSensors`。
 * - ok: 閾値内に成功している
 * - retrying: 直近の1回は失敗したが、閾値内に成功がある（取りこぼしの範囲）
 * - stale: 閾値を超えて成功していない（取得停止）
 * - unknown: ホストが応答していない・記録が無いなど、判断できない
 */
export type HostSensorState = "ok" | "retrying" | "stale" | "unknown"

export interface HostSensorStatus {
    name: string
    state: HostSensorState
    /** 異常として数えるか。unknown は誤検知になるため数えない */
    abnormal: boolean
    /** 画面に出す1行（「取得 3分前」「取得停止（最終成功 2時間前）」など） */
    label: string
    /** 最後の成功からの経過秒数。成功の記録が無ければ undefined */
    successAgeSeconds?: number
    lastResult?: string
}

export interface HostSensorsView {
    /** 状態ファイルを読めたか（`HostStatsSensors.available`） */
    available: boolean
    /** 取得停止とみなす閾値（秒）。画面の注記に使う */
    staleAfterSeconds: number
    items: HostSensorStatus[]
}

/** 1ホスト分の表示データ */
export interface HostStatsHostView {
    id: string
    label: string
    latest: HostStatsSnapshot
    /** 最終受信からの経過秒数 */
    ageSeconds: number
    online: boolean
    history: HostStatsHistoryPoint[]
    /** センサーの取得状況の判定。センサーを送ってこないホストでは undefined */
    sensors?: HostSensorsView
    /** 掃除の依頼のうち、まだ終わっていないもの（#657）。依頼が無ければ undefined */
    cleanupPending?: HostCleanupPending[]
    /** まだ終わっていないシステム更新の依頼の時刻（#722）。依頼が無ければ undefined */
    aptPendingSince?: number
    /** まだ終わっていない再起動の依頼（#746）。依頼が無ければ undefined */
    rebootPending?: HostRebootPending
}

/** GET /api/host-stats のレスポンス */
export interface HostStatsView {
    /** 一度も受信していないホストは含まれない（空ならセクションごと非表示） */
    hosts: HostStatsHostView[]
    offlineAfterSeconds: number
    historyHours: number
}
