# Ryo English

家族2人で使う英検2級の単語テスト。Next.js App RouterとTypeScript、Supabase Free、Vercel Hobbyを想定しています。

## セットアップ

1. Node.js 24を用意し、`npm ci` を実行します。
2. SupabaseのFreeプロジェクトで、SQL Editorから `db/schema.sql`、`db/login-guard.sql`、`db/schedule.sql` の順に実行します。締切処理と古い記録の削除を行うCronジョブが稼働していることを確認します。
3. Supabase Authの一般ユーザー登録を無効にします。DashboardのAuthenticationで管理者・学習者を1人ずつ事前作成し、作成したUUIDを以下の対応表に登録します。画面ではパスワードだけを入力し、受験者用と管理者用で異なるパスワードを使います。サーバー内部のアカウント識別子を変更する場合は `RYO_LEARNER_EMAIL` と `RYO_ADMIN_EMAIL` を設定します。

   ```sql
   insert into public.app_users (id, role) values
     ('管理者のUUID', 'admin'),
     ('学習者のUUID', 'learner');
   ```

4. `.env.example` を `.env.local` にコピーし、SupabaseのプロジェクトURL、publishable key、secret keyを設定します。secret keyはサーバー専用です。
5. `npm run dev` を実行して、表示されたlocalhostのURLを開きます。

専用DBで2アカウントの作成と対応表への登録が済んだら、`db/close-signup.sql` でも新規作成を制止できます。この設定後にアカウントを追加する場合は、管理者が一時的に制止を解除した状態で作成し、設定を戻します。既存アカウントのサインインは引き続き利用できます。

## 今日の150問を自作サンプルで開始

- `npm run sample` で `private/sample-150.json` を生成します。番号は101〜200と451〜500を使用しますが、内容は自作フレーズです。市販教材の番号と語句の対応は再現していません。
- 管理者でログインし、「単語データの一括登録」でJSONを選び、出典を「自作サンプル」にして登録します。
- テスト日を `2026-12-12`、範囲を `101-200, 451-500` として保存します。
- 学習者でログインして4択または記述を開始します。記述はPCでカメラを許可してから開始します。
- 一致しない記述は管理者の採点待ちになります。保留がなければ得点と合否を自動確定し、確定後も管理者が修正できます。

## データ形式

JSON配列の各要素に `number`（1〜2020）、`word`、`answers`（日本語の正解候補の配列）を指定します。`kana`、`aliases`、`example`、`target`、`explanation` は任意です。`target` は実際の例文に含まれる表記を使います。元番号が同じ行の登録は更新になります。利用条件を確認できたデータだけを実教材として登録し、実教材・バックアップ・接続情報はGitに追加しないでください。

## テストとデプロイ

- `npm run lint`、`npm run typecheck`、`npm test`、`npm run build` を実行します。
- Vercel Hobbyでこのリポジトリを取り込み、Productionに上記3つの環境変数を設定します。環境変数は `NEXT_PUBLIC_` 付きにしません。プレビューには本番DBのキーを設定しません。
- Vercel MarketplaceのSupabase連携で作成する場合はFreeプランとProductionだけへの接続を確認します。初期化を自動化する場合、接続値を格納したプロジェクト外の環境ファイルを `node --env-file PATH scripts/setup-production.mjs` に渡します。環境変数 `RYO_CONFIRM_FREE_PROJECT` には専用Freeプロジェクトのホスト名を設定します。`RYO_LOAD_SAMPLE=1` で自作データを追加できます。生成されたアカウント情報はユーザーのローカル領域に保存されます。
- ブラウザー画面は `npm run dev -- --hostname 127.0.0.1 --port 3012` で起動し、別端末のターミナルで `node scripts/check-browser.mjs` を実行すると、模擬APIと模擬カメラで一巡を確認できます。本番のDB・認証・カメラは別途確認します。
- 本番URLで管理者・学習者を切り替えて操作し、学習者から管理者機能を利用できないこと、記述受験中の応答に正解が含まれないこと、終了後にカメラが停止することを確認します。
- 定期的にDBを暗号化して保管し、別の検証環境で復元を確認します。サービスの障害時は購入済みの紙の教材で継続し、復旧後に必要な記録を反映します。

## 段階公開

最初の版は登録・範囲指定・4択・記述・採点・受験履歴・再受験を中心とします。5語ずつのトレーニング、詳細な学習管理、遠隔映像と画面共有、AI採点、PWAは後続の実装対象です。
