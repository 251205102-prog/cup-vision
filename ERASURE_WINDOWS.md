# Windows で PR #20 を隔離検証する

[第7弾の管理者MFA手順](ADMIN_MFA.md) と併用する。初回のインストールと展開は下記1〜3に従う。ps1に制限がある場合は4のスクリプトを飛ばし、npm.cmd と node の2コマンドを使う。ポリシー変更は不要。

## まず使う方法　PowerShell と Docker Desktop

**本番、バックアップ v5、既存の PR #19 フォルダと DB、55421 番の API は使用しない。** この試験は毎回、架空アカウントだけで開始する。Google への接続や実際のプロジェクト設定は不要。既存の Supabase を停止・初期化する必要もない。

1. [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/) を起動する。必要なら WSL 2 を有効にし再起動する。Linux containers を使う。[Node.js](https://nodejs.org/en/download) の Windows 版を入れる。既存の Node 26.15.0 と npm.cmd がある場合はそのままでよい。Windows 付属の curl.exe も使う。Git、psql、Supabase CLI は不要。
2. [PR #20](https://github.com/251205102-prog/cup-vision/pull/20) の Commits で最新コミットと変更を確認する。そのコミットの Browse files → Code → Download ZIP で取得する。エクスプローラーで **新しい** `%LOCALAPPDATA%\CV20-lab` に展開し、直下の `cup-vision-…` フォルダに `tools` があることを確認する。クラウド同期先や既存データのある場所を避ける。
3. 一般権限の新しい PowerShell を使い、DB、管理鍵、プロキシ、DOCKER_HOST の設定を引き継がない。ローカルエンジンの管理者は実行中の一時認証情報を参照できるため、信頼する専用 PC だけで実行する。

```powershell
$root = Join-Path $env:LOCALAPPDATA 'CV20-lab'
$src = @(Get-ChildItem -LiteralPath $root -Directory -Filter 'cup-vision-*')
if ($src.Count -ne 1) { throw 'Check the extracted folder' }
Set-Location -LiteralPath $src[0].FullName
node --version
npm.cmd --version
curl.exe --version
docker context inspect --format '{{.Endpoints.docker.Host}}'
docker info --format '{{.OSType}}'
Get-Content -LiteralPath .\tools\Test-Erasure.ps1
```

4. Node 22 以上、Docker がローカルの `npipe://…` と `linux` を表示することを確認する。スクリプトの内容と配布元を確認後、ダウンロード制限がある場合のみ `Unblock-File -LiteralPath .\tools\Test-Erasure.ps1` を実行する。実行ポリシーは緩和しない。

```powershell
.\tools\Test-Erasure.ps1
```

**ps1制限のあるPCでの推奨手順**。同じ事前確認後、tools フォルダが見える展開先のルートで次を実行する。

```powershell
npm.cmd ci --prefix tools --ignore-scripts --no-fund --no-audit
if ($LASTEXITCODE -ne 0) { throw 'npm failed' }
node .\tools\lab.cjs
if ($LASTEXITCODE -ne 0) { throw 'Lab failed' }
```

初回は Docker Hub、GHCR、npm、GitHub と Alpine のパッケージ配布元への通信が必要。Docker イメージはダイジェスト、wal2json のソースは SHA-256 で固定している。Windows では一時 DB コンテナ内で gcc と musl-dev を導入し、論理デコード用プラグインをビルドする。ホスト側のファイルはマウントしない。ランダム名のネットワークとループバックの空きポートを使う。発行する鍵と DB は使い捨てで、管理用の永続台帳や本物の設定は読まない。ローカル模擬用の検証フラグを実環境にコピーしない。

### 第7弾の追加確認

実際のローカルAuthでコードが更新されるのを待つため、数十秒間出力がないことが複数回ある。マシンの時刻同期を確認し、初回のイメージ取得とは別に数分以上確保する。認証アプリ・コードの手入力は不要。コード、JWT、QRをログに出さない。以下も全て確認する。

- `PASS real TOTP enrollment` と `PASS refreshed AAL2`
- `PASS no DELETE` と `PASS Admin API erasure`
- `PASS expired worker proof stopped` と `PASS isolated solo approval`
- `PASS owner suspension, lost factor removal, re-enrollment, recovery and revocation`

コード拒否で停止したら Windows の設定 → 時刻と言語 → 日付と時刻 → 今すぐ同期。Docker Desktopの時刻と空き容量も確認し、新しい一括試験でやり直す。既存の別プロジェクトを止めたり、認証チェックを緩めない。試験の途中で終了したら管理用の永続台帳は作られない。Windows一括検証には別途Playwrightが必要なブラウザ試験とLinuxのファイル権限試験は含まれない。

### 判定とエラー時の対応

- 期待値は `Ready PostgreSQL / Auth / PostgREST / Realtime`、別 DB の拒否、申請と取消、凍結、作業権の競合、Auth 消去後の再開、`PASS no DELETE`、再接続・精算、`PASS Admin API erasure` と終了コード 0。スクリプト実行時は最後に `PASS isolated PR20 lab`。途中までの PASS で成功扱いにしない。
- `Missing` や npipe エラーならインストールと Docker Desktop のローカルコンテキストを確認する。別ホストや会社の共有エンジンを使わない。npm、ダウンロード、コンパイルの失敗なら空き容量、通信、証明書、Docker の Linux モードを確認する。検証値の変更や TLS の無効化は禁止。
- `FAIL`、タイムアウト、期待外の DELETE があれば検証未完了。最後の段階と行番号だけを記録し、鍵・コンテナ環境変数を共有しない。新しい環境で再実行する。中断時は次で試験用リソースだけを点検する。

```powershell
docker ps -a --filter 'name=cv20-' --format '{{.Names}}'
docker network ls --filter 'name=cv20-'
```

通常は自動片付けされる。残った場合は他の試験が実行中でないことと今回の接頭辞を確認し、各コンテナ名を指定して `docker stop <今回の名前>`、最後に `docker network rm <今回のネットワーク名>`。全体の prune、既存 DB の削除は禁止。

## 永続台帳を使う別試験　専用 WSL 2 端末のみ

ここからは二人運営または承認済みの一人運営の隔離先での手順。**Windows ネイティブでは永続台帳を操作しない。** PowerShell の試験には不要。WSL にもアクセスできる Windows 管理者を信頼できなければ専用 Linux 端末を使う。

1. 必要なら管理者 PowerShell で `wsl --install -d Ubuntu` を実行し再起動。一般ユーザーを作成し `wsl --list --verbose` で VERSION 2 を確認する。Ubuntu 内に公式 Linux 用 Node.js 22 以上と npm を導入する。例として [Node.js 公式バイナリ](https://nodejs.org/dist/) の該当 CPU 版を選び、署名済み SHASUMS256 と照合後に展開し bin に PATH を通す。Windows 側の node.exe を使わない。検証したソース一式を Linux 側のホーム直下へコピーする。専用の暗号化領域と暗号化した別媒体の保管体制がない場合はここで停止。
2. 以下は Ubuntu のリポジトリ直下で実行する。所有者本人だけがアクセスできる Linux 領域を使う。/mnt/c、ネットワークドライブ、シンボリックリンク、共有ファイルは使わない。鍵と台帳をリポジトリに置かない。

```bash
node -p 'process.platform'
npm ci --prefix tools --ignore-scripts --no-audit --no-fund
node --test tests/erasure-tools.cjs
umask 077
mkdir -m 700 "$HOME/cv-config" "$HOME/cv-ledger" "$HOME/cv-checkpoint"
export CV_CONFIG_FILE="$HOME/cv-config/operator.json"
export CV_ISOLATED_REF='<照合済みの隔離先20文字>'
```

3. Linux の専用ディレクトリに、保護されたエディターで新規 JSON を作成する。バックアップファイル、履歴や画面共有に注意する。設定は 0600、親ディレクトリは 0700。秘密値を引数・環境変数・GitHub・Workers に入れない。以下は項目名のみ。

| JSON キー | 指定する内容 |
|---|---|
| project | 別経路でも照合した隔離プロジェクト参照値。固定拒否された本番は使用不可 |
| file / anchor | 別々の保護ディレクトリにある未作成の台帳と最新照合値の絶対パス。独立した世代保管が必須 |
| key | 暗号学的に安全な乱数32バイトの小文字16進64文字。鍵の控えは別管理 |
| password / ca | 専用隔離 DB 所有者のパスワードと公式 CA の PEM 文字列。改行は JSON でエスケープ |
| adminKey | 同じ隔離先のサーバー専用 service_role JWT |
| probe / marker | 専用の架空 Auth ユーザー UUID と個別のランダム UUID。隔離先の Auth Admin で事前に app_metadata.cv_erasure_probe に後者を設定し、DB 側と照合する。通常の user_metadata は使わない。複製先では必ず作り直す |

4. [適用条件](ERASURE.md)を満たす架空環境だけで進む。初回に限り `node tools/erasure.cjs init` で `Ledger initialized` を確認する。既存台帳の再初期化は禁止。`node tools/erasure.cjs preflight` が `DB and Auth probe matched` を返すこと。DB は db.参照値.supabase.co の 5432 へ TLS 直結、Auth は同じ参照値の HTTPS へ接続する。IPv6、CA、プローブ、権限、接続エラーなら停止し、DSN 差替え等で回避しない。本人確認、方式に応じた承認と追加認証、外部照合値保管を完了後、単一端末から直列で `node tools/erasure.cjs run <申請番号>`。正常時は `verified`。失敗時は再初期化せず [中断時の手順](ERASURE.md) に従う。
5. 復元照合はネットワークを隔離した別環境で行う。同じ project、file、anchor、key と **そのローカル復元 DB のみの** password、整数の restorePort を指定した別の 0600 設定へ CV_CONFIG_FILE を切り替える。adminKey を含めない。WSL 内の 127.0.0.1 の PostgreSQL に限る。`node tools/erasure.cjs check-restore` の出力と終了コードは [復旧手順](ERASURE.md) に従う。
