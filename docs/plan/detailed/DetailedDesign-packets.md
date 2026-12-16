# 作業パケット（v2）

[DetailedDesign.md](DetailedDesign.md) §5 の詳細。**1 パケット ＝ 1 ブリーフ ＝ 1 ブランチ**
（[ImplementationPlan.md](../ImplementationPlan.md) §2）。旧版は [archive/v1/detailed/DetailedDesign-packets.md](../archive/v1/detailed/DetailedDesign-packets.md)。
**ID は旧版の続きから振った。旧版の ID を別の意味で使わない**（`WP-MEAS-01`〜`05` だけは意味が同じなので引き継ぐ）。

> **済んだパケットの中身は、渡した時点の指示の記録。**あとの決定で変わった値・文言（上端 1800 → 1145 → 845 mm、昇降の速さの上限、「機体の前を 0° にする」ボタン、「腕が出ています」の表示など）は書き換えていない。
> **いまの値・挙動は [spec](../spec/README.md)・[-names.md](DetailedDesign-names.md)・各設計書、進み具合は [ImplementationPlan.md](../ImplementationPlan.md) §4・§6 が正。**

---

## 0. 全パケット共通の約束

旧版 §0 の約束（読む節だけ読む・名前は -names.md にあるものだけ・受け入れはコマンド・変異で赤・th-system に触らない・一時ファイルは `.briefs/tmp/`・仮値は -names.md のまま）に加えて:

- **触ったファイルのコメントにある設計書への参照を v2 に直す**（`docs/plan/detailed/…` は v2 を指すようになった。旧版を指したいときは `docs/plan/archive/v1/…`）
- **カメラモジュールのアプリ（`camera/`）は Python 3.8 で動く書き方にする**（`DD-7`）。試験は `.venv38` で回す
- **`WAIVER(demo): W-x` のタグは台帳と 1 対 1**（[EXCEPTION-LEDGER.md](../EXCEPTION-LEDGER.md)。どれが開いているかは台帳を見る）。勝手に増やさない・消さない

共通のコマンド（リポジトリ直下から。Windows の PC での回し方は [CLAUDE.md](../../../CLAUDE.md)「環境の癖」）:

```bash
pio test -d firmware/lift   -e native      # 昇降部のホスト試験
pio run  -d firmware/lift   -e esp32dev    # 昇降部のビルド
pio test -d firmware/cam_io -e native      # Arduino のホスト試験
pio run  -d firmware/cam_io -e uno         # Arduino のビルド
.venv38/bin/python -m pytest camera/tests  # カメラモジュール（Python 3.8）
.venv/bin/python -m pytest tools/tests     # 道具
node --test firmware/lift/web/tests/web.test.js   # 昇降部の画面の純関数
node --test camera/web/tests/web.test.js          # カメラモジュールの画面の純関数
```

## 1. 一覧

| ID | 段階 | 内容 | 先に要るもの | 実機 |
| --- | --- | --- | --- | --- |
| `WP-MEAS-06` | 0 | **UnitV2 の実機調査**（[-hardware.md](DetailedDesign-hardware.md) §2.1.1 を全部埋める）。**2026-10-06・07 に実施**（UART の電圧・UNO との双方向も済み。2 の再起動後の STA は繋がらないことがあり、対策 `P-13` を `WP-CAM-05` で確かめる） | — | 要（UnitV2・UNO） |
| `WP-BASE-02` | 0 | `.venv38`・`firmware/cam_io` の骨格・`CLAUDE.md` のビルドと試験の節 | — | 不要 |
| `WP-LIFT-03` | 1 | `lift_core` v2（`ceiling_check`・`LiftArbiter`・`lift_settings`・判定の変更・`W-1`・`cmd_codec`） | BASE-02 | 不要 |
| `WP-LIFTUI-01` | 1 | 昇降部の画面・`tools/fake_lift_server.py`・`tools/lift_probe.py` の v2 化 | LIFT-03（取り決めの確定） | 不要 |
| `WP-LIFT-04` | 1 | ESP32 の実物 v2（WS の 2 つの口・HTTP の設定 API・NVS・画面の埋め込み） | LIFT-03・LIFTUI-01 | 要（昇降部） |
| `WP-IO-01` | 2 | `io_core`（行・ウォッチドッグ・丸め・刻み）とホスト試験 | BASE-02 | 不要 |
| `WP-IO-02` | 2 | UNO の実物（Timer2・Timer1 の PWM・`Wire`・ウォッチドッグ） | IO-01 | 要（UNO・モータ・SRF02） |
| `WP-CAM-04` | 3 | カメラモジュールのアプリを Python 3.8 へ移し、v2 の取り決めにする（`uno_link`・`uno_hw`・`lift_link`・設定の中継・偽物のモード） | BASE-02・LIFT-03・**MEAS-06 の 1・2・5** | 不要 |
| `WP-VIDEO-02` | 3 | 映像を UnitV2 の取り込みに合わせる | MEAS-06 | 要（UnitV2） |
| `WP-VIDEO-03` | 5 | **配信を 1 か所の作り直しにまとめ、送れない接続を切る**（2026-10-19 の実機調査） | VIDEO-02 | 不要（実機の確認は管理担当） |
| `WP-UI-03` | 5 | **1 回の確かめの失敗で「映像がありません」を出さない**（2026-10-19。Wi-Fi の端末で数分に 1 回一瞬出た） | UI-02 | 不要（実機の確認は管理担当） |
| `WP-CAM-08` | 5 | **昇降部の `state` を溜め続けない**（2026-10-19。`LiftLink.state_history` が 10 Hz で増え続け、`hve_camera` が約 58 MB/時で膨らんで空きメモリ 7〜10 MB） | CAM-04 | 不要（実機の確認は管理担当） |
| `WP-CAM-09` | 5 | **UNO のファームを UnitV2 経由で書き込む**（2026-10-27。組み上げたあとは UNO に USB をつなぎにくい。UART の Grove とリセットボタンだけで書く） | CAM-05 | 不要（実機の確認は管理担当） |
| `WP-UI-04` | 5 | **静止画の表示中に、その端末の中だけで拡大・移動できる**（2026-10-28 ユーザー決定。spec §1.5.1） | UI-02 | 不要（実機の確認は管理担当） |
| `WP-UI-02` | 3 | カメラモジュールの画面を v2 にする | CAM-04 | 不要（偽物のモード） |
| `WP-CAM-05` | 3 | UnitV2 への配備・自動起動・実機の結合 | MEAS-06・CAM-04・VIDEO-02・UI-02・IO-02・LIFT-04 | 要（全部） |
| `WP-MEAS-01`〜`05` | 4 | 旧版と同じ（ストローク・遅延・無線の圧迫・古さと天井の余裕・電池） | 各実物 | 要 |
| `WP-LIFT-05` | 5 | **高さをエンコーダにする**（`EncoderHeight`・PCNT・HC-SR04 を外す・`P-14`）。spec 2026-10-15 | — | 要（昇降部・エンコーダ） |
| `WP-LIFT-06` | 5 | **速さのフィードバック**（`SpeedLoop`・`ENCODER_STALL`・`hold` の `speed`・設定を mm/s・NVS の名前空間） | LIFT-05 | 要（同上） |
| `WP-LIFTUI-02` | 5 | 昇降部の画面・偽の昇降部・`lift_probe` を `speed`（mm/s）・`ENCODER_STALL`・原点を取る前の表示に合わせる | LIFT-06（取り決め） | 不要 |
| `WP-CAM-06` | 5 | カメラモジュール（アプリ・画面）を `speed`（mm/s）・`ENCODER_STALL`・原点を取る前の表示に合わせる | LIFT-06（取り決め） | 不要（偽物のモード） |
| `WP-LIFT-08` | 5 | **モータへの出力の上限を設定に**（`motor_max_pct`・`SpeedLoop` の丸め・設定 API・NVS・昇降部の画面・偽の昇降部）。spec 2026-10-16 | LIFT-06 | 不要（実機の確認は管理担当） |
| `WP-CAM-07` | 5 | カメラモジュール（設定の検証・中継・偽物のモード・画面）に `motor_max_pct` を足す | LIFT-08（取り決め） | 不要（偽物のモード） |
| `WP-LIFT-10` | 5 | **下端スイッチの一瞬の誤りで原点を取らない**（2026-10-28。上端付近で高さが 0 に戻った。`LIFT_BOTTOM_DEBOUNCE_MS`・`LIFT_HOME_ACCEPT_MM`） | LIFT-09 | 不要（実機の確認は管理担当） |
| `WP-LIFT-11` | 5 | **連続駆動の上限を目標の速さから都度求める**（2026-10-29 ユーザー決定。固定 10 秒では全行程を一度で動かせない。`LIFT_MAX_RUN_PCT`・`LIFT_STROKE_FALLBACK_MM`） | LIFT-07 | 不要（実機の確認は管理担当） |
| `WP-LIFT-12` | 5 | **点検用の物理ボタン**（2026-10-29 ユーザー決定。本番のファームで組み立て用と同じスイッチを読み、安全の判定を通して動かす。押している間だけ遠隔より優先。`ButtonInput`・`button_step`・`ConnKind::BUTTON`・`owner: button`・両方の画面の表示） | LIFT-11 | 不要（実機の確認は管理担当） |
| `WP-LIFT-09` | 5 | **高さの換算を機構の設計値にする**（`LIFT_UM_PER_COUNT` 100 → 26・`LIFT_STALL_MIN_COUNTS` を mm から決め直す・試験の換算）。2026-10-25 | LIFT-05・LIFT-06 | 不要（実機の確認は管理担当） |
| `WP-LIFT-07` | 5 | **上端の検知を戻す**（`LIFT_TOP_DETECT_ENABLED` を `true`・`WAIVER(demo): W-1` を消す・台帳を閉じる） | LIFT-05 の実機確認 | 要（昇降部） |
| `WP-LIFT-13` | 6 | **上部モジュールの複数対応（接続・名乗り・天井・`state`）**（2026-11-05。fk-system・ss-system が繋ぐ。`hello` の `role`・`operator`・`busy_label`・同じ名前の置き換え・`observe`・`ceiling`・距離計を持たない上部モジュールの天井・`modules` ほか・`LIFT_MODULE_MAX_CONN`） | LIFT-12 | 不要（実機の確認は管理担当） |
| `WP-LIFT-14` | 6 | **目標の高さへの移動（`goto`）**（spec §2.1。`ARRIVED`・`PREEMPTED`・`TARGET_RANGE`・`state.goto`・`LIFT_GOTO_TOL_MM`） | LIFT-13 | 不要（実機の確認は管理担当） |
| `WP-LIFTUI-03` | 6 | 昇降部の画面・偽の昇降部・`lift_probe` を複数の上部モジュールに（`modules`・`owner_name`・`busy_label`・「腕が出ています」・名乗り・`goto`） | LIFT-13（取り決め） | 不要 |
| `WP-CAM-10` | 6 | カメラモジュール（アプリ・画面・偽の昇降部）を複数の上部モジュールに（`hello` の `role`・`operator`・止まっている間の `ceiling`・`owner_name` で自分を見分ける・持ち主の表示） | LIFT-13（取り決め） | 不要（偽物のモード） |
| `WP-LIFT-15` | 7 | **単体の操作でも天井で止める**（2026-11-06。設定 `ceiling_standalone`・単体の操作の天井の判定・`state.ceiling.standalone`） | LIFT-13 | 不要（実機の確認は管理担当） |
| `WP-LIFTUI-04` | 7 | 昇降部の画面・偽の昇降部に `ceiling_standalone`（設定画面の切り替え・天井の扱いの表示） | LIFT-15（取り決め）・LIFTUI-03 | 不要 |
| `WP-CAM-11` | 7 | カメラモジュールに `ceiling_standalone`（設定の中継・設定画面の切り替え） | LIFT-15（取り決め）・CAM-10 | 不要（偽物のモード） |
| `WP-LIFT-16` | 8 | **天井の閾値を設定に**（2026-11-06。`ceiling_margin_mm`・判定に設定の値・`provisional` から外す） | LIFT-15 | 不要（実機の確認は管理担当） |
| `WP-LIFTUI-05` | 8 | 昇降部の画面・偽の昇降部に `ceiling_margin_mm`（設定画面の欄・偽の昇降部の判定） | LIFT-16（取り決め）・LIFTUI-04 | 不要 |
| `WP-CAM-12` | 8 | カメラモジュールに `ceiling_margin_mm`（設定の中継・設定画面の欄・偽物の昇降部） | LIFT-16（取り決め）・CAM-11 | 不要（偽物のモード） |
| `WP-IO-03` | 9 | **UNO に `R` 行**（ピッチの力を抜き、次の `M` まで保つ。2026-11-10 外し忘れ。[-power.md](DetailedDesign-power.md) §2） | — | 不要（実機の確認は管理担当） |
| `WP-VIDEO-04` | 9 | **`hve_video` に `POST /capture`**（取り込みを止める・戻す・止めている間の静止画。[-power.md](DetailedDesign-power.md) §3） | — | 不要（実機の確認は管理担当） |
| `WP-CAM-13` | 9 | **カメラモジュールの外し忘れの判定**（`IdlePower`・`PowerHw`・`R` 行を送る・`/capture` を送る・`touch`・`state.power`。[-power.md](DetailedDesign-power.md) §1・§4〜§6） | IO-03・VIDEO-04（取り決め） | 不要（偽物のモード） |
| `WP-UI-05` | 9 | カメラモジュールの画面に省電力の重ね表示と `touch`（[-power.md](DetailedDesign-power.md) §6） | CAM-13（取り決め） | 不要（偽物のモード） |
| `WP-MEAS-07` | 9 | **電池の消費と無線の見え方の実測**（通常・省電力・電源断のあと・パルスあり／なし／`wlan0` の `operstate` が AP を切って何秒で変わるか・`poweroff` で UnitV2 が止まるか・電池が自分で出力を止めるか） | 4 つのマージ | 要（全部・USB テスター） |
| `WP-IO-04` | 10 | **UNO に `Y` 行**（ヨーの半ステップの累計を返す。[-protocol-ss.md](DetailedDesign-protocol-ss.md) §5.1） | — | 不要（実機の確認は管理担当） |
| `WP-VIDEO-05` | 10 | **`hve_video` の `/snapshot` に `X-Frame-Age-Ms`** | — | 不要（実機の確認は管理担当） |
| `WP-CAM-14` | 10 | **カメラモジュールが ss-system に開く口**（`/ws/module`・`aim`・`state`・ヨーの角度と原点・`GET /api/snapshot`。[-protocol-ss.md](DetailedDesign-protocol-ss.md)） | IO-04・VIDEO-05（取り決め） | 不要（偽物のモード） |
| `WP-UI-06` | 10 | カメラモジュールの画面に「機体の前を 0° にする」ボタン・ss が動かしている間の表示・ヨーの向き | CAM-14（取り決め） | 不要（偽物のモード） |
| `WP-LIFT-17` | — | **`state` の `arm` から `drum` を消す**（2026-11-14。fk-system の測定機構の変更。詳細の節は無い。[-protocol-modules.md](DetailedDesign-protocol-modules.md) §3） | — | 不要 |
| `WP-LIFT-18` | 11 | **測定機構の #4e・確認・覚えておくこと**（昇降部のファーム。[-protocol-arm.md](DetailedDesign-protocol-arm.md)） | — | 要（電源を入れ直しても覚えているか） |
| `WP-LIFTUI-06` | 11 | 昇降部の画面・偽の昇降部・`lift_probe` に測定機構の確認 | LIFT-18（取り決め） | 不要 |
| `WP-CAM-15` | 11 | カメラモジュールの画面に測定機構の #4e | LIFT-18（取り決め） | 不要（偽物のモード） |
| `WP-CAM-16` | 12 | **ピッチの遊びの片寄せ**（[DetailedDesign.md](DetailedDesign.md) §4.3.1） | — | 不要（実機の確認は管理担当と ss-system） |
| `WP-LIFT-19` | 13 | **速さの制御の刻み・ずらし窓・係数**（[DetailedDesign.md](DetailedDesign.md) §4.1.2） | — | 不要（限界の実測は管理担当） |
| `WP-LIFT-20` | 14 | **昇降の速さの範囲 0〜255・既定 {10, 200, 100}**（ファーム・2 つの画面・カメラモジュール・道具） | LIFT-19 | 不要（実機の確認は管理担当） |
| `WP-LIFT-21` | 15 | **上限に当たったときの積分・前向きの下駄**（[DetailedDesign.md](DetailedDesign.md) §4.1.2） | LIFT-19 | 不要（実機の確認は管理担当） |
| `WP-LIFTUI-07` | 16 | 昇降部の画面に「目標の高さへ」「下端へ」・停止ボタン（[-protocol.md](DetailedDesign-protocol.md) §4.1。spec Spec-ui §1.7） | LIFT-14 | 不要 |
| `WP-CAM-17` | 16 | カメラモジュールに `lift_goto` の中継・`state.lift_goto`・画面の「目標の高さへ」「下端へ」・停止ボタン・モックアップ（[-protocol.md](DetailedDesign-protocol.md) §4.1） | LIFT-14 | 不要（偽物のモード） |
| `WP-CAM-18` | 17 | カメラモジュールの偽物のモードを外とつなぐ: `--lift HOST:PORT`・`POST /api/fake` の `ceiling.steady`・`yaw_zero`（[DetailedDesign.md](DetailedDesign.md) §4.8） | — | 不要（偽物のモード） |
| `WP-VIDEO-06` | 17 | `hve_video` の偽物のモードに `--frame-url`（外から 1 枚ずつ取り込む。§4.8） | — | 不要（偽物のモード） |
| `WP-LIFTUI-08` | 17b | **偽の昇降部 2 つが下端を自分で立てる**（下降で高さ 0 → `bottom`・`BOTTOM`・原点。2026-11-24 fk-system の申し送り） | — | 不要 |
| `WP-IO-05` | 18 | **UNO にヨーの原点取りの白線**（A0・`YawLine`・`Y` に `wl`・`raw`・`W` 行。[-yaw-home.md](DetailedDesign-yaw-home.md) §1・§2） | — | 不要（実機の確認は管理担当） |
| `WP-CAM-19` | 18 | **カメラモジュールがヨーの原点を自分で取る**（`W`・`Y` を読む・`YawHome`・探す・通るたびに直す・`yaw_rehome`・`state`・偽の白線。[-yaw-home.md](DetailedDesign-yaw-home.md) §2〜§5） | IO-05（取り決め） | 不要（偽物のモード） |
| `WP-UI-07` | 18 | カメラモジュールの画面の「ヨーの原点を取り直す」ボタン・原点取りの表示・モックアップ・`docs/使い方.md` | CAM-19（取り決め） | 不要（偽物のモード） |
| `WP-IO-06` | 19 | **UNO が `L` 行でヨーの白線のしきい値を替える**（`parse_l_line`・`YawLine::configure`。[-yaw-home.md](DetailedDesign-yaw-home.md) §8） | — | 不要 |
| `WP-CAM-20` | 19 | **カメラモジュールにヨーの白線のしきい値の設定**（保存・`GET`/`PUT /api/yaw_line`・`L` を送る。§8） | IO-06（取り決め） | 不要（偽物のモード） |
| `WP-UI-08` | 19 | 設定画面に白線のセンサの今の値・白か・しきい値の欄と保存ボタン・モックアップ・`docs/使い方.md` | CAM-20（取り決め） | 不要（偽物のモード） |
| `WP-LIFT-22` | 20 | **昇降部の設定に下端でのカメラの高さ**（`camera_base_mm`） | — | 不要 |
| `WP-CAM-21` | 20 | カメラモジュールに `look`・視点リセット・`camera_base_mm` の中継（[-ui-th.md](DetailedDesign-ui-th.md)） | LIFT-22（取り決め） | 不要（偽物のモード） |
| `WP-UI-09` | 20 | カメラモジュールの画面を th-system に合わせる（スティック・視点リセット・床からの高さ） | CAM-21 | 不要（実機の確認は管理担当） |
| `WP-LIFTUI-09` | 20 | 昇降部の画面を th-system に合わせる | LIFT-22（取り決め） | 不要（実機の確認は管理担当） |
| `WP-LIFT-23` | 21 | **昇降部のファームをネットワーク経由で更新する**（[-ota.md](DetailedDesign-ota.md)） | — | 要（昇降部） |
| `WP-LIFT-24` | 22 | **下端を 655 mm 上げた値に揃える**（既定のカメラの高さ 2455・上端 1145） | LIFT-22 | 要（昇降部） |
| `WP-LIFT-25` | 23 | **動いている間の警告の音**（[-warn.md](DetailedDesign-warn.md)） | — | 要（昇降部・th のラズパイ） |
| `WP-LIFT-26` | 24 | **上端をカメラの高さ 床から 3300 mm に**（上端 845） | LIFT-24 | 要（昇降部） |
| `WP-TOOL-01` | 25 | **映像の中継**（`tools/video_relay.py`。[DetailedDesign.md](DetailedDesign.md) §4.9） | — | 要（UnitV2） |

**段階 5（2026-10-15 の設計変更）**: `WP-LIFTUI-02` と `WP-CAM-06` は取り決め（[-protocol.md](DetailedDesign-protocol.md) §2）が書いてあるので `WP-LIFT-06` と並べて進められる。**ただし `hold` の `duty` → `speed` は互換が無いので、3 つ揃えてから実機に入れる。**
`WP-MEAS-01`（ストローク）で `LIFT_UM_PER_COUNT`（設計値は `WP-LIFT-09` で入れる）・速さの制御の係数・`LIFT_TOP_MM` を決める。

