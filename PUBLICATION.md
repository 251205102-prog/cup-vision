# CUP VISION 公開前チェックと運営手順

**一般公開は保留。** PR #18 以降の削除申請機能には[差分SQLと復旧手順](DELETION.md)を参照。公開ページの作成だけで法令適合、Googleの承認、光刺激の安全性を保証できない。実際の契約や本番設定にはアクセスしていない。確認が済むまでGoogleの公開ステータスも変更しない。

[ゲーム紹介](docs/public/about.png) ・ [利用規約](docs/public/terms.png) ・ [プライバシーポリシー](docs/public/privacy.png) ・ [お問い合わせ](docs/public/contact.png) ・ [初回確認](docs/public/consent.png) は隔離環境の画面例。

## 公開を判断する前に

- [ ] 設定済みの専用窓口で送受信と運営者情報の回答手順を試験し、情報開示、本人・代理人確認、利用停止、削除の手順と期限管理を用意する。
- [ ] 本番の各サービスの契約、処理国、再委託、ログとバックアップ、未成年者の利用、P2P通信、外部送信・第三者提供に必要な説明や同意を確認。文面の「確認中」「準備中」を解消し、専門家の確認後に適用日を決める。
- [ ] 光刺激の動画評価と必要な対策を完了。窓口やデータ削除の模擬訓練、端末検証を行う。
- [ ] 現行のGoogleポリシーと必要なドメインの所有確認、ブランド審査要否を確認。テスト用機能停止は別の公開作業で管理する。

### ビルドと窓口

1. 既存のWorkersプロジェクトで現在のデプロイID、ビルド設定、公開用の変数を控える。公開ページ単体はDB操作不要。削除申請用SQLはUIの配信前に適用する。[アカウント設定](ACCOUNT.md)・[運営管理](OPERATIONS.md)・[セキュリティ](SECURITY.md)・[対戦検証](FAIR_PLAY.md)の設定を維持する。
2. Cloudflare の Workers & Pages → 対象Worker → Settings → Build のビルド変数で下表の設定を維持する。**文字列は誰でも読めるHTMLになる**。公開を決めた値だけを使用し、非公開住所や認証情報を入れない。実行時のSecretではビルド済みHTMLは変わらない。既存の CV_TEST_TOOLS と CV_TURNSTILE_SITE_KEY はそのまま残す。

| ビルド変数 | 内容 |
|---|---|
| CV_CONTACT_EMAIL | 実際に届く専用窓口。英数字中心の一般的なメールアドレスを1件。空なら準備中と表示し、メールリンクを生成しない。不正な形式ならビルドを停止 |

3. 4つのHTMLは本文のソース。共通部品と設定を public-pages.cjs で組み立てる。`node build.cjs`、配信元 `dist` を維持し、生成物をテストする。ソースの直配信は不可。JS無効時も本文とリンクを利用できる。メールアプリの起動だけでは送信されない。専用メールのアクセス制限、迷惑メール、返信、本人確認情報の保管場所と廃棄ルールも確認する。
4. 本番ブランチは main のまま。承認後の配信時には未ログインで下記4ページを直接開き、最終URL、HTTP 200、本文、CSP、モバイルのリンクと同意前の画面を確認。Cloudflareの[標準HTMLルーティング](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/)では /about.html から /about に307転送し同じHTMLを配信し得る。ゲームへのフォールバックや認証要求なら公開を止める。
5. 問題時はWorkersの既知の正常なデプロイに戻し、設定値を復元して修正PRから再ビルド。法的に必要な表示を欠く旧版のまま公開を継続しない。誤って個人情報を配信したら配信停止・キャッシュと過去版の公開範囲を確認し、漏えい対応を判断する。利用者のブラウザデータをクリアしない。

### 規約の同意

