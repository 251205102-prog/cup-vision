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

## 3　実機の回帰試験（実消去なし）

PCのChromeまたはEdge、iPhoneのSafari、AndroidのChromeで、許可した別々のテスターA/Bを使います。OS標準ブラウザを使い、アプリ内ブラウザは別セッションになり得る点に注意します。Accessの本人確認とゲームのGoogleログインは独立しています。

| 順番 | 操作 | 合格条件 |
|---|---|---|
| 1 | 各端末の縦横でログイン前、規約、ホーム、設定、対戦、ダイアログを開く | STAGING が常に見え、タップを妨げない。一般プレイヤーに管理入口なし |
| 2 | 新しいプロファイルでゲスト開始 → 再読み込み → Google連携 → 別端末から同じGoogleでログイン | 新規ゲスト時にTurnstileが動き、連携・再ログイン後に同じUUID、名前、RP、スキン。キャンセル時は元のゲスト。HTTPSからはHTTPS、localhostからはlocalhostに戻る |
| 3 | A/BともWi-Fiでフレンド対戦。次に片方をモバイル回線へ切り替え、ランダム対戦でホスト・ゲストを逆にする | 4ラウンド交代、同期、結果、フレンドのRP不変、ランクのみ精算1回。前後のRP差が結果・履歴と一致 |
| 4 | ランクでAだけ回線断→15秒以内に復帰→Bも同様。別試合で明示退出、猶予切れ、両者切断 | 個別の復帰枠、残時間・得点・妨害保持。退出側−48/相手＋16（上下限あり）。両者切断時に誤った勝利なし。再読み込み後も二重精算なし |
| 5 | トークを閉じて受信 → 未読 → 開封 → 既読 → 端末復帰。別の無関係なテスターでも確認 | 通知・未読が復帰し、参加者以外に本文が見えない。リアルタイム受信と再取得を区別 |
| 6 | CPU練習、タワー、スキン、デイリー、ランキングと履歴 | 操作・表示と記録が一致。オフライン表示、想定外の認証や他環境への通信は不合格 |
| 7 | Aの設定から削除申請 → 管理者が確認中へ → Aが取消 → 古い管理画面から再操作 | 取消が優先。古い申請への変更は拒否。戦績とログインを維持。再申請時は新番号 |

携帯回線で接続しない場合は回線を入れ替え、両方Wi-Fiとの違い、接続段階とラウンドを記録します。PeerJSハブと部屋名は分離していますが、共通のPeerJSサービスやNATによる接続失敗はあり得ます。

## 4　ステージングの SQL Editor と管理者MFA