**`WP-LIFT-08` と `WP-CAM-07`**: 設定 API の `motor_max_pct` は必須なので、片方だけ新しいと `PUT` が `400` になる。**2 つ揃えてから実機に入れる。**`docs/使い方.md` の設定の節は `WP-LIFT-08` が書き、`WP-CAM-07` はカメラモジュールの画面の欄だけ足す（LIFT-08 のマージ後に始める）。

**段階 6（2026-11-05。上部モジュールの複数対応。[-protocol-modules.md](DetailedDesign-protocol-modules.md)）**: `WP-LIFTUI-03` と `WP-CAM-10` は取り決めが書いてあるので `WP-LIFT-13` と並べて進められる。**ただし `state` の `module` → `modules` は互換が無く、カメラモジュールは `owner_name` で自分を見分けるようになるので、`WP-LIFT-13`・`WP-LIFTUI-03`・`WP-CAM-10` の 3 つ揃えてから実機に入れる。**`WP-LIFT-14` は `WP-LIFT-13` のあと（`goto` を受けない昇降部は `goto` を知らない `t` として捨てるだけなので、あとから入れてよい）。
**揃うまで、fk-system・ss-system は今の昇降部へ繋いで上昇させない**（今のファームは、距離計を持たない接続の上昇に天井を使わない。fk・ss に伝え済み）。

**段階 7（2026-11-06。単体の操作でも天井で止める。[-protocol-modules.md](DetailedDesign-protocol-modules.md) §2.5）**: 段階 6 の 3 つ（`WP-LIFT-13`・`WP-LIFTUI-03`・`WP-CAM-10`）のあと。単体の操作で使う天井の値は、`WP-LIFT-13` の出どころと `WP-CAM-10` の止まっている間の `ceiling` が無いと届かない。`ceiling_standalone` は設定 API で欠けてもよい（[-protocol.md](DetailedDesign-protocol.md) §3）ので、**3 つは互換を崩さず別々に入れてよい**（`WP-CAM-11` の前のカメラモジュールは設定を中継しないだけ）。

**段階 8（2026-11-06。天井の閾値を設定に。[-protocol.md](DetailedDesign-protocol.md) §3）**: 3 つは互換を崩さず別々に入れてよい（`ceiling_margin_mm` は設定 API で欠けてもよい）。**3 つとも、設定画面に行が 1 つ増えるので背の低い画面のスクロール検査に気をつける**（spec のモックアップは、背の低い画面で仮値の一覧を省いて収めた）。

**段階 9（2026-11-10。外し忘れの省電力・電源断。[-power.md](DetailedDesign-power.md)）**: 取り決めは書いてあるので 4 つ並べてよい。**互換は崩れない**（古い UNO は `R` を捨てて今までどおり保つ・古い `hve_video` は `/capture` に 404 を返すだけで取り込みを続ける）。**`WP-MEAS-07` の結果で `ap_absent_ms`・`power_save_pitch_deg` と、提案 `P-15` を決める。**

**段階 10（2026-11-16。カメラモジュールが ss-system に開く口。[-protocol-ss.md](DetailedDesign-protocol-ss.md)。2026-11-16 に ss-system が確かめた）**: `WP-IO-04` と `WP-VIDEO-05` は並べてよい。**互換は崩れない**（古い UnitV2 は `Y` 行を捨てる・古い `hve_camera` は `X-Frame-Age-Ms` を読まない）。`WP-CAM-14` は 2 つの取り決めがあれば並べて始められるが、マージは 2 つのあと。`WP-UI-06` は `WP-CAM-14` のあと。**実機に入ったら ss-system に知らせる。**

**段階 11（2026-11-17。測定機構の #4e・確認ダイアログ・`H-X15`。[-protocol-arm.md](DetailedDesign-protocol-arm.md)。同日に fk-system が確かめた〈fk `af4db1a`〉）**: `WP-LIFT-18` が先。`WP-LIFTUI-06` と `WP-CAM-15` は取り決めが書いてあるので並べて始めてよいが、**マージは `WP-LIFT-18` のあと**。**互換**: 古い昇降部は `role: arm` を `observe` に倒し `arm` を捨てる（`state.arm` はどれも `null` のまま。fk のアームの制御器は腕を出さない）。古い画面は `confirm` を読まないので、**`WP-LIFT-18` と `WP-LIFTUI-06` は揃えて ESP32 に書く**（揃わないと #4e で止まったとき確認ダイアログが出ず、解けない）。**実機に入ったら fk-system に知らせる。**

**段階 12（2026-11-18。ピッチの遊びの片寄せ。[DetailedDesign.md](DetailedDesign.md) §4.3.1）**: `WP-CAM-16` だけ。`aim` の `ARRIVED` の意味を変える（2026-11-18 に ss-system が確かめた。ss は `ARRIVED` のあと 0.5 s 待って撮る・`X-Still-Ms` が `X-Frame-Age-Ms` より短い静止画は捨てる）。UNO のファームは変えない。実機に入ったら ss-system に知らせる。

**段階 13（2026-11-19。昇降の速さの制御の揺れ・限界を測る用意。[DetailedDesign.md](DetailedDesign.md) §4.1.2）**: `WP-LIFT-19` だけ。昇降部のファームと `tools/lift_probe.py` だけで、プロトコル・画面・カメラモジュールは変えない（`state.duty` は整数 % のまま）。速さの上限・設定の既定値は、実機で限界を測ってから別に決める。

**段階 14（2026-11-19。昇降の速さの範囲と既定値。spec [Spec-ui.md](../spec/Spec-ui.md) §2）**: `WP-LIFT-20` だけ（昇降部のファーム・昇降部の画面・カメラモジュール・道具をまとめて 1 つ。値を揃えるだけなので分けない）。**互換**: 古い画面は 100 を超える値を入れさせないだけ。保存済みの設定（実機は上限 100・初期値 100）はそのまま読める。

**段階 15（2026-11-19。速さの制御の上限の扱いと前向き。[DetailedDesign.md](DetailedDesign.md) §4.1.2）**: `WP-LIFT-21` だけ。昇降部のファームだけで、プロトコル・画面・カメラモジュールは変えない。

**段階 16（2026-11-21。目標の高さへ・下端へのボタン。spec [Spec-ui.md](../spec/Spec-ui.md) §1.7・[-protocol.md](DetailedDesign-protocol.md) §4.1）**: `WP-LIFTUI-07` と `WP-CAM-17` は並べてよい。**昇降部のファームは変えない**（`/ws/ui` の `goto` は `WP-LIFT-14` で受け付けている）。**互換**: 古いカメラモジュールは `lift_goto` を知らない種類として捨てる（画面だけ新しいと何も動かないだけ）。**両方とも、高さの欄とボタンが増えるので背の低い画面のスクロール検査に気をつける。**

**段階 17（2026-11-22。偽物のモードを外とつなぐ。fk-system のシミュレーション。[DetailedDesign.md](DetailedDesign.md) §4.8。同日に fk-system が形を確かめた）**: `WP-CAM-18` と `WP-VIDEO-06` は並べてよい。**偽物のモードだけの変更で、本物の経路・取り決めは変えない**（UnitV2・ESP32 への配備は要らない）。入ったら fk-system に知らせる。

**段階 17b（2026-11-24。番号が段階 17 と重なっていたので 2026-12-16 に分けた。fk-system の申し送り: fk は偽の昇降部を相手に下げ終われない）**: `WP-LIFTUI-08` だけ。道具と偽物だけで、ファーム・画面・プロトコルは変えない。マージしたら fk の実装管理担当に知らせる。

**段階 18（2026-12-01。ヨーの原点取り。spec [Spec-ui.md](../spec/Spec-ui.md) §1.4・[-yaw-home.md](DetailedDesign-yaw-home.md)）**: `WP-IO-05` と `WP-CAM-19` は取り決め（§2 の行の形）が書いてあるので並べてよい。`WP-UI-07` は `WP-CAM-19` の取り決め（`yaw_rehome`・`state` の欄）で並べて始めてよいが、マージは `WP-CAM-19` のあと。**互換**: 古い `hve_camera` は 5 欄の `Y` を捨てて向きが読めなくなるので、**`WP-IO-05` と `WP-CAM-19` は揃えて実機に入れる**。新しい `hve_camera` は古い `Y` を読む（原点は探さず `NO_SENSOR`）。**実機に入ったら ss-system に知らせる**（原点は自動になり、起動後しばらくヨーが自分で回る・`yaw_home` の欄）。

**段階 19（2026-12-02。ヨーの白線のしきい値を設定で。spec [Spec-ui.md](../spec/Spec-ui.md) §2.4・[-yaw-home.md](DetailedDesign-yaw-home.md) §8）**: 3 つとも取り決めが書いてあるので並べてよい（マージは IO-06・CAM-20 → UI-08）。**互換は崩れない**（古い UNO は `L` を捨てて `config.h` の値のまま・古い `hve_camera` は `L` を送らない）。

**段階 20（2026-12-05。画面を th-system に合わせる・スティック・視点リセット・床からの高さ。spec [Spec-ui.md](../spec/Spec-ui.md) §0.1・§1.4・§1.7・§1.8・§2・[-ui-th.md](DetailedDesign-ui-th.md)）**: `WP-LIFT-22` と `WP-CAM-21` は取り決めが書いてあるので並べてよい。`WP-UI-09` は `WP-CAM-21` のあと、`WP-LIFTUI-09` は `WP-LIFT-22` のあと（どちらも画面の配置と見た目〈`index.html`・`style.css`〉は**実装管理担当が先に作り**、エージェントは動き〈`app.js` ほか〉と試験をつなぐ。2026-12-05 ユーザー指示）。**互換**: 古い画面は `look`・`view_reset` を送らないので今までどおり動く。古い昇降部は `camera_base_mm` を返さない（画面は 1800 で出す）。

**段階 21（2026-12-07。昇降部のファームをネットワーク経由で更新する。spec [Spec-safety.md](../spec/Spec-safety.md) §5・[-ota.md](DetailedDesign-ota.md)）**: `WP-LIFT-23` だけ。**互換**: 上部モジュールとの取り決めは変えない（`update` は `/ws/ui` だけ）。次に USB で書き込んだ版から無線で更新できる。

**段階 22（2026-12-07。昇降機の下端を 655 mm 上げた〈機械の上端はそのまま〉。spec [Spec-safety.md](../spec/Spec-safety.md) §1.1・§2 #4b・[Spec-ui.md](../spec/Spec-ui.md) §2）**: `WP-LIFT-24` だけ。値を変えるだけで、取り決めの形は変えない。**ESP32 に保存済みの `camera_base_mm` は書き換わらない**（いまの ESP32 は `WP-LIFT-22` の前の版なので、次に書き込むと NVS に無く新しい既定 2455 になる）。

**段階 23（2026-12-10。動いている間の警告の音。spec [Spec-safety.md](../spec/Spec-safety.md) §6・[-warn.md](DetailedDesign-warn.md)）**: `WP-LIFT-25` だけ。**互換**: 上部モジュールとの取り決めは `state.warn` を足すだけ。動き出しは遅れない。th 側の再生はまだ無いので、実機では `no_reply` が出る。

**段階 24（2026-12-11。ハードウェアが変わり、昇降機の上端をカメラの高さで床から 3300 mm にした。spec [Spec-safety.md](../spec/Spec-safety.md) §1.1・§2 #4b）**: `WP-LIFT-26` だけ。値を変えるだけで、取り決めの形は変えない。下端でのカメラの高さ（2455）は変えない。

**段階 25（2026-12-12。映像の中継。spec [Spec-ui.md](../spec/Spec-ui.md) §1.5「複数の端末で見るとき」・[DetailedDesign.md](DetailedDesign.md) §4.9）**: `WP-TOOL-01` だけ。**互換**: UnitV2・昇降部・画面のコードは変えない（PC の道具を足すだけ）。

**段階 26（2026-12-16。昇降機の上端を設定画面で変える。spec [Spec-ui.md](../spec/Spec-ui.md) §2.5）**: `WP-LIFT-27` だけ（ファーム・2 つの画面・中継・偽の昇降部をまとめる）。**互換**: 設定 API に `camera_top_mm` を足すだけ。新旧どちらの組み合わせでも動く（片方だけ書き込んでよい）。`state`・上部モジュールとの取り決めは変えない。

**`WP-MEAS-06` と `WP-LIFT-03` は並べて進められる**（昇降部は UnitV2 の調査に依らない）。
**`WP-CAM-04` は `WP-MEAS-06` の 1（サービスを止めて口を開ける）・2（STA）・5（依存）が通ってから始める。**通らなければ旧版の Python を載せる前提が崩れるので、設計を見直す。
**2026-10-06: 1・2・5 は通った**（`aiohttp` 3.6.2 などは OS に入っていた。[-hardware.md](DetailedDesign-hardware.md) §2.1.1）。

## 2. パケットの中身

### `WP-MEAS-06` UnitV2 の実機調査（管理担当・ユーザー）

- 読む節: [-hardware.md](DetailedDesign-hardware.md) §2・§3、[DetailedDesign.md](DetailedDesign.md) §4.4・§4.6
- やること: §2.1.1 の各行を実機で確かめ、**結果を -hardware.md §2.1.1 と -names.md §5 に書き戻す**。とくに:
  1. 組み込みのサービスを止め、`/dev/video0` と `/dev/ttyS1` を自分で開けること
  2. `th-rpi-ap` に STA で繋がり、再起動しても繋がること
  3. **Grove の UART の電圧（テスタ）とピンの並び**。UNO と分圧を挟んでつなぎ、`M`・`C` 相当の行が往復すること（115200 で化けないか）（**2026-10-07 済み**。黄＝TX・白＝RX・3.3 V・D0/D1・分圧・115200 で双方向とも抜け・化け 0）
  4. 取り込みと 480p の作り直しで何 fps 出るか・CPU・メモリ・温度（**2026-10-07 済み**。1920×1080 は取れず、MJPEG 720p を `v4l2-ctl` で受ける方式に決めた）
  5. `aiohttp`・`pyserial`（と名前解決の手段）を Python 3.8 で使えるか
- 受け入れ: -hardware.md §2.1.1 の全行に結果か「できない」が書かれている。[DetailedDesign.md](DetailedDesign.md) §4.4 の取り込みの方式が実測と合っている

### `WP-BASE-02` 土台 v2

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.7・[-names.md](DetailedDesign-names.md) §1
- 作るもの: `uv` で CPython 3.8 を入れた `.venv38`（`.gitignore`）。`firmware/cam_io` の骨格（`env:uno`・`env:native`。空でない試験 1 件）。`camera/requirements*.txt` を 3.8 で入る版に固定。`CLAUDE.md` の「ビルドとテスト」を §0 の共通コマンドに直す
- 受け入れ: `.venv38/bin/python --version` が 3.8。`pio test -d firmware/cam_io -e native` と `pio run -d firmware/cam_io -e uno` が成功

### `WP-LIFT-03` 昇降部の判定 v2

- 読む節: [DetailedDesign.md](DetailedDesign.md) §3.1〜§3.3・§4.1、[-protocol.md](DetailedDesign-protocol.md) §2・§3、[-names.md](DetailedDesign-names.md) §1・§3・§5.1
- 作るもの: `ceiling_check`・`LiftArbiter`・`lift_settings`・`lift_decide` の v2 の表・`LiftController`（持ち主・天井・判定を偽 HAL のモータに効かせる）・`cmd_codec`（`hello`・`hold`・`release`・`state`）。判定 #4・#6 の所に `WAIVER(demo): W-1`
- 受け入れ: `pio test -d firmware/lift -e native` が成功し、`grep -rn 'WAIVER(demo): W-1' firmware/lift` が 1 か所以上で台帳と一致。**次の変異がそれぞれ赤になる**（`LiftController` を通した試験で縛るものに ※）
  1. ※ `ceiling_check` の古さの判定を消す（`age_ms` だけ見て、受け取ってからの経過を足さない、を含む）
  2. ※ `ceiling` が欠けた `hold`（距離計を持つ接続）で上昇を許す
  3. ※ `hello` を受けていない `/ws/module` の接続を「距離計を持たない」とみなす
  4. 2 度目の `hello` の `ceiling_sensor: false` を受け付ける
  5. ※ `READ_ERROR` を `NO_ECHO` と同じに扱う
  6. ※ 持ち主でない接続の古い `press` の `hold` で持ち主を替える
  7. ※ 持ち主の接続が閉じても止めない
  8. ※ 持ち主が替わったら連続駆動の時間を数え直す
  9. `validate_lift_settings` が `min > init` を通す
  10. ※ `/ws/ui` の接続の上昇で天井の値を求める（spec #4c に反して単体操作で上昇できなくなる）
  11. `/ws/ui` で `hello` を受けても接続を続ける
  12. ※ 途絶（`CMD_TIMEOUT`）・`release`・`OWNER_GONE` で止まったあと、同じ接続の同じ `press` の `hold` で動き出す
  13. ※ `ceiling` が型の違う `hold` を捨てる（前の `hold` の値で動き続ける）

### `WP-LIFTUI-01` 昇降部の画面

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.2、[-protocol.md](DetailedDesign-protocol.md) §2・§3、spec [Spec-ui.md](../spec/Spec-ui.md) §0.1・§0.2・§1・§2
- 作るもの: `firmware/lift/web/`（旧版の `camera/web` の作りに揃える）・`tools/fake_lift_server.py`（`/ws/module` の天井の判定も同じ規則で真似る）・`tools/lift_probe.py` の v2 化・`tools/tests`
- 受け入れ: node の試験・`tools/tests` が成功。偽の昇降部に向けたスクロールの検査が全画面サイズで通る。**変異**: 離したときに `release` を送らない／押し始めで `press` を増やさない → 赤

### `WP-LIFT-04` 昇降部の実物 v2

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.1・§4.2、[-protocol.md](DetailedDesign-protocol.md) §1〜§3
- 作るもの: `main.cpp`（2 つの WS の口・接続の種類を `LiftController` へ渡す・`state` の配信）・HTTP の設定 API と NVS・`scripts/embed_web.py`
- 受け入れ: `pio run -d firmware/lift -e esp32dev` が成功。**実機で管理担当が確かめる**: 昇降部の画面から上昇・下降できる／`tools/lift_probe.py`（`/ws/module`）から天井 `TOO_NEAR` で上昇しない／probe を止めると 600 ms 以内に止まる／画面と probe で最後に押した方が勝つ／設定を変えて再起動しても残る／不正な設定は `400` で残らない

### `WP-IO-01` Arduino の判定

- 読む節: [DetailedDesign.md](DetailedDesign.md) §3.4・§4.5、[-protocol.md](DetailedDesign-protocol.md) §5、[-names.md](DetailedDesign-names.md) §5.4
- 作るもの: `io_codec`・`IoController`（偽 HAL）・`StepRate`
- 受け入れ: `pio test -d firmware/cam_io -e native` が成功し、**次の変異が赤**: ウォッチドッグを消す／途絶でコイルの電流を切らない／途絶でサーボのパルスを止める／ピッチを `PITCH_MIN_DEG`〜`PITCH_MAX_DEG` に丸めない／ヨーを `YAW_HSPS_ABS_MAX` に丸めない／読めない行を `M 0 0 0` として受け付ける（＝読めない行で生存確認が延びる）

### `WP-IO-02` Arduino の実物

- 読む節: [-hardware.md](DetailedDesign-hardware.md) §2.2〜§2.4・§3
- 作るもの: `hal_uno`・`main.cpp`
- 受け入れ: `pio run -d firmware/cam_io -e uno` が成功（`setWireTimeout` があること）。**実機で管理担当が確かめる**: 開発機から `M` 行を送ってヨー・ピッチが動く／送るのを止めると `IO_CMD_TIMEOUT_MS` 以内にヨーが止まりコイルが切れる（ULN2003 の LED）・ピッチは保つ／SRF02 の線を抜くと `C … 1 0` が出続け、`loop` が止まらない

### `WP-CAM-04` カメラモジュールのアプリ v2

