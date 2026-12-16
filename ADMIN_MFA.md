# 運営管理のTOTPと消去の再認証

**第7弾は隔離検証用。本番のMFA強制・実消去・一人運営を有効にしない。** ゲストを含む一般プレイヤーに追加操作はない。既存の管理者にも自動で強制しない。Google側の2段階認証はSupabaseのAAL2に代用できない。

[PC](docs/erasure/security-desktop.png) ・ [スマートフォン](docs/erasure/security-phone.png) ・ [タブレット](docs/erasure/security-tablet.png) の画面は架空のデータ。登録用QRは写していない。

## 一番簡単な動作確認

[Windowsの一括試験](ERASURE_WINDOWS.md) で毎回新規のローカル環境を作る。専用の新規ZIP展開先から `npm.cmd ci --prefix tools --ignore-scripts --no-fund --no-audit`、続けて `node .\tools\lab.cjs` を実行する。事前準備・正常終了の判定・トラブル時の対処は同手順書を参照。PR #19の環境、実ユーザー、バックアップv5、既存の鍵は使用しない。

## 隔離環境への移行

1. 権限のある所有者が専用の架空環境で作業する。[運営のバックアップ手順](OPERATIONS.md#バックアップと復旧) と [消去手順](ERASURE.md) で現状の関数、ACL、所有者、Auth設定、レプリケーション、権限表、データと復旧点を保護する。Authのバックアップには秘密が含まれる。暗号化し、ソースやログに保存しない。復元訓練は別の架空環境で実施する。
2. PR #19適用済みの構成では `supabase_deletion_check.sql` で確認後、全体ガードが未適用なら `supabase_deletion_guard.sql` を適用し実際のPostgREST経由で失効確認を試す。過去のセットアップ、申請SQLは再実行しない。
3. 以前のPR #20を試した隔離先は実行端末を止め、作業期限を閉じ、未完了案件がないことを確認する。旧案件の認証情報を後付けしない。保守枠で更新版 [supabase_erasure.sql](supabase_erasure.sql) の直後に [supabase_admin_mfa.sql](supabase_admin_mfa.sql) を同じ所有者で適用する。相互参照があるため途中で管理画面を使用しない。両ファイルは更新時にもこの順で適用する。旧版の関数は上書きしない。
4. 消去試験に限り、無効な隔離先に [Realtimeの条件](ERASURE.md) を確認して `supabase_erasure_realtime.sql` を適用する。共有のpublicationは変更しない。確認SQLは `supabase_deletion_check.sql`、`supabase_erasure_check.sql`、[supabase_admin_mfa_check.sql](supabase_admin_mfa_check.sql) の順。初回は強制・一人運営・消去の全てが無効、private_publications、missing_trusted、管理表の直接権限と内部関数実行権限が全て0またはfalse、RLSがtrueであること。公開管理RPCは authenticated のみで、各関数内でも資格を照合する。
5. Supabaseの隔離プロジェクトで Authentication → Multi-Factor Authentication の TOTP 登録と検証が利用でき、移行用に複数要素を登録可能なことを確認する。Authのバージョン、auth.sessions の aal・factor_id、auth.mfa_factors の verified 状態、auth.mfa_amr_claims の更新時刻と JWT の amr の対応、所有者の参照・行ロック権限を確認する。差異や権限不足があれば停止し、Auth管理表への書き込み権限を追加しない。トークンの中身を貼り付けて確認しない。
6. 新しい運営画面は cv_ops_security が必要。SQL未適用のままUIを先行配信すると運営画面を開けない。SQL適用と確認を先に済ませる。配信ビルドは `node build.cjs`。既存の公開URLに接続する通常ビルドを実認証の試験に流用しない。テストはローカルへ通信を限定する。Workersの秘密変数や新しい外部サービスは不要。

### 追加のブラウザ統合試験

Linux の使い捨て環境で Docker と tools の依存関係を準備し、[Playwrightの準備](PUBLICATION.md#隔離環境での確認方法) を行う。通常ビルドの後にリポジトリ直下で `node tests/browser/mfa.cjs` を単独実行する。並列で別のラボを起動しない。配布用SDKと管理パネルを使い、全リクエストをローカル限定にしたChromiumから使い捨てのAuthとPostgRESTに接続する。架空のパスワード認証、QR画像の読み込み、登録中止、TOTP登録、AAL2のブラウザ保存拒否、再ログイン、追加認証とダッシュボード表示を確認する。最後に `PASS real SDK required second login and authenticated dashboard` と終了コード0を確認。実GoogleやスマートフォンでのQR読み取りは別途必要。トレース・録画・通信デバッグは無効にする。

## 登録と本人確認

- 管理用GoogleアカウントとSupabaseプロジェクト所有者の復旧手段を分離する。所有者のサインインも別端末で試し、リカバリー手段はオフライン保管する。一つのスマートフォンや一つのパスワード管理庫だけに依存しない。
- 他のタブを閉じ、信頼する端末で非匿名の管理者としてログインする。15分以内に「運営管理」→「セキュリティ」→「認証アプリを登録」を押す。表示中のQRを Google Authenticator、Microsoft Authenticator 等の時刻ベースのコード用機能で読み取り、6桁を入力する。QRとコードの保管・撮影・転送は禁止。「中止」は未確認要素の解除を試みる。通信断で残った登録途中の要素は一覧で「登録を取消」を選ぶ。認証後の再読み込みでは再ログインする。
- 登録済み表示だけでは消去できない。所有者は別の本人確認経路と時刻・対象UUID・登録端末の表示を照合する。次の所有者専用SQLで、本人が今登録した要素だけを確認する。要素IDは権限設定用の識別子。秘密鍵、OTP、メール、JWT、Auth行全体を開いたり記録したりしない。不明な要素があれば中断する。

```sql
select id, created_at, status from auth.mfa_factors
 where user_id='<本人確認した管理者UUID>' and factor_type='totp'
 order by created_at desc;
-- 初回のみ。所有者が個別に承認した verified 要素を指定
insert into cv_ops.mfa_policy(player,trusted)
 values('<管理者UUID>',array['<確認済み要素UUID>'::uuid]);
```

- この時点では通常管理のMFAは任意。設定変更より後に新しいコードで「認証アプリで確認」を行う。AAL2確認済みと表示されることを確認する。認証エラーは時刻の自動設定、次のコードへの切り替わり、ネットワーク、所有者確認、Supabaseの試行制限を点検する。連打しない。
- 予備の独立した端末は「認証アプリを追加」から現端末で追加認証し、別のQRで新規登録する。所有者が新しい要素も照合して trusted 配列に追加する。アプリ内で使う要素を選んで新旧両方を個別に試す。予備として残す場合は両方承認する。機種変更では新端末で再ログインして成功した後に所有者が旧IDだけを配列から外す。新端末でもう一度認証し、旧アプリの「解除」と追加認証を行う。使用中の唯一の要素はアプリから解除できない。
- 所有者が独立した復旧経路と紛失訓練を確認するまで強制しない。**以下は架空隔離環境でのみ実行する例。** 強制後は管理画面を開いたときに追加認証が必要。設定と本人用の限定情報以外は、一覧、ダッシュボード、通報、メモ、キャッシュ確認も拒否される。

```sql
-- 予備を追加する例
update cv_ops.mfa_policy set trusted=array['<主端末UUID>'::uuid,'<予備UUID>'::uuid]
 where player='<管理者UUID>' and not suspended;
-- 訓練が完了した対象者のみ。全員に適用しない
update cv_ops.mfa_policy set recovery_checked=true,enforced=true
 where player='<管理者UUID>' and not suspended;
```

## 二人承認と一人運営

両方式で [対象・保全・同意・二重確認の手順](ERASURE.md) を守る。登録は管理者と実行者で分かれる。管理者権限だけで作業端末の処理は実行できない。

| 条件 | 二人承認 | 一人運営の隔離検証 |
|---|---|---|
| 確認・実行 | 別の管理者。実行者は executors に登録 | 同じ管理者を所有者が個別指定。最大1人 |
| 認証 | 双方とも非匿名・所有者承認TOTP・AAL2。各操作に新しい認証 | 左記に加え、強制対象・復旧確認済みが必須 |
| 実消去 | 承認後に独立した端末で実行 | 同じ。ブラウザだけでは不可 |
| 作業の更新 | 同じ担当・同じ案件に限る | 同じ |
| 凍結解除・担当交代 | 実行資格のある二人が再認証 | 引き続き二人必要。一人しかいないときは保留 |

一人運営の試験は `tools/lab.cjs` で実施する。手動検証時は本人・予備・所有者の復旧を確認し、DB所有者だけが下記を設定する。実消去の安全条件と既知の本番拒否は変わらない。実Google等の確認が済んでいない環境は作業期限を閉じたままにする。

```sql
-- 専用の隔離先のみ。取消時は solo=false
update cv_ops.mfa_policy set solo=true
 where player='<隔離先の管理者UUID>' and enforced and recovery_checked and not suspended;
```

1. 本人の申請後に「確認中」とし、本人に自分のセッションで再確認を依頼する。同意期限は24時間。本人と管理者の兼任は不可。「消去準備完了」に進む時点でも新しい認証が必要。
2. 改めて影響、対象、申請番号を照合する。プレビューから2分以内にチェック2項目と指定文字列を確認し、さらに別のコードで認証する。コード変更を待つ必要がある。古い画面は再利用しない。
3. 一時記録は管理者ごとに1件。操作・対象・申請番号・版・セッション・プレビュー・権限等を照合し、作成より後の秒に検証されたTOTPだけを2分以内に1回消費する。別の操作を開始すると置換される。Authの時刻が一致しなければ停止する。本人取消・保全・権限の変更時は再確認する。
4. 専用の作業端末で台帳と接続先を確認し、同じ番号で `node tools/erasure.cjs run <申請番号>` を手動実行する。承認後4分30秒以内に各境界で再検査する。タイムアウトや別の認証で証跡が変わった場合、作業端末を止めて状態を確認し、3分の作業権満了後に「作業権を再認証」で申請番号と新しいコードを入力する。担当・対象・本人同意期限を変更できない。役割変更済みなら二者で再審査する。作業中に認証アプリを変更しない。
5. 外部APIを含む中断時は [復旧手順](ERASURE.md) に従う。消去開始後は凍結解除禁止。承認者不在、同意失効、監査不整合なら手動で完了させず保留。

## 紛失・締め出しからの復旧

1. ゲーム内の管理者セッションを使わず、プロジェクト所有者が独立した認証で管理コンソールに入り、端末を止め、作業枠を閉じ、対象管理者を停止する。これで管理データへのアクセスを止め、登録状態と本人用の再登録画面だけを残す。開発者権限やクラウド管理権限は別制度なので、該当時はそちらも個別に停止する。

```sql
begin;
update cv_ops.erasure_gate set enabled_until='-infinity';
insert into cv_ops.mfa_policy(player,suspended) values('<対象管理者UUID>',true)
 on conflict(player) do update set suspended=true,solo=false;
commit;
```

2. 要素の記録と本人の独立した連絡経路を照合し、紛失端末を無効化する。Supabase Auth のセッション失効、Google の端末管理、必要な資格情報の交換を実施する。Auth の管理画面または信頼する管理端末で公式の `auth.admin.mfa.listFactors({userId})` と `auth.admin.mfa.deleteFactor({userId,id})` を使い、**紛失した要素だけ**を解除する。ログにAPI応答を出さない。Auth管理表をSQLで書き換えない。ユーザーの削除、他人のUUIDへの権限移動、共通解除コードの発行は禁止。
3. 本人が同じUUIDで再ログインする。予備端末があれば使い、なければ全ての紛失要素を個別確認した上で、新端末に初回登録する。未確認の要素を自動で承認しない。解除と登録の結果をAuth監査と独立の作業記録で照合する。管理者が一人で所有者の認証も復旧できない場合は保留する。
4. 所有者が本人、新しい要素、復旧手段、旧セッション失効を検証後、強制対象として管理権限を戻す。ポリシー更新は cv_ops.audit に記録される。更新前の認証は無効。新端末で追加認証し、旧端末・旧要素が拒否されることを確認する。消去と一人運営は停止したまま再審査する。

```sql
update cv_ops.mfa_policy
 set trusted=array['<再確認済み要素UUID>'::uuid],recovery_checked=true,
     enforced=true,suspended=false,solo=false
 where player='<対象管理者UUID>' and suspended;
```

## 適用判断・制限

- SQL失敗時は当該トランザクションをロールバックし、管理画面を閉じたまま原因修正後に再適用する。直前のUIに戻してもサーバーの強制条件は維持する。認証失敗を理由に旧SQLを上書きしたりMFAを一括解除したりしない。保護対象の復旧には上記経路を使用する。
- 一般のゲスト・Googleログインは従来のSDKセッション維持を使う。管理者でも通常ログイン直後のAAL1は管理画面でMFAを開始するまで従来のブラウザ保存対象。管理者のMFA操作とAAL2セッションはタブ内メモリを使用し、QR、コード、JWTは運営用ログ・台帳・監査に含めない。Auth自体は検証用の要素と認証記録を管理する。DevTools、端末乗っ取り、画面キャプチャ、ブラウザ拡張による読み取りは防ぎ切れない。
- Supabase Auth ネイティブの要素変更はPostgRESTを通らない。ゲームの追加認証は管理画面経由の変更を対象とし、Auth API自体の直接操作を制御できない。管理RPC・実行権限では所有者の承認済み要素と実セッションに照合する。未知の要素を追加しても権限を取得できない。既存の開発テスト用リセットは独立したテスト対象限定の仕組みのまま。所有者の直接DB操作は信頼境界外。独立端末の物理的分離は運営上の条件で、機器の証明までは行わない。
- 本番移行前にホスト版の管理表権限、実Google OAuth、実機・予備端末、管理者の独立した復旧、実際の端末分離、外部台帳の復旧、既存の全体ガードとRealtime、承認失効後に残った案件を検証する。実消去は固定拒否を維持し、別途審査する。
- 新しい有料サービスや定期ポーリングはない。TOTP検証ごとにAuth通信が発生し、管理操作にDB照合が増える。管理者ごとの設定と一時記録は各1行、期限切れ一時記録は既存の日次整理、監査は180日。無料枠残量、Authの上限、実際の保管費用は未測定。

[Supabase MFA](https://supabase.com/docs/guides/auth/auth-mfa) ・ [TOTP](https://supabase.com/docs/guides/auth/auth-mfa/totp) ・ [要素の解除](https://supabase.com/docs/reference/javascript/auth-mfa-unenroll) ・ [管理者による要素解除](https://supabase.com/docs/reference/javascript/auth-admin-mfa-deletefactor)
