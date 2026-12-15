# ステージング確認記録と配信停止条件（V10）

**配信しない検査です。** 検査はローカルJSONの形式と確認済み項目だけを検証します。証拠が本物か、現行の契約・設定・残枠・運用承認は検証できません。Workflow、Cloudflare、GitHub、Supabaseは変更しません。記録はローカルで管理し、メール、Cookie、URLのクエリ、トークン、シークレット値、ログ本文を保存・共有しません。

## 既存ステージングの記録

管理画面の実値で山括弧を差し替え、各真偽値は実際に確認した結果だけを書きます。秘密は値を取得せず、暗号化 Secret 3件の名前・種別を確認します。未確認や失敗は合格にしません。

```json
{
  "schema": 1,
  "host": "cup-vision-staging.unkn0wn-games.workers.dev",
  "ref": "ogoisztrzwhmkqdzoczg",
  "branch": "feature/controlled-erasure",
  "sha": "<レビュー済みの完全なSHA>",
  "observedAt": "<確認日時 ISO UTC YYYY-MM-DDTHH:mm:ss.sssZ>",
  "activeVersionId": "<現在のCloudflare Worker Version ID>",
  "rollback": {
    "versionId": "<別の既知正常版のCloudflare Worker Version ID>",
    "scopeAndProtectionReviewed": false,
    "deployable": false
  },
  "policy": {
    "allTraffic": false,
    "individualAllowlist": false,
    "noBypass": false,
    "sessionSeconds": 3600,
    "workerFirst": false,
    "noPreview": false,
    "stagingOnlyRoute": false,
    "secretNames": ["CV_ACCESS_AUD", "CV_ACCESS_EMAILS", "CV_ACCESS_TEAM"]
  },
  "routes": [
    {"path":"/","status":302,"accessRedirectHost":"fragrant-snowflake-b0d7.cloudflareaccess.com","exactAccessLogin":false},
    {"path":"/account.js","status":302,"accessRedirectHost":"fragrant-snowflake-b0d7.cloudflareaccess.com","exactAccessLogin":false},
    {"path":"/privacy.html","status":302,"accessRedirectHost":"fragrant-snowflake-b0d7.cloudflareaccess.com","exactAccessLogin":false}
  ],
  "auth": {"allowedLoginAndGame":false,"signedInStageOnly":false,"turnstileGuest":false}
}
```

`node tools/cv10-staging-evidence.cjs staging-evidence.json REVIEWED_FULL_SHA` で実行（SHAは記録ファイルとは別に GitHubのレビュー済みコミットで確認）。30分超・将来時刻、別ホスト・別Supabase・別ブランチ、匿名200、同じ版へのロールバック、未確認・余分なキーは失敗。試験用の判定は `node --test tests/cv10-staging-evidence.cjs`。

- 現配信と復旧候補は Cloudflare Workers & Pages → **cup-vision-staging** → Deployments。Git SHAを版IDの代わりにしない。復旧候補の実配信履歴、ステージング向けバインディング、同じゲートと暗号化Secretが使えること、既存ルートに本番・共有ルートがないことを確認。候補の履歴・安全性・利用可否が不明なら停止。
- 未ログインの新規ブラウザで対象3パスが指定チームのHTTPS Accessログインへ返す302を確認。Locationを追い回したり保存したりせず、指定ホストとログイン先であることだけ記録。認証後は許可済みアカウントでゲーム表示、ステージングのみへの接続、Turnstileゲストログインを確認。許可外テスターを試す必要がある場合は別途許可されたテスト用IDのみ。
- Workers Freeはアカウント合計10万リクエスト/日（09:00 JSTリセット）。Worker-firstは画像・JSも計上されるので負荷試験は実施しない。Zero Trust席は組織共有。Turnstile Freeは1アカウント20ウィジェット、各10ホスト。GitHub標準ホストランナーは公開repo無料、非公開は契約の共有枠・予算停止設定を確認。不明、超過のおそれ、制限エラー、課金変更を要求する画面が出たら停止。ステージング個別メトリクスをアカウントの残枠とはみなさない。

## 将来のアップロードと配信（実装・実行は別承認）

1. 予行は引き続きダミーキーのdry-runだけ。本物のアップロードとは分離し、GitHubレビュー済みのリポジトリ・PRブランチ・完全SHA・パッケージSHA256を固定。PR・push・スケジュールやPRで編集可能なワークフローを配信トリガーにしない。承認者が別セッションで対象と証拠を確認し、手動承認する。Environment承認・自己承認禁止・管理者迂回禁止やプラン等が満たせない場合は実行不可。
2. アップロードと100%配信は別操作。アップロードだけでも書込みなので別承認。選択Workerだけに書込み限定される認証と、固定アカウント・Worker・既存ホストの証明が取れなければ、CIには広いトークンを置かない。公開プレビューやversion URLは作らない。正式API/CLIで対象バージョンの既存Secret3件の保持と、保護された静的ルーティングの維持を安全に確認できなければ停止。Secret値は現行手順どおりダッシュボードのみ。テスト用のコピーに平文で再登録しない。
3. 配信前にアクティブ版が記録のIDから変わっていないか再照合。並行変更があれば古い証拠のまま進めない。ステージングの同じWorkerだけに、明示承認されたアップロード後の版IDを反映。即時に上記匿名・認証チェックをやり直す。外部Accessは解除しない。異常時は試験中断、既知正常IDに限り別途承認の上でステージングのみ切り戻し。安全な候補がなければ停止を維持。本番、Supabase DB/Auth、課金、Mergeには触れない。

公式: [Workers Free制限](https://developers.cloudflare.com/workers/platform/limits/) / [静的アセット計量](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) / [Zero Trust料金](https://www.cloudflare.com/plans/zero-trust-services/) / [Turnstile](https://developers.cloudflare.com/turnstile/plans/) / [版と配信](https://developers.cloudflare.com/workers/versions-and-deployments/) / [切り戻し](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) / [GitHub Actions課金](https://docs.github.com/en/actions/concepts/billing-and-usage) / [Environment保護](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/review-deployments)

## 認証情報を使わない疎通

配信後の最初の確認として、`node tools/cv10-public-smoke.cjs --staging-only` を使う。固定した3 URLの通常GETのみで、リダイレクトを追わず、Cookieや認証情報を発行・送信しない。想定外の公開応答や転送は終了コード1。このコマンドは配信もロールバックも行わず、Accessで許可したテスターの通過までは確認しない。
