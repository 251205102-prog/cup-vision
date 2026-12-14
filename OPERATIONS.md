# CUP VISION 運営管理

**PR #20のMFA差分を使う場合は [管理者の登録・紛失復旧・消去の追加認証](ADMIN_MFA.md) を優先する。旧版の管理SQLで制御を上書きしない。**

[ホーム](https://cup-vision.unkn0wn-games.workers.dev/)の「運営管理」から開きます。管理者を登録するまで入口は表示されません。管理者は通報と検知の対応状況・メモ、[削除申請](DELETION.md)の対応状況を更新できます。ユーザー削除、戦績の編集、スキン付与、処分、全チャットの閲覧はできません。開発用リセットの権限とビルドフラグから独立しています。

**画面例はすべて隔離環境の架空のデータです。** [タブレットの利用分析](docs/operations/analytics-tablet.png) ・ [スマートフォンの通報対応](docs/operations/reports-phone.png)

![ダークモードの運営サマリー](docs/operations/overview.png)

## 第2弾を必須化済みの環境に適用する

1. 既存の SQL 所有者で Supabase SQL Editor を開き、[確認SQL](supabase_operations_check.sql) を実行します。各 SELECT の結果を非公開で保管してください。適用前は cv_ops の項目が空で正常です。第2弾の enforce が true で、[セキュリティ確認](supabase_security_check.sql) と [第2弾の確認](supabase_integrity_check.sql) に異常がないことも確認します。第1弾・第2弾、セットアップ、リセット用の SQL は再実行しません。
2. 直前の Workers デプロイID、ビルド変数名、既存3ジョブの設定、DBの復旧点を記録します。ダッシュボードの Database → Backups で利用可能なバックアップの日時・復元範囲を確認します。無料枠などで利用できない場合は下記の論理バックアップを取得し、隔離環境で復元と件数を検証します。
3. アクセスの少ない時間に [supabase_operations.sql](supabase_operations.sql) を全文実行します。PostgreSQL 15 以降を想定します。既存テーブルにもインデックスを追加するため書き込みが一時待機する場合があります。ロック待ちが5秒を超えたら失敗させます。別ジョブとして [supabase_operations_maintenance.sql](supabase_operations_maintenance.sql) を続けて実行します。既存ジョブと同じ所有者を使います。各ファイルは独立したトランザクションで再実行可能です。
4. 確認SQLを再実行します。既存件数・RP合計などの差を通常利用分と照合します。cv_ops の実表は RLS 有効、両ブラウザロールの schema_access と table_access は false、公開対象は authenticated の cv_activity・cv_ops_read・cv_ops_review のみです。cv_ops の関数は両ロールで実行不可、Publication は0件、既存3ジョブは変更なし、新規 cv-cleanup-operations は有効で1件です。Data API の Exposed schemas に cv_ops、cv_guard、cv_test を追加しないでください。Realtime への登録も不要です。
5. レビュー後に運営者が PR をマージして既存の Workers Static Assets の自動配信を使います。main、node build.cjs、dist と CV_TURNSTILE_SITE_KEY、CV_TEST_TOOLS=1 を維持し、Supabase CAPTCHA は有効のままです。管理用の環境変数、APIキー、CSP変更は不要です。旧版も差分SQLの適用後に動作します。SQL未適用時は管理画面と利用記録を利用できませんが、ゲームはこの通信を待ちません。
6. 一般ユーザーで入口がないことを確認し、以下の手順で管理者を登録します。登録後に再読み込みし、運営管理を開いて operations.js と operations.css の配信、JSTの日付と3ジョブ、操作履歴を確認します。次の定期整理の成否は SQL Editor で下記を確認します。

```sql
select j.jobname, j.active, j.schedule, r.start_time, r.end_time, r.status
from cron.job j left join cron.job_run_details r on r.jobid=j.jobid
where j.jobname='cv-cleanup-operations' order by r.runid desc limit 5;
```

### バックアップと復旧

信頼できる作業端末で同じメジャー版の pg_dump を使います。接続先は Supabase の Connect から直接接続または Session pooler を選びます。認証情報は権限制限したローカルの libpq サービスとパスワードファイルで指定し、リポジトリと公開ディレクトリの外で実行してください。

```sh
umask 077
PGSERVICE=cv_backup pg_dump -Fc --schema=public --schema=cv_guard --schema=cv_test --schema=cv_ops --schema=auth -f before-ops.dump
pg_restore -l before-ops.dump > before-ops.list
```

初回は存在しないスキーマを除外して構いません。Auth の機密情報を含むため暗号化して管理し、権限不足や警告があれば更新を保留します。これは選択したスキーマのコピーです。プロジェクト設定、ロール、拡張、Cron の定義は別管理です。Supabase 管理スキーマの丸ごと上書きは避け、復旧時は同じ拡張・ロールを持つ隔離環境で必要な定義・データを照合してから必要部分だけを復旧します。

- SQL が失敗したら未完了のトランザクションを ROLLBACK し、所有者・権限・バージョン・既存ジョブの衝突を確認して失敗したファイルから再試行します。整理ジョブが未登録のまま計測を続けないでください。
- 配信の問題は Cloudflare の Workers & Pages → 対象 Worker → Deployments で直前の正常版へ戻せます。第2弾の必須設定は維持します。管理機能を緊急停止する場合は次の SQL で新しい呼び出しを停止し、Workers も戻します。すでに画面に渡したデータは回収できません。
- 定期整理自体に問題がある場合のみ、新設分に限って `select cron.unschedule('cv-cleanup-operations');` を実行します。通常は保存期限を守るため継続します。再開時は差分2本を再実行し権限とジョブを再確認します。既存試合や管理履歴、スキーマを削除する必要はありません。

```sql
revoke execute on function public.cv_ops_read(text,jsonb),
  public.cv_ops_review(text,text,text,text,integer),
  public.cv_activity(text,boolean) from public,anon,authenticated;
notify pgrst,'reload schema';
```

## 管理者の登録・解除とセッション紛失

Google連携済みの場合は [第4弾の手順](ACCOUNT.md) に従い、同じGoogleアカウントで元UUIDに復帰できるか確認してください。以下の別UUIDの登録は、元の匿名セッションを復旧できないときの手順です。

管理者専用の信頼できるブラウザプロファイルを使用してください。匿名認証ではそのセッションの所持者が管理者になります。共有端末やシークレットウィンドウを避け、端末をロックし、Supabase プロジェクト側も MFA で保護します。

1. 本人の端末でゲームを開き、開発者ツールの Network で cv_activity の **Response の id だけ**を確認します。ヘッダー、トークン、ストレージや HAR は共有しません。本人の操作を直接確認し、Supabase の Authentication → Users の UUID と作成時刻を照合します。ニックネーム、自己申告された ID やゲーム内のメッセージだけで付与しません。
2. SQL Editor で UUID を置き換え、目的に合う文だけを実行します。cv_test の登録や変更は不要です。SQL 操作も記録されます。DB接続ロールが共通の場合、SQL実行者個人の特定には別途プロジェクト側の作業記録が必要です。

登録する場合

```sql
insert into cv_ops.admins(player) values ('本人確認済みUUID'::uuid)
on conflict do nothing returning player, added;
```

解除する場合

```sql
delete from cv_ops.admins where player='解除対象UUID'::uuid returning player;
```

3. `select player,added from cv_ops.admins order by added;` で照合します。解除のコミット後は開いたままのセッションも次回の管理RPCから拒否されます。既存画面には手動更新まで表示が残ることがあります。
4. 紛失時はプロジェクト所有者が**先に旧UUIDを解除**し、操作履歴とセッションの状況を確認します。漏洩の疑いがあれば該当セッションを失効させ、信頼できる新しい端末で匿名認証と CAPTCHA を通して別UUIDを確認してから登録します。旧アカウントや戦績は削除・転送しません。将来のログイン方式でも権限の基準は auth.uid() です。管理者 MFA は未実装です。

## 日々の確認と集計定義

- **概要**　アカウントは auth.users の行数、プロフィールは cup_vision_profiles の行数です。ランク戦は登録時刻で集計し、累計には進行中と無効も含めます。通常終了は completed、退出・切断は forfeited、無効は expired、新方式で完了は初回の役割が記録され4ラウンド確認済みの completed です。これだけで不正がなかったことは証明できません。参加中は active のランク戦に登録された重複のない ID です。再接続待ちを含みます。オンライン総数や P2P の接続数は測りません。
- **ユーザー**　名前・UUIDの部分一致、対戦済み・被通報・検知の絞り込み、登録・RP・勝利・名前順に対応します。1ページ20件で、ランク戦履歴、本人に関係する通報、本人の検知を別々に開けます。デイリーは最新日の記録です。最終利用は保存期間内で最後に記録できた時間帯です。Auth のメールアドレス、トークン、試合の秘密情報は取得しません。
- **通報**　受信者が通報したメッセージだけを表示します。対象者の過去件数はその通報より前の被通報数です。「未対応」「確認中」が未完了、「対応済み」「問題なし」が完了です。対応状況と500文字以内のメモを保存できます。機密情報や本文の転記は避けてください。ほかの担当者と更新が重なったら再取得して確認します。
- **不正検知**　既存の cv_guard.signals の集約単位はユーザー・理由・UTCの1時間です。期間指定は最終検知日時の日本時間で両端の日を含め、種類別の合計は対象の延べ検知回数です。関連IDと処理結果はそのグループの直近分です。確認後に追加検知があれば日時を照合します。通報も検知も不正の確証にはならず、自動処分はしません。検知基準も変更しません。
- **削除申請**　[差分SQL](DELETION.md#適用順序)の適用後、最新の申請を確認します。本人の取消依頼を確認した場合のみ運営取消を選択してください。実際の削除は行いません。
- **操作履歴**　管理データの取得、状態・メモの保存、更新競合、SQLでの権限追加・解除を記録します。日時、実行者、種類、対象、結果、変更前後の状態を最大180日分と次回整理まで保持します。メモ本文・検索文字列・通報本文は複製しません。元ログの30日整理後も対応の事実は確認できます。拒否やロールバックされた操作、キャッシュ利用時の権限確認はこの履歴には残りません。管理画面から改変できませんが、DB所有者に対する改ざん防止機構ではありません。
- **稼働状況**　既存の3ジョブは同じ所有者、同一DBで参照できる設定と最新の実行を表示します。実行時刻は JST、スケジュール文字列は pg_cron の設定のままです。最新20実行のうち成否確定分の成功数と分母を表示します。取得不可のときは所有者、権限、ジョブ登録と実行履歴を確認してください。使用量は画面のリンクから Supabase の組織の Usage、Cloudflare の Workers & Pages の Metrics 等で確認します。管理APIは使いません。

### 利用分析とプライバシー

日付は日本時間です。当日を含む1日・7日・30日の利用者は、その期間に記録された認証済み UUID の重複を除いた数です。同一IDの再読み込みは重複しません。人の実人数とは異なり、複数ブラウザやセッション喪失で増え、オフライン・未認証・通信失敗・旧版では欠けます。計測の起点は最初の記録で、初日と当日は部分集計です。過去の利用者数を推計しません。

| 項目 | 集計元・単位 |
| --- | --- |
| 新規 | auth.users の作成日ごとのアカウント数 |
| 曜日・時間帯・端末 | 30日間の各ID・各日の初回記録を1件として集計。滞在時間ではありません |
| ランク | 登録された試合数 |
| フレンド | 同じ試合の相互の終了報告が揃った時点で1件。片側報告だけの試合は含みません |
| CPU | 当日開始を申告した重複のない ID 数。練習も含みます |
| VISION TOWER | cv_guard.attempts の挑戦開始件数。再送用の記録が7日で整理されるため直近7日だけ表示 |
| デイリー | cv_daily_players の日別の挑戦回数合計。再挑戦を含みます |

端末区分と CPU 利用はクライアント申告の参考情報で、アクセスの証明や処分の根拠には使えません。端末区分への変換は端末内で行い、独自の分析テーブルに IP、User-Agent 原文、端末識別子、個別操作、訪問先、チャット本文、認証情報は保存しません。Supabase・Cloudflare 自体のインフラログとは別です。

## 負荷と権限

- 管理画面の JS と CSS は開く時だけ取得します。データも表示時と手動更新のみです。概要・利用分析は開いている間だけ45秒間メモリに保持し、再表示時もサーバーで権限を確認します。閉じたら通信を中断して画面とキャッシュを破棄します。管理専用の Realtime や定期ポーリングはありません。
- 管理RPCは固定の検索パス、静的SQL、対象の存在確認、最新の権限行の共有ロックと cv_guard.take を使用します。1認証IDにつき毎分、管理読取60回、対応書込20回、利用記録30回が上限です。これは正常にコミットされた処理の制限で、拒否要求自体の負荷や複数IDからの大量アクセスを防ぐものではありません。
- 利用記録は同期後に1回、別の時間帯に復帰したとき、CPUを始めた日にも送信します。ページ内で重複送信を抑止し、DBでは1日1IDにつき最大1行です。日付と時刻はサーバーで決め、端末区分・初回時台・最終時台・CPU利用の有無だけをIDと日付に紐付けます。毎日 pg_cron 時刻 04:17 に30日間を超えた利用記録、古い新規用途の制限カウンター、180日超の監査履歴、元データがなくなった対応メモを整理します。既存の3ジョブには変更を加えません。
- 追加インデックスには容量と更新コストが必要です。部分一致検索、深いページ、正確な累計、通報の過去件数、Cron 履歴は件数に応じて負荷が上がります。実際の無料枠の残量は未計測です。利用が増えたら隔離環境でクエリ計画を再確認し、必要に応じて日次の事前集計を検討してください。
- Cloudflare Web Analytics の無料機能なら認証前のページ表示や表示性能も補えます。外部ビーコンの通信、CSP・プライバシーの確認、ブロッカーによる欠測があり、認証IDや試合の集計は代替できません。今回は有効化していません。

## ローカル検証

Node.js、@electric-sql/pglite、Playwright と Chromium が必要です。検証時は PGlite 0.6.3、Playwright 1.62.1 を使用しました。テストは架空データを使い、認証・Cron・オンライン通信はローカルで代替します。システムの Chromium を使う場合は CHROMIUM に実行ファイルのパスを指定します。

```sh
node build.cjs
node --test --test-concurrency=2 tests/*.cjs
node tests/browser/operations.cjs
node tests/browser/online.cjs 820 1400
node tests/browser/online.cjs 390 0
```

ブラウザテストは実機、Safari、実際の PeerJS、Supabase Auth、Turnstile、pg_cron の時刻実行、Workers 本番配信の検証を代替しません。
