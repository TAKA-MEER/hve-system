# 名前辞書（v2）

[DetailedDesign.md](DetailedDesign.md) の詳細。**この文書に無い名前を実装で作ってはいけない**（`DD-1`）。
必要な名前が無いと分かったら、**実装する前にこのファイルへ行を足す。**

**旧版の名前辞書（[archive/v1/detailed/DetailedDesign-names.md](../archive/v1/detailed/DetailedDesign-names.md)）にあって、ここで変えていない名前はそのまま使ってよい**
（例: `elapsed_ms`・`height_is_fresh`・`hal_core` の定数・`crop_rect`・`pitch_step`・`yaw_step_rate`・`clamp_speed`・`validate_settings`）。
**旧版の名前を別の意味で使い直さない。**廃止した名前は §6。

---

## 0. 命名規則

旧版と同じ（Python は小文字スネーク、C++ は型 `UpperCamel`・関数 `lower_snake`・定数 `UPPER_SNAKE`、パラメータは単位の接尾辞、停止理由は大文字スネーク）。
単位の接尾辞に `_ddeg`（0.1°）・`_hsps`（1 秒あたりの半ステップ）・`_us` を足す。

## 1. ファイル構成（v2 で足す・変えるもの）

| パス | 中身 |
| --- | --- |
| `firmware/lift/lib/lift_core/` | 旧版の `hal.h`・`lift_decide`・`lift_controller`・`cmd_codec` に加え、**`ceiling_check`・`lift_arbiter`・`lift_settings`・`speed_loop`・`button_input`・`lift_warn`**（それぞれ `.{h,cpp}`）。`Arduino.h` を include しない |
| `firmware/lift/web/` | 昇降部の画面: `index.html`・`app.js`・`style.css`・`tests/`（node の試験・スクロールの検査） |
| `firmware/lift/scripts/embed_web.py` | PlatformIO の `extra_scripts`（`pre:`）。`web/` を gzip して `src/web_assets.h` を作る |
| `firmware/lift/src/web_assets.h` | **生成物**（`.gitignore` に入れる） |
| `firmware/lift/test/test_ceiling_check/`・`test_lift_arbiter/`・`test_lift_settings/` | Unity の試験（`env:native`） |
| **`firmware/cam_io/`** | **Arduino UNO のファーム**（`hve_cam_io`）。`platformio.ini` に `env:uno`（実機）・`env:native`（ホスト試験） |
| `firmware/cam_io/lib/io_core/` | `io_hal.h`・`io_codec.{h,cpp}`・`io_controller.{h,cpp}`・`step_rate.{h,cpp}`・`yaw_line.{h,cpp}`。`Arduino.h` を include しない |
| `firmware/cam_io/src/` | `main.cpp`・`config.h`・`hal_uno.{h,cpp}` |
| `firmware/cam_io/test/test_io_codec/`・`test_io_controller/`・`test_step_rate/` | Unity の試験 |
| `camera/hve_camera/uno_link.py` | `encode_io_cmd`・`parse_io_line`・`UnoClock`（[-protocol.md](DetailedDesign-protocol.md) §5） |
| `camera/hve_camera/hw/uno_hw.py` | 実物の Arduino との UART（`pyserial`）。**旧版の `hw/rpi_hw.py` を置き換える**（`rpi_hw.py` と `test_rpi_hw.py` は消す。v1 の中身は git の履歴に残る） |
| `camera/hve_camera/hw/fake_lift.py` | 偽の昇降部（v2 の取り決めを話す。プロセス内） |
| `camera/hve_camera/lift_resolve.py` | 昇降部の名前を引く（`lift_host` が空なら `avahi-resolve-host-name -4` で `hve-lift.local`） |
| `camera/hve_camera/` の `aim.py`・`module_port.py`・`pitch_backlash.py`・`yaw_home.py`・`power.py`・`hw/power_hw.py` | 後から足した部分（[DetailedDesign.md](DetailedDesign.md) §4.3） |
| **`camera/hve_camera/view_reset.py`** | 視点リセットの状態機械（`ViewReset`。[-ui-th.md](DetailedDesign-ui-th.md) §3。時刻・入力を引数で受ける純粋な形） |
| `camera/requirements.txt` ／ `requirements-dev.txt` | UnitV2 の OS に入っている版（`aiohttp==3.6.2`・`pyserial==3.4`・numpy 1.16.4・OpenCV 3.4 系）に揃えて固定 ／ ホストの試験用（`pytest-aiohttp` も aiohttp 3.6 で動く版）。**UnitV2 へは入れない**（OS のものを使う） |
| `tools/requirements-dev.txt` | ホストの `.venv`（Python 3.10）で `tools/tests` を回すための依存。`camera/requirements-dev.txt` が 3.8 の版になるので、旧版の中身をここへ移す（`WP-BASE-02`） |
| `camera/vendor/` | UnitV2 へ持ち込む純 Python の依存（wheel を展開したもの。いまは `tomli` だけ）。アプリは `PYTHONPATH` に足して読む |
| `camera/deploy/` | UnitV2 の配備: `S86hve`（init スクリプト。root で `hve_camera` と `hve_video` を起動）・avahi の設定の差分（`P-12`）・組み込みのサービスを外す手順 |
| `tools/fake_lift_server.py` | 偽の昇降部（単体のプロセス）。昇降部の画面・`/ws/ui`・`/ws/module`・設定 API を出す（[DetailedDesign.md](DetailedDesign.md) §4.2） |
| `tools/video_relay.py` | 映像の中継（PC で動かす。`WP-TOOL-01`。[DetailedDesign.md](DetailedDesign.md) §4.9）。定数 `relay_ui_port` 8000・`relay_video_port` 8080・`relay_idle_linger_ms` 3000・`relay_reconnect_ms` 1000・`relay_send_timeout_ms` 5000・`relay_first_frame_timeout_ms` 3000（どれも**仮**）。試験は `tools/tests/test_video_relay.py` |
| `tools/lift_probe.py` | 旧版の道具を v2 の取り決め（`/ws/module`・`hello`・`hold`/`release`）に直す |
| `.venv38/` | Python 3.8 の試験環境（gitignore。[DetailedDesign.md](DetailedDesign.md) §4.7） |

関数・型（v2 で足すもの）:

| 名前 | 置き場 | 何か |
| --- | --- | --- |
| `CeilingStatus` | `lift_core/ceiling_check.h` | `MEASURED` / `TOO_NEAR` / `NO_ECHO` / `READ_ERROR` / `MISSING`（欠けている・読めない） |
| `CeilingReport` | 同 | `hold` に載る天井の値（状態・mm・`age_ms`）と、受け取った時刻 |
| `ceiling_check` | 同 | `ceiling_check(report, now_ms, connection_has_sensor)` → `CeilingVerdict{ok, reason}`。**距離計を持たない接続なら常に `ok`**。古さは `age_ms ＋ elapsed_ms(now, received_at)` |
| `ConnId` | `lift_core/lift_arbiter.h` | 接続の識別子（整数）と種類（`UI` / `MODULE` / `BUTTON`） |
| **`ButtonInput`** ／ **`button_step`** ／ **`LIFT_BUTTON_CONN_ID`**（-1） | `lift_core/button_input.h` | 点検用の物理ボタンの読み（起動時に入っていたら離すまで止まり・`press` を数える）と、`LiftController` へ `hold`・`release` を渡す 1 周期（[DetailedDesign.md](DetailedDesign.md) §4.1.3。2026-10-29） |
| **`LIFT_SW_UP_PIN`** ／ **`LIFT_SW_DOWN_PIN`** | `firmware/lift/src/config.h` | 物理ボタン（点検用）と組み立て用ファームのスイッチのピン（33 / 13。旧 `MANUAL_SW_UP_PIN`・`MANUAL_SW_DOWN_PIN`。[-hardware.md](DetailedDesign-hardware.md) §1.3） |
| `LiftArbiter` | 同 | 持ち主の規則（[DetailedDesign.md](DetailedDesign.md) §3.3）。`on_hold`・`on_release`・`on_close`・`tick(now)`・`owner()` |
| `LiftSettings` ／ `validate_lift_settings` ／ `lift_settings_from_json` ／ `lift_settings_to_json` | `lift_core/lift_settings.h` | 昇降の速度の設定（[-protocol.md](DetailedDesign-protocol.md) §3） |
| `IoCmd` ／ `parse_m_line` ／ `format_c_line` ／ `format_b_line` | `cam_io/lib/io_core/io_codec.h` | UART の行（[-protocol.md](DetailedDesign-protocol.md) §5） |
| `IoController` | `cam_io/lib/io_core/io_controller.h` | 指令の受付・ウォッチドッグ・丸め。`io_hal.h` の抽象へ出す |
| `StepRate` | `cam_io/lib/io_core/step_rate.h` | 割り込み 1 回ごとに「刻むか・どちら向きか」を返す位相の足し算 |
| `classify_srf02` | `camera/hve_camera/ceiling.py` | SRF02 の生の値 → 汎用の 4 状態（[-protocol.md](DetailedDesign-protocol.md) §5） |
| `encode_io_cmd` ／ `parse_io_line` | `camera/hve_camera/uno_link.py` | `M` 行を作る ／ `C`・`B` 行を読む（読めなければ `None`） |
| `UnoClock` | 同 | Arduino の時計を UnitV2 の時計へ直す（[-protocol.md](DetailedDesign-protocol.md) §5） |
| `resolve_lift_host` | `camera/hve_camera/lift_resolve.py` | 昇降部の IP を返す（引けなければ `None`） |
| **`MjpegPipeSource`** | `camera/hve_video/sources.py` | 実物のカメラ。`v4l2-ctl … --stream-mmap=4 --stream-to=-` を子プロセスで動かし、区切った最新の 1 枚を持つ（[DetailedDesign.md](DetailedDesign.md) §4.4）。**旧版の `V4L2Source`（OpenCV）を置き換える** |
| **`split_mjpeg`** | 同 | `split_mjpeg(buf)` → `(区切れた JPEG のリスト, 残りのバイト列)`。`FFD8` より前のバイト（`v4l2-ctl` の文字など）は捨てる。純関数（ホストで試験） |
| **`latest_jpeg`** | 同（`MjpegPipeSource`・`FakeSource` のメソッド） | 最後の 1 枚をカメラの JPEG のまま返す（無ければ `None`）。`FakeSource` は絵をその場で JPEG にする |
| **`/snapshot`** | `camera/hve_video/server.py` | `GET`。`latest_jpeg()` をそのまま返す（`image/jpeg`・`Cache-Control: no-store`）。無ければ 503（[-protocol.md](DetailedDesign-protocol.md) §1） |

