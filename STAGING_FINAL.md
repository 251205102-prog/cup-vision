# 第8弾　ステージングの実機試験

**対象は CUP-VISION-Staging（東京、`ogoisztrzwhmkqdzoczg`）だけです。既存DBは初回適用済みで、追加SQLはありません。** 構築ツールの plan / install、旧セットアップ、DB初期化は実行しません。既存の localhost と、これから用意する専用HTTPS版は **同じステージングDBと対戦グループ** を使います。端末内のセッションは別です。

- [PR #20](https://github.com/251205102-prog/cup-vision/pull/20) → Commits → 最新のコミット → Browse files → Code → Download ZIP。[ブランチのZIP](https://github.com/251205102-prog/cup-vision/archive/refs/heads/feature/controlled-erasure.zip) も使えます。新しいフォルダに展開し、`build.cjs` のある階層を開きます。以下の「新しい PowerShell」はここでエクスプローラーのアドレス欄に `powershell` と入力し Enter。管理者権限・ps1・Git・psql は不要です。[Node.js](https://nodejs.org/) 26.15.0 と npm.cmd を使います。
- [STAGING.md 冒頭のCA設定と check](STAGING.md) を **DB専用ウィンドウ** で実施。`PASS ogoisztrzwhmkqdzoczg check staging permissions verified` を確認して閉じます。接続先は [ステージング](https://supabase.com/dashboard/project/ogoisztrzwhmkqdzoczg) の Connect → Session pooler と照合。TLSエラーは検証を維持して解決してください。
- 既存の登録済みユーザーがいて正常です。実在のプレイヤー・バックアップv5は使いません。テスター専用Googleアカウント、架空のプロフィールと会話のみ。記録は試験日・端末/OS・回線・コミット・項目・成否・エラー分類に限定します。画面収録、通信ログ、HAR、QR、コード、JWT、個人情報の共有は禁止します。
- **まずセクション1の予行まで。** 外部設定と配信は所有者が実施を決めたときだけです。配信の許可と、データを消去する許可は別です。

## 1　PowerShell で予行する（配信なし）

新しいブラウザ用 PowerShell で実行します。DB用の環境変数、鍵、.env、.dev.vars、CloudflareのAPIトークンは入れません。[Publishable key](https://supabase.com/dashboard/project/ogoisztrzwhmkqdzoczg/settings/api-keys) と [Turnstile](https://dash.cloudflare.com/?to=/:account/turnstile) のステージング用 **Site Key** の2つだけを使います。下の入力値は配信ファイルに入ります。Secret Key は入力しません。

```powershell
$ErrorActionPreference = 'Stop'
if (!(Test-Path .\staging-worker\wrangler.jsonc)) { throw 'Open the new ZIP folder' }
node --version
npm.cmd ci --prefix staging-worker --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'Worker dependencies failed' }
node --test tests/staging.cjs staging-worker/gate.test.mjs
if ($LASTEXITCODE -ne 0) { throw 'Staging tests failed' }
$env:WRANGLER_SEND_METRICS = 'false'
$env:CV_STAGING_REF = 'ogoisztrzwhmkqdzoczg'
$env:CV_STAGING_PUBLISHABLE_KEY = (Read-Host 'Staging publishable key only').Trim()
$env:CV_STAGING_TURNSTILE_SITE_KEY = (Read-Host 'Staging Turnstile SITE KEY only').Trim()
node .\tools\staging-site.cjs --https
if ($LASTEXITCODE -ne 0) { throw 'Build or staging Auth check failed' }
Push-Location .\staging-worker
try {
  .\node_modules\.bin\wrangler.cmd deploy --config .\wrangler.jsonc --dry-run
  if ($LASTEXITCODE -ne 0) { throw 'Dry run failed' }
} finally { Pop-Location }
```

テストの fail 0、`HTTPS staging build ready. Not deployed.`、Wrangler の dry-run 終了を確認します。`--https` は公開キーを固定先の [Auth settings](https://ogoisztrzwhmkqdzoczg.supabase.co/auth/v1/settings) に照合します。URLを直接開く必要はありません。失敗時は出力が残っていても使わず、公開鍵の所属、匿名登録、回線、ウィジェット、Node、依存関係を修正して最初から予行します。通常の dist、ローカルの dist-staging、専用の dist-staging-https を混ぜません。assets のみを直接アップロードするとアクセス制御が働かないので禁止します。

localhost を続ける場合は同じウィンドウのリポジトリ直下で `node .\tools\staging-site.cjs` → [http://localhost:43120/](http://localhost:43120/) を開きます。停止は Ctrl+C。LAN公開やポート転送は不要です。以降に進まない場合はウィンドウを閉じてください。

## 2　所有者がHTTPS試験を許可した後の作業

専用名 `cup-vision-staging`、予定URL `https://cup-vision-staging.unkn0wn-games.workers.dev/` を固定しています。異なるサブドメイン、既存の別用途の同名Worker、別アカウントなら停止してください。GitHub連携、既存Worker、カスタムドメイン、全Worker一括設定は変更しません。

### 管理画面での事前設定

1. [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) で対象アカウントと workers.dev サブドメインを確認。[Zero Trust](https://one.dash.cloudflare.com/) の [初期設定](https://developers.cloudflare.com/cloudflare-one/setup/) で Free が利用でき、テスターが [メールのワンタイムPIN](https://developers.cloudflare.com/cloudflare-one/identity/one-time-pin/) 等でログインできることを確認します。課金契約が必要なら停止します。既存の組織の認証方法を上書きしません。
2. [Turnstile](https://dash.cloudflare.com/?to=/:account/turnstile) の既存のステージング専用ウィジェット → Settings → Hostname Management で `localhost` を残して `cup-vision-staging.unkn0wn-games.workers.dev` を追加し保存します。[公式のホスト指定](https://developers.cloudflare.com/turnstile/additional-configuration/hostname-management/) に従い、スキーム・ポート・パス・親ドメインは指定しません。同一ステージングのCAPTCHA秘密欄は1組なので、両ホストで同じステージング用ウィジェットを使います。[Supabase Auth](https://supabase.com/dashboard/project/ogoisztrzwhmkqdzoczg/auth/providers) の CAPTCHA は有効のままです。
3. [URL Configuration](https://supabase.com/dashboard/project/ogoisztrzwhmkqdzoczg/auth/url-configuration) の Site URL は `http://localhost:43120/` のままにします。Redirect URLs に同じ localhost と **`https://cup-vision-staging.unkn0wn-games.workers.dev/`** の2つを完全一致で保存します。ワイルドカードは使用しません。
4. [Google Auth Platform → クライアント](https://console.cloud.google.com/auth/clients) のテスト用ウェブクライアントに JavaScript 生成元 `http://localhost:43120` と `https://cup-vision-staging.unkn0wn-games.workers.dev` を指定。承認済みリダイレクトURIは `https://ogoisztrzwhmkqdzoczg.supabase.co/auth/v1/callback` のみ。[対象ユーザー](https://console.cloud.google.com/auth/audience) はテスト中を維持してテスターだけ追加します。[Googleプロバイダー](https://supabase.com/dashboard/project/ogoisztrzwhmkqdzoczg/auth/providers) と Manual Identity Linking を確認。Client Secret はSupabaseの専用欄だけです。詳細は [Supabase Google OAuth](https://supabase.com/docs/guides/auth/social-login/auth-google) を参照します。

### 配信は所有者の手動操作のみ

予行に成功した同じウィンドウで `Set-Location .\staging-worker` → `.\node_modules\.bin\wrangler.cmd login` を実行し、ブラウザで対象アカウントに同意します。`.\node_modules\.bin\wrangler.cmd whoami` のアカウントを照合します。結果は共有しません。複数候補で判断できなければ中止します。**ここから実際の配信になります。** 所有者が明示的に決定した場合だけ次の1行を実行します。

```powershell
.\node_modules\.bin\wrangler.cmd deploy --config .\wrangler.jsonc --name cup-vision-staging
```

1. URLが上記と一致し、初回は変数未設定のためルートと `/account.js` が共に403になることを確認します。200なら試験中止、専用Workerの workers.dev ルートを無効化します。`.\node_modules\.bin\wrangler.cmd logout` でCLIのOAuth認可を解除し、PowerShellを閉じます。失敗時もログアウトします。ログイン中はCLIがローカルに認証情報を管理するため、共有PCでは実行しません。
2. [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) → **cup-vision-staging だけ** → Access → Protect this Worker behind Access → All traffic → アカウントメンバー限定の仮ポリシー → Apply Access。まだWorkerの変数は入れません。Bypass、Everyone、全Worker保護、Preview限定は選びません。セッションを1時間以内に設定します。[一つのWorkerを保護する公式手順](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#protect-one-worker) を参照。
3. [Zero Trust](https://one.dash.cloudflare.com/) → Settings で Team domain の `.cloudflareaccess.com` より前の部分、Access controls → Applications → このWorkerのアプリ → Policies で、[Allow の Include → Emails](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/) に許可するテスターを個別指定します。仮ポリシーを外し、この許可リストだけにして保存します。Application Audience (AUD) を確認します。[署名検証仕様](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) も参照。対象に対応するAUDを特定できないときは停止します。
4. Worker → Settings → Variables and Secrets → Add → 種類を **Secret** にして下記3項目を入力し保存・反映します。CLI、ソース、Wrangler設定ファイル、ブラウザのJavaScriptに書きません。許可リストを変更するときはAccess側とWorker側の両方を更新し、不要なセッションを失効させます。

| Worker の設定名 | 入力する内容 |
|---|---|
| CV_ACCESS_TEAM | 上記のチーム名部分のみ。URLや末尾のドットなし |
| CV_ACCESS_AUD | 対象アプリの64桁の小文字16進AUD |
| CV_ACCESS_EMAILS | 許可テスターのAccessログイン用メールをカンマ区切りで指定 |

5. 新しいPowerShellで次を実行。未認証はAccessへのリダイレクト、401、403だけを合格とします。想定外の転送・404・接続エラーも再調査します。

```powershell
foreach ($path in '/', '/account.js', '/privacy.html') {
  $s = curl.exe -sS -o NUL -w '%{http_code}' ("https://cup-vision-staging.unkn0wn-games.workers.dev" + $path)
  if ($LASTEXITCODE -ne 0 -or $s -notin '302','303','307','401','403') { throw "STOP $path HTTP $s" }
  Write-Host $path $s
}
```

6. プライベートウィンドウで許可外のアカウントはゲームを開けないこと、許可テスターはAccess認証後にSTAGINGと各ページが表示されることを確認。通常アセットの200、CSP、`X-Robots-Tag: noindex`、`private, no-store` を確認します。リクエストヘッダーやOAuthのURLは記録しません。認証後も403なら、時刻・メール・AUD・チーム名・認証期限・署名ヘッダーの受け渡しを確認し、新規Accessログインで再試行します。検証を削除して回避しません。停止時はこのWorkerの workers.dev ルートを無効化し、Access保護を維持します。

[Static Assets](https://developers.cloudflare.com/workers/static-assets/binding/) では `ctx.access` が渡らないため、全アセットの前で署名・発行元・宛先・期限・許可ユーザーを再確認します。認証情報・OAuthクエリは内部の静的ファイル取得に渡しません。Preview URL は無効です。Worker向けAccessではWebSocketが制限されますが、ゲームのRealtimeとPeerJSはブラウザから直接接続します。**Accessは外部のSupabase APIやPeerJS自体を非公開にしません。** 接続先の分離、RLS、RPC、認証、Turnstileは引き続き必要です。
