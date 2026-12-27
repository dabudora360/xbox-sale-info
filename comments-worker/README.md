# ゲーム毎コメント（XBOX実績チェック）

2026-12-27孝太指示で実装。ゲーム毎コメントのみ（実績毎コメント・協力募集板は作らない）。

- API: https://xbox-ach-comments.dabudora360.workers.dev （Cloudflare Worker + D1、無料枠内）
- 管理画面: https://xbox-ach-comments.dabudora360.workers.dev/admin
- UI: リポジトリ直下 `ach-check.js`（実績一覧の下部にコメント欄、上部ボタン「新着コメント」で全タイトル横断の新着一覧）
- ソース: このフォルダ（worker.js / schema.sql / wrangler.toml）をリポジトリの `comments-worker/` に置く。GitHub Pagesからは配信されない（表示・投稿UIのみ）。

## 仕様

- 名前任意（空欄=名無し、20文字まで）、本文1000文字まで、削除パスワード必須（4〜64文字）
- 新着順、無期限保存、匿名投稿。コメント数は実績一覧のコメント欄見出しに表示
- URL投稿禁止（ドメインらしき文字列も含む）、NGワードフィルタ、空投稿・同一本文連投・文字繰り返し拒否
- 同一IPレート制限: 投稿 30秒に1件 / 10分に5件 / 1日に20件。通報は同一IP・同一コメント1回まで、1日20件まで
- 削除パスワードは PBKDF2-HMAC-SHA256＋ソルトでハッシュ保存。IPは生保存せず、ソルト（IP_SALT secret）付きハッシュのみ保存
- XSS対策: 表示側で全てエスケープ（本文は改行のみ反映）
- 通報ボタン、自己削除（パスワード）、管理者削除。削除時は本文・名前・タイトルを消去（ソフトデリート）

## 管理者削除の手順（孝太用）

初回だけ、管理者トークンを自分の好きな長い文字列に設定する（初期値は誰も知らないランダム値が入っている）:

1. https://dash.cloudflare.com にログイン → Workers & Pages → `xbox-ach-comments` → Settings → Variables and Secrets
2. `ADMIN_TOKEN` の値を編集して、自分の決めた長い文字列（20文字以上推奨）に変更して保存（Deploy）
3. 以後、https://xbox-ach-comments.dabudora360.workers.dev/admin を開き、そのトークンを入力
4. 「通報されたコメント」または「新着100件」から対象の「削除」を押す

トークンはリポジトリ・このファイルに書かないこと。忘れたら手順1〜2で再設定すればよい。
緊急時は Cloudflare ダッシュボード → D1 → `xbox-ach-comments` → Console で
`UPDATE comments SET deleted_at=strftime('%s','now')*1000, body='', name='', title='' WHERE id=<コメントID>;`
でも消せる。

## 再デプロイ・保守

- `wrangler deploy`（このフォルダで）。secret（ADMIN_TOKEN / IP_SALT）は保持される
- スキーマ適用: `wrangler d1 execute xbox-ach-comments --remote --file=schema.sql`
- NGワード・レート制限値は worker.js 冒頭付近。変更したら再デプロイ
- 無料枠目安: Workers 10万リクエスト/日、D1 読み500万行/日・書き10万行/日・保存5GB。この規模では十分収まる

## API

- `GET /api/comments?pid=<pid>[&before=<id>]` … ゲーム毎一覧（新着順50件）＋件数
- `GET /api/comments/recent[?before=<id>]` … 全タイトル新着一覧
- `POST /api/comments` {pid,title,name,body,password,website(honeypot)} … 投稿
- `POST /api/comments/<id>/report` … 通報
- `POST /api/comments/<id>/delete` {password} … 自己削除
- `GET /api/admin/comments[?reported=1]` / `DELETE /api/admin/comments/<id>` … 管理者（Authorization: Bearer <ADMIN_TOKEN>）
- CORSは https://dabudora360.github.io と localhost のみ許可
