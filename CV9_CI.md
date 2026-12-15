# CI: 隔離回帰検証

PR と main / feature/** の push、手動トリガーに対応。PR は通常の pull_request イベントで動き、GitHub に書き込まず、本番やステージングの認証情報を渡さない。依存導入と監査のみ公開 npm レジストリを使う。テストは空にした環境変数と独立ネットワーク名前空間で動かし、ネットワーク分離に失敗した場合はテストを起動しない。

- 既存の Node / PGlite 回帰と Worker の認証テストを実施。
- 合成データで隔離復旧先の検査、必要テーブルの欠落時の停止を確認。実バックアップの作成・復元を確認するものではない。
- 資格情報候補とバックアップファイル名は Git 追跡ファイルのみを対象にする。ログにファイル名・値を出さない。履歴の精査やホストの Secret scanning を置き換えない。
- npm 監査は各 lockfile を対象にする。レジストリには依存パッケージ情報を送るが、結果詳細はログに残さない。手動ベンダー配下の資材は npm audit の対象外。
- 実 OAuth、Turnstile、本番・ステージングの疎通、ブラウザと別端末間の通信は検証しない。デプロイや PR の Merge は行わない。

ローカルでは `npm ci --prefix tests/ci --ignore-scripts` と
`npm ci --prefix staging-worker --omit=dev --ignore-scripts` と
`npm ci --prefix tools --ignore-scripts` の後、
`NODE_PATH="$PWD/tests/ci/node_modules" node --test --test-concurrency=1 tests/*.cjs staging-worker/gate.test.mjs tests/ci/restore.cjs`。
この直接実行には CI の OS レベルのネットワーク分離は付かない。
