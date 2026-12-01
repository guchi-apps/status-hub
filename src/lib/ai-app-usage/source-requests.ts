/**
 * 連携先の追加・変更を依頼する、記入欄入りの新規Issue作成画面のURL（#701）。
 * 開くだけで、起票するのは利用者。GitHubの書き込みトークンは持たない。
 */
const NEW_ISSUE_URL = "https://github.com/guchi-apps/status-hub/issues/new"

/** @param app 変更・削除を依頼する連携先のアプリ名。省略すると追加の依頼 */
export function buildSourceRequestUrl(app?: string): string {
    const title = app ? `アプリ別AI利用の連携先「${app}」を変更する` : "アプリ別AI利用の連携先を追加する"
    const body = [
        "## 依頼内容",
        "",
        ...(app
            ? [`- 対象のアプリ: ${app}`, "- 変更内容（URL・名前の変更、削除など）: "]
            : ["- アプリ名（画面に出す名前）: ", "- 対象のリポジトリ: ", "- 使用量APIのURL（分かれば）: "]),
        "",
        "## 反映先",
        "",
        "`src/lib/ai-app-usage/sources.json` を変更する。",
        "",
        "<!-- このリポジトリは公開です。トークンなどの秘密の値は書かないでください。 -->",
    ].join("\n")

    return `${NEW_ISSUE_URL}?${new URLSearchParams({ title, body })}`
}
