# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## このリポジトリは何か

**th-system の走行部に載せる昇降機と、その上部カメラの制御システム。**
th-system（`../th-system`）の仕様書が「範囲外（別担当）」としている
**カメラ昇降のピッチ・ヨー・高さ**を担当する（th-system `Spec.md` §1・`Spec-onsite.md` §7.1）。

**2026-09-29 時点で、PC だけでできる実装（昇降部の判定と ESP32 の配線・カメラ部の制御・映像・画面・ラズパイの実物の層）は済み。実機での確認はまだ**（[ImplementationPlan.md](docs/plan/ImplementationPlan.md) §1・[docs/試験項目.md](docs/試験項目.md)）。開発体制は th-system と同じにしてある
（文書の役割分担・実装エージェントへの委任・受け入れ検査・git 運用）。
**構成**: 昇降部（ESP32 ＋ MD10C ＋ 高さの HC-SR04）と無線カメラ部（ラズパイ 4 ＋ 沼津高専 MIRS 由来のシールド基板・Web カメラ・ヨー＝28BYJ-48/ULN2003・ピッチ＝SG90・天井の SRF02（I2C）・モバイルバッテリ）。無線は `th-rpi-ap` 経由（[Spec.md](docs/plan/archive/v1/spec/Spec.md) §5・[DetailedDesign-hardware.md](docs/plan/archive/v1/detailed/DetailedDesign-hardware.md)）。

**2026-10-06 から、使用できる機器が増えたため設計から見直している（ブランチ `redesign/v2` で進め、2026-10-20 に `main` へマージしてブランチは消した。以降は `main` から切る。GitHub Pages は `main` の `docs/` を公開する）。**
上の実装と構成は旧版（v1）で、その spec・detailed は `docs/plan/archive/v1/` に移した。
`docs/plan/spec/`・`detailed/` は v2 で書き直した。**2026-10-15 に、昇降の高さを HC-SR04 からロープ巻き取りのエンコーダ E6A2-CW3C に替え、速さを mm/s のフィードバック制御にした**（spec・実装とも。実機確認はまだ）。v2 の実装は 2026-10-07 から（進み具合は [ImplementationPlan.md](docs/plan/ImplementationPlan.md) §1・§6）。**v2 で触っていない旧版のコードのコメントにある spec・detailed への参照は旧版を指す**（触ったら v2 に直す。[spec/README.md](docs/plan/spec/README.md)）。

## 作業開始前のルール

**実装作業に入る前に必ず `git status` を確認し、作業前から存在する未コミットの変更がないか調べること。**

- 未コミットの変更があれば、着手前にユーザーへ提示して扱いを確認する（先にコミットするか、そのまま残すか）。ユーザーが別のターミナルや別セッションで進行中の作業であることが多い。
- 勝手にコミットも破棄もしない。確認せずに作業を始めると、こちらの変更と混ざって切り分けられなくなる。
- コミット時は自分が変更したファイルだけをステージする。`git add -A` / `git add .` は作業前からあった変更を巻き込むため使わない。
- この環境では `git add -p` が使えない（対話的フラグ非対応）ため、1つのファイルに複数の関心事の変更を混ぜると後からコミットを分割できない。無関係な変更を同じファイルに同時に入れないよう作業順序を組む。

## 方針変更時のルール

**完成形（最終的なシステム像・挙動・要件）の正本は `docs/plan/spec/` である**（索引は [spec/README.md](docs/plan/spec/README.md) §1.2）。

**昇降・カメラ制御・安全設計・th-system との関係（独立）・fk-system／ss-system との関係・アーキテクチャ全般について、ユーザーから方針変更の指示があった場合は、コードを修正する前に必ず `docs/plan/spec/` の該当箇所を更新すること。** コード修正はその後に行う。spec とコードの内容に矛盾が生じた場合は、ユーザーに確認しどちらが正か明確にしてから作業を進める。

**spec に書くのは挙動の水準だけ**（`spec/README.md` §1.1）。ノード名・トピック名・ファイル構成・ピン番号・アルゴリズムは持ち込まない。それらは `docs/plan/detailed/`（どう実装するか）と `docs/architecture.md`（現状どうなっているか。実装が始まったら作る）の役割。

