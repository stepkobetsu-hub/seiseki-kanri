# 個別指導STEP 配布物・資料 — ChatGPT直接登録API

対象： [配布物・資料](https://stepkobetsu-hub.github.io/seiseki-kanri/staff_documents.html)
Supabase project: `wisedgcgwaebtkprdhth`
Endpoint: `https://wisedgcgwaebtkprdhth.supabase.co/functions/v1/staff-documents-v1`

## ChatGPTで資料登録を依頼された場合

**ユーザー自身にダウンロード・添付を求める必要はない。** ユーザーが登録を指示したファイルだけを登録する。事前に既存資料の題名、添付ファイル名、ハッシュ等を必要な範囲で照合し、重複登録や意図しない差し替えを避ける。個人情報を含むファイルの送信先は指示された資料アプリに限定し、他サービスにコピーしない。

1. ユーザーが指定したファイルを作業環境に用意する。Libraryに既に保存されている正本を使う場合は、正しいファイル・版を特定して許可された手順で取り込む。
2. このリポジトリの `scripts/register_staff_documents.py` を取得して使用する（Python 3標準ライブラリのみ）。
3. 例：

   ```sh
   python scripts/register_staff_documents.py prepare \
     --state-dir ./private-registration-UNIQUE \
     --title '2027年度 高校生向け案内' \
     --category '教室案内' --campus '共通' --year '2027年度' \
     --grade '中3' --grade '高校生' --grade '保護者' \
     --description '資料の説明' --reading 'こうこうせい' --pin \
     /absolute/path/案内.pdf /absolute/path/申込書.docx
   ```

4. 出力された `grant.sql` の内容だけを、ユーザーが認証済みの Supabase コネクタの SQL 実行機能で対象プロジェクトに実行する。管理者接続が必要。発行時に一度限りの書込み許可を作成し、30分で期限切れとなる。生のトークンはスクリプトの非公開state.jsonだけに残す。公開・Gitコミット・チャットへの貼付禁止。
5. 同じ作業環境で：

   ```sh
   python scripts/register_staff_documents.py upload --state-dir ./private-registration-UNIQUE
   ```

6. success、document ID、fileCount、revision=1 を確認する。Supabaseで `staff_documents` の対象ID、`staff_document_versions` の第1版、`staff_document_files` の件数・ファイル名・サイズ・SHA-256を照合する。別チャットでもこの手順を使用する。未成功なら原因の確認後、同じ許可・同じstateで再送できる（30分の有効期限内）。成功後はstateファイルを削除する。取り込み失敗が継続する場合は新規許可を作る前に登録状態を確認する。

## API仕様

- multipart POST: `documentId`, `fileId`, `apiImportToken`, `file`。登録直前に管理者コネクタで明示的に許可された添付のみ受理。1件20MB・1資料20件まで。PDF、Word（doc/docx）、Excel（xls/xlsx）、PowerPoint（ppt/pptx）、CSV、管理者の一時許可を利用した配布用ZIP（閲覧画面ではダウンロード専用、通常の手動添付では受け付けない）。ファイル形式を既存アプリのバリデータで検証する。
- JSON POST: `{"action":"apiImportFinalize","documentId":"UUID","apiImportToken":"一時トークン"}`。全ての添付が一致したら新規資料を1つ作成して第1版を登録する。ユーザーの閲覧・印刷・編集画面は変更しない。
- 常に許可の対象資料ID・添付ID・ファイル名・サイズ・SHA-256・有効期限を照合。許可は読み取り、既存資料の変更、削除には使えない。履歴に `chatgpt-import` と記録。既存の通常スタッフ用認証、権限、非公開ストレージ、削除マーカー、保存の同時実行及び重複防止は維持する。
- 認証済み管理者接続がない場合は権限を緩和せず接続を依頼する。既存資料への差し替え・削除はこの登録APIの範囲外。既存スタッフ用機能を使用する。
- SQLに生のトークン、サービスロールキー、スタッフセッションを含めない。許可の発行は既存管理者のみができる。許可行の有効期限後はトークンは無効。期限切れ許可行は管理者が対象を確認して整理できる。

## メンテナンス

`node --test supabase/functions/staff-documents-v1/chatgpt-import.test.mjs`
デプロイ対象: `index.ts`、`core.mjs`、`chatgpt-import.mjs`。既存関数のカスタム認証設定を変更しない。

配布用ZIPを利用するには、非公開バケット `step-staff-documents` の既存 MIME 許可一覧に `application/zip` を追加する。既存 MIME・サイズ制限・非公開設定は維持する。