### 1.1 `lift_core` の型と関数（`WP-LIFT-03` で足した。2026-10-07 に管理担当が登録）

| 名前 | 置き場 | 中身 |
| --- | --- | --- |
| `ConnKind`（`UI`・`MODULE`・`BUTTON`）／ `ConnId` | `lift_arbiter.h` | 命令の出どころの接続の種類（`/ws/ui`・`/ws/module`・点検用の物理ボタン〈2026-10-29〉）と接続の識別 |
| `StopReason`・`CeilingStatus`・`CeilingReport`（`received_at_ms` を含む）・`CeilingVerdict` | `ceiling_check.h` | 停止理由（§3）・天井の値の状態と判定の結果。`StopReason` は循環 include を避けてここに置く |
| `HelloMsg`・`HoldMsg`・`ReleaseMsg` ／ `decode_hello`・`decode_hold`・`decode_release`・`state_encode`・`state_decode` | `cmd_codec.h` | [-protocol.md](DetailedDesign-protocol.md) §2・§3 のメッセージ |
| `LiftAxisSettings`・`LiftSettings` ／ `validate_lift_settings`・`lift_settings_from_json`・`lift_settings_to_json` | `lift_settings.h` | 昇降の設定 |
| `LiftController::on_hello`・`on_hold`・`on_release`・`on_close`・`set_ui_clients`・`step` | `lift_controller.h` | 接続ごとの受け口と、判定をモータに効かせる 1 周期 |
| `PendingEvent`・`PendingType`・`ConnSlot`・`kSettingsNvsKey`（`"settings"`） | `firmware/lift/src/main.cpp`（`WP-LIFT-04`） | WS のタスクから `loop()` へ渡すイベントの列・WS の接続と `LiftController` の接続番号の対応・設定を置く NVS の鍵 |

### 1.3 カメラモジュールのアプリの名前（`WP-CAM-04` で足した。2026-10-07 に管理担当が登録）

| 名前 | 置き場 | 中身 |
| --- | --- | --- |
| `OWN_AXES`・`LIFT_AXES` ／ `validate_settings`・`load_settings`・`save_settings` の `axes=` 引数 | `camera/hve_camera/settings.py` | 自分で保存する軸（ヨー・ピッチ）と、昇降部へ中継する軸の区別 |
| `LiftLink.current_host` | `camera/hve_camera/lift_link.py` | いま繋いでいる昇降部のホスト（画面に昇降部の IP とリンクを出すため） |
| `FakeHardware.set_io_lost` | `camera/hve_camera/hw/` の偽物 | 偽物のモードで Arduino から行が来ない状態を作る |

### 1.6 外し忘れの省電力の名前（2026-11-10。[-power.md](DetailedDesign-power.md)。`WP-IO-03`・`WP-VIDEO-04`・`WP-CAM-13`・`WP-UI-05`）

| 名前 | 置き場 | 中身 |
| --- | --- | --- |
| `IdlePower`・`touch`・`step` ／ 状態 `ACTIVE`・`SETTLING`・`SAVING`・`OFF` | `camera/hve_camera/power.py` | 無操作の判定（純関数のクラス） |
| `PowerHw`・`wlan_up`・`poweroff` | `camera/hve_camera/hw/power_hw.py`（実物）・`hw/fake_power.py`（偽物） | 機体の無線と電源断の口。偽物は `poweroff` を呼ばない |
| `POST /capture`（`{"on": bool}`） | `camera/hve_video/server.py` | 取り込みを止める・戻す（127.0.0.1 だけ） |
| `parse_r_line` ／ `IoController::on_relax` ／ `IoHal::servo_off` | `firmware/cam_io/lib/io_core/` | `R` 行の読み取り・力を抜いた状態の保持・パルスを止める |
| `powerText`・`bPower` | `camera/web/app.js`・`index.html` | 省電力の重ね表示 |
| `PowerState`（`ACTIVE`・`SETTLING`・`SAVING`・`OFF`） ／ `IdlePower(idle_save_ms, ap_absent_ms, power_save_settle_ms, now_ms)` | `camera/hve_camera/power.py` | `WP-CAM-13`。状態の列挙と、`touch(now_ms)`・`step(now_ms, lift_moving, wlan_up)` を持つ判定のクラス |
| `PowerBase` ／ `POWER_ACTIVE`・`POWER_SETTLING`・`POWER_SAVING` ／ `HardwareBase.set_power_mode(mode, pitch_deg)` | `camera/hve_camera/hw/base.py` | 電源の口の基底（`wlan_up()`・`poweroff()`）・省電力の段階を `HardwareBase` へ伝える口（`FakeHardware` は `power_mode`・`power_pitch_deg`・`power_history` に記録） |
| `FakePower`（`set_wlan_up`・`poweroff_count`） ／ `POST /api/fake` の `wlan_up` | `camera/hve_camera/hw/fake_power.py`・`app.py` | 偽物の電源の口。`create_app(power_hw=…)` を渡さなければ偽物。偽物のモードに実物の `PowerHw` を渡すと `ValueError` |
| `encode_relax_cmd(seq)` | `camera/hve_camera/uno_link.py` | `R <seq>` 行の組み立て（`UnoHardware` の送信ループが `saving` の間 `M` の代わりに送る） |
| `VideoCapture.send_capture(on)` ／ `create_app(video_capture=…)` | `camera/hve_camera/app.py` | `hve_video` の `POST /capture` を `power_check_period_ms` ごとに送り直す（居なくても・404 でも落ちない） |
| `state.power.mode` | `camera/hve_camera/app.py`（`broadcast_state`） | `active` / `saving`（`SETTLING`・`SAVING` はどちらも `saving`。`OFF` も `saving`） |

### 1.7 ss-system に開く口の名前（2026-11-16。[-protocol-ss.md](DetailedDesign-protocol-ss.md)。`WP-IO-04`・`WP-VIDEO-05`・`WP-CAM-14`）

| 名前 | 場所 | 中身 |
| --- | --- | --- |
| `StepRate::total` ／ `IoHal::yaw_hs_total` ／ `format_y_line` ／ `IoController::format_y` | `firmware/cam_io/lib/io_core/` | ヨーの半ステップの累計と `Y` 行 |
| `latest_jpeg_stamped` ／ `wait_latest_jpeg_stamped` | `camera/hve_video/sources.py` | 静止画と、受けてからの経過（`X-Frame-Age-Ms`） |
| `aim.py`（`YawTracker`・`YAW_SIGN`・`wrap_deg`） | `camera/hve_camera/` | `Y` 行からヨーの向き・原点・`B` で捨てる。`YAW_SIGN = +1`（正の `yaw_hsps`＝画面の左で累計が増える。実機で逆なら -1） |
| `module_port.py` | `camera/hve_camera/` | `/ws/module`（`hello`・`aim`・`release`・`state`）と持ち主の規則 |
| `GET /api/snapshot` | `camera/hve_camera/app.py` | `hve_video` の取り次ぎ・`X-Boot-Id`・`X-Pitch-Deg`・`X-Yaw-Deg`・`X-Still-Ms` |
| `HardwareBase.yaw_hs_total`・`yaw_epoch` ／ `ControlLoop.motion_at_ms`・`mark_motion` | `camera/hve_camera/` | ヨーの累計と UNO の再起動の回数／最後にヨー・ピッチの目標が変わった時刻 |

### 1.4 カメラモジュールの画面の名前（`WP-UI-02` で足した。2026-10-07 に管理担当が登録）

