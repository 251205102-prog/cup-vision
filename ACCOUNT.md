# 第4弾　Googleログインとゲストの引き継ぎ

**今回はテスト段階です。Google Auth Platform の公開ステータスは Testing に保ってください。** 公開用のプライバシーポリシーや必要なドメイン確認が整うまで一般公開に進まないでください。このPRは管理画面の設定や既存データを変更しません。追加SQL、データ移行、Cloudflareの新しい環境変数は不要です。

[スマートフォンの初回選択](docs/account/welcome-phone.png) ・ [ゲストの連携画面](docs/account/guest-phone.png) ・ [タブレット](docs/account/guest-tablet.png) ・ [PCでログイン後](docs/account/linked-desktop.png)（すべて架空の認証・戦績）

## プレイヤー向け

- **今のゲストの戦績を残す**　いつもの端末・ブラウザでホームのプレイモード右側にあるニックネームを押し、「Googleアカウントを連携」を選択します。まだほかのCUP VISIONアカウントに使っていない自分のGoogleアカウントを選んでください。連携成功とニックネームを確認し、別の端末で引き継ぎを確認するまで元端末のサイトデータを消さないでください。
- **別の端末で続ける**　初回の「Googleでログイン」を選び、連携済みのGoogleアカウントを選択します。連携前にこの操作をすると別の新規アカウントができる場合があります。すでにゲストで遊んでいる場合はホームのニックネームから操作します。確認後に切り替えると前のゲストに戻れない可能性があります。戦績やスキンを合算できません。
- **ゲストで遊ぶ**　「ゲストでプレイ」で従来の匿名認証を使います。連携は任意です。ゲストにはログアウトボタンがありません。
- **連携済み**　同じ設定画面から「この端末からログアウト」を押せます。同一ブラウザプロファイルのメインセッションが対象です。ほかの端末のログインは維持します。Google自体からはログアウトしません。共有端末ではGoogle側のログイン状態にもご注意ください。
- アカウント操作は試合や結果送信の終了後、ホームで行ってください。ほかの通常タブがあれば閉じます。「別タブ」対戦用の2Pセッションは独立しており、そこでGoogleの認証操作はできません。認証は開始したタブ・ブラウザのまま完了します。アプリ内ブラウザを避け、最新のChromeやSafariなど、HTTPS、Web Crypto、Web Locks とサイトストレージに対応したブラウザを使ってください。
- 連携済みのGoogleアカウントとの競合、UUIDの不一致、通信失敗では自動統合しません。Googleから戻る前にサーバーで連携が完了している場合もあります。成功が確認できないときは元端末を保護し、再読み込み後の連携表示と Supabase の UUID を確認してください。認証コードやトークンは送らないでください。

## 事前確認とバックアップ