- 読む節: [DetailedDesign.md](DetailedDesign.md) §3・§4.3・§4.6、[-protocol.md](DetailedDesign-protocol.md) §2・§4・§5、[-names.md](DetailedDesign-names.md) 全部
- 作るもの: 3.8 への書き直し・`classify_srf02`・`uno_link.py`・`hw/uno_hw.py`・`lift_link.py` v2・`lift_resolve.py`・設定の中継・偽物のモード v2。`hw/rpi_hw.py` と `test_rpi_hw.py` を消す
- **`press` を増やすきっかけ**: 昇降部へ送る昇降の操作が「押し始め」になったとき＝`control.py` の動かす軸が `lift_*` 以外から `lift_*` に替わったとき、`lift_up` と `lift_down` が入れ替わったとき、別の画面（ブラウザの接続）の `hold` に替わったとき
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` が成功。**次の変異が赤**:
  1. `UnoClock` を使わず、受け取った時刻を読み値の時刻にする（溜まった古い行が新しく見える試験で縛る）
  1b. 前回の読み出しから `ceiling_read_stale_ms` より空いたときに、その回の行を捨てない（**受信バッファが溢れて新しい側の行が無い**場合の試験で縛る。窓の全行が遅れた行でも赤になること）
  2. 読むたびの全部の読み出しをやめ 1 行ずつ処理する
  3. `hello` の `ceiling_sensor` を天井の読み値の調子から計算する
  4. 昇降を離したときに `release` を送らない
  5. 設定の `PUT` で、昇降部が `400` を返したのに自分の 2 軸を保存する
  6. `classify_srf02` で `st=1` を `NO_ECHO` にする

### `WP-VIDEO-02` 映像の UnitV2 対応

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.4、`WP-MEAS-06` の結果
- 作るもの: `hve_video` の取り込み元を `MjpegPipeSource`（`v4l2-ctl` の子プロセス。**`ffmpeg`・OpenCV の `VideoCapture` は使わない**）に替え、区切りと作り直しを別スレッドにする。`GET /snapshot`（spec `H-U9`）を足す。3.8 で動く
- 受け入れ: ホストの試験（偽の画像列・`split_mjpeg` に `v4l2-ctl` の文字が頭に付いたバイト列と途中で切れたバイト列を与える）が `.venv38` で成功。UnitV2 で 480p の MJPEG が `video_fps` 前後で出て、倍率が変わり、`/snapshot` が 1280×720 の JPEG を返す。**15 分続けて** fps が落ちず、温度監視（`check_thermal.py`）と `haveged` が生きている
- **変異**（赤になること）: `split_mjpeg` が `FFD8` より前のバイトを捨てない／`/snapshot` が作り直した 480p（や切り出した絵）を返す／`/snapshot` を倍率に合わせて切り出す／作り直しが古い 1 枚を順に処理して遅れる（最新の 1 枚だけを使わない）

### `WP-VIDEO-03` 配信のまとめと送れない接続の始末

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.4（「配り方」「送れない接続を切る」）、[-names.md](DetailedDesign-names.md) §5（`video_send_timeout_ms`）、[-hardware.md](DetailedDesign-hardware.md) §2.1.1（2026-10-19 の行）
- 作るもの: `camera/hve_video/server.py`（作り直しを 1 か所にまとめて全接続へ配る・接続 0 本では作り直さない・書き込みのタイムアウトで接続を捨てる）・`__main__.py`（`video_send_timeout_ms` を渡す）・`camera/config/params.toml`（`video_send_timeout_ms` と `provisional`）。`pipeline.py`・`sources.py`・`/snapshot`・`/zoom` の振る舞いは変えない。画面（`camera/web/`）は変えない
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` が通る。**次の変異がそれぞれ赤になる**（※ は偽の pipeline で `jpeg_bytes` の呼ばれた回数を数える、または書き込みが返らない偽の接続を使う）
  1. ※ 接続ごとに `jpeg_bytes` を呼ぶ（2 本つなぐと 1 周期に 2 回になる）
  2. ※ 接続が 0 本でも作り直し続ける
  3. ※ 書き込みのタイムアウトを外す（返らない接続のハンドラが抜けない）
  4. ※ タイムアウトしたとき、捨てずに `close()` で閉じる（送り残しを待つので閉じない）
  5. ※ 1 本の接続の書き込みが返らないと、他の接続にも次の 1 枚が届かない
  6. ※ つないですぐ切る接続（画面の状態確認の真似）があると、別の接続が受け取る枚数が減る
- **実機で管理担当が確かめる**: 受け取らない接続が `video_send_timeout_ms` に少し足した時間で `netstat` から消える（`FIN_WAIT1` で残るなら手当てを考える）／2 本つないでも `hve_video` の CPU が増えない／状態確認の真似を足しても最大間隔が延びない／基準値（[-hardware.md](DetailedDesign-hardware.md) §2.1.1）より fps が落ちない

### `WP-UI-02` カメラモジュールの画面 v2

- 読む節: [-protocol.md](DetailedDesign-protocol.md) §4、spec [Spec-ui.md](../spec/Spec-ui.md)
- 作るもの: 「上端の検知: 一時無効」・持ち主の表示・昇降部の画面の数・昇降部へのリンク・`IO_LOST`・新しい停止理由の文言・昇降の設定（中継）・**静止画のボタンと重ねた表示**（spec §1.5.1。`:8080/snapshot` を取り寄せる。モックアップにも足す）
- 受け入れ: 旧版の node の試験とスクロールの検査が通る。**変異**: `top_detect` が `false` でも「一時無効」を出さない → 赤

### `WP-UI-04` 静止画の拡大・移動

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §1.5・§1.5.1（「表示中の拡大」の行）
- 背景: 2026-10-28 の実機で、静止画の表示中にズームできなかった。いまの静止画の重ね（`#snapshot`・z-index 3）は映像の上の「＋」「−」を覆い、映像の倍率も静止画には効かない（映像の拡大はカメラモジュールが切り出す方式で、ブラウザでは拡大しない）
- 作るもの: `camera/web/index.html`・`app.js`・`style.css`。**静止画の重ねの中に、映像と同じ位置・見た目の「＋」「1 倍に戻す（倍率の表示）」「−」を置き、静止画をブラウザの中で拡大する**（CSS の `transform`。倍率 1〜4・1 段 0.5。映像の `zoom_max`・`zoom_step` を使い回す）。**ドラッグ（マウス・指。Pointer Events）で拡大した中をずらす**。ずらせるのは静止画の端が枠の内側に入らない範囲まで（1 倍ではずれない）。閉じると 1 倍・ずれ 0 に戻す。**`{"t":"zoom"}` は送らない**（映像の倍率・ほかの端末に影響しない）。倍率・ずれの丸めは純関数にして `module.exports` に足す（例: 次の倍率・ずれを範囲に収める）。`object-fit: contain` で余白があるときの範囲の計算に気をつける
- 受け入れ: `node --test camera/web/tests/web.test.js` と `node camera/web/tests/browser_paths.js`（全部。もとから NG の試験 9 は除く）・`check_noscroll_web.js` が通る。**次の変異がそれぞれ赤になる**（※ は `browser_paths.js` の経路で縛る）
  1. ※ 静止画の「＋」で `{"t":"zoom"}` を送る（映像の倍率が変わる）
  2. ※ 静止画の「＋」を押しても静止画の見た目の大きさが変わらない
  3. ※ 閉じて開き直しても前の倍率のまま
  4. ずれの範囲の丸めを外す（端を越えてずらせる）
  5. ※ 1 倍でドラッグすると静止画がずれる
- **実機で管理担当が確かめる**: スマートフォンとPCで、静止画を拡大して指・マウスでずらせる。ほかの端末の映像の倍率が変わらない

### `WP-UI-03` 映像の途絶えの見つけ方

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.4.1、[-names.md](DetailedDesign-names.md) §5.3.1
- 作るもの: `camera/web/app.js`（`video_probe_fail_count`・続けて失敗した回数の数え方を純関数にして `module.exports` に足す・`probeStream` がそれを使う）・`camera/web/tests/web.test.js`（純関数）・`camera/web/tests/browser_paths.js`（経路。Playwright の `page.route` で `/stream` のうち**確かめの `fetch` だけ**を落とす。`<img>` の取り込みは落とさない）。名前は -names.md §1.4 に足す（管理担当）
- 受け入れ: `node --test camera/web/tests/web.test.js` と `browser_paths.js`（全部）が通る。**次の変異がそれぞれ赤になる**（※ は `browser_paths.js` の経路で縛る）
  1. ※ 1 回の失敗で「映像がありません」を出す（いまの振る舞い）
  2. ※ 何回続けて失敗しても出さない
  3. 成功しても続けて失敗した回数を 0 に戻さない（続かない 2 回の失敗で出る）
  4. ※ 出したあと確かめが成功しても取り直さない（「映像がありません」が消えない）
- **実機で管理担当が確かめる**: Wi-Fi の端末で数分開いても一瞬の「映像がありません」が出ない／`hve_video` を止めると約 5 秒以内に出て、戻すと消える

### `WP-CAM-08` 昇降部の `state` を溜め続けない

- 読む節: [-hardware.md](DetailedDesign-hardware.md) §2.1.1（2026-10-19 のメモリの行）
- 作るもの: `camera/hve_camera/lift_link.py` の `state_history`（受けた `state` を全部溜める。どこからも読まれていない）を消す。他に受けたものを際限なく溜める所があれば同じく直す。試験の偽の昇降部（`camera/tests/cam_support.py` の `state_history`）は試験の道具なので残してよい
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` が通る。**変異**: `LiftLink` が受けた `state` を溜める（リストに足す）→ 赤（`state` を数千件受けさせ、`tracemalloc` などで `LiftLink` まわりの確保が件数に比例して増えないことを縛る）
- **実機で管理担当が確かめる**: 昇降部と繋いだまま 5 分、`hve_camera` の RSS が増え続けない

### `WP-CAM-09` UNO を UnitV2 経由で書き込む

- 背景: 2026-10-27 に手作りのスクリプトで書けた（ピッチの向きの修正 `5712574`）。UNO の optiboot（115200 bps・STK500v1）は**リセット直後の最初のバイトが形に合わないとすぐアプリへ戻る**ので、同期（`0x30 0x20`）を送り続けると失敗した。**アプリの定期出力（約 70 ms ごとの `C …` の行）が 150 ms 途切れたらリセットとみて、1 組だけ送って返事を 0.6 秒待つ**のをくり返すと書けた。UnitV2 から UNO の RESET には線が無いので、リセットボタンは人が押す
- 作るもの:
  - `camera/deploy/uno_flash.py`（UnitV2 の上で動く。Python 3.8・pyserial 3.4。**`.venv38` で試験できる形**）: Intel HEX を読む → 上の同期 → シグネチャ（ATmega328P＝`1e 95 0f`）を確かめる → 128 バイトずつ書く → 全部読み戻して比べる → アプリを起動（`0x51 0x20`）。待つ秒数を引数で。結果は終了コードで返す（成功 0・同期できない・シグネチャ違い・読み戻し違いをそれぞれ別の値）
  - `camera/deploy/flash_uno.sh [UnitV2 のアドレス] [hex]`（PC で動かす）: アドレス・ユーザー・パスワードの決め方は `install.sh` と同じ。hex の既定は `firmware/cam_io/.pio/build/uno/firmware.hex`（無ければ `pio run -d firmware/cam_io -e uno` を促して止まる）。`uno_flash.py` と hex を `cat | ssh` で送る（scp は使えない）→ `S86hve stop`（`/dev/ttyS1` を空ける）→ 「UNO のリセットを押す」と出して書き込む → **成功しても失敗しても `S86hve start` で戻す**
  - `docs/使い方.md` の V2 の節に「UNO のファームを書き込む」を足す（USB で書く場合は D0 の黄を外すことも書く）
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` が通る。optiboot を真似た偽のシリアル（リセットまではアプリの行を出し、リセット後の最初の 2 バイトが `0x30 0x20` でなければアプリへ戻る・ページを覚えて読み戻しに返す）で縛る。**変異**:
  1. 出力の途切れを待たずに同期を送り続ける → 赤
  2. 読み戻しの比較を外す（偽のシリアルが 1 ページだけ壊す）→ 赤
  3. シグネチャを確かめない（偽のシリアルが別のシグネチャを返す）→ 赤
  4. `flash_uno.sh` で、書き込みが失敗したときに `S86hve start` を呼ばない → 赤（`PATH` に偽の `sshpass` を置いて、送られたコマンドを記録する）
- **実機で管理担当が確かめる**: `camera/deploy/flash_uno.sh <IP>` でリセットを 1 回押すだけで書けて、カメラのアプリが戻る

### `WP-CAM-05` 配備と結合

- 読む節: `WP-MEAS-06` の結果・[-hardware.md](DetailedDesign-hardware.md) 全部
- 作るもの: `camera/deploy/`（自動起動）・配備の手順（`docs/使い方.md` の v2 の節）
- 受け入れ: **実機で管理担当が確かめる**: 電源を入れるだけで両方の画面が開ける／カメラモジュールの画面だけで昇降・ヨー・ピッチ・ズーム・全設定ができる／天井に近づくとカメラモジュールからの上昇が止まる／UnitV2 の電源を抜くと昇降が `CEILING_STALE_MS` 以内・ヨーが `IO_CMD_TIMEOUT_MS` 以内に止まる

### `WP-MEAS-*` 測定

旧版の [`WP-MEAS-*`](../archive/v1/detailed/DetailedDesign-packets.md) と同じ。v2 で変わる点: `WP-MEAS-01` は、上端の検知（いまは 845 mm）が機構の上端より手前で効くかを先に確かめてから全行程を動かす（上昇は人が見ながら）。`WP-MEAS-04` の天井の余裕・古さは昇降部の値（`CEILING_MARGIN_MM_DEFAULT`〈設定 `ceiling_margin_mm` の既定〉・`CEILING_STALE_MS`）を置き換える。**`WP-MEAS-03` は th-system を動かしながら 480p の映像を流し、`video_jpeg_quality`・`video_fps` の上限を決める**（spec `H-V10`・`H-A8`。高画質の映像 `H-V11` は測らない）。

### `WP-LIFT-05` 高さをエンコーダにする

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.1・§4.1.1、[-hardware.md](DetailedDesign-hardware.md) §1.1、[-names.md](DetailedDesign-names.md) §3・§5.1、spec [Spec-safety.md](../spec/Spec-safety.md) §1.2
- 作るもの: `lib/hal_core` の `EncoderHeight`（PCNT の 16 bit の差の足し込み・原点・`P-14`）とホスト試験。`hal_esp32` の PCNT（A/B の 4 逓倍・ノイズ除去）。**HC-SR04 のコード（`sonar_*`・`HeightFilter`・`SONAR_*`）と試験を消す**。`hal.h` のコメント。`config.h` のピン。**`docs/使い方.md`**（エンコーダの配線・HC-SR04 を外す・電源を入れたらまず下端まで下げる）。`docs/試験項目.md` の HC-SR04 の行は実機の試験を組むときに直す。**ブリーフの前に**、`espressif32@7.0.1` の Arduino コアで使える PCNT の API（`driver/pcnt.h` か `pulse_cnt`）をビルド環境で確かめる
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev` が成功。`grep -rn SONAR firmware/lift` が空。**次の変異がそれぞれ赤になる**（`LiftController` を通した試験で縛るものに ※）
  1. ※ 起動直後（下端に一度も着いていない）に `height_ok` を真にする（上昇できてしまう。`W-1` の間でも `state.height_ok` で縛る）
  2. 下端スイッチが押された瞬間に原点を取り直さない（2 回目以降の着地を含む）
  3. スイッチが押されている間、上昇側へ進んだときも原点を動かす（★が働かなくなる）
  4. スイッチが押されたまま原点から `HOME_SLACK_MM` を超えて上昇側へ進んでも `height_ok` を偽にしない（`P-14`）
  5. PCNT の 16 bit の差を符号なしで足す（−1 が +65535 になる）
  6. `ENC_UP_SIGN` を掛け忘れる
- **実機で管理担当が確かめる**: 手で巻き取り軸を回して数が増減する向き・起動直後は `height_ok: false`・下端に着けると 0・上げると増える・A/B の線を 1 本抜くと数が進まない

### `WP-LIFT-06` 速さのフィードバック

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.1・§4.1.2、[-protocol.md](DetailedDesign-protocol.md) §2・§3、[-names.md](DetailedDesign-names.md) §3・§5.1、spec [Spec-ui.md](../spec/Spec-ui.md) §1・[Spec-safety.md](../spec/Spec-safety.md) #4d
- 作るもの: `lib/lift_core` の `SpeedLoop`（PI・前向き・積分の扱い）・`lift_decide` の #8a と #9・`LiftController` で `SpeedLoop` の出力をモータへ・`cmd_codec`（`hold` の `speed`・`state` の `speed`・`speed_meas`・`ENCODER_STALL`）・`lift_settings` の範囲（mm/s）・`LIFT_NVS_NAMESPACE`・**`docs/使い方.md`**（速さの単位・`ENCODER_STALL` で止まったときの扱い）
- 受け入れ: native の試験・esp32dev のビルドが成功。**次の変異がそれぞれ赤になる**（※ は `LiftController` と偽 HAL で、モータに出した値を見て縛る）
  1. ※ 測った速さが目標より遅くても出力を上げない（前向きだけで動く）
  2. ※ 数が進まないのに出力を出し続ける（#8a を消す）
  3. ※ 逆向きに数が進んでも #8a で止めない
  4. ※ 止まった・向きが替わったときに積分を 0 に戻さない
  5. ※ 出力の丸め（`LIFT_DUTY_ABS_MAX_PCT`）を外す
  6. `duty` だけの `hold` を受け付ける
  7. 設定の検証が `LIFT_SPEED_ABS_MAX_MM_S` を超える値を通す
- **実機で管理担当が確かめる**（**`WP-LIFT-08` のマージ後**。それまでは出力が 100 % まで出る）: 同じ速さで上昇・下降の所要時間がほぼ同じ／巻き取り軸からエンコーダを外す（カップリングを抜く）と `ENCODER_STALL` で止まる／`state.speed_meas` が目標に収まる

### `WP-LIFTUI-02` 昇降部の画面・道具を速さ（mm/s）に

- 読む節: [-protocol.md](DetailedDesign-protocol.md) §2・§3、[-names.md](DetailedDesign-names.md) §3、spec [Spec-ui.md](../spec/Spec-ui.md) §1・§2
- 作るもの: `firmware/lift/web/`（`hold` の `speed`・スライダーと設定の単位 mm/s・測った速さの表示・`ENCODER_STALL` と「下端まで下げて高さの原点を取ってください」（`HEIGHT_UNKNOWN`）の文言）・`tools/fake_lift_server.py`・`tools/lift_probe.py`・**`docs/使い方.md`**（画面の文言）
- 受け入れ: node の試験・`tools/tests`・スクロールの検査が通る。**変異**: `hold` に `duty` を送る → 赤

### `WP-CAM-06` カメラモジュールを速さ（mm/s）に

- 読む節: [-protocol.md](DetailedDesign-protocol.md) §2・§4、[-names.md](DetailedDesign-names.md) §3
- 作るもの: `camera/hve_camera`（`lift_link` の `hold` の `speed`・設定の中継の範囲・`state.lift` の `speed`・`speed_meas`）・`camera/web`（単位 mm/s・`ENCODER_STALL`・`HEIGHT_UNKNOWN` の文言）・偽物のモード・**`docs/使い方.md`**（画面の文言）
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` と画面の試験が通る。**変異**: 昇降部へ `duty` を送る／`state.lift` から `speed_meas` を落とす → 赤

### `WP-LIFT-08` モータへの出力の上限を設定に

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.1・§4.1.2・§4.2、[-protocol.md](DetailedDesign-protocol.md) §3、[-names.md](DetailedDesign-names.md) §5.1、spec [Spec-ui.md](../spec/Spec-ui.md) §2・§2.1
- 作るもの: `lift_decide.h` の `LIFT_MOTOR_MAX_PCT_DEFAULT`・`LIFT_MOTOR_MAX_PCT_MIN`・`lift_settings`（`motor_max_pct` の構造体・検証・JSON）・`SpeedLoop::update` に上限の引数（丸めと積分の止め方をその上限で）・`LiftController::set_motor_max_pct`・`main.cpp`（起動時と `PUT` 成功時に渡す・エラーの文言）・`firmware/lift/web/`（設定画面の欄と添え書き）・`tools/fake_lift_server.py`・**`docs/使い方.md`**（設定画面の欄・電源を替えたときの合わせ方）。`motor_duty_to_pwm` は変えない
- 受け入れ: native の試験・esp32dev のビルド・node の試験・`tools/tests`・スクロールの検査が通る。**次の変異がそれぞれ赤になる**（※ は `LiftController` と偽 HAL で、モータに出した値を見て縛る。偽 HAL は数を目標より遅く進め、#8a で止まらずに出力が上がり続ける状況を作る）
  1. ※ `tick` が `SpeedLoop` に上限ではなく `LIFT_DUTY_ABS_MAX_PCT` を渡す（50 % を超えて出る）
  2. ※ `set_motor_max_pct` で上限を下げても、動いている最中の出力が古い上限のまま
  3. `SpeedLoop` が上限に当たっている間も積分を進める（目標に追いついたあと出力が下がらない）
  4. `motor_duty_to_pwm` を上限の値で割る（50 % が PWM の最大になる）
  5. 設定の検証が `motor_max_pct` の欠けた本文・9・101 を通す
  6. 偽の昇降部が `motor_max_pct` の欠けた `PUT` を通す
- **実機で管理担当が確かめる**: 既定で `state.duty` が 50 を超えない（重く引っかけて速さが追いつかない状況）／設定画面で 30 にすると 30 で頭打ち／電源を入れ直しても残る

### `WP-CAM-07` カメラモジュールにモータへの出力の上限を