| 名前 | 置き場 | 中身 |
| --- | --- | --- |
| `topDetectText`・`ownerText`・`liftUiText`・`liftLink`・`snapshotUrl`・`openSnapshot`・`closeSnapshot`・`TOP_DETECT_OFF_TEXT` | `camera/web/app.js` | 上端の検知・持ち主・昇降部の画面の数・昇降部へのリンク・静止画の URL と重ね表示 |
| `probeOutcome`・`video_probe_failures` | `camera/web/app.js` | 映像の確かめの結果から、続けて失敗した回数と「映像がありません」を出すかを決める（`WP-UI-03`。[DetailedDesign.md](DetailedDesign.md) §4.4.1） |
| `bOwner`・`bLiftUi`・`bLiftLink`・`snapBtn`・`snapshot`・`snapImage`・`snapMsg`・`snapClose` ／ `.snapbtn`・`.snapshot`・`.snapmsg`・`.snapclose`・`.badge.link` | `camera/web/index.html`・`style.css` | 上の表示の DOM の id と CSS のクラス |

### 1.5 昇降部の画面の名前（`WP-LIFTUI-03` で足した。2026-11-06 に管理担当が登録）

| 名前 | 置き場 | 中身 |
| --- | --- | --- |
| **`ownerText`** | `firmware/lift/web/app.js` | 持ち主の文言。`owner_name` と、その接続の `busy_label` を優先して出す（`owner == "module"` を「上部モジュール」と決め打ちしない） |
| **`ownerBusyLabel`** | 同 | `state.modules` から持ち主（`owner_name`）の `busy_label` を引く |
| **`modulesText`** | 同 | `state.modules` の一覧（名前・IP・人か自動か・役割・距離計の有無）を 1 行にする |
| `.stat .wrap` | `firmware/lift/web/style.css` | 折り返す一覧の行のクラス（「腕が出ています」の帯は 2026-12-12 に無くした。spec [Spec-ui.md](../spec/Spec-ui.md) §1.6） |
| **`decode_goto`**・`on_goto`・`on_ceiling`・`LIFT_GOTO_TOL_MM`・`LIFT_MODULE_MAX_CONN` | `tools/fake_lift_server.py` | 偽の昇降部の `goto`・`ceiling` の受け取りと、仮の定数（[-protocol-modules.md](DetailedDesign-protocol-modules.md) §1.3・§2.2・§2.3） |
| **`build_goto`**・`build_ceiling`・`command_message`・`hello_from_args`・`lift_probe_goto_mm` | `tools/lift_probe.py` | `goto`・止まっている間の `ceiling` の組み立てと、`--name` などから `hello` を作る関数 |

### 1.2 `cam_io` の実物の名前（`WP-IO-02` で足した。2026-10-07 に管理担当が登録）

| 名前 | 置き場 | 中身 |
| --- | --- | --- |
| `HalUno`（`begin`・`srf02_poll`・`isr_step`） | `src/hal_uno.h` | `io_hal.h` の実物。`begin` は Timer2・サーボの PWM（Timer1）・`Wire` の準備、`srf02_poll` は待たずに 1 回の測定を進める、`isr_step` は Timer2 の割り込みから呼ぶ刻み |
| `SERVO_PWM_TOP`・`SERVO_PWM_TICKS_PER_US`・`servo_pulse_us_from_ddeg`・`servo_ocr1a_from_us`・`servo_ocr1a_from_ddeg` | `src/servo_pwm.h` | MG996R の Timer1 のハードウェア PWM（TOP 39999＝20 ms・1 カウント 0.5 µs）と、0.1° → パルス幅 → `OCR1A` の換算（範囲の外へ出さない） |
| `kFwName` | `src/main.cpp` | `B` 行の `fw` の頭（`hve_cam_io-` ＋ `io_core_version()`） |

## 2. 機器・ホスト名

| 名前 | 何か |
| --- | --- |
| `hve-lift` | 昇降部 ESP32 の mDNS 名（旧版と同じ） |
| `hve-cam` | カメラモジュール（UnitV2）の名前。`hello` の `name` に使う（UnitV2 の mDNS 名は `unitv2` のまま。変えるかは決めていない） |
| `hve_cam_io` | Arduino のファームの名前（`B` 行の `fw` と一緒に出す） |

**AP の SSID はコードに直書きしない**（ESP32 は `secrets.h`、UnitV2 は OS の無線設定）。

## 3. 停止理由

| 名前 | 出す所 | 意味 |
| --- | --- | --- |
| `NONE` | 全部 | 止めていない |
| `CMD_STOP` | 昇降部 | 持ち主が離した・`stop` |
| `CMD_TIMEOUT` | 昇降部 | 持ち主の `hold` が途絶えた |
| **`OWNER_GONE`** | 昇降部 | 持ち主の接続が閉じた |
| **`CEILING_NEAR`** | 昇降部 | 天井が近い（`MEASURED` で閾値以下・`TOO_NEAR`）。**v1 ではカメラ部の理由だった** |
| **`CEILING_STALE`** | 昇降部 | 天井の値が無い・読めない・古い。**v1 ではカメラ部の理由だった** |
| `HEIGHT_UNKNOWN` | 昇降部 | 高さが読めない（**原点を取る前**・下端スイッチの故障・`loop` が回らず古い） |
| `TOP` | 昇降部 | 上端に達した（`LIFT_TOP_MM`） |
| `BOTTOM` | 昇降部 | 下端スイッチが押されている |
| `MAX_RUN` | 昇降部 | 連続駆動の上限 |
| **`ENCODER_STALL`** | 昇降部 | モータへ出力しているのにエンコーダが回らない・逆に回る（spec #4d） |
| `OUT_OF_RANGE` | 昇降部（天井の理由のみ。**停止理由ではない**） | 天井の距離計に反射が返らない。上昇は許す |
| **`ARRIVED`** | 昇降部（`goto`） | 目標の高さに着いた（`WP-LIFT-14`。[-protocol-modules.md](DetailedDesign-protocol-modules.md) §2.2） |
| **`PREEMPTED`** | 昇降部（`goto.reason` だけ） | 取って代わられた（別の操作元が新しく押し始めた）。`state.reason` には出ない（`WP-LIFT-14`） |
| **`TARGET_RANGE`** | 昇降部（`goto`） | `goto` の目標が 0 未満、または上端の閾値より上（`WP-LIFT-14`） |
| **`ARM_LINK`** | 昇降部 | 測定機構の #4e（spec [Spec-safety.md](../spec/Spec-safety.md) §2。腕が出ていると最後に知った状態でアームの制御器と通信できなくなった。起動したとき覚えていた場合も）。**判定の先頭に置き、下降・物理ボタンも止める**（[-protocol-arm.md](DetailedDesign-protocol-arm.md) §8。`WP-LIFT-18`）。`ARM_CONFIRM`・`DRUM_LAG`（#4f・#4g）は 2026-11-14 に無くした |
| `HOLD_TIMEOUT` | カメラモジュール | 画面からの操作が途絶えた |
| `LINK_LOST` | カメラモジュール | 昇降部と繋がっていない |
| **`IO_LOST`** | カメラモジュール | Arduino から行が来ない（ヨー・ピッチが動かない・天井が読めない） |
| `AXIS_LIMIT` | カメラモジュール | ピッチが可動範囲の端 |
| **`YAW_UNKNOWN`** | カメラモジュール（ss の `aim.reason`） | ヨーの原点を合わせる前・UNO の再起動のあとで、向きが分からない（[-protocol-ss.md](DetailedDesign-protocol-ss.md) §2.1。`WP-CAM-14`）。ss の `aim` では `ARRIVED`・`PREEMPTED`・`TARGET_RANGE`・`CMD_TIMEOUT`・`CMD_STOP`・`OWNER_GONE`・`IO_LOST` も使う |

## 4. メッセージ

種類 `t` は昇降部の WS で `hello` / `hold` / `release` / `state`、カメラモジュールの WS で旧版と同じ `hold` / `release` / `zoom` / `state`。
UART の行は `M` / `C` / `B` / **`R`**（2026-11-10。[-power.md](DetailedDesign-power.md) §2）。カメラモジュールの WS に **`touch`**（画面 → アプリ。静止画のボタン・省電力の重ね表示）と `state.power` を足す（同 §1・§6）。フィールドは [-protocol.md](DetailedDesign-protocol.md) が正。

**上部モジュールの複数対応（2026-11-05。fk-system・ss-system が確かめ済み。`WP-LIFT-13`・`-14`・`WP-LIFTUI-03`・`WP-CAM-10`）で足すもの**。フィールドは [-protocol-modules.md](DetailedDesign-protocol-modules.md) が正:

