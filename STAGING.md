# CUP-VISION-Staging を Windows から準備する

対象は東京の新規 Free プロジェクト **CUP-VISION-Staging**（`ogoisztrzwhmkqdzoczg`）だけです。[ステージングのダッシュボード](https://supabase.com/dashboard/project/ogoisztrzwhmkqdzoczg) を別のブラウザプロファイルで開き、毎回アドレスバーの Ref を照合してください。Data API はオン、自動 API アクセス付与と自動 RLS は両方オフのままで構いません。GitHub 連携、Cloudflare 配信、本番用設定の変更は不要です。

> DB構築操作は空の新規 DB 専用です。適用済みの方は下記の第8弾から開始します。PR #19 のローカル環境、本番のバックアップ、実際のプレイヤー情報は使いません。架空のプレイヤーとテスト専用 Google アカウントだけを使ってください。初期設定では実消去、一人運営、MFA 強制、開発者リセットを使用できません。

## 第8弾　初回適用済みの Windows PC では check だけを実行

**CUP-VISION-Staging は構築済みです。手順2の plan と install は飛ばしてください。** この更新で追加 SQL はありません。新しい ZIP は別フォルダに展開し、旧ファイル、鍵、台帳を移さないでください。[HTTPS 版と実機試験](STAGING_FINAL.md) は下記の確認後に進めます。

1. [ステージングの Database Settings](https://supabase.com/dashboard/project/ogoisztrzwhmkqdzoczg/database/settings) → SSL Configuration → Download certificate から公式 CA 証明書を取得します。SSL Enforcement 自体は変更しません。リンク先の Ref とプロジェクト名を確認し、配布元が不明な証明書や接続時に表示されたサーバー証明書は追加しません。
2. ZIP 展開先の `build.cjs` があるフォルダをエクスプローラーで開き、アドレス欄に `powershell` と入力して Enter。Node 26.15.0 で次を実行します。CA は公開証明書ですが、信頼設定を変更するため、PC 内の自分だけが変更できる保管先を使います。下の入力欄にはダウンロードした PEM 形式のファイルの絶対パスを入力します。拡張子は .crt でも構いません。

```powershell
npm.cmd ci --prefix tools --ignore-scripts --no-fund --no-audit
if ($LASTEXITCODE -ne 0) { throw 'npm failed' }
node --test tests/staging.cjs
if ($LASTEXITCODE -ne 0) { throw 'CLI checks failed' }
$ca = (Read-Host 'Full path of Supabase CA').Trim().Trim('"')
$ca = (Resolve-Path -LiteralPath $ca -ErrorAction Stop).Path
if (!(Select-String -LiteralPath $ca -SimpleMatch '-----BEGIN CERTIFICATE-----' -Quiet)) { throw 'PEM required' }
$env:NODE_EXTRA_CA_CERTS = $ca
$env:CV_STAGING_REF = 'ogoisztrzwhmkqdzoczg'
$env:CV_STAGING_POOLER = 'aws-1-ap-northeast-1.pooler.supabase.com'
node -e "const t=require('node:tls');if(!t.getCACertificates('extra').length)process.exit(1);console.log('CA loaded')"
if ($LASTEXITCODE -ne 0) { throw 'CA load failed' }
node .\tools\staging-db.cjs check
```

3. `CA loaded` と表示され、接続先が Connect → Session pooler の Host と同じであることを確認します。パスワードは Node の非表示プロンプトにだけ入力します。合格は `PASS ogoisztrzwhmkqdzoczg check staging permissions verified`。終了後はこのウィンドウを閉じます。Node は起動時に追加 CA を読みます。永続設定は不要です。TLS 検証とホスト名照合を維持します。公式 CA で解決しない場合は中間証明書、時計、組織の TLS 検査、接続先を確認して停止してください。
4. `CONFIG` は環境変数・引数、`DNS` はホスト名、`TCP` は回線・5432番、`TLS` は証明書、`AUTH` は DB ユーザーとパスワード、`DB_PERMISSION` は DB ロールの権限、`SQL` は適用段階、`VERIFY` は検査列を確認します。`CONNECT` は分類できなかった接続障害です。接続断は check で現状を再確認し、初期化や権限の一括付与をしないでください。共有するのは分類と失敗列だけです。

### Turnstile のキーを間違えた場合

[Cloudflare Turnstile](https://dash.cloudflare.com/?to=/:account/turnstile) でステージング専用ウィジェットを選びます。**Site Key** は HTML に載る公開識別子で、ブラウザ用 PowerShell の `CV_STAGING_TURNSTILE_SITE_KEY` に設定します。**Secret Key** はサーバーでの Siteverify 用です。[ステージングの Authentication](https://supabase.com/dashboard/project/ogoisztrzwhmkqdzoczg/auth/providers) → Bot and Abuse Protection / Attack Protection → CAPTCHA → Turnstile の秘密欄にだけ設定します。同じウィジェットの組を使ってください。

ビルドの形式検査は誤入力を減らすためのものです。Cloudflare の公式仕様は公開用と検証用を用途で区別しており、文字列の長さや接頭辞で種類・有効性・組の一致を保証できません。形式エラー時は配信せず、PowerShell を閉じ、ダッシュボードから正しい Site Key を再取得します。Secret Key をブラウザ側に入れた可能性があれば秘密をローテーションし、Supabase の秘密欄も更新してから再ビルドします。成功判定には実際の新規ゲスト認証も必要です。CAPTCHA を無効にして回避しないでください。

公式資料　[Supabase SSL](https://supabase.com/docs/guides/platform/ssl-enforcement) ・ [Node 26 の追加 CA](https://nodejs.org/docs/latest-v26.x/api/cli.html#node_extra_ca_certsfile) ・ [Turnstile の鍵](https://developers.cloudflare.com/turnstile/get-started/) ・ [サーバー検証](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) ・ [鍵の更新](https://developers.cloudflare.com/turnstile/troubleshooting/rotate-secret-key/)

## 1　準備とキーの区別

1. [PR #20](https://github.com/251205102-prog/cup-vision/pull/20) の Commits → 使用するコミット → Browse files → Code → Download ZIP を選びます。新規フォルダ `%LOCALAPPDATA%\CV20-staging` に展開します。その直下に `cup-vision-…` が1つあり、中に `build.cjs` と `tools` がある状態にします。古い ZIP と混ぜないでください。
2. Windows Terminal で通常権限の PowerShell を開きます。記録・画面共有・デバッグを停止し、DB やプロキシの設定を引き継がない新しいウィンドウを使用します。次のブロックは **DB 用とブラウザ用の各ウィンドウで最初に** 実行します。Node.js 22 以上（手元の 26.15.0 で可）と npm.cmd を使用します。ps1、Git、psql、Supabase CLI は不要です。

```powershell
$root = Join-Path $env:LOCALAPPDATA 'CV20-staging'
$src = @(Get-ChildItem -LiteralPath $root -Directory -Filter 'cup-vision-*')
if ($src.Count -ne 1) { throw 'Check the extracted folder' }
Set-Location -LiteralPath $src[0].FullName
if (!(Test-Path .\tools\staging-db.cjs)) { throw 'Wrong ZIP' }
node --version
$env:CV_STAGING_REF = 'ogoisztrzwhmkqdzoczg'
```

| 設定値 | 取得場所 | 入力場所 |
|---|---|---|
| Project Ref | Supabase → Project Settings → General | 上記の両ウィンドウ |
| Session pooler の Host | プロジェクト上部の Connect → Session pooler → View parameters | DB 用の `CV_STAGING_POOLER` のみ |
| Database password | このプロジェクト作成時に設定した DB パスワード | DB 用 Node プロンプトだけ。URL エンコード前の値 |
| Publishable key | Project Settings → API Keys → Publishable key（`sb_publishable_`） | ブラウザ用の `CV_STAGING_PUBLISHABLE_KEY` のみ。生成した HTML に入る公開値 |
| Turnstile Site Key | ステージング専用ウィジェット | CAPTCHA 使用時のみブラウザ用の `CV_STAGING_TURNSTILE_SITE_KEY` |
| Turnstile Secret Key、Google Client Secret | 各サービスのステージング専用設定 | Supabase ダッシュボードの対応する秘密欄だけ |

DB パスワードはコマンドライン、環境変数、.env、ソース、チャット、GitHub に書きません。Secret key、service_role、個人用アクセストークンは使いません。入力先を間違えた場合は停止し、漏えいの可能性がある認証情報を発行元で交換してください。端末や OS による記録やプロセスメモリの読み取りを完全には防げません。信頼できる PC を使い、クリップボード履歴やクラウド同期にも注意してください。

## 2　未構築の空 DB 専用（現在のステージングでは実行禁止）

先に上の準備ブロックを実行しておきます。依存関係を固定版から導入します。

```powershell
npm.cmd ci --prefix tools --ignore-scripts --no-fund --no-audit
if ($LASTEXITCODE -ne 0) { throw 'npm failed' }
node --test tests/staging.cjs
if ($LASTEXITCODE -ne 0) { throw 'Local checks failed' }
```

Docker Desktop を使用する場合は、接続先やキーを入力する前に別の設定なしの PowerShell でプロジェクトのフォルダへ移動し、任意で `node .\tools\lab-staging.cjs` を実行できます。ローカル Linux コンテナ、curl.exe、イメージと依存物の取得が必要です。[Windows のラボ要件](ERASURE_WINDOWS.md) も確認してください。使い捨ての PostgreSQL・Auth・PostgREST で試験し、最後に `PASS local Auth settings` を含む行と終了コード 0 が出ます。Cron と Storage は簡易構成です。ホスト版の変更はありません。

### 予行

- Connect で **Session pooler** のユーザーが `postgres.ogoisztrzwhmkqdzoczg`、データベースが `postgres`、ポートが `5432` であることを確認します。Host は `aws-数字-ap-northeast-1.pooler.supabase.com` 形式の実際の値を使います。数字を推測しないでください。接続文字列全体・Direct connection・Transaction pooler は使用できません。
- 新規のまま、Auth ユーザーやゲーム用テーブル、Storage バケットを作る前に実行します。Data API の公開スキーマには public を含め、cv_ops、cv_guard、cv_test を追加しないでください。
- 下の各コマンドは一つずつ実行してください。Node が表示する対象 Ref と処理名を確認し、`Staging DB password (hidden)` が出たときだけ DB パスワードを入力し Enter を押します。文字は表示されません。Ctrl+C で入力を中止できます。

```powershell
$env:CV_STAGING_POOLER = (Read-Host 'Session pooler Host only').Trim()
node .\tools\staging-db.cjs plan
```

`PASS ogoisztrzwhmkqdzoczg plan ROLLED BACK` が必要です。予行は実際に DDL を発行し、同じ接続で検証してロールバックします。読み取り専用の確認は構築後の check です。

### 初回適用

予行が成功し、対象が正しいことを確認した場合だけ1回実行します。

```powershell
node .\tools\staging-db.cjs install ogoisztrzwhmkqdzoczg
```

`PASS ogoisztrzwhmkqdzoczg install staging permissions verified` を確認します。再適用は拒否されます。

### 読み取り専用の確認

```powershell
node .\tools\staging-db.cjs check
```

`PASS ogoisztrzwhmkqdzoczg check staging permissions verified` を確認します。SQL Editor でも [supabase_staging_check.sql](supabase_staging_check.sql) を全文実行できます。1行の **10列すべて true** が初期状態です。完了後はウィンドウ A を閉じます。

## 3　ステージングの Auth を手動設定

[ステージング](https://supabase.com/dashboard/project/ogoisztrzwhmkqdzoczg) のみで行います。以下は localhost 初回用です。設定済みの項目は維持し、HTTPS の追加は [第8弾の設定手順](STAGING_FINAL.md) を参照します。ダッシュボードのバージョンにより項目名が多少異なります。

1. Authentication → URL Configuration で Site URL と Redirect URLs にそれぞれ `http://localhost:43120/` を設定します。ワイルドカード、本番 URL、127.0.0.1 の別名は追加しません。
2. Authentication → Sign In / Providers で Allow new users to sign up、Allow anonymous sign-ins をオンにし保存します。匿名登録は外部からも呼べるので、利用制限を確認し、公開キーを使う前に次の CAPTCHA を設定することを推奨します。
3. CAPTCHA を使う場合は Cloudflare Turnstile に localhost 用の独立したウィジェットを用意します。Authentication → Bot and Abuse Protection または Attack Protection → CAPTCHA で Turnstile を選び、専用 Secret Key を保存します。下のウィンドウ B に対応する Site Key を設定します。設定済みの CAPTCHA は解除しません。本番のキーは流用しません。
4. Google 連携を試す場合は Google Auth Platform でテスト用の Web クライアントを用意し、公開ステータスをテストに保ちます。テストユーザーを追加します。承認済み JavaScript 生成元は `http://localhost:43120`、承認済みリダイレクト URI は **`https://ogoisztrzwhmkqdzoczg.supabase.co/auth/v1/callback`** です。Supabase の Google プロバイダー画面の Callback URL と一致することを確認し、Google の Client ID と Client Secret をその画面だけに登録します。Manual Identity Linking を有効にします。初回のゲスト確認だけなら Google 設定は後回しにできます。
5. 管理者 MFA の確認を行う場合に限り、Authentication → Multi-Factor Authentication で TOTP の登録・検証を確認します。ゲームから作成したテスト専用の非匿名アカウントを本人確認後、[管理者登録](OPERATIONS.md) と [TOTP 登録](ADMIN_MFA.md) を行います。ステージング専用の UUID を確認し、管理者の強制設定、実行担当者登録、消去機能の有効化は行いません。開発者登録も不要です。

## 4　ウィンドウ B でブラウザ用の設定と起動

DB 作業のウィンドウを閉じ、新しい PowerShell で **手順1の準備ブロック** をもう一度実行します。Pooler の Host やパスワードは不要です。ダッシュボードでプロジェクト名と Ref を再確認します。

```powershell
$env:CV_STAGING_PUBLISHABLE_KEY = (Read-Host 'Staging Publishable key').Trim()
```

ステージングで CAPTCHA を有効にした場合だけ次も実行します。入力するのは公開用の Site Key です。

```powershell
$env:CV_STAGING_TURNSTILE_SITE_KEY = (Read-Host 'Staging Turnstile Site Key').Trim()
```

```powershell
node .\tools\staging-site.cjs
```

専用ビルドを生成し、固定された `https://ogoisztrzwhmkqdzoczg.supabase.co/auth/v1/settings` で公開キーの受入れと新規登録・匿名認証の設定を確認します。起動だけではユーザーは作成されません。`CUP-VISION-Staging only http://localhost:43120/` が表示されたら、専用のブラウザプロファイルで **http://localhost:43120/** を開きます。タイトルとホームに STAGING があることを確認します。停止は Ctrl+C、終了後は PowerShell を閉じます。

- ビルドだけを確認する場合は `node build.cjs --staging` を使います。成果物は `dist-staging` に入ります。公開キーの所属確認はサーバー起動時のみです。通常ビルドの `dist`、ソースの index.html、リポジトリ直下の静的サーバーは使用禁止です。
- 本番の既知の URL・キーの混入を検出するとビルドを中断します。CSP の HTTPS/WSS、Google の戻り先、セッションキー、PeerJS のハブ・フレンド部屋を分離しています。PeerJS Cloud 自体は共通サービスを使います。通常ビルドはステージング変数があると停止します。
- ループバック限定です。スマートフォンから PC の LAN IP に接続する用途には使えません。スマホで認証アプリの QR を読み取ることは可能です。スマホからは [専用 HTTPS 版](STAGING_FINAL.md) を使用します。
- この構成では新しい配信先、GitHub 連携、管理鍵、追加の有料サービスは不要です。Free の DB 容量、Auth、Realtime、通信量と Cron の実行ログは消費します。5秒周期の切断処理を含む既存の4ジョブが稼働します。ダッシュボードで Usage と Cron の結果を確認してください。

## 5　動作確認

1. ゲストを選ぶ前に Authentication → Users が空のままか確認します。既に適用済みでテスターがいる場合は現在の件数を控えます。ゲストを選択し、ホームに「Supabaseランク同期済」が表示されること、ステージングにだけユーザーが作成されることを確認します。オフライン表示では合格にしません。
2. 別のブラウザプロファイルでもテスト用アカウントを作り、ランク戦・フレンド対戦・対戦履歴・ランキング・チャット未読と既読を確認します。削除申請は申請と取消までにします。管理者以外には管理入口が出ないことを確認します。
3. Google 連携を行う場合、連携前後の UUID、ニックネーム、戦績の一致と、別プロファイルからの再ログインを確認します。Google の認証画面から localhost に戻るまで同じウィンドウを使います。通信ログ、JWT、QR、認証コードは保存・共有しないでください。
4. 再度 SQL Editor で [確認 SQL](supabase_staging_check.sql) を実行します。必要に応じ [既存の権限確認](supabase_security_check.sql)、[MFA 確認](supabase_admin_mfa_check.sql)、[Cron 確認](supabase_cron_check.sql) で詳細を確認します。登録済みジョブの成功は実行後に別途確認します。

## 6　適用内容と復旧

[構築ツール](tools/staging-db.cjs) の適用順です。ファイル名は `supabase_名前.sql` です。1つずつ SQL Editor に貼り付ける必要はありません。

1. setup → test_tools → security → cron_retention
2. integrity → integrity_enforce → integrity_maintenance
3. operations → operations_maintenance → deletion_requests → deletion_guard
4. erasure → admin_mfa → 固定 Ref の記入 → erasure_realtime
5. [staging_access](supabase_staging_access.sql) → [staging_check](supabase_staging_check.sql)

専用の空 DB で pg_cron を使用します。新規構築では旧クライアントがないため最初から新方式を必須化します。test_tools は消去処理に必要な履歴境界を作るために含め、開発者リセット・状態確認 RPC の実行権限は最後に取り除きます。開発者や管理者の登録は行いません。Realtime はチャット専用の publication で INSERT と UPDATE に限定します。管理用の非公開スキーマは API に公開しません。

| 確認列 | 初期状態の合格条件 |
|---|---|
| schemas、rls | 一般ロールにスキーマ作成権限・RLS 回避権限・非公開スキーマ利用権限なし。ゲーム用33テーブルで RLS 有効 |
| table_acl、service_acl | ブラウザの直接操作は認証済みのチャット SELECT だけ。列・シーケンスの過剰権限を拒否。service_role のゲーム用テーブル・関数への直接権限も限定 |
| rpc_acl | 未ログインはランキングと事前ガードのみ。ゲストを含む authenticated は明示した48シグネチャのみ。管理 RPC は内部で権限を再検査 |
| chat、realtime | 当事者・相手の許可範囲・履歴境界・セッションの4ポリシーと配信範囲を確認 |
| guard、jobs、safe_default | 全体ガード、新方式必須、4ジョブ有効、対象 Ref 一致、実消去・一人運営・MFA 強制が無効 |

### エラー時

- `Check staging configuration` の場合は新規 PowerShell でウィンドウ A と B を分け直し、Ref・Host を照合します。接続先は東京の公式 Session pooler に限定し、認証ユーザーを固定しています。別形式の Host や TLS 検証エラーでは処理を止めます。証明書検証は無効化しないでください。
- `Interactive terminal required` の場合は Windows Terminal を使用し、パイプ・リダイレクト・ISE を避けます。DB パスワードを忘れた場合は対象プロジェクトの Database 設定から所有者が対処し、他プロジェクトのパスワードを試さないでください。
- `dedicated empty staging required` や `existing jobs` が出たら自動初期化は行いません。既に適用済みなら check だけを実行します。誤ったプロジェクト、既存データ、共有 publication を疑い、削除・初期化せず確認します。
- plan / install は一つのトランザクションです。SQL エラー時はロールバックします。通信切断でコミット結果が不明なときは check と SQL Editor の表・ジョブ一覧で現状を確認します。空であることを確認できた場合だけ plan から再開します。該当 SQL の権限や pg_cron 対応、Auth 管理表の参照可否を確認し、権限を一括付与して回避しないでください。
- 構築後の check で false があれば使用を停止します。設定変更前にステージングだけの暗号化した退避を取り、該当箇所を差分で修復して再確認します。既存セットアップの再実行、状態列の直接操作、本番バックアップの流用は行いません。
- サイトが起動しない場合は公開キーの種類と所属、新規登録・匿名認証、プロジェクトの休止状態、43120 番の空き、CAPTCHA の組み合わせを確認します。本番 URL に切り替えないでください。問い合わせ時は処理名・エラーコード・失敗列だけを伝えます。
