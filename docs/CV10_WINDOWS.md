# Windows CI

Windows向けワークフローはPRと手動実行に限定し、ブランチへの単独pushでは重複実行しない。GitHub権限はリポジトリの読み取りのみ。checkout時に認証情報を保持せず、ジョブ独自の秘密情報、キャッシュ、成果物のアップロード、デプロイを使わない。

対象は、カップ動作・通信メッセージ処理のローカル試験と、配信用ビルドのファイル生成・セキュリティヘッダー検査。Node組み込み機能のみで実行し、npm依存の追加導入やAPIへの接続を行わない。checkout/Node配布用の通信は必要。Windows runner自体の外部通信をOSで遮断する構成ではないため、秘密情報や外部通信を必要とする試験は追加しない。

Linuxの隔離CIを補う短い試験。DB、実ブラウザ、Google OAuth・Turnstile、PowerShellの運用ツール、実サイトや配信の疎通は対象外。

ローカル再現（PowerShell、Node 24）:

```powershell
node --test --test-concurrency=1 tests/motion.cjs tests/transport.cjs tests/build.cjs
```

PR上で Windows ジョブが実際に完了するまでは、Windows runnerの合否と所要時間は未確定。