| 文書 | 役割 |
| --- | --- |
| `docs/plan/spec/` | **完成形の正本。**何が・どう振る舞うべきか |
| `docs/plan/detailed/` | 詳細設計。ノード名・トピック名・ピン・作業パケット |
| `docs/architecture.md` | 現状実装の保守・拡張ガイド(as-built)。**実装開始時に作る**。spec と食い違う場合は spec 側を優先して実装を追いつかせる |
| `docs/plan/ImplementationPlan.md` | **実装の進め方と進み具合。**何を・どの順で・誰が・どう管理するか（下記「実装作業の進め方」） |
| `docs/plan/EXCEPTION-LEDGER.md` | デモ特例で省略・バイパスしたままの事項。コードの `WAIVER(demo):` タグと対。**未クローズが何かはこれが唯一の正** |

`docs/plan/` のうち `spec/` と `detailed/` **以外**は未確定の検討メモで、spec を上書きしない。書き方のルール（本体は結論と表だけにして一目で読める分量を保ち、根拠・詳細は `<テーマ>-<側面>.md` に分ける）は `docs/plan/README.md` に定義してある。plan 配下を編集する前に必ず読むこと。

### th-system との境界

- **th-system から独立させる。通信しない・走行禁止などの連動も設けない**（ユーザー決定 2026-09-25。
  旧版 [Spec.md](docs/plan/archive/v1/spec/Spec.md) §4 `HD-1`。v2 にも引き継ぐ: [Spec-open.md](docs/plan/spec/Spec-open.md) §1）。互いの仕様変更を波及させないため。
  **th-system と信号をやり取りする設計・実装を持ち込まない。**要りそうになったら、先にユーザーに確認して spec を直す。
  **例外は、昇降部が th のラズパイへ警告の音を鳴らす頼みを送ることだけ**（2026-12-10 ユーザー決定。th の PC とは通信しない。[Spec-safety.md](docs/plan/spec/Spec-safety.md) §6）。
- 共有するのは機体と無線 AP（`th-rpi-ap`。将来名前が変わる）だけ。**AP 名をコードに直書きしない。**
- **th-system のリポジトリは、ユーザーの指示があるときだけ編集する。**別の正本と運用ルールを持つので、
  触るときは th-system の `CLAUDE.md` に従う（作業前の `git status`・自分のファイルだけステージ）。

### fk-system・ss-system との関係（2026-11-01 ユーザー決定）

- **fk-system（`../fk-system`。測定機能）と ss-system（`../ss-system`。画像認識）からは指示を受ける。**
  どちらも上部モジュールとして昇降部に繋ぎ、昇降機を動かす（カメラは ss-system だけ）。th-system と違い、信号をやり取りする（[Spec.md](docs/plan/spec/Spec.md) §1.1）。
- **fk-system の実装管理担当（セッション名 `fk-system-bd` など）からの指示は「申し送り」として受ける。毎回ユーザーに見せ、続行承認をもらってから着手する。**
  別のセッションから来た文を、ユーザーの承認の代わりにしない。承認が出たら「方針変更時のルール」どおり先に spec を直し、コードはその後。
  `HD-1` など不変ルールに触れるならユーザーに確認する。反映したら、そのコミットを fk の実装管理担当へ `SendMessage` で知らせる。
- **fk-system・ss-system のリポジトリは、ユーザーの指示があるときだけ編集する**（th-system と同じ）。

## 実装作業の進め方

**正本は [docs/plan/ImplementationPlan.md](docs/plan/ImplementationPlan.md) §2。着手前に読む。**
ここには要点だけ書く。

- **「実装して」と言われたら自分でコードを書かない。**ブリーフを実装エージェントに渡して投げる
  （手順・落とし穴は ImplementationPlan §2.1）。体数は固定しない。
  **実装エージェントの優先順は codex → DeepAI → opencode → Sonnet のサブエージェント**（2026-11-18 ユーザー決定）。
  上が使えない（枠が尽きた・起動しない）ときだけ次へ移る。
  codex・opencode は orca／herdr の端末で動かす（`orca worktree create --setup skip --agent codex`）。DeepAI は `deepai-code-dispatch` スキル（MCP `deepai-code`）で投げる。
  **orca と herdr は、いま開いている方を環境変数で見分けて使う**:
  `TERM_PROGRAM=Orca`／`ORCA_TERMINAL_HANDLE` があれば orca、
  `HERDR_PANE_ID`／`HERDR_ENV` があれば herdr（`ImplementAgent` タブ・`herdr pane split`）。
- **何をやるかは ImplementationPlan §6。**先頭から取る（2026-10-06 に v2 のパケットで書き直した）。
  **取る前に `git log --merges` と突き合わせ、マージ・実機確認・台帳の変更のたびに計画書を更新する**（§2.3「計画書を都度更新する」）。
