# CUP VISION

**日本語** | [English](README.en.md)

CUP VISIONは、シャッフルするカップを目で追い、当たりの位置を見抜くブラウザゲームです。CPU戦、VISION TOWER、オンライン対戦があります。

[公式プレイページ](https://cup-vision.unkn0wn-games.workers.dev/) · [コントリビューションガイド](CONTRIBUTING.md)

## ローカルでビルド・テストする

**必要なもの:** Git と Node.js（24系LTSを推奨、npm同梱）。ルートに npm のマニフェストはありません。ビルドは Node.js 標準機能と同梱ファイルを使い、テストだけに追加パッケージが必要です。

### 1. ソースを取得してビルド

```sh
git clone https://github.com/251205102-prog/cup-vision.git
cd cup-vision
node build.cjs
```

`dist/index.html` が生成されます。**通常のビルドには公式Supabaseの接続先が含まれます。`dist` を手動で開く・配信するだけではローカル専用になりません。** 公式DB・アカウントを使わない動作確認は、次の自動テストから始めてください。

### 2. テスト用依存関係と Chromium を入れる

Windows PowerShell:

```powershell
$deps = Join-Path ([System.IO.Path]::GetTempPath()) ('cup-vision-test-' + [guid]::NewGuid())
npm install --prefix $deps @electric-sql/pglite@0.6.3 playwright@1.56.1
$env:NODE_PATH = Join-Path $deps 'node_modules'
node (Join-Path $deps 'node_modules/playwright/cli.js') install chromium
```

macOS / Linux (bash、zshなど):

```sh
deps=$(mktemp -d)
npm install --prefix "$deps" @electric-sql/pglite@0.6.3 playwright@1.56.1
export NODE_PATH="$deps/node_modules"
node "$deps/node_modules/playwright/cli.js" install chromium
```

Linuxでシステム依存関係が不足していると表示されたら、[Playwrightの案内](https://playwright.dev/docs/browsers#install-system-dependencies)を参照してください。すでに互換性のあるChromiumがある場合は、`CHROMIUM` に実行ファイルの絶対パスを指定できます。

### 3. 同じターミナルでテストする

```sh
node --test --test-concurrency=2 'tests/*.cjs'
node tests/browser/online.cjs 820 1400
node tests/browser/online.cjs 390 0
```

ブラウザテストは外部通信を遮断し、ローカルの2タブとPGliteのテストDBで4ラウンドを進めます。引数は画面幅と通信遅延（ミリ秒）です。成功時は各コマンドが終了コード 0 を返します。実機・実回線で確認する場合は、別のSupabaseプロジェクトと別の配信先を用意し、**生成したブラウザ設定の接続先・公開用キーと、通信許可（CSP）のHTTPS/WSS接続先がすべて検証用であること**を確認してから、テスト専用アカウントを使ってください。別URLで開くだけでは接続先は分離されません。

## ソースの案内

- `index.html`・`vision.css`: ゲーム本体と表示
- `cpu.js`・`tower.js`・`motion.js`: CPU対戦、タワー、カップの動き
- `build.cjs`: 静的配布ファイルを `dist/` に生成
- `tests/`: 自動テスト、ブラウザテスト
- `supabase_*.sql`: DBスキーマと差分。公式本番では実行しないでください
- [運営・更新リファレンス](MAINTAINERS.md): 既存運営者向けの過去の更新経緯と手順

## ライセンス

プロジェクト独自部分のライセンスは未確定です。リポジトリが公開されていること自体は、改変・再配布の許可を意味しません。同梱の [PeerJS](vendor/peerjs.LICENSE) と [Supabase JavaScript](vendor/supabase.LICENSE) にはそれぞれ既存のライセンスが適用されます。画像やブランドの扱いは別途確認中です。