- index.html の termsGate の data-version（初版 1.0）と利用規約の版をビルド時に共通化。初回・版違いのときは既存ゲストを含め、同意操作までゲーム初期化とログイン選択、招待URLによる開始を待たせる。GoogleのコールバックURLの安全な取り込みは維持する。公開4ページは認証SDKもゲームも読み込まない。
- 「利用規約に同意して進む」だけが同一オリジンの LocalStorage に cv_terms_version を記録する。閲覧、別タブでの確認、同意せず戻る操作では記録・戦績の変更なし。保存に失敗した場合は次の読み込みで再確認。別端末、別ブラウザ、データ消去後も再確認となる。
- 同じブラウザを共用する別人・別アカウントや2Pも版を共有する。時刻、本人、保護者の同意の証明にならず、改変可能。旧クライアントやAPIへの強制もない。法的に個別同意が必要なデータ処理はこの操作で許諾されたと扱わず、開始前に別の仕組みを整備するまで保留する。
- 変更内容、適用日を事前に周知し、旧版と日付を保管。再確認が必要な改定では本文と版、テストの期待値を一緒に更新。既存タブの強制更新はしない。同意待ちでも試合の復帰期限は進むため、配信は対戦中を避けて告知する。

## 運営者の氏名・住所の照会（個人情報保護法第32条）

公開する **Unkn0wn Games** は屋号であり、屋号の表示だけで氏名の開示義務を満たすとは扱わない。本人からの求めに応じて遅滞なく回答する方式を採用する。運営者の本名・住所はソース、GitHub、ビルド変数、公開HTMLに入れない。旧版の CV_OPERATOR_NAME、CV_OPERATOR_ADDRESS、CV_OPERATOR_REPRESENTATIVE は読み込まない。

1. 専用窓口を定期的に確認し、迷惑メールの誤判定や不達も点検する。件名「運営者情報の開示請求」は例。文面から求めが分かれば書式を問わず受け付ける。
2. ゲームデータの開示や削除とは分ける。ゲームへのログイン、UUIDや本人確認書類の提出を一律に求めない。確認が必要なら目的に照らして最小限にする。
3. 宛先を確認し、本人に対し運営者個人の正確な氏名・住所を遅滞なく個別にメールで回答する。公開のIssue、チャット、全員への返信は使わない。受付・回答日時と対応状況を必要最小限で管理し、不達時は原因を確認する。

## ゲームデータ等に関する請求の受付とデータ管理

**削除申請はホームのニックネームから受け付ける。本人のセッションと認証IDはサーバーで照合する。[第6弾の消去処理](ERASURE.md) は隔離検証専用。本番での実行・自動退会は無効。** 運営管理 → 削除申請で最新の状態を再確認する。取消済みの申請を処理しない。申請番号は照会用で、本人確認の証拠にはしない。 本人確認や消去の手段を用意しないまま一般公開しない。

