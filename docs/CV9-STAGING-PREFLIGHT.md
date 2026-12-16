# CUP VISION #20 ステージング予行（配信なし）

この Actions は手動試験専用です。push・PRでは起動せず、配信トークン、Cloudflare・Supabase の秘密、GitHub Environment を参照しません。検査対象は CUP VISION #20 の feature/controlled-erasure で、入力する40桁SHAは dispatch 選択ブランチの実行SHAと一致する必要があります。既知のステージング基準コミット 386228d8109d0d0fdbd0ab8ad202a13dddb18b31 を履歴に含み、Worker設定とゲート、Wranglerロック、ステージングビルド補助に差分があれば停止します。公開キーは試験用ダミーのみ。配信可能な成果物として保存しません。npm依存取得はありますが、Supabase Auth照合やCloudflareへの配信・設定操作はありません。

GitHub の仕様上、workflow_dispatch で起動するには既定ブランチにも workflow が存在する必要があります。既定ブランチに無断で追加せず、そこにない間は同じ検査をローカルで実施してください。実行可能になったら Actions > CUP VISION staging preflight (no deployment) > Run workflow で対象ブランチとレビュー済みSHAを指定します。緑でも実環境の合格・配信承認にはなりません。

## 実配信を自動化しない条件

- 対象は Worker cup-vision-staging / cup-vision-staging.unkn0wn-games.workers.dev / Supabase ogoisztrzwhmkqdzoczg のみ。共有・本番ルート、別アカウント、課金やプラン不明、GitHub Actions無料枠の不足なら停止します。Workers・Access・Supabaseの無料枠は共有部分があり、Worker単体のメトリクスでは残枠を判定できません。
- 将来GitHub Environmentを使うなら限定ブランチ・必要レビュー・自己承認防止・管理者の保護迂回制限を先に確認します。契約やリポジトリの公開状態により利用できません。承認を強制できない／個別のステージングWorkerだけに書込を限定するトークンを確認できない場合は自動配信を有効化しません。
- CV_ACCESS_TEAM / CV_ACCESS_AUD / CV_ACCESS_EMAILS は既存の **暗号化Secret** のまま。STAGING_FINAL.md §2.4 の Cloudflare Dashboard のみで扱い、値をGitHub・CLI・ログ・アセットに移さないこと。将来の本物の更新では、秘密バインディング3件が保持されることを事前に確認できなければ停止します。Accessは全域・既存の許可リスト・最大1時間、Preview無効、Workerが静的アセットより先を維持。公開アセットの直接配信はしません。
- 所有者による別途承認付き配信の前に、ステージングの既知正常なWorker version IDと現配信を記録し、バインディング名/typeだけを確認します。配信後に匿名のトップ・JS・プライバシーページが既存チームのAccessログインへ転送されること、許可済みアカウントのゲーム表示、ステージングAuthのみへの接続を確認。失敗時は試験停止。既知正常でステージング保護が確認済みの版のみ復旧候補。WorkerロールバックはSupabaseやAccessの変更を戻しません。

公式: [workflow_dispatch](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow#defining-inputs-for-manually-triggered-workflows) / [環境保護とプラン](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/review-deployments) / [Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/) / [Workerロールバック](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)。

## 第10弾の変更

PR #20 の対象ブランチへの push で、Secretsなしのダミー版dry-runだけが自動実行されます。手動起動の既定ブランチ要件は変わりません。配信・有効化・ロールバックの権限は追加していません。