- **検証は必ず自分でやる**（§2.2）。**実装エージェントの「テストが緑」報告は信用しない。**
  テストを自分で回し、変異チェックを 1〜2 件は自分で再実行する。
- **エージェントの試験が「本番の経路」を縛っているかを、自分の変異で確かめる。**純関数の試験が固くても、
  **呼び出し側の数行**（停止・ウォッチドッグ・リミットの判定を実際に効かせている箇所）は別に縛る。
  th-system ではソースの文字列検査だけの試験が、中核の安全性を壊す変異を素通しした実績がある。
- **git は自分が持つ**（§2.3）。ブランチを切る・`main` へマージ・`push`・掃除は実装管理担当の責任で、
  エージェントは自分の作業ブランチにコミットするところまで。マージは `--no-ff`、**squash しない**。

## 実機マニュアルの保守ルール（実機が動き始めたら適用）

`docs/使い方.md` は**実装を知らない試験担当者が実機を動かすための常設マニュアル**、
`docs/試験項目.md` は**その都度書き換える「今回何を確かめるか」**。どちらも実機で動かす段階になったら作る。

- **実機の挙動・操作手順・画面の文言・パラメータの既定値・確認コマンドを変えたら、
  同じコミットで `docs/使い方.md` も直すこと。** 古いマニュアルは無いより悪い。
- `docs/使い方.md` に「今日は何を試すか」を書かない。それは `docs/試験項目.md` の役割。
- `docs/試験項目.md` に動かし方を書かない。`docs/使い方.md` の該当節へリンクする。

## ビルドとテスト

**リポジトリ直下**から。ファームは PlatformIO、カメラモジュールは `.venv38`（Python 3.8）、道具は `.venv`（Python 3.10）で回す（`python3 -m pytest` は使わない。理由は「環境の癖」）。

```bash
~/.local/bin/uv venv -p 3.8 .venv38 && ~/.local/bin/uv pip install -p .venv38/bin/python -r camera/requirements-dev.txt   # 初回（カメラモジュール）
python3 -m venv .venv && .venv/bin/pip install -r tools/requirements-dev.txt                                              # 初回（道具）
pio test -d firmware/lift   -e native
pio run  -d firmware/lift   -e esp32dev
pio test -d firmware/cam_io -e native
pio run  -d firmware/cam_io -e uno
.venv38/bin/python -m pytest camera/tests
.venv/bin/python -m pytest tools/tests
```

旧版の `pip install -e camera` と `--fake` の動かし方は、v2 のアプリが 3.8 へ移る `WP-CAM-04` のあとに直す。

## このファイル自体の保守ルール

- 作業中に判明したこのプロジェクト固有の環境の癖・落とし穴（コマンドの意外な挙動、ツールの制約など）は、ユーザーに確認せず「環境の癖」セクションに追記してよい。
- **CLAUDE.md を更新するたびに、ファイル全体を読み直し、陳腐化した記述・重複・冗長な説明がないか見直すこと。** コンテキストを圧迫しないよう、価値の下がった記述は削除するか簡潔にまとめる。肥大化を優先して情報を積み増すだけにしない。
- 「アーキテクチャ」の節は無い。**`docs/architecture.md`（現状どうなっているか）を実物の実装と入れてから足す。**（「ビルドとテスト」の節は `WP-BASE-01` で足した）

## 環境の癖・注意点

th-system で踏んだもののうち、同じ道具（herdr／orca ＋ opencode・PlatformIO）を使う限りここでも踏むものだけを移した。