- 読む節: [-protocol.md](DetailedDesign-protocol.md) §3・§4、spec [Spec-ui.md](../spec/Spec-ui.md) §2・§2.1
- 作るもの: `camera/hve_camera/settings.py`（`motor_max_pct` の検証 10〜100 の整数）・`app.py`（`GET` で昇降部の値を載せる・`PUT` で昇降部へ中継し、自分では保存しない）・偽物のモードの昇降部の設定・`camera/web/settings.js` ほか（設定画面の欄と添え書き）・**`docs/使い方.md`**
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` と画面の試験・スクロールの検査が通る。**変異**: `PUT` で昇降部へ `motor_max_pct` を送らない／検証が 101 を通す／`GET` が `motor_max_pct` を落とす → 赤

### `WP-LIFT-13` 上部モジュールの複数対応（接続・名乗り・天井・`state`）

- 読む節: spec [Spec-module.md](../spec/Spec-module.md) §1〜§4（§3 の測定機構の行を含む）・[Spec-safety.md](../spec/Spec-safety.md) §2 #3〜#4c、[-protocol-modules.md](DetailedDesign-protocol-modules.md) §0〜§5（**§2.2 の `goto` は `WP-LIFT-14`**）、[DetailedDesign.md](DetailedDesign.md) §3.1〜§3.3、[-names.md](DetailedDesign-names.md) §4 の「上部モジュールの複数対応」の表と §5.1 の `LIFT_MODULE_MAX_CONN`・`LIFT_STATE_TEXT_MAX`
- 作るもの:
  - `cmd_codec`: `HelloMsg` に `role`・`operator`・`busy_label`（欠けている・知らない値の扱いは -protocol-modules §1.1。`name` は形に合わなければ名前無し）。`decode_ceiling`（`t: "ceiling"`）。`state_encode`・`state_decode` に `owner_name`・`owner_operator`・`homed`・`modules`（配列）・`ceiling.from`・`arm`（**中身はすべて `null`**。-protocol-modules §3）。**`module` は消す**
  - `lift_controller`: 接続ごとに `role`・`operator`・`busy_label` を持つ。`on_hello` は、**同じ名前の別の接続があれば、その接続番号を返して呼び出し側に閉じさせる**（名前無しは置き換えない）。`observe` の接続の `hold`・`release` は捨てる。**天井の値の出どころになる接続（`hello` で `ceiling_sensor: true` を明示した `control` の接続だけ。-protocol-modules §2.3）ごとに、最後の天井の値（`hold`・`ceiling` のどちらから来たものでも）と受け取った時刻を持つ。**持ち主が**距離計を持たない上部モジュール**のときは、その値を `ceiling_check` に渡す（2 台以上なら近い方。無ければ `MISSING` で `CEILING_STALE`）。`busy_label` は UTF-8 で 48 バイトを超えたら無しとして扱い、切り詰めない（-protocol-modules §1.1）。昇降部の画面・物理ボタンは今のまま使わない。`kMaxConns` を `LIFT_UI_CLIENTS_MAX`・`LIFT_MODULE_MAX_CONN` と物理ボタンが入る数にする
  - `LiftHal::homed`（`hal.h`・偽の HAL・`hal_esp32` は `EncoderHeight` から）
  - `src/main.cpp`: `/ws/module` の接続が `LIFT_MODULE_MAX_CONN` を超えたら**新しい方をその場で閉じる**。`ws_module.cleanupClients()` に**古い接続を閉じさせない**（上限より大きい値を渡すなど。消えた接続の後始末は続ける）。`on_hello` が返した古い接続を閉じる。`ceiling` を振り分ける。`state` が大きくなるので `LIFT_STATE_TEXT_MAX` を測って直し、[-names.md](DetailedDesign-names.md) の値も直す
  - `lift_core_version` を上げる
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`-e esp32dev_manual` が成功。**次の変異がそれぞれ赤になる**（※ は `LiftController` と偽 HAL を通した試験で縛る。純関数の試験だけで済ませない）
  1. ※ 距離計を持たない上部モジュールの上昇に天井を使わない（今の作りに戻す）。カメラモジュールが `ceiling` で `MEASURED` 300 mm を送っている間に、`fk` の上昇が止まらない
  2. ※ カメラモジュールが繋がっていない（または値が `CEILING_STALE_MS` より古い）のに、`fk` の上昇を許す
  3. ※ カメラモジュールの値の古さに、受け取ってからの経過を足さない
  4. ※ 止まっている間に届いた `ceiling` を使わず、`hold` に載った値だけ使う
  5. ※ `observe` の接続の `hold` で動く
  6. ※ `role` の知らない値を `control` とみなす
  7. ※ 同じ名前で繋ぎ直しても古い接続を閉じない／名前無しどうしを置き換える
  8. ※ 2 度目の `hello` で `role`・`ceiling_sensor` が変わる
  9. ※ `fk` が持ち主のとき、`owner_name` が `fk` にならない・`owner_operator` が `auto` にならない
  10. ※ `operator` が欠けた `hello` を `auto` とみなす
  11. `arm.attached` に `false` を出す（`null` でない）
  12. ※ `hello` を送っていない接続（または `ceiling_sensor` が欠けた `hello` の接続）の `ceiling`（`NO_ECHO`）で、カメラモジュールが繋がっていないのに `fk` の上昇を許す
  13. ※ `observe` の接続・`ceiling_sensor: false` の接続の `ceiling` を、`fk` の判定に使う
  14. `busy_label` を 48 バイトで切り詰める（`a` と日本語 16 文字〈49 バイト〉の `busy_label` で、切ると文字の途中で切れ、`state` に壊れた UTF-8 が載る。無しとして扱えば緑）
- **実機で管理担当が確かめる**（`WP-LIFTUI-03` の `lift_probe` と `WP-CAM-10` が揃ってから）: カメラモジュールと `lift_probe` 2 本（`fk`・`ss` を名乗る）で繋ぎ、`fk` の上昇がカメラモジュールの天井で止まる／カメラモジュールの電源を落とすと `fk` の上昇が `CEILING_STALE` で止まる／同じ名前で繋ぎ直すと古い方が閉じる／上限を超えた接続が閉じられ、カメラモジュールは切れない／`state` の `modules` に繋いだものが並ぶ

### `WP-LIFT-14` 目標の高さへの移動（`goto`）

- 読む節: spec [Spec-module.md](../spec/Spec-module.md) §2・§2.1・§4、[-protocol-modules.md](DetailedDesign-protocol-modules.md) §2.2・§3 の `goto`・§3.1、[DetailedDesign.md](DetailedDesign.md) §3.3、[-names.md](DetailedDesign-names.md) の `LIFT_GOTO_TOL_MM`・`ARRIVED`・`PREEMPTED`・`TARGET_RANGE`
- 作るもの:
  - `cmd_codec`: `decode_goto`。`state` の `goto`（`by`・`press`・`target_mm`・`status`・`reason`）
  - `lift_arbiter`: `goto` も `hold` と同じ `press` の規則で持ち主を決める。持ち主が替わったことを `lift_controller` が知れるようにする
  - `lift_controller`: 目標といまの高さから向きを決め、`LIFT_GOTO_TOL_MM` 以内で止めて `ARRIVED`。**着いたあと同じ `press` の `goto` は無視する**。高さが読めない → `HEIGHT_UNKNOWN`、目標が範囲の外 → `TARGET_RANGE` で受け付けない。取って代わられた → `PREEMPTED`。ほかの止め方（安全の判定・命令の途切れ・`release`・接続が閉じた）は、その止めた理由で `NOT_ARRIVED`。速さは `goto` の `speed`
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`-e esp32dev_manual` が成功。**次の変異がそれぞれ赤になる**（※ は `LiftController` と偽 HAL〈エンコーダの数を進める〉を通した試験で縛る）
  1. ※ 着いたあと、同じ `press` の `goto` で動き出す
  2. ※ 原点の前（高さが読めない）の `goto` を受け付ける
  3. ※ 目標が上端の閾値より上でも受け付ける
  4. ※ 取って代わられたとき `NOT_ARRIVED` にしない・理由が `PREEMPTED` でない
  5. ※ `goto` の上昇に天井の判定が効かない（`fk` の `goto` がカメラモジュールの天井で止まらない）
  6. ※ `goto` が途切れても止まらない（`LIFT_CMD_TIMEOUT_MS`）
  7. ※ 目標より下にいるのに下降する（向きの取り違え）
  8. `goto.by`・`press` が送り手と合わない
- **実機で管理担当が確かめる**: `lift_probe` で `goto` 1000 mm → 着いて `ARRIVED`／途中で昇降部の画面から押すと `PREEMPTED`／電源を入れ直した直後は `HEIGHT_UNKNOWN`

### `WP-LIFTUI-03` 昇降部の画面・偽の昇降部・`lift_probe` を複数の上部モジュールに

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §0.2・§1.6、[Spec-module.md](../spec/Spec-module.md) §1〜§4、[-protocol-modules.md](DetailedDesign-protocol-modules.md) §1〜§4
- 作るもの:
  - 昇降部の画面 `firmware/lift/web/app.js`: `modules` の一覧（名前・IP・人か自動か）。持ち主の表示は `owner_name` と `busy_label`（`fk` なら「測定操作中」）で出し、**`owner == "module"` を「上部モジュール」と決め打ちしない**。`arm.out` が `true` のとき「腕が出ています」（`null`・`false` では出さない）。純関数の試験
  - 偽の昇降部 `tools/fake_lift_server.py`: 複数の接続・`hello` の新しい欄・同じ名前の置き換え・`observe`・`ceiling`・距離計を持たない上部モジュールの天井（`WP-LIFT-13` と同じ判定）・`goto`・`state` の新しい欄（`arm` は `null`）
  - `tools/lift_probe.py`: `--name`・`--role`・`--operator`・`--no-ceiling-sensor`・`--busy-label` で名乗れる。`goto` を送れる
  - **`docs/使い方.md`** の昇降部の画面の節（繋がっている上部モジュールの一覧・持ち主の表示）
- 受け入れ: `.venv/bin/python -m pytest tools/tests`・`node firmware/lift/web/tests/web.test.js` が成功。**次の変異がそれぞれ赤になる**
  1. 画面が `busy_label` でなく `owner_name` だけを出す（`busy_label` があるとき）
  2. 画面が `owner_name` を見ずに「上部モジュール」と出す
  3. 画面が `modules` を 1 つしか出さない
  4. 画面が `arm.out` の `null` で「腕が出ています」を出す
  5. 偽の昇降部が、距離計を持たない上部モジュールの上昇に天井を使わない
  6. `lift_probe` の名乗りが `hello` に載らない

### `WP-CAM-10` カメラモジュールを複数の上部モジュールに

- 読む節: [-protocol-modules.md](DetailedDesign-protocol-modules.md) §1.1・§2.3・§3・§4・§5、[DetailedDesign.md](DetailedDesign.md) §3.1・§3.2、[-names.md](DetailedDesign-names.md) の `MODULE_ROLE`・`MODULE_OPERATOR`・`module_name`
- 作るもの:
  - `camera/hve_camera/lift_link.py`: `hello` に `role: "control"`・`operator: "human"`（定数）。**止まっている間も `lift_cmd_period_ms` ごとに `ceiling` を送る**（中身は `hold` に載せるものと同じ。古さの扱いも同じ）
  - `camera/hve_camera/control.py`: **自分が持ち主かを `owner == "module"` でなく `owner_name == module_name` で見る**（`fk`・`ss` が動かしている間に、昇降部の天井の判定を自分のものと取り違えない）
  - 画面 `camera/web/app.js`: 持ち主の表示を `owner_name`・`busy_label` で出す（`hve-cam` のときは今の「カメラモジュール」）。`arm.out` が `true` のとき「腕が出ています」。純関数の試験
  - 偽の昇降部 `camera/hve_camera/hw/fake_lift.py`: `state` の新しい形（`modules` など）と `ceiling` を受ける
  - **`docs/使い方.md`** のカメラモジュールの画面の節（持ち主の表示）
- 受け入れ: `.venv38/bin/python -m pytest camera/tests`・`node --test camera/web/tests/web.test.js` が成功。**次の変異がそれぞれ赤になる**
  1. 止まっている間に `ceiling` を送らない
  2. `ceiling` の古さを送らない・読めない値を `MEASURED` で送る
  3. 自分が持ち主かを `owner == "module"` のままで見る（`fk` が持ち主のとき、カメラモジュールの画面に昇降部の天井の判定が出る）
  4. `hello` に `operator` を載せない・`auto` を載せる
  5. 画面が `fk` の `busy_label` を出さない
- **実機で管理担当が確かめる**（`WP-LIFT-13`・`WP-LIFTUI-03` と揃えて）: カメラモジュールが止まっている間も、昇降部の `state.ceiling.from` が `hve-cam` で古くならない／`lift_probe`（`fk`）が動かしている間、カメラモジュールの画面に「測定操作中」と出て、天井の判定は自分のものとして出ない

### `WP-LIFT-15` 単体の操作でも天井で止める

- 読む節: spec [Spec-safety.md](../spec/Spec-safety.md) §2 #3〜#4c・[Spec-ui.md](../spec/Spec-ui.md) §2・§2.2・[Spec-module.md](../spec/Spec-module.md) §2・§3、[-protocol-modules.md](DetailedDesign-protocol-modules.md) §2.3〜§2.5・§3、[-protocol.md](DetailedDesign-protocol.md) §3、[-names.md](DetailedDesign-names.md) の「単体の操作でも天井で止める」の表
- 作るもの:
  - `lift_settings`: `ceiling_standalone`（`LIFT_CEILING_STANDALONE_DEFAULT` = `true`）。**JSON に無ければ `true` で読み、ほかの項目は捨てない**（NVS の古い形）。`PUT` 用に「欠けていれば今の値を保つ」読み方。真偽値でなければ検証の誤り
  - `lift_controller`: `set_ceiling_standalone`。持ち主が `ui`・`button` のとき -protocol-modules §2.5 の表で判定する（出どころの値は `WP-LIFT-13` のものを使う）。`state.ceiling.standalone` を毎周期出す
  - `cmd_codec`: `state` の `ceiling.standalone`
  - `src/main.cpp`: 起動時（NVS を読んだあと）と `PUT /api/settings` の成功時に `set_ceiling_standalone` を呼ぶ。`GET` に載せる
  - `lift_core_version` を上げる
  - **今の試験のうち「昇降部の画面・物理ボタンの上昇は天井を使わない」を確かめているもの（#4c・`WP-LIFT-12`）は、既定が `true` になると赤になる。消したり緩めたりせず、`ceiling_standalone = false` の場合の試験に書き換える**（`true` の場合は下の変異の試験で足す）
  - **`docs/使い方.md`**: 物理ボタンの節の「天井の距離計は見ない」と、昇降部の画面の天井の扱いを直す（このパケットだけで実機の挙動が変わる。既定で入なので単体の上昇が天井で止まるようになる）
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`-e esp32dev_manual` が成功。**次の変異がそれぞれ赤になる**（※ は `LiftController` と偽 HAL を通した試験で縛る。純関数だけで済ませない）
  1. ※ 設定が `true` で、カメラモジュールが `ceiling` で `MEASURED` 300 mm を送っている間に、昇降部の画面（`ui`）の上昇が止まらない
  2. ※ 同じ条件で、物理ボタン（`button`）の上昇が止まらない
  3. ※ 設定が `false` でも天井で止まる
  4. ※ カメラモジュールが繋がっていない・値が `CEILING_STALE_MS` より古いとき、`ui` の上昇を `CEILING_STALE` で止める
  5. ※ `ui` で上昇している最中にカメラモジュールの値が古くなっても、前の判定のまま止め続ける（周期ごとに決め直さない）
  6. ※ 新しい値が `READ_ERROR` のとき `ui` の上昇を許す
  7. ※ 設定が上部モジュールからの命令に効く（`false` にすると `fk` の上昇が天井で止まらない）
  8. NVS に `ceiling_standalone` の無い形で保存してあると、全体が既定値になる・`false` で読む
  9. `ceiling_standalone` の無い `PUT` で、保存してある `false` が `true` に戻る
  10. `state.ceiling.standalone` が、設定が `false` のとき `SETTING_OFF` にならない・出どころが無いとき `NO_SOURCE` にならない
- **実機で管理担当が確かめる**（`WP-LIFTUI-04` と揃えて）: カメラモジュールを繋いだまま昇降部の画面と物理ボタンで上げ、天井（板をかざす）で `CEILING_NEAR` で止まる／カメラモジュールの電源を落とすと天井を使わずに上げられ、画面に「通信なし」と出る／設定を切ると天井で止まらない／電源を入れ直しても設定が残る

### `WP-LIFTUI-04` 昇降部の画面・偽の昇降部に `ceiling_standalone`

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §0.1・§0.2・§2・§2.2、[-protocol-modules.md](DetailedDesign-protocol-modules.md) §2.5・§3、[-protocol.md](DetailedDesign-protocol.md) §3
- 作るもの:
  - 昇降部の画面 `firmware/lift/web/`: 設定画面に「単体の操作でも天井で止める」の切り替え。天井の表示に `ceiling.standalone`（`SETTING_OFF` → 「天井: 使わない（設定が切）」・`NO_SOURCE` → 「天井: 使わない（通信なし）」）。純関数の試験。スクロールの検査
  - 偽の昇降部 `tools/fake_lift_server.py`: 設定の `ceiling_standalone`（欠けた `PUT` は今の値を保つ）・単体の操作の天井の判定（`WP-LIFT-15` と同じ）・`state.ceiling.standalone`
  - **`docs/使い方.md`** の昇降部の画面の節（設定の欄・天井の表示）
- 受け入れ: `.venv/bin/python -m pytest tools/tests`・`node firmware/lift/web/tests/web.test.js`・スクロールの検査が通る。**変異**: 画面が `NO_SOURCE` で「使わない」を出さない／保存で `ceiling_standalone` を送らない／偽の昇降部が単体の操作に天井を使わない／偽の昇降部が欠けた `PUT` で `true` に戻す → 赤

### `WP-CAM-11` カメラモジュールに `ceiling_standalone`

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §0.1・§2・§2.2、[-protocol.md](DetailedDesign-protocol.md) §3・§4
- 作るもの: `camera/hve_camera/settings.py`（真偽値の検証）・`app.py`（`GET` で昇降部の値を載せる・`PUT` で昇降部へ中継し、自分では保存しない。`motor_max_pct` と同じ）・偽物のモードの昇降部の設定・`camera/web/settings.js` ほか（設定画面の切り替え）・`state.lift` に昇降部の `ceiling.standalone` を載せ、天井のバッジは**昇降部の画面・物理ボタンが持ち主で `USE` でないとき**「天井: 使わない（設定が切／通信なし）」と出す・**`docs/使い方.md`**
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` と画面の試験・スクロールの検査が通る。**変異**: `PUT` で昇降部へ `ceiling_standalone` を送らない／自分で保存する／検証が `"yes"` を通す／`GET` が `ceiling_standalone` を落とす → 赤

### `WP-LIFT-16` 天井の閾値を設定に

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §2・§2.3・[Spec-safety.md](../spec/Spec-safety.md) §2 #3、[-protocol.md](DetailedDesign-protocol.md) §3（`ceiling_margin_mm`）、[-names.md](DetailedDesign-names.md) の `CEILING_MARGIN_MM_*`・`LiftSettings::ceiling_margin_mm`
- 作るもの: `ceiling_check.h` の定数（改名と範囲）・`ceiling_check` に閾値の引数（呼び出し側すべてに設定の値を渡す。単体の操作の出どころ選び〈`pick_source`〉の判定も同じ値）・`lift_settings`（欄・検証・NVS に無ければ 500・`PUT` に無ければ今の値）・`LiftController::apply_settings` で持たせる・`cmd_codec` の `provisional` から外す・`main.cpp`（`GET` に載せる）・**`docs/使い方.md`** の設定の節（L-5）・`lift_core_version` を上げる
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`-e esp32dev_manual` が成功。**次の変異がそれぞれ赤になる**（※ は `LiftController` と偽 HAL を通した試験）
  1. ※ 判定が設定ではなく固定の 500 を使う（閾値 1000 にして、カメラモジュールが 800 mm を送っている間に `fk` の上昇が止まらない）
  2. ※ 単体の操作（`ui`）の判定だけ固定の 500 を使う
  3. ※ `apply_settings` が閾値を渡さない
  4. 検証が 149・3001・小数・文字列・真偽値を通す
  5. NVS に欄が無いと全体が既定値になる・500 以外で読む
  6. 欄の無い `PUT` で保存してある 1000 が 500 に戻る
  7. 範囲の外の `PUT` で、ほかの項目だけ保存される
  8. `provisional` に `CEILING_MARGIN_MM` が残る
- **実機で管理担当が確かめる**: 設定で 1000 にすると、カメラモジュールの天井まで 1000 mm で `CEILING_NEAR` ／電源を入れ直しても残る

### `WP-LIFTUI-05` 昇降部の画面・偽の昇降部に `ceiling_margin_mm`

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §0.1・§0.2・§2・§2.3、[-protocol.md](DetailedDesign-protocol.md) §3
- 作るもの: 昇降部の画面の設定画面に欄（mm・150〜3000 の整数の検証・添え書き）・偽の昇降部 `tools/fake_lift_server.py`（欄・検証・欠けた `PUT` は今の値・判定に設定の値・`provisional` から外す）・`tools/lift_probe.py` のコメント・**`docs/使い方.md`** の昇降部の設定の節
- 受け入れ: `.venv/bin/python -m pytest tools/tests`・`node firmware/lift/web/tests/web.test.js`・スクロール検査・`browser_paths.js` が通る。**変異**: 画面が保存で `ceiling_margin_mm` を送らない（`browser_paths.js` で縛る）／画面の検証が 149 を通す／偽の昇降部が固定の 500 で判定する／偽の昇降部が欠けた `PUT` で 500 に戻す → 赤

