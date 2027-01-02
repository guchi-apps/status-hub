# サーバーの異常通知の受け口

サーバー上の定期処理やスクリプトが出す異常の通知を受け取り、端末へプッシュ通知する（#972）。

```
POST https://admin.gucchii.com/api/server-alerts
Authorization: Bearer <STATUS_HUB_ALERT_TOKEN>
```

## 認証の値

- issue-deckの**共有トークン `STATUS_HUB_ALERT_TOKEN`** が正。issue-deckの設定画面「アプリ間共有トークン」で、
  この名前を値を空欄にして登録すると自動生成される（表示されるのは作成直後の1回だけ）
- StatusHubは共有トークンAPIから読み、10分キャッシュする（`ISSUE_DECK_URL`・`SHARED_TOKEN_API_SECRET` が要る）。
  値を差し替えたら、反映まで最大10分かかる
- 送信側は、この値を自分の設定ファイル（権限を絞ったもの）に持つか、共有トークンAPIから取得する。
  リポジトリやログに値を書かない
- この受け口だけに使う。ログインセッションや `OPS_API_TOKEN` では通らない

## 送り方

`source`（通知元）と `title` は必須、`body`（本文）は省略できる。シェルからは、引用符や改行を
自分で組み立てずに済む `--data-urlencode` が使える。

```bash
curl -fsS --max-time 30 https://admin.gucchii.com/api/server-alerts \
  -H "Authorization: Bearer $STATUS_HUB_ALERT_TOKEN" \
  --data-urlencode "source=backup" \
  --data-urlencode "title=バックアップに失敗しました" \
  --data-urlencode "body=詳細は journalctl を確認してください"
```

JSON（`{"source": "…", "title": "…", "body": "…"}`。`Content-Type: application/json`）でも送れる。
長い値は切り詰める（通知元64文字・タイトル120文字・本文800文字）。リクエスト全体は64KBまで。

## 応答

`curl -f` は、200以外を失敗として終了コードで返す。

| コード | 意味 |
| --- | --- |
| 200 | 1台以上の端末が受け付けた。`duplicate: true` は、同じ内容を送信済みのため送らなかった |
| 400 | `source` か `title` が無い、または本文を読めない |
| 401 | `Authorization` が無い・一致しない |
| 413 | リクエストが大きすぎる |
| 500 | 送信の処理に失敗した |
| 502 | どの端末にも届かなかった（宛先が無い・プッシュの鍵が未設定・送信失敗） |
| 503 | StatusHubが認証の値を取得できない（共有トークンが未登録・issue-deckに接続できない） |

## 宛先と重複

- 「ホスト・監視の障害通知」がオンの、管理者の端末へ送る
- 通知元・タイトル・本文がすべて同じものは、届いてから1時間は送らない。本文に時刻などの毎回変わる値を
  入れると、別の通知として毎回送られる
- 届かなかった内容は記録しないので、送り直せば届く。送った記録はプロセス内だけで持ち、StatusHubの
  再起動（デプロイ）で消える
- 受け口は通知を保存しない。失敗の記録（journal・状態ファイル）は送信側で残す
