# 個別指導STEP 配布物・資料 — ChatGPT直接登録・差し替えAPI

対象：[配布物・資料](https://stepkobetsu-hub.github.io/seiseki-kanri/staff_documents.html)
Supabase project: `wisedgcgwaebtkprdhth`
Endpoint: `https://wisedgcgwaebtkprdhth.supabase.co/functions/v1/staff-documents-v1`

## ChatGPTに登録・差し替えを依頼された場合

ユーザーにダウンロードや手動添付を求める必要はない。ユーザーの指示に一致する資料・添付だけを処理する。既存の同一資料を新規登録しない。認証済みの Supabase 管理者コネクタで現行の資料ID、版番号、ファイル名・SHA-256、添付一覧、メタデータを照合する。差し替えは同じ資料IDに新しい版を追加し、旧添付を変更履歴に保持する。

`scripts/register_staff_documents.py` は Python 3 標準ライブラリのみで使用可能。

### 新規登録（従来どおり）

```sh
python scripts/register_staff_documents.py prepare \
  --state-dir ./private-registration-UNIQUE \
  --title '2027年度 高校生向け案内' \
  --category '教室案内' --campus '共通' --year '2027年度' \
  --grade '中3' --grade '高校生' --grade '保護者' \
  --description '資料の説明' --reading 'こうこうせい' --pin \
  /absolute/path/案内.pdf /absolute/path/申込書.docx
```

### 既存資料の差し替え

対象資料をSQLで読み、現在の内容・添付と版番号を照合。**下の例は添付一覧全体を指定したファイルで置き換える。** 他の添付を残す場合は、必要なファイルも添付一覧に含め、ユーザーの指定と照合する。資料名・分類・校舎・年度・対象・説明・よみ・お気に入り・アーカイブは現行値を基本とし、指示された変更だけ反映する。

```sh
python scripts/register_staff_documents.py prepare \
  --state-dir ./private-replacement-UNIQUE \
  --replace-id '<確認済み資料UUID>' --expected-revision 1 \
  --title '<現行の資料名>' --category '講師' --campus '共通' --year '通年' \
  --grade '講師' --description '<更新後の説明>' --reading '<現行のよみ>' \
  /absolute/path/最新版.zip
```

発行された `grant.sql` を認証済みSupabase管理者コネクタで実行（必ず1行の許可が作成されたことを確認）。別の有効な許可がある場合・版が変わった場合は停止して再確認。準備後のファイル変更は禁止。

直接HTTPが利用できる場合は次を実行する。

```sh
python scripts/register_staff_documents.py upload --state-dir ./private-replacement-UNIQUE
```

ファイル名・サイズ・SHA-256・保存後の資料IDと版番号を照合。版は expected-revision + 1。再送は同じmutationIdを使い、重複版を作らない。別の編集が先に保存された場合は競合エラーとなる。旧版ストレージは削除しない。

### 作業環境から直接HTTPに接続できない場合（差し替え用）

`prepare` の同じ引数に `--connector-stage` を追加する。合計20MBまで。ツールのSQLサイズ制限に合わせてファイルを分割し、非公開の一時許可行を使う。**生のトークン・ファイル内容をGit、チャット本文、外部サービスに保存しない。実行先は同じSupabaseプロジェクトのみ。**

1. `grant.sql` を実行し、1行の新規許可を確認。
2. `stage-001.sql` から番号順に全SQLを実行。各回1行が更新されたことを確認。（同じチャンクの二重追加は防止される。0行なら状態を確認。）
3. `run.sql` を1回実行。受け取った request_id を `net._http_response` の該当行で確認する。通知には資料ID・mutationIdだけを含み、秘密鍵・トークン・ファイル本体は含まない。承認済み一時許可で明示的に ready にした仕事だけを実行する。
4. 応答が成功しない場合は先に現行資料と添付を確認。未完了か結果が失われた場合に限り同じ許可の `retry.sql` を再送できる。既存版が競合したら停止し新しい版を確認する。
5. `staff_documents`、`staff_document_versions`、`staff_document_files`、`storage.objects` で資料ID、版、1点ごとの名前・サイズ・SHA-256、ストレージ存在、旧版の保持を確認。成功したら `cleanup.sql` を実行し、一時許可・ステージ済みバイトを除去してローカルの私的作業ディレクトリを削除する。失敗した許可は期限満了を確認して対象を限定して整理。

## API仕様と安全性

- 新規 `chatgpt-batch-v1` は新規資料用、差し替え `chatgpt-replace-v1` は対象既存資料・正の expectedRevision に限定。Multipart POST `documentId,fileId,apiImportToken,file`。JSON POST `apiImportFinalize`。管理者が発行する30分のハッシュ照合付き許可で、ファイルID・名前・サイズ・SHA-256・順番・メタデータ・mutationIdを固定する。
- コネクタ経由 `chatgpt-staged-replace-v1` は同じ管理者専用許可テーブルに添付バイトを分割して格納し、readyを明示してからJSON `apiImportProcessStaged` を通知。通知だけでは許可行・データ・結果を変更・読取できない。期限、対象資料ID、mutationId、expectedRevision、すべてのファイルのハッシュをチェック。通常のアップロードリース、ZIP構造検証、既存の保存RPCを使用する。
- 1ファイル20MB・1資料20件。コネクタステージ方式は合計20MBまで。PDF、Word（doc/docx）、Excel（xls/xlsx）、PowerPoint（ppt/pptx）、CSV、管理者一時許可による配布用ZIP。通常の手動添付にZIPを追加する権限緩和は行わない。
- 既存のカスタムスタッフ権限・非公開バケット・RLS・削除マーカー・履歴保持・重複防止は維持。認証済み管理者接続がない場合は停止する。常時有効な秘密鍵やスタッフセッションをSQL、コード、利用者画面に含めない。
- テスト：`node --test supabase/functions/staff-documents-v1/chatgpt-import.test.mjs`。デプロイ対象は `index.ts`、`core.mjs`、`chatgpt-import.mjs`。既存のカスタム認証設定は変更しない。
- 2026-12-25：本番関数version 13。同じ既存資料IDのシート検索配布用ZIPを第1版→第2版へ差し替え、SHA-256・ストレージ・旧版保持を確認。権限の緩和なし。