### `WP-CAM-12` カメラモジュールに `ceiling_margin_mm`

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §0.1・§2・§2.3、[-protocol.md](DetailedDesign-protocol.md) §3・§4
- 作るもの: `camera/hve_camera/settings.py`（検証）・`app.py`（`GET` で昇降部の値を載せる・`PUT` で昇降部が対応しているときだけ中継・自分では保存しない。`ceiling_standalone` と同じ）・偽物のモードの昇降部（`hw/fake_lift.py` の判定に設定の値）・`camera/web/settings.js` ほか（設定画面の欄）・**`docs/使い方.md`**
- 受け入れ: `.venv38/bin/python -m pytest camera/tests`・`node --test camera/web/tests/web.test.js`・スクロール検査・`browser_paths.js`（9 は前から失敗）が通る。**変異**: `PUT` で昇降部へ送らない（偽の昇降部へ繋いだ経路で縛る）／自分で保存する／検証が 3001 を通す／`GET` が落とす／偽物の昇降部が固定の 500 で判定する → 赤

### `WP-LIFT-12` 点検用の物理ボタン

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §0.3（受け入れているリスクまで）・[Spec-module.md](../spec/Spec-module.md) §2〜§4・[Spec-safety.md](../spec/Spec-safety.md) §2 #4c、[DetailedDesign.md](DetailedDesign.md) §3.1・§3.3（★の 2 行）・§4.1.3、[-hardware.md](DetailedDesign-hardware.md) §1.2・§1.3、[-names.md](DetailedDesign-names.md) の `ButtonInput`・`button_step`・`LIFT_BUTTON_CONN_ID`・`LIFT_SW_*_PIN`、[-protocol.md](DetailedDesign-protocol.md) §2.2 の `owner`
- 作るもの:
  - `lib/lift_core/button_input.{h,cpp}`: `ButtonInput`（中で `ManualSwitch` を使う）と `button_step`。`Arduino.h` を include しない
  - `lift_arbiter`: `ConnKind::BUTTON` と §3.3 の★の 2 行
  - `lift_controller`: `BUTTON` は距離計を持たない（`sensor_of`）。`state.owner_kind` に 2（`button`）
  - `cmd_codec`: `state_encode`・`state_decode` に `owner: "button"`
  - `src/main.cpp`: 起動時に 2 本を `INPUT_PULLUP`、`loop()` でピンを読んで `button_step` を呼ぶだけ。`src/config.h` のピンの定数を `LIFT_SW_UP_PIN`・`LIFT_SW_DOWN_PIN` に改め、`src/manual/` も同じ名前を使う（組み立て用ファームの振る舞いは変えない）
  - 画面: `firmware/lift/web/app.js`・`camera/web/app.js` の持ち主の表示に `button`（「物理ボタン（点検）」）、`owner` が `button` の間は「物理ボタンで操作中（遠隔からは動かせません）」を出す（両画面の純関数の試験）
  - **`docs/使い方.md`** に L 節を 1 つ足す（点検用の物理ボタン。組み立て用 L-4 との違い・効く安全装置・遠隔との関係・受け入れているリスク）
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`-e esp32dev_manual`・`.venv38/bin/python -m pytest camera/tests`・`.venv/bin/python -m pytest tools/tests`・`node firmware/lift/web/tests/web.test.js`・`node --test camera/web/tests/web.test.js` が成功。**次の変異がそれぞれ赤になる**（※ は `button_step` と `LiftController`・偽 HAL を通した試験で縛る）
  1. ※ 離したときにもチャタリング除けを掛ける（離してから止まるまで遅れる）
  2. ※ 起動したときに入っていたボタンで動く
  3. ※ 両方 LOW でも動く
  4. ※ 物理ボタンを押している間に、遠隔の新しい `press` で持ち主が替わる
  5. ※ 物理ボタンを離したあと、押し続けていた遠隔の `hold`（同じ `press`）で動き出す
  6. ※ 物理ボタンの命令に天井の値を使う（`BUTTON` を距離計ありにすると、天井 `MISSING` で上昇しない）
  7. ※ 物理ボタンの命令で下端（`BOTTOM`）・原点の前の上昇（`HEIGHT_UNKNOWN`）が効かない
  8. ※ 速さに設定の初期値でなく固定の値を使う
  9. `state` の `owner` が `button` にならない
- **実機で管理担当が確かめる**: スイッチを倒したまま電源を入れると動かない→離して倒し直すと動く／下端で `BOTTOM`・原点の前は上昇しない／押している間、画面から押しても動かず「物理ボタンで操作中」が両方の画面に出る／画面で押し続けている間に物理ボタンを押すと物理ボタンに替わり、離すと画面は押し直すまで動かない／上昇中にスイッチの線を外すと止まる

### `WP-LIFT-11` 連続駆動の上限を目標の速さから都度求める

- 読む節: spec [Spec-safety.md](../spec/Spec-safety.md) §2 #4b とその下の 2026-10-29 の表・受け入れているリスク、[DetailedDesign.md](DetailedDesign.md) §4.1 の表 #8 と「連続駆動の上限の数え方」、[-names.md](DetailedDesign-names.md) §5.1 の `LIFT_MAX_RUN_PCT`・`LIFT_STROKE_FALLBACK_MM`、[-protocol.md](DetailedDesign-protocol.md) §2.2 の `provisional`
- 作るもの:
  - `lift_decide.h`: `LIFT_MAX_RUN_MS` を消し、`LIFT_MAX_RUN_PCT`（150）・`LIFT_STROKE_FALLBACK_MM`（1900）を置く。`LiftDecideInput::run_ms` を `run_travel_um`（目標の速さで進んだとみなした距離 [µm]）に替える
  - `lift_decide.cpp` の表 8: 全行程は `top_mm` が 0 以上ならそれ、-1 なら `LIFT_STROKE_FALLBACK_MM`。`run_travel_um` が `全行程 × 10 × LIFT_MAX_RUN_PCT` を超えたら `MAX_RUN`
  - `lift_controller`: `run_ms_` を `run_travel_um_` に替える。**実際に回していた間（`turning_`）だけ**、直前の `step` で決めた目標の速さ × 経過 [ms] を足す（足してから判定）。0 に戻すときは今までどおり（停止指令・向きの変化。持ち主の交代では戻さない）。飽和させる。**表 8a（`ENCODER_STALL`）の数え方には触らない**
  - `cmd_codec.cpp` の `provisional`: `LIFT_MAX_RUN_MS` → `LIFT_MAX_RUN_PCT`
  - 偽物: `camera/hve_camera/hw/fake_lift.py`・`tools/fake_lift_server.py` を同じ数え方に（`provisional` の名前も）
  - 画面: `camera/web/app.js` の `MAX_RUN` の文言から「（10 秒）」を消す（`firmware/lift/web/app.js` と同じ文言に）
  - **`docs/使い方.md`** の L-3 に、連続駆動の上限（目標の速さで全行程を進む時間の約 1.5 倍で `MAX_RUN`。出力の上限に当たって遅いと手前で止まることがある。押し直せば動く）を足す
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`-e esp32dev_manual`・`.venv38/bin/python -m pytest camera/tests`・`.venv/bin/python -m pytest tools/tests`・`node firmware/lift/web/tests/web.test.js`・`node --test camera/web/tests/web.test.js` が成功。**次の変異がそれぞれ赤になる**（※ は `LiftController` と偽 HAL〈エンコーダの数を進める〉を通した試験で縛る）
  1. ※ 上限を固定の 10 秒に戻す（30 mm/s で全行程 1800 mm を上げる 60 秒の間に止まる）
  2. ※ 測った速さで数える（偽 HAL が目標の半分の速さで数を進めても、目標の速さで数えた時刻に止まる）
  3. ※ 「経過時間 × いまの目標の速さ」で数える（10 mm/s で長く動いたあと 60 mm/s に上げた途端に止まる）
  4. ※ `top_mm` を見ない（`LiftController` を `top_mm` 400 で作り、100 mm/s で**下降**し続けると 6 秒を超えて `MAX_RUN`。1900 や 1800 で数えると止まらない。上昇だと高さ 400 mm の `TOP` が先に当たるので下降で縛る）
  5. `top_mm` が -1 のとき `LIFT_STROKE_FALLBACK_MM` を使わない
  6. ※ 回していない間（上昇を `CEILING_NEAR` などで止めている間）も足す
  7. ※ 持ち主が替わったら数え直す
- **実機で管理担当が確かめる**: 30 mm/s で下端から上端（`TOP`）まで一度で上がる・上端から下端（`BOTTOM`）まで一度で下がる（どちらも `MAX_RUN` で止まらない）／設定の出力の上限を 10 % にして 100 mm/s で上げると、上端の手前・約 27 秒で `MAX_RUN`・反対方向へは動く

### `WP-LIFT-10` 下端スイッチの一瞬の誤りで原点を取らない

- 読む節: spec [Spec-safety.md](../spec/Spec-safety.md) §1.2（「スイッチの誤り」の行）、[DetailedDesign.md](DetailedDesign.md) §4.1.1 の表（2026-10-28 の 2 行と本文）、[-names.md](DetailedDesign-names.md) の `LIFT_BOTTOM_DEBOUNCE_MS`・`LIFT_HOME_ACCEPT_MM`
- 作るもの: `lib/hal_core` の `EncoderHeight::update` に時刻を渡し（`hal_esp32` の `poll(now_ms)` から）、表の 2 行を入れる。定数は `hal_core.h`。**`LiftHal::bottom_pressed()`（下降の `BOTTOM`）は読んだそのままのまま変えない**。ホスト試験（`test_hal_core`）。`LiftController` を通した試験で、上昇中の一瞬の「押された」で高さが 0 に戻らないこと・高い所で押され続けると上昇しないことを縛る
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`-e esp32dev_manual` が成功。**次の変異がそれぞれ赤になる**（※ は `LiftController` を通した試験で縛る）
  1. ※ 時間の続きを見ない（1 回読めただけで原点を取る）
  2. ※ `LIFT_HOME_ACCEPT_MM` を見ない（高い所でも原点を取る）
  3. 高い所で押されたとき `height_ok` を偽にしない（原点にしないだけ）
  4. 押されている間に `LIFT_HOME_ACCEPT_MM` 以下へ下がっても原点を取らない（真に戻らない）
  5. ※ 下降の `BOTTOM` にも時間の続きを掛ける（スイッチに着いても止まるのが遅れる）
  6. `hal_esp32` が `update` に時刻を渡さない（固定値）→ ビルドか試験で見つかる形にする
- **実機で管理担当が確かめる**: 下端で `BOTTOM` と原点が今までどおり／上端付近まで 100 mm/s で上げても高さが 0 に戻らない／下端スイッチの線を上昇中に一瞬外すと、原点にならず上昇が止まる（`HEIGHT_UNKNOWN`）・下げて下端に着けると戻る

### `WP-LIFT-09` 高さの換算を機構の設計値にする

- 読む節: [-hardware.md](DetailedDesign-hardware.md) §1.1（分解能・高さへの換算）、[-names.md](DetailedDesign-names.md) §5.1、[DetailedDesign.md](DetailedDesign.md) §4.1.1・§4.1.2
- 作るもの: `hal_core.h` の `LIFT_UM_PER_COUNT` を 26 に（コメントを「設計値。`WP-MEAS-01` で全行程を測って直す」に）・`config.h` の `ENC_PPR` のコメントから「要確認」を消す・`LIFT_STALL_MIN_COUNTS` を **mm で決めた値（いまと同じ 0.8 mm）から `LIFT_UM_PER_COUNT` で割って出す**形に（`LIFT_STALL_MIN_UM` などを置く）。試験の換算（`test_hal_core` の `kCountsPerMm = 1000 / LIFT_UM_PER_COUNT` は 26 で割り切れない。`600` カウント＝10 mm のような直書きの数も）を µm で計算する形に直す。**`docs/使い方.md`** に高さの換算の記述があれば直す
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev` が成功。**次の変異がそれぞれ赤になる**
  1. `LIFT_UM_PER_COUNT` を 100 に戻す（試験が定数の値そのものではなく、カウント → mm の換算と #8a の止まる進みを縛る）
  2. ※ `LIFT_STALL_MIN_COUNTS` を 8 に戻す（0.2 mm しか進まなくても `ENCODER_STALL` で止まらない。`LiftController` と偽 HAL で縛る）
  3. ※ 速さの測定で `LIFT_UM_PER_COUNT` を掛け忘れる（`state.speed_meas` が約 38 倍になる）
- **実機で管理担当が確かめる**: 昇降機を測れる距離（例 300 mm）だけ上げて、`state` の高さと巻尺の差を記録する（`WP-MEAS-01` の前段）

### `WP-LIFT-07` 上端の検知を戻す（`W-1` を閉じる）

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.1、[EXCEPTION-LEDGER.md](../EXCEPTION-LEDGER.md)
- 作るもの: `LIFT_TOP_DETECT_ENABLED` を `true`・**`LIFT_TOP_MM` を 1800**（2026-10-28 ユーザー決定。-names.md）・`WAIVER(demo): W-1` をすべて消す・試験を「判定する」側へ直す。台帳の `W-1` をクローズにしてコミットハッシュを書く（管理担当）。**`docs/使い方.md`**（起動直後は上昇しない・「上端の検知: 一時無効」が出なくなる）
- 受け入れ: native の試験が成功。`grep -rn 'WAIVER(demo): W-1'` が空。**変異**: ※ 原点を取る前に上昇できる／※ `LIFT_TOP_MM` を設定して高さがそれ以上でも上昇できる → 赤
- **実機で管理担当が確かめる**: 起動直後は上昇しない（`HEIGHT_UNKNOWN`）→ 下げて下端に着けると上昇できる／`LIFT_TOP_MM` を仮に低く置いて、そこで止まる

### `WP-IO-03` UNO に `R` 行

- 読む節: [-power.md](DetailedDesign-power.md) §2、[-protocol.md](DetailedDesign-protocol.md) §5、[DetailedDesign.md](DetailedDesign.md) §3.4・§4.5
- 作るもの: `io_codec`（`parse_r_line`）・`IoController`（`on_relax`。力を抜いた状態を次の `on_command` まで保つ・途絶えても戻らない）・`IoHal::servo_off`・`hal_uno`（パルスを止める。`OCR1A` を 0 にするなど）・`main.cpp`（`R` 行を渡す）・`io_core_version` を上げる・`io_hal.h`・`io_controller.h` のコメント（「サーボのパルスは止めない」に例外を書く）
- 受け入れ: `pio test -d firmware/cam_io -e native`・`pio run -d firmware/cam_io -e uno` が通る。**変異**: `R` のあと途絶えたらパルスが戻る／`R` のあとの `M` で戻らない／`R` でヨーが止まらない／`M` のあとの途絶えでパルスが止まる（`P-8` を壊す）／`parse_r_line` が `R` 以外の行や余計な欄を通す → 赤（**`tick` の呼び出し側で縛る**。純関数だけで縛らない）

### `WP-VIDEO-04` `hve_video` に `POST /capture`

- 読む節: [-power.md](DetailedDesign-power.md) §3、[DetailedDesign.md](DetailedDesign.md) §4.4
- 作るもの: `camera/hve_video/server.py`（`POST /capture`・127.0.0.1 だけ・止めている間の `/snapshot`）・`sources.py`（`MjpegPipeSource` を止める・起こす・最後の 1 枚を捨てる）・`FakeSource` も同じに・`params.toml` に `snapshot_wake_wait_ms`（`provisional` にも）
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` が通る。**変異**: 止めても子プロセスが残る／止めている間の `/snapshot` が古い 1 枚を返す／外の宛先からの `/capture` を受ける／同じ値を 2 回受けると子プロセスが 2 つになる → 赤

### `WP-CAM-13` カメラモジュールの外し忘れの判定

- 読む節: [-power.md](DetailedDesign-power.md) §1・§2・§4〜§6、[-protocol.md](DetailedDesign-protocol.md) §4・§5
- 作るもの: `camera/hve_camera/power.py`（`IdlePower`）・`hw/power_hw.py`・`hw/fake_power.py`（`POST /api/fake` の `wlan_up`）・`uno_link.py`（`R` 行の組み立て）・`hw/uno_hw.py`（省電力の間は `R` を送る・`SETTLING` のピッチ）・`app.py`（`touch()` の入口・`step()`・`/capture` の送り直し・`state.power`）・`params.toml`（[-names.md](DetailedDesign-names.md) §5.3 の 6 つ。仮のものは `provisional` へ）・**`docs/使い方.md`**
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` が通る。**偽物のモードで `OFF` の条件を満たしても実物の `poweroff` が呼ばれない**ことを試験で縛る。**変異**（`app.py`・`uno_hw.py` の**呼び出し側の数行**で縛る）: 電源断の条件から無線の条件を落とす／`idle` の条件を落とす／`ap_absent_ms` を待たない／無線が一瞬戻っても数え直さない／`touch()` で戻らない・戻ったのに `M` を送らない／`lift_moving` を数えない／画面を開くだけで `touch()` する／`poweroff` を 2 回呼ぶ／`SAVING` で `M` を送る → 赤

### `WP-UI-05` 省電力の重ね表示

- 読む節: [-power.md](DetailedDesign-power.md) §1・§6、spec [Spec-ui.md](../spec/Spec-ui.md) §0.1
- 作るもの: `camera/web/app.js`（`powerText`・静止画のボタンで `touch` を送る・重ね表示を押すと `touch`）・`index.html`・`style.css`（`bPower`）・spec のモックアップ（省電力の見た目を足す）・**`docs/使い方.md`**（画面の文言）
- 受け入れ: `node --test camera/web/tests/web.test.js`・スクロール検査・`browser_paths.js`（9 は前から失敗）が通る。**変異**: `saving` で重ね表示を出さない／静止画のボタンで `touch` を送らない／重ね表示を押しても `touch` を送らない → 赤

### `WP-MEAS-07` 電池の消費と無線の見え方（管理担当・ユーザー）

- USB テスターをモバイルバッテリの出力 A（モータ）・B（UnitV2・UNO）に挟み、**通常（映像あり）・省電力（`SAVING`）・電源断のあと**の電流を測る。省電力はピッチのパルスあり／なしも
- `th-rpi-ap` を止め、`wlan0` の `operstate` が何秒で `up` 以外になるか（変わらなければ [-power.md](DetailedDesign-power.md) §4 の代わりの方法）
- `poweroff` で UnitV2 が止まるか・電源断のあと電池が自分で出力を止めるか（`D-9`）
- 結果で `ap_absent_ms`（`H-V16`）・`power_save_pitch_deg`（`H-V15`）・`P-15`・`H-V7` を決める

### `WP-IO-04` UNO に `Y` 行

- 読む節: [-protocol-ss.md](DetailedDesign-protocol-ss.md) §5.1、[-protocol.md](DetailedDesign-protocol.md) §5、[DetailedDesign.md](DetailedDesign.md) §3.4・§4.5
- 作るもの: `IoController` に半ステップの累計（ヨーを 1 半ステップ進めるたびに向きつきで足し引き。`R` で止めている間は変えない）・`io_codec`（`Y` 行の組み立て）・`main.cpp`（`C` 行と同じ周期で `Y` を送る）・`io_core_version` を上げる
- 受け入れ: `pio test -d firmware/cam_io -e native`・`pio run -d firmware/cam_io -e uno` が通る。**変異**（`tick` の呼び出し側で縛る）: 逆向きでも足す／半ステップを進めないのに数える／`Y` を送らない／`R` の間も数える → 赤

### `WP-VIDEO-05` `hve_video` の `/snapshot` に `X-Frame-Age-Ms`

- 読む節: [-protocol-ss.md](DetailedDesign-protocol-ss.md) §4・§5.1、[-power.md](DetailedDesign-power.md) §3
- 作るもの: `camera/hve_video/sources.py`（最後の JPEG を受けた時刻を持つ。`FakeSource` も）・`server.py`（`/snapshot` に `X-Frame-Age-Ms`。止めている間に起こして待った 1 枚も同じ）
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` が通る。**変異**: 経過の代わりに受けた時刻そのものを返す／止めている間に起こした 1 枚で古い時刻を返す → 赤

### `WP-CAM-14` カメラモジュールが ss-system に開く口