| 名前 | 中身 |
| --- | --- |
| 昇降部の WS の `t` | **`ceiling`**（距離計を持つ上部モジュールが止まっている間も送る）・**`goto`**（目標の高さへの移動）を足す |
| `hello` のフィールド | **`role`**（`control` / `observe`）・**`operator`**（`human` / `auto`）・**`busy_label`** を足す。`name` を接続どうしの見分けに使う |
| 上部モジュールの名前 | **`hve-cam`**（カメラモジュール）・**`fk`**（fk-system）・**`ss`**（ss-system）・**`dg`**（dg-system。`role: observe`。2026-12-09）・**`fk-arm`**（アームの制御器。下） |
| `state` のフィールド | **`owner_name`**・**`owner_operator`**・**`homed`**・**`modules`**（今の `module` を置き換える）・**`goto`**・**`arm`**・`ceiling.from` を足す。`owner` に `arm` を足す（名前だけ） |
| **`LiftHal::homed`** | 原点を取ったか（`EncoderHeight` から。`state.homed` の元。`WP-LIFT-13`） |
| **`decode_ceiling`**・**`LiftController::on_ceiling`**（`cmd_codec.h`・`lift_controller.h`） | `t: "ceiling"` を読む・天井の値の出どころになれる接続のものだけ覚える（`WP-LIFT-13`） |
| **`GotoMsg`**・**`decode_goto`**・**`LiftController::on_goto`**・**`GotoInfo`**・**`GotoStatus`**・`LiftState::goto_info`（`state.goto`。`goto` は C++ の予約語）（`cmd_codec.h`・`lift_controller.h`・`lift_decide.h`） | `t: "goto"` を読む・受け付ける（持ち主の規則は `hold` と同じ）・最後の `goto` の記録（`WP-LIFT-14`） |
| **`ModuleRole`**（`CONTROL`・`OBSERVE`）・**`ModuleOperator`**（`HUMAN`・`AUTO`）・**`ModuleInfo`**（`lift_decide.h`） | `hello` の `role`・`operator` と、`state.modules` の 1 要素（`LiftState::modules`・`module_count`・`owner_name`・`owner_operator`・`homed`・`ceiling_from`） |
| **`HelloMsg`** の `role`・`op`・`busy_label`・`sensor_explicit`・`ip`（`cmd_codec.h`） | `sensor_explicit` は `ceiling_sensor` を明示したか（天井の値の出どころにできるのは明示した接続だけ）。`ip` は JSON には載らず `main.cpp` が入れる |
| **`LIFT_MODULE_LIST_MAX`**・**`LIFT_CONN_SLOTS`**（`lift_decide.h`） | `state.modules` の長さ（`LIFT_MODULE_MAX_CONN` と同じ 6。`main.cpp` の `static_assert`）・`LiftController`／`LiftArbiter` が覚える接続の数（画面 4＋上部モジュール 6＋物理ボタン 1） |

**測定機構（2026-11-17。fk-system が確かめ済み。`WP-LIFT-18`・`WP-LIFTUI-06`・`WP-CAM-15`）で足すもの**。フィールドは [-protocol-arm.md](DetailedDesign-protocol-arm.md) が正:

| 名前 | 中身 |
| --- | --- |
| `hello` の `role` | **`arm`**（`ModuleRole::ARM`）を足す。1 本だけ受ける |
| アームの制御器の名前 | **`fk-arm`** |
| 昇降部の WS の `t` | **`arm`**（アームの制御器 → 昇降部。`out`: `true` / `false` / `null`）・**`arm_confirm`**（昇降部の画面 → 昇降部。`stop`: 確認の番号。`/ws/ui` からだけ） |
| `state.arm` | `attached`・`link`・`confirm`（確認待ちなら番号、でなければ `null`）・`out`（[-protocol-arm.md](DetailedDesign-protocol-arm.md) §7 の表） |
| **`decode_arm`**・**`decode_arm_confirm`**・**`LiftController::on_arm`**・**`LiftController::on_arm_confirm`** | `cmd_codec.h`・`lift_controller.h` |
| **`arm_out_latched`** / **`kArmLatchNvsKey`**（`"arm_latch"`） | 「格納位置にない、または分からないと最後に知った」（1 ビット）・それを置く NVS の鍵（`LIFT_NVS_NAMESPACE` の下。`main.cpp`） |
| **`arm_stop`** | #4e で止め始めるたびに 1 増やす確認の番号（起動ごとに 1 から） |
| **`ArmTri`**（`NUL`・`NO`・`YES`）・**`ArmInfo`**・**`LiftState::arm`** | `lift_decide.h`。`state.arm` の null / false / true の欄（`WP-LIFT-18`） |
| **`ArmMsg`**・**`ArmConfirmMsg`** | `cmd_codec.h`。`decode_arm`・`decode_arm_confirm` の出力 |
| **`LiftDecideInput::arm_link_stop`** | 判定の表 0（#4e）。呼び出し側が立てる |
| **`LiftController::restore_arm_out_latched`**・**`take_arm_latch_write`**・**`on_arm_latch_written`** | NVS の受け渡し。起動時に読んだ値を渡す・書いてほしい値を取り出す・書けたかを返す。`main.cpp` が `loop()` の中で NVS に書く（`LiftController` は NVS を知らない） |
| **`PendingType::ARM`**・**`ARM_CONFIRM`**・`load_arm_latch`・`store_arm_latch` | `main.cpp` |
| `state.owner_kind` の値 **3** | アームの制御器（`owner: "arm"`）。0 = ui・1 = module・2 = button |

**警告の音（2026-12-10。`WP-LIFT-25`）で足すもの**。中身は [-warn.md](DetailedDesign-warn.md):

| 名前 | 中身 |
| --- | --- |
| **`LiftWarn`**・**`WarnPhase`**（`OFF`・`RUN`）・**`WarnAudible`**（`NONE`・`WAIT`・`OK`・`NO`）・**`WarnReply`**・**`WarnInfo`**・**`LiftState::warn`** | `lift_warn.h`（`lift_decide.h` が `WarnInfo` を載せる）。`state.warn` の `on`・`audible`・`reason` の元（`WP-LIFT-25`）。動き出す前の待機は無い（2026-12-10 改定。`LiftWarn::update` は出力を遅らせない）|
| **`warn_encode`**・**`warn_reply_decode`** | `cmd_codec.h`。昇降部 → th のラズパイの頼みと、その返事の JSON |
| **`LiftController::on_warn_reply`**・**`warn_sound_on`** | `lift_controller.h`。返事は画面の `audible` 判定用だけで、門には効かせない |
| **`LIFT_WARN_HOST`**・**`LIFT_WARN_PORT`** | `config.h`（`secrets.h` で上書き可）。既定 `"192.168.5.1"`・8767（th のラズパイの受け口） |
| **`LIFT_WARN_SEND_MS`**・**`LIFT_WARN_OFF_REPEAT`** | `config.h`。100・3 |
| **`LIFT_WARN_REPLY_GRACE_MS`**・**`LIFT_WARN_REPLY_STALE_MS`** | `lift_warn.h`。600・600（**仮**） |

**単体の操作でも天井で止める（2026-11-06。`WP-LIFT-15`・`WP-LIFTUI-04`・`WP-CAM-11`）で足すもの**。中身は [-protocol-modules.md](DetailedDesign-protocol-modules.md) §2.5・[-protocol.md](DetailedDesign-protocol.md) §3:

| 名前 | 中身 |
| --- | --- |
| **`LiftSettings::ceiling_standalone`** / 設定の JSON の **`ceiling_standalone`** | 単体の操作でも天井で止めるか（真偽値。既定 `true`。NVS に保存） |
| **`LIFT_CEILING_STANDALONE_DEFAULT`** | `lift_settings.h`。`true`（spec [Spec-ui.md](../spec/Spec-ui.md) §2.2） |
| **`LiftSettings::ceiling_margin_mm`** / 設定の JSON の **`ceiling_margin_mm`** | 天井の閾値 [mm]（2026-11-06。spec Spec-ui §2.3。`WP-LIFT-16`）。`ceiling_check` の引数で渡す（`LiftController::apply_settings` が持たせる） |
| **`LiftController::set_ceiling_standalone`** | 設定を `LiftController` に持たせる（`set_motor_max_pct` と同じく、起動時と `PUT` 成功時に `main.cpp` が呼ぶ） |
| **`StandaloneCeiling`** / `state` の **`ceiling.standalone`** | `USE` / `SETTING_OFF` / `NO_SOURCE` |
| **`LiftController::apply_settings`** | `lift_controller.h`。設定（`motor_max_pct`・`ceiling_standalone`）をまとめて効かせる。`main.cpp` は起動時と `PUT` 成功時にこれを呼ぶ（`WP-LIFT-15`） |
| **`lift_settings_from_saved`**・**`lift_settings_from_put`** | `lift_settings.h`。起動時に NVS の文字列から設定を決める（欄が無ければ `true`）・`PUT` の読み方（欄が無ければいまの値を保つ）。`main.cpp` の判断を native で縛るため |
| **`ceiling_is_stale`** | `ceiling_check.h`。天井の値が古いか。`ceiling_check` と単体の操作の出どころ選びが共有する |
| **`state.lift.ceiling_standalone`**・**`standaloneCeilingText`** | カメラモジュール（`WP-CAM-11`）。前者は昇降部の `ceiling.standalone` をそのまま載せる（無ければ `null`）。後者は `camera/web/app.js` の純関数で、持ち主が `ui`・`button` で `SETTING_OFF`／`NO_SOURCE` のときだけ天井のバッジの文言を返す |

`POST /api/fake`（カメラモジュールの偽物のモードだけ）は旧版の形に、`io_lost`（真偽値。偽の Arduino が行を止める）を足す。
偽の昇降部（`tools/fake_lift_server.py`・`hw/fake_lift.py`）は `POST /api/fake` で `height_mm`・`bottom` を変えられる。**2026-11-24 から（`WP-LIFTUI-08`）、下降で高さが 0 に着いたら自分で `bottom` を立てて `BOTTOM` で止まり、上昇で 0 を離れたら下ろす**（実物の下端スイッチの真似。fk-system の申し送り）。