**PowerShellには貼りません。** [ステージングSQL Editor](https://supabase.com/dashboard/project/ogoisztrzwhmkqdzoczg/sql/new) でプロジェクト所有者が New query を選び、1ブロックずつ実行します。SQL Editorの履歴にも秘密を書きません。`<…>` は確認済みのステージング専用UUIDに置き換えます。プロジェクト名とURLのRefを毎回確認してください。DB内のRef欄は取り違え防止の補助で、バックアップの複製を識別できません。

### 読み取り専用の確認

[ステージング検査](supabase_staging_check.sql)、[MFA検査](supabase_admin_mfa_check.sql)、[消去検査](supabase_erasure_check.sql)、[Cron検査](supabase_cron_check.sql) を別々に実行。初期状態はステージング検査の全列true。次の1行が返り、`active=false`、`unfinished=0` を確認します。[Integrations → Cron](https://supabase.com/dashboard/project/ogoisztrzwhmkqdzoczg/integrations/cron/jobs) で4件すべての実行履歴も照合します。日次ジョブは最初の予定時刻まで未検証とします。

```sql
select project_ref,enabled_until,cv_ops.erasure_enabled() as active,
       google_verified,guard_verified,realtime_verified,recovery_verified,
       (select count(*) from cv_ops.erasure_jobs where state<>'complete') as unfinished
from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg';
```

### 管理者登録とTOTP

1. [Authentication → Users](https://supabase.com/dashboard/project/ogoisztrzwhmkqdzoczg/auth/users) で、ゲームでGoogle連携したテスト用管理者のUUIDを独立した経路で照合。申請者と管理者は別アカウントです。Authentication → Multi-Factor Authentication で [TOTP登録と検証](https://supabase.com/docs/guides/auth/auth-mfa/totp) と複数要素の登録可否を確認します。所有者の復旧認証は別端末で確認します。
2. 新しい管理用テストアカウントだけを登録します。返るのは本人のUUIDが1件。0件なら既存登録や連携状態を照合します。初回の登録から強制設定まではAAL1でも通常の管理権限があるため、管理された端末だけで実施します。

```sql
insert into cv_ops.admins(player)
select u.id from auth.users u
where u.id='<管理者>'::uuid and u.is_anonymous=false
  and exists(select from auth.identities i where i.user_id=u.id and i.provider='google')
  and exists(select from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg' and enabled_until<=now())
on conflict do nothing returning player;
```

3. 他のタブを閉じ、再ログイン後15分以内に「運営管理 → セキュリティ → 認証アプリを登録」。まず中止し、未確認要素を取り消せることを確認。再度QRを認証アプリで読み取り、誤った6桁を1回だけ試して拒否を確認。時刻自動設定を確認し新しい正しいコードを入力します。QR、秘密、コードを撮影・保存しません。
4. 登録時刻と `verified` の要素IDを照合します。未知の要素があれば中断します。

```sql
select id,created_at,status from auth.mfa_factors
where user_id='<管理者>'::uuid and factor_type='totp' order by created_at desc;
```

5. 初回だけ所有者が承認します。新しいTOTP認証で「AAL2 確認済み」を確認。別の予備端末を追加する際は、重要操作の追加認証後に新しく登録した要素を照合し、次の2つ目のSQLで承認します。予備でログインできるまで主端末を外しません。

```sql
insert into cv_ops.mfa_policy(player,trusted)
select a.player,array['<確認済み要素>'::uuid] from cv_ops.admins a
where a.player='<管理者>'::uuid and exists(
  select from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg' and enabled_until<=now())
on conflict do nothing returning player,enforced,solo;
```

```sql
update cv_ops.mfa_policy set trusted=array['<主端末>'::uuid,'<予備端末>'::uuid]
where player='<管理者>'::uuid and not suspended and exists(
  select from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg' and enabled_until<=now())
returning player,cardinality(trusted);
```

### 紛失訓練・停止・再承認

[詳細な復旧手順](ADMIN_MFA.md) に沿い、専用テストアカウントでのみ行います。作業端末を停止し、独立したプロジェクト所有者が以下を実行。停止中は本人の再登録用情報以外の管理RPCが拒否されることを確認します。

```sql
begin;
update cv_ops.erasure_gate set enabled_until='-infinity'
where project_ref='ogoisztrzwhmkqdzoczg';
update cv_ops.mfa_policy set suspended=true,solo=false
where player='<管理者>'::uuid and exists(
  select from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg')
returning player,suspended;
commit;
```

- 1件の停止を確認後、Authで既存セッションを失効させ、[Googleの端末管理](https://myaccount.google.com/device-activity) で紛失端末を切り離します。Authの管理画面か独立した信頼端末の公式 [要素一覧](https://supabase.com/docs/reference/javascript/auth-admin-mfa-listfactors) と [要素解除](https://supabase.com/docs/reference/javascript/auth-admin-mfa-deletefactor) で該当要素IDだけを解除します。Auth表の直接変更・アカウント削除・管理鍵のブラウザ入力は禁止です。操作手段がなければ停止を維持します。
- 同じUUIDで再ログインします。**予備がある場合**は停止中に追加認証ボタンが出ないため、所有者が本人と予備の登録ID・端末所持、旧セッション失効を独立経路で再確認し、次のSQLで予備1件だけを強制対象として戻します。予備で追加認証するまで通常の管理操作は使えません。**すべて失った場合**は紛失要素を1つずつ照合・解除し、登録済みが0になった後、停止したまま新規ログインから15分以内に初回登録します。新要素と本人を所有者が独立確認し、下の予備IDの代わりに新要素IDを入力します。本人確認、所有者の復旧経路、旧セッション失効が未確認なら実行しません。

```sql
update cv_ops.mfa_policy
set trusted=array['<復旧用の確認済み要素>'::uuid],
    recovery_checked=true,enforced=true,suspended=false,solo=false
where player='<管理者>'::uuid and suspended and exists(
  select from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg' and enabled_until<=now())
returning player,enforced,suspended,solo;
```

- 復旧用の要素で追加認証し、「認証アプリを追加」で別端末を登録します。上記の2要素を承認するSQLで新しい組だけを指定し、両方を個別に試してください。対象テスターだけ強制されます。再ログイン直後のAAL1では一覧を利用できず、新しい追加認証後だけ利用できること、旧要素・期限の切れたコードは拒否されることを確認します。15分経過したセッションの初回登録、重要操作の2分を過ぎた確認と再使用も拒否対象です。Googleの二段階認証はSupabaseのAAL2を代替しません。操作履歴でポリシー変更を確認します。
- この時点から `check` は意図した強制設定でも `VERIFY safe_default` で停止します。確認SQLの他の列、対象者だけの強制、実消去停止を個別に確認してください。検査を通す目的で解除しません。管理権限を再び停止するには上記の停止SQLを使用します。

## 5　消去試験の予行と停止線

### PowerShell と Docker Desktop で使い捨てDBだけを試す

[Windows用の準備](ERASURE_WINDOWS.md) に従いDocker DesktopのLinuxコンテナを起動します。新しいPowerShellでフルセットを直列実行します。既存ホストへの接続・本番バックアップは不要です。架空データを自動作成する一時コンテナの中だけでAuth消去、失敗、復旧、二重処理を試します。

```powershell
docker info --format '{{.OSType}}'
if ($LASTEXITCODE -ne 0) { throw 'Check Docker Desktop' }
npm.cmd ci --prefix tools --ignore-scripts --no-fund --no-audit
if ($LASTEXITCODE -ne 0) { throw 'Lab dependencies failed' }
foreach ($lab in 'lab-staging.cjs','lab.cjs') {
  node (Join-Path .\tools $lab)
  if ($LASTEXITCODE -ne 0) { throw "STOP $lab" }
}
```

最初の最終行に `request and cancel`、次の最終行に `recovery and revocation` を含む PASS と終了コード0を確認します。Docker context がリモートの場合やエラー時は停止し、[隔離環境のエラー対応](ERASURE_WINDOWS.md) に従います。実際の端末やホストで意図的に処理を壊す代わりに、この試験でAPI応答喪失、並行実行、期限切れ、旧JWT、解除・再登録、台帳の不整合を検証します。

### SQL Editor での前後比較（読み取りのみ）

今回新しく作る架空の申請者Aと対戦相手Bを決め、実際に1試合以上終了し会話を作ります。**既存テスター・管理者・開発者は対象にしません。** 以下を別々に実行し、件数とBの戦績を試験前後で照合します。相手側に別試合が入らないようにします。

```sql
select rating,wins,losses,draws,current_streak,best_streak
from public.cup_vision_profiles where user_id='<相手B>'::uuid;
select completed_at,status,score_a,score_b,delta_a,delta_b,retired_a,retired_b
from public.cup_vision_matches where '<相手B>'::uuid in (player_a,player_b)
order by completed_at desc;
```

```sql
with subject(u) as (values ('<申請者A>'::uuid))
select (select count(*) from auth.users where id=u) as accounts,
 (select count(*) from auth.sessions where user_id=u) as sessions,
 (select count(*) from auth.identities where user_id=u) as identities,
 (select count(*) from public.cup_vision_profiles where user_id=u) as profiles,
 (select count(*) from public.cup_vision_matches where u in(player_a,player_b)) as named_matches,
 (select count(*) from public.cv_chat_messages where u in(sender,recipient)) as messages,
 (select count(*) from cv_ops.reports where u in(actor,reporter)) as reports,
 (select count(*) from public.cv_chat_blocks where u in(owner,peer)) as blocks,
 (select count(*) from public.cv_friend_presence where u in(player,opponent)) as friends,
 (select count(*) from public.cv_tower where player=u) as tower,
 (select count(*) from public.cv_daily_players where player=u) as daily,
 (select count(*) from cv_guard.signals where actor=u) as signals,
 (select count(*) from cv_ops.deletion_requests where player=u) as requests
from subject;
```

**通常の試験はここまでです。** 以下は将来の承認後の手順です。現在、作業枠・実行権限・一人運営を有効にしません。申請者自身の意思確認と、運営者がテスト対象・申請番号・時間帯を指定した明示承認の両方が必要です。

### 将来の承認後のみ　ステージング限定

1. [ERASURE.md](ERASURE.md) と [ADMIN_MFA.md](ADMIN_MFA.md) の保全・中断条件、端末紛失手順を読み、[独立したWSL 2作業端末](ERASURE_WINDOWS.md) を準備します。実Google連携と別端末ログイン、失効後のガード、Realtimeの購読と配信範囲、独立した復旧訓練を完了していない場合は停止します。操作担当と対象が同じ場合、Storage・保全・進行中の試合や未精算がある場合も停止します。ホストの制約で試せない部分は未確認とします。
2. 以下は所有者が **SQL Editor** で実行します。標準は確認担当と異なる実行担当を1人指定します。両者とも非匿名・所有者承認済みTOTPでAAL2が必要です。ここでは復旧確認・強制済みのテスターだけに限定します。

```sql
insert into cv_ops.executors(player)
select p.player from cv_ops.mfa_policy p join auth.users u on u.id=p.player
where p.player='<実行担当>'::uuid and not u.is_anonymous and p.enforced
  and p.recovery_checked and not p.suspended and exists(
  select from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg' and enabled_until<=now())
on conflict do nothing returning player;
```

3. 二人方式では次は不要です。一人方式の試験が別途承認された場合だけ、確認担当本人を上記実行担当にした上で以下を行います。同時に1人だけです。**凍結解除・担当交代はどちらの方式でも実行資格のある二人の再認証が必要です。** 一人だけで救済できない案件は保留し、凍結試験を始める前に後任の手配可否を確認してください。

```sql
update cv_ops.mfa_policy p set solo=true
where player='<実行担当>'::uuid and enforced and recovery_checked and not suspended
and exists(select from cv_ops.executors e where e.player=p.player)
and exists(select from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg' and enabled_until<=now())
returning player,solo;
```

4. 検証を完了した項目に限って所有者が記録します。以下の例はGoogleのみ。`guard_verified`、`realtime_verified`、`recovery_verified` もそれぞれ証跡と照合した後に列名を置き換えて個別に実行します。値をまとめてtrueにしません。

```sql
update cv_ops.erasure_gate set google_verified=true
where project_ref='ogoisztrzwhmkqdzoczg' and enabled_until<=now()
returning project_ref,google_verified;
```

5. 独立端末で既存の鍵・HMAC台帳・外部保管の世代と照合値を確認します。WSL内の0600設定を使い、[作業端末の設定例](ERASURE_WINDOWS.md) に従い初回の新規台帳のみ `node tools/erasure.cjs init`。`node tools/erasure.cjs preflight` が `DB and Auth probe matched` を返すこと。ここは IPv6 対応のDB直結と同一RefのAuth APIが必須です。Session pooler で代用しません。承認を再確認し、所有者がSQL Editorで短時間の作業枠だけを開きます。

```sql
update cv_ops.erasure_gate set enabled_until=now()+interval '15 minutes'
where project_ref='ogoisztrzwhmkqdzoczg' and enabled_until<=now()
 and google_verified and guard_verified and realtime_verified and recovery_verified
 and not exists(select from cv_ops.erasure_jobs where state<>'complete')
returning enabled_until;
select cv_ops.erasure_enabled() as active;
```

6. 1件、active がtrueの場合だけ「確認中」→ 本人が自分のアカウント設定で意思を再確認（24時間）→ 管理者が新しいTOTPで「消去準備完了」。取消競合は別の架空申請でプレビュー後に本人が取り消し、旧プレビューが拒否されることを先に確認します。2分経過・同意撤回・保全・権限変更時は再審査。履歴やセッションの時刻は直接変更しません。
7. 実行担当が「消去の影響を確認」で名前・UUID・申請番号・件数を照合。プレビュー後2分以内に2項目を確認し、`消去 ` と申請番号全文を入力し、別の新しいTOTPで凍結。SQL Editorで次の照会を行います。`processing / frozen` の時点で再接続・チャット購読・更新セッションからのゲームAPIは拒否され、他ユーザー同士の通知は継続することを確認。Authでのトークン更新自体とゲームへのアクセス許可は別です。

```sql
select stage,state,result,changed_at,lease_until,player is null as detached
from cv_ops.erasure_jobs where id='<申請番号>'::uuid;
```

8. 承認と接続先を再照合し、消去する決定が有効な場合だけ **独立端末のWSL** から `node tools/erasure.cjs run <申請番号>` の番号部分を実際のUUIDに置き換えて1回実行します。承認後4分30秒以内。途中で通信が切れたら端末を止め、SQLで段階・作業権、Auth、台帳を照合。別端末から並行実行しません。作業権満了（3分）後、同じ担当が「作業権を再認証」し同一番号だけで再開します。`auth` はデータ切り離し後なので凍結解除禁止。本人同意切れ・不明な状態は保留します。
9. `verified / complete` と `detached=true`、上の残存件数が0、BのRP・勝敗・日時・得点・差分維持、相手名「退会済み」、ランキング対象外、関連会話・通報が消え、無関係な会話が残ることを確認。元の端末で通信・復帰できないことを確認します。再度Googleログインすると別の新規アカウントができ得ます。Googleアカウント自体は削除しません。
10. 中断時にも所有者が以下の最初の文で枠を閉じます。発行済みの外部リクエストは取り消せません。未完了がなければ今回追加した一人指定と実行者登録のみ終了します。ポリシー変更による承認失効に注意してください。

```sql
update cv_ops.erasure_gate set enabled_until='-infinity'
where project_ref='ogoisztrzwhmkqdzoczg';
update cv_ops.mfa_policy set solo=false where player='<実行担当>'::uuid and solo
and exists(select from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg' and enabled_until<=now())
and not exists(select from cv_ops.erasure_jobs where state<>'complete');
delete from cv_ops.executors where player='<今回登録した実行担当>'::uuid
and exists(select from cv_ops.erasure_gate where project_ref='ogoisztrzwhmkqdzoczg' and enabled_until<=now())
and not exists(select from cv_ops.erasure_jobs where state<>'complete');
```

11. 復元訓練は別のネットワーク隔離環境で架空データのみを復元します。認証・外向き通信・Cron・実行端末を止め、古い作業枠を閉じます。[復元照合の設定](ERASURE_WINDOWS.md) で `adminKey` を含まないローカル専用設定に切り替え、`node tools/erasure.cjs check-restore` を実行。削除前のバックアップで復活を検出できることを確認します。台帳欠落・巻き戻し・鍵不一致・検出あり・判定不能なら再開禁止。0件でも自由記述、Storage本体、外部ログ、端末キャッシュ、権限、別保管の最新世代を照合し、[再審査手順](ERASURE.md) に進みます。自動再消去や復元だけでの再公開はしません。

## 6　今回の検証記録と本番判断

| 対象 | 今回の結果と範囲 |
|---|---|
| Windowsでの初回導入 | 運営者からDB予行・初回適用・権限検査・Turnstile設定・localhost・初回ゲスト/Google認証の成功報告あり。今回こちらからホストには接続していません |
| Node / PGlite / Worker | Linuxで `node --test --test-concurrency=1 tests/*.cjs staging-worker/gate.test.mjs` が33件成功。Node 26.15.0でも冒頭の6件を再実行。CLI引数と拒否、エラー分類、CSP・ビルド混在、署名・メール・AUD・期限、経路と静的ファイル保護を含みます。正常なCLI引数は非対話入力拒否までで、外部DBへ接続しません |
| ビルド | 通常版、localhost、HTTPSの出力を確認。Node 26.15.0、架空の公開設定で Wrangler 予行成功（33ファイル、Worker gzip 10.83 KiB）。実配信なし |
| Docker | `tools/lab-staging.cjs` と `tools/lab.cjs` が成功。ローカルPostgreSQL・Auth・PostgREST・Realtimeで構築予行、再適用拒否、RLS・過剰権限検出、未ログインランキング、ゲスト、一般ユーザーの管理拒否、TOTP・復旧、取消、二人・一人の承認、消去失敗再開、戦績保持、凍結時の配信制御、未読→既読、切断精算を確認。CronとStorageは簡易環境 |
| SQL例 | 上記15ブロックの照会・更新文を架空UUIDに置換し、隔離PostgreSQLの EXPLAIN で構文と参照先を確認。ホストでの変更・権限付与・実消去の実行結果を意味しません |
| Chromium | [準備](PUBLICATION.md) と [MFA試験](ADMIN_MFA.md) を参照。`tests/browser/mfa.cjs` はローカルAuthと実SDKでQR・取消・登録・追加認証に成功。`account.cjs` は通常/`--staging`/`--staging-https` でOAuthとCAPTCHAを模擬。`online.cjs` はローカル通信で390px/遅延なし、820px/1.4秒遅延、HTTPS用ファイルで390px/1秒遅延の4ラウンドが成功。`operations.cjs` と `public.cjs` で管理画面・CPU・公開ページを確認。フレンド対戦はDB処理の自動試験まで |

**未検証のため本番移行は保留です。** WindowsのTLS実接続、実Accessでのヘッダー、認証期限をまたぐGoogle OAuthとPKCE、Turnstile、実スマホ、実PeerJS・回線、ホスト版の権限・Cron実行・Realtime・Storage・バックアップ・権限復旧・実消去は個別に記録します。HTTPS試験の問題時は専用Workerだけを停止し、localhost で切り分けます。再構築や本番切替はしません。

[Workersの料金と制限](https://developers.cloudflare.com/workers/platform/pricing/) ・ [Zero Trustのプラン](https://www.cloudflare.com/plans/zero-trust-services/) ・ [Supabaseの使用量](https://supabase.com/dashboard/org) を試験前後に確認します。Workerを全リクエストの前で実行するため、画像やJSも呼び出し・署名検証のCPU枠を使います。公開鍵をWorkerインスタンス内で再利用しますが、no-storeのため再読込時の転送は増えます。Accessのユーザー枠、ステージングのAuth・DB・Realtime・転送量、既存Cronのログも消費します。新規有料契約・追加Cron・分析ツールはありません。無料枠内での実測は未実施です。上限に近づいたらテスター数と時間を絞り、追加課金や保護解除で回避しません。