- 読む節: [-protocol-ss.md](DetailedDesign-protocol-ss.md) 全部、[-protocol-modules.md](DetailedDesign-protocol-modules.md) §1.1・§2.2（同じ形の見本）、[-power.md](DetailedDesign-power.md) §5（`touch()`）、spec [Spec-ui.md](../spec/Spec-ui.md) §1.4・§1.5.1
- 作るもの: `app.py`（`/ws/module`・`hello`・`aim`・`release`・`state` の配信・`GET /api/snapshot`〈`hve_video` の取り次ぎ・ヘッダ・200 ms の制限で `429`〉・`touch()`・画面の WS の `yaw_zero`）・ヨーの角度（`Y` 行・原点・`B` で捨てる）・`aim` の制御（近い回り方・幅・途切れ）・持ち主（画面と `/ws/module` で 1 つ）・`uno_link.py`（`Y` 行を読む）・偽物のモード（偽の UNO も `Y` を返す）・`params.toml`（[-protocol-ss.md](DetailedDesign-protocol-ss.md) §5.1 の名前。仮のものは `provisional` へ）・-names.md
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` が通る（Windows では `--ignore=camera/tests/test_server.py` を付け、`main` で前から落ちる 6 件と比べる）。**変異**（**呼び出し側で縛る**。純関数だけで縛らない）: 着いても持ち主を離さない／同じ `press` で着いたあと動き出す／画面が押しても `PREEMPTED` にしない／原点の前の `yaw_deg` を受け付ける／`B` 行で原点を捨てない／ピッチを範囲に丸めて受け付ける／途切れてもヨーが止まらない／遠い回り方をする／`aim`・静止画で `touch()` しない／200 ms より早い静止画を返す／`X-Still-Ms` を動いたときに数え直さない → 赤
- **偽の UNO で、`aim` のヨーが目標に着いて `ARRIVED` になるまでを通しの試験で確かめる**

### `WP-UI-06` 「機体の前を 0° にする」ボタン

- 読む節: [-protocol-ss.md](DetailedDesign-protocol-ss.md) §5、spec [Spec-ui.md](../spec/Spec-ui.md) §1.4・§1.6
- 作るもの: `camera/web/app.js`（ボタンで `yaw_zero` を送る・ss が持ち主の間は `busy_label` を出す・ヨーの向き〈原点の前は「—」〉）・`index.html`・`style.css`・spec のモックアップ・**`docs/使い方.md`**（「カメラを機体の前に向けてから押す」）
- 受け入れ: `node --test camera/web/tests/web.test.js`・スクロール検査・`browser_paths.js` が通る。**変異**: ボタンで `yaw_zero` を送らない／ss が動かしている間に `busy_label` を出さない／原点の前に 0° と出す → 赤

### `WP-LIFT-18` 測定機構の #4e・確認・覚えておくこと（昇降部のファーム）

- 読む節: spec [Spec-module.md](../spec/Spec-module.md) §3（測定機構の行）・§5、[Spec-safety.md](../spec/Spec-safety.md) §1.2・§2 #4e、[-protocol-arm.md](DetailedDesign-protocol-arm.md) 全部、[-protocol-modules.md](DetailedDesign-protocol-modules.md) §1.1・§1.2・§3・§4、[DetailedDesign.md](DetailedDesign.md) §4.1 の判定の表、[-names.md](DetailedDesign-names.md) §4 の「測定機構」の表と §5.1 の `LIFT_ARM_LINK_TIMEOUT_MS`
- 作るもの:
  - `cmd_codec`: `hello` の `role: "arm"`（`ModuleRole::ARM`）。`decode_arm`（`t: "arm"`。`out` の欠け・型違いは `null`）・`decode_arm_confirm`（`t: "arm_confirm"`・`stop`）。`state.arm` の 4 つの欄を中身つきで出す（-protocol-arm §7 の表）
  - `lift_controller`: `role: arm` の接続は 1 本だけ（新しい `arm` の `hello` が来たら古い方の接続番号を返して閉じさせる。最後の `out` と受けた時刻を引き継ぐ。-protocol-arm §2.2）。`operator` は `auto`・`ceiling_sensor` は `false` に固定。持ち主になったら `owner: arm`・`owner_name` は接続の名前。`arm` を受けた時刻と `out` を持ち、`LIFT_ARM_LINK_TIMEOUT_MS` で通信できないとみなす。**#4e を判定の先頭に置く**（持ち主・向きに関わらず止める。`ARM_LINK`。原点の前の下降・物理ボタンも止める）。`arm_out_latched` を持ち、立てる・下ろすを -protocol-arm §5 のとおりにする。**NVS に書く要求を `main.cpp` に返し、書けたと知らされてから `state.arm.out` に出す**。書けなければ #4e と同じに止める。確認の番号 `arm_stop` と `on_arm_confirm`（`/ws/ui` の接続からだけ・番号が合うときだけ）
  - `src/main.cpp`: 起動時に NVS（`LIFT_NVS_NAMESPACE` の鍵 `kArmLatchNvsKey`）から `arm_out_latched` を読み、`LiftController` に渡す。書く要求が来たら書いて結果を返す（`loop()` の中で。WS のタスクから書かない）。`/ws/module` の `arm_confirm` は捨てる
  - `lift_core_version` を上げる。-names.md の `LIFT_STATE_TEXT_MAX` を測り直す
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`-e esp32dev_manual` が成功。**次の変異がそれぞれ赤になる**（※ は `LiftController` と偽 HAL を通した試験で縛る。純関数の試験だけで済ませない）
  1. ※ #4e で下降を止めない（上昇だけ止める）
  2. ※ #4e が原点の前の下降より後に効く（高さが読めない間の下降が #4e で止まらない）
  3. ※ #4e で物理ボタンの操作を止めない
  4. ※ 最後に `out: false` と知っていて通信が切れたのに止める
  5. ※ `out: null` を `false` と同じに扱う（`null` を受けたあと通信が切れても止めない）
  6. ※ 通信できているかを接続が開いているかだけで見る（`arm` が来なくなっても、接続が開いていれば止めない）
  7. ※ 起動したとき `arm_out_latched` が立っているのに、`arm` を受ける前に動かせる
  8. ※ NVS に書けたと知らされる前に `state.arm.out` を `true` にする
  9. ※ NVS に書けなかったのに止めない
  10. ※ 接続が閉じた・時間切れで `arm_out_latched` を下ろす
  11. ※ `/ws/module` から来た `arm_confirm` で解く
  12. ※ 番号の合わない `arm_confirm` で解く（止め直したあと、前の番号の確認が遅れて届く）
  13. ※ 確認で答えたあと `arm_out_latched` を下ろさない・`attached` を `null` に戻さない
  14. ※ `arm` を受けても #4e が解けない（通信が戻ったら確認なしで動かせる）
  15. ※ アームの接続を置き換えた瞬間を通信断とみなす（新しい接続がすぐ `arm` を送っても止まる）
  16. ※ `role: arm` 以外の接続から来た `arm` を受ける
  17. ※ アームの制御器の上昇に天井の判定が効かない（カメラモジュールの値で止まらない）
  18. ※ アームの制御器が持ち主のとき `owner` が `arm`・`owner_name` が `fk-arm` にならない
  19. `main.cpp` が起動時に NVS の値を `LiftController` に渡さない（**native で縛れないので、管理担当が実機で確かめる**: 腕を出した状態で電源を入れ直すと動かない）
- **実機で管理担当が確かめる**（`WP-LIFTUI-06` と揃えて）: `lift_probe`（`--role arm`）で `out: true` を送ってから止める → 1 秒ほどで上げ下げとも止まり、昇降部の画面に確認ダイアログ／答えると動く／もう一度 `out: true` を送ったまま昇降部の電源を入れ直す → 原点の前の下降も物理ボタンも止まる／`out: false` を送ると解けて、次の再起動では止まらない

### `WP-LIFTUI-06` 昇降部の画面・偽の昇降部・`lift_probe` に測定機構の確認

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §0.1・§0.2（確認ダイアログの行）・§1.6（測定操作中・原点の前に腕が出ている）、[-protocol-arm.md](DetailedDesign-protocol-arm.md) §4・§6・§7・§8
- 作るもの:
  - 昇降部の画面 `firmware/lift/web/app.js`・`index.html`・`style.css`: **`state.arm.confirm` が番号のとき確認ダイアログを出す**（「測定機構を取り外した、または腕の安全を確かめた」に答えるボタンが `{"t":"arm_confirm","stop":<番号>}` を送る）。`confirm` が `null` になったら消す（通信が戻ったとき・別の端末が答えたとき）。測定機構の表示（付いているとみなしているか・通信・確認待ち）。止めた理由 `ARM_LINK` の文言。**原点の前に腕が出ている警告**（`height_ok: false` かつ `arm.link: true`・`arm.out: true`。止めない）。純関数の試験・スクロール検査（ダイアログを出した状態も）
  - 偽の昇降部 `tools/fake_lift_server.py`: `role: arm`・`arm`・`arm_confirm`・時間切れ・#4e・覚えておくこと（ファイルに残さずプロセスの中でよい。`POST /api/fake` で「再起動したことにする」を足す）を `WP-LIFT-18` と同じ判定で
  - `tools/lift_probe.py`: `--role arm` と `--arm-out true|false|null`（`arm` を 100 ms ごとに送る）
  - **`docs/使い方.md`** の昇降部の画面の節（確認ダイアログが出たときにどうするか。腕を見て安全を確かめてから答える）
- 受け入れ: `.venv/bin/python -m pytest tools/tests`・`node firmware/lift/web/tests/web.test.js`・スクロール検査が成功。**次の変異がそれぞれ赤になる**
  1. ダイアログのボタンが `stop` を載せない・前の番号を載せる
  2. `confirm` が `null` になってもダイアログが残る
  3. 原点の前の警告を `arm.out` の `null` で出す・`arm.link` が `false` のときに出す
  4. 偽の昇降部が #4e で下降を止めない
  5. 偽の昇降部が `/ws/module` の `arm_confirm` で解く
  6. `lift_probe --arm-out` の値が `arm` に載らない

### `WP-CAM-15` カメラモジュールの画面に測定機構の #4e

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §0.2（確認ダイアログの行の「カメラモジュールの画面には…」）・§1.6、[-protocol-arm.md](DetailedDesign-protocol-arm.md) §7・§8
- 作るもの:
  - 画面 `camera/web/app.js`: 止めた理由 `ARM_LINK` のとき「測定機構と通信できません。昇降部の画面で確認してください」（確認はここではできない。ボタンを出さない）。持ち主が `arm` のとき `busy_label`（無ければ「アームの制御器」）。**原点の前に腕が出ている警告**（昇降部の画面と同じ条件）。純関数の試験
  - `camera/hve_camera/control.py`: `state.lift` に `arm` をそのまま載せているか確かめ、足りなければ足す
  - 偽の昇降部 `camera/hve_camera/hw/fake_lift.py`: `ARM_LINK` の `reason` と `arm` の欄を `POST /api/fake` で出せる
  - **`docs/使い方.md`** のカメラモジュールの画面の節（`ARM_LINK` が出たら昇降部の画面を開く）
- 受け入れ: `.venv38/bin/python -m pytest camera/tests`・`node --test camera/web/tests/web.test.js`・スクロール検査が成功。**次の変異がそれぞれ赤になる**
  1. `ARM_LINK` で「昇降部の画面で確認してください」を出さない
  2. カメラモジュールの画面に確認のボタンを出す（`arm_confirm` を送る）
  3. 原点の前の警告を `arm.link` が `false` のときに出す

### `WP-CAM-16` ピッチの遊びの片寄せ

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.3.1、[-protocol-ss.md](DetailedDesign-protocol-ss.md) §2.1（着いた）・§3（`X-Still-Ms`）、[-power.md](DetailedDesign-power.md)（省電力から戻る）、spec [Spec-ui.md](../spec/Spec-ui.md) §1.3
- 作るもの: `camera/hve_camera/` に片寄せの状態機械（純関数か小さなクラス）・`control.py`（画面のボタンと `set_pitch_target` の両方をそこへ通す。報告する目標角と指令を分ける。指令が変わるたびに `mark_motion`）・`module_port.py`（ピッチの着いた判定を待ち時間のあとに）・起動・UNO の再起動（`yaw_epoch`）・省電力から戻ったときの片寄せ・`params.toml`（4 つの名前を足し `provisional` へ）・[-names.md](DetailedDesign-names.md) §5・偽物のモード
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` が通る。**偽の UNO（`fake_hw`）に送られたピッチの指令の列を記録し、通しの試験で縛る。**次の変異がそれぞれ赤（呼び出し側で縛る）:
  1. `aim` が片寄せを通らない（目標角をそのまま出す）
  2. 画面のボタンを離しても片寄せしない
  3. 押している間に片寄せする（毎周期行き過ぎる）
  4. 戻りの待ち時間の前に `ARRIVED` にする
  5. 行き過ぎ点・戻りで `mark_motion` しない
  6. 起動・UNO の再起動・省電力から戻ったときに片寄せしない（3 つ別々）
  7. 行き過ぎ点を範囲に丸めない
  8. `state.pitch_deg` に行き過ぎ点を出す

### `WP-LIFT-19` 速さの制御の刻み・ずらし窓・係数（昇降部のファーム）

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.1.2（全部）・§4.1 の #8a、[-names.md](DetailedDesign-names.md) §5.1 の `LIFT_DUTY_ABS_MAX_PERMILLE`・`PWM_RESOLUTION`・`LIFT_SPEED_ABS_MAX_MM_S`・`LIFT_SPEED_KP`／`KI`
- 作るもの（この順で。**刻みとずらし窓を先に入れ、係数はそのあと**）:
  1. ‰: `lift_decide.h` に `LIFT_DUTY_ABS_MAX_PERMILLE`。`SpeedLoop::update` は ‰ を返す（上限は `max_pct × 10`。積分の止め方は今までどおり上限と 0 で）。`LiftHal::motor_set`・偽 HAL・`hal_esp32`・`last_duty_`・`motor_duty_to_pwm`（‰ を受け、`LIFT_DUTY_ABS_MAX_PERMILLE` で割る。0 以下は必ず 0）を ‰ に。`state.duty` は ‰ を四捨五入した整数 %。組み立て用ファーム（`MANUAL_DUTY_PCT` は % のまま、渡すところで ×10）
  2. PWM: `config.h` の `PWM_RESOLUTION` を 10。**`hal_esp32.cpp` の `static_cast<uint8_t>(...)` を外す**（10 bit の値の上の桁が切れ、26 % が 10/1023 になって回らない）
  3. ずらし窓: `LiftController` の速さの測り方を §4.1.2 の「測った速さ」の行のとおりに（記録の数は `LIFT_SPEED_WINDOW_MS / LIFT_SPEED_CTRL_MS + 1` 程度の固定長。`loop` が詰まって周期が延びても、`LIFT_SPEED_WINDOW_MS` 以上前の記録のうちいちばん新しいものを使う）。#8a・#8 は今までどおり測った速さを使わない
  4. 係数: `LIFT_SPEED_KP` 0.04・`LIFT_SPEED_KI` 0.5（仮）
  5. 速さの上限: `LIFT_SPEED_ABS_MAX_MM_S` を 250（仮。限界を測るため）。`tools/lift_probe.py` の `clamp_speed` も 250 に（定数にしてテストで縛る）。画面・カメラモジュール・設定の既定値は**変えない**
  6. `lift_core_version` を上げる。**`docs/使い方.md`** に変わる操作はない（`lift_probe` の速さの上限だけ書いてあれば直す）
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`pio run -d firmware/lift -e esp32dev_manual`・`.venv/bin/python -m pytest tools/tests` が通る。次の変異がそれぞれ赤（**`LiftController` を偽 HAL で回し、`motor_set` に渡った値で縛る**。`SpeedLoop` の単体だけで縛らない）:
  1. `SpeedLoop` の上限を `max_pct` のまま（×10 しない）で比べる（50 % の上限が 5 % になる）
  2. `SpeedLoop` が ‰ でなく % を返す（出力が 1/10。または刻みが 10 ‰ 単位になる。目標と前向きから 0.1 % 単位の値〈例 FF だけで 6.6 %＝66 ‰〉が出ることで縛る）
  3. `motor_duty_to_pwm` が `LIFT_DUTY_ABS_MAX_PCT`（100）で割る（10 bit で 50 % が最大を超える）
  4. `motor_duty_to_pwm` が 0 ‰ で 0 以外を返す
  5. `state.duty` に ‰ をそのまま出す
  6. ずらし窓をブロック窓に戻す（偽 HAL で数を一定の速さで進め、窓の途中で速さを変えたとき、測った速さ〈`state.speed_meas`〉が `LIFT_SPEED_CTRL_MS` ごとに変わることで縛る）
  7. ずらし窓が `LIFT_SPEED_WINDOW_MS` より短い記録との差を使う（周期が詰まったときに窓が縮む）
  8. 止まった・向きが替わったときに窓の記録を捨てない、または捨てすぎて #8a の判定が変わる（今までの試験が赤になることで足りる）
  9. `LIFT_SPEED_ABS_MAX_MM_S` を 100 に戻す（`hold` の `speed` 200 が 200 のまま `SpeedLoop` に渡ることで縛る）
- **native で縛れないもの**（管理担当が目と実機で見る）: `hal_esp32.cpp` の 8 bit への切り詰め・`ledcSetup` の分解能・組み立て用ファームの ×10
- **実機で管理担当が確かめる**: 30 mm/s の上昇・下降で、デューティが整数 % の間を往復しないか（`state.duty` は % なので、揺れは `speed_meas` で見る）・下降の揺れが前より小さいか／目標 250 mm/s・出力の上限 50 % で、上昇・下降それぞれデューティが 50 % に張りついたときの `speed_meas` の頭打ち（＝昇降機の限界）。**下降は下端の行き過ぎと、軽い状態でロープがたるむこと（2026-10-28 に表示 −230 mm）に気をつけ、短い区間で測る**。`MAX_RUN` は目標の速さで数えるので、目標 250 では全行程の途中で止まりうる（止まる側なのでよい）

### `WP-LIFT-20` 昇降の速さの範囲 0〜255・既定 {10, 200, 100}

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §2 の速度の行、[-names.md](DetailedDesign-names.md) §5.1 の `LIFT_SPEED_ABS_MAX_MM_S`・「昇降の設定の既定値」、[-protocol.md](DetailedDesign-protocol.md) §3（設定の検証）
- 作るもの（値を揃える。**同じ値を 2 か所以上に直書きしているので、全部探して直す**。`grep -rn` で `100`・`60`・`30` の昇降の速さを洗う。ピッチ・ヨー・`motor_max_pct`〈`abs_high: 100` は出力の上限 %〉は**変えない**）:
  - ファーム: `lift_decide.h` の `LIFT_SPEED_ABS_MAX_MM_S` を 255・`lift_settings.h` の既定を `{10, 200, 100}`・`lift_core_version` を上げる
  - 昇降部の画面: `firmware/lift/web/app.js` の `lift_up`・`lift_down` の `abs_high` を 255
  - カメラモジュール: `camera/hve_camera/settings.py` の `_LIFT_SPEED_ABS_MAX_MM_S` を 255・既定を `{10, 200, 100}`・`camera/hve_camera/hw/fake_lift.py` の上限を 255・`camera/web/settings.js` の `abs_high` を 255
  - 道具: `tools/fake_lift_server.py`（上限・既定）・`tools/lift_probe.py` の `LIFT_SPEED_ABS_MAX_MM_S` を 255
  - **`docs/使い方.md`**: 速さの範囲・既定値が書いてあれば直す
  - 試験の固定値（`{min: 10, max: 60, init: 30}` などの例の値）は、既定値を確かめている試験だけ直す（ただの例の値は直さなくてよい）
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`.venv38/bin/python -m pytest camera/tests`・`.venv/bin/python -m pytest tools/tests`・`node --test firmware/lift/web/tests/web.test.js camera/web/tests/web.test.js` が通る。次の変異がそれぞれ赤:
  1. ファームの `LIFT_SPEED_ABS_MAX_MM_S` を 250 に戻す（設定の検証が 255 を通さない・`hold` の 255 が 250 に丸まる）
  2. ファームの既定を `{10, 60, 30}` に戻す
  3. `camera/hve_camera/settings.py` の上限を 100 に戻す（255 の設定を検証で落とす）
  4. カメラモジュールの既定を戻す
  5. `firmware/lift/web/app.js`・`camera/web/settings.js` の `abs_high` を 100 に戻す（それぞれ）
  6. `tools/fake_lift_server.py` の上限・既定を戻す
- **実機で管理担当が確かめる**: 昇降部の画面とカメラモジュールの画面で、上限 255 を保存できる・256 は断られる／スライダーで 200 mm/s を出せる