**下端でのカメラの高さ（2026-12-05。`WP-LIFT-22`。[-ui-th.md](DetailedDesign-ui-th.md) §4）で足すもの**。中身は [-protocol.md](DetailedDesign-protocol.md) §3（`ceiling_margin_mm` と同じ扱い）:

| 名前 | 置き場 | 値 | 出どころ |
| --- | --- | --- | --- |
| **`LiftSettings::camera_base_mm`** / 設定の JSON の **`camera_base_mm`** | `lift_settings.h`・偽の昇降部 | 下端でのカメラの高さ [mm]（設定。NVS に保存。2026-12-16 から上端の閾値の計算にも使う） | spec [Spec-ui.md](../spec/Spec-ui.md) §2（`WP-LIFT-22`） |
| **`LiftSettings::camera_top_mm`** / 設定の JSON の **`camera_top_mm`** / **`lift_settings_top_mm()`** | `lift_settings.h`・偽の昇降部 | 上端でのカメラの高さ〈床から〉[mm]（設定。NVS に保存）と、上端の閾値（`camera_top_mm − camera_base_mm`）を返す関数 | spec [Spec-ui.md](../spec/Spec-ui.md) §2.5（`WP-LIFT-27`） |
| **`CAMERA_BASE_MM_DEFAULT`** / **`CAMERA_BASE_MM_MIN`** / **`CAMERA_BASE_MM_MAX`** | `lift_settings.h`・偽の昇降部 | 2455 / 0 / 5000 | spec §2（ユーザー。2026-12-07 に下端を 655 mm 上げて 1800 から。範囲は提案） |

**偽物のモードを外とつなぐ（2026-11-22。fk-system のシミュレーション。[DetailedDesign.md](DetailedDesign.md) §4.8。`WP-CAM-18`・`WP-VIDEO-06`）で足すもの**

| 名前 | 中身 |
| --- | --- |
| `python3 -m hve_camera` の **`--lift HOST:PORT`** | `--fake` と一緒にだけ使える。`params` の `lift_host`・`lift_port` を上書きし、中の `FakeLift` の代わりに `LiftLink` でつなぐ |
| カメラモジュールの `POST /api/fake` の **`ceiling.steady`** | 真偽値。真なら `ceiling_read_stale_ms` の間、読み値を出し続ける（POST のたびに延びる） |
| `FakeHardware.set_steady_ceiling(…, until_ms=None)` | `until_ms` を過ぎたら読み値を返さない。`None` は期限なし（起動時の `FAKE_CEILING_MM`） |
| カメラモジュールの `POST /api/fake` の **`yaw_zero`** | `true` だけ受ける。画面の WS の `yaw_zero` と同じ処理。累計がまだ無ければ 400 |
| `python3 -m hve_video` の **`--frame-url URL`** | `--fake` と一緒にだけ使える。`UrlFrameSource`（`camera/hve_video/sources.py`）で取り込む |
| **`video_frame_url_timeout_ms`** | 5000（**仮**。`params.toml`・`provisional` へ）。`--frame-url` の 1 回の要求を待つ上限 |

**目標の高さへ・下端へのボタン（2026-11-21。[-protocol.md](DetailedDesign-protocol.md) §4.1。`WP-LIFTUI-07`・`WP-CAM-17`）で足すもの**

| 名前 | 中身 |
| --- | --- |
| カメラモジュールの画面の WS の `t` | **`lift_goto`**（`id`・`mode`: `target` / `bottom`・`target_mm`・`speed`） |
| **`state.lift_goto`** | カメラモジュールの `state`。`id`・`mode`・`target_mm`・`status`（`MOVING` / `ARRIVED` / `NOT_ARRIVED`）・`reason` か `null` |
| **`LiftPort.send_goto`** | `camera/hve_camera/lift_link.py`。昇降部へ `goto`（天井は `send_hold` と同じ形） |
| **`LiftPort.link_epoch`** | 昇降部へ繋がるたびに 1 増える番号。`lift_goto` の間に変わったら `NOT_ARRIVED`・`LINK_LOST`（同じオブジェクトのまま繋ぎ直すので、繋ぎ直しはこれで見る。`WP-CAM-17` の差し戻しで足した） |
| **`ui_goto_grace_ms`**（昇降部の画面）・**`lift_goto_grace_ms`**（カメラモジュールの `params.toml`） | 下端へで「昇降部が止まった」と見る前の猶予。どちらも 1000 ms（**仮**） |

## 5. パラメータと仮値

**`仮` は根拠の無い仮置き。**実測で置き換えたら `仮` を外し、出どころを書く。

### 5.1 昇降部（`lift_core/lift_decide.h` ほか）

