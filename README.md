# Ryo English

家族内で使う、英検2級の単語学習アプリです。現行の本番テストは、指定範囲から100問を出す6択式で、20分・80%以上合格です。合格後は間違えた問題を正解するまで復習します。

アプリの全体像、画面、学習・採点仕様、実装状況、既知の制約は [仕様書.md](./仕様書.md) を参照してください。仕様と古い資料の記述が異なる場合、現行仕様の正本は `仕様書.md` です。

## 技術構成

- Node.js 24、Next.js App Router、React、TypeScript
- Supabase Auth / PostgreSQL
- VercelへのProductionデプロイ
- AI採点、PWA、管理者へのカメラ映像配信・録画は未実装

料金プランや無料枠の現況はプロバイダーの管理画面で確認してください。このリポジトリから無料運用や自動課金防止が保証されるものではありません。

## ローカル開発

1. Node.js 24を用意して `npm ci` を実行します。
2. 専用のSupabaseプロジェクトで `db/schema.sql` と必要な移行SQLを適用し、Authユーザーと `app_users` のroleを用意します。SQL適用順・公開登録停止・本番初期化の詳細は作業前に管理者が確認してください。
3. `.env.example` を `.env.local` にコピーし、Supabase URL、publishable key、secret keyを設定します。secret keyはサーバー専用で、`NEXT_PUBLIC_` を付けません。
4. `npm run dev` で起動します。

環境変数名:

- 必須: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `RYO_SUPABASE_SECRET_KEY`（Integration管理変数を使う場合は `SUPABASE_SECRET_KEY` にフォールバック）
- 任意: `RYO_LEARNER_EMAIL`, `RYO_ADMIN_EMAIL`, `APP_ORIGIN`

実教材・個人データ・秘密情報をローカル環境以外へコピーしないでください。`private/` と環境ファイルはGit管理対象外です。教材データの利用条件は別途確認が必要です。

## データとテスト

教材データは番号1〜2,020を主キーとしてJSONで管理APIから登録します。DB登録総数は本番環境で別途確認してください。自作サンプルデータは `npm run sample` で生成できます。

利用可能な開発コマンド:

- `npm run lint`
- `npm run typecheck`
- `npm test`
- `npm run build`

本番環境での認証・DB・ブラウザー権限・カメラ動作は、ローカルの模擬テストとは別に確認します。テスト・デプロイの実施状況は `仕様書.md` とGit履歴を参照してください。

## 過去資料

`実装計画.md` はロードマップ、`採点検証計画.md` は未採用の採点改善案、`採点機能現状調査.md` は記述式時代の調査記録です。いずれも現行アプリ仕様の代わりにはなりません。