### `WP-LIFT-21` 上限に当たったときの積分・前向きの下駄（昇降部のファーム）

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.1.2 の「出力」「積分の扱い」、[-names.md](DetailedDesign-names.md) §5.1 の `LIFT_FF_*`
- 背景（2026-11-19 の実機）: 上昇 200 mm/s・上限 50 % で、前向き（0.4 × 200 = 80 %）だけで上限を超え、積分が両向きとも止まっていたので、出力が 50 % に張りついたまま 260〜280 mm/s で走った
- 作るもの:
  1. `SpeedLoop::update`: 上限に当たっているときは、偏差が負（速すぎ）なら積分を進める。0 に当たっているときは、偏差が正（遅すぎ）なら積分を進める。それ以外（丸めを深くする向き）は今までどおり進めない。出力は今までどおり 0〜上限に丸める
  2. 前向き: `LIFT_FF_UP_OFFSET_PCT` 10・`LIFT_FF_DOWN_OFFSET_PCT` 3 を足し、傾きを `LIFT_FF_UP_PCT_PER_MM_S` 0.15・`LIFT_FF_DOWN_PCT_PER_MM_S` 0.135 に。`前向き = 下駄 ＋ 傾き × 目標`（目標が 0 以下なら 0）
  3. 既存の試験の期待値（`settled_permille_26()` など）は定数から求める形のまま直す。`lift_core_version` を上げる
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev` が通る。次の変異がそれぞれ赤（**`LiftController` を偽 HAL で回し、`motor_set` に渡った値で縛る**）:
  1. 上限に当たっているとき積分を両向きとも止める（今の作り）: 上限 50 %・目標 200 mm/s で、測った速さを 270 mm/s で回し続けると、`motor_set` の値が数秒以内に上限より下がることで縛る
  2. 上限に当たっているとき、偏差が正（遅すぎ）でも積分を進める（積分が溜まり続け、遅すぎが解けたあとに上限から下がるのが遅れる。測った速さを遅いまま回したあと目標に揃えて、出力がすぐ上限から下がることで縛る）
  3. 0 に当たっているときの扱いを同じく両向きで止める・両向きで進める（それぞれ）
  4. 下駄を足さない（上下それぞれ）
  5. 上昇と下降の下駄・傾きを取り違える
  6. 目標 0 でも下駄を出す
- **実機で管理担当が確かめる**: 上限 50 %・上昇 200 mm/s で `speed_meas` が 200 付近に収まり、`duty` が 50 に張りつかない／下降 30・100・200 mm/s の揺れ（標準偏差）が前と比べて悪くならない

### `WP-LIFTUI-07` 昇降部の画面に「目標の高さへ」「下端へ」

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §0.1・§0.2・§1.7、[-protocol.md](DetailedDesign-protocol.md) §2.1・§4.1、[-protocol-modules.md](DetailedDesign-protocol-modules.md) §2.2・§3（`goto`）
- 作るもの:
  - 画面 `firmware/lift/web/`（`index.html`・`app.js`・`style.css`）: `reasonText` に `ARRIVED`・`TARGET_RANGE`・`PREEMPTED` の文言を足す（今は無い）。高さの入力欄（mm の整数）・「目標の高さへ」「下端へ」・動いている間の「停止」。§4.1 のやめる条件を**純関数**（例 `gotoMessage`・`gotoSpeed`・`gotoFinished`・`bottomFinished`）にし、タイマーの処理はそれを呼ぶだけにする。高さが読めない間は「目標の高さへ」を薄く、下端なら「下端へ」を薄く。着いた・着かなかった（理由）を出す。`ui_goto_grace_ms` は `app.js` の定数
  - 偽の昇降部 `tools/fake_lift_server.py`: `/ws/ui` の `goto` を受けるか確かめ、受けなければ足す（ファームと同じ）
  - **`docs/使い方.md`** の昇降部の画面の節
- 受け入れ: `node --test firmware/lift/web/tests/web.test.js`・`.venv/bin/python -m pytest tools/tests`・スクロール検査（`firmware/lift/web/tests/` の検査）・`browser_paths.js`（偽の昇降部に対して「目標の高さへ」で着いて送るのをやめる・「下端へ」で下端に着いてやめる・途中で「停止」）が通る。**次の変異がそれぞれ赤**（**タイマーの呼び出し側で縛る**。純関数だけで縛らない。`browser_paths.js` か、タイマーを偽にした試験で）:
  1. 着いたあとも `goto` を送り続ける
  2. 下端に着いたあとも下降を送り続ける
  3. `goto` の `press` を押し始めで増やさない
  4. 目標がいまより下なのに上昇のスライダーの速さを使う
  5. 「停止」で `release` を送らない
  6. 下端へで、昇降部が止まった（`dir` が `stop`）のを見てもやめない
  7. 高さが読めない間に「目標の高さへ」を押せる
  8. WS が切れても移動中のままにする（繋ぎ直したら送り直して動き出す）
  9. 下端へで、`state.owner` が `ui` でなくなってもやめない（物理ボタン・上部モジュールに取られても「移動中」のまま）

### `WP-CAM-17` カメラモジュールに「目標の高さへ」「下端へ」

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §0.1・§1.6・§1.7・§4（モックアップ）、[-protocol.md](DetailedDesign-protocol.md) §4・§4.1、[-protocol-modules.md](DetailedDesign-protocol-modules.md) §2.2・§3
- 作るもの:
  - `camera/hve_camera/lift_link.py`: `send_goto(press, target_mm, speed, ceiling…)`（天井の形は `send_hold` と同じ `_ceiling_body`）
  - `camera/hve_camera/control.py`: `lift_goto` を持ち主の規則に載せる（`hold` と同じ・`press` の増やし方・途切れ）。`_step_lift` で `goto` か下降の `hold` を送る。終わった `id` を覚えて送らない。`state.lift_goto` を作る（§4.1 の表）。`params.toml` に `lift_goto_grace_ms`（`provisional` へ）
  - `camera/hve_camera/app.py`: WS の種類に `lift_goto`（`touch()` に数える）
  - 偽の昇降部 `camera/hve_camera/hw/fake_lift.py`: `goto` を受けて目標まで動かし `state.goto` を返す（`tools/fake_lift_server.py` と同じ振る舞い）
  - 画面 `camera/web/`（`index.html`・`app.js`・`style.css`）: `reasonText` に `ARRIVED`・`TARGET_RANGE`・`PREEMPTED` の文言を足す。`WP-LIFTUI-07` と同じ部品・同じやめる条件（`state.lift_goto` の `id` で見る）。純関数の試験
  - **モックアップ** `docs/plan/spec/mockup/index.html`（spec §4「片方を直したらもう片方も直す」）と、その `check_noscroll.js` が通ること
  - **`docs/使い方.md`** のカメラモジュールの画面の節
- 受け入れ: `.venv38/bin/python -m pytest camera/tests`・`node --test camera/web/tests/web.test.js`・`camera/web/tests/check_noscroll_web.js`・`node docs/plan/spec/mockup/check_noscroll.js docs/plan/spec/mockup/index.html`・`camera/web/tests/browser_paths.js`（偽物のモードで「目標の高さへ」で着いてやめる・「下端へ」・途中で別の画面が `hold` して取って代わる）が通る。**次の変異がそれぞれ赤**（**`Control` を偽の `LiftPort` で回し、送られた命令の列で縛る**。純関数だけで縛らない）:
  1. 昇降部へ送る `goto` に天井を載せない
  2. 新しい `id` で `press` を増やさない
  3. 着いた `id` が来ても `goto` を送る（終わった `id` を覚えない）
  4. `lift_goto` が途切れても `goto` を送り続ける（`hold_timeout_ms`）
  5. `mode: bottom` で下端に着いても下降を送り続ける
  6. 別の画面の `hold` に替わっても、前の `lift_goto` を `PREEMPTED` にしない
  7. 画面が `state.lift_goto.id` が自分のものでなくなってもやめない
  8. `lift_goto` を `touch()` に数えない
  9. 昇降部と繋ぎ直したあと、前の `id` の `goto`／`hold` を送る（偽の `LiftPort` の接続を切り替えて縛る）
  10. `hold_timeout_ms` で途切れたあと、同じ `id` が届いたら再開する
  11. `mode: bottom` で、昇降部の `owner_name` が `module_name` でなくなっても `PREEMPTED` にしない

### `WP-CAM-18` カメラモジュールの偽物のモードを外とつなぐ

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.3・§4.6・§4.8、[-names.md](DetailedDesign-names.md) §4（`POST /api/fake`）、[-protocol-ss.md](DetailedDesign-protocol-ss.md) §3（`state` の欄）
- 作るもの:
  - `camera/hve_camera/__main__.py`: `--lift HOST:PORT`（`--fake` と一緒のときだけ。形が違う・`--fake` なしは argparse の誤りで起動しない）。ハードウェアは `FakeHardware`、昇降部は `LiftLink`（`params` の `lift_host`・`lift_port` を上書き。電源・設定の保存先は今の偽物のモードのまま）。**`main()` の組み立てを試験から呼べる関数に分ける**（例 `build_runtime(args, params, clock)` が `hw`・`lift`・`params` などを返す。`web.run_app` は呼ばない）
  - `camera/hve_camera/hw/fake_hw.py`: `set_steady_ceiling(status, distance_mm=None, until_ms=None)`。`until_ms` を過ぎたら `read_ceiling()` は `None`
  - `camera/hve_camera/app.py`: `_apply_fake_ceiling` に `steady`（真偽値。真なら `until_ms = 今 + ceiling_read_stale_ms` で `set_steady_ceiling`。真偽値でなければ 400）。`_apply_fake` に `yaw_zero`（`true` だけ。画面の WS の `yaw_zero` と**同じ関数**を呼ぶように切り出す。累計が無ければ理由つき 400）
  - **`docs/使い方.md`** の偽物のモードの節（`--lift`・`steady`・`yaw_zero`）
- 受け入れ: `.venv38/bin/python -m pytest camera/tests`（Windows では CLAUDE.md の「環境の癖」の除外と `main` との比較。`test_server.py` は WSL）。**次の変異がそれぞれ赤**（**呼び出し側で縛る**: `build_runtime` の戻り・`POST /api/fake` を通したアプリ・`LiftLink` に送られた天井）:
  1. `--lift` を付けても中の `FakeLift` を使う
  2. `--lift` で `lift_port` を上書きしない（設定 API の取り先が違う）
  3. `--fake` なしの `--lift` で起動する
  4. `steady` の読み値が期限を過ぎても返り続ける
  5. `steady` の POST で期限を延ばさない（2 回目の POST のあとも最初の期限で切れる）
  6. 期限が切れてから `ceiling_read_stale_ms` を過ぎても、昇降部へ送る天井が `READ_ERROR` にならない（偽の昇降部の口に送られた `ceiling` で縛る）
  7. `steady` なしの `ceiling` が 1 回分でなくなる
  8. 起動時の `FAKE_CEILING_MM` に期限が付く
  9. `yaw_zero` で原点を合わせない／ss の持ち主を `PREEMPTED` にしない／`mark_motion` を呼ばない（3 件）
  10. `yaw_zero: false` や文字列を受け付ける

### `WP-VIDEO-06` `hve_video` の偽物のモードに `--frame-url`

- 読む節: [DetailedDesign.md](DetailedDesign.md) §4.4・§4.8、[-names.md](DetailedDesign-names.md) §4
- 作るもの:
  - `camera/hve_video/sources.py`: `UrlFrameSource`（`MjpegPipeSource` と同じ口: `read`・`latest_jpeg_stamped`・`wait_latest_jpeg_stamped`・`set_capture` などパイプラインが呼ぶもの全部）。読み取りスレッドで `urllib.request` により `GET`（**Python 3.8・依存を増やさない**）。§4.8 の表（重ねない・間隔・**時刻は要求を出した時刻**・上限・失敗のとき前の 1 枚と時刻を残す・取り込みを止めている間は要求しない・失敗の記録は続くあいだ 1 回）。時計と取得の関数は差し替えられるようにする（試験用）
  - `open_source(..., frame_url=None)`・`camera/hve_video/__main__.py` の `--frame-url`（`--fake` なしは起動しない）
  - `camera/config/params.toml`・`hve_camera/params.py` の一覧に `video_frame_url_timeout_ms`（5000・仮）
  - **`docs/使い方.md`** の偽物のモードの節
- 受け入れ: `.venv38/bin/python -m pytest camera/tests`（同上。**`/snapshot` の `X-Frame-Age-Ms` まで通す試験は `test_server.py` に置き、WSL で回す**）。試験は手元に立てた HTTP サーバ（遅らせる・200 以外・壊れた本体を返せる）か差し替えた取得関数で。**次の変異がそれぞれ赤**:
  1. 前の要求が終わる前に次を出す（同時に 2 本以上）
  2. 1 枚の時刻を返ってきた時刻にする
  3. 上限より短い遅れ（例 2 s）を失敗にする
  4. 上限を超えても待ち続ける
  5. 失敗した回に時刻だけ新しくする（古さが伸びない）
  6. 200 以外・展開できない本体を 1 枚にする
  7. `set_capture(False)` の間も要求を出す
  8. `--fake` なしの `--frame-url` で起動する
  9. `/snapshot` の `X-Frame-Age-Ms` が要求の時刻から数えていない（`create_app` を通して縛る）

### `WP-LIFTUI-08` 偽の昇降部が下端を自分で立てる

- 背景（2026-11-24 fk-system の申し送り）: `tools/fake_lift_server.py` は高さを 0 で止めるが `bottom` を立てない（`POST /api/fake` でしか変わらない）。fk は下端に着いたかを `state.bottom` で見る（protocol-modules §2.1）ので、偽物を相手に下げ終われない。カメラモジュールの `camera/hve_camera/hw/fake_lift.py` は高さがマイナスまで下がり、`bottom` も立たない
- 読む節: spec [Spec-safety.md](../spec/Spec-safety.md) §1.2（高さの原点は下端のリミットスイッチ）・§2 の下端の行、[-protocol.md](DetailedDesign-protocol.md) §2.2（`bottom`・`homed`・`height_ok`）、[-names.md](DetailedDesign-names.md) §4 の `POST /api/fake` の段落
- 作るもの（2 つの偽物で同じ振る舞いにする）:
  - 下降で高さが 0 以下になったら、高さを 0 に丸め、`bottom` を真にし、次の周期から下降は `BOTTOM` で止める（今の `bottom` のときの止め方をそのまま使う）。原点を取ったことにする（`homed`・`height_ok` を真。実物は下端で原点を取る）
  - 上昇で高さが 0 より上になったら `bottom` を偽にする
  - `POST /api/fake` の `bottom`・`height_mm` は今までどおり効く（裏口で立てた `bottom` を、動いていない間に勝手に戻さない。直すのは動いて高さが変わったときだけ）
  - 偽物の冒頭の説明（docstring）と、`docs/使い方.md` に偽物の下端の扱いが書いてあれば直す
- 受け入れ: `.venv/bin/python -m pytest tools/tests`・`.venv38/bin/python -m pytest camera/tests`・`node firmware/lift/web/tests/browser_paths.js`（4 は前から落ちる）・`camera/web/tests/browser_paths.js`（3・9 は前から落ちる）が、新しい落ちなしで通る。次の変異がそれぞれ赤（**`hold` の下降を送り続けて `state` を読む試験で縛る**。2 つの偽物それぞれで）:
  1. 0 に着いても `bottom` を立てない
  2. `bottom` が立っても下降を止めない（`BOTTOM` にならない）
  3. 0 に丸めない（マイナスになる。カメラの偽物）
  4. 上昇で 0 を離れても `bottom` を下ろさない
  5. 動いていない間に、裏口で立てた `bottom` を高さから計算し直して消す

### `WP-IO-05` UNO にヨーの原点取りの白線

- 読む節: [-yaw-home.md](DetailedDesign-yaw-home.md) §1・§2・§6、[-protocol.md](DetailedDesign-protocol.md) §5、[-hardware.md](DetailedDesign-hardware.md) §2.2
- 作るもの: `io_core/yaw_line.{h,cpp}`（`YawLine`: 白さ・ヒステリシス・端と端の累計・起動直後は端にしない。Arduino.h を include しない）・`io_codec`（`Y` 行に `wl`・`raw`、`format_w_line`）・`IoController::format_y` の引数（`wl`・`raw` を受ける）・`main.cpp`（`loop()` のたびに A0 を読み、端なら `W` をすぐ送る。`Y` は今の周期のまま）・`config.h`（`YAW_LINE_*`）・`io_core_version` を上げる・`test/` に `YawLine` と行の試験
- 受け入れ: `pio test -d firmware/cam_io -e native`・`pio run -d firmware/cam_io -e uno` が通る。次の変異がそれぞれ赤:
  1. ヒステリシスを無くす（`ON` だけで両方向を判定）
  2. `YAW_LINE_WHITE_HIGH` を無視する
  3. 起動直後の最初の読みで端を出す
  4. 端の累計に、端の前の呼び出しの累計を使う
  5. `W` の `wl` を逆にする／`Y` に `wl`・`raw` を載せない
  6. 最長の `Y`（`Y 4294967295 -2147483648 1 1023`）が `IO_LINE_MAX` で切られる（作れない）

### `WP-CAM-19` カメラモジュールがヨーの原点を自分で取る

- 読む節: [-yaw-home.md](DetailedDesign-yaw-home.md) 全部、[-protocol-ss.md](DetailedDesign-protocol-ss.md) §2.1・§3・§5、[-power.md](DetailedDesign-power.md) §5（`touch()`）、[DetailedDesign.md](DetailedDesign.md) §4.8（偽物の裏口）
- 作るもの: `uno_link.py`（`Y` の 3 欄・5 欄と `W` を読む）・`hw/base.py`・`hw/uno_hw.py`（`yaw_line()`・`take_yaw_line_edges()`。`B` で端を捨てる）・`hw/fake_hw.py`（偽の白線。§5）・`yaw_home.py`（`YawHome`: 組・幅・中間・補正・状態。時刻・入力を引数で受ける純粋な形にする）・`aim.py`（`YawTracker.set_origin_hs`・原点を捨てる）・`control.py`（`_step_axes` の優先に原点探しを入れる。探す指令で `touch()` しない・`mark_motion` する）・`app.py`（画面の WS の `yaw_rehome`。`yaw_zero` は画面の WS から外し `POST /api/fake` に残す・`state` に `yaw_home`・`yaw_home_shift_deg`・`yaw_line`・`yaw_line_raw`）・`module_port.py`（`/ws/module` の `state` に `yaw_home`・`yaw_home_shift_deg`）・`params.toml`（`yaw_home_*`。仮のものは `provisional` へ）・-names.md は済み
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` が通る。**偽の UNO（`fake_hw`）で、起動してから自分で回って `yaw_home: DONE`・`yaw_deg` が白線の中間で 0（`aim_yaw_tol_deg` 以内）になるまでを通しの試験で確かめる。**次の変異がそれぞれ赤（**呼び出し側で縛る**。`YawHome` の単体だけで縛らない）:
  1. 中間でなく入った端を原点にする
  2. 幅の確かめをしない（白線の上で引き返した組で原点を置く）
  3. 画面がヨーを押しても探す指令が勝つ（画面の指令が `fake_hw` に届かない）
  4. 操作が終わっても探し直さない／`yaw_home_resume_ms` を待たない
  5. 省電力の間も探す
  6. `yaw_home_max_travel_deg` を超えても止めない／`FAILED` から自分で探し直す
  7. `DONE` のあと白線を通っても置き直さない
  8. UNO の再起動（`yaw_epoch`）で探し直さない
  9. `W` を取りこぼしたとき（`Y` の `wl` と食い違う）に古い入った端で組を作る
  10. 探す指令で `touch()` する／`mark_motion` しない
  11. `yaw_rehome` で原点を捨てない・ss を `PREEMPTED` にしない／`/ws/module` から受け付ける
  12. 3 欄の `Y` で探し始める（`NO_SENSOR` にしない）

### `WP-UI-07` 「ヨーの原点を取り直す」ボタンと原点取りの表示

- 読む節: [-yaw-home.md](DetailedDesign-yaw-home.md) §4・§6、spec [Spec-ui.md](../spec/Spec-ui.md) §1.4
- 作るもの: `camera/web/app.js`（「機体の前を 0° に」ボタンを「ヨーの原点を取り直す」に置き換え、`yaw_rehome` を送る・`state.yaw_home` が `SEARCHING`・`PAUSED` なら「原点を探しています」、`FAILED` なら「原点が見つからない（取り直しで探し直す）」、`NO_SENSOR` なら「原点のセンサが読めない」を出す・`yaw_line`・`yaw_line_raw` を設定画面か状態の欄に出す）・`index.html`・`style.css`・spec のモックアップ（[mockup/index.html](../spec/mockup/index.html)）・**`docs/使い方.md`**（ボタンの使い方と「起動するとヨーが自分で回って原点を取る」・偽物の裏口 `yaw_zero` は残る）
- 受け入れ: `node --test camera/web/tests/web.test.js`・スクロール検査・`browser_paths.js` が、`main` で前から落ちるもの以外は通る。**変異**: ボタンで `yaw_rehome` を送らない（`yaw_zero` のまま）／`SEARCHING` で表示を出さない／`FAILED` を `SEARCHING` と同じ文言にする → 赤

### `WP-IO-06` UNO が `L` 行でヨーの白線のしきい値を替える

- 読む節: [-yaw-home.md](DetailedDesign-yaw-home.md) §1・§8、[-protocol.md](DetailedDesign-protocol.md) §5
- 作るもの: `io_codec`（`parse_l_line`: `L <on_raw> <off_raw>`。0〜1023 の整数 2 つ・同じ値・範囲外・欄の過不足は読めない）・`YawLine::configure(white_high, on, off)`（しきい値だけ替え、白の状態・`started_` は保つ）・`main.cpp`（`feed_line` で `L` を読んで、`on > off` から向きを決め、白さのしきい値に直して `configure`。M・R の扱いは変えない）・`io_core_version` を上げる・試験
- 受け入れ: `pio test -d firmware/cam_io -e native`・`pio run -d firmware/cam_io -e uno`。変異: 同じ値を受け付ける／`on < off` で向きを逆にしない／白で下がるときに `1023 − 値` にしない／`configure` で白の状態を戻す（替えた瞬間に端が出る）／範囲外を受け付ける → 赤

### `WP-CAM-20` カメラモジュールにヨーの白線のしきい値の設定