| 名前 | 置き場 | 値 | 出どころ |
| --- | --- | --- | --- |
| `LIFT_CMD_TIMEOUT_MS` | `lift_decide.h` | 600 | 旧版（先行試作・th-system の実績） |
| `HEIGHT_STALE_MS` | `lift_decide.h` | 600 | **仮**（旧版） |
| `LIFT_TOP_MM` | `lift_decide.h` | 845 | **仮**。**2026-12-16 から既定だけ**（実際の閾値は設定の `camera_top_mm − camera_base_mm`。`WP-LIFT-27`）（2026-12-11 にハードウェアが変わり、上端をカメラの高さで床から 3300 mm にした〈下端でのカメラ 2455 mm ＋ 845〉。`WP-LIFT-26`。それまでは 2026-10-28 ユーザー決定の 1800 を、2026-12-07 に下端を 655 mm 上げたので改めた 1145。機械の上端に当たったのは表示 1891 mm〈下端を上げる前〉。`WP-MEAS-01` で見直す） |
| **`LIFT_TOP_DETECT_ENABLED`** | `lift_decide.h` | `true` | 2026-10-28 に `W-1` を閉じて `true`（`5688686`）。**判定にはもう効かず**、`state.top_detect`（`LIFT_TOP_MM` が -1 でないときだけ真）の元になるだけ |
| **`LIFT_MAX_RUN_PCT`** | `lift_decide.h` | 150 | **仮**（spec #4b。全行程に対する割合 [%]。2026-10-29 に固定の `LIFT_MAX_RUN_MS` 10000 から替えた） |
| **`LIFT_STROKE_FALLBACK_MM`** | `lift_decide.h` | 945 | **仮**（2026-12-11 に `LIFT_TOP_MM` ＋ 100 mm とした〈ユーザー決定。`WP-LIFT-26`〉。それまでは 2026-12-07 に下端を 655 mm 上げて 1900 から 1245。`LIFT_TOP_MM` が未設定〈-1〉のときに #8 が使う全行程。2026-10-28 に機械の上端に当たった表示 1891 mm） |
| `LIFT_DUTY_ABS_MAX_PCT` | `lift_decide.h` | 100 | MD10C（**% ⇔ PWM の換算の基準**。モータ保護の上限ではない） |
| **`LIFT_DUTY_ABS_MAX_PERMILLE`** | `lift_decide.h` | 1000 | `SpeedLoop` の出力・`motor_set`・`motor_duty_to_pwm` の単位 ‰ の満量（2026-11-19。[DetailedDesign.md](DetailedDesign.md) §4.1.2） |
| **`PWM_RESOLUTION`** / **`PWM_FREQ_HZ`** | `config.h` | 10 bit / 5000 Hz | 2026-11-19 に 8 bit から（0.1 % 刻みを出すため） |
| **`LIFT_MOTOR_MAX_PCT_DEFAULT`** / **`LIFT_MOTOR_MAX_PCT_MIN`** | `lift_decide.h` | 50 / 10 | spec [Spec-ui.md](../spec/Spec-ui.md) §2.1（定格 12 V ÷ 電源 24 V）。設定の `motor_max_pct` の既定値と下限（2026-10-16） |
| **`LiftSettings::motor_max_pct`** / JSON の **`motor_max_pct`** | `lift_settings.h` | モータへの出力の上限 [%]（設定。NVS に保存） | 同上 |
| **`LiftController::set_motor_max_pct`** | `lift_controller.h` | 上限を `SpeedLoop` へ渡すために持たせる | [DetailedDesign.md](DetailedDesign.md) §4.1.2 |
| **`CEILING_MARGIN_MM_DEFAULT`**（2026-11-06 に `CEILING_MARGIN_MM` から改名）/ **`CEILING_MARGIN_MM_MIN`** / **`CEILING_MARGIN_MM_MAX`** | `ceiling_check.h` | 500 / 150 / 3000 | 既定は**仮**（`H-V8`。v1 の `ceiling_margin_mm` を昇降部へ移した。spec `H-M4`）。2026-11-06 から設定 `ceiling_margin_mm` の既定値と範囲（spec Spec-ui §2.3）。判定は設定の値を使う |
| **`CAMERA_BASE_MM_DEFAULT`** / **`CAMERA_BASE_MM_MIN`** / **`CAMERA_BASE_MM_MAX`** | `lift_settings.h` | 2455 / 0 / 5000 | spec Spec-ui §2（ユーザー。2026-12-07 に 1800 から。範囲は提案）。2026-12-05 から設定 `camera_base_mm` の既定値と範囲（`WP-LIFT-22`）。2026-12-16 から上端の閾値の計算にも使う（`camera_top_mm`） |
| **`CAMERA_TOP_MM_DEFAULT`** / **`CAMERA_TOP_MM_MIN`** / **`CAMERA_TOP_MM_MAX`** / **`LIFT_TOP_MM_MIN`** | `lift_settings.h` | 3300 / 0 / 6000 / 100 | spec Spec-ui §2.5（既定はユーザー。範囲と、下端との差の最小 100 は提案）。`CAMERA_TOP_MM_DEFAULT` は `CAMERA_BASE_MM_DEFAULT + LIFT_TOP_MM` と一致させる（`static_assert`） |
| **`CEILING_STALE_MS`** | `ceiling_check.h` | 600 | **仮**（`H-V8`。v1 の `ceiling_stale_ms` を昇降部へ移した） |
| 昇降の設定の既定値 | `lift_settings.h` | `lift_up` / `lift_down` とも `{min:10, max:200, init:100}`（**mm/s**） | spec [Spec-ui.md](../spec/Spec-ui.md) §2（2026-11-19 ユーザー決定。それまでは仮の `{10, 60, 30}`）。カメラモジュールの `settings.py` の既定・偽物の昇降部も同じ値 |
| **`LIFT_SPEED_ABS_MAX_MM_S`** | `lift_decide.h` | 255 | spec [Spec-ui.md](../spec/Spec-ui.md) §2（2026-11-19 ユーザー決定。設定の検証の上限・命令の丸め）。**画面（`firmware/lift/web`・`camera/web` の `abs_high`）・カメラモジュール（`_LIFT_SPEED_ABS_MAX_MM_S`）・偽物の昇降部・`lift_probe` も同じ値にする**。2026-11-19 の実測（出力の上限 50 %・目標 250）: 上昇はデューティ 50 % に張りついて 220〜280 mm/s（平均約 255）、下降は 37〜44 % で 240〜330 mm/s。それまでは 100（仮）→ 限界を測るため 250（仮。`WP-LIFT-19`） |
| **`LIFT_SPEED_CTRL_MS`** / **`LIFT_SPEED_WINDOW_MS`** | `speed_loop.h` | 20 / 100 | **仮** |
| **`LIFT_SPEED_KP`** / **`LIFT_SPEED_KI`** | `speed_loop.h` | 0.04 / 1.5（%/(mm/s)・%/mm） | **仮**（2026-11-19 ユーザー指示: 応答が遅くてよいので P を下げ I で合わせる。下降で揺れがありそう）。**2026-11-19 の実機**: 0.04 / 0.5 では小刻みな揺れは消えたが、**高さで周期的に変わる負荷**（約 200 mm ごと。上下とも毎回同じ高さで遅く・速くなる）に遅れて 30 mm/s で 21〜45 mm/s・100 mm/s で 72〜190 mm/s 揺れた → KI を 1.0 に。負荷の元はドラム 1 回転（約 201.5 mm）ごとで、向きに依らず同じ所で重い（機構では直せない）。速さの標準偏差は KI 0.5 → 1.0 → 1.5 で、30 mm/s 上昇 5.0 → 2.9 → 2.1・下降 5.1 → 3.4 → 2.5、100 mm/s 上昇 13.7 → 10.6 → 8.1・下降 13.5 → 10.5 → 10.8 mm/s。1.5 でも小刻みな揺れは出ない → 1.5 に。**2026-11-19 に `WP-LIFT-21` のあと 2.0 も試した**: 速さの標準偏差は 200 mm/s 上昇 13.7〜16.7 → 13.2〜14.9・下降 17〜19 → 19.6・100 mm/s 下降 10 → 9.3・30 mm/s 下降 1.6〜2.3 → 3.3。ドラム 1 回転の 2 倍の成分（下降 200 で約 2 Hz。音が周期的に大小する）は 13.5 → 11〜12.5 で増えない（**KI が大きすぎて持ち上げているのではない**）が、ほとんど減らず 30 mm/s は悪くなった → 1.5 のまま。この揺れは KI では消せない。それまでは 0.12 / 0.8（2026-10-26 に実機で合わせた。0.5 / 2.0 は 5 Hz で 0〜35 % を往復した）。`WP-LIFT-19` を実機に入れて合わせる |
| **`LIFT_FF_UP_OFFSET_PCT`** / **`LIFT_FF_DOWN_OFFSET_PCT`** | `speed_loop.h` | 10 / 3（%） | 前向きの下駄（重さを支える分。[DetailedDesign.md](DetailedDesign.md) §4.1.2）。2026-11-19 の実機の出力から直線を当てた |
| **`LIFT_FF_UP_PCT_PER_MM_S`** / **`LIFT_FF_DOWN_PCT_PER_MM_S`** | `speed_loop.h` | 0.15 / 0.135 | 前向きの傾き。2026-11-19 の実機: 上昇 30 mm/s に 13〜16 %・約 260 mm/s に 50 %、下降 30 に 7 %・100 に 17 %・150 に 24 %・200 に 31 %。それまでは下駄なしの 0.4 / 0.22（30 mm/s だけで決めた。上昇 200 mm/s で 80 % になった） |
| **`LIFT_STALL_MS`** | `lift_decide.h` | 500 | **仮**（spec #4d。動き出しの遅れより長く） |
| **`LIFT_STALL_MIN_UM`** / **`LIFT_STALL_MIN_COUNTS`** | `hal_core.h` | 800 / 31（µm で決め、`LIFT_UM_PER_COUNT` で割って切り上げ。`WP-LIFT-09`） | **仮**（spec #4d。`lift_decide.h` から `hal_core.h` は include すると循環するのでこちらに置く） |
| `LIFT_STATE_PERIOD_MS` | `config.h` | 100 | **仮** |
| **`LIFT_WS_UI_PATH`** / **`LIFT_WS_MODULE_PATH`** | `config.h` | `/ws/ui` / `/ws/module` | [-protocol.md](DetailedDesign-protocol.md) §1（v1 の `LIFT_WS_PATH` は廃止） |
| **`LIFT_NVS_NAMESPACE`** | `config.h` | `hve_lift_mm`（`WP-LIFT-06` で `hve_lift` から替える。% で保存した値を mm/s と読まないため） | [-protocol.md](DetailedDesign-protocol.md) §3 |
| **`LIFT_UI_CLIENTS_MAX`** | `config.h` | 4 | **仮**（ESP32 のメモリ。超えた接続は閉じる） |
| **`LIFT_MODULE_MAX_CONN`** | `config.h` | 6 | **仮**（2026-11-05。`/ws/module` の接続の上限。**超えた新しい接続をその場で閉じる**。ライブラリの `cleanupClients()` に古い接続を閉じさせない。[-protocol-modules.md](DetailedDesign-protocol-modules.md) §1.3。`WP-LIFT-13`） |
| **`LIFT_ARM_LINK_TIMEOUT_MS`** | `lift_decide.h` | 1000 | **仮**（2026-11-17。最後の `arm` からこれだけ届かなければアームの制御器と通信できないとみなす。アームの制御器は 100 ms ごとに送る。[-protocol-arm.md](DetailedDesign-protocol-arm.md) §4。`WP-LIFT-18`） |
| **`LIFT_GOTO_TOL_MM`** | `lift_decide.h` | 10 | **仮**（spec `H-M6`。目標の高さに「着いた」とみなす幅。`WP-LIFT-14`） |
| `LIFT_STATE_TEXT_MAX` | **`cmd_codec.h`**（`config.h` から移した。native の試験が最大の `state` を作って測れるように） | 2304 | `modules` を 6 本並べ `busy_label` を 48 バイト・名前・IP・`fw` を最大に、`state.arm` も最大（`confirm` が 10 桁・`false` の欄）にした `state` が **1787 バイト**。その約 1.3 倍（`test_state_worst_case_fits_text_max`。`WP-LIFT-13`。`WP-LIFT-18` で 1770 から測り直し。値は変えていない） |
| `LIFT_MDNS_NAME` / `LIFT_HTTP_PORT` | `config.h` | `hve-lift` / 80 | 旧版 |
| **`LIFT_OTA_PORT`** | `config.h` | 3232 | ArduinoOTA の既定。[-ota.md](DetailedDesign-ota.md) §1（`WP-LIFT-23`） |
| **`LIFT_WARN_HOST`** / **`LIFT_WARN_PORT`** | `config.h`（`secrets.h` の同じ名前の define があればそちら） | `"192.168.5.1"` / 8767 | th のラズパイの警告の音の受け口（[-warn.md](DetailedDesign-warn.md) §1。`WP-LIFT-25`） |
| **`LIFT_WARN_SEND_MS`** / **`LIFT_WARN_OFF_REPEAT`** | `config.h` | 100 / 3 | on:true の周期・止めたときに on:false を送る回数（[-warn.md](DetailedDesign-warn.md) §5） |
| **`LIFT_WARN_REPLY_GRACE_MS`** / **`LIFT_WARN_REPLY_STALE_MS`** | `lift_warn.h` | 600 / 600 | **仮**（返事の猶予・古さ。[-warn.md](DetailedDesign-warn.md) §2.2） |
| **`env:esp32dev_ota`** | `platformio.ini` | `extends = env:esp32dev`・`upload_protocol = espota`・`upload_port = hve-lift.local` | 無線でのファームの更新（`WP-LIFT-23`）。`env:esp32dev_manual` には入れない |
| **`update`**（`/ws/ui` の昇降部 → 画面のフレーム。`phase`: `start` ／ `failed`） | `main.cpp`・`app.js` | `{"type":"update","phase":"start"}` ／ `{"type":"update","phase":"failed"}` | [-ota.md](DetailedDesign-ota.md) §6（`WP-LIFT-23`）。`/ws/module` には送らない |
| **`LiftController::update_allowed`**・**`begin_update`**・**`end_update`** | `lift_controller.h` | 更新してよいか・始める・終える（失敗のとき）。`update_allowed` は持ち主がいない・`goto` の実行中でない・直近の `step` のモータへの出力が 0 のすべてを満たすとき真 | [-ota.md](DetailedDesign-ota.md) §2・§3（`WP-LIFT-23`） |
| モータ・下端のピン | `config.h` | DIR 27・PWM 14・下端 32・`MOTOR_DIR_UP_LEVEL` = `false` | [-hardware.md](DetailedDesign-hardware.md) §1（2026-10-16 に旧版から付け替え。向きは 2026-10-26 に実機で確認）。PWM は上の `PWM_RESOLUTION` / `PWM_FREQ_HZ` |
| **`ENC_A_PIN`** / **`ENC_B_PIN`** | `config.h` | 25 / 26 | [-hardware.md](DetailedDesign-hardware.md) §1.1（2026-10-27 に実機で高さが測れた） |
| **`ENC_PPR`** | `config.h` | 360 | E6A2-CW3C（2026-10-25 確定。[-hardware.md](DetailedDesign-hardware.md) §1.1） |
| **`ENC_GLITCH_FILTER_NS`** | `config.h` | 1000 | **仮**（PCNT のノイズ除去） |
| **`ENC_UP_SIGN`** | `hal_core.h` | +1 | 上昇で数が増える向き（2026-10-27 に実機で、上げると高さが増えた） |
| **`LIFT_UM_PER_COUNT`** | `hal_core.h` | **26**（設計値。エンコーダ 1 周の上昇 37.5 mm ÷ (4 × `ENC_PPR`)。µm にして整数で持つ。`WP-LIFT-09` で反映） | spec `H-V12`。[-hardware.md](DetailedDesign-hardware.md) §1.1。`WP-MEAS-01` で全行程を測って直す |
| **`HOME_SLACK_MM`** | `hal_core.h` | 50 | **仮**（`P-14`。2026-10-28 に 20 → 50。20 では下端スイッチが押されたまま 23 mm 上がって故障と判定し、上昇も下降もできなくなった。`LIFT_HOME_ACCEPT_MM` より小さく〈`static_assert`〉） |
| **`LIFT_BOTTOM_DEBOUNCE_MS`** | `hal_core.h` | 30 | **仮**（2026-10-28。これより短い「押された」は数えない。下降の `BOTTOM` には使わない） |
| **`LIFT_HOME_ACCEPT_MM`** | `hal_core.h` | 100 | **仮**（2026-10-28。原点を取ったあと、これより高い所で押されたら原点にせず高さを読めないとする。下げるときのたるみ〈500 mm で約 30 mm〉より大きく） |
| **`EncoderHeight`** | `hal_core.h` | 原点・故障（`P-14`）・高さの式を持つ小さな状態（`WP-LIFT-05`） | [DetailedDesign.md](DetailedDesign.md) §4.1.1 |
| **`PcntQuadConfig`** / **`kPcntQuadEncoder`** / **`pcnt_quad_step`** | `hal_core.h` | A/B 4 逓倍のチャンネル設定・その値・(A,B) 1 段の遷移の増減（`WP-LIFT-05` 差し戻し 1） | [DetailedDesign.md](DetailedDesign.md) §4.1.1 |
| **`encoder_total`** | `hal_core.h` | 溢れの累積 ＋ 今のカウンタの純関数（`WP-LIFT-05` 差し戻し 1） | 同 |
| **`encoder_total_guarded`** | `hal_core.h` | 割り込みが追いつく前の読み飛びを前回の合計で抑える純関数（`WP-LIFT-05` 差し戻し 2） | 同 |
| **`ENC_PCNT_LIMIT`** | `config.h` | 30000 | **仮**（PCNT の上限・下限。`WP-LIFT-05` 差し戻し 2） |
| **`encoder_count`** | `lift_core/hal.h`（`LiftHal`） | エンコーダの生の数（原点に依らない。`WP-LIFT-06` の速さの制御が使う） | 同 |