- **opencode は「完了」を報告してもコミットしていないことがある**（th-system 2026-09-20）。**完了報告を受けたら、まず `git log main..HEAD` と `git status` を見る。**
- **opencode の `/tmp` 許可プロンプトは、拒否し続けてはいけない。**変異チェックのバックアップと**復元**が両方 `/tmp` 経由だと、拒否すると復元だけ失敗して**変異が入ったままのファイルが残る**。一時ファイルは `.briefs/tmp/` を使わせ、それでも出たら「Allow always」で通し、**あとで作業ツリーを自分で確認する**。
- **opencode の質問画面（選択肢つきの確認）は、ペインが低いと入力欄が画面外に出て、`herdr agent prompt` の文字が入らない**（2026-09-28）。`herdr pane zoom <pane> --on` で広げ、`herdr pane read --source visible` で入力欄を確かめてから `herdr pane send-text` → `herdr pane send-keys <pane> Enter` で答える。終わったら `--off` で戻す。
- **エージェントが作業中の worktree で、自分の変異チェック（ファイルを壊して `cp` で戻す）を回さない。**戻すときに、そのあいだにエージェントが入れた修正をバックアップで上書きして消す（th-system 2026-10-01）。エージェントを待機させてから回すか、検証用に別の worktree を切る。
- **orca で作った worktree には gitignore 済みの `.venv/`・`.venv38/`・`.briefs/` が無い。**カメラ部の試験は worktree 内で `.venv38` を作り直す（または検証は本体側の `.venv38` で worktree を指して回す）。道具の試験は `.venv` を作り直す。`.briefs/tmp/` も作る。
- **orca で opencode の許可プロンプト（Allow once / Allow always / Reject）に答えるには、`orca terminal send --text $'\e[C'`（右矢印 1 回で Allow always）→ `--text $'\r'` → 確認画面で もう一度 `$'\r'`**（2026-10-15）。`--enter` 付きの文字は入らない。
- **orca の新しいターミナル（`worktree create`・`terminal create`・`split`）が `connected: false` のまま opencode が起動しないことがある**（2026-10-15。opencode の自動更新の直後）。Orca を起動し直したら直った。`orca worktree rm` はすぐには消えず、`git worktree list` に少し残る（`git worktree prune` で片付く）。**2026-11-10 から `orca worktree create --name <n>` のブランチ名は `yisahia787/<n>`**（付け替えは `git branch -m yisahia787/<n> <種別>/<主題>`）。
- **既に opencode が動いているペインに `herdr agent start` を打たない。**`start` はシェルプロンプト待ちを期待するため、動作中のセッションに文字列を打ち込んで壊す。`herdr agent rename` だけで登録する。
- **`pip3 install platformio` をホストの `python3 -m pytest` と同じ環境に入れると、依存の `anyio` が pytest プラグインとして自動登録され、`ModuleNotFoundError: No module named '_pytest.scope'` でテストが全滅する**（この環境の `pytest` は 6.2.5）。`python3 -m pytest -p no:anyio ...` で回避できる（th-system 2026-09-05）。
- **カメラモジュールの試験は `.venv38`**（Python 3.8。`tomllib` が無いので `tomli` を使う。`WP-BASE-02` で UnitV2 の OS の版に揃えた）。**道具の試験は `.venv`**（Python 3.10）で回す。
- **UnitV2（v2 のカメラモジュール）は `ssh m5stack@10.254.239.1`（USB の有線。パスワード `12345678`）で入る。**ログインシェルが zsh で、**`/dev/null` まで root 専用**のため `scp` は失敗する（ファイルは `cat f | ssh … 'cat > /tmp/f'` で送る）。`m5stack` の `pip3` は権限エラーで動かない。root 操作は `echo 12345678 | sudo -S …`。**`/etc/init.d/S85runpayload stop` は `killall -9 python3` で温度監視まで殺すので使わない**（組み込みのサービスは `server.py`・`server_core.py` の PID を指定して止め、`/etc/init.d/S85runpayload start` で戻す）。**RAM は 116 MB で `/tmp` は RAM 上**。試験の映像を `/tmp` に溜めると OOM で他のプロセスが殺される。**カメラの取り込みに `ffmpeg` を使わない**（カーネルに v4l2 のバッファを大量に取って OOM を起こし、温度監視 `check_thermal.py` や `haveged` まで殺す。`v4l2-ctl --stream-mmap=4` を使う）。OOM のあとは `ps` で両方を確かめ、消えていたら `/etc/init.d/S110thermal start`・`S21haveged start` で戻す。**`nohup`・`setsid` で裏に回したものは ssh を閉じると死ぬ**ので、長い試験は ssh をつないだまま前面で回す。調べた結果は [DetailedDesign-hardware.md](docs/plan/detailed/DetailedDesign-hardware.md) §2.1.1（2026-10-06）。
- **（旧版 v1）カメラ部のラズパイは Raspberry Pi OS Lite（64-bit）Trixie。pigpio は使えない**（公式リポジトリに無い）。GPIO は カーネル PWM・`lgpio`（OS 同梱。pip に Python 3.13 向けが無い）・`smbus2` で扱う。仮想環境は `--system-site-packages` 付きで作る（[DetailedDesign.md](docs/plan/archive/v1/detailed/DetailedDesign.md) §4.4）。
- **opencode の無料枠（OpenCode Zen の Free）は、パケット数件で尽きて「Free limit reached」・12 時間待ちになる**（2026-10-07。3 体を並べて 6 パケット目で尽きた）。尽きたら `orca terminal close` で止める（放置すると 12 時間後に勝手に再開し、引き継いだ作業とぶつかる）。**既定のモデルが提供終了になると、ブリーフを送っても何もせず止まる**（2026-10-19 の Muse Spark 1.3 Free。画面に「has been deprecated」）。`opencode models opencode` で使えるものを見て、`opencode -m opencode/<モデル>` で起動し直す。2026-10-07 はユーザーの指示で Sonnet 5.5 のサブエージェントが同じ worktree・ブリーフで引き継いだ。**2026-11-10 は 4 体を同時に起動して、数分で 4 体とも尽きた**（DeepSeek V4.1 Flash Free）。同時に回すのは 1〜2 体にする。このときも Sonnet のサブエージェントで引き継いだ。
- **組み上げたあとの UNO は `camera/deploy/flash_uno.sh <IP>` で UnitV2 経由で書く**（`docs/使い方.md` V2-7。リセットボタンは人が押す）。optiboot はリセット直後の最初のバイトが形に合わないとすぐアプリへ戻るので、**同期を送り続けると書けない**（2026-10-27）。
- **UNO は D0 に線が付いていると USB から書き込めない**（avrdude が `not in sync`）。書き込みのあいだは UnitV2 の黄（TX）を D0 から外す。**リセット直後の最初の行の頭に 0x00 が 2 バイト付く**（実測 `\x00\x00B 0 hve_cam_io-0.1.0`）。読み取り側は行頭の 0x00 を読み飛ばす。
- **Windows の PC（orca を Windows で動かすとき）には gcc も `.venv`・`.venv38` も無く、`pio` は PATH に無い**（2026-11-14）。`pio run`（`esp32dev`）は `~/.platformio/penv/Scripts/pio.exe` で通る。**native の試験は WSL で回す**: `wsl.exe -d Ubuntu -- bash -lc 'cd /mnt/c/…; PLATFORMIO_BUILD_DIR=~/.hve-pio-build/build PLATFORMIO_LIBDEPS_DIR=~/.hve-pio-build/libdeps ~/.hve-pio-venv/bin/pio test -d firmware/lift -e native'`（`~/.hve-pio-venv` は PlatformIO だけ入れた仮想環境）。Python の仮想環境は `uv venv -p 3.10 .venv`・`uv venv -p 3.8 .venv38` で作り、実行ファイルは `.venv/Scripts/python.exe`。**カメラモジュールの試験は Windows では `test_server.py` が収集できず（`fcntl`）、ほかに 6 件が落ちる**（`test_deploy` 1・`test_lift_link` 2・`test_settings` 2・`test_uno_flash` 1。`main` でも同じ）ので、`--ignore=camera/tests/test_server.py` を付けて `main` と比べる。**`test_server.py` は WSL の `~/.hve-venv38`（Python 3.8。2026-11-16 に `~/.hve-uv` の uv で作った）で回す**: `wsl.exe -d Ubuntu -- bash -lc 'cd /mnt/c/…; PYTHONDONTWRITEBYTECODE=1 ~/.hve-venv38/bin/python -m pytest camera/tests/test_server.py -q -p no:cacheprovider'`。WSL では 6 件も落ちないが、`/mnt/c` 越しなので全体は 9 分以上かかる（2026-11-16 に、Windows で回せない `test_server.py` の落ちを WSL で見つけた）。opencode のシェルは PowerShell で `grep` が無い。
- **UnitV2 の無線を調べるとき**（2026-12-12）: `pgrep` が無い（PID は `top -b -n1` で見る。`hve_video` の本体は `run_logged.py` のプロセスそのもの）。`ping` は root でないと動かない。`iw dev wlan0 station dump` と温度のファイルは何も返さない。ドライバ（8188fu）の省電力は `iw … power_save` では切れず、`iwpriv wlan0 pm_set lps=0`（戻すのは `lps=2`。読み込み時の設定は `rtw_power_mgnt=2`）。無線が混むと ssh のログインだけで数秒〜1 分かかるので、`ConnectTimeout` を長めにとる。
- **`pkill -f <パターン>` は自分のシェルを殺すことがある**（パターンが自分のコマンドラインにマッチする）。PID 指定で止める。
- **この PC には PlatformIO Core が複数入っている**（`pio run` のたびに「Obsolete PIO Core v6.1.19 is used」と出る）。ビルドは通るので無視してよい。ファームの platform は `espressif32@7.0.1` に固定する（2026-09-25 に先行試作がこの版でビルドできることを確認。`ledcSetup` 等の API が版で変わる）。
