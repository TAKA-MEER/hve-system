// 実物側（WP-LIFT-02）の定数の置き場。値は DetailedDesign-names.md §5、
// ピンは DetailedDesign-hardware.md §1。
// 判定に使う LIFT_CMD_TIMEOUT_MS / HEIGHT_STALE_MS / LIFT_TOP_MM /
// LIFT_MAX_RUN_PCT / LIFT_DUTY_ABS_MAX_PCT は Arduino.h を include しない
// lib/lift_core/lift_decide.h にある。ここには実物側で使うものだけを書く。
#pragma once

#include <cstddef>
#include <cstdint>

// --- ピン（DetailedDesign-hardware.md §1。ストラッピングの 0・2・5・12・15 は避ける）---

// MD10C（DIR + PWM の 2 線）。先行試作から付け替えた（2026-10-16）
constexpr uint8_t MOTOR_DIR_PIN = 27;
constexpr uint8_t MOTOR_PWM_PIN = 14;
// DIR = HIGH で上昇するか。2026-10-26 にモータの位置が変わって向きが逆になったので false（実機で確認）
constexpr bool MOTOR_DIR_UP_LEVEL = false;

// 下端リミットスイッチ。**仮**。INPUT_PULLUP + 常時閉（NC）配線
constexpr uint8_t BOTTOM_PIN = 32;

// 高さのエンコーダ E6A2-CW3C（DetailedDesign-hardware.md §1.1。**仮**）。
// A/B 2 相・オープンコレクタ。3.3 V へ 2.2 kΩ でプルアップ（5 V へプルアップしない）
constexpr uint8_t ENC_A_PIN = 25;
constexpr uint8_t ENC_B_PIN = 26;
// 360 P/R（E6A2-CW3C。2026-10-25 確定。DetailedDesign-hardware.md §1.1）
constexpr int ENC_PPR = 360;
// PCNT のノイズ除去の幅 [ns]。**仮**
constexpr int ENC_GLITCH_FILTER_NS = 1000;
// PCNT の上限・下限 [counts]。**仮**。ここに達するとハードウェアがカウンタを 0 に
// 戻し、割り込みで溢れの累積へ移す（合計 = 溢れの累積 + 今のカウンタ）
constexpr int ENC_PCNT_LIMIT = 30000;

// <on>-off-<on> スイッチ。組み立て用ファーム（env:esp32dev_manual・台帳 W-2）と
// 点検用の物理ボタン（env:esp32dev。DetailedDesign.md §4.1.3）で共通。**仮**。
// 共通端子を GND、両側をそれぞれのピンへ。INPUT_PULLUP で受け、入っている側が LOW
constexpr uint8_t LIFT_SW_UP_PIN = 33;
constexpr uint8_t LIFT_SW_DOWN_PIN = 13;
// 組み立て用ファームのデューティ [%]（固定。変えるときはここを直して書き込み直す）
constexpr int MANUAL_DUTY_PCT = 40;

// --- PWM（先行試作と同じ。LEDC ch0 / 5 kHz。0.1 % 刻みを出すため 10 bit。WP-LIFT-19）---

constexpr uint8_t PWM_CH = 0;
constexpr uint32_t PWM_FREQ_HZ = 5000;
constexpr uint8_t PWM_RESOLUTION = 10;

// --- 状態の出し方（DetailedDesign-protocol.md §1・§2.2）---

constexpr uint32_t LIFT_STATE_PERIOD_MS = 100;  // **仮**
constexpr uint16_t LIFT_HTTP_PORT = 80;
// 口はコードの定数。設定で変えられるようにしない（DetailedDesign.md §3.1）
constexpr const char* LIFT_WS_UI_PATH = "/ws/ui";
constexpr const char* LIFT_WS_MODULE_PATH = "/ws/module";
constexpr const char* LIFT_NVS_NAMESPACE = "hve_lift_mm";
constexpr int LIFT_UI_CLIENTS_MAX = 4;  // **仮**。超えた接続は閉じる（WP-LIFT-04）
// /ws/module の接続の上限。**仮**（実機で確かめる。WP-MEAS-03）。超えた**新しい**接続を
// その場で閉じる（ライブラリの cleanupClients は超えると古い方＝カメラモジュールを閉じる）。
// lift_core の LIFT_MODULE_LIST_MAX（state.modules の長さ）と同じ値（main.cpp で確かめる）
constexpr int LIFT_MODULE_MAX_CONN = 6;
constexpr const char* LIFT_MDNS_NAME = "hve-lift";  // names.md §2
constexpr uint16_t LIFT_OTA_PORT = 3232;  // ArduinoOTA の既定（-ota.md §1）

// state_encode のバッファ LIFT_STATE_TEXT_MAX は lib/lift_core/cmd_codec.h にある
// （試験が最大の state を作って長さを測るため。test_cmd_codec）

// WiFi の状態を見る周期。**仮**（無線が落ちていたら張り直すだけなので短くなくてよい）
constexpr uint32_t LIFT_WIFI_POLL_MS = 5000;

// --- 警告の音（WP-LIFT-25。DetailedDesign-warn.md §1・§5・§7）---
// 送り先は AP 名と同じく直書きせず、secrets.h の同じ名前の define があればそちらを使う
// （main.cpp は config.h より前に secrets.h を読む）。既定は th のラズパイの受け口。
#ifndef LIFT_WARN_HOST
#define LIFT_WARN_HOST "192.168.5.1"
#endif
#ifndef LIFT_WARN_PORT
#define LIFT_WARN_PORT 8767
#endif
constexpr uint32_t LIFT_WARN_SEND_MS = 100;  // on:true を送る周期（th の求めは 5 Hz 以上）
constexpr int LIFT_WARN_OFF_REPEAT = 3;      // 止めるとき on:false を送る回数