### 5.2 昇降部の画面（`firmware/lift/web/app.js`）

| 名前 | 値 | 出どころ |
| --- | --- | --- |
| `ui_hold_period_ms` / `ui_state_timeout_ms` / `ui_tick_ms` | 100 / 1000 / 500 | **仮**（旧版と同じ） |

### 5.3 カメラモジュール（`camera/config/params.toml`）

旧版の行のうち、**`ceiling_margin_mm`・`ceiling_stale_ms`・`srf02_i2c_addr`・`srf02_ranging_wait_ms`・`lift_ws_url` は廃止**（§6）。ほかは旧版の値のまま。

| 名前 | 値 | 出どころ |
| --- | --- | --- |
| **`lift_host`** | `""`（空なら mDNS で `lift_mdns_name` を引く） | [DetailedDesign.md](DetailedDesign.md) §4.6 |
| **`lift_mdns_name`** / **`lift_port`** | `hve-lift` / 80 | 同・[-protocol.md](DetailedDesign-protocol.md) §1 |
| **`LIFT_WS_MODULE_PATH`** | `camera/hve_camera/lift_link.py` の定数 | `/ws/module`。**`params.toml` に置かない**（[DetailedDesign.md](DetailedDesign.md) §3.1。書き間違えて `/ws/ui` に繋ぐと天井の守りが外れる） |
| **`module_name`** / **`module_ceiling_sensor`** | `hve-cam` / `true` | [DetailedDesign.md](DetailedDesign.md) §3.1（**常に `true`。センサの調子から計算しない**） |
| **`MODULE_ROLE`** / **`MODULE_OPERATOR`** | `camera/hve_camera/lift_link.py` の定数 | `control` / `human`（2026-11-05。`hello` に載せる。**`params.toml` に置かない**: カメラモジュールの昇降の命令はいつも人の操作の中継なので。`WP-CAM-10`） |
| **`io_device`** / **`io_baud`** | `/dev/ttyS1` / 115200 | M5 文書（[-hardware.md](DetailedDesign-hardware.md) §2.1）。`io_baud` は Arduino の `IO_BAUD` と揃える |
| **`io_cmd_period_ms`** | 50 | **仮** |
| **`io_lost_ms`** | 600 | **仮**（Arduino から行が来ないと `IO_LOST` にするまで） |
| **`ceiling_read_stale_ms`** | 600 | **仮**（これより古い天井の読み値は `READ_ERROR` として送る。昇降部の `CEILING_STALE_MS` と揃える） |
| **`uno_clock_window`** | 20 | **仮**（`C` 行が約 70 ms ごとなので約 1.4 秒分） |
| `srf02_min_range_mm` / `srf02_max_range_mm` | 150 / 6000 | 旧版（SRF02 のデータシート） |
| `pitch_min_deg` / `pitch_max_deg` | -60 / 45 | 下は見下ろし 60°（`H-V5`。2026-11-25 ss の要求。実機で届くかは未確認）。上は**仮**（`H-X5`） |
| `axis_speed_abs_max_dps` | 60 | 旧版（28BYJ-48 の実用の上限の下側） |
| `yaw_steps_per_rev` | 4096 | 旧版（半ステップ） |
| `video_capture_width` / `video_capture_height` | 1280 / 720 | spec `H-V10`（カメラの MJPEG の最大。[-hardware.md](DetailedDesign-hardware.md) §2.1.1） |
| **`video_capture_fps`** | 10 | **仮**（カメラの MJPEG 720p で選べるのは 30・15・10・8・6・2。30 で受けると区切るだけで CPU を食う） |
| **`video_device`** | `/dev/video0` | 実機調査 |
| `video_out_height` | 480 | spec `H-V9` |
| `video_fps` / `video_jpeg_quality` | 10 / **60** | **仮**（2026-12-12 に 80 → 60。UnitV2 の無線が実測で約 6 Mbps しか出ず、映像 2 本で詰まった〈ImplementationPlan 行 20〉。spec `H-V10`「帯域の数割に収まる範囲で画質を上げる」。1 コアで約 10 fps。上限は `WP-MEAS-03`） |
| **`video_send_timeout_ms`** | 5000 | **仮**（1 枚の書き込みがこれを超えた接続を捨てる。[DetailedDesign.md](DetailedDesign.md) §4.4。無線の一時的な途切れで切らない長さ） |
| `settings_path` | `/home/m5stack/hve_data/settings.json` | 実機調査（root で動かすので `~` を使わない。ルートに 117 MB 空き）。**ピッチ・ヨーの 2 軸の速さと、白線のセンサのしきい値（`yaw_line`。2026-12-02）を保存する**（昇降の設定は昇降部） |
| **`idle_save_ms`** | 1800000 | spec [Spec-power.md](../spec/Spec-power.md) §1（30 分。2026-11-10 ユーザー決定） |
| **`ap_absent_ms`** | 60000 | **仮**（`H-V16`。機体の無線が見えない状態がこれだけ続いたら「飛んでいない」） |
| **`power_save_pitch_deg`** | 0 | **仮**（`H-V15`。力を抜く前に動かす角度） |
| **`power_save_settle_ms`** | 1500 | **仮**（その角度へ動き終わるのを待つ時間） |
| **`power_check_period_ms`** | 1000 | **仮**（無線を見る・`/capture` を送り直す周期） |
| **`snapshot_wake_wait_ms`** | 3000 | **仮**（取り込みを止めている間の静止画の要求で、新しい 1 枚を待つ上限） |
| **`aim_cmd_timeout_ms`** | 600 | **仮**（ss の `aim` が途切れてから止めるまで。`WP-CAM-14`） |
| **`aim_yaw_tol_deg`** | 1 | **仮**（ss の `aim` でヨーが着いたとみなす幅） |
| **`pitch_approach_sign`** | -1 | **仮**（`H-V17`。ピッチが目標角へ近づく向き。-1 は値が減る向き。DetailedDesign §4.3.1） |
| **`pitch_backlash_deg`** | 3 | **仮**（`H-V17`。逆の向きから来たときに行き過ぎる量） |
| **`pitch_backlash_settle_ms`** | 300 | **仮**（行き過ぎ点・戻りに着くまでの待ちの固定分） |
| **`pitch_servo_dps`** | 200 | **仮**（待ち時間の見積もりに使うサーボの速さ） |
| **`module_ws_max_conn`** | 4 | **仮**（カメラモジュールの `/ws/module` の上限。超えた新しい接続は閉じる） |
| **`view_reset_yaw_dps`** | 30 | **仮**（視点リセットでヨーを回す速さ [deg/s]。[-ui-th.md](DetailedDesign-ui-th.md) §3） |
| **`view_reset_margin_deg`** | 3 | **仮**（白線を抜けてから余分に進む角度） |
| **`view_reset_pass_max_deg`** | 40 | **仮**（0° を越えても白線が無いと諦めるまで。`yaw_home_width_max_deg` ÷ 2 ＋ 10） |
| `snapshot_min_interval_ms` | 200 | spec [Spec-ui.md](../spec/Spec-ui.md) §1.5.1（ss の静止画は 1 秒 5 枚まで。早すぎれば `429`） |

