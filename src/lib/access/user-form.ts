/**
 * アクセス管理画面のユーザー追加・編集フォームの判定（#921）。
 * 画面から読むため、Node専用のモジュールを持つ `policy.ts` は読み込まない。
 */

/** 追加しようとしたメールが登録済みかを調べる。表記の揺れ（前後の空白・大文字）はサーバーと同じく無視する */
export function findRegisteredUser<T extends { email: string }>(users: readonly T[], email: string): T | undefined {
    const normalized = email.trim().toLowerCase()
    return users.find((user) => user.email === normalized)
}

/**
 * 保存で送るオーナー指定。**画面で変えたときだけ送る**（省略すればサーバーは今の指定を保つ）。
 * 常に送ると、画面の一覧が古いときに、他の操作で付いた指定を外してしまう。
 */
export function ownerChange(initial: boolean, next: boolean): { owner?: boolean } {
    return initial === next ? {} : { owner: next }
}