1. 受付担当者は受付番号、日時、希望する処理と範囲、回答方法、進捗をアクセス制限した場所で管理する。初回に身分証や秘密情報を集めない。パスワード、トークン、ログイン用コード、HAR、ストレージや認証画面のコピーを受け取らない。本人確認前は登録の有無も第三者に伝えない。
2. 本人と対象IDを結び付ける。Google連携済みなら担当者がSupabase Authで確認した検証済み連絡先に、受信メールとは別経路で受付内容を確認する。差出人欄だけを信用しない。ゲーム内申請はアカウントを操作できることの確認であり、実在の人物やメール送信者との同一性までは証明しない。削除や重要情報の開示時は、窓口の依頼とログイン中の本人を照合する追加確認が必要。メールで発行した短期・一回限りの番号をゲーム内で承認し、サーバーで申請者と照合する方法は未実装。代替の本人確認方法を整備するまで不可逆な処理は保留する。名前、戦績、UUIDの申告のみで判断しない。端末紛失時は代替資料を必要最小限にし、照合不能なら理由・再相談方法を通知。代理請求は本人との関係、代理権、代理人の本人性を確認。書類が必要なら安全な受領方法と不要部分のマスキングを案内し、不要になったら廃棄する。
3. 責任者が法令上の義務、対象範囲、権利侵害や証拠保全の要否、手続期限を確認。下記の関係と本番との差分を読み取り専用で棚卸しする。本人の開示用に第三者の識別情報、通報者、他者の会話、認証情報を除き、確認済みの相手に安全な方法で交付する。訂正は事実を確認して対象を限定。ニックネームなら本人が対戦設定から変更可能。停止・削除は必要範囲と代替措置を個別検討する。可否、理由、対応範囲、残る情報、再相談先を遅滞なく回答する。
4. 消去は試合・未精算・再送の有無を調べ、権限者なら後任と権限失効を先に確認する。[バックアップと復旧](OPERATIONS.md#バックアップと復旧)に従い、実データの持ち出しを避けた隔離環境で再現する。本人・相手・通報者の表示、件数、勝敗・順位、既読、監査、RLS、再ログイン不能と復旧を確認。設計が確定し、担当者と承認者が確認するまで本番で実行しない。
5. 今後の削除設計では、認証との紐付けと対戦履歴の参加者を分離し、相手の過去戦績を維持できるようにする。公開名・過去のスナップショット、本文、メモ、連携情報、識別子の再結合可能性も処理対象。単なる改名やハッシュ化を完全な匿名化と呼ばない。通報の証拠など保全が必要な情報はアクセスと期間を限定する。進行中のセッションと更新権限を失効させ、発行済みトークンの有効期限も考慮する。Google側の接続取消、Supabase側の認証情報の処理、ゲームDBの削除は別々に確認する。バックアップ復元時の再消去手順、対応証跡と廃棄時期も決める。

### 削除の影響

**AuthのUsers画面からの単純削除、FK解除、開発者リセットの流用は禁止。** 以下はPR #19時点の調査結果。第6弾適用後のFK・履歴・監査と復旧は [データの対応表](ERASURE.md#データの対応表) を参照。現在のDBは変更せず、適用済み定義を権限のある担当者が確認する。

| 関係 | 影響・確認事項 |
|---|---|
| auth.users → cup_vision_profiles → cup_vision_matches → cv_round_receipts | 連鎖削除。どちらの参加者を消しても双方の試合・検証記録が消え得る。残った側のレート等が自動で整合する保証はない |
| cv_chat_messages.sender / recipient、cv_chat_reports.message | NO ACTION の参照。ユーザー削除や通報された本文の削除を阻む。受信相手の履歴、通報証拠、対応メモにも影響する |
| cv_friend_finishes / cv_friend_presence、cv_rank_tickets、cv_daily_players、cv_tower、cv_guard.attempts、cv_ops.activity / admins、cv_test.developers / targets / state | 本人の参照行に連鎖削除あり。スキン、ランキング、集計、管理権限を含む |
| cv_chat_blocks、cv_chat_reports.reporter、フレンドのopponent、cv_guard.signals / budgets、cv_ops.reviews / audit、cv_test.pending / audit | FKに頼れないUUIDや参照文字列、JSONがある。監査履歴、通報・不正検知、管理者の記録、テスト記録も点検する |
| cv_ops.deletion_requests | Authの実削除で最新申請行も連鎖削除。申請番号を対象とする監査は別管理 |
| その他 | Authのidentities・セッション、端末内の記録、共有済みのURL・画像、問い合わせメール、外部サービスやバックアップのコピーは別管理 |

外部キーの照合例。権限のあるSQL Editorで構造だけを確認する。FKのない列や関数・トリガー、JSON、自由記述は別途確認する。

```sql
select conrelid::regclass as child, confrelid::regclass as parent,
       pg_get_constraintdef(oid) as definition
from pg_constraint
where contype='f' and connamespace::regnamespace::text
      in ('public','cv_guard','cv_ops','cv_test')
order by 1,2;
```

### 保存と外部処理

- supabase_operations_maintenance.sql は利用分析を日本時間の当日含む30日、監査を180日、対応メモを元の通報・検知が存在する間だけ残す。activity、ops_read、ops_write の利用制限カウンターも30日経過後に整理する。全APIのログ保存期限ではない。
- supabase_integrity_maintenance.sql は検知を最終検知から30日、再送照合用の挑戦IDを作成から7日で整理する。現在のタワーと当日のデイリーが参照中のIDは除く。フレンド接続情報は最終更新から1日を超えると切断処理で整理。supabase_cron_retention.sql の既定7日は切断処理Cronの終了済み対象ログのみ。期限は処理の正常稼働が前提。適用状況と失敗の有無を各確認SQLで点検する。
- 通常精算・不戦精算で復帰用パケットを消す処理があるが、全試合の全データに期限があるわけではない。アカウント、Google連携情報、対戦成績、チャレンジ成績、スキン、通常のチャット、通報、テスト監査などの一律の期限は見当たらない。問い合わせとバックアップを含め、必要性の定期見直し・廃棄手順を決める。
- [Supabase Privacy Notice](https://supabase.com/privacy) と[保存地域・移転の公式FAQ](https://github.com/supabase/supabase/blob/master/apps/www/data/legal/privacy-resources/data-residency-and-transfers-faq/v1.mdx)を参照。DB・Auth・バックアップの基準はプロジェクトで選択した地域。管理画面で実際の地域を確認する。サービス自身の通知と顧客データを処理する契約は適用範囲が異なる。DPA、再委託、サポートアクセス、転送先を別途確認する。
- Cloudflareの[配信](https://www.cloudflare.com/privacypolicy/)・[Turnstile](https://www.cloudflare.com/turnstile-privacy-policy/)、[Google](https://policies.google.com/privacy?hl=ja)、メール事業者の現行条件、ログ、保存設定を確認。挑戦状は通常 ?f= に内容を含むため、共有先やWeb配信のログに注意する。任意のX共有にはURLや結果が渡る。
- [PeerServer公式方針](https://github.com/peers/peerjs-server/blob/master/PRIVACY.md)のメモリ保持の既定値はホストされたサービスの契約上の保証ではない。[WebRTCのIP処理](https://www.rfc-editor.org/rfc/rfc8828)では接続候補や直接通信から相手に公開IPが伝わり得る。index.html の Google STUN 3宛先、PeerJSの接続仲介、対戦相手との通信を区別する。独自の利用分析にIP列がないことから、通信先の非取得や国内完結を推論しない。

## 光刺激の評価

[W3C WCAG 2.2 達成基準 2.3.1（A）](https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html)の[解説原稿](https://github.com/w3c/wcag/blob/main/understanding/20/three-flashes-or-below-threshold.html)と[閾値の定義](https://www.w3.org/TR/WCAG22/#dfn-general-flash-and-red-flash-thresholds)を参照。任意の連続1秒間に一般閃光と赤色閃光がそれぞれ3回以下、または同時に閃光となる合計が通常の視距離で任意の10度視野の0.006ステラジアン以内（視野の約25%）。画面全体の25%ではない。一般閃光は相対輝度差0.10以上で暗い側が0.80未満の相反する変化の対を数える。飽和した赤に関わる変化は別途評価する。

- index.html の FLASH と triggerStageFlash はステージ全域を初期不透明度1の白で覆い、24pxのぼかしとともに800msで戻す。キーフレームの位置0.22で不透明度0.97、終了時0、ease-out。短い立ち上がりがあるのではなく即時に白くなる。軽減時は #66696d。初期値は prefers-reduced-motion を参照し、保存済みの設定を優先。
- 通常のオンライン・録画再生経路では usedFlash で1ラウンドに1回、暗転か視野狭窄は共通の1回。lightBusyUntil で重複を抑制。診断の自動演出は1問に最大1回で暗転終了後150ms以上を空ける。ミニモニターにも表示され得る。tunnel.js と vision.css の完全暗転は350ms後に段階的補間なしで戻る。視野狭窄は150・400・650ms、最大時の被覆率は中央80%から周辺98.5%。軽減時は遮光の色も変わる。
- sRGBの指定色を線形化し 0.2126R + 0.7152G + 0.0722B で比較すると、背景基準色は暗色 #0c0e13 で約0.004、明色 #f2f3f7 で約0.897。白1.000、軽減色約0.140、暗転色 #03050a 約0.0015。**軽減色でも明色背景との差は約0.757**。単色例だけでも閾値を超える変化が起こり得る。背景のグラデーション、絵柄、透過、実際のディスプレイ輝度を含む計測値ではない。

隔離Chromiumで静止時のステージ外接矩形を測定。単位はCSSピクセル、括弧はビューポート面積との比。角丸、枠、スクロールによる見切れ、実際に変化する画素は未補正。

| 表示領域 | 対戦ステージ | 診断ステージ |
|---|---|---|
| 1366 × 960 | 700 × 467 (25%) | 684 × 248 (13%) |
| 820 × 1180 | 700 × 467 (34%) | 684 × 248 (18%) |
| 390 × 844 | 340 × 227 (23%) | 340 × 248 (26%) |
| 844 × 390 | 700 × 467 (99%) | 684 × 248 (52%) |

W3Cの従来の1024 × 768例では341 × 256の4分の1は21,824画素。上記は小面積だから安全と扱える規模ではない。フラッシュ単体は反復しないが、動くコップ、画像の横断、連続する暗転・明転、赤系の表示や結果演出まで含めた回数は未測定。**違反の確定も適合の判定もしていない。警告だけで解決済みにしない。**

公開前に両テーマ、軽減の有無、通常・高層・ボス、対戦、遅延、復帰、録画・旧挑戦状、診断を含めて最大表示と標準倍率で録画し、安全な解析環境でフレームごとに移動1秒窓・一般閃光・赤色閃光・同時面積を検査する。敏感な人に目視試験を依頼しない。対策候補は背景に合わせた遮蔽色とぼかし中心の軽減、前後に緩やかな遷移、全演出を通じた短時間の連続制限。遮蔽効果や見える時間が変わるため、対戦の公平性、加点、録画互換、ランキングへの影響を別途検証する。本変更ではタイミング、妨害、ルールを変更していない。

## Google Cloud 登録の手順案

Googleの公式ページ、個人情報保護委員会、e-Govは今回の検証環境からの取得がHTTP 403となった。以下のリンク先の**最新版と実際のコンソールでの要件を再確認すること**。公式リポジトリから確認できた資料と、Google・法律の確認待ち項目を区別する。

1. [OAuth 2.0 Policies](https://developers.google.com/identity/protocols/oauth2/policies)、[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy)、[ブランド確認](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)、[Google Auth Platformの案内](https://support.google.com/cloud/answer/15549049)を現行版で確認する。[Supabase公式Google認証ガイド](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)に従い、対象プロジェクトで Data Access を基本の openid、メール、プロフィールに限定する。実際に表示される同意画面と情報の取得・利用・共有・保護・保存・削除、限定利用の要件を照合する。
2. Google Cloud Console → Google Auth Platform → Branding で名称 CUP VISION、管理するサポートメール、開発者連絡先、必要なら権利を持つロゴを設定する。ページ配信後に下表のURLと実際の正規URLを照合する。未ログインで用途・Google連携の理由・プライバシーへの明瞭なリンクが見えること、ブランド名と運営者、ポリシーが同じサービスを指すことを確認する。

| 登録・確認先 | 公開予定URL |
|---|---|
| ホームページ | https://cup-vision.unkn0wn-games.workers.dev/about.html |
| プライバシーポリシー | https://cup-vision.unkn0wn-games.workers.dev/privacy.html |
| 利用規約 | https://cup-vision.unkn0wn-games.workers.dev/terms.html |
| 各ページからの窓口（サポートメール欄は実アドレス） | https://cup-vision.unkn0wn-games.workers.dev/contact.html |

3. **承認済みドメインは未確認。** [Public Suffix List](https://github.com/publicsuffix/list/blob/main/public_suffix_list.dat)に workers.dev と supabase.co は掲載されている。登録候補は unkn0wn-games.workers.dev と rpcktfgokbtqfgwiavlt.supabase.co だが、Googleの受理・検証可能性を保証しない。Cloudflareが[提供するサブドメイン](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)で特定URLを配信できても、親ドメインのDNS管理権限は得られない。プラットフォーム所有のドメインを自身のものとして申告しない。
4. プロジェクトの所有者・編集者のGoogleアカウントで[Search Consoleの所有権確認](https://support.google.com/webmasters/answer/9008080?hl=ja)を確認する。URLプレフィックスのHTML確認が可能な場合でも、DNSを必要とするドメインプロパティやOAuthの要求範囲を満たすとは限らない。必要な範囲を所有確認できない場合は申請を止め、Googleにホスト型サービス・Supabaseコールバックの扱いを確認する。必要なら自主管理ドメインとDNS確認を別途検討する。ドメイン移転はゲストのブラウザ保存領域を分断するため、元URLでの事前連携と告知が必須。無断で移転しない。
5. Clients の承認済みJavaScript生成元は `https://cup-vision.unkn0wn-games.workers.dev`、リダイレクト先は `https://rpcktfgokbtqfgwiavlt.supabase.co/auth/v1/callback`。SupabaseのSite URL・Redirect URLsはゲームのルート `https://cup-vision.unkn0wn-games.workers.dev/` を維持し、紹介ページに変更しない。秘密鍵は公開変数に入れない。
6. Audience は Testing を維持。テストユーザーで連携・取消・別端末・再ログインを確認。基本スコープではテストユーザー制限の例外も確認する。Verification Center で要求された確認・審査を完了し、公開判断後にのみ責任者が Audience の公開操作を行う。今回の変更に審査提出、公開切替は含まない。

## 日本法と運営者表示の確認事項

無料提供を前提とする。以下は法的判断を確定するものではない。実際の運営主体と処理に照らし、日本の専門家と確認する。

- [個人情報保護法](https://laws.e-gov.go.jp/law/415AC0000000057)と個人情報保護委員会の[通則編](https://www.ppc.go.jp/personalinfo/legal/guidelines_tsusoku/)を確認する。保有個人データに関する32条は、適用がある場合に事業者の氏名・名称、住所、法人代表者氏名、利用目的、請求手続、問い合わせ・苦情窓口、安全管理措置等を本人の知り得る状態に置くことを求める。本人の求めに応じて遅滞なく回答する方法を含む。上記の個別回答方式が実際に機能することを確認する。
- 17〜26条の目的特定・通知、安全管理、委託先監督、漏えい対応、27〜31条の第三者提供・記録と[外国にある第三者への提供編](https://www.ppc.go.jp/personalinfo/legal/guidelines_offshore/)を検討する。データの所在と外国事業者への提供の該当性は別々に判断し、該当時の国・制度・保護措置の情報提供、同意又は相当措置と継続確認を整理する。33〜40条を踏まえ受付方法、回答方法、代理人、費用の有無、理由説明と苦情対応を決める。チャットや第三者サービスへの送信について電気通信事業法の適用、通信の秘密、外部送信規律の対象かも確認する。
- [民法](https://laws.e-gov.go.jp/law/129AC0000000089)の未成年者の行為、定型約款の組入れ・変更（5条、548条の2〜4等）、[消費者契約法](https://laws.e-gov.go.jp/law/412AC0000000061)の免責・不当条項（8条、10条等）を踏まえ、保護者の同意方法と規約変更の周知を確認する。無料でも包括的免責や運営者の無制限な裁量を前提にしない。

## 隔離環境での確認方法

既存のテスト用PGlite、Playwright、Chromiumが使える環境で、公開用の窓口変数を設定せずに実行する。連絡先を設定した場合の生成結果は tests/build.cjs が別の作業ディレクトリで検証する。

```sh
node build.cjs
node --test --test-concurrency=2 tests/*.cjs
node tests/browser/public.cjs
node tests/browser/online.cjs 820 1400
node tests/browser/online.cjs 390 0
CV_TEST_TOOLS=1 CV_TURNSTILE_SITE_KEY=1x00000000000000000000AA node build.cjs
node tests/browser/account.cjs
node tests/browser/operations.cjs
node build.cjs
```

上記のテスト用サイトキーを本番で使わない。公開ページテストは CV_SCREENSHOTS でローカル保存先を指定可能。画面サイズの再現や認証のモックは実機、実際のOAuth・Turnstile、Workers配信、メール到達の確認を代替しない。