### 5.3.1 カメラモジュールの画面（`camera/web/app.js`）

| 名前 | 値 | 出どころ |
| --- | --- | --- |
| `video_probe_ms` | 1500 | **仮**（旧版と同じ。映像の確かめの周期と、1 回の確かめの待ちの上限） |
| **`video_probe_fail_count`** | 2 | **仮**（この回数続けて確かめが失敗したら「映像がありません」。[DetailedDesign.md](DetailedDesign.md) §4.4.1） |

### 5.4 Arduino（`firmware/cam_io/`）

| 名前 | 置き場 | 値 | 出どころ |
| --- | --- | --- | --- |
| `IO_BAUD` | `io_core/io_codec.h` | 115200 | M5 文書の例。16 MHz の UNO では誤差 約 2 % だが、**2026-10-07 の実機で化け・取りこぼし 0**（[-hardware.md](DetailedDesign-hardware.md) §2.1.1）。`io_baud` と揃える |
| `IO_LINE_MAX` | `io_codec.h` | 32 | `M 65535 -1800 -680` が 20 文字（`R 65535` は 7 文字） |
| `IO_CMD_TIMEOUT_MS` | `io_controller.h` | 300 | **仮**（`io_cmd_period_ms` の 6 倍） |
| `YAW_HSPS_ABS_MAX` | `io_controller.h` | 680 | 60 deg/s × 4096 ÷ 360 ≒ 683（`axis_speed_abs_max_dps` と揃える） |
| `PITCH_MIN_DEG` / `PITCH_MAX_DEG` | `io_controller.h` | -60 / 60 | **仮**。**UnitV2 側（-60〜45）を下回らない 2 つ目の守り**（下側は 2026-11-25 から同じ -60）。機構に当たらない範囲を実機で決める（`H-X5`） |
| `PITCH_INITIAL_DEG` | `io_controller.h` | 0 | 旧版の考え方（正面・水平。起動時・再起動時に跳ぶ先） |
| `SERVO_PULSE_CENTER_US` / `SERVO_US_PER_DEG` | `config.h` | 1500 / 10 | **仮**（MG996R のデータシートで確かめる） |
| `SERVO_PITCH_UP_SIGN` | `config.h` | -1 | 実機（2026-10-27。+1 ではピッチの上下が逆だった。パルスを減らすと上を向く） |
| `SERVO_PULSE_MIN_US` / `SERVO_PULSE_MAX_US` | `config.h` | 900 / 2100 | **仮**（±60° に当たる範囲。この外側へパルスを出さない） |
| `IO_STEP_TICK_US` | `config.h` | 100 | **仮**（680 半ステップ毎秒なら約 1.47 ms ごとに刻む。その 1/14 の細かさ） |
| `YAW_PINS` / `YAW_HALF_STEP_SEQUENCE` | `config.h` | D4〜D7 ／ 旧版と同じ並び | [-hardware.md](DetailedDesign-hardware.md) §2.2・旧版の実機確認 |
| `SERVO_PIN` | `config.h` | 9 | 実機で確認（2026-10-07。[-hardware.md](DetailedDesign-hardware.md) §2.2） |
| `SRF02_ADDR` | `config.h` | 0x72 | **この個体の値**（工場出荷は 0x70。2026-10-07 実機。旧版の実機でも 0x72）。個体を替えたら確かめる |
| `SRF02_PERIOD_MS` | `config.h` | 70 | SRF02（1 回 約 66 ms。65 ms より早く始めない） |
| `SRF02_WIRE_TIMEOUT_US` | `config.h` | 25000 | **仮** |
| `IO_WDT_TIMEOUT` | `config.h` | `WDTO_500MS` | **仮** |

### 5.5 ヨーの原点取り（2026-12-01）

**[-yaw-home.md](DetailedDesign-yaw-home.md) §6 の表が正本**（UNO の `YAW_LINE_*`・`YawLine`・`format_w_line`、`params.toml` の `yaw_home_*`、`state` の `yaw_home`・`yaw_home_shift_deg`・`yaw_line`・`yaw_line_raw`、画面の WS の `yaw_rehome`、`hw.yaw_line()`・`hw.take_yaw_line_edges()`、偽物の `FAKE_YAW_LINE_*`）。画面の WS の `yaw_zero` は廃止（`POST /api/fake` の `yaw_zero` は残る）。

### 5.6 画面を th-system に合わせる（2026-12-05。[-ui-th.md](DetailedDesign-ui-th.md) §7）

| 名前 | 置き場 | 値 | 出どころ |
| --- | --- | --- | --- |
| `look` / `release_look` | 画面の WS | — | [-ui-th.md](DetailedDesign-ui-th.md) §2 |
| `state.look` | 画面の `state` | `{"yaw_dps","pitch_dps"}`（効いている値。途切れていれば 0） | 同 |
| `view_reset` | 画面の WS | — | 同 §3 |
| `state.view_reset` | 画面の `state` | `{"status","rehomed"}` か `null` | 同 |
| `ViewReset` | `camera/hve_camera/view_reset.py` | — | 同 |
| `camera_base_mm` / `CAMERA_BASE_MM_DEFAULT` / `_MIN` / `_MAX` | 昇降部の設定・`firmware/lift` | 2455 / 0 / 5000 | spec §2（ユーザー。2026-12-07 に 1800 から。範囲は提案） |

## 6. 廃止した名前（使い直さない）

| 名前 | 旧版の意味 | v2 での扱い |
| --- | --- | --- |
| `ceil_ok` | カメラ部が計算した天井の許可（指令のフィールド） | 廃止。天井の値そのものを `ceiling` で送る |
| `CEILING`（停止理由） | `ceil_ok` が偽 | `CEILING_NEAR` / `CEILING_STALE` に分けた |
| `LIFT_WS_PATH` | `/ws` | `LIFT_WS_UI_PATH` / `LIFT_WS_MODULE_PATH` |
| `ceiling_permission` | カメラ部の天井の許可の計算 | 廃止（昇降部の `ceiling_check`） |
| `ceiling_margin_mm` / `ceiling_stale_ms` | カメラ部のパラメータ（`params.toml`） | 昇降部へ移した。`ceiling_margin_mm` は**昇降部の設定**の欄として同じ名前を使う（既定 `CEILING_MARGIN_MM_DEFAULT`。§5.1）・`CEILING_STALE_MS` |
| `lift_ws_url` | 昇降部の WS の URL | `lift_host` / `lift_mdns_name` / `lift_port`（パラメータ）と `LIFT_WS_MODULE_PATH`（定数） |
| `rpi_hw.py` の定数（`SG90_*`・`YAW_*`・`SRF02_*`・`LGPIO_CHIP`・`PWM_BASE` 等） | ラズパイの実物 | 廃止（ヨー・ピッチ・天井は Arduino） |
| `srf02_i2c_addr` / `srf02_ranging_wait_ms` | カメラ部のパラメータ | Arduino の `SRF02_ADDR` / `SRF02_PERIOD_MS` |
