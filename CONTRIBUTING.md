# コントリビューションガイド / Contributing

**日本語** | [English](#english)

プロジェクトのライセンスは未確定です。現時点では、不具合や改善案はIssueで共有できます。コードの提出・再配布やフォークを前提とする作業は、ライセンス確定後にお願いします。

1. [Issues](https://github.com/251205102-prog/cup-vision/issues) と [Pull requests](https://github.com/251205102-prog/cup-vision/pulls) を確認し、大きな変更は着手前に相談してください。
2. 不具合報告には、ゲームモード、端末・OS・ブラウザ、再現手順、期待結果と実際の結果を添えてください。再現データは架空のものを使い、アカウント識別子やチャット本文などは伏せてください。
3. ライセンス確定後にコードを提出する場合は、1件のPRを1つの目的に絞り、[READMEのローカルテスト](README.md#ローカルでビルドテストする)を実行してください。PRには変更理由、実行したコマンドと結果、未確認の点を記載してください。UI変更には個人情報を含まない画像があると助かります。
4. SQL・認証・権限の変更では、合成データで影響範囲と復旧方法を確認してください。公式のCloudflare Workers、Supabase、本番ユーザーデータは使用しないでください。`dist/`、ローカル設定、DBバックアップ、トークンや秘密鍵もコミットしないでください。
5. 脆弱性や秘密情報の露出は公開Issue・PRに書かず、[GitHub Security](https://github.com/251205102-prog/cup-vision/security)で非公開報告が有効ならそれを使ってください。有効でなければ、[公式お問い合わせ](https://cup-vision.unkn0wn-games.workers.dev/contact.html)でまず非公開の連絡方法を確認し、秘密情報そのものは送らないでください。

## English

The project license is pending. Issues and feature ideas are welcome. Please wait for licensing to be settled before submitting code or beginning work that requires forking or redistribution.

1. Check existing [issues](https://github.com/251205102-prog/cup-vision/issues) and [pull requests](https://github.com/251205102-prog/cup-vision/pulls). Discuss large changes before starting.
2. In bug reports, include the mode, device, OS, browser, steps to reproduce, and expected and actual results. Use synthetic examples; omit account identifiers, private conversations, and any other personal data.
3. Once licensing is settled, keep each code PR focused. Run the [local tests](README.en.md#build-and-test-locally) and record the rationale, commands, results, and anything you could not verify. Redacted screenshots help with interface changes.
4. For SQL, authentication, or permissions changes, verify behavior and recovery with synthetic data. Do not use the official Cloudflare Workers deployment, Supabase project, or production user records. Never commit `dist/`, local configuration, database backups, tokens, or private keys.
5. Do not disclose vulnerabilities or leaked credentials in public issues or pull requests. Use private reporting on [GitHub Security](https://github.com/251205102-prog/cup-vision/security) if available. Otherwise use [the official contact page](https://cup-vision.unkn0wn-games.workers.dev/contact.html) to request a private reporting channel. Do not include the credentials themselves.
