<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Ryo English 仕様書の維持

- 作業開始前に最新の `仕様書.md` と、作業に関係する設計資料を確認する。
- 機能・仕様・実装状況・動作確認・本番反映・セキュリティ・運用等に変更がある場合、コードと関連する設計資料を同じ作業内で更新する。
- `仕様書.md` は、アプリの全貌と現在の状態を理解するための総合仕様書として維持する。
- 実装済み・検証済み・本番反映済みを区別し、確認していないことを完了扱いにしない。仕様と実装の不一致は明記し、放置しない。
- 未承認の提案を確定仕様として記載しない。秘密情報、個人情報、教材原本・全文を仕様書や共有資料に含めない。
- 主要な仕様変更は `仕様書.md` の更新日時・照合対象コミット・変更履歴にも反映する。細かな内部リファクタリングは不要。
- 変更をコミットする場合は、日本語のコミットメッセージを使う。