- 読む節: [-yaw-home.md](DetailedDesign-yaw-home.md) §8・§6、[-protocol.md](DetailedDesign-protocol.md) §4・§5、[-power.md](DetailedDesign-power.md) §5（`touch()`）
- 作るもの: `settings.py`（`yaw_line` の検証・読み・原子的な保存。**速度の 2 軸の保存と同じファイルで互いに消さない**）・`app.py`（`GET`/`PUT /api/yaw_line`。起動時に読んで `hw` へ）・`hw/base.py`・`hw/uno_hw.py`（`set_yaw_line_thresholds`・送信スレッドで `yaw_line_send_period_ms` ごと・置き換えた直後・`B` を受けた直後に `L`。`R` の間も）・`uno_link.py`（`encode_yaw_line_cmd`）・`hw/fake_hw.py`（覚えるだけ）・`params.toml`
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` が通る。変異（呼び出し側で縛る）: `PUT` が昇降部につながらないと `503` になる／しきい値の保存で速度の設定が消える（逆も）／同じ値を保存する／起動時に保存した値を `hw` へ渡さない／`L` を周期で送らない／`B` のあとすぐ送らない／`PUT` で `touch()` しない → 赤

### `WP-UI-08` 設定画面に白線のセンサの欄

- 読む節: [-yaw-home.md](DetailedDesign-yaw-home.md) §8、spec [Spec-ui.md](../spec/Spec-ui.md) §2.4・§0.1（スクロールさせない）
- 作るもの: `camera/web/settings.js`・`app.js`・`index.html`・`style.css`（設定画面に「ヨーの原点取りのセンサ」: いまの値・白か〈`state` から常に更新〉・2 つの入力欄・この欄だけの保存ボタン〈`PUT /api/yaw_line`。開いたとき `GET` で入れる〉・同じ値・範囲外は保存させず理由を出す）・spec のモックアップ・**`docs/使い方.md`**（感度の合わせ方: 白線の上と外で値を読み、その間に 2 つの値を置く）
- 受け入れ: `node --test camera/web/tests/web.test.js`・`check_noscroll_web.js`・`browser_paths.js` が、`main` で前から落ちるもの（3）以外は通る。変異: 保存ボタンで `PUT /api/yaw_line` を送らない／今の値を更新しない／同じ値で保存できる → 赤

### `WP-LIFT-22` 昇降部の設定に下端でのカメラの高さ

- 読む節: [-ui-th.md](DetailedDesign-ui-th.md) §4・§7、[-protocol.md](DetailedDesign-protocol.md) §3（`ceiling_margin_mm` の欠けてもよい扱い）
- 作るもの: 昇降部のファームの設定（`camera_base_mm` の検証・NVS の読み書き・`GET`/`PUT /api/settings`。`CAMERA_BASE_MM_*`）・`lift_core_version` を上げる・`test/` に試験・偽の昇降部 2 つ（`tools/`）に同じ形・-names.md に名前・-protocol.md §3 に 1 行
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`pio run -d firmware/lift -e esp32dev_manual`・`.venv/bin/python -m pytest tools/tests` が通る。次の変異がそれぞれ赤:
  1. NVS に無いとき全体を既定値にする（`using_defaults` を立てる・速さを戻す）
  2. `PUT` に無いとき 1800 に戻す（今の値を保たない）
  3. 範囲外（-1・5001）・整数でない（`1800.5`・`"1800"`・`true`）を受け付ける
  4. `400` のときにほかの項目を保存する
  5. `GET` に載せない
  6. 偽の昇降部（それぞれ）が保存しない・`GET` で返さない

### `WP-CAM-21` カメラモジュールに `look`・視点リセット・`camera_base_mm` の中継

- 読む節: [-ui-th.md](DetailedDesign-ui-th.md) §2・§3・§4・§7、[-yaw-home.md](DetailedDesign-yaw-home.md) 全部、[-protocol.md](DetailedDesign-protocol.md) §4、[-protocol-ss.md](DetailedDesign-protocol-ss.md)（`aim` と `PREEMPTED`）、[-power.md](DetailedDesign-power.md) §5（`touch()`）、[DetailedDesign.md](DetailedDesign.md) §4.3.1（ピッチの片寄せ）
- 作るもの: `control.py`（`look`・`release_look`・ヨーの優先・ピッチの `ui_follow`／`ui_release`・`state.look`・`state.view_reset`）・`view_reset.py`（`ViewReset`。純粋な形）・`yaw_home.py`（視点リセットから「探す」を始める・止める口。置き直したことを知らせる口）・`app.py`（画面の WS の `look`・`release_look`・`view_reset`。`/ws/module` では受けない。`GET`/`PUT /api/settings` の `camera_base_mm` の中継）・`params.toml`（`view_reset_*`。仮は `provisional`）・-names.md・-protocol.md §4 に 1 行
- 受け入れ: `.venv38/bin/python -m pytest camera/tests` が通る（Windows のときは CLAUDE.md の手順で `test_server.py` を WSL）。**偽の UNO（`fake_hw`）で、ヨー 90° から `view_reset` を送り、白線を通り抜けて `rehomed: true`・ヨーが 0°（`aim_yaw_tol_deg` 以内）・倍率 1・ピッチの目標角 0 になるまでを通しの試験で確かめる。原点の前から押したとき（探して前へ向ける）も通しで。**次の変異がそれぞれ赤（**呼び出し側で縛る**。`ViewReset` の単体だけで縛らない）:
  1. `look` が `hold_timeout_ms` で切れない
  2. `look` の速さを設定の下限に丸める（小さく倒したのに下限で動く）／上限に丸めない
  3. 昇降の `hold` が `look` を消す（両方を同時に効かせない）／`look` が昇降の `hold` を消す
  4. `look` で ss の `aim` を `PREEMPTED` にしない／視点リセットをやめない
  5. `look` のピッチが 0 になっても `ui_release`（片寄せ）しない
  6. 視点リセットが白線を通り抜けずに 0° へ戻る（`PASS` を飛ばす）
  7. `view_reset_pass_max_deg` を越えても `SEARCH` に移らない
  8. 白線の範囲の中から始めたとき、先に外へ出ない（組ができない）
  9. 倍率を 1 にしない／ピッチを 0 にしない
  10. `RETURN` で 0° に止まらない（回り続ける・`DONE` にしない）
  11. `view_reset` を `/ws/module` から受け付ける／`touch()` しない
  12. 昇降の操作・倍率で視点リセットをやめる
  13. `camera_base_mm` を `GET` に載せない／`PUT` で昇降部へ中継しない

### `WP-UI-09` カメラモジュールの画面を th-system に合わせる

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §0.1・§1.4・§1.7・§1.8・§2・spec の [mockup/index.html](../spec/mockup/index.html)、[-ui-th.md](DetailedDesign-ui-th.md) §1・§2・§3・§4・§5・§6
- **実装管理担当が先に作るもの**: `camera/web/index.html`・`style.css`（モックアップの見た目と配置。要素の `id` は [-ui-th.md](DetailedDesign-ui-th.md) §1.3）
- 作るもの（エージェント）: `camera/web/app.js`・`settings.js`（新しい要素へつなぎ直す・固定の大きさの拡大・ヘッダの札と下段〈§1.2〉・トグル〈§1.4〉・スティックと十字・`look`・`view_reset`・床からの高さ・端末ごとの設定・設定の画面）・試験の作り替え（§6）・**`docs/使い方.md`**（画面の見た目・スティック・視点リセット・床からの高さ・設定の区分）。**`index.html`・`style.css` の見た目は変えない**（要素が足りないときは実装管理担当に聞く）
- 受け入れ: `node --test camera/web/tests/web.test.js`・`check_noscroll_web.js`・`browser_paths.js` が通る（前から落ちるものは理由を書く）。次の変異がそれぞれ赤:
  1. スティックを離しても `release_look` を送らない・`look` を送り続ける
  2. スティックの遊びを無くす（中央付近で動く）
  3. ピッチの上下を逆にする設定で符号を返さない
  4. 十字に切り替えてもスティックを出す／`localStorage` を読まない
  5. 「視点リセット」で `view_reset` を送らない
  6. 目標の高さに床からの値をそのまま `target_mm` で送る（`camera_base_mm` を引かない）／表示で足さない
  7. 下端で「目標の高さへ」が押せない（入力欄でなく前の目標で判定する）
  8. 止まっているのに「停止する」が押せる
  9. 異常が無いのに下段に何か出る／`lift.link` が `lost` で下段に出さない
  10. 押せないボタンを押しても理由を出さない
  11. 上昇ボタンを緑で塗る

### `WP-LIFTUI-09` 昇降部の画面を th-system に合わせる

- 読む節: `WP-UI-09` と同じ（昇降部の画面の分）、spec [Spec-ui.md](../spec/Spec-ui.md) §0.2
- **実装管理担当が先に作るもの**: `firmware/lift/web/index.html`・`style.css`
- 作るもの（エージェント）: `firmware/lift/web/app.js`（つなぎ直し・ヘッダ・トグル・床からの高さ・設定の画面・測定機構の確認の窓）・試験の作り替え（§6）・**`docs/使い方.md`**。偽の昇降部で画面が動くこと
- 受け入れ: `node --test firmware/lift/web/tests/web.test.js`・`check_noscroll_lift.js`・`browser_paths.js`・`pio run -d firmware/lift -e esp32dev`（埋め込みの大きさ）が通る。変異: 床からの高さで送る・トグルの「停止する」が止まっているのに押せる・確認の窓がヘッダを覆う・下段に異常を出さない → 赤

### `WP-LIFT-23` 昇降部のファームをネットワーク経由で更新する

- 読む節: [-ota.md](DetailedDesign-ota.md) 全部、spec [Spec-safety.md](../spec/Spec-safety.md) §5
- 作るもの: `LiftController` に `update_allowed(now)`・`begin_update()`・`end_update()`（`test/` に試験）・`main.cpp` に ArduinoOTA（`handle()` は `update_allowed` のときだけ。`onStart`／`onError` の処理。-ota.md §3・§4）・`config.h` に `LIFT_OTA_PORT`・`platformio.ini` に `env:esp32dev_ota`・昇降部の画面（`app.js`）に `update` の表示・`lift_core_version` を上げる・-names.md に名前・**`docs/使い方.md`** に無線での書き込み（L-10）
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`-e esp32dev_ota`・`-e esp32dev_manual`・`node --test firmware/lift/web/tests/web.test.js` が通る。次の変異がそれぞれ赤:
  1. `update_allowed` が持ち主の有無を見ない（hold 中・物理ボタンの押下中に真）
  2. `update_allowed` が `goto` の実行中を見ない
  3. `update_allowed` がモータへの出力を見ない
  4. `begin_update` のあとの `on_hold`・`on_goto`・`on_arm_confirm` を受け付ける
  5. `begin_update` のあとの `step` がモータへ出す
  6. `end_update` のあと、前の持ち主の hold が残っていて動き出す
  7. 画面が `update` の `start` でボタンを無効にしない
- `main.cpp` の配線（`handle()` を条件の外で呼ぶ・`onStart` で `step` を呼ばない・`onError` で積んだイベントを捨てない）は native では縛れないので、実装管理担当が差分を目で見て、実機で確かめる

### `WP-LIFT-24` 下端を 655 mm 上げた値に揃える

- 読む節: spec [Spec-safety.md](../spec/Spec-safety.md) §1.1・§2 #4b、[Spec-ui.md](../spec/Spec-ui.md) §2、[Spec-open.md](../spec/Spec-open.md) §3 の 2026-12-07 の行
- 変える値（すべての置き場で揃える）:

| 値 | 旧 | 新 | 置き場（主なもの。ほかにもあれば揃える） |
| --- | --- | --- | --- |
| 下端でのカメラの高さの既定 `camera_base_mm` | 1800 | **2455** | `lift_settings.h` `CAMERA_BASE_MM_DEFAULT`・`camera/hve_camera/settings.py`・`firmware/lift/web/app.js`・`camera/web/app.js`（取れないときの既定と、その文言）・偽の昇降部 2 つ（`tools/fake_lift_server.py`・`camera/hve_camera/hw/fake_lift.py`） |
| 上端の閾値 `LIFT_TOP_MM`（仮） | 1800 | **1145** | `lift_decide.h`・偽の昇降部 2 つの `LIFT_TOP_MM`・画面 2 つの高さのゲージの満量 `lift_gauge_full_mm` |
| 上端が未設定のときの全行程 `LIFT_STROKE_FALLBACK_MM`（仮） | 1900 | **1245** | `lift_decide.h` |

- 作るもの: 上の値の変更・それに合わせた試験の期待値（**試験の中の 1800 が「上端」「既定」の意味のときだけ直す。時刻〈ms〉や任意の高さの 1800・1900 は変えない**）・新しい値を縛る試験（旧の値に戻すと赤）・`lift_core_version` を上げる・-names.md・-protocol.md・-ui-th.md の値・**`docs/使い方.md`**（既定の値・上端の値が書いてある所）
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`.venv/bin/python -m pytest tools/tests`・`.venv38/bin/python -m pytest camera/tests`・`node --test firmware/lift/web/tests/web.test.js`・`node --test camera/web/tests/web.test.js` が通る。次の変異がそれぞれ赤:
  1. `CAMERA_BASE_MM_DEFAULT`（ファーム）を 1800 に戻す
  2. `LIFT_TOP_MM`（ファーム）を 1800 に戻す
  3. `LIFT_STROKE_FALLBACK_MM` を 1900 に戻す
  4. カメラモジュールの `CAMERA_BASE_MM_DEFAULT` を 1800 に戻す
  5. 偽の昇降部（それぞれ）の既定・上端を 1800 に戻す
  6. 画面（それぞれ）の取れないときの既定を 1800 に戻す

### `WP-LIFT-26` 上端をカメラの高さ 床から 3300 mm にする

- 読む節: spec [Spec-safety.md](../spec/Spec-safety.md) §1.1・§2 #4b、[Spec-open.md](../spec/Spec-open.md) §3 の 2026-12-11 の行。前例は `WP-LIFT-24`（同じ値の置き場）
- 変える値（すべての置き場で揃える）:

| 値 | 旧 | 新 | 置き場（主なもの。ほかにもあれば揃える） |
| --- | --- | --- | --- |
| 上端の閾値 `LIFT_TOP_MM`（仮） | 1145 | **845** | `lift_decide.h`・偽の昇降部 2 つ（`tools/fake_lift_server.py`・`camera/hve_camera/hw/fake_lift.py`）の `LIFT_TOP_MM`・画面 2 つ（`firmware/lift/web/app.js`・`camera/web/app.js`）の高さのゲージの満量 `lift_gauge_full_mm`・`lift_probe` など道具にあれば |
| 上端が未設定のときの全行程 `LIFT_STROKE_FALLBACK_MM`（仮） | 1245 | **945** | `lift_decide.h` |

- 変えないもの: 下端でのカメラの高さの既定 `camera_base_mm`（2455）
- 作るもの: 上の値の変更・それに合わせた試験の期待値（**試験の中の 1145・1245 が「上端」「全行程」の意味のときだけ直す**。試験の目標の高さが新しい上端 845 を超えるなら、範囲に入る値に直す）・新しい値を縛る試験（旧の値に戻すと赤）・`lift_core_version` を上げる・-names.md の値（済み）・-protocol.md・-ui-th.md に値があれば・**`docs/使い方.md`**（上端の値と連続駆動の上限の秒数〈845 mm・30 mm/s で約 42 秒〉）
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`.venv/bin/python -m pytest tools/tests`・`.venv38/bin/python -m pytest camera/tests`・`node --test firmware/lift/web/tests/web.test.js`・`node --test camera/web/tests/web.test.js` が通る。次の変異がそれぞれ赤:
  1. `LIFT_TOP_MM`（ファーム）を 1145 に戻す
  2. `LIFT_STROKE_FALLBACK_MM` を 1245 に戻す
  3. 偽の昇降部（それぞれ）の上端を 1145 に戻す
  4. 画面（それぞれ）のゲージの満量を 1145 に戻す

### `WP-LIFT-25` 動いている間の警告の音

- 読む節: [-warn.md](DetailedDesign-warn.md) 全部、spec [Spec-safety.md](../spec/Spec-safety.md) §6、th-system の受け口（th-system [DetailedDesign-names.md](../../../../th-system/docs/plan/detailed/DetailedDesign-names.md) §6.2 の末尾。読むだけ）
- 作るもの: `lift_core/lift_warn.h/.cpp`（`LiftWarn`。`test/test_lift_warn/` に試験）・`cmd_codec` の `warn_encode`・`warn_reply_decode` と `state` の `warn`（`test_cmd_codec`）・`LiftController` への組み込み（-warn.md §3。`test_lift_controller` に試験）・`main.cpp` の UDP（-warn.md §5）・`config.h` の名前・`secrets.h.example` に上書きの例・昇降部の画面（`app.js`）の表示（-warn.md §6）と試験・偽の昇降部 `tools/fake_lift_server.py` にも `state.warn`（画面の試験が使うため。返事は来ない扱いで `audible: no`・`no_reply`）・`lift_core_version` を上げる・-names.md・-protocol.md に名前と `state.warn`・**`docs/使い方.md`**（動いている間鳴らす・「鳴りません」の意味）
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`-e esp32dev_ota`・`-e esp32dev_manual`・`node --test firmware/lift/web/tests/web.test.js`・`.venv/bin/python -m pytest tools/tests` が通る。次の変異がそれぞれ赤:
  1. `LiftWarn` がモータへの出力を遅らせる・止める（返事が無いと動かない など）
  2. （欠番。2026-12-10 に 2 秒の待機を取り消した）
  3. 止まったあと `OFF` に戻らない
  4. 動いている間に `sound_on()` が偽・止まっても真のまま
  5. **`LiftController::step` が hold を受けた最初の周期でモータを回さない**（偽 HAL のモータで縛る）
  6. （欠番）
  7. 上下端・天井などで止める判定が、鳴らしている間に効かない
  8. 更新中（`begin_update`）に鳴らしたまま
  9. `audible` の判定（返事なし → `no_reply`・`playing:false` → 理由・古い返事 → `no_reply`・猶予の間は `wait`）
  10. `warn_reply_decode` が `src` の違う返事を受ける
  11. 画面が `audible: no` で何も出さない
- `main.cpp` の配線（10 Hz で送る・止まったら `on:false` を 3 回・返事を全部読む・WiFi が無いと送らない）は native では縛れないので、実装管理担当が差分を目で見て、実機で確かめる

### `WP-LIFT-27` 上端でのカメラの高さを設定に

- 読む節: spec [Spec-ui.md](../spec/Spec-ui.md) §2.5、[-protocol.md](DetailedDesign-protocol.md) §3 の `camera_top_mm`、[-ui-th.md](DetailedDesign-ui-th.md) §4、[-names.md](DetailedDesign-names.md) の `camera_top_mm`・`CAMERA_TOP_MM_*`。前例は `WP-LIFT-22`（`camera_base_mm`）
- 作るもの: 昇降部のファーム（`lift_settings`・`LiftController::apply_settings`・`main.cpp` の入れ物と誤りの文）・昇降部の画面・カメラモジュールの中継と検証（`settings.py`・`app.py`）・カメラモジュールの画面・偽の昇降部 2 つと `cam_support.py`・それぞれの試験・`lift_core_version` を上げる・**`docs/使い方.md`**（上端の決め方と設定の欄）
- 受け入れ: `pio test -d firmware/lift -e native`・`pio run -d firmware/lift -e esp32dev`・`.venv/bin/python -m pytest tools/tests`・`.venv38/bin/python -m pytest camera/tests`・`node --test firmware/lift/web/tests/web.test.js`・`node --test camera/web/tests/web.test.js` が通る。次の変異がそれぞれ赤:
  1. `apply_settings` が上端の閾値を差し替えない（**`LiftController` を通して、上昇が新しい閾値で止まることで縛る**。下げる・上げるの両方）
  2. 閾値の計算で `camera_base_mm` を引かない・既定の 845 のまま
  3. 差が 100 mm 未満（99）を通す・ちょうど 100 を拒む
  4. NVS に `camera_top_mm` が無いとき 3300 と読む（保存済みの下端が 1800 なら 2645 のはず）
  5. `PUT` に `camera_top_mm` が無いとき既定へ戻す
  6. `goto` の範囲・連続駆動の上限が新しい閾値に従わない
  7. 画面（それぞれ）の目標の範囲・満量が 845 のまま
  8. 画面（それぞれ）が速度・天井の保存に高さを載せる
  9. カメラモジュールが `camera_top_mm` を中継しない
- `main.cpp` の入れ物の大きさは native では縛れないので、実装管理担当が差分を目で見て、実機で `GET`・`PUT`・`400` の返事が JSON として読めることを確かめる

### `WP-TOOL-01` 映像の中継

- 作るもの: `tools/video_relay.py`（[DetailedDesign.md](DetailedDesign.md) §4.9 のとおり）・`tools/tests/test_video_relay.py`・`docs/使い方.md` に使い方の節（V2-9）
- 受け入れ: `.venv/bin/python -m pytest tools/tests` が通る。試験は偽の UnitV2（aiohttp の試験サーバで、`:80` 相当の HTTP と WS、`:8080` 相当の `/stream`・`/snapshot`）を相手にする。少なくとも次を縛る:
  - 3 本の端末が `/stream` を見ても、偽の UnitV2 への `/stream` の接続は 1 本
  - 受けた枚が各端末へ届く。遅い端末（読まない）がいても、ほかの端末に新しい枚が届き続ける
  - 上流が止まっている（偽の UnitV2 が枚を出さない・つながらない）とき、新しい `/stream` は `relay_first_frame_timeout_ms` 以内にヘッダを返さず 503。接続より前に受けた枚を新しい接続へ送らない
  - 端末が全部抜けて `relay_idle_linger_ms` を過ぎたら上流を閉じる。その前に戻れば張り直さない
  - 画面の口: HTTP の GET／POST（本文・状態コード・`Content-Type`）と WS（双方向・閉じたら閉じる）が取り次がれる
  - 映像の口: `/snapshot` が `X-Frame-Age-Ms` ごと取り次がれる。`/zoom`・`/capture` は 404
- **変異**（実装管理担当が確かめる）: 端末ごとに上流を張る・古い 1 枚を新しい接続へ送る・ヘッダを上流と無関係にすぐ返す、のそれぞれで試験が赤になる