1. GitHub の main が PR #15 まで適用済みで、[第2弾](FAIR_PLAY.md) の必須化と [第3弾](OPERATIONS.md) の管理権限が有効なことを確認します。
2. [運営管理のバックアップ手順](OPERATIONS.md#バックアップと復旧)に従い、Auth を含むDBの復旧点と現行の Workers デプロイIDを控えます。Supabaseのプロバイダー、手動連携、Site URL、許可済みURL、匿名認証、CAPTCHAの現在の設定を管理者用の安全な場所に記録します。シークレット、OAuthコード、HAR、ブラウザストレージの中身は記録・共有しないでください。
3. まず権限を持たないテスト用ゲストを使います。既存ブラウザで Network の cv_activity の Response から本人の id だけを確認し、Supabase → Authentication → Users のUUID、戦績、スキンを照合します。管理者本人を最初の連携対象にしないでください。

## 設定するURL

| 入力する場所 | 入力値 |
| --- | --- |
| Google の承認済み JavaScript 生成元 | `https://cup-vision.unkn0wn-games.workers.dev` |
| Google の承認済みリダイレクト URI | `https://rpcktfgokbtqfgwiavlt.supabase.co/auth/v1/callback` |
| Supabase の Site URL | `https://cup-vision.unkn0wn-games.workers.dev/` |
| Supabase の Redirect URLs に追加 | `https://cup-vision.unkn0wn-games.workers.dev/` |

Googleから最初に戻る先はSupabaseです。Supabaseで処理後、ゲームのルートに戻ります。ワイルドカードや任意のプレビューURLは追加しません。既存の必要な許可先は所有者を確認して維持します。

## Google Cloud での作業

1. [Google Cloud Console](https://console.cloud.google.com/) にログインします。上部のプロジェクト選択 →「新しいプロジェクト」で `CUP VISION` を作成・選択します。既に専用プロジェクトがあれば流用できます。課金対象のAPIやサービスの有効化はこのログインには不要です。
2. メニューの **Google Auth Platform** を開きます。初回は「開始」からアプリ名を `CUP VISION`、ユーザーサポートメールとデベロッパー連絡先を実際に管理できるアドレスにします。対象は External（外部）を選択し、規約を確認して作成します。
3. **Audience（対象）** で Testing（テスト中）を確認し、Test users に検証用のGoogleアカウントを追加して保存します。基本スコープではテストユーザー制限の例外が適用される場合があります。Testing だけで非公開アクセスが保証されるとは考えず、配信対象とテスト参加者を管理してください。
4. **Branding（ブランド）** でアプリ名、連絡先、所有ドメインを確認します。テスト時は任意のロゴを省略できます。公開情報に架空のポリシーや他者のドメインを登録しないでください。下のドメインに関する注意も参照してください。
5. **Data Access（データアクセス）** →「スコープを追加または削除」で `openid`、`.../auth/userinfo.email`、`.../auth/userinfo.profile` の基本範囲だけを確認します。Drive、Gmail、連絡先、オフラインアクセス等は要求しません。
6. **Clients（クライアント）** →「クライアントを作成」→「ウェブ アプリケーション」を選び、名前を `CUP VISION Web` とします。上表の生成元とリダイレクトURIをそれぞれ登録し、作成します。末尾のスラッシュやパスを間違えないようにします。
7. Client ID と Client Secret を認証設定担当者だけが扱える場所に保管します。Client Secret は次の Supabase の Google 設定にだけ貼り付けます。GitHub、Cloudflare の静的ファイル、ゲームコード、チャットには貼らないでください。紛失や誤公開時は Google 側で再発行・失効を行います。

## Supabase と Cloudflare での作業

1. Supabase Dashboard でプロジェクト `rpcktfgokbtqfgwiavlt` を選択し、Authentication → URL Configuration で上表の Site URL と Redirect URLs を確認して保存します。
2. Authentication → Sign In / Providers → Google を開き、表示される Callback URL を上表と照合します。Googleを有効化してウェブ用 Client ID と Client Secret を貼り付け、保存します。Skip nonce checks はオフのままです。
3. 同じ Sign In / Providers のユーザー登録設定で **Allow manual linking（Manual Identity Linking）** をオンにして保存します。新規ユーザーの登録と Anonymous Sign-Ins は有効にしておきます。手動連携はプロジェクト全体に影響するので、利用しない他プロバイダーは追加しません。
4. Authentication → Bot and Abuse Protection で Cloudflare Turnstile の CAPTCHA が有効なことを確認します。確認エラーを解消するために無効にしないでください。
5. Cloudflare Workers Static Assets は現在の `node build.cjs`、`dist`、`CV_TEST_TOOLS=1`、`CV_TURNSTILE_SITE_KEY` を維持します。Googleへの移動はトップレベルの画面遷移です。Googleの外部スクリプトやiframeは追加していません。
6. 運営者の確認後に配信し、対象ホストで `account.js`、`vision.css`、既存SDK、CSP が有効なことを確認します。Googleの戻り先は上表のゲームURLに固定しています。別ホストで実認証の検証が必要な場合は、独立したテスト用Supabase、Googleクライアント、テストビルドの固定URLを揃えてください。プレビューから本番へ認証情報を中継しません。

### workers.dev での一般公開判断

- Cloudflare の公式資料は workers.dev をテストや個人向けとして案内し、本番には所有するドメインを推奨しています。公開サフィックスリストに workers.dev と supabase.co が掲載されています。PSL上の登録可能な単位の候補は `unkn0wn-games.workers.dev` と `rpcktfgokbtqfgwiavlt.supabase.co` です。これは **Googleの所有権確認に合格する保証ではありません**。Google Auth Platform が実際に要求する承認済みドメイン、所有権、例外を確認してください。サービス提供者の親ドメインの所有を申告しないでください。
- Google側で検証が必要な場合は、Google Search Console で自分が管理できるサイトの所有権を確認し、Verification Center の指示に従います。URLプレフィックスの確認だけで審査に十分とは限りません。DNS管理権限や検証できる親ドメインが必須なら、その時点で一般公開を保留し、所有する独自ドメイン等を検討します。Supabaseのカスタムドメインは任意で費用が発生し得ます。今回の実装の前提には含めません。
- 将来はログイン不要で閲覧できるアプリ説明、連絡先、実際のデータ利用・保管・削除方法に合うプライバシーポリシー、必要な利用規約を整備します。Branding の URL、表示名、ロゴ、承認済みドメインを照合し、必要なブランド確認や審査を完了してください。追加の機密・制限付きスコープは申請していません。一般公開の決定後に Audience → Publish app（本番環境に公開）と Verification Center の指示に進みます。今回は実行しません。
- **公開URLの変更はゲストセッションを分断します。** 旧ホスト上で先に連携できる移行期間を用意し、別端末の再ログインを確認してから移行します。匿名セッションの手動コピーは避けてください。
- Google の公開審査ページ自体は作業環境から直接取得できませんでした。Google側の最新の条件や現ホストでの審査可否は、下記の公式ページと実際のコンソールで公開前に再確認してください。

## 認証フローとデータ境界

1. メインの SDK は既存の `sb-cupvision-main-auth` をそのまま使用します。通常の再訪では getSession() で復元します。初回とログアウト後はプレイ方法を選ぶまで匿名登録を始めません。ゲスト新規作成時は既存の Turnstile と重複登録防止処理を使います。2P用 `sb-cupvision-tab2-auth` は別管理です。
2. Googleの処理には同梱の Supabase JS SDK の PKCE を利用します。連携では同じゲストセッションをメモリ上の認証クライアントに設定し、サーバーが返したゲストUUIDを確かめて linkIdentity() を呼びます。ログインは signInWithOAuth() です。移動先は固定の Google 認証画面か当該 Supabase の認証URLに限定します。
3. タブ内だけに保持した操作種別・照合元UUID・試行ID・SDKのPKCE検証情報を使います。detectSessionInUrl は false のままです。戻ったらアプリ起動前に認証情報をURLから除き、進行中の試行を消費して exchangeCodeForSession() を1回だけ呼びます。途中ページの再読み込みや通信失敗では同じコードを再利用しません。試行の照合期限は15分、Supabaseの発行済みコードは公式資料で5分間・1回限りです。
4. 取得したセッションはメモリ内で getUser() による本人確認と Google ID の確認を行い、連携時は元UUIDとの一致・refreshSession() 後の状態も確認します。メインのセッションが途中で切り替わっていないことを確かめ、Supabaseのアクセストークン・更新トークンだけを SDK の setSession() に渡します。サーバー側のGoogle連携はクライアントの通信失敗以前に成立していることがあります。自動で解除・削除・統合はしません。
5. セッションを再確認してページを再起動し、同じUUIDのプロフィール同期が完了してから成功を表示します。新規Google利用者は既存の cv_ensure_profile(null) の初期値（チャレンジャー、1000 RP）を使います。Googleのメールアドレス・本名をニックネームに使用しません。Supabase Auth 自体にはGoogle由来の個人情報が入るため、セッションやAuthレコードを公開しないでください。
6. 権限はこれまで通り cv_ops.admins と cv_test.developers のUUID登録が基準です。Google連携で既存の権限も別端末から使えるようになるため、管理者は自分専用の保護されたGoogleアカウントだけを選択します。共用アドレスや権限の譲渡に使わないでください。
7. 戦績、履歴、Tower、デイリー、所持・装備スキン、フレンド対戦・チャット、通報、検知は同一UUIDを通じて引き続き参照できます。クライアントは別UUIDへコピーしません。未送信の名前は所有者別に分離し、OAuthログイン直後はサーバーの名前を優先します。旧版の所有者不明の未送信入力は自動送信しません。精算待ち・ラウンド記録は従来のUUID別キーを使い、再接続データも本人確認後に利用します。
8. CPU、視覚診断、挑戦状の端末記録は従来通り端末内のみです。旧キーは従来の所有者に限定し、ほかのアカウントから混在しないようにします。画面テーマや音量は端末設定です。進行中の対戦を別端末へ移す機能はありません。
9. 切り替え時はアクティブな通常タブがほかにないことを Web Locks で確認します。ログアウトは signOut({scope:'local'}) を使い、購読停止・画面破棄・再読み込みで端末内の表示を分離します。削除済みセッションでも発行済みJWTは期限まで有効な場合があるため、紛失時は管理権限の剥奪も行ってください。

## 管理者MFAの次期導入案（未適用）

- テストプロジェクトで Supabase Auth の TOTP の登録・検証設定を確認し、まず任意登録を実装します。管理者本人が再認証した端末で auth.mfa.enroll({factorType:'totp'}) を実行し、返されたQRを認証アプリで読み取ります。QRや共有秘密は永続化・ログ出力しません。challenge と verify で初回コードを確認し、listFactors() と getAuthenticatorAssuranceLevel() で検証済み要素・aal2 を確認します。
- 通常ログイン後に aal1 の場合は認証アプリのコードを要求し、検証後の新しいJWTで管理画面を開きます。ブラウザ上の表示判定だけに頼らず、将来の差分SQLで cv_ops.authorize 内の会員確認に `(auth.jwt()->>'aal') is distinct from 'aal2'` の拒否条件を加え、キャッシュ用 check も対象にします。ゲーム用RPCは対象外です。Google側の2段階認証をSupabaseのaal2と同一視しません。
- 全管理者が再ログインを完了し、複数の本人確認手段・予備の管理者・独立したプロジェクト所有者のSQL復旧経路を検証するまで強制しません。段階移行時は非公開の管理者別フラグで先行適用し、最後に一律化します。今回のPRでは設定・SQLとも変更しません。
- 紛失時は所有者が運営権限を一時解除し、必要なら開発者権限も別途保護します。独立した経路で本人確認し、セッションを失効させ、信頼できる管理環境から紛失要素のみを解除します。再登録してaal2を確認後に同じUUIDへ権限を再付与し、作業を記録します。ブラウザへ管理APIの秘密鍵を渡しません。Google連携済みでセッションを失った場合は、まず同じGoogleアカウントからの復帰を確認します。

## テスト・障害対応・費用

- ローカルでは Node、PGlite、Playwright、Chromium を使用します。実行ファイルの指定が必要なら CHROMIUM を設定します。

```sh
node build.cjs
node --test --test-concurrency=2 tests/*.cjs
node tests/browser/account.cjs
node tests/browser/operations.cjs
node tests/browser/online.cjs 820 1400
node tests/browser/online.cjs 390 0
```

- ブラウザの認証試験は配信時と同じSDKを使い、外部HTTPとWebSocketをローカルで代替します。Google同意画面、Turnstile、Supabase Authの応答は模擬です。DBテストも実際のGoogle認証を行いません。テスト時のみ公開テスト用キーをビルドに与え、CAPTCHAありの分岐を確認できます。本番キーは変更しません。
- 実認証の確認では非管理者ゲストの連携前後のUUID・名前・レート・戦績・装備を照合し、別のブラウザでGoogleログインを試します。Google側のキャンセル、すでに連携済みのアカウントを別ゲストで選ぶ場合、電波断、戻る、再読み込み、ログアウト後の再ログイン、ゲスト新規作成を検証します。別端末で同じ戦績が見えるまで元セッションを消さないでください。iOS Safari・Android・PCの実機と、既存管理者用の独立した復旧経路を確認してください。
- リダイレクト不一致では Google の Callback URL と Supabase の許可先を別々に確認します。連携だけ失敗したときは Manual Linking と既存Google IDの有無を確認します。ブラウザの戻る操作やネットワーク障害時は設定画面からやり直し、秘密情報を含むURLを転送しません。
- 障害時は Workers の Deployments で正常版へ戻します。第3弾にはGoogleログイン入口がないため、連携済み利用者の別端末ログインが一時的にできなくなります。既存セッションを維持し、必要に応じて設定の差分だけを戻します。Googleプロバイダーを止めると再ログインも止まります。旧版の共有端末で別ユーザーの未送信入力を送らないよう切替を中止し、早期に修正版を配信します。既存の匿名認証・CAPTCHAを無効にせず、Authユーザーの削除、ID連携の一括解除、DB初期化は行いません。SQLの巻き戻しは不要です。
- 通常のGoogleログインに有料APIを追加していません。Supabase公式のMAU資料ではFreeの枠は請求期間ごとに50,000 MAUです。同じユーザーのログイン・更新は同期間に重複計上されません。匿名ユーザーの作り直しや別アカウントは別IDになり得ます。実際の残量や他の制限は Dashboard の Usage と Auth の Rate Limits を確認します。カスタムドメインや追加サービスの契約は行いません。

### 公式資料

- [Supabase Google](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) ・ [匿名ユーザーの連携とセッション更新](https://supabase.com/docs/guides/auth/auth-anonymous/convert) ・ [ID連携](https://supabase.com/docs/guides/auth/auth-identity-linking) ・ [PKCE](https://supabase.com/docs/guides/auth/sessions/pkce-flow)
- [Supabase TOTP](https://supabase.com/docs/guides/auth/auth-mfa/totp) ・ [MAUと料金](https://supabase.com/docs/guides/platform/manage-your-usage/monthly-active-users)
- [Cloudflare workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) ・ [Public Suffix List](https://publicsuffix.org/list/public_suffix_list.dat)
- Google側の確認先　[OAuthポリシー](https://developers.google.com/identity/protocols/oauth2/policies) ・ [ブランド確認](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification) ・ [同意画面](https://developers.google.com/workspace/guides/configure-oauth-consent) ・ [Verification Center](https://console.cloud.google.com/auth/verification)
